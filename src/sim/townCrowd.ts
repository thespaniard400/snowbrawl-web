import { TOWN } from './coords';
import { SimEvent } from './fighter';
import { TownInteractionTarget } from './gameWorld';
import { BoulderSim, SnowballSim } from './projectiles';
import { SeededRng } from './rng';
import { SnowFieldSim } from './snowField';
import { TownTrafficSim } from './townTraffic';

export type PedState = 'walk' | 'stop' | 'wait_cross' | 'fall' | 'lie' | 'getup';

export interface CrowdNode {
  x: number;
  z: number;
  edges: number[];
}

export interface CrowdEdge {
  a: number;
  b: number;
  kind: 'square' | 'shop' | 'crosswalk';
  crossesEW: boolean;
  faceX: number;
  faceZ: number;
  len: number;
}

const PED_SPACING = 0.62;
const PED_LOOK_AHEAD = 1.25;
const SIDEWALK_HALF_WIDTH = 0.85;
const CROSSWALK_HALF_WIDTH = 0.55;

export interface PedSim {
  id: number;
  x: number;
  z: number;
  edge: number;
  toNode: number;
  speed: number;
  baseSpeed: number;
  state: PedState;
  stateT: number;
  stateDur: number;
  stopAt: number;
  yaw: number;
  wantYaw: number;
  headingX: number;
  headingZ: number;
  tilt: number; // 0 upright .. 1 fallen
  fallYaw: number;
  fleeLeft: number;
  fleeFromX: number;
  fleeFromZ: number;
  coatColorIdx: number;
  scale: number;
  cheers: boolean;
  watching: boolean;
}

/**
 * Pure-TS sidewalk pedestrian & spectator simulation (port of ATownCrowd).
 */
export class TownCrowdSim implements TownInteractionTarget {
  readonly nodes: CrowdNode[] = [];
  readonly edges: CrowdEdge[] = [];
  readonly people: PedSim[] = [];
  readonly numPeople = 12;

  private readonly rng = new SeededRng(303);

  constructor() {
    this.buildSidewalkGraph();
    this.spawnPeople();
  }

  private addNode(x: number, z: number): number {
    this.nodes.push({ x, z, edges: [] });
    return this.nodes.length - 1;
  }

  private addEdge(a: number, b: number, kind: 'square' | 'shop' | 'crosswalk', faceX = 0, faceZ = 0, crossesEW = false): void {
    const na = this.nodes[a];
    const nb = this.nodes[b];
    const len = Math.hypot(nb.x - na.x, nb.z - na.z);
    const idx = this.edges.length;
    this.edges.push({ a, b, kind, crossesEW, faceX, faceZ, len });
    na.edges.push(idx);
    nb.edges.push(idx);
  }

  private buildSidewalkGraph(): void {
    // Inner square sidewalks around TOWN.STREET_IN - 1.25 = 14.07 m
    const inS = TOWN.STREET_IN - 1.25;
    // Outer shopfront sidewalks around TOWN.STREET_OUT + 1.25 = 21.97 m
    const outS = TOWN.STREET_OUT + 1.25;
    const farS = 36.0;

    // 4 inner square corners (SW, SE, NE, NW in world XZ)
    const iSW = this.addNode(inS, -inS);
    const iSE = this.addNode(-inS, -inS);
    const iNE = this.addNode(-inS, inS);
    const iNW = this.addNode(inS, inS);

    this.addEdge(iSW, iSE, 'square', 0, 1); // South sidewalk looking North (+Z)
    this.addEdge(iSE, iNE, 'square', 1, 0); // East sidewalk looking West (+X)
    this.addEdge(iNE, iNW, 'square', 0, -1); // North sidewalk looking South (-Z)
    this.addEdge(iNW, iSW, 'square', -1, 0); // West sidewalk looking East (-X)

    // Outer crosswalk landing corners across streets
    const oSW_S = this.addNode(inS, -outS);
    const oSE_S = this.addNode(-inS, -outS);
    const oSE_E = this.addNode(-outS, -inS);
    const oNE_E = this.addNode(-outS, inS);
    const oNE_N = this.addNode(-inS, outS);
    const oNW_N = this.addNode(inS, outS);
    const oNW_W = this.addNode(outS, inS);
    const oSW_W = this.addNode(outS, -inS);

    // Crosswalks connecting inner square to outer shopfronts
    this.addEdge(iSW, oSW_S, 'crosswalk', 0, 0, true);
    this.addEdge(iSE, oSE_S, 'crosswalk', 0, 0, true);
    this.addEdge(iSE, oSE_E, 'crosswalk', 0, 0, false);
    this.addEdge(iNE, oNE_E, 'crosswalk', 0, 0, false);
    this.addEdge(iNE, oNE_N, 'crosswalk', 0, 0, true);
    this.addEdge(iNW, oNW_N, 'crosswalk', 0, 0, true);
    this.addEdge(iNW, oNW_W, 'crosswalk', 0, 0, false);
    this.addEdge(iSW, oSW_W, 'crosswalk', 0, 0, false);

    // Outer storefront edges
    this.addEdge(oSW_S, oSE_S, 'shop', 0, 1);
    this.addEdge(oSE_E, oNE_E, 'shop', 1, 0);
    this.addEdge(oNE_N, oNW_N, 'shop', 0, -1);
    this.addEdge(oNW_W, oSW_W, 'shop', -1, 0);

    // Corner outer blocks (north corners / side streets)
    const cNW = this.addNode(outS, outS);
    const cNE = this.addNode(-outS, outS);
    const cNW_ext = this.addNode(farS, outS);
    const cNE_ext = this.addNode(-farS, outS);
    this.addEdge(oNW_N, cNW, 'crosswalk', 0, 0, false);
    this.addEdge(cNW, oNW_W, 'crosswalk', 0, 0, true);
    this.addEdge(cNW, cNW_ext, 'shop', 0, -1);
    this.addEdge(oNE_N, cNE, 'crosswalk', 0, 0, false);
    this.addEdge(cNE, oNE_E, 'crosswalk', 0, 0, true);
    this.addEdge(cNE, cNE_ext, 'shop', 0, -1);
  }

  private isCrossingAllowed(e: CrowdEdge, ped: PedSim, traffic: TownTrafficSim): boolean {
    const crossSig = traffic.getSignalState(e.crossesEW);
    const otherSig = traffic.getSignalState(!e.crossesEW);
    if (crossSig.aspect !== 'red' || otherSig.aspect !== 'green') {
      return false;
    }
    const crossSpeed = Math.max(ped.baseSpeed * 1.35, 1.5);
    const timeUntilCrossedGreen = otherSig.timeLeft + traffic.yellowTime + traffic.allRedTime;
    if (timeUntilCrossedGreen < e.len / crossSpeed + 1.4) {
      return false;
    }
    const na = this.nodes[e.a];
    const nb = this.nodes[e.b];
    return traffic.isCrosswalkClear(na.x, na.z, nb.x, nb.z, e.crossesEW);
  }

  private beginEdge(ped: PedSim, edgeIdx: number, fromNode: number): void {
    const e = this.edges[edgeIdx];
    ped.edge = edgeIdx;
    ped.toNode = e.a === fromNode ? e.b : e.a;
    const toN = this.nodes[ped.toNode];
    const hdx = toN.x - ped.x;
    const hdz = toN.z - ped.z;
    const hLen = Math.hypot(hdx, hdz);
    if (hLen > 1e-4) {
      ped.headingX = hdx / hLen;
      ped.headingZ = hdz / hLen;
      ped.wantYaw = Math.atan2(ped.headingX, ped.headingZ);
    }
    if (e.kind !== 'crosswalk' && ped.fleeLeft <= 0 && this.rng.next() < 0.45) {
      ped.stopAt = e.len * this.rng.uniform(0.2, 0.75);
    } else {
      ped.stopAt = -1;
    }
  }

  private spawnPeople(): void {
    const nonCrossEdges = this.edges.map((e, i) => ({ e, i })).filter((x) => x.e.kind !== 'crosswalk');
    for (let i = 0; i < this.numPeople; i++) {
      const pick = nonCrossEdges[i % nonCrossEdges.length];
      const na = this.nodes[pick.e.a];
      const nb = this.nodes[pick.e.b];
      const t = this.rng.uniform(0.15, 0.85);
      const baseSpeed = this.rng.uniform(1.1, 1.55);
      const ex = (nb.x - na.x) / pick.e.len;
      const ez = (nb.z - na.z) / pick.e.len;
      const sideOffset = ((i % 2 === 0 ? 1 : -1) * this.rng.uniform(0.18, 0.45));
      const x = na.x + (nb.x - na.x) * t - ez * sideOffset;
      const z = na.z + (nb.z - na.z) * t + ex * sideOffset;
      const initYaw = Math.atan2(ex, ez);
      const ped: PedSim = {
        id: i + 1,
        x,
        z,
        edge: pick.i,
        toNode: pick.e.b,
        speed: baseSpeed,
        baseSpeed,
        state: 'walk',
        stateT: 0,
        stateDur: 0,
        stopAt: pick.e.kind === 'square' && this.rng.next() < 0.4 ? 1.5 : -1,
        yaw: initYaw,
        wantYaw: initYaw,
        headingX: ex,
        headingZ: ez,
        tilt: 0,
        fallYaw: 0,
        fleeLeft: 0,
        fleeFromX: 0,
        fleeFromZ: 0,
        coatColorIdx: i,
        scale: this.rng.uniform(0.92, 1.08),
        cheers: this.rng.next() < 0.45,
        watching: false,
      };
      this.people.push(ped);
    }
  }

  step(dt: number, traffic: TownTrafficSim): void {
    const cdt = Math.min(dt, 0.05);

    for (const ped of this.people) {
      ped.watching = false;
      if (ped.fleeLeft > 0) {
        ped.fleeLeft = Math.max(0, ped.fleeLeft - cdt);
      }

      if (ped.state === 'fall') {
        ped.stateT += cdt;
        ped.tilt = Math.min(1, ped.stateT / 0.25);
        ped.speed = 0;
        if (ped.stateT >= 0.25) {
          ped.state = 'lie';
          ped.stateT = 0;
          ped.stateDur = 1.6;
        }
        continue;
      }

      if (ped.state === 'lie') {
        ped.stateT += cdt;
        ped.tilt = 1;
        ped.speed = 0;
        if (ped.stateT >= ped.stateDur) {
          ped.state = 'getup';
          ped.stateT = 0;
        }
        continue;
      }

      if (ped.state === 'getup') {
        ped.stateT += cdt;
        ped.tilt = Math.max(0, 1 - ped.stateT / 0.35);
        ped.speed = 0;
        if (ped.stateT >= 0.35) {
          ped.tilt = 0;
          ped.state = 'walk';
          ped.fleeLeft = 4.5;
        }
        continue;
      }

      if (ped.state === 'stop') {
        ped.stateT += cdt;
        ped.speed = 0;
        const e = this.edges[ped.edge];
        if (e.faceX !== 0 || e.faceZ !== 0) {
          ped.wantYaw = Math.atan2(e.faceX, e.faceZ);
        }
        ped.watching = e.kind === 'square';
        ped.yaw = stepYaw(ped.yaw, ped.wantYaw, 6 * cdt);
        if (ped.stateT >= ped.stateDur || ped.fleeLeft > 0) {
          ped.state = 'walk';
          const toN = this.nodes[ped.toNode];
          ped.wantYaw = Math.atan2(toN.x - ped.x, toN.z - ped.z);
        }
        continue;
      }

      const e = this.edges[ped.edge];
      if (ped.state === 'wait_cross') {
        ped.speed = 0;
        const targetN = this.nodes[ped.toNode];
        const wdx = targetN.x - ped.x;
        const wdz = targetN.z - ped.z;
        if (Math.hypot(wdx, wdz) > 0.05) {
          ped.wantYaw = Math.atan2(wdx, wdz);
          ped.yaw = stepYaw(ped.yaw, ped.wantYaw, 8 * cdt);
        }
        if (this.isCrossingAllowed(e, ped, traffic)) {
          ped.state = 'walk';
        }
        continue;
      }

      // 'walk' state
      const targetN = this.nodes[ped.toNode];
      const dx = targetN.x - ped.x;
      const dz = targetN.z - ped.z;
      const rem = Math.hypot(dx, dz);
      const dirX = rem > 1e-4 ? dx / rem : ped.headingX;
      const dirZ = rem > 1e-4 ? dz / rem : ped.headingZ;
      ped.headingX = dirX;
      ped.headingZ = dirZ;

      let moveSpd = ped.fleeLeft > 0 ? 3.8 : e.kind === 'crosswalk' ? ped.baseSpeed * 1.35 : ped.baseSpeed;
      if (e.kind === 'crosswalk' && traffic.getSignal(!e.crossesEW) !== 'green') {
        moveSpd = Math.max(moveSpd, 2.6);
      }
      if (e.kind === 'crosswalk' && traffic.hasActiveSirenNear(ped.x, ped.z, 26)) {
        moveSpd = Math.max(moveSpd, 3.2);
      }

      // Check stop-to-watch
      if (ped.stopAt >= 0 && ped.fleeLeft <= 0 && rem <= ped.stopAt) {
        ped.stopAt = -1;
        ped.speed = 0;
        ped.state = 'stop';
        ped.stateT = 0;
        ped.stateDur = this.rng.uniform(2.5, 5.5);
        continue;
      }

      if (rem <= Math.max(moveSpd * cdt + 0.05, 0.42)) {
        // Pick next edge at node without snapping lateral offset back to node center
        const cand = targetN.edges.filter((ei) => ei !== ped.edge);
        const pool = cand.length > 0 ? cand : targetN.edges;
        let nextEdge = pool[Math.floor(this.rng.next() * pool.length)];

        // Prefer fleeing away from fleeFrom along sidewalks rather than into traffic
        if (ped.fleeLeft > 0 && pool.length > 1) {
          let bestScore = -1e9;
          for (const ei of pool) {
            const ce = this.edges[ei];
            const other = this.nodes[ce.a === ped.toNode ? ce.b : ce.a];
            let score = (other.x - ped.x) * (ped.x - ped.fleeFromX) + (other.z - ped.z) * (ped.z - ped.fleeFromZ);
            if (ce.kind === 'crosswalk') score -= 1000;
            if (score > bestScore) {
              bestScore = score;
              nextEdge = ei;
            }
          }
        }

        const nextE = this.edges[nextEdge];
        this.beginEdge(ped, nextEdge, ped.toNode);
        if (nextE.kind === 'crosswalk' && !this.isCrossingAllowed(nextE, ped, traffic)) {
          ped.speed = 0;
          ped.state = 'wait_cross';
        }
        continue;
      }

      // Look-ahead pace matching and right-hand sidestepping (UE5 ATownCrowd::StepPeople port)
      let pace = moveSpd;
      let steerX = dirX;
      let steerZ = dirZ;
      const perpX = -dirZ;
      const perpZ = dirX;

      for (const other of this.people) {
        if (other === ped || other.state === 'fall' || other.state === 'lie' || other.state === 'getup') continue;
        const relX = other.x - ped.x;
        const relZ = other.z - ped.z;
        const d = Math.hypot(relX, relZ);
        if (d > PED_LOOK_AHEAD || d < 1e-4) continue;

        const fwdDist = relX * dirX + relZ * dirZ;
        if (fwdDist <= 0) continue;

        const latDist = relX * perpX + relZ * perpZ;
        const corridor = PED_SPACING * (other.state === 'walk' ? 0.95 : 1.05);
        if (Math.abs(latDist) > corridor) continue;

        const headingDot = dirX * other.headingX + dirZ * other.headingZ;
        if (other.state === 'walk' && headingDot > 0.35) {
          // Same-direction ahead: match pace and overtake slightly
          pace = Math.min(pace, other.speed * (0.75 + 0.25 * (fwdDist / PED_LOOK_AHEAD)));
          if (fwdDist < PED_SPACING * 1.4) {
            const passSign = latDist >= 0 ? -1 : 1;
            steerX += perpX * passSign * 0.45;
            steerZ += perpZ * passSign * 0.45;
          }
        } else {
          // Oncoming or stationary: keep-right tie-break when collinear, otherwise steer to clear side
          const weight = 1 - fwdDist / PED_LOOK_AHEAD;
          const sideSign = Math.abs(latDist) < 0.08 ? 1 : latDist > 0 ? -1 : 1;
          steerX += perpX * sideSign * (0.9 + 1.1 * weight);
          steerZ += perpZ * sideSign * (0.9 + 1.1 * weight);
          if (fwdDist < PED_SPACING * 0.9) {
            pace = Math.min(pace, moveSpd * 0.55);
          }
        }
      }

      const steerLen = Math.hypot(steerX, steerZ) || 1;
      const moveX = steerX / steerLen;
      const moveZ = steerZ / steerLen;
      ped.speed = pace;
      ped.x += moveX * pace * cdt;
      ped.z += moveZ * pace * cdt;
      ped.wantYaw = Math.atan2(moveX, moveZ);
      ped.yaw = stepYaw(ped.yaw, ped.wantYaw, 10 * cdt);
    }

    this.separatePeople();
  }

  private separatePeople(): void {
    // Mobility-weighted pairwise separation (two passes handle 3+ person intersections cleanly)
    for (let pass = 0; pass < 2; pass++) {
      for (let i = 0; i < this.people.length; i++) {
        const a = this.people[i];
        const mobA = a.state === 'walk' ? (a.fleeLeft > 0 ? 1.0 : 0.85) : a.state === 'stop' || a.state === 'wait_cross' ? 0.25 : 0;
        if (mobA <= 0) continue;

        for (let j = i + 1; j < this.people.length; j++) {
          const b = this.people[j];
          const mobB = b.state === 'walk' ? (b.fleeLeft > 0 ? 1.0 : 0.85) : b.state === 'stop' || b.state === 'wait_cross' ? 0.25 : 0;
          if (mobB <= 0) continue;

          const dx = b.x - a.x;
          const dz = b.z - a.z;
          const d = Math.hypot(dx, dz);
          if (d >= PED_SPACING) continue;

          const totalMob = mobA + mobB;
          const wA = mobA / totalMob;
          const wB = mobB / totalMob;
          const overlap = (PED_SPACING - d) * 0.65;

          let nx: number;
          let nz: number;
          if (d > 1e-4) {
            nx = dx / d;
            nz = dz / d;
          } else {
            nx = -a.headingZ;
            nz = a.headingX;
          }

          a.x -= nx * overlap * wA;
          a.z -= nz * overlap * wA;
          b.x += nx * overlap * wB;
          b.z += nz * overlap * wB;

          // If walking nearly head-on, add a small keep-right lateral nudge so collinear paths split immediately
          if (a.state === 'walk' && b.state === 'walk') {
            const dot = a.headingX * b.headingX + a.headingZ * b.headingZ;
            if (dot < -0.25) {
              const nudge = overlap * 0.28;
              a.x += -a.headingZ * nudge * wA;
              a.z += a.headingX * nudge * wA;
              b.x += -b.headingZ * nudge * wB;
              b.z += b.headingX * nudge * wB;
            }
          }
        }
      }
    }

    // Clamp upright pedestrians inside their sidewalk or crosswalk band so separation never pushes into road/buildings
    for (const ped of this.people) {
      if (ped.state === 'fall' || ped.state === 'lie' || ped.state === 'getup') continue;
      const e = this.edges[ped.edge];
      const na = this.nodes[e.a];
      const nb = this.nodes[e.b];
      const ex = (nb.x - na.x) / e.len;
      const ez = (nb.z - na.z) / e.len;
      const rx = ped.x - na.x;
      const rz = ped.z - na.z;
      let along = Math.max(-0.35, Math.min(e.len + 0.35, rx * ex + rz * ez));
      if (ped.state === 'wait_cross') {
        along = ped.toNode === e.b ? Math.min(along, 0.45) : Math.max(along, e.len - 0.45);
      }
      const halfW = e.kind === 'crosswalk' ? CROSSWALK_HALF_WIDTH : SIDEWALK_HALF_WIDTH;
      const lat = Math.max(-halfW, Math.min(halfW, rx * -ez + rz * ex));
      ped.x = na.x + ex * along - ez * lat;
      ped.z = na.z + ez * along + ex * lat;
    }
  }

  private knockPerson(ped: PedSim, hitX: number, hitZ: number, dirX: number, dirZ: number, emit: (ev: SimEvent) => void): void {
    if (ped.state === 'fall' || ped.state === 'lie') return;
    ped.state = 'fall';
    ped.stateT = 0;
    ped.fallYaw = Math.atan2(dirX, dirZ);
    ped.fleeFromX = hitX;
    ped.fleeFromZ = hitZ;
    emit({ type: 'hit_kid', fighterId: `ped_${ped.id}`, x: hitX, y: 0.9, z: hitZ, dirX, dirZ });

    // Startle nearby bystanders within 3.5 m
    for (const other of this.people) {
      if (other.id === ped.id || other.state === 'fall' || other.state === 'lie') continue;
      if (Math.hypot(other.x - hitX, other.z - hitZ) < 3.5) {
        other.fleeLeft = 4.5;
        other.fleeFromX = hitX;
        other.fleeFromZ = hitZ;
        if (other.state === 'stop') other.state = 'walk';
      }
    }
  }

  handleHits(snowballs: SnowballSim[], boulders: BoulderSim[], _field: SnowFieldSim, emit: (ev: SimEvent) => void): void {
    for (const ped of this.people) {
      if (ped.state === 'fall' || ped.state === 'lie') continue;

      for (const s of snowballs) {
        if (!s.alive) continue;
        if (Math.abs(s.x) <= TOWN.F && Math.abs(s.z) <= TOWN.F) continue;
        if (s.y > 2.0) continue;
        if (Math.hypot(s.x - ped.x, s.z - ped.z) <= 0.4 + s.radius) {
          s.alive = false;
          emit({
            type: 'burst',
            x: s.x,
            y: s.y,
            z: s.z,
            radius: 0.16,
            awayX: -s.vx,
            awayZ: -s.vz,
            chunks: 8,
            speedScale: 0.45,
            life: 0.45,
          });
          this.knockPerson(ped, s.x, s.z, s.vx, s.vz, emit);
          break;
        }
      }

      for (const b of boulders) {
        if (!b.alive) continue;
        if (Math.abs(b.x) <= TOWN.F && Math.abs(b.z) <= TOWN.F) continue;
        if (Math.hypot(b.x - ped.x, b.z - ped.z) <= b.radius + 0.4) {
          this.knockPerson(ped, b.x, b.z, b.dirX, b.dirZ, emit);
        }
      }
    }
  }
}

function stepYaw(cur: number, target: number, maxStep: number): number {
  let diff = (target - cur + Math.PI) % (Math.PI * 2);
  if (diff < 0) diff += Math.PI * 2;
  diff -= Math.PI;
  if (Math.abs(diff) <= maxStep) return target;
  return cur + Math.sign(diff) * maxStep;
}
