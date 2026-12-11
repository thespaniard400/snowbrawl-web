import { NetWorldSnap, normalizeRoomCode, OnlineMatchMode, PUBLIC_ROOM } from '../sim/netProtocol';

export interface LobbyBarCallbacks {
  onHostPrivate: () => Promise<void>;
  onJoinCode: (code: string) => void;
  onQuickPlay: () => void;
  onSwapTeam: (team: 0 | 1) => void;
  onStartMode: (mode: OnlineMatchMode) => void;
  onReturnLobby: () => void;
  onLeave: () => void;
}

export function formatLobbyStatusText(snap: NetWorldSnap, isHost: boolean): string {
  if (snap.phase !== 'lobby') return '';
  if (snap.countdown !== null) {
    const modeTxt = snap.matchMode === 'story' ? 'STORY CO-OP' : '3v3 VERSUS';
    return `Starting ${modeTxt} in ${Math.max(1, Math.ceil(snap.countdown))}…`;
  }
  const nPlayers = snap.players.length;
  const storyVotes = snap.players.filter((p) => p.vote === 'story').length;
  const versusVotes = snap.players.filter((p) => p.vote === 'versus').length;
  if (storyVotes > 0 || versusVotes > 0) {
    return isHost
      ? `Votes — Story ${storyVotes}/${nPlayers} · Versus ${versusVotes}/${nPlayers} · Pick Story or Versus to start`
      : `Votes — Story ${storyVotes}/${nPlayers} · Versus ${versusVotes}/${nPlayers} · Host starts when ready`;
  }
  return isHost
    ? 'Stand on STORY or VERSUS & press THROW (or click Start) to start'
    : 'Waiting for host to start · Walk on STORY/VERSUS to vote';
}

/**
 * Top-edge Party / Lobby Bar:
 * - Offline Main Menu: quick Host Party / Join Code / Public buttons right from the top of the menu
 * - Online Main Menu Lobby: live room code, invite link, team toggle, Story/Versus vote progress, Host Start Story / Versus
 * - Online Match: compact bottom-right pill with Snow Menu (host) / Leave
 */
export class LobbyBar {
  readonly root: HTMLElement;

  private readonly offlineRow: HTMLElement;
  private readonly hostBtn: HTMLButtonElement;
  private readonly codeIn: HTMLInputElement;
  private readonly joinBtn: HTMLButtonElement;
  private readonly publicBtn: HTMLButtonElement;

  private readonly onlineRow: HTMLElement;
  private readonly roomTagEl: HTMLElement;
  private readonly countsEl: HTMLElement;
  private readonly infoEl: HTMLElement;
  private readonly actionsRow: HTMLElement;
  private readonly btnCopy: HTMLButtonElement;
  private readonly btnSwap: HTMLButtonElement;
  private readonly btnStartStory: HTMLButtonElement;
  private readonly btnStartVersus: HTMLButtonElement;
  private readonly btnLobby: HTMLButtonElement;
  private readonly btnLeave: HTMLButtonElement;

  private myTeam: 0 | 1 = 0;
  private copyResetTimer: ReturnType<typeof setTimeout> | null = null;
  private lastSyncKey = '';

  constructor(parent: HTMLElement, cb: LobbyBarCallbacks) {
    this.root = document.createElement('div');
    this.root.id = 'lobby-bar';
    this.root.style.display = 'none';
    for (const ev of ['mousedown', 'mouseup', 'pointerdown', 'pointerup', 'wheel']) {
      this.root.addEventListener(ev, (e) => e.stopPropagation());
    }

    this.root.innerHTML = `
      <div class="lb-row" id="lb-offline" style="display:none">
        <span class="lb-room">PLAY TOGETHER</span>
        <button class="hud-btn active" id="lb-host">Host Party</button>
        <input class="online-input lb-code-in" id="lb-code" type="text" maxlength="12" placeholder="Code" />
        <button class="hud-btn" id="lb-join">Join</button>
        <button class="hud-btn" id="lb-public">Public</button>
      </div>
      <div class="lb-row" id="lb-online" style="display:none">
        <span class="lb-room" id="lb-room">PUBLIC</span>
        <span class="lb-counts" id="lb-counts">1/6 in lobby</span>
        <span class="lb-info" id="lb-info">Walk onto STORY or VERSUS</span>
      </div>
      <div class="lb-actions" id="lb-actions" style="display:none">
        <button class="hud-btn active" id="lb-copy" title="Copy room invite link">Invite</button>
        <button class="hud-btn" id="lb-swap" title="Toggle Red / Blue team for Versus">Team: Red</button>
        <button class="hud-btn active" id="lb-start-story">Start Story</button>
        <button class="hud-btn" id="lb-start-versus">Start Versus</button>
        <button class="hud-btn" id="lb-lobby" style="display:none">Snow Menu</button>
        <button class="hud-btn" id="lb-leave">Leave</button>
      </div>
    `;
    parent.appendChild(this.root);

    this.offlineRow = this.root.querySelector('#lb-offline')!;
    this.hostBtn = this.root.querySelector('#lb-host')!;
    this.codeIn = this.root.querySelector('#lb-code')!;
    this.joinBtn = this.root.querySelector('#lb-join')!;
    this.publicBtn = this.root.querySelector('#lb-public')!;

    this.onlineRow = this.root.querySelector('#lb-online')!;
    this.roomTagEl = this.root.querySelector('#lb-room')!;
    this.countsEl = this.root.querySelector('#lb-counts')!;
    this.infoEl = this.root.querySelector('#lb-info')!;
    this.actionsRow = this.root.querySelector('#lb-actions')!;
    this.btnCopy = this.root.querySelector('#lb-copy')!;
    this.btnSwap = this.root.querySelector('#lb-swap')!;
    this.btnStartStory = this.root.querySelector('#lb-start-story')!;
    this.btnStartVersus = this.root.querySelector('#lb-start-versus')!;
    this.btnLobby = this.root.querySelector('#lb-lobby')!;
    this.btnLeave = this.root.querySelector('#lb-leave')!;

    this.hostBtn.addEventListener('click', () => {
      this.hostBtn.disabled = true;
      void cb.onHostPrivate().finally(() => {
        this.hostBtn.disabled = false;
      });
    });

    const submitJoin = (): void => {
      const code = normalizeRoomCode(this.codeIn.value);
      if (!code) {
        this.codeIn.focus();
        return;
      }
      cb.onJoinCode(code);
    };
    this.joinBtn.addEventListener('click', submitJoin);
    this.codeIn.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        e.preventDefault();
        submitJoin();
      }
    });
    this.publicBtn.addEventListener('click', () => cb.onQuickPlay());

    this.btnCopy.addEventListener('click', () => {
      const url = new URL(window.location.href);
      const roomCode = this.btnCopy.dataset.room ?? PUBLIC_ROOM;
      url.searchParams.set('room', roomCode);
      void navigator.clipboard?.writeText(url.toString());
      this.btnCopy.textContent = 'Copied!';
      if (this.copyResetTimer !== null) clearTimeout(this.copyResetTimer);
      this.copyResetTimer = setTimeout(() => {
        this.btnCopy.textContent = 'Invite';
      }, 1500);
    });

    this.btnSwap.addEventListener('click', () => cb.onSwapTeam(this.myTeam === 0 ? 1 : 0));
    this.btnStartStory.addEventListener('click', () => cb.onStartMode('story'));
    this.btnStartVersus.addEventListener('click', () => cb.onStartMode('versus'));
    this.btnLobby.addEventListener('click', () => cb.onReturnLobby());
    this.btnLeave.addEventListener('click', () => cb.onLeave());
  }

  sync(
    online: boolean,
    snap: NetWorldSnap | null,
    localPlayerId: string | null,
    pingMs: number,
    inOfflineMenu = false
  ): void {
    if (!online || !snap) {
      const offKey = `off|${inOfflineMenu ? 1 : 0}`;
      if (offKey === this.lastSyncKey) return;
      this.lastSyncKey = offKey;
      if (!inOfflineMenu) {
        this.root.style.display = 'none';
        return;
      }
      this.root.style.display = 'flex';
      this.root.classList.remove('in-match');
      this.offlineRow.style.display = 'flex';
      this.onlineRow.style.display = 'none';
      this.actionsRow.style.display = 'none';
      return;
    }

    const inLobby = snap.phase === 'lobby';
    const nPlayers = snap.players.length;
    const me = snap.players.find((p) => p.id === localPlayerId);
    this.myTeam = me?.team ?? 0;
    const isHost = Boolean(localPlayerId && snap.hostId === localPlayerId);
    const pingBucket = pingMs > 0 ? Math.round(pingMs / 10) : 0;
    const statusText = formatLobbyStatusText(snap, isHost);
    const onKey = `on|${snap.phase}|${snap.room}|${snap.isPublic ? 1 : 0}|${nPlayers}|${snap.hostId ?? ''}|${localPlayerId ?? ''}|${this.myTeam}|${pingBucket}|${statusText}`;
    if (onKey === this.lastSyncKey) return;
    this.lastSyncKey = onKey;

    this.root.style.display = 'flex';
    this.root.classList.toggle('in-match', !inLobby);
    this.offlineRow.style.display = 'none';
    this.onlineRow.style.display = 'flex';
    this.actionsRow.style.display = 'flex';

    const roomLabel = snap.isPublic ? 'PUBLIC LOBBY' : `ROOM ${snap.room.toUpperCase()}`;
    this.roomTagEl.textContent = pingMs > 0 ? `${roomLabel} · ${pingMs}ms` : roomLabel;
    this.btnCopy.dataset.room = snap.room;
    this.btnCopy.style.display = inLobby ? 'inline-block' : 'none';

    this.countsEl.textContent = isHost ? `${nPlayers}/6 in lobby · Host` : `${nPlayers}/6 in lobby`;

    this.btnSwap.style.display = inLobby ? 'inline-block' : 'none';
    this.btnSwap.textContent = this.myTeam === 0 ? 'Team: Red' : 'Team: Blue';
    this.btnStartStory.style.display = inLobby && isHost ? 'inline-block' : 'none';
    this.btnStartVersus.style.display = inLobby && isHost ? 'inline-block' : 'none';
    this.btnLobby.style.display = !inLobby && isHost ? 'inline-block' : 'none';

    this.infoEl.textContent = statusText;
  }
}
