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
  };

  const material = new THREE.MeshStandardMaterial({
    color: 0xffffff,
    roughness: 0.72,
    metalness: 0.0,
    side: THREE.FrontSide,
  });

  material.customProgramCacheKey = () => (useDecal ? 'snow_pillow_decal_v1' : 'snow_pillow_plain_v1');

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
varying vec3 vSnowWorldPos;
varying vec3 vSnowWorldNormal;
varying vec2 vSnowFieldUv;

vec2 snowHash2(vec2 p) {
  vec3 p3 = fract(vec3(p.xyx) * vec3(0.1031, 0.1030, 0.0973));
  p3 += dot(p3, p3.yzx + 33.33);
  return fract((p3.xx + p3.yz) * p3.zy);
}

float snowPillows(vec2 p) {
  vec2 i = floor(p);
  vec2 f = fract(p);
  float s = 0.0;
  for (int y = -1; y <= 1; y++) {
    for (int x = -1; x <= 1; x++) {
      vec2 g = vec2(float(x), float(y));
      vec2 o = 0.1 + 0.8 * snowHash2(i + g);
      vec2 r = g + o - f;
      s += exp(-7.0 * length(r));
    }
  }
  float d = -log(max(s, 1e-6)) / 7.0;
  return 1.0 - 2.2 * d * d;
}

float snowPillowHeight(vec2 wp) {
  return uPillowDepth * snowPillows(wp / uPillowSize) + uSmallDepth * snowPillows(wp / uSmallSize + 31.7);
}`
      )
      .replace(
        '#include <color_fragment>',
        `#include <color_fragment>
float snowH0 = snowPillowHeight(vSnowWorldPos.xz);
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
const float snowEps = 0.03;
float sh0 = snowPillowHeight(vSnowWorldPos.xz);
float shx = snowPillowHeight(vSnowWorldPos.xz + vec2(snowEps, 0.0));
float shz = snowPillowHeight(vSnowWorldPos.xz + vec2(0.0, snowEps));
vec3 snowGrad = vec3((shx - sh0) / snowEps, 0.0, (shz - sh0) / snowEps);
vec3 snowNn = length(vSnowWorldNormal) > 1e-4 ? normalize(vSnowWorldNormal) : vec3(0.0, 1.0, 0.0);
vec3 snowNrmRaw = snowNn - (snowGrad - snowNn * dot(snowNn, snowGrad));
float snowNrmLen = length(snowNrmRaw);
vec3 snowBentWs = snowNrmLen > 1e-4 ? snowNrmRaw / snowNrmLen : vec3(0.0, 1.0, 0.0);
normal = normalize((viewMatrix * vec4(snowBentWs, 0.0)).xyz);`
      );
  };

  return { material, uniforms };
}

/**
 * Dynamic 128x128 deformable snow BufferGeometry synced to SnowFieldSim.
 * Includes contour-aligned quad diagonals and a 4-sided perimeter skirt (-2.6 m)
 * so raising snow near the field edge never exposes the arena underside.
 */
export class SnowFieldMesh {
  readonly sim: SnowFieldSim;
  readonly mesh: THREE.Mesh;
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
