import * as THREE from 'three';
import { createIdleInput, FighterInput, FighterSim } from '../sim/fighter';
import { MayaCameraController } from '../render/mayaCamera';

function applyDeadZone(x: number, y: number, dz: number): [number, number] {
  const mag = Math.hypot(x, y);
  if (mag < dz) return [0, 0];
  const scaled = (mag - dz) / (1 - dz);
  return [(x / mag) * scaled, (y / mag) * scaled];
}

/**
 * Unifies Keyboard + Mouse and HTML5 Gamepad (twin-stick) inputs for 1P and 2P Couch Co-op.
 * Coexists with MayaCameraController (Alt+Mouse / MMB) and HUD/Lighting panel interactions.
 */
export class InputManager {
  private readonly camera: THREE.PerspectiveCamera;
  private readonly domElement: HTMLElement;
  private readonly mayaCam: MayaCameraController;

  enabled = true;
  coopMode = false;

  private readonly keys = new Set<string>();
  private mouseClientX = 0;
  private mouseClientY = 0;
  private hasMousePos = false;
  private lmbDown = false;
  private rmbDown = false;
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

  constructor(camera: THREE.PerspectiveCamera, domElement: HTMLElement, mayaCam: MayaCameraController) {
    this.camera = camera;
    this.domElement = domElement;
    this.mayaCam = mayaCam;
    this.bindEvents();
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
    return this.p1GamepadMode;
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
      const tag = (e.target as HTMLElement | null)?.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA') return;
      this.keys.add(e.code);
      notifyInteract();
    });

    window.addEventListener('keyup', (e) => {
      this.keys.delete(e.code);
    });

    window.addEventListener('blur', () => {
      this.keys.clear();
      this.lmbDown = false;
      this.rmbDown = false;
    });

    this.domElement.addEventListener('pointermove', (e) => {
      this.mouseClientX = e.clientX;
      this.mouseClientY = e.clientY;
      this.hasMousePos = true;
      if (Math.abs(e.movementX) + Math.abs(e.movementY) > 1) {
        this.p1GamepadMode = false;
      }
      if (e.pointerType === 'mouse' && (this.lmbDown || this.rmbDown) && !this.mayaCam.isNavigating() && !e.altKey) {
        this.lmbDown = (e.buttons & 1) !== 0;
        this.rmbDown = (e.buttons & 2) !== 0;
      }
    });

    this.domElement.addEventListener('mousedown', (e) => {
      notifyInteract();
      if (e.button === 2) e.preventDefault();
      if (!this.enabled || e.target !== this.domElement) return;
      if (this.mayaCam.isNavigating() || e.altKey || e.button === 1) return;
      this.mouseClientX = e.clientX;
      this.mouseClientY = e.clientY;
      this.hasMousePos = true;
      this.p1GamepadMode = false;
      if (e.button === 0) this.lmbDown = true;
      if (e.button === 2) this.rmbDown = true;
    });

    window.addEventListener('mousedown', (e) => {
      notifyInteract();
      if (e.button === 0 && this.rmbDown && this.enabled && !this.mayaCam.isNavigating() && !e.altKey) {
        this.mouseClientX = e.clientX;
        this.mouseClientY = e.clientY;
        this.hasMousePos = true;
        this.p1GamepadMode = false;
        this.lmbDown = true;
      }
    });

    window.addEventListener('mouseup', (e) => {
      if (e.button === 0) this.lmbDown = false;
      if (e.button === 2) this.rmbDown = false;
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
      const rect = this.domElement.getBoundingClientRect();
      this.ndc.x = ((this.mouseClientX - rect.left) / rect.width) * 2 - 1;
      this.ndc.y = -((this.mouseClientY - rect.top) / rect.height) * 2 + 1;
      this.raycaster.setFromCamera(this.ndc, this.camera);
      this.aimPlane.constant = -fighter.y;
      if (this.raycaster.ray.intersectPlane(this.aimPlane, this.aimHit)) {
        const dx = this.aimHit.x - fighter.x;
        const dz = this.aimHit.z - fighter.z;
        if (dx * dx + dz * dz > 0.09) {
          out.aimYaw = Math.atan2(dx, dz);
          out.hasAim = true;
        }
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

  sample(fighters: readonly FighterSim[]): Record<string, FighterInput> {
    const result: Record<string, FighterInput> = {};
    for (const f of fighters) {
      result[f.id] = createIdleInput(f.aimYaw);
    }
    if (!this.enabled) return result;

    this.updateCameraBasis();
    const pads = this.getConnectedPads();
    const nowSec = performance.now() * 0.001;
    const p1 = fighters.find((f) => f.id === 'p1');
    const p2 = fighters.find((f) => f.id === 'p2');

    if (!this.coopMode) {
      // 1P mode: KBM or Gamepad 0 for P1
      if (p1) {
        const kbm = this.sampleKeyboardMouse(p1);
        if (pads.length >= 1) {
          const g0 = this.sampleGamepad(pads[0], p1, nowSec, true);
          if (g0.anyActive) this.p1GamepadMode = true;
          result[p1.id] = this.p1GamepadMode ? g0.input : kbm;
        } else {
          result[p1.id] = kbm;
        }
      }
      return result;
    }

    // 2P Couch Co-op mode:
    // - 2+ pads: Pad 0 -> P1 (or KBM), Pad 1 -> P2
    // - 0-1 pads: KBM -> P1, Pad 0 -> P2
    if (pads.length >= 2) {
      if (p1) {
        const kbm = this.sampleKeyboardMouse(p1);
        const g0 = this.sampleGamepad(pads[0], p1, nowSec, true);
        if (g0.anyActive) this.p1GamepadMode = true;
        result[p1.id] = this.p1GamepadMode ? g0.input : kbm;
      }
      if (p2) {
        result[p2.id] = this.sampleGamepad(pads[1], p2, nowSec, false).input;
      }
    } else {
      if (p1) {
        result[p1.id] = this.sampleKeyboardMouse(p1);
      }
      if (p2 && pads.length === 1) {
        result[p2.id] = this.sampleGamepad(pads[0], p2, nowSec, false).input;
      }
    }

    return result;
  }
}
