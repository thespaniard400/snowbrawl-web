import { createIdleInput, FighterInput, FighterSim, SimEvent, StepCallbacks, ThrowLaunchData } from './fighter';
import { BoulderSim, SnowballSim } from './projectiles';
import { SnowFieldSim } from './snowField';

/**
 * Pure-TS authoritative gameplay container for Phase 2 (practice / couch co-op arena).
 */
export class GameWorld {
  readonly field: SnowFieldSim;
  readonly fighters: FighterSim[] = [];
  readonly snowballs: SnowballSim[] = [];
  readonly boulders: BoulderSim[] = [];
  readonly events: SimEvent[] = [];

  coopMode = false;
  autoReviveSeconds = 3.5;
  private nextEntityId = 1;

  constructor(field = new SnowFieldSim()) {
    this.field = field;
    // P1 Red on screen-right (-X), P2 Blue on screen-left (+X) matching ArenaCam framing
    this.fighters.push(new FighterSim('p1', 0, true, -5.0, -1.5, Math.PI * 0.5));
    this.fighters.push(new FighterSim('p2', 1, false, 5.0, 1.5, -Math.PI * 0.5));
  }

  getFighter(id: string): FighterSim | undefined {
    return this.fighters.find((f) => f.id === id);
  }

  setCoopMode(enabled: boolean): void {
    this.coopMode = enabled;
    const p2 = this.getFighter('p2');
    if (p2) {
      p2.isHuman = enabled;
    }
  }

  reviveAll(): void {
    for (const f of this.fighters) {
      f.revive(this.field);
    }
    this.snowballs.length = 0;
    this.boulders.length = 0;
  }

  resetAll(): void {
    this.field.resetField();
    this.reviveAll();
    this.events.length = 0;
  }

  step(dt: number, inputs: Record<string, FighterInput>): void {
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

    for (const f of this.fighters) {
      const inp = inputs[f.id] ?? createIdleInput(f.aimYaw);
      f.step(clampedDt, inp, this.field, cb);
      if (this.autoReviveSeconds > 0 && f.knockedOut && f.capturedByBoulderId === null && f.koTimer >= this.autoReviveSeconds) {
        f.revive(this.field);
      }
    }

    for (const ball of this.snowballs) {
      ball.step(clampedDt, this.field, this.fighters, emit);
    }
    for (let i = this.snowballs.length - 1; i >= 0; i--) {
      if (!this.snowballs[i].alive) this.snowballs.splice(i, 1);
    }

    for (const boulder of this.boulders) {
      boulder.step(clampedDt, this.field, this.fighters, emit);
    }
    for (let i = this.boulders.length - 1; i >= 0; i--) {
      if (!this.boulders[i].alive) this.boulders.splice(i, 1);
    }
  }

  drainEvents(): SimEvent[] {
    if (this.events.length === 0) return [];
    const out = this.events.slice();
    this.events.length = 0;
    return out;
  }
}
