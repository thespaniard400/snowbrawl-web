/**
 * Authoritative deformable snow heightfield (pure TypeScript, zero Three.js/DOM imports).
 * Direct port of Source/Snowbrawl/SnowField.h/.cpp in meters.
 */
export interface DirtyRect {
  x0: number;
  x1: number;
  z0: number;
  z1: number;
}

export type SnowEditOp =
  | ['r']
  | ['b', number, number, number, number, number?, number?]
  | ['w', number, number, number, number, number, number, number, number, number];

function round3(v: number): number {
  return Math.round(v * 1000) / 1000;
}

function clamp(v: number, lo: number, hi: number): number {
  return v < lo ? lo : v > hi ? hi : v;
}

function smoothstep(edge0: number, edge1: number, x: number): number {
  const t = clamp((x - edge0) / (edge1 - edge0), 0, 1);
  return t * t * (3 - 2 * t);
}

/** Deterministic 2D gradient noise in [-1, 1] matching UE FMath::PerlinNoise2D feel. */
function perlin2D(x: number, y: number): number {
  const xi = Math.floor(x);
  const yi = Math.floor(y);
  const xf = x - xi;
  const yf = y - yi;

  const hash = (ix: number, iy: number): number => {
    let h = Math.imul(ix, 374761393) + Math.imul(iy, 668265263);
    h = Math.imul(h ^ (h >>> 13), 1274126177);
    return h ^ (h >>> 16);
  };

  const grad = (ix: number, iy: number, dx: number, dy: number): number => {
    const h = hash(ix, iy) & 7;
    const u = h < 4 ? dx : dy;
    const v = h < 4 ? dy : dx;
    return ((h & 1) !== 0 ? -u : u) + ((h & 2) !== 0 ? -2.0 * v : 2.0 * v);
  };

  const u = xf * xf * xf * (xf * (xf * 6 - 15) + 10);
  const v = yf * yf * yf * (yf * (yf * 6 - 15) + 10);

  const n00 = grad(xi, yi, xf, yf);
  const n10 = grad(xi + 1, yi, xf - 1, yf);
  const n01 = grad(xi, yi + 1, xf, yf - 1);
  const n11 = grad(xi + 1, yi + 1, xf - 1, yf - 1);

  const nx0 = n00 + u * (n10 - n00);
  const nx1 = n01 + u * (n11 - n01);
  return clamp((nx0 + v * (nx1 - nx0)) * 0.45, -1, 1);
}

export class SnowFieldSim {
  readonly gridN = 128;
  readonly cellSize = 0.1925; // 128 * 0.1925 = 24.64 m (half-extent 12.32 m)
  readonly halfExtent = 12.32;
  readonly maxHeight = 9.0;
  readonly minHeight = -2.5;
  readonly smoothPad = 2;
  readonly burstSnowFluff = 2.5;
  readonly burstMinSpread = 0.54;

  readonly side = this.gridN + 1; // 129
  readonly heights = new Float32Array(this.side * this.side);
  private readonly smoothScratch = new Float32Array(this.side * this.side);

  private dirty: DirtyRect | null = null;
  editSeq = 0;
  recordJournal = false;
  readonly journal: SnowEditOp[] = [];
  private readonly pendingOps: SnowEditOp[] = [];

  private pushOp(op: SnowEditOp): void {
    if (!this.recordJournal) return;
    if (this.journal.length >= 4000) {
      this.journal.shift();
    }
    this.journal.push(op);
    this.pendingOps.push(op);
  }

  drainPendingOps(): SnowEditOp[] {
    if (this.pendingOps.length === 0) return [];
    return this.pendingOps.splice(0, this.pendingOps.length);
  }

  applyOp(op: SnowEditOp): void {
    const prev = this.recordJournal;
    this.recordJournal = false;
    try {
      if (op[0] === 'r') {
        this.resetField();
      } else if (op[0] === 'b') {
        this.applyBrush(
          op[1],
          op[2],
          op[3],
          op[4],
          op[5] ?? -Number.MAX_VALUE,
          op[6] ?? -Number.MAX_VALUE
        );
      } else if (op[0] === 'w') {
        this.raiseWall(op[1], op[2], op[3], op[4], op[5], op[6], op[7], op[8], op[9]);
      }
    } finally {
      this.recordJournal = prev;
    }
  }

  idx(x: number, z: number): number {
    return z * this.side + x;
  }

  h(x: number, z: number): number {
    const cx = clamp(x, 0, this.gridN) | 0;
    const cz = clamp(z, 0, this.gridN) | 0;
    return this.heights[cz * this.side + cx];
  }

  /** Nearest-sample height at world XZ (matches ASnowField::GetHeightAtWorld). */
  getHeightAtWorld(wx: number, wz: number): number {
    const gx = Math.round((wx + this.halfExtent) / this.cellSize);
    const gz = Math.round((wz + this.halfExtent) / this.cellSize);
    return this.h(gx, gz);
  }

  /** Smooth bilinear height at world XZ for character grounding and projectile landing. */
  sampleHeightBilinear(wx: number, wz: number): number {
    const fx = clamp((wx + this.halfExtent) / this.cellSize, 0, this.gridN);
    const fz = clamp((wz + this.halfExtent) / this.cellSize, 0, this.gridN);
    const x0 = Math.floor(fx);
    const z0 = Math.floor(fz);
    const x1 = Math.min(x0 + 1, this.gridN);
    const z1 = Math.min(z0 + 1, this.gridN);
    const tx = fx - x0;
    const tz = fz - z0;
    const h00 = this.heights[z0 * this.side + x0];
    const h10 = this.heights[z0 * this.side + x1];
    const h01 = this.heights[z1 * this.side + x0];
    const h11 = this.heights[z1 * this.side + x1];
    const hx0 = h00 + (h10 - h00) * tx;
    const hx1 = h01 + (h11 - h01) * tx;
    return hx0 + (hx1 - hx0) * tz;
  }

  private markDirty(x0: number, x1: number, z0: number, z1: number): void {
    const cx0 = clamp(x0, 0, this.gridN);
    const cx1 = clamp(x1, 0, this.gridN);
    const cz0 = clamp(z0, 0, this.gridN);
    const cz1 = clamp(z1, 0, this.gridN);
    if (!this.dirty) {
      this.dirty = { x0: cx0, x1: cx1, z0: cz0, z1: cz1 };
    } else {
      this.dirty.x0 = Math.min(this.dirty.x0, cx0);
      this.dirty.x1 = Math.max(this.dirty.x1, cx1);
      this.dirty.z0 = Math.min(this.dirty.z0, cz0);
      this.dirty.z1 = Math.max(this.dirty.z1, cz1);
    }
  }

  consumeDirtyRect(): DirtyRect | null {
    const d = this.dirty;
    this.dirty = null;
    return d;
  }

  resetField(): void {
    this.heights.fill(0);
    this.editSeq++;
    this.markDirty(0, this.gridN, 0, this.gridN);
    if (this.recordJournal) {
      this.journal.length = 0;
      this.pendingOps.length = 0;
      this.pushOp(['r']);
    }
  }

  /**
   * Perimeter lock & attenuation:
   * - Outermost border ring (x=0, x=gridN, z=0, z=gridN) stays strictly pinned at 0.
   * - 1-ring-inward is smoothly attenuated (0.35x delta) so edge crashes never pull the border lip up.
   */
  private edgeScale(x: number, z: number): number {
    const edgeDist = Math.min(x, this.gridN - x, z, this.gridN - z);
    if (edgeDist <= 0) return 0;
    if (edgeDist === 1) return 0.35;
    return 1;
  }

  applyBrush(
    wx: number,
    wz: number,
    radius: number,
    delta: number,
    floorCenter = -Number.MAX_VALUE,
    floorRim = -Number.MAX_VALUE
  ): void {
    const gx = (wx + this.halfExtent) / this.cellSize;
    const gz = (wz + this.halfExtent) / this.cellSize;
    const rCells = Math.ceil(radius / this.cellSize) + 1;
    const cx = Math.round(gx);
    const cz = Math.round(gz);

    for (let z = cz - rCells; z <= cz + rCells; z++) {
      if (z < 0 || z > this.gridN) continue;
      const cellZ = z * this.cellSize - this.halfExtent;
      for (let x = cx - rCells; x <= cx + rCells; x++) {
        if (x < 0 || x > this.gridN) continue;
        const cellX = x * this.cellSize - this.halfExtent;
        const dist = Math.hypot(cellX - wx, cellZ - wz);
        if (dist > radius) continue;

        const i = z * this.side + x;
        const scale = this.edgeScale(x, z);
        if (scale === 0) {
          this.heights[i] = 0;
          continue;
        }

        const t = clamp(dist / radius, 0, 1);
        const bowl = (1 - t * t) * (1 - t * t);
        const ht = this.heights[i];
        let newHt: number;
        if (delta >= 0) {
          newHt = ht + delta * scale * Math.sqrt(1 - t * t);
        } else {
          const floorHere = floorRim + (floorCenter - floorRim) * bowl;
          const effFloor = floorHere < 0 ? floorHere * scale : floorHere;
          newHt = Math.min(ht, Math.max(ht + delta * scale * bowl, effFloor));
        }
        this.heights[i] = clamp(newHt, this.minHeight, this.maxHeight);
      }
    }

    const pad = this.smoothPad;
    const lx0 = Math.max(cx - rCells - pad, 0);
    const lx1 = Math.min(cx + rCells + pad, this.gridN);
    const lz0 = Math.max(cz - rCells - pad, 0);
    const lz1 = Math.min(cz + rCells + pad, this.gridN);
    this.smoothCells(lx0, lx1, lz0, lz1, 2);

    this.editSeq++;
    this.markDirty(lx0 - 1, lx1 + 1, lz0 - 1, lz1 + 1);
    if (this.recordJournal) {
      if (floorCenter > -1e30 || floorRim > -1e30) {
        this.pushOp(['b', round3(wx), round3(wz), round3(radius), round3(delta), round3(floorCenter), round3(floorRim)]);
      } else {
        this.pushOp(['b', round3(wx), round3(wz), round3(radius), round3(delta)]);
      }
    }
  }

  /** Pit-safe carve: bottom clamped to maxDepthBelowRim under the lowest ring point outside brush+SmoothPad. */
  carveSafe(wx: number, wz: number, radius: number, delta: number, maxDepthBelowRim = 0.28): void {
    const touchedCells = Math.ceil(radius / this.cellSize) + 1 + this.smoothPad;
    const ringRadius = (touchedCells + 1) * this.cellSize;
    const ringSamples = 24;
    let ringMin = Number.MAX_VALUE;
    for (let i = 0; i < ringSamples; i++) {
      const a = (2 * Math.PI * i) / ringSamples;
      const sample = this.getHeightAtWorld(wx + Math.cos(a) * ringRadius, wz + Math.sin(a) * ringRadius);
      if (sample < ringMin) ringMin = sample;
    }
    this.applyBrush(wx, wz, radius, delta, ringMin - maxDepthBelowRim, ringMin);
  }

  /** Rounded fort wall stroke along segment A-B with union semantics. */
  raiseWall(
    ax: number,
    az: number,
    bx: number,
    bz: number,
    halfThickness = 0.26,
    edge = 0.42,
    height = 2.4,
    step = 0.45,
    smoothPasses = 2
  ): void {
    const reach = halfThickness + edge;
    const x0 = Math.max(Math.floor((Math.min(ax, bx) - reach + this.halfExtent) / this.cellSize), 0);
    const x1 = Math.min(Math.ceil((Math.max(ax, bx) + reach + this.halfExtent) / this.cellSize), this.gridN);
    const z0 = Math.max(Math.floor((Math.min(az, bz) - reach + this.halfExtent) / this.cellSize), 0);
    const z1 = Math.min(Math.ceil((Math.max(az, bz) + reach + this.halfExtent) / this.cellSize), this.gridN);

    const abx = bx - ax;
    const abz = bz - az;
    const abLen2 = Math.max(abx * abx + abz * abz, 1e-8);
    const abLen = Math.sqrt(abLen2);

    for (let z = z0; z <= z1; z++) {
      const pz = z * this.cellSize - this.halfExtent;
      for (let x = x0; x <= x1; x++) {
        const px = x * this.cellSize - this.halfExtent;
        const t = clamp(((px - ax) * abx + (pz - az) * abz) / abLen2, 0, 1);
        const d = Math.hypot(px - (ax + abx * t), pz - (az + abz * t));
        if (d >= reach) continue;

        const i = z * this.side + x;
        const scale = this.edgeScale(x, z);
        if (scale === 0) {
          this.heights[i] = 0;
          continue;
        }

        const u = d <= halfThickness ? 0 : (d - halfThickness) / Math.max(edge, 0.01);
        const bell = (1 - u * u) * (1 - u * u);
        const alongFromEnd = Math.min(t, 1 - t) * abLen;
        const taper = 0.78 + 0.22 * smoothstep(0, 0.7, alongFromEnd);
        // Scale matches UE PerlinNoise2D(W_cm * 0.021) = W_m * 2.1
        const lumps = 1 + 0.07 * perlin2D(px * 2.1, pz * 2.1);
        const target = Math.min(height * bell * taper * lumps * scale, this.maxHeight);

        const ht = this.heights[i];
        if (target > ht) {
          this.heights[i] = Math.min(target, ht + step * scale);
        }
      }
    }

    if (smoothPasses > 0) {
      this.smoothCells(x0 - this.smoothPad, x1 + this.smoothPad, z0 - this.smoothPad, z1 + this.smoothPad, smoothPasses);
    }

    this.editSeq++;
    this.markDirty(x0 - this.smoothPad - 1, x1 + this.smoothPad + 1, z0 - this.smoothPad - 1, z1 + this.smoothPad + 1);
    if (this.recordJournal) {
      this.pushOp([
        'w',
        round3(ax),
        round3(az),
        round3(bx),
        round3(bz),
        round3(halfThickness),
        round3(edge),
        round3(height),
        round3(step),
        smoothPasses,
      ]);
    }
  }

  depositBurst(wx: number, wz: number, ballRadius: number): void {
    const spread = Math.max(ballRadius * 1.5, this.burstMinSpread);
    const volume = this.burstSnowFluff * (4 / 3) * Math.PI * ballRadius ** 3;
    const volDelta = volume / ((2 / 3) * Math.PI * spread * spread);
    const delta = Math.max(volDelta, ballRadius * 1.4);
    this.applyBrush(wx, wz, spread, delta);
  }

  measureSnowVolume(
    ax: number,
    az: number,
    bx: number,
    bz: number,
    halfWidth: number,
    aboveLocal: number
  ): { volume: number; peak: number } {
    const x0 = Math.max(Math.floor((Math.min(ax, bx) - halfWidth + this.halfExtent) / this.cellSize), 0);
    const x1 = Math.min(Math.ceil((Math.max(ax, bx) + halfWidth + this.halfExtent) / this.cellSize), this.gridN);
    const z0 = Math.max(Math.floor((Math.min(az, bz) - halfWidth + this.halfExtent) / this.cellSize), 0);
    const z1 = Math.min(Math.ceil((Math.max(az, bz) + halfWidth + this.halfExtent) / this.cellSize), this.gridN);
    const abx = bx - ax;
    const abz = bz - az;
    const abLen2 = Math.max(abx * abx + abz * abz, 1e-8);
    const cellArea = this.cellSize * this.cellSize;

    let volume = 0;
    let peak = aboveLocal;
    for (let z = z0; z <= z1; z++) {
      const pz = z * this.cellSize - this.halfExtent;
      for (let x = x0; x <= x1; x++) {
        const px = x * this.cellSize - this.halfExtent;
        const t = clamp(((px - ax) * abx + (pz - az) * abz) / abLen2, 0, 1);
        if (Math.hypot(px - (ax + abx * t), pz - (az + abz * t)) > halfWidth) continue;
        const ht = this.heights[z * this.side + x];
        if (ht > aboveLocal) {
          volume += (ht - aboveLocal) * cellArea;
          if (ht > peak) peak = ht;
        }
      }
    }
    return { volume, peak };
  }

  measureTallArea(aboveLocal: number): number {
    let count = 0;
    for (let i = 0; i < this.heights.length; i++) {
      if (this.heights[i] > aboveLocal) count++;
    }
    return count * this.cellSize * this.cellSize;
  }

  /** Isotropic Jacobi 3x3 Gaussian smoothing (preserves pinned border ring and attenuates 1-ring-inward). */
  private smoothCells(x0: number, x1: number, z0: number, z1: number, passes: number): void {
    const sx0 = clamp(x0, 0, this.gridN) | 0;
    const sx1 = clamp(x1, 0, this.gridN) | 0;
    const sz0 = clamp(z0, 0, this.gridN) | 0;
    const sz1 = clamp(z1, 0, this.gridN) | 0;

    for (let pass = 0; pass < passes; pass++) {
      for (let z = sz0; z <= sz1; z++) {
        for (let x = sx0; x <= sx1; x++) {
          const scale = this.edgeScale(x, z);
          if (scale === 0) {
            this.smoothScratch[z * this.side + x] = 0;
            continue;
          }
          const sum =
            4 * this.h(x, z) +
            2 * (this.h(x - 1, z) + this.h(x + 1, z) + this.h(x, z - 1) + this.h(x, z + 1)) +
            (this.h(x - 1, z - 1) + this.h(x + 1, z - 1) + this.h(x - 1, z + 1) + this.h(x + 1, z + 1));
          const avg = sum / 16;
          if (scale < 1) {
            const cur = this.heights[z * this.side + x];
            this.smoothScratch[z * this.side + x] = cur + (avg - cur) * scale;
          } else {
            this.smoothScratch[z * this.side + x] = avg;
          }
        }
      }
      for (let z = sz0; z <= sz1; z++) {
        const rowOff = z * this.side;
        for (let x = sx0; x <= sx1; x++) {
          this.heights[rowOff + x] = this.smoothScratch[rowOff + x];
        }
      }
    }
  }
}
