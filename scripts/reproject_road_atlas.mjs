import fs from 'node:fs';
import path from 'node:path';
import { execFileSync, spawnSync } from 'node:child_process';
import { NodeIO } from '@gltf-transform/core';
import { ALL_EXTENSIONS, EXTMeshoptCompression } from '@gltf-transform/extensions';
import { quantize, reorder, weld } from '@gltf-transform/functions';
import { MeshoptDecoder, MeshoptEncoder } from 'meshoptimizer';

const REF_IMAGE =
  'Z:\\SnowbrawlWeb\\public\\assets\\roads\\tex\\roads_snow_painted_80m.webp';
const WORK_DIR = 'Z:\\Snowbrawl\\road_textures';
const PLATES_DIR = path.join(WORK_DIR, 'plates');
const UPSCALED_DIR = path.join(WORK_DIR, 'upscaled');
const ORIG_GLB_DIR = path.join(WORK_DIR, 'orig_glb');
const ROADS_DIR = 'Z:\\SnowbrawlWeb\\public\\assets\\roads';
const ATLAS_OUT = path.join(ROADS_DIR, 'tex', 'roads_snow_atlas_4k.webp');
const PREVIEW_OUT = path.join(WORK_DIR, 'atlas_preview.png');

const PLATE_W = 1344;
const PLATE_H = 756;
const ATLAS_SIZE = 4096;
const GUTTER = 16;

/**
 * 10 guide plates at exact 1:1 world metric aspect (16:9 -> 1344x756).
 * - rotated=false: u goes wxMax -> wxMin (left-to-right), v goes wzMax -> wzMin (top-to-bottom).
 * - rotated=true (90 deg CW): u goes wzMin -> wzMax (left-to-right), v goes wxMax -> wxMin (top-to-bottom).
 */
const PLATES = [
  // South Corridor (z in [-23.4, -12.2], x in [-32, +32])
  { name: 'south_left',  rotated: false, wxMin:   8.0, wxMax:  32.0, wzMin: -24.55, wzMax: -11.05 },
  { name: 'south_mid',   rotated: false, wxMin: -12.0, wxMax:  12.0, wzMin: -24.55, wzMax: -11.05 },
  { name: 'south_right', rotated: false, wxMin: -32.0, wxMax:  -8.0, wzMin: -24.55, wzMax: -11.05 },
  // North Corridor (z in [+12.2, +23.4], x in [-36, +36])
  { name: 'north_left',  rotated: false, wxMin:   8.8, wxMax:  36.0, wzMin:  10.15, wzMax:  25.45 },
  { name: 'north_mid',   rotated: false, wxMin: -13.6, wxMax:  13.6, wzMin:  10.15, wzMax:  25.45 },
  { name: 'north_right', rotated: false, wxMin: -36.0, wxMax:  -8.8, wzMin:  10.15, wzMax:  25.45 },
  // West & East Center Spans (90 deg CW)
  { name: 'west_mid',    rotated: true,  wxMin:  9.8125, wxMax:  25.7875, wzMin: -14.2, wzMax: 14.2 },
  { name: 'east_mid',    rotated: true,  wxMin: -25.7875, wxMax:  -9.8125, wzMin: -14.2, wzMax: 14.2 },
  // West & East North Stubs (90 deg CW)
  { name: 'west_north',  rotated: true,  wxMin:  11.05, wxMax:  24.55, wzMin: 16.0, wzMax: 40.0 },
  { name: 'east_north',  rotated: true,  wxMin: -24.55, wxMax: -11.05, wzMin: 16.0, wzMax: 40.0 },
];

/**
 * Atlas island definitions inside 4096x4096 (each padded with 16 px gutter on all 4 sides).
 * Row 0 (y 0..1024): South Corridor
 * Row 1 (y 1024..2048): North Corridor
 * Row 2 (y 2048..3072): West Center (left), East Center (right)
 * Row 3 (y 3072..4096): 4 Outer N/S Stubs (Q0..Q3)
 */
const ISLANDS = [
  {
    id: 'south_corridor',
    rotated: false,
    wxMin: -32.0, wxMax: 32.0, wzMin: -23.4, wzMax: -12.2,
    x0: 16, x1: 4080, y0: 16, y1: 1008,
  },
  {
    id: 'north_corridor',
    rotated: false,
    wxMin: -36.0, wxMax: 36.0, wzMin: 12.2, wzMax: 23.4,
    x0: 16, x1: 4080, y0: 1040, y1: 2032,
  },
  {
    id: 'west_center',
    rotated: true,
    wxMin: 12.2, wxMax: 23.4, wzMin: -12.2, wzMax: 12.2,
    x0: 16, x1: 2032, y0: 2064, y1: 3056,
  },
  {
    id: 'east_center',
    rotated: true,
    wxMin: -23.4, wxMax: -12.2, wzMin: -12.2, wzMax: 12.2,
    x0: 2064, x1: 4080, y0: 2064, y1: 3056,
  },
  {
    id: 'west_north_stub',
    rotated: true,
    wxMin: 12.2, wxMax: 23.4, wzMin: 23.4, wzMax: 36.0,
    x0: 16, x1: 1008, y0: 3088, y1: 4080,
  },
  {
    id: 'east_north_stub',
    rotated: true,
    wxMin: -23.4, wxMax: -12.2, wzMin: 23.4, wzMax: 36.0,
    x0: 1040, x1: 2032, y0: 3088, y1: 4080,
  },
  {
    id: 'west_south_stub',
    rotated: true,
    wxMin: 12.2, wxMax: 23.4, wzMin: -36.0, wzMax: -23.4,
    x0: 2064, x1: 3056, y0: 3088, y1: 4080,
  },
  {
    id: 'east_south_stub',
    rotated: true,
    wxMin: -23.4, wxMax: -12.2, wzMin: -36.0, wzMax: -23.4,
    x0: 3088, x1: 4080, y0: 3088, y1: 4080,
  },
];

function probeImage(filePath) {
  const out = execFileSync(
    'ffprobe',
    ['-v', 'error', '-select_streams', 'v:0', '-show_entries', 'stream=width,height', '-of', 'csv=p=0:s=x', filePath],
    { encoding: 'utf8' }
  ).trim();
  const [w, h] = out.split('x').map(Number);
  if (!w || !h) throw new Error(`ffprobe failed for ${filePath}: ${out}`);
  return { width: w, height: h };
}

function decodeRgba(filePath) {
  const { width, height } = probeImage(filePath);
  const res = spawnSync(
    'ffmpeg',
    ['-v', 'error', '-i', filePath, '-f', 'rawvideo', '-pix_fmt', 'rgba', 'pipe:1'],
    { maxBuffer: width * height * 4 + 1024 * 1024 }
  );
  if (res.status !== 0) {
    throw new Error(`ffmpeg decode failed for ${filePath}: ${res.stderr?.toString()}`);
  }
  if (res.stdout.length !== width * height * 4) {
    throw new Error(`Unexpected RGBA byte length for ${filePath}: ${res.stdout.length} vs ${width * height * 4}`);
  }
  return { width, height, data: new Uint8Array(res.stdout.buffer, res.stdout.byteOffset, res.stdout.byteLength) };
}

function encodePng(filePath, width, height, rgba) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  const res = spawnSync(
    'ffmpeg',
    ['-v', 'error', '-y', '-f', 'rawvideo', '-pix_fmt', 'rgba', '-s', `${width}x${height}`, '-i', 'pipe:0', filePath],
    { input: Buffer.from(rgba.buffer, rgba.byteOffset, rgba.byteLength) }
  );
  if (res.status !== 0) {
    throw new Error(`ffmpeg encode PNG failed for ${filePath}: ${res.stderr?.toString()}`);
  }
}

function encodeWebp(filePath, width, height, rgba, quality = 90) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  const res = spawnSync(
    'ffmpeg',
    [
      '-v', 'error', '-y', '-f', 'rawvideo', '-pix_fmt', 'rgba', '-s', `${width}x${height}`, '-i', 'pipe:0',
      '-c:v', 'libwebp', '-quality', String(quality), filePath,
    ],
    { input: Buffer.from(rgba.buffer, rgba.byteOffset, rgba.byteLength) }
  );
  if (res.status !== 0) {
    throw new Error(`ffmpeg encode WebP failed for ${filePath}: ${res.stderr?.toString()}`);
  }
}

function encodePreviewPng(filePath, width, height, rgba, targetSize = 1024) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  const res = spawnSync(
    'ffmpeg',
    [
      '-v', 'error', '-y', '-f', 'rawvideo', '-pix_fmt', 'rgba', '-s', `${width}x${height}`, '-i', 'pipe:0',
      '-vf', `scale=${targetSize}:${targetSize}:flags=area`, filePath,
    ],
    { input: Buffer.from(rgba.buffer, rgba.byteOffset, rgba.byteLength) }
  );
  if (res.status !== 0) {
    throw new Error(`ffmpeg preview failed for ${filePath}: ${res.stderr?.toString()}`);
  }
}

function clamp(v, lo, hi) {
  return v < lo ? lo : v > hi ? hi : v;
}

function sampleBilinearRgb(img, fx, fy) {
  const { width, height, data } = img;
  const x0 = Math.floor(fx);
  const y0 = Math.floor(fy);
  const tx = fx - x0;
  const ty = fy - y0;
  const cx0 = clamp(x0, 0, width - 1);
  const cx1 = clamp(x0 + 1, 0, width - 1);
  const cy0 = clamp(y0, 0, height - 1);
  const cy1 = clamp(y0 + 1, 0, height - 1);
  const i00 = (cy0 * width + cx0) * 4;
  const i10 = (cy0 * width + cx1) * 4;
  const i01 = (cy1 * width + cx0) * 4;
  const i11 = (cy1 * width + cx1) * 4;
  const w00 = (1 - tx) * (1 - ty);
  const w10 = tx * (1 - ty);
  const w01 = (1 - tx) * ty;
  const w11 = tx * ty;
  return [
    data[i00] * w00 + data[i10] * w10 + data[i01] * w01 + data[i11] * w11,
    data[i00 + 1] * w00 + data[i10 + 1] * w10 + data[i01 + 1] * w01 + data[i11 + 1] * w11,
    data[i00 + 2] * w00 + data[i10 + 2] * w10 + data[i01 + 2] * w01 + data[i11 + 2] * w11,
  ];
}

function catmullRomWeight(t) {
  const a = Math.abs(t);
  if (a <= 1) return 1.5 * a * a * a - 2.5 * a * a + 1;
  if (a < 2) return -0.5 * a * a * a + 2.5 * a * a - 4 * a + 2;
  return 0;
}

function sampleBicubicRgb(img, fx, fy) {
  const { width, height, data } = img;
  const ix = Math.floor(fx);
  const iy = Math.floor(fy);
  const tx = fx - ix;
  const ty = fy - iy;
  let r = 0, g = 0, b = 0;
  for (let dy = -1; dy <= 2; dy++) {
    const wy = catmullRomWeight(ty - dy);
    const cy = clamp(iy + dy, 0, height - 1);
    for (let dx = -1; dx <= 2; dx++) {
      const w = wy * catmullRomWeight(tx - dx);
      const cx = clamp(ix + dx, 0, width - 1);
      const idx = (cy * width + cx) * 4;
      r += data[idx] * w;
      g += data[idx + 1] * w;
      b += data[idx + 2] * w;
    }
  }
  return [clamp(r, 0, 255), clamp(g, 0, 255), clamp(b, 0, 255)];
}

function sampleRefWorld(refImg, wx, wz, bicubic = false) {
  const fx = ((40.0 - wx) / 80.0) * refImg.width - 0.5;
  const fy = ((40.0 - wz) / 80.0) * refImg.height - 0.5;
  return bicubic ? sampleBicubicRgb(refImg, fx, fy) : sampleBilinearRgb(refImg, fx, fy);
}

function platePixelToWorld(plate, x, y, w, h) {
  const tx = (x + 0.5) / w;
  const ty = (y + 0.5) / h;
  if (!plate.rotated) {
    const wx = plate.wxMax - tx * (plate.wxMax - plate.wxMin);
    const wz = plate.wzMax - ty * (plate.wzMax - plate.wzMin);
    return [wx, wz];
  }
  const wz = plate.wzMin + tx * (plate.wzMax - plate.wzMin);
  const wx = plate.wxMax - ty * (plate.wxMax - plate.wxMin);
  return [wx, wz];
}

function worldToPlatePixel(plate, wx, wz, w, h) {
  if (!plate.rotated) {
    const tx = (plate.wxMax - wx) / (plate.wxMax - plate.wxMin);
    const ty = (plate.wzMax - wz) / (plate.wzMax - plate.wzMin);
    return [tx * w - 0.5, ty * h - 0.5];
  }
  const tx = (wz - plate.wzMin) / (plate.wzMax - plate.wzMin);
  const ty = (plate.wxMax - wx) / (plate.wxMax - plate.wxMin);
  return [tx * w - 0.5, ty * h - 0.5];
}

/**
 * Separable 25-px box blur (radius 12) on RGB channels of RGBA buffer, clamped at edges.
 */
function boxBlurRgb25(rgba, width, height, radius = 12) {
  const tmp = new Float32Array(width * height * 3);
  const out = new Float32Array(width * height * 3);
  const win = radius * 2 + 1;

  // Horizontal pass
  for (let y = 0; y < height; y++) {
    let sr = 0, sg = 0, sb = 0;
    for (let dx = -radius; dx <= radius; dx++) {
      const cx = clamp(dx, 0, width - 1);
      const idx = (y * width + cx) * 4;
      sr += rgba[idx];
      sg += rgba[idx + 1];
      sb += rgba[idx + 2];
    }
    for (let x = 0; x < width; x++) {
      const o = (y * width + x) * 3;
      tmp[o] = sr / win;
      tmp[o + 1] = sg / win;
      tmp[o + 2] = sb / win;
      const xOut = clamp(x - radius, 0, width - 1);
      const xIn = clamp(x + radius + 1, 0, width - 1);
      const iOut = (y * width + xOut) * 4;
      const iIn = (y * width + xIn) * 4;
      sr += rgba[iIn] - rgba[iOut];
      sg += rgba[iIn + 1] - rgba[iOut + 1];
      sb += rgba[iIn + 2] - rgba[iOut + 2];
    }
  }

  // Vertical pass
  for (let x = 0; x < width; x++) {
    let sr = 0, sg = 0, sb = 0;
    for (let dy = -radius; dy <= radius; dy++) {
      const cy = clamp(dy, 0, height - 1);
      const idx = (cy * width + x) * 3;
      sr += tmp[idx];
      sg += tmp[idx + 1];
      sb += tmp[idx + 2];
    }
    for (let y = 0; y < height; y++) {
      const o = (y * width + x) * 3;
      out[o] = sr / win;
      out[o + 1] = sg / win;
      out[o + 2] = sb / win;
      const yOut = clamp(y - radius, 0, height - 1);
      const yIn = clamp(y + radius + 1, 0, height - 1);
      const iOut = (yOut * width + x) * 3;
      const iIn = (yIn * width + x) * 3;
      sr += tmp[iIn] - tmp[iOut];
      sg += tmp[iIn + 1] - tmp[iOut + 1];
      sb += tmp[iIn + 2] - tmp[iOut + 2];
    }
  }

  return out;
}

function runPrep() {
  const refImg = decodeRgba(REF_IMAGE);
  console.log(`[prep] Decoded reference image: ${refImg.width}x${refImg.height}`);
  fs.mkdirSync(PLATES_DIR, { recursive: true });

  for (const plate of PLATES) {
    const out = new Uint8Array(PLATE_W * PLATE_H * 4);
    for (let y = 0; y < PLATE_H; y++) {
      for (let x = 0; x < PLATE_W; x++) {
        const [wx, wz] = platePixelToWorld(plate, x, y, PLATE_W, PLATE_H);
        const [r, g, b] = sampleRefWorld(refImg, wx, wz, true);
        const idx = (y * PLATE_W + x) * 4;
        out[idx] = Math.round(clamp(r, 0, 255));
        out[idx + 1] = Math.round(clamp(g, 0, 255));
        out[idx + 2] = Math.round(clamp(b, 0, 255));
        out[idx + 3] = 255;
      }
    }
    const outPath = path.join(PLATES_DIR, `${plate.name}.png`);
    encodePng(outPath, PLATE_W, PLATE_H, out);
    const spanX = plate.wxMax - plate.wxMin;
    const spanZ = plate.wzMax - plate.wzMin;
    const aspect = plate.rotated ? spanZ / spanX : spanX / spanZ;
    console.log(
      `[prep] ${plate.name}.png (${PLATE_W}x${PLATE_H}): wx=[${plate.wxMin}, ${plate.wxMax}], wz=[${plate.wzMin}, ${plate.wzMax}], rotated=${plate.rotated}, aspect=${aspect.toFixed(4)}`
    );
  }
}

function cosineMix(a, b, t) {
  const u = clamp(t, 0, 1);
  const w = 0.5 - 0.5 * Math.cos(Math.PI * u);
  return [
    a[0] * (1 - w) + b[0] * w,
    a[1] * (1 - w) + b[1] * w,
    a[2] * (1 - w) + b[2] * w,
  ];
}

function sampleMatchedPlate(matchedMap, name, wx, wz) {
  const entry = matchedMap.get(name);
  if (!entry) throw new Error(`Missing matched plate: ${name}`);
  const [fx, fy] = worldToPlatePixel(entry.plate, wx, wz, entry.img.width, entry.img.height);
  return sampleBilinearRgb(entry.img, fx, fy);
}

function sampleSouthCorridor(matchedMap, wx, wz) {
  if (wx >= 12.0) return sampleMatchedPlate(matchedMap, 'south_left', wx, wz);
  if (wx >= 8.0) {
    return cosineMix(
      sampleMatchedPlate(matchedMap, 'south_left', wx, wz),
      sampleMatchedPlate(matchedMap, 'south_mid', wx, wz),
      (12.0 - wx) / 4.0
    );
  }
  if (wx >= -8.0) return sampleMatchedPlate(matchedMap, 'south_mid', wx, wz);
  if (wx >= -12.0) {
    return cosineMix(
      sampleMatchedPlate(matchedMap, 'south_mid', wx, wz),
      sampleMatchedPlate(matchedMap, 'south_right', wx, wz),
      (-8.0 - wx) / 4.0
    );
  }
  return sampleMatchedPlate(matchedMap, 'south_right', wx, wz);
}

function sampleNorthCorridor(matchedMap, wx, wz) {
  if (wx >= 12.0) return sampleMatchedPlate(matchedMap, 'north_left', wx, wz);
  if (wx >= 9.0) {
    return cosineMix(
      sampleMatchedPlate(matchedMap, 'north_left', wx, wz),
      sampleMatchedPlate(matchedMap, 'north_mid', wx, wz),
      (12.0 - wx) / 3.0
    );
  }
  if (wx >= -9.0) return sampleMatchedPlate(matchedMap, 'north_mid', wx, wz);
  if (wx >= -12.0) {
    return cosineMix(
      sampleMatchedPlate(matchedMap, 'north_mid', wx, wz),
      sampleMatchedPlate(matchedMap, 'north_right', wx, wz),
      (-9.0 - wx) / 3.0
    );
  }
  return sampleMatchedPlate(matchedMap, 'north_right', wx, wz);
}

function sampleIslandColor(islandId, matchedMap, refImg, wx, wz) {
  const BLEND = 0.6;
  switch (islandId) {
    case 'south_corridor':
      return sampleSouthCorridor(matchedMap, wx, wz);
    case 'north_corridor':
      return sampleNorthCorridor(matchedMap, wx, wz);
    case 'west_center': {
      const mid = sampleMatchedPlate(matchedMap, 'west_mid', wx, wz);
      if (wz < -12.2 + BLEND) {
        return cosineMix(sampleSouthCorridor(matchedMap, wx, wz), mid, (wz - (-12.2)) / BLEND);
      }
      if (wz > 12.2 - BLEND) {
        return cosineMix(sampleNorthCorridor(matchedMap, wx, wz), mid, (12.2 - wz) / BLEND);
      }
      return mid;
    }
    case 'east_center': {
      const mid = sampleMatchedPlate(matchedMap, 'east_mid', wx, wz);
      if (wz < -12.2 + BLEND) {
        return cosineMix(sampleSouthCorridor(matchedMap, wx, wz), mid, (wz - (-12.2)) / BLEND);
      }
      if (wz > 12.2 - BLEND) {
        return cosineMix(sampleNorthCorridor(matchedMap, wx, wz), mid, (12.2 - wz) / BLEND);
      }
      return mid;
    }
    case 'west_north_stub': {
      const stub = sampleMatchedPlate(matchedMap, 'west_north', wx, wz);
      if (wz < 23.4 + BLEND) {
        return cosineMix(sampleNorthCorridor(matchedMap, wx, wz), stub, (wz - 23.4) / BLEND);
      }
      return stub;
    }
    case 'east_north_stub': {
      const stub = sampleMatchedPlate(matchedMap, 'east_north', wx, wz);
      if (wz < 23.4 + BLEND) {
        return cosineMix(sampleNorthCorridor(matchedMap, wx, wz), stub, (wz - 23.4) / BLEND);
      }
      return stub;
    }
    case 'west_south_stub':
    case 'east_south_stub': {
      const stub = sampleRefWorld(refImg, wx, wz, true);
      if (wz > -23.4 - BLEND) {
        return cosineMix(sampleSouthCorridor(matchedMap, wx, wz), stub, (-23.4 - wz) / BLEND);
      }
      return stub;
    }
    default:
      throw new Error(`Unknown island ${islandId}`);
  }
}

function buildAtlas(refImg) {
  const matchedMap = new Map();
  for (const plate of PLATES) {
    const upPath = path.join(UPSCALED_DIR, `${plate.name}.png`);
    if (!fs.existsSync(upPath)) {
      throw new Error(`Missing upscaled plate: ${upPath}`);
    }
    const upImg = decodeRgba(upPath);
    const { width, height } = upImg;

    // Reference crop at exact upscaled plate dimensions for low-frequency RGB lock
    const refCrop = new Uint8Array(width * height * 4);
    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        const [wx, wz] = platePixelToWorld(plate, x, y, width, height);
        const [r, g, b] = sampleRefWorld(refImg, wx, wz, false);
        const idx = (y * width + x) * 4;
        refCrop[idx] = Math.round(clamp(r, 0, 255));
        refCrop[idx + 1] = Math.round(clamp(g, 0, 255));
        refCrop[idx + 2] = Math.round(clamp(b, 0, 255));
        refCrop[idx + 3] = 255;
      }
    }

    const blurUp = boxBlurRgb25(upImg.data, width, height, 12);
    const blurRef = boxBlurRgb25(refCrop, width, height, 12);
    const matched = new Uint8Array(width * height * 4);
    for (let i = 0, j = 0; i < matched.length; i += 4, j += 3) {
      matched[i] = Math.round(clamp(upImg.data[i] - blurUp[j] + blurRef[j], 0, 255));
      matched[i + 1] = Math.round(clamp(upImg.data[i + 1] - blurUp[j + 1] + blurRef[j + 1], 0, 255));
      matched[i + 2] = Math.round(clamp(upImg.data[i + 2] - blurUp[j + 2] + blurRef[j + 2], 0, 255));
      matched[i + 3] = 255;
    }

    matchedMap.set(plate.name, { plate, img: { width, height, data: matched } });
    console.log(`[bake] Color-matched ${plate.name} (${width}x${height})`);
  }

  const atlas = new Uint8Array(ATLAS_SIZE * ATLAS_SIZE * 4);
  // Fill alpha = 255, RGB = neutral dark asphalt/gutter fallback
  for (let i = 0; i < atlas.length; i += 4) {
    atlas[i] = 48;
    atlas[i + 1] = 50;
    atlas[i + 2] = 54;
    atlas[i + 3] = 255;
  }

  for (const isl of ISLANDS) {
    const w = isl.x1 - isl.x0;
    const h = isl.y1 - isl.y0;
    // Render usable interior
    for (let y = isl.y0; y < isl.y1; y++) {
      const ty = (y + 0.5 - isl.y0) / h;
      for (let x = isl.x0; x < isl.x1; x++) {
        const tx = (x + 0.5 - isl.x0) / w;
        let wx, wz;
        if (!isl.rotated) {
          wx = isl.wxMax - tx * (isl.wxMax - isl.wxMin);
          wz = isl.wzMax - ty * (isl.wzMax - isl.wzMin);
        } else {
          wz = isl.wzMin + tx * (isl.wzMax - isl.wzMin);
          wx = isl.wxMax - ty * (isl.wxMax - isl.wxMin);
        }
        const [r, g, b] = sampleIslandColor(isl.id, matchedMap, refImg, wx, wz);
        const idx = (y * ATLAS_SIZE + x) * 4;
        atlas[idx] = Math.round(clamp(r, 0, 255));
        atlas[idx + 1] = Math.round(clamp(g, 0, 255));
        atlas[idx + 2] = Math.round(clamp(b, 0, 255));
        atlas[idx + 3] = 255;
      }
    }

    // 16 px edge-replicated gutters on left/right
    for (let y = isl.y0; y < isl.y1; y++) {
      const iL = (y * ATLAS_SIZE + isl.x0) * 4;
      const iR = (y * ATLAS_SIZE + (isl.x1 - 1)) * 4;
      for (let g = 1; g <= GUTTER; g++) {
        const dstL = (y * ATLAS_SIZE + (isl.x0 - g)) * 4;
        atlas[dstL] = atlas[iL];
        atlas[dstL + 1] = atlas[iL + 1];
        atlas[dstL + 2] = atlas[iL + 2];
        atlas[dstL + 3] = 255;

        const dstR = (y * ATLAS_SIZE + (isl.x1 - 1 + g)) * 4;
        atlas[dstR] = atlas[iR];
        atlas[dstR + 1] = atlas[iR + 1];
        atlas[dstR + 2] = atlas[iR + 2];
        atlas[dstR + 3] = 255;
      }
    }

    // 16 px edge-replicated gutters on top/bottom (including corners)
    for (let x = isl.x0 - GUTTER; x < isl.x1 + GUTTER; x++) {
      const iT = (isl.y0 * ATLAS_SIZE + x) * 4;
      const iB = ((isl.y1 - 1) * ATLAS_SIZE + x) * 4;
      for (let g = 1; g <= GUTTER; g++) {
        const dstT = ((isl.y0 - g) * ATLAS_SIZE + x) * 4;
        atlas[dstT] = atlas[iT];
        atlas[dstT + 1] = atlas[iT + 1];
        atlas[dstT + 2] = atlas[iT + 2];
        atlas[dstT + 3] = 255;

        const dstB = ((isl.y1 - 1 + g) * ATLAS_SIZE + x) * 4;
        atlas[dstB] = atlas[iB];
        atlas[dstB + 1] = atlas[iB + 1];
        atlas[dstB + 2] = atlas[iB + 2];
        atlas[dstB + 3] = 255;
      }
    }

    const pxPerM_U = (isl.rotated ? w / (isl.wzMax - isl.wzMin) : w / (isl.wxMax - isl.wxMin)).toFixed(2);
    const pxPerM_V = (isl.rotated ? h / (isl.wxMax - isl.wxMin) : h / (isl.wzMax - isl.wzMin)).toFixed(2);
    console.log(`[bake] Island ${isl.id}: [${isl.x0}..${isl.x1}) x [${isl.y0}..${isl.y1}) (${pxPerM_U} x ${pxPerM_V} px/m)`);
  }

  encodeWebp(ATLAS_OUT, ATLAS_SIZE, ATLAS_SIZE, atlas, 90);
  encodePreviewPng(PREVIEW_OUT, ATLAS_SIZE, ATLAS_SIZE, atlas, 1024);
  console.log(`[bake] Wrote ${ATLAS_OUT} (${(fs.statSync(ATLAS_OUT).size / 1024).toFixed(1)} KB) and ${PREVIEW_OUT}`);
}

// --- Geometry Clipping & TEXCOORD_1 Projection ---

const X_PLANES = [-36.0, -32.0, -23.4, -12.2, 12.2, 23.4, 32.0, 36.0];
const Z_PLANES = [-36.0, -23.4, -12.2, 12.2, 23.4, 36.0];

function lerpVert(a, b, t) {
  const v = {
    pos: [
      a.pos[0] + (b.pos[0] - a.pos[0]) * t,
      a.pos[1] + (b.pos[1] - a.pos[1]) * t,
      a.pos[2] + (b.pos[2] - a.pos[2]) * t,
    ],
    uv0: [
      a.uv0[0] + (b.uv0[0] - a.uv0[0]) * t,
      a.uv0[1] + (b.uv0[1] - a.uv0[1]) * t,
    ],
  };
  if (a.norm && b.norm) {
    const nx = a.norm[0] + (b.norm[0] - a.norm[0]) * t;
    const ny = a.norm[1] + (b.norm[1] - a.norm[1]) * t;
    const nz = a.norm[2] + (b.norm[2] - a.norm[2]) * t;
    const len = Math.hypot(nx, ny, nz) || 1;
    v.norm = [nx / len, ny / len, nz / len];
  }
  return v;
}

/**
 * Splits a convex polygon against plane coord[axis] = val into [negSide, posSide].
 * Vertices within EPS of val are kept cleanly on the split edge without creating degenerate slivers.
 */
function splitPolygonByPlane(poly, axis, val) {
  const EPS = 1e-6;
  const side = poly.map((v) => v.pos[axis] - val);
  let hasNeg = false;
  let hasPos = false;
  for (const d of side) {
    if (d < -EPS) hasNeg = true;
    if (d > EPS) hasPos = true;
  }
  if (!hasNeg && !hasPos) return [poly, []];
  if (!hasPos) return [poly, []];
  if (!hasNeg) return [[], poly];

  const neg = [];
  const pos = [];
  const n = poly.length;
  for (let i = 0; i < n; i++) {
    const a = poly[i];
    const b = poly[(i + 1) % n];
    const da = side[i];
    const db = side[(i + 1) % n];

    if (da <= EPS) neg.push(a);
    if (da >= -EPS) pos.push(a);

    if ((da < -EPS && db > EPS) || (da > EPS && db < -EPS)) {
      const t = da / (da - db);
      const mid = lerpVert(a, b, t);
      mid.pos[axis] = val;
      neg.push(mid);
      pos.push(mid);
    }
  }
  return [neg.length >= 3 ? neg : [], pos.length >= 3 ? pos : []];
}

function clipTriangleByPartitions(tri) {
  let polys = [tri];
  for (const xp of X_PLANES) {
    const next = [];
    for (const p of polys) {
      const [l, r] = splitPolygonByPlane(p, 0, xp);
      if (l.length >= 3) next.push(l);
      if (r.length >= 3) next.push(r);
    }
    polys = next;
  }
  for (const zp of Z_PLANES) {
    const next = [];
    for (const p of polys) {
      const [b, f] = splitPolygonByPlane(p, 2, zp);
      if (b.length >= 3) next.push(b);
      if (f.length >= 3) next.push(f);
    }
    polys = next;
  }

  const outTris = [];
  for (const p of polys) {
    for (let i = 1; i + 1 < p.length; i++) {
      const v0 = p[0], v1 = p[i], v2 = p[i + 1];
      // Drop degenerate zero-area triangles
      const e1x = v1.pos[0] - v0.pos[0], e1y = v1.pos[1] - v0.pos[1], e1z = v1.pos[2] - v0.pos[2];
      const e2x = v2.pos[0] - v0.pos[0], e2y = v2.pos[1] - v0.pos[1], e2z = v2.pos[2] - v0.pos[2];
      const cx = e1y * e2z - e1z * e2y;
      const cy = e1z * e2x - e1x * e2z;
      const cz = e1x * e2y - e1y * e2x;
      if (Math.hypot(cx, cy, cz) > 1e-8) {
        outTris.push([v0, v1, v2]);
      }
    }
  }
  return outTris;
}

function findIslandForCentroid(wx, wz) {
  for (const isl of ISLANDS) {
    if (wx >= isl.wxMin - 1e-4 && wx <= isl.wxMax + 1e-4 && wz >= isl.wzMin - 1e-4 && wz <= isl.wzMax + 1e-4) {
      return isl;
    }
  }
  return null;
}

function worldToIslandUv(isl, wx, wz) {
  const w = isl.x1 - isl.x0;
  const h = isl.y1 - isl.y0;
  let tx, ty;
  if (!isl.rotated) {
    tx = clamp((isl.wxMax - wx) / (isl.wxMax - isl.wxMin), 0, 1);
    ty = clamp((isl.wzMax - wz) / (isl.wzMax - isl.wzMin), 0, 1);
  } else {
    tx = clamp((wz - isl.wzMin) / (isl.wzMax - isl.wzMin), 0, 1);
    ty = clamp((isl.wxMax - wx) / (isl.wxMax - isl.wxMin), 0, 1);
  }
  return [
    (isl.x0 + tx * w) / ATLAS_SIZE,
    (isl.y0 + ty * h) / ATLAS_SIZE,
  ];
}

function transformPointMat4(m, v) {
  return [
    m[0] * v[0] + m[4] * v[1] + m[8] * v[2] + m[12],
    m[1] * v[0] + m[5] * v[1] + m[9] * v[2] + m[13],
    m[2] * v[0] + m[6] * v[1] + m[10] * v[2] + m[14],
  ];
}

function transformNormalMat4(m, n) {
  // Upper 3x3 inverse-transpose or uniform-scale normalized transform
  const nx = m[0] * n[0] + m[4] * n[1] + m[8] * n[2];
  const ny = m[1] * n[0] + m[5] * n[1] + m[9] * n[2];
  const nz = m[2] * n[0] + m[6] * n[1] + m[10] * n[2];
  const len = Math.hypot(nx, ny, nz) || 1;
  return [nx / len, ny / len, nz / len];
}

async function reprojectGlbs() {
  await MeshoptDecoder.ready;
  await MeshoptEncoder.ready;

  const io = new NodeIO()
    .registerExtensions(ALL_EXTENSIONS)
    .registerDependencies({
      'meshopt.decoder': MeshoptDecoder,
      'meshopt.encoder': MeshoptEncoder,
    });

  const roadNames = ['ROAD_STRAIGHT', 'ROAD_INTERSECTION', 'PAVERS', 'CURB'];
  for (const name of roadNames) {
    const srcGlb = path.join(ORIG_GLB_DIR, `${name}.glb`);
    const dstGlb = path.join(ROADS_DIR, `${name}.glb`);
    if (!fs.existsSync(srcGlb)) {
      throw new Error(`Missing backup GLB: ${srcGlb}`);
    }
    const doc = await io.read(srcGlb);
    let totalBefore = 0;
    let totalAfter = 0;

    for (const node of doc.getRoot().listNodes()) {
      const mesh = node.getMesh();
      if (!mesh) continue;
      const worldMat = node.getWorldMatrix();

      // Bake world transform into vertices and reset node chain to identity
      // so geometry vertices are exact world meters (matching townMaterials.ts)
      let cur = node;
      while (cur) {
        cur.setTranslation([0, 0, 0]);
        cur.setRotation([0, 0, 0, 1]);
        cur.setScale([1, 1, 1]);
        cur = cur.getParentNode?.() ?? null;
      }

      for (const prim of mesh.listPrimitives()) {
        const posAcc = prim.getAttribute('POSITION');
        const normAcc = prim.getAttribute('NORMAL');
        const uv0Acc = prim.getAttribute('TEXCOORD_0');
        const idxAcc = prim.getIndices();
        const triCount = idxAcc ? Math.floor(idxAcc.getCount() / 3) : Math.floor(posAcc.getCount() / 3);
        totalBefore += triCount;

        const outPos = [];
        const outNorm = normAcc ? [] : null;
        const outUv0 = [];
        const outUv1 = [];
        const outIdx = [];

        let vCursor = 0;
        for (let t = 0; t < triCount; t++) {
          const tri = [];
          for (let k = 0; k < 3; k++) {
            const vi = idxAcc ? idxAcc.getScalar(t * 3 + k) : t * 3 + k;
            const vp = [0, 0, 0];
            const vu = [0, 0];
            posAcc.getElement(vi, vp);
            if (uv0Acc) uv0Acc.getElement(vi, vu);
            const vert = {
              pos: transformPointMat4(worldMat, vp),
              uv0: vu,
            };
            if (normAcc) {
              const vn = [0, 0, 0];
              normAcc.getElement(vi, vn);
              vert.norm = transformNormalMat4(worldMat, vn);
            }
            tri.push(vert);
          }

          const clipped = clipTriangleByPartitions(tri);
          for (const sub of clipped) {
            const cx = (sub[0].pos[0] + sub[1].pos[0] + sub[2].pos[0]) / 3;
            const cz = (sub[0].pos[2] + sub[1].pos[2] + sub[2].pos[2]) / 3;
            const isl = findIslandForCentroid(cx, cz);

            for (const v of sub) {
              outPos.push(v.pos[0], v.pos[1], v.pos[2]);
              if (outNorm && v.norm) outNorm.push(v.norm[0], v.norm[1], v.norm[2]);
              outUv0.push(v.uv0[0], v.uv0[1]);
              if (isl) {
                const [u1, v1] = worldToIslandUv(isl, v.pos[0], v.pos[2]);
                outUv1.push(u1, v1);
              } else {
                outUv1.push(0.0, 0.0);
              }
              outIdx.push(vCursor++);
            }
            totalAfter++;
          }
        }

        const buf = prim.getAttribute('POSITION').getBuffer();
        const newPos = doc.createAccessor().setType('VEC3').setArray(new Float32Array(outPos)).setBuffer(buf);
        const newUv0 = doc.createAccessor().setType('VEC2').setArray(new Float32Array(outUv0)).setBuffer(buf);
        const newUv1 = doc.createAccessor().setType('VEC2').setArray(new Float32Array(outUv1)).setBuffer(buf);
        const newIdx = doc.createAccessor().setType('SCALAR').setArray(new Uint32Array(outIdx)).setBuffer(buf);

        prim.setAttribute('POSITION', newPos);
        prim.setAttribute('TEXCOORD_0', newUv0);
        prim.setAttribute('TEXCOORD_1', newUv1);
        if (outNorm) {
          const newNorm = doc.createAccessor().setType('VEC3').setArray(new Float32Array(outNorm)).setBuffer(buf);
          prim.setAttribute('NORMAL', newNorm);
        }
        prim.setIndices(newIdx);
      }
    }

    await doc.transform(
      weld({ tolerance: 1e-5 }),
      reorder({ encoder: MeshoptEncoder, target: 'size' }),
      // Quantize POSITION/NORMAL only; keep TEXCOORD_0 exact and TEXCOORD_1 as Float32 (5126)
      quantize({ pattern: /^(POSITION|NORMAL)$/ })
    );
    doc
      .createExtension(EXTMeshoptCompression)
      .setRequired(true)
      .setEncoderOptions({ method: EXTMeshoptCompression.EncoderMethod.QUANTIZE });
    await io.write(dstGlb, doc);

    // Verify TEXCOORD_1 componentType === 5126 (FLOAT)
    const verifyDoc = await io.read(dstGlb);
    for (const m of verifyDoc.getRoot().listMeshes()) {
      for (const p of m.listPrimitives()) {
        const uv1 = p.getAttribute('TEXCOORD_1');
        if (!uv1 || uv1.getComponentType() !== 5126) {
          throw new Error(`${name}.glb TEXCOORD_1 invalid componentType: ${uv1?.getComponentType()}`);
        }
      }
    }

    const kb = (fs.statSync(dstGlb).size / 1024).toFixed(1);
    console.log(`[glb] ${name}.glb: ${totalBefore} -> ${totalAfter} tris, TEXCOORD_1=Float32 verified, ${kb} KB`);
  }
}

async function runBake() {
  const refImg = decodeRgba(REF_IMAGE);
  console.log(`[bake] Decoded reference image: ${refImg.width}x${refImg.height}`);
  buildAtlas(refImg);
  await reprojectGlbs();
  console.log('[bake] Done!');
}

const mode = process.argv[2];
if (mode === '--prep') {
  runPrep();
} else if (mode === '--bake') {
  await runBake();
} else {
  console.error('Usage: node scripts/reproject_road_atlas.mjs <--prep|--bake>');
  process.exit(1);
}
