import { DurableObject } from 'cloudflare:workers';
import { BotBrain } from '../../src/sim/botBrain';
import { createIdleInput, encodeArchetype, FighterInput, FighterSim, SimEvent, StepCallbacks, stepYetiPredation, ThrowLaunchData } from '../../src/sim/fighter';
import { MenuLobberController } from '../../src/sim/menuLobber';
import {
  cleanPlayerName,
  ClientMsg,
  MAX_ROOM_PLAYERS,
  MAX_TEAM_HUMANS,
  NetBallSnap,
  NetBoulderSnap,
  NetFighterSnap,
  NetPlayerInfo,
  NetWorldSnap,
  normalizeRoomCode,
  OnlineMatchMode,
  OnlinePhase,
  PUBLIC_ROOM,
  ROOM_CODE_ALPHABET,
  ServerMsg,
} from '../../src/sim/netProtocol';
import { BoulderSim, SnowballSim } from '../../src/sim/projectiles';
import { SnowEditOp, SnowFieldSim } from '../../src/sim/snowField';
import { SnowMenuSim } from '../../src/sim/snowMenu';
import { STORY_STAGES } from '../../src/sim/storyStages';

export interface Env {
  ROOMS: DurableObjectNamespace<SnowbrawlRoom>;
  ALLOWED_ORIGINS?: string;
  ALLOW_LOCAL_ORIGINS?: string;
}

interface WsAttachment {
  playerId: string;
  joinedAt: number;
}

interface RoomPlayer {
  id: string;
  name: string;
  team: 0 | 1;
  fighterId: string;
  ready: boolean;
  vote: OnlineMatchMode | null;
  wasThrowHeld: boolean;
  pendingJump: boolean;
  joinedAt: number;
  input: FighterInput;
  lastInputSeq: number;
}

const SIM_HZ = 30;
const SIM_DT = 1 / SIM_HZ;
const ROUND_TIME_LIMIT = 120;
const MAX_ROUNDS = 3;
const ROUND_OVER_AUTO_NEXT = 4.5;
const MATCH_OVER_AUTO_LOBBY = 6.5;
const TOD_PERIOD = 3.0;
const MENU_TOD_CYCLE_RATE = 0.025;

function wrapTodClock(t: number): number {
  if (!Number.isFinite(t)) return 0;
  return ((t % TOD_PERIOD) + TOD_PERIOD) % TOD_PERIOD;
}

const r3 = (v: number): number => Math.round(v * 1000) / 1000;
const r2 = (v: number): number => Math.round(v * 100) / 100;

function clamp(v: number, lo: number, hi: number): number {
  const n = Number(v);
  if (!Number.isFinite(n)) return lo;
  return n < lo ? lo : n > hi ? hi : n;
}

function allowedOrigin(origin: string | null, env: Env): boolean {
  if (!origin) return false;
  const list = (env.ALLOWED_ORIGINS || '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
  if (list.includes(origin)) return true;
  return (
    env.ALLOW_LOCAL_ORIGINS === 'true' &&
    /^http:\/\/(localhost|127\.0\.0\.1|192\.168\.\d+\.\d+|10\.\d+\.\d+\.\d+)(:\d+)?$/.test(origin)
  );
}

function corsHeaders(origin: string | null, env: Env): Record<string, string> {
  if (!origin || !allowedOrigin(origin, env)) return {};
  return {
    'Access-Control-Allow-Origin': origin,
    'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type',
    Vary: 'Origin',
  };
}

function generateRoomCode(): string {
  let code = '';
  for (let i = 0; i < 4; i++) {
    code += ROOM_CODE_ALPHABET[Math.floor(Math.random() * ROOM_CODE_ALPHABET.length)];
  }
  return code;
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url);
    const origin = request.headers.get('Origin');

    if (request.method === 'OPTIONS') {
      return new Response(null, { status: 204, headers: corsHeaders(origin, env) });
    }

    if (url.pathname === '/' || url.pathname === '/health') {
      return new Response('ok', {
        headers: { 'content-type': 'text/plain', ...corsHeaders(origin, env) },
      });
    }

    if (url.pathname === '/api/room' && request.method === 'POST') {
      const code = generateRoomCode();
      return Response.json(
        { code },
        {
          headers: {
            'cache-control': 'no-store',
            ...corsHeaders(origin, env),
          },
        }
      );
    }

    if (url.pathname.startsWith('/ws/')) {
      const rawRoom = url.pathname.slice('/ws/'.length).split('/')[0];
      const room = normalizeRoomCode(rawRoom);
      if (!room) {
        return new Response('Invalid room code', { status: 404 });
      }
      if (request.headers.get('Upgrade') !== 'websocket') {
        return new Response('Expected WebSocket upgrade', { status: 426 });
      }
      if (origin && !allowedOrigin(origin, env)) {
        return new Response('Forbidden origin', { status: 403 });
      }
      const stub = env.ROOMS.get(env.ROOMS.idFromName(room));
      const fwdUrl = new URL(request.url);
      fwdUrl.searchParams.set('__room', room);
      return stub.fetch(new Request(fwdUrl.toString(), request));
    }

    return new Response('Not found', { status: 404 });
  },
};

export class SnowbrawlRoom extends DurableObject<Env> {
  private roomName = PUBLIC_ROOM;
  private readonly snowField = new SnowFieldSim();
  private readonly menu = new SnowMenuSim();
  private readonly fighters: FighterSim[] = [];
  private readonly snowballs: SnowballSim[] = [];
  private readonly boulders: BoulderSim[] = [];
  private readonly bots = new Map<string, BotBrain>();
  private readonly menuLobbers = new Map<string, MenuLobberController>();
  private readonly players = new Map<string, RoomPlayer>();
  private readonly events: SimEvent[] = [];

  private phase: OnlinePhase = 'lobby';
  private phaseSeq = 1;
  private matchSeq = 0;
  private matchMode: OnlineMatchMode = 'story';
  private hostForceStart = false;
  private round = 1;
  private readonly teamWins: [number, number] = [0, 0];
  private lastWinner: -1 | 0 | 1 = -1;
  private roundTimeLeft = ROUND_TIME_LIMIT;
  private roundElapsed = 0;
  private roundEndTod: number | null = null;
  private phaseElapsed = 0;
  private lobbyIdleElapsed = 0;
  private lobbyTodBase = 0;
  private countdown: number | null = null;
  private roomElapsed = 0;

  private snapSeq = 0;
  private nextEntityId = 1;
  private nextPlayerSeq = 1;
  private tickTimer: ReturnType<typeof setInterval> | null = null;
  private lastTickMs = 0;

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    this.snowField.recordJournal = true;
    this.enterLobby(true);
  }

  private get isPublic(): boolean {
    return this.roomName === PUBLIC_ROOM;
  }

  private get desiredTod(): number {
    if (this.phase === 'lobby') {
      return wrapTodClock(this.lobbyTodBase + this.lobbyIdleElapsed * MENU_TOD_CYCLE_RATE);
    }
    const tStart = (Math.max(1, this.round) - 1) % TOD_PERIOD;
    if (this.phase === 'playing') {
      const progress = Math.min(1, Math.max(0, this.roundElapsed / ROUND_TIME_LIMIT));
      return wrapTodClock(tStart + progress);
    }
    const endTod = this.roundEndTod ?? tStart;
    const settleSec = Math.max(0.5, ROUND_OVER_AUTO_NEXT * 0.8);
    const p = Math.min(1, Math.max(0, this.phaseElapsed) / settleSec);
    const u = p * p * (3 - 2 * p);
    return wrapTodClock(endTod + (tStart + 1 - endTod) * u);
  }

  private getHostId(): string | null {
    let best: RoomPlayer | null = null;
    for (const p of this.players.values()) {
      if (
        !best ||
        p.joinedAt < best.joinedAt ||
        (p.joinedAt === best.joinedAt && Number(p.id) < Number(best.id))
      ) {
        best = p;
      }
    }
    return best ? best.id : null;
  }

  private countTeamHumans(team: 0 | 1): number {
    let n = 0;
    for (const p of this.players.values()) {
      if (p.team === team) n++;
    }
    return n;
  }

  private pickBalancedTeam(): 0 | 1 {
    const red = this.countTeamHumans(0);
    const blue = this.countTeamHumans(1);
    if (red <= blue && red < MAX_TEAM_HUMANS) return 0;
    if (blue < MAX_TEAM_HUMANS) return 1;
    return 0;
  }

  private sendTo(ws: WebSocket, msg: ServerMsg): void {
    try {
      ws.send(JSON.stringify(msg));
    } catch {
      // Closed socket cleaned up by webSocketClose/webSocketError
    }
  }

  private broadcast(msg: ServerMsg): void {
    const encoded = JSON.stringify(msg);
    for (const ws of this.ctx.getWebSockets()) {
      try {
        ws.send(encoded);
      } catch {
        // Ignore closing socket
      }
    }
  }

  private broadcastRoomState(): void {
    if (this.players.size === 0) return;
    this.broadcast({
      t: 'room_state',
      phaseSeq: this.phaseSeq,
      matchSeq: this.matchSeq,
      phase: this.phase,
      matchMode: this.matchMode,
      hostId: this.getHostId(),
      countdown: this.countdown !== null ? r2(this.countdown) : null,
      round: this.round,
      tod: r3(this.desiredTod),
    });
  }

  private findFighter(id: string): FighterSim | undefined {
    return this.fighters.find((f) => f.id === id);
  }

  private sculptMenuMounds(): void {
    this.snowField.applyBrush(-5.9, 3.6, 1.55, 0.92);
    this.snowField.applyBrush(-6.7, 3.0, 1.15, 0.58);

    this.snowField.applyBrush(5.9, 3.2, 1.55, 0.90);
    this.snowField.applyBrush(6.7, 3.8, 1.15, 0.56);
  }

  private lobbySpawnSpot(index: number): { x: number; z: number; yaw: number } {
    const xSlots = [0, 2.2, -1.9, 4.4, 6.6, 8.5];
    const x = xSlots[index % xSlots.length];
    return { x, z: -10.55, yaw: 0 };
  }

  private startTicker(): void {
    if (this.tickTimer !== null) return;
    this.lastTickMs = Date.now();
    this.tickTimer = setInterval(() => {
      const now = Date.now();
      const dt = Math.min(Math.max((now - this.lastTickMs) / 1000, 0.005), 0.05);
      this.lastTickMs = now;
      this.stepSimulation(dt);
      this.broadcastSnapshot();
    }, 30);
  }

  private stopTicker(): void {
    if (this.tickTimer !== null) {
      clearInterval(this.tickTimer);
      this.tickTimer = null;
    }
  }

  private enterLobby(resetSnow = true): void {
    this.phase = 'lobby';
    this.phaseSeq++;
    this.hostForceStart = false;
    this.round = 1;
    this.teamWins[0] = 0;
    this.teamWins[1] = 0;
    this.lastWinner = -1;
    this.roundTimeLeft = ROUND_TIME_LIMIT;
    this.roundElapsed = 0;
    this.roundEndTod = null;
    this.phaseElapsed = 0;
    this.lobbyIdleElapsed = 0;
    this.lobbyTodBase = 0;
    this.countdown = null;
    this.snowballs.length = 0;
    this.boulders.length = 0;
    this.events.length = 0;
    this.bots.clear();
    this.menuLobbers.clear();
    this.fighters.length = 0;
    this.menu.reset();

    if (resetSnow) {
      this.snowField.resetField();
      this.sculptMenuMounds();
    }

    let idx = 0;
    for (const p of this.players.values()) {
      p.ready = false;
      p.vote = null;
      p.wasThrowHeld = false;
      p.pendingJump = false;
      p.input = createIdleInput(p.input.aimYaw);
      const spot = this.lobbySpawnSpot(idx++);
      const fid = `p_${p.id}`;
      p.fighterId = fid;
      const f = new FighterSim(fid, p.team, true, spot.x, spot.z, spot.yaw);
      f.y = this.snowField.sampleHeightBilinear(f.x, f.z);
      this.fighters.push(f);
    }

    const redLobber = new FighterSim('menu_red', 0, false, -7.1, 3.6, Math.PI * 0.5);
    redLobber.y = this.snowField.sampleHeightBilinear(redLobber.x, redLobber.z);
    this.fighters.push(redLobber);
    this.menuLobbers.set(
      'menu_red',
      new MenuLobberController({
        homeX: -7.1,
        homeZ: 3.6,
        peekSpots: [
          [-5.3, 4.4],
          [-5.3, 2.7],
        ],
        targetId: 'menu_blue',
        seed: 701,
        initialDelay: 0.35,
      })
    );

    const blueLobber = new FighterSim('menu_blue', 1, false, 7.1, 3.2, -Math.PI * 0.5);
    blueLobber.y = this.snowField.sampleHeightBilinear(blueLobber.x, blueLobber.z);
    this.fighters.push(blueLobber);
    this.menuLobbers.set(
      'menu_blue',
      new MenuLobberController({
        homeX: 7.1,
        homeZ: 3.2,
        peekSpots: [
          [5.3, 4.0],
          [5.3, 2.3],
        ],
        targetId: 'menu_red',
        seed: 702,
        initialDelay: 1.55,
      })
    );

    if (this.players.size > 0) {
      if (resetSnow) {
        this.broadcast({ t: 'snow_full', ops: this.snowField.journal.slice() });
        this.snowField.drainPendingOps();
      }
      this.broadcastRoomState();
      this.broadcastSnapshot();
    }
  }

  private startOnlineMatch(mode: OnlineMatchMode = this.matchMode): void {
    this.matchMode = mode;
    this.hostForceStart = false;
    this.phase = 'playing';
    this.phaseSeq++;
    this.matchSeq++;
    this.round = 1;
    this.teamWins[0] = 0;
    this.teamWins[1] = 0;
    this.lastWinner = -1;
    this.roundTimeLeft = ROUND_TIME_LIMIT;
    this.roundElapsed = 0;
    this.roundEndTod = null;
    this.phaseElapsed = 0;
    this.countdown = null;
    this.snowballs.length = 0;
    this.boulders.length = 0;
    this.events.length = 0;
    this.bots.clear();
    this.menuLobbers.clear();
    this.fighters.length = 0;
    this.snowField.resetField();

    const slotZ = [0, -4.0, 4.0];
    const redHumans: RoomPlayer[] = [];
    const blueHumans: RoomPlayer[] = [];
    if (mode === 'story') {
      for (const p of this.players.values()) {
        p.ready = false;
        p.vote = null;
        p.wasThrowHeld = false;
        p.pendingJump = false;
        if (redHumans.length < MAX_TEAM_HUMANS) {
          p.team = 0;
          redHumans.push(p);
        } else {
          p.team = 1;
          blueHumans.push(p);
        }
      }
    } else {
      for (const p of this.players.values()) {
        p.ready = false;
        p.vote = null;
        p.wasThrowHeld = false;
        p.pendingJump = false;
        if (p.team === 0 && redHumans.length < MAX_TEAM_HUMANS) redHumans.push(p);
        else if (p.team === 1 && blueHumans.length < MAX_TEAM_HUMANS) blueHumans.push(p);
        else if (redHumans.length < MAX_TEAM_HUMANS) {
          p.team = 0;
          redHumans.push(p);
        } else {
          p.team = 1;
          blueHumans.push(p);
        }
      }
    }

    // Spawn 3v3: humans on their chosen team slots, bots filling open slots
    for (let i = 0; i < MAX_TEAM_HUMANS; i++) {
      const slotId = `r${i + 1}`;
      const human = redHumans[i];
      const f = new FighterSim(slotId, 0, Boolean(human), -6.8, slotZ[i], Math.PI * 0.5);
      f.y = this.snowField.sampleHeightBilinear(f.x, f.z);
      this.fighters.push(f);
      if (human) {
        human.fighterId = slotId;
      } else {
        this.bots.set(slotId, new BotBrain(slotId, i + 1));
      }
    }

    const stage = mode === 'story' ? STORY_STAGES[Math.min(Math.max(0, this.round - 1), STORY_STAGES.length - 1)] : null;
    const enemyCount = stage ? stage.enemies.length : MAX_TEAM_HUMANS;
    for (let i = 0; i < enemyCount && i < MAX_TEAM_HUMANS; i++) {
      const slotId = `b${i + 1}`;
      const human = blueHumans[i];
      const spec = stage?.enemies[i];
      const baseZ = enemyCount === 1 ? 0 : slotZ[i];
      const xPos = enemyCount === 1 ? 7.0 : 6.8;
      const f = new FighterSim(slotId, 1, Boolean(human), xPos, baseZ + (spec?.zOffset ?? 0), -Math.PI * 0.5);
      if (mode === 'story' && !human && spec) {
        f.setArchetype(spec.archetype, spec.variant ?? 0);
      }
      f.y = this.snowField.sampleHeightBilinear(f.x, f.z);
      this.fighters.push(f);
      if (human) {
        human.fighterId = slotId;
      } else {
        this.bots.set(slotId, new BotBrain(slotId, i + 4));
      }
    }

    this.broadcast({ t: 'snow_full', ops: this.snowField.journal.slice() });
    this.snowField.drainPendingOps();
    this.broadcastRoomState();
    this.broadcastSnapshot();
  }

  private startNextRound(): void {
    if (this.phase !== 'round_over') return;
    this.round++;
    this.phase = 'playing';
    this.phaseSeq++;
    this.roundTimeLeft = ROUND_TIME_LIMIT;
    this.roundElapsed = 0;
    this.roundEndTod = null;
    this.phaseElapsed = 0;
    this.lastWinner = -1;
    this.snowballs.length = 0;
    this.boulders.length = 0;
    this.events.length = 0;
    if (this.matchMode === 'story') {
      const stage = STORY_STAGES[Math.min(Math.max(0, this.round - 1), STORY_STAGES.length - 1)];
      for (let i = 0; i < MAX_TEAM_HUMANS; i++) {
        const enemy = this.fighters.find((ft) => ft.id === `b${i + 1}`);
        if (enemy && !enemy.isHuman) {
          enemy.setArchetype(stage.enemies[i]?.archetype ?? 'kid');
        }
      }
    }
    for (const f of this.fighters) {
      f.revive(this.snowField);
    }
    for (const bot of this.bots.values()) {
      bot.resetForRound();
    }
    this.broadcastRoomState();
  }

  private countStanding(team: 0 | 1): number {
    let n = 0;
    for (const f of this.fighters) {
      if (f.team === team && !f.isOutOfRound()) n++;
    }
    return n;
  }

  private endRound(winner: -1 | 0 | 1): void {
    const tStart = (Math.max(1, this.round) - 1) % TOD_PERIOD;
    this.roundEndTod = tStart + Math.min(1, Math.max(0, this.roundElapsed / ROUND_TIME_LIMIT));
    this.lastWinner = winner;
    if (winner === 0 || winner === 1) {
      this.teamWins[winner]++;
    }
    for (const f of this.fighters) {
      f.cancelPacking();
      f.stopRolling(this.snowField, true);
      if (winner >= 0 && f.team === winner && !f.knockedOut) {
        f.celebrating = true;
      }
    }
    this.phaseElapsed = 0;
    const seriesDone = this.teamWins[0] >= 2 || this.teamWins[1] >= 2 || this.round >= MAX_ROUNDS;
    this.phase = seriesDone ? 'match_over' : 'round_over';
    this.phaseSeq++;
    this.broadcastRoomState();
  }

  private stepSimulation(dt: number): void {
    this.roomElapsed += dt;

    const emit = (ev: SimEvent): void => {
      if (this.events.length < 64) this.events.push(ev);
    };

    const cb: StepCallbacks = {
      emit,
      spawnSnowball: (owner: FighterSim, launch: ThrowLaunchData) => {
        this.snowballs.push(new SnowballSim(this.nextEntityId++, owner.id, owner.team, launch));
      },
      spawnBoulder: (owner: FighterSim, bx: number, by: number, bz: number, dx: number, dz: number, radius: number) => {
        this.boulders.push(new BoulderSim(this.nextEntityId++, owner.id, owner.team, bx, by, bz, dx, dz, radius));
      },
    };

    const playerByFighter = new Map<string, RoomPlayer>();
    for (const p of this.players.values()) {
      playerByFighter.set(p.fighterId, p);
    }

    for (const f of this.fighters) {
      let inp: FighterInput;
      if (f.isHuman) {
        const pl = playerByFighter.get(f.id);
        if (pl) {
          inp = pl.pendingJump ? { ...pl.input, jumpPressed: true } : pl.input;
          pl.pendingJump = false;
        } else {
          inp = createIdleInput(f.aimYaw);
        }
      } else if (this.phase === 'lobby') {
        const ml = this.menuLobbers.get(f.id);
        inp = ml ? ml.step(dt, f, this.fighters) : createIdleInput(f.aimYaw);
      } else if (this.phase === 'playing') {
        const bot = this.bots.get(f.id);
        inp = bot ? bot.step(dt, f, this.snowField, this.fighters) : createIdleInput(f.aimYaw);
      } else {
        inp = createIdleInput(f.aimYaw);
      }

      f.warmupMode = this.phase === 'lobby';
      f.step(dt, inp, this.snowField, cb);

      if (this.phase === 'lobby') {

        const player = playerByFighter.get(f.id);
        if (player) {
          const throwNow = Boolean(inp.throwHeld && !inp.rollHeld && !f.rolling);
          if (throwNow && !player.wasThrowHeld && this.lobbyIdleElapsed >= 0.35) {
            const word = this.menu.findWordAt(f.x, f.z);
            if (word === 'Story' || word === 'Versus') {
              const pickedMode: OnlineMatchMode = word === 'Story' ? 'story' : 'versus';
              player.vote = pickedMode;
              if (player.id === this.getHostId()) {
                // Host stepping onto Story/Versus & throwing starts the match directly without waiting for guests
                const modeChanged = this.matchMode !== pickedMode;
                this.matchMode = pickedMode;
                this.hostForceStart = true;
                if (this.countdown === null || modeChanged) {
                  this.countdown = this.players.size <= 1 ? 0.5 : 1.5;
                  this.broadcastRoomState();
                }
              }
            }
          }
          player.wasThrowHeld = throwNow;
        }
      }
    }

    if (this.phase === 'playing') {
      stepYetiPredation(dt, this.fighters, this.snowField, emit);
    }

    for (const ball of this.snowballs) {
      ball.step(dt, this.snowField, this.fighters, emit);
    }
    for (const boulder of this.boulders) {
      boulder.step(dt, this.snowField, this.fighters, emit);
    }

    for (let i = this.snowballs.length - 1; i >= 0; i--) {
      if (!this.snowballs[i].alive) this.snowballs.splice(i, 1);
    }
    for (let i = this.boulders.length - 1; i >= 0; i--) {
      if (!this.boulders[i].alive) this.boulders.splice(i, 1);
    }

    if (this.phase === 'lobby') {
      this.lobbyIdleElapsed += dt;
      if (this.players.size > 0) {
        if (!this.hostForceStart) {
          let storyVotes = 0;
          let versusVotes = 0;
          for (const p of this.players.values()) {
            if (p.vote === 'story') storyVotes++;
            else if (p.vote === 'versus') versusVotes++;
          }

          if (storyVotes === this.players.size) {
            this.matchMode = 'story';
            if (this.countdown === null) {
              this.countdown = this.players.size <= 1 ? 0.5 : 1.5;
            }
          } else if (versusVotes === this.players.size) {
            this.matchMode = 'versus';
            if (this.countdown === null) {
              this.countdown = this.players.size <= 1 ? 0.5 : 1.5;
            }
          } else {
            this.countdown = null;
          }
        }

        if (this.countdown !== null) {
          this.countdown = Math.max(0, this.countdown - dt);
          if (this.countdown <= 0) {
            this.startOnlineMatch(this.matchMode);
          }
        }
      } else {
        this.countdown = null;
      }
      return;
    }

    if (this.phase === 'playing') {
      this.roundTimeLeft = Math.max(0, this.roundTimeLeft - dt);
      this.roundElapsed += dt;
      const redAlive = this.countStanding(0);
      const blueAlive = this.countStanding(1);
      if (redAlive === 0 || blueAlive === 0 || this.roundTimeLeft <= 0) {
        const winner: -1 | 0 | 1 = redAlive > blueAlive ? 0 : blueAlive > redAlive ? 1 : -1;
        this.endRound(winner);
      }
      return;
    }

    this.phaseElapsed += dt;
    if (this.phase === 'round_over' && this.phaseElapsed >= ROUND_OVER_AUTO_NEXT) {
      this.startNextRound();
    } else if (this.phase === 'match_over' && this.phaseElapsed >= MATCH_OVER_AUTO_LOBBY) {
      this.enterLobby(true);
    }
  }

  private buildSnapshot(includePendingSnowAndEvents = true): NetWorldSnap {
    const players: NetPlayerInfo[] = [];
    for (const p of this.players.values()) {
      players.push({
        id: p.id,
        name: p.name,
        team: p.team,
        fighterId: p.fighterId,
        ready: p.ready,
        vote: p.vote,
        ack: p.lastInputSeq,
      });
    }

    const fighters: NetFighterSnap[] = this.fighters.map((f) => ({
      id: f.id,
      t: f.team,
      h: f.isHuman ? 1 : 0,
      x: r3(f.x),
      y: r3(f.y),
      z: r3(f.z),
      yw: r3(f.yaw),
      ay: r3(f.aimYaw),
      vx: r2(f.vx),
      vy: r2(f.vy),
      vz: r2(f.vz),
      gd: f.grounded ? 1 : 0,
      ht: f.hitsTaken,
      am: f.snowballs,
      pk: r2(f.getPackProgress()),
      rl: r2(f.rollRadius),
      rs: r2(f.rollSpinRad),
      rw: r2(f.rollWobbleTime),
      bd: f.building ? 1 : 0,
      st: r2(f.stunLeft),
      ko: f.knockedOut ? 1 : 0,
      fy: r2(f.fallYaw),
      hf: r2(f.hitFlashLeft),
      cb: f.capturedByBoulderId,
      cs: f.captureSlot,
      cl: f.celebrating ? 1 : 0,
      wu: f.isWindingUp() ? 1 : 0,
      cg: r2(f.getThrowCharge()),
      tc: f.throwCount,
      pc: f.packStartCounter,
      lw: f.lastThrowWasWoundUp ? 1 : 0,
      ar: encodeArchetype(f.archetype),
      tv: f.textureVariant,
      hm: f.hitsToKnockout,
      ye: f.yetiEatingTargetId ? 1 : 0,
      yet: r2(f.yetiEatTimer),
      eb: f.eatenByYetiId ? 1 : 0,
      eo: f.eatenOut ? 1 : 0,
      es: r2(f.eatenShrink),
    }));

    const balls: NetBallSnap[] = this.snowballs.map((b) => ({
      id: b.id,
      o: b.ownerId,
      t: b.team,
      x: r3(b.x),
      y: r3(b.y),
      z: r3(b.z),
      vx: r2(b.vx),
      vy: r2(b.vy),
      vz: r2(b.vz),
    }));

    const boulders: NetBoulderSnap[] = this.boulders.map((b) => ({
      id: b.id,
      o: b.ownerId,
      t: b.team,
      x: r3(b.x),
      y: r3(b.y),
      z: r3(b.z),
      dx: r3(b.dirX),
      dz: r3(b.dirZ),
      r: r2(b.radius),
      sr: r2(b.spinRad),
    }));

    const snowOps: SnowEditOp[] = includePendingSnowAndEvents ? this.snowField.drainPendingOps() : [];
    const events: SimEvent[] =
      includePendingSnowAndEvents && this.events.length > 0 ? this.events.splice(0, this.events.length) : [];

    return {
      seq: ++this.snapSeq,
      phaseSeq: this.phaseSeq,
      matchSeq: this.matchSeq,
      room: this.roomName,
      isPublic: this.isPublic,
      hostId: this.getHostId(),
      phase: this.phase,
      matchMode: this.matchMode,
      round: this.round,
      wins: [this.teamWins[0], this.teamWins[1]],
      timeLeft: r2(this.roundTimeLeft),
      lastWinner: this.lastWinner,
      tod: r3(this.desiredTod),
      countdown: this.countdown !== null ? r2(this.countdown) : null,
      roomElapsed: r2(this.roomElapsed),
      players,
      fighters,
      balls,
      boulders,
      snowOps: snowOps.length > 0 ? snowOps : undefined,
      events: events.length > 0 ? events : undefined,
    };
  }

  private broadcastSnapshot(): void {
    if (this.players.size === 0) return;
    const snap = this.buildSnapshot(true);
    this.broadcast({ t: 'snap', snap });
  }

  private attachNewPlayer(ws: WebSocket, name: string): void {
    if (this.players.size >= MAX_ROOM_PLAYERS) {
      this.sendTo(ws, { t: 'error', code: 'ROOM_FULL', message: 'Room is full (6/6 players).' });
      try {
        ws.close(4000, 'Room full');
      } catch {
        // Ignore
      }
      return;
    }

    const playerId = String(this.nextPlayerSeq++);
    const joinedAt = Date.now();
    let team = this.pickBalancedTeam();
    let fighterId = '';

    if (this.phase === 'lobby') {
      const spot = this.lobbySpawnSpot(this.players.size);
      fighterId = `p_${playerId}`;
      const f = new FighterSim(fighterId, team, true, spot.x, spot.z, spot.yaw);
      f.y = this.snowField.sampleHeightBilinear(f.x, f.z);
      this.fighters.push(f);
    } else {
      // No spectators: take over a bot slot immediately on Red or Blue (Story prefers Red co-op)
      let candidate =
        this.matchMode === 'story'
          ? this.fighters.find((f) => !f.isHuman && f.team === 0) ?? this.fighters.find((f) => !f.isHuman)
          : this.fighters.find((f) => !f.isHuman && f.team === team) ?? this.fighters.find((f) => !f.isHuman);
      if (candidate) {
        team = candidate.team === 0 ? 0 : 1;
        fighterId = candidate.id;
        candidate.isHuman = true;
        this.bots.delete(candidate.id);
        if (candidate.knockedOut) {
          candidate.revive(this.snowField);
        }
      } else {
        fighterId = `p_${playerId}`;
        const spot = this.lobbySpawnSpot(0);
        const f = new FighterSim(fighterId, team, true, spot.x, spot.z, spot.yaw);
        f.y = this.snowField.sampleHeightBilinear(f.x, f.z);
        this.fighters.push(f);
      }
    }

    const player: RoomPlayer = {
      id: playerId,
      name,
      team,
      fighterId,
      ready: false,
      vote: null,
      wasThrowHeld: false,
      pendingJump: false,
      joinedAt,
      input: createIdleInput(team === 0 ? Math.PI * 0.5 : -Math.PI * 0.5),
      lastInputSeq: -1,
    };
    this.players.set(playerId, player);
    ws.serializeAttachment({ playerId, joinedAt } satisfies WsAttachment);

    this.startTicker();
    const snap = this.buildSnapshot(false);
    this.sendTo(ws, {
      t: 'welcome',
      playerId,
      room: this.roomName,
      isPublic: this.isPublic,
      hostId: this.getHostId(),
      snowOps: this.snowField.journal.slice(),
      snap,
    });
    this.broadcastSnapshot();
  }

  private detachPlayer(ws: WebSocket): void {
    const att = ws.deserializeAttachment() as WsAttachment | null;
    if (!att?.playerId) return;
    const wasHost = att.playerId === this.getHostId();
    const player = this.players.get(att.playerId);
    if (!player) return;
    this.players.delete(att.playerId);

    const fighter = this.findFighter(player.fighterId);
    if (fighter) {
      if (this.phase === 'lobby') {
        const idx = this.fighters.indexOf(fighter);
        if (idx >= 0) this.fighters.splice(idx, 1);
      } else {
        // Convert departed human fighter back to AI bot cleanly mid-match
        fighter.isHuman = false;
        const botSeed = Number(att.playerId) || 7;
        this.bots.set(fighter.id, new BotBrain(fighter.id, botSeed));
      }
    }

    if (this.players.size === 0) {
      this.stopTicker();
      this.enterLobby(true);
      return;
    }

    if (wasHost && this.phase === 'lobby' && this.hostForceStart) {
      this.hostForceStart = false;
      this.countdown = null;
    }

    this.broadcastRoomState();
    this.broadcastSnapshot();
  }

  async fetch(request: Request): Promise<Response> {
    const url = new URL(request.url);
    const paramRoom = url.searchParams.get('__room');
    if (paramRoom) {
      this.roomName = paramRoom;
    }
    const name = cleanPlayerName(url.searchParams.get('name'));

    const pair = new WebSocketPair();
    const client = pair[0];
    const server = pair[1];
    this.ctx.acceptWebSocket(server);
    this.attachNewPlayer(server, name);

    return new Response(null, { status: 101, webSocket: client });
  }

  async webSocketMessage(ws: WebSocket, message: string | ArrayBuffer): Promise<void> {
    if (typeof message !== 'string' || message.length > 2048) return;
    let parsed: ClientMsg;
    try {
      parsed = JSON.parse(message) as ClientMsg;
    } catch {
      return;
    }
    if (!parsed || typeof parsed.t !== 'string') return;

    if (parsed.t === 'ping') {
      this.sendTo(ws, { t: 'pong', c: Number(parsed.c) || 0, s: Date.now() });
      return;
    }

    const att = ws.deserializeAttachment() as WsAttachment | null;
    const player = att?.playerId ? this.players.get(att.playerId) : undefined;
    if (!player) return;
    if (this.players.size > 0 && this.tickTimer === null) {
      this.startTicker();
    }

    if (parsed.t === 'i') {
      const seq = Number(parsed.seq) | 0;
      if (seq < player.lastInputSeq) return;
      player.lastInputSeq = seq;
      const jp = Boolean(parsed.jp);
      if (jp) player.pendingJump = true;
      player.input = {
        moveX: clamp(parsed.mx, -1, 1),
        moveZ: clamp(parsed.mz, -1, 1),
        aimYaw: Number.isFinite(parsed.ay) ? parsed.ay : 0,
        hasAim: Boolean(parsed.ha),
        turnInput: clamp(parsed.ti, -1, 1),
        jumpPressed: jp,
        throwHeld: Boolean(parsed.th),
        rollHeld: Boolean(parsed.rh),
        packHeld: Boolean(parsed.ph),
        buildHeld: Boolean(parsed.bh),
      };
      return;
    }

    if (parsed.t === 'name') {
      player.name = cleanPlayerName(parsed.name);
      return;
    }

    if (parsed.t === 'team' && this.phase === 'lobby') {
      const nextTeam: 0 | 1 = parsed.team === 0 ? 0 : 1;
      if (player.team !== nextTeam && this.countTeamHumans(nextTeam) < MAX_TEAM_HUMANS) {
        player.team = nextTeam;
        const f = this.findFighter(player.fighterId);
        if (f) {
          f.team = nextTeam;
        }
      }
      return;
    }

    if (parsed.t === 'ready' && this.phase === 'lobby') {
      player.ready = Boolean(parsed.ready);
      return;
    }

    if (parsed.t === 'vote' && this.phase === 'lobby') {
      player.vote = parsed.mode === 'story' || parsed.mode === 'versus' ? parsed.mode : null;
      return;
    }

    if (parsed.t === 'start' && this.phase === 'lobby') {
      if (player.id === this.getHostId()) {
        const nextMode: OnlineMatchMode =
          parsed.mode === 'story' || parsed.mode === 'versus' ? parsed.mode : this.matchMode;
        const modeChanged = this.matchMode !== nextMode;
        this.matchMode = nextMode;
        player.vote = nextMode;
        this.hostForceStart = true;
        if (this.countdown === null || modeChanged) {
          this.countdown = this.players.size <= 1 ? 0.5 : 1.5;
          this.broadcastRoomState();
          this.broadcastSnapshot();
        }
      }
      return;
    }

    if (parsed.t === 'lobby' || parsed.t === 'return_to_menu') {
      if (player.id === this.getHostId()) {
        this.enterLobby(true);
      }
      return;
    }

    if (parsed.t === 'rematch') {
      if (player.id === this.getHostId()) {
        if (this.phase === 'round_over') {
          this.startNextRound();
        } else if (this.phase === 'match_over') {
          this.startOnlineMatch(this.matchMode);
        }
      }
    }
  }

  async webSocketClose(ws: WebSocket): Promise<void> {
    this.detachPlayer(ws);
  }

  async webSocketError(ws: WebSocket): Promise<void> {
    this.detachPlayer(ws);
  }
}
