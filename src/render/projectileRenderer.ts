import * as THREE from 'three';
import { FighterSim, HEATER_CHARGE, predictThrowPath } from '../sim/fighter';
import { BoulderSim, SnowballSim } from '../sim/projectiles';
import { SnowFieldSim } from '../sim/snowField';
import { BoulderVisualTransform } from './kidRig';

export interface ProjectileSyncView {
  field: SnowFieldSim;
  fighters: readonly FighterSim[];
  snowballs: readonly SnowballSim[];
  boulders: readonly BoulderSim[];
  getFighter(id: string): FighterSim | undefined;
}

interface BurstChunk {
  x: number;
  y: number;
  z: number;
  vx: number;
  vy: number;
  vz: number;
  size: number;
  age: number;
  life: number;
}

/**
 * Renders active thrown snowballs, spinning launched boulders, pooled snow bursts,
 * and per-player dotted throw/plow trajectory lines.
 */
export class ProjectileRenderer {
  readonly group = new THREE.Group();

  private readonly ballGeom = new THREE.SphereGeometry(0.18, 14, 10);
  private readonly ballMat = new THREE.MeshStandardMaterial({
    color: 0xffffff,
    emissive: 0xdbeafe,
    emissiveIntensity: 0.22,
    roughness: 0.55,
  });
  private readonly boulderGeom = new THREE.SphereGeometry(1, 22, 16);
  private readonly boulderMat = new THREE.MeshStandardMaterial({
    color: 0xf4f8ff,
    roughness: 0.72,
    metalness: 0.0,
  });

  private readonly ballMeshes = new Map<number, THREE.Mesh>();
  private readonly boulderGroups = new Map<number, { root: THREE.Group; spin: THREE.Mesh }>();
  readonly boulderTransforms = new Map<number, BoulderVisualTransform>();
  private warmupGroup: THREE.Group | null = null;

  // Trajectory dots (P1 orange, P2 sky cyan)
  private readonly p1Dots: THREE.InstancedMesh;
  private readonly p2Dots: THREE.InstancedMesh;
  private readonly maxDots = 80;
  private readonly dotSpacing = 0.34;
  private readonly dotDummy = new THREE.Object3D();

  // Snow burst particle pool
  private readonly maxBurstChunks = 256;
  private readonly burstInstanced: THREE.InstancedMesh;
  private readonly chunks: BurstChunk[] = [];
  private readonly chunkDummy = new THREE.Object3D();

  constructor() {
    this.group.name = 'ProjectilesAndVFX';

    const dotGeom = new THREE.SphereGeometry(0.08, 10, 8);
    const p1DotMat = new THREE.MeshBasicMaterial({ color: 0xff610a });
    const p2DotMat = new THREE.MeshBasicMaterial({ color: 0x38bdf8 });

    this.p1Dots = new THREE.InstancedMesh(dotGeom, p1DotMat, this.maxDots);
    this.p1Dots.count = 0;
    this.p1Dots.frustumCulled = false;
    this.group.add(this.p1Dots);

    this.p2Dots = new THREE.InstancedMesh(dotGeom, p2DotMat, this.maxDots);
    this.p2Dots.count = 0;
    this.p2Dots.frustumCulled = false;
    this.group.add(this.p2Dots);

    const chunkGeom = new THREE.SphereGeometry(1, 8, 6);
    const chunkMat = new THREE.MeshStandardMaterial({
      color: 0xffffff,
      emissive: 0xe2e8f0,
      emissiveIntensity: 0.15,
      roughness: 0.6,
    });
    this.burstInstanced = new THREE.InstancedMesh(chunkGeom, chunkMat, this.maxBurstChunks);
    this.burstInstanced.count = 0;
    this.burstInstanced.frustumCulled = false;
    this.group.add(this.burstInstanced);
  }

  /** Pre-mounts one snowball + boulder mesh during boot shader warmup so first throws never hitch. */
  setWarmupVisible(on: boolean): void {
    if (on) {
      if (!this.warmupGroup) {
        const g = new THREE.Group();
        const ball = new THREE.Mesh(this.ballGeom, this.ballMat);
        ball.castShadow = true;
        ball.scale.setScalar(0.001);
        ball.frustumCulled = false;

        const boulder = new THREE.Mesh(this.boulderGeom, this.boulderMat);
        boulder.castShadow = true;
        boulder.receiveShadow = true;
        boulder.scale.setScalar(0.001);
        boulder.frustumCulled = false;

        g.add(ball, boulder);
        this.group.add(g);
        this.warmupGroup = g;
      }
      this.warmupGroup.visible = true;
    } else if (this.warmupGroup) {
      this.group.remove(this.warmupGroup);
      this.warmupGroup = null;
    }
  }

  spawnBurst(
    x: number,
    y: number,
    z: number,
    radius: number,
    awayX: number,
    awayZ: number,
    numChunks = 20,
    speedScale = 1.0,
    life = 0.7
  ): void {
    const len = Math.hypot(awayX, awayZ) || 1;
    const ax = awayX / len;
    const az = awayZ / len;
    const rScale = THREE.MathUtils.clamp(radius / 0.45, 0.6, 1.5);

    for (let i = 0; i < numChunks; i++) {
      if (this.chunks.length >= this.maxBurstChunks) {
        this.chunks.shift();
      }
      // Random unit-ish vector
      const theta = Math.random() * Math.PI * 2;
      const phi = Math.acos(2 * Math.random() - 1);
      const rx = Math.sin(phi) * Math.cos(theta);
      const ry = Math.cos(phi);
      const rz = Math.sin(phi) * Math.sin(theta);

      const dx = rx + ax * 0.8;
      const dy = ry + 1.1;
      const dz = rz + az * 0.8;
      const dLen = Math.hypot(dx, dy, dz) || 1;
      const spd = (3.0 + Math.random() * 4.2) * speedScale;
      const sz = (0.1 + Math.random() * 0.15) * rScale;

      this.chunks.push({
        x: x + rx * radius * 0.6,
        y: y + Math.abs(ry) * radius * 0.4,
        z: z + rz * radius * 0.6,
        vx: (dx / dLen) * spd,
        vy: (dy / dLen) * spd,
        vz: (dz / dLen) * spd,
        size: sz,
        age: 0,
        life,
      });
    }
  }

  private updateDotsForFighter(mesh: THREE.InstancedMesh, world: ProjectileSyncView, fighter: FighterSim | undefined): void {
    if (!fighter || !fighter.isHuman || fighter.knockedOut || fighter.celebrating) {
      mesh.count = 0;
      return;
    }

    let pts: Array<{ x: number; y: number; z: number }>;
    let maxLen = 5.0; // idle AimLineLength = 500 uu

    if (fighter.rolling) {
      const ball = fighter.getRollBallPosition();
      const fwdX = Math.sin(fighter.yaw);
      const fwdZ = Math.cos(fighter.yaw);
      const r = Math.max(fighter.rollRadius, fighter.minRollRadius);
      const sx = ball.x + fwdX * r;
      const sz = ball.z + fwdZ * r;
      maxLen = 6.5;
      pts = [
        { x: sx, y: ball.y, z: sz },
        { x: sx + fwdX * maxLen, y: ball.y, z: sz + fwdZ * maxLen },
      ];
    } else {
      const winding = fighter.isWindingUp();
      const charge = winding ? fighter.getThrowCharge() : HEATER_CHARGE;
      maxLen = winding ? 100 : fighter.hasAimTarget ? THREE.MathUtils.clamp(fighter.aimDist - 0.55, 1.2, 6.5) : 5.0;
      pts = predictThrowPath(world.field, world.fighters, fighter, charge, maxLen);
    }

    let count = 0;
    let walked = 0;
    let nextDot = this.dotSpacing * 0.5;

    for (let i = 1; i < pts.length && walked < maxLen && count < this.maxDots; i++) {
      const a = pts[i - 1];
      const b = pts[i];
      const seg = Math.hypot(b.x - a.x, b.y - a.y, b.z - a.z);
      while (nextDot <= walked + seg && nextDot <= maxLen && count < this.maxDots) {
        const t = seg > 1e-4 ? (nextDot - walked) / seg : 0;
        this.dotDummy.position.set(a.x + (b.x - a.x) * t, a.y + (b.y - a.y) * t, a.z + (b.z - a.z) * t);
        this.dotDummy.scale.setScalar(1);
        this.dotDummy.updateMatrix();
        mesh.setMatrixAt(count++, this.dotDummy.matrix);
        nextDot += this.dotSpacing;
      }
      walked += seg;
    }

    mesh.count = count;
    mesh.instanceMatrix.needsUpdate = true;
  }

  sync(world: ProjectileSyncView, dt: number, showDots: boolean, localFighterId = 'p1', showP2Dots = true): void {
    // 1) Snowballs
    const liveBalls = new Set<number>();
    for (const s of world.snowballs) {
      liveBalls.add(s.id);
      let m = this.ballMeshes.get(s.id);
      if (!m) {
        m = new THREE.Mesh(this.ballGeom, this.ballMat);
        m.castShadow = true;
        this.group.add(m);
        this.ballMeshes.set(s.id, m);
      }
      m.position.set(s.x, s.y, s.z);
    }
    for (const [id, m] of this.ballMeshes) {
      if (!liveBalls.has(id)) {
        this.group.remove(m);
        this.ballMeshes.delete(id);
      }
    }

    // 2) Boulders
    const liveBoulders = new Set<number>();
    this.boulderTransforms.clear();
    for (const b of world.boulders) {
      liveBoulders.add(b.id);
      let entry = this.boulderGroups.get(b.id);
      if (!entry) {
        const root = new THREE.Group();
        const spin = new THREE.Mesh(this.boulderGeom, this.boulderMat);
        spin.castShadow = true;
        spin.receiveShadow = true;
        root.add(spin);
        this.group.add(root);
        entry = { root, spin };
        this.boulderGroups.set(b.id, entry);
      }
      entry.root.position.set(b.x, b.y, b.z);
      entry.root.rotation.set(0, Math.atan2(b.dirX, b.dirZ), 0);
      entry.spin.scale.setScalar(b.radius);
      entry.spin.rotation.x = b.spinRad;
      entry.root.updateMatrixWorld();

      const worldQ = new THREE.Quaternion();
      entry.spin.getWorldQuaternion(worldQ);
      this.boulderTransforms.set(b.id, {
        x: b.x,
        y: b.y,
        z: b.z,
        radius: b.radius,
        quaternion: worldQ,
      });
    }
    for (const [id, entry] of this.boulderGroups) {
      if (!liveBoulders.has(id)) {
        this.group.remove(entry.root);
        this.boulderGroups.delete(id);
      }
    }

    // 3) Trajectory dots
    if (showDots) {
      this.updateDotsForFighter(this.p1Dots, world, world.getFighter(localFighterId));
      if (showP2Dots) {
        this.updateDotsForFighter(this.p2Dots, world, world.getFighter('p2'));
      } else {
        this.p2Dots.count = 0;
      }
    } else {
      this.p1Dots.count = 0;
      this.p2Dots.count = 0;
    }

    // 4) Snow burst chunks
    for (let i = this.chunks.length - 1; i >= 0; i--) {
      const ch = this.chunks[i];
      ch.age += dt;
      if (ch.age >= ch.life) {
        this.chunks.splice(i, 1);
        continue;
      }
      ch.vy -= 9.8 * dt;
      ch.x += ch.vx * dt;
      ch.y += ch.vy * dt;
      ch.z += ch.vz * dt;
    }
    for (let i = 0; i < this.chunks.length; i++) {
      const ch = this.chunks[i];
      const shrink = Math.max(0, 1 - ch.age / ch.life);
      this.chunkDummy.position.set(ch.x, ch.y, ch.z);
      this.chunkDummy.scale.setScalar(ch.size * shrink);
      this.chunkDummy.updateMatrix();
      this.burstInstanced.setMatrixAt(i, this.chunkDummy.matrix);
    }
    this.burstInstanced.count = this.chunks.length;
    this.burstInstanced.instanceMatrix.needsUpdate = true;
  }
}
