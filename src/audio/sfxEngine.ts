import * as THREE from 'three';

export type SfxKey = 'Throw' | 'HitKid' | 'HitSnow' | 'Pack' | 'Footstep';

const KEY_TO_GROUP: Record<SfxKey, string> = {
  Throw: 'SFX_Throw_Whoosh',
  HitKid: 'SFX_Hit_Kid_Splat',
  HitSnow: 'SFX_Hit_Snow_Poof',
  Pack: 'SFX_Pack_Crunch',
  Footstep: 'SFX_Footstep_Snow',
};

/**
 * Web Audio SFX engine with non-repeating random variations, pitch jitter,
 * distance attenuation, low-pass air absorption, and stereo panning matching SnowSfx.cpp.
 */
export class SfxEngine {
  private ctx: AudioContext | null = null;
  private masterGain: GainNode | null = null;
  private readonly buffers = new Map<SfxKey, AudioBuffer[]>();
  private readonly lastIdx = new Map<SfxKey, number>();
  private loadingStarted = false;
  muted = false;

  private readonly camRight = new THREE.Vector3();
  private readonly toSound = new THREE.Vector3();

  unlock(): void {
    if (!this.ctx) {
      const AC = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
      if (!AC) return;
      this.ctx = new AC();
      this.masterGain = this.ctx.createGain();
      this.masterGain.gain.value = this.muted ? 0 : 0.85;
      this.masterGain.connect(this.ctx.destination);
    }
    if (this.ctx.state === 'suspended') {
      void this.ctx.resume();
    }
    if (!this.loadingStarted) {
      this.loadingStarted = true;
      void this.loadManifest();
    }
  }

  setMuted(muted: boolean): void {
    this.muted = muted;
    if (this.masterGain && this.ctx) {
      this.masterGain.gain.setValueAtTime(muted ? 0 : 0.85, this.ctx.currentTime);
    }
  }

  private async loadManifest(): Promise<void> {
    if (!this.ctx) return;
    try {
      const res = await fetch('./assets/audio/manifest.json');
      if (!res.ok) return;
      const manifest = (await res.json()) as Record<string, string[]>;

      const tasks: Array<Promise<void>> = [];
      for (const key of Object.keys(KEY_TO_GROUP) as SfxKey[]) {
        const group = KEY_TO_GROUP[key];
        const files = manifest[group] ?? [];
        const decoded: AudioBuffer[] = [];
        this.buffers.set(key, decoded);

        for (const file of files) {
          tasks.push(
            (async () => {
              const r = await fetch(`./assets/audio/${file}`);
              if (!r.ok || !this.ctx) return;
              const arr = await r.arrayBuffer();
              const buf = await this.ctx.decodeAudioData(arr);
              decoded.push(buf);
            })()
          );
        }
      }
      await Promise.all(tasks);
    } catch {
      // Audio is non-critical in headless / restricted contexts
    }
  }

  playAt(
    key: SfxKey,
    wx: number,
    wy: number,
    wz: number,
    camera: THREE.Camera,
    volume = 1.0,
    pitch = 1.0,
    pitchJitter = 0.08
  ): void {
    if (this.muted || !this.ctx || !this.masterGain || this.ctx.state !== 'running') return;
    const list = this.buffers.get(key);
    if (!list || list.length === 0) return;

    let idx = Math.floor(Math.random() * list.length);
    if (list.length > 1 && idx === this.lastIdx.get(key)) {
      idx = (idx + 1 + Math.floor(Math.random() * (list.length - 1))) % list.length;
    }
    this.lastIdx.set(key, idx);

    const src = this.ctx.createBufferSource();
    src.buffer = list[idx];
    src.playbackRate.value = pitch * (1 + (Math.random() * 2 - 1) * pitchJitter);

    // Distance attenuation + air-absorption LPF matching SnowSfx.cpp (15..80 m falloff)
    this.toSound.set(wx, wy, wz).sub(camera.position);
    const dist = this.toSound.length();
    const atten = Math.max(0.15, 1 - Math.max(0, dist - 15) / 65);

    const lpf = this.ctx.createBiquadFilter();
    lpf.type = 'lowpass';
    const lpfT = Math.min(1, Math.max(0, (dist - 10) / 45));
    lpf.frequency.value = 20000 - lpfT * (20000 - 3000);

    const gain = this.ctx.createGain();
    gain.gain.value = volume * atten;

    const panner = this.ctx.createStereoPanner();
    if (dist > 1e-3) {
      this.camRight.setFromMatrixColumn(camera.matrixWorld, 0).normalize();
      const pan = Math.max(-0.85, Math.min(0.85, this.camRight.dot(this.toSound.divideScalar(dist))));
      panner.pan.value = pan;
    }

    src.connect(lpf);
    lpf.connect(gain);
    gain.connect(panner);
    panner.connect(this.masterGain);
    src.start();
  }
}
