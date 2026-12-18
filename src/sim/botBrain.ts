import { createIdleInput, FighterInput, FighterSim, HEATER_CHARGE, predictThrowPath } from './fighter';
import { SnowFieldSim } from './snowField';
import { ARENA_WALK_LIMIT, hitsTownObstacle } from './townObstacles';

type RollPhase = 'none' | 'gather' | 'aim';

function clamp(v: number, lo: number, hi: number): number {
  return v < lo ? lo : v > hi ? hi : v;
}

function wrapAngle(a: number): number {
  let r = (a + Math.PI) % (Math.PI * 2);
  if (r < 0) r += Math.PI * 2;
  return r - Math.PI;
}

/**
 * Pure-TS AI fighter brain mirroring Source/Snowbrawl/SnowBotComponent.
 * Outputs standard FighterInput so bots obey the exact same physics, throws, builds, and boulders as humans.
 */
export class BotBrain {
  readonly fighterId: string;

  private throwTimer = 0.6;
  private strafeTimer = 0;
  private strafeSide = 1;
  private peekSide = 1;
  private peeking = false;
  private peekStartX = 0;
  private peekStartZ = 0;
  private blockedTime = 0;
  private throwBlocked = false;

  // Reload + build
  private reloading = false;
  private reloadTarget = 2;
  private reloadElapsed = 0;
  private buildingThisReload = false;
  private wallsBuiltThisRound = 0;
  private buildHeld = 0;

  // Active throw charge
  private chargeTarget: number | null = null;
  private chargeReleaseTimer = 0;

  // Unstick / vault
  private stuckTime = 0;
  private vaultCooldown = 0;
  private detourTime = 0;
  private detourX = 0;
  private detourZ = 0;
  private wantedMove = false;
  private lastMoveX = 0;
  private lastMoveZ = 0;

  // Boulder rolling
  private rollPhase: RollPhase = 'none';
  private rollPhaseTime = 0;
  private rollCooldown = 4.0;
  private rollGoalRadius = 0.52;
  private rollSteerSide = 1;
  private hopTimer = 1.2;

  // Tunables matching SnowBotComponent.h (cm -> m)
  private readonly coverMinHeight = 1.9;
  private readonly maxWallsPerRound = 1;
  private readonly buildHoldMax = 2.4;
  private readonly retreatTime = 0.65;
  private readonly heaterRange = 6.0;
  private readonly engageRange = 11.5;
  private readonly peekRange = 2.2;
  private readonly flankAfter = 3.0;
  private readonly preferredMinDist = 4.2;
  private readonly preferredMaxDist = 7.2;
  private readonly throwTolerance = 1.1;
  private readonly pressureAfter = 1.2;
  private readonly pressureTolerance = 3.2;
  private readonly arenaSoftLimit = 9.0;
  private readonly wallTallHeight = 1.1;
  private readonly oneWallArea = 2.2;
  private readonly wallsEgregious = 8.0;
  private readonly rollersWhenWalled = 2;

  constructor(fighterId: string, seedOffset = 0) {
    this.fighterId = fighterId;
    this.throwTimer = 0.4 + ((seedOffset * 0.37) % 1.2);
    this.strafeTimer = 0.5 + ((seedOffset * 0.53) % 1.0);
    this.peekSide = seedOffset % 2 === 0 ? 1 : -1;
    this.strafeSide = seedOffset % 2 === 0 ? -1 : 1;
    this.rollCooldown = 2.5 + ((seedOffset * 1.17) % 3.5);
    this.hopTimer = 0.7 + ((seedOffset * 0.43) % 1.1);
  }

  resetForRound(): void {
    this.rollPhase = 'none';
    this.rollPhaseTime = 0;
    this.wallsBuiltThisRound = 0;
    this.reloadElapsed = 0;
    this.reloading = false;
    this.buildingThisReload = false;
    this.buildHeld = 0;
    this.chargeTarget = null;
    this.blockedTime = 0;
    this.throwBlocked = false;
    this.peeking = false;
    this.stuckTime = 0;
    this.detourTime = 0;
    this.rollCooldown = 2.5 + Math.random() * 3.5;
    this.throwTimer = 0.4 + Math.random() * 1.2;
    this.hopTimer = 0.65 + Math.random() * 1.0;
  }

  private hasClearShot(field: SnowFieldSim, ax: number, az: number, bx: number, bz: number, clearanceY = 0.65): boolean {
    const dx = bx - ax;
    const dz = bz - az;
    const dist = Math.hypot(dx, dz);
    if (dist < 0.2) return true;
    const steps = Math.max(2, Math.ceil(dist / 0.35));
    for (let i = 1; i < steps; i++) {
      const t = i / steps;
      const x = ax + dx * t;
      const z = az + dz * t;
      if (field.sampleHeightBilinear(x, z) > clearanceY) return false;
    }
    return true;
  }

  private hasCoverToward(field: SnowFieldSim, me: FighterSim, ex: number, ez: number): boolean {
    const dx = ex - me.x;
    const dz = ez - me.z;
    const len = Math.hypot(dx, dz) || 1;
    const nx = dx / len;
    const nz = dz / len;
    for (let d = 0.7; d <= 2.8; d += 0.3) {
      if (field.getHeightAtWorld(me.x + nx * d, me.z + nz * d) >= this.coverMinHeight) {
        return true;
      }
    }
    return false;
  }

  private pickTarget(field: SnowFieldSim, me: FighterSim, fighters: readonly FighterSim[]): FighterSim | null {
    let best: FighterSim | null = null;
    let bestClear: FighterSim | null = null;
    let bestD2 = Number.MAX_VALUE;
    let bestClearD2 = Number.MAX_VALUE;

    for (const f of fighters) {
      if (f.id === me.id || f.isOutOfRound() || f.team === me.team || f.eatenByYetiId !== null) continue;
      const dx = f.x - me.x;
      const dz = f.z - me.z;
      const d2 = dx * dx + dz * dz;
      if (d2 < bestD2) {
        bestD2 = d2;
        best = f;
      }
      if (d2 < bestClearD2 && this.hasClearShot(field, me.x, me.z, f.x, f.z, me.y + 0.65)) {
        bestClearD2 = d2;
        bestClear = f;
      }
    }
    return bestClear ?? best;
  }

  private leadTarget(field: SnowFieldSim, me: FighterSim, target: FighterSim): [number, number] {
    let aimX = target.x;
    let aimZ = target.z;
    for (let iter = 0; iter < 2; iter++) {
      const d = Math.hypot(aimX - me.x, aimZ - me.z);
      const c = clamp((d - 0.55 - 1.8) / 9.2, 0, 1);
      const launch = me.computeThrow(field, c);
      const flight = (2 * Math.max(launch.velY, 0.5)) / me.gravity;
      aimX = target.x + target.vx * flight * 0.85;
      aimZ = target.z + target.vz * flight * 0.85;
    }
    return [aimX, aimZ];
  }

  private solveChargeForTarget(
    field: SnowFieldSim,
    fighters: readonly FighterSim[],
    me: FighterSim,
    aimX: number,
    aimZ: number
  ): { charge: number; miss: number } {
    const d = Math.hypot(aimX - me.x, aimZ - me.z) - 0.55;
    const c0 = clamp((d - me.minThrowRange) / Math.max(me.maxThrowRange - me.minThrowRange, 0.1), 0, 1);
    let bestC = c0;
    let bestMiss = Number.MAX_VALUE;
    const origAim = me.aimYaw;
    me.aimYaw = Math.atan2(aimX - me.x, aimZ - me.z);

    for (let k = -2; k <= 6; k++) {
      const c = clamp(c0 + k * 0.035, 0, 1);
      const path = predictThrowPath(field, fighters, me, c, 30);
      const end = path[path.length - 1];
      if (!end) continue;
      const miss = Math.hypot(end.x - aimX, end.z - aimZ);
      if (miss < bestMiss) {
        bestMiss = miss;
        bestC = c;
      }
    }

    me.aimYaw = origAim;
    return { charge: bestC, miss: bestMiss };
  }

  private isRollLaneClear(field: SnowFieldSim, me: FighterSim, yaw: number, ahead: number, edgeAhead = 0): boolean {
    const dirX = Math.sin(yaw);
    const dirZ = Math.cos(yaw);
    const sideX = -dirZ;
    const sideZ = dirX;
    const r = Math.max(me.rollRadius, 0.24);
    const offset = me.capsuleRadius + r + 0.04;
    const ballX = me.x + dirX * offset;
    const ballZ = me.z + dirZ * offset;
    const edgeCheckDist = r + Math.max(ahead, edgeAhead);
    const ex = ballX + dirX * edgeCheckDist;
    const ez = ballZ + dirZ * edgeCheckDist;

    if (Math.abs(ex) > this.arenaSoftLimit + 1.2 || Math.abs(ez) > this.arenaSoftLimit + 1.2) {
      return false;
    }

    const bottomLocal = me.y;
    const limit = Math.max(0.3, 0.6 * r) * 0.8;
    for (let d = r * 0.6; d <= r + ahead; d += 0.3) {
      for (const s of [0, 0.55, -0.55]) {
        const px = ballX + dirX * d + sideX * (s * r);
        const pz = ballZ + dirZ * d + sideZ * (s * r);
        if (Math.abs(px) > ARENA_WALK_LIMIT || Math.abs(pz) > ARENA_WALK_LIMIT) return false;
        if (field.sampleHeightBilinear(px, pz) - bottomLocal > limit) return false;
      }
    }

    if (hitsTownObstacle(ballX + dirX * (r + ahead), ballZ + dirZ * (r + ahead), r * 0.85).hit) {
      return false;
    }
    return true;
  }

  private moveInArena(me: FighterSim, dirX: number, dirZ: number, out: FighterInput, scale = 0.85): void {
    let mx = dirX;
    let mz = dirZ;
    if (me.x > this.arenaSoftLimit) mx = Math.min(mx, 0) - 0.5;
    if (me.x < -this.arenaSoftLimit) mx = Math.max(mx, 0) + 0.5;
    if (me.z > this.arenaSoftLimit) mz = Math.min(mz, 0) - 0.5;
    if (me.z < -this.arenaSoftLimit) mz = Math.max(mz, 0) + 0.5;

    if (this.detourTime > 0) {
      const mLen = Math.hypot(mx, mz) || 1;
      mx = (mx / mLen) * 0.35 + this.detourX;
      mz = (mz / mLen) * 0.35 + this.detourZ;
    }

    const len = Math.hypot(mx, mz);
    if (len > 1e-4) {
      out.moveX = (mx / len) * scale;
      out.moveZ = (mz / len) * scale;
      this.wantedMove = true;
      this.lastMoveX = mx / len;
      this.lastMoveZ = mz / len;
      if (
        (me.archetype === 'snowman' || me.archetype === 'frosty') &&
        this.hopTimer <= 0 &&
        me.grounded &&
        !me.rolling &&
        !me.packing &&
        !me.building &&
        me.stunLeft <= 0
      ) {
        out.jumpPressed = true;
        this.hopTimer = 1.45 + Math.random() * 1.15;
      }
    }
  }

  private shouldStartRoll(field: SnowFieldSim, me: FighterSim, fighters: readonly FighterSim[], target: FighterSim | null): boolean {
    if (!target || this.rollCooldown > 0 || me.rolling || me.packing || me.building || this.buildingThisReload || !me.grounded) {
      return false;
    }
    let teamRollers = 0;
    let allAlive = true;
    for (const f of fighters) {
      if (f.knockedOut) allAlive = false;
      if (f.id !== me.id && f.team === me.team && f.rolling) teamRollers++;
    }
    const walls = field.measureTallArea(this.wallTallHeight) / Math.max(this.oneWallArea, 0.1);
    const walled = walls >= this.wallsEgregious;
    const targetCovered = this.hasCoverToward(field, target, me.x, me.z) || this.throwBlocked;
    const go = (allAlive && teamRollers === 0) || (walled && teamRollers < this.rollersWhenWalled && targetCovered);
    if (!go || Math.abs(me.x) > this.arenaSoftLimit || Math.abs(me.z) > this.arenaSoftLimit) {
      return false;
    }
    return true;
  }

  step(dt: number, me: FighterSim, field: SnowFieldSim, fighters: readonly FighterSim[]): FighterInput {
    const out = createIdleInput(me.aimYaw);
    if (me.knockedOut || me.celebrating || me.stunLeft > 0) {
      this.chargeTarget = null;
      this.rollPhase = 'none';
      return out;
    }

    const target = this.pickTarget(field, me, fighters);

    // Yeti AI: relentlessly pursue & devour kids without throwing or rolling; snow walls trigger jump/detour
    if (me.archetype === 'yeti') {
      if (me.yetiEatingTargetId !== null) {
        return out;
      }
      if (!target) {
        return out;
      }
      const toX = target.x - me.x;
      const toZ = target.z - me.z;
      const d = Math.hypot(toX, toZ) || 1;
      out.aimYaw = Math.atan2(toX, toZ);
      out.hasAim = true;

      this.vaultCooldown = Math.max(0, this.vaultCooldown - dt);
      this.detourTime = Math.max(0, this.detourTime - dt);
      if (this.wantedMove && me.grounded && me.horizontalSpeed < 0.5) {
        this.stuckTime += dt;
      } else {
        this.stuckTime = 0;
      }
      this.wantedMove = false;
      if (this.stuckTime >= 0.35 && this.vaultCooldown <= 0) {
        this.stuckTime = 0;
        this.vaultCooldown = 1.1;
        let rise = 0;
        for (let distProbe = 0.4; distProbe <= 2.3; distProbe += 0.3) {
          rise = Math.max(rise, field.sampleHeightBilinear(me.x + (toX / d) * distProbe, me.z + (toZ / d) * distProbe) - me.y);
        }
        if (rise > 0.2) {
          out.jumpPressed = true;
        } else {
          const sgn = Math.random() < 0.5 ? 1 : -1;
          this.detourX = -(toZ / d) * sgn;
          this.detourZ = (toX / d) * sgn;
          this.detourTime = 0.65;
        }
      }
      this.moveInArena(me, toX / d, toZ / d, out, 1.0);
      return out;
    }

    // 1) Boulder rolling decision & steering
    this.rollCooldown = Math.max(0, this.rollCooldown - dt);
    if (me.grounded && (me.archetype === 'snowman' || me.archetype === 'frosty')) {
      this.hopTimer = Math.max(0, this.hopTimer - dt);
    }
    if (this.rollPhase === 'none' && this.shouldStartRoll(field, me, fighters, target)) {
      const baseYaw = target ? Math.atan2(target.x - me.x, target.z - me.z) : me.yaw;
      let foundLane = false;
      for (const offDeg of [100, -100, 140, -140, 60, -60, 180, 0]) {
        const testYaw = baseYaw + (offDeg * Math.PI) / 180;
        if (this.isRollLaneClear(field, me, testYaw, 2.6, 4.5)) {
          me.yaw = testYaw;
          me.aimYaw = testYaw;
          this.rollSteerSide = offDeg >= 0 ? 1 : -1;
          foundLane = true;
          break;
        }
      }
      if (foundLane) {
        this.rollPhase = 'gather';
        this.rollPhaseTime = 0;
        this.rollGoalRadius = 0.46 + Math.random() * 0.14;
        out.rollHeld = true;
        return out;
      } else {
        this.rollCooldown = 1.0;
      }
    }

    if (this.rollPhase !== 'none') {
      if (!me.rolling) {
        this.rollPhase = 'none';
        this.rollCooldown = 5.0 + Math.random() * 4.0;
      } else {
        out.rollHeld = true;
        this.rollPhaseTime += dt;

        let wantYaw = me.yaw;
        let aimErrDeg = 180;
        if (target) {
          const d = Math.hypot(target.x - me.x, target.z - me.z);
          const leadX = target.x + target.vx * (d / 9.5);
          const leadZ = target.z + target.vz * (d / 9.5);
          const targetYaw = Math.atan2(leadX - me.x, leadZ - me.z);
          aimErrDeg = (Math.abs(wrapAngle(targetYaw - me.yaw)) * 180) / Math.PI;
          if (this.rollPhase === 'gather') {
            wantYaw = targetYaw + (this.rollSteerSide * 105 * Math.PI) / 180;
            if (me.rollRadius >= this.rollGoalRadius || this.rollPhaseTime > 4.2) {
              this.rollPhase = 'aim';
            }
          } else {
            wantYaw = targetYaw;
          }
        }

        if (this.rollPhase === 'aim' && target) {
          const dist = Math.hypot(target.x - me.x, target.z - me.z);
          if (aimErrDeg < 10 && dist < 14.5) {
            out.throwHeld = true; // Launch boulder!
            this.rollPhase = 'none';
            this.rollCooldown = 5.0 + Math.random() * 4.0;
            return out;
          }
        }

        if (this.rollPhaseTime > 8.0 || !target) {
          if (aimErrDeg < 25) {
            out.throwHeld = true;
          } else {
            out.rollHeld = false;
          }
          this.rollPhase = 'none';
          this.rollCooldown = 5.0 + Math.random() * 4.0;
          return out;
        }

        const v = me.horizontalSpeed;
        const ahead = 0.9 + v * 0.5;
        const turnRateDeg = 110 * (1 - 0.4 * me.getRollFraction());
        const edgeAhead = 1.2 + v * (100 / Math.max(turnRateDeg, 20));
        let steerYaw = wantYaw;
        let foundClear = false;
        for (const offDeg of [0, 30, -30, 60, -60, 95, -95, 135, -135, 180]) {
          const test = wantYaw + ((offDeg * this.rollSteerSide * Math.PI) / 180);
          if (this.isRollLaneClear(field, me, test, ahead, edgeAhead)) {
            steerYaw = test;
            foundClear = true;
            break;
          }
        }
        if (!foundClear) {
          steerYaw = me.yaw + ((120 * this.rollSteerSide * Math.PI) / 180);
        }

        // Prevent crashing into obstacles right in front of the nose
        if (!this.isRollLaneClear(field, me, me.yaw, 0.25 + v * 0.12)) {
          if (target && me.rollRadius >= 0.34 && aimErrDeg < 70) {
            out.throwHeld = true;
          } else {
            out.rollHeld = false;
          }
          this.rollPhase = 'none';
          this.rollCooldown = 5.0 + Math.random() * 4.0;
          return out;
        }

        const deltaYaw = wrapAngle(steerYaw - me.yaw);
        out.turnInput = clamp(-deltaYaw * 3.0, -1, 1);
        return out;
      }
    }

    // 2) Active throw wind-up release check
    if (this.chargeTarget !== null) {
      if (target) {
        const [lx, lz] = this.leadTarget(field, me, target);
        out.aimYaw = Math.atan2(lx - me.x, lz - me.z);
        out.hasAim = true;
      }
      this.chargeReleaseTimer += dt;
      if (this.chargeTarget === HEATER_CHARGE) {
        // Release after 1 tick (< tapThreshold) -> fast flat heater
        if (this.chargeReleaseTimer >= 0.03) {
          out.throwHeld = false;
          this.chargeTarget = null;
          const speedUp = me.archetype === 'elf_green' || me.archetype === 'elf_red' ? 0.72 : 1.0;
          this.throwTimer = (0.45 + Math.random() * 0.4) * speedUp;
        } else {
          out.throwHeld = true;
        }
      } else {
        if (me.getThrowCharge() >= this.chargeTarget || this.chargeReleaseTimer > 1.3) {
          out.throwHeld = false;
          this.chargeTarget = null;
          const speedUp = me.archetype === 'elf_green' || me.archetype === 'elf_red' ? 0.72 : 1.0;
          this.throwTimer = (0.45 + Math.random() * 0.4) * speedUp;
        } else {
          out.throwHeld = true;
        }
      }
      return out;
    }

    // 3) Unstick vaulting / obstacle detour
    this.vaultCooldown = Math.max(0, this.vaultCooldown - dt);
    this.detourTime = Math.max(0, this.detourTime - dt);
    if (this.wantedMove && me.grounded && me.horizontalSpeed < 0.4) {
      this.stuckTime += dt;
    } else {
      this.stuckTime = 0;
    }
    this.wantedMove = false;
    if (this.stuckTime >= 0.4 && this.vaultCooldown <= 0 && (Math.abs(this.lastMoveX) > 0.01 || Math.abs(this.lastMoveZ) > 0.01)) {
      this.stuckTime = 0;
      this.vaultCooldown = 1.2;
      let rise = 0;
      for (let d = 0.4; d <= 2.3; d += 0.3) {
        rise = Math.max(rise, field.sampleHeightBilinear(me.x + this.lastMoveX * d, me.z + this.lastMoveZ * d) - me.y);
      }
      if (rise > 0.2) {
        out.jumpPressed = true;
      } else {
        const sgn = Math.random() < 0.5 ? 1 : -1;
        this.detourX = -this.lastMoveZ * sgn;
        this.detourZ = this.lastMoveX * sgn;
        this.detourTime = 0.7;
      }
    }

    // Face target by default
    if (target) {
      out.aimYaw = Math.atan2(target.x - me.x, target.z - me.z);
      out.hasAim = true;
    }

    // 4) Reload latch (cover + Q packing)
    if (me.snowballs <= 0 && !this.reloading) {
      this.reloading = true;
      const covered = target ? this.hasCoverToward(field, me, target.x, target.z) : true;
      this.reloadTarget = covered ? me.maxSnowballs : Math.min(2, me.maxSnowballs);
      this.reloadElapsed = 0;
      this.buildingThisReload = false;
    }
    if (this.reloading && (me.snowballs >= this.reloadTarget || me.snowballs >= me.maxSnowballs)) {
      this.reloading = false;
    }

    if (this.reloading) {
      this.reloadElapsed += dt;
      const covered = target ? this.hasCoverToward(field, me, target.x, target.z) : true;
      if (!covered && !this.buildingThisReload && this.wallsBuiltThisRound < this.maxWallsPerRound && this.reloadElapsed < 0.12) {
        this.buildingThisReload = true;
        this.wallsBuiltThisRound++;
        this.buildHeld = 0;
      }

      if (this.buildingThisReload && !covered) {
        if (this.reloadElapsed < this.retreatTime && target) {
          const ax = me.x - target.x;
          const az = me.z - target.z;
          const len = Math.hypot(ax, az) || 1;
          this.moveInArena(me, ax / len, az / len, out, 0.8);
        } else {
          out.buildHeld = true;
          this.buildHeld += dt;
          if (this.buildHeld >= this.buildHoldMax) {
            this.buildingThisReload = false;
          }
        }
      } else {
        out.packHeld = me.snowballs < me.maxSnowballs;
      }
      return out;
    }

    // 5) Attack & Skirmish
    if (!target) return out;

    const toX = target.x - me.x;
    const toZ = target.z - me.z;
    const dist = Math.hypot(toX, toZ);

    if (dist > this.engageRange) {
      const len = dist || 1;
      this.moveInArena(me, toX / len, toZ / len, out, 0.85);
      this.peeking = false;
      return out;
    }

    this.throwTimer -= dt;
    if (this.throwTimer <= 0 && me.snowballs > 0) {
      if (dist < this.heaterRange && this.hasClearShot(field, me.x, me.z, target.x, target.z, me.y + 0.65)) {
        const leadX = target.x + target.vx * (dist / me.heaterSpeed);
        const leadZ = target.z + target.vz * (dist / me.heaterSpeed);
        const jitter = ((Math.random() * 4 - 2) * Math.PI) / 180;
        out.aimYaw = Math.atan2(leadX - me.x, leadZ - me.z) + jitter;
        out.hasAim = true;
        this.chargeTarget = HEATER_CHARGE;
        this.chargeReleaseTimer = 0;
        out.throwHeld = true;
        this.throwBlocked = false;
        return out;
      }

      const [aimX, aimZ] = this.leadTarget(field, me, target);
      const { charge, miss } = this.solveChargeForTarget(field, fighters, me, aimX, aimZ);
      this.throwBlocked = miss > this.throwTolerance;
      const pressure = this.throwBlocked && this.blockedTime > this.pressureAfter && miss < this.pressureTolerance;
      if (!this.throwBlocked || pressure) {
        const noise = (Math.random() * 2 - 1) * 0.03;
        out.aimYaw = Math.atan2(aimX - me.x, aimZ - me.z);
        out.hasAim = true;
        this.chargeTarget = clamp(charge + noise, 0, 1);
        this.chargeReleaseTimer = 0;
        out.throwHeld = true;
        return out;
      } else {
        this.throwTimer = 0.35;
      }
    }

    // Skirmish or Peek movement
    const nx = toX / (dist || 1);
    const nz = toZ / (dist || 1);
    const rightX = -nz;
    const rightZ = nx;

    if (this.throwBlocked) {
      if (!this.peeking) {
        this.peeking = true;
        this.peekStartX = me.x;
        this.peekStartZ = me.z;
        this.blockedTime = 0;
      }
      this.blockedTime += dt;
      if (Math.hypot(me.x - this.peekStartX, me.z - this.peekStartZ) > this.peekRange) {
        this.peekSide = -this.peekSide;
        this.peekStartX = me.x;
        this.peekStartZ = me.z;
      }
      let mx = rightX * this.peekSide;
      let mz = rightZ * this.peekSide;
      if (this.blockedTime > this.flankAfter) {
        mx += nx * 0.6;
        mz += nz * 0.6;
      }
      this.moveInArena(me, mx, mz, out, 0.85);
    } else {
      this.peeking = false;
      this.blockedTime = 0;
      this.strafeTimer -= dt;
      if (this.strafeTimer <= 0) {
        this.strafeSide = Math.random() < 0.5 ? 1 : -1;
        this.strafeTimer = 0.7 + Math.random() * 1.1;
      }
      const minPref = me.archetype === 'elf_green' || me.archetype === 'elf_red' ? 3.5 : this.preferredMinDist;
      const maxPref = this.preferredMaxDist;
      const radial = dist > maxPref ? 0.8 : dist < minPref ? -0.8 : 0;
      this.moveInArena(me, rightX * this.strafeSide + nx * radial, rightZ * this.strafeSide + nz * radial, out, 0.85);
    }

    return out;
  }
}
