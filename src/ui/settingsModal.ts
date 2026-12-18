import { GraphicsQuality } from '../render/timeOfDay';
import { supportsFullscreen } from '../input/touchControls';
import { STORY_STAGES, StoryStageId } from '../sim/storyStages';

export interface PersistedSettings {
  masterVolume: number;
  ambientVolume: number;
  muted: boolean;
  quality: GraphicsQuality;
  snowfall: boolean;
  aimRelativeMove: boolean;
}

const STORAGE_KEY = 'snowbrawl_settings_v1';

export const DEFAULT_SETTINGS: PersistedSettings = {
  masterVolume: 0.85,
  ambientVolume: 0.65,
  muted: false,
  quality: 'high',
  snowfall: true,
  aimRelativeMove: false,
};

function defaultQualityForDevice(): GraphicsQuality {
  if (typeof window !== 'undefined') {
    const coarse = typeof window.matchMedia === 'function' && window.matchMedia('(pointer: coarse)').matches;
    const minDim = Math.min(window.innerWidth || 999, window.innerHeight || 999);
    if ((coarse || navigator.maxTouchPoints > 0) && minDim <= 500) {
      return 'medium';
    }
  }
  return 'high';
}

export function loadSettings(): PersistedSettings {
  const fallbackQuality = defaultQualityForDevice();
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (!raw) return { ...DEFAULT_SETTINGS, quality: fallbackQuality };
    const parsed = JSON.parse(raw) as Partial<PersistedSettings>;
    const q: GraphicsQuality =
      parsed.quality === 'low' || parsed.quality === 'medium' || parsed.quality === 'high'
        ? parsed.quality
        : fallbackQuality;
    return {
      masterVolume:
        typeof parsed.masterVolume === 'number' && Number.isFinite(parsed.masterVolume)
          ? Math.max(0, Math.min(1, parsed.masterVolume))
          : DEFAULT_SETTINGS.masterVolume,
      ambientVolume:
        typeof parsed.ambientVolume === 'number' && Number.isFinite(parsed.ambientVolume)
          ? Math.max(0, Math.min(1, parsed.ambientVolume))
          : DEFAULT_SETTINGS.ambientVolume,
      muted: typeof parsed.muted === 'boolean' ? parsed.muted : DEFAULT_SETTINGS.muted,
      quality: q,
      snowfall: typeof parsed.snowfall === 'boolean' ? parsed.snowfall : DEFAULT_SETTINGS.snowfall,
      aimRelativeMove:
        typeof parsed.aimRelativeMove === 'boolean' ? parsed.aimRelativeMove : DEFAULT_SETTINGS.aimRelativeMove,
    };
  } catch {
    return { ...DEFAULT_SETTINGS, quality: fallbackQuality };
  }
}

export function saveSettings(settings: PersistedSettings): void {
  try {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(settings));
  } catch {
    // Ignore storage quota or sandbox restrictions
  }
}

export interface SettingsModalCallbacks {
  onOpenChange: (open: boolean) => void;
  onRestart: () => void;
  onReturnToMenu: () => void;
  onToggleFullscreen: () => void;
  onMasterVolumeChange: (v: number) => void;
  onAmbientVolumeChange: (v: number) => void;
  onToggleMute: () => void;
  onQualityChange: (q: GraphicsQuality) => void;
  onSnowfallChange: (enabled: boolean) => void;
  onAimRelativeMoveChange?: (enabled: boolean) => void;
  onToggleLightingPanel: () => void;
  onToggleHud: () => void;
  onSelectStoryStage?: (stageId: StoryStageId) => void;
}

export class SettingsModal {
  readonly root: HTMLElement;
  private open = false;
  private readonly cb: SettingsModalCallbacks;

  private readonly masterSlider: HTMLInputElement;
  private readonly masterValEl: HTMLElement;
  private readonly ambientSlider: HTMLInputElement;
  private readonly ambientValEl: HTMLElement;
  private readonly muteBtn: HTMLButtonElement;
  private readonly qualityBtns: Record<GraphicsQuality, HTMLButtonElement>;
  private readonly snowToggleBtn: HTMLButtonElement;
  private readonly aimMoveBtn: HTMLButtonElement;

  constructor(parent: HTMLElement, initial: PersistedSettings, cb: SettingsModalCallbacks) {
    this.cb = cb;

    this.root = document.createElement('div');
    this.root.id = 'settings-modal';
    this.root.style.display = 'none';
    for (const ev of ['mousedown', 'mouseup', 'pointerdown', 'pointerup', 'wheel']) {
      this.root.addEventListener(ev, (e) => e.stopPropagation());
    }

    this.root.innerHTML = `
      <div class="settings-card">
        <div class="settings-head">
          <div>
            <div class="settings-title">Paused &amp; Settings</div>
            <div class="settings-sub">Game simulation paused while menu is open</div>
          </div>
          <button class="hud-btn active" id="sm-resume">Resume (Esc)</button>
        </div>

        <div class="settings-actions">
          <button class="hud-btn" id="sm-restart">Restart</button>
          <button class="hud-btn" id="sm-menu">Snow Menu</button>
          <button class="hud-btn" id="sm-fullscreen">Fullscreen</button>
        </div>

        <div class="settings-grid">
          <div class="settings-section">
            <div class="settings-sec-title">Audio</div>
            <div class="settings-row">
              <span>Master Volume</span>
              <span class="settings-val" id="sm-master-val">85%</span>
            </div>
            <input class="lp-range" id="sm-master" type="range" min="0" max="100" step="1" />
            <div class="settings-row" style="margin-top:8px">
              <span>Ambient Traffic</span>
              <span class="settings-val" id="sm-ambient-val">65%</span>
            </div>
            <input class="lp-range" id="sm-ambient" type="range" min="0" max="100" step="1" />
            <div class="hud-row" style="margin-top:10px">
              <button class="hud-btn" id="sm-mute">Sound: On</button>
            </div>
          </div>

          <div class="settings-section">
            <div class="settings-sec-title">Graphics &amp; Controls</div>
            <div class="settings-row"><span>Quality Preset</span></div>
            <div class="hud-row" style="margin:4px 0 10px">
              <button class="hud-btn" id="sm-q-high">High</button>
              <button class="hud-btn" id="sm-q-medium">Medium</button>
              <button class="hud-btn" id="sm-q-low">Low</button>
            </div>
            <div class="settings-row">
              <span>Falling Snow</span>
              <button class="hud-btn" id="sm-snow">On</button>
            </div>
            <div class="settings-row" style="margin-top:8px">
              <span>Movement Direction</span>
              <button class="hud-btn" id="sm-aim-move">Camera-Locked (Default)</button>
            </div>
            <div class="hud-row" style="margin-top:10px">
              <button class="hud-btn" id="sm-sun">Sun Panel (L)</button>
              <button class="hud-btn" id="sm-hud">Toggle HUD (H)</button>
            </div>
          </div>
        </div>

        <div class="settings-section" style="margin-top:12px;padding:10px 12px">
          <div class="settings-sec-title">Jump to Story Fight</div>
          <div class="hud-row" id="sm-story-stages"></div>
        </div>

        <div class="settings-controls">
          <div><b>Desktop:</b> WASD + Mouse · <b>Space</b> Jump · <b>LMB</b> Heater / Hold lob · <b>Hold RMB</b> Roll &amp; release to launch · <b>Q/E</b> Pack/Wall</div>
          <div><b>Phone &amp; iPad:</b> Left stick move · Tap or drag <b>THROW</b> to aim &amp; lob · Hold <b>ROLL</b> &amp; release to launch boulder · <b>PACK / WALL / JUMP</b></div>
        </div>
      </div>
    `;
    parent.appendChild(this.root);

    this.masterSlider = this.root.querySelector('#sm-master')!;
    this.masterValEl = this.root.querySelector('#sm-master-val')!;
    this.ambientSlider = this.root.querySelector('#sm-ambient')!;
    this.ambientValEl = this.root.querySelector('#sm-ambient-val')!;
    this.muteBtn = this.root.querySelector('#sm-mute')!;
    this.qualityBtns = {
      high: this.root.querySelector('#sm-q-high')!,
      medium: this.root.querySelector('#sm-q-medium')!,
      low: this.root.querySelector('#sm-q-low')!,
    };
    this.snowToggleBtn = this.root.querySelector('#sm-snow')!;
    this.aimMoveBtn = this.root.querySelector('#sm-aim-move')!;

    this.root.addEventListener('click', (e) => {
      if (e.target === this.root) {
        this.setOpen(false);
      }
    });

    this.root.querySelector('#sm-resume')?.addEventListener('click', () => this.setOpen(false));
    this.root.querySelector('#sm-restart')?.addEventListener('click', () => {
      this.cb.onRestart();
      this.setOpen(false);
    });
    this.root.querySelector('#sm-menu')?.addEventListener('click', () => {
      this.cb.onReturnToMenu();
      this.setOpen(false);
    });
    const fsBtn = this.root.querySelector<HTMLButtonElement>('#sm-fullscreen');
    if (fsBtn) {
      if (!supportsFullscreen()) {
        fsBtn.style.display = 'none';
      } else {
        fsBtn.addEventListener('click', () => this.cb.onToggleFullscreen());
      }
    }

    this.masterSlider.addEventListener('input', () => {
      const v = Number(this.masterSlider.value) / 100;
      this.masterValEl.textContent = `${Math.round(v * 100)}%`;
      this.cb.onMasterVolumeChange(v);
    });
    this.ambientSlider.addEventListener('input', () => {
      const v = Number(this.ambientSlider.value) / 100;
      this.ambientValEl.textContent = `${Math.round(v * 100)}%`;
      this.cb.onAmbientVolumeChange(v);
    });
    this.muteBtn.addEventListener('click', () => this.cb.onToggleMute());

    this.qualityBtns.high.addEventListener('click', () => this.cb.onQualityChange('high'));
    this.qualityBtns.medium.addEventListener('click', () => this.cb.onQualityChange('medium'));
    this.qualityBtns.low.addEventListener('click', () => this.cb.onQualityChange('low'));

    this.snowToggleBtn.addEventListener('click', () => {
      const next = !this.snowToggleBtn.classList.contains('active');
      this.cb.onSnowfallChange(next);
    });
    this.aimMoveBtn.addEventListener('click', () => {
      const next = !this.aimMoveBtn.classList.contains('active');
      this.cb.onAimRelativeMoveChange?.(next);
    });
    this.root.querySelector('#sm-sun')?.addEventListener('click', () => this.cb.onToggleLightingPanel());
    this.root.querySelector('#sm-hud')?.addEventListener('click', () => this.cb.onToggleHud());

    const smStoryRow = this.root.querySelector('#sm-story-stages');
    if (smStoryRow) {
      for (const stage of STORY_STAGES) {
        const btn = document.createElement('button');
        btn.className = 'hud-btn';
        btn.id = `sm-story-${stage.id}`;
        btn.textContent = `${stage.shortLabel} · ${stage.title}`;
        btn.addEventListener('click', () => {
          this.cb.onSelectStoryStage?.(stage.id);
          this.setOpen(false);
        });
        smStoryRow.appendChild(btn);
      }
    }

    this.syncFromState(initial);
  }

  isOpen(): boolean {
    return this.open;
  }

  setOpen(open: boolean): void {
    if (this.open === open) return;
    this.open = open;
    this.root.style.display = open ? 'flex' : 'none';
    this.cb.onOpenChange(open);
  }

  syncFromState(state: PersistedSettings): void {
    const mv = Math.round(state.masterVolume * 100);
    const av = Math.round(state.ambientVolume * 100);
    this.masterSlider.value = String(mv);
    this.masterValEl.textContent = `${mv}%`;
    this.ambientSlider.value = String(av);
    this.ambientValEl.textContent = `${av}%`;

    this.muteBtn.textContent = state.muted ? 'Sound: Muted' : 'Sound: On';
    this.muteBtn.classList.toggle('active', state.muted);

    for (const q of ['high', 'medium', 'low'] as const) {
      this.qualityBtns[q].classList.toggle('active', state.quality === q);
    }

    this.snowToggleBtn.textContent = state.snowfall ? 'On' : 'Off';
    this.snowToggleBtn.classList.toggle('active', state.snowfall);

    this.aimMoveBtn.textContent = state.aimRelativeMove ? 'Aim-Relative (Forward = Aim)' : 'Camera-Locked (Default)';
    this.aimMoveBtn.classList.toggle('active', state.aimRelativeMove);
  }
}
