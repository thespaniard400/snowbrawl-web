import { normalizeRoomCode } from '../sim/netProtocol';
import { getStoredPlayerName, savePlayerName } from '../net/onlineClient';

export interface OnlineModalCallbacks {
  onOpenChange: (open: boolean) => void;
  onQuickPlay: (name: string) => void;
  onHostPrivate: (name: string) => Promise<void>;
  onJoinCode: (code: string, name: string) => void;
  onLocalVersus: () => void;
}

/**
 * Online / Versus mode chooser modal opened when selecting "Versus" on the Snow Menu.
 * Supports Quick Play (Public), Host Private 4-letter Room, Join Room Code, or Offline Local Versus.
 */
export class OnlineModal {
  readonly root: HTMLElement;
  private open = false;
  private readonly cb: OnlineModalCallbacks;
  private readonly nameIn: HTMLInputElement;
  private readonly codeIn: HTMLInputElement;
  private readonly statusEl: HTMLElement;
  private readonly hostBtn: HTMLButtonElement;

  constructor(parent: HTMLElement, cb: OnlineModalCallbacks) {
    this.cb = cb;

    this.root = document.createElement('div');
    this.root.id = 'online-modal';
    this.root.style.display = 'none';
    for (const ev of ['mousedown', 'mouseup', 'pointerdown', 'pointerup', 'wheel']) {
      this.root.addEventListener(ev, (e) => e.stopPropagation());
    }

    const savedName = getStoredPlayerName();
    this.root.innerHTML = `
      <div class="settings-card online-card">
        <div class="settings-head">
          <div>
            <div class="settings-title">Versus — Online &amp; Local</div>
            <div class="settings-sub">Walk onto the Red or Blue side in the lobby to pick your team (bots fill 3v3)</div>
          </div>
          <button class="hud-btn active" id="om-close">Back (Esc)</button>
        </div>

        <div class="online-field">
          <label class="online-label" for="om-name">Your Name</label>
          <input class="online-input" id="om-name" type="text" maxlength="14" value="${savedName.replace(/"/g, '&quot;')}" placeholder="Kid" />
        </div>

        <div class="online-primary-grid">
          <button class="hud-btn active online-big-btn" id="om-quick">
            <span class="online-btn-title">Quick Play (Online)</span>
            <span class="online-btn-sub">Join live Red vs Blue public arena</span>
          </button>
          <button class="hud-btn online-big-btn" id="om-host">
            <span class="online-btn-title">Host Private Room</span>
            <span class="online-btn-sub">Create a 4-letter code for friends</span>
          </button>
        </div>

        <div class="online-join-row">
          <input class="online-input online-code-in" id="om-code" type="text" maxlength="12" placeholder="Room code (e.g. ABCD)" />
          <button class="hud-btn active" id="om-join" style="padding:8px 16px">Join Code</button>
        </div>

        <div class="online-status" id="om-status"></div>

        <div class="online-divider"><span>or play offline</span></div>

        <div class="hud-row" style="justify-content:space-between; align-items:center">
          <button class="hud-btn" id="om-local">Local 3v3 Versus (1P / 2P Co-op)</button>
          <button class="hud-btn" id="om-cancel">Cancel</button>
        </div>
      </div>
    `;
    parent.appendChild(this.root);

    this.nameIn = this.root.querySelector('#om-name')!;
    this.codeIn = this.root.querySelector('#om-code')!;
    this.statusEl = this.root.querySelector('#om-status')!;
    this.hostBtn = this.root.querySelector('#om-host')!;

    this.root.addEventListener('click', (e) => {
      if (e.target === this.root) this.setOpen(false);
    });
    this.root.querySelector('#om-close')?.addEventListener('click', () => this.setOpen(false));
    this.root.querySelector('#om-cancel')?.addEventListener('click', () => this.setOpen(false));

    this.nameIn.addEventListener('change', () => {
      this.nameIn.value = savePlayerName(this.nameIn.value);
    });

    this.root.querySelector('#om-quick')?.addEventListener('click', () => {
      const name = savePlayerName(this.nameIn.value);
      this.nameIn.value = name;
      this.setStatus('Connecting to Public Arena…', false);
      this.cb.onQuickPlay(name);
    });

    this.hostBtn.addEventListener('click', async () => {
      const name = savePlayerName(this.nameIn.value);
      this.nameIn.value = name;
      this.hostBtn.disabled = true;
      this.setStatus('Creating private room…', false);
      try {
        await this.cb.onHostPrivate(name);
      } catch (err) {
        this.setStatus(err instanceof Error ? err.message : String(err), true);
      } finally {
        this.hostBtn.disabled = false;
      }
    });

    const submitJoin = (): void => {
      const code = normalizeRoomCode(this.codeIn.value);
      if (!code) {
        this.setStatus('Enter a valid 4+ character room code.', true);
        return;
      }
      const name = savePlayerName(this.nameIn.value);
      this.nameIn.value = name;
      this.setStatus(`Joining room ${code.toUpperCase()}…`, false);
      this.cb.onJoinCode(code, name);
    };
    this.root.querySelector('#om-join')?.addEventListener('click', submitJoin);
    this.codeIn.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        e.preventDefault();
        submitJoin();
      }
    });

    this.root.querySelector('#om-local')?.addEventListener('click', () => {
      this.setOpen(false);
      this.cb.onLocalVersus();
    });
  }

  isOpen(): boolean {
    return this.open;
  }

  setStatus(text: string, isError: boolean): void {
    this.statusEl.textContent = text;
    this.statusEl.classList.toggle('error', isError);
    this.statusEl.style.display = text ? 'block' : 'none';
  }

  setOpen(open: boolean): void {
    if (this.open === open) return;
    this.open = open;
    this.root.style.display = open ? 'flex' : 'none';
    if (open) {
      this.setStatus('', false);
    }
    this.cb.onOpenChange(open);
  }
}
