export interface TouchTopCallbacks {
  onReturnToMenu: () => void;
  onToggleMute: () => void;
  onOpenSettings: () => void;
  onToggleFullscreen: () => void;
  onFirstInteraction?: () => void;
}

export interface TouchSample {
  forward: number;
  right: number;
  hasAimDrag: boolean;
  aimForward: number;
  aimRight: number;
  throwHeld: boolean;
  rollHeld: boolean;
  jumpPressed: boolean;
  jumpHeld: boolean;
  packHeld: boolean;
  buildHeld: boolean;
  active: boolean;
  anyActivity: boolean;
}

export interface TouchContext {
  inMenu: boolean;
  hoveredMenu: boolean;
  rolling: boolean;
  packing: boolean;
  building: boolean;
  ammo: number;
  muted: boolean;
  fullscreen: boolean;
}

const DEADZONE = 0.12;
const AIM_DRAG_THRESHOLD = 18;

export function supportsFullscreen(): boolean {
  const docEl = document.documentElement as HTMLElement & {
    webkitRequestFullscreen?: () => Promise<void> | void;
  };
  return Boolean(docEl.requestFullscreen || docEl.webkitRequestFullscreen);
}

/**
 * Multi-touch virtual dual-thumb controls for cellphones and tablets.
 * Adapted from WizardPlatformer's touchControls with Pointer Events + pointer capture,
 * iPadOS hardware touch-release cleanup, and Snowbrawl throw/aim-drag/roll/pack/wall buttons.
 */
export class TouchControls {
  private readonly root: HTMLElement;
  private readonly stickZone: HTMLElement;
  private readonly stickKnob: HTMLElement;
  private readonly throwBtn: HTMLButtonElement;
  private readonly throwLabelEl: HTMLElement;
  private readonly aimDotEl: HTMLElement;
  private readonly rollBtn: HTMLButtonElement;
  private readonly jumpBtn: HTMLButtonElement;
  private readonly packBtn: HTMLButtonElement;
  private readonly wallBtn: HTMLButtonElement;
  private readonly menuBtn: HTMLButtonElement;
  private readonly muteBtn: HTMLButtonElement;
  private readonly settingsBtn: HTMLButtonElement;
  private readonly fullBtn: HTMLButtonElement | null;
  private readonly cb: TouchTopCallbacks;

  private active = false;
  private stickPointerId: number | null = null;
  private stickCenterX = 0;
  private stickCenterY = 0;
  private stickMaxRadius = 44;

  private throwPointerId: number | null = null;
  private throwCenterX = 0;
  private throwCenterY = 0;

  private forward = 0;
  private right = 0;
  private hasAimDrag = false;
  private aimForward = 0;
  private aimRight = 0;
  private throwHeld = false;
  private throwPulseQueued = false;
  private rollToggled = false;
  private launchClearAfterFrames = 0;
  private prevCtxRolling = false;
  private jumpQueued = false;
  private jumpHeld = false;
  private packHeld = false;
  private buildHeld = false;
  private activitySinceSample = false;

  private readonly unbindFns: Array<() => void> = [];

  constructor(parent: HTMLElement, cb: TouchTopCallbacks) {
    this.cb = cb;

    this.root = document.createElement('div');
    this.root.id = 'touch-controls';
    this.root.setAttribute('aria-label', 'Touch Controls');

    const hasFs = supportsFullscreen();
    this.root.innerHTML = `
      <div class="touch-top-actions">
        <button id="touch-btn-menu" class="touch-top-btn" type="button">Menu</button>
        <button id="touch-btn-mute" class="touch-top-btn" type="button" aria-label="Toggle Sound">Sound</button>
        <button id="touch-btn-settings" class="touch-top-btn" type="button" aria-label="Settings">Settings</button>
        ${hasFs ? '<button id="touch-btn-full" class="touch-top-btn" type="button">Full</button>' : ''}
      </div>
      <div id="touch-stick-zone" class="touch-stick-zone">
        <div class="touch-stick-ring"></div>
        <div id="touch-stick-knob" class="touch-stick-knob"></div>
      </div>
      <div id="touch-actions" class="touch-actions">
        <button id="touch-btn-wall" class="touch-btn touch-btn-wall" type="button">WALL</button>
        <button id="touch-btn-pack" class="touch-btn touch-btn-pack" type="button">PACK</button>
        <button id="touch-btn-jump" class="touch-btn touch-btn-jump" type="button">JUMP</button>
        <button id="touch-btn-roll" class="touch-btn touch-btn-roll" type="button">ROLL</button>
        <button id="touch-btn-throw" class="touch-btn touch-btn-throw" type="button">
          <span class="touch-throw-label">THROW</span>
          <span class="touch-aim-dot" aria-hidden="true"></span>
        </button>
      </div>
    `;
    parent.appendChild(this.root);

    this.stickZone = this.root.querySelector('#touch-stick-zone')!;
    this.stickKnob = this.root.querySelector('#touch-stick-knob')!;
    this.throwBtn = this.root.querySelector('#touch-btn-throw')!;
    this.throwLabelEl = this.throwBtn.querySelector('.touch-throw-label')!;
    this.aimDotEl = this.throwBtn.querySelector('.touch-aim-dot')!;
    this.rollBtn = this.root.querySelector('#touch-btn-roll')!;
    this.jumpBtn = this.root.querySelector('#touch-btn-jump')!;
    this.packBtn = this.root.querySelector('#touch-btn-pack')!;
    this.wallBtn = this.root.querySelector('#touch-btn-wall')!;
    this.menuBtn = this.root.querySelector('#touch-btn-menu')!;
    this.muteBtn = this.root.querySelector('#touch-btn-mute')!;
    this.settingsBtn = this.root.querySelector('#touch-btn-settings')!;
    this.fullBtn = this.root.querySelector('#touch-btn-full');

    const forceTouch =
      typeof window !== 'undefined' && new URLSearchParams(window.location.search).get('touch') === '1';
    const isTouchDevice =
      forceTouch ||
      (typeof window.matchMedia === 'function' && window.matchMedia('(pointer: coarse)').matches) ||
      navigator.maxTouchPoints > 0;
    if (isTouchDevice) {
      this.activate();
    }

    this.bindEvents();
  }

  isActive(): boolean {
    return this.active;
  }

  activate(): void {
    if (this.active) return;
    this.active = true;
    document.body.classList.add('touch-active');
  }

  clearInput(): void {
    this.resetStick();
    this.resetThrow();
    this.rollToggled = false;
    this.launchClearAfterFrames = 0;
    this.rollBtn.classList.remove('active', 'pressed');
    this.jumpHeld = false;
    this.jumpQueued = false;
    this.packHeld = false;
    this.buildHeld = false;
    this.throwPulseQueued = false;
    this.jumpBtn.classList.remove('pressed');
    this.packBtn.classList.remove('pressed');
    this.wallBtn.classList.remove('pressed');
  }

  private updateStickFromPointer(clientX: number, clientY: number): void {
    const dx = clientX - this.stickCenterX;
    const dy = clientY - this.stickCenterY;
    const dist = Math.hypot(dx, dy);
    const clampedDist = Math.min(dist, this.stickMaxRadius);
    const angle = Math.atan2(dy, dx);

    const knobX = Math.cos(angle) * clampedDist;
    const knobY = Math.sin(angle) * clampedDist;
    this.stickKnob.style.transform = `translate(${knobX.toFixed(1)}px, ${knobY.toFixed(1)}px)`;

    const norm = clampedDist / this.stickMaxRadius;
    if (norm <= DEADZONE) {
      this.right = 0;
      this.forward = 0;
    } else {
      const scaled = (norm - DEADZONE) / (1 - DEADZONE);
      this.right = Math.cos(angle) * scaled;
      this.forward = -Math.sin(angle) * scaled;
      this.activitySinceSample = true;
    }
  }

  private resetStick(): void {
    this.stickPointerId = null;
    this.right = 0;
    this.forward = 0;
    this.stickKnob.style.transform = 'translate(0px, 0px)';
    this.stickZone.classList.remove('pressed');
  }

  private updateThrowFromPointer(clientX: number, clientY: number): void {
    const dx = clientX - this.throwCenterX;
    const dy = clientY - this.throwCenterY;
    const dist = Math.hypot(dx, dy);
    const maxOffset = 26;
    const clamped = Math.min(dist, maxOffset);
    if (dist > AIM_DRAG_THRESHOLD) {
      this.hasAimDrag = true;
      this.aimRight = dx / dist;
      this.aimForward = -dy / dist;
      const dotX = (dx / dist) * clamped;
      const dotY = (dy / dist) * clamped;
      this.aimDotEl.style.opacity = '1';
      this.aimDotEl.style.transform = `translate(calc(-50% + ${dotX.toFixed(1)}px), calc(-50% + ${dotY.toFixed(1)}px))`;
    } else {
      this.hasAimDrag = false;
      this.aimRight = 0;
      this.aimForward = 0;
      this.aimDotEl.style.opacity = '0';
      this.aimDotEl.style.transform = 'translate(-50%, -50%)';
    }
  }

  private resetThrow(): void {
    this.throwPointerId = null;
    this.throwHeld = false;
    this.hasAimDrag = false;
    this.aimRight = 0;
    this.aimForward = 0;
    this.throwBtn.classList.remove('pressed');
    this.aimDotEl.style.opacity = '0';
    this.aimDotEl.style.transform = 'translate(-50%, -50%)';
  }

  private releaseAllActionVisuals(): void {
    this.resetThrow();
    this.jumpHeld = false;
    this.packHeld = false;
    this.buildHeld = false;
    this.jumpBtn.classList.remove('pressed');
    this.packBtn.classList.remove('pressed');
    this.wallBtn.classList.remove('pressed');
    this.rollBtn.classList.remove('pressed');
  }

  private bindEvents(): void {
    const preventNativeTouchEnd = (e: TouchEvent): void => {
      e.preventDefault();
    };
    const preventMultiTouchStart = (e: TouchEvent): void => {
      if (e.touches && e.touches.length >= 2) {
        e.preventDefault();
      }
    };

    const onStickDown = (e: PointerEvent): void => {
      e.preventDefault();
      e.stopPropagation();
      this.activate();
      this.cb.onFirstInteraction?.();

      if (this.stickPointerId !== null && this.stickPointerId !== e.pointerId) {
        this.resetStick();
      }
      this.stickPointerId = e.pointerId;
      const rect = this.stickZone.getBoundingClientRect();
      this.stickCenterX = rect.left + rect.width * 0.5;
      this.stickCenterY = rect.top + rect.height * 0.5;
      this.stickMaxRadius = Math.max(32, rect.width * 0.36);

      if (this.stickZone.setPointerCapture) {
        try {
          this.stickZone.setPointerCapture(e.pointerId);
        } catch {
          // Ignore unsupported capture
        }
      }
      this.stickZone.classList.add('pressed');
      this.activitySinceSample = true;
      this.updateStickFromPointer(e.clientX, e.clientY);
    };

    const onStickMove = (e: PointerEvent): void => {
      if (e.pointerId !== this.stickPointerId) return;
      e.preventDefault();
      e.stopPropagation();
      this.updateStickFromPointer(e.clientX, e.clientY);
    };

    const onStickUp = (e: PointerEvent): void => {
      if (e.pointerId !== this.stickPointerId) return;
      e.preventDefault();
      e.stopPropagation();
      this.resetStick();
    };

    const onStickLostCapture = (e: PointerEvent): void => {
      if (this.stickPointerId !== null && (e.pointerId === undefined || e.pointerId === this.stickPointerId)) {
        this.resetStick();
      }
    };

    // Primary THROW / LAUNCH / SELECT button with twin-stick aim drag
    const onThrowDown = (e: PointerEvent): void => {
      e.preventDefault();
      e.stopPropagation();
      this.activate();
      this.cb.onFirstInteraction?.();

      if (this.throwPointerId !== null && this.throwPointerId !== e.pointerId) {
        this.resetThrow();
      }
      this.throwPointerId = e.pointerId;
      // Anchor aim-drag at the touchdown point so off-center taps throw along current facing
      this.throwCenterX = e.clientX;
      this.throwCenterY = e.clientY;
      this.hasAimDrag = false;
      this.aimRight = 0;
      this.aimForward = 0;
      this.aimDotEl.style.opacity = '0';
      this.aimDotEl.style.transform = 'translate(-50%, -50%)';
      if (this.throwBtn.setPointerCapture) {
        try {
          this.throwBtn.setPointerCapture(e.pointerId);
        } catch {
          // Ignore unsupported capture
        }
      }
      this.throwBtn.classList.add('pressed');
      this.throwHeld = true;
      this.throwPulseQueued = true;
      this.activitySinceSample = true;
      if (this.rollToggled) {
        // Keep rollHeld=true for 3 samples so FighterSim sees throwHeld & rollHeld together to LAUNCH
        this.launchClearAfterFrames = 3;
      }
    };

    const onThrowMove = (e: PointerEvent): void => {
      if (e.pointerId !== this.throwPointerId) return;
      e.preventDefault();
      e.stopPropagation();
      this.updateThrowFromPointer(e.clientX, e.clientY);
    };

    const onThrowUp = (e: PointerEvent): void => {
      if (e.pointerId !== this.throwPointerId) return;
      e.preventDefault();
      e.stopPropagation();
      this.resetThrow();
    };

    const onThrowLostCapture = (e: PointerEvent): void => {
      if (this.throwPointerId !== null && (e.pointerId === undefined || e.pointerId === this.throwPointerId)) {
        this.resetThrow();
      }
    };

    const bindHoldBtn = (btn: HTMLButtonElement, onPress: () => void, onRelease: () => void): (() => void) => {
      let activeId: number | null = null;
      const down = (e: PointerEvent): void => {
        e.preventDefault();
        e.stopPropagation();
        this.activate();
        this.cb.onFirstInteraction?.();
        activeId = e.pointerId;
        if (btn.setPointerCapture) {
          try {
            btn.setPointerCapture(e.pointerId);
          } catch {
            // Ignore
          }
        }
        btn.classList.add('pressed');
        this.activitySinceSample = true;
        onPress();
      };
      const up = (e: PointerEvent): void => {
        if (activeId !== null && e.pointerId !== activeId) return;
        e.preventDefault();
        e.stopPropagation();
        activeId = null;
        btn.classList.remove('pressed');
        onRelease();
      };
      btn.addEventListener('pointerdown', down);
      btn.addEventListener('pointerup', up);
      btn.addEventListener('pointercancel', up);
      btn.addEventListener('lostpointercapture', up);
      btn.addEventListener('touchstart', preventMultiTouchStart, { passive: false });
      btn.addEventListener('touchend', preventNativeTouchEnd, { passive: false });
      return () => {
        btn.removeEventListener('pointerdown', down);
        btn.removeEventListener('pointerup', up);
        btn.removeEventListener('pointercancel', up);
        btn.removeEventListener('lostpointercapture', up);
        btn.removeEventListener('touchstart', preventMultiTouchStart);
        btn.removeEventListener('touchend', preventNativeTouchEnd);
      };
    };

    const onRollDown = (e: PointerEvent): void => {
      e.preventDefault();
      e.stopPropagation();
      this.activate();
      this.cb.onFirstInteraction?.();
      this.rollToggled = !this.rollToggled;
      this.launchClearAfterFrames = 0;
      this.rollBtn.classList.toggle('active', this.rollToggled);
      this.rollBtn.classList.add('pressed');
      this.activitySinceSample = true;
    };
    const onRollUp = (e: PointerEvent): void => {
      e.preventDefault();
      e.stopPropagation();
      this.rollBtn.classList.remove('pressed');
    };

    // Hardware ground-truth touch cleanup for iPadOS / iOS Safari
    const onWindowTouchEnd = (e: TouchEvent): void => {
      if (e.touches && e.touches.length === 0) {
        if (this.stickPointerId !== null || this.forward !== 0 || this.right !== 0) {
          this.resetStick();
        }
        this.releaseAllActionVisuals();
      }
    };

    const onWindowBlur = (): void => this.clearInput();
    const onVisibilityChange = (): void => {
      if (document.hidden) this.clearInput();
    };

    this.stickZone.addEventListener('pointerdown', onStickDown);
    this.stickZone.addEventListener('lostpointercapture', onStickLostCapture);
    this.stickZone.addEventListener('touchstart', preventMultiTouchStart, { passive: false });
    this.stickZone.addEventListener('touchmove', preventNativeTouchEnd, { passive: false });
    this.stickZone.addEventListener('touchend', preventNativeTouchEnd, { passive: false });

    this.throwBtn.addEventListener('pointerdown', onThrowDown);
    this.throwBtn.addEventListener('lostpointercapture', onThrowLostCapture);
    this.throwBtn.addEventListener('touchstart', preventMultiTouchStart, { passive: false });
    this.throwBtn.addEventListener('touchmove', preventNativeTouchEnd, { passive: false });
    this.throwBtn.addEventListener('touchend', preventNativeTouchEnd, { passive: false });

    this.rollBtn.addEventListener('pointerdown', onRollDown);
    this.rollBtn.addEventListener('pointerup', onRollUp);
    this.rollBtn.addEventListener('pointercancel', onRollUp);
    this.rollBtn.addEventListener('touchstart', preventMultiTouchStart, { passive: false });
    this.rollBtn.addEventListener('touchend', preventNativeTouchEnd, { passive: false });

    const onPointerMoveWin = (e: PointerEvent): void => {
      onStickMove(e);
      onThrowMove(e);
    };
    const onPointerUpWin = (e: PointerEvent): void => {
      onStickUp(e);
      onThrowUp(e);
    };

    window.addEventListener('pointermove', onPointerMoveWin);
    window.addEventListener('pointerup', onPointerUpWin);
    window.addEventListener('pointercancel', onPointerUpWin);
    window.addEventListener('touchend', onWindowTouchEnd, { passive: true });
    window.addEventListener('touchcancel', onWindowTouchEnd, { passive: true });
    window.addEventListener('blur', onWindowBlur);
    document.addEventListener('visibilitychange', onVisibilityChange);

    const unbindJump = bindHoldBtn(
      this.jumpBtn,
      () => {
        this.jumpQueued = true;
        this.jumpHeld = true;
      },
      () => {
        this.jumpHeld = false;
      }
    );
    const unbindPack = bindHoldBtn(
      this.packBtn,
      () => {
        this.packHeld = true;
      },
      () => {
        this.packHeld = false;
      }
    );
    const unbindWall = bindHoldBtn(
      this.wallBtn,
      () => {
        this.buildHeld = true;
      },
      () => {
        this.buildHeld = false;
      }
    );

    const bindTopBtn = (btn: HTMLButtonElement | null, handler: () => void): void => {
      if (!btn) return;
      const stop = (e: Event): void => e.stopPropagation();
      const click = (e: Event): void => {
        e.preventDefault();
        e.stopPropagation();
        this.cb.onFirstInteraction?.();
        handler();
      };
      btn.addEventListener('pointerdown', stop);
      btn.addEventListener('mousedown', stop);
      btn.addEventListener('click', click);
      this.unbindFns.push(() => {
        btn.removeEventListener('pointerdown', stop);
        btn.removeEventListener('mousedown', stop);
        btn.removeEventListener('click', click);
      });
    };

    bindTopBtn(this.menuBtn, () => this.cb.onReturnToMenu());
    bindTopBtn(this.muteBtn, () => this.cb.onToggleMute());
    bindTopBtn(this.settingsBtn, () => this.cb.onOpenSettings());
    bindTopBtn(this.fullBtn, () => this.cb.onToggleFullscreen());

    this.unbindFns.push(() => {
      this.stickZone.removeEventListener('pointerdown', onStickDown);
      this.stickZone.removeEventListener('lostpointercapture', onStickLostCapture);
      this.stickZone.removeEventListener('touchstart', preventMultiTouchStart);
      this.stickZone.removeEventListener('touchmove', preventNativeTouchEnd);
      this.stickZone.removeEventListener('touchend', preventNativeTouchEnd);

      this.throwBtn.removeEventListener('pointerdown', onThrowDown);
      this.throwBtn.removeEventListener('lostpointercapture', onThrowLostCapture);
      this.throwBtn.removeEventListener('touchstart', preventMultiTouchStart);
      this.throwBtn.removeEventListener('touchmove', preventNativeTouchEnd);
      this.throwBtn.removeEventListener('touchend', preventNativeTouchEnd);

      this.rollBtn.removeEventListener('pointerdown', onRollDown);
      this.rollBtn.removeEventListener('pointerup', onRollUp);
      this.rollBtn.removeEventListener('pointercancel', onRollUp);
      this.rollBtn.removeEventListener('touchstart', preventMultiTouchStart);
      this.rollBtn.removeEventListener('touchend', preventNativeTouchEnd);

      window.removeEventListener('pointermove', onPointerMoveWin);
      window.removeEventListener('pointerup', onPointerUpWin);
      window.removeEventListener('pointercancel', onPointerUpWin);
      window.removeEventListener('touchend', onWindowTouchEnd);
      window.removeEventListener('touchcancel', onWindowTouchEnd);
      window.removeEventListener('blur', onWindowBlur);
      document.removeEventListener('visibilitychange', onVisibilityChange);
      unbindJump();
      unbindPack();
      unbindWall();
    });
  }

  sample(): TouchSample {
    const anyActivity =
      this.activitySinceSample ||
      Math.hypot(this.forward, this.right) > 0 ||
      this.throwHeld ||
      this.throwPulseQueued ||
      this.rollToggled ||
      this.jumpQueued ||
      this.jumpHeld ||
      this.packHeld ||
      this.buildHeld;

    const out: TouchSample = {
      forward: this.forward,
      right: this.right,
      hasAimDrag: this.hasAimDrag,
      aimForward: this.aimForward,
      aimRight: this.aimRight,
      throwHeld: this.throwHeld || this.throwPulseQueued,
      rollHeld: this.rollToggled,
      jumpPressed: this.jumpQueued,
      jumpHeld: this.jumpHeld,
      packHeld: this.packHeld,
      buildHeld: this.buildHeld,
      active: this.active,
      anyActivity,
    };
    this.jumpQueued = false;
    this.throwPulseQueued = false;
    this.activitySinceSample = false;
    if (this.launchClearAfterFrames > 0) {
      this.launchClearAfterFrames--;
      if (this.launchClearAfterFrames === 0) {
        this.rollToggled = false;
        this.rollBtn.classList.remove('active');
      }
    }
    return out;
  }

  setContext(ctx: TouchContext): void {
    // Sync toggle off if rolling ended externally (e.g., boulder hit wall/car or stun)
    if (this.prevCtxRolling && !ctx.rolling && this.rollToggled) {
      this.rollToggled = false;
      this.launchClearAfterFrames = 0;
      this.rollBtn.classList.remove('active');
    }
    this.prevCtxRolling = ctx.rolling;

    this.menuBtn.style.display = ctx.inMenu ? 'none' : 'inline-flex';
    this.muteBtn.textContent = ctx.muted ? 'Muted' : 'Sound';
    this.muteBtn.classList.toggle('is-muted', ctx.muted);
    if (this.fullBtn) {
      this.fullBtn.textContent = ctx.fullscreen ? 'Exit' : 'Full';
    }

    this.throwLabelEl.textContent = ctx.rolling ? 'LAUNCH' : ctx.inMenu && ctx.hoveredMenu ? 'SELECT' : 'THROW';
    this.throwBtn.classList.toggle('highlight', ctx.rolling || (ctx.inMenu && ctx.hoveredMenu));

    this.rollBtn.textContent = ctx.rolling ? 'DROP' : 'ROLL';
    this.rollBtn.classList.toggle('active', this.rollToggled || ctx.rolling);

    this.packBtn.classList.toggle('highlight', !ctx.inMenu && (ctx.packing || ctx.ammo <= 0));
    this.wallBtn.classList.toggle('highlight', ctx.building);
  }

  dispose(): void {
    for (const fn of this.unbindFns) fn();
    this.unbindFns.length = 0;
    this.root.remove();
  }
}
