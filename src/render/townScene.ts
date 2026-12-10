import * as THREE from 'three';
import { TOWN } from '../sim/coords';
import { SeededRng } from '../sim/rng';
import { getGltfLoader } from './gltfLoader';
import { createSnowFieldMaterial, SnowShaderUniforms } from './snowFieldMesh';
import { resolveBuildingSlotMaterial, TownMaterialBank } from './townMaterials';

interface BoxDesc {
  x: number;
  y: number;
  z: number;
  sx: number;
  sy: number;
  sz: number;
  rx?: number;
  ry?: number;
  rz?: number;
  color: number;
  glow?: boolean;
  castShadow?: boolean;
}

class PropBatcher {
  private readonly boxes: BoxDesc[] = [];
  private readonly cyls: BoxDesc[] = [];
  private readonly cones: BoxDesc[] = [];
  private readonly spheres: BoxDesc[] = [];

  box(
    x: number,
    y0: number,
    z: number,
    sx: number,
    sy: number,
    sz: number,
    color: number,
    opts?: { rx?: number; ry?: number; rz?: number; glow?: boolean; castShadow?: boolean; centerY?: boolean }
  ): void {
    this.boxes.push({
      x,
      y: opts?.centerY ? y0 : y0 + sy * 0.5,
      z,
      sx,
      sy,
      sz,
      rx: opts?.rx,
      ry: opts?.ry,
      rz: opts?.rz,
      color,
      glow: opts?.glow,
      castShadow: opts?.castShadow ?? true,
    });
  }

  cone(x: number, y0: number, z: number, diameter: number, height: number, color: number): void {
    this.cones.push({ x, y: y0 + height * 0.5, z, sx: diameter, sy: height, sz: diameter, color, castShadow: true });
  }

  sphere(x: number, y: number, z: number, d: number, color: number, sy?: number, glow = false): void {
    this.spheres.push({ x, y, z, sx: d, sy: sy ?? d, sz: d, color, glow, castShadow: !glow });
  }

  log(x0: number, z0: number, x1: number, z1: number, y: number, d: number, color: number): void {
    const len = Math.abs(x1 - x0) + Math.abs(z1 - z0);
    const alongX = Math.abs(x1 - x0) > Math.abs(z1 - z0);
    this.cyls.push({
      x: (x0 + x1) * 0.5,
      y,
      z: (z0 + z1) * 0.5,
      sx: d,
      sy: len,
      sz: d,
      rx: alongX ? 0 : Math.PI * 0.5,
      rz: alongX ? Math.PI * 0.5 : 0,
      color,
      castShadow: true,
    });
  }

  private emitGroup(
    parent: THREE.Group,
    geom: THREE.BufferGeometry,
    items: BoxDesc[],
    glow: boolean,
    name: string
  ): void {
    const list = items.filter((i) => Boolean(i.glow) === glow);
    if (list.length === 0) {
      geom.dispose();
      return;
    }
    const mat = glow
      ? new THREE.MeshBasicMaterial({ color: 0xffffff })
      : new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.78, metalness: 0.05 });

    const im = new THREE.InstancedMesh(geom, mat, list.length);
    im.name = name;
    im.castShadow = !glow;
    im.receiveShadow = !glow;

    const dummy = new THREE.Object3D();
    const col = new THREE.Color();
    for (let i = 0; i < list.length; i++) {
      const it = list[i];
      dummy.position.set(it.x, it.y, it.z);
      dummy.rotation.set(it.rx ?? 0, it.ry ?? 0, it.rz ?? 0);
      dummy.scale.set(it.sx, it.sy, it.sz);
      dummy.updateMatrix();
      im.setMatrixAt(i, dummy.matrix);
      col.setHex(it.color);
      im.setColorAt(i, col);
    }
    im.instanceMatrix.needsUpdate = true;
    if (im.instanceColor) im.instanceColor.needsUpdate = true;
    parent.add(im);
  }

  buildInto(parent: THREE.Group): void {
    this.emitGroup(parent, new THREE.BoxGeometry(1, 1, 1), this.boxes, false, 'TownProps_Boxes');
    this.emitGroup(parent, new THREE.BoxGeometry(1, 1, 1), this.boxes, true, 'TownProps_BoxesGlow');
    this.emitGroup(parent, new THREE.CylinderGeometry(0.5, 0.5, 1, 10), this.cyls, false, 'TownProps_Cyls');
    this.emitGroup(parent, new THREE.ConeGeometry(0.5, 1, 10), this.cones, false, 'TownProps_Cones');
    this.emitGroup(parent, new THREE.SphereGeometry(0.5, 12, 10), this.spheres, false, 'TownProps_Spheres');
    this.emitGroup(parent, new THREE.SphereGeometry(0.5, 12, 10), this.spheres, true, 'TownProps_SpheresGlow');
  }
}

const C = {
  snow: 0xf2f6ff,
  wood: 0x6b401f,
  door: 0x331c0d,
  winLit: 0xffb859,
  winDark: 0x1f293d,
  chimney: 0x661f14,
  pine: 0x1a5c2e,
  trunk: 0x4d2e14,
  lampPole: 0x121c17,
  lampGlow: 0xffcc73,
  wreath: 0x0a3814,
  bow: 0xcc0a0a,
  star: 0xffcc33,
  carrot: 0xf2660d,
  coal: 0x08080a,
};

const BULBS = [0xff261a, 0xffbf26, 0x338cff, 0x40e64d, 0xff73b3];
const BODY_COLORS = [0x8c2417, 0x1f542e, 0xd99926, 0x598ccc, 0xd97373, 0xe6d19e, 0x267373, 0xb35226];
const AWNING_COLORS = [0xcc1a14, 0x1a7333, 0x1f2e73, 0xf2e6cc];

export interface TownBuildResult {
  group: THREE.Group;
  townSnowUniforms: SnowShaderUniforms;
}

async function loadGltfTex(
  loader: THREE.TextureLoader,
  url: string,
  srgb: boolean
): Promise<THREE.Texture> {
  const tex = await loader.loadAsync(url);
  tex.flipY = false;
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.colorSpace = srgb ? THREE.SRGBColorSpace : THREE.NoColorSpace;
  tex.anisotropy = 4;
  return tex;
}

export async function buildTownScene(
  bank: TownMaterialBank,
  dummyDecalTex: THREE.Texture,
  onProgress?: (label: string, fraction: number) => void,
  useMobileLods = false
): Promise<TownBuildResult> {
  const group = new THREE.Group();
  group.name = 'Town';

  const loader = await getGltfLoader();
  const { material: townSnowMat, uniforms: townSnowUniforms } = createSnowFieldMaterial(dummyDecalTex, false);

  // 1) Road Kit (4 world-placed GLBs — clean roads/sidewalks, no 226K-tri SNOW.glb)
  onProgress?.('Loading Georgetown streets & sidewalks…', 0.25);
  const roadNames = ['ROAD_STRAIGHT', 'ROAD_INTERSECTION', 'PAVERS', 'CURB'] as const;
  await Promise.all(
    roadNames.map(async (name) => {
      const gltf = await loader.loadAsync(`./assets/roads/${name}.glb`);
      const root = gltf.scene;
      root.name = `RoadKit_${name}`;
      root.position.set(0, TOWN.ROAD_TOP, 0);
      const mat = bank.roadMaterials[name];
      root.traverse((obj) => {
        if ((obj as THREE.Mesh).isMesh) {
          const mesh = obj as THREE.Mesh;
          if (!mesh.geometry.getAttribute('normal')) {
            mesh.geometry.computeVertexNormals();
          }
          mesh.material = mat;
          mesh.castShadow = false;
          mesh.receiveShadow = true;
        }
      });
      group.add(root);
    })
  );

  // 2) Victorian Procedural Building Rows (NO hero buildings)
  onProgress?.('Loading Victorian storefronts…', 0.5);
  const texLoader = new THREE.TextureLoader();
  const [festAlb, festNorm, festRough] = await Promise.all([
    loadGltfTex(texLoader, './assets/buildings/uv/festive_atlas_albedo.webp', true),
    loadGltfTex(texLoader, './assets/buildings/uv/festive_atlas_normal.webp', false),
    loadGltfTex(texLoader, './assets/buildings/uv/festive_atlas_roughness.webp', false),
  ]);
  const festiveDecorMat = new THREE.MeshStandardMaterial({
    name: 'mat_festive_decor',
    map: festAlb,
    normalMap: festNorm,
    roughnessMap: festRough,
    roughness: 1.0,
    metalness: 0.0,
    envMapIntensity: 0.25,
  });
  const festiveBulbsMat = new THREE.MeshStandardMaterial({
    name: 'mat_festive_bulbs',
    color: 0xffebb0,
    emissive: new THREE.Color(0xffd97a),
    emissiveIntensity: 0.55 + bank.windowGlowUniform.value * 1.4,
    roughness: 0.25,
    metalness: 0.0,
  });
  bank.uvBuildingMaterials.push(festiveBulbsMat);

  const rowPlacements: Array<{
    file: string;
    x: number;
    z: number;
    rotY: number;
    castShadow: boolean;
    uvKey?: 'west' | 'east' | 'north';
    fp: [number, number, number, number];
  }> = [
    { file: 'row_west_uv.glb', x: -TOWN.FRONT, z: 0, rotY: -Math.PI * 0.5, castShadow: true, uvKey: 'west', fp: [-31.5, -TOWN.FRONT, -13.1, 13.9] },
    { file: 'row_east_uv.glb', x: TOWN.FRONT, z: 0, rotY: Math.PI * 0.5, castShadow: true, uvKey: 'east', fp: [TOWN.FRONT, 31.5, -13.1, 13.9] },
    { file: 'row_north_uv.glb', x: 0, z: TOWN.FRONT, rotY: 0, castShadow: true, uvKey: 'north', fp: [-13.1, 13.1, TOWN.FRONT, 31.0] },
    {
      file: 'row_ncorner_v.glb',
      x: TOWN.NORTH_CORNER_X,
      z: TOWN.FRONT,
      rotY: 0,
      castShadow: false,
      fp: [TOWN.NORTH_CORNER_X - 19.7, TOWN.NORTH_CORNER_X + 20.5, TOWN.FRONT, 31.0],
    },
    {
      file: 'row_nwcorner_v.glb',
      x: -TOWN.NORTH_CORNER_X,
      z: TOWN.FRONT,
      rotY: 0,
      castShadow: false,
      fp: [-TOWN.NORTH_CORNER_X - 20.5, -TOWN.NORTH_CORNER_X + 20.5, TOWN.FRONT, 31.0],
    },
  ];

  const footprints: Array<[number, number, number, number]> = [];
  await Promise.all(
    rowPlacements.map(async (p) => {
      const bldFile = useMobileLods ? p.file.replace('.glb', '_lod.glb') : p.file;
      let gltf: Awaited<ReturnType<typeof loader.loadAsync>>;
      let uvRowMat: THREE.MeshStandardMaterial | null = null;

      if (p.uvKey) {
        const key = p.uvKey;
        const [loadedGltf, rowAlb, rowNorm, rowRough, rowEm] = await Promise.all([
          loader.loadAsync(`./assets/buildings/${bldFile}`),
          loadGltfTex(texLoader, `./assets/buildings/uv/row_${key}_albedo.webp`, true),
          loadGltfTex(texLoader, `./assets/buildings/uv/row_${key}_normal.webp`, false),
          loadGltfTex(texLoader, `./assets/buildings/uv/row_${key}_roughness.webp`, false),
          loadGltfTex(texLoader, `./assets/buildings/uv/row_${key}_emissive.webp`, true),
        ]);
        gltf = loadedGltf;
        uvRowMat = new THREE.MeshStandardMaterial({
          name: `mat_${key}_uv`,
          map: rowAlb,
          normalMap: rowNorm,
          roughnessMap: rowRough,
          emissiveMap: rowEm,
          emissive: new THREE.Color(0xffffff),
          emissiveIntensity: bank.windowGlowUniform.value * 1.4,
          roughness: 1.0,
          metalness: 0.0,
          envMapIntensity: 0.25,
        });
        bank.uvBuildingMaterials.push(uvRowMat);
      } else {
        gltf = await loader.loadAsync(`./assets/buildings/${bldFile}`);
      }

      const root = gltf.scene;
      root.name = `Proc_${p.file}`;
      root.position.set(p.x, 0, p.z);
      root.rotation.y = p.rotY;
      root.traverse((obj) => {
        if ((obj as THREE.Mesh).isMesh) {
          const mesh = obj as THREE.Mesh;
          mesh.castShadow = p.castShadow;
          mesh.receiveShadow = true;
          const mats = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
          if (uvRowMat) {
            const matName = (Array.isArray(mesh.material) ? mesh.material[0]?.name : mesh.material?.name) ?? '';
            if (matName.includes('festive_decor')) {
              festiveDecorMat.normalScale.set(1.35, mesh.geometry.attributes.tangent ? 1.35 : -1.35);
              mesh.material = festiveDecorMat;
              mesh.castShadow = p.castShadow;
              mesh.receiveShadow = true;
            } else if (matName.includes('festive_bulbs')) {
              mesh.material = festiveBulbsMat;
              mesh.castShadow = false;
              mesh.receiveShadow = false;
            } else {
              uvRowMat.normalScale.set(1.45, mesh.geometry.attributes.tangent ? 1.45 : -1.45);
              mesh.material = uvRowMat;
              mesh.castShadow = p.castShadow;
              mesh.receiveShadow = true;
            }
          } else {
            const mapped = mats.map((m) => resolveBuildingSlotMaterial(m.name, bank) ?? m);
            mesh.material = Array.isArray(mesh.material) ? mapped : mapped[0];
          }
        }
      });
      group.add(root);
      footprints.push(p.fp);
    })
  );

  // 3) Outer Snowy Lots + Town Props + Corner Fences + South/Side Blockout Shops + Pines
  onProgress?.('Dressing lamps, fences & pines…', 0.72);
  const sw = TOWN.FRONT - TOWN.STREET_OUT; // 2.50 m
  const lotGeom = new THREE.BoxGeometry(1, 0.72, 1);
  for (let i = 0; i < 3; i++) {
    for (let j = 0; j < 3; j++) {
      if (i === 1 && j === 1) continue;
      const [x0, x1] = TOWN.BANDS[i];
      const [z0, z1] = TOWN.BANDS[j];
      const lx0 = x0 + (i > 0 ? sw : 0);
      const lx1 = x1 - (i < 2 ? sw : 0);
      const lz0 = z0 + (j > 0 ? sw : 0);
      const lz1 = z1 - (j < 2 ? sw : 0);
      const mesh = new THREE.Mesh(lotGeom, townSnowMat);
      mesh.position.set((lx0 + lx1) * 0.5, -0.24, (lz0 + lz1) * 0.5);
      mesh.scale.set(lx1 - lx0, 1, lz1 - lz0);
      mesh.receiveShadow = true;
      group.add(mesh);
    }
  }

  const batcher = new PropBatcher();
  const rng = new SeededRng(7);

  // Helper in side frame: normal n = (nx, nz) from center outward
  const sxy = (nx: number, nz: number, along: number, out: number): [number, number] =>
    nx === 0 ? [along, out * nz] : [out * nx, along];

  const sbox = (
    nx: number,
    nz: number,
    along: number,
    out: number,
    y0: number,
    sa: number,
    so: number,
    sy: number,
    col: number,
    glow = false
  ): void => {
    const [x, z] = sxy(nx, nz, along, out);
    batcher.box(x, y0, z, nx === 0 ? sa : so, sy, nx === 0 ? so : sa, col, { glow });
  };

  const slog = (nx: number, nz: number, along: number, out: number, y: number, len: number, d: number, col: number): void => {
    const a0 = along - len * 0.5;
    const a1 = along + len * 0.5;
    if (nx === 0) batcher.log(a0, out * nz, a1, out * nz, y, d, col);
    else batcher.log(out * nx, a0, out * nx, a1, y, d, col);
  };

  const addTree = (x: number, z: number, s = 1): void => {
    batcher.box(x, 0, z, 0.4 * s, 1.1 * s, 0.4 * s, C.trunk);
    batcher.cone(x, 0.8 * s, z, 2.6 * s, 2.0 * s, C.pine);
    batcher.cone(x, 2.0 * s, z, 2.0 * s, 1.7 * s, C.pine);
    batcher.cone(x, 3.1 * s, z, 1.3 * s, 1.4 * s, C.pine);
    batcher.cone(x, 3.8 * s, z, 0.7 * s, 0.8 * s, C.snow);
  };

  const addXmasTree = (x: number, z: number, s = 0.85): void => {
    batcher.box(x, 0.1, z, 0.18 * s, 0.3 * s, 0.18 * s, C.trunk);
    batcher.cone(x, 0.35 * s, z, 1.1 * s, 0.95 * s, C.pine);
    batcher.cone(x, 0.95 * s, z, 0.8 * s, 0.8 * s, C.pine);
    batcher.sphere(x, 1.82 * s, z, 0.22 * s, C.star, undefined, true);
    for (let b = 0; b < 5; b++) {
      const ang = b * 1.2566 + rng.uniform(0, 0.5);
      const r = (b % 2 ? 0.38 : 0.26) * s;
      const y = (b % 2 ? 0.7 : 1.2) * s;
      batcher.sphere(x + r * Math.cos(ang), y, z + r * Math.sin(ang), 0.13 * s, BULBS[b % BULBS.length], undefined, true);
    }
  };

  // Corner wooden fences (4 posts per arm, open center sides)
  const SIDES: Array<[number, number]> = [
    [0, 1],
    [0, -1],
    [1, 0],
    [-1, 0],
  ];
  const postOut = TOWN.F + 0.25;
  const nPosts = 13;
  const armPosts = 4;
  const step = (2 * postOut) / (nPosts - 1);
  const armLen = (armPosts - 1) * step;

  for (const [nx, nz] of SIDES) {
    for (let i = 0; i < nPosts; i++) {
      if (i >= armPosts && i < nPosts - armPosts) continue;
      const along = -postOut + i * step;
      sbox(nx, nz, along, postOut, 0.18, 0.16, 0.16, 1.15, C.wood);
      sbox(nx, nz, along, postOut, 1.33, 0.22, 0.22, 0.08, C.snow);
    }
    for (const sgn of [-1, 1]) {
      const centre = sgn * (postOut - armLen * 0.5);
      for (const y of [0.6, 1.05]) {
        sbox(nx, nz, centre, postOut, y, armLen + 0.16, 0.08, 0.1, C.wood);
        slog(nx, nz, centre, postOut, y + 0.12, armLen + 0.1, 0.13, C.snow);
      }
    }
  }

  // 4 Park benches (1 per side along inner sidewalk)
  for (const [nx, nz] of SIDES) {
    const bo = TOWN.CURB_OUT + 0.45;
    sbox(nx, nz, -7.0, bo, 0.1, 1.6, 0.4, 0.35, C.lampPole);
    sbox(nx, nz, -7.0, bo, 0.45, 1.7, 0.5, 0.14, C.wood);
    sbox(nx, nz, -7.0, bo + 0.25, 0.59, 1.7, 0.1, 0.4, C.wood);
    slog(nx, nz, -7.0, bo - 0.04, 0.62, 1.6, 0.26, C.snow);
  }

  // 4 Corner lamps with wreaths + bows + snow caps
  const lampC = TOWN.F0 + 1.85;
  for (const sx of [-1, 1]) {
    for (const sz of [-1, 1]) {
      const lx = sx * lampC;
      const lz = sz * lampC;
      batcher.box(lx, 0.1, lz, 0.16, 3.4, 0.16, C.lampPole);
      batcher.box(lx, 3.5, lz, 0.44, 0.55, 0.44, C.lampGlow, { glow: true });
      batcher.box(lx, 4.05, lz, 0.6, 0.12, 0.6, C.lampPole);
      batcher.sphere(lx, 4.2, lz, 0.66, C.snow, 0.26);
      const yaw = Math.atan2(sz, sx);
      batcher.box(lx + sx * 0.12, 2.35, lz + sz * 0.12, 0.52, 0.52, 0.14, C.wreath, { ry: -yaw });
      batcher.box(lx + sx * 0.19, 2.55, lz + sz * 0.19, 0.24, 0.18, 0.24, C.bow);
    }
  }

  // 4 Snowmen on outer sidewalks
  const snowmen: Array<[number, number, number, number]> = [
    [-TOWN.STREET_OUT - 0.55, 7.0, 1, 0],
    [TOWN.STREET_OUT + 0.55, -3.5, -1, 0],
    [-TOWN.STREET_OUT - 0.55, -11.0, 1, 0],
    [TOWN.STREET_OUT + 0.55, 12.5, -1, 0],
  ];
  for (const [sx, sz, fx, fz] of snowmen) {
    batcher.sphere(sx, 0.4, sz, 0.8, C.snow);
    batcher.sphere(sx, 1.0, sz, 0.6, C.snow);
    batcher.sphere(sx, 1.45, sz, 0.42, C.snow);
    batcher.sphere(sx + fx * 0.24, 1.45, sz + fz * 0.24, 0.12, C.carrot);
    batcher.box(sx, 1.62, sz, 0.36, 0.3, 0.36, C.coal);
    batcher.box(sx, 1.18, sz, 0.5, 0.1, 0.5, C.bow);
  }

  // Fallback low blockout shops ONLY on side-streets & south blocks (never overwriting the 5 Victorian rows)
  const addBlockoutShop = (nx: number, nz: number, along: number, fo: number, width: number, height: number, depth: number, festive: boolean): void => {
    const body = rng.choice(BODY_COLORS);
    const [bx, bz] = sxy(nx, nz, along, fo + depth * 0.5);
    const ex = nx === 0 ? width : depth;
    const ez = nx === 0 ? depth : width;
    footprints.push([bx - ex * 0.5, bx + ex * 0.5, bz - ez * 0.5, bz + ez * 0.5]);

    sbox(nx, nz, along, fo + depth * 0.5, 0, width, depth, height, body);
    sbox(nx, nz, along, fo + depth * 0.5, height, width + 0.3, depth + 0.3, 0.5, C.snow);
    slog(nx, nz, along, fo - 0.12, height + 0.28, width + 0.34, 0.56, C.snow);
    if (rng.next() < 0.6) {
      sbox(nx, nz, along + rng.uniform(-width / 3, width / 3), fo + depth * rng.uniform(0.3, 0.7), height + 0.5, 0.6, 0.6, 0.9, C.chimney);
    }

    const fOut = fo - 0.06;
    const doorAlong = along - width * 0.25;
    sbox(nx, nz, doorAlong, fOut, 0.1, 1.1, 0.12, 2.2, C.door);
    sbox(nx, nz, along + width * 0.18, fOut, 0.7, Math.min(2.6, width * 0.4), 0.12, 1.4, C.winLit, true);
    sbox(nx, nz, along, fo - 0.45, 2.5, width * 0.85, 0.9, 0.25, rng.choice(AWNING_COLORS));
    slog(nx, nz, along, fo - 0.5, 2.78, width * 0.85, 0.34, C.snow);

    if (festive && rng.next() < 0.4) {
      const [tx, tz] = sxy(nx, nz, doorAlong - 1.05, fo - 0.48);
      addXmasTree(tx, tz, 0.85);
    }
  };

  const addShopRow = (nx: number, nz: number, fo: number, a0: number, a1: number, depth: number, heights: readonly number[], festive = false): void => {
    let along = a0 + 0.2;
    while (along < a1 - 0.2) {
      let width = rng.uniform(4.8, 7.6);
      if (along + width > a1 - 0.2) {
        width = a1 - 0.2 - along;
        if (width < 3.0) break;
      }
      addBlockoutShop(nx, nz, along + width * 0.5, fo, width, rng.choice(heights), depth, festive);
      along += width;
    }
  };

  const TALL = [4.6, 5.6, 6.8, 8.2];
  const LOW = [3.0, 3.6, 4.2];
  // South center block (low so ArenaCam sees cleanly over it)
  addShopRow(0, -1, TOWN.FRONT, -15.32, 15.32, TOWN.DEPTH, LOW, true);
  // South corner blocks
  addShopRow(0, -1, TOWN.FRONT, 23.22, TOWN.LIMIT, TOWN.SIDE_DEPTH, LOW, false);
  addShopRow(0, -1, TOWN.FRONT, -TOWN.LIMIT, -23.22, TOWN.SIDE_DEPTH, LOW, false);
  // Side-street rows behind West/East square rows
  addShopRow(1, 0, TOWN.FRONT, 30.22, TOWN.LIMIT, TOWN.SIDE_DEPTH, TALL, false);
  addShopRow(-1, 0, TOWN.FRONT, 30.22, TOWN.LIMIT, TOWN.SIDE_DEPTH, TALL, false);

  // 70 Background snowy pines behind north blocks
  const pineRng = new SeededRng(11);
  let placed = 0;
  let tries = 0;
  while (placed < 70 && tries < 4000) {
    tries++;
    const x = pineRng.uniform(-60, 60);
    const z = pineRng.uniform(29, 62);
    if (Math.abs(Math.abs(x) - TOWN.STREET_C) < 4.2) continue;
    if (footprints.some(([x0, x1, z0, z1]) => x > x0 - 1.4 && x < x1 + 1.4 && z > z0 - 1.4 && z < z1 + 1.4)) {
      continue;
    }
    addTree(x, z, pineRng.uniform(1.0, 1.7));
    placed++;
  }

  batcher.buildInto(group);
  return { group, townSnowUniforms };
}
