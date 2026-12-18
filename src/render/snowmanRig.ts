import * as THREE from 'three';
import type { GLTF } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { getGltfLoader } from './gltfLoader';
import { FighterArchetype, FighterSim } from '../sim/fighter';
import { BoulderVisualTransform } from './kidRig';
import { BoulderSim } from '../sim/projectiles';

export interface SnowmanTemplates {
  frosty: GLTF;
  minion: GLTF;
  baseColorTex: THREE.Texture;
  ormTex: THREE.Texture;
}

let cachedTemplatesPromise: Promise<SnowmanTemplates> | null = null;

function loadTextureAsync(url: string, colorSpace: THREE.ColorSpace): Promise<THREE.Texture> {
  return new Promise((resolve, reject) => {
    const loader = new THREE.TextureLoader();
    loader.load(
      url,
      (tex) => {
        tex.colorSpace = colorSpace;
        tex.flipY = false;
        tex.wrapS = THREE.ClampToEdgeWrapping;
        tex.wrapT = THREE.ClampToEdgeWrapping;
        tex.anisotropy = 4;
        tex.needsUpdate = true;
        resolve(tex);
      },
      undefined,
      (err) => reject(err)
    );
  });
}

export function loadSnowmanTemplates(): Promise<SnowmanTemplates> {
  if (!cachedTemplatesPromise) {
    cachedTemplatesPromise = (async () => {
      const loader = await getGltfLoader();
      const [frosty, minion, baseColorTex, ormTex] = await Promise.all([
        loader.loadAsync('./assets/characters/snowman_frosty.glb'),
        loader.loadAsync('./assets/characters/snowman_minion.glb'),
        loadTextureAsync('./assets/characters/tex/snowman_basecolor.webp', THREE.SRGBColorSpace),
        loadTextureAsync('./assets/characters/tex/snowman_orm.webp', THREE.NoColorSpace),
      ]);
      return { frosty, minion, baseColorTex, ormTex };
    })();
  }
  return cachedTemplatesPromise;
}

function clamp(v: number, lo: number, hi: number): number {
  return v < lo ? lo : v > hi ? hi : v;
}

function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * t;
}

const HP_PIP_GEOM = new THREE.SphereGeometry(0.085, 8, 6);
const HP_PIP_OUTLINE_GEOM = new THREE.SphereGeometry(0.11, 8, 6);
const HP_OUTLINE_MAT = new THREE.MeshBasicMaterial({ color: 0x0f172a, side: THREE.BackSide, toneMapped: false });
const HP_FULL_MAT = new THREE.MeshBasicMaterial({ color: 0x38bdf8, toneMapped: false });
const HP_EMPTY_MAT = new THREE.MeshBasicMaterial({
  color: 0x334155,
  transparent: true,
  opacity: 0.48,
  depthWrite: false,
});

/**
 * Animated procedural Frosty / Snowman rig driven purely by FighterSim state.
 * Animates scoot glide waddle and joyful 3-snowball separating hops via GLB tier pivots.
 */
export class SnowmanRig {
  readonly id: string;
  readonly archetype: FighterArchetype;
  readonly root = new THREE.Group();

  private readonly yawPivot = new THREE.Group();
  private readonly meshRoot: THREE.Object3D;
  private readonly mat: THREE.MeshStandardMaterial;
  private readonly visualScale: number;

  private readonly tierBase: THREE.Object3D | null;
  private readonly tierTorso: THREE.Object3D | null;
  private readonly tierHead: THREE.Object3D | null;
  private readonly hatPivot: THREE.Object3D | null;
  private readonly armLPivot: THREE.Object3D | null;
  private readonly armRPivot: THREE.Object3D | null;

  private readonly restTorsoY: number;
  private readonly restHeadY: number;
  private readonly restHatX: number;
  private readonly restHatY: number;
  private readonly restHatZ: number;

  private readonly rollBallPivot = new THREE.Group();
  private readonly rollBallMesh: THREE.Mesh;
  private readonly groundRing: THREE.Mesh;
  private readonly bossHpGroup = new THREE.Group();
  private readonly bossHpPips: THREE.Mesh[] = [];
  private nameSprite: THREE.Sprite | null = null;
  private nameCacheKey = '';
  private currentTeam: number;

  // Animation state
  private scootPhase = 0;
  private hopTorsoSep = 0;
  private hopHeadSep = 0;
  private hopHatSep = 0;
  private wasGrounded = true;
  private landSquashTimer = 0;
  private seenThrowCount = 0;
  private throwSwingTimer = 0;
  private packPhase = 0;
  private koProgress = 0;

  private readonly tmpVecU = new THREE.Vector3();
  private readonly tmpNegU = new THREE.Vector3();
  private readonly tmpSide = new THREE.Vector3();
  private readonly tmpFwd = new THREE.Vector3();
  private readonly tmpMat = new THREE.Matrix4();
  private readonly tmpQuat = new THREE.Quaternion();

  constructor(id: string, team: number, archetype: FighterArchetype, templates: SnowmanTemplates) {
    this.id = id;
    this.archetype = archetype;
    this.currentTeam = team;
    this.root.name = `SnowmanRig_${id}`;

    const isBoss = archetype === 'frosty';
    this.visualScale = isBoss ? 1.62 : 1.12;

    const srcScene = isBoss ? templates.frosty.scene : templates.minion.scene;
    this.meshRoot = srcScene.clone(true);
    // Exported front is -Z in glTF; FighterSim local forward is +Z -> rotate PI around Y
    this.meshRoot.rotation.set(0, Math.PI, 0);
    this.meshRoot.scale.setScalar(this.visualScale);

    this.mat = new THREE.MeshStandardMaterial({
      color: 0xffffff,
      map: templates.baseColorTex,
      roughnessMap: templates.ormTex,
      aoMap: templates.ormTex,
      aoMapIntensity: 0.75,
      roughness: 1.0,
      metalness: 0.0,
      side: THREE.DoubleSide,
    });

    this.meshRoot.traverse((obj) => {
      if ((obj as THREE.Mesh).isMesh) {
        const m = obj as THREE.Mesh;
        m.castShadow = true;
        m.receiveShadow = true;
        m.material = this.mat;
      }
    });

    this.tierBase = this.meshRoot.getObjectByName('Tier_Base') ?? null;
    this.tierTorso = this.meshRoot.getObjectByName('Tier_Torso') ?? null;
    this.tierHead = this.meshRoot.getObjectByName('Tier_Head') ?? null;
    this.hatPivot = this.meshRoot.getObjectByName('Hat_Pivot') ?? null;
    this.armLPivot = this.meshRoot.getObjectByName('Arm_L_Pivot') ?? null;
    this.armRPivot = this.meshRoot.getObjectByName('Arm_R_Pivot') ?? null;

    this.restTorsoY = this.tierTorso ? this.tierTorso.position.y : 0.764;
    this.restHeadY = this.tierHead ? this.tierHead.position.y : 1.11;
    this.restHatX = this.hatPivot ? this.hatPivot.position.x : 0;
    this.restHatY = this.hatPivot ? this.hatPivot.position.y : 0.161;
    this.restHatZ = this.hatPivot ? this.hatPivot.position.z : 0.005;

    this.yawPivot.add(this.meshRoot);
    this.root.add(this.yawPivot);

    // Attached snowball while rolling boulders
    const sphereGeom = new THREE.SphereGeometry(1, 18, 12);
    const snowMat = new THREE.MeshStandardMaterial({ color: 0xf4f8ff, roughness: 0.72, metalness: 0.0 });
    this.rollBallMesh = new THREE.Mesh(sphereGeom, snowMat);
    this.rollBallMesh.castShadow = true;
    this.rollBallMesh.receiveShadow = true;
    this.rollBallPivot.add(this.rollBallMesh);
    this.rollBallPivot.visible = false;
    this.root.add(this.rollBallPivot);

    // Subtle ground ring under humans (always hidden for AI snowmen, kept for interface parity)
    const rIn = isBoss ? 0.56 : 0.44;
    const ringGeom = new THREE.RingGeometry(rIn, rIn + 0.1, 28);
    ringGeom.rotateX(-Math.PI * 0.5);
    this.groundRing = new THREE.Mesh(
      ringGeom,
      new THREE.MeshBasicMaterial({ color: 0x38bdf8, transparent: true, opacity: 0.55, side: THREE.DoubleSide, depthWrite: false })
    );
    this.groundRing.position.y = 0.04;
    this.groundRing.visible = false;
    this.root.add(this.groundRing);

    // Boss HP pips above Frosty's hat
    if (isBoss) {
      this.bossHpGroup.position.set(0, 2.86, 0);
      for (let i = 0; i < 6; i++) {
        const slot = new THREE.Group();
        slot.position.set((i - 2.5) * 0.22, 0, 0);
        const outline = new THREE.Mesh(HP_PIP_OUTLINE_GEOM, HP_OUTLINE_MAT);
        const core = new THREE.Mesh(HP_PIP_GEOM, HP_FULL_MAT);
        slot.add(outline, core);
        this.bossHpPips.push(core);
        this.bossHpGroup.add(slot);
      }
      this.root.add(this.bossHpGroup);
    }
  }

  setTeam(team: number): void {
    this.currentTeam = team;
    void this.currentTeam;
  }

  setNameLabel(name: string | null, team: number, isLocal: boolean): void {
    if (!name && this.archetype !== 'frosty') {
      if (this.nameSprite) this.nameSprite.visible = false;
      return;
    }
    const displayLabel = name ?? 'FROSTY';
    const key = `${displayLabel}|${team}|${isLocal ? 1 : 0}`;
    if (key === this.nameCacheKey && this.nameSprite) {
      this.nameSprite.visible = true;
      return;
    }
    this.nameCacheKey = key;

    const canvas = document.createElement('canvas');
    canvas.width = 256;
    canvas.height = 64;
    const ctx = canvas.getContext('2d')!;
    ctx.font = 'bold 28px system-ui, -apple-system, sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.lineWidth = 6;
    ctx.strokeStyle = 'rgba(11, 16, 32, 0.92)';
    ctx.strokeText(displayLabel, 128, 32);
    ctx.fillStyle = team === 0 ? '#fca5a5' : '#bae6fd';
    ctx.fillText(displayLabel, 128, 32);

    const tex = new THREE.CanvasTexture(canvas);
    tex.colorSpace = THREE.SRGBColorSpace;
    tex.needsUpdate = true;

    if (!this.nameSprite) {
      const mat = new THREE.SpriteMaterial({ map: tex, transparent: true, depthTest: false });
      this.nameSprite = new THREE.Sprite(mat);
      this.nameSprite.scale.set(1.75, 0.44, 1);
      this.nameSprite.position.y = this.archetype === 'frosty' ? 3.16 : 1.95;
      this.nameSprite.renderOrder = 10;
      this.root.add(this.nameSprite);
    } else {
      const mat = this.nameSprite.material as THREE.SpriteMaterial;
      mat.map?.dispose();
      mat.map = tex;
      mat.needsUpdate = true;
    }
    this.nameSprite.visible = true;
  }

  private resetPivots(): void {
    if (this.tierBase) {
      this.tierBase.position.set(0, 0, 0);
      this.tierBase.rotation.set(0, 0, 0);
      this.tierBase.scale.set(1, 1, 1);
    }
    if (this.tierTorso) {
      this.tierTorso.position.set(0, this.restTorsoY, 0);
      this.tierTorso.rotation.set(0, 0, 0);
      this.tierTorso.scale.set(1, 1, 1);
    }
    if (this.tierHead) {
      this.tierHead.position.set(0, this.restHeadY, 0);
      this.tierHead.rotation.set(0, 0, 0);
      this.tierHead.scale.set(1, 1, 1);
    }
    if (this.hatPivot) {
      this.hatPivot.position.set(this.restHatX, this.restHatY, this.restHatZ);
      this.hatPivot.rotation.set(0, 0, 0);
    }
    if (this.armLPivot) this.armLPivot.rotation.set(0, 0, 0);
    if (this.armRPivot) this.armRPivot.rotation.set(0, 0, 0);
  }

  sync(fighter: FighterSim, dt: number, boulderVisuals: ReadonlyMap<number, BoulderVisualTransform>): void {
    this.root.visible = !fighter.arrestedOut && !fighter.eatenOut;
    if (fighter.arrestedOut || fighter.eatenOut) return;
    // 1) Icy hit flash
    if (fighter.hitFlashLeft > 0) {
      const a = 0.55 * (fighter.hitFlashLeft / 0.15);
      this.mat.emissive.setRGB(0.65 * a, 0.85 * a, 1.0 * a);
    } else {
      this.mat.emissive.setRGB(0, 0, 0);
    }

    const headLiftWorld = (this.hopHeadSep + this.hopHatSep) * this.visualScale;
    this.groundRing.visible = fighter.isHuman && !fighter.knockedOut;
    if (this.bossHpPips.length > 0) {
      this.bossHpGroup.visible = !fighter.knockedOut;
      this.bossHpGroup.position.y = 2.86 + headLiftWorld;
      const hpLeft = Math.max(0, fighter.hitsToKnockout - fighter.hitsTaken);
      for (let i = 0; i < this.bossHpPips.length; i++) {
        this.bossHpPips[i].material = i < hpLeft ? HP_FULL_MAT : HP_EMPTY_MAT;
      }
    }
    if (this.nameSprite) {
      this.nameSprite.visible = !fighter.knockedOut && (this.archetype === 'frosty' || Boolean(this.nameCacheKey));
      this.nameSprite.position.y = (this.archetype === 'frosty' ? 3.16 : 1.95) + headLiftWorld;
    }

    // 2) Swallowed by a boulder
    const bv = fighter.capturedByBoulderId !== null ? boulderVisuals.get(fighter.capturedByBoulderId) : undefined;
    if (bv) {
      this.resetPivots();
      this.root.position.set(0, 0, 0);
      this.root.rotation.set(0, 0, 0);
      const localU = BoulderSim.captiveLocalDir(fighter.captureSlot);
      this.tmpVecU.set(localU[0], localU[1], localU[2]).applyQuaternion(bv.quaternion).normalize();
      this.tmpNegU.copy(this.tmpVecU).negate();
      this.tmpSide.set(1, 0, 0).applyQuaternion(bv.quaternion);
      this.tmpFwd.crossVectors(this.tmpSide, this.tmpNegU).normalize();
      this.tmpSide.crossVectors(this.tmpNegU, this.tmpFwd).normalize();
      this.tmpMat.makeBasis(this.tmpSide, this.tmpNegU, this.tmpFwd);
      this.tmpQuat.setFromRotationMatrix(this.tmpMat);

      this.yawPivot.position.set(
        bv.x + this.tmpVecU.x * (bv.radius + 0.45),
        bv.y + this.tmpVecU.y * (bv.radius + 0.45),
        bv.z + this.tmpVecU.z * (bv.radius + 0.45)
      );
      this.yawPivot.quaternion.copy(this.tmpQuat);
      this.rollBallPivot.visible = false;
      return;
    }

    this.root.position.set(fighter.x, fighter.y, fighter.z);
    this.root.rotation.set(0, 0, 0);

    // 3) Throw trigger
    if (fighter.throwCount !== this.seenThrowCount) {
      this.seenThrowCount = fighter.throwCount;
      this.throwSwingTimer = 0.34;
    }
    if (this.throwSwingTimer > 0) {
      this.throwSwingTimer = Math.max(0, this.throwSwingTimer - dt);
    }

    // 4) KO tumble: 3 snowballs scatter cleanly onto the snow
    if (fighter.knockedOut) {
      this.koProgress = Math.min(1, this.koProgress + dt * 3.8);
      const k = 1 - Math.pow(1 - this.koProgress, 3);
      this.yawPivot.position.set(0, 0, 0);
      this.yawPivot.rotation.set(0, fighter.fallYaw, 0);
      this.rollBallPivot.visible = false;

      if (this.tierBase) {
        this.tierBase.position.set(0, -0.05 * k, 0);
        this.tierBase.rotation.set(0.18 * k, 0, 0.12 * k);
        this.tierBase.scale.set(1 + 0.14 * k, 1 - 0.18 * k, 1 + 0.14 * k);
      }
      if (this.tierTorso) {
        this.tierTorso.position.set(0.42 * k, lerp(this.restTorsoY, 0.25, k), -0.34 * k);
        this.tierTorso.rotation.set(-0.95 * k, 0.35 * k, 0.55 * k);
      }
      if (this.tierHead) {
        this.tierHead.position.set(-0.34 * k, lerp(this.restHeadY, 0.20, k), -0.68 * k);
        this.tierHead.rotation.set(1.15 * k, -0.45 * k, -0.30 * k);
      }
      if (this.hatPivot) {
        this.hatPivot.position.set(0.18 * k, lerp(this.restHatY, 0.24, k), -0.22 * k);
        this.hatPivot.rotation.set(0.65 * k, 0.4 * k, -0.85 * k);
      }
      if (this.armLPivot) this.armLPivot.rotation.set(0, 0, -0.55 * k);
      if (this.armRPivot) this.armRPivot.rotation.set(0, 0, 0.55 * k);
      return;
    }
    this.koProgress = 0;

    this.yawPivot.position.set(0, 0, 0);
    this.yawPivot.rotation.set(0, fighter.yaw, 0);

    // 5) Attached rollball
    if (fighter.rolling && fighter.rollRadius > 0) {
      const r = Math.max(fighter.rollRadius, fighter.minRollRadius);
      const fwdX = Math.sin(fighter.yaw);
      const fwdZ = Math.cos(fighter.yaw);
      const off = fighter.capsuleRadius + r + 0.04;
      this.rollBallPivot.visible = true;
      this.rollBallPivot.position.set(fwdX * off, r, fwdZ * off);
      this.rollBallPivot.rotation.set(0, fighter.yaw, 0);
      this.rollBallMesh.scale.setScalar(r);
      this.rollBallMesh.rotation.x = fighter.rollSpinRad;
    } else {
      this.rollBallPivot.visible = false;
    }

    // 6) Landing detection for comic squash
    if (fighter.grounded && !this.wasGrounded) {
      this.landSquashTimer = 0.28;
    }
    this.wasGrounded = fighter.grounded;
    if (this.landSquashTimer > 0) {
      this.landSquashTimer = Math.max(0, this.landSquashTimer - dt);
    }

    // 7) Hop 3-snowball separation spring targets
    const airborne = !fighter.grounded;
    let targetTorsoSep = 0;
    let targetHeadSep = 0;
    let targetHatSep = 0;
    if (airborne) {
      const velFactor = clamp(Math.abs(fighter.vy) / 4.2 + 0.45, 0.45, 1.0);
      targetTorsoSep = 0.24 * velFactor;
      targetHeadSep = 0.54 * velFactor;
      targetHatSep = 0.20 * velFactor;
    } else if (fighter.celebrating) {
      this.scootPhase += dt * 7.5;
      const bounce = Math.max(0, Math.sin(this.scootPhase));
      targetTorsoSep = 0.16 * bounce;
      targetHeadSep = 0.36 * bounce;
      targetHatSep = 0.16 * bounce;
    }

    // Tiered spring lags make Head trail Torso on takeoff & settle slightly after Torso on landing
    this.hopTorsoSep = lerp(this.hopTorsoSep, targetTorsoSep, 1 - Math.exp(-15 * dt));
    this.hopHeadSep = lerp(this.hopHeadSep, targetHeadSep, 1 - Math.exp(-11 * dt));
    this.hopHatSep = lerp(this.hopHatSep, targetHatSep, 1 - Math.exp(-9 * dt));

    // 8) Scoot waddle & lean (grounded movement)
    const speed = fighter.horizontalSpeed;
    const move01 = fighter.grounded ? clamp(speed / Math.max(fighter.walkSpeed, 0.5), 0, 1) : 0;
    this.scootPhase += dt * (2.6 + 6.8 * move01);

    const waddleRoll = Math.sin(this.scootPhase) * 0.085 * move01;
    // Notice meshRoot has rotation.y = Math.PI, so local -X leans forward (+Z world)
    const scootPitch = -0.11 * move01;
    const microBob = (1 - Math.abs(Math.cos(this.scootPhase))) * 0.018 * move01;

    // 9) Squash & stretch on Base snowball
    let baseScaleY = 1.0;
    if (airborne) {
      baseScaleY = 1.0 + clamp(fighter.vy * 0.03, -0.06, 0.12);
    } else if (this.landSquashTimer > 0) {
      const u = 1.0 - this.landSquashTimer / 0.28;
      baseScaleY = 1.0 - 0.19 * Math.sin(u * Math.PI) * Math.exp(-1.5 * u);
    }
    const baseScaleXZ = 1 / Math.sqrt(Math.max(baseScaleY, 0.5));

    // Hit rattle jitter
    const hitShake = fighter.hitFlashLeft > 0 ? Math.sin(fighter.hitFlashLeft * 85) * 0.05 : 0;

    if (this.tierBase) {
      this.tierBase.position.set(hitShake * 0.5, 0, 0);
      this.tierBase.rotation.set(scootPitch * 0.55, 0, waddleRoll * 0.75);
      this.tierBase.scale.set(baseScaleXZ, baseScaleY, baseScaleXZ);
    }

    if (this.tierTorso) {
      const squashDrop = (baseScaleY - 1.0) * 0.35;
      this.tierTorso.position.set(
        -hitShake * 0.7,
        this.restTorsoY + squashDrop + microBob + this.hopTorsoSep,
        0
      );
      this.tierTorso.rotation.set(scootPitch, 0, -waddleRoll * 0.85);
      this.tierTorso.scale.setScalar(1.0);
    }

    if (this.tierHead) {
      const squashDrop = (baseScaleY - 1.0) * 0.45;
      this.tierHead.position.set(
        hitShake,
        this.restHeadY + squashDrop + microBob * 1.4 + this.hopHeadSep,
        0
      );
      this.tierHead.rotation.set(scootPitch * 0.65, 0, waddleRoll * 0.55);
      this.tierHead.scale.setScalar(1.0);
    }

    if (this.hatPivot) {
      this.hatPivot.position.set(
        this.restHatX,
        this.restHatY + this.hopHatSep,
        this.restHatZ
      );
      this.hatPivot.rotation.set(-0.08 * clamp(this.hopHatSep * 4, 0, 1), 0, -waddleRoll * 0.9);
    }

    // 10) Stick arms & mittens combat/hop/scoot poses
    let armLAngleZ = -0.10 + Math.sin(this.scootPhase) * 0.14 * move01;
    let armRAngleZ = 0.10 + Math.sin(this.scootPhase) * 0.14 * move01;
    let armLAngleY = 0;
    let armRAngleY = 0;

    if (airborne || fighter.celebrating) {
      const flap = clamp((this.hopTorsoSep / 0.24) * 0.48, 0, 0.55);
      armLAngleZ += flap;
      armRAngleZ -= flap;
    }

    if (fighter.packing) {
      this.packPhase += dt * 12;
      armLAngleY = 0.75 + Math.sin(this.packPhase) * 0.22;
      armRAngleY = -0.75 - Math.sin(this.packPhase) * 0.22;
      armLAngleZ = -0.35;
      armRAngleZ = 0.35;
    } else if (fighter.rolling || fighter.building) {
      armLAngleY = 0.78;
      armRAngleY = -0.78;
      armLAngleZ = -0.18;
      armRAngleZ = 0.18;
    } else if (fighter.isWindingUp()) {
      const p = fighter.getThrowCharge();
      armLAngleY = -0.95 * p;
      armLAngleZ += 0.45 * p;
    } else if (this.throwSwingTimer > 0) {
      const u = this.throwSwingTimer / 0.34;
      armLAngleY = 1.15 * Math.sin(u * Math.PI);
    }

    if (this.armLPivot) {
      this.armLPivot.rotation.set(0, armLAngleY, armLAngleZ);
    }
    if (this.armRPivot) {
      this.armRPivot.rotation.set(0, armRAngleY, armRAngleZ);
    }
  }
}
