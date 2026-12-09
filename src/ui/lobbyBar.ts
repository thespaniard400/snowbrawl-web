import { NetWorldSnap, PUBLIC_ROOM } from '../sim/netProtocol';

export interface LobbyBarCallbacks {
  onSwapTeam: (team: 0 | 1) => void;
  onToggleReady: (ready: boolean) => void;
  onStartNow: () => void;
  onLeave: () => void;
}

/**
 * Compact online room banner shown cleanly at the top edge in online lobby (and minimal pill in match).
 * Prompts players to walk onto the Red or Blue side in snow (no spectators) and shows room code + Ready/Start.
 */
export class LobbyBar {
  readonly root: HTMLElement;
  private readonly roomTagEl: HTMLElement;
  private readonly infoEl: HTMLElement;
  private readonly countsEl: HTMLElement;
  private readonly btnCopy: HTMLButtonElement;
  private readonly btnSwap: HTMLButtonElement;
  private readonly btnReady: HTMLButtonElement;
  private readonly btnStart: HTMLButtonElement;
  private readonly btnLeave: HTMLButtonElement;

  private myTeam: 0 | 1 = 0;
  private myReady = false;
  private copyResetTimer: ReturnType<typeof setTimeout> | null = null;

  constructor(parent: HTMLElement, cb: LobbyBarCallbacks) {
    this.root = document.createElement('div');
    this.root.id = 'lobby-bar';
    this.root.style.display = 'none';
    for (const ev of ['mousedown', 'mouseup', 'pointerdown', 'wheel']) {
      this.root.addEventListener(ev, (e) => e.stopPropagation());
    }

    this.root.innerHTML = `
      <div class="lb-row">
        <span class="lb-room" id="lb-room">PUBLIC</span>
        <span class="lb-counts" id="lb-counts">Red 1/3 · Blue 0/3</span>
        <span class="lb-info" id="lb-info">Walk onto RED or BLUE side</span>
      </div>
      <div class="lb-actions">
        <button class="hud-btn" id="lb-copy" title="Copy room invite link">Invite</button>
        <button class="hud-btn" id="lb-swap">Swap</button>
        <button class="hud-btn" id="lb-ready">Ready</button>
        <button class="hud-btn active" id="lb-start">Start 3v3</button>
        <button class="hud-btn" id="lb-leave">Leave</button>
      </div>
    `;
    parent.appendChild(this.root);

    this.roomTagEl = this.root.querySelector('#lb-room')!;
    this.countsEl = this.root.querySelector('#lb-counts')!;
    this.infoEl = this.root.querySelector('#lb-info')!;
    this.btnCopy = this.root.querySelector('#lb-copy')!;
    this.btnSwap = this.root.querySelector('#lb-swap')!;
    this.btnReady = this.root.querySelector('#lb-ready')!;
    this.btnStart = this.root.querySelector('#lb-start')!;
    this.btnLeave = this.root.querySelector('#lb-leave')!;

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
    this.btnReady.addEventListener('click', () => cb.onToggleReady(!this.myReady));
    this.btnStart.addEventListener('click', () => cb.onStartNow());
    this.btnLeave.addEventListener('click', () => cb.onLeave());
  }

  sync(
    online: boolean,
    snap: NetWorldSnap | null,
    localPlayerId: string | null,
    pingMs: number
  ): void {
    if (!online || !snap) {
      this.root.style.display = 'none';
      return;
    }

    const inLobby = snap.phase === 'lobby';
    this.root.style.display = 'flex';
    this.root.classList.toggle('in-match', !inLobby);

    const roomLabel = snap.isPublic ? 'PUBLIC ROOM' : `ROOM ${snap.room.toUpperCase()}`;
    this.roomTagEl.textContent = pingMs > 0 ? `${roomLabel} · ${pingMs}ms` : roomLabel;
    this.btnCopy.dataset.room = snap.room;
    this.btnCopy.style.display = inLobby ? 'inline-block' : 'none';

    const redN = snap.players.filter((p) => p.team === 0).length;
    const blueN = snap.players.filter((p) => p.team === 1).length;
    this.countsEl.textContent = `Red ${redN}/3 · Blue ${blueN}/3`;

    const me = snap.players.find((p) => p.id === localPlayerId);
    this.myTeam = me?.team ?? 0;
    this.myReady = me?.ready ?? false;
    const isHost = Boolean(localPlayerId && snap.hostId === localPlayerId);

    this.btnSwap.style.display = inLobby ? 'inline-block' : 'none';
    this.btnSwap.textContent = this.myTeam === 0 ? 'Join Blue' : 'Join Red';

    this.btnReady.style.display = inLobby ? 'inline-block' : 'none';
    this.btnReady.classList.toggle('active', this.myReady);
    this.btnReady.textContent = this.myReady ? 'Ready ✓' : 'Ready';

    this.btnStart.style.display = inLobby && isHost ? 'inline-block' : 'none';

    if (inLobby) {
      if (snap.countdown !== null) {
        this.infoEl.textContent = `Starting in ${Math.max(1, Math.ceil(snap.countdown))}…`;
      } else {
        const sideName = this.myTeam === 0 ? 'RED' : 'BLUE';
        this.infoEl.textContent = `Team: ${sideName} (walk left for Blue · right for Red)`;
      }
    } else {
      this.infoEl.textContent = '';
    }
  }
}
