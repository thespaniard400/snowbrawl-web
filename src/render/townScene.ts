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

const CHRISTMAS_BULB_PALETTE = [
  0xffd26a, // warm gold
  0xff3b30, // ruby red
  0x2ed573, // emerald
  0x54a0ff, // ice blue
  0xffa502, // amber orange
] as const;

const SILHOUETTE_LIGHT_PATTERN = [
  0xfff4cc, // warm white
  0xffecb3, // soft champagne gold
  0xfff8de, // bright warm white
  0xffe5a0, // warm incandescent gold
] as const;

const LIGHT_SPACING = 0.42;

interface FestiveBulbLocalSample {
  local: [number, number, number];
  color: THREE.Color;
}

interface FestiveBulbWorldSample {
  pos: LightPoint3;
  color: THREE.Color;
}

/**
 * Groups vertices of a merged FestiveBulbs_* geometry into connected bulb spheres
 * via union-find over coincident positions + triangle edges, assigns each bulb
 * a vibrant color from CHRISTMAS_BULB_PALETTE into a `color` BufferAttribute,
 * and returns local-space bulb centroids + colors for crisp point-light sprites.
 */
function applyMultiColorFestiveBulbs(
  mesh: THREE.Mesh,
  palette: readonly number[] = CHRISTMAS_BULB_PALETTE
): FestiveBulbLocalSample[] {
  const geom = mesh.geometry;
  const pos = geom.getAttribute('position');
  if (!pos || pos.count === 0) return [];

  const n = pos.count;
  const parent = new Int32Array(n).fill(-1);
  const find = (x: number): number => {
    let r = x;
    while (parent[r] >= 0) r = parent[r];
    let cur = x;
    while (cur !== r) {
      const nxt = parent[cur];
      parent[cur] = r;
      cur = nxt;
    }
    return r;
  };
  const union = (a: number, b: number): void => {
    let ra = find(a);
    let rb = find(b);
    if (ra === rb) return;
    if (parent[ra] > parent[rb]) {
      const tmp = ra;
      ra = rb;
      rb = tmp;
    }
    parent[ra] += parent[rb];
    parent[rb] = ra;
  };

  // Merge coincident/UV-seam vertices first (quantized to ~0.2mm in local space)
  const posKeyToVert = new Map<string, number>();
  for (let i = 0; i < n; i++) {
    const k = `${Math.round(pos.getX(i) * 5000)}_${Math.round(pos.getY(i) * 5000)}_${Math.round(pos.getZ(i) * 5000)}`;
    const existing = posKeyToVert.get(k);
    if (existing !== undefined) union(i, existing);
    else posKeyToVert.set(k, i);
  }

  // Merge triangle edges
  const idx = geom.getIndex();
  if (idx) {
    const arr = idx.array;
    for (let i = 0; i + 2 < arr.length; i += 3) {
      union(arr[i], arr[i + 1]);
      union(arr[i + 1], arr[i + 2]);
    }
  } else {
    for (let i = 0; i + 2 < n; i += 3) {
      union(i, i + 1);
      union(i + 1, i + 2);
    }
  }

  // Compute component centroids and sort spatially so neighboring bulbs alternate colors cleanly
  interface BulbComp {
    root: number;
    cx: number;
    cy: number;
    cz: number;
    count: number;
  }
  const compMap = new Map<number, BulbComp>();
  for (let i = 0; i < n; i++) {
    const r = find(i);
    let c = compMap.get(r);
    if (!c) {
      c = { root: r, cx: 0, cy: 0, cz: 0, count: 0 };
      compMap.set(r, c);
    }
    c.cx += pos.getX(i);
    c.cy += pos.getY(i);
    c.cz += pos.getZ(i);
    c.count++;
  }

  const comps = [...compMap.values()];
  for (const c of comps) {
    c.cx /= c.count;
    c.cy /= c.count;
    c.cz /= c.count;
  }
  comps.sort((a, b) => a.cx + a.cz + a.cy * 0.35 - (b.cx + b.cz + b.cy * 0.35));

  const paletteColors = palette.map((hex) => new THREE.Color(hex));
  const rootToColor = new Map<number, THREE.Color>();
  for (let i = 0; i < comps.length; i++) {
    rootToColor.set(comps[i].root, paletteColors[i % paletteColors.length]);
  }

  const colors = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) {
    const col = rootToColor.get(find(i))!;
    colors[i * 3] = col.r;
    colors[i * 3 + 1] = col.g;
    colors[i * 3 + 2] = col.b;
  }
  geom.setAttribute('color', new THREE.BufferAttribute(colors, 3));
  return comps.map((c) => ({
    local: [c.cx, c.cy, c.cz],
    color: rootToColor.get(c.root)!,
  }));
}

interface SlicedSample {
  along: number;
  x: number;
  y: number;
  z: number;
}

type LightPoint3 = [number, number, number];

function resampleSilhouetteSegments(
  samples: SlicedSample[],
  spacing: number,
  maxJumpY: number,
  maxGapAlong: number
): LightPoint3[][] {
  const segs: SlicedSample[][] = [];
  let cur: SlicedSample[] = [];
  for (const s of samples) {
    if (cur.length > 0) {
      const prev = cur[cur.length - 1];
      if (Math.abs(s.along - prev.along) > maxGapAlong || Math.abs(s.y - prev.y) > maxJumpY) {
        if (cur.length >= 2) segs.push(cur);
        cur = [];
      }
    }
    cur.push(s);
  }
  if (cur.length >= 2) segs.push(cur);

  const strips: LightPoint3[][] = [];
  for (const seg of segs) {
    const pts: LightPoint3[] = [[seg[0].x, seg[0].y, seg[0].z]];
    let accum = 0;
    for (let i = 1; i < seg.length; i++) {
      const a = seg[i - 1];
      const b = seg[i];
      // Resample using (along, y) arc length so minor depth steps don't distort spacing
      const da = b.along - a.along;
      const dy = b.y - a.y;
      const len = Math.hypot(da, dy);
      if (len < 1e-5) continue;
      let t = spacing - accum;
      while (t <= len + 1e-5) {
        const f = Math.min(1, t / len);
        pts.push([a.x + (b.x - a.x) * f, a.y + (b.y - a.y) * f, a.z + (b.z - a.z) * f]);
        t += spacing;
      }
      accum = (accum + len) % spacing;
    }
    if (pts.length >= 2) strips.push(pts);
  }
  return strips;
}

/**
 * Extracts real roofline, gable, pediment, storefront cornice, and turret-eave light strips
 * directly from a loaded building row's Three.js geometry in world space.
 */
function extractRowSilhouetteStrips(
  root: THREE.Object3D,
  frontAnchorX: number,
  frontAnchorZ: number,
  alongAxis: 'x' | 'z',
  outX: number,
  outZ: number,
  spacing = LIGHT_SPACING
): LightPoint3[][] {
  root.updateMatrixWorld(true);

  // Store front-band triangles in a flat array [ax,ay,az, bx,by,bz, cx,cy,cz, ...]
  const triCoords: number[] = [];
  const domeVerts: LightPoint3[] = [];
  let minAlong = Infinity;
  let maxAlong = -Infinity;

  root.traverse((obj) => {
    if (!(obj as THREE.Mesh).isMesh) return;
    const mesh = obj as THREE.Mesh;
    const matNames = (Array.isArray(mesh.material) ? mesh.material : [mesh.material])
      .map((m) => (m?.name ?? '').toLowerCase())
      .join(' ');
    if (mesh.name.includes('Festive') || matNames.includes('festive')) return;

    const pos = mesh.geometry.getAttribute('position');
    if (!pos || pos.count === 0) return;

    const m = mesh.matrixWorld.elements;
    const m0 = m[0], m1 = m[1], m2 = m[2];
    const m4 = m[4], m5 = m[5], m6 = m[6];
    const m8 = m[8], m9 = m[9], m10 = m[10];
    const m12 = m[12], m13 = m[13], m14 = m[14];

    const worldPos = new Float32Array(pos.count * 3);
    const isDome = matNames.includes('dome');
    for (let i = 0; i < pos.count; i++) {
      const lx = pos.getX(i);
      const ly = pos.getY(i);
      const lz = pos.getZ(i);
      const wx = m0 * lx + m4 * ly + m8 * lz + m12;
      const wy = m1 * lx + m5 * ly + m9 * lz + m13;
      const wz = m2 * lx + m6 * ly + m10 * lz + m14;
      worldPos[i * 3] = wx;
      worldPos[i * 3 + 1] = wy;
      worldPos[i * 3 + 2] = wz;
      const al = alongAxis === 'x' ? wx : wz;
      if (al < minAlong) minAlong = al;
      if (al > maxAlong) maxAlong = al;
      if (isDome) domeVerts.push([wx, wy, wz]);
    }

    const idx = mesh.geometry.getIndex();
    const triCount = idx ? Math.floor(idx.count / 3) : Math.floor(pos.count / 3);
    const idxArr = idx ? idx.array : null;
    for (let t = 0; t < triCount; t++) {
      const i0 = idxArr ? idxArr[t * 3] : t * 3;
      const i1 = idxArr ? idxArr[t * 3 + 1] : t * 3 + 1;
      const i2 = idxArr ? idxArr[t * 3 + 2] : t * 3 + 2;

      const ax = worldPos[i0 * 3], ay = worldPos[i0 * 3 + 1], az = worldPos[i0 * 3 + 2];
      const bx = worldPos[i1 * 3], by = worldPos[i1 * 3 + 1], bz = worldPos[i1 * 3 + 2];
      const cx = worldPos[i2 * 3], cy = worldPos[i2 * 3 + 1], cz = worldPos[i2 * 3 + 2];

      const d0 = (ax - frontAnchorX) * outX + (az - frontAnchorZ) * outZ;
      const d1 = (bx - frontAnchorX) * outX + (bz - frontAnchorZ) * outZ;
      const d2 = (cx - frontAnchorX) * outX + (cz - frontAnchorZ) * outZ;
      if (Math.min(d0, d1, d2) > 0.55 || Math.max(d0, d1, d2) < -1.35) continue;

      triCoords.push(ax, ay, az, bx, by, bz, cx, cy, cz);
    }
  });

  if (!Number.isFinite(minAlong) || triCoords.length === 0) return [];

  // Slice front-band triangles every 0.20m along the street axis
  const roofRaw: SlicedSample[] = [];

  for (let al = minAlong + 0.05; al <= maxAlong - 0.05; al += 0.2) {
    let bestRoofY = -Infinity;
    let bestRoof: SlicedSample | null = null;

    for (let k = 0; k < triCoords.length; k += 9) {
      const ax = triCoords[k], ay = triCoords[k + 1], az = triCoords[k + 2];
      const bx = triCoords[k + 3], by = triCoords[k + 4], bz = triCoords[k + 5];
      const cx = triCoords[k + 6], cy = triCoords[k + 7], cz = triCoords[k + 8];

      const a0 = alongAxis === 'x' ? ax : az;
      const a1 = alongAxis === 'x' ? bx : bz;
      const a2 = alongAxis === 'x' ? cx : cz;
      if (al < Math.min(a0, a1, a2) - 1e-4 || al > Math.max(a0, a1, a2) + 1e-4) continue;

      for (let e = 0; e < 3; e++) {
        const px = e === 0 ? ax : e === 1 ? bx : cx;
        const py = e === 0 ? ay : e === 1 ? by : cy;
        const pz = e === 0 ? az : e === 1 ? bz : cz;
        const pa = e === 0 ? a0 : e === 1 ? a1 : a2;

        const qx = e === 0 ? bx : e === 1 ? cx : ax;
        const qy = e === 0 ? by : e === 1 ? cy : ay;
        const qz = e === 0 ? bz : e === 1 ? cz : az;
        const qa = e === 0 ? a1 : e === 1 ? a2 : a0;

        const da = qa - pa;
        if (Math.abs(da) < 1e-6) continue;
        const u = (al - pa) / da;
        if (u < -1e-4 || u > 1 + 1e-4) continue;
        const uc = u < 0 ? 0 : u > 1 ? 1 : u;

        const wx = px + (qx - px) * uc;
        const wy = py + (qy - py) * uc;
        const wz = pz + (qz - pz) * uc;
        const depth = (wx - frontAnchorX) * outX + (wz - frontAnchorZ) * outZ;

        if (depth >= -1.25 && depth <= 0.48 && wy >= 4.5 && wy > bestRoofY) {
          bestRoofY = wy;
          bestRoof = { along: al, x: wx - outX * 0.1, y: wy + 0.06, z: wz - outZ * 0.1 };
        }
      }
    }

    if (bestRoof) roofRaw.push(bestRoof);
  }

  // Light 3-point median Y filter to clean single-slice spikes while keeping real gables/steps
  const roofSmoothed: SlicedSample[] = roofRaw.map((s, idx) => {
    if (idx === 0 || idx === roofRaw.length - 1) return s;
    const prev = roofRaw[idx - 1];
    const next = roofRaw[idx + 1];
    if (Math.abs(s.along - prev.along) > 0.35 || Math.abs(next.along - s.along) > 0.35) return s;
    const ys = [prev.y, s.y, next.y].sort((a, b) => a - b);
    return { along: s.along, x: s.x, y: ys[1], z: s.z };
  });

  const strips: LightPoint3[][] = [
    ...resampleSilhouetteSegments(roofSmoothed, spacing, 0.75, 0.55),
  ];

  const pushVerticalDropStrip = (x: number, yTop: number, yBottom: number, z: number): void => {
    if (yTop - yBottom < spacing * 1.5) return;
    const pts: LightPoint3[] = [];
    for (let y = yTop; y >= yBottom - 1e-4; y -= spacing) {
      pts.push([x, y, z]);
    }
    if (pts.length >= 2) strips.push(pts);
  };

  // Vertical string lights along roof height steps and outer building corners
  for (let i = 1; i < roofSmoothed.length; i++) {
    const prev = roofSmoothed[i - 1];
    const cur = roofSmoothed[i];
    if (Math.abs(cur.along - prev.along) <= 0.55 && Math.abs(cur.y - prev.y) > 0.75) {
      const taller = cur.y >= prev.y ? cur : prev;
      pushVerticalDropStrip(taller.x, Math.max(prev.y, cur.y), Math.min(prev.y, cur.y), taller.z);
    }
  }
  if (roofSmoothed.length >= 2) {
    for (const endPt of [roofSmoothed[0], roofSmoothed[roofSmoothed.length - 1]]) {
      if (endPt.y > 3.9) {
        pushVerticalDropStrip(endPt.x, endPt.y, 3.6, endPt.z);
      }
    }
  }

  // Cluster /mat/dome vertices (corner turrets) and add arena-facing circular eave rings
  if (domeVerts.length > 0) {
    const clusters: LightPoint3[][] = [];
    for (const dv of domeVerts) {
      let target: LightPoint3[] | null = null;
      for (const cl of clusters) {
        const dx = dv[0] - cl[0][0];
        const dz = dv[2] - cl[0][2];
        if (dx * dx + dz * dz < 16) {
          target = cl;
          break;
        }
      }
      if (target) target.push(dv);
      else clusters.push([dv]);
    }

    for (const cl of clusters) {
      let minX = Infinity, maxX = -Infinity, minY = Infinity, minZ = Infinity, maxZ = -Infinity;
      for (const [x, y, z] of cl) {
        if (x < minX) minX = x;
        if (x > maxX) maxX = x;
        if (y < minY) minY = y;
        if (z < minZ) minZ = z;
        if (z > maxZ) maxZ = z;
      }
      const cx = (minX + maxX) * 0.5;
      const cz = (minZ + maxZ) * 0.5;
      const radius = Math.max(0.5, (maxX - minX + (maxZ - minZ)) * 0.25) + 0.06;
      const ringY = minY + 0.05;
      // Arena-facing angle from turret center toward origin (0, 0)
      const arenaAng = Math.atan2(-cz, -cx);
      const halfArc = Math.PI * 0.62;
      const steps = Math.max(6, Math.round((2 * halfArc * radius) / spacing));
      const arcPts: LightPoint3[] = [];
      for (let i = 0; i <= steps; i++) {
        const ang = arenaAng - halfArc + (2 * halfArc * i) / steps;
        arcPts.push([cx + Math.cos(ang) * radius, ringY, cz + Math.sin(ang) * radius]);
      }
      strips.push(arcPts);
    }
  }

  return strips;
}

function createChristmasSilhouetteLights(
  strips: LightPoint3[][],
  wreathBulbPoints: FestiveBulbWorldSample[],
  bank: TownMaterialBank,
  useMobileLods = false
): THREE.Points {
  let totalPts = wreathBulbPoints.length;
  for (const s of strips) totalPts += s.length;

  const positions = new Float32Array(totalPts * 3);
  const colors = new Float32Array(totalPts * 3);
  const phases = new Float32Array(totalPts);
  const patternColors = SILHOUETTE_LIGHT_PATTERN.map((hex) => new THREE.Color(hex));

  let idx = 0;
  for (let sIdx = 0; sIdx < strips.length; sIdx++) {
    const strip = strips[sIdx];
    const colorOffset = sIdx % patternColors.length;
    for (let i = 0; i < strip.length; i++) {
      const pt = strip[i];
      positions[idx * 3] = pt[0];
      positions[idx * 3 + 1] = pt[1];
      positions[idx * 3 + 2] = pt[2];

      const col = patternColors[(i + colorOffset) % patternColors.length];
      colors[idx * 3] = col.r;
      colors[idx * 3 + 1] = col.g;
      colors[idx * 3 + 2] = col.b;

      // Golden-ratio quasi-random phase in [0, 1) for organic twinkle
      phases[idx] = (idx * 0.61803398875 + sIdx * 0.173) % 1.0;
      idx++;
    }
  }

  for (let wIdx = 0; wIdx < wreathBulbPoints.length; wIdx++) {
    const wb = wreathBulbPoints[wIdx];
    positions[idx * 3] = wb.pos[0];
    positions[idx * 3 + 1] = wb.pos[1];
    positions[idx * 3 + 2] = wb.pos[2];

    colors[idx * 3] = wb.color.r;
    colors[idx * 3 + 1] = wb.color.g;
    colors[idx * 3 + 2] = wb.color.b;

    phases[idx] = (idx * 0.61803398875 + wIdx * 0.271) % 1.0;
    idx++;
  }

  const geom = new THREE.BufferGeometry();
  geom.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  geom.setAttribute('aColor', new THREE.BufferAttribute(colors, 3));
  geom.setAttribute('aPhase', new THREE.BufferAttribute(phases, 1));

  const dpr = typeof window !== 'undefined' ? Math.min(window.devicePixelRatio || 1, 2) : 1;
  const maxPointPx = useMobileLods ? '11.0 * uPixelRatio' : '16.0 * uPixelRatio';
  const mat = new THREE.ShaderMaterial({
    name: 'mat_christmas_silhouette_lights',
    transparent: true,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
    toneMapped: false,
    uniforms: {
      uGlow: bank.windowGlowUniform,
      uTime: bank.christmasTimeUniform,
      uPixelRatio: { value: dpr },
    },
    vertexShader: `
      attribute vec3 aColor;
      attribute float aPhase;
      uniform float uGlow;
      uniform float uTime;
      uniform float uPixelRatio;
      varying vec3 vColor;
      varying float vTwinkle;
      varying float vGlowAlpha;

      void main() {
        vColor = aColor;
        float activeGlow = smoothstep(0.32, 0.85, uGlow);
        vGlowAlpha = activeGlow;

        float speed = 2.0 + 0.85 * fract(aPhase * 1.73);
        float wave = 0.5 + 0.5 * sin(uTime * speed + aPhase * 6.2831853);
        vTwinkle = 0.88 + 0.16 * wave * wave;

        vec4 mvPosition = modelViewMatrix * vec4(position, 1.0);
        gl_Position = projectionMatrix * mvPosition;
        float dist = max(-mvPosition.z, 1.0);
        float baseSize = mix(0.0, 20.0, activeGlow);
        float px = (baseSize * uPixelRatio * (26.0 / dist)) * (0.94 + 0.10 * wave);
        gl_PointSize = activeGlow > 0.001 ? clamp(px, 6.0 * uPixelRatio, ${maxPointPx}) : 0.0;
      }
    `,
    fragmentShader: `
      varying vec3 vColor;
      varying float vTwinkle;
      varying float vGlowAlpha;

      void main() {
        if (vGlowAlpha <= 0.001) discard;
        vec2 uv = gl_PointCoord - 0.5;
        float d = length(uv) * 2.0;
        if (d > 1.0) discard;

        float bulb = smoothstep(0.36, 0.12, d);
        float halo = pow(1.0 - d, 2.8) * 0.52;
        float hot = exp(-d * d * 26.0) * 0.65;
        vec3 col = (vColor * (bulb * 0.95 + halo) + vec3(1.0, 0.97, 0.88) * hot) * vTwinkle * vGlowAlpha;
        float alpha = clamp((bulb + halo) * vGlowAlpha, 0.0, 1.0);
        gl_FragColor = vec4(col, alpha);
      }
    `,
  });

  const points = new THREE.Points(geom, mat);
  points.name = 'ChristmasSilhouetteLights';
  points.frustumCulled = false;
  return points;
}

export interface TownBuildResult {
  group: THREE.Group;
  townSnowUniforms: SnowShaderUniforms;
  christmasLights: THREE.Points;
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
    color: 0xffffff,
    vertexColors: true,
    emissive: new THREE.Color(0xffffff),
    emissiveIntensity: 0.55 + bank.windowGlowUniform.value * 1.4,
    roughness: 0.25,
    metalness: 0.0,
  });
  festiveBulbsMat.customProgramCacheKey = () => 'festive_bulbs_vc_v1';
  festiveBulbsMat.onBeforeCompile = (shader) => {
    shader.uniforms.uBulbGlow = bank.windowGlowUniform;
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', '#include <common>\nuniform float uBulbGlow;')
      .replace(
        '#include <emissivemap_fragment>',
        `#include <emissivemap_fragment>
#ifdef USE_COLOR
  float bulbNight = smoothstep(0.22, 0.72, uBulbGlow);
  totalEmissiveRadiance *= vColor * (0.04 + 0.96 * bulbNight);
#endif`
      );
  };
  bank.uvBuildingMaterials.push(festiveBulbsMat);

  const rowPlacements: Array<{
    file: string;
    x: number;
    z: number;
    rotY: number;
    castShadow: boolean;
    uvKey?: 'west' | 'east' | 'north';
    alongAxis: 'x' | 'z';
    outX: number;
    outZ: number;
    frontAnchorX: number;
    frontAnchorZ: number;
    fp: [number, number, number, number];
  }> = [
    { file: 'row_west_uv.glb', x: -TOWN.FRONT, z: 0, rotY: -Math.PI * 0.5, castShadow: true, uvKey: 'west', alongAxis: 'z', outX: -1, outZ: 0, frontAnchorX: -TOWN.FRONT, frontAnchorZ: 0, fp: [-31.5, -TOWN.FRONT, -13.1, 13.9] },
    { file: 'row_east_uv.glb', x: TOWN.FRONT, z: 0, rotY: Math.PI * 0.5, castShadow: true, uvKey: 'east', alongAxis: 'z', outX: 1, outZ: 0, frontAnchorX: TOWN.FRONT, frontAnchorZ: 0, fp: [TOWN.FRONT, 31.5, -13.1, 13.9] },
    { file: 'row_north_uv.glb', x: 0, z: TOWN.FRONT, rotY: 0, castShadow: true, uvKey: 'north', alongAxis: 'x', outX: 0, outZ: 1, frontAnchorX: 0, frontAnchorZ: TOWN.FRONT, fp: [-13.1, 13.1, TOWN.FRONT, 31.0] },
    {
      file: 'strip_main_street.glb',
      x: TOWN.FRONT + 16.3,
      z: TOWN.FRONT,
      rotY: 0,
      castShadow: false,
      alongAxis: 'x',
      outX: 0,
      outZ: 1,
      frontAnchorX: TOWN.FRONT + 16.3,
      frontAnchorZ: TOWN.FRONT,
      fp: [TOWN.FRONT, TOWN.FRONT + 33.2, TOWN.FRONT, TOWN.FRONT + 9.6],
    },
    {
      file: 'strip_main_street.glb',
      x: -(TOWN.FRONT + 16.3),
      z: TOWN.FRONT,
      rotY: 0,
      castShadow: false,
      alongAxis: 'x',
      outX: 0,
      outZ: 1,
      frontAnchorX: -(TOWN.FRONT + 16.3),
      frontAnchorZ: TOWN.FRONT,
      fp: [-(TOWN.FRONT + 33.2), -TOWN.FRONT, TOWN.FRONT, TOWN.FRONT + 9.6],
    },
  ];

  const lampFile = useMobileLods ? 'lamppost_festive_lod.glb' : 'lamppost_festive.glb';
  const lampAssetsPromise = Promise.all([
    loader.loadAsync(`./assets/props/${lampFile}`),
    loadGltfTex(texLoader, './assets/props/tex/lamppost_basecolor.webp', true),
    loadGltfTex(texLoader, './assets/props/tex/lamppost_orm.webp', false),
    loadGltfTex(texLoader, './assets/props/tex/lamppost_emissive.webp', true),
    fetch('./assets/props/lamppost_bulbs.json')
      .then((r) => (r.ok ? (r.json() as Promise<Array<[number, number, number]>>) : []))
      .catch(() => [] as Array<[number, number, number]>),
  ]);

  const footprints: Array<[number, number, number, number]> = [];
  const rowResults = await Promise.all(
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
      const bulbMeshes: Array<{ mesh: THREE.Mesh; samples: FestiveBulbLocalSample[] }> = [];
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
              const samples = applyMultiColorFestiveBulbs(mesh);
              bulbMeshes.push({ mesh, samples });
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
      root.updateMatrixWorld(true);
      const wreathBulbs: FestiveBulbWorldSample[] = [];
      const tmpBulbVec = new THREE.Vector3();
      for (const bm of bulbMeshes) {
        for (const s of bm.samples) {
          tmpBulbVec.set(s.local[0], s.local[1], s.local[2]).applyMatrix4(bm.mesh.matrixWorld);
          wreathBulbs.push({
            pos: [
              tmpBulbVec.x - p.outX * 0.05,
              tmpBulbVec.y + 0.02,
              tmpBulbVec.z - p.outZ * 0.05,
            ],
            color: s.color,
          });
        }
      }
      const silhouetteSpacing = useMobileLods ? 0.58 : LIGHT_SPACING;
      footprints.push(p.fp);
      return {
        strips: extractRowSilhouetteStrips(
          root,
          p.frontAnchorX,
          p.frontAnchorZ,
          p.alongAxis,
          p.outX,
          p.outZ,
          silhouetteSpacing
        ),
        wreathBulbs,
      };
    })
  );
  const silhouetteStrips: LightPoint3[][] = rowResults.flatMap((r) => r.strips);
  const wreathBulbPoints: FestiveBulbWorldSample[] = rowResults.flatMap((r) => r.wreathBulbs);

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

  // 4 Corner festive Georgetown lamps (Pixal3D asset, instanced in 1 draw call)
  const [lampGltf, lampAlbedoTex, lampOrmTex, lampEmissiveTex, lampBulbCoords] = await lampAssetsPromise;
  lampGltf.scene.updateMatrixWorld(true);
  const unpackFloatAttr = (
    attr: THREE.BufferAttribute | THREE.InterleavedBufferAttribute,
    itemSize: 2 | 3
  ): THREE.BufferAttribute => {
    const out = new Float32Array(attr.count * itemSize);
    for (let i = 0; i < attr.count; i++) {
      out[i * itemSize] = attr.getX(i);
      out[i * itemSize + 1] = attr.getY(i);
      if (itemSize === 3) out[i * 3 + 2] = attr.getZ(i);
    }
    return new THREE.BufferAttribute(out, itemSize);
  };
  let lampGeo: THREE.BufferGeometry | null = null;
  lampGltf.scene.traverse((obj) => {
    if (!lampGeo && (obj as THREE.Mesh).isMesh) {
      const m = obj as THREE.Mesh;
      const g = new THREE.BufferGeometry();
      if (m.geometry.index) g.setIndex(m.geometry.index.clone());
      const posAttr = m.geometry.getAttribute('position');
      if (posAttr) g.setAttribute('position', unpackFloatAttr(posAttr, 3));
      const uvAttr = m.geometry.getAttribute('uv');
      if (uvAttr) g.setAttribute('uv', unpackFloatAttr(uvAttr, 2));
      const normAttr = m.geometry.getAttribute('normal');
      if (normAttr) g.setAttribute('normal', unpackFloatAttr(normAttr, 3));
      g.applyMatrix4(m.matrixWorld);
      if (!g.getAttribute('normal')) g.computeVertexNormals();
      g.computeBoundingBox();
      g.computeBoundingSphere();
      lampGeo = g;
    }
  });
  if (lampGeo) {
    const lampMat = new THREE.MeshStandardMaterial({
      name: 'mat_festive_bulbs_lamppost',
      map: lampAlbedoTex,
      roughnessMap: lampOrmTex,
      metalnessMap: lampOrmTex,
      roughness: 1.0,
      metalness: 1.0,
      emissive: new THREE.Color(0xffffff),
      emissiveMap: lampEmissiveTex,
      emissiveIntensity: 0.55 + bank.windowGlowUniform.value * 1.4,
      envMapIntensity: 0.55,
    });
    bank.uvBuildingMaterials.push(lampMat);

    const lampInst = new THREE.InstancedMesh(lampGeo, lampMat, 4);
    lampInst.name = 'FestiveLampposts_Instanced';
    lampInst.castShadow = !useMobileLods;
    lampInst.receiveShadow = true;
    lampInst.frustumCulled = false;

    const lampC = TOWN.F0 + 1.85;
    const lampPaletteColors = SILHOUETTE_LIGHT_PATTERN.map((hex) => new THREE.Color(hex));
    const lampDummy = new THREE.Object3D();
    const tmpLampVec = new THREE.Vector3();
    let instIdx = 0;
    for (const sx of [-1, 1]) {
      for (const sz of [-1, 1]) {
        lampDummy.position.set(sx * lampC, TOWN.SIDEWALK_TOP, sz * lampC);
        lampDummy.rotation.set(0, sx * 0.28, 0);
        lampDummy.scale.set(1, 1, 1);
        lampDummy.updateMatrix();
        lampInst.setMatrixAt(instIdx++, lampDummy.matrix);

        for (let b = 0; b < lampBulbCoords.length; b++) {
          const pt = lampBulbCoords[b];
          tmpLampVec.set(pt[0], pt[1], pt[2]).applyMatrix4(lampDummy.matrix);
          wreathBulbPoints.push({
            pos: [tmpLampVec.x, tmpLampVec.y, tmpLampVec.z],
            color: lampPaletteColors[b % lampPaletteColors.length],
          });
        }
      }
    }
    lampInst.instanceMatrix.needsUpdate = true;
    group.add(lampInst);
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
  const christmasLights = createChristmasSilhouetteLights(silhouetteStrips, wreathBulbPoints, bank, useMobileLods);
  group.add(christmasLights);
  return { group, townSnowUniforms, christmasLights };
}
