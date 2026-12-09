import * as THREE from 'three';
import { TOWN } from '../sim/coords';
import { SignalAspect, TownTrafficSim } from '../sim/townTraffic';
import { getGltfLoader } from './gltfLoader';

interface VehicleSpec {
  name: string;
  m_per_glb_unit: number;
  size_m: [number, number, number];
  head_m: [number, number, number];
  tail_m: [number, number, number];
}

interface CarVisual {
  carId: number;
  root: THREE.Group;
  body: THREE.Group;
  tailMat: THREE.MeshBasicMaterial;
  yOffset: number;
}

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
 * Renders 24 interactive vehicles using all 7 baked vehicle GLBs plus 4 corner
 * intersection traffic lights synced live with TownTrafficSim.
 */
export class TownTrafficRenderer {
  readonly group = new THREE.Group();
  private readonly carVisuals = new Map<number, CarVisual>();
  private readonly signalPoles: SignalPoleVisual[] = [];

  private constructor() {
    this.group.name = 'TownTraffic';
  }

  static async create(traffic: TownTrafficSim): Promise<TownTrafficRenderer> {
    const inst = new TownTrafficRenderer();
    const loader = await getGltfLoader();

    const specRes = await fetch('./assets/vehicles/specs.json');
    const specs = (await specRes.json()) as VehicleSpec[];
    const specMap = new Map<string, VehicleSpec>(specs.map((s) => [s.name, s]));

    // Load all 7 vehicle templates once
    const uniqueNames = Array.from(new Set(traffic.cars.map((c) => c.modelName)));
    const templates = new Map<string, { scene: THREE.Group; yBaseOffset: number }>();

    await Promise.all(
      uniqueNames.map(async (name) => {
        const gltf = await loader.loadAsync(`./assets/vehicles/${name}.glb`);
        const model = gltf.scene;
        const spec = specMap.get(name);
        const scale = spec?.m_per_glb_unit ?? 4.0;
        model.scale.setScalar(scale);
        model.traverse((obj) => {
          if ((obj as THREE.Mesh).isMesh) {
            const m = obj as THREE.Mesh;
            if (!m.geometry.getAttribute('normal')) {
              m.geometry.computeVertexNormals();
            }
            m.castShadow = true;
            m.receiveShadow = true;
          }
        });
        model.updateMatrixWorld(true);
        const box = new THREE.Box3().setFromObject(model);
        const yBaseOffset = -box.min.y;
        templates.set(name, { scene: model, yBaseOffset });
      })
    );

    const lampGeom = new THREE.BoxGeometry(0.16, 0.12, 0.08);
    const headMat = new THREE.MeshBasicMaterial({ color: 0xfff3c4 });

    for (const car of traffic.cars) {
      const tpl = templates.get(car.modelName);
      if (!tpl) continue;

      const root = new THREE.Group();
      const body = new THREE.Group();
      const meshClone = tpl.scene.clone(true);
      meshClone.rotation.y = Math.PI;
      body.add(meshClone);

      // Headlights (+Z front) & Taillights (-Z rear)
      const tailMat = new THREE.MeshBasicMaterial({ color: 0x660b0b });
      for (const sx of [-0.68, 0.68]) {
        const hl = new THREE.Mesh(lampGeom, headMat);
        hl.position.set(sx, 0.62 - tpl.yBaseOffset, 1.88);
        body.add(hl);

        const tl = new THREE.Mesh(lampGeom, tailMat);
        tl.position.set(sx, 0.68 - tpl.yBaseOffset, -1.88);
        body.add(tl);
      }

      root.add(body);
      inst.group.add(root);
      inst.carVisuals.set(car.id, {
        carId: car.id,
        root,
        body,
        tailMat,
        yOffset: tpl.yBaseOffset,
      });
    }

    // Build 4 intersection traffic signal poles outside the outer corners of the crossroads
    inst.buildTrafficSignals();
    inst.sync(traffic);
    return inst;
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

    for (const car of traffic.cars) {
      const vis = this.carVisuals.get(car.id);
      if (!vis) continue;
      const pos = traffic.getCarWorldPos(car);
      vis.root.position.set(pos.x, pos.y + vis.yOffset + car.jolt * 0.45, pos.z);
      vis.root.rotation.set(0, pos.yaw, 0);
      vis.body.rotation.set(-car.jolt * 0.22, 0, car.wobble * 1.4);
      vis.tailMat.color.setHex(car.braking ? 0xff2b2b : 0x5c0909);
    }
  }
}
