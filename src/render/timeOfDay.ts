import * as THREE from 'three';
import { EffectComposer } from 'three/examples/jsm/postprocessing/EffectComposer.js';
import { RenderPass } from 'three/examples/jsm/postprocessing/RenderPass.js';
import { UnrealBloomPass } from 'three/examples/jsm/postprocessing/UnrealBloomPass.js';
import { OutputPass } from 'three/examples/jsm/postprocessing/OutputPass.js';
import { TOWN } from '../sim/coords';
import { TownMaterialBank } from './townMaterials';

export type GraphicsQuality = 'high' | 'medium' | 'low';

export interface TodKey {
  sunElevDeg: number;
  sunAzimDeg: number; // 0 = East (screen-right -X), 90 = South (-Z), 180 = West (screen-left +X)
  sunTargetX: number;
  sunTargetZ: number;
  sunColor: THREE.Color;
  sunIntensity: number;
  skyColor: THREE.Color;
  groundColor: THREE.Color;
  skyIntensity: number;
  envIntensity: number;
  fogDensity: number;
  fogColor: THREE.Color;
  exposure: number;
  bloomStrength: number;
  lampIntensity: number;
  spillIntensity: number;
  windowGlow: number;
}

function cloneKey(k: TodKey): TodKey {
  return {
    ...k,
    sunColor: k.sunColor.clone(),
    skyColor: k.skyColor.clone(),
    groundColor: k.groundColor.clone(),
    fogColor: k.fogColor.clone(),
  };
}

export const DEFAULT_KEYS: TodKey[] = [
  // 0: Day — sun in the East (screen-right), centered slightly South on the field
  {
    sunElevDeg: 55,
    sunAzimDeg: 12,
    sunTargetX: 0,
    sunTargetZ: 0,
    sunColor: new THREE.Color('#f0ecd1'),
    sunIntensity: 4.55,
    skyColor: new THREE.Color('#dae8ff'),
    groundColor: new THREE.Color('#b3c2dd'),
    skyIntensity: 1.65,
    envIntensity: 0.2,
    fogDensity: 0.0042,
    fogColor: new THREE.Color('#d4e3f9'),
    exposure: 0.6,
    bloomStrength: 0.14,
    lampIntensity: 0,
    spillIntensity: 0,
    windowGlow: 0.2,
  },
  // 1: Evening — setting sun in the West (screen-left), centered slightly South on the field
  {
    sunElevDeg: 41,
    sunAzimDeg: 156,
    sunTargetX: 0,
    sunTargetZ: 0,
    sunColor: new THREE.Color('#ffc5a2'),
    sunIntensity: 1.4,
    skyColor: new THREE.Color('#c8c2f6'),
    groundColor: new THREE.Color('#a093bf'),
    skyIntensity: 0.68,
    envIntensity: 0.12,
    fogDensity: 0.0052,
    fogColor: new THREE.Color('#e5c2bf'),
    exposure: 0.94,
    bloomStrength: 0.28,
    lampIntensity: 24,
    spillIntensity: 10,
    windowGlow: 1.4,
  },
  // 2: Night — high cool moon from South-West
  {
    sunElevDeg: 52,
    sunAzimDeg: 125,
    sunTargetX: 0,
    sunTargetZ: 0,
    sunColor: new THREE.Color('#b3ceff'),
    sunIntensity: 0.42,
    skyColor: new THREE.Color('#7690c8'),
    groundColor: new THREE.Color('#506189'),
    skyIntensity: 0.35,
    envIntensity: 0.04,
    fogDensity: 0.0065,
    fogColor: new THREE.Color('#3f5076'),
    exposure: 0.88,
    bloomStrength: 0.38,
    lampIntensity: 36,
    spillIntensity: 14,
    windowGlow: 2.1,
  },
];

export class TimeOfDayRig {
  readonly sun: THREE.DirectionalLight;
  readonly hemi: THREE.HemisphereLight;
  readonly fog: THREE.FogExp2;
  readonly cornerLamps: THREE.PointLight[] = [];
  readonly spillLamps: THREE.PointLight[] = [];
  readonly composer: EffectComposer;
  readonly bloomPass: UnrealBloomPass;

  private readonly keys: TodKey[] = DEFAULT_KEYS.map(cloneKey);
  private readonly renderer: THREE.WebGLRenderer;
  private readonly scene: THREE.Scene;
  private readonly camera: THREE.Camera;
  private readonly bank: TownMaterialBank;
  private readonly sunGizmo: THREE.Group;
  private readonly sunOrbMat: THREE.MeshBasicMaterial;
  private readonly sunOrb: THREE.Mesh;
  private readonly sunRayLine: THREE.Line;
  private readonly sunTargetRing: THREE.Mesh;
  private readonly postSupported: boolean;
  private quality: GraphicsQuality = 'high';
  private useComposer = false;
  private clock = 0;

  constructor(
    renderer: THREE.WebGLRenderer,
    scene: THREE.Scene,
    camera: THREE.Camera,
    bank: TownMaterialBank,
    enablePost = false
  ) {
    this.renderer = renderer;
    this.scene = scene;
    this.camera = camera;
    this.bank = bank;

    this.sun = new THREE.DirectionalLight(0xffc491, 2.4);
    this.sun.castShadow = true;
    this.sun.shadow.mapSize.set(2048, 2048);
    this.sun.shadow.camera.left = -28;
    this.sun.shadow.camera.right = 28;
    this.sun.shadow.camera.top = 28;
    this.sun.shadow.camera.bottom = -28;
    this.sun.shadow.camera.near = 1;
    this.sun.shadow.camera.far = 140;
    this.sun.shadow.bias = -0.0005;
    this.sun.shadow.normalBias = 0.025;
    scene.add(this.sun);
    scene.add(this.sun.target);

    this.hemi = new THREE.HemisphereLight(0xb2cdff, 0x738ab8, 0.95);
    scene.add(this.hemi);

    this.fog = new THREE.FogExp2(0xa8c4f2, 0.0042);
    scene.fog = this.fog;
    scene.background = this.fog.color;

    // 4 Corner street lamps
    const c = TOWN.F0 + 1.85;
    for (const sx of [-1, 1]) {
      for (const sz of [-1, 1]) {
        const pl = new THREE.PointLight(0xffb269, 0, 14, 1.5);
        pl.position.set(sx * c, 3.6, sz * c);
        pl.castShadow = false;
        scene.add(pl);
        this.cornerLamps.push(pl);
      }
    }

    // 16 Shop-window spill lights around the square
    const out = TOWN.FRONT - 1.1;
    for (const [nx, nz] of [
      [0, 1],
      [0, -1],
      [1, 0],
      [-1, 0],
    ]) {
      for (const a of [-9, -3, 3, 9]) {
        const pl = new THREE.PointLight(0xffbe78, 0, 8.5, 1.7);
        pl.position.set(nx === 0 ? a : out * nx, 2.3, nx === 0 ? out * nz : a);
        pl.castShadow = false;
        scene.add(pl);
        this.spillLamps.push(pl);
      }
    }

    // Visual sun helper gizmo (off by default, toggleable in Sun & Environment panel)
    this.sunGizmo = new THREE.Group();
    this.sunGizmo.visible = false;
    this.sunOrbMat = new THREE.MeshBasicMaterial({ color: 0xffe4a8 });
    this.sunOrb = new THREE.Mesh(new THREE.SphereGeometry(0.95, 16, 12), this.sunOrbMat);
    const rayGeom = new THREE.BufferGeometry().setFromPoints([
      new THREE.Vector3(0, 0, 0),
      new THREE.Vector3(0, 10, 0),
    ]);
    this.sunRayLine = new THREE.Line(
      rayGeom,
      new THREE.LineBasicMaterial({ color: 0xffd27a, transparent: true, opacity: 0.75 })
    );
    const ringGeom = new THREE.RingGeometry(0.65, 0.85, 24);
    ringGeom.rotateX(-Math.PI * 0.5);
    this.sunTargetRing = new THREE.Mesh(
      ringGeom,
      new THREE.MeshBasicMaterial({ color: 0xffd27a, side: THREE.DoubleSide })
    );
    this.sunGizmo.add(this.sunOrb, this.sunRayLine, this.sunTargetRing);
    scene.add(this.sunGizmo);

    const size = new THREE.Vector2();
    renderer.getSize(size);
    const hasFloatRT =
      renderer.capabilities.isWebGL2 &&
      (renderer.extensions.has('EXT_color_buffer_float') || renderer.extensions.has('EXT_color_buffer_half_float'));
    this.postSupported = enablePost && hasFloatRT;
    this.useComposer = this.postSupported;

    this.composer = new EffectComposer(renderer);
    this.composer.addPass(new RenderPass(scene, camera));
    this.bloomPass = new UnrealBloomPass(size, 0.14, 0.45, 0.94);
    this.composer.addPass(this.bloomPass);
    this.composer.addPass(new OutputPass());

    this.setClock(0);
  }

  getQuality(): GraphicsQuality {
    return this.quality;
  }

  setQuality(q: GraphicsQuality): void {
    this.quality = q;
    const targetDpr =
      q === 'high' ? Math.min(window.devicePixelRatio, 2) : q === 'medium' ? Math.min(window.devicePixelRatio, 1.5) : 1;
    this.renderer.setPixelRatio(targetDpr);

    const shadowSize = q === 'high' ? 2048 : q === 'medium' ? 1024 : 512;
    if (this.sun.shadow.mapSize.x !== shadowSize) {
      this.sun.shadow.mapSize.set(shadowSize, shadowSize);
      if (this.sun.shadow.map) {
        this.sun.shadow.map.dispose();
        this.sun.shadow.map = null;
      }
      this.sun.shadow.needsUpdate = true;
    }

    this.useComposer = q !== 'low' && this.postSupported;
    const size = new THREE.Vector2();
    this.renderer.getSize(size);
    this.composer.setPixelRatio(targetDpr);
    this.resize(size.x, size.y);
    this.setClock(this.clock);
  }

  render(): void {
    if (this.useComposer) {
      this.composer.render();
    } else {
      this.renderer.render(this.scene, this.camera);
    }
  }

  setShowSunGizmo(show: boolean): void {
    this.sunGizmo.visible = show;
  }

  getShowSunGizmo(): boolean {
    return this.sunGizmo.visible;
  }

  getClock(): number {
    return this.clock;
  }

  getActiveKeyIndex(): number {
    return Math.min(this.keys.length - 1, Math.max(0, Math.round(this.clock)));
  }

  getKey(index: number): TodKey {
    return this.keys[Math.min(this.keys.length - 1, Math.max(0, index))];
  }

  applyKeyPatch(index: number, patch: Partial<TodKey>): void {
    const key = this.getKey(index);
    Object.assign(key, patch);
    this.setClock(this.clock);
  }

  resetKey(index: number): void {
    const idx = Math.min(this.keys.length - 1, Math.max(0, index));
    this.keys[idx] = cloneKey(DEFAULT_KEYS[idx]);
    this.setClock(this.clock);
  }

  exportKeysJson(): string {
    const names = ['day', 'evening', 'night'];
    const out: Record<string, unknown> = {};
    this.keys.forEach((k, i) => {
      out[names[i]] = {
        sunElevDeg: +k.sunElevDeg.toFixed(1),
        sunAzimDeg: +k.sunAzimDeg.toFixed(1),
        sunTargetX: +k.sunTargetX.toFixed(2),
        sunTargetZ: +k.sunTargetZ.toFixed(2),
        sunColor: `#${k.sunColor.getHexString()}`,
        sunIntensity: +k.sunIntensity.toFixed(2),
        skyColor: `#${k.skyColor.getHexString()}`,
        groundColor: `#${k.groundColor.getHexString()}`,
        skyIntensity: +k.skyIntensity.toFixed(2),
        envIntensity: +k.envIntensity.toFixed(2),
        fogColor: `#${k.fogColor.getHexString()}`,
        fogDensity: +k.fogDensity.toFixed(4),
        exposure: +k.exposure.toFixed(2),
        lampIntensity: +k.lampIntensity.toFixed(1),
        spillIntensity: +k.spillIntensity.toFixed(1),
        windowGlow: +k.windowGlow.toFixed(2),
      };
    });
    return JSON.stringify(out, null, 2);
  }

  setClock(t: number): void {
    const clamped = Math.max(0, Math.min(this.keys.length - 1, t));
    this.clock = clamped;
    const i0 = Math.min(Math.floor(clamped), this.keys.length - 2);
    const i1 = i0 + 1;
    const frac = clamped - i0;
    const u = frac * frac * (3 - 2 * frac);
    const a = this.keys[i0];
    const b = this.keys[i1];

    const elev = THREE.MathUtils.degToRad(THREE.MathUtils.lerp(a.sunElevDeg, b.sunElevDeg, u));
    const azim = THREE.MathUtils.degToRad(THREE.MathUtils.lerp(a.sunAzimDeg, b.sunAzimDeg, u));
    const tx = THREE.MathUtils.lerp(a.sunTargetX, b.sunTargetX, u);
    const tz = THREE.MathUtils.lerp(a.sunTargetZ, b.sunTargetZ, u);

    // Sky direction in Y-up: azim 0 = East (-X, screen-right), 90 = South (-Z), 180 = West (+X, screen-left)
    const dist = 60;
    const cosE = Math.cos(elev);
    const dx = -Math.cos(azim) * cosE;
    const dy = Math.sin(elev);
    const dz = -Math.sin(azim) * cosE;

    this.sun.target.position.set(tx, 0, tz);
    this.sun.target.updateMatrixWorld();
    this.sun.position.set(tx + dx * dist, dy * dist, tz + dz * dist);
    this.sun.color.copy(a.sunColor).lerp(b.sunColor, u);
    this.sun.intensity = THREE.MathUtils.lerp(a.sunIntensity, b.sunIntensity, u);

    // Update 3D sun helper gizmo at comfortable viewport scale (22 m radius)
    const gizmoDist = 22;
    const gx = tx + dx * gizmoDist;
    const gy = dy * gizmoDist;
    const gz = tz + dz * gizmoDist;
    this.sunOrb.position.set(gx, gy, gz);
    this.sunOrbMat.color.copy(this.sun.color);
    this.sunTargetRing.position.set(tx, 0.08, tz);
    const linePos = this.sunRayLine.geometry.getAttribute('position') as THREE.BufferAttribute;
    linePos.setXYZ(0, tx, 0.08, tz);
    linePos.setXYZ(1, gx, gy, gz);
    linePos.needsUpdate = true;

    this.hemi.color.copy(a.skyColor).lerp(b.skyColor, u);
    this.hemi.groundColor.copy(a.groundColor).lerp(b.groundColor, u);
    this.hemi.intensity = THREE.MathUtils.lerp(a.skyIntensity, b.skyIntensity, u);
    this.scene.environmentIntensity = THREE.MathUtils.lerp(a.envIntensity, b.envIntensity, u);

    this.fog.color.copy(a.fogColor).lerp(b.fogColor, u);
    this.fog.density = THREE.MathUtils.lerp(a.fogDensity, b.fogDensity, u);

    this.renderer.toneMappingExposure = THREE.MathUtils.lerp(a.exposure, b.exposure, u);
    this.bloomPass.strength = THREE.MathUtils.lerp(a.bloomStrength, b.bloomStrength, u);

    const lampI = THREE.MathUtils.lerp(a.lampIntensity, b.lampIntensity, u);
    const spillI = THREE.MathUtils.lerp(a.spillIntensity, b.spillIntensity, u);
    for (const l of this.cornerLamps) {
      l.intensity = lampI;
      l.visible = lampI > 0.05;
    }
    for (let i = 0; i < this.spillLamps.length; i++) {
      const l = this.spillLamps[i];
      const activeByQuality = this.quality === 'high' || (this.quality === 'medium' && i % 2 === 0);
      l.intensity = activeByQuality ? spillI : 0;
      l.visible = activeByQuality && spillI > 0.05;
    }

    this.bank.windowGlowUniform.value = THREE.MathUtils.lerp(a.windowGlow, b.windowGlow, u);
  }

  resize(width: number, height: number): void {
    this.composer.setSize(width, height);
    this.bloomPass.setSize(width, height);
  }
}
