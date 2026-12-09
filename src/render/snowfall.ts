import * as THREE from 'three';

const MAX_FLAKES = 900;
const HALF_SPAN = 28;
const MIN_Y = 0.2;
const MAX_Y = 26.0;

function createFlakeTexture(): THREE.CanvasTexture {
  const canvas = document.createElement('canvas');
  canvas.width = 32;
  canvas.height = 32;
  const ctx = canvas.getContext('2d')!;
  const grad = ctx.createRadialGradient(16, 16, 1, 16, 16, 15);
  grad.addColorStop(0, 'rgba(255, 255, 255, 1.0)');
  grad.addColorStop(0.45, 'rgba(242, 248, 255, 0.85)');
  grad.addColorStop(1, 'rgba(242, 248, 255, 0.0)');
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, 32, 32);
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

/**
 * Single-draw-call gentle falling snowfall over the Georgetown square.
 */
export class SnowfallParticles {
  readonly points: THREE.Points;
  private readonly geom: THREE.BufferGeometry;
  private readonly posAttr: THREE.BufferAttribute;
  private readonly positions = new Float32Array(MAX_FLAKES * 3);
  private readonly speeds = new Float32Array(MAX_FLAKES);
  private readonly phases = new Float32Array(MAX_FLAKES);
  private readonly sways = new Float32Array(MAX_FLAKES);
  private time = 0;

  constructor() {
    let seed = 7071;
    const rand = (): number => {
      seed = (seed * 1664525 + 1013904223) >>> 0;
      return seed / 4294967296;
    };

    for (let i = 0; i < MAX_FLAKES; i++) {
      this.positions[i * 3] = (rand() * 2 - 1) * HALF_SPAN;
      this.positions[i * 3 + 1] = MIN_Y + rand() * (MAX_Y - MIN_Y);
      this.positions[i * 3 + 2] = (rand() * 2 - 1) * HALF_SPAN;
      this.speeds[i] = 1.1 + rand() * 1.2;
      this.phases[i] = rand() * Math.PI * 2;
      this.sways[i] = 0.25 + rand() * 0.45;
    }

    this.geom = new THREE.BufferGeometry();
    this.posAttr = new THREE.BufferAttribute(this.positions, 3);
    this.posAttr.setUsage(THREE.DynamicDrawUsage);
    this.geom.setAttribute('position', this.posAttr);
    this.geom.setDrawRange(0, MAX_FLAKES);

    const mat = new THREE.PointsMaterial({
      color: 0xf4f8ff,
      map: createFlakeTexture(),
      size: 0.22,
      sizeAttenuation: true,
      transparent: true,
      opacity: 0.78,
      depthWrite: false,
    });

    this.points = new THREE.Points(this.geom, mat);
    this.points.name = 'Snowfall';
    this.points.frustumCulled = false;
  }

  setQuality(q: 'high' | 'medium' | 'low'): void {
    const count = q === 'high' ? MAX_FLAKES : q === 'medium' ? 450 : 150;
    this.geom.setDrawRange(0, count);
  }

  setEnabled(enabled: boolean): void {
    this.points.visible = enabled;
  }

  update(dt: number): void {
    if (!this.points.visible) return;
    const cdt = Math.min(Math.max(dt, 0), 0.05);
    this.time += cdt;

    const activeCount = this.geom.drawRange.count;
    const arr = this.positions;
    const span = HALF_SPAN * 2;

    for (let i = 0; i < activeCount; i++) {
      const idx = i * 3;
      const sway = this.sways[i];
      const ph = this.phases[i];

      let x = arr[idx] + Math.sin(this.time * 0.9 + ph) * sway * cdt;
      let y = arr[idx + 1] - this.speeds[i] * cdt;
      let z = arr[idx + 2] + Math.cos(this.time * 0.7 + ph * 1.3) * sway * 0.8 * cdt;

      if (y < MIN_Y) {
        y = MAX_Y;
      }
      if (x < -HALF_SPAN) x += span;
      else if (x > HALF_SPAN) x -= span;
      if (z < -HALF_SPAN) z += span;
      else if (z > HALF_SPAN) z -= span;

      arr[idx] = x;
      arr[idx + 1] = y;
      arr[idx + 2] = z;
    }

    this.posAttr.needsUpdate = true;
  }
}
