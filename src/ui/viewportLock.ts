import * as THREE from 'three';

export interface ViewportLockOptions {
  container: HTMLElement;
  camera: THREE.PerspectiveCamera;
  renderer: THREE.WebGLRenderer;
  targetAspect: number;
  getAspectBounds?: (availW: number, availH: number) => { min: number; max: number };
  getMaxDpr: () => number;
  computeFovDeg: (aspect: number, availW: number, availH: number) => number;
  onResize?: (w: number, h: number) => void;
  onFullscreenChange?: () => void;
}

/**
 * Self-healing stage aspect-ratio lock (fixed 16:10 on desktop, fluid clamped range on touch),
 * DPR, and scroll lock for desktop, macOS trackpad, iOS, and iPadOS Safari.
 */
export function installViewportLock(opts: ViewportLockOptions): (force?: boolean) => void {
  const {
    container,
    camera,
    renderer,
    targetAspect,
    getAspectBounds,
    getMaxDpr,
    computeFovDeg,
    onResize,
    onFullscreenChange,
  } = opts;
  let lastAvailW = 0;
  let lastAvailH = 0;
  let lastStageW = 0;
  let lastStageH = 0;
  let lastDpr = 0;
  let lastFov = 0;
  let lastUnzoomAt = 0;
  const viewportMetaEl = document.querySelector('meta[name="viewport"]');
  const BASE_VIEWPORT_CONTENT =
    viewportMetaEl?.getAttribute('content') ||
    'width=device-width, initial-scale=1.0, maximum-scale=1.0, user-scalable=no, viewport-fit=cover';

  const isTextInputFocused = (): boolean => {
    const el = document.activeElement;
    if (!el) return false;
    const tag = el.tagName;
    return tag === 'INPUT' || tag === 'TEXTAREA' || (el instanceof HTMLElement && el.isContentEditable);
  };

  // If iPadOS / iOS Safari ever sneaks in a visualViewport zoom (scale > 1.02),
  // pulsing the viewport meta tag forces Safari back to 100% centered scale.
  const rescueSafariZoom = (): void => {
    const vv = window.visualViewport;
    if (!vv || !viewportMetaEl || isTextInputFocused()) return;
    if (vv.scale <= 1.02) return;
    const now = performance.now();
    if (now - lastUnzoomAt < 650) return;
    lastUnzoomAt = now;
    viewportMetaEl.setAttribute(
      'content',
      'width=device-width, initial-scale=1.0, minimum-scale=1.0, maximum-scale=1.0001, user-scalable=no, viewport-fit=cover'
    );
    requestAnimationFrame(() => {
      viewportMetaEl.setAttribute('content', BASE_VIEWPORT_CONTENT);
      window.scrollTo(0, 0);
    });
  };

  const lockViewportScroll = (): void => {
    if (isTextInputFocused()) return;
    if (window.scrollX !== 0 || window.scrollY !== 0) {
      window.scrollTo(0, 0);
    }
    if (document.documentElement.scrollLeft !== 0 || document.documentElement.scrollTop !== 0) {
      document.documentElement.scrollLeft = 0;
      document.documentElement.scrollTop = 0;
    }
    if (document.body.scrollLeft !== 0 || document.body.scrollTop !== 0) {
      document.body.scrollLeft = 0;
      document.body.scrollTop = 0;
    }
  };

  const syncViewportLock = (force = false): void => {
    lockViewportScroll();
    rescueSafariZoom();
    const vv = window.visualViewport;
    const availW = Math.max(1, Math.round(vv?.width || window.innerWidth));
    const availH = Math.max(1, Math.round(vv?.height || window.innerHeight));

    const bounds = getAspectBounds ? getAspectBounds(availW, availH) : { min: targetAspect, max: targetAspect };
    const rawAspect = availW / availH;
    const clampedAspect = Math.max(bounds.min, Math.min(bounds.max, rawAspect));

    let stageW: number;
    let stageH: number;
    if (rawAspect > clampedAspect) {
      stageH = availH;
      stageW = Math.max(1, Math.round(availH * clampedAspect));
    } else {
      stageW = availW;
      stageH = Math.max(1, Math.round(availW / clampedAspect));
    }

    const offsetX = Math.round((availW - stageW) * 0.5);
    const offsetY = Math.round((availH - stageH) * 0.5);
    const dpr = Math.min(window.devicePixelRatio || 1, getMaxDpr());
    const nextFov = computeFovDeg(stageW / stageH, availW, availH);

    if (
      force ||
      availW !== lastAvailW ||
      availH !== lastAvailH ||
      stageW !== lastStageW ||
      stageH !== lastStageH ||
      dpr !== lastDpr ||
      Math.abs(nextFov - lastFov) > 0.01
    ) {
      lastAvailW = availW;
      lastAvailH = availH;
      lastStageW = stageW;
      lastStageH = stageH;
      lastDpr = dpr;
      lastFov = nextFov;

      container.style.left = `${offsetX}px`;
      container.style.top = `${offsetY}px`;
      container.style.width = `${stageW}px`;
      container.style.height = `${stageH}px`;

      const aspect = stageW / stageH;
      camera.aspect = aspect;
      camera.fov = nextFov;
      camera.updateProjectionMatrix();
      renderer.setPixelRatio(dpr);
      renderer.setSize(stageW, stageH, false);
      onResize?.(stageW, stageH);
    }
  };

  syncViewportLock(true);
  window.addEventListener('resize', () => syncViewportLock(false));
  window.addEventListener('scroll', lockViewportScroll, { passive: true });
  window.addEventListener('orientationchange', () => window.setTimeout(() => syncViewportLock(true), 120));
  document.addEventListener('fullscreenchange', () => {
    onFullscreenChange?.();
    window.setTimeout(() => syncViewportLock(true), 60);
  });
  document.addEventListener('webkitfullscreenchange', () => {
    onFullscreenChange?.();
    window.setTimeout(() => syncViewportLock(true), 60);
  });
  if (window.visualViewport) {
    window.visualViewport.addEventListener('resize', () => syncViewportLock(false));
    window.visualViewport.addEventListener('scroll', () => {
      lockViewportScroll();
      syncViewportLock(false);
    });
  }
  if (typeof ResizeObserver !== 'undefined') {
    const ro = new ResizeObserver(() => syncViewportLock(false));
    ro.observe(document.documentElement);
  }

  return syncViewportLock;
}
