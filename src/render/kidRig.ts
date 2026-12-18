import * as THREE from 'three';
import type { GLTF } from 'three/examples/jsm/loaders/GLTFLoader.js';
import * as SkeletonUtils from 'three/examples/jsm/utils/SkeletonUtils.js';
import { getGltfLoader } from './gltfLoader';
import { FighterSim } from '../sim/fighter';
import { BoulderSim } from '../sim/projectiles';

export type KidClipName = 'Idle' | 'Walk' | 'Run' | 'Throw' | 'Flail' | 'Cheer' | 'Pack' | 'Build' | 'Stuck';

export interface KidTemplate {
  gltf: GLTF;
  clips: Record<KidClipName, THREE.AnimationClip>;
}

const CLIP_NAMES: readonly KidClipName[] = ['Idle', 'Walk', 'Run', 'Throw', 'Flail', 'Cheer', 'Pack', 'Build', 'Stuck'];

const TEAM_COLORS: Record<number, THREE.Color> = {
  0: new THREE.Color(0.9, 0.06, 0.06), // Red team (linear, matching SnowCharacter.cpp)
  1: new THREE.Color(0.03, 0.1, 0.55), // Blue team
  2: new THREE.Color(0.22, 0.24, 0.27), // Neutral/spectator
};
const WHITE = new THREE.Color(1, 1, 1);

const AMMO_PIP_GEOM = new THREE.SphereGeometry(0.1, 10, 8);
const AMMO_PIP_OUTLINE_GEOM = new THREE.SphereGeometry(0.128, 10, 8);
const AMMO_OUTLINE_MAT = new THREE.MeshBasicMaterial({
  color: 0x1e293b,
  side: THREE.BackSide,
  toneMapped: false,
});
const AMMO_EMPTY_OUTLINE_MAT = new THREE.MeshBasicMaterial({
  color: 0x1e293b,
  transparent: true,
  opacity: 0.68,
  depthWrite: false,
  side: THREE.BackSide,
  toneMapped: false,
});
const AMMO_FILLED_MAT = new THREE.MeshStandardMaterial({
  color: 0xffffff,
  emissive: 0xdbeafe,
  emissiveIntensity: 0.4,
  roughness: 0.42,
  metalness: 0.0,
});
const AMMO_EMPTY_MAT = new THREE.MeshBasicMaterial({
  color: 0x93c5fd,
  transparent: true,
  opacity: 0.52,
  depthWrite: false,
});

const cachedTemplatePromises = new Map<string, Promise<KidTemplate>>();

export function loadKidTemplate(url = './assets/characters/kid.glb'): Promise<KidTemplate> {
  let promise = cachedTemplatePromises.get(url);
  if (!promise) {
    promise = (async () => {
      const loader = await getGltfLoader();
      const gltf = await loader.loadAsync(url);
      const clips = {} as Record<KidClipName, THREE.AnimationClip>;
      for (const name of CLIP_NAMES) {
        const clip = THREE.AnimationClip.findByName(gltf.animations, name) ?? gltf.animations[0];
        clips[name] = clip;
      }
      return { gltf, clips };
    })();
    cachedTemplatePromises.set(url, promise);
  }
  return promise;
}

function createTeamKidMaterial(
  baseMat: THREE.MeshStandardMaterial,
  teamColorUniform: { value: THREE.Color }
): THREE.MeshStandardMaterial {
  const mat = baseMat.clone();
  mat.vertexColors = true;
  mat.roughness = 0.8;
  mat.metalness = 0.0;
  mat.customProgramCacheKey = () => 'kid_team_tint_v1';

  mat.onBeforeCompile = (shader) => {
    shader.uniforms.uTeamColor = teamColorUniform;
    shader.uniforms.uTintScale = { value: 6.0 };

    shader.fragmentShader = shader.fragmentShader
      .replace(
        '#include <common>',
        `#include <common>
uniform vec3 uTeamColor;
uniform float uTintScale;`
      )
      .replace(
        '#include <map_fragment>',
        `#ifdef USE_MAP
  vec3 kidTex = texture2D( map, vMapUv ).rgb;
  float kidAlpha = 0.0;
  #ifdef USE_COLOR_ALPHA
    kidAlpha = vColor.a;
  #endif
  float kidLum = dot(kidTex, vec3(0.2126, 0.7152, 0.0722));
  vec3 kidTinted = uTeamColor * kidLum * uTintScale;
  diffuseColor.rgb = mix(kidTex, kidTinted, kidAlpha);
#endif`
      )
      .replace('#include <color_fragment>', '// kid vertex color alpha handled in map_fragment');
  };

  return mat;
}

export interface BoulderVisualTransform {
  x: number;
  y: number;
  z: number;
  radius: number;
  quaternion: THREE.Quaternion;
}

/**
 * Animated chibi kid rig driven purely by FighterSim state.
 * Mirrors FKidAnimDriver + ASnowCharacter::TickKidAnim + TickCaptured + RollBall visuals.
 */
export class KidRig {
  readonly id: string;
  readonly root = new THREE.Group();
  private readonly yawPivot = new THREE.Group();
  private readonly meshRoot: THREE.Object3D;
  private readonly mixer: THREE.AnimationMixer;
  private readonly actions = {} as Record<KidClipName, THREE.AnimationAction>;
  private readonly clips: Record<KidClipName, THREE.AnimationClip>;

  private readonly rollBallPivot = new THREE.Group();
  private readonly rollBallMesh: THREE.Mesh;
  private readonly groundRing: THREE.Mesh;
  private readonly ammoGroup = new THREE.Group();
  private readonly ammoPips: Array<{ core: THREE.Mesh; outline: THREE.Mesh; slot: THREE.Group }> = [];

  private baseTeamColor: THREE.Color;
  private currentTeam: number;
  private readonly teamColorUniform = { value: new THREE.Color() };
  private nameSprite: THREE.Sprite | null = null;
  private nameCacheKey = '';

  private currentClip: KidClipName | null = null;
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

  constructor(id: string, team: number, template: KidTemplate) {
    this.id = id;
    this.root.name = `KidRig_${id}`;
    this.clips = template.clips;
    this.currentTeam = team;
    this.baseTeamColor = (TEAM_COLORS[team] ?? TEAM_COLORS[0]).clone();
    this.teamColorUniform.value.copy(this.baseTeamColor);

    this.meshRoot = SkeletonUtils.clone(template.gltf.scene);
    this.meshRoot.traverse((obj) => {
      if ((obj as THREE.Mesh).isMesh) {
        const m = obj as THREE.Mesh;
        m.castShadow = true;
        m.receiveShadow = true;
        if (m.material instanceof THREE.MeshStandardMaterial) {
          m.material = createTeamKidMaterial(m.material, this.teamColorUniform);
        }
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

    // Subtle ground ring under active human fighters
    const ringGeom = new THREE.RingGeometry(0.42, 0.52, 28);
    ringGeom.rotateX(-Math.PI * 0.5);
    const ringMat = new THREE.MeshBasicMaterial({
      color: team === 0 ? 0xf97316 : 0x38bdf8,
      transparent: true,
      opacity: 0.55,
      side: THREE.DoubleSide,
      depthWrite: false,
    });
    this.groundRing = new THREE.Mesh(ringGeom, ringMat);
    this.groundRing.position.y = 0.04;
    this.root.add(this.groundRing);

    // Overhead snowball pips shown while packing or attempting to throw empty
    this.ammoGroup.position.set(0, 2.08, 0);
    this.ammoGroup.visible = false;
    for (let i = 0; i < 3; i++) {
      const slot = new THREE.Group();
      slot.position.set((i - 1) * 0.28, 0, 0);
      const outline = new THREE.Mesh(AMMO_PIP_OUTLINE_GEOM, AMMO_OUTLINE_MAT);
      outline.renderOrder = 8;
      const core = new THREE.Mesh(AMMO_PIP_GEOM, AMMO_FILLED_MAT);
      core.renderOrder = 9;
      slot.add(outline, core);
      this.ammoPips.push({ core, outline, slot });
      this.ammoGroup.add(slot);
    }
    this.root.add(this.ammoGroup);

    this.mixer = new THREE.AnimationMixer(this.meshRoot);
    for (const name of CLIP_NAMES) {
      this.actions[name] = this.mixer.clipAction(template.clips[name]);
    }
    this.playClip('Idle', true, 1.0, 0.0, 0.0);
  }

  getActiveClip(): KidClipName | null {
    return this.currentClip;
  }

  setTeam(team: number): void {
    if (team === this.currentTeam) return;
    this.currentTeam = team;
    this.baseTeamColor = (TEAM_COLORS[team] ?? TEAM_COLORS[0]).clone();
    const ringMat = this.groundRing.material as THREE.MeshBasicMaterial;
    ringMat.color.setHex(team === 0 ? 0xf97316 : 0x38bdf8);
  }

  setNameLabel(name: string | null, team: number, isLocal: boolean): void {
    if (!name) {
      if (this.nameSprite) this.nameSprite.visible = false;
      return;
    }
    const key = `${name}|${team}|${isLocal ? 1 : 0}`;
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
    const label = isLocal ? `${name} (You)` : name;
    ctx.lineWidth = 6;
    ctx.strokeStyle = 'rgba(11, 16, 32, 0.92)';
    ctx.strokeText(label, 128, 32);
    ctx.fillStyle = team === 0 ? '#fca5a5' : '#7dd3fc';
    ctx.fillText(label, 128, 32);

    const tex = new THREE.CanvasTexture(canvas);
    tex.colorSpace = THREE.SRGBColorSpace;
    tex.needsUpdate = true;

    if (!this.nameSprite) {
      const mat = new THREE.SpriteMaterial({ map: tex, transparent: true, depthTest: false });
      this.nameSprite = new THREE.Sprite(mat);
      this.nameSprite.scale.set(1.75, 0.44, 1);
      this.nameSprite.position.y = 2.05;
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

  private playClip(clip: KidClipName, loop: boolean, rate = 1.0, startAt = 0, fadeSec = 0.1): void {
    const next = this.actions[clip];
    if (!next) return;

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

    this.currentClip = clip;
    this.oneShotLeft = loop ? 0 : Math.max(this.clips[clip].duration - startAt, 0) / Math.max(rate, 0.01);
  }

  private holdClip(clip: KidClipName, loop = true, rate = 1.0): void {
    if (this.currentClip !== clip) {
      this.playClip(clip, loop, rate, 0, 0.08);
      this.oneShotLeft = 0;
    }
  }

  private poseClip(clip: KidClipName, timeSec: number): void {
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
    // 1) Hit flash tinting
    if (fighter.hitFlashLeft > 0) {
      const a = 0.45 * (fighter.hitFlashLeft / 0.15);
      this.teamColorUniform.value.copy(this.baseTeamColor).lerp(WHITE, a);
    } else {
      this.teamColorUniform.value.copy(this.baseTeamColor);
    }

    this.groundRing.visible =
      fighter.isHuman && !fighter.knockedOut && fighter.arrestedByCopId === null && fighter.eatenByYetiId === null;
    this.yawPivot.scale.setScalar(1.0);

    // 2) Swallowed by a boulder (overrides world placement & pose)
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
      this.ammoGroup.visible = false;
      this.holdClip('Stuck', true, 1.0);
      this.mixer.update(dt);
      return;
    }

    // Normal placement at feet
    this.root.position.set(fighter.x, fighter.y, fighter.z);
    this.root.rotation.set(0, 0, 0);

    // 2b) Grabbed by a cop or picked up to be eaten by Yeti
    if (fighter.arrestedByCopId !== null || fighter.eatenByYetiId !== null) {
      this.yawPivot.position.set(0, 0, 0);
      this.yawPivot.rotation.set(0, fighter.yaw, 0);
      if (fighter.eatenByYetiId !== null) {
        this.yawPivot.scale.setScalar(Math.max(0.18, 1.0 - 0.78 * fighter.eatenShrink));
      }
      this.rollBallPivot.visible = false;
      this.ammoGroup.visible = false;
      this.holdClip('Flail', true, 1.45);
      this.mixer.update(dt);
      return;
    }

    // 3) Throw trigger
    if (fighter.throwCount !== this.seenThrowCount) {
      this.seenThrowCount = fighter.throwCount;
      const startAt = this.wasWindPose || fighter.lastThrowWasWoundUp ? fighter.throwApexTime : 0.33;
      this.playClip('Throw', false, 1.3, startAt, 0.05);
      this.wasWindPose = false;
    }

    // 4) KO topple vs upright pivot
    if (fighter.knockedOut) {
      this.yawPivot.position.set(0, 0.28, 0);
      this.yawPivot.rotation.set(0, fighter.fallYaw, 0, 'YXZ');
      this.yawPivot.rotateX(THREE.MathUtils.degToRad(85));
      this.rollBallPivot.visible = false;
      this.ammoGroup.visible = false;
      this.holdClip('Flail', false, 1.0);
      this.mixer.update(dt);
      return;
    }

    const showAmmo = fighter.packing || fighter.emptyThrowHintTimer > 0;
    this.ammoGroup.visible = showAmmo;
    if (showAmmo) {
      this.ammoGroup.position.y = this.nameSprite?.visible ? 2.42 : 2.08;
      const packProg = fighter.getPackProgress();
      for (let i = 0; i < this.ammoPips.length; i++) {
        const pip = this.ammoPips[i];
        if (i < fighter.snowballs) {
          pip.core.material = AMMO_FILLED_MAT;
          pip.outline.material = AMMO_OUTLINE_MAT;
          pip.slot.scale.setScalar(1.0);
        } else if (fighter.packing && i === fighter.snowballs) {
          pip.core.material = AMMO_FILLED_MAT;
          pip.outline.material = AMMO_OUTLINE_MAT;
          pip.slot.scale.setScalar(0.35 + 0.65 * packProg);
        } else {
          pip.core.material = AMMO_EMPTY_MAT;
          pip.outline.material = AMMO_EMPTY_OUTLINE_MAT;
          pip.slot.scale.setScalar(0.88);
        }
      }
    }

    this.yawPivot.position.set(0, 0, 0);
    this.yawPivot.rotation.set(0, fighter.yaw, 0);

    // 5) Attached roll ball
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

    // 6) Animation state selection (mirrors TickKidAnim)
    if (fighter.celebrating) {
      this.holdClip('Cheer', true, 1.0);
    } else if (fighter.isWindingUp() && fighter.stunLeft <= 0 && !fighter.packing && !fighter.rolling) {
      const p = fighter.getThrowCharge();
      this.poseClip('Throw', p * fighter.throwApexTime);
      this.wasWindPose = true;
    } else if (fighter.packing) {
      const packDur = this.clips.Pack.duration || 1.2;
      const rate = packDur / Math.max(fighter.currentPackTime, 0.1);
      if (this.currentClip !== 'Pack' || this.seenPackCounter !== fighter.packStartCounter) {
        this.seenPackCounter = fighter.packStartCounter;
        this.playClip('Pack', true, rate, 0, 0.08);
        this.oneShotLeft = 0;
      } else {
        this.actions.Pack.setEffectiveTimeScale(rate);
      }
      this.wasWindPose = false;
    } else if (fighter.building && this.oneShotLeft <= 0) {
      this.holdClip('Build', true, 1.0);
      this.wasWindPose = false;
    } else {
      if (this.wasWindPose) {
        this.wasWindPose = false;
        if (this.currentClip === 'Throw') {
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
        const want: KidClipName = speed < 0.25 ? 'Idle' : speed > (wasRun ? 2.0 : 2.4) ? 'Run' : 'Walk';
        const rate =
          want === 'Walk'
            ? THREE.MathUtils.clamp(speed / 1.1, 0.6, 1.8)
            : want === 'Run'
              ? THREE.MathUtils.clamp(speed / 3.0, 0.8, 1.8)
              : 1.0;

        if (want !== this.currentClip) {
          this.playClip(want, true, rate, 0, 0.1);
        } else {
          this.actions[want].setEffectiveTimeScale(rate);
        }
      }
    }

    this.mixer.update(dt);
  }
}
