import * as THREE from 'three';
import type { GLTF } from 'three/examples/jsm/loaders/GLTFLoader.js';
import * as SkeletonUtils from 'three/examples/jsm/utils/SkeletonUtils.js';
import { getGltfLoader } from './gltfLoader';
import { FighterArchetype, FighterSim } from '../sim/fighter';
import { BoulderSim } from '../sim/projectiles';
import { BoulderVisualTransform, KidClipName } from './kidRig';

export type CastTemplateKey =
  | 'santa'
  | 'elf_green'
  | 'elf_red'
  | 'cop'
  | 'caroler_man'
  | 'caroler_woman'
  | 'yeti';

export type CastClipName = KidClipName | 'Sing' | 'Warn' | 'Carry' | 'Eat';

export interface CastTemplate {
  gltf: GLTF;
  clips: Partial<Record<CastClipName, THREE.AnimationClip>>;
  textures: THREE.Texture[];
}

export type CastTemplates = Record<CastTemplateKey, CastTemplate>;

const ALL_CAST_CLIP_NAMES: readonly CastClipName[] = [
  'Idle',
  'Walk',
  'Run',
  'Throw',
  'Flail',
  'Cheer',
  'Pack',
  'Build',
  'Stuck',
  'Sing',
  'Warn',
  'Carry',
  'Eat',
];

const CAST_ASSET_SPECS: Record<CastTemplateKey, { glb: string; texUrls: readonly string[] }> = {
  santa: {
    glb: './assets/characters/santa_boss.glb',
    texUrls: ['./assets/characters/tex/santa_boss_basecolor.webp'],
  },
  elf_green: {
    glb: './assets/characters/elf_green.glb',
    texUrls: ['./assets/characters/tex/elf_green_basecolor.webp'],
  },
  elf_red: {
    glb: './assets/characters/elf_red.glb',
    texUrls: ['./assets/characters/tex/elf_red_basecolor.webp'],
  },
  cop: {
    glb: './assets/characters/cop.glb',
    texUrls: [
      './assets/characters/tex/cop_basecolor.webp',
      './assets/characters/tex/cop_swap_01_officer_b.webp',
      './assets/characters/tex/cop_swap_02_sergeant.webp',
      './assets/characters/tex/cop_swap_03_trooper.webp',
    ],
  },
  caroler_man: {
    glb: './assets/characters/caroler_man.glb',
    texUrls: [
      './assets/characters/tex/caroler_man_basecolor.webp',
      './assets/characters/tex/caroler_man_swap_01_burgundy.webp',
      './assets/characters/tex/caroler_man_swap_02_navy.webp',
      './assets/characters/tex/caroler_man_swap_03_forest.webp',
    ],
  },
  caroler_woman: {
    glb: './assets/characters/caroler_woman.glb',
    texUrls: [
      './assets/characters/tex/caroler_woman_basecolor.webp',
      './assets/characters/tex/caroler_woman_swap_01_navy.webp',
      './assets/characters/tex/caroler_woman_swap_02_plum.webp',
      './assets/characters/tex/caroler_woman_swap_03_camel.webp',
    ],
  },
  yeti: {
    glb: './assets/characters/yeti.glb',
    texUrls: ['./assets/characters/tex/yeti_basecolor.webp'],
  },
};

function loadWebpTex(url: string): Promise<THREE.Texture> {
  return new Promise((resolve, reject) => {
    const loader = new THREE.TextureLoader();
    loader.load(
      url,
      (tex) => {
        tex.colorSpace = THREE.SRGBColorSpace;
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

let cachedCastPromise: Promise<CastTemplates> | null = null;

export function loadCastTemplates(): Promise<CastTemplates> {
  if (!cachedCastPromise) {
    cachedCastPromise = (async () => {
      const loader = await getGltfLoader();
      const entries = await Promise.all(
        (Object.keys(CAST_ASSET_SPECS) as CastTemplateKey[]).map(async (key) => {
          const spec = CAST_ASSET_SPECS[key];
          const [gltf, textures] = await Promise.all([
            loader.loadAsync(spec.glb),
            Promise.all(spec.texUrls.map((u) => loadWebpTex(u))),
          ]);
          const clips: Partial<Record<CastClipName, THREE.AnimationClip>> = {};
          for (const cname of ALL_CAST_CLIP_NAMES) {
            const found = THREE.AnimationClip.findByName(gltf.animations, cname);
            if (found) clips[cname] = found;
          }
          if (!clips.Idle && gltf.animations[0]) clips.Idle = gltf.animations[0];
          return [key, { gltf, clips, textures }] as const;
        })
      );
      return Object.fromEntries(entries) as CastTemplates;
    })();
  }
  return cachedCastPromise;
}

const HP_PIP_GEOM = new THREE.SphereGeometry(0.08, 8, 6);
const HP_PIP_OUTLINE_GEOM = new THREE.SphereGeometry(0.105, 8, 6);
const HP_OUTLINE_MAT = new THREE.MeshBasicMaterial({ color: 0x0f172a, side: THREE.BackSide, toneMapped: false });
const HP_FULL_MAT = new THREE.MeshBasicMaterial({ color: 0xf43f5e, toneMapped: false });
const HP_EMPTY_MAT = new THREE.MeshBasicMaterial({
  color: 0x334155,
  transparent: true,
  opacity: 0.48,
  depthWrite: false,
});
const STUN_STAR_GEOM = new THREE.OctahedronGeometry(0.095, 0);
const STUN_STAR_MAT = new THREE.MeshBasicMaterial({ color: 0xfacc15, toneMapped: false });

function bossTitleFor(arch: FighterArchetype): string | null {
  if (arch === 'santa') return 'SANTA';
  if (arch === 'yeti') return 'YETI';
  return null;
}

function defaultHeightFor(arch: FighterArchetype): number {
  if (arch === 'yeti') return 3.38;
  if (arch === 'santa') return 2.60;
  if (arch === 'caroler_man') return 2.42;
  if (arch === 'caroler_woman') return 2.29;
  if (arch === 'elf_green' || arch === 'elf_red') return 1.55;
  return 2.30;
}

/**
 * Animated 20-bone skinned humanoid rig for all cast fighters
 * (Santa boss, Green/Red Elves, Caroler Man/Woman, SkiFree Yeti).
 */
export class CastCharacterRig {
  readonly id: string;
  readonly archetype: FighterArchetype;
  readonly textureVariant: number;
  readonly root = new THREE.Group();

  private readonly yawPivot = new THREE.Group();
  private readonly meshRoot: THREE.Object3D;
  private readonly mixer: THREE.AnimationMixer;
  private readonly actions: Partial<Record<CastClipName, THREE.AnimationAction>> = {};
  private readonly clips: Partial<Record<CastClipName, THREE.AnimationClip>>;
  private readonly mats: THREE.MeshStandardMaterial[] = [];

  private readonly rollBallPivot = new THREE.Group();
  private readonly rollBallMesh: THREE.Mesh;
  private readonly groundRing: THREE.Mesh;
  private readonly bossHpGroup = new THREE.Group();
  private readonly bossHpPips: THREE.Mesh[] = [];
  private readonly dizzyGroup = new THREE.Group();
  private dizzyClock = 0;
  private nameSprite: THREE.Sprite | null = null;
  private nameCacheKey = '';
  private currentTeam: number;
  private readonly charHeight: number;

  private currentClip: CastClipName | null = null;
  private oneShotLeft = 0;
  private seenThrowCount = 0;
  private seenPackCounter = 0;
  private wasWindPose = false;

  private readonly tmpVecU = new THREE.Vector3();
  private readonly tmpNegU = new THREE.Vector3();
  private readonly tmpSide = new THREE.Vector3();
  private readonly tmpFwd = new THREE.Vector3();
  private readonly tmpMat = new THREE.Matrix4();
  private readonly tmpQuat = new THREE.Quaternion();

  constructor(id: string, team: number, archetype: FighterArchetype, textureVariant: number, template: CastTemplate) {
    this.id = id;
    this.archetype = archetype;
    this.textureVariant = textureVariant;
    this.currentTeam = team;
    this.clips = template.clips;
    this.charHeight = defaultHeightFor(archetype);
    this.root.name = `CastRig_${archetype}_${id}`;

    const tex = template.textures[textureVariant % template.textures.length] ?? template.textures[0];
    this.meshRoot = SkeletonUtils.clone(template.gltf.scene);
    this.meshRoot.traverse((obj) => {
      if ((obj as THREE.Mesh).isMesh) {
        const m = obj as THREE.Mesh;
        m.castShadow = true;
        m.receiveShadow = true;
        const mat = new THREE.MeshStandardMaterial({
          map: tex,
          color: 0xffffff,
          roughness: 0.84,
          metalness: 0.0,
          emissive: new THREE.Color(0x000000),
          emissiveIntensity: 0,
        });
        m.material = mat;
        this.mats.push(mat);
      }
    });

    this.yawPivot.add(this.meshRoot);
    this.root.add(this.yawPivot);

    // Rollball held ahead while rolling
    const sphereGeom = new THREE.SphereGeometry(1, 20, 14);
    const snowMat = new THREE.MeshStandardMaterial({
      color: 0xf4f8ff,
      roughness: 0.72,
      metalness: 0.0,
    });
    this.rollBallMesh = new THREE.Mesh(sphereGeom, snowMat);
    this.rollBallMesh.castShadow = true;
    this.rollBallMesh.receiveShadow = true;
    this.rollBallPivot.add(this.rollBallMesh);
    this.rollBallPivot.visible = false;
    this.root.add(this.rollBallPivot);

    const ringRadius =
      archetype === 'yeti'
        ? 0.78
        : archetype === 'santa'
          ? 0.68
          : archetype === 'elf_green' || archetype === 'elf_red'
            ? 0.36
            : 0.48;
    const ringGeom = new THREE.RingGeometry(ringRadius, ringRadius + 0.1, 28);
    ringGeom.rotateX(-Math.PI * 0.5);
    const ringMat = new THREE.MeshBasicMaterial({
      color: team === 0 ? 0xf97316 : 0x38bdf8,
      transparent: true,
      opacity: 0.5,
      side: THREE.DoubleSide,
      depthWrite: false,
    });
    this.groundRing = new THREE.Mesh(ringGeom, ringMat);
    this.groundRing.position.y = 0.04;
    this.root.add(this.groundRing);

    const pipCount = archetype === 'yeti' ? 10 : archetype === 'santa' ? 6 : 0;
    if (pipCount > 0) {
      this.bossHpGroup.position.set(0, this.charHeight + 0.42, 0);
      const spacing = archetype === 'yeti' ? 0.19 : 0.22;
      for (let i = 0; i < pipCount; i++) {
        const slot = new THREE.Group();
        slot.position.set((i - (pipCount - 1) * 0.5) * spacing, 0, 0);
        const outline = new THREE.Mesh(HP_PIP_OUTLINE_GEOM, HP_OUTLINE_MAT);
        const core = new THREE.Mesh(HP_PIP_GEOM, HP_FULL_MAT);
        outline.renderOrder = 8;
        core.renderOrder = 9;
        slot.add(outline, core);
        this.bossHpGroup.add(slot);
        this.bossHpPips.push(core);
      }
      this.root.add(this.bossHpGroup);
    }

    if (archetype === 'yeti') {
      this.dizzyGroup.position.set(0, this.charHeight + 0.18, 0);
      this.dizzyGroup.visible = false;
      for (let i = 0; i < 4; i++) {
        const ang = (i / 4) * Math.PI * 2;
        const star = new THREE.Mesh(STUN_STAR_GEOM, STUN_STAR_MAT);
        star.position.set(Math.cos(ang) * 0.48, 0, Math.sin(ang) * 0.48);
        this.dizzyGroup.add(star);
      }
      this.root.add(this.dizzyGroup);
    }

    this.mixer = new THREE.AnimationMixer(this.meshRoot);
    for (const cname of ALL_CAST_CLIP_NAMES) {
      const clip = template.clips[cname];
      if (clip) {
        this.actions[cname] = this.mixer.clipAction(clip);
      }
    }
    this.playClip('Idle', true, 1.0, 0.0, 0.0);
  }

  setTeam(team: number): void {
    if (team === this.currentTeam) return;
    this.currentTeam = team;
    (this.groundRing.material as THREE.MeshBasicMaterial).color.setHex(team === 0 ? 0xf97316 : 0x38bdf8);
  }

  setNameLabel(name: string | null, team: number, isLocal: boolean): void {
    const fallbackTitle = bossTitleFor(this.archetype);
    const labelText = name ? (isLocal ? `${name} (You)` : name) : fallbackTitle;
    if (!labelText) {
      if (this.nameSprite) this.nameSprite.visible = false;
      return;
    }
    const key = `${labelText}|${team}|${this.archetype}`;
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
    ctx.strokeText(labelText, 128, 32);
    ctx.fillStyle = team === 0 ? '#fca5a5' : this.archetype === 'yeti' ? '#bae6fd' : '#fde68a';
    ctx.fillText(labelText, 128, 32);

    const tex = new THREE.CanvasTexture(canvas);
    tex.colorSpace = THREE.SRGBColorSpace;
    tex.needsUpdate = true;

    if (!this.nameSprite) {
      const mat = new THREE.SpriteMaterial({ map: tex, transparent: true, depthTest: false });
      this.nameSprite = new THREE.Sprite(mat);
      this.nameSprite.scale.set(1.85, 0.46, 1);
      this.nameSprite.position.y = this.charHeight + 0.72;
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

  private playClip(clip: CastClipName, loop: boolean, rate = 1.0, startAt = 0, fadeSec = 0.1): void {
    const resolved: CastClipName = this.actions[clip] ? clip : 'Idle';
    const next = this.actions[resolved];
    const clipObj = this.clips[resolved];
    if (!next || !clipObj) return;

    const prev = this.currentClip ? this.actions[this.currentClip] : null;
    next.enabled = true;
    next.paused = false;
    next.setLoop(loop ? THREE.LoopRepeat : THREE.LoopOnce, loop ? Infinity : 1);
    next.clampWhenFinished = !loop;
    next.setEffectiveTimeScale(rate);
    next.setEffectiveWeight(1);
    next.reset();
    next.time = startAt;
    next.play();

    if (prev && prev !== next && fadeSec > 0) {
      prev.crossFadeTo(next, fadeSec, false);
    } else if (prev && prev !== next) {
      prev.stop();
    }

    this.currentClip = resolved;
    this.oneShotLeft = loop ? 0 : Math.max(clipObj.duration - startAt, 0) / Math.max(rate, 0.01);
  }

  private holdClip(clip: CastClipName, loop = true, rate = 1.0): void {
    if (this.currentClip !== clip) {
      this.playClip(clip, loop, rate, 0, 0.08);
      this.oneShotLeft = 0;
    }
  }

  private poseClip(clip: CastClipName, timeSec: number): void {
    const act = this.actions[clip];
    if (!act) return;
    if (this.currentClip !== clip) {
      const prev = this.currentClip ? this.actions[this.currentClip] : null;
      if (prev && prev !== act) prev.stop();
      act.enabled = true;
      act.setLoop(THREE.LoopOnce, 1);
      act.clampWhenFinished = true;
      act.setEffectiveWeight(1);
      act.reset();
      act.play();
      this.currentClip = clip;
    }
    act.paused = true;
    act.time = timeSec;
    this.oneShotLeft = 0;
  }

  sync(fighter: FighterSim, dt: number, boulderVisuals: ReadonlyMap<number, BoulderVisualTransform>): void {
    this.setTeam(fighter.team);
    this.root.visible = !fighter.arrestedOut && !fighter.eatenOut;
    if (fighter.arrestedOut || fighter.eatenOut) return;

    // Hit flash
    const flash = fighter.hitFlashLeft > 0 ? (fighter.hitFlashLeft / 0.15) * 0.7 : 0;
    for (const mat of this.mats) {
      mat.emissive.setHex(0xffffff);
      mat.emissiveIntensity = flash;
    }

    this.groundRing.visible = !fighter.knockedOut && fighter.arrestedByCopId === null && fighter.eatenByYetiId === null;

    if (this.archetype === 'yeti') {
      const stunned = fighter.stunLeft > 0 && !fighter.knockedOut;
      this.dizzyGroup.visible = stunned;
      if (stunned) {
        this.dizzyClock += dt;
        this.dizzyGroup.rotation.y = this.dizzyClock * 5.2;
      }
    }

    if (this.bossHpPips.length > 0) {
      const showHp = !fighter.knockedOut;
      this.bossHpGroup.visible = showHp;
      if (this.nameSprite) this.nameSprite.visible = showHp;
      if (showHp) {
        const rem = Math.max(0, fighter.hitsToKnockout - fighter.hitsTaken);
        for (let i = 0; i < this.bossHpPips.length; i++) {
          this.bossHpPips[i].material = i < rem ? HP_FULL_MAT : HP_EMPTY_MAT;
        }
      }
    }

    // Swallowed by a boulder
    const bv = fighter.capturedByBoulderId !== null ? boulderVisuals.get(fighter.capturedByBoulderId) : undefined;
    if (bv) {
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
        bv.x + this.tmpVecU.x * (bv.radius + 0.47),
        bv.y + this.tmpVecU.y * (bv.radius + 0.47),
        bv.z + this.tmpVecU.z * (bv.radius + 0.47)
      );
      this.yawPivot.quaternion.copy(this.tmpQuat);
      this.rollBallPivot.visible = false;
      this.holdClip('Stuck', true, 1.0);
      this.mixer.update(dt);
      return;
    }

    this.root.position.set(fighter.x, fighter.y, fighter.z);
    this.root.rotation.set(0, 0, 0);

    // Grabbed by cop: flail helplessly
    if (fighter.arrestedByCopId !== null) {
      this.yawPivot.position.set(0, 0, 0);
      this.yawPivot.rotation.set(0, fighter.yaw, 0);
      this.rollBallPivot.visible = false;
      this.holdClip('Flail', true, 1.25);
      this.mixer.update(dt);
      return;
    }

    if (fighter.throwCount !== this.seenThrowCount) {
      this.seenThrowCount = fighter.throwCount;
      const startAt = this.wasWindPose || fighter.lastThrowWasWoundUp ? fighter.throwApexTime : 0.33;
      this.playClip('Throw', false, 1.3, startAt, 0.05);
      this.wasWindPose = false;
    }

    if (fighter.knockedOut) {
      this.yawPivot.position.set(0, 0.28, 0);
      this.yawPivot.rotation.set(0, fighter.fallYaw, 0, 'YXZ');
      this.yawPivot.rotateX(THREE.MathUtils.degToRad(85));
      this.rollBallPivot.visible = false;
      this.holdClip('Flail', false, 1.0);
      this.mixer.update(dt);
      return;
    }

    this.yawPivot.position.set(0, 0, 0);
    this.yawPivot.rotation.set(0, fighter.yaw, 0);

    // Yeti picking up & eating a kid
    if (fighter.archetype === 'yeti' && fighter.yetiEatingTargetId !== null && this.clips.Eat) {
      const eatDur = this.clips.Eat.duration || 2.0;
      const tAnim = Math.min(eatDur - 0.01, (fighter.yetiEatTimer / 2.0) * eatDur);
      this.poseClip('Eat', Math.max(0, tAnim));
      this.rollBallPivot.visible = false;
      this.mixer.update(dt);
      return;
    }

    // Yeti boulder-push stun stagger
    if (fighter.archetype === 'yeti' && fighter.stunLeft > 0) {
      this.rollBallPivot.visible = false;
      this.holdClip('Flail', true, 1.15);
      this.mixer.update(dt);
      return;
    }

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

    const isCaroler = this.archetype === 'caroler_man' || this.archetype === 'caroler_woman';

    if (fighter.celebrating) {
      this.holdClip(isCaroler && this.actions.Sing ? 'Sing' : 'Cheer', true, 1.0);
    } else if (fighter.isWindingUp() && fighter.stunLeft <= 0 && !fighter.packing && !fighter.rolling) {
      const p = fighter.getThrowCharge();
      this.poseClip('Throw', p * fighter.throwApexTime);
      this.wasWindPose = true;
    } else if (fighter.packing) {
      const packDur = this.clips.Pack?.duration || 1.2;
      const rate = packDur / Math.max(fighter.currentPackTime, 0.1);
      if (this.currentClip !== 'Pack' || this.seenPackCounter !== fighter.packStartCounter) {
        this.seenPackCounter = fighter.packStartCounter;
        this.playClip('Pack', true, rate, 0, 0.08);
        this.oneShotLeft = 0;
      } else {
        this.actions.Pack?.setEffectiveTimeScale(rate);
      }
      this.wasWindPose = false;
    } else if (fighter.building && this.oneShotLeft <= 0) {
      this.holdClip('Build', true, 1.0);
      this.wasWindPose = false;
    } else {
      if (this.wasWindPose) {
        this.wasWindPose = false;
        if (this.currentClip === 'Throw' && this.actions.Throw) {
          this.actions.Throw.paused = false;
        }
      }
      if (fighter.rolling) {
        this.oneShotLeft = 0;
      }
      if (this.oneShotLeft > 0) {
        this.oneShotLeft -= dt;
      } else {
        const speed = fighter.horizontalSpeed;
        const wasRun = this.currentClip === 'Run';
        const idleClip: CastClipName = isCaroler && this.actions.Sing ? 'Sing' : 'Idle';
        const want: CastClipName = speed < 0.25 ? idleClip : speed > (wasRun ? 2.0 : 2.4) ? 'Run' : 'Walk';
        const rate =
          want === 'Walk'
            ? THREE.MathUtils.clamp(speed / 1.1, 0.6, 1.8)
            : want === 'Run'
              ? THREE.MathUtils.clamp(speed / 3.0, 0.8, 1.8)
              : 1.0;

        if (want !== this.currentClip) {
          this.playClip(want, true, rate, 0, 0.1);
        } else {
          this.actions[want]?.setEffectiveTimeScale(rate);
        }
      }
    }

    this.mixer.update(dt);
  }
}
