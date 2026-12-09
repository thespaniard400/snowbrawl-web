import * as THREE from 'three';

export type SfxKey = 'Throw' | 'HitKid' | 'HitSnow' | 'Pack' | 'Footstep' | 'CarHit' | 'CarHorn' | 'CarSkid' | 'CarCrash' | 'CarPass';

const KEY_TO_GROUP: Record<SfxKey | 'TrafficBed', string> = {
  Throw: 'SFX_Throw_Whoosh',
  HitKid: 'SFX_Hit_Kid_Splat',
  HitSnow: 'SFX_Hit_Snow_Poof',
  Pack: 'SFX_Pack_Crunch',
  Footstep: 'SFX_Footstep_Snow',
  CarHit: 'SFX_Car_Hit',
  CarHorn: 'SFX_Car_Horn',
  CarSkid: 'SFX_Car_Skid',
  CarCrash: 'SFX_Car_Crash',
  CarPass: 'SFX_Car_Pass',
  TrafficBed: 'SFX_Town_TrafficBed',
};

/**
 * Web Audio SFX engine with non-repeating random variations, pitch jitter,
 * distance attenuation, low-pass air absorption, stereo panning, and ambient traffic bed.
 */
export class SfxEngine {
  private ctx: AudioContext | null = null;
  private masterGain: GainNode | null = null;
  private trafficBedGain: GainNode | null = null;
  private reverbNode: ConvolverNode | null = null;
  private reverbSendGain: GainNode | null = null;
  private readonly buffers = new Map<string, AudioBuffer[]>();
  private readonly lastIdx = new Map<string, number>();
  private loadingStarted = false;
  private trafficBedStarted = false;
  private trafficBedNode: AudioBufferSourceNode | null = null;
  muted = false;
  masterVolume = 0.85;
  ambientVolume = 0.65;

  private readonly camRight = new THREE.Vector3();
  private readonly toSound = new THREE.Vector3();

  private createOutdoorReverb(ctx: AudioContext): AudioBuffer {
    const length = Math.max(1, Math.floor(ctx.sampleRate * 1.05));
    const buf = ctx.createBuffer(2, length, ctx.sampleRate);
    for (let ch = 0; ch < 2; ch++) {
      const data = buf.getChannelData(ch);
      let lp = 0;
      for (let i = 0; i < length; i++) {
        const t = i / length;
        const env = Math.pow(1 - t, 2.6) * 0.25;
        const white = (Math.random() * 2 - 1) * env;
        lp = lp * 0.65 + white * 0.35;
        data[i] = lp;
      }
    }
    return buf;
  }

  unlock(): void {
    if (!this.ctx) {
      const AC = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
      if (!AC) return;
      this.ctx = new AC();
      this.masterGain = this.ctx.createGain();
      this.masterGain.gain.value = this.muted ? 0 : this.masterVolume;
      this.masterGain.connect(this.ctx.destination);

      this.reverbNode = this.ctx.createConvolver();
      this.reverbNode.buffer = this.createOutdoorReverb(this.ctx);
      this.reverbSendGain = this.ctx.createGain();
      this.reverbSendGain.gain.value = 0.18;
      this.reverbSendGain.connect(this.reverbNode);
      this.reverbNode.connect(this.masterGain);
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
      this.masterGain.gain.setValueAtTime(muted ? 0 : this.masterVolume, this.ctx.currentTime);
    }
  }

  setMasterVolume(v: number): void {
    this.masterVolume = Math.max(0, Math.min(1, v));
    if (this.masterGain && this.ctx && !this.muted) {
      this.masterGain.gain.setValueAtTime(this.masterVolume, this.ctx.currentTime);
    }
  }

  setAmbientVolume(v: number): void {
    this.ambientVolume = Math.max(0, Math.min(1, v));
    if (this.trafficBedGain && this.ctx) {
      this.trafficBedGain.gain.setValueAtTime(0.08 * this.ambientVolume, this.ctx.currentTime);
    }
  }

  private async loadManifest(): Promise<void> {
    if (!this.ctx) return;
    try {
      const res = await fetch('./assets/audio/manifest.json');
      if (!res.ok) return;
      const manifest = (await res.json()) as Record<string, string[]>;

      const tasks: Array<Promise<void>> = [];
      for (const key of Object.keys(KEY_TO_GROUP) as Array<keyof typeof KEY_TO_GROUP>) {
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
      this.startTrafficBed();
    } catch {
      // Audio is non-critical in headless / restricted contexts
    }
  }

  private startTrafficBed(): void {
    if (this.trafficBedStarted || !this.ctx || !this.masterGain || this.trafficBedNode) return;
    const bedList = this.buffers.get('TrafficBed');
    if (!bedList || bedList.length === 0) return;

    this.trafficBedStarted = true;
    const src = this.ctx.createBufferSource();
    src.buffer = bedList[0];
    src.loop = true;

    const lpf = this.ctx.createBiquadFilter();
    lpf.type = 'lowpass';
    lpf.frequency.value = 3200;

    const gain = this.ctx.createGain();
    gain.gain.value = 0.08 * this.ambientVolume;
    this.trafficBedGain = gain;

    src.connect(lpf);
    lpf.connect(gain);
    gain.connect(this.masterGain);
    src.start();
    this.trafficBedNode = src;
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
    if (this.reverbSendGain) {
      panner.connect(this.reverbSendGain);
    }
    src.start();
  }
}
