import { createIdleInput, FighterInput, FighterSim, SimEvent } from '../sim/fighter';
import {
  cleanPlayerName,
  ClientMsg,
  NetBallSnap,
  NetBoulderSnap,
  NetFighterSnap,
  NetWorldSnap,
  normalizeRoomCode,
  OnlineMatchMode,
  PUBLIC_ROOM,
  ServerMsg,
} from '../sim/netProtocol';
import { BoulderSim, SnowballSim } from '../sim/projectiles';
import { SnowFieldSim } from '../sim/snowField';

export type OnlineConnStatus = 'disconnected' | 'connecting' | 'connected' | 'error';

const NAME_STORAGE_KEY = 'snowbrawl_name_v1';

export function getStoredPlayerName(): string {
  try {
    const q = new URLSearchParams(window.location.search).get('name');
    if (q) {
      const cleaned = cleanPlayerName(q);
      if (cleaned) {
        window.localStorage.setItem(NAME_STORAGE_KEY, cleaned);
        return cleaned;
      }
    }
    return cleanPlayerName(window.localStorage.getItem(NAME_STORAGE_KEY) || '');
  } catch {
    return 'Kid';
  }
}

export function savePlayerName(raw: string): string {
  const cleaned = cleanPlayerName(raw);
  try {
    window.localStorage.setItem(NAME_STORAGE_KEY, cleaned);
  } catch {
    // Ignore
  }
  return cleaned;
}

export function resolveServerWsBase(): string {
  const envUrl = (import.meta as ImportMeta & { env?: Record<string, string | undefined> }).env?.VITE_MP_URL;
  if (envUrl) return envUrl.replace(/\/+$/, '');
  const isDev = Boolean((import.meta as ImportMeta & { env?: { DEV?: boolean } }).env?.DEV);
  if (isDev) {
    return `ws://${window.location.hostname}:8788`;
  }
  return 'wss://snowbrawl-mp.jorgecereijo.com';
}

export function resolveServerHttpBase(): string {
  const ws = resolveServerWsBase();
  if (ws.startsWith('wss://')) return 'https://' + ws.slice(6);
  if (ws.startsWith('ws://')) return 'http://' + ws.slice(5);
  return ws;
}

/**
 * Pure presentation-layer adapter for syncing remote/authoritative snapshots from
 * Cloudflare Durable Object `SnowbrawlRoom` into local `SnowFieldSim`, `FighterSim`,
 * `SnowballSim`, `BoulderSim`, and `SimEvent` queues.
 */
export class OnlineClient {
  status: OnlineConnStatus = 'disconnected';
  lastError = '';
  room: string | null = null;
  isPublic = true;
  localPlayerId: string | null = null;
  localFighterId: string | null = null;
  hostId: string | null = null;
  pingMs = 0;
  latestSnap: NetWorldSnap | null = null;

  private ws: WebSocket | null = null;
  private inputSeq = 0;
  private lastSendAtMs = 0;
  private prevInputKey = '';
  private pingTimer: ReturnType<typeof setInterval> | null = null;

  private readonly pendingEvents: SimEvent[] = [];
  private readonly simFighters = new Map<string, FighterSim>();
  private readonly simBalls = new Map<number, SnowballSim>();
  private readonly simBoulders = new Map<number, BoulderSim>();
  private snowFieldRef: SnowFieldSim | null = null;

  onStatusChange?: () => void;
  onSnap?: (snap: NetWorldSnap) => void;

  bindSnowField(field: SnowFieldSim): void {
    this.snowFieldRef = field;
  }

  get isConnected(): boolean {
    return this.status === 'connected' && this.ws !== null && this.ws.readyState === WebSocket.OPEN;
  }

  get isHost(): boolean {
    return Boolean(this.localPlayerId && this.hostId && this.localPlayerId === this.hostId);
  }

  async createPrivateRoom(): Promise<string> {
    const res = await fetch(`${resolveServerHttpBase()}/api/room`, { method: 'POST' });
    if (!res.ok) {
      throw new Error(`Room creation failed (${res.status})`);
    }
    const data = (await res.json()) as { code?: string };
    const code = normalizeRoomCode(data.code);
    if (!code || code === PUBLIC_ROOM) {
      throw new Error('Server returned invalid room code');
    }
    return code;
  }

  connect(rawRoom: string, rawName: string): void {
    this.disconnect();
    const room = normalizeRoomCode(rawRoom) ?? PUBLIC_ROOM;
    const name = savePlayerName(rawName);
    this.room = room;
    this.isPublic = room === PUBLIC_ROOM;
    this.status = 'connecting';
    this.lastError = '';
    this.onStatusChange?.();

    const wsUrl = `${resolveServerWsBase()}/ws/${encodeURIComponent(room)}?name=${encodeURIComponent(name)}`;
    let ws: WebSocket;
    try {
      ws = new WebSocket(wsUrl);
    } catch (err) {
      this.status = 'error';
      this.lastError = String(err);
      this.onStatusChange?.();
      return;
    }

    this.ws = ws;
    ws.addEventListener('open', () => {
      this.pingTimer = setInterval(() => {
        this.send({ t: 'ping', c: Date.now() });
      }, 4000);
      this.send({ t: 'ping', c: Date.now() });
    });

    ws.addEventListener('message', (ev) => {
      if (typeof ev.data !== 'string') return;
      let msg: ServerMsg;
      try {
        msg = JSON.parse(ev.data) as ServerMsg;
      } catch {
        return;
      }
      this.handleServerMsg(msg);
    });

    ws.addEventListener('close', (ev) => {
      const wasError = ev.code >= 4000;
      if (wasError && ev.reason) {
        this.lastError = ev.reason;
      }
      this.cleanupSocketOnly();
      this.status = wasError ? 'error' : 'disconnected';
      this.onStatusChange?.();
    });

    ws.addEventListener('error', () => {
      this.lastError = 'Could not reach multiplayer server.';
      this.status = 'error';
      this.onStatusChange?.();
    });
  }

  private cleanupSocketOnly(): void {
    if (this.pingTimer !== null) {
      clearInterval(this.pingTimer);
      this.pingTimer = null;
    }
    if (this.ws) {
      try {
        this.ws.close();
      } catch {
        // Ignore
      }
      this.ws = null;
    }
    this.localPlayerId = null;
    this.localFighterId = null;
    this.hostId = null;
    this.latestSnap = null;
    this.simFighters.clear();
    this.simBalls.clear();
    this.simBoulders.clear();
    this.pendingEvents.length = 0;
  }

  disconnect(): void {
    this.cleanupSocketOnly();
    this.status = 'disconnected';
    this.room = null;
    this.lastError = '';
    this.onStatusChange?.();
  }

  private send(msg: ClientMsg): void {
    if (!this.ws || this.ws.readyState !== WebSocket.OPEN) return;
    try {
      this.ws.send(JSON.stringify(msg));
    } catch {
      // Ignore transient send error
    }
  }

  private handleServerMsg(msg: ServerMsg): void {
    if (msg.t === 'pong') {
      const rtt = Math.max(0, Date.now() - msg.c);
      this.pingMs = Math.round(rtt);
      return;
    }

    if (msg.t === 'error') {
      this.lastError = msg.message;
      this.status = 'error';
      this.onStatusChange?.();
      return;
    }

    if (msg.t === 'snow_full') {
      if (this.snowFieldRef) {
        this.snowFieldRef.resetField();
        for (const op of msg.ops) {
          this.snowFieldRef.applyOp(op);
        }
      }
      return;
    }

    if (msg.t === 'welcome') {
      this.status = 'connected';
      this.localPlayerId = msg.playerId;
      this.room = msg.room;
      this.isPublic = msg.isPublic;
      this.hostId = msg.hostId;
      if (this.snowFieldRef) {
        this.snowFieldRef.resetField();
        for (const op of msg.snowOps) {
          this.snowFieldRef.applyOp(op);
        }
      }
      this.applySnap(msg.snap);
      this.onStatusChange?.();
      return;
    }

    if (msg.t === 'snap') {
      this.applySnap(msg.snap);
    }
  }

  private applySnap(snap: NetWorldSnap): void {
    this.latestSnap = snap;
    this.hostId = snap.hostId;
    const me = snap.players.find((p) => p.id === this.localPlayerId);
    this.localFighterId = me?.fighterId ?? null;

    if (snap.snowOps && this.snowFieldRef) {
      for (const op of snap.snowOps) {
        this.snowFieldRef.applyOp(op);
      }
    }

    if (snap.events && snap.events.length > 0) {
      for (const ev of snap.events) {
        if (this.pendingEvents.length < 96) {
          this.pendingEvents.push(ev);
        }
      }
    }

    this.onSnap?.(snap);
  }

  sendInput(input: FighterInput): void {
    if (!this.isConnected) return;
    const now = performance.now();
    const edgeKey = `${input.jumpPressed ? 1 : 0}${input.throwHeld ? 1 : 0}${input.rollHeld ? 1 : 0}${input.packHeld ? 1 : 0}${input.buildHeld ? 1 : 0}`;
    const hasEdge = edgeKey !== this.prevInputKey;
    if (!hasEdge && now - this.lastSendAtMs < 33) return;
    this.prevInputKey = edgeKey;
    this.lastSendAtMs = now;
    this.send({
      t: 'i',
      seq: ++this.inputSeq,
      mx: Math.round(input.moveX * 1000) / 1000,
      mz: Math.round(input.moveZ * 1000) / 1000,
      ay: Math.round(input.aimYaw * 1000) / 1000,
      ha: input.hasAim,
      ti: Math.round(input.turnInput * 1000) / 1000,
      jp: input.jumpPressed,
      th: input.throwHeld,
      rh: input.rollHeld,
      ph: input.packHeld,
      bh: input.buildHeld,
    });
  }

  setTeam(team: 0 | 1): void {
    this.send({ t: 'team', team });
  }

  setReady(ready: boolean): void {
    this.send({ t: 'ready', ready });
  }

  setVote(mode: OnlineMatchMode | null): void {
    this.send({ t: 'vote', mode });
  }

  requestStart(mode?: OnlineMatchMode): void {
    this.send(mode ? { t: 'start', mode } : { t: 'start' });
  }

  returnToLobby(): void {
    this.send({ t: 'lobby' });
  }

  requestRematch(): void {
    this.send({ t: 'rematch' });
  }

  setName(name: string): void {
    this.send({ t: 'name', name: savePlayerName(name) });
  }

  drainEvents(): SimEvent[] {
    if (this.pendingEvents.length === 0) return [];
    return this.pendingEvents.splice(0, this.pendingEvents.length);
  }

  /**
   * Produces smoothly interpolated FighterSim, SnowballSim, BoulderSim arrays
   * compatible with existing KidRig and ProjectileRenderer.
   */
  syncRenderModels(dt: number): {
    fighters: FighterSim[];
    snowballs: SnowballSim[];
    boulders: BoulderSim[];
  } {
    const snap = this.latestSnap;
    if (!snap) {
      return { fighters: [], snowballs: [], boulders: [] };
    }

    const alpha = Math.min(1, dt * 18);
    const liveFighterIds = new Set<string>();
    const fightersOut: FighterSim[] = [];

    for (const nf of snap.fighters) {
      liveFighterIds.add(nf.id);
      let f = this.simFighters.get(nf.id);
      if (!f) {
        f = new FighterSim(nf.id, nf.t, nf.h === 1, nf.x, nf.z, nf.yw);
        f.y = nf.y;
        this.simFighters.set(nf.id, f);
      } else {
        const jumpDist = Math.hypot(nf.x - f.x, nf.z - f.z);
        if (jumpDist > 3.5) {
          f.x = nf.x;
          f.y = nf.y;
          f.z = nf.z;
          f.yaw = nf.yw;
        } else {
          f.x += (nf.x - f.x) * alpha;
          f.y += (nf.y - f.y) * alpha;
          f.z += (nf.z - f.z) * alpha;
          let dyaw = nf.yw - f.yaw;
          while (dyaw > Math.PI) dyaw -= Math.PI * 2;
          while (dyaw < -Math.PI) dyaw += Math.PI * 2;
          f.yaw += dyaw * alpha;
        }
      }
      applyNetFighterFields(f, nf);
      fightersOut.push(f);
    }
    for (const id of this.simFighters.keys()) {
      if (!liveFighterIds.has(id)) this.simFighters.delete(id);
    }

    const liveBallIds = new Set<number>();
    const ballsOut: SnowballSim[] = [];
    for (const nb of snap.balls) {
      liveBallIds.add(nb.id);
      let b = this.simBalls.get(nb.id);
      if (!b) {
        b = new SnowballSim(nb.id, nb.o, nb.t, {
          originX: nb.x,
          originY: nb.y,
          originZ: nb.z,
          velX: nb.vx,
          velY: nb.vy,
          velZ: nb.vz,
        });
        this.simBalls.set(nb.id, b);
      } else {
        b.x += (nb.x - b.x) * Math.min(1, dt * 24);
        b.y += (nb.y - b.y) * Math.min(1, dt * 24);
        b.z += (nb.z - b.z) * Math.min(1, dt * 24);
        b.vx = nb.vx;
        b.vy = nb.vy;
        b.vz = nb.vz;
      }
      ballsOut.push(b);
    }
    for (const id of this.simBalls.keys()) {
      if (!liveBallIds.has(id)) this.simBalls.delete(id);
    }

    const liveBoulderIds = new Set<number>();
    const bouldersOut: BoulderSim[] = [];
    for (const nb of snap.boulders) {
      liveBoulderIds.add(nb.id);
      let b = this.simBoulders.get(nb.id);
      if (!b) {
        b = new BoulderSim(nb.id, nb.o, nb.t, nb.x, nb.y, nb.z, nb.dx, nb.dz, nb.r);
        b.spinRad = nb.sr;
        this.simBoulders.set(nb.id, b);
      } else {
        b.x += (nb.x - b.x) * Math.min(1, dt * 22);
        b.y += (nb.y - b.y) * Math.min(1, dt * 22);
        b.z += (nb.z - b.z) * Math.min(1, dt * 22);
        b.radius = nb.r;
        b.spinRad = nb.sr;
      }
      bouldersOut.push(b);
    }
    for (const id of this.simBoulders.keys()) {
      if (!liveBoulderIds.has(id)) this.simBoulders.delete(id);
    }

    return { fighters: fightersOut, snowballs: ballsOut, boulders: bouldersOut };
  }
}

function applyNetFighterFields(f: FighterSim, nf: NetFighterSnap): void {
  f.team = nf.t;
  f.isHuman = nf.h === 1;
  f.aimYaw = nf.ay;
  f.vx = nf.vx;
  f.vz = nf.vz;
  f.hitsTaken = nf.ht;
  f.snowballs = nf.am;
  f.packing = nf.pk > 0;
  f.currentPackTime = 0.8;
  f.packProgressElapsed = nf.pk * 0.8;
  f.rolling = nf.rl > 0;
  f.rollRadius = nf.rl;
  f.rollSpinRad = nf.rs;
  f.rollWobbleTime = nf.rw;
  f.building = nf.bd === 1;
  f.stunLeft = nf.st;
  f.knockedOut = nf.ko === 1;
  f.fallYaw = nf.fy;
  f.hitFlashLeft = nf.hf;
  f.capturedByBoulderId = nf.cb;
  f.captureSlot = nf.cs;
  f.celebrating = nf.cl === 1;
  f.isChargingThrow = nf.wu === 1;
  f.chargeElapsed = nf.wu === 1 ? f.tapThreshold + nf.cg * f.chargeTime : 0;
  f.throwCount = nf.tc;
  f.packStartCounter = nf.pc;
  f.lastThrowWasWoundUp = nf.lw === 1;
  void createIdleInput;
  void (0 as unknown as NetBallSnap);
  void (0 as unknown as NetBoulderSnap);
}
