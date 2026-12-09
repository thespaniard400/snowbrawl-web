import { TOWN } from './coords';

export const ARENA_WALK_LIMIT = TOWN.F - 0.45; // 11.87 m
export const ARENA_HARD_EDGE = 12.2; // 1220 uu (TownLayout::F - 12 cm)

const FENCE_OUT = TOWN.F + 0.25; // 12.57 m
const FENCE_ARM_LEN = (3 * (2 * FENCE_OUT)) / 12; // 6.285 m
const FENCE_INNER = FENCE_OUT - FENCE_ARM_LEN - 0.08;
const FENCE_OUTER = FENCE_OUT + 0.12;
const FENCE_HALF_THICK = 0.12;

const LAMP_C = TOWN.F0 + 1.85; // 13.37 m
const LAMP_RADIUS = 0.25;

const BENCH_OUT = TOWN.CURB_OUT + 0.45; // 13.27 m
const BENCH_ALONG = -7.0;
const BENCH_HALF_LEN = 0.85;
const BENCH_HALF_DEPTH = 0.25;

export interface ObstacleHit {
  hit: boolean;
  contactX: number;
  contactZ: number;
}

function clamp(v: number, lo: number, hi: number): number {
  return v < lo ? lo : v > hi ? hi : v;
}

function circleIntersectsAabb(
  cx: number,
  cz: number,
  r: number,
  minX: number,
  maxX: number,
  minZ: number,
  maxZ: number
): { hit: boolean; hx: number; hz: number } {
  const qx = clamp(cx, minX, maxX);
  const qz = clamp(cz, minZ, maxZ);
  const dx = cx - qx;
  const dz = cz - qz;
  if (dx * dx + dz * dz <= r * r) {
    return { hit: true, hx: qx, hz: qz };
  }
  return { hit: false, hx: 0, hz: 0 };
}

/**
 * Checks static above-ground obstacles (corner fences, lamps, benches, building facades).
 * Open fence center gaps [-6.20, +6.20] let launched boulders roll out into the street!
 */
export function hitsTownObstacle(x: number, z: number, radius: number): ObstacleHit {
  const r = Math.max(radius * 0.8, 0.12);

  // 1) Corner fence arms (4 sides x 2 outer arms, open center gap)
  for (const sgn of [-1, 1]) {
    const lineMin = sgn * FENCE_OUT - FENCE_HALF_THICK;
    const lineMax = sgn * FENCE_OUT + FENCE_HALF_THICK;
    for (const endSgn of [-1, 1]) {
      const a0 = endSgn > 0 ? FENCE_INNER : -FENCE_OUTER;
      const a1 = endSgn > 0 ? FENCE_OUTER : -FENCE_INNER;

      // North / South fence arms (along X)
      const hNS = circleIntersectsAabb(x, z, r, a0, a1, lineMin, lineMax);
      if (hNS.hit) return { hit: true, contactX: hNS.hx, contactZ: hNS.hz };

      // East / West fence arms (along Z)
      const hEW = circleIntersectsAabb(x, z, r, lineMin, lineMax, a0, a1);
      if (hEW.hit) return { hit: true, contactX: hEW.hx, contactZ: hEW.hz };
    }
  }

  // 2) 4 Corner lamps
  for (const sx of [-1, 1]) {
    for (const sz of [-1, 1]) {
      const lx = sx * LAMP_C;
      const lz = sz * LAMP_C;
      const dx = x - lx;
      const dz = z - lz;
      const sumR = r + LAMP_RADIUS;
      if (dx * dx + dz * dz <= sumR * sumR) {
        const len = Math.hypot(dx, dz) || 1;
        return {
          hit: true,
          contactX: lx + (dx / len) * LAMP_RADIUS,
          contactZ: lz + (dz / len) * LAMP_RADIUS,
        };
      }
    }
  }

  // 3) 4 Inner-sidewalk park benches
  const sides: Array<[number, number]> = [
    [0, 1],
    [0, -1],
    [1, 0],
    [-1, 0],
  ];
  for (const [nx, nz] of sides) {
    const cx = nx === 0 ? BENCH_ALONG : BENCH_OUT * nx;
    const cz = nx === 0 ? BENCH_OUT * nz : BENCH_ALONG;
    const hx = nx === 0 ? BENCH_HALF_LEN : BENCH_HALF_DEPTH;
    const hz = nx === 0 ? BENCH_HALF_DEPTH : BENCH_HALF_LEN;
    const hB = circleIntersectsAabb(x, z, r, cx - hx, cx + hx, cz - hz, cz + hz);
    if (hB.hit) return { hit: true, contactX: hB.hx, contactZ: hB.hz };
  }

  // 4) Building facades (non-street bands outside TOWN.FRONT = 23.22 m)
  const inStreetBandX = Math.abs(x) > TOWN.STREET_IN && Math.abs(x) < TOWN.STREET_OUT;
  const inStreetBandZ = Math.abs(z) > TOWN.STREET_IN && Math.abs(z) < TOWN.STREET_OUT;
  if (!inStreetBandX && Math.abs(z) + r >= TOWN.FRONT && Math.abs(x) <= TOWN.LIMIT) {
    return { hit: true, contactX: x, contactZ: Math.sign(z) * TOWN.FRONT };
  }
  if (!inStreetBandZ && Math.abs(x) + r >= TOWN.FRONT && Math.abs(z) <= TOWN.LIMIT) {
    return { hit: true, contactX: Math.sign(x) * TOWN.FRONT, contactZ: z };
  }

  return { hit: false, contactX: 0, contactZ: 0 };
}

/** Keeps living fighters inside the fenced snow square [-F + radius, +F - radius]. */
export function clampToArena(x: number, z: number, radius: number): [number, number] {
  const lim = TOWN.F - radius;
  return [clamp(x, -lim, lim), clamp(z, -lim, lim)];
}
