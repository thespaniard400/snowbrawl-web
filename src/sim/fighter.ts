import { SnowFieldSim } from './snowField';
import { ARENA_HARD_EDGE, clampToArena, hitsTownObstacle } from './townObstacles';

export const HEATER_CHARGE = -1;

export type FighterArchetype =
  | 'kid'
  | 'snowman'
  | 'frosty'
  | 'santa'
  | 'elf_green'
  | 'elf_red'
  | 'caroler_man'
  | 'caroler_woman'
  | 'yeti';

export const FIGHTER_ARCHETYPES: readonly FighterArchetype[] = [
  'kid',
  'snowman',
  'frosty',
  'santa',
  'elf_green',
  'elf_red',
  'caroler_man',
  'caroler_woman',
  'yeti',
];

export function encodeArchetype(arch: FighterArchetype): number {
  const idx = FIGHTER_ARCHETYPES.indexOf(arch);
  return idx >= 0 ? idx : 0;
}

export function decodeArchetype(code: number | undefined): FighterArchetype {
  if (code === undefined) return 'kid';
  return FIGHTER_ARCHETYPES[code] ?? 'kid';
}

export interface FighterInput {
  moveX: number; // world XZ move intent (-1..1)
  moveZ: number;
  aimYaw: number; // radians, atan2(dx, dz), local +Z forward
  hasAim: boolean;
  turnInput: number; // -1 (A/left) .. +1 (D/right) for tank rolling
  jumpPressed: boolean;
  throwHeld: boolean; // LMB / RT
  packHeld: boolean; // Q / LB / X
  buildHeld: boolean; // E / RB
  rollHeld: boolean; // RMB / LT
  aimTargetX?: number;
  aimTargetZ?: number;
  aimDist?: number;
}

export type SimEvent =
  | { type: 'throw'; fighterId: string; x: number; y: number; z: number; wasWoundUp: boolean }
  | { type: 'pack_scoop' | 'pack_pat' | 'wall_pulse'; fighterId: string; x: number; y: number; z: number }
  | {
      type: 'footstep';
      fighterId: string;
      x: number;
      y: number;
      z: number;
      moveYaw: number;
      isLeft: boolean;
      isLocalHuman: boolean;
    }
  | {
      type: 'snow_slide';
      fighterId: string;
      prevX: number;
      prevZ: number;
      x: number;
      y: number;
      z: number;
      radius: number;
    }
  | { type: 'hit_kid'; fighterId: string; x: number; y: number; z: number; dirX: number; dirZ: number }
  | { type: 'hit_snow'; x: number; y: number; z: number; dirX: number; dirZ: number }
  | {
      type: 'burst';
      x: number;
      y: number;
      z: number;
      radius: number;
      awayX: number;
      awayZ: number;
      chunks?: number;
      speedScale?: number;
      life?: number;
    }
  | { type: 'car_hit' | 'car_horn' | 'car_skid' | 'car_crash' | 'car_pass'; x: number; y: number; z: number }
  | { type: 'tutorial_step'; x: number; z: number }
  | { type: 'tutorial_clear'; stage: number; isFinal: boolean }
  | { type: 'bowling_strike' | 'cop_warn' | 'cop_chase' | 'carol_chime' | 'yeti_grab' | 'yeti_chomp' | 'yeti_stun'; x: number; y: number; z: number };

export function createIdleInput(aimYaw = 0): FighterInput {
  return {
    moveX: 0,
    moveZ: 0,
    aimYaw,
    hasAim: false,
    turnInput: 0,
    jumpPressed: false,
    throwHeld: false,
    packHeld: false,
    buildHeld: false,
    rollHeld: false,
  };
}

function clamp(v: number, lo: number, hi: number): number {
  return v < lo ? lo : v > hi ? hi : v;
}

function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * t;
}

function wrapAngle(a: number): number {
  let r = (a + Math.PI) % (Math.PI * 2);
  if (r < 0) r += Math.PI * 2;
  return r - Math.PI;
}

function stepTowardsAngle(current: number, target: number, maxStep: number): number {
  const diff = wrapAngle(target - current);
  if (Math.abs(diff) <= maxStep) return wrapAngle(target);
  return wrapAngle(current + Math.sign(diff) * maxStep);
}

/** Matches FKidAssets::StepLength in SnowKid.h (meters). */
export function computeStepLength(speed: number): number {
  const walkClipSpeed = 1.1;
  const runClipSpeed = 3.0;
  if (speed < 2.4) {
    const r = clamp(speed / walkClipSpeed, 0.6, 1.8);
    return (speed * 1.0) / (2 * r);
  }
  const r = clamp(speed / runClipSpeed, 0.8, 1.8);
  return (speed * 0.6) / (2 * r);
}

export interface ThrowLaunchData {
  originX: number;
  originY: number;
  originZ: number;
  velX: number;
  velY: number;
  velZ: number;
}

export interface StepCallbacks {
  emit: (ev: SimEvent) => void;
  spawnSnowball: (owner: FighterSim, launch: ThrowLaunchData) => void;
  spawnBoulder: (owner: FighterSim, ballX: number, ballY: number, ballZ: number, dirX: number, dirZ: number, radius: number) => void;
}

/**
 * Pure TypeScript simulation state for a Snowbrawl kid fighter.
 * Port of Source/Snowbrawl/SnowCharacter.h/.cpp + SnowSculptComponent.h/.cpp in meters (Y-up).
 */
export class FighterSim {
  readonly id: string;
  team: number;
  isHuman: boolean;
  archetype: FighterArchetype = 'kid';
  textureVariant = 0;

  // Transform & kinematics (y = feet height)
  x = 0;
  y = 0;
  z = 0;
  vx = 0;
  vy = 0;
  vz = 0;
  yaw = 0;
  aimYaw = 0;
  grounded = true;

  // Constants (cm -> m; mutable per archetype)
  walkSpeed = 4.0;
  jumpVelocity = 5.0;
  readonly gravity = 9.8;
  capsuleRadius = 0.34;
  capsuleHeight = 1.75;
  readonly maxStepHeight = 0.4;

  // Throw tuning
  readonly tapThreshold = 0.16;
  readonly chargeTime = 1.1;
  readonly minThrowRange = 1.8;
  readonly maxThrowRange = 11.0;
  readonly minThrowElevDeg = 22;
  readonly maxThrowElevDeg = 52;
  readonly heaterSpeed = 19.0;
  readonly heaterElevDeg = 4;
  readonly coverReleaseReach = 1.7;
  readonly throwApexTime = 0.35;

  // Pack tuning
  readonly packTime = 0.8;
  readonly packChainSpeedup = 0.85;
  readonly digRadius = 0.8;
  readonly digDepth = -0.22;
  readonly digForwardOffset = 0.9;
  readonly digMaxPitDepth = 0.28;

  // Wall build tuning
  readonly wallDistance = 1.35;
  readonly wallHalfLength = 1.0;
  readonly wallHalfThickness = 0.22;
  readonly wallEdge = 0.65;
  readonly wallHeight = 2.4;
  readonly wallPulseInterval = 0.25;
  readonly wallPulseRise = 0.17;

  // Roll tuning
  readonly minRollRadius = 0.24;
  readonly maxRollRadius = 0.72;
  readonly rollDistToMax = 13.0;
  readonly rollCarveEvery = 0.6;
  readonly rollTurnRateDeg = 110;
  readonly rollBodyTurnRateDeg = 150;
  readonly rollWobbleDeg = 16;
  readonly rollTopSpeed = 1.15;
  readonly rollStartInput = 0.4;
  readonly rollRampTime = 3.0;
  readonly stunTime = 1.6;
  readonly rollMoundFrac = 0.6;
  readonly rollMoundMin = 0.3;
  readonly minLaunchRollRadius = 0.26;

  // Gameplay state
  snowballs = 3;
  readonly maxSnowballs = 3;
  hitsTaken = 0;
  hitsToKnockout = 3;
  knockedOut = false;
  fallYaw = 0;
  koTimer = 0;
  warmupMode = false;
  warmupKoTimer = 0;
  readonly warmupKoDuration = 1.0;
  readonly menuLobberKoDuration = 1.2;
  hitFlashLeft = 0;
  stunLeft = 0;
  celebrating = false;
  emptyThrowHintTimer = 0;
  throwAnimTimer = 0;

  // Aim cursor target state (world XZ on throw plane)
  aimTargetX = 0;
  aimTargetZ = 0;
  aimDist = 0;
  hasAimTarget = false;

  capturedByBoulderId: number | null = null;
  captureSlot = 0;
  arrestedByCopId: number | null = null;
  arrestedOut = false;
  yetiEatingTargetId: string | null = null;
  yetiEatTimer = 0;
  eatenByYetiId: string | null = null;
  eatenOut = false;
  eatenShrink = 0;

  // Throw state
  isChargingThrow = false;
  chargeElapsed = 0;
  throwCount = 0;
  lastThrowWasWoundUp = false;

  // Pack state
  packing = false;
  currentPackTime = 0.8;
  packProgressElapsed = 0;
  packsThisHold = 0;
  private packPatPlayed = false;
  packStartCounter = 0;

  // Build state
  building = false;
  wallPulseAccum = 0;
  wallPulseCount = 0;

  // Roll state
  rolling = false;
  rollRadius = 0;
  rollDist = 0;
  rollElapsed = 0;
  rollWobbleTime = 0;
  rollSpinRad = 0;
  private rollCarveAccum = 0;
  private lastRollX = 0;
  private lastRollZ = 0;

  // Input edge tracking
  private prevThrowHeld = false;
  private prevPredThrowHeld = false;
  private prevRollHeld = false;
  private prevJumpPressed = false;

  // Footstep / snow-slide trail tracking
  private stepDist = 0;
  private nextFootLeft = false;
  private hasSlideAnchor = false;
  private lastSlideX = 0;
  private lastSlideZ = 0;
  private slideCarveAccum = 0;

  readonly spawnX: number;
  readonly spawnZ: number;
  readonly spawnYaw: number;

  constructor(id: string, team: number, isHuman: boolean, x: number, z: number, yaw: number) {
    this.id = id;
    this.team = team;
    this.isHuman = isHuman;
    this.x = x;
    this.z = z;
    this.yaw = yaw;
    this.aimYaw = yaw;
    this.spawnX = x;
    this.spawnZ = z;
    this.spawnYaw = yaw;
  }

  isOutOfRound(): boolean {
    return this.knockedOut || this.arrestedOut || this.eatenOut;
  }

  setArchetype(arch: FighterArchetype, variant = 0): void {
    this.archetype = arch;
    this.textureVariant = variant;
    if (arch === 'frosty') {
      this.hitsToKnockout = 6;
      this.capsuleRadius = 0.62;
      this.capsuleHeight = 2.50;
      this.walkSpeed = 3.25;
      this.jumpVelocity = 4.9;
    } else if (arch === 'snowman') {
      this.hitsToKnockout = 3;
      this.capsuleRadius = 0.46;
      this.capsuleHeight = 1.70;
      this.walkSpeed = 3.55;
      this.jumpVelocity = 4.7;
    } else if (arch === 'santa') {
      this.hitsToKnockout = 6;
      this.capsuleRadius = 0.58;
      this.capsuleHeight = 2.60;
      this.walkSpeed = 3.5;
      this.jumpVelocity = 4.8;
    } else if (arch === 'elf_green' || arch === 'elf_red') {
      this.hitsToKnockout = 2;
      this.capsuleRadius = 0.33;
      this.capsuleHeight = 1.55;
      this.walkSpeed = 4.65;
      this.jumpVelocity = 5.3;
    } else if (arch === 'caroler_man' || arch === 'caroler_woman') {
      this.hitsToKnockout = 3;
      this.capsuleRadius = 0.45;
      this.capsuleHeight = arch === 'caroler_man' ? 2.42 : 2.29;
      this.walkSpeed = 3.7;
      this.jumpVelocity = 4.9;
    } else if (arch === 'yeti') {
      this.hitsToKnockout = 10;
      this.capsuleRadius = 0.78;
      this.capsuleHeight = 3.38;
      this.walkSpeed = 4.35;
      this.jumpVelocity = 5.6;
    } else {
      this.hitsToKnockout = 3;
      this.capsuleRadius = 0.34;
      this.capsuleHeight = 1.75;
      this.walkSpeed = 4.0;
      this.jumpVelocity = 5.0;
    }
  }

  get horizontalSpeed(): number {
    return Math.hypot(this.vx, this.vz);
  }

  isWindingUp(): boolean {
    return this.isChargingThrow && this.chargeElapsed >= this.tapThreshold;
  }

  getThrowCharge(): number {
    if (!this.isChargingThrow) return 0;
    const held = this.chargeElapsed - this.tapThreshold;
    return clamp(held / Math.max(this.chargeTime, 0.01), 0, 1);
  }

  getPackProgress(): number {
    if (!this.packing || this.currentPackTime <= 0) return 0;
    return clamp(this.packProgressElapsed / this.currentPackTime, 0, 1);
  }

  getRollFraction(): number {
    return clamp((this.rollRadius - this.minRollRadius) / Math.max(this.maxRollRadius - this.minRollRadius, 0.01), 0, 1);
  }

  getRollBallPosition(): { x: number; y: number; z: number } {
    const r = Math.max(this.rollRadius, this.minRollRadius);
    const fwdX = Math.sin(this.yaw);
    const fwdZ = Math.cos(this.yaw);
    const offset = this.capsuleRadius + r + 0.04;
    return {
      x: this.x + fwdX * offset,
      y: this.y + r,
      z: this.z + fwdZ * offset,
    };
  }

  computeThrow(field: SnowFieldSim, charge: number): ThrowLaunchData {
    const c = clamp(charge, 0, 1);
    const yaw = this.aimYaw;
    const fwdX = Math.sin(yaw);
    const fwdZ = Math.cos(yaw);

    // Body chest height is ~1.28 m above feet (matches Unreal actor center + 40 uu = 88 + 40 = 128 cm)
    let originX = this.x + fwdX * 0.55;
    let originZ = this.z + fwdZ * 0.55;
    let originY = this.y + 1.28;

    // Throw OUT of cover: scan 0.40..1.70 m in front; if own wall crest rises near/above hand, release above crest
    let bestH = -Number.MAX_VALUE;
    let bestD = 0.55;
    for (let d = 0.4; d <= this.coverReleaseReach + 1e-4; d += 0.2) {
      const h = field.sampleHeightBilinear(this.x + fwdX * d, this.z + fwdZ * d);
      if (h > bestH) {
        bestH = h;
        bestD = d;
      }
    }
    if (bestH + 0.25 > originY) {
      originX = this.x + fwdX * Math.max(bestD, 0.55);
      originZ = this.z + fwdZ * Math.max(bestD, 0.55);
      originY = bestH + 0.3;
    }

    if (charge < 0) {
      // Heater: flat and fast
      const he = (this.heaterElevDeg * Math.PI) / 180;
      const cosE = Math.cos(he);
      const sinE = Math.sin(he);
      return {
        originX,
        originY,
        originZ,
        velX: fwdX * cosE * this.heaterSpeed,
        velY: sinE * this.heaterSpeed,
        velZ: fwdZ * cosE * this.heaterSpeed,
      };
    }

    const elev = ((lerp(this.minThrowElevDeg, this.maxThrowElevDeg, c)) * Math.PI) / 180;
    const range = lerp(this.minThrowRange, this.maxThrowRange, c);
    const speed = Math.sqrt((range * this.gravity) / Math.max(Math.sin(2 * elev), 0.1));
    const cosE = Math.cos(elev);
    const sinE = Math.sin(elev);
    return {
      originX,
      originY,
      originZ,
      velX: fwdX * cosE * speed,
      velY: sinE * speed,
      velZ: fwdZ * cosE * speed,
    };
  }

  takeHit(dirX: number, dirZ: number, hitX: number, hitY: number, hitZ: number, emit: (ev: SimEvent) => void): void {
    if (this.knockedOut) return;
    const len = Math.hypot(dirX, dirZ) || 1;
    const nx = dirX / len;
    const nz = dirZ / len;
    const isSnowman = this.archetype === 'snowman' || this.archetype === 'frosty';
    emit({
      type: 'burst',
      x: hitX,
      y: hitY,
      z: hitZ,
      radius: isSnowman ? 0.34 : 0.14,
      awayX: -nx,
      awayZ: -nz,
      chunks: isSnowman ? 14 : 8,
      speedScale: isSnowman ? 0.55 : 0.45,
      life: 0.48,
    });
    emit({
      type: 'hit_kid',
      fighterId: this.id,
      x: hitX,
      y: hitY,
      z: hitZ,
      dirX: nx,
      dirZ: nz,
    });
    this.hitFlashLeft = 0.15;
    if (this.warmupMode) {
      this.knockOut(nx, nz, null);
      return;
    }
    this.hitsTaken++;
    if (this.hitsTaken >= this.hitsToKnockout) {
      this.knockOut(nx, nz, null);
      if (isSnowman) {
        emit({
          type: 'burst',
          x: this.x,
          y: this.y + 0.7,
          z: this.z,
          radius: 0.55,
          awayX: nx,
          awayZ: nz,
          chunks: 24,
          speedScale: 0.65,
          life: 0.65,
        });
      }
    }
  }

  /** Pushes and stuns a Yeti without capturing/rolling him up in a boulder. */
  applyBoulderPushStun(
    dirX: number,
    dirZ: number,
    pushSpeed: number,
    stunSec: number,
    damage: number,
    field: SnowFieldSim,
    emit: (ev: SimEvent) => void
  ): void {
    if (this.knockedOut || this.eatenOut) return;
    const len = Math.hypot(dirX, dirZ) || 1;
    const nx = dirX / len;
    const nz = dirZ / len;
    this.cancelPacking();
    this.setBuilding(false);
    this.stopRolling(null, false);
    this.isChargingThrow = false;
    this.chargeElapsed = 0;
    this.throwAnimTimer = 0;
    this.vx = nx * pushSpeed;
    this.vz = nz * pushSpeed;
    this.vy = 2.6;
    this.grounded = false;
    this.stunLeft = Math.max(this.stunLeft, stunSec);
    this.hitFlashLeft = 0.15;
    emit({ type: 'yeti_stun', x: this.x, y: this.y + 1.4, z: this.z });
    emit({
      type: 'burst',
      x: this.x,
      y: this.y + 1.1,
      z: this.z,
      radius: 0.52,
      awayX: nx,
      awayZ: nz,
      chunks: 22,
      speedScale: 0.75,
      life: 0.6,
    });
    this.hitsTaken += damage;
    if (!this.warmupMode && this.hitsTaken >= this.hitsToKnockout) {
      this.knockOut(nx, nz, field, emit);
    }
  }

  knockOut(dirX: number, dirZ: number, field: SnowFieldSim | null, emit?: (ev: SimEvent) => void): void {
    if (this.knockedOut) return;
    this.knockedOut = true;
    this.koTimer = 0;
    this.warmupKoTimer = this.warmupMode
      ? this.id.startsWith('menu_')
        ? this.menuLobberKoDuration
        : this.warmupKoDuration
      : 0;
    this.cancelPacking();
    this.setBuilding(false);
    this.stopRolling(field, true);
    this.isChargingThrow = false;
    this.chargeElapsed = 0;
    this.throwAnimTimer = 0;
    this.emptyThrowHintTimer = 0;
    this.vx = 0;
    this.vy = 0;
    this.vz = 0;
    this.fallYaw = Math.hypot(dirX, dirZ) > 0.01 ? Math.atan2(dirX, dirZ) : this.yaw;
    if (emit) {
      emit({
        type: 'hit_kid',
        fighterId: this.id,
        x: this.x,
        y: this.y + 0.9,
        z: this.z,
        dirX,
        dirZ,
      });
    }
  }

  setCapturedBy(boulderId: number, slot: number): void {
    this.capturedByBoulderId = boulderId;
    this.captureSlot = slot;
  }

  releaseFromBoulder(groundX: number, groundY: number, groundZ: number, dirX: number, dirZ: number): void {
    this.capturedByBoulderId = null;
    const [cx, cz] = clampToArena(groundX, groundZ, this.capsuleRadius);
    this.x = cx;
    this.y = groundY;
    this.z = cz;
    this.fallYaw = Math.atan2(dirX, dirZ);
  }

  revive(field: SnowFieldSim, atX = this.spawnX, atZ = this.spawnZ, yaw = this.spawnYaw): void {
    this.capturedByBoulderId = null;
    this.arrestedByCopId = null;
    this.arrestedOut = false;
    this.yetiEatingTargetId = null;
    this.yetiEatTimer = 0;
    this.eatenByYetiId = null;
    this.eatenOut = false;
    this.eatenShrink = 0;
    this.knockedOut = false;
    this.koTimer = 0;
    this.warmupKoTimer = 0;
    this.celebrating = false;
    this.cancelPacking();
    this.setBuilding(false);
    this.stopRolling(null, false);
    this.stunLeft = 0;
    this.hitsTaken = 0;
    this.snowballs = this.maxSnowballs;
    this.isChargingThrow = false;
    this.chargeElapsed = 0;
    this.throwAnimTimer = 0;
    this.emptyThrowHintTimer = 0;
    this.hitFlashLeft = 0;
    this.x = atX;
    this.z = atZ;
    this.y = field.sampleHeightBilinear(atX, atZ);
    this.vx = 0;
    this.vy = 0;
    this.vz = 0;
    this.yaw = yaw;
    this.aimYaw = yaw;
    this.grounded = true;
    this.hasSlideAnchor = false;
    this.slideCarveAccum = 0;
  }

  cancelPacking(): void {
    this.packsThisHold = 0;
    this.packing = false;
    this.packProgressElapsed = 0;
    this.packPatPlayed = false;
  }

  private setBuilding(on: boolean): void {
    if (this.building === on) return;
    if (on && (this.knockedOut || this.celebrating || this.packing || this.rolling || this.stunLeft > 0)) {
      return;
    }
    this.building = on;
    this.wallPulseAccum = on ? this.wallPulseInterval : 0;
  }

  private startPacking(emit: (ev: SimEvent) => void): void {
    if (this.packing || this.rolling || this.stunLeft > 0 || this.knockedOut || this.celebrating || this.snowballs >= this.maxSnowballs) {
      return;
    }
    this.setBuilding(false);
    const chain = Math.min(this.packsThisHold, 4);
    this.currentPackTime = this.packTime * Math.pow(this.packChainSpeedup, chain);
    this.packing = true;
    this.packProgressElapsed = 0;
    this.packPatPlayed = false;
    this.packStartCounter++;
    emit({ type: 'pack_scoop', fighterId: this.id, x: this.x, y: this.y, z: this.z });
  }

  private startRolling(input?: FighterInput): void {
    if (this.rolling || this.knockedOut || this.celebrating || this.stunLeft > 0) return;
    this.cancelPacking();
    this.setBuilding(false);
    this.isChargingThrow = false;
    this.chargeElapsed = 0;
    this.throwAnimTimer = 0;
    this.rolling = true;
    this.rollRadius = this.minRollRadius;
    this.rollDist = 0;
    this.rollElapsed = 0;
    this.rollCarveAccum = 0;
    this.lastRollX = this.x;
    this.lastRollZ = this.z;
    // Turn cleanly toward aim direction when starting a boulder roll
    if (input?.hasAim) {
      this.aimYaw = input.aimYaw;
    }
    this.yaw = this.aimYaw;
  }

  stopRolling(field: SnowFieldSim | null, dropPile: boolean): void {
    if (!this.rolling) return;
    if (dropPile && field) {
      const ball = this.getRollBallPosition();
      const margin = field.halfExtent - 0.35;
      const dx = clamp(ball.x, -margin, margin);
      const dz = clamp(ball.z, -margin, margin);
      field.depositBurst(dx, dz, this.rollRadius);
    }
    this.rolling = false;
    this.rollRadius = 0;
  }

  step(dt: number, input: FighterInput, field: SnowFieldSim, cb: StepCallbacks): void {
    if (this.hitFlashLeft > 0) {
      this.hitFlashLeft = Math.max(0, this.hitFlashLeft - dt);
    }
    if (this.emptyThrowHintTimer > 0) {
      this.emptyThrowHintTimer = Math.max(0, this.emptyThrowHintTimer - dt);
    }
    if (this.throwAnimTimer > 0) {
      this.throwAnimTimer = Math.max(0, this.throwAnimTimer - dt);
    }

    if (this.arrestedByCopId !== null || this.arrestedOut || this.eatenByYetiId !== null || this.eatenOut) {
      this.cancelPacking();
      this.setBuilding(false);
      this.stopRolling(null, false);
      this.isChargingThrow = false;
      this.chargeElapsed = 0;
      this.throwAnimTimer = 0;
      this.emptyThrowHintTimer = 0;
      this.vx = 0;
      this.vy = 0;
      this.vz = 0;
      this.prevThrowHeld = input.throwHeld;
      this.prevRollHeld = input.rollHeld;
      this.prevJumpPressed = input.jumpPressed;
      return;
    }

    if (this.yetiEatingTargetId !== null) {
      this.cancelPacking();
      this.setBuilding(false);
      this.stopRolling(null, false);
      this.isChargingThrow = false;
      this.chargeElapsed = 0;
      this.throwAnimTimer = 0;
      if (this.stunLeft > 0) {
        this.stunLeft = Math.max(0, this.stunLeft - dt);
      }
      this.integrateLocomotion(dt, createIdleInput(this.yaw), field);
      this.prevThrowHeld = input.throwHeld;
      this.prevRollHeld = input.rollHeld;
      this.prevJumpPressed = input.jumpPressed;
      return;
    }

    if (this.knockedOut) {
      if (this.capturedByBoulderId === null) {
        this.koTimer += dt;
        if (this.warmupKoTimer > 0) {
          this.warmupKoTimer = Math.max(0, this.warmupKoTimer - dt);
          if (this.warmupKoTimer <= 0) {
            this.revive(field, this.x, this.z, this.yaw);
            this.prevThrowHeld = input.throwHeld;
            this.prevRollHeld = input.rollHeld;
            this.prevJumpPressed = input.jumpPressed;
            return;
          }
        }
      }
      this.prevThrowHeld = input.throwHeld;
      this.prevRollHeld = input.rollHeld;
      this.prevJumpPressed = input.jumpPressed;
      return;
    }

    if (this.stunLeft > 0) {
      this.stunLeft = Math.max(0, this.stunLeft - dt);
    }

    // 1) Aim yaw & cursor target update (tank steering when rolling; pointer/stick aim otherwise)
    if (!this.rolling && !this.celebrating && this.stunLeft <= 0 && input.hasAim) {
      this.aimYaw = input.aimYaw;
      if (input.aimTargetX !== undefined && input.aimTargetZ !== undefined) {
        this.aimTargetX = input.aimTargetX;
        this.aimTargetZ = input.aimTargetZ;
        this.aimDist = input.aimDist ?? Math.hypot(input.aimTargetX - this.x, input.aimTargetZ - this.z);
        this.hasAimTarget = true;
      } else {
        this.hasAimTarget = false;
      }
    }

    // 2) Rolling start / single-button release launch (RMB / LT / ROLL)
    const botLaunchingNow = !this.isHuman && this.rolling && input.throwHeld && !this.prevThrowHeld;
    if (input.rollHeld && !this.prevRollHeld) {
      this.startRolling(input);
    } else if (!input.rollHeld && this.prevRollHeld && this.rolling && !botLaunchingNow) {
      const ball = this.getRollBallPosition();
      const r = Math.max(this.rollRadius, this.minRollRadius);
      const dirX = Math.sin(this.yaw);
      const dirZ = Math.cos(this.yaw);
      if (this.rollRadius >= this.minLaunchRollRadius) {
        cb.spawnBoulder(this, ball.x, ball.y, ball.z, dirX, dirZ, r);
        this.stopRolling(null, false);
      } else {
        cb.emit({
          type: 'burst',
          x: ball.x,
          y: ball.y,
          z: ball.z,
          radius: r,
          awayX: dirX,
          awayZ: dirZ,
          chunks: 8,
          speedScale: 0.45,
          life: 0.4,
        });
        this.stopRolling(field, true);
      }
    }
    this.prevRollHeld = input.rollHeld;

    // 3) Build edge & pulses (E / RB)
    const canBuild = input.buildHeld && !this.rolling && !this.celebrating && !this.packing && this.stunLeft <= 0;
    this.setBuilding(canBuild);
    if (this.building) {
      this.wallPulseAccum += dt;
      while (this.wallPulseAccum >= this.wallPulseInterval) {
        this.wallPulseAccum -= this.wallPulseInterval;
        const fwdX = Math.sin(this.aimYaw);
        const fwdZ = Math.cos(this.aimYaw);
        const acrossX = -fwdZ;
        const acrossZ = fwdX;
        const cx = this.x + fwdX * this.wallDistance;
        const cz = this.z + fwdZ * this.wallDistance;
        field.raiseWall(
          cx - acrossX * this.wallHalfLength,
          cz - acrossZ * this.wallHalfLength,
          cx + acrossX * this.wallHalfLength,
          cz + acrossZ * this.wallHalfLength,
          this.wallHalfThickness,
          this.wallEdge,
          this.wallHeight,
          this.wallHeight * this.wallPulseRise,
          1
        );
        this.wallPulseCount++;
        cb.emit({ type: 'wall_pulse', fighterId: this.id, x: this.x, y: this.y, z: this.z });
      }
    }

    // 4) Pack hold / chain (Q / LB / X)
    if (input.packHeld && !this.rolling && !this.celebrating && this.stunLeft <= 0) {
      if (!this.packing && this.snowballs < this.maxSnowballs) {
        this.startPacking(cb.emit);
      }
    } else if (!input.packHeld) {
      this.packsThisHold = 0;
    }

    if (this.packing) {
      this.packProgressElapsed += dt;
      if (!this.packPatPlayed && this.packProgressElapsed >= this.currentPackTime * 0.55) {
        this.packPatPlayed = true;
        cb.emit({ type: 'pack_pat', fighterId: this.id, x: this.x, y: this.y, z: this.z });
      }
      if (this.packProgressElapsed >= this.currentPackTime) {
        const fwdX = Math.sin(this.aimYaw);
        const fwdZ = Math.cos(this.aimYaw);
        field.carveSafe(
          this.x - fwdX * this.digForwardOffset,
          this.z - fwdZ * this.digForwardOffset,
          this.digRadius,
          this.digDepth,
          this.digMaxPitDepth
        );
        this.snowballs = Math.min(this.snowballs + 1, this.maxSnowballs);
        this.packing = false;
        this.packProgressElapsed = 0;
        if (input.packHeld) {
          this.packsThisHold++;
          if (this.snowballs < this.maxSnowballs) {
            this.startPacking(cb.emit);
          }
        } else {
          this.packsThisHold = 0;
        }
      }
    }

    // 5) Throw / Bot boulder launch (LMB / RT)
    if (this.rolling) {
      this.isChargingThrow = false;
      this.chargeElapsed = 0;
      if (botLaunchingNow) {
        const ball = this.getRollBallPosition();
        const r = Math.max(this.rollRadius, this.minRollRadius);
        const dirX = Math.sin(this.yaw);
        const dirZ = Math.cos(this.yaw);
        cb.spawnBoulder(this, ball.x, ball.y, ball.z, dirX, dirZ, r);
        this.stopRolling(null, false);
      }
    } else if (input.throwHeld && !this.prevThrowHeld) {
      if (!this.celebrating && this.stunLeft <= 0 && !this.packing && !this.building) {
        if (this.snowballs <= 0) {
          this.emptyThrowHintTimer = 1.0;
          this.isChargingThrow = false;
          this.chargeElapsed = 0;
        } else {
          this.isChargingThrow = true;
          this.chargeElapsed = 0;
        }
      }
    } else if (input.throwHeld && this.isChargingThrow) {
      if (this.celebrating || this.stunLeft > 0 || this.packing || this.building || this.snowballs <= 0) {
        this.isChargingThrow = false;
        this.chargeElapsed = 0;
      } else {
        this.chargeElapsed += dt;
      }
    } else if (!input.throwHeld && this.prevThrowHeld && this.isChargingThrow) {
      const wasWoundUp = this.isWindingUp();
      const charge = wasWoundUp ? this.getThrowCharge() : HEATER_CHARGE;
      this.isChargingThrow = false;
      this.chargeElapsed = 0;
      if (this.snowballs > 0 && !this.celebrating && this.stunLeft <= 0) {
        this.snowballs--;
        this.throwCount++;
        this.lastThrowWasWoundUp = wasWoundUp;
        this.throwAnimTimer = 0.36;
        this.yaw = this.aimYaw;
        const launch = this.computeThrow(field, charge);
        cb.spawnSnowball(this, launch);
        cb.emit({
          type: 'throw',
          fighterId: this.id,
          x: launch.originX,
          y: launch.originY,
          z: launch.originZ,
          wasWoundUp,
        });
      }
    }
    this.prevThrowHeld = input.throwHeld;

    // 6-8) Shared locomotion, slope blocking & jumping
    const { prevX, prevZ } = this.integrateLocomotion(dt, input, field);

    // 9) Roll growth, snow scoop & crash check
    if (this.rolling) {
      const d = Math.hypot(this.x - this.lastRollX, this.z - this.lastRollZ);
      this.lastRollX = this.x;
      this.lastRollZ = this.z;
      if (d < 0.6) {
        this.rollDist += d;
        this.rollCarveAccum += d;
        this.rollSpinRad += d / Math.max(this.rollRadius, 0.1);
      }
      this.rollRadius = lerp(this.minRollRadius, this.maxRollRadius, clamp(this.rollDist / this.rollDistToMax, 0, 1));
      if (this.rollCarveAccum >= this.rollCarveEvery) {
        this.rollCarveAccum = 0;
        const ball = this.getRollBallPosition();
        field.carveSafe(ball.x, ball.z, Math.max(this.rollRadius * 0.75, 0.32), -0.07, 0.16);
      }
      this.checkRollCrash(field, cb.emit);
    }

    // 10) Boot prints & footsteps (or continuous snow-slide trail for snowmen)
    const movedXZ = Math.hypot(this.x - prevX, this.z - prevZ);
    if (this.archetype === 'snowman' || this.archetype === 'frosty') {
      if (!this.grounded) {
        this.hasSlideAnchor = false;
      } else if (movedXZ > 1e-4 && this.horizontalSpeed > 0.35) {
        if (!this.hasSlideAnchor) {
          this.hasSlideAnchor = true;
          this.lastSlideX = prevX;
          this.lastSlideZ = prevZ;
        }
        const segDist = Math.hypot(this.x - this.lastSlideX, this.z - this.lastSlideZ);
        if (segDist >= 0.16) {
          const slideRadius = this.archetype === 'frosty' ? 0.44 : 0.28;
          cb.emit({
            type: 'snow_slide',
            fighterId: this.id,
            prevX: this.lastSlideX,
            prevZ: this.lastSlideZ,
            x: this.x,
            y: this.y,
            z: this.z,
            radius: slideRadius,
          });
          this.lastSlideX = this.x;
          this.lastSlideZ = this.z;
          this.slideCarveAccum += segDist;
          if (this.slideCarveAccum >= 0.42) {
            this.slideCarveAccum = 0;
            field.carveSafe(
              this.x,
              this.z,
              this.archetype === 'frosty' ? 0.46 : 0.30,
              -0.055,
              0.11
            );
          }
        }
      }
    } else if (this.grounded && movedXZ > 1e-4 && this.horizontalSpeed > 0.6) {
      this.stepDist += movedXZ;
      const stride = clamp(computeStepLength(this.horizontalSpeed), 0.35, 1.3);
      if (this.stepDist >= stride) {
        this.stepDist = 0;
        const isLeft = this.nextFootLeft;
        this.nextFootLeft = !this.nextFootLeft;
        const moveDx = this.x - prevX;
        const moveDz = this.z - prevZ;
        const mLen = Math.hypot(moveDx, moveDz) || 1;
        const mx = moveDx / mLen;
        const mz = moveDz / mLen;
        const rightX = -mz;
        const rightZ = mx;
        const spread = isLeft ? -0.11 : 0.11;
        const fx = this.x + rightX * spread;
        const fz = this.z + rightZ * spread;
        cb.emit({
          type: 'footstep',
          fighterId: this.id,
          x: fx,
          y: field.sampleHeightBilinear(fx, fz),
          z: fz,
          moveYaw: Math.atan2(mz, mx),
          isLeft,
          isLocalHuman: this.isHuman,
        });
      }
    } else if (this.horizontalSpeed <= 0.6) {
      this.stepDist = 0.6;
    }
  }

  /**
   * Read-only client-side locomotion prediction & reconciliation replay.
   * Mirrors `step()` movement, slope sliding, jumping, and terrain hugging without mutating `field` or emitting events.
   */
  stepPredictedLocomotion(dt: number, input: FighterInput, field: SnowFieldSim): void {
    if (this.emptyThrowHintTimer > 0) {
      this.emptyThrowHintTimer = Math.max(0, this.emptyThrowHintTimer - dt);
    }
    if (this.throwAnimTimer > 0) {
      this.throwAnimTimer = Math.max(0, this.throwAnimTimer - dt);
    }
    if (dt <= 0 || this.knockedOut || this.capturedByBoulderId !== null || this.celebrating) {
      this.prevJumpPressed = input.jumpPressed;
      this.prevPredThrowHeld = input.throwHeld;
      return;
    }
    if (this.stunLeft > 0) {
      this.stunLeft = Math.max(0, this.stunLeft - dt);
    }
    if (input.throwHeld && !this.prevPredThrowHeld && this.snowballs <= 0 && !this.rolling && !this.packing && !this.building && this.stunLeft <= 0) {
      this.emptyThrowHintTimer = 1.0;
    }
    this.prevPredThrowHeld = input.throwHeld;
    if (!this.rolling && this.stunLeft <= 0 && input.hasAim) {
      this.aimYaw = input.aimYaw;
      if (input.aimTargetX !== undefined && input.aimTargetZ !== undefined) {
        this.aimTargetX = input.aimTargetX;
        this.aimTargetZ = input.aimTargetZ;
        this.aimDist = input.aimDist ?? Math.hypot(input.aimTargetX - this.x, input.aimTargetZ - this.z);
        this.hasAimTarget = true;
      } else {
        this.hasAimTarget = false;
      }
    }
    this.integrateLocomotion(dt, input, field);
  }

  private integrateLocomotion(dt: number, input: FighterInput, field: SnowFieldSim): { prevX: number; prevZ: number } {
    let targetVx = 0;
    let targetVz = 0;

    if (this.rolling) {
      this.rollWobbleTime += dt;
      this.rollElapsed += dt;
      const alpha = this.getRollFraction();
      const turnRate = lerp(this.rollTurnRateDeg, this.rollTurnRateDeg * 0.6, alpha);
      const speed01 = clamp(this.horizontalSpeed / Math.max(this.walkSpeed * 0.5, 0.01), 0, 1);
      const wobbleDeg =
        lerp(this.rollWobbleDeg * 0.35, this.rollWobbleDeg, alpha) *
        speed01 *
        (Math.sin(this.rollWobbleTime * 2.7) + 0.5 * Math.sin(this.rollWobbleTime * 6.1 + 1.3)) *
        2.2;
      const maxTurnRad = (turnRate * Math.PI * dt) / 180;
      const wobbleRad = (wobbleDeg * Math.PI * dt) / 180;
      if (this.isHuman && input.hasAim && Math.abs(input.turnInput) <= 0.05) {
        this.aimYaw = wrapAngle(stepTowardsAngle(this.aimYaw, input.aimYaw, maxTurnRad) - wobbleRad);
      } else {
        this.aimYaw = wrapAngle(this.aimYaw - ((input.turnInput * turnRate + wobbleDeg) * Math.PI * dt) / 180);
      }

      const ramp = clamp(this.rollElapsed / Math.max(this.rollRampTime, 0.01), 0, 1);
      const smoothRamp = ramp * ramp * (3 - 2 * ramp);
      const moveScale = lerp(this.rollStartInput, 1.0, smoothRamp);
      const speed = this.walkSpeed * this.rollTopSpeed * moveScale;
      const fwdX = Math.sin(this.yaw);
      const fwdZ = Math.cos(this.yaw);
      targetVx = fwdX * speed;
      targetVz = fwdZ * speed;
    } else if (this.stunLeft > 0) {
      targetVx = this.vx * Math.exp(-3.0 * dt);
      targetVz = this.vz * Math.exp(-3.0 * dt);
    } else if (this.yetiEatingTargetId !== null) {
      targetVx = 0;
      targetVz = 0;
    } else if (!this.packing && !this.building && !this.celebrating) {
      const mLen = Math.hypot(input.moveX, input.moveZ);
      if (mLen > 0.05) {
        const scale = Math.min(1, mLen);
        targetVx = (input.moveX / mLen) * this.walkSpeed * scale;
        targetVz = (input.moveZ / mLen) * this.walkSpeed * scale;
      }
    }

    if (!this.celebrating && this.stunLeft <= 0) {
      if (this.rolling) {
        const maxRotRate = (this.rollBodyTurnRateDeg * Math.PI) / 180;
        this.yaw = stepTowardsAngle(this.yaw, this.aimYaw, maxRotRate * dt);
      } else if (
        this.isChargingThrow ||
        this.throwAnimTimer > 0 ||
        this.packing ||
        this.building ||
        (this.isHuman && input.throwHeld && this.snowballs > 0)
      ) {
        const maxRotRate = (1440 * Math.PI) / 180;
        this.yaw = stepTowardsAngle(this.yaw, this.aimYaw, maxRotRate * dt);
      } else {
        const mLen = Math.hypot(input.moveX, input.moveZ);
        if (mLen > 0.05) {
          const moveYaw = Math.atan2(input.moveX, input.moveZ);
          const maxRotRate = (1080 * Math.PI) / 180;
          this.yaw = stepTowardsAngle(this.yaw, moveYaw, maxRotRate * dt);
        }
      }
    }

    if (this.stunLeft > 0) {
      this.vx = targetVx;
      this.vz = targetVz;
    } else {
      const accel = this.grounded ? 18 : 6;
      const blend = 1 - Math.exp(-accel * dt);
      this.vx = lerp(this.vx, targetVx, blend);
      this.vz = lerp(this.vz, targetVz, blend);
    }

    const prevX = this.x;
    const prevZ = this.z;
    let nextX = this.x + this.vx * dt;
    let nextZ = this.z + this.vz * dt;

    if (this.grounded) {
      const currH = field.sampleHeightBilinear(this.x, this.z);
      const candH = field.sampleHeightBilinear(nextX, nextZ);
      const moveDist = Math.hypot(nextX - this.x, nextZ - this.z);
      if (candH - currH > this.maxStepHeight || (moveDist > 1e-4 && (candH - currH) / moveDist > 1.15 && candH > currH + 0.08)) {
        const eps = 0.18;
        const gx = (field.sampleHeightBilinear(nextX + eps, nextZ) - field.sampleHeightBilinear(nextX - eps, nextZ)) / (2 * eps);
        const gz = (field.sampleHeightBilinear(nextX, nextZ + eps) - field.sampleHeightBilinear(nextX, nextZ - eps)) / (2 * eps);
        const gLen = Math.hypot(gx, gz);
        if (gLen > 1e-4) {
          const nx = gx / gLen;
          const nz = gz / gLen;
          const stepX = nextX - this.x;
          const stepZ = nextZ - this.z;
          const into = stepX * nx + stepZ * nz;
          if (into > 0) {
            const slideX = this.x + (stepX - nx * into);
            const slideZ = this.z + (stepZ - nz * into);
            if (field.sampleHeightBilinear(slideX, slideZ) <= currH + this.maxStepHeight) {
              nextX = slideX;
              nextZ = slideZ;
            } else {
              nextX = this.x;
              nextZ = this.z;
            }
          }
        }
      }
    }

    const [clampedX, clampedZ] = clampToArena(nextX, nextZ, this.capsuleRadius);
    this.x = clampedX;
    this.z = clampedZ;

    if (
      input.jumpPressed &&
      !this.prevJumpPressed &&
      this.grounded &&
      !this.packing &&
      !this.building &&
      !this.rolling &&
      this.stunLeft <= 0 &&
      !this.celebrating
    ) {
      this.vy = this.jumpVelocity;
      this.grounded = false;
    }
    this.prevJumpPressed = input.jumpPressed;

    if (!this.grounded) {
      this.vy -= this.gravity * dt;
    }
    this.y += this.vy * dt;

    const surfH = field.sampleHeightBilinear(this.x, this.z);
    if (this.y <= surfH + 0.02 && this.vy <= 0) {
      this.y = surfH;
      this.vy = 0;
      this.grounded = true;
    } else if (this.grounded) {
      const drop = this.y - surfH;
      if (drop <= 0.18) {
        this.y = surfH;
      } else {
        this.grounded = false;
      }
    }
    if (this.y < surfH) {
      this.y = surfH;
      if (this.vy < 0) this.vy = 0;
      this.grounded = true;
    }

    return { prevX, prevZ };
  }

  private checkRollCrash(field: SnowFieldSim, emit: (ev: SimEvent) => void): void {
    if (!this.rolling) return;
    const ball = this.getRollBallPosition();
    const r = Math.max(this.rollRadius, this.minRollRadius);
    const fwdX = Math.sin(this.yaw);
    const fwdZ = Math.cos(this.yaw);
    const rightX = -fwdZ;
    const rightZ = fwdX;

    let hit = Math.abs(ball.x) + r > ARENA_HARD_EDGE || Math.abs(ball.z) + r > ARENA_HARD_EDGE;
    let hitMound = false;

    if (!hit) {
      const bottomY = ball.y - r;
      const limit = Math.max(this.rollMoundMin, this.rollMoundFrac * r);
      const probes: Array<[number, number]> = [
        [ball.x + fwdX * r * 0.9, ball.z + fwdZ * r * 0.9],
        [ball.x + fwdX * r * 0.6 + rightX * r * 0.6, ball.z + fwdZ * r * 0.6 + rightZ * r * 0.6],
        [ball.x + fwdX * r * 0.6 - rightX * r * 0.6, ball.z + fwdZ * r * 0.6 - rightZ * r * 0.6],
      ];
      for (const [px, pz] of probes) {
        const rise = field.sampleHeightBilinear(px, pz) - bottomY;
        if (rise > limit) {
          hit = true;
          hitMound = true;
          break;
        }
      }
    }

    if (!hit && hitsTownObstacle(ball.x, ball.z, r * 0.85).hit) {
      hit = true;
    }

    if (!hit) return;

    const margin = field.halfExtent - 0.35;
    const dx = clamp(ball.x + fwdX * (hitMound ? r * 0.8 : -r * 0.2), -margin, margin);
    const dz = clamp(ball.z + fwdZ * (hitMound ? r * 0.8 : -r * 0.2), -margin, margin);
    field.depositBurst(dx, dz, r);
    emit({
      type: 'hit_snow',
      x: ball.x,
      y: ball.y,
      z: ball.z,
      dirX: -fwdX,
      dirZ: -fwdZ,
    });
    emit({
      type: 'burst',
      x: ball.x,
      y: ball.y,
      z: ball.z,
      radius: r,
      awayX: -fwdX,
      awayZ: -fwdZ,
    });

    this.rolling = false;
    this.rollRadius = 0;
    this.stunLeft = this.stunTime;
    this.isChargingThrow = false;
    this.vx = -fwdX * 3.8;
    this.vz = -fwdZ * 3.8;
    this.vy = 2.6;
    this.grounded = false;
  }
}

/**
 * Handles SkiFree Yeti boss picking up, hoisting, chomping, and swallowing fighters.
 * If Yeti is stunned by a boulder or KO'd mid-eat, any victim in his grasp is rescued!
 */
export function stepYetiPredation(
  dt: number,
  fighters: readonly FighterSim[],
  field: SnowFieldSim,
  emit: (ev: SimEvent) => void
): void {
  for (const yeti of fighters) {
    if (yeti.archetype !== 'yeti') continue;

    // 1) Active eat sequence
    if (yeti.yetiEatingTargetId !== null) {
      const victim = fighters.find((f) => f.id === yeti.yetiEatingTargetId);
      if (!victim || victim.eatenOut || yeti.knockedOut || yeti.stunLeft > 0) {
        if (victim && !victim.eatenOut) {
          victim.eatenByYetiId = null;
          victim.eatenShrink = 0;
          victim.y = field.sampleHeightBilinear(victim.x, victim.z);
          victim.stunLeft = Math.max(victim.stunLeft, 0.35);
        }
        yeti.yetiEatingTargetId = null;
        yeti.yetiEatTimer = 0;
        continue;
      }

      const prevT = yeti.yetiEatTimer;
      yeti.yetiEatTimer += dt;
      const t = yeti.yetiEatTimer;
      const fwdX = Math.sin(yeti.yaw);
      const fwdZ = Math.cos(yeti.yaw);

      if (t < 0.65) {
        // Hoist victim up toward tall 3.38m Yeti's jaws
        const u = Math.min(1, t / 0.65);
        const s = u * u * (3 - 2 * u);
        const reach = lerp(0.96, 0.56, s);
        const lift = lerp(0.75, 2.62, s);
        victim.x = yeti.x + fwdX * reach;
        victim.z = yeti.z + fwdZ * reach;
        victim.y = yeti.y + lift;
        victim.yaw = yeti.yaw + Math.PI;
        victim.eatenShrink = 0;
      } else if (t < 1.6) {
        // Chomp into jaws & shrink
        const u = Math.min(1, (t - 0.65) / 0.95);
        const reach = lerp(0.56, 0.22, u);
        victim.x = yeti.x + fwdX * reach;
        victim.z = yeti.z + fwdZ * reach;
        victim.y = yeti.y + 2.65;
        victim.yaw = yeti.yaw + Math.PI;
        victim.eatenShrink = u * 0.85;
        if ((prevT < 0.72 && t >= 0.72) || (prevT < 1.18 && t >= 1.18)) {
          emit({ type: 'yeti_chomp', x: victim.x, y: victim.y, z: victim.z });
          emit({
            type: 'burst',
            x: victim.x,
            y: victim.y,
            z: victim.z,
            radius: 0.25,
            awayX: fwdX,
            awayZ: fwdZ,
            chunks: 10,
            speedScale: 0.45,
            life: 0.4,
          });
        }
      } else {
        // Gulp victim completely!
        if (!victim.eatenOut) {
          victim.eatenByYetiId = null;
          victim.eatenOut = true;
          victim.eatenShrink = 1;
          emit({ type: 'yeti_chomp', x: yeti.x, y: yeti.y + 1.8, z: yeti.z });
        }
        if (t >= 2.0) {
          yeti.yetiEatingTargetId = null;
          yeti.yetiEatTimer = 0;
        }
      }
      continue;
    }

    // 2) Hunt & grab nearest touching fighter
    if (yeti.knockedOut || yeti.stunLeft > 0) continue;
    for (const f of fighters) {
      if (
        f.id === yeti.id ||
        f.team === yeti.team ||
        f.isOutOfRound() ||
        f.capturedByBoulderId !== null ||
        f.arrestedByCopId !== null ||
        f.eatenByYetiId !== null
      ) {
        continue;
      }
      const dist = Math.hypot(f.x - yeti.x, f.z - yeti.z);
      if (dist <= yeti.capsuleRadius + f.capsuleRadius + 0.32 && Math.abs(f.y - yeti.y) < 1.8) {
        yeti.yetiEatingTargetId = f.id;
        yeti.yetiEatTimer = 0;
        yeti.yaw = Math.atan2(f.x - yeti.x, f.z - yeti.z);
        yeti.aimYaw = yeti.yaw;
        f.eatenByYetiId = yeti.id;
        f.eatenShrink = 0;
        f.cancelPacking();
        f.stopRolling(null, false);
        f.isChargingThrow = false;
        f.chargeElapsed = 0;
        f.vx = 0;
        f.vy = 0;
        f.vz = 0;
        emit({ type: 'yeti_grab', x: yeti.x, y: yeti.y + 1.5, z: yeti.z });
        break;
      }
    }
  }
}

/**
 * Predicts ballistic flight polyline for trajectory preview dots (matches SnowballSim physics & collision).
 */
export function predictThrowPath(
  field: SnowFieldSim,
  fighters: readonly FighterSim[],
  thrower: FighterSim,
  charge: number,
  maxLength = 100
): Array<{ x: number; y: number; z: number }> {
  const launch = thrower.computeThrow(field, charge);
  const pts: Array<{ x: number; y: number; z: number }> = [{ x: launch.originX, y: launch.originY, z: launch.originZ }];

  let px = launch.originX;
  let py = launch.originY;
  let pz = launch.originZ;
  let vx = launch.velX;
  let vy = launch.velY;
  let vz = launch.velZ;
  const dt = 1 / 30;
  const g = thrower.gravity;
  const r = 0.18;
  let walked = 0;

  for (let step = 0; step < 150 && walked < maxLength; step++) {
    const nx = px + vx * dt;
    const ny = py + vy * dt - 0.5 * g * dt * dt;
    const nz = pz + vz * dt;
    vy -= g * dt;
    walked += Math.hypot(nx - px, ny - py, nz - pz);
    px = nx;
    py = ny;
    pz = nz;

    // Enemy hit check
    let hit = false;
    for (const f of fighters) {
      if (f.id === thrower.id || f.knockedOut) continue;
      if (Math.hypot(px - f.x, pz - f.z) <= r + f.capsuleRadius && py >= f.y - 0.1 && py <= f.y + f.capsuleHeight) {
        hit = true;
        break;
      }
    }

    if (!hit && Math.abs(px) <= field.halfExtent && Math.abs(pz) <= field.halfExtent) {
      if (py - r <= field.sampleHeightBilinear(px, pz)) {
        hit = true;
      }
    } else if (!hit && py - r <= 0.1) {
      hit = true;
    }

    if (!hit && hitsTownObstacle(px, pz, r).hit && py < 3.2) {
      hit = true;
    }

    pts.push({ x: px, y: py, z: pz });
    if (hit) break;
  }

  return pts;
}
