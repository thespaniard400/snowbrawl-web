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

interface PendingPlay {
  key: SfxKey;
  wx: number;
  wy: number;
  wz: number;
  camera: THREE.Camera;
  volume: number;
  pitch: number;
  pitchJitter: number;
  queuedAtMs: number;
}

interface BoulderRollNodes {
  src: AudioBufferSourceNode;
  rumbleFilter: BiquadFilterNode;
  rumbleGain: GainNode;
  crunchFilter: BiquadFilterNode;
  crunchGain: GainNode;
  rollGain: GainNode;
  reverbTap: GainNode | null;
}

interface EmergencySirenNodes {
  osc: OscillatorNode;
  subOsc: OscillatorNode;
  subGain: GainNode;
  filter: BiquadFilterNode;
  gain: GainNode;
  panner: StereoPannerNode;
  reverbTap: GainNode | null;
}

/**
 * Web Audio SFX engine with non-repeating random variations, pitch jitter,
 * distance attenuation, low-pass air absorption, stereo panning, ambient traffic bed,
 * and procedural progressive boulder rolling + full-size climax SFX.
 */
export class SfxEngine {
  private ctx: AudioContext | null = null;
  private masterGain: GainNode | null = null;
  private trafficBedGain: GainNode | null = null;
  private reverbNode: ConvolverNode | null = null;
  private reverbSendGain: GainNode | null = null;
  private readonly buffers = new Map<string, AudioBuffer[]>();
  private readonly lastIdx = new Map<string, number>();
  private readonly pendingPlays: PendingPlay[] = [];
  private loadingStarted = false;
  private trafficBedStarted = false;
  private trafficBedNode: AudioBufferSourceNode | null = null;
  private unlockListenersBound = false;

  private boulderNoiseBuffer: AudioBuffer | null = null;
  private boulderRollNodes: BoulderRollNodes | null = null;
  private boulderFullPlayed = false;
  private emergencySirenNodes: EmergencySirenNodes | null = null;

  muted = false;
  masterVolume = 0.85;
  ambientVolume = 0.65;

  private readonly camRight = new THREE.Vector3();
  private readonly toSound = new THREE.Vector3();

  private readonly handleGestureUnlock = (): void => {
    this.unlock();
  };

  constructor() {
    this.bindUnlockListeners();
  }

  private bindUnlockListeners(): void {
    if (this.unlockListenersBound || typeof window === 'undefined') return;
    this.unlockListenersBound = true;
    const opts: AddEventListenerOptions = { capture: true, passive: true };
    window.addEventListener('pointerdown', this.handleGestureUnlock, opts);
    window.addEventListener('keydown', this.handleGestureUnlock, opts);
    window.addEventListener('touchstart', this.handleGestureUnlock, opts);
  }

  private removeUnlockListeners(): void {
    if (!this.unlockListenersBound || typeof window === 'undefined') return;
    this.unlockListenersBound = false;
    const opts: EventListenerOptions = { capture: true };
    window.removeEventListener('pointerdown', this.handleGestureUnlock, opts);
    window.removeEventListener('keydown', this.handleGestureUnlock, opts);
    window.removeEventListener('touchstart', this.handleGestureUnlock, opts);
  }

  private applyMasterGain(ctx: AudioContext): void {
    if (!this.masterGain) return;
    const target = this.muted ? 0 : this.masterVolume;
    this.masterGain.gain.cancelScheduledValues(ctx.currentTime);
    this.masterGain.gain.setValueAtTime(target, ctx.currentTime);
  }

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

  private getOrCreateBoulderNoiseBuffer(ctx: AudioContext): AudioBuffer {
    if (this.boulderNoiseBuffer && this.boulderNoiseBuffer.sampleRate === ctx.sampleRate) {
      return this.boulderNoiseBuffer;
    }
    const durationSec = 1.6;
    const length = Math.max(256, Math.floor(ctx.sampleRate * durationSec));
    const buf = ctx.createBuffer(1, length, ctx.sampleRate);
    const data = buf.getChannelData(0);

    // Textured granular snow-crunch noise with smooth periodic loop crossfade
    let lp = 0;
    for (let i = 0; i < length; i++) {
      const white = Math.random() * 2 - 1;
      lp = lp * 0.72 + white * 0.28;
      const grain = 0.75 + 0.25 * Math.sin((i / ctx.sampleRate) * Math.PI * 2 * 11);
      const grit = Math.random() < 0.04 ? (Math.random() * 2 - 1) * 0.65 : 0;
      data[i] = Math.max(-1, Math.min(1, (lp * 0.8 + white * 0.35) * grain + grit));
    }

    const fadeSamples = Math.min(512, Math.floor(length * 0.1));
    for (let i = 0; i < fadeSamples; i++) {
      const w = i / fadeSamples;
      const tailIdx = length - fadeSamples + i;
      const blended = data[i] * w + data[tailIdx] * (1 - w);
      data[i] = blended;
      data[tailIdx] = blended;
    }

    this.boulderNoiseBuffer = buf;
    return buf;
  }

  unlock(): void {
    if (typeof window === 'undefined') return;
    if (!this.ctx) {
      const AC =
        window.AudioContext ||
        (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
      if (!AC) return;
      const ctx = new AC();
      this.ctx = ctx;

      this.masterGain = ctx.createGain();
      this.masterGain.gain.setValueAtTime(this.muted ? 0 : this.masterVolume, ctx.currentTime);
      this.masterGain.connect(ctx.destination);

      this.reverbNode = ctx.createConvolver();
      this.reverbNode.buffer = this.createOutdoorReverb(ctx);
      this.reverbSendGain = ctx.createGain();
      this.reverbSendGain.gain.setValueAtTime(0.18, ctx.currentTime);
      this.reverbSendGain.connect(this.reverbNode);
      this.reverbNode.connect(this.masterGain);

      ctx.onstatechange = () => {
        if (this.ctx !== ctx) return;
        if (ctx.state === 'running') {
          this.applyMasterGain(ctx);
          if (this.trafficBedGain) {
            this.trafficBedGain.gain.setValueAtTime(0.08 * this.ambientVolume, ctx.currentTime);
          }
          this.removeUnlockListeners();
          this.flushPendingPlays();
        }
      };
    }

    const ctx = this.ctx;
    this.applyMasterGain(ctx);

    if (ctx.state !== 'running') {
      void ctx.resume().then(
        () => {
          if (this.ctx !== ctx) return;
          this.applyMasterGain(ctx);
          if (this.trafficBedGain) {
            this.trafficBedGain.gain.setValueAtTime(0.08 * this.ambientVolume, ctx.currentTime);
          }
          if (ctx.state === 'running') {
            this.removeUnlockListeners();
            this.flushPendingPlays();
          }
        },
        () => {
          // Autoplay gate may reject non-gesture calls; next user gesture will retry
        }
      );
    } else {
      this.removeUnlockListeners();
      this.flushPendingPlays();
    }

    if (!this.loadingStarted) {
      this.loadingStarted = true;
      void this.loadManifest();
    }
  }

  setMuted(muted: boolean): void {
    this.muted = muted;
    if (this.masterGain && this.ctx) {
      this.applyMasterGain(this.ctx);
    }
    if (muted) {
      this.pendingPlays.length = 0;
      this.stopBoulderRoll(true);
      this.stopEmergencySiren(true);
    } else if (this.ctx && this.ctx.state !== 'running') {
      this.unlock();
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
    gain.gain.setValueAtTime(0.08 * this.ambientVolume, this.ctx.currentTime);
    this.trafficBedGain = gain;

    this.applyMasterGain(this.ctx);
    src.connect(lpf);
    lpf.connect(gain);
    gain.connect(this.masterGain);
    src.start();
    this.trafficBedNode = src;
  }

  private flushPendingPlays(): void {
    if (this.pendingPlays.length === 0) return;
    if (this.muted || !this.ctx || !this.masterGain || this.ctx.state !== 'running') return;
    const nowMs = typeof performance !== 'undefined' ? performance.now() : Date.now();
    const queued = this.pendingPlays.splice(0, this.pendingPlays.length);
    for (const item of queued) {
      if (nowMs - item.queuedAtMs > 250) continue;
      this.playAtNow(item.key, item.wx, item.wy, item.wz, item.camera, item.volume, item.pitch, item.pitchJitter);
    }
  }

  private stopBoulderRoll(resetFullFlag: boolean): void {
    if (resetFullFlag) {
      this.boulderFullPlayed = false;
    }
    const nodes = this.boulderRollNodes;
    if (!nodes) return;
    this.boulderRollNodes = null;

    const ctx = this.ctx;
    if (!ctx) {
      try {
        nodes.src.stop();
      } catch {
        // Ignore already-stopped source
      }
      nodes.rollGain.disconnect();
      nodes.reverbTap?.disconnect();
      return;
    }

    const now = ctx.currentTime;
    const currentGain = Math.max(0.0001, nodes.rollGain.gain.value);
    nodes.rollGain.gain.cancelScheduledValues(now);
    nodes.rollGain.gain.setValueAtTime(currentGain, now);
    nodes.rollGain.gain.linearRampToValueAtTime(0, now + 0.06);

    nodes.src.onended = () => {
      nodes.src.disconnect();
      nodes.rumbleFilter.disconnect();
      nodes.rumbleGain.disconnect();
      nodes.crunchFilter.disconnect();
      nodes.crunchGain.disconnect();
      nodes.rollGain.disconnect();
      nodes.reverbTap?.disconnect();
    };
    try {
      nodes.src.stop(now + 0.07);
    } catch {
      // Ignore already-stopped source
    }
  }

  private playBoulderFullClimax(now: number): void {
    if (!this.ctx || !this.masterGain) return;
    const ctx = this.ctx;

    // 1) Weighty packed-snow thump (pitch-dropping sub body + lowpassed crunch burst)
    const thumpOsc = ctx.createOscillator();
    thumpOsc.type = 'triangle';
    thumpOsc.frequency.setValueAtTime(140, now);
    thumpOsc.frequency.exponentialRampToValueAtTime(46, now + 0.16);

    const thumpGain = ctx.createGain();
    thumpGain.gain.setValueAtTime(0.0001, now);
    thumpGain.gain.linearRampToValueAtTime(0.42, now + 0.008);
    thumpGain.gain.exponentialRampToValueAtTime(0.0001, now + 0.2);

    thumpOsc.connect(thumpGain);
    thumpGain.connect(this.masterGain);
    thumpOsc.start(now);
    thumpOsc.stop(now + 0.22);

    const burstSrc = ctx.createBufferSource();
    burstSrc.buffer = this.getOrCreateBoulderNoiseBuffer(ctx);
    const burstLpf = ctx.createBiquadFilter();
    burstLpf.type = 'lowpass';
    burstLpf.frequency.setValueAtTime(420, now);
    burstLpf.frequency.exponentialRampToValueAtTime(150, now + 0.15);

    const burstGain = ctx.createGain();
    burstGain.gain.setValueAtTime(0.0001, now);
    burstGain.gain.linearRampToValueAtTime(0.32, now + 0.006);
    burstGain.gain.exponentialRampToValueAtTime(0.0001, now + 0.16);

    burstSrc.connect(burstLpf);
    burstLpf.connect(burstGain);
    burstGain.connect(this.masterGain);
    burstSrc.start(now);
    burstSrc.stop(now + 0.18);

    // 2) Crisp, unmistakable harmonic chime (A5 -> E6 -> A6 crystal shimmer)
    const chimeNotes: Array<[number, number, number, number]> = [
      [880.0, 0.0, 0.2, 0.26],
      [1318.51, 0.032, 0.22, 0.34],
      [1760.0, 0.064, 0.16, 0.38],
    ];
    for (const [freq, delay, peak, dur] of chimeNotes) {
      const start = now + delay;
      const osc = ctx.createOscillator();
      osc.type = 'sine';
      osc.frequency.setValueAtTime(freq, start);

      const g = ctx.createGain();
      g.gain.setValueAtTime(0.0001, start);
      g.gain.linearRampToValueAtTime(peak, start + 0.008);
      g.gain.exponentialRampToValueAtTime(0.0001, start + dur);

      osc.connect(g);
      g.connect(this.masterGain);
      if (this.reverbSendGain) {
        g.connect(this.reverbSendGain);
      }
      osc.start(start);
      osc.stop(start + dur + 0.02);
    }
  }

  /**
   * Updates continuous procedural snow-boulder rolling audio while building/aiming a boulder.
   * Smoothly ramps filter center frequencies & gain as `radiusNorm` grows [0 -> 1],
   * plays an unmistakable harmonic climax + thump on edge transition to `isFullSize`,
   * and fades out within ~60 ms when inactive or muted.
   */
  updateBoulderRoll(active: boolean, radiusNorm: number, isFullSize: boolean): void {
    if (!active || this.muted) {
      this.stopBoulderRoll(true);
      return;
    }
    if (!this.ctx || !this.masterGain || this.ctx.state !== 'running') {
      this.stopBoulderRoll(false);
      return;
    }

    const ctx = this.ctx;
    const now = ctx.currentTime;
    const r = Math.max(0, Math.min(1, Number.isFinite(radiusNorm) ? radiusNorm : 0));

    if (!this.boulderRollNodes) {
      const src = ctx.createBufferSource();
      src.buffer = this.getOrCreateBoulderNoiseBuffer(ctx);
      src.loop = true;

      const rumbleFilter = ctx.createBiquadFilter();
      rumbleFilter.type = 'lowpass';
      rumbleFilter.Q.setValueAtTime(1.25, now);
      rumbleFilter.frequency.setValueAtTime(180 + r * 240, now);

      const rumbleGain = ctx.createGain();
      rumbleGain.gain.setValueAtTime(0.24 + r * 0.36, now);

      const crunchFilter = ctx.createBiquadFilter();
      crunchFilter.type = 'bandpass';
      crunchFilter.Q.setValueAtTime(1.5, now);
      crunchFilter.frequency.setValueAtTime(900 + r * 1700, now);

      const crunchGain = ctx.createGain();
      crunchGain.gain.setValueAtTime(0.14 + r * 0.24, now);

      const rollGain = ctx.createGain();
      rollGain.gain.setValueAtTime(0.0001, now);

      let reverbTap: GainNode | null = null;
      src.connect(rumbleFilter);
      rumbleFilter.connect(rumbleGain);
      rumbleGain.connect(rollGain);

      src.connect(crunchFilter);
      crunchFilter.connect(crunchGain);
      crunchGain.connect(rollGain);

      rollGain.connect(this.masterGain);
      if (this.reverbSendGain) {
        reverbTap = ctx.createGain();
        reverbTap.gain.setValueAtTime(0.14, now);
        rollGain.connect(reverbTap);
        reverbTap.connect(this.reverbSendGain);
      }

      src.start(now);
      this.boulderRollNodes = {
        src,
        rumbleFilter,
        rumbleGain,
        crunchFilter,
        crunchGain,
        rollGain,
        reverbTap,
      };
    }

    const nodes = this.boulderRollNodes;
    const rollWobble = 1 + 0.08 * Math.sin(now * (7.5 + r * 5.0));
    const crunchWobble = 1 + 0.06 * Math.cos(now * (9.5 + r * 4.0));

    const rumbleFreq = (180 + r * 240) * rollWobble;
    const crunchFreq = (900 + r * 1700) * crunchWobble;
    const playbackRate = 0.85 + r * 0.35;
    const targetRollGain = (0.28 + r * 0.44) * (isFullSize ? 1.06 : 1.0);

    nodes.src.playbackRate.setTargetAtTime(playbackRate, now, 0.04);
    nodes.rumbleFilter.frequency.setTargetAtTime(rumbleFreq, now, 0.035);
    nodes.rumbleGain.gain.setTargetAtTime(0.24 + r * 0.36, now, 0.035);
    nodes.crunchFilter.frequency.setTargetAtTime(crunchFreq, now, 0.035);
    nodes.crunchGain.gain.setTargetAtTime(0.14 + r * 0.24, now, 0.035);
    nodes.rollGain.gain.setTargetAtTime(targetRollGain, now, 0.035);

    if (isFullSize && !this.boulderFullPlayed) {
      this.boulderFullPlayed = true;
      this.playBoulderFullClimax(now);
    }
  }

  private stopEmergencySiren(fadeOut: boolean): void {
    const nodes = this.emergencySirenNodes;
    if (!nodes) return;
    this.emergencySirenNodes = null;

    const cleanup = (): void => {
      try {
        nodes.osc.disconnect();
        nodes.subOsc.disconnect();
        nodes.subGain.disconnect();
        nodes.filter.disconnect();
        nodes.gain.disconnect();
        nodes.panner.disconnect();
        nodes.reverbTap?.disconnect();
      } catch {
        // Ignore disconnect cleanup errors
      }
    };

    const ctx = this.ctx;
    if (!ctx || !fadeOut) {
      try {
        nodes.osc.stop();
        nodes.subOsc.stop();
      } catch {
        // Ignore already-stopped oscillators
      }
      cleanup();
      return;
    }

    const now = ctx.currentTime;
    const currentGain = Math.max(0.0001, nodes.gain.gain.value);
    nodes.gain.gain.cancelScheduledValues(now);
    nodes.gain.gain.setValueAtTime(currentGain, now);
    nodes.gain.gain.linearRampToValueAtTime(0, now + 0.06);

    nodes.osc.onended = cleanup;
    try {
      nodes.osc.stop(now + 0.07);
      nodes.subOsc.stop(now + 0.07);
    } catch {
      cleanup();
    }
  }

  updateEmergencySiren(target: { kind: 'police' | 'firetruck'; x: number; y: number; z: number } | null, camera: THREE.Camera): void {
    if (!target || this.muted) {
      this.stopEmergencySiren(true);
      return;
    }
    if (!this.ctx || !this.masterGain || this.ctx.state !== 'running') {
      this.stopEmergencySiren(false);
      return;
    }

    const ctx = this.ctx;
    const now = ctx.currentTime;

    if (!this.emergencySirenNodes) {
      const osc = ctx.createOscillator();
      osc.type = 'sawtooth';

      const subOsc = ctx.createOscillator();
      subOsc.type = 'triangle';

      const subGain = ctx.createGain();
      subGain.gain.setValueAtTime(0.35, now);

      const filter = ctx.createBiquadFilter();
      filter.type = 'bandpass';

      const gain = ctx.createGain();
      gain.gain.setValueAtTime(0.0001, now);

      const panner = ctx.createStereoPanner();

      osc.connect(filter);
      subOsc.connect(subGain);
      subGain.connect(filter);
      filter.connect(gain);
      gain.connect(panner);
      panner.connect(this.masterGain);

      let reverbTap: GainNode | null = null;
      if (this.reverbSendGain) {
        reverbTap = ctx.createGain();
        reverbTap.gain.setValueAtTime(0.22, now);
        panner.connect(reverbTap);
        reverbTap.connect(this.reverbSendGain);
      }

      osc.start(now);
      subOsc.start(now);

      this.emergencySirenNodes = {
        osc,
        subOsc,
        subGain,
        filter,
        gain,
        panner,
        reverbTap,
      };
    }

    const nodes = this.emergencySirenNodes;
    const rate = target.kind === 'firetruck' ? 0.42 : 1.35;
    const lfo = 0.5 - 0.5 * Math.cos(now * Math.PI * 2 * rate);
    const freq = target.kind === 'firetruck' ? 380 + lfo * 460 : 640 + lfo * 680;
    const centerFreq = target.kind === 'firetruck' ? 720 : 1150;
    const filterQ = target.kind === 'firetruck' ? 1.8 : 2.2;

    nodes.osc.frequency.setTargetAtTime(freq, now, 0.025);
    nodes.subOsc.frequency.setTargetAtTime(freq * 0.5, now, 0.025);
    nodes.filter.frequency.setTargetAtTime(centerFreq, now, 0.04);
    nodes.filter.Q.setTargetAtTime(filterQ, now, 0.04);

    this.toSound.set(target.x, target.y, target.z).sub(camera.position);
    const dist = this.toSound.length();
    const atten = Math.max(0.08, 1 - Math.max(0, dist - 18) / 55);
    nodes.gain.gain.setTargetAtTime(0.13 * atten, now, 0.05);

    if (dist > 1e-3) {
      this.camRight.setFromMatrixColumn(camera.matrixWorld, 0).normalize();
      const pan = Math.max(-0.85, Math.min(0.85, this.camRight.dot(this.toSound.divideScalar(dist))));
      nodes.panner.pan.setTargetAtTime(pan, now, 0.05);
    }
  }

  playTutorialChime(): void {
    if (this.muted || !this.ctx || !this.masterGain || this.ctx.state !== 'running') return;
    const now = this.ctx.currentTime;
    const notes = [659.25, 880]; // E5 -> A5
    for (let i = 0; i < notes.length; i++) {
      const t0 = now + i * 0.055;
      const osc = this.ctx.createOscillator();
      const gain = this.ctx.createGain();
      osc.type = 'triangle';
      osc.frequency.setValueAtTime(notes[i], t0);
      gain.gain.setValueAtTime(0.0001, t0);
      gain.gain.linearRampToValueAtTime(0.18, t0 + 0.015);
      gain.gain.exponentialRampToValueAtTime(0.0001, t0 + 0.16);
      osc.connect(gain);
      gain.connect(this.masterGain);
      if (this.reverbSendGain) gain.connect(this.reverbSendGain);
      osc.start(t0);
      osc.stop(t0 + 0.17);
    }
  }

  playTutorialFanfare(isFinal = false): void {
    if (this.muted || !this.ctx || !this.masterGain || this.ctx.state !== 'running') return;
    const now = this.ctx.currentTime;
    // C5 -> E5 -> G5 (plus C6 harmonic shimmer on final completion)
    const freqs = isFinal ? [523.25, 659.25, 783.99, 1046.5] : [523.25, 659.25, 783.99];
    for (let i = 0; i < freqs.length; i++) {
      const t0 = now + i * 0.085;
      const hold = i === freqs.length - 1 ? (isFinal ? 0.52 : 0.34) : 0.22;
      const osc = this.ctx.createOscillator();
      const harm = this.ctx.createOscillator();
      const gain = this.ctx.createGain();
      osc.type = 'triangle';
      harm.type = 'sine';
      osc.frequency.setValueAtTime(freqs[i], t0);
      harm.frequency.setValueAtTime(freqs[i] * 2, t0);
      gain.gain.setValueAtTime(0.0001, t0);
      gain.gain.linearRampToValueAtTime(0.22, t0 + 0.018);
      gain.gain.exponentialRampToValueAtTime(0.0001, t0 + hold);

      const harmGain = this.ctx.createGain();
      harmGain.gain.setValueAtTime(0.08, t0);

      osc.connect(gain);
      harm.connect(harmGain);
      harmGain.connect(gain);
      gain.connect(this.masterGain);
      if (this.reverbSendGain) gain.connect(this.reverbSendGain);
      osc.start(t0);
      harm.start(t0);
      osc.stop(t0 + hold + 0.02);
      harm.stop(t0 + hold + 0.02);
    }
  }

  /** Crisply resonant wooden bowling-pin strike burst when a caroler trio explodes! */
  playBowlingStrike(wx: number, wy: number, wz: number, camera: THREE.Camera): void {
    if (this.muted || !this.ctx || !this.masterGain || this.ctx.state !== 'running') return;
    const ctx = this.ctx;
    const now = ctx.currentTime;
    this.toSound.set(wx, wy, wz).sub(camera.position);
    const dist = this.toSound.length();
    const atten = Math.max(0.2, 1 - Math.max(0, dist - 14) / 60);
    const panner = ctx.createStereoPanner();
    if (dist > 1e-3) {
      this.camRight.setFromMatrixColumn(camera.matrixWorld, 0).normalize();
      panner.pan.value = Math.max(-0.85, Math.min(0.85, this.camRight.dot(this.toSound.divideScalar(dist))));
    }
    panner.connect(this.masterGain);
    if (this.reverbSendGain) panner.connect(this.reverbSendGain);

    const knocks = [0, 0.032, 0.068, 0.11, 0.155, 0.21, 0.28];
    const freqs = [920, 1280, 1060, 1480, 840, 1180, 760];
    for (let i = 0; i < knocks.length; i++) {
      const t0 = now + knocks[i];
      const osc = ctx.createOscillator();
      osc.type = 'triangle';
      osc.frequency.setValueAtTime(freqs[i], t0);
      osc.frequency.exponentialRampToValueAtTime(freqs[i] * 0.52, t0 + 0.075);
      const gain = ctx.createGain();
      const amp = (i === 0 ? 0.34 : 0.22 - i * 0.018) * atten;
      gain.gain.setValueAtTime(0.0001, t0);
      gain.gain.linearRampToValueAtTime(amp, t0 + 0.004);
      gain.gain.exponentialRampToValueAtTime(0.0001, t0 + 0.095);
      osc.connect(gain);
      gain.connect(panner);
      osc.start(t0);
      osc.stop(t0 + 0.11);
    }
  }

  /** Pea-whistle trill for patrolling cop warnings & stage arrest pursuit. */
  playCopWhistle(wx: number, wy: number, wz: number, camera: THREE.Camera, urgent: boolean): void {
    if (this.muted || !this.ctx || !this.masterGain || this.ctx.state !== 'running') return;
    const ctx = this.ctx;
    const now = ctx.currentTime;
    this.toSound.set(wx, wy, wz).sub(camera.position);
    const dist = this.toSound.length();
    const atten = Math.max(0.22, 1 - Math.max(0, dist - 14) / 60);
    const panner = ctx.createStereoPanner();
    if (dist > 1e-3) {
      this.camRight.setFromMatrixColumn(camera.matrixWorld, 0).normalize();
      panner.pan.value = Math.max(-0.85, Math.min(0.85, this.camRight.dot(this.toSound.divideScalar(dist))));
    }
    panner.connect(this.masterGain);
    if (this.reverbSendGain) panner.connect(this.reverbSendGain);

    const blasts = urgent ? [0, 0.24] : [0];
    for (const offset of blasts) {
      const t0 = now + offset;
      const dur = urgent ? 0.19 : 0.28;
      const carrier = ctx.createOscillator();
      carrier.type = 'sine';
      carrier.frequency.setValueAtTime(urgent ? 3150 : 2750, t0);

      const lfo = ctx.createOscillator();
      lfo.type = 'sine';
      lfo.frequency.setValueAtTime(34, t0);
      const lfoGain = ctx.createGain();
      lfoGain.gain.setValueAtTime(140, t0);
      lfo.connect(lfoGain);
      lfoGain.connect(carrier.frequency);

      const gain = ctx.createGain();
      gain.gain.setValueAtTime(0.0001, t0);
      gain.gain.linearRampToValueAtTime(0.16 * atten, t0 + 0.015);
      gain.gain.setValueAtTime(0.15 * atten, t0 + dur - 0.04);
      gain.gain.exponentialRampToValueAtTime(0.0001, t0 + dur);

      carrier.connect(gain);
      gain.connect(panner);
      carrier.start(t0);
      lfo.start(t0);
      carrier.stop(t0 + dur + 0.02);
      lfo.stop(t0 + dur + 0.02);
    }
  }

  /** Soft warm 3-note choral bell chord when a caroler trio stops to sing. */
  playCarolChime(wx: number, wy: number, wz: number, camera: THREE.Camera): void {
    if (this.muted || !this.ctx || !this.masterGain || this.ctx.state !== 'running') return;
    const ctx = this.ctx;
    const now = ctx.currentTime;
    this.toSound.set(wx, wy, wz).sub(camera.position);
    const dist = this.toSound.length();
    const atten = Math.max(0.12, 1 - Math.max(0, dist - 14) / 55);
    const notes = [523.25, 659.25, 783.99];
    for (let i = 0; i < notes.length; i++) {
      const t0 = now + i * 0.09;
      const osc = ctx.createOscillator();
      osc.type = 'sine';
      osc.frequency.setValueAtTime(notes[i], t0);
      const gain = ctx.createGain();
      gain.gain.setValueAtTime(0.0001, t0);
      gain.gain.linearRampToValueAtTime(0.055 * atten, t0 + 0.02);
      gain.gain.exponentialRampToValueAtTime(0.0001, t0 + 0.55);
      osc.connect(gain);
      gain.connect(this.masterGain);
      if (this.reverbSendGain) gain.connect(this.reverbSendGain);
      osc.start(t0);
      osc.stop(t0 + 0.58);
    }
  }

  /** Deep Yeti monster growl on grab. */
  playYetiRoar(wx: number, wy: number, wz: number, camera: THREE.Camera): void {
    if (this.muted || !this.ctx || !this.masterGain || this.ctx.state !== 'running') return;
    const ctx = this.ctx;
    const now = ctx.currentTime;
    this.toSound.set(wx, wy, wz).sub(camera.position);
    const dist = this.toSound.length();
    const atten = Math.max(0.25, 1 - Math.max(0, dist - 14) / 60);
    const osc = ctx.createOscillator();
    osc.type = 'sawtooth';
    osc.frequency.setValueAtTime(145, now);
    osc.frequency.exponentialRampToValueAtTime(68, now + 0.48);
    const lpf = ctx.createBiquadFilter();
    lpf.type = 'lowpass';
    lpf.frequency.setValueAtTime(520, now);
    const gain = ctx.createGain();
    gain.gain.setValueAtTime(0.0001, now);
    gain.gain.linearRampToValueAtTime(0.26 * atten, now + 0.04);
    gain.gain.exponentialRampToValueAtTime(0.0001, now + 0.52);
    osc.connect(lpf);
    lpf.connect(gain);
    gain.connect(this.masterGain);
    osc.start(now);
    osc.stop(now + 0.54);
  }

  /** Heavy monster jaw crunch on chomp/gulp. */
  playYetiChomp(wx: number, wy: number, wz: number, camera: THREE.Camera): void {
    if (this.muted || !this.ctx || !this.masterGain || this.ctx.state !== 'running') return;
    const ctx = this.ctx;
    const now = ctx.currentTime;
    this.toSound.set(wx, wy, wz).sub(camera.position);
    const dist = this.toSound.length();
    const atten = Math.max(0.25, 1 - Math.max(0, dist - 14) / 60);
    const osc = ctx.createOscillator();
    osc.type = 'triangle';
    osc.frequency.setValueAtTime(220, now);
    osc.frequency.exponentialRampToValueAtTime(54, now + 0.14);
    const gain = ctx.createGain();
    gain.gain.setValueAtTime(0.0001, now);
    gain.gain.linearRampToValueAtTime(0.28 * atten, now + 0.01);
    gain.gain.exponentialRampToValueAtTime(0.0001, now + 0.16);
    osc.connect(gain);
    gain.connect(this.masterGain);
    osc.start(now);
    osc.stop(now + 0.18);
  }

  /** Heavy thud + dazed chime when a boulder slams & stuns the Yeti. */
  playYetiStun(wx: number, wy: number, wz: number, camera: THREE.Camera): void {
    if (this.muted || !this.ctx || !this.masterGain || this.ctx.state !== 'running') return;
    const ctx = this.ctx;
    const now = ctx.currentTime;
    this.toSound.set(wx, wy, wz).sub(camera.position);
    const dist = this.toSound.length();
    const atten = Math.max(0.25, 1 - Math.max(0, dist - 14) / 60);
    const thud = ctx.createOscillator();
    thud.type = 'sine';
    thud.frequency.setValueAtTime(115, now);
    thud.frequency.exponentialRampToValueAtTime(38, now + 0.28);
    const thudGain = ctx.createGain();
    thudGain.gain.setValueAtTime(0.36 * atten, now);
    thudGain.gain.exponentialRampToValueAtTime(0.0001, now + 0.3);
    thud.connect(thudGain);
    thudGain.connect(this.masterGain);
    thud.start(now);
    thud.stop(now + 0.32);

    const ring = ctx.createOscillator();
    ring.type = 'sine';
    ring.frequency.setValueAtTime(880, now + 0.06);
    ring.frequency.setValueAtTime(1174, now + 0.16);
    const rGain = ctx.createGain();
    rGain.gain.setValueAtTime(0.0001, now + 0.06);
    rGain.gain.linearRampToValueAtTime(0.09 * atten, now + 0.08);
    rGain.gain.exponentialRampToValueAtTime(0.0001, now + 0.42);
    ring.connect(rGain);
    rGain.connect(this.masterGain);
    ring.start(now + 0.06);
    ring.stop(now + 0.45);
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
    if (this.muted || !this.ctx || !this.masterGain) return;
    if (this.ctx.state !== 'running') {
      if (this.pendingPlays.length >= 8) {
        this.pendingPlays.shift();
      }
      this.pendingPlays.push({
        key,
        wx,
        wy,
        wz,
        camera,
        volume,
        pitch,
        pitchJitter,
        queuedAtMs: typeof performance !== 'undefined' ? performance.now() : Date.now(),
      });
      return;
    }
    this.playAtNow(key, wx, wy, wz, camera, volume, pitch, pitchJitter);
  }

  private playAtNow(
    key: SfxKey,
    wx: number,
    wy: number,
    wz: number,
    camera: THREE.Camera,
    volume: number,
    pitch: number,
    pitchJitter: number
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
