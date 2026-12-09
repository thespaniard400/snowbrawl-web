import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import { RoomEnvironment } from 'three/examples/jsm/environments/RoomEnvironment.js';
import { ARENA_CAM, TOWN } from './sim/coords';
import { SnowFieldSim } from './sim/snowField';
import { SnowFieldMesh } from './render/snowFieldMesh';
import { loadTownMaterials } from './render/townMaterials';
import { buildTownScene } from './render/townScene';
import { TimeOfDayRig } from './render/timeOfDay';

function computeResponsiveVerticalFovDeg(aspect: number): number {
  const halfH = Math.tan(THREE.MathUtils.degToRad(ARENA_CAM.hFovDeg * 0.5));
  const effAspect = aspect < ARENA_CAM.targetAspect ? aspect : ARENA_CAM.targetAspect;
  return THREE.MathUtils.radToDeg(2 * Math.atan(halfH / effAspect));
}

function setLoading(pct: number, text: string): void {
  const bar = document.getElementById('loading-bar');
  const status = document.getElementById('loading-status');
  if (bar) bar.style.width = `${Math.round(pct * 100)}%`;
  if (status) status.textContent = text;
}

function hideLoading(): void {
  const el = document.getElementById('loading-screen');
  if (el) el.classList.add('hidden');
}

function runDemoSetup(demo: string | null, sim: SnowFieldSim, snowMesh: SnowFieldMesh): void {
  if (demo === 'fort') {
    // Straight wall, curved bank, and intersecting ridge matching -FortDemo
    for (let s = 0; s < 8; s++) {
      sim.raiseWall(-3.5, 2.0, -0.5, 2.0, 0.2, 0.26, 2.4, 0.35, 1);
      sim.raiseWall(2.0, 1.0, 4.5, 2.8, 0.2, 0.26, 2.4, 0.35, 1);
      sim.raiseWall(3.2, 0.5, 3.8, 3.2, 0.2, 0.26, 2.4, 0.35, 1);
    }
    sim.carveSafe(-2.0, 0.5, 0.8, -0.22, 0.28);
    sim.applyBrush(0.5, -3.0, 1.4, 0.55);
    // Walk trail of alternating boot prints across the square
    let left = true;
    for (let i = 0; i < 12; i++) {
      const t = i / 11;
      const wx = -6.0 + t * 5.0;
      const wz = -5.5 + Math.sin(t * 2.4) * 1.4;
      const sideOff = left ? -0.11 : 0.11;
      snowMesh.decals.stampBootPrint(wx, wz + sideOff, 0.25, left);
      left = !left;
    }
  } else if (demo === 'dig') {
    for (let k = 0; k < 6; k++) {
      sim.carveSafe(-1.5 + k * 0.4, 0, 0.8, -0.22, 0.28);
    }
  } else if (demo === 'edge') {
    // Stress-test perimeter skirt (south & west edges) + 45-deg diagonal ridge
    for (let s = 0; s < 7; s++) {
      sim.raiseWall(-5.0, -TOWN.F + 0.2, 5.0, -TOWN.F + 0.2, 0.28, 0.45, 2.4, 0.45, 2);
      sim.raiseWall(-TOWN.F + 0.2, -5.0, -TOWN.F + 0.2, 5.0, 0.28, 0.45, 2.4, 0.45, 2);
      sim.raiseWall(-4.5, -4.5, 4.5, 4.5, 0.26, 0.42, 2.4, 0.45, 2);
      sim.raiseWall(-4.5, 4.5, 4.5, -4.5, 0.26, 0.42, 2.4, 0.45, 2);
    }
  }
  snowMesh.sync();
}

async function main(): Promise<void> {
  const params = new URLSearchParams(window.location.search);
  const demoMode = params.get('demo');
  const initialTod = Number(params.get('tod') ?? '0');

  const app = document.getElementById('app')!;
  const renderer = new THREE.WebGLRenderer({ antialias: true, powerPreference: 'high-performance' });
  renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
  renderer.setSize(window.innerWidth, window.innerHeight);
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = THREE.PCFSoftShadowMap;
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.toneMappingExposure = 1.0;
  app.appendChild(renderer.domElement);

  const scene = new THREE.Scene();
  const pmrem = new THREE.PMREMGenerator(renderer);
  scene.environment = pmrem.fromScene(new RoomEnvironment(), 0.04).texture;
  scene.environmentIntensity = 0.25;

  const camera = new THREE.PerspectiveCamera(
    computeResponsiveVerticalFovDeg(window.innerWidth / window.innerHeight),
    window.innerWidth / window.innerHeight,
    0.5,
    260
  );
  const resetArenaCamera = (): void => {
    camera.position.set(ARENA_CAM.x, ARENA_CAM.y, ARENA_CAM.z);
    camera.lookAt(0, 0, 0);
  };
  resetArenaCamera();

  const orbit = new OrbitControls(camera, renderer.domElement);
  orbit.enabled = false;
  orbit.enableDamping = true;
  orbit.target.set(0, 0, 0);

  setLoading(0.1, 'Preparing deformable snow field…');
  const sim = new SnowFieldSim();
  const snowMesh = new SnowFieldMesh(sim);
  scene.add(snowMesh.mesh);

  setLoading(0.2, 'Loading materials & textures…');
  const bank = await loadTownMaterials();
  const town = await buildTownScene(bank, snowMesh.decals.texture, (msg, frac) => setLoading(frac, msg));
  scene.add(town.group);

  const useBloom = params.get('bloom') === '1';
  const tod = new TimeOfDayRig(renderer, scene, camera, bank, useBloom);
  if (!Number.isNaN(initialTod)) {
    tod.setClock(initialTod);
  }

  runDemoSetup(demoMode, sim, snowMesh);
  setLoading(1, 'Ready!');
  hideLoading();

  // Interactive Phase 1 sculpting sandbox on the snow field
  const raycaster = new THREE.Raycaster();
  const pointer = new THREE.Vector2();
  let dragMode: 'none' | 'wall' | 'dig' | 'mound' = 'none';
  let lastWallPos: THREE.Vector3 | null = null;
  let lastStepPos: THREE.Vector3 | null = null;
  let stepLeft = true;

  const groundPlane = new THREE.Plane(new THREE.Vector3(0, 1, 0), 0);
  const planeHit = new THREE.Vector3();

  const hitSnow = (ev: PointerEvent): THREE.Vector3 | null => {
    const rect = renderer.domElement.getBoundingClientRect();
    pointer.x = ((ev.clientX - rect.left) / rect.width) * 2 - 1;
    pointer.y = -((ev.clientY - rect.top) / rect.height) * 2 + 1;
    raycaster.setFromCamera(pointer, camera);
    if (!raycaster.ray.intersectPlane(groundPlane, planeHit)) return null;
    if (Math.abs(planeHit.x) > TOWN.F || Math.abs(planeHit.z) > TOWN.F) return null;
    return planeHit.clone();
  };

  renderer.domElement.addEventListener('contextmenu', (e) => e.preventDefault());
  renderer.domElement.addEventListener('pointerdown', (ev) => {
    if (orbit.enabled) return;
    const p = hitSnow(ev);
    if (!p) return;
    if (ev.button === 2) {
      dragMode = 'dig';
      sim.carveSafe(p.x, p.z, 0.8, -0.22, 0.28);
    } else if (ev.button === 0 && ev.shiftKey) {
      dragMode = 'mound';
      sim.applyBrush(p.x, p.z, 1.15, 0.35);
    } else if (ev.button === 0) {
      dragMode = 'wall';
      lastWallPos = p.clone();
      sim.raiseWall(p.x - 0.25, p.z, p.x + 0.25, p.z, 0.26, 0.42, 2.4, 0.45, 2);
    }
    lastStepPos = p.clone();
  });

  renderer.domElement.addEventListener('pointermove', (ev) => {
    if (orbit.enabled || dragMode === 'none') return;
    const p = hitSnow(ev);
    if (!p) return;

    if (dragMode === 'wall' && lastWallPos) {
      if (p.distanceTo(lastWallPos) > 0.08) {
        sim.raiseWall(lastWallPos.x, lastWallPos.z, p.x, p.z, 0.26, 0.42, 2.4, 0.45, 2);
        lastWallPos.copy(p);
      }
    } else if (dragMode === 'dig') {
      sim.carveSafe(p.x, p.z, 0.8, -0.14, 0.28);
    } else if (dragMode === 'mound') {
      sim.applyBrush(p.x, p.z, 1.0, 0.12);
    }

    if (dragMode !== 'wall' && lastStepPos && p.distanceTo(lastStepPos) > 0.55) {
      const yaw = Math.atan2(p.z - lastStepPos.z, p.x - lastStepPos.x);
      snowMesh.decals.stampBootPrint(p.x, p.z, yaw, stepLeft);
      stepLeft = !stepLeft;
      lastStepPos.copy(p);
    }
  });

  window.addEventListener('pointerup', () => {
    dragMode = 'none';
    lastWallPos = null;
  });

  // Minimal HUD
  const hud = document.getElementById('hud')!;
  hud.innerHTML = `
    <div class="hud-panel">
      <div class="hud-header">
        <span class="hud-title">Snowbrawl (Phase 1)</span>
        <span class="hud-stats" id="hud-stats">-- fps</span>
      </div>
      <div class="hud-controls">
        <b>LMB drag</b> build wall · <b>RMB</b> pit-safe dig<br>
        <b>Shift+LMB</b> mound · <b>C</b> orbit cam · <b>R</b> reset
      </div>
      <div class="hud-row">
        <button class="hud-btn" data-tod="0">1 Day</button>
        <button class="hud-btn" data-tod="1">2 Evening</button>
        <button class="hud-btn" data-tod="2">3 Night</button>
        <button class="hud-btn" id="btn-cam">Cam: Arena</button>
        <button class="hud-btn" id="btn-reset">Reset Snow</button>
      </div>
      <div class="hud-row" style="margin-top: 8px; align-items: center;">
        <span style="font-size: 11px; color: #94a3b8;">Sun</span>
        <input id="tod-slider" type="range" min="0" max="2" step="0.02" value="0" style="flex: 1; accent-color: #e8a25c; cursor: pointer;" />
      </div>
    </div>
  `;

  const todSlider = document.getElementById('tod-slider') as HTMLInputElement | null;
  const syncButtons = (): void => {
    const t = tod.getClock();
    const cur = Math.round(t);
    hud.querySelectorAll<HTMLButtonElement>('[data-tod]').forEach((btn) => {
      btn.classList.toggle('active', Number(btn.dataset.tod) === cur);
    });
    if (todSlider) todSlider.value = t.toFixed(2);
    const camBtn = document.getElementById('btn-cam');
    if (camBtn) {
      camBtn.textContent = orbit.enabled ? 'Cam: Orbit' : 'Cam: Arena';
      camBtn.classList.toggle('active', orbit.enabled);
    }
  };
  syncButtons();

  todSlider?.addEventListener('input', () => {
    tod.setClock(Number(todSlider.value));
    syncButtons();
  });

  hud.querySelectorAll<HTMLButtonElement>('[data-tod]').forEach((btn) => {
    btn.addEventListener('click', () => {
      tod.setClock(Number(btn.dataset.tod));
      syncButtons();
    });
  });

  const toggleCam = (): void => {
    orbit.enabled = !orbit.enabled;
    if (!orbit.enabled) resetArenaCamera();
    syncButtons();
  };
  document.getElementById('btn-cam')?.addEventListener('click', toggleCam);
  document.getElementById('btn-reset')?.addEventListener('click', () => {
    sim.resetField();
    snowMesh.decals.clear();
    snowMesh.sync();
  });

  window.addEventListener('keydown', (e) => {
    if (e.key === '1') {
      tod.setClock(0);
      syncButtons();
    } else if (e.key === '2') {
      tod.setClock(1);
      syncButtons();
    } else if (e.key === '3') {
      tod.setClock(2);
      syncButtons();
    } else if (e.key === 'c' || e.key === 'C') {
      toggleCam();
    } else if (e.key === 'r' || e.key === 'R') {
      sim.resetField();
      snowMesh.decals.clear();
      snowMesh.sync();
    }
  });

  window.addEventListener('resize', () => {
    const w = window.innerWidth;
    const h = window.innerHeight;
    camera.aspect = w / h;
    camera.fov = computeResponsiveVerticalFovDeg(camera.aspect);
    camera.updateProjectionMatrix();
    renderer.setSize(w, h);
    tod.resize(w, h);
  });

  // Expose debug handle for deterministic verification
  (window as unknown as Record<string, unknown>).__snowbrawl = {
    sim,
    snowMesh,
    tod,
    camera,
    setTod: (t: number) => {
      tod.setClock(t);
      syncButtons();
    },
    getStats: () => ({
      calls: renderer.info.render.calls,
      triangles: renderer.info.render.triangles,
      editSeq: sim.editSeq,
    }),
  };

  let lastTime = performance.now();
  let fpsAccum = 0;
  let fpsFrames = 0;
  const statsEl = document.getElementById('hud-stats');

  const tick = (now: number): void => {
    requestAnimationFrame(tick);
    const dt = Math.min((now - lastTime) / 1000, 0.1);
    lastTime = now;

    snowMesh.sync();
    town.testKidMixer?.update(dt);
    if (orbit.enabled) orbit.update();

    tod.render();

    fpsAccum += dt;
    fpsFrames++;
    if (fpsAccum >= 0.5 && statsEl) {
      const fps = Math.round(fpsFrames / fpsAccum);
      statsEl.textContent = `${fps} fps · ${renderer.info.render.calls} draws`;
      fpsAccum = 0;
      fpsFrames = 0;
    }
  };

  requestAnimationFrame(tick);
}

main().catch((err) => {
  console.error('[snowbrawl] Boot failed:', err);
  setLoading(1, `Boot error: ${String(err)}`);
});
