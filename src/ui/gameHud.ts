import { ActiveInputMode } from '../input/inputManager';
import { FighterSim } from '../sim/fighter';
import { GameWorld } from '../sim/gameWorld';
import { NetWorldSnap } from '../sim/netProtocol';
import { SnowMenuWordId } from '../sim/snowMenu';
import { STORY_STAGES, StoryStageId } from '../sim/storyStages';

export type PlayToolMode = 'play' | 'sculpt';

export interface GameHudCallbacks {
  onToolModeChange: (mode: PlayToolMode) => void;
  onCoopChange: (coop: boolean) => void;
  onSelectMenuWord: (word: SnowMenuWordId) => void;
  onSelectStoryStage: (stageId: StoryStageId) => void;
  onReturnToMenu: () => void;
  onNextRound: () => void;
  onResetSnow: () => void;
  onRevive: () => void;
  onResetCam: () => void;
  onToggleMute: () => void;
  onOpenSettings: () => void;
}

const TOD_NAMES = ['DAY', 'EVENING', 'NIGHT'] as const;

function todLabel(t: number): string {
  const w = ((t % 3) + 3) % 3;
  return w >= 2.35 ? 'DAWN' : w >= 1.65 ? 'NIGHT' : w >= 0.75 ? 'EVENING' : 'DAY';
}

/**
 * Full Phase 3 HUD: top-left compact control bar, top-center Best-of-3 scoreboard,
 * round/match banner, snow start menu quick prompt, and bottom player status cards.
 */
export class GameHud {
  private readonly topPanel: HTMLElement;
  private readonly statsEl: HTMLElement;
  private readonly legendEl: HTMLElement;
  private readonly padBadgeEl: HTMLElement;
  private readonly btnPlay: HTMLButtonElement;
  private readonly btnSculpt: HTMLButtonElement;
  private readonly btn1p: HTMLButtonElement;
  private readonly btn2p: HTMLButtonElement;
  private readonly btnMute: HTMLButtonElement;
  private readonly storyStageBtns = new Map<StoryStageId, HTMLButtonElement>();
  private readonly cardsWrap: HTMLElement;

  private readonly scoreboardEl: HTMLElement;
  private readonly sbRedScoreEl: HTMLElement;
  private readonly sbBlueScoreEl: HTMLElement;
  private readonly sbBlueNameEl: HTMLElement;
  private readonly sbRoundEl: HTMLElement;
  private readonly sbClockEl: HTMLElement;
  private readonly sbRedDots: HTMLElement[];
  private readonly sbBlueDots: HTMLElement[];

  private readonly bannerEl: HTMLElement;
  private readonly bannerTitleEl: HTMLElement;
  private readonly bannerSubEl: HTMLElement;
  private readonly btnNextRound: HTMLButtonElement;
  private readonly btnPlayAgain: HTMLButtonElement;
  private readonly btnBannerMenu: HTMLButtonElement;

  private readonly menuBarEl: HTMLElement;
  private readonly menuPromptEl: HTMLElement;
  private readonly cb: GameHudCallbacks;

  private readonly p1Els: PlayerCardEls;
  private readonly p2Els: PlayerCardEls;
  private readonly mobilePerfEl: HTMLElement;
  private readonly showDebugCards =
    Boolean((import.meta as ImportMeta & { env?: { DEV?: boolean } }).env?.DEV) ||
    (typeof window !== 'undefined' && new URLSearchParams(window.location.search).get('debug') === '1');
  private readonly showPerfPill =
    this.showDebugCards ||
    (typeof window !== 'undefined' && new URLSearchParams(window.location.search).get('fps') === '1');
  private controlsHidden = false;
  private lastMenuPromptHtml = '';
  private lastPadBadgeText = '';
  private lastRoundText = '';
  private lastClockText = '';

  constructor(hudRoot: HTMLElement, cb: GameHudCallbacks) {
    this.cb = cb;
    this.topPanel = document.createElement('div');
    this.topPanel.className = 'hud-panel';
    for (const ev of ['mousedown', 'mouseup', 'pointerdown', 'wheel']) {
      this.topPanel.addEventListener(ev, (e) => e.stopPropagation());
    }
    this.topPanel.innerHTML = `
      <div class="hud-header">
        <span class="hud-title">Snowbrawl</span>
        <span class="hud-stats" id="hud-stats">-- fps</span>
      </div>
      <div class="hud-row" style="margin-bottom:6px">
        <button class="hud-btn active" id="btn-mode-play">Play</button>
        <button class="hud-btn" id="btn-mode-sculpt">Sculpt</button>
        <button class="hud-btn active" id="btn-1p">1P</button>
        <button class="hud-btn" id="btn-2p">2P Co-op</button>
        <button class="hud-btn" id="btn-menu">Menu</button>
      </div>
      <div class="hud-controls" id="hud-legend"></div>
      <div class="hud-row" style="margin-bottom:5px">
        <button class="hud-btn" id="btn-cam">Cam (C)</button>
        <button class="hud-btn" id="btn-revive">Revive</button>
        <button class="hud-btn" id="btn-reset">Reset (R)</button>
        <button class="hud-btn" id="btn-mute">Sound (M)</button>
        <button class="hud-btn" id="btn-settings">Settings (Esc)</button>
      </div>
      <div class="hud-row" id="hud-story-stages" style="margin-bottom:5px">
        <span style="font-size:11px;opacity:.75;align-self:center;margin-right:2px">Story:</span>
      </div>
      <div class="hud-pad-badge" id="hud-pad-badge">Input: Keyboard + Mouse</div>
    `;
    hudRoot.appendChild(this.topPanel);

    // Top-center Best-of-3 Scoreboard
    this.scoreboardEl = document.createElement('div');
    this.scoreboardEl.id = 'scoreboard';
    this.scoreboardEl.innerHTML = `
      <div class="sb-team">
        <span class="sb-team-name sb-red">Red</span>
        <div class="sb-alive" id="sb-red-dots">
          <span class="sb-dot red"></span><span class="sb-dot red"></span><span class="sb-dot red"></span>
        </div>
        <span class="sb-score sb-red" id="sb-red-score">0</span>
      </div>
      <div class="sb-center">
        <span class="sb-round" id="sb-round">ROUND 1 · DAY</span>
        <span class="sb-clock" id="sb-clock">2:00</span>
      </div>
      <div class="sb-team">
        <span class="sb-score sb-blue" id="sb-blue-score">0</span>
        <div class="sb-alive" id="sb-blue-dots">
          <span class="sb-dot blue"></span><span class="sb-dot blue"></span><span class="sb-dot blue"></span>
        </div>
        <span class="sb-team-name sb-blue" id="sb-blue-name">Blue</span>
      </div>
    `;
    hudRoot.appendChild(this.scoreboardEl);

    // Round Over / Match Over center banner
    this.bannerEl = document.createElement('div');
    this.bannerEl.id = 'center-banner';
    for (const ev of ['mousedown', 'mouseup', 'pointerdown']) {
      this.bannerEl.addEventListener(ev, (e) => e.stopPropagation());
    }
    this.bannerEl.innerHTML = `
      <div class="cb-title" id="cb-title">RED WINS ROUND 1!</div>
      <div class="cb-sub" id="cb-sub">Press Space or click Continue for Round 2 (Evening)</div>
      <div class="hud-row">
        <button class="hud-btn active" id="btn-next-round">Next Round</button>
        <button class="hud-btn active" id="btn-play-again">Play Again</button>
        <button class="hud-btn" id="btn-banner-menu">Snow Menu</button>
      </div>
    `;
    hudRoot.appendChild(this.bannerEl);

    // Snow Start Menu prompt bar
    this.menuBarEl = document.createElement('div');
    this.menuBarEl.id = 'menu-bar';
    for (const ev of ['mousedown', 'mouseup', 'pointerdown']) {
      this.menuBarEl.addEventListener(ev, (e) => e.stopPropagation());
    }
    this.menuBarEl.innerHTML = `
      <div class="mb-prompt" id="mb-prompt">Walk onto <b>STORY</b>, <b>VERSUS</b>, <b>HOW TO PLAY</b>, <b>SETTINGS</b>, or <b>INVITE / HOST</b> and press <b>THROW (Left Click / RT)</b> to select</div>
    `;
    hudRoot.appendChild(this.menuBarEl);

    // Bottom player cards
    this.cardsWrap = document.createElement('div');
    this.cardsWrap.id = 'player-hud';
    if (!this.showDebugCards) {
      this.cardsWrap.style.display = 'none';
      this.menuBarEl.classList.add('no-debug-cards');
    }
    hudRoot.appendChild(this.cardsWrap);
    this.p1Els = createPlayerCard(this.cardsWrap, 'P1 · Red', 'red');
    this.p2Els = createPlayerCard(this.cardsWrap, 'Blue', 'blue');

    this.mobilePerfEl = document.createElement('div');
    this.mobilePerfEl.id = 'mobile-perf-badge';
    this.mobilePerfEl.textContent = '-- fps';
    this.mobilePerfEl.classList.toggle('visible', this.showPerfPill);
    document.body.appendChild(this.mobilePerfEl);

    this.statsEl = this.topPanel.querySelector('#hud-stats')!;
    this.legendEl = this.topPanel.querySelector('#hud-legend')!;
    this.padBadgeEl = this.topPanel.querySelector('#hud-pad-badge')!;
    this.btnPlay = this.topPanel.querySelector('#btn-mode-play')!;
    this.btnSculpt = this.topPanel.querySelector('#btn-mode-sculpt')!;
    this.btn1p = this.topPanel.querySelector('#btn-1p')!;
    this.btn2p = this.topPanel.querySelector('#btn-2p')!;
    this.btnMute = this.topPanel.querySelector('#btn-mute')!;

    this.sbRedScoreEl = this.scoreboardEl.querySelector('#sb-red-score')!;
    this.sbBlueScoreEl = this.scoreboardEl.querySelector('#sb-blue-score')!;
    this.sbBlueNameEl = this.scoreboardEl.querySelector('#sb-blue-name')!;
    this.sbRoundEl = this.scoreboardEl.querySelector('#sb-round')!;
    this.sbClockEl = this.scoreboardEl.querySelector('#sb-clock')!;
    this.sbRedDots = Array.from(this.scoreboardEl.querySelectorAll('#sb-red-dots .sb-dot'));
    this.sbBlueDots = Array.from(this.scoreboardEl.querySelectorAll('#sb-blue-dots .sb-dot'));

    this.bannerTitleEl = this.bannerEl.querySelector('#cb-title')!;
    this.bannerSubEl = this.bannerEl.querySelector('#cb-sub')!;
    this.btnNextRound = this.bannerEl.querySelector('#btn-next-round')!;
    this.btnPlayAgain = this.bannerEl.querySelector('#btn-play-again')!;
    this.btnBannerMenu = this.bannerEl.querySelector('#btn-banner-menu')!;

    this.menuPromptEl = this.menuBarEl.querySelector('#mb-prompt')!;

    this.btnPlay.addEventListener('click', () => cb.onToolModeChange('play'));
    this.btnSculpt.addEventListener('click', () => cb.onToolModeChange('sculpt'));
    this.btn1p.addEventListener('click', () => cb.onCoopChange(false));
    this.btn2p.addEventListener('click', () => cb.onCoopChange(true));
    this.topPanel.querySelector('#btn-menu')?.addEventListener('click', cb.onReturnToMenu);
    this.topPanel.querySelector('#btn-cam')?.addEventListener('click', cb.onResetCam);
    this.topPanel.querySelector('#btn-revive')?.addEventListener('click', cb.onRevive);
    this.topPanel.querySelector('#btn-reset')?.addEventListener('click', cb.onResetSnow);
    this.btnMute.addEventListener('click', cb.onToggleMute);
    this.topPanel.querySelector('#btn-settings')?.addEventListener('click', cb.onOpenSettings);

    const storyRow = this.topPanel.querySelector('#hud-story-stages');
    if (storyRow) {
      for (const stage of STORY_STAGES) {
        const btn = document.createElement('button');
        btn.className = 'hud-btn';
        btn.id = `btn-story-${stage.id}`;
        btn.textContent = stage.shortLabel;
        btn.title = `${stage.title} ([ / ] hotkeys)`;
        btn.addEventListener('click', () => cb.onSelectStoryStage(stage.id));
        storyRow.appendChild(btn);
        this.storyStageBtns.set(stage.id, btn);
      }
    }

    this.btnNextRound.addEventListener('click', cb.onNextRound);
    this.btnPlayAgain.addEventListener('click', () => this.cb.onResetSnow());
    this.btnBannerMenu.addEventListener('click', cb.onReturnToMenu);

    this.setToolMode('play');
    this.setCoop(false);
  }

  toggleControlsVisible(): void {
    this.controlsHidden = !this.controlsHidden;
    this.topPanel.style.display = this.controlsHidden ? 'none' : 'block';
  }

  setToolMode(mode: PlayToolMode): void {
    this.btnPlay.classList.toggle('active', mode === 'play');
    this.btnSculpt.classList.toggle('active', mode === 'sculpt');
    if (mode === 'play') {
      this.legendEl.innerHTML =
        `<b>Move/Aim:</b> WASD + Mouse · <b>Jump:</b> Space<br>` +
        `<b>Throw:</b> LMB tap heater / hold lob<br>` +
        `<b>Roll:</b> RMB tank-steer + LMB launch boulder<br>` +
        `<b>Pack:</b> Q · <b>Wall:</b> E · <b>Nav:</b> Alt+Mouse · <b>Light:</b> L`;
    } else {
      this.legendEl.innerHTML =
        `<b>Sculpt:</b> LMB wall · RMB dig · Shift+LMB mound<br>` +
        `<b>Maya Nav:</b> Alt+LMB tumble · Alt+MMB pan<br>` +
        `Alt+RMB/Wheel dolly · <b>F</b> frame · <b>C</b> reset cam`;
    }
  }

  setCoop(coop: boolean): void {
    this.btn1p.classList.toggle('active', !coop);
    this.btn2p.classList.toggle('active', coop);
  }

  setMuted(muted: boolean): void {
    this.btnMute.textContent = muted ? 'Muted (M)' : 'Sound (M)';
    this.btnMute.classList.toggle('active', muted);
  }

  updateStats(
    fps: number,
    drawCalls: number,
    triangles?: number,
    avgMs?: number,
    quality?: string,
    dpr?: number
  ): void {
    this.statsEl.textContent =
      triangles !== undefined
        ? `${fps} fps · ${drawCalls} draws · ${Math.round(triangles / 1000)}k▲`
        : `${fps} fps · ${drawCalls} draws`;

    const msTxt = avgMs !== undefined ? `${avgMs.toFixed(0)}ms` : `${Math.round(1000 / Math.max(1, fps))}ms`;
    const triTxt = triangles !== undefined ? ` · ${Math.round(triangles / 1000)}k▲` : '';
    const qChar = quality ? quality[0].toUpperCase() : '';
    const qTag = qChar && dpr !== undefined ? ` · ${qChar}@${dpr.toFixed(1)}x` : qChar ? ` · ${qChar}` : '';
    this.mobilePerfEl.textContent = `${fps} fps · ${msTxt} · ${drawCalls}d${triTxt}${qTag}`;
  }

  updatePadBadge(padCount: number, inputMode: ActiveInputMode, coop: boolean): void {
    let nextText: string;
    if (coop) {
      if (padCount === 0) {
        nextText = '2P Co-op: connect a Gamepad for P2';
      } else {
        nextText =
          padCount >= 2 ? '2P Co-op: Pad 1 -> P1, Pad 2 -> P2' : '2P Co-op: P1 + Pad 1 -> P2';
      }
    } else if (inputMode === 'touch') {
      nextText = 'Input: Touch (Phone / Tablet)';
    } else if (inputMode === 'gamepad' && padCount > 0) {
      nextText = `Input: Gamepad (${padCount} connected)`;
    } else if (padCount > 0) {
      nextText = `Input: KBM (${padCount} pad connected)`;
    } else {
      nextText = 'Input: Keyboard + Mouse (Touch & Pad ready)';
    }
    if (nextText !== this.lastPadBadgeText) {
      this.lastPadBadgeText = nextText;
      this.padBadgeEl.textContent = nextText;
    }
  }

  syncWorld(world: GameWorld, todClock: number, isTouch = false): void {
    const isMatch = world.mode === 'story' || world.mode === 'versus';
    this.scoreboardEl.style.display = isMatch ? 'flex' : 'none';
    this.menuBarEl.style.display = world.mode === 'menu' ? 'flex' : 'none';

    if (world.mode === 'menu') {
      const hov = world.menu.hoveredId;
      const actionHint = isTouch ? 'tap <b>THROW</b>' : 'press <b>THROW (Left Click / RT)</b>';
      let nextPrompt: string;
      if (hov) {
        const label =
          hov === 'HowToPlay'
            ? 'HOW TO PLAY'
            : hov === 'Settings'
              ? 'SETTINGS'
              : hov === 'Invite'
                ? 'INVITE / HOST'
                : hov.toUpperCase();
        nextPrompt = `Standing on <b>${label}</b> — ${actionHint} to select!`;
      } else {
        nextPrompt =
          `Walk onto <b>STORY</b>, <b>VERSUS</b>, <b>HOW TO PLAY</b>, <b>SETTINGS</b>, or <b>INVITE / HOST</b> and ${actionHint} to select`;
      }
      if (nextPrompt !== this.lastMenuPromptHtml) {
        this.lastMenuPromptHtml = nextPrompt;
        this.menuPromptEl.innerHTML = nextPrompt;
      }
    }

    const isStory = world.mode === 'story';
    const stage = world.activeStoryStage;
    for (const [id, btn] of this.storyStageBtns) {
      btn.classList.toggle('active', isStory && stage.id === id);
    }

    if (isMatch) {
      const wantEnemyLabel = isStory ? stage.enemyTeamName : 'Blue';
      if (this.sbBlueNameEl.textContent !== wantEnemyLabel) {
        this.sbBlueNameEl.textContent = wantEnemyLabel;
      }
      this.sbRedScoreEl.textContent = String(world.teamWins[0]);
      this.sbBlueScoreEl.textContent = String(world.teamWins[1]);
      const todName = todLabel(todClock);
      const nextRoundTxt = isStory ? `STORY ${stage.stageNumber} · ${todName}` : `ROUND ${world.round} · ${todName}`;
      if (nextRoundTxt !== this.lastRoundText) {
        this.lastRoundText = nextRoundTxt;
        this.sbRoundEl.textContent = nextRoundTxt;
      }
      const sec = Math.ceil(world.roundTimeLeft);
      const mm = Math.floor(sec / 60);
      const ss = String(sec % 60).padStart(2, '0');
      const nextClockTxt = `${mm}:${ss}`;
      if (nextClockTxt !== this.lastClockText) {
        this.lastClockText = nextClockTxt;
        this.sbClockEl.textContent = nextClockTxt;
      }

      const redTotal = world.fighters.filter((f) => f.team === 0).length;
      const blueTotal = world.fighters.filter((f) => f.team === 1).length;
      const redAlive = world.countStanding(0);
      const blueAlive = world.countStanding(1);
      for (let i = 0; i < 3; i++) {
        const redDot = this.sbRedDots[i];
        if (redDot) {
          redDot.style.display = i < Math.max(1, redTotal) ? '' : 'none';
          redDot.classList.toggle('on', i < redAlive);
        }
        const blueDot = this.sbBlueDots[i];
        if (blueDot) {
          blueDot.style.display = i < Math.max(1, blueTotal) ? '' : 'none';
          blueDot.classList.toggle('on', i < blueAlive);
        }
      }
    }

    const blueWinnerLabel = isStory ? stage.enemyWinName : 'BLUE TEAM';
    const blueShortLabel = isStory ? stage.enemyTeamName : 'Blue';
    if (world.matchPhase === 'round_over') {
      this.bannerEl.style.display = 'flex';
      const wTxt = world.lastRoundWinner === 0 ? 'RED TEAM WINS' : world.lastRoundWinner === 1 ? `${blueWinnerLabel} WINS` : 'ROUND DRAW';
      this.bannerTitleEl.textContent = isStory
        ? `${wTxt} STAGE ${stage.stageNumber}!`
        : `${wTxt} ROUND ${world.round}!`;
      if (isStory) {
        const nextStage = STORY_STAGES[world.storyStageIndex + 1];
        if (world.lastRoundWinner === 0 && nextStage) {
          this.bannerSubEl.textContent = `Score: Red ${world.teamWins[0]} – ${world.teamWins[1]} ${blueShortLabel} · Next: ${nextStage.shortLabel} (${nextStage.title})`;
          this.btnNextRound.textContent = 'Next Stage';
        } else {
          this.bannerSubEl.textContent = `Score: Red ${world.teamWins[0]} – ${world.teamWins[1]} ${blueShortLabel} · Retry ${stage.shortLabel}`;
          this.btnNextRound.textContent = 'Retry Stage';
        }
      } else {
        const nextTod = TOD_NAMES[Math.min(2, world.round)];
        this.bannerSubEl.textContent = `Score: Red ${world.teamWins[0]} – ${world.teamWins[1]} ${blueShortLabel} · Next: Round ${world.round + 1} (${nextTod})`;
        this.btnNextRound.textContent = 'Next Round';
      }
      this.btnNextRound.style.display = 'inline-block';
      this.btnPlayAgain.style.display = 'none';
      this.btnPlayAgain.textContent = 'Play Again';
    } else if (world.matchPhase === 'match_over') {
      this.bannerEl.style.display = 'flex';
      const champ =
        world.teamWins[0] > world.teamWins[1] ? 'RED TEAM WINS THE MATCH!' : world.teamWins[1] > world.teamWins[0] ? `${blueWinnerLabel} WINS THE MATCH!` : 'MATCH DRAW!';
      this.bannerTitleEl.textContent = isStory ? 'STORY CLEAR!' : champ;
      this.bannerSubEl.textContent = `Final Score: Red ${world.teamWins[0]} – ${world.teamWins[1]} ${blueShortLabel}`;
      this.btnNextRound.style.display = 'none';
      this.btnPlayAgain.style.display = 'inline-block';
      this.btnPlayAgain.textContent = 'Play Again';
    } else {
      this.bannerEl.style.display = 'none';
    }

    // Bottom debug player cards (hidden on production builds unless ?debug=1, and hidden on touch devices)
    if (!this.showDebugCards || isTouch) {
      this.cardsWrap.style.display = 'none';
      return;
    }
    this.cardsWrap.style.display = 'flex';
    const p1 = world.getFighter('p1');
    const second =
      world.mode === 'story'
        ? world.coopMode
          ? world.getFighter('r2')
          : world.getFighter('p2')
        : world.getFighter('p2');
    this.p2Els.root.style.display = second ? 'block' : 'none';
    if (second) {
      this.p2Els.title.textContent =
        world.mode === 'practice'
          ? world.coopMode
            ? 'P2 · Blue'
            : 'Target · Blue'
          : second.team === 0
            ? 'P2 · Red'
            : second.isHuman
              ? 'P2 · Blue'
              : 'Blue Leader';
      this.p2Els.root.classList.toggle('pcard-red', second.team === 0);
      this.p2Els.root.classList.toggle('pcard-blue', second.team !== 0);
    }

    if (p1) updateCard(this.p1Els, p1);
    if (second) updateCard(this.p2Els, second);
  }

  syncOnline(
    snap: NetWorldSnap,
    todClock: number,
    isTouch = false,
    localFighterId: string | null = null,
    hoveredWord: SnowMenuWordId | null = null,
    isHost = false
  ): void {
    const inLobby = snap.phase === 'lobby';
    const inMatch = !inLobby;
    this.scoreboardEl.style.display = inMatch ? 'flex' : 'none';
    this.menuBarEl.style.display = inLobby ? 'flex' : 'none';

    if (inLobby) {
      const actionHint = isTouch ? 'tap <b>THROW</b>' : 'press <b>THROW (Left Click / RT)</b>';
      let nextPrompt: string;
      if (hoveredWord === 'Story') {
        nextPrompt = `Standing on <b>STORY</b> — ${actionHint} to vote Story Co-op!`;
      } else if (hoveredWord === 'Versus') {
        nextPrompt = `Standing on <b>VERSUS</b> — ${actionHint} to vote 3v3 Versus!`;
      } else if (hoveredWord === 'Invite') {
        nextPrompt = `Standing on <b>INVITE / HOST</b> — ${actionHint} to copy invite link or switch rooms!`;
      } else if (hoveredWord === 'HowToPlay') {
        nextPrompt = `Standing on <b>HOW TO PLAY</b> — ${actionHint} to view controls`;
      } else if (hoveredWord === 'Settings') {
        nextPrompt = `Standing on <b>SETTINGS</b> — ${actionHint} to open settings`;
      } else {
        nextPrompt = `Walk onto <b>STORY</b> (co-op) or <b>VERSUS</b> (PvP) and ${actionHint} to choose together`;
      }
      if (nextPrompt !== this.lastMenuPromptHtml) {
        this.lastMenuPromptHtml = nextPrompt;
        this.menuPromptEl.innerHTML = nextPrompt;
      }
    }

    const isStoryOnline = snap.matchMode === 'story';
    if (inMatch) {
      const wantEnemyLabel = isStoryOnline ? 'Frosty' : 'Blue';
      if (this.sbBlueNameEl.textContent !== wantEnemyLabel) {
        this.sbBlueNameEl.textContent = wantEnemyLabel;
      }
      this.sbRedScoreEl.textContent = String(snap.wins[0]);
      this.sbBlueScoreEl.textContent = String(snap.wins[1]);
      const todName = todLabel(todClock);
      const modeTag = isStoryOnline ? 'STORY' : 'VERSUS';
      const nextRoundTxt = `${modeTag} R${snap.round} · ${todName}`;
      if (nextRoundTxt !== this.lastRoundText) {
        this.lastRoundText = nextRoundTxt;
        this.sbRoundEl.textContent = nextRoundTxt;
      }
      const sec = Math.ceil(snap.timeLeft);
      const mm = Math.floor(sec / 60);
      const ss = String(sec % 60).padStart(2, '0');
      const nextClockTxt = `${mm}:${ss}`;
      if (nextClockTxt !== this.lastClockText) {
        this.lastClockText = nextClockTxt;
        this.sbClockEl.textContent = nextClockTxt;
      }

      const redTotal = snap.fighters.filter((f) => f.t === 0).length;
      const blueTotal = snap.fighters.filter((f) => f.t === 1).length;
      const redAlive = snap.fighters.filter((f) => f.t === 0 && f.ko === 0 && f.eo !== 1).length;
      const blueAlive = snap.fighters.filter((f) => f.t === 1 && f.ko === 0 && f.eo !== 1).length;
      for (let i = 0; i < 3; i++) {
        const redDot = this.sbRedDots[i];
        if (redDot) {
          redDot.style.display = i < Math.max(1, redTotal) ? '' : 'none';
          redDot.classList.toggle('on', i < redAlive);
        }
        const blueDot = this.sbBlueDots[i];
        if (blueDot) {
          blueDot.style.display = i < Math.max(1, blueTotal) ? '' : 'none';
          blueDot.classList.toggle('on', i < blueAlive);
        }
      }
    }

    const onlineBlueWin = isStoryOnline ? "FROSTY'S CREW" : 'BLUE TEAM';
    const onlineBlueShort = isStoryOnline ? 'Frosty' : 'Blue';
    if (snap.phase === 'round_over') {
      this.bannerEl.style.display = 'flex';
      const wTxt = snap.lastWinner === 0 ? 'RED TEAM WINS' : snap.lastWinner === 1 ? `${onlineBlueWin} WINS` : 'ROUND DRAW';
      this.bannerTitleEl.textContent = `${wTxt} ROUND ${snap.round}!`;
      const nextTod = TOD_NAMES[Math.min(2, snap.round)];
      this.bannerSubEl.textContent = isHost
        ? `Score: Red ${snap.wins[0]} – ${snap.wins[1]} ${onlineBlueShort} · Next: Round ${snap.round + 1} (${nextTod})`
        : `Score: Red ${snap.wins[0]} – ${snap.wins[1]} ${onlineBlueShort} · Next round starting soon…`;
      this.btnNextRound.style.display = isHost ? 'inline-block' : 'none';
      this.btnPlayAgain.style.display = 'none';
      this.btnBannerMenu.textContent = isHost ? 'Snow Menu' : 'Leave';
    } else if (snap.phase === 'match_over') {
      this.bannerEl.style.display = 'flex';
      const champ =
        snap.wins[0] > snap.wins[1]
          ? 'RED TEAM WINS THE MATCH!'
          : snap.wins[1] > snap.wins[0]
            ? `${onlineBlueWin} WINS THE MATCH!`
            : 'MATCH DRAW!';
      this.bannerTitleEl.textContent = champ;
      this.bannerSubEl.textContent = isHost
        ? `Final Score: Red ${snap.wins[0]} – ${snap.wins[1]} ${onlineBlueShort}`
        : `Final Score: Red ${snap.wins[0]} – ${snap.wins[1]} ${onlineBlueShort} · Returning to Snow Menu…`;
      this.btnNextRound.style.display = 'none';
      this.btnPlayAgain.style.display = isHost ? 'inline-block' : 'none';
      this.btnBannerMenu.textContent = isHost ? 'Snow Menu' : 'Leave';
    } else {
      this.bannerEl.style.display = 'none';
      this.btnBannerMenu.textContent = 'Snow Menu';
    }

    if (!this.showDebugCards || isTouch) {
      this.cardsWrap.style.display = 'none';
      return;
    }
    const mine = localFighterId ? snap.fighters.find((f) => f.id === localFighterId) : undefined;
    if (!mine) {
      this.cardsWrap.style.display = 'none';
      return;
    }
    this.cardsWrap.style.display = 'flex';
    this.p2Els.root.style.display = 'none';
    this.p1Els.title.textContent = mine.t === 0 ? 'You · Red' : 'You · Blue';
    this.p1Els.root.classList.toggle('pcard-red', mine.t === 0);
    this.p1Els.root.classList.toggle('pcard-blue', mine.t !== 0);
    const hpLeft = Math.max(0, 3 - mine.ht);
    for (let i = 0; i < this.p1Els.hpPips.length; i++) {
      this.p1Els.hpPips[i].classList.toggle('filled', mine.ko === 0 && i < hpLeft);
    }
    for (let i = 0; i < this.p1Els.ammoPips.length; i++) {
      this.p1Els.ammoPips[i].classList.toggle('filled', i < mine.am);
    }
    this.p1Els.badge.style.display = mine.ko === 1 ? 'inline-block' : 'none';
    this.p1Els.badge.textContent = mine.ko === 1 ? 'KO' : '';
    this.p1Els.barWrap.style.display = 'none';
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
  else if (f.knockedOut) badge = 'KO';
  else if (f.stunLeft > 0) badge = `STUNNED ${f.stunLeft.toFixed(1)}s`;
  else if (f.building) badge = 'BUILDING';
  else if (f.celebrating) badge = 'WINNER!';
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
