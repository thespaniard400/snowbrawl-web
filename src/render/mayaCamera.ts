import * as THREE from 'three';
import { ARENA_CAM } from '../sim/coords';

/**
 * Maya-style viewport navigation (Alt+LMB tumble, Alt+MMB / MMB pan, Alt+RMB & Wheel dolly)
 * that coexists seamlessly with snow sculpting without needing a mode toggle.
 */
export class MayaCameraController {
  readonly camera: THREE.PerspectiveCamera;
  readonly domElement: HTMLElement;
  readonly target = new THREE.Vector3(0, 0, 0);

  private radius = 44.0;
  private theta = Math.PI;
  private phi = 0.698;
  private mode: 'none' | 'tumble' | 'pan' | 'dolly' = 'none';
  private activePointerId = -1;
  private lastX = 0;
  private lastY = 0;
  private altDown = false;

  private readonly minRadius = 4.0;
  private readonly maxRadius = 150.0;
  private readonly minPhi = 0.06;
  private readonly maxPhi = Math.PI * 0.495;

  private readonly tmpRight = new THREE.Vector3();
  private readonly tmpUp = new THREE.Vector3();

  constructor(camera: THREE.PerspectiveCamera, domElement: HTMLElement) {
    this.camera = camera;
    this.domElement = domElement;
    this.resetToArenaCam();
    this.bindEvents();
  }

  isNavigating(): boolean {
    return this.altDown || this.mode !== 'none';
  }

  resetToArenaCam(): void {
    this.target.set(0, 0, 0);
    this.camera.position.set(ARENA_CAM.x, ARENA_CAM.y, ARENA_CAM.z);
    this.syncSphericalFromCamera();
    this.applyToCamera();
  }

  frameCenter(): void {
    this.target.set(0, 0, 0);
    this.radius = 44.0;
    this.applyToCamera();
  }

  private syncSphericalFromCamera(): void {
    const offset = this.camera.position.clone().sub(this.target);
    this.radius = THREE.MathUtils.clamp(offset.length(), this.minRadius, this.maxRadius);
    this.phi = THREE.MathUtils.clamp(Math.acos(THREE.MathUtils.clamp(offset.y / this.radius, -1, 1)), this.minPhi, this.maxPhi);
    this.theta = Math.atan2(offset.x, offset.z);
  }

  private applyToCamera(): void {
    const sinPhi = Math.sin(this.phi);
    this.camera.position.set(
      this.target.x + this.radius * sinPhi * Math.sin(this.theta),
      this.target.y + this.radius * Math.cos(this.phi),
      this.target.z + this.radius * sinPhi * Math.cos(this.theta)
    );
    this.camera.lookAt(this.target);
    this.camera.updateMatrixWorld();
  }

  private bindEvents(): void {
    window.addEventListener('keydown', (e) => {
      if (e.key === 'Alt') {
        this.altDown = true;
      }
    });
    window.addEventListener('keyup', (e) => {
      if (e.key === 'Alt') {
        this.altDown = false;
        e.preventDefault();
      }
    });
    window.addEventListener('blur', () => {
      this.altDown = false;
      this.mode = 'none';
    });

    this.domElement.addEventListener('contextmenu', (e) => e.preventDefault());

    this.domElement.addEventListener('pointerdown', (e) => {
      if (e.pointerType === 'touch') return;
      this.altDown = e.altKey;
      let nextMode: 'none' | 'tumble' | 'pan' | 'dolly' = 'none';
      if (e.button === 1) {
        nextMode = 'pan';
      } else if (e.altKey && e.button === 0) {
        nextMode = 'tumble';
      } else if (e.altKey && e.button === 2) {
        nextMode = 'dolly';
      }
      if (nextMode === 'none') return;

      e.preventDefault();
      e.stopPropagation();
      this.mode = nextMode;
      this.activePointerId = e.pointerId;
      this.lastX = e.clientX;
      this.lastY = e.clientY;
      this.domElement.setPointerCapture(e.pointerId);
    });

    this.domElement.addEventListener('pointermove', (e) => {
      this.altDown = e.altKey;
      if (this.mode === 'none' || e.pointerId !== this.activePointerId) return;

      const dx = e.clientX - this.lastX;
      const dy = e.clientY - this.lastY;
      this.lastX = e.clientX;
      this.lastY = e.clientY;

      if (this.mode === 'tumble') {
        this.theta -= dx * 0.0065;
        this.phi = THREE.MathUtils.clamp(this.phi - dy * 0.0065, this.minPhi, this.maxPhi);
        this.applyToCamera();
      } else if (this.mode === 'pan') {
        const panScale = this.radius * 0.0014;
        this.tmpRight.setFromMatrixColumn(this.camera.matrixWorld, 0).normalize();
        this.tmpUp.setFromMatrixColumn(this.camera.matrixWorld, 1).normalize();
        this.target.addScaledVector(this.tmpRight, -dx * panScale);
        this.target.addScaledVector(this.tmpUp, dy * panScale);
        this.target.y = Math.max(-2.0, Math.min(20.0, this.target.y));
        this.applyToCamera();
      } else if (this.mode === 'dolly') {
        const factor = Math.exp(-(dx + dy) * 0.005);
        this.radius = THREE.MathUtils.clamp(this.radius * factor, this.minRadius, this.maxRadius);
        this.applyToCamera();
      }
    });

    const endDrag = (e: PointerEvent): void => {
      if (e.pointerId === this.activePointerId && this.mode !== 'none') {
        this.mode = 'none';
        this.activePointerId = -1;
        if (this.domElement.hasPointerCapture(e.pointerId)) {
          this.domElement.releasePointerCapture(e.pointerId);
        }
      }
    };
    this.domElement.addEventListener('pointerup', endDrag);
    this.domElement.addEventListener('pointercancel', endDrag);

    this.domElement.addEventListener(
      'wheel',
      (e) => {
        e.preventDefault();
        const factor = Math.exp(e.deltaY * 0.001);
        this.radius = THREE.MathUtils.clamp(this.radius * factor, this.minRadius, this.maxRadius);
        this.applyToCamera();
      },
      { passive: false }
    );
  }
}
