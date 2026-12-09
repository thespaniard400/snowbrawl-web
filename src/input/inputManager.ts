import * as THREE from 'three';
import { createIdleInput, FighterInput, FighterSim } from '../sim/fighter';
import { MayaCameraController } from '../render/mayaCamera';
import { TouchContext, TouchControls, TouchSample, TouchTopCallbacks } from './touchControls';

export type ActiveInputMode = 'kbm' | 'gamepad' | 'touch';

function applyDeadZone(x: number, y: number, dz: number): [number, number] {
  const mag = Math.hypot(x, y);
  if (mag < dz) return [0, 0];
  const scaled = (mag - dz) / (1 - dz);
  return [(x / mag) * scaled, (y / mag) * scaled];
}

function isTypingTarget(el: EventTarget | null): boolean {
  if (!(el instanceof Element)) return false;
  const tag = el.tagName;
  return tag === 'INPUT' || tag === 'TEXTAREA' || (el instanceof HTMLElement && el.isContentEditable);
}

function isInteractiveUiTarget(el: EventTarget | null): boolean {
  if (!(el instanceof Element) || typeof el.closest !== 'function') return false;
  return Boolean(
    el.closest('input, textarea, button, a, select, .settings-card, .lp-panel, .hud-panel, #menu-bar, #lobby-bar')
  );
}

function isScrollableUiTarget(el: EventTarget | null): boolean {
  if (!(el instanceof Element) || typeof el.closest !== 'function') return false;
  return Boolean(el.closest('.settings-card, .lp-panel, input, textarea, select'));
}

function isInTouchControlZone(clientX: number, clientY: number): boolean {
  return clientY > window.innerHeight - 210 && (clientX < 180 || clientX > window.innerWidth - 240);
}

/**
 * Unifies Keyboard + Mouse, HTML5 Gamepad (twin-stick), and Multi-Touch virtual controls
 * for 1P and 2P Couch Co-op, plus macOS/iOS/iPadOS Safari gesture & zoom blocking.
 */
export class InputManager {
  private readonly camera: THREE.PerspectiveCamera;
  private readonly domElement: HTMLElement;
  private readonly mayaCam: MayaCameraController;
  private readonly touchControls: TouchControls;

  enabled = true;
  coopMode = false;

  private readonly keys = new Set<string>();
  private mouseClientX = 0;
  private mouseClientY = 0;
  private hasMousePos = false;
  private lmbDown = false;
  private rmbDown = false;

  private touchAimClientX = 0;
  private touchAimClientY = 0;
  private lastCanvasTouchAimAt = -10;
  private lastTouchEventAt = -10;
  private lastTouchEndAt = 0;

  private inputMode: ActiveInputMode = 'kbm';
  private p1GamepadMode = false;
  private p1LastAimStickTime = -10;
  private p2LastAimStickTime = -10;

  private readonly raycaster = new THREE.Raycaster();
  private readonly ndc = new THREE.Vector2();
  private readonly aimPlane = new THREE.Plane(new THREE.Vector3(0, 1, 0), 0);
  private readonly aimHit = new THREE.Vector3();
  private readonly camFwd = new THREE.Vector3();
  private readonly camRight = new THREE.Vector3();
  private readonly up = new THREE.Vector3(0, 1, 0);

  onFirstInteraction?: () => void;

  constructor(
    camera: THREE.PerspectiveCamera,
    domElement: HTMLElement,
    mayaCam: MayaCameraController,
    hudRoot: HTMLElement,
    touchCb: TouchTopCallbacks
  ) {
    this.camera = camera;
    this.domElement = domElement;
    this.mayaCam = mayaCam;
    this.touchControls = new TouchControls(hudRoot, {
      ...touchCb,
      onFirstInteraction: () => {
        touchCb.onFirstInteraction?.();
        this.onFirstInteraction?.();
      },
    });
    if (this.touchControls.isActive()) {
      this.inputMode = 'touch';
    }
    this.bindEvents();
  }

  getInputMode(): ActiveInputMode {
    return this.inputMode;
  }

  isTouchActive(): boolean {
    return this.touchControls.isActive();
  }

  setTouchContext(ctx: TouchContext): void {
    this.touchControls.setContext(ctx);
  }

  clearTransientInputs(): void {
    this.keys.clear();
    this.lmbDown = false;
    this.rmbDown = false;
    this.touchControls.clearInput();
  }

  getConnectedGamepadCount(): number {
    if (typeof navigator === 'undefined' || !navigator.getGamepads) return 0;
    const pads = navigator.getGamepads();
    let count = 0;
    for (let i = 0; i < pads.length; i++) {
      if (pads[i] && pads[i]!.connected) count++;
    }
    return count;
  }

  isGamepadActiveForP1(): boolean {
    return this.inputMode === 'gamepad' || this.p1GamepadMode;
  }

  private getConnectedPads(): Gamepad[] {
    if (typeof navigator === 'undefined' || !navigator.getGamepads) return [];
    const pads = navigator.getGamepads();
    const out: Gamepad[] = [];
    for (let i = 0; i < pads.length; i++) {
      const p = pads[i];
      if (p && p.connected) out.push(p);
    }
    return out;
  }

  private bindEvents(): void {
    const notifyInteract = (): void => {
      this.onFirstInteraction?.();
    };

    window.addEventListener('keydown', (e) => {
      if (isTypingTarget(e.target)) return;
      if ((e.metaKey || e.ctrlKey) && (e.key === '+' || e.key === '=' || e.key === '-')) {
        e.preventDefault();
        return;
      }
      if (e.code === 'Space' || e.code.startsWith('Arrow') || e.code === 'PageUp' || e.code === 'PageDown') {
        e.preventDefault();
      }
      this.keys.add(e.code);
      if (e.key !== 'Alt' && e.key !== 'Control' && e.key !== 'Meta') {
        this.inputMode = 'kbm';
        this.p1GamepadMode = false;
      }
      notifyInteract();
    });

    window.addEventListener('keyup', (e) => {
      this.keys.delete(e.code);
    });

    window.addEventListener('blur', () => {
      this.clearTransientInputs();
    });

    this.domElement.addEventListener('pointermove', (e) => {
      if (e.pointerType === 'touch') {
        this.touchControls.activate();
        this.inputMode = 'touch';
        this.p1GamepadMode = false;
        const nowSec = performance.now() * 0.001;
        this.lastTouchEventAt = nowSec;
        if (this.enabled && !isInTouchControlZone(e.clientX, e.clientY)) {
          this.touchAimClientX = e.clientX;
          this.touchAimClientY = e.clientY;
          this.lastCanvasTouchAimAt = nowSec;
        }
        return;
      }

      this.mouseClientX = e.clientX;
      this.mouseClientY = e.clientY;
      this.hasMousePos = true;
      if (Math.abs(e.movementX) + Math.abs(e.movementY) > 1) {
        this.inputMode = 'kbm';
        this.p1GamepadMode = false;
      }
      if (e.pointerType === 'mouse' && (this.lmbDown || this.rmbDown) && !this.mayaCam.isNavigating() && !e.altKey) {
        this.lmbDown = (e.buttons & 1) !== 0;
        this.rmbDown = (e.buttons & 2) !== 0;
      }
    });

    this.domElement.addEventListener('pointerdown', (e) => {
      if (e.pointerType === 'touch') {
        notifyInteract();
        this.touchControls.activate();
        this.inputMode = 'touch';
        this.p1GamepadMode = false;
        const nowSec = performance.now() * 0.001;
        this.lastTouchEventAt = nowSec;
        if (this.enabled && e.target === this.domElement && !isInTouchControlZone(e.clientX, e.clientY)) {
          this.touchAimClientX = e.clientX;
          this.touchAimClientY = e.clientY;
          this.lastCanvasTouchAimAt = nowSec;
        }
      }
    });

    this.domElement.addEventListener('mousedown', (e) => {
      // Suppress synthetic iOS Safari compatibility mousedown emitted right after touch
      if (performance.now() * 0.001 - this.lastTouchEventAt < 0.7) return;
      notifyInteract();
      if (e.button === 2) e.preventDefault();
      if (!this.enabled || e.target !== this.domElement) return;
      if (this.mayaCam.isNavigating() || e.altKey || e.button === 1) return;
      this.mouseClientX = e.clientX;
      this.mouseClientY = e.clientY;
      this.hasMousePos = true;
      this.inputMode = 'kbm';
      this.p1GamepadMode = false;
      if (e.button === 0) this.lmbDown = true;
      if (e.button === 2) this.rmbDown = true;
    });

    window.addEventListener('mousedown', (e) => {
      if (performance.now() * 0.001 - this.lastTouchEventAt < 0.7) return;
      notifyInteract();
      if (e.button === 0 && this.rmbDown && this.enabled && !this.mayaCam.isNavigating() && !e.altKey) {
        this.mouseClientX = e.clientX;
        this.mouseClientY = e.clientY;
        this.hasMousePos = true;
        this.inputMode = 'kbm';
        this.p1GamepadMode = false;
        this.lmbDown = true;
      }
    });

    window.addEventListener('mouseup', (e) => {
      if (e.button === 0) this.lmbDown = false;
      if (e.button === 2) this.rmbDown = false;
    });

    // Global Safari / macOS trackpad / iPadOS pinch-zoom & double-tap zoom locks (ported from WizardPlatformer)
    window.addEventListener(
      'wheel',
      (e) => {
        if (e.ctrlKey || !isScrollableUiTarget(e.target)) {
          e.preventDefault();
        }
      },
      { passive: false }
    );

    const preventGesture = (e: Event): void => e.preventDefault();
    window.addEventListener('gesturestart', preventGesture, { passive: false });
    window.addEventListener('gesturechange', preventGesture, { passive: false });
    window.addEventListener('gestureend', preventGesture, { passive: false });

    document.addEventListener(
      'touchstart',
      (e) => {
        this.lastTouchEventAt = performance.now() * 0.001;
        if (e.touches && e.touches.length >= 2) {
          e.preventDefault();
        }
      },
      { passive: false }
    );

    document.addEventListener(
      'touchmove',
      (e) => {
        if (isScrollableUiTarget(e.target) || isTypingTarget(e.target)) return;
        e.preventDefault();
      },
      { passive: false }
    );

    document.addEventListener(
      'touchend',
      (e) => {
        const now = performance.now();
        this.lastTouchEventAt = now * 0.001;
        const isRapidTap = now - this.lastTouchEndAt < 380;
        this.lastTouchEndAt = now;
        if (!isTypingTarget(e.target) && (isRapidTap || !isInteractiveUiTarget(e.target))) {
          e.preventDefault();
        }
      },
      { passive: false }
    );

    document.addEventListener(
      'dblclick',
      (e) => {
        if (!isTypingTarget(e.target)) {
          e.preventDefault();
        }
      },
      { passive: false }
    );

    document.addEventListener('contextmenu', (e) => {
      if (!isTypingTarget(e.target)) {
        e.preventDefault();
      }
    });
  }

  private updateCameraBasis(): void {
    this.camera.getWorldDirection(this.camFwd);
    this.camFwd.y = 0;
    if (this.camFwd.lengthSq() < 1e-6) {
      this.camFwd.set(0, 0, 1);
    } else {
      this.camFwd.normalize();
    }
    // Screen right = camFwd x up
    this.camRight.crossVectors(this.camFwd, this.up).normalize();
  }

  private raycastClientToAimYaw(clientX: number, clientY: number, fighter: FighterSim): number | null {
    const rect = this.domElement.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return null;
    this.ndc.x = ((clientX - rect.left) / rect.width) * 2 - 1;
    this.ndc.y = -((clientY - rect.top) / rect.height) * 2 + 1;
    this.raycaster.setFromCamera(this.ndc, this.camera);
    this.aimPlane.constant = -fighter.y;
    if (this.raycaster.ray.intersectPlane(this.aimPlane, this.aimHit)) {
      const dx = this.aimHit.x - fighter.x;
      const dz = this.aimHit.z - fighter.z;
      if (dx * dx + dz * dz > 0.09) {
        return Math.atan2(dx, dz);
      }
    }
    return null;
  }

  private sampleKeyboardMouse(fighter: FighterSim): FighterInput {
    const out = createIdleInput(fighter.aimYaw);
    let forward = 0;
    let right = 0;
    if (this.keys.has('KeyW') || this.keys.has('ArrowUp')) forward += 1;
    if (this.keys.has('KeyS') || this.keys.has('ArrowDown')) forward -= 1;
    if (this.keys.has('KeyD') || this.keys.has('ArrowRight')) right += 1;
    if (this.keys.has('KeyA') || this.keys.has('ArrowLeft')) right -= 1;

    out.moveX = this.camFwd.x * forward + this.camRight.x * right;
    out.moveZ = this.camFwd.z * forward + this.camRight.z * right;
    out.turnInput = right;
    out.jumpPressed = this.keys.has('Space');
    out.throwHeld = this.lmbDown;
    out.rollHeld = this.rmbDown;
    out.packHeld = this.keys.has('KeyQ');
    out.buildHeld = this.keys.has('KeyE');

    if (this.hasMousePos) {
      const yaw = this.raycastClientToAimYaw(this.mouseClientX, this.mouseClientY, fighter);
      if (yaw !== null) {
        out.aimYaw = yaw;
        out.hasAim = true;
      }
    }

    return out;
  }

  private sampleTouch(fighter: FighterSim, touch: TouchSample, nowSec: number): FighterInput {
    const out = createIdleInput(fighter.aimYaw);
    out.moveX = this.camFwd.x * touch.forward + this.camRight.x * touch.right;
    out.moveZ = this.camFwd.z * touch.forward + this.camRight.z * touch.right;
    out.turnInput = touch.right;
    out.jumpPressed = touch.jumpPressed || touch.jumpHeld;
    out.throwHeld = touch.throwHeld;
    out.rollHeld = touch.rollHeld;
    out.packHeld = touch.packHeld;
    out.buildHeld = touch.buildHeld;

    if (touch.hasAimDrag) {
      const ax = this.camFwd.x * touch.aimForward + this.camRight.x * touch.aimRight;
      const az = this.camFwd.z * touch.aimForward + this.camRight.z * touch.aimRight;
      if (ax * ax + az * az > 1e-4) {
        out.aimYaw = Math.atan2(ax, az);
        out.hasAim = true;
      }
      this.lastCanvasTouchAimAt = -10;
    } else if (Math.hypot(touch.forward, touch.right) > 0.2) {
      out.aimYaw = Math.atan2(out.moveX, out.moveZ);
      out.hasAim = true;
      this.lastCanvasTouchAimAt = -10;
    } else if (nowSec - this.lastCanvasTouchAimAt < 0.45) {
      const yaw = this.raycastClientToAimYaw(this.touchAimClientX, this.touchAimClientY, fighter);
      if (yaw !== null) {
        out.aimYaw = yaw;
        out.hasAim = true;
      }
    }

    return out;
  }

  private sampleGamepad(pad: Gamepad, fighter: FighterSim, nowSec: number, isP1: boolean): { input: FighterInput; anyActive: boolean } {
    const out = createIdleInput(fighter.aimYaw);
    const [lsX, lsNegY] = applyDeadZone(pad.axes[0] ?? 0, -(pad.axes[1] ?? 0), 0.2);
    const [rsX, rsNegY] = applyDeadZone(pad.axes[2] ?? 0, -(pad.axes[3] ?? 0), 0.3);

    out.moveX = this.camFwd.x * lsNegY + this.camRight.x * lsX;
    out.moveZ = this.camFwd.z * lsNegY + this.camRight.z * lsX;
    out.turnInput = lsX;

    const btn = (idx: number): boolean => Boolean(pad.buttons[idx]?.pressed || (pad.buttons[idx]?.value ?? 0) > 0.35);
    out.jumpPressed = btn(0); // A / Cross
    out.packHeld = btn(4) || btn(2); // LB or X
    out.buildHeld = btn(5); // RB
    out.rollHeld = (pad.buttons[6]?.value ?? 0) > 0.35 || btn(6); // LT
    out.throwHeld = (pad.buttons[7]?.value ?? 0) > 0.35 || btn(7); // RT

    const rsMag = Math.hypot(rsX, rsNegY);
    const lsMag = Math.hypot(lsX, lsNegY);

    if (rsMag > 0.05) {
      if (isP1) this.p1LastAimStickTime = nowSec;
      else this.p2LastAimStickTime = nowSec;
      const ax = this.camFwd.x * rsNegY + this.camRight.x * rsX;
      const az = this.camFwd.z * rsNegY + this.camRight.z * rsX;
      if (ax * ax + az * az > 1e-4) {
        out.aimYaw = Math.atan2(ax, az);
        out.hasAim = true;
      }
    } else {
      const lastStick = isP1 ? this.p1LastAimStickTime : this.p2LastAimStickTime;
      if (nowSec - lastStick > 0.25 && lsMag > 0.35) {
        const ax = this.camFwd.x * lsNegY + this.camRight.x * lsX;
        const az = this.camFwd.z * lsNegY + this.camRight.z * lsX;
        out.aimYaw = Math.atan2(ax, az);
        out.hasAim = true;
      }
    }

    const anyActive =
      lsMag > 0.05 ||
      rsMag > 0.05 ||
      out.jumpPressed ||
      out.packHeld ||
      out.buildHeld ||
      out.rollHeld ||
      out.throwHeld;

    if (anyActive) this.onFirstInteraction?.();

    return { input: out, anyActive };
  }

  sample(fighters: readonly FighterSim[], localFighterId = 'p1'): Record<string, FighterInput> {
    const result: Record<string, FighterInput> = {};
    for (const f of fighters) {
      result[f.id] = createIdleInput(f.aimYaw);
    }

    const touch = this.touchControls.sample();
    if (touch.anyActivity) {
      this.inputMode = 'touch';
      this.p1GamepadMode = false;
    }

    if (!this.enabled) return result;

    this.updateCameraBasis();
    const pads = this.getConnectedPads();
    const nowSec = performance.now() * 0.001;
    const p1 = fighters.find((f) => f.id === localFighterId) ?? fighters.find((f) => f.id === 'p1');
    const p2 = fighters.find((f) => f.id === 'p2');

    if (p1) {
      const kbm = this.sampleKeyboardMouse(p1);
      const g0 = pads.length >= 1 ? this.sampleGamepad(pads[0], p1, nowSec, true) : null;
      if (g0?.anyActive) {
        this.inputMode = 'gamepad';
        this.p1GamepadMode = true;
      }

      if (this.inputMode === 'touch') {
        result[p1.id] = this.sampleTouch(p1, touch, nowSec);
      } else if (this.inputMode === 'gamepad' && g0) {
        result[p1.id] = g0.input;
      } else {
        result[p1.id] = kbm;
      }
      if (p1.id !== 'p1') {
        result['p1'] = result[p1.id];
      }
    }

    if (this.coopMode && p2) {
      if (pads.length >= 2) {
        result[p2.id] = this.sampleGamepad(pads[1], p2, nowSec, false).input;
      } else if (pads.length === 1) {
        result[p2.id] = this.sampleGamepad(pads[0], p2, nowSec, false).input;
      }
    }

    return result;
  }
}
