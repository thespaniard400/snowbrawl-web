import { TOWN } from './coords';
import { SimEvent } from './fighter';
import { TownInteractionTarget } from './gameWorld';
import { BoulderSim, SnowballSim } from './projectiles';
import { SeededRng } from './rng';
import { SnowFieldSim } from './snowField';

export type SignalAspect = 'green' | 'yellow' | 'red';
export type CarState = 'drive' | 'swerve' | 'crashed' | 'recover';

export interface PedObstacle {
  x: number;
  z: number;
  state?: string;
}

const CAR_LEN = 4.2;
const HALF_LEN = 2.1;
const STOP_BACK = TOWN.HALF_STREET + 2.0; // 4.70 m before intersection center -> front bumper clears 3.95 ± 0.55 m crosswalk

export const CAR_MODEL_WEIGHTS = [
  'car_red',
  'car_red',
  'car_red',
  'car_blue',
  'car_blue',
  'car_blue',
  'car_suv_yellow',
  'car_suv_yellow',
  'car_suv_yellow',
  'car_jeep_green',
  'car_jeep_green',
  'car_jeep_green',
  'car_pickup_orange',
  'car_pickup_orange',
  'car_pickup_orange',
  'car_police',
  'car_firetruck',
] as const;

const CIVILIAN_CAR_MODELS = [
  'car_red',
  'car_blue',
  'car_suv_yellow',
  'car_jeep_green',
  'car_pickup_orange',
] as const;

function shuffleInPlace<T>(arr: T[], rng: SeededRng): T[] {
  for (let i = arr.length - 1; i > 0; i--) {
    const j = Math.floor(rng.next() * (i + 1));
    const tmp = arr[i];
    arr[i] = arr[j];
    arr[j] = tmp;
  }
  return arr;
}

export interface LaneDef {
  originX: number;
  originZ: number;
  dirX: number;
  dirZ: number;
  isEW: boolean;
  curbSign: 1 | -1;
  /** Intersections along this lane (S coordinates) where cars stop on red before crossing perpendicular streets. */
  stopLines: [number, number];
}

export interface CarSim {
  id: number;
  laneIdx: number;
  modelName: string;
  s: number;
  v: number;
  v0: number;
  lat: number;
  yawOff: number;
  swerveSign: 1 | -1;
  jolt: number;
  wobble: number;
  hits: number;
  state: CarState;
  stateT: number;
  braking: boolean;
  crashHornPending: boolean;
  blockedByCrash: boolean;
  crashQueueHornCooldown: number;
  sirenActive: boolean;
  sirenTimer: number;
}

/**
 * Pure-TS deterministic 4-street Georgetown traffic simulation with intersection traffic signals,
 * car-following kinematics, and snowball/boulder curb crashes.
 */
export class TownTrafficSim implements TownInteractionTarget {
  readonly lanes: LaneDef[] = [];
  readonly cars: CarSim[] = [];

  readonly carsPerLane = 3;
  readonly laneHalfLength = 62.0;
  readonly cruiseSpeed = 6.2;
  readonly accel = 4.2;
  readonly comfortBrake = 7.0;
  readonly minGap = 1.6;
  readonly headway = 0.85;
  readonly greenTime = 9.0;
  readonly yellowTime = 2.5;
  readonly allRedTime = 1.0;
  readonly hitsToCrash = 3;
  readonly crashedTime = 9.0;

  private clockSec = 0;
  private lastHornAt = -10;
  private passGap = 4.5;
  private nextSirenAt = 12.0;
  private readonly passRng = new SeededRng(404);

  constructor(seed = 101) {
    this.buildLanes();
    this.spawnCars(seed);
  }

  private buildLanes(): void {
    const sc = TOWN.STREET_C; // 18.02 m
    const lo = TOWN.LANE_OFFSET; // 1.35 m
    // Stop lines sit before the crosswalk edge (front bumper = car.s + HALF_LEN stops at ±sc - STOP_BACK)
    const stops: [number, number] = [-sc - STOP_BACK, sc - STOP_BACK];

    // Right-hand traffic around the town loop:
    // North EW street (z = +sc): Eastbound (+X) on right-hand side (z = sc - lo), Westbound (-X) on z = sc + lo
    this.lanes.push({ originX: 0, originZ: sc - lo, dirX: 1, dirZ: 0, isEW: true, curbSign: -1, stopLines: stops });
    this.lanes.push({ originX: 0, originZ: sc + lo, dirX: -1, dirZ: 0, isEW: true, curbSign: -1, stopLines: stops });

    // South EW street (z = -sc)
    this.lanes.push({ originX: 0, originZ: -sc - lo, dirX: 1, dirZ: 0, isEW: true, curbSign: -1, stopLines: stops });
    this.lanes.push({ originX: 0, originZ: -sc + lo, dirX: -1, dirZ: 0, isEW: true, curbSign: -1, stopLines: stops });

    // East NS street (x = -sc, screen right): Northbound (+Z) on x = -sc - lo, Southbound (-Z) on x = -sc + lo
    this.lanes.push({ originX: -sc - lo, originZ: 0, dirX: 0, dirZ: 1, isEW: false, curbSign: 1, stopLines: stops });
    this.lanes.push({ originX: -sc + lo, originZ: 0, dirX: 0, dirZ: -1, isEW: false, curbSign: 1, stopLines: stops });

    // West NS street (x = +sc, screen left)
    this.lanes.push({ originX: sc - lo, originZ: 0, dirX: 0, dirZ: 1, isEW: false, curbSign: 1, stopLines: stops });
    this.lanes.push({ originX: sc + lo, originZ: 0, dirX: 0, dirZ: -1, isEW: false, curbSign: 1, stopLines: stops });
  }

  private spawnCars(seed: number): void {
    const rng = new SeededRng(seed);
    let id = 1;
    const span = this.laneHalfLength * 2;
    const spacing = span / this.carsPerLane;

    const totalSlots = this.lanes.length * this.carsPerLane;
    const emergencySlots = new Map<string, string>();
    const ewLanes = shuffleInPlace(
      this.lanes.map((l, i) => (l.isEW ? i : -1)).filter((i) => i >= 0),
      rng
    );
    const nsLanes = shuffleInPlace(
      this.lanes.map((l, i) => (!l.isEW ? i : -1)).filter((i) => i >= 0),
      rng
    );
    if (ewLanes.length >= 2) {
      emergencySlots.set(`${ewLanes[0]}:${Math.floor(rng.next() * this.carsPerLane)}`, 'car_police');
      emergencySlots.set(`${ewLanes[1]}:${Math.floor(rng.next() * this.carsPerLane)}`, 'car_firetruck');
    }
    if (nsLanes.length >= 2) {
      emergencySlots.set(`${nsLanes[0]}:${Math.floor(rng.next() * this.carsPerLane)}`, 'car_police');
      emergencySlots.set(`${nsLanes[1]}:${Math.floor(rng.next() * this.carsPerLane)}`, 'car_firetruck');
    }

    const remainingCount = Math.max(0, totalSlots - emergencySlots.size);
    const civilianDeck: string[] = [];
    for (let i = 0; i < remainingCount; i++) {
      civilianDeck.push(CIVILIAN_CAR_MODELS[i % CIVILIAN_CAR_MODELS.length]);
    }
    shuffleInPlace(civilianDeck, rng);

    for (let li = 0; li < this.lanes.length; li++) {
      const lane = this.lanes[li];
      const baseOffset = rng.uniform(0, spacing * 0.6);
      for (let k = 0; k < this.carsPerLane; k++) {
        let s = -this.laneHalfLength + baseOffset + k * spacing + rng.uniform(-2.0, 2.0);
        // Avoid spawning inside an intersection or on top of a crosswalk
        for (const isectS of [-TOWN.STREET_C, TOWN.STREET_C]) {
          if (Math.abs(s - isectS) < 7.5) s = isectS - 8.5;
        }
        if (s < -this.laneHalfLength) s += span;
        const v0 = this.cruiseSpeed * rng.uniform(0.9, 1.12);
        const modelName = emergencySlots.get(`${li}:${k}`) ?? civilianDeck.pop() ?? rng.choice(CAR_MODEL_WEIGHTS);
        this.cars.push({
          id: id++,
          laneIdx: li,
          modelName,
          s,
          v: v0 * 0.6,
          v0,
          lat: 0,
          yawOff: 0,
          swerveSign: lane.curbSign,
          jolt: 0,
          wobble: 0,
          hits: 0,
          state: 'drive',
          stateT: 0,
          braking: false,
          crashHornPending: false,
          blockedByCrash: false,
          crashQueueHornCooldown: 0,
          sirenActive: false,
          sirenTimer: 0,
        });
        void lane;
      }
    }
  }

  static isEmergencyModel(modelName: string): boolean {
    return modelName === 'car_police' || modelName === 'car_firetruck';
  }

  isCarOnScreen(car: CarSim): boolean {
    const pos = this.getCarWorldPos(car);
    return Math.abs(pos.x) <= 28 && pos.z >= -21 && pos.z <= 25;
  }

  private activateSiren(car: CarSim, durationSec = 15.0): void {
    if (!TownTrafficSim.isEmergencyModel(car.modelName)) return;
    car.sirenTimer = Math.max(car.sirenTimer, durationSec);
    car.sirenActive = true;
  }

  private onCarStruck(hitCar: CarSim): void {
    if (TownTrafficSim.isEmergencyModel(hitCar.modelName)) {
      this.activateSiren(hitCar, 15.0);
    }
    if (!this.isCarOnScreen(hitCar)) return;
    for (const other of this.cars) {
      if (other !== hitCar && TownTrafficSim.isEmergencyModel(other.modelName) && this.isCarOnScreen(other)) {
        this.activateSiren(other, 15.0);
      }
    }
  }

  getActiveSirenAudioTarget(): { kind: 'police' | 'firetruck'; x: number; y: number; z: number } | null {
    let bestOnScreen: { kind: 'police' | 'firetruck'; x: number; y: number; z: number; distSq: number } | null = null;
    let bestNearby: { kind: 'police' | 'firetruck'; x: number; y: number; z: number; distSq: number } | null = null;
    const maxDistSq = 44 * 44;

    for (const car of this.cars) {
      if (!car.sirenActive) continue;
      const pos = this.getCarWorldPos(car);
      const distSq = pos.x * pos.x + pos.z * pos.z;
      const kind = car.modelName === 'car_firetruck' ? 'firetruck' : 'police';
      if (this.isCarOnScreen(car)) {
        if (!bestOnScreen || distSq < bestOnScreen.distSq) {
          bestOnScreen = { kind, x: pos.x, y: pos.y + 1.4, z: pos.z, distSq };
        }
      } else if (distSq <= maxDistSq) {
        if (!bestNearby || distSq < bestNearby.distSq) {
          bestNearby = { kind, x: pos.x, y: pos.y + 1.4, z: pos.z, distSq };
        }
      }
    }

    const picked = bestOnScreen ?? bestNearby;
    return picked ? { kind: picked.kind, x: picked.x, y: picked.y, z: picked.z } : null;
  }

  getSignal(isEW: boolean): SignalAspect {
    return this.getSignalState(isEW).aspect;
  }

  getSignalState(isEW: boolean): { aspect: SignalAspect; timeLeft: number } {
    const halfCycle = this.greenTime + this.yellowTime + this.allRedTime;
    const fullCycle = halfCycle * 2;
    const t = this.clockSec % fullCycle;
    const activeEW = t < halfCycle;
    const localT = t % halfCycle;
    if (isEW !== activeEW) {
      return { aspect: 'red', timeLeft: halfCycle - localT };
    }
    if (localT < this.greenTime) {
      return { aspect: 'green', timeLeft: this.greenTime - localT };
    }
    if (localT < this.greenTime + this.yellowTime) {
      return { aspect: 'yellow', timeLeft: this.greenTime + this.yellowTime - localT };
    }
    return { aspect: 'red', timeLeft: halfCycle - localT };
  }

  hasApproachingSirenOnAxis(ix: number, iz: number, isEW: boolean, maxDist = 28): boolean {
    for (const car of this.cars) {
      if (!car.sirenActive || car.state !== 'drive') continue;
      const lane = this.lanes[car.laneIdx];
      if (lane.isEW !== isEW) continue;
      if (isEW ? Math.abs(lane.originZ - iz) >= TOWN.HALF_STREET : Math.abs(lane.originX - ix) >= TOWN.HALF_STREET) {
        continue;
      }
      const pos = this.getCarWorldPos(car);
      const toPoint = (ix - pos.x) * lane.dirX + (iz - pos.z) * lane.dirZ;
      if (toPoint > -HALF_LEN - 2 && toPoint < maxDist) {
        return true;
      }
    }
    return false;
  }

  hasActiveSirenNear(x: number, z: number, radius = 26): boolean {
    const rSq = radius * radius;
    for (const car of this.cars) {
      if (!car.sirenActive || car.state !== 'drive') continue;
      const pos = this.getCarWorldPos(car);
      const dx = pos.x - x;
      const dz = pos.z - z;
      if (dx * dx + dz * dz <= rSq) return true;
    }
    return false;
  }

  isCrosswalkClear(x1: number, z1: number, x2: number, z2: number, crossesEW: boolean): boolean {
    const midX = (x1 + x2) * 0.5;
    const midZ = (z1 + z2) * 0.5;
    if (this.hasApproachingSirenOnAxis(midX, midZ, crossesEW, 34)) {
      return false;
    }
    for (const car of this.cars) {
      if (car.state === 'crashed') continue;
      const lane = this.lanes[car.laneIdx];
      if (lane.isEW !== crossesEW) continue;
      if (crossesEW ? Math.abs(lane.originZ - midZ) >= TOWN.HALF_STREET : Math.abs(lane.originX - midX) >= TOWN.HALF_STREET) {
        continue;
      }
      const pos = this.getCarWorldPos(car);
      const toCw = (midX - pos.x) * lane.dirX + (midZ - pos.z) * lane.dirZ;
      const approachClear = car.v > 0.35 ? HALF_LEN + 1.5 + car.v * 1.1 : HALF_LEN + 0.8;
      if (toCw > -HALF_LEN - 0.8 && toCw < approachClear) {
        return false;
      }
    }
    return true;
  }

  private idm(v: number, v0: number, gap: number, leadV: number): number {
    const sqrtAB = Math.sqrt(this.accel * this.comfortBrake);
    const sStar = this.minGap + v * this.headway + (v * (v - leadV)) / (2 * sqrtAB);
    const freeTerm = 1 - Math.pow(v / Math.max(v0, 0.1), 4);
    const intTerm = Math.pow(Math.max(sStar, 0) / Math.max(gap, 0.1), 2);
    return this.accel * (freeTerm - intTerm);
  }

  getCarWorldPos(car: CarSim): { x: number; y: number; z: number; yaw: number } {
    const lane = this.lanes[car.laneIdx];
    // Right-hand side perpendicular = dir x up = (-dirZ, dirX)
    const rightX = -lane.dirZ;
    const rightZ = lane.dirX;
    const x = lane.originX + lane.dirX * car.s + rightX * car.lat;
    const z = lane.originZ + lane.dirZ * car.s + rightZ * car.lat;
    const laneYaw = Math.atan2(lane.dirX, lane.dirZ);
    return {
      x,
      y: TOWN.ROAD_TOP,
      z,
      yaw: laneYaw + car.yawOff,
    };
  }

  step(dt: number, emit: (ev: SimEvent) => void, pedestrians: readonly PedObstacle[] = []): void {
    const cdt = Math.min(dt, 0.05);
    this.clockSec += cdt;

    let anySirenActive = false;
    for (const car of this.cars) {
      if (car.sirenTimer > 0) {
        car.sirenTimer = Math.max(0, car.sirenTimer - cdt);
        car.sirenActive = car.sirenTimer > 0;
        if (car.sirenActive) anySirenActive = true;
      } else {
        car.sirenActive = false;
      }
    }
    if (!anySirenActive && this.clockSec >= this.nextSirenAt) {
      const candidates = this.cars.filter(
        (c) =>
          TownTrafficSim.isEmergencyModel(c.modelName) &&
          c.state === 'drive' &&
          c.s >= -46 &&
          c.s <= 10
      );
      if (candidates.length > 0) {
        const picked = candidates[Math.floor(this.passRng.next() * candidates.length)];
        this.activateSiren(picked, 16.0);
        this.nextSirenAt = this.clockSec + this.passRng.uniform(35, 55);
      }
    }

    const span = this.laneHalfLength * 2;

    for (const car of this.cars) {
      const lane = this.lanes[car.laneIdx];
      car.jolt *= Math.exp(-9 * cdt);
      car.wobble *= Math.exp(-6 * cdt);

      if (car.state === 'swerve') {
        const TURN_RADIUS = 5.2;
        const MAX_SWERVE_V = 12.5;
        const SWERVE_ACCEL = 10.0;
        const STEER_RAMP_S = 0.07;

        car.stateT += cdt;
        car.braking = false;
        car.v = Math.min(MAX_SWERVE_V, car.v + SWERVE_ACCEL * cdt);

        const steer = Math.min(1, car.stateT / STEER_RAMP_S);
        const nextYaw = car.yawOff + -car.swerveSign * steer * (car.v / TURN_RADIUS) * cdt;
        car.yawOff = Math.max(-0.92, Math.min(0.92, nextYaw));

        // Integrate strictly along the car's nose heading (yaw = laneYaw + yawOff)
        car.s += car.v * Math.cos(car.yawOff) * cdt;
        car.lat -= car.v * Math.sin(car.yawOff) * cdt;
        if (car.s > this.laneHalfLength) car.s -= span;
        if (car.s < -this.laneHalfLength) car.s += span;

        car.wobble = car.swerveSign * 0.14 * steer;
        const bumperLat = Math.abs(car.lat) + HALF_LEN * Math.sin(Math.abs(car.yawOff));

        if (bumperLat >= 2.85 || Math.abs(car.lat) >= 1.55 || car.stateT >= 0.8) {
          car.state = 'crashed';
          car.stateT = 0;
          car.v = 0;
          car.braking = true;
          car.jolt = 0.34;
          car.wobble = car.swerveSign * 0.22;
          car.crashHornPending = true;
          car.blockedByCrash = false;
          const pos = this.getCarWorldPos(car);
          const fwdX = Math.sin(pos.yaw);
          const fwdZ = Math.cos(pos.yaw);
          const noseX = pos.x + fwdX * HALF_LEN;
          const noseZ = pos.z + fwdZ * HALF_LEN;
          emit({ type: 'car_crash', x: noseX, y: pos.y + 0.8, z: noseZ });
          emit({
            type: 'burst',
            x: noseX,
            y: pos.y + 0.9,
            z: noseZ,
            radius: 0.45,
            awayX: -fwdX,
            awayZ: -fwdZ,
            chunks: 10,
            speedScale: 0.55,
            life: 0.5,
          });
        }
        continue;
      }

      if (car.state === 'crashed') {
        car.stateT += cdt;
        car.braking = true;
        if (car.crashHornPending && car.stateT >= 0.35) {
          car.crashHornPending = false;
          this.lastHornAt = this.clockSec;
          const pos = this.getCarWorldPos(car);
          emit({ type: 'car_horn', x: pos.x, y: pos.y + 0.8, z: pos.z });
        }
        if (car.stateT >= this.crashedTime) {
          car.state = 'recover';
          car.stateT = 0;
          car.hits = 0;
          car.crashHornPending = false;
          car.blockedByCrash = false;
        }
        continue;
      }

      if (car.state === 'recover') {
        const TURN_RADIUS = 5.2;
        car.stateT += cdt;
        const revSpeed = Math.min(2.6, 5.2 * car.stateT);
        const vSigned = -revSpeed;

        car.yawOff += -car.swerveSign * (vSigned / TURN_RADIUS) * cdt;
        if (car.swerveSign * car.yawOff > 0) car.yawOff = 0;

        car.s += vSigned * Math.cos(car.yawOff) * cdt;
        car.lat -= vSigned * Math.sin(car.yawOff) * cdt;
        if (car.s > this.laneHalfLength) car.s -= span;
        if (car.s < -this.laneHalfLength) car.s += span;

        car.v = 0;
        car.braking = false;
        if (car.swerveSign * car.lat <= 0.06 || Math.abs(car.yawOff) <= 0.04 || car.stateT >= 2.8) {
          car.lat = 0;
          car.yawOff = 0;
          car.v = 0;
          car.state = 'drive';
          car.stateT = 0;
        }
        continue;
      }

      // 'drive' state: IDM car-following, bumper-accurate signals, cross-traffic clearance, and pedestrian yielding
      let gapToAhead = 999;
      let leadV = car.v0;
      let leadCar: CarSim | undefined;
      for (const other of this.cars) {
        if (other.id === car.id || other.laneIdx !== car.laneIdx) continue;
        let ds = other.s - car.s;
        if (ds < 0) ds += span;
        const extraGap = other.state === 'crashed' || other.state === 'recover' ? 3.8 : 0;
        const gap = ds - CAR_LEN - extraGap;
        if (gap < gapToAhead) {
          gapToAhead = gap;
          leadV = other.v;
          leadCar = other;
        }
      }
      const aheadIsCrashQueue =
        leadCar !== undefined &&
        gapToAhead < 4.5 &&
        (leadCar.state === 'crashed' || leadCar.state === 'recover' || leadCar.blockedByCrash);

      const targetV0 = car.sirenActive ? car.v0 * 1.45 : car.v0;
      let a = gapToAhead < 900 ? this.idm(car.v, targetV0, gapToAhead, leadV) : this.idm(car.v, targetV0, 1e6, 0);
      let holdStop = false;

      // Check traffic light ahead (measured from front bumper = car.s + HALF_LEN)
      const sig = this.getSignal(lane.isEW);
      const bumper = car.s + HALF_LEN;
      for (const sl of lane.stopLines) {
        const toLine = sl - bumper;
        if (toLine < -0.35 || toLine > 18.0) continue;

        const sInt = sl + STOP_BACK;
        const ix = lane.originX + lane.dirX * sInt;
        const iz = lane.originZ + lane.dirZ * sInt;
        const sirenOnCrossStreet = !car.sirenActive && this.hasApproachingSirenOnAxis(ix, iz, !lane.isEW, 30);

        if (!car.sirenActive && (sig !== 'green' || sirenOnCrossStreet)) {
          const stopDistNeed = (car.v * car.v) / (2 * this.comfortBrake);
          const shouldStop = sig === 'red' || sirenOnCrossStreet || toLine > stopDistNeed;
          if (shouldStop) {
            a = Math.min(a, this.idm(car.v, targetV0, Math.max(toLine, 0.05) + this.minGap, 0));
            if ((sig === 'red' || sirenOnCrossStreet) && toLine <= 0.25 && car.v < 0.9) {
              holdStop = true;
            }
          }
        } else if (toLine <= 5.0) {
          // Wait before entering intersection if cross-traffic is still clearing the box
          for (const other of this.cars) {
            if (other.state === 'crashed') continue;
            const otherLane = this.lanes[other.laneIdx];
            if (otherLane.isEW === lane.isEW) continue;
            const opos = this.getCarWorldPos(other);
            if (Math.abs(opos.x - ix) < 3.8 && Math.abs(opos.z - iz) < 3.8) {
              a = Math.min(a, this.idm(car.v, targetV0, Math.max(toLine, 0.05) + this.minGap, 0));
              if (toLine <= 0.2 && car.v < 0.9) {
                holdStop = true;
              }
              break;
            }
          }
        }
      }

      // Yield to any pedestrian in the roadway / crosswalk ahead (sidewalk peds sit at |lat| >= 1.75 m)
      if (pedestrians.length > 0) {
        const pos = this.getCarWorldPos(car);
        const fwdX = lane.dirX;
        const fwdZ = lane.dirZ;
        const rightX = -lane.dirZ;
        const rightZ = lane.dirX;
        for (const ped of pedestrians) {
          const rx = ped.x - pos.x;
          const rz = ped.z - pos.z;
          const lat = rx * rightX + rz * rightZ;
          if (Math.abs(lat) >= 1.35) continue;
          const fwd = rx * fwdX + rz * fwdZ;
          if (fwd <= HALF_LEN - 0.45 || fwd >= HALF_LEN + 11.0) continue;

          const pedGap = fwd - HALF_LEN - 0.85;
          if (pedGap <= 0.15) {
            holdStop = true;
          } else {
            a = Math.min(a, this.idm(car.v, car.v0, Math.max(pedGap, 0.05) + this.minGap, 0));
            if (pedGap < 2.2) {
              a = Math.min(a, -2.5 * this.comfortBrake);
            }
          }
          if (pedGap < 1.5 && car.v > 2.0 && this.clockSec - this.lastHornAt > 12.0) {
            this.lastHornAt = this.clockSec;
            emit({ type: 'car_horn', x: pos.x, y: pos.y + 0.8, z: pos.z });
          }
        }
      }

      a = Math.max(a, -3 * this.comfortBrake);
      if (holdStop) {
        car.v = 0;
        car.braking = true;
      } else {
        car.v = Math.max(0, car.v + a * cdt);
        car.braking = a < -1.5 || (car.v < 0.25 && a <= 0);
      }

      car.s += car.v * cdt;
      if (car.s > this.laneHalfLength) {
        car.s -= span;
        car.sirenTimer = 0;
        car.sirenActive = false;
      }

      if (aheadIsCrashQueue && car.v < 0.8) {
        if (!car.blockedByCrash) {
          car.blockedByCrash = true;
          car.crashQueueHornCooldown = 0.55 + ((car.id * 37) % 10) * 0.08;
        }
        car.crashQueueHornCooldown -= cdt;
        if (car.crashQueueHornCooldown <= 0) {
          if (this.clockSec - this.lastHornAt > 2.2) {
            this.lastHornAt = this.clockSec;
            const pos = this.getCarWorldPos(car);
            emit({ type: 'car_horn', x: pos.x, y: pos.y + 0.8, z: pos.z });
            car.crashQueueHornCooldown = 4.2 + ((car.id * 29) % 10) * 0.25;
          } else {
            car.crashQueueHornCooldown = 0.8;
          }
        }
      } else if (!aheadIsCrashQueue || car.v >= 1.2) {
        car.blockedByCrash = false;
        car.crashQueueHornCooldown = 0;
      }
    }

    this.passGap -= cdt;
    if (this.passGap <= 0) {
      for (const car of this.cars) {
        if (car.state !== 'drive' || car.v <= 3.5) continue;
        const lead = car.v * 1.1;
        if (car.s < -lead && car.s > -lead - 3.5) {
          const pos = this.getCarWorldPos(car);
          emit({ type: 'car_pass', x: pos.x, y: pos.y + 0.8, z: pos.z });
          this.passGap = this.passRng.uniform(7.5, 14.0);
          break;
        }
      }
    }
  }

  private startSwerve(car: CarSim, pos: { x: number; y: number; z: number }, emit: (ev: SimEvent) => void): void {
    car.state = 'swerve';
    car.stateT = 0;
    car.braking = false;
    car.crashHornPending = false;
    car.blockedByCrash = false;
    car.crashQueueHornCooldown = 0;
    car.swerveSign = this.lanes[car.laneIdx].curbSign;
    car.v = Math.max(car.v + 3.2, 8.5);
    emit({ type: 'car_skid', x: pos.x, y: pos.y + 0.5, z: pos.z });
  }

  handleHits(snowballs: SnowballSim[], boulders: BoulderSim[], _field: SnowFieldSim, emit: (ev: SimEvent) => void): void {
    const carHalfLen = 2.05;
    const carHalfWid = 1.15;

    for (const car of this.cars) {
      if (car.state === 'crashed' || car.state === 'swerve') continue;
      const pos = this.getCarWorldPos(car);
      const fwdX = Math.sin(pos.yaw);
      const fwdZ = Math.cos(pos.yaw);
      const rightX = -fwdZ;
      const rightZ = fwdX;

      for (const s of snowballs) {
        if (!s.alive) continue;
        if (Math.abs(s.x) < TOWN.STREET_IN - 1.5 && Math.abs(s.z) < TOWN.STREET_IN - 1.5) continue;
        if (s.y < 0.1 || s.y > 2.6) continue;

        const dx = s.x - pos.x;
        const dz = s.z - pos.z;
        const along = Math.abs(dx * fwdX + dz * fwdZ);
        const across = Math.abs(dx * rightX + dz * rightZ);
        if (along <= carHalfLen + s.radius && across <= carHalfWid + s.radius) {
          s.alive = false;
          car.hits++;
          car.wobble = 0.14;
          this.onCarStruck(car);
          emit({ type: 'car_hit', x: s.x, y: s.y, z: s.z });
          emit({
            type: 'burst',
            x: s.x,
            y: s.y,
            z: s.z,
            radius: 0.25,
            awayX: -s.vx,
            awayZ: -s.vz,
            chunks: 8,
            speedScale: 0.45,
            life: 0.4,
          });
          if (car.hits >= this.hitsToCrash) {
            this.startSwerve(car, pos, emit);
            break;
          } else {
            car.v = Math.max(0, car.v * 0.65);
            if (this.clockSec - this.lastHornAt > 2.5) {
              this.lastHornAt = this.clockSec;
              emit({ type: 'car_horn', x: pos.x, y: pos.y + 0.8, z: pos.z });
            }
          }
        }
      }

      if (car.hits >= this.hitsToCrash) continue;

      for (const b of boulders) {
        if (!b.alive) continue;
        if (Math.abs(b.x) < TOWN.STREET_IN - 1.5 && Math.abs(b.z) < TOWN.STREET_IN - 1.5) continue;
        const dx = b.x - pos.x;
        const dz = b.z - pos.z;
        const along = Math.abs(dx * fwdX + dz * fwdZ);
        const across = Math.abs(dx * rightX + dz * rightZ);
        if (along <= carHalfLen + b.radius && across <= carHalfWid + b.radius) {
          b.alive = false;
          car.hits = this.hitsToCrash;
          this.startSwerve(car, pos, emit);
          this.onCarStruck(car);
          emit({
            type: 'burst',
            x: b.x,
            y: b.y,
            z: b.z,
            radius: b.radius,
            awayX: -b.dirX,
            awayZ: -b.dirZ,
          });
          break;
        }
      }
    }
  }
}
