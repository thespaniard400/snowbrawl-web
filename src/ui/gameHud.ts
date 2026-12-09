import { FighterSim } from '../sim/fighter';

export type PlayMode = 'play' | 'sculpt';

export interface GameHudCallbacks {
  onModeChange: (mode: PlayMode) => void;
  onCoopChange: (coop: boolean) => void;
  onResetSnow: () => void;
  onRevive: () => void;
  onResetCam: () => void;
  onToggleMute: () => void;
}

/**
 * Top-left control/mode bar and bottom player status cards (HP pips, snowball pips,
 * pack progress bar, roll size bar, and KO/stun/swallow status badges).
 */
export class GameHud {
  private readonly statsEl: HTMLElement;
  private readonly legendEl: HTMLElement;
  private readonly padBadgeEl: HTMLElement;
  private readonly btnPlay: HTMLButtonElement;
  private readonly btnSculpt: HTMLButtonElement;
  private readonly btn1p: HTMLButtonElement;
  private readonly btn2p: HTMLButtonElement;
  private readonly btnMute: HTMLButtonElement;
  private readonly cardsWrap: HTMLElement;

  private readonly p1Els: PlayerCardEls;
  private readonly p2Els: PlayerCardEls;

  constructor(hudRoot: HTMLElement, cb: GameHudCallbacks) {
    const topPanel = document.createElement('div');
    topPanel.className = 'hud-panel';
    topPanel.innerHTML = `
      <div class="hud-header">
        <span class="hud-title">Snowbrawl</span>
        <span class="hud-stats" id="hud-stats">-- fps</span>
      </div>
      <div class="hud-row" style="margin-bottom:6px">
        <button class="hud-btn active" id="btn-mode-play">Play</button>
        <button class="hud-btn" id="btn-mode-sculpt">Sculpt</button>
        <button class="hud-btn active" id="btn-1p">1P</button>
        <button class="hud-btn" id="btn-2p">2P Co-op</button>
      </div>
      <div class="hud-controls" id="hud-legend"></div>
      <div class="hud-row" style="margin-bottom:5px">
        <button class="hud-btn" id="btn-cam">Cam (C)</button>
        <button class="hud-btn" id="btn-revive">Revive</button>
        <button class="hud-btn" id="btn-reset">Reset Snow (R)</button>
        <button class="hud-btn" id="btn-mute">Sound (M)</button>
      </div>
      <div class="hud-pad-badge" id="hud-pad-badge">Pad: 0 connected · LMB/Q/E/RMB</div>
    `;
    hudRoot.appendChild(topPanel);

    this.cardsWrap = document.createElement('div');
    this.cardsWrap.id = 'player-hud';
    hudRoot.appendChild(this.cardsWrap);

    this.p1Els = createPlayerCard(this.cardsWrap, 'P1 · Red', 'red');
    this.p2Els = createPlayerCard(this.cardsWrap, 'Dummy · Blue', 'blue');

    this.statsEl = topPanel.querySelector('#hud-stats')!;
    this.legendEl = topPanel.querySelector('#hud-legend')!;
    this.padBadgeEl = topPanel.querySelector('#hud-pad-badge')!;
    this.btnPlay = topPanel.querySelector('#btn-mode-play')!;
    this.btnSculpt = topPanel.querySelector('#btn-mode-sculpt')!;
    this.btn1p = topPanel.querySelector('#btn-1p')!;
    this.btn2p = topPanel.querySelector('#btn-2p')!;
    this.btnMute = topPanel.querySelector('#btn-mute')!;

    this.btnPlay.addEventListener('click', () => cb.onModeChange('play'));
    this.btnSculpt.addEventListener('click', () => cb.onModeChange('sculpt'));
    this.btn1p.addEventListener('click', () => cb.onCoopChange(false));
    this.btn2p.addEventListener('click', () => cb.onCoopChange(true));
    topPanel.querySelector('#btn-cam')?.addEventListener('click', cb.onResetCam);
    topPanel.querySelector('#btn-revive')?.addEventListener('click', cb.onRevive);
    topPanel.querySelector('#btn-reset')?.addEventListener('click', cb.onResetSnow);
    this.btnMute.addEventListener('click', cb.onToggleMute);

    this.setMode('play');
    this.setCoop(false);
  }

  setMode(mode: PlayMode): void {
    this.btnPlay.classList.toggle('active', mode === 'play');
    this.btnSculpt.classList.toggle('active', mode === 'sculpt');
    if (mode === 'play') {
      this.legendEl.innerHTML =
        `<b>Move/Aim:</b> WASD + Mouse · <b>Jump:</b> Space<br>` +
        `<b>Throw:</b> LMB tap heater / hold lob<br>` +
        `<b>Roll:</b> RMB tank-steer + LMB launch boulder<br>` +
        `<b>Pack:</b> Q hold · <b>Wall:</b> E hold · <b>Nav:</b> Alt+Mouse · <b>Light:</b> L`;
    } else {
      this.legendEl.innerHTML =
        `<b>Sculpt:</b> LMB wall · RMB dig · Shift+LMB mound<br>` +
        `<b>Maya Nav:</b> Alt+LMB tumble · Alt+MMB pan<br>` +
        `Alt+RMB/Wheel dolly · <b>F</b> frame · <b>C</b> reset cam · <b>L</b> Light`;
    }
  }

  setCoop(coop: boolean): void {
    this.btn1p.classList.toggle('active', !coop);
    this.btn2p.classList.toggle('active', coop);
    this.p2Els.title.textContent = coop ? 'P2 · Blue' : 'Target · Blue';
  }

  setMuted(muted: boolean): void {
    this.btnMute.textContent = muted ? 'Muted (M)' : 'Sound (M)';
    this.btnMute.classList.toggle('active', muted);
  }

  updateStats(fps: number, drawCalls: number): void {
    this.statsEl.textContent = `${fps} fps · ${drawCalls} draws`;
  }

  updatePadBadge(padCount: number, p1UsesPad: boolean, coop: boolean): void {
    if (padCount === 0) {
      this.padBadgeEl.textContent = coop ? '2P Co-op: connect a Gamepad for P2' : 'Input: Keyboard + Mouse (connect Pad anytime)';
    } else if (coop) {
      this.padBadgeEl.textContent =
        padCount >= 2 ? '2P Co-op: Pad 1 -> P1, Pad 2 -> P2' : '2P Co-op: KBM -> P1, Pad 1 -> P2';
    } else {
      this.padBadgeEl.textContent = p1UsesPad
        ? `Input: Gamepad (${padCount} connected) · RS aim / RT throw`
        : `Input: KBM (${padCount} pad ready · move stick to switch)`;
    }
  }

  updateFighters(p1: FighterSim | undefined, p2: FighterSim | undefined): void {
    if (p1) updateCard(this.p1Els, p1);
    if (p2) updateCard(this.p2Els, p2);
  }
}

interface PlayerCardEls {
  root: HTMLElement;
  title: HTMLElement;
  badge: HTMLElement;
  hpPips: HTMLElement[];
  ammoPips: HTMLElement[];
  barWrap: HTMLElement;
  barLabel: HTMLElement;
  barFill: HTMLElement;
}

function createPlayerCard(parent: HTMLElement, titleText: string, teamClass: 'red' | 'blue'): PlayerCardEls {
  const root = document.createElement('div');
  root.className = `pcard pcard-${teamClass}`;
  root.innerHTML = `
    <div class="pcard-top">
      <span class="pcard-name">${titleText}</span>
      <span class="pcard-badge"></span>
    </div>
    <div class="pcard-row">
      <span class="pcard-lbl">HP</span>
      <div class="pips hp-pips">
        <span class="pip"></span><span class="pip"></span><span class="pip"></span>
      </div>
    </div>
    <div class="pcard-row">
      <span class="pcard-lbl">Snow</span>
      <div class="pips snow-pips">
        <span class="pip"></span><span class="pip"></span><span class="pip"></span>
      </div>
    </div>
    <div class="pcard-bar-wrap" style="display:none">
      <div class="pcard-bar-lbl"></div>
      <div class="pcard-bar-track"><div class="pcard-bar-fill"></div></div>
    </div>
  `;
  parent.appendChild(root);

  return {
    root,
    title: root.querySelector('.pcard-name')!,
    badge: root.querySelector('.pcard-badge')!,
    hpPips: Array.from(root.querySelectorAll('.hp-pips .pip')),
    ammoPips: Array.from(root.querySelectorAll('.snow-pips .pip')),
    barWrap: root.querySelector('.pcard-bar-wrap')!,
    barLabel: root.querySelector('.pcard-bar-lbl')!,
    barFill: root.querySelector('.pcard-bar-fill')!,
  };
}

function updateCard(els: PlayerCardEls, f: FighterSim): void {
  const hpLeft = Math.max(0, f.hitsToKnockout - f.hitsTaken);
  for (let i = 0; i < els.hpPips.length; i++) {
    els.hpPips[i].classList.toggle('filled', !f.knockedOut && i < hpLeft);
  }
  for (let i = 0; i < els.ammoPips.length; i++) {
    els.ammoPips[i].classList.toggle('filled', i < f.snowballs);
  }

  let badge = '';
  if (f.capturedByBoulderId !== null) badge = 'SWALLOWED!';
  else if (f.knockedOut) badge = `KO (${Math.max(0, 3.5 - f.koTimer).toFixed(1)}s)`;
  else if (f.stunLeft > 0) badge = `STUNNED ${f.stunLeft.toFixed(1)}s`;
  else if (f.building) badge = 'BUILDING';
  els.badge.textContent = badge;
  els.badge.style.display = badge ? 'inline-block' : 'none';

  if (f.packing) {
    els.barWrap.style.display = 'block';
    els.barLabel.textContent = 'Packing snowball';
    els.barFill.style.width = `${Math.round(f.getPackProgress() * 100)}%`;
    els.barFill.style.background = '#60a5fa';
  } else if (f.rolling) {
    els.barWrap.style.display = 'block';
    els.barLabel.textContent = `Boulder ${(f.rollRadius * 100).toFixed(0)} cm`;
    els.barFill.style.width = `${Math.round(f.getRollFraction() * 100)}%`;
    els.barFill.style.background = '#e8a25c';
  } else if (f.isWindingUp()) {
    els.barWrap.style.display = 'block';
    els.barLabel.textContent = 'Lob charge';
    els.barFill.style.width = `${Math.round(f.getThrowCharge() * 100)}%`;
    els.barFill.style.background = '#f97316';
  } else {
    els.barWrap.style.display = 'none';
  }
}
