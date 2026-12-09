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
  meshMatrix: THREE.Matrix4;
  yOffset: number;
}

interface VehicleTemplate {
  geometry: THREE.BufferGeometry;
  material: THREE.Material | THREE.Material[];
  meshMatrix: THREE.Matrix4;
  yBaseOffset: number;
}

const TAIL_BRIGHT = new THREE.Color(0xff2b2b);
const TAIL_DIM = new THREE.Color(0x5c0909);

interface SignalPoleVisual {
  ewLampMat: THREE.MeshBasicMaterial;
  nsLampMat: THREE.MeshBasicMaterial;
}

const SIGNAL_COLORS: Record<SignalAspect, number> = {
  green: 0x22c55e,
  yellow: 0xfacc15,
  red: 0xef4444,
};

/**
 * Renders 24 interactive vehicles as batched THREE.InstancedMesh groups (1 per
 * vehicle model + shared headlight/taillight instanced meshes) plus 4 corner
 * intersection traffic lights synced live with TownTrafficSim.
 */
export class TownTrafficRenderer {
  readonly group = new THREE.Group();
  private readonly carVisuals = new Map<number, CarVisual>();
  private readonly carInstMeshes: THREE.InstancedMesh[] = [];
  private readonly modelCursors = new Map<THREE.InstancedMesh, number>();
  private readonly cullOffscreen: boolean;
  private headInst: THREE.InstancedMesh | null = null;
  private tailInst: THREE.InstancedMesh | null = null;
  private shadowProxyInst: THREE.InstancedMesh | null = null;
  private readonly signalPoles: SignalPoleVisual[] = [];
  private readonly scratchRoot = new THREE.Object3D();
  private readonly scratchBody = new THREE.Object3D();
  private readonly scratchLamp = new THREE.Object3D();
  private readonly scratchCarMatrix = new THREE.Matrix4();

  private constructor(cullOffscreen: boolean) {
    this.group.name = 'TownTraffic';
    this.cullOffscreen = cullOffscreen;
    this.scratchRoot.add(this.scratchBody);
    this.scratchBody.add(this.scratchLamp);
  }

  static async create(traffic: TownTrafficSim, useMobileLods = false): Promise<TownTrafficRenderer> {
    const inst = new TownTrafficRenderer(useMobileLods);
    const loader = await getGltfLoader();

    const specRes = await fetch('./assets/vehicles/specs.json');
    const specs = (await specRes.json()) as VehicleSpec[];
    const specMap = new Map<string, VehicleSpec>(specs.map((s) => [s.name, s]));

    // Load all 7 vehicle templates once and capture mesh local-to-body matrix
    // (avoid BufferGeometry.applyMatrix4 because GLBs use KHR_mesh_quantization Int16 attributes)
    const uniqueNames = Array.from(new Set(traffic.cars.map((c) => c.modelName)));
    const templates = new Map<string, VehicleTemplate>();

    await Promise.all(
      uniqueNames.map(async (name) => {
        const suffix = useMobileLods ? '_lod' : '';
        const gltf = await loader.loadAsync(`./assets/vehicles/${name}${suffix}.glb`);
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
          meshMatrix: mesh.matrixWorld.clone(),
          yBaseOffset,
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

    const lampGeom = new THREE.BoxGeometry(0.16, 0.12, 0.08);
    const headMat = new THREE.MeshBasicMaterial({ color: 0xfff3c4 });
    const tailMat = new THREE.MeshBasicMaterial({ color: 0xffffff });
    const lampCount = Math.max(1, totalRenderCars * 2);

    const headInst = new THREE.InstancedMesh(lampGeom, headMat, lampCount);
    headInst.castShadow = false;
    headInst.receiveShadow = false;
    headInst.frustumCulled = false;

    const tailInst = new THREE.InstancedMesh(lampGeom, tailMat, lampCount);
    tailInst.castShadow = false;
    tailInst.receiveShadow = false;
    tailInst.frustumCulled = false;
    for (let i = 0; i < lampCount; i++) {
      tailInst.setColorAt(i, TAIL_DIM);
    }

    inst.headInst = headInst;
    inst.tailInst = tailInst;
    inst.group.add(headInst, tailInst);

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

      const carInst = new THREE.InstancedMesh(tpl.geometry, tpl.material, modelCars.length);
      carInst.castShadow = false;
      carInst.receiveShadow = true;
      carInst.frustumCulled = false;
      inst.carInstMeshes.push(carInst);
      inst.group.add(carInst);

      for (const car of modelCars) {
        inst.carVisuals.set(car.id, {
          carId: car.id,
          instMesh: carInst,
          meshMatrix: tpl.meshMatrix,
          yOffset: tpl.yBaseOffset,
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

    for (const instMesh of this.carInstMeshes) {
      this.modelCursors.set(instMesh, 0);
    }
    let lampCursor = 0;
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

      if (this.headInst && this.tailInst) {
        const sxOffsets = [-0.68, 0.68];
        for (let i = 0; i < 2; i++) {
          const sx = sxOffsets[i];
          this.scratchLamp.position.set(sx, 0.62 - vis.yOffset, 1.88);
          this.scratchLamp.updateMatrixWorld();
          this.headInst.setMatrixAt(lampCursor + i, this.scratchLamp.matrixWorld);

          this.scratchLamp.position.set(sx, 0.68 - vis.yOffset, -1.88);
          this.scratchLamp.updateMatrixWorld();
          this.tailInst.setMatrixAt(lampCursor + i, this.scratchLamp.matrixWorld);
          this.tailInst.setColorAt(
            lampCursor + i,
            car.braking ? TAIL_BRIGHT : TAIL_DIM
          );
        }
        lampCursor += 2;
      }

      if (this.shadowProxyInst) {
        this.scratchLamp.position.set(0, 0.68 - vis.yOffset, 0);
        this.scratchLamp.updateMatrixWorld();
        this.shadowProxyInst.setMatrixAt(shadowCursor, this.scratchLamp.matrixWorld);
        shadowCursor++;
      }
    }

    for (const instMesh of this.carInstMeshes) {
      instMesh.count = this.modelCursors.get(instMesh) ?? 0;
      instMesh.instanceMatrix.needsUpdate = true;
    }
    if (this.headInst) {
      this.headInst.count = lampCursor;
      this.headInst.instanceMatrix.needsUpdate = true;
    }
    if (this.tailInst) {
      this.tailInst.count = lampCursor;
      this.tailInst.instanceMatrix.needsUpdate = true;
      if (this.tailInst.instanceColor) {
        this.tailInst.instanceColor.needsUpdate = true;
      }
    }
    if (this.shadowProxyInst) {
      this.shadowProxyInst.count = shadowCursor;
      this.shadowProxyInst.instanceMatrix.needsUpdate = true;
    }
  }
}
