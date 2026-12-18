import { BotBrain } from './botBrain';
import { createIdleInput, FighterInput, FighterSim, SimEvent, StepCallbacks, stepYetiPredation, ThrowLaunchData } from './fighter';
import { MenuLobberController } from './menuLobber';
import { BoulderSim, SnowballSim } from './projectiles';
import { SnowFieldSim } from './snowField';
import { SnowMenuSim, SnowMenuWordId } from './snowMenu';
import { resolveStoryStage, STORY_STAGES, StoryStageDef } from './storyStages';
import { TutorialSim } from './tutorialSim';

export type GameMode = 'menu' | 'story' | 'versus' | 'practice' | 'tutorial';
export type MatchPhase = 'menu' | 'playing' | 'round_over' | 'match_over';

export interface TownInteractionTarget {
  handleHits(
    snowballs: SnowballSim[],
    boulders: BoulderSim[],
    field: SnowFieldSim,
    emit: (ev: SimEvent) => void,
    fighters?: readonly FighterSim[]
  ): void;
}

/**
 * Pure-TS authoritative match, roster, bot, snow-menu, and gameplay simulation container.
 * Ports Source/Snowbrawl/SnowGameMode + SnowGameState rules into headless TS.
 */
export class GameWorld {
  readonly field: SnowFieldSim;
  readonly menu = new SnowMenuSim();
  readonly fighters: FighterSim[] = [];
  readonly snowballs: SnowballSim[] = [];
  readonly boulders: BoulderSim[] = [];
  readonly events: SimEvent[] = [];
  readonly bots = new Map<string, BotBrain>();
  readonly tutorial = new TutorialSim();
  private readonly menuLobbers = new Map<string, MenuLobberController>();

  mode: GameMode = 'menu';
  matchPhase: MatchPhase = 'menu';
  coopMode = false;

  // Best-of-3 round tracking & Story stage tracking
  round = 1;
  storyStageIndex = 0;
  readonly maxRounds = 3;
  readonly teamWins: [number, number] = [0, 0];
  lastRoundWinner: -1 | 0 | 1 = -1;
  readonly roundTimeLimit = 120;
  roundTimeLeft = 120;
  roundElapsed = 0;
  phaseElapsed = 0;
  roundEndTod = 0;
  autoReviveSeconds = 3.5;

  private nextEntityId = 1;
  private pendingMenuAction: 'HowToPlay' | 'Settings' | 'Invite' | null = null;

  consumePendingMenuAction(): 'HowToPlay' | 'Settings' | 'Invite' | null {
    const act = this.pendingMenuAction;
    this.pendingMenuAction = null;
    return act;
  }

  constructor(field = new SnowFieldSim(), initialMode: GameMode = 'menu') {
    this.field = field;
    this.startMode(initialMode);
  }

  get activeStoryStage(): StoryStageDef {
    return STORY_STAGES[this.storyStageIndex] ?? STORY_STAGES[0];
  }

  get desiredTodClock(): number {
    if (this.mode === 'menu' || this.mode === 'practice' || this.mode === 'tutorial') return 0;
    const tStart =
      this.mode === 'story' ? this.activeStoryStage.startTod % 3 : (Math.max(1, this.round) - 1) % 3;
    if (this.matchPhase === 'playing') {
      const progress = Math.min(1, Math.max(0, this.roundElapsed / this.roundTimeLimit));
      return (tStart + progress) % 3;
    }
    const endTod = Math.max(tStart, Math.min(tStart + 1, this.roundEndTod));
    const p = Math.min(1, Math.max(0, this.phaseElapsed / 3.2));
    const u = p * p * (3 - 2 * p);
    return (endTod + (tStart + 1 - endTod) * u) % 3;
  }

  get isWarmup(): boolean {
    return this.mode === 'menu';
  }

  getFighter(id: string): FighterSim | undefined {
    return this.fighters.find((f) => f.id === id);
  }

  countStanding(team: number): number {
    let n = 0;
    for (const f of this.fighters) {
      if (f.team === team && !f.isOutOfRound()) n++;
    }
    return n;
  }

  setCoopMode(enabled: boolean): void {
    this.coopMode = enabled;
    if (this.mode === 'menu') {
      const hasP2 = this.getFighter('p2');
      if (enabled && !hasP2) {
        this.fighters.push(new FighterSim('p2', 1, true, 2.2, -10.55, 0));
      } else if (!enabled && hasP2) {
        const idx = this.fighters.indexOf(hasP2);
        if (idx >= 0) this.fighters.splice(idx, 1);
      }
      return;
    }

    if (this.mode === 'practice') {
      const p2 = this.getFighter('p2');
      if (p2) p2.isHuman = enabled;
      return;
    }

    if (this.mode === 'story') {
      const r2 = this.getFighter('r2');
      if (r2) {
        r2.isHuman = enabled;
        if (enabled) this.bots.delete(r2.id);
        else this.bots.set(r2.id, new BotBrain(r2.id, 1));
      }
      return;
    }

    if (this.mode === 'versus') {
      const p2 = this.getFighter('p2');
      if (p2) {
        p2.isHuman = enabled;
        if (enabled) this.bots.delete(p2.id);
        else this.bots.set(p2.id, new BotBrain(p2.id, 3));
      }
    }
  }

  private sculptMenuMounds(): void {
    // Two playful flanking snow mounds clear of SnowBrawl (z >= 7.4), Story/Versus (|x| <= 4.7), and side fences (|x| = 12.32)
    this.field.applyBrush(-5.9, 3.6, 1.55, 0.92);
    this.field.applyBrush(-6.7, 3.0, 1.15, 0.58);

    this.field.applyBrush(5.9, 3.2, 1.55, 0.90);
    this.field.applyBrush(6.7, 3.8, 1.15, 0.56);
  }

  startStoryStage(stageOrId: number | string, resetSnowField = true): StoryStageDef {
    const resolved = resolveStoryStage(stageOrId);
    const idx = resolved
      ? resolved.index
      : Math.max(0, Math.min(STORY_STAGES.length - 1, Math.trunc(Number(stageOrId) || 0)));
    this.storyStageIndex = idx;
    this.startMode('story', resetSnowField, true);
    return this.activeStoryStage;
  }

  startMode(mode: GameMode, resetSnowField = true, keepStoryStage = false): void {
    this.mode = mode;
    if (resetSnowField) {
      this.field.resetField();
    }
    this.snowballs.length = 0;
    this.boulders.length = 0;
    this.events.length = 0;
    this.fighters.length = 0;
    this.bots.clear();
    this.menuLobbers.clear();

    if (mode === 'story') {
      if (!keepStoryStage) this.storyStageIndex = 0;
      this.round = this.activeStoryStage.stageNumber;
      this.roundEndTod = this.activeStoryStage.startTod;
    } else {
      this.storyStageIndex = 0;
      this.round = 1;
      this.roundEndTod = 0;
    }
    this.teamWins[0] = 0;
    this.teamWins[1] = 0;
    this.lastRoundWinner = -1;
    this.roundTimeLeft = this.roundTimeLimit;
    this.roundElapsed = 0;
    this.phaseElapsed = 0;

    if (mode === 'menu') {
      this.matchPhase = 'menu';
      this.pendingMenuAction = null;
      this.menu.reset();
      this.sculptMenuMounds();

      this.fighters.push(new FighterSim('p1', 0, true, 0, -10.55, 0));
      if (this.coopMode) {
        this.fighters.push(new FighterSim('p2', 1, true, 2.2, -10.55, 0));
      }

      // Two playful ambient kids peeking around the flanking mounds & lobbing snowballs across the menu
      this.fighters.push(new FighterSim('menu_red', 0, false, -7.1, 3.6, Math.PI * 0.5));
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

      this.fighters.push(new FighterSim('menu_blue', 1, false, 7.1, 3.2, -Math.PI * 0.5));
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
      return;
    }

    if (mode === 'practice') {
      this.matchPhase = 'playing';
      this.fighters.push(new FighterSim('p1', 0, true, -5.0, -1.5, Math.PI * 0.5));
      this.fighters.push(new FighterSim('p2', 1, this.coopMode, 5.0, 1.5, -Math.PI * 0.5));
      return;
    }

    if (mode === 'tutorial') {
      this.matchPhase = 'playing';
      this.tutorial.start(this.field, this.fighters, this.snowballs, this.boulders);
      return;
    }

    // Story (3v3 Co-op vs Story Stage Roster) or Versus (3v3 Red vs Blue)
    this.matchPhase = 'playing';
    this.spawnMatchRoster(mode);
  }

  private spawnMatchRoster(mode: 'story' | 'versus'): void {
    this.fighters.length = 0;
    this.bots.clear();
    const redZ = [0, -4.0, 4.0];
    const blueZ = [0, -4.0, 4.0];

    // Red team (screen-right -X facing East +X -> yaw +PI/2)
    this.fighters.push(new FighterSim('p1', 0, true, -6.8, redZ[0], Math.PI * 0.5));
    if (mode === 'story' && this.coopMode) {
      const r2 = new FighterSim('r2', 0, true, -6.8, redZ[1], Math.PI * 0.5);
      this.fighters.push(r2);
    } else {
      const r2 = new FighterSim('r2', 0, false, -6.8, redZ[1], Math.PI * 0.5);
      this.fighters.push(r2);
      this.bots.set(r2.id, new BotBrain(r2.id, 1));
    }
    const r3 = new FighterSim('r3', 0, false, -6.8, redZ[2], Math.PI * 0.5);
    this.fighters.push(r3);
    this.bots.set(r3.id, new BotBrain(r3.id, 2));

    // Blue team (screen-left +X facing West -X -> yaw -PI/2)
    const stageEnemies = mode === 'story' ? this.activeStoryStage.enemies : null;
    const enemyCount = stageEnemies ? stageEnemies.length : 3;
    const blueIds = ['p2', 'b2', 'b3'] as const;
    for (let i = 0; i < enemyCount && i < blueIds.length; i++) {
      const slotId = blueIds[i];
      const spec = stageEnemies?.[i];
      const baseZ = enemyCount === 1 ? 0 : blueZ[i];
      const zPos = baseZ + (spec?.zOffset ?? 0);
      const xPos = enemyCount === 1 ? 7.0 : 6.8;
      if (i === 0 && mode === 'versus' && this.coopMode) {
        this.fighters.push(new FighterSim(slotId, 1, true, xPos, zPos, -Math.PI * 0.5));
      } else {
        const enemy = new FighterSim(slotId, 1, false, xPos, zPos, -Math.PI * 0.5);
        if (spec) enemy.setArchetype(spec.archetype, spec.variant ?? 0);
        this.fighters.push(enemy);
        this.bots.set(enemy.id, new BotBrain(enemy.id, 3 + i));
      }
    }

    for (const f of this.fighters) {
      f.y = this.field.sampleHeightBilinear(f.x, f.z);
    }
  }

  selectMenuWord(id: SnowMenuWordId): void {
    if (id === 'Story') this.startMode('story', true);
    else if (id === 'Versus') this.startMode('versus', true);
    else if (id === 'HowToPlay') this.startMode('tutorial', true);
    else if (id === 'Settings' || id === 'Invite') {
      this.pendingMenuAction = id;
      this.menu.reset();
    }
  }

  startNextRound(): void {
    if (this.matchPhase !== 'round_over') return;
    if (this.mode === 'story') {
      if (this.lastRoundWinner === 0 && this.storyStageIndex + 1 < STORY_STAGES.length) {
        this.storyStageIndex++;
        this.field.resetField();
        this.spawnMatchRoster('story');
      } else {
        this.startStoryStage(this.activeStoryStage.id, true);
        return;
      }
      this.round = this.activeStoryStage.stageNumber;
      this.roundEndTod = this.activeStoryStage.startTod;
    } else {
      this.round++;
      this.roundEndTod = (Math.max(1, this.round) - 1) % 3;
      for (const f of this.fighters) {
        f.revive(this.field); // spawns on top of persistent snow field
      }
      for (const bot of this.bots.values()) {
        bot.resetForRound();
      }
    }
    this.matchPhase = 'playing';
    this.roundTimeLeft = this.roundTimeLimit;
    this.roundElapsed = 0;
    this.phaseElapsed = 0;
    this.lastRoundWinner = -1;
    this.snowballs.length = 0;
    this.boulders.length = 0;
  }

  reviveAll(): void {
    for (const f of this.fighters) {
      f.revive(this.field);
    }
    this.snowballs.length = 0;
    this.boulders.length = 0;
  }

  resetAll(): void {
    if (this.mode === 'story') {
      this.startStoryStage(this.activeStoryStage.id, true);
    } else if (this.mode === 'versus') {
      this.startMode('versus', true);
    } else if (this.mode === 'tutorial') {
      this.tutorial.restartCurrentStage(this.field, this.fighters, this.snowballs, this.boulders);
    } else {
      this.field.resetField();
      this.reviveAll();
    }
    this.events.length = 0;
  }

  private endRound(winner: -1 | 0 | 1): void {
    const tStart =
      this.mode === 'story' ? this.activeStoryStage.startTod % 3 : (Math.max(1, this.round) - 1) % 3;
    this.roundEndTod = tStart + Math.min(1, Math.max(0, this.roundElapsed / this.roundTimeLimit));
    this.lastRoundWinner = winner;
    if (winner === 0 || winner === 1) {
      this.teamWins[winner]++;
    }
    for (const f of this.fighters) {
      f.cancelPacking();
      f.stopRolling(this.field, true);
      if (winner >= 0 && f.team === winner && !f.knockedOut) {
        f.celebrating = true;
      }
    }
    this.phaseElapsed = 0;
    if (this.mode === 'story') {
      const wonFinalStage = winner === 0 && this.storyStageIndex + 1 >= STORY_STAGES.length;
      this.matchPhase = wonFinalStage ? 'match_over' : 'round_over';
      return;
    }
    const seriesDecided = this.teamWins[0] >= 2 || this.teamWins[1] >= 2 || this.round >= this.maxRounds;
    this.matchPhase = seriesDecided ? 'match_over' : 'round_over';
  }

  step(
    dt: number,
    humanInputs: Record<string, FighterInput>,
    townTargets: readonly TownInteractionTarget[] = []
  ): void {
    const clampedDt = Math.min(Math.max(dt, 0), 0.05);
    if (clampedDt <= 0) return;

    const emit = (ev: SimEvent): void => {
      this.events.push(ev);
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

    // Map human inputs cleanly (handles coop P2 mapped to r2 in story vs p2 in versus)
    const p2HumanInput = humanInputs['p2'];

    for (const f of this.fighters) {
      let inp: FighterInput;
      if (f.isHuman) {
        if (f.id === 'p1') {
          const rawP1 = humanInputs['p1'] ?? createIdleInput(f.aimYaw);
          inp = this.mode === 'tutorial' ? this.tutorial.filterPlayerInput(rawP1) : rawP1;
        } else {
          inp = humanInputs[f.id] ?? p2HumanInput ?? createIdleInput(f.aimYaw);
        }
      } else if (this.matchPhase === 'menu') {
        const lobber = this.menuLobbers.get(f.id);
        inp = lobber ? lobber.step(clampedDt, f, this.fighters) : createIdleInput(f.aimYaw);
      } else if (this.mode === 'tutorial') {
        inp = this.tutorial.getCpuInput(f, clampedDt, this.fighters);
      } else if (this.matchPhase === 'playing') {
        const bot = this.bots.get(f.id);
        inp = bot ? bot.step(clampedDt, f, this.field, this.fighters) : createIdleInput(f.aimYaw);
      } else {
        inp = createIdleInput(f.aimYaw);
      }

      f.warmupMode = this.isWarmup;
      f.step(clampedDt, inp, this.field, cb);

      if (!this.isWarmup && this.mode === 'practice' && this.autoReviveSeconds > 0 && f.knockedOut && f.capturedByBoulderId === null && f.koTimer >= this.autoReviveSeconds) {
        f.revive(this.field);
      }
    }

    if (this.matchPhase === 'playing') {
      stepYetiPredation(clampedDt, this.fighters, this.field, emit);
    }

    // Step projectiles & check fighters
    for (const ball of this.snowballs) {
      ball.step(clampedDt, this.field, this.fighters, emit);
    }
    for (const boulder of this.boulders) {
      boulder.step(clampedDt, this.field, this.fighters, emit);
    }

    // Check living town interactions (cars & pedestrians)
    for (const t of townTargets) {
      t.handleHits(this.snowballs, this.boulders, this.field, emit, this.fighters);
    }

    if (this.mode === 'tutorial') {
      this.tutorial.step(clampedDt, this.field, this.fighters, this.snowballs, this.boulders, emit);
      if (this.tutorial.completed) {
        this.startMode('menu', true);
        return;
      }
      for (let i = this.snowballs.length - 1; i >= 0; i--) {
        if (!this.snowballs[i].alive) this.snowballs.splice(i, 1);
      }
      for (let i = this.boulders.length - 1; i >= 0; i--) {
        if (!this.boulders[i].alive) this.boulders.splice(i, 1);
      }
      return;
    }

    for (let i = this.snowballs.length - 1; i >= 0; i--) {
      if (!this.snowballs[i].alive) this.snowballs.splice(i, 1);
    }
    for (let i = this.boulders.length - 1; i >= 0; i--) {
      if (!this.boulders[i].alive) this.boulders.splice(i, 1);
    }

    // Menu selection check (walk onto word + press Throw)
    if (this.matchPhase === 'menu') {
      const picked = this.menu.step(clampedDt, this.fighters, humanInputs);
      if (picked) {
        this.selectMenuWord(picked);
      }
      return;
    }

    // Match round timer & elimination check (Story / Versus)
    if ((this.mode === 'story' || this.mode === 'versus') && this.matchPhase === 'playing') {
      this.roundElapsed += clampedDt;
      this.roundTimeLeft = Math.max(0, this.roundTimeLeft - clampedDt);

      const redAlive = this.countStanding(0);
      const blueAlive = this.countStanding(1);
      if (redAlive === 0 || blueAlive === 0) {
        const winner: -1 | 0 | 1 = redAlive > blueAlive ? 0 : blueAlive > redAlive ? 1 : -1;
        this.endRound(winner);
      } else if (this.roundTimeLeft <= 0) {
        const winner: -1 | 0 | 1 = redAlive > blueAlive ? 0 : blueAlive > redAlive ? 1 : -1;
        this.endRound(winner);
      }
    } else if (this.matchPhase === 'round_over' || this.matchPhase === 'match_over') {
      this.phaseElapsed += clampedDt;
    }
  }

  drainEvents(): SimEvent[] {
    if (this.events.length === 0) return [];
    const out = this.events.slice();
    this.events.length = 0;
    return out;
  }
}
