import * as THREE from 'three';
import * as SkeletonUtils from 'three/examples/jsm/utils/SkeletonUtils.js';
import { TOWN } from '../sim/coords';
import { SnowFieldSim } from '../sim/snowField';
import { TownCrowdSim } from '../sim/townCrowd';
import { CastClipName, CastTemplates } from './castCharacterRig';
import { KidTemplate } from './kidRig';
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

function makeCanvasLabelTex(text: string, fill: string, stroke: string, size = 96): THREE.CanvasTexture {
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d')!;
  ctx.font = `bold ${Math.round(size * 0.68)}px system-ui, -apple-system, sans-serif`;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.lineWidth = Math.max(4, Math.round(size * 0.1));
  ctx.strokeStyle = stroke;
  ctx.strokeText(text, size * 0.5, size * 0.52);
  ctx.fillStyle = fill;
  ctx.fillText(text, size * 0.5, size * 0.52);
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.needsUpdate = true;
  return tex;
}

interface PedVisual {
  pedId: number;
  root: THREE.Group;
  tiltPivot: THREE.Group;
  mixer: THREE.AnimationMixer;
  actions: Partial<Record<CastClipName, THREE.AnimationAction>>;
  current: CastClipName | null;
  accumDt: number;
  noteSprites?: THREE.Sprite[];
  warnSprite?: THREE.Sprite;
  fxClock: number;
}

const PED_CLIPS: readonly CastClipName[] = ['Idle', 'Walk', 'Run', 'Cheer', 'Flail', 'Sing', 'Warn', 'Carry'];

/**
 * Renders Georgetown townsfolk pedestrians, Carollers in singing groups of 3, and Patrolling Cops.
 */
export class TownCrowdRenderer {
  readonly group = new THREE.Group();
  private readonly visuals = new Map<number, PedVisual>();
  private readonly shadowMeshes: THREE.Mesh[] = [];
  private staggerAnim = false;
  private animFrame = 0;

  private readonly noteTexA: THREE.CanvasTexture;
  private readonly noteTexB: THREE.CanvasTexture;
  private readonly warnTex: THREE.CanvasTexture;
  private readonly chaseTex: THREE.CanvasTexture;

  constructor(crowd: TownCrowdSim, kidTemplate: KidTemplate, castTemplates: CastTemplates) {
    this.group.name = 'TownCrowd';
    this.noteTexA = makeCanvasLabelTex('♪', '#fde047', '#1e293b', 96);
    this.noteTexB = makeCanvasLabelTex('♫', '#f9a8d4', '#1e293b', 96);
    this.warnTex = makeCanvasLabelTex('!', '#facc15', '#7f1d1d', 128);
    this.chaseTex = makeCanvasLabelTex('!!', '#ef4444', '#0f172a', 128);

    for (const ped of crowd.people) {
      const root = new THREE.Group();
      const tiltPivot = new THREE.Group();

      let meshClone: THREE.Object3D;
      const actions: Partial<Record<CastClipName, THREE.AnimationAction>> = {};
      let noteSprites: THREE.Sprite[] | undefined;
      let warnSprite: THREE.Sprite | undefined;

      if (ped.kind === 'kid') {
        const coatHex = COAT_PALETTE[ped.coatColorIdx % COAT_PALETTE.length];
        const coatCol = new THREE.Color(coatHex);
        meshClone = SkeletonUtils.clone(kidTemplate.gltf.scene);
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
        const mixer = new THREE.AnimationMixer(meshClone);
        for (const c of ['Idle', 'Walk', 'Run', 'Cheer', 'Flail'] as const) {
          actions[c] = mixer.clipAction(kidTemplate.clips[c]);
        }
        actions.Idle?.play();
        tiltPivot.add(meshClone);
        root.add(tiltPivot);
        this.group.add(root);

        this.visuals.set(ped.id, {
          pedId: ped.id,
          root,
          tiltPivot,
          mixer,
          actions,
          current: 'Idle',
          accumDt: 0,
          fxClock: ped.id * 0.7,
        });
        continue;
      }

      // Cop or Caroler Man/Woman from rigged CastTemplates
      const tpl = castTemplates[ped.kind];
      const tex = tpl.textures[ped.textureVariant % tpl.textures.length] ?? tpl.textures[0];
      meshClone = SkeletonUtils.clone(tpl.gltf.scene);
      meshClone.scale.setScalar(ped.scale);
      meshClone.traverse((obj) => {
        if ((obj as THREE.Mesh).isMesh) {
          const m = obj as THREE.Mesh;
          m.castShadow = true;
          m.receiveShadow = true;
          this.shadowMeshes.push(m);
          m.material = new THREE.MeshStandardMaterial({
            map: tex,
            color: 0xffffff,
            roughness: 0.84,
            metalness: 0.0,
          });
        }
      });

      const mixer = new THREE.AnimationMixer(meshClone);
      for (const c of PED_CLIPS) {
        const clip = tpl.clips[c];
        if (clip) actions[c] = mixer.clipAction(clip);
      }
      actions.Idle?.play();

      tiltPivot.add(meshClone);
      root.add(tiltPivot);

      if (ped.kind === 'caroler_man' || ped.kind === 'caroler_woman') {
        noteSprites = [];
        for (let i = 0; i < 2; i++) {
          const mat = new THREE.SpriteMaterial({
            map: i === 0 ? this.noteTexA : this.noteTexB,
            transparent: true,
            depthTest: false,
          });
          const sp = new THREE.Sprite(mat);
          sp.scale.set(0.36, 0.36, 1);
          sp.visible = false;
          sp.renderOrder = 10;
          root.add(sp);
          noteSprites.push(sp);
        }
      } else if (ped.kind === 'cop') {
        const mat = new THREE.SpriteMaterial({
          map: this.warnTex,
          transparent: true,
          depthTest: false,
        });
        warnSprite = new THREE.Sprite(mat);
        warnSprite.scale.set(0.64, 0.64, 1);
        warnSprite.position.set(0, 2.72, 0);
        warnSprite.visible = false;
        warnSprite.renderOrder = 11;
        root.add(warnSprite);
      }

      this.group.add(root);
      this.visuals.set(ped.id, {
        pedId: ped.id,
        root,
        tiltPivot,
        mixer,
        actions,
        current: 'Idle',
        accumDt: 0,
        noteSprites,
        warnSprite,
        fxClock: ped.id * 0.9,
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

  private setClip(v: PedVisual, clip: CastClipName, loop = true, rate = 1.0): void {
    const resolved: CastClipName = v.actions[clip] ? clip : 'Idle';
    const next = v.actions[resolved];
    if (!next) return;
    if (v.current === resolved) {
      next.setEffectiveTimeScale(rate);
      return;
    }
    const prev = v.current ? v.actions[v.current] : null;
    next.enabled = true;
    next.setLoop(loop ? THREE.LoopRepeat : THREE.LoopOnce, loop ? Infinity : 1);
    next.clampWhenFinished = !loop;
    next.setEffectiveTimeScale(rate);
    next.reset().play();
    if (prev && prev !== next) {
      prev.crossFadeTo(next, 0.12, false);
    }
    v.current = resolved;
  }

  sync(crowd: TownCrowdSim, dt: number, field?: SnowFieldSim): void {
    this.animFrame++;
    for (const ped of crowd.people) {
      const v = this.visuals.get(ped.id);
      if (!v) continue;

      let baseY: number;
      if (field && Math.abs(ped.x) <= TOWN.F && Math.abs(ped.z) <= TOWN.F) {
        baseY = field.sampleHeightBilinear(ped.x, ped.z);
      } else {
        const onSidewalk =
          (Math.abs(ped.x) > TOWN.CURB_OUT && Math.abs(ped.x) < TOWN.STREET_IN) ||
          (Math.abs(ped.z) > TOWN.CURB_OUT && Math.abs(ped.z) < TOWN.STREET_IN) ||
          Math.abs(ped.x) > TOWN.STREET_OUT ||
          Math.abs(ped.z) > TOWN.STREET_OUT;
        baseY = onSidewalk ? TOWN.SIDEWALK_TOP : TOWN.ROAD_TOP;
      }

      if (ped.state === 'pin_fly') {
        v.root.position.set(ped.x, ped.y + 0.12, ped.z);
        v.root.rotation.set(0, ped.fallYaw, 0);
        v.tiltPivot.rotation.set(ped.pinRotX, ped.pinRotY, ped.pinRotZ);
      } else {
        v.root.position.set(ped.x, baseY + ped.tilt * 0.22, ped.z);
        v.root.rotation.set(0, ped.tilt > 0.05 ? ped.fallYaw : ped.yaw, 0);
        v.tiltPivot.rotation.set(ped.tilt * THREE.MathUtils.degToRad(85), 0, 0);
      }

      // Floating caroler singing notes
      if (v.noteSprites) {
        const singing = ped.state === 'sing';
        if (singing) v.fxClock += dt;
        for (let i = 0; i < v.noteSprites.length; i++) {
          const sp = v.noteSprites[i];
          sp.visible = singing;
          if (singing) {
            const phase = (v.fxClock * 0.75 + i * 0.5) % 1;
            sp.position.set(
              Math.sin(v.fxClock * 2.2 + i * 2.1) * 0.28,
              2.55 + phase * 0.85,
              Math.cos(v.fxClock * 1.8 + i) * 0.16
            );
            (sp.material as THREE.SpriteMaterial).opacity = Math.sin(phase * Math.PI);
          }
        }
      }

      // Cop warning / chase indicator
      if (v.warnSprite) {
        const showWarn = ped.state === 'cop_warn' || ped.state === 'cop_chase';
        v.warnSprite.visible = showWarn;
        if (showWarn) {
          v.fxClock += dt;
          const spMat = v.warnSprite.material as THREE.SpriteMaterial;
          const wantMap = ped.state === 'cop_chase' ? this.chaseTex : this.warnTex;
          if (spMat.map !== wantMap) {
            spMat.map = wantMap;
            spMat.needsUpdate = true;
          }
          v.warnSprite.position.y = 2.72 + Math.abs(Math.sin(v.fxClock * 7.5)) * 0.2;
        }
      }

      if (ped.state === 'pin_fly' || ped.state === 'fall' || ped.state === 'lie' || ped.state === 'getup') {
        this.setClip(v, 'Flail', ped.state === 'pin_fly', 1.15);
      } else if (ped.state === 'cop_warn') {
        this.setClip(v, 'Warn', true, 1.0);
      } else if (ped.state === 'cop_haul') {
        this.setClip(v, 'Carry', true, 1.15);
      } else if (ped.state === 'cop_chase') {
        this.setClip(v, 'Run', true, 1.35);
      } else if (ped.state === 'sing') {
        this.setClip(v, 'Sing', true, 1.0);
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
      if (!this.staggerAnim || (v.pedId + this.animFrame) % 2 === 0 || ped.state === 'cop_chase' || ped.state === 'cop_haul') {
        v.mixer.update(v.accumDt);
        v.accumDt = 0;
      }
    }
  }
}
