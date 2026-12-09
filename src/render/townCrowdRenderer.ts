import * as THREE from 'three';
import * as SkeletonUtils from 'three/examples/jsm/utils/SkeletonUtils.js';
import { TOWN } from '../sim/coords';
import { TownCrowdSim } from '../sim/townCrowd';
import { KidClipName, KidTemplate } from './kidRig';
import { GraphicsQuality } from './timeOfDay';

const COAT_PALETTE = [
  0x8c2417, // burgundy
  0x1f542e, // forest green
  0xd99926, // mustard ochre
  0x3b6ea5, // winter blue
  0x6d3b7d, // plum
  0xb85226, // rust orange
  0x267373, // spruce teal
  0xc7b183, // cream camel
];

function makePedKidMaterial(baseMat: THREE.MeshStandardMaterial, coatColor: THREE.Color): THREE.MeshStandardMaterial {
  const mat = baseMat.clone();
  mat.vertexColors = true;
  mat.roughness = 0.82;
  mat.metalness = 0.0;
  mat.customProgramCacheKey = () => 'kid_team_tint_v1';

  mat.onBeforeCompile = (shader) => {
    shader.uniforms.uTeamColor = { value: coatColor };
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
      .replace('#include <color_fragment>', '// ped vertex color alpha handled in map_fragment');
  };
  return mat;
}

interface PedVisual {
  pedId: number;
  root: THREE.Group;
  tiltPivot: THREE.Group;
  mixer: THREE.AnimationMixer;
  actions: Record<KidClipName, THREE.AnimationAction>;
  current: KidClipName | null;
  accumDt: number;
}

const PED_CLIPS: readonly KidClipName[] = ['Idle', 'Walk', 'Run', 'Cheer', 'Flail'];

/**
 * Renders Georgetown townsfolk pedestrians reusing kid.glb (or kid_lod.glb on mobile)
 * with varied coat colors, sizes, sidewalk strolls, watching/cheering, and hit topples.
 */
export class TownCrowdRenderer {
  readonly group = new THREE.Group();
  private readonly visuals = new Map<number, PedVisual>();
  private readonly shadowMeshes: THREE.Mesh[] = [];
  private staggerAnim = false;
  private animFrame = 0;

  constructor(crowd: TownCrowdSim, template: KidTemplate) {
    this.group.name = 'TownCrowd';

    for (const ped of crowd.people) {
      const coatHex = COAT_PALETTE[ped.coatColorIdx % COAT_PALETTE.length];
      const coatCol = new THREE.Color(coatHex);

      const root = new THREE.Group();
      const tiltPivot = new THREE.Group();
      const meshClone = SkeletonUtils.clone(template.gltf.scene);
      meshClone.scale.setScalar(ped.scale);
      meshClone.traverse((obj) => {
        if ((obj as THREE.Mesh).isMesh) {
          const m = obj as THREE.Mesh;
          m.castShadow = true;
          m.receiveShadow = true;
          this.shadowMeshes.push(m);
          if (m.material instanceof THREE.MeshStandardMaterial) {
            m.material = makePedKidMaterial(m.material, coatCol);
          }
        }
      });
      tiltPivot.add(meshClone);
      root.add(tiltPivot);
      this.group.add(root);

      const mixer = new THREE.AnimationMixer(meshClone);
      const actions = {} as Record<KidClipName, THREE.AnimationAction>;
      for (const c of PED_CLIPS) {
        actions[c] = mixer.clipAction(template.clips[c]);
      }
      actions.Idle.play();

      this.visuals.set(ped.id, {
        pedId: ped.id,
        root,
        tiltPivot,
        mixer,
        actions,
        current: 'Idle',
        accumDt: 0,
      });
    }
  }

  setQuality(q: GraphicsQuality): void {
    const cast = q === 'high';
    this.staggerAnim = q !== 'high';
    for (const m of this.shadowMeshes) {
      m.castShadow = cast;
    }
  }

  private setClip(v: PedVisual, clip: KidClipName, loop = true, rate = 1.0): void {
    if (v.current === clip) {
      v.actions[clip].setEffectiveTimeScale(rate);
      return;
    }
    const next = v.actions[clip];
    const prev = v.current ? v.actions[v.current] : null;
    next.enabled = true;
    next.setLoop(loop ? THREE.LoopRepeat : THREE.LoopOnce, loop ? Infinity : 1);
    next.clampWhenFinished = !loop;
    next.setEffectiveTimeScale(rate);
    next.reset().play();
    if (prev && prev !== next) {
      prev.crossFadeTo(next, 0.12, false);
    }
    v.current = clip;
  }

  sync(crowd: TownCrowdSim, dt: number): void {
    this.animFrame++;
    for (const ped of crowd.people) {
      const v = this.visuals.get(ped.id);
      if (!v) continue;

      const onSidewalk =
        (Math.abs(ped.x) > TOWN.CURB_OUT && Math.abs(ped.x) < TOWN.STREET_IN) ||
        (Math.abs(ped.z) > TOWN.CURB_OUT && Math.abs(ped.z) < TOWN.STREET_IN) ||
        Math.abs(ped.x) > TOWN.STREET_OUT ||
        Math.abs(ped.z) > TOWN.STREET_OUT;
      const baseY = onSidewalk ? TOWN.SIDEWALK_TOP : TOWN.ROAD_TOP;

      v.root.position.set(ped.x, baseY + ped.tilt * 0.22, ped.z);
      v.root.rotation.set(0, ped.tilt > 0.05 ? ped.fallYaw : ped.yaw, 0);
      v.tiltPivot.rotation.x = ped.tilt * THREE.MathUtils.degToRad(85);

      if (ped.state === 'fall' || ped.state === 'lie' || ped.state === 'getup') {
        this.setClip(v, 'Flail', false, 1.0);
      } else if (ped.speed > 2.2) {
        this.setClip(v, 'Run', true, THREE.MathUtils.clamp(ped.speed / 3.0, 0.8, 1.5));
      } else if (ped.speed > 0.25) {
        this.setClip(v, 'Walk', true, THREE.MathUtils.clamp(ped.speed / 1.1, 0.7, 1.5));
      } else if (ped.watching && ped.cheers) {
        this.setClip(v, 'Cheer', true, 1.0);
      } else {
        this.setClip(v, 'Idle', true, 1.0);
      }

      v.accumDt += dt;
      if (!this.staggerAnim || (v.pedId + this.animFrame) % 2 === 0) {
        v.mixer.update(v.accumDt);
        v.accumDt = 0;
      }
    }
  }
}
