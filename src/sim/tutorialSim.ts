import { createIdleInput, FighterInput, FighterSim, SimEvent } from './fighter';
import { BoulderSim, SnowballSim } from './projectiles';
import { SnowFieldSim } from './snowField';

export type TutorialStageId = 'move' | 'reload' | 'throw' | 'lob' | 'build' | 'boulder';

export interface TutorialMoveTarget {
  id: string;
  label: string;
  x: number;
  z: number;
  hit: boolean;
}

export interface TutorialStateView {
  stageIndex: number;
  stageCount: 6;
  stageId: TutorialStageId;
  celebrating: boolean;
  completed: boolean;
  moveTargets: readonly TutorialMoveTarget[];
  stageChangeSeq: number;
  wallResetSeq: number;
  statusHint: string | null;
}

const STAGE_ORDER: readonly TutorialStageId[] = ['move', 'reload', 'throw', 'lob', 'build', 'boulder'];

/**
 * Pure-TS 6-stage interactive How To Play simulation controller:
 * 0. Move (UP / DOWN / LEFT / RIGHT targets)
 * 1. Reload snowballs (pack to 3)
 * 2. Throw snowball (1-hit KO on exposed CPU)
 * 3. Lob over snow fort (movement locked behind large fort)
 * 4. Build snow fort (movement locked in center, 3 CPUs throw from front arc)
 * 5. Giant snow boulder smash (3 full-width walls that auto-reset on miss)
 */
export class TutorialSim {
  stageIndex = 0;
  readonly stageCount = 6 as const;
  celebrating = false;
  completed = false;
  stageChangeSeq = 0;
  wallResetSeq = 0;
  statusHint: string | null = null;
  buildGapHit = false;
  moveTargets: TutorialMoveTarget[] = [];

  private celebrateTimer = 0;
  private emptyAmmoTimer = 0;
  private boulderResetTimer = 0;
  private sawBoulderAttempt = false;
  private stageWallsEditSeq = 0;
  private buildElapsed = 0;
  private readonly cpuThrowTimers = new Map<string, number>();
  private readonly cpuTapFrames = new Map<string, boolean>();

  get stageId(): TutorialStageId {
    return STAGE_ORDER[Math.min(STAGE_ORDER.length - 1, Math.max(0, this.stageIndex))];
  }

  getView(): TutorialStateView {
    return {
      stageIndex: this.stageIndex,
      stageCount: this.stageCount,
      stageId: this.stageId,
      celebrating: this.celebrating,
      completed: this.completed,
      moveTargets: this.moveTargets,
      stageChangeSeq: this.stageChangeSeq,
      wallResetSeq: this.wallResetSeq,
      statusHint: this.statusHint,
    };
  }

  start(
    field: SnowFieldSim,
    fighters: FighterSim[],
    snowballs: SnowballSim[],
    boulders: BoulderSim[]
  ): void {
    this.stageIndex = 0;
    this.completed = false;
    this.celebrating = false;
    this.celebrateTimer = 0;
    this.setupStage(0, field, fighters, snowballs, boulders);
  }

  restartCurrentStage(
    field: SnowFieldSim,
    fighters: FighterSim[],
    snowballs: SnowballSim[],
    boulders: BoulderSim[]
  ): void {
    this.setupStage(this.stageIndex, field, fighters, snowballs, boulders);
  }

  skipStage(
    field: SnowFieldSim,
    fighters: FighterSim[],
    snowballs: SnowballSim[],
    boulders: BoulderSim[]
  ): void {
    if (this.stageIndex < this.stageCount - 1) {
      this.setupStage(this.stageIndex + 1, field, fighters, snowballs, boulders);
    } else {
      this.completed = true;
      this.celebrating = false;
      const p1 = fighters.find((f) => f.id === 'p1');
      if (p1) p1.celebrating = true;
    }
  }

  private setupStage(
    index: number,
    field: SnowFieldSim,
    fighters: FighterSim[],
    snowballs: SnowballSim[],
    boulders: BoulderSim[]
  ): void {
    this.stageIndex = Math.min(STAGE_ORDER.length - 1, Math.max(0, index));
    this.celebrating = false;
    this.completed = false;
    this.celebrateTimer = 0;
    this.emptyAmmoTimer = 0;
    this.boulderResetTimer = 0;
    this.sawBoulderAttempt = false;
    this.statusHint = null;
    this.buildGapHit = false;
    this.buildElapsed = 0;
    this.cpuThrowTimers.clear();
    this.cpuTapFrames.clear();
    this.moveTargets = [];

    field.resetField();
    snowballs.length = 0;
    boulders.length = 0;
    fighters.length = 0;

    const sid = this.stageId;
    if (sid === 'move') {
      const p1 = new FighterSim('p1', 0, true, 0, -2.5, 0);
      p1.snowballs = 0;
      p1.y = field.sampleHeightBilinear(p1.x, p1.z);
      fighters.push(p1);
      // Camera looks North (+Z), so +X is screen-left and -X is screen-right
      this.moveTargets = [
        { id: 'up', label: 'UP', x: 0, z: 0.9, hit: false },
        { id: 'down', label: 'DOWN', x: 0, z: -5.9, hit: false },
        { id: 'left', label: 'LEFT', x: 3.6, z: -2.5, hit: false },
        { id: 'right', label: 'RIGHT', x: -3.6, z: -2.5, hit: false },
      ];
    } else if (sid === 'reload') {
      const p1 = new FighterSim('p1', 0, true, 0, -5.2, 0);
      p1.snowballs = 0;
      p1.y = field.sampleHeightBilinear(p1.x, p1.z);
      const cpu = new FighterSim('tut_cpu', 1, false, 0, 5.4, Math.PI);
      cpu.hitsToKnockout = 1;
      cpu.y = field.sampleHeightBilinear(cpu.x, cpu.z);
      fighters.push(p1, cpu);
    } else if (sid === 'throw') {
      const p1 = new FighterSim('p1', 0, true, 0, -5.2, 0);
      p1.snowballs = 3;
      p1.y = field.sampleHeightBilinear(p1.x, p1.z);
      const cpu = new FighterSim('tut_cpu', 1, false, 0, 4.8, Math.PI);
      cpu.hitsToKnockout = 1;
      cpu.y = field.sampleHeightBilinear(cpu.x, cpu.z);
      fighters.push(p1, cpu);
    } else if (sid === 'lob') {
      // Wide tall snow fort in the middle requiring an arc lob over cover
      field.raiseWall(-6.0, 0.4, 6.0, 0.4, 0.28, 0.65, 2.35, 2.35, 1);
      const p1 = new FighterSim('p1', 0, true, 0, -5.2, 0);
      p1.snowballs = 3;
      p1.y = field.sampleHeightBilinear(p1.x, p1.z);
      const cpu = new FighterSim('tut_cpu', 1, false, 0, 4.0, Math.PI);
      cpu.hitsToKnockout = 1;
      cpu.y = field.sampleHeightBilinear(cpu.x, cpu.z);
      fighters.push(p1, cpu);
    } else if (sid === 'build') {
      // Player centered with feet locked; 3 Blue CPUs surround the front semicircle throwing flat heaters
      const p1 = new FighterSim('p1', 0, true, 0, -1.0, 0);
      p1.snowballs = 0;
      p1.hitsToKnockout = 99;
      p1.y = field.sampleHeightBilinear(p1.x, p1.z);
      const spawns: Array<{ id: string; x: number; z: number; delay: number }> = [
        { id: 'tut_cpu_l', x: 6.4, z: 3.4, delay: 3.0 },
        { id: 'tut_cpu_c', x: 0, z: 6.6, delay: 3.6 },
        { id: 'tut_cpu_r', x: -6.4, z: 3.4, delay: 4.2 },
      ];
      fighters.push(p1);
      for (const s of spawns) {
        const yaw = Math.atan2(p1.x - s.x, p1.z - s.z);
        const cpu = new FighterSim(s.id, 1, false, s.x, s.z, yaw);
        cpu.hitsToKnockout = 1;
        cpu.y = field.sampleHeightBilinear(cpu.x, cpu.z);
        fighters.push(cpu);
        this.cpuThrowTimers.set(s.id, s.delay);
        this.cpuTapFrames.set(s.id, false);
      }
      this.moveTargets = [
        { id: 'tut_cpu_l', label: 'WALL', x: 1.2, z: -0.18, hit: false },
        { id: 'tut_cpu_c', label: 'WALL', x: 0.0, z: 0.45, hit: false },
        { id: 'tut_cpu_r', label: 'WALL', x: -1.2, z: -0.18, hit: false },
      ];
    } else if (sid === 'boulder') {
      this.sculptBoulderWalls(field);
      const p1 = new FighterSim('p1', 0, true, 0, -6.5, 0);
      p1.snowballs = 0;
      p1.y = field.sampleHeightBilinear(p1.x, p1.z);
      const cpu = new FighterSim('tut_cpu', 1, false, 0, 9.2, Math.PI);
      cpu.hitsToKnockout = 1;
      cpu.y = field.sampleHeightBilinear(cpu.x, cpu.z);
      fighters.push(p1, cpu);
    }

    this.stageChangeSeq++;
  }

  private sculptBoulderWalls(field: SnowFieldSim): void {
    field.raiseWall(-12.0, 2.2, 12.0, 2.2, 0.22, 0.5, 1.65, 1.65, 1);
    field.raiseWall(-12.0, 4.4, 12.0, 4.4, 0.22, 0.5, 1.65, 1.65, 1);
    field.raiseWall(-12.0, 6.6, 12.0, 6.6, 0.22, 0.5, 1.65, 1.65, 1);
    this.stageWallsEditSeq = field.editSeq;
  }

  filterPlayerInput(raw: FighterInput): FighterInput {
    const sid = this.stageId;
    if (this.celebrating || this.completed) {
      return createIdleInput(raw.aimYaw);
    }
    const out: FighterInput = { ...raw };
    if (sid === 'move') {
      out.throwHeld = false;
      out.rollHeld = false;
      out.packHeld = false;
      out.buildHeld = false;
    } else if (sid === 'reload') {
      out.throwHeld = false;
      out.rollHeld = false;
      out.buildHeld = false;
    } else if (sid === 'throw') {
      out.rollHeld = false;
      out.buildHeld = false;
    } else if (sid === 'lob') {
      // Lock movement behind fort so player focuses on lobbing over cover
      out.moveX = 0;
      out.moveZ = 0;
      out.jumpPressed = false;
      out.rollHeld = false;
      out.buildHeld = false;
    } else if (sid === 'build') {
      // Lock movement in center while player builds curved snow cover across front arc
      out.moveX = 0;
      out.moveZ = 0;
      out.jumpPressed = false;
      out.throwHeld = false;
      out.packHeld = false;
      out.rollHeld = false;
    } else if (sid === 'boulder') {
      out.throwHeld = false;
      out.packHeld = false;
      out.buildHeld = false;
    }
    return out;
  }

  getCpuInput(cpu: FighterSim, dt: number, fighters: readonly FighterSim[]): FighterInput {
    if (this.stageId !== 'build' || this.celebrating || this.completed) {
      return createIdleInput(cpu.aimYaw);
    }
    const p1 = fighters.find((f) => f.id === 'p1');
    if (!p1) return createIdleInput(cpu.aimYaw);

    cpu.snowballs = 3;
    const out = createIdleInput(Math.atan2(p1.x - cpu.x, p1.z - cpu.z));
    out.hasAim = true;

    if (this.cpuTapFrames.get(cpu.id)) {
      this.cpuTapFrames.set(cpu.id, false);
      out.throwHeld = false;
      return out;
    }

    const nextTimer = (this.cpuThrowTimers.get(cpu.id) ?? 2.4) - dt;
    if (nextTimer <= 0) {
      out.throwHeld = true;
      this.cpuTapFrames.set(cpu.id, true);
      this.cpuThrowTimers.set(cpu.id, 2.4);
    } else {
      this.cpuThrowTimers.set(cpu.id, nextTimer);
    }
    return out;
  }

  private triggerClear(p1: FighterSim | undefined, durationSec: number, emit: (ev: SimEvent) => void): void {
    const isFinal = this.stageIndex >= this.stageCount - 1;
    this.celebrating = true;
    this.celebrateTimer = durationSec;
    this.statusHint = null;
    if (p1) {
      p1.cancelPacking();
      p1.isChargingThrow = false;
      p1.chargeElapsed = 0;
      p1.celebrating = true;
    }
    emit({ type: 'tutorial_clear', stage: this.stageIndex, isFinal });
  }

  step(
    dt: number,
    field: SnowFieldSim,
    fighters: FighterSim[],
    snowballs: SnowballSim[],
    boulders: BoulderSim[],
    emit: (ev: SimEvent) => void
  ): void {
    if (this.completed) return;
    const p1 = fighters.find((f) => f.id === 'p1');
    const cpu = fighters.find((f) => f.id === 'tut_cpu');

    if (this.celebrating) {
      this.celebrateTimer -= dt;
      if (this.celebrateTimer <= 0) {
        if (this.stageIndex < this.stageCount - 1) {
          this.setupStage(this.stageIndex + 1, field, fighters, snowballs, boulders);
        } else {
          this.celebrating = false;
          this.completed = true;
          if (p1) p1.celebrating = true;
        }
      }
      return;
    }

    const sid = this.stageId;
    if (sid === 'move' && p1) {
      for (const tgt of this.moveTargets) {
        if (tgt.hit) continue;
        if (Math.hypot(p1.x - tgt.x, p1.z - tgt.z) <= 1.25) {
          tgt.hit = true;
          emit({ type: 'tutorial_step', x: tgt.x, z: tgt.z });
        }
      }
      if (this.moveTargets.length > 0 && this.moveTargets.every((t) => t.hit)) {
        this.triggerClear(p1, 1.35, emit);
      }
      return;
    }

    if (sid === 'reload' && p1) {
      if (p1.snowballs >= p1.maxSnowballs) {
        this.triggerClear(p1, 1.35, emit);
      }
      return;
    }

    if ((sid === 'throw' || sid === 'lob') && p1 && cpu) {
      if (cpu.knockedOut) {
        this.triggerClear(p1, 1.7, emit);
        return;
      }
      const noBallsAirborne = snowballs.length === 0;
      if (p1.snowballs <= 0 && !p1.packing && noBallsAirborne) {
        this.emptyAmmoTimer += dt;
        const limit = sid === 'lob' ? 0.9 : 1.2;
        if (this.emptyAmmoTimer >= limit) {
          p1.snowballs = p1.maxSnowballs;
          this.emptyAmmoTimer = 0;
        }
      } else {
        this.emptyAmmoTimer = 0;
      }
      return;
    }

    if (sid === 'build' && p1) {
      this.buildElapsed += dt;
      if (p1.hitsTaken > 0) {
        p1.hitsTaken = 0;
        this.buildGapHit = true;
      }
      for (const b of snowballs) {
        if (b.alive || !b.ownerId.startsWith('tut_cpu_')) continue;
        const distToP1 = Math.hypot(b.x - p1.x, b.z - p1.z);
        if (distToP1 > p1.capsuleRadius + 0.35 && field.sampleHeightBilinear(b.x, b.z) > 0.35) {
          const tgt = this.moveTargets.find((t) => t.id === b.ownerId);
          if (tgt && !tgt.hit) {
            tgt.hit = true;
            this.buildGapHit = false;
            emit({ type: 'tutorial_step', x: b.x, z: b.z });
          }
        }
      }
      if (this.moveTargets.length > 0 && this.moveTargets.every((t) => t.hit)) {
        this.triggerClear(p1, 1.7, emit);
      }
      return;
    }

    if (sid === 'boulder' && p1 && cpu) {
      if (cpu.knockedOut || cpu.capturedByBoulderId !== null) {
        p1.stopRolling(null, false);
        this.triggerClear(p1, 1.8, emit);
        return;
      }

      if (boulders.length > 0 || p1.stunLeft > 0 || field.editSeq !== this.stageWallsEditSeq) {
        this.sawBoulderAttempt = true;
      }

      if (this.sawBoulderAttempt && !p1.rolling && boulders.length === 0) {
        this.boulderResetTimer += dt;
        if (this.boulderResetTimer >= 1.0) {
          this.boulderResetTimer = 0;
          this.sawBoulderAttempt = false;
          field.resetField();
          this.sculptBoulderWalls(field);
          snowballs.length = 0;
          boulders.length = 0;
          if (p1.z > 0.6) {
            p1.x = 0;
            p1.z = -6.5;
            p1.yaw = 0;
            p1.aimYaw = 0;
          }
          p1.vx = 0;
          p1.vz = 0;
          p1.vy = 0;
          p1.stunLeft = 0;
          p1.y = field.sampleHeightBilinear(p1.x, p1.z);
          cpu.y = field.sampleHeightBilinear(cpu.x, cpu.z);
          this.wallResetSeq++;
          this.statusHint = 'ROLL BIGGER TO BREAK ALL 3 WALLS!';
        }
      } else {
        this.boulderResetTimer = 0;
      }
    }
  }
}
