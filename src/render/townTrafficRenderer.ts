import * as THREE from 'three';
import { TOWN } from '../sim/coords';
import { SignalAspect, TownTrafficSim } from '../sim/townTraffic';
import { getGltfLoader } from './gltfLoader';
import { GraphicsQuality } from './timeOfDay';

interface VehicleSpec {
  name: string;
  m_per_glb_unit: number;
  size_m: [number, number, number];
  head_m: [number, number, number];
  tail_m: [number, number, number];
}

interface CarVisual {
  carId: number;
  instMesh: THREE.InstancedMesh;
  lightAttr: THREE.InstancedBufferAttribute;
  meshMatrix: THREE.Matrix4;
  yOffset: number;
  frontZ: number;
}

interface CarInstEntry {
  instMesh: THREE.InstancedMesh;
  lightAttr: THREE.InstancedBufferAttribute;
}

interface VehicleTemplate {
  geometry: THREE.BufferGeometry;
  material: THREE.Material | THREE.Material[];
  maskTexture: THREE.Texture;
  meshMatrix: THREE.Matrix4;
  yBaseOffset: number;
  frontZ: number;
}

interface SignalPoleVisual {
  ewLampMat: THREE.MeshBasicMaterial;
  nsLampMat: THREE.MeshBasicMaterial;
}

interface LightUniforms {
  uHeadlightGlow: { value: number };
  uTaillightIdle: { value: number };
  uSirenGlow: { value: number };
  uTime: { value: number };
}

const SIGNAL_COLORS: Record<SignalAspect, number> = {
  green: 0x22c55e,
  yellow: 0xfacc15,
  red: 0xef4444,
};

function smoothstepJS(edge0: number, edge1: number, x: number): number {
  const denom = edge1 - edge0;
  if (Math.abs(denom) < 1e-6) return x < edge0 ? 0 : 1;
  const t = Math.max(0, Math.min(1, (x - edge0) / denom));
  return t * t * (3 - 2 * t);
}

const HEADLIGHT_TINTS = [0xffdfa6, 0xffefc8, 0xfff6e0, 0xe8f2ff] as const;

/**
 * Generates an organic dual-lamp rounded headlight pool texture for ground projection ahead of each car.
 */
function createHeadlightBeamTexture(): THREE.CanvasTexture {
  const w = 128;
  const h = 256;
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d');
  if (ctx) {
    const img = ctx.createImageData(w, h);
    const data = img.data;
    for (let y = 0; y < h; y++) {
      // t=0 (y=0, v=1) is tucked right under the front bumper; t=1 (y=h-1, v=0) is the far edge
      const t = y / (h - 1);
      const frontFade = smoothstepJS(0.0, 0.10, t);
      const distFade = Math.pow(1.0 - t, 2.05);
      const lampOff = 0.17 + 0.09 * t;
      const sigmaU = 0.12 + 0.13 * t;
      const invTwoSigmaSq = 1.0 / (2.0 * sigmaU * sigmaU);
      const rxDenom = 0.42 + 0.06 * t;
      const ry = Math.max(0, t - 0.10) / 0.90;

      for (let x = 0; x < w; x++) {
        const u = x / (w - 1);
        const dL = u - (0.5 - lampOff);
        const dR = u - (0.5 + lampOff);
        const gL = Math.exp(-dL * dL * invTwoSigmaSq);
        const gR = Math.exp(-dR * dR * invTwoSigmaSq);
        const lobes = 1.0 - (1.0 - gL * 0.78) * (1.0 - gR * 0.78);
        const rx = (u - 0.5) / rxDenom;
        const radialFade = smoothstepJS(1.0, 0.32, Math.hypot(rx, ry));
        const intensity = Math.min(1.0, lobes * frontFade * distFade * radialFade * 1.25);

        const idx = (y * w + x) * 4;
        data[idx] = 255;
        data[idx + 1] = 248;
        data[idx + 2] = 224;
        data[idx + 3] = Math.round(intensity * 255);
      }
    }
    ctx.putImageData(img, 0, 0);
  }
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.wrapS = THREE.ClampToEdgeWrapping;
  tex.wrapT = THREE.ClampToEdgeWrapping;
  tex.needsUpdate = true;
  return tex;
}

/**
 * Builds a single merged BufferGeometry containing:
 * 1. Wide close-range ground light pool (3.3m at bumper z=-0.35 to 4.7m at z=+4.85)
 * 2. Soft low-beam nose wash sheet (z=-0.05 y=0.46 to z=+3.10 y=0.04)
 */
function createHeadlightBeamGeometry(singleQuad = false): THREE.BufferGeometry {
  const positions = singleQuad
    ? new Float32Array([
        // Quad 1 only (mobile): ground light pool
        -1.65, 0.0, -0.35,
         1.65, 0.0, -0.35,
        -2.35, 0.0,  4.85,
         2.35, 0.0,  4.85,
      ])
    : new Float32Array([
        // Quad 1: Ground pool (z=-0.35 near bumper v=1, z=4.85 far v=0)
        -1.65, 0.0, -0.35,
         1.65, 0.0, -0.35,
        -2.35, 0.0,  4.85,
         2.35, 0.0,  4.85,
        // Quad 2: Soft angled volumetric beam sheet (z=-0.05 y=0.46 v=1, z=3.10 y=0.04 v=0)
        -1.25, 0.46, -0.05,
         1.25, 0.46, -0.05,
        -1.85, 0.04,  3.10,
         1.85, 0.04,  3.10,
      ]);
  const uvs = singleQuad
    ? new Float32Array([0, 1, 1, 1, 0, 0, 1, 0])
    : new Float32Array([
        0, 1,  1, 1,  0, 0,  1, 0,
        0, 1,  1, 1,  0, 0,  1, 0,
      ]);
  const colors = singleQuad
    ? new Float32Array([1.0, 1.0, 1.0,  1.0, 1.0, 1.0,  1.0, 1.0, 1.0,  1.0, 1.0, 1.0])
    : new Float32Array([
        1.0, 1.0, 1.0,   1.0, 1.0, 1.0,   1.0, 1.0, 1.0,   1.0, 1.0, 1.0,
        0.20, 0.20, 0.20, 0.20, 0.20, 0.20, 0.20, 0.20, 0.20, 0.20, 0.20, 0.20,
      ]);
  const indices = singleQuad ? [0, 2, 1, 1, 2, 3] : [0, 2, 1, 1, 2, 3, 4, 6, 5, 5, 6, 7];
  const geom = new THREE.BufferGeometry();
  geom.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  geom.setAttribute('uv', new THREE.BufferAttribute(uvs, 2));
  geom.setAttribute('color', new THREE.BufferAttribute(colors, 3));
  geom.setIndex(indices);
  return geom;
}

function patchVehicleMaterial(
  srcMat: THREE.Material,
  modelName: string,
  maskTexture: THREE.Texture,
  uniforms: LightUniforms
): THREE.Material {
  if (!(srcMat instanceof THREE.MeshStandardMaterial)) {
    return srcMat;
  }
  const isFiretruck = modelName === 'car_firetruck';
  const mat = srcMat.clone();
  mat.customProgramCacheKey = () => (isFiretruck ? 'car_lights_firetruck_v1' : 'car_lights_std_v1');

  mat.onBeforeCompile = (shader) => {
    shader.uniforms.uLightMask = { value: maskTexture };
    shader.uniforms.uHeadlightGlow = uniforms.uHeadlightGlow;
    shader.uniforms.uTaillightIdle = uniforms.uTaillightIdle;
    shader.uniforms.uSirenGlow = uniforms.uSirenGlow;
    shader.uniforms.uTime = uniforms.uTime;

    shader.vertexShader = shader.vertexShader
      .replace(
        '#include <common>',
        `#include <common>
attribute vec2 aCarLight;
varying vec2 vCarLight;
varying vec2 vCarUv;`
      )
      .replace(
        '#include <begin_vertex>',
        `#include <begin_vertex>
vCarLight = aCarLight;
vCarUv = uv;`
      );

    const sirenBColor = isFiretruck ? 'vec3(3.0, 2.25, 0.95)' : 'vec3(0.18, 0.48, 3.6)';
    shader.fragmentShader = shader.fragmentShader
      .replace(
        '#include <common>',
        `#include <common>
uniform sampler2D uLightMask;
uniform float uHeadlightGlow;
uniform float uTaillightIdle;
uniform float uSirenGlow;
uniform float uTime;
varying vec2 vCarLight;
varying vec2 vCarUv;`
      )
      .replace(
        '#include <emissivemap_fragment>',
        `#include <emissivemap_fragment>
vec4 carMask = texture2D(uLightMask, vCarUv);
float carSiren = step(3.5, vCarLight.x);
float remLight = vCarLight.x - carSiren * 4.0;
float carCrashed = step(1.5, remLight);
float carBrake = clamp(remLight - carCrashed * 2.0, 0.0, 1.0);
float carFlicker = mix(1.0, 0.22 + 0.18 * sin(uTime * 23.0 + vCarLight.y * 19.0), carCrashed);

float mHead = carMask.r;
float mTail = carMask.g;
float mSirenA = carMask.b;
// Alpha encodes secondary emergency pod as (255 - 200*sirenB)/255 so alpha is never 0
float mSirenB = clamp((1.0 - carMask.a) * (255.0 / 200.0), 0.0, 1.0);

vec3 headEmit = vec3(1.0, 0.92, 0.72) * (mHead * uHeadlightGlow * 2.5 * carFlicker);
vec3 tailEmit = vec3(1.0, 0.11, 0.08) * (mTail * (uTaillightIdle + carBrake * 1.6));

float sirenPhase = fract(uTime * 2.35 + vCarLight.y);
float flashA = step(sirenPhase, 0.46) * (0.20 + 0.80 * pow(sin(sirenPhase * 13.66), 2.0));
float flashB = step(0.50, sirenPhase) * step(sirenPhase, 0.96) * (0.20 + 0.80 * pow(sin((sirenPhase - 0.50) * 13.66), 2.0));
vec3 sirenEmit = (vec3(3.2, 0.16, 0.10) * (mSirenA * flashA) + ${sirenBColor} * (mSirenB * flashB)) * (uSirenGlow * carSiren);

totalEmissiveRadiance += headEmit + tailEmit + sirenEmit;`
      );
  };
  return mat;
}

/**
 * Renders 24 interactive vehicles as batched THREE.InstancedMesh groups (1 per
 * vehicle model with baked UV emissive light masks + 1 batched ground headlight
 * beam InstancedMesh) plus 4 corner intersection traffic lights synced live with
 * TownTrafficSim.
 */
export class TownTrafficRenderer {
  readonly group = new THREE.Group();
  private readonly carVisuals = new Map<number, CarVisual>();
  private readonly carInstEntries: CarInstEntry[] = [];
  private readonly modelCursors = new Map<THREE.InstancedMesh, number>();
  private readonly cullOffscreen: boolean;
  private readonly uniforms: LightUniforms = {
    uHeadlightGlow: { value: 0 },
    uTaillightIdle: { value: 0.08 },
    uSirenGlow: { value: 0.55 },
    uTime: { value: 0 },
  };
  private beamInst: THREE.InstancedMesh | null = null;
  private beamMat: THREE.MeshBasicMaterial | null = null;
  private shadowProxyInst: THREE.InstancedMesh | null = null;
  private readonly signalPoles: SignalPoleVisual[] = [];
  private readonly scratchRoot = new THREE.Object3D();
  private readonly scratchBody = new THREE.Object3D();
  private readonly scratchProxy = new THREE.Object3D();
  private readonly scratchBeam = new THREE.Object3D();
  private readonly scratchBeamColor = new THREE.Color();
  private readonly scratchCarMatrix = new THREE.Matrix4();
  private readonly zeroMatrix = new THREE.Matrix4().makeScale(0, 0, 0);

  private constructor(cullOffscreen: boolean) {
    this.group.name = 'TownTraffic';
    this.cullOffscreen = cullOffscreen;
    this.scratchRoot.add(this.scratchBody);
    this.scratchBody.add(this.scratchProxy);
  }

  static async create(traffic: TownTrafficSim, useMobileLods = false): Promise<TownTrafficRenderer> {
    const inst = new TownTrafficRenderer(useMobileLods);
    const loader = await getGltfLoader();
    const texLoader = new THREE.TextureLoader();

    const specRes = await fetch('./assets/vehicles/specs.json');
    const specs = (await specRes.json()) as VehicleSpec[];
    const specMap = new Map<string, VehicleSpec>(specs.map((s) => [s.name, s]));

    // Load all 7 vehicle templates + baked UV light masks once and capture mesh local-to-body matrix
    // (avoid BufferGeometry.applyMatrix4 because GLBs use KHR_mesh_quantization Int16 attributes)
    const uniqueNames = Array.from(new Set(traffic.cars.map((c) => c.modelName)));
    const templates = new Map<string, VehicleTemplate>();

    await Promise.all(
      uniqueNames.map(async (name) => {
        const suffix = useMobileLods ? '_lod' : '';
        const [gltf, maskTexture] = await Promise.all([
          loader.loadAsync(`./assets/vehicles/${name}${suffix}.glb`),
          texLoader.loadAsync(`./assets/vehicles/masks/${name}_lights_mask.webp`),
        ]);
        maskTexture.flipY = false;
        maskTexture.colorSpace = THREE.NoColorSpace;
        maskTexture.wrapS = THREE.ClampToEdgeWrapping;
        maskTexture.wrapT = THREE.ClampToEdgeWrapping;
        maskTexture.minFilter = THREE.LinearMipmapLinearFilter;
        maskTexture.magFilter = THREE.LinearFilter;
        maskTexture.needsUpdate = true;

        const model = gltf.scene;
        const spec = specMap.get(name);
        const scale = spec?.m_per_glb_unit ?? 4.0;
        model.scale.setScalar(scale);
        model.rotation.y = Math.PI;

        let srcMesh: THREE.Mesh | null = null;
        model.traverse((obj) => {
          if (!srcMesh && (obj as THREE.Mesh).isMesh) {
            srcMesh = obj as THREE.Mesh;
          }
        });
        if (!srcMesh) return;

        const mesh = srcMesh as THREE.Mesh;
        if (!mesh.geometry.getAttribute('normal')) {
          mesh.geometry.computeVertexNormals();
        }
        model.updateMatrixWorld(true);
        const box = new THREE.Box3().setFromObject(model);
        const yBaseOffset = -box.min.y;
        templates.set(name, {
          geometry: mesh.geometry,
          material: mesh.material,
          maskTexture,
          meshMatrix: mesh.matrixWorld.clone(),
          yBaseOffset,
          frontZ: spec?.head_m?.[0] ?? 1.8,
        });
      })
    );

    // Group cars by modelName into per-model InstancedMeshes
    const carsByModel = new Map<string, typeof traffic.cars>();
    for (const car of traffic.cars) {
      if (!templates.has(car.modelName)) continue;
      let list = carsByModel.get(car.modelName);
      if (!list) {
        list = [];
        carsByModel.set(car.modelName, list);
      }
      list.push(car);
    }

    const totalRenderCars = Array.from(carsByModel.values()).reduce(
      (sum, list) => sum + list.length,
      0
    );

    // Batched ground headlight beam pools (additive soft cones ahead of each car nose)
    const beamGeom = createHeadlightBeamGeometry(useMobileLods);
    const beamTex = createHeadlightBeamTexture();
    const beamMat = new THREE.MeshBasicMaterial({
      map: beamTex,
      vertexColors: true,
      transparent: true,
      opacity: 0,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
      side: useMobileLods ? THREE.FrontSide : THREE.DoubleSide,
      toneMapped: false,
      polygonOffset: true,
      polygonOffsetFactor: -2,
      polygonOffsetUnits: -2,
    });
    const beamInst = new THREE.InstancedMesh(beamGeom, beamMat, Math.max(1, totalRenderCars));
    beamInst.castShadow = false;
    beamInst.receiveShadow = false;
    beamInst.frustumCulled = false;
    beamInst.visible = false;
    beamInst.count = 0;
    beamInst.renderOrder = 2;
    inst.beamMat = beamMat;
    inst.beamInst = beamInst;
    inst.group.add(beamInst);

    const shadowProxyGeom = new THREE.BoxGeometry(1.75, 1.35, 3.65);
    const shadowProxyMat = new THREE.MeshBasicMaterial({ colorWrite: false, depthWrite: false });
    const shadowProxyInst = new THREE.InstancedMesh(
      shadowProxyGeom,
      shadowProxyMat,
      Math.max(1, totalRenderCars)
    );
    shadowProxyInst.castShadow = true;
    shadowProxyInst.receiveShadow = false;
    shadowProxyInst.frustumCulled = false;
    inst.shadowProxyInst = shadowProxyInst;
    inst.group.add(shadowProxyInst);

    for (const [modelName, modelCars] of carsByModel) {
      const tpl = templates.get(modelName);
      if (!tpl) continue;

      const lightArray = new Float32Array(Math.max(1, modelCars.length) * 2);
      const lightAttr = new THREE.InstancedBufferAttribute(lightArray, 2);
      lightAttr.setUsage(THREE.DynamicDrawUsage);
      tpl.geometry.setAttribute('aCarLight', lightAttr);

      const patchedMaterial = Array.isArray(tpl.material)
        ? tpl.material.map((m) => patchVehicleMaterial(m, modelName, tpl.maskTexture, inst.uniforms))
        : patchVehicleMaterial(tpl.material, modelName, tpl.maskTexture, inst.uniforms);

      const carInst = new THREE.InstancedMesh(tpl.geometry, patchedMaterial, modelCars.length);
      carInst.castShadow = false;
      carInst.receiveShadow = true;
      carInst.frustumCulled = false;
      inst.carInstEntries.push({ instMesh: carInst, lightAttr });
      inst.group.add(carInst);

      for (const car of modelCars) {
        inst.carVisuals.set(car.id, {
          carId: car.id,
          instMesh: carInst,
          lightAttr,
          meshMatrix: tpl.meshMatrix,
          yOffset: tpl.yBaseOffset,
          frontZ: tpl.frontZ,
        });
      }
    }

    // Build 4 intersection traffic signal poles outside the outer corners of the crossroads
    inst.buildTrafficSignals();
    inst.sync(traffic);
    return inst;
  }

  setQuality(q: GraphicsQuality): void {
    const cast = q !== 'low';
    if (this.shadowProxyInst) {
      this.shadowProxyInst.castShadow = cast;
      this.shadowProxyInst.visible = cast;
    }
  }

  /**
   * Updates vehicle headlights, taillights, emergency sirens, and road headlight
   * beams for the current time-of-day lighting state.
   *
   * @param headlightGlow 0..1 intensity of headlights (0 = day, ~0.6 = evening, 1 = night)
   * @param nightFactor   0..1 overall darkness factor (0 = day, 1 = night)
   * @param dt            frame delta time in seconds
   */
  setLighting(headlightGlow: number, nightFactor: number, dt: number): void {
    const clampedGlow = Math.max(0, headlightGlow);
    const clampedNight = THREE.MathUtils.clamp(nightFactor, 0, 1);

    this.uniforms.uTime.value += dt;
    this.uniforms.uHeadlightGlow.value = clampedGlow;
    this.uniforms.uTaillightIdle.value = Math.max(0.08, clampedNight * 0.85 + clampedGlow * 0.25);
    this.uniforms.uSirenGlow.value = Math.max(0.55, clampedNight * 0.65 + 0.55);

    if (this.beamMat && this.beamInst) {
      const beamAlpha =
        clampedNight > 0.05
          ? THREE.MathUtils.clamp(clampedNight * 0.50 + clampedGlow * 0.14, 0, 0.62)
          : 0;
      this.beamMat.opacity = beamAlpha;
      this.beamInst.visible = beamAlpha > 0.005;
    }
  }

  private buildTrafficSignals(): void {
    const poleGeom = new THREE.CylinderGeometry(0.08, 0.09, 3.8, 8);
    const headGeom = new THREE.BoxGeometry(0.32, 0.36, 0.32);
    const bulbGeom = new THREE.SphereGeometry(0.13, 10, 8);
    const poleMat = new THREE.MeshStandardMaterial({ color: 0x1e293b, roughness: 0.7, metalness: 0.3 });

    const pOut = TOWN.STREET_OUT + 0.45; // 21.17 m (just on outer sidewalk corner)
    const corners: Array<[number, number]> = [
      [-pOut, -pOut],
      [pOut, -pOut],
      [-pOut, pOut],
      [pOut, pOut],
    ];

    for (const [cx, cz] of corners) {
      const pole = new THREE.Mesh(poleGeom, poleMat);
      pole.position.set(cx, TOWN.SIDEWALK_TOP + 1.9, cz);
      pole.castShadow = true;
      this.group.add(pole);

      const housing = new THREE.Mesh(headGeom, poleMat);
      housing.position.set(cx, TOWN.SIDEWALK_TOP + 3.65, cz);
      this.group.add(housing);

      const ewLampMat = new THREE.MeshBasicMaterial({ color: SIGNAL_COLORS.green });
      const nsLampMat = new THREE.MeshBasicMaterial({ color: SIGNAL_COLORS.red });

      const ewBulb = new THREE.Mesh(bulbGeom, ewLampMat);
      ewBulb.position.set(cx + (cx > 0 ? -0.18 : 0.18), TOWN.SIDEWALK_TOP + 3.65, cz);
      this.group.add(ewBulb);

      const nsBulb = new THREE.Mesh(bulbGeom, nsLampMat);
      nsBulb.position.set(cx, TOWN.SIDEWALK_TOP + 3.65, cz + (cz > 0 ? -0.18 : 0.18));
      this.group.add(nsBulb);

      this.signalPoles.push({ ewLampMat, nsLampMat });
    }
  }

  sync(traffic: TownTrafficSim): void {
    const ewCol = SIGNAL_COLORS[traffic.getSignal(true)];
    const nsCol = SIGNAL_COLORS[traffic.getSignal(false)];
    for (const sp of this.signalPoles) {
      sp.ewLampMat.color.setHex(ewCol);
      sp.nsLampMat.color.setHex(nsCol);
    }

    for (const entry of this.carInstEntries) {
      this.modelCursors.set(entry.instMesh, 0);
    }
    let beamCursor = 0;
    let shadowCursor = 0;

    for (const car of traffic.cars) {
      const vis = this.carVisuals.get(car.id);
      if (!vis) continue;
      const pos = traffic.getCarWorldPos(car);
      if (this.cullOffscreen && (Math.abs(pos.x) > 36 || pos.z < -25 || pos.z > 33)) {
        continue;
      }

      const instIdx = this.modelCursors.get(vis.instMesh) ?? 0;
      this.modelCursors.set(vis.instMesh, instIdx + 1);

      this.scratchRoot.position.set(pos.x, pos.y + vis.yOffset + car.jolt * 0.45, pos.z);
      this.scratchRoot.rotation.set(0, pos.yaw, 0);
      this.scratchBody.rotation.set(-car.jolt * 0.22, 0, car.wobble * 1.4);
      this.scratchRoot.updateMatrixWorld(true);

      this.scratchCarMatrix.multiplyMatrices(this.scratchBody.matrixWorld, vis.meshMatrix);
      vis.instMesh.setMatrixAt(instIdx, this.scratchCarMatrix);

      const brakeInt = car.braking ? 1.0 : 0.0;
      const lightX = (car.sirenActive ? 4.0 : 0.0) + (car.state === 'crashed' ? 2.0 : 0.0) + brakeInt;
      const phaseOffset = (car.id * 0.6180339) % 1.0;
      vis.lightAttr.setXY(instIdx, lightX, phaseOffset);

      if (this.beamInst && this.beamInst.visible) {
        if (car.state === 'crashed') {
          this.beamInst.setMatrixAt(beamCursor, this.zeroMatrix);
          this.scratchBeamColor.setHex(0xffffff);
          this.beamInst.setColorAt(beamCursor, this.scratchBeamColor);
        } else {
          const h1 = ((car.id * 73) % 100) / 100;
          const h2 = ((car.id * 137) % 100) / 100;
          const baseW =
            car.modelName === 'car_firetruck' || car.modelName === 'car_pickup_orange'
              ? 1.06
              : car.modelName === 'car_red'
                ? 0.94
                : 1.0;
          const baseL =
            car.modelName === 'car_firetruck' || car.modelName === 'car_suv_yellow'
              ? 1.08
              : car.modelName === 'car_red'
                ? 0.9
                : 1.0;
          const sx = baseW * (0.92 + h1 * 0.16);
          const sz = baseL * (0.82 + h2 * 0.34);

          this.scratchBeam.position.set(
            pos.x + Math.sin(pos.yaw) * vis.frontZ,
            TOWN.ROAD_TOP + 0.045,
            pos.z + Math.cos(pos.yaw) * vis.frontZ
          );
          this.scratchBeam.rotation.set(0, pos.yaw, 0);
          this.scratchBeam.scale.set(sx, 1, sz);
          this.scratchBeam.updateMatrixWorld();
          this.beamInst.setMatrixAt(beamCursor, this.scratchBeam.matrixWorld);

          this.scratchBeamColor
            .setHex(HEADLIGHT_TINTS[car.id % HEADLIGHT_TINTS.length])
            .multiplyScalar(0.84 + h1 * 0.24);
          this.beamInst.setColorAt(beamCursor, this.scratchBeamColor);
        }
        beamCursor++;
      }

      if (this.shadowProxyInst) {
        this.scratchProxy.position.set(0, 0.68 - vis.yOffset, 0);
        this.scratchProxy.updateMatrixWorld();
        this.shadowProxyInst.setMatrixAt(shadowCursor, this.scratchProxy.matrixWorld);
        shadowCursor++;
      }
    }

    for (const entry of this.carInstEntries) {
      entry.instMesh.count = this.modelCursors.get(entry.instMesh) ?? 0;
      entry.instMesh.instanceMatrix.needsUpdate = true;
      entry.lightAttr.needsUpdate = true;
    }
    if (this.beamInst && this.beamInst.visible) {
      this.beamInst.count = beamCursor;
      this.beamInst.instanceMatrix.needsUpdate = true;
      if (this.beamInst.instanceColor) {
        this.beamInst.instanceColor.needsUpdate = true;
      }
    }
    if (this.shadowProxyInst) {
      this.shadowProxyInst.count = shadowCursor;
      this.shadowProxyInst.instanceMatrix.needsUpdate = true;
    }
  }
}
