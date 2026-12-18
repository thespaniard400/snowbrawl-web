import * as THREE from 'three';
import { SnowFieldSim } from '../sim/snowField';

export interface SnowShaderUniforms {
  uPillowSize: { value: number };
  uPillowDepth: { value: number };
  uSmallSize: { value: number };
  uSmallDepth: { value: number };
  uSnowColor: { value: THREE.Color };
  uHollowTint: { value: THREE.Color };
  uDecalMap: { value: THREE.Texture };
  uUseDecal: { value: number };
  uSnowTile: { value: THREE.Texture };
}

export const SNOW_TILE_PERIOD = 6;
let cachedSnowTileTex: THREE.DataTexture | null = null;

function snowTileHash2(ix: number, iy: number): [number, number] {
  let x = ix * 0.1031;
  let y = iy * 0.103;
  let z = ix * 0.0973;
  x = x - Math.floor(x);
  y = y - Math.floor(y);
  z = z - Math.floor(z);
  const d = x * (y + 33.33) + y * (z + 33.33) + z * (x + 33.33);
  x += d;
  y += d;
  z += d;
  const rx = (x + y) * z;
  const ry = (y + z) * x;
  return [rx - Math.floor(rx), ry - Math.floor(ry)];
}

/**
 * Generates a 128x128 seamless toroidal Voronoi snow-pillow DataTexture once at startup:
 *   R, G = cell-space dh/dx, dh/dz packed from [-4, +4] -> [0, 1]
 *   B    = smooth pillow height in [0, 1]
 * Replaces 72 per-pixel exp()/sqrt() Voronoi calls with 2 cheap texture lookups.
 */
export function getSnowPillowTileTexture(): THREE.DataTexture {
  if (cachedSnowTileTex) return cachedSnowTileTex;

  const res = 128;
  const period = SNOW_TILE_PERIOD;
  const hGrid = new Float32Array(res * res);

  for (let py = 0; py < res; py++) {
    const qy = ((py + 0.5) / res) * period;
    const iy = Math.floor(qy);
    const fy = qy - iy;
    for (let px = 0; px < res; px++) {
      const qx = ((px + 0.5) / res) * period;
      const ix = Math.floor(qx);
      const fx = qx - ix;
      let s = 0;
      for (let dy = -1; dy <= 1; dy++) {
        const cy = (((iy + dy) % period) + period) % period;
        for (let dx = -1; dx <= 1; dx++) {
          const cx = (((ix + dx) % period) + period) % period;
          const [hx, hy] = snowTileHash2(cx, cy);
          const ox = 0.1 + 0.8 * hx;
          const oy = 0.1 + 0.8 * hy;
          const rx = dx + ox - fx;
          const ry = dy + oy - fy;
          s += Math.exp(-7.0 * Math.hypot(rx, ry));
        }
      }
      const dist = -Math.log(Math.max(s, 1e-6)) / 7.0;
      hGrid[py * res + px] = Math.max(0, Math.min(1, 1.0 - 2.2 * dist * dist));
    }
  }

  const epsCell = period / res;
  const data = new Uint8Array(res * res * 4);
  for (let py = 0; py < res; py++) {
    const ym = (py - 1 + res) % res;
    const yp = (py + 1) % res;
    for (let px = 0; px < res; px++) {
      const xm = (px - 1 + res) % res;
      const xp = (px + 1) % res;
      const idx = py * res + px;
      const gx = (hGrid[py * res + xp] - hGrid[py * res + xm]) / (2 * epsCell);
      const gz = (hGrid[yp * res + px] - hGrid[ym * res + px]) / (2 * epsCell);
      const h = hGrid[idx];
      data[idx * 4] = Math.round(Math.max(0, Math.min(1, (gx / 4.0) * 0.5 + 0.5)) * 255);
      data[idx * 4 + 1] = Math.round(Math.max(0, Math.min(1, (gz / 4.0) * 0.5 + 0.5)) * 255);
      data[idx * 4 + 2] = Math.round(h * 255);
      data[idx * 4 + 3] = 255;
    }
  }

  const tex = new THREE.DataTexture(data, res, res, THREE.RGBAFormat);
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.minFilter = THREE.LinearMipmapLinearFilter;
  tex.magFilter = THREE.LinearFilter;
  tex.generateMipmaps = true;
  tex.colorSpace = THREE.NoColorSpace;
  tex.flipY = false;
  tex.needsUpdate = true;
  cachedSnowTileTex = tex;
  return tex;
}

/**
 * 1024x1024 snow decal overlay (boot prints + carved snow-menu words) projected across [-F, +F].
 * Replaces Unreal's deferred decals (M_BootPrint, M_SnowText) with zero extra draw calls.
 */
export class SnowDecalOverlay {
  readonly canvas: HTMLCanvasElement;
  readonly ctx: CanvasRenderingContext2D;
  readonly texture: THREE.CanvasTexture;
  private readonly size = 1024;
  private readonly halfExtent: number;
  private dirty = false;

  constructor(halfExtent = 12.32) {
    this.halfExtent = halfExtent;
    this.canvas = document.createElement('canvas');
    this.canvas.width = this.size;
    this.canvas.height = this.size;
    const ctx = this.canvas.getContext('2d');
    if (!ctx) throw new Error('2D canvas unavailable for SnowDecalOverlay');
    this.ctx = ctx;
    this.texture = new THREE.CanvasTexture(this.canvas);
    this.texture.colorSpace = THREE.SRGBColorSpace;
    this.texture.minFilter = THREE.LinearMipmapLinearFilter;
    this.texture.magFilter = THREE.LinearFilter;
    this.texture.anisotropy = 4;
  }

  clear(): void {
    this.ctx.clearRect(0, 0, this.size, this.size);
    this.dirty = true;
  }

  /**
   * Stamp an alternating left/right boot print at world (wx, wz).
   * Matches M_BootPrint proportions (~0.34m x 0.21m).
   */
  stampBootPrint(wx: number, wz: number, yawRad: number, isLeft: boolean, strength = 0.65): void {
    const u = (wx + this.halfExtent) / (2 * this.halfExtent);
    const v = (wz + this.halfExtent) / (2 * this.halfExtent);
    if (u < 0 || u > 1 || v < 0 || v > 1) return;

    const px = u * this.size;
    const py = v * this.size;
    const pxPerM = this.size / (2 * this.halfExtent);
    const lenPx = 0.34 * pxPerM;
    const widPx = 0.21 * pxPerM;

    const ctx = this.ctx;
    ctx.save();
    ctx.translate(px, py);
    ctx.rotate(yawRad + (isLeft ? -0.12 : 0.12));
    ctx.globalAlpha = strength;

    // Soft packed-snow shadow print (toe pad + heel + tread)
    ctx.fillStyle = '#5c6e8f';
    // Toe pad
    ctx.beginPath();
    ctx.ellipse(lenPx * 0.16, 0, lenPx * 0.28, widPx * 0.38, 0, 0, Math.PI * 2);
    ctx.fill();
    // Heel pad
    ctx.beginPath();
    ctx.ellipse(-lenPx * 0.24, 0, lenPx * 0.16, widPx * 0.31, 0, 0, Math.PI * 2);
    ctx.fill();

    // Subtle tread bars
    ctx.fillStyle = '#7b8eb0';
    for (let i = -1; i <= 2; i++) {
      ctx.fillRect(i * (lenPx * 0.11), -widPx * 0.22, lenPx * 0.04, widPx * 0.44);
    }
    ctx.restore();
    this.dirty = true;
  }

  /**
   * Stamp a continuous snow-slide trail segment between (prevX, prevZ) and (wx, wz)
   * with cool-blue recessed trough and subtle compacted snow ridges.
   */
  stampSlideTrail(prevX: number, prevZ: number, wx: number, wz: number, worldRadius: number): void {
    const u0 = (prevX + this.halfExtent) / (2 * this.halfExtent);
    const v0 = (prevZ + this.halfExtent) / (2 * this.halfExtent);
    const u1 = (wx + this.halfExtent) / (2 * this.halfExtent);
    const v1 = (wz + this.halfExtent) / (2 * this.halfExtent);
    if ((u0 < 0 || u0 > 1 || v0 < 0 || v0 > 1) && (u1 < 0 || u1 > 1 || v1 < 0 || v1 > 1)) return;

    const px0 = u0 * this.size;
    const py0 = v0 * this.size;
    const px1 = u1 * this.size;
    const py1 = v1 * this.size;
    const pxPerM = this.size / (2 * this.halfExtent);
    const radiusPx = Math.max(2.5, worldRadius * pxPerM);

    const ctx = this.ctx;
    ctx.save();
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    // Paint opaque snow-integrated colors so overlapping segments never band/accumulate alpha
    ctx.globalAlpha = 1.0;

    // Outer compacted snow edge
    ctx.strokeStyle = '#cad8ee';
    ctx.lineWidth = radiusPx * 1.95;
    ctx.beginPath();
    ctx.moveTo(px0, py0);
    ctx.lineTo(px1, py1);
    ctx.stroke();

    // Main cool-blue slide trough
    ctx.strokeStyle = '#a7bce0';
    ctx.lineWidth = radiusPx * 1.42;
    ctx.beginPath();
    ctx.moveTo(px0, py0);
    ctx.lineTo(px1, py1);
    ctx.stroke();

    // Inner center glide rut
    ctx.strokeStyle = '#8fa7d2';
    ctx.lineWidth = radiusPx * 0.66;
    ctx.beginPath();
    ctx.moveTo(px0, py0);
    ctx.lineTo(px1, py1);
    ctx.stroke();

    ctx.restore();
    this.dirty = true;
  }

  /** Stamp an image (e.g., snow menu text WebP) centered at world (wx, wz). */
  stampImage(img: HTMLImageElement, wx: number, wz: number, worldWidth: number, worldHeight: number, alpha = 0.85): void {
    const u = (wx + this.halfExtent) / (2 * this.halfExtent);
    const v = (wz + this.halfExtent) / (2 * this.halfExtent);
    const pxPerM = this.size / (2 * this.halfExtent);
    const pw = worldWidth * pxPerM;
    const ph = worldHeight * pxPerM;
    const px = u * this.size - pw * 0.5;
    const py = v * this.size - ph * 0.5;
    this.ctx.save();
    this.ctx.globalAlpha = alpha;
    this.ctx.drawImage(img, px, py, pw, ph);
    this.ctx.restore();
    this.dirty = true;
  }

  flush(): void {
    if (!this.dirty) return;
    this.dirty = false;
    this.texture.needsUpdate = true;
  }
}

/**
 * Pillowy snow shader matching harness/ue_python/make_snow_field.py (S-45):
 * Dave Hoskins hash + soft Voronoi quilted domes in world XZ + cool blue hollow tint.
 */
export function createSnowFieldMaterial(
  decalTexture: THREE.Texture,
  useDecal: boolean
): { material: THREE.MeshStandardMaterial; uniforms: SnowShaderUniforms } {
  const uniforms: SnowShaderUniforms = {
    uPillowSize: { value: 2.4 }, // 240 uu = 2.40 m
    uPillowDepth: { value: 0.2 }, // 20 uu = 0.20 m
    uSmallSize: { value: 0.85 }, // 85 uu = 0.85 m
    uSmallDepth: { value: 0.03 }, // 3 uu = 0.03 m
    uSnowColor: { value: new THREE.Color(0.9, 0.93, 0.98) },
    uHollowTint: { value: new THREE.Color(0.76, 0.84, 0.97) },
    uDecalMap: { value: decalTexture },
    uUseDecal: { value: useDecal ? 1.0 : 0.0 },
    uSnowTile: { value: getSnowPillowTileTexture() },
  };

  const material = new THREE.MeshStandardMaterial({
    color: 0xffffff,
    roughness: 0.72,
    metalness: 0.0,
    side: THREE.FrontSide,
  });

  material.customProgramCacheKey = () => (useDecal ? 'snow_pillow_decal_v2' : 'snow_pillow_plain_v2');

  material.onBeforeCompile = (shader) => {
    Object.assign(shader.uniforms, uniforms);

    shader.vertexShader = shader.vertexShader
      .replace(
        '#include <common>',
        `#include <common>
varying vec3 vSnowWorldPos;
varying vec3 vSnowWorldNormal;
varying vec2 vSnowFieldUv;`
      )
      .replace(
        '#include <worldpos_vertex>',
        `#include <worldpos_vertex>
vec4 snowWp = vec4(transformed, 1.0);
#ifdef USE_INSTANCING
  snowWp = instanceMatrix * snowWp;
#endif
snowWp = modelMatrix * snowWp;
vSnowWorldPos = snowWp.xyz;
mat3 snowNMat = mat3(modelMatrix);
#ifdef USE_INSTANCING
  snowNMat = snowNMat * mat3(instanceMatrix);
#endif
vSnowWorldNormal = normalize(snowNMat * objectNormal);
vSnowFieldUv = uv;`
      );

    shader.fragmentShader = shader.fragmentShader
      .replace(
        '#include <common>',
        `#include <common>
uniform float uPillowSize;
uniform float uPillowDepth;
uniform float uSmallSize;
uniform float uSmallDepth;
uniform vec3 uSnowColor;
uniform vec3 uHollowTint;
uniform sampler2D uDecalMap;
uniform float uUseDecal;
uniform sampler2D uSnowTile;
varying vec3 vSnowWorldPos;
varying vec3 vSnowWorldNormal;
varying vec2 vSnowFieldUv;

void sampleSnowPillow(vec2 wp, out float hOut, out vec2 gradOut) {
  vec2 uv1 = wp / (max(uPillowSize, 0.05) * 6.0);
  vec2 uv2 = wp / (max(uSmallSize, 0.05) * 6.0) + vec2(0.37, 0.71);
  vec4 t1 = texture2D(uSnowTile, uv1);
  vec4 t2 = texture2D(uSnowTile, uv2);
  hOut = uPillowDepth * t1.b + uSmallDepth * t2.b;
  vec2 g1 = (t1.rg * 2.0 - 1.0) * 4.0 * (uPillowDepth / max(uPillowSize, 0.05));
  vec2 g2 = (t2.rg * 2.0 - 1.0) * 4.0 * (uSmallDepth / max(uSmallSize, 0.05));
  gradOut = g1 + g2;
}`
      )
      .replace(
        '#include <color_fragment>',
        `#include <color_fragment>
float snowH0;
vec2 snowGradXZ;
sampleSnowPillow(vSnowWorldPos.xz, snowH0, snowGradXZ);
float snowPeak = max(uPillowDepth + uSmallDepth, 0.001);
float snowHol = clamp(0.35 + 0.65 * snowH0 / snowPeak, 0.0, 1.0);
vec3 snowBase = mix(uHollowTint, uSnowColor, snowHol);
if (uUseDecal > 0.5 && vSnowFieldUv.x >= 0.0 && vSnowFieldUv.x <= 1.0 && vSnowFieldUv.y >= 0.0 && vSnowFieldUv.y <= 1.0) {
  vec4 decal = texture2D(uDecalMap, vSnowFieldUv);
  snowBase = mix(snowBase, decal.rgb, decal.a);
}
diffuseColor.rgb *= snowBase;`
      )
      .replace(
        '#include <normal_fragment_begin>',
        `#include <normal_fragment_begin>
vec3 snowGrad = vec3(snowGradXZ.x, 0.0, snowGradXZ.y);
vec3 snowNn = length(vSnowWorldNormal) > 1e-4 ? normalize(vSnowWorldNormal) : vec3(0.0, 1.0, 0.0);
vec3 snowNrmRaw = snowNn - (snowGrad - snowNn * dot(snowNn, snowGrad));
float snowNrmLen = length(snowNrmRaw);
vec3 snowBentWs = snowNrmLen > 1e-4 ? snowNrmRaw / snowNrmLen : vec3(0.0, 1.0, 0.0);
normal = normalize((viewMatrix * vec4(snowBentWs, 0.0)).xyz);`
      );
  };

  return { material, uniforms };
}

function createPerimeterSkirtGeometry(halfExtent: number): THREE.BufferGeometry {
  const topY = 0.02;
  const botY = -0.35;
  const height = topY - botY;
  const cy = (topY + botY) * 0.5;
  const inner = halfExtent - 0.02;
  const outer = halfExtent + 0.2;
  const thick = outer - inner;
  const mid = (inner + outer) * 0.5;

  const specs: Array<[number, number, number, number, number, number]> = [
    [2 * outer, height, thick, 0, cy, -mid], // South (-Z)
    [2 * outer, height, thick, 0, cy, mid],  // North (+Z)
    [thick, height, 2 * inner, -mid, cy, 0], // West (-X)
    [thick, height, 2 * inner, mid, cy, 0],  // East (+X)
  ];

  const posParts: number[] = [];
  const nrmParts: number[] = [];
  const uvParts: number[] = [];
  const idxParts: number[] = [];
  let vertOffset = 0;

  for (const [sx, sy, sz, cx, cyBar, cz] of specs) {
    const box = new THREE.BoxGeometry(sx, sy, sz);
    box.translate(cx, cyBar, cz);
    const pos = box.getAttribute('position') as THREE.BufferAttribute;
    const nrm = box.getAttribute('normal') as THREE.BufferAttribute;
    const idx = box.getIndex()!;

    for (let i = 0; i < pos.count; i++) {
      posParts.push(pos.getX(i), pos.getY(i), pos.getZ(i));
      nrmParts.push(nrm.getX(i), nrm.getY(i), nrm.getZ(i));
      uvParts.push(-1, -1); // disable arena decal sampling on perimeter skirt
    }
    for (let i = 0; i < idx.count; i++) {
      idxParts.push(idx.getX(i) + vertOffset);
    }
    vertOffset += pos.count;
    box.dispose();
  }

  const geom = new THREE.BufferGeometry();
  geom.setAttribute('position', new THREE.Float32BufferAttribute(posParts, 3));
  geom.setAttribute('normal', new THREE.Float32BufferAttribute(nrmParts, 3));
  geom.setAttribute('uv', new THREE.Float32BufferAttribute(uvParts, 2));
  geom.setIndex(idxParts);
  geom.computeBoundingSphere();
  return geom;
}

/**
 * Dynamic 128x128 deformable snow BufferGeometry synced to SnowFieldSim.
 * Includes contour-aligned quad diagonals, a 4-sided dynamic skirt (-2.6 m),
 * and a grounded outer perimeter snow skirt rim (y = 0.02 down to -0.35 m)
 * so raising snow near the field edge never exposes the arena underside.
 */
export class SnowFieldMesh {
  readonly sim: SnowFieldSim;
  readonly mesh: THREE.Mesh;
  readonly perimeterSkirt: THREE.Mesh;
  readonly geometry: THREE.BufferGeometry;
  readonly decals: SnowDecalOverlay;
  readonly material: THREE.MeshStandardMaterial;
  readonly uniforms: SnowShaderUniforms;

  private readonly positions: Float32Array;
  private readonly normals: Float32Array;
  private readonly indices: Uint16Array;
  private readonly skirtVertStart: number;

  constructor(sim: SnowFieldSim) {
    this.sim = sim;
    this.decals = new SnowDecalOverlay(sim.halfExtent);

    const side = sim.side;
    const gridVertCount = side * side;
    this.skirtVertStart = gridVertCount;
    const skirtVertCount = 4 * side * 2;
    const totalVerts = gridVertCount + skirtVertCount;

    this.positions = new Float32Array(totalVerts * 3);
    this.normals = new Float32Array(totalVerts * 3);
    const uvs = new Float32Array(totalVerts * 2);

    for (let z = 0; z < side; z++) {
      const wz = z * sim.cellSize - sim.halfExtent;
      const v = z / sim.gridN;
      for (let x = 0; x < side; x++) {
        const wx = x * sim.cellSize - sim.halfExtent;
        const u = x / sim.gridN;
        const idx = z * side + x;
        this.positions[idx * 3] = wx;
        this.positions[idx * 3 + 1] = 0;
        this.positions[idx * 3 + 2] = wz;
        this.normals[idx * 3] = 0;
        this.normals[idx * 3 + 1] = 1;
        this.normals[idx * 3 + 2] = 0;
        uvs[idx * 2] = u;
        uvs[idx * 2 + 1] = 1 - v; // match CanvasTexture flipY=true (v=0 at top, z=-F)
      }
    }

    const skirtBottomY = -2.6;
    const edgeNormals: Array<[number, number, number]> = [
      [0, 0, -1], // 0: South (z = 0)
      [0, 0, 1], // 1: North (z = gridN)
      [-1, 0, 0], // 2: West (x = 0)
      [1, 0, 0], // 3: East (x = gridN)
    ];

    for (let edge = 0; edge < 4; edge++) {
      const [nx, ny, nz] = edgeNormals[edge];
      const base = this.skirtVertStart + edge * side * 2;
      for (let i = 0; i < side; i++) {
        const coord = i * sim.cellSize - sim.halfExtent;
        const wx = edge === 0 || edge === 1 ? coord : edge === 2 ? -sim.halfExtent : sim.halfExtent;
        const wz = edge === 2 || edge === 3 ? coord : edge === 0 ? -sim.halfExtent : sim.halfExtent;

        for (let k = 0; k < 2; k++) {
          const vIdx = base + i * 2 + k;
          this.positions[vIdx * 3] = wx;
          this.positions[vIdx * 3 + 1] = k === 0 ? 0 : skirtBottomY;
          this.positions[vIdx * 3 + 2] = wz;
          this.normals[vIdx * 3] = nx;
          this.normals[vIdx * 3 + 1] = ny;
          this.normals[vIdx * 3 + 2] = nz;
          // Negative UVs disable decal sampling on the vertical skirt
          uvs[vIdx * 2] = -1;
          uvs[vIdx * 2 + 1] = -1;
        }
      }
    }

    const gridTris = sim.gridN * sim.gridN * 2;
    const skirtTris = 4 * sim.gridN * 2;
    this.indices = new Uint16Array((gridTris + skirtTris) * 3);
    let ptr = 0;
    for (let z = 0; z < sim.gridN; z++) {
      for (let x = 0; x < sim.gridN; x++) {
        const a = z * side + x;
        const b = a + 1;
        const c = (z + 1) * side + x;
        const d = c + 1;
        // CCW seen from +Y so front faces point up (+Y)
        this.indices[ptr++] = a;
        this.indices[ptr++] = c;
        this.indices[ptr++] = d;
        this.indices[ptr++] = a;
        this.indices[ptr++] = d;
        this.indices[ptr++] = b;
      }
    }

    // Skirt triangles wound outward from the arena
    for (let edge = 0; edge < 4; edge++) {
      const base = this.skirtVertStart + edge * side * 2;
      const flip = edge === 1 || edge === 2;
      for (let i = 0; i < sim.gridN; i++) {
        const t0 = base + i * 2;
        const b0 = t0 + 1;
        const t1 = base + (i + 1) * 2;
        const b1 = t1 + 1;
        if (!flip) {
          this.indices[ptr++] = t0;
          this.indices[ptr++] = t1;
          this.indices[ptr++] = b1;
          this.indices[ptr++] = t0;
          this.indices[ptr++] = b1;
          this.indices[ptr++] = b0;
        } else {
          this.indices[ptr++] = t0;
          this.indices[ptr++] = b1;
          this.indices[ptr++] = t1;
          this.indices[ptr++] = t0;
          this.indices[ptr++] = b0;
          this.indices[ptr++] = b1;
        }
      }
    }

    this.geometry = new THREE.BufferGeometry();
    this.geometry.setAttribute('position', new THREE.BufferAttribute(this.positions, 3));
    this.geometry.setAttribute('normal', new THREE.BufferAttribute(this.normals, 3));
    this.geometry.setAttribute('uv', new THREE.BufferAttribute(uvs, 2));
    this.geometry.setIndex(new THREE.BufferAttribute(this.indices, 1));
    this.geometry.computeBoundingSphere();

    const { material, uniforms } = createSnowFieldMaterial(this.decals.texture, true);
    this.material = material;
    this.uniforms = uniforms;

    this.mesh = new THREE.Mesh(this.geometry, this.material);
    this.mesh.name = 'SnowField';
    this.mesh.castShadow = true;
    this.mesh.receiveShadow = true;

    this.perimeterSkirt = new THREE.Mesh(createPerimeterSkirtGeometry(sim.halfExtent), this.material);
    this.perimeterSkirt.name = 'SnowFieldPerimeterSkirt';
    this.perimeterSkirt.castShadow = false;
    this.perimeterSkirt.receiveShadow = true;
    this.mesh.add(this.perimeterSkirt);
  }

  sync(): void {
    this.decals.flush();
    const dirty = this.sim.consumeDirtyRect();
    if (!dirty) return;

    const side = this.sim.side;
    const h = this.sim.heights;
    const twoCell = 2 * this.sim.cellSize;

    const x0 = Math.max(0, dirty.x0);
    const x1 = Math.min(this.sim.gridN, dirty.x1);
    const z0 = Math.max(0, dirty.z0);
    const z1 = Math.min(this.sim.gridN, dirty.z1);

    for (let z = z0; z <= z1; z++) {
      for (let x = x0; x <= x1; x++) {
        const idx = z * side + x;
        this.positions[idx * 3 + 1] = h[idx];

        const hl = this.sim.h(x - 1, z);
        const hr = this.sim.h(x + 1, z);
        const hd = this.sim.h(x, z - 1);
        const hu = this.sim.h(x, z + 1);
        const nx = hl - hr;
        const ny = twoCell;
        const nz = hd - hu;
        const len = Math.hypot(nx, ny, nz) || 1;
        this.normals[idx * 3] = nx / len;
        this.normals[idx * 3 + 1] = ny / len;
        this.normals[idx * 3 + 2] = nz / len;
      }
    }

    // Contour-aligned quad diagonals prevent sawtooth spikes on diagonal ridges
    const qx0 = Math.max(0, x0 - 1);
    const qx1 = Math.min(this.sim.gridN - 1, x1);
    const qz0 = Math.max(0, z0 - 1);
    const qz1 = Math.min(this.sim.gridN - 1, z1);
    for (let z = qz0; z <= qz1; z++) {
      for (let x = qx0; x <= qx1; x++) {
        const a = z * side + x;
        const b = a + 1;
        const c = (z + 1) * side + x;
        const d = c + 1;
        const ptr = (z * this.sim.gridN + x) * 6;
        if (Math.abs(h[a] - h[d]) <= Math.abs(h[b] - h[c])) {
          this.indices[ptr] = a;
          this.indices[ptr + 1] = c;
          this.indices[ptr + 2] = d;
          this.indices[ptr + 3] = a;
          this.indices[ptr + 4] = d;
          this.indices[ptr + 5] = b;
        } else {
          this.indices[ptr] = a;
          this.indices[ptr + 1] = c;
          this.indices[ptr + 2] = b;
          this.indices[ptr + 3] = b;
          this.indices[ptr + 4] = c;
          this.indices[ptr + 5] = d;
        }
      }
    }

    let touchedEdge = false;
    if (z0 === 0) {
      touchedEdge = true;
      const base = this.skirtVertStart;
      for (let x = x0; x <= x1; x++) {
        this.positions[(base + x * 2) * 3 + 1] = h[x];
      }
    }
    if (z1 === this.sim.gridN) {
      touchedEdge = true;
      const base = this.skirtVertStart + side * 2;
      const rowOff = this.sim.gridN * side;
      for (let x = x0; x <= x1; x++) {
        this.positions[(base + x * 2) * 3 + 1] = h[rowOff + x];
      }
    }
    if (x0 === 0) {
      touchedEdge = true;
      const base = this.skirtVertStart + 2 * side * 2;
      for (let z = z0; z <= z1; z++) {
        this.positions[(base + z * 2) * 3 + 1] = h[z * side];
      }
    }
    if (x1 === this.sim.gridN) {
      touchedEdge = true;
      const base = this.skirtVertStart + 3 * side * 2;
      for (let z = z0; z <= z1; z++) {
        this.positions[(base + z * 2) * 3 + 1] = h[z * side + this.sim.gridN];
      }
    }

    const posAttr = this.geometry.getAttribute('position') as THREE.BufferAttribute;
    const nrmAttr = this.geometry.getAttribute('normal') as THREE.BufferAttribute;
    const idxAttr = this.geometry.getIndex()!;

    posAttr.clearUpdateRanges();
    if (touchedEdge) {
      posAttr.addUpdateRange(0, this.positions.length);
    } else {
      const startOffset = z0 * side * 3;
      const endCount = ((z1 + 1) * side - z0 * side) * 3;
      posAttr.addUpdateRange(startOffset, endCount);
    }
    posAttr.needsUpdate = true;

    const nrmStart = z0 * side * 3;
    const nrmCount = ((z1 + 1) * side - z0 * side) * 3;
    nrmAttr.clearUpdateRanges();
    nrmAttr.addUpdateRange(nrmStart, nrmCount);
    nrmAttr.needsUpdate = true;

    const idxStart = qz0 * this.sim.gridN * 6;
    const idxCount = ((qz1 + 1) * this.sim.gridN - qz0 * this.sim.gridN) * 6;
    idxAttr.clearUpdateRanges();
    idxAttr.addUpdateRange(idxStart, idxCount);
    idxAttr.needsUpdate = true;
  }
}
