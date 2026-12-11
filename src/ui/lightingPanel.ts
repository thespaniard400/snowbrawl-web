import * as THREE from 'three';
import { SnowShaderUniforms } from '../render/snowFieldMesh';
import { TimeOfDayRig, TodKey } from '../render/timeOfDay';

function compassLabel(azimDeg: number): string {
  const dirs = ['E', 'SE', 'S', 'SW', 'W', 'NW', 'N', 'NE'];
  const idx = Math.round((((azimDeg % 360) + 360) % 360) / 45) % 8;
  return `${Math.round(azimDeg)}° ${dirs[idx]}`;
}

export class LightingPanel {
  readonly root: HTMLElement;
  private readonly tod: TimeOfDayRig;
  private readonly snowUniforms: SnowShaderUniforms[];
  private readonly bodyEl: HTMLElement;
  private readonly collapseBtn: HTMLButtonElement;
  private collapsed = false;
  onManualTodChange?: () => void;
  onFlySleigh?: () => void;

  private clockSlider!: HTMLInputElement;
  private clockReadout!: HTMLElement;
  private presetBtns: HTMLButtonElement[] = [];

  private sunColorIn!: HTMLInputElement;
  private sunIntIn!: HTMLInputElement;
  private sunElevIn!: HTMLInputElement;
  private sunAzimIn!: HTMLInputElement;
  private sunTxIn!: HTMLInputElement;
  private sunTzIn!: HTMLInputElement;
  private sunGizmoIn!: HTMLInputElement;

  private skyColorIn!: HTMLInputElement;
  private groundColorIn!: HTMLInputElement;
  private skyIntIn!: HTMLInputElement;
  private envIntIn!: HTMLInputElement;
  private exposureIn!: HTMLInputElement;

  private fogColorIn!: HTMLInputElement;
  private fogDensityIn!: HTMLInputElement;
  private lampIntIn!: HTMLInputElement;
  private spillIntIn!: HTMLInputElement;
  private winGlowIn!: HTMLInputElement;

  private snowColIn!: HTMLInputElement;
  private hollowColIn!: HTMLInputElement;

  private readonly readouts = new Map<HTMLInputElement, { el: HTMLElement; fmt: (v: number) => string }>();

  constructor(container: HTMLElement, tod: TimeOfDayRig, snowUniforms: SnowShaderUniforms[]) {
    this.tod = tod;
    this.snowUniforms = snowUniforms;

    this.root = document.createElement('div');
    this.root.id = 'lighting-panel';
    this.root.className = 'lp-panel';
    // Prevent slider drags / wheel inside panel from reaching canvas or Maya camera
    for (const evName of ['pointerdown', 'pointermove', 'mousedown', 'mouseup', 'wheel', 'contextmenu']) {
      this.root.addEventListener(evName, (e) => e.stopPropagation());
    }

    const header = document.createElement('div');
    header.className = 'lp-header';
    const title = document.createElement('span');
    title.className = 'lp-title';
    title.textContent = 'Sun & Environment';
    this.collapseBtn = document.createElement('button');
    this.collapseBtn.className = 'hud-btn';
    this.collapseBtn.textContent = 'Hide (L)';
    this.collapseBtn.addEventListener('click', () => this.setCollapsed(!this.collapsed));
    header.append(title, this.collapseBtn);
    this.root.appendChild(header);

    this.bodyEl = document.createElement('div');
    this.bodyEl.className = 'lp-body';
    this.root.appendChild(this.bodyEl);

    this.buildBody();
    container.appendChild(this.root);
    this.syncFromModel();
  }

  isCollapsed(): boolean {
    return this.collapsed;
  }

  setCollapsed(next: boolean): void {
    this.collapsed = next;
    this.root.classList.toggle('collapsed', next);
    this.bodyEl.style.display = next ? 'none' : 'flex';
    this.collapseBtn.textContent = next ? 'Show (L)' : 'Hide (L)';
    if (!next) {
      this.syncFromModel();
    }
  }

  private section(label: string): HTMLElement {
    const sec = document.createElement('div');
    sec.className = 'lp-section';
    const h = document.createElement('div');
    h.className = 'lp-sec-title';
    h.textContent = label;
    sec.appendChild(h);
    this.bodyEl.appendChild(sec);
    return sec;
  }

  private addSlider(
    parent: HTMLElement,
    label: string,
    min: number,
    max: number,
    step: number,
    fmt: (v: number) => string,
    onInput: (val: number) => void
  ): HTMLInputElement {
    const row = document.createElement('label');
    row.className = 'lp-row';
    const top = document.createElement('div');
    top.className = 'lp-row-top';
    const lbl = document.createElement('span');
    lbl.textContent = label;
    const val = document.createElement('span');
    val.className = 'lp-val';
    top.append(lbl, val);

    const input = document.createElement('input');
    input.type = 'range';
    input.min = String(min);
    input.max = String(max);
    input.step = String(step);
    input.className = 'lp-range';
    input.addEventListener('input', () => {
      const n = Number(input.value);
      val.textContent = fmt(n);
      onInput(n);
    });
    this.readouts.set(input, { el: val, fmt });

    row.append(top, input);
    parent.appendChild(row);
    return input;
  }

  private addColor(parent: HTMLElement, label: string, onInput: (hex: string) => void): HTMLInputElement {
    const row = document.createElement('label');
    row.className = 'lp-color-row';
    const lbl = document.createElement('span');
    lbl.textContent = label;
    const input = document.createElement('input');
    input.type = 'color';
    input.className = 'lp-color';
    input.addEventListener('input', () => onInput(input.value));
    row.append(lbl, input);
    parent.appendChild(row);
    return input;
  }

  private patchActive(patch: Partial<TodKey>): void {
    this.tod.applyKeyPatch(this.tod.getActiveKeyIndex(), patch);
  }

  private buildBody(): void {
    // Preset + Clock row
    const presetRow = document.createElement('div');
    presetRow.className = 'hud-row';
    for (const [idx, name] of [
      [0, '1 Day'],
      [1, '2 Evening'],
      [2, '3 Night'],
    ] as const) {
      const btn = document.createElement('button');
      btn.className = 'hud-btn';
      btn.textContent = name;
      btn.addEventListener('click', () => {
        this.tod.setClock(idx);
        this.syncFromModel();
      });
      this.presetBtns.push(btn);
      presetRow.appendChild(btn);
    }
    this.bodyEl.appendChild(presetRow);

    const clockWrap = document.createElement('div');
    clockWrap.className = 'lp-row';
    const clockTop = document.createElement('div');
    clockTop.className = 'lp-row-top';
    const clockLbl = document.createElement('span');
    clockLbl.textContent = 'Time of Day';
    this.clockReadout = document.createElement('span');
    this.clockReadout.className = 'lp-val';
    clockTop.append(clockLbl, this.clockReadout);
    this.clockSlider = document.createElement('input');
    this.clockSlider.type = 'range';
    this.clockSlider.min = '0';
    this.clockSlider.max = '3';
    this.clockSlider.step = '0.02';
    this.clockSlider.className = 'lp-range';
    this.clockSlider.addEventListener('input', () => {
      this.tod.setClock(Number(this.clockSlider.value));
      this.syncFromModel();
    });
    clockWrap.append(clockTop, this.clockSlider);
    this.bodyEl.appendChild(clockWrap);

    // Sun section
    const sunSec = this.section('Sun');
    this.sunColorIn = this.addColor(sunSec, 'Sun Color', (hex) =>
      this.patchActive({ sunColor: new THREE.Color(hex) })
    );
    this.sunIntIn = this.addSlider(sunSec, 'Intensity', 0, 5, 0.05, (v) => v.toFixed(2), (v) =>
      this.patchActive({ sunIntensity: v })
    );
    this.sunElevIn = this.addSlider(sunSec, 'Elevation', 4, 88, 1, (v) => `${Math.round(v)}°`, (v) =>
      this.patchActive({ sunElevDeg: v })
    );
    this.sunAzimIn = this.addSlider(sunSec, 'Azimuth', 0, 360, 1, compassLabel, (v) =>
      this.patchActive({ sunAzimDeg: v })
    );
    this.sunTxIn = this.addSlider(sunSec, 'Target X', -25, 25, 0.5, (v) => `${v.toFixed(1)} m`, (v) =>
      this.patchActive({ sunTargetX: v })
    );
    this.sunTzIn = this.addSlider(sunSec, 'Target Z', -25, 25, 0.5, (v) => `${v.toFixed(1)} m`, (v) =>
      this.patchActive({ sunTargetZ: v })
    );

    const gizmoRow = document.createElement('label');
    gizmoRow.className = 'lp-check-row';
    this.sunGizmoIn = document.createElement('input');
    this.sunGizmoIn.type = 'checkbox';
    this.sunGizmoIn.addEventListener('change', () => {
      this.tod.setShowSunGizmo(this.sunGizmoIn.checked);
    });
    const gizmoTxt = document.createElement('span');
    gizmoTxt.textContent = 'Show Sun Helper';
    gizmoRow.append(this.sunGizmoIn, gizmoTxt);
    sunSec.appendChild(gizmoRow);

    // Sky & Exposure
    const skySec = this.section('Sky & Exposure');
    this.skyColorIn = this.addColor(skySec, 'Sky Color', (hex) =>
      this.patchActive({ skyColor: new THREE.Color(hex) })
    );
    this.groundColorIn = this.addColor(skySec, 'Ground Fill', (hex) =>
      this.patchActive({ groundColor: new THREE.Color(hex) })
    );
    this.skyIntIn = this.addSlider(skySec, 'Sky Intensity', 0, 3, 0.05, (v) => v.toFixed(2), (v) =>
      this.patchActive({ skyIntensity: v })
    );
    this.envIntIn = this.addSlider(skySec, 'Env IBL', 0, 1, 0.02, (v) => v.toFixed(2), (v) =>
      this.patchActive({ envIntensity: v })
    );
    this.exposureIn = this.addSlider(skySec, 'Exposure', 0.3, 1.8, 0.02, (v) => v.toFixed(2), (v) =>
      this.patchActive({ exposure: v })
    );

    // Atmosphere & Lights
    const atmSec = this.section('Atmosphere & Lamps');
    this.fogColorIn = this.addColor(atmSec, 'Fog Color', (hex) =>
      this.patchActive({ fogColor: new THREE.Color(hex) })
    );
    this.fogDensityIn = this.addSlider(atmSec, 'Fog Density', 0, 0.015, 0.0002, (v) => v.toFixed(4), (v) =>
      this.patchActive({ fogDensity: v })
    );
    this.lampIntIn = this.addSlider(atmSec, 'Corner Lamps', 0, 60, 1, (v) => v.toFixed(0), (v) =>
      this.patchActive({ lampIntensity: v })
    );
    this.spillIntIn = this.addSlider(atmSec, 'Shop Spill', 0, 30, 0.5, (v) => v.toFixed(1), (v) =>
      this.patchActive({ spillIntensity: v })
    );
    this.winGlowIn = this.addSlider(atmSec, 'Window Glow', 0, 4, 0.05, (v) => v.toFixed(2), (v) =>
      this.patchActive({ windowGlow: v })
    );

    // Snow Surface
    const snowSec = this.section('Snow Surface');
    this.snowColIn = this.addColor(snowSec, 'Snow Color', (hex) => {
      for (const u of this.snowUniforms) u.uSnowColor.value.set(hex);
    });
    this.hollowColIn = this.addColor(snowSec, 'Hollow Tint', (hex) => {
      for (const u of this.snowUniforms) u.uHollowTint.value.set(hex);
    });

    // Footer actions
    const foot = document.createElement('div');
    foot.className = 'hud-row';
    const resetBtn = document.createElement('button');
    resetBtn.className = 'hud-btn';
    resetBtn.textContent = 'Reset Preset';
    resetBtn.addEventListener('click', () => {
      this.tod.resetKey(this.tod.getActiveKeyIndex());
      this.syncFromModel();
    });
    const copyBtn = document.createElement('button');
    copyBtn.className = 'hud-btn';
    copyBtn.textContent = 'Copy JSON';
    copyBtn.addEventListener('click', async () => {
      const json = this.tod.exportKeysJson();
      try {
        await navigator.clipboard.writeText(json);
        copyBtn.textContent = 'Copied!';
      } catch {
        console.log('[LightingPanel JSON]\n' + json);
        copyBtn.textContent = 'Logged!';
      }
      setTimeout(() => {
        copyBtn.textContent = 'Copy JSON';
      }, 1500);
    });
    const sleighBtn = document.createElement('button');
    sleighBtn.className = 'hud-btn';
    sleighBtn.textContent = 'Fly Santa Sleigh';
    sleighBtn.addEventListener('click', () => {
      this.onFlySleigh?.();
    });
    foot.append(resetBtn, copyBtn, sleighBtn);
    this.bodyEl.appendChild(foot);
  }

  private setRange(input: HTMLInputElement, val: number): void {
    input.value = String(val);
    const ro = this.readouts.get(input);
    if (ro) ro.el.textContent = ro.fmt(val);
  }

  syncFromModel(): void {
    if (this.collapsed) return;
    const t = this.tod.getClock();
    const active = this.tod.getActiveKeyIndex();
    const k = this.tod.getKey(active);

    this.clockSlider.value = t.toFixed(2);
    this.clockReadout.textContent = t.toFixed(2);
    this.presetBtns.forEach((b, i) => b.classList.toggle('active', i === active));

    this.sunColorIn.value = `#${k.sunColor.getHexString()}`;
    this.setRange(this.sunIntIn, k.sunIntensity);
    this.setRange(this.sunElevIn, k.sunElevDeg);
    this.setRange(this.sunAzimIn, k.sunAzimDeg);
    this.setRange(this.sunTxIn, k.sunTargetX);
    this.setRange(this.sunTzIn, k.sunTargetZ);
    this.sunGizmoIn.checked = this.tod.getShowSunGizmo();

    this.skyColorIn.value = `#${k.skyColor.getHexString()}`;
    this.groundColorIn.value = `#${k.groundColor.getHexString()}`;
    this.setRange(this.skyIntIn, k.skyIntensity);
    this.setRange(this.envIntIn, k.envIntensity);
    this.setRange(this.exposureIn, k.exposure);

    this.fogColorIn.value = `#${k.fogColor.getHexString()}`;
    this.setRange(this.fogDensityIn, k.fogDensity);
    this.setRange(this.lampIntIn, k.lampIntensity);
    this.setRange(this.spillIntIn, k.spillIntensity);
    this.setRange(this.winGlowIn, k.windowGlow);

    if (this.snowUniforms.length > 0) {
      this.snowColIn.value = `#${this.snowUniforms[0].uSnowColor.value.getHexString()}`;
      this.hollowColIn.value = `#${this.snowUniforms[0].uHollowTint.value.getHexString()}`;
    }
  }
}
