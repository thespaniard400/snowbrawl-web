import * as THREE from 'three';
import { EffectComposer } from 'three/examples/jsm/postprocessing/EffectComposer.js';
import { RenderPass } from 'three/examples/jsm/postprocessing/RenderPass.js';
import { UnrealBloomPass } from 'three/examples/jsm/postprocessing/UnrealBloomPass.js';
import { OutputPass } from 'three/examples/jsm/postprocessing/OutputPass.js';
import { TOWN } from '../sim/coords';
import { TownMaterialBank } from './townMaterials';

export type GraphicsQuality = 'high' | 'medium' | 'low';

export const TOD_PERIOD = 3.0;
export const MENU_TOD_CYCLE_RATE = 0.025; // Full Day->Evening->Night->Dawn cycle in 120s
export const ROUND_TOD_DURATION = 120;

export function wrapTodClock(t: number): number {
  if (!Number.isFinite(t)) return 0;
  return ((t % TOD_PERIOD) + TOD_PERIOD) % TOD_PERIOD;
}

export function advanceMenuTod(currentTod: number, dt: number, rate = MENU_TOD_CYCLE_RATE): number {
  const safeDt = Number.isFinite(dt) && dt > 0 ? dt : 0;
  const safeRate = Number.isFinite(rate) ? rate : MENU_TOD_CYCLE_RATE;
  return wrapTodClock(wrapTodClock(currentTod) + safeDt * safeRate);
}

/**
 * Computes the continuous Time-of-Day target across Best-of-3 rounds in Story or Versus:
 * - Round 1: 0.0 (Day) -> 1.0 (Evening)
 * - Round 2: 1.0 (Evening) -> 2.0 (Night)
 * - Round 3: 2.0 (Night) -> 3.0/0.0 (Dawn -> Day)
 * During 'round_over' / 'match_over', smoothly settles at tStart + 1.0 by the time the next round starts.
 */
export function computeRoundTod(
  round: number,
  roundElapsed: number,
  phase: 'playing' | 'round_over' | 'match_over' = 'playing',
  roundDuration = ROUND_TOD_DURATION,
  phaseElapsed = 0,
  roundOverDuration = 4.5,
  roundEndTod?: number
): number {
  const r = Math.max(1, Math.floor(Number.isFinite(round) ? round : 1));
  const tStart = (r - 1) % TOD_PERIOD;
  const dur = Math.max(1, Number.isFinite(roundDuration) ? roundDuration : ROUND_TOD_DURATION);
  const el = Math.max(0, Number.isFinite(roundElapsed) ? roundElapsed : 0);
  const playProgress = Math.min(1, el / dur);
  const playTod = tStart + playProgress;

  if (phase === 'playing') {
    return wrapTodClock(playTod);
  }

  const endTod =
    typeof roundEndTod === 'number' && Number.isFinite(roundEndTod)
      ? Math.max(tStart, Math.min(tStart + 1, roundEndTod))
      : playTod;
  const settleSec = Math.max(0.5, (Number.isFinite(roundOverDuration) ? roundOverDuration : 4.5) * 0.8);
  const p = Math.min(1, Math.max(0, Number.isFinite(phaseElapsed) ? phaseElapsed : 0) / settleSec);
  const u = p * p * (3 - 2 * p);
  return wrapTodClock(endTod + (tStart + 1 - endTod) * u);
}

export function stepTodSmooth(currentTod: number, targetTod: number, dt: number, speed: number): number {
  const cur = wrapTodClock(currentTod);
  const target = wrapTodClock(targetTod);
  const forwardDelta = wrapTodClock(target - cur);
  if (forwardDelta > TOD_PERIOD - 0.05) return cur;
  if (forwardDelta <= 0.001) return target;
  const safeDt = Number.isFinite(dt) && dt > 0 ? dt : 0;
  const safeSpeed = Number.isFinite(speed) && speed > 0 ? speed : 0;
  const step = safeDt * safeSpeed;
  return step >= forwardDelta ? target : wrapTodClock(cur + step);
}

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

const DAWN_MOON_COLOR = new THREE.Color('#8ea4d6');
const DAWN_SUN_COLOR = new THREE.Color('#ffca96');
const DAWN_FOG_GLOW = new THREE.Color('#ffb58a');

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
      q === 'high' ? Math.min(window.devicePixelRatio, 2) : q === 'medium' ? Math.min(window.devicePixelRatio, 1.5) : Math.min(window.devicePixelRatio, 1.35);
    this.renderer.setPixelRatio(targetDpr);

    // Toggle light visibility ONLY on quality change (never per TOD frame) so shader lights drop from 20 to 4 on Medium
    for (const l of this.cornerLamps) {
      l.visible = q !== 'low';
    }
    for (const l of this.spillLamps) {
      l.visible = q === 'high';
    }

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
    if (show) {
      this.setClock(this.clock);
    }
  }

  getShowSunGizmo(): boolean {
    return this.sunGizmo.visible;
  }

  getClock(): number {
    return this.clock;
  }

  getTime(): number {
    return this.clock;
  }

  setTime(t: number): void {
    this.setClock(t);
  }

  getActiveKeyIndex(): number {
    return ((Math.round(this.clock) % this.keys.length) + this.keys.length) % this.keys.length;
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
    const wrapped = wrapTodClock(t);
    this.clock = wrapped;

    const isDawn = wrapped >= 2;
    const i0 = isDawn ? 2 : Math.min(Math.floor(wrapped), 1);
    const i1 = isDawn ? 0 : i0 + 1;
    const frac = THREE.MathUtils.clamp(wrapped - i0, 0, 1);
    const u = frac * frac * (3 - 2 * frac);
    const a = this.keys[i0];
    const b = this.keys[i1];

    const tx = THREE.MathUtils.lerp(a.sunTargetX, b.sunTargetX, u);
    const tz = THREE.MathUtils.lerp(a.sunTargetZ, b.sunTargetZ, u);

    let elevDeg: number;
    let azimDeg: number;
    let sunIntensity: number;

    if (!isDawn) {
      elevDeg = THREE.MathUtils.lerp(a.sunElevDeg, b.sunElevDeg, u);
      azimDeg = THREE.MathUtils.lerp(a.sunAzimDeg, b.sunAzimDeg, u);
      this.sun.color.copy(a.sunColor).lerp(b.sunColor, u);
      sunIntensity = THREE.MathUtils.lerp(a.sunIntensity, b.sunIntensity, u);
    } else if (u < 0.35) {
      // Moon sets smoothly to 0 intensity in the West before the sun rises in the East (prevents shadow/color pop)
      const m = u / 0.35;
      const ms = m * m * (3 - 2 * m);
      elevDeg = THREE.MathUtils.lerp(a.sunElevDeg, 2, ms);
      azimDeg = THREE.MathUtils.lerp(a.sunAzimDeg, 174, ms);
      this.sun.color.copy(a.sunColor).lerp(DAWN_MOON_COLOR, ms);
      sunIntensity = THREE.MathUtils.lerp(a.sunIntensity, 0, ms);
    } else {
      // Sun rises cleanly from 0 intensity in the East (azim ~4 deg -> b.sunAzimDeg) with warm dawn peach light
      const r = (u - 0.35) / 0.65;
      const rs = r * r * (3 - 2 * r);
      elevDeg = THREE.MathUtils.lerp(2, b.sunElevDeg, rs);
      azimDeg = THREE.MathUtils.lerp(4, b.sunAzimDeg, rs);
      this.sun.color.copy(DAWN_SUN_COLOR).lerp(b.sunColor, rs);
      sunIntensity = THREE.MathUtils.lerp(0, b.sunIntensity, rs);
    }

    const elev = THREE.MathUtils.degToRad(THREE.MathUtils.clamp(elevDeg, 1, 89));
    const azim = THREE.MathUtils.degToRad(azimDeg);

    // Sky direction in Y-up: azim 0 = East (-X, screen-right), 90 = South (-Z), 180 = West (+X, screen-left)
    const dist = 60;
    const cosE = Math.cos(elev);
    const dx = -Math.cos(azim) * cosE;
    const dy = Math.sin(elev);
    const dz = -Math.sin(azim) * cosE;

    this.sun.target.position.set(tx, 0, tz);
    this.sun.target.updateMatrixWorld();
    this.sun.position.set(tx + dx * dist, dy * dist, tz + dz * dist);
    this.sun.intensity = Math.max(0, Number.isFinite(sunIntensity) ? sunIntensity : 0);

    // Update 3D sun helper gizmo only when visible
    if (this.sunGizmo.visible) {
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
    }

    this.hemi.color.copy(a.skyColor).lerp(b.skyColor, u);
    this.hemi.groundColor.copy(a.groundColor).lerp(b.groundColor, u);
    this.hemi.intensity = Math.max(0, THREE.MathUtils.lerp(a.skyIntensity, b.skyIntensity, u));
    this.scene.environmentIntensity = Math.max(0, THREE.MathUtils.lerp(a.envIntensity, b.envIntensity, u));

    this.fog.color.copy(a.fogColor).lerp(b.fogColor, u);
    if (isDawn) {
      const dawnGlow = Math.sin(u * Math.PI);
      this.fog.color.lerp(DAWN_FOG_GLOW, dawnGlow * 0.28);
      this.hemi.color.lerp(DAWN_FOG_GLOW, dawnGlow * 0.14);
    }
    this.fog.density = Math.max(0, THREE.MathUtils.lerp(a.fogDensity, b.fogDensity, u));

    const exposure = THREE.MathUtils.lerp(a.exposure, b.exposure, u);
    this.renderer.toneMappingExposure = THREE.MathUtils.clamp(Number.isFinite(exposure) ? exposure : 0.6, 0.1, 3.0);
    this.bloomPass.strength = Math.max(0, THREE.MathUtils.lerp(a.bloomStrength, b.bloomStrength, u));

    let uLamp = u;
    if (isDawn) {
      const tl = THREE.MathUtils.clamp((u - 0.22) / 0.56, 0, 1);
      uLamp = tl * tl * (3 - 2 * tl);
    }
    const lampI = Math.max(0, THREE.MathUtils.lerp(a.lampIntensity, b.lampIntensity, uLamp));
    const spillI = Math.max(0, THREE.MathUtils.lerp(a.spillIntensity, b.spillIntensity, uLamp));
    // Light .visible is controlled only by setQuality() so Three.js never recompiles shaders on TOD changes
    for (const l of this.cornerLamps) {
      l.intensity = this.quality === 'medium' ? lampI * 1.15 : lampI;
    }
    for (let i = 0; i < this.spillLamps.length; i++) {
      const l = this.spillLamps[i];
      l.intensity = this.quality === 'high' ? spillI : 0;
    }

    const winGlow = Math.max(0, THREE.MathUtils.lerp(a.windowGlow, b.windowGlow, uLamp));
    this.bank.windowGlowUniform.value = winGlow;
    for (const m of this.bank.uvBuildingMaterials) {
      m.emissiveIntensity = (m.name.includes('festive_bulbs') ? 0.55 : 0.0) + winGlow * 1.4;
    }
  }

  resize(width: number, height: number): void {
    this.composer.setSize(width, height);
    this.bloomPass.setSize(width, height);
  }
}
