import * as THREE from 'three';
import { EffectComposer } from 'three/examples/jsm/postprocessing/EffectComposer.js';
import { RenderPass } from 'three/examples/jsm/postprocessing/RenderPass.js';
import { UnrealBloomPass } from 'three/examples/jsm/postprocessing/UnrealBloomPass.js';
import { OutputPass } from 'three/examples/jsm/postprocessing/OutputPass.js';
import { TOWN } from '../sim/coords';
import { TownMaterialBank } from './townMaterials';

export interface TodKey {
  sunElevDeg: number;
  sunAzimDeg: number; // 0 = East (screen-right -X), 90 = South (-Z), 180 = West (screen-left +X)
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

const KEYS: TodKey[] = [
  // 0: Day — sun in the East (screen-right), centered slightly South on the field
  {
    sunElevDeg: 42,
    sunAzimDeg: 28,
    sunColor: new THREE.Color(1.0, 0.88, 0.76),
    sunIntensity: 2.4,
    skyColor: new THREE.Color(0.7, 0.81, 1.0),
    groundColor: new THREE.Color(0.45, 0.54, 0.72),
    skyIntensity: 0.95,
    envIntensity: 0.2,
    fogDensity: 0.0042,
    fogColor: new THREE.Color(0.66, 0.77, 0.95),
    exposure: 0.76,
    bloomStrength: 0.14,
    lampIntensity: 0,
    spillIntensity: 0,
    windowGlow: 0.2,
  },
  // 1: Evening — setting sun in the West (screen-left), centered slightly South on the field
  {
    sunElevDeg: 20,
    sunAzimDeg: 156,
    sunColor: new THREE.Color(1.0, 0.56, 0.36),
    sunIntensity: 2.15,
    skyColor: new THREE.Color(0.58, 0.54, 0.92),
    groundColor: new THREE.Color(0.35, 0.29, 0.52),
    skyIntensity: 0.68,
    envIntensity: 0.12,
    fogDensity: 0.0052,
    fogColor: new THREE.Color(0.78, 0.54, 0.52),
    exposure: 0.95,
    bloomStrength: 0.28,
    lampIntensity: 24,
    spillIntensity: 10,
    windowGlow: 1.4,
  },
  // 2: Night — high cool moon from South-West
  {
    sunElevDeg: 52,
    sunAzimDeg: 125,
    sunColor: new THREE.Color(0.45, 0.62, 1.0),
    sunIntensity: 0.42,
    skyColor: new THREE.Color(0.18, 0.28, 0.58),
    groundColor: new THREE.Color(0.08, 0.12, 0.25),
    skyIntensity: 0.35,
    envIntensity: 0.04,
    fogDensity: 0.0065,
    fogColor: new THREE.Color(0.05, 0.08, 0.18),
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

  private readonly renderer: THREE.WebGLRenderer;
  private readonly scene: THREE.Scene;
  private readonly camera: THREE.Camera;
  private readonly bank: TownMaterialBank;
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

    this.sun = new THREE.DirectionalLight(0xffc491, 2.8);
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

    this.hemi = new THREE.HemisphereLight(0xb2cdff, 0x738ab8, 1.05);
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

    const size = new THREE.Vector2();
    renderer.getSize(size);
    const hasFloatRT =
      renderer.capabilities.isWebGL2 &&
      (renderer.extensions.has('EXT_color_buffer_float') || renderer.extensions.has('EXT_color_buffer_half_float'));
    this.useComposer = enablePost && hasFloatRT;

    this.composer = new EffectComposer(renderer);
    this.composer.addPass(new RenderPass(scene, camera));
    this.bloomPass = new UnrealBloomPass(size, 0.14, 0.45, 0.94);
    this.composer.addPass(this.bloomPass);
    this.composer.addPass(new OutputPass());

    this.setClock(0);
  }

  render(): void {
    if (this.useComposer) {
      this.composer.render();
    } else {
      this.renderer.render(this.scene, this.camera);
    }
  }

  getClock(): number {
    return this.clock;
  }

  setClock(t: number): void {
    const clamped = Math.max(0, Math.min(KEYS.length - 1, t));
    this.clock = clamped;
    const i0 = Math.min(Math.floor(clamped), KEYS.length - 2);
    const i1 = i0 + 1;
    const frac = clamped - i0;
    const u = frac * frac * (3 - 2 * frac);
    const a = KEYS[i0];
    const b = KEYS[i1];

    const elev = THREE.MathUtils.degToRad(THREE.MathUtils.lerp(a.sunElevDeg, b.sunElevDeg, u));
    const azim = THREE.MathUtils.degToRad(THREE.MathUtils.lerp(a.sunAzimDeg, b.sunAzimDeg, u));
    // Sky position in Y-up: azim 0 = East (-X, screen-right), 90 = South (-Z), 180 = West (+X, screen-left)
    const dist = 60;
    const cosE = Math.cos(elev);
    const sx = -Math.cos(azim) * cosE * dist;
    const sy = Math.sin(elev) * dist;
    const sz = -Math.sin(azim) * cosE * dist;
    this.sun.position.set(sx, sy, sz);
    this.sun.color.copy(a.sunColor).lerp(b.sunColor, u);
    this.sun.intensity = THREE.MathUtils.lerp(a.sunIntensity, b.sunIntensity, u);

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
    for (const l of this.spillLamps) {
      l.intensity = spillI;
      l.visible = spillI > 0.05;
    }

    this.bank.windowGlowUniform.value = THREE.MathUtils.lerp(a.windowGlow, b.windowGlow, u);
  }

  resize(width: number, height: number): void {
    this.composer.setSize(width, height);
    this.bloomPass.setSize(width, height);
  }
}
