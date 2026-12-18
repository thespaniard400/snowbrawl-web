import { TOWN } from './coords';
import { FighterSim, SimEvent } from './fighter';
import { TownInteractionTarget } from './gameWorld';
import { BoulderSim, SnowballSim } from './projectiles';
import { SeededRng } from './rng';
import { SnowFieldSim } from './snowField';
import { TownTrafficSim } from './townTraffic';

export type PedKind = 'kid' | 'cop' | 'caroler_man' | 'caroler_woman';

export type PedState =
  | 'walk'
  | 'stop'
  | 'wait_cross'
  | 'fall'
  | 'lie'
  | 'getup'
  | 'sing'
  | 'pin_fly'
  | 'cop_warn'
  | 'cop_chase'
  | 'cop_haul'
  | 'cop_return';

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
  kind: PedKind;
  textureVariant: number;
  troupeId: number; // 0 = standalone, 1..N = caroler group of 3
  troupeRole: 0 | 1 | 2; // 0 = leader, 1 = left flank, 2 = right flank
  x: number;
  y: number;
  z: number;
  vx: number;
  vy: number;
  vz: number;
  pinRotX: number;
  pinRotY: number;
  pinRotZ: number;
  pinSpinX: number;
  pinSpinY: number;
  pinSpinZ: number;
  pinBounced: boolean;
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
  chimeSent: boolean;
  copStrikes: number;
  copHitCooldown: number;
  warnedByFighterId: string | null;
  arrestTargetId: string | null;
  grabbedFighterId: string | null;
  arrestExitX: number;
  arrestExitZ: number;
}

/**
 * Pure-TS sidewalk pedestrian, caroler trio, and patrolling cop simulation.
 */
export class TownCrowdSim implements TownInteractionTarget {
  readonly nodes: CrowdNode[] = [];
  readonly edges: CrowdEdge[] = [];
  readonly people: PedSim[] = [];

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
    const inS = TOWN.STREET_IN - 1.25; // 14.07 m around arena curb
    const outS = TOWN.STREET_OUT + 1.25; // 21.97 m outer shops
    const farS = 36.0;

    const iSW = this.addNode(inS, -inS);
    const iSE = this.addNode(-inS, -inS);
    const iNE = this.addNode(-inS, inS);
    const iNW = this.addNode(inS, inS);

    this.addEdge(iSW, iSE, 'square', 0, 1);
    this.addEdge(iSE, iNE, 'square', 1, 0);
    this.addEdge(iNE, iNW, 'square', 0, -1);
    this.addEdge(iNW, iSW, 'square', -1, 0);

    const oSW_S = this.addNode(inS, -outS);
    const oSE_S = this.addNode(-inS, -outS);
    const oSE_E = this.addNode(-outS, -inS);
    const oNE_E = this.addNode(-outS, inS);
    const oNE_N = this.addNode(-inS, outS);
    const oNW_N = this.addNode(inS, outS);
    const oNW_W = this.addNode(outS, inS);
    const oSW_W = this.addNode(outS, -inS);

    this.addEdge(iSW, oSW_S, 'crosswalk', 0, 0, true);
    this.addEdge(iSE, oSE_S, 'crosswalk', 0, 0, true);
    this.addEdge(iSE, oSE_E, 'crosswalk', 0, 0, false);
    this.addEdge(iNE, oNE_E, 'crosswalk', 0, 0, false);
    this.addEdge(iNE, oNE_N, 'crosswalk', 0, 0, true);
    this.addEdge(iNW, oNW_N, 'crosswalk', 0, 0, true);
    this.addEdge(iNW, oNW_W, 'crosswalk', 0, 0, false);
    this.addEdge(iSW, oSW_W, 'crosswalk', 0, 0, false);

    this.addEdge(oSW_S, oSE_S, 'shop', 0, 1);
    this.addEdge(oSE_E, oNE_E, 'shop', 1, 0);
    this.addEdge(oNE_N, oNW_N, 'shop', 0, -1);
    this.addEdge(oNW_W, oSW_W, 'shop', -1, 0);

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

  private surfaceY(x: number, z: number, field: SnowFieldSim | null): number {
    if (field && Math.abs(x) <= TOWN.F && Math.abs(z) <= TOWN.F) {
      return field.sampleHeightBilinear(x, z);
    }
    const onSidewalk =
      (Math.abs(x) > TOWN.CURB_OUT && Math.abs(x) < TOWN.STREET_IN) ||
      (Math.abs(z) > TOWN.CURB_OUT && Math.abs(z) < TOWN.STREET_IN) ||
      Math.abs(x) > TOWN.STREET_OUT ||
      Math.abs(z) > TOWN.STREET_OUT;
    return onSidewalk ? TOWN.SIDEWALK_TOP : TOWN.ROAD_TOP;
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
    if (ped.kind === 'caroler_man' || ped.kind === 'caroler_woman') {
      if (ped.troupeRole === 0 && e.kind === 'square' && ped.fleeLeft <= 0 && this.rng.next() < 0.78) {
        ped.stopAt = e.len * this.rng.uniform(0.28, 0.72);
      } else {
        ped.stopAt = -1;
      }
      return;
    }
    if (e.kind !== 'crosswalk' && ped.fleeLeft <= 0 && this.rng.next() < 0.45) {
      ped.stopAt = e.len * this.rng.uniform(0.2, 0.75);
    } else {
      ped.stopAt = -1;
    }
  }

  private makeBasePed(
    id: number,
    kind: PedKind,
    textureVariant: number,
    edgeIdx: number,
    t: number,
    sideOffset: number,
    baseSpeed: number,
    scale: number,
    troupeId = 0,
    troupeRole: 0 | 1 | 2 = 0
  ): PedSim {
    const e = this.edges[edgeIdx];
    const na = this.nodes[e.a];
    const nb = this.nodes[e.b];
    const ex = (nb.x - na.x) / e.len;
    const ez = (nb.z - na.z) / e.len;
    const x = na.x + (nb.x - na.x) * t - ez * sideOffset;
    const z = na.z + (nb.z - na.z) * t + ex * sideOffset;
    const initYaw = Math.atan2(ex, ez);
    return {
      id,
      kind,
      textureVariant,
      troupeId,
      troupeRole,
      x,
      y: TOWN.SIDEWALK_TOP,
      z,
      vx: 0,
      vy: 0,
      vz: 0,
      pinRotX: 0,
      pinRotY: 0,
      pinRotZ: 0,
      pinSpinX: 0,
      pinSpinY: 0,
      pinSpinZ: 0,
      pinBounced: false,
      edge: edgeIdx,
      toNode: e.b,
      speed: baseSpeed,
      baseSpeed,
      state: 'walk',
      stateT: 0,
      stateDur: 0,
      stopAt: e.kind === 'square' && troupeRole === 0 && (kind !== 'kid' || this.rng.next() < 0.4) ? e.len * 0.42 : -1,
      yaw: initYaw,
      wantYaw: initYaw,
      headingX: ex,
      headingZ: ez,
      tilt: 0,
      fallYaw: 0,
      fleeLeft: 0,
      fleeFromX: 0,
      fleeFromZ: 0,
      coatColorIdx: id,
      scale,
      cheers: this.rng.next() < 0.45,
      watching: false,
      chimeSent: false,
      copStrikes: 0,
      copHitCooldown: 0,
      warnedByFighterId: null,
      arrestTargetId: null,
      grabbedFighterId: null,
      arrestExitX: 0,
      arrestExitZ: 0,
    };
  }

  private spawnPeople(): void {
    const squareEdges = this.edges.map((e, i) => ({ e, i })).filter((x) => x.e.kind === 'square');
    const nonCrossEdges = this.edges.map((e, i) => ({ e, i })).filter((x) => x.e.kind !== 'crosswalk');
    let nextId = 1;

    // 1) 6 classic kid townsfolk patrolling shop & square sidewalks
    for (let i = 0; i < 6; i++) {
      const pick = nonCrossEdges[(i * 2 + 1) % nonCrossEdges.length];
      const t = this.rng.uniform(0.15, 0.85);
      const sideOffset = (i % 2 === 0 ? 1 : -1) * this.rng.uniform(0.2, 0.45);
      this.people.push(
        this.makeBasePed(
          nextId++,
          'kid',
          0,
          pick.i,
          t,
          sideOffset,
          this.rng.uniform(1.15, 1.55),
          this.rng.uniform(0.92, 1.06)
        )
      );
    }

    // 2) Two Caroler Troupes of 3 patrolling the inner square (edges 2 = North looking South, 1 = East looking West)
    const troupeConfigs: Array<{
      troupeId: number;
      edgePos: number;
      tStart: number;
      members: Array<{ kind: PedKind; variant: number; role: 0 | 1 | 2 }>;
    }> = [
      {
        troupeId: 1,
        edgePos: 2, // North sidewalk right in camera view
        tStart: 0.62,
        members: [
          { kind: 'caroler_woman', variant: 0, role: 0 },
          { kind: 'caroler_man', variant: 1, role: 1 },
          { kind: 'caroler_woman', variant: 2, role: 2 },
        ],
      },
      {
        troupeId: 2,
        edgePos: 0, // South sidewalk
        tStart: 0.35,
        members: [
          { kind: 'caroler_man', variant: 2, role: 0 },
          { kind: 'caroler_woman', variant: 3, role: 1 },
          { kind: 'caroler_man', variant: 0, role: 2 },
        ],
      },
    ];

    for (const tc of troupeConfigs) {
      const sq = squareEdges[tc.edgePos % squareEdges.length];
      for (const m of tc.members) {
        const lat = m.role === 0 ? 0 : m.role === 1 ? -0.52 : 0.52;
        const tOff = m.role === 0 ? tc.tStart : tc.tStart - 0.03;
        const ped = this.makeBasePed(
          nextId++,
          m.kind,
          m.variant,
          sq.i,
          tOff,
          lat,
          1.12,
          1.0,
          tc.troupeId,
          m.role
        );
        if (m.role === 0 && tc.troupeId === 1) {
          // Kick off first singing stop soon so North troupe sings shortly after spawn
          ped.stopAt = sq.e.len * 0.25;
        }
        this.people.push(ped);
      }
    }

    // 3) Two Patrolling Cops on East & West inner sidewalks right next to the arena
    const copSpecs: Array<{ edgePos: number; t: number; variant: number }> = [
      { edgePos: 1, t: 0.45, variant: 0 },
      { edgePos: 3, t: 0.55, variant: 2 },
    ];
    for (const cs of copSpecs) {
      const sq = squareEdges[cs.edgePos % squareEdges.length];
      this.people.push(this.makeBasePed(nextId++, 'cop', cs.variant, sq.i, cs.t, 0.22, 1.35, 1.02));
    }
  }

  /** Resets cop hostility/arrests and cleanly returns off-stage cops when a round restarts. */
  resetForRound(fighters?: readonly FighterSim[]): void {
    const squareEdges = this.edges.map((e, i) => ({ e, i })).filter((x) => x.e.kind === 'square');
    let copIdx = 0;
    for (const ped of this.people) {
      if (ped.kind !== 'cop') continue;
      ped.copStrikes = 0;
      ped.copHitCooldown = 0;
      ped.warnedByFighterId = null;
      ped.arrestTargetId = null;
      ped.grabbedFighterId = null;
      const sq = squareEdges[copIdx++ % squareEdges.length];
      if (ped.state === 'cop_chase' || ped.state === 'cop_haul' || ped.state === 'cop_return' || ped.state === 'cop_warn') {
        if (Math.max(Math.abs(ped.x), Math.abs(ped.z)) < TOWN.STREET_IN - 2.0 || Math.max(Math.abs(ped.x), Math.abs(ped.z)) > TOWN.STREET_OUT) {
          const na = this.nodes[sq.e.a];
          const nb = this.nodes[sq.e.b];
          ped.x = (na.x + nb.x) * 0.5;
          ped.z = (na.z + nb.z) * 0.5;
          ped.edge = sq.i;
          ped.toNode = sq.e.b;
        }
        ped.state = 'walk';
        ped.speed = ped.baseSpeed;
        ped.stateT = 0;
      }
    }
    if (fighters) {
      for (const f of fighters) {
        f.arrestedByCopId = null;
        f.arrestedOut = false;
      }
    }
  }

  private getTroupeLeader(troupeId: number): PedSim | undefined {
    return this.people.find((p) => p.troupeId === troupeId && p.troupeRole === 0);
  }

  private snapToNearestSidewalkNode(ped: PedSim): void {
    let bestEdge = 0;
    let bestNode = 0;
    let bestD = Number.MAX_VALUE;
    for (let ei = 0; ei < this.edges.length; ei++) {
      const e = this.edges[ei];
      if (e.kind === 'crosswalk') continue;
      const n = this.nodes[e.a];
      const d = Math.hypot(n.x - ped.x, n.z - ped.z);
      if (d < bestD) {
        bestD = d;
        bestEdge = ei;
        bestNode = e.a;
      }
    }
    ped.edge = bestEdge;
    this.beginEdge(ped, bestEdge, bestNode);
  }

  step(
    dt: number,
    traffic: TownTrafficSim,
    fighters: readonly FighterSim[] = [],
    field: SnowFieldSim | null = null,
    emit?: (ev: SimEvent) => void,
    isWarmupMode = false
  ): void {
    const cdt = Math.min(dt, 0.05);

    for (const ped of this.people) {
      ped.watching = false;
      if (ped.fleeLeft > 0) ped.fleeLeft = Math.max(0, ped.fleeLeft - cdt);
      if (ped.copHitCooldown > 0) ped.copHitCooldown = Math.max(0, ped.copHitCooldown - cdt);

      // --- Bowling-pin launch physics for carolers ---
      if (ped.state === 'pin_fly') {
        ped.stateT += cdt;
        ped.x += ped.vx * cdt;
        ped.z += ped.vz * cdt;
        ped.y += ped.vy * cdt;
        ped.vy -= 14.5 * cdt;
        ped.vx *= Math.pow(0.84, cdt * 10);
        ped.vz *= Math.pow(0.84, cdt * 10);
        ped.pinRotX += ped.pinSpinX * cdt;
        ped.pinRotY += ped.pinSpinY * cdt;
        ped.pinRotZ += ped.pinSpinZ * cdt;

        const groundY = this.surfaceY(ped.x, ped.z, field);
        if (ped.y <= groundY) {
          ped.y = groundY;
          if (!ped.pinBounced && ped.vy < -1.4) {
            ped.pinBounced = true;
            ped.vy = -ped.vy * 0.36;
            ped.vx *= 0.55;
            ped.vz *= 0.55;
          } else {
            ped.vy = 0;
            ped.vx *= 0.65;
            ped.vz *= 0.65;
          }
        }

        const spd = Math.hypot(ped.vx, ped.vz);
        if ((ped.y <= groundY + 0.04 && spd < 1.1 && ped.stateT > 0.45) || ped.stateT > 2.2) {
          ped.y = groundY;
          ped.vx = 0;
          ped.vz = 0;
          ped.vy = 0;
          ped.tilt = 1;
          ped.state = 'lie';
          ped.stateT = 0;
          ped.stateDur = 1.9;
        }
        continue;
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
          ped.pinRotX = 0;
          ped.pinRotY = 0;
          ped.pinRotZ = 0;
          ped.state = 'walk';
          if (ped.troupeId > 0) {
            // Re-anchor inside sidewalk safely
            const leader = this.getTroupeLeader(ped.troupeId);
            if (leader && ped.troupeRole !== 0 && leader.state !== 'pin_fly' && leader.state !== 'lie') {
              ped.edge = leader.edge;
              ped.toNode = leader.toNode;
            } else {
              this.snapToNearestSidewalkNode(ped);
            }
          } else {
            ped.fleeLeft = 4.5;
          }
        }
        continue;
      }

      // --- Cop states ---
      if (ped.state === 'cop_warn') {
        ped.stateT += cdt;
        ped.speed = 0;
        const offender = ped.warnedByFighterId ? fighters.find((f) => f.id === ped.warnedByFighterId) : undefined;
        if (offender) {
          ped.wantYaw = Math.atan2(offender.x - ped.x, offender.z - ped.z);
        }
        ped.yaw = stepYaw(ped.yaw, ped.wantYaw, 10 * cdt);
        if (ped.stateT >= ped.stateDur) {
          ped.state = 'walk';
          ped.stateT = 0;
        }
        continue;
      }

      if (ped.state === 'cop_chase') {
        ped.stateT += cdt;
        const target = ped.arrestTargetId ? fighters.find((f) => f.id === ped.arrestTargetId) : undefined;
        if (!target || target.knockedOut || target.arrestedOut || target.capturedByBoulderId !== null || ped.stateT > 14) {
          ped.state = 'cop_return';
          ped.stateT = 0;
          this.snapToNearestSidewalkNode(ped);
          continue;
        }
        const dx = target.x - ped.x;
        const dz = target.z - ped.z;
        const dist = Math.hypot(dx, dz);
        if (dist <= 0.86) {
          // Grab the offending player and haul them off stage!
          ped.state = 'cop_haul';
          ped.stateT = 0;
          ped.grabbedFighterId = target.id;
          target.arrestedByCopId = ped.id;

          // Nearest street exit beyond outer curb
          const exits: Array<[number, number]> = [
            [ped.x, -(TOWN.STREET_OUT + 4.5)],
            [ped.x, TOWN.STREET_OUT + 4.5],
            [-(TOWN.STREET_OUT + 4.5), ped.z],
            [TOWN.STREET_OUT + 4.5, ped.z],
          ];
          let bestExit = exits[0];
          let bestDist = Number.MAX_VALUE;
          for (const ex of exits) {
            const d = Math.hypot(ex[0] - ped.x, ex[1] - ped.z);
            if (d < bestDist) {
              bestDist = d;
              bestExit = ex;
            }
          }
          ped.arrestExitX = bestExit[0];
          ped.arrestExitZ = bestExit[1];
          ped.speed = 4.9;
          continue;
        }
        const nx = dx / (dist || 1);
        const nz = dz / (dist || 1);
        const chaseSpeed = 6.2;
        ped.speed = chaseSpeed;
        ped.x += nx * chaseSpeed * cdt;
        ped.z += nz * chaseSpeed * cdt;
        ped.y = this.surfaceY(ped.x, ped.z, field);
        ped.wantYaw = Math.atan2(nx, nz);
        ped.yaw = stepYaw(ped.yaw, ped.wantYaw, 14 * cdt);
        continue;
      }

      if (ped.state === 'cop_haul') {
        ped.stateT += cdt;
        const target = ped.grabbedFighterId ? fighters.find((f) => f.id === ped.grabbedFighterId) : undefined;
        const dx = ped.arrestExitX - ped.x;
        const dz = ped.arrestExitZ - ped.z;
        const dist = Math.hypot(dx, dz);
        const nx = dist > 1e-4 ? dx / dist : 0;
        const nz = dist > 1e-4 ? dz / dist : -1;
        const haulSpeed = 4.9;
        ped.speed = haulSpeed;
        ped.x += nx * haulSpeed * cdt;
        ped.z += nz * haulSpeed * cdt;
        ped.y = this.surfaceY(ped.x, ped.z, field);
        ped.wantYaw = Math.atan2(nx, nz);
        ped.yaw = stepYaw(ped.yaw, ped.wantYaw, 12 * cdt);

        if (target) {
          target.x = ped.x + Math.sin(ped.yaw) * 0.74;
          target.z = ped.z + Math.cos(ped.yaw) * 0.74;
          target.y = ped.y + 0.62;
          target.yaw = ped.yaw + Math.PI;
          target.aimYaw = target.yaw;
        }

        const offStage = Math.max(Math.abs(ped.x), Math.abs(ped.z)) > TOWN.CURB_OUT + 2.8;
        if ((offStage && dist < 1.2) || ped.stateT > 6.5) {
          if (target) {
            target.arrestedByCopId = null;
            if (isWarmupMode) {
              // On start menu, drop kid gently back onto snow edge so menu stays playable
              target.x = Math.max(-8.5, Math.min(8.5, ped.x));
              target.z = -10.5;
              target.y = field ? field.sampleHeightBilinear(target.x, target.z) : 0;
            } else {
              // Removed for the remainder of the round
              target.arrestedOut = true;
            }
          }
          ped.grabbedFighterId = null;
          ped.arrestTargetId = null;
          ped.copStrikes = 0;
          ped.state = 'cop_return';
          ped.stateT = 0;
          this.snapToNearestSidewalkNode(ped);
        }
        continue;
      }

      if (ped.state === 'cop_return') {
        ped.stateT += cdt;
        const targetN = this.nodes[ped.toNode];
        const dx = targetN.x - ped.x;
        const dz = targetN.z - ped.z;
        const dist = Math.hypot(dx, dz);
        if (dist < 0.6 || ped.stateT > 7.0) {
          ped.x = targetN.x;
          ped.z = targetN.z;
          ped.y = TOWN.SIDEWALK_TOP;
          ped.state = 'walk';
          ped.stateT = 0;
          continue;
        }
        const nx = dx / (dist || 1);
        const nz = dz / (dist || 1);
        ped.speed = 3.2;
        ped.x += nx * ped.speed * cdt;
        ped.z += nz * ped.speed * cdt;
        ped.y = this.surfaceY(ped.x, ped.z, field);
        ped.wantYaw = Math.atan2(nx, nz);
        ped.yaw = stepYaw(ped.yaw, ped.wantYaw, 10 * cdt);
        continue;
      }

      // --- Caroler troupe wingmen formation follow & synchronized singing ---
      if (ped.troupeId > 0 && ped.troupeRole !== 0) {
        const leader = this.getTroupeLeader(ped.troupeId);
        if (leader && leader.state !== 'pin_fly' && leader.state !== 'fall' && leader.state !== 'lie' && leader.state !== 'getup') {
          ped.edge = leader.edge;
          ped.toNode = leader.toNode;
          if (leader.state === 'sing') {
            ped.state = 'sing';
            ped.speed = 0;
            const e = this.edges[leader.edge];
            const faceX = e.faceX || Math.sin(leader.yaw);
            const faceZ = e.faceZ || Math.cos(leader.yaw);
            const rightX = -faceZ;
            const rightZ = faceX;
            const slotOff = ped.troupeRole === 1 ? -0.78 : 0.78;
            const goalX = leader.x + rightX * slotOff;
            const goalZ = leader.z + rightZ * slotOff;
            const gdx = goalX - ped.x;
            const gdz = goalZ - ped.z;
            const gd = Math.hypot(gdx, gdz);
            if (gd > 0.04) {
              const stepD = Math.min(gd, 2.2 * cdt);
              ped.x += (gdx / gd) * stepD;
              ped.z += (gdz / gd) * stepD;
            }
            ped.wantYaw = Math.atan2(faceX, faceZ);
            ped.yaw = stepYaw(ped.yaw, ped.wantYaw, 8 * cdt);
            continue;
          }

          if (ped.state === 'sing') ped.state = 'walk';
          if (leader.state === 'wait_cross') {
            ped.state = 'wait_cross';
            ped.speed = 0;
            ped.yaw = stepYaw(ped.yaw, leader.yaw, 8 * cdt);
            continue;
          }
          ped.state = 'walk';
          const lat = ped.troupeRole === 1 ? -0.58 : 0.58;
          const back = -0.45;
          const rx = -leader.headingZ;
          const rz = leader.headingX;
          const goalX = leader.x + rx * lat + leader.headingX * back;
          const goalZ = leader.z + rz * lat + leader.headingZ * back;
          const gdx = goalX - ped.x;
          const gdz = goalZ - ped.z;
          const gd = Math.hypot(gdx, gdz);
          const followSpd = gd > 0.12 ? Math.min(leader.baseSpeed * 1.65, gd * 3.5) : leader.speed;
          if (gd > 0.03) {
            const nx = gdx / gd;
            const nz = gdz / gd;
            const stepD = Math.min(gd, followSpd * cdt);
            ped.x += nx * stepD;
            ped.z += nz * stepD;
            ped.speed = followSpd;
            ped.headingX = leader.headingX;
            ped.headingZ = leader.headingZ;
            ped.wantYaw = Math.atan2(leader.headingX, leader.headingZ);
          } else {
            ped.speed = leader.speed;
            ped.wantYaw = leader.wantYaw;
          }
          ped.yaw = stepYaw(ped.yaw, ped.wantYaw, 10 * cdt);
          continue;
        }
      }

      // --- Caroler singing state (leader) ---
      if (ped.state === 'sing') {
        ped.stateT += cdt;
        ped.speed = 0;
        const e = this.edges[ped.edge];
        if (e.faceX !== 0 || e.faceZ !== 0) {
          ped.wantYaw = Math.atan2(e.faceX, e.faceZ);
        }
        ped.yaw = stepYaw(ped.yaw, ped.wantYaw, 6 * cdt);
        if (!ped.chimeSent && ped.stateT > 0.35 && emit) {
          ped.chimeSent = true;
          emit({ type: 'carol_chime', x: ped.x, y: 1.4, z: ped.z });
        }
        if (ped.stateT >= ped.stateDur || ped.fleeLeft > 0) {
          ped.state = 'walk';
          ped.chimeSent = false;
          const toN = this.nodes[ped.toNode];
          ped.wantYaw = Math.atan2(toN.x - ped.x, toN.z - ped.z);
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

      // --- Standard sidewalk 'walk' ---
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

      if (ped.stopAt >= 0 && ped.fleeLeft <= 0 && rem <= ped.stopAt) {
        ped.stopAt = -1;
        ped.speed = 0;
        ped.stateT = 0;
        if ((ped.kind === 'caroler_man' || ped.kind === 'caroler_woman') && ped.troupeRole === 0) {
          ped.state = 'sing';
          ped.chimeSent = false;
          ped.stateDur = this.rng.uniform(4.5, 6.8);
        } else {
          ped.state = 'stop';
          ped.stateDur = this.rng.uniform(2.5, 5.5);
        }
        continue;
      }

      if (rem <= Math.max(moveSpd * cdt + 0.05, 0.42)) {
        const cand = targetN.edges.filter((ei) => ei !== ped.edge);
        let pool = cand.length > 0 ? cand : targetN.edges;

        // Cops and caroler troupes strongly prefer staying on the inner snow-square loop
        if (ped.kind === 'cop' || ped.troupeId > 0) {
          const sqPool = pool.filter((ei) => this.edges[ei].kind === 'square');
          if (sqPool.length > 0) pool = sqPool;
        }

        let nextEdge = pool[Math.floor(this.rng.next() * pool.length)];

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

      // Look-ahead pace matching and right-hand sidestepping
      let pace = moveSpd;
      let steerX = dirX;
      let steerZ = dirZ;
      const perpX = -dirZ;
      const perpZ = dirX;

      for (const other of this.people) {
        if (
          other === ped ||
          other.state === 'fall' ||
          other.state === 'lie' ||
          other.state === 'getup' ||
          other.state === 'pin_fly' ||
          (ped.troupeId > 0 && other.troupeId === ped.troupeId)
        ) {
          continue;
        }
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
          pace = Math.min(pace, other.speed * (0.75 + 0.25 * (fwdDist / PED_LOOK_AHEAD)));
          if (fwdDist < PED_SPACING * 1.4) {
            const passSign = latDist >= 0 ? -1 : 1;
            steerX += perpX * passSign * 0.45;
            steerZ += perpZ * passSign * 0.45;
          }
        } else {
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
    for (let pass = 0; pass < 2; pass++) {
      for (let i = 0; i < this.people.length; i++) {
        const a = this.people[i];
        const mobA =
          a.state === 'walk'
            ? a.fleeLeft > 0
              ? 1.0
              : 0.85
            : a.state === 'stop' || a.state === 'wait_cross' || a.state === 'sing'
              ? 0.25
              : 0;
        if (mobA <= 0) continue;

        for (let j = i + 1; j < this.people.length; j++) {
          const b = this.people[j];
          const mobB =
            b.state === 'walk'
              ? b.fleeLeft > 0
                ? 1.0
                : 0.85
              : b.state === 'stop' || b.state === 'wait_cross' || b.state === 'sing'
                ? 0.25
                : 0;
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

    // Clamp sidewalk-bound pedestrians inside sidewalk/crosswalk (skip free-flying/stage states)
    for (const ped of this.people) {
      if (
        ped.state === 'fall' ||
        ped.state === 'lie' ||
        ped.state === 'getup' ||
        ped.state === 'pin_fly' ||
        ped.state === 'cop_warn' ||
        ped.state === 'cop_chase' ||
        ped.state === 'cop_haul' ||
        ped.state === 'cop_return'
      ) {
        continue;
      }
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

  /** Triggers a bowling-strike scatter across all 3 carolers in a troupe! */
  triggerBowlingStrike(
    troupeId: number,
    hitX: number,
    hitZ: number,
    dirX: number,
    dirZ: number,
    emit: (ev: SimEvent) => void
  ): void {
    const members = this.people.filter((p) => p.troupeId === troupeId);
    if (members.length === 0) return;

    const len = Math.hypot(dirX, dirZ) || 1;
    const baseYaw = Math.atan2(dirX / len, dirZ / len);
    const rx = -(dirZ / len);
    const rz = dirX / len;

    // Sort members left-to-right across impact vector so pins fan outward cleanly (-36 deg, +4 deg, +36 deg)
    const sorted = members.slice().sort((a, b) => (a.x - hitX) * rx + (a.z - hitZ) * rz - ((b.x - hitX) * rx + (b.z - hitZ) * rz));
    const spreadDegs = [-38, 4, 38];

    emit({ type: 'bowling_strike', x: hitX, y: 1.0, z: hitZ });
    emit({
      type: 'burst',
      x: hitX,
      y: 0.9,
      z: hitZ,
      radius: 0.45,
      awayX: dirX / len,
      awayZ: dirZ / len,
      chunks: 18,
      speedScale: 0.95,
      life: 0.65,
    });

    for (let i = 0; i < sorted.length; i++) {
      const m = sorted[i];
      const ang = baseYaw + ((spreadDegs[i % spreadDegs.length] * Math.PI) / 180);
      const horizSpd = i === 1 ? 10.2 : 8.4;
      m.state = 'pin_fly';
      m.stateT = 0;
      m.pinBounced = false;
      m.speed = 0;
      m.y = Math.max(m.y, TOWN.SIDEWALK_TOP);
      m.vx = Math.sin(ang) * horizSpd;
      m.vz = Math.cos(ang) * horizSpd;
      m.vy = i === 1 ? 5.8 : 4.7;
      m.fallYaw = ang;
      m.pinRotX = 0;
      m.pinRotY = 0;
      m.pinRotZ = 0;
      const sign = i === 0 ? -1 : 1;
      m.pinSpinX = 8.5;
      m.pinSpinY = sign * 7.2;
      m.pinSpinZ = sign * 5.8;
    }
  }

  /** Handles a snowball or boulder hit against a patrolling cop: 1st hit warns, 2nd hit chases & arrests! */
  triggerCopHit(
    cop: PedSim,
    attackerId: string | undefined,
    hitX: number,
    hitZ: number,
    fighters: readonly FighterSim[],
    emit: (ev: SimEvent) => void
  ): void {
    if (cop.copHitCooldown > 0) return;
    if (cop.state === 'cop_chase' || cop.state === 'cop_haul' || cop.state === 'cop_return') return;

    cop.copHitCooldown = 0.55;
    if (cop.copStrikes === 0) {
      cop.copStrikes = 1;
      cop.state = 'cop_warn';
      cop.stateT = 0;
      cop.stateDur = 2.6;
      cop.speed = 0;
      cop.warnedByFighterId = attackerId ?? null;
      cop.wantYaw = Math.atan2(hitX - cop.x, hitZ - cop.z);
      emit({ type: 'cop_warn', x: cop.x, y: 1.5, z: cop.z });
      return;
    }

    // 2nd hit (antagonized again!): run onto the arena stage to grab and remove the offender!
    cop.copStrikes = 2;
    let target = attackerId ? fighters.find((f) => f.id === attackerId && !f.isOutOfRound()) : undefined;
    if (!target) {
      target =
        fighters.find((f) => f.isHuman && !f.isOutOfRound()) ??
        fighters.find((f) => !f.isOutOfRound());
    }
    if (!target) {
      // No active stage fighters: still step into stern warn
      cop.state = 'cop_warn';
      cop.stateT = 0;
      cop.stateDur = 2.2;
      emit({ type: 'cop_warn', x: cop.x, y: 1.5, z: cop.z });
      return;
    }

    cop.arrestTargetId = target.id;
    cop.state = 'cop_chase';
    cop.stateT = 0;
    emit({ type: 'cop_chase', x: cop.x, y: 1.5, z: cop.z });
  }

  private knockPerson(
    ped: PedSim,
    hitX: number,
    hitZ: number,
    dirX: number,
    dirZ: number,
    ownerId: string | undefined,
    fighters: readonly FighterSim[],
    emit: (ev: SimEvent) => void
  ): void {
    if (ped.kind === 'cop') {
      this.triggerCopHit(ped, ownerId, hitX, hitZ, fighters, emit);
      return;
    }

    if (ped.troupeId > 0) {
      this.triggerBowlingStrike(ped.troupeId, hitX, hitZ, dirX, dirZ, emit);
      return;
    }

    if (ped.state === 'fall' || ped.state === 'lie') return;
    ped.state = 'fall';
    ped.stateT = 0;
    ped.fallYaw = Math.atan2(dirX, dirZ);
    ped.fleeFromX = hitX;
    ped.fleeFromZ = hitZ;
    emit({ type: 'hit_kid', fighterId: `ped_${ped.id}`, x: hitX, y: 0.9, z: hitZ, dirX, dirZ });

    for (const other of this.people) {
      if (other.id === ped.id || other.kind !== 'kid' || other.state === 'fall' || other.state === 'lie') continue;
      if (Math.hypot(other.x - hitX, other.z - hitZ) < 3.5) {
        other.fleeLeft = 4.5;
        other.fleeFromX = hitX;
        other.fleeFromZ = hitZ;
        if (other.state === 'stop') other.state = 'walk';
      }
    }
  }

  handleHits(
    snowballs: SnowballSim[],
    boulders: BoulderSim[],
    _field: SnowFieldSim,
    emit: (ev: SimEvent) => void,
    fighters: readonly FighterSim[] = []
  ): void {
    for (const ped of this.people) {
      if (ped.state === 'fall' || ped.state === 'lie' || ped.state === 'pin_fly') continue;

      for (const s of snowballs) {
        if (!s.alive) continue;
        // Let sidewalk townsfolk be hit across the fence margin (|x| or |z| > TOWN.F - 0.15)
        const pedOffStage = Math.max(Math.abs(ped.x), Math.abs(ped.z)) > TOWN.F + 0.3;
        if (pedOffStage && Math.abs(s.x) <= TOWN.F - 0.15 && Math.abs(s.z) <= TOWN.F - 0.15) continue;
        if (s.y > 2.65) continue;
        const pedHitR = ped.kind === 'kid' ? 0.45 : 0.54;
        if (Math.hypot(s.x - ped.x, s.z - ped.z) <= pedHitR + s.radius) {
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
          this.knockPerson(ped, s.x, s.z, s.vx, s.vz, s.ownerId, fighters, emit);
          break;
        }
      }

      for (const b of boulders) {
        if (!b.alive) continue;
        const pedOffStage = Math.max(Math.abs(ped.x), Math.abs(ped.z)) > TOWN.F + 0.3;
        if (pedOffStage && Math.abs(b.x) <= TOWN.F - 0.15 && Math.abs(b.z) <= TOWN.F - 0.15) continue;
        const pedHitR = ped.kind === 'kid' ? 0.45 : 0.54;
        if (Math.hypot(b.x - ped.x, b.z - ped.z) <= b.radius + pedHitR) {
          this.knockPerson(ped, b.x, b.z, b.dirX, b.dirZ, b.ownerId, fighters, emit);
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
