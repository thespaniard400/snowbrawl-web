import * as THREE from 'three';
import * as SkeletonUtils from 'three/examples/jsm/utils/SkeletonUtils.js';
import { getGltfLoader } from './gltfLoader';

interface DeerSlot {
  group: THREE.Object3D;
  mixer: THREE.AnimationMixer;
  home: THREE.Vector3;
  phase: number;
}

/**
 * Santa's sleigh fly-by (port of ASnowSleighFlyover in SnowXmas.cpp).
 * Flies left-to-right across the night sky in Round 3 (or on demand for testing)
 * with Santa waving and 5 prancing reindeer led by Rudolph's glowing red nose.
 */
export class SleighFlyover {
  readonly group = new THREE.Group();
  private readonly train = new THREE.Group();
  private readonly deerList: DeerSlot[] = [];
  private readonly reins: THREE.Mesh[] = [];
  private santaMixer: THREE.AnimationMixer | null = null;
  private dashAnchor = new THREE.Object3D();
  private deerAnchors: THREE.Object3D[] = [];

  private active = false;
  private flightT = 0;
  private playedForRound = -1;

  readonly delay = 7.0;
  readonly duration = 7.0;
  readonly trainScale = 2.0;

  private readonly startPos = new THREE.Vector3(40.0, 12.0, -4.5);
  private readonly endPos = new THREE.Vector3(-40.0, 12.0, -4.5);
  private readonly arcHeight = 2.0;
  private readonly arcIn = 2.5;

  private readonly tmpA = new THREE.Vector3();
  private readonly tmpB = new THREE.Vector3();
  private readonly tmpDir = new THREE.Vector3();
  private readonly upVec = new THREE.Vector3(0, 1, 0);

  private constructor() {
    this.group.name = 'SantaSleighFlyover';
    this.train.visible = false;
    this.train.scale.setScalar(this.trainScale);
    this.group.add(this.train);
  }

  static async create(): Promise<SleighFlyover> {
    const inst = new SleighFlyover();
    const loader = await getGltfLoader();

    const [sleighGltf, santaGltf, deerGltf] = await Promise.all([
      loader.loadAsync('./assets/characters/sleigh.glb'),
      loader.loadAsync('./assets/characters/santa.glb'),
      loader.loadAsync('./assets/characters/reindeer.glb'),
    ]);

    const boostEmissive = (root: THREE.Object3D, intensity = 0.25): void => {
      root.traverse((obj) => {
        if ((obj as THREE.Mesh).isMesh) {
          const m = obj as THREE.Mesh;
          m.castShadow = false;
          if (m.material instanceof THREE.MeshStandardMaterial) {
            const mat = m.material.clone();
            mat.emissive.setHex(0xffffff);
            mat.emissiveMap = mat.map;
            mat.emissiveIntensity = intensity;
            m.material = mat;
          }
        }
      });
    };

    // Sleigh raw GLB is ~0.76m tall centered at origin facing -Z; Unreal SM_Sleigh is 2.70m tall facing +Z, runners at y=0
    const sleighRoot = sleighGltf.scene;
    sleighRoot.updateMatrixWorld(true);
    const sBox = new THREE.Box3().setFromObject(sleighRoot);
    const sHeight = Math.max(0.1, sBox.max.y - sBox.min.y);
    const sScale = 2.7 / sHeight;
    sleighRoot.scale.setScalar(sScale);
    sleighRoot.rotation.y = Math.PI;
    sleighRoot.updateMatrixWorld(true);
    const sBox2 = new THREE.Box3().setFromObject(sleighRoot);
    sleighRoot.position.y = -sBox2.min.y;
    boostEmissive(sleighRoot, 0.22);
    inst.train.add(sleighRoot);

    inst.dashAnchor.position.set(0, 1.0, 1.0);
    inst.train.add(inst.dashAnchor);

    // Lantern glow on sleigh front
    const lantern = new THREE.PointLight(0xffc773, 18, 12, 1.5);
    lantern.position.set(0, 1.7, 1.5);
    inst.train.add(lantern);

    // Santa sitting & waving on sleigh seat (Train space: forward +Z)
    const santa = SkeletonUtils.clone(santaGltf.scene);
    santa.position.set(0, 0.57, 0.4);
    boostEmissive(santa, 0.24);
    inst.train.add(santa);
    if (santaGltf.animations.length > 0) {
      inst.santaMixer = new THREE.AnimationMixer(santa);
      const wave = THREE.AnimationClip.findByName(santaGltf.animations, 'SitWave') ?? santaGltf.animations[0];
      inst.santaMixer.clipAction(wave).play();
    }

    // 5 Reindeer in train space (+Z forward, +-X pairs), Rudolph leading
    const deerHomes: Array<[number, number, number]> = [
      [0, 0.7, 8.0],
      [-0.88, 0.62, 5.85],
      [0.88, 0.62, 5.85],
      [-0.88, 0.55, 3.7],
      [0.88, 0.55, 3.7],
    ];
    const deerPhases = [0, 0.12, 0.17, 0.36, 0.43];
    const pranceClip = THREE.AnimationClip.findByName(deerGltf.animations, 'Prance') ?? deerGltf.animations[0];

    const reinGeom = new THREE.CylinderGeometry(0.016, 0.016, 1, 6);
    const reinMat = new THREE.MeshBasicMaterial({ color: 0x3b2214 });

    for (let i = 0; i < deerHomes.length; i++) {
      const [dx, dy, dz] = deerHomes[i];
      const deer = SkeletonUtils.clone(deerGltf.scene);
      deer.position.set(dx, dy, dz);
      boostEmissive(deer, 0.24);
      inst.train.add(deer);

      const mixer = new THREE.AnimationMixer(deer);
      if (pranceClip) {
        const act = mixer.clipAction(pranceClip);
        act.timeScale = 0.95 + 0.025 * i;
        act.play();
        mixer.update(deerPhases[i]);
      }

      const harness = new THREE.Object3D();
      harness.position.set(0, 1.0, 0.22);
      deer.add(harness);
      inst.deerAnchors.push(harness);

      const rein = new THREE.Mesh(reinGeom, reinMat);
      inst.train.add(rein);
      inst.reins.push(rein);

      // Rudolph (index 0): glowing red nose attached to head bone + red PointLight
      if (i === 0) {
        const headBone = deer.getObjectByName('head') ?? deer;
        const noseMesh = new THREE.Mesh(
          new THREE.SphereGeometry(0.09, 12, 10),
          new THREE.MeshBasicMaterial({ color: 0xff2211 })
        );
        noseMesh.position.set(0, -0.06, 0.35);
        headBone.add(noseMesh);

        const noseLight = new THREE.PointLight(0xff1e10, 12, 6, 1.5);
        noseMesh.add(noseLight);
      }

      inst.deerList.push({
        group: deer,
        mixer,
        home: new THREE.Vector3(dx, dy, dz),
        phase: i,
      });
    }

    return inst;
  }

  triggerTestFlyover(): void {
    this.active = true;
    this.flightT = 0;
    this.train.visible = true;
  }

  private evalPath(u: number, out: THREE.Vector3): THREE.Vector3 {
    const c = Math.max(0, Math.min(1, u));
    const arc = Math.sin(Math.PI * c);
    out.lerpVectors(this.startPos, this.endPos, c);
    out.y += this.arcHeight * arc;
    out.z -= this.arcIn * arc; // toward ArenaCam (-Z)
    return out;
  }

  sync(dt: number, round: number, roundElapsed: number, isPlayingMatch: boolean): void {
    // Auto-trigger 7 s into Round 3 (Night) once per round
    if (isPlayingMatch && round === 3 && this.playedForRound !== 3 && roundElapsed >= this.delay) {
      this.playedForRound = 3;
      this.triggerTestFlyover();
    }
    if (!isPlayingMatch && round < 3) {
      this.playedForRound = -1;
    }

    if (!this.active) return;

    this.flightT += dt;
    const s = this.flightT / this.duration;
    if (s > 1) {
      this.active = false;
      this.train.visible = false;
      return;
    }

    const pCurr = this.evalPath(s, new THREE.Vector3());
    const pNext = this.evalPath(Math.min(1, s + 0.01), new THREE.Vector3());
    this.train.position.copy(pCurr);
    this.train.lookAt(pNext);
    this.train.rotateZ(-0.15 * Math.cos(Math.PI * s)); // gentle bank

    this.santaMixer?.update(dt);

    for (let i = 0; i < this.deerList.length; i++) {
      const d = this.deerList[i];
      d.group.position.set(
        d.home.x + 0.04 * Math.sin(this.flightT * 1.7 + i),
        d.home.y + 0.1 * Math.sin(this.flightT * 3.1 + 1.3 * i),
        d.home.z
      );
      d.mixer.update(dt);
    }

    this.train.updateMatrixWorld(true);
    this.dashAnchor.getWorldPosition(this.tmpB);

    for (let i = 0; i < this.deerAnchors.length; i++) {
      this.deerAnchors[i].getWorldPosition(this.tmpA);
      this.tmpDir.subVectors(this.tmpB, this.tmpA);
      const len = this.tmpDir.length();
      if (len < 0.01) continue;
      const rein = this.reins[i];
      const invMat = new THREE.Matrix4().copy(this.train.matrixWorld).invert();
      const midWorld = this.tmpA.clone().add(this.tmpB).multiplyScalar(0.5);
      rein.position.copy(midWorld.applyMatrix4(invMat));
      rein.scale.set(1, len / this.trainScale, 1);
      rein.quaternion.setFromUnitVectors(this.upVec, this.tmpDir.normalize());
      const trainQuatInv = this.train.getWorldQuaternion(new THREE.Quaternion()).invert();
      rein.quaternion.premultiply(trainQuatInv);
    }
  }
}
