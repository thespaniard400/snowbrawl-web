export interface HowToPlayModalCallbacks {
  onOpenChange: (open: boolean) => void;
  onTryPractice: () => void;
  onTryTutorial?: () => void;
}

/**
 * Pause-pausing How To Play reference modal triggered from the Snow Menu or HUD.
 */
export class HowToPlayModal {
  readonly root: HTMLElement;
  private open = false;
  private readonly cb: HowToPlayModalCallbacks;

  constructor(parent: HTMLElement, cb: HowToPlayModalCallbacks) {
    this.cb = cb;

    this.root = document.createElement('div');
    this.root.id = 'how-to-play-modal';
    this.root.style.display = 'none';
    for (const ev of ['mousedown', 'mouseup', 'pointerdown', 'pointerup', 'wheel']) {
      this.root.addEventListener(ev, (e) => e.stopPropagation());
    }

    this.root.innerHTML = `
      <div class="settings-card">
        <div class="settings-head">
          <div>
            <div class="settings-title">How To Play Snowbrawl</div>
            <div class="settings-sub">Walk onto a snow menu word &amp; press Throw (Left Click / RT) to begin</div>
          </div>
          <button class="hud-btn active" id="htp-close">Back (Esc)</button>
        </div>

        <div class="htp-list">
          <div class="htp-item"><b>Move &amp; Aim:</b> WASD to run · Move mouse over the square to aim · <b>Space</b> to jump</div>
          <div class="htp-item"><b>Throw Snowballs:</b> Tap <b>Left Click</b> for a fast flat heater · Hold <b>Left Click</b> to charge a high arc lob over snow forts (uses 1 snowball)</div>
          <div class="htp-item"><b>Pack Ammo (Q):</b> Hold or tap <b>Q</b> to scoop up to 3 snowballs behind you</div>
          <div class="htp-item"><b>Build Snow Forts (E):</b> Hold <b>E</b> to pile up a protective snow wall up to 2.4 m tall in front of you</div>
          <div class="htp-item"><b>Giant Snow Boulders (RMB):</b> Hold <b>Right Click</b> to roll and steer a snow boulder toward your mouse cursor — release <b>Right Click</b> to launch it!</div>
          <div class="htp-item"><b>Living Town Traffic:</b> Hit Georgetown cars with 3 snowballs or 1 boulder to send them skidding onto the curb — townsfolk obey signals and flee nearby splats</div>
          <div class="htp-item"><b>2P Couch Co-op:</b> Connect a controller and toggle <b>2P Co-op</b> for shared-screen Story co-op or Red vs Blue Versus</div>
          <div class="htp-item"><b>Touch (Phone &amp; iPad):</b> Left thumbstick runs · Tap <b>THROW</b> for heater/select or hold &amp; drag <b>THROW</b> to aim a lob · Tap <b>ROLL</b>, steer with stick, then tap <b>LAUNCH</b> · Hold <b>PACK</b>, <b>WALL</b>, or <b>JUMP</b></div>
        </div>

        <div class="hud-row" style="margin-top:14px; justify-content:flex-end">
          <button class="hud-btn active" id="htp-tutorial">Play Interactive Tutorial</button>
          <button class="hud-btn" id="htp-practice">Try Free Practice</button>
          <button class="hud-btn" id="htp-resume">Back to Menu (Esc)</button>
        </div>
      </div>
    `;
    parent.appendChild(this.root);

    this.root.addEventListener('click', (e) => {
      if (e.target === this.root) {
        this.setOpen(false);
      }
    });
    this.root.querySelector('#htp-close')?.addEventListener('click', () => this.setOpen(false));
    this.root.querySelector('#htp-resume')?.addEventListener('click', () => this.setOpen(false));
    this.root.querySelector('#htp-tutorial')?.addEventListener('click', () => {
      this.setOpen(false);
      this.cb.onTryTutorial?.();
    });
    this.root.querySelector('#htp-practice')?.addEventListener('click', () => {
      this.setOpen(false);
      this.cb.onTryPractice();
    });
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
}
