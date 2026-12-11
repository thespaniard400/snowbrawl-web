import { createIdleInput, FighterInput, FighterSim } from './fighter';
import { SeededRng } from './rng';

export type MenuLobberState = 'duck' | 'peek' | 'charge' | 'pack' | 'return';

export interface MenuLobberConfig {
  homeX: number;
  homeZ: number;
  peekSpots: readonly [readonly [number, number], readonly [number, number]];
  targetId: string;
  seed: number;
  initialDelay: number;
}

function wrapAngle(a: number): number {
  let r = (a + Math.PI) % (Math.PI * 2);
  if (r < 0) r += Math.PI * 2;
  return r - Math.PI;
}

/**
 * Pure-TS ambient controller for playful Red/Blue kids lobbing snowballs across
 * the start menu from behind flanking snow mounds without stepping onto the carved words.
 */
export class MenuLobberController {
  private readonly cfg: MenuLobberConfig;
  private readonly rng: SeededRng;

  private state: MenuLobberState = 'duck';
  private timer: number;
  private stateElapsed = 0;
  private chargeDur = 0.95;
  private peekIdx = 0;
  private aimJitter = 0;

  capturedByBoulderId: number | null = null;
  knockedOutTimer = 0;
  readonly knockedOutDuration = 1.2;

  constructor(cfg: MenuLobberConfig) {
    this.cfg = cfg;
    this.rng = new SeededRng(cfg.seed);
    this.timer = cfg.initialDelay;
  }

  step(dt: number, self: FighterSim, fighters: readonly FighterSim[]): FighterInput {
    this.capturedByBoulderId = self.capturedByBoulderId;
    if (self.knockedOut) {
      if (self.capturedByBoulderId === null) {
        this.knockedOutTimer += dt;
      } else {
        this.knockedOutTimer = 0;
      }
      this.state = 'return';
      this.stateElapsed = 0;
      return createIdleInput(self.aimYaw);
    }
    this.knockedOutTimer = 0;

    const rival = fighters.find((f) => f.id === this.cfg.targetId);
    const rx = rival ? rival.x - self.x : -self.x;
    const rz = rival ? rival.z - self.z : 0;
    const targetYaw = Math.atan2(rx, rz);

    const out = createIdleInput(wrapAngle(targetYaw + this.aimJitter));
    out.hasAim = true;

    this.stateElapsed += dt;

    if (this.state === 'return') {
      const dx = this.cfg.homeX - self.x;
      const dz = this.cfg.homeZ - self.z;
      const d = Math.hypot(dx, dz);
      if (d > 0.35) {
        out.moveX = (dx / d) * 0.92;
        out.moveZ = (dz / d) * 0.92;
        out.aimYaw = Math.atan2(dx, dz);
        if (d > 1.8 && Math.floor(this.stateElapsed * 1.35) > Math.floor((this.stateElapsed - dt) * 1.35)) {
          out.jumpPressed = true;
        }
        return out;
      }
      this.state = 'duck';
      this.stateElapsed = 0;
      this.timer = this.rng.uniform(0.35, 0.75);
      return out;
    }

    // Refill snowball pouch behind cover when empty
    if (this.state !== 'charge' && this.state !== 'pack' && self.snowballs <= 0) {
      this.state = 'pack';
      this.stateElapsed = 0;
    }

    if (this.state === 'pack') {
      const [hx, hz] = this.cfg.homeX !== undefined ? [this.cfg.homeX, this.cfg.homeZ] : [self.x, self.z];
      const dx = hx - self.x;
      const dz = hz - self.z;
      const d = Math.hypot(dx, dz);
      if (d > 0.3) {
        out.moveX = dx / d;
        out.moveZ = dz / d;
      } else {
        // Turn away from the center slightly while packing so the scoop stays behind cover
        out.aimYaw = wrapAngle(targetYaw + Math.PI * 0.15);
        out.packHeld = true;
      }
      if (self.snowballs >= 3) {
        this.state = 'duck';
        this.stateElapsed = 0;
        this.timer = this.rng.uniform(0.35, 0.75);
      }
      return out;
    }

    if (this.state === 'duck') {
      const dx = this.cfg.homeX - self.x;
      const dz = this.cfg.homeZ - self.z;
      const d = Math.hypot(dx, dz);
      if (d > 1.2) {
        this.state = 'return';
        this.stateElapsed = 0;
        out.moveX = (dx / d) * 0.92;
        out.moveZ = (dz / d) * 0.92;
        return out;
      }
      if (d > 0.28) {
        out.moveX = dx / d;
        out.moveZ = dz / d;
      }
      this.timer -= dt;
      if (this.timer <= 0) {
        this.state = 'peek';
        this.stateElapsed = 0;
        this.peekIdx = (this.peekIdx + 1) % 2;
        this.aimJitter = this.rng.uniform(-0.09, 0.09);
      }
      return out;
    }

    if (this.state === 'peek') {
      const [px, pz] = this.cfg.peekSpots[this.peekIdx];
      const dx = px - self.x;
      const dz = pz - self.z;
      const d = Math.hypot(dx, dz);
      if (d > 0.25 && this.stateElapsed < 1.8) {
        out.moveX = dx / d;
        out.moveZ = dz / d;
      } else {
        this.state = 'charge';
        this.stateElapsed = 0;
        this.chargeDur = this.rng.uniform(0.85, 1.08);
      }
      return out;
    }

    // 'charge': hold LMB cleanly to arc a lofty lob over the menu, then release to throw
    if (this.stateElapsed < this.chargeDur) {
      out.throwHeld = true;
      return out;
    }

    // Releasing throwHeld for 1 step launches the charged lob, then duck back behind cover
    out.throwHeld = false;
    this.state = 'duck';
    this.stateElapsed = 0;
    this.timer = this.rng.uniform(0.9, 1.7);
    return out;
  }
}
