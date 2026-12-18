import { FighterSim, SimEvent, ThrowLaunchData } from './fighter';
import { SnowFieldSim } from './snowField';
import { hitsTownObstacle } from './townObstacles';

/**
 * Thrown snowball projectile (port of ASnowballProjectile).
 */
export class SnowballSim {
  readonly id: number;
  readonly ownerId: string;
  readonly team: number;

  x: number;
  y: number;
  z: number;
  vx: number;
  vy: number;
  vz: number;

  readonly radius = 0.18;
  readonly gravity = 9.8;
  readonly splatRadius = 0.45;
  readonly splatDelta = 0.22;
  readonly maxLife = 6.0;

  age = 0;
  alive = true;

  constructor(id: number, ownerId: string, team: number, launch: ThrowLaunchData) {
    this.id = id;
    this.ownerId = ownerId;
    this.team = team;
    this.x = launch.originX;
    this.y = launch.originY;
    this.z = launch.originZ;
    this.vx = launch.velX;
    this.vy = launch.velY;
    this.vz = launch.velZ;
  }

  step(dt: number, field: SnowFieldSim, fighters: readonly FighterSim[], emit: (ev: SimEvent) => void): void {
    if (!this.alive) return;
    this.age += dt;
    if (this.age >= this.maxLife) {
      this.alive = false;
      return;
    }

    const speed = Math.hypot(this.vx, this.vy, this.vz);
    const subSteps = Math.max(1, Math.ceil((speed * dt) / 0.15));
    const subDt = dt / subSteps;

    for (let s = 0; s < subSteps && this.alive; s++) {
      this.x += this.vx * subDt;
      this.y += this.vy * subDt - 0.5 * this.gravity * subDt * subDt;
      this.vy -= this.gravity * subDt;
      this.z += this.vz * subDt;

      // 1) Hit living fighter
      for (const f of fighters) {
        const isMenuLobber = f.id.startsWith('menu_');
        if (
          f.id === this.ownerId ||
          f.knockedOut ||
          f.arrestedByCopId !== null ||
          f.arrestedOut ||
          f.eatenByYetiId !== null ||
          f.eatenOut ||
          (!isMenuLobber && f.team === this.team)
        ) {
          continue;
        }
        if (Math.hypot(this.x - f.x, this.z - f.z) <= this.radius + f.capsuleRadius && this.y >= f.y - 0.1 && this.y <= f.y + f.capsuleHeight) {
          f.takeHit(this.vx, this.vz, this.x, this.y, this.z, emit);
          this.alive = false;
          return;
        }
      }

      // 2) Hit deformable snow field
      if (Math.abs(this.x) <= field.halfExtent && Math.abs(this.z) <= field.halfExtent) {
        const surfH = field.sampleHeightBilinear(this.x, this.z);
        if (this.y - this.radius <= surfH) {
          field.applyBrush(this.x, this.z, this.splatRadius, this.splatDelta);
          const len = Math.hypot(this.vx, this.vz) || 1;
          emit({
            type: 'hit_snow',
            x: this.x,
            y: surfH,
            z: this.z,
            dirX: -this.vx / len,
            dirZ: -this.vz / len,
          });
          emit({
            type: 'burst',
            x: this.x,
            y: surfH + 0.08,
            z: this.z,
            radius: 0.18,
            awayX: -this.vx / len,
            awayZ: -this.vz / len,
            chunks: 6,
            speedScale: 0.4,
            life: 0.35,
          });
          this.alive = false;
          return;
        }
      } else if (this.y - this.radius <= 0.1) {
        emit({ type: 'hit_snow', x: this.x, y: 0.1, z: this.z, dirX: -this.vx, dirZ: -this.vz });
        this.alive = false;
        return;
      }

      // 3) Hit fence / lamp / bench / building
      if (this.y < 3.5 && hitsTownObstacle(this.x, this.z, this.radius).hit) {
        const len = Math.hypot(this.vx, this.vz) || 1;
        emit({ type: 'hit_snow', x: this.x, y: this.y, z: this.z, dirX: -this.vx / len, dirZ: -this.vz / len });
        emit({
          type: 'burst',
          x: this.x,
          y: this.y,
          z: this.z,
          radius: 0.2,
          awayX: -this.vx / len,
          awayZ: -this.vz / len,
          chunks: 6,
          speedScale: 0.4,
          life: 0.35,
        });
        this.alive = false;
        return;
      }
    }
  }
}

export const FULL_BOULDER_RADIUS = 0.62;

/**
 * Launched rolled boulder (port of ASnowBoulder):
 * Bulldozes walls up to 4.5x its own volume (or plows endlessly once full-sized),
 * swallows large victims into its spinning snow mass, and bursts against fences or buildings.
 */
export class BoulderSim {
  readonly id: number;
  readonly ownerId: string;
  readonly team: number;
  readonly isFullBoulder: boolean;

  x: number;
  y: number;
  z: number;
  readonly dirX: number;
  readonly dirZ: number;
  radius: number;
  bottomY: number;

  speed = 9.5;
  readonly maxTravel = 17.0;
  readonly bulldozeSpacing = 0.6;
  readonly bulldozeStep = 0.7;
  readonly knockoutRadius = 0.4;
  readonly plowCapacity = 4.5;
  readonly pileProbeLength = 2.4;
  readonly contactHeight = 0.15;
  readonly captureMinRadius = FULL_BOULDER_RADIUS;
  readonly captureFitRadius = 0.66;
  readonly townHalfExtent = 28.0;

  travelled = 0;
  nextBulldozeAt = 0;
  plowBudget: number;
  inPile = false;
  spinRad = 0;
  alive = true;

  readonly alreadyHit = new Set<string>();
  readonly captiveIds: string[] = [];

  constructor(id: number, ownerId: string, team: number, x: number, y: number, z: number, dirX: number, dirZ: number, radius: number) {
    this.id = id;
    this.ownerId = ownerId;
    this.team = team;
    const len = Math.hypot(dirX, dirZ) || 1;
    this.dirX = dirX / len;
    this.dirZ = dirZ / len;
    this.radius = radius;
    this.isFullBoulder = radius >= FULL_BOULDER_RADIUS;
    this.x = x;
    this.y = y;
    this.z = z;
    this.bottomY = y - radius;
    this.plowBudget = this.isFullBoulder ? Number.POSITIVE_INFINITY : this.plowCapacity * (4 / 3) * Math.PI * radius ** 3;
  }

  static captiveLocalDir(slotRad: number): [number, number, number] {
    // Ball spins around local right/X axis, so forward/up slots in ball-mesh space stay on the rolling rim
    return [0, Math.sin(slotRad), Math.cos(slotRad)];
  }

  step(dt: number, field: SnowFieldSim, fighters: readonly FighterSim[], emit: (ev: SimEvent) => void): void {
    if (!this.alive) return;

    const startX = this.x;
    const startZ = this.z;
    const stepLen = Math.max(this.radius * this.bulldozeSpacing, 0.12);
    const frameEnd = this.travelled + this.speed * dt;

    // 1) Bulldoze snow walls along travel
    while (this.nextBulldozeAt <= frameEnd) {
      const distAhead = this.nextBulldozeAt - this.travelled;
      const atX = startX + this.dirX * distAhead;
      const atZ = startZ + this.dirZ * distAhead;
      this.nextBulldozeAt += stepLen;

      if (Math.abs(atX) > field.halfExtent || Math.abs(atZ) > field.halfExtent) {
        continue;
      }

      const floorLocal = this.bottomY + 0.02;
      const aheadX = atX + this.dirX * this.radius * 0.7;
      const aheadZ = atZ + this.dirZ * this.radius * 0.7;
      const before = field.getHeightAtWorld(aheadX, aheadZ);

      if (before <= floorLocal + this.contactHeight) {
        this.inPile = false;
      } else if (!this.inPile) {
        const probeAX = atX + this.dirX * this.radius * 0.3;
        const probeAZ = atZ + this.dirZ * this.radius * 0.3;
        const { volume } = field.measureSnowVolume(
          probeAX,
          probeAZ,
          probeAX + this.dirX * this.pileProbeLength,
          probeAZ + this.dirZ * this.pileProbeLength,
          this.radius,
          floorLocal + 0.08
        );
        if (volume > this.plowBudget) {
          this.burstAgainst(
            atX + this.dirX * this.radius * 0.5,
            atZ + this.dirZ * this.radius * 0.5,
            field,
            fighters,
            emit
          );
          return;
        }
        this.plowBudget -= volume;
        this.inPile = true;
      }

      if (before <= floorLocal + 0.01) {
        continue;
      }

      field.applyBrush(aheadX, aheadZ, this.radius * 1.45, -this.bulldozeStep, floorLocal, floorLocal);
      if (!this.isFullBoulder && before > floorLocal + 0.3) {
        this.speed *= 0.97;
      }
    }

    // 2) Roll forward (follows ground only downward)
    const moveStep = this.speed * dt;
    this.x += this.dirX * moveStep;
    this.z += this.dirZ * moveStep;
    const onField = Math.abs(this.x) <= field.halfExtent && Math.abs(this.z) <= field.halfExtent;
    const groundY = onField ? field.getHeightAtWorld(this.x, this.z) : 0;
    this.bottomY = Math.min(this.bottomY, Math.max(groundY, this.bottomY - 4.0 * dt));
    this.y = this.bottomY + this.radius;
    this.travelled += moveStep;
    this.spinRad += moveStep / Math.max(this.radius, 0.1);

    // 3) Hit enemy fighters & optionally swallow them (allow rolling either menu lobber on start menu)
    for (const f of fighters) {
      const isMenuLobber = f.id.startsWith('menu_');
      if (
        f.id === this.ownerId ||
        f.knockedOut ||
        f.arrestedByCopId !== null ||
        f.arrestedOut ||
        f.eatenByYetiId !== null ||
        f.eatenOut ||
        (!isMenuLobber && f.team === this.team) ||
        this.alreadyHit.has(f.id)
      ) {
        continue;
      }
      const distXZ = Math.hypot(f.x - this.x, f.z - this.z);
      if (distXZ < this.radius + f.capsuleRadius && Math.abs(f.y + 0.88 - this.y) < this.radius + 0.88) {
        this.alreadyHit.add(f.id);
        if (f.archetype === 'yeti') {
          // Boulders shove & stun the Yeti (rescuing any kid he's eating) and burst, never rolling him up!
          const pushSpeed = this.isFullBoulder ? 13.5 : 9.5;
          const stunSec = this.isFullBoulder ? 2.4 : 1.7;
          const damage = this.radius >= this.knockoutRadius ? 2 : 1;
          f.applyBoulderPushStun(this.dirX, this.dirZ, pushSpeed, stunSec, damage, field, emit);
          this.burstAgainst(this.x, this.z, field, fighters, emit);
          return;
        }
        if (this.radius >= this.knockoutRadius) {
          f.knockOut(this.dirX, this.dirZ, field, emit);
          if (this.radius >= this.captureMinRadius) {
            this.capture(f);
          }
        } else {
          f.takeHit(this.dirX, this.dirZ, this.x, this.y, this.z, emit);
        }
      }
    }

    // 4) Town obstacles (corner fence, lamps, benches, facades — gap in center lets it roll out!)
    const hitObs = hitsTownObstacle(this.x, this.z, this.radius);
    if (hitObs.hit) {
      this.burstAgainst(hitObs.contactX, hitObs.contactZ, field, fighters, emit);
      return;
    }

    // 5) Out of steam (partial boulders) or town bounds -> crumble
    const outOfSteam = !this.isFullBoulder && (this.travelled >= this.maxTravel || this.speed < 2.5);
    if (outOfSteam || Math.abs(this.x) > this.townHalfExtent || Math.abs(this.z) > this.townHalfExtent) {
      this.crumble(field, fighters, emit);
    }
  }

  private capture(f: FighterSim): void {
    const slotDeg = 110 + 135 * this.captiveIds.length;
    const slotRad = (slotDeg * Math.PI) / 180;
    this.captiveIds.push(f.id);
    f.setCapturedBy(this.id, slotRad);
    if (this.radius < this.captureFitRadius) {
      this.radius = this.captureFitRadius;
      this.y = this.bottomY + this.radius;
      this.plowBudget = Math.max(this.plowBudget, this.plowCapacity * (4 / 3) * Math.PI * this.radius ** 3 * 0.5);
    }
    this.speed *= 0.9;
  }

  private releaseCaptives(field: SnowFieldSim, fighters: readonly FighterSim[]): void {
    if (this.captiveIds.length === 0) return;
    const baseGx = this.x + this.dirX * this.radius * 1.1;
    const baseGz = this.z + this.dirZ * this.radius * 1.1;
    for (let i = 0; i < this.captiveIds.length; i++) {
      const f = fighters.find((c) => c.id === this.captiveIds[i]);
      if (!f) continue;
      const spread = (i - (this.captiveIds.length - 1) * 0.5) * 0.65;
      const maxC = field.halfExtent - f.capsuleRadius;
      const gx = Math.max(-maxC, Math.min(maxC, baseGx - this.dirZ * spread));
      const gz = Math.max(-maxC, Math.min(maxC, baseGz + this.dirX * spread));
      const gy = Math.max(0, field.sampleHeightBilinear(gx, gz));
      f.releaseFromBoulder(gx, gy, gz, this.dirX, this.dirZ);
    }
    this.captiveIds.length = 0;
  }

  private burstAgainst(
    contactX: number,
    contactZ: number,
    field: SnowFieldSim,
    fighters: readonly FighterSim[],
    emit: (ev: SimEvent) => void
  ): void {
    const faceX = contactX + this.dirX * this.radius * 0.3;
    const faceZ = contactZ + this.dirZ * this.radius * 0.3;
    const nearStage =
      Math.abs(this.x) <= field.halfExtent + this.radius + 0.6 &&
      Math.abs(this.z) <= field.halfExtent + this.radius + 0.6;
    if (nearStage) {
      const margin = field.halfExtent - 0.35;
      const dx = Math.max(-margin, Math.min(margin, faceX));
      const dz = Math.max(-margin, Math.min(margin, faceZ));
      field.depositBurst(dx, dz, this.radius);
    }
    emit({
      type: 'hit_snow',
      x: this.x,
      y: this.y,
      z: this.z,
      dirX: -this.dirX,
      dirZ: -this.dirZ,
    });
    emit({
      type: 'burst',
      x: this.x,
      y: this.y,
      z: this.z,
      radius: this.radius,
      awayX: -this.dirX,
      awayZ: -this.dirZ,
    });
    this.alive = false;
    this.releaseCaptives(field, fighters);
  }

  private crumble(field: SnowFieldSim, fighters: readonly FighterSim[], emit: (ev: SimEvent) => void): void {
    const onField = Math.abs(this.x) <= field.halfExtent && Math.abs(this.z) <= field.halfExtent;
    if (onField) {
      const margin = field.halfExtent - 0.35;
      const dx = Math.max(-margin, Math.min(margin, this.x - this.dirX * this.radius * 0.3));
      const dz = Math.max(-margin, Math.min(margin, this.z - this.dirZ * this.radius * 0.3));
      field.depositBurst(dx, dz, this.radius);
    }
    emit({
      type: 'hit_snow',
      x: this.x,
      y: this.y,
      z: this.z,
      dirX: -this.dirX,
      dirZ: -this.dirZ,
    });
    emit({
      type: 'burst',
      x: this.x,
      y: this.y,
      z: this.z,
      radius: this.radius,
      awayX: -this.dirX,
      awayZ: -this.dirZ,
    });
    this.alive = false;
    this.releaseCaptives(field, fighters);
  }
}
