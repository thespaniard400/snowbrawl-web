import * as THREE from 'three';
import { RoomEnvironment } from 'three/examples/jsm/environments/RoomEnvironment.js';
import { ARENA_CAM, TOWN } from './sim/coords';
import { GameMode, GameWorld } from './sim/gameWorld';
import { SnowFieldSim } from './sim/snowField';
import { SnowMenuWordId } from './sim/snowMenu';
import { TownCrowdSim } from './sim/townCrowd';
import { TownTrafficSim } from './sim/townTraffic';
import { SnowFieldMesh } from './render/snowFieldMesh';
import { loadTownMaterials } from './render/townMaterials';
import { buildTownScene } from './render/townScene';
import { TimeOfDayRig } from './render/timeOfDay';
import { MayaCameraController } from './render/mayaCamera';
import { KidRig, loadKidTemplate } from './render/kidRig';
import { ProjectileRenderer } from './render/projectileRenderer';
import { SnowMenuRenderer } from './render/snowMenuRenderer';
import { TownTrafficRenderer } from './render/townTrafficRenderer';
import { TownCrowdRenderer } from './render/townCrowdRenderer';
import { SleighFlyover } from './render/sleighFlyover';
import { InputManager } from './input/inputManager';
import { SfxEngine } from './audio/sfxEngine';
import { LightingPanel } from './ui/lightingPanel';
import { GameHud, PlayToolMode } from './ui/gameHud';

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
    for (let s = 0; s < 8; s++) {
      sim.raiseWall(-3.5, 2.0, -0.5, 2.0, 0.2, 0.26, 2.4, 0.35, 1);
      sim.raiseWall(2.0, 1.0, 4.5, 2.8, 0.2, 0.26, 2.4, 0.35, 1);
      sim.raiseWall(3.2, 0.5, 3.8, 3.2, 0.2, 0.26, 2.4, 0.35, 1);
    }
    sim.carveSafe(-2.0, 0.5, 0.8, -0.22, 0.28);
    sim.applyBrush(0.5, -3.0, 1.4, 0.55);
  } else if (demo === 'dig') {
    for (let k = 0; k < 6; k++) {
      sim.carveSafe(-1.5 + k * 0.4, 0, 0.8, -0.22, 0.28);
    }
  } else if (demo === 'edge') {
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
  const rawMode = params.get('mode');
  const initialCoop = params.get('coop') === '1';
  const hasManualTodParam = params.has('tod');
  const initialTod = Number(params.get('tod') ?? '0');

  let bootGameMode: GameMode = 'menu';
  let bootToolMode: PlayToolMode = 'play';
  if (rawMode === 'story' || rawMode === 'versus' || rawMode === 'practice') {
    bootGameMode = rawMode;
  } else if (rawMode === 'sculpt') {
    bootGameMode = 'practice';
    bootToolMode = 'sculpt';
  } else if (demoMode) {
    bootGameMode = 'practice';
  }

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
  const mayaCam = new MayaCameraController(camera, renderer.domElement);

  setLoading(0.08, 'Preparing snow arena & living town…');
  const world = new GameWorld(new SnowFieldSim(), bootGameMode);
  world.setCoopMode(initialCoop);
  const sim = world.field;
  const snowMesh = new SnowFieldMesh(sim);
  scene.add(snowMesh.mesh);

  const traffic = new TownTrafficSim(101);
  const crowd = new TownCrowdSim();

  setLoading(0.18, 'Loading materials, town, vehicles & characters…');
  const bank = await loadTownMaterials();
  const [town, kidTemplate, trafficRenderer, sleighFlyover] = await Promise.all([
    buildTownScene(bank, snowMesh.decals.texture, (msg, frac) => setLoading(0.2 + frac * 0.65, msg)),
    loadKidTemplate(),
    TownTrafficRenderer.create(traffic),
    SleighFlyover.create(),
  ]);
  scene.add(town.group);
  scene.add(trafficRenderer.group);
  scene.add(sleighFlyover.group);

  const crowdRenderer = new TownCrowdRenderer(crowd, kidTemplate);
  scene.add(crowdRenderer.group);

  const snowMenuRenderer = new SnowMenuRenderer(world.menu);
  scene.add(snowMenuRenderer.group);

  const projectileRenderer = new ProjectileRenderer();
  scene.add(projectileRenderer.group);

  // Dynamic fighter KidRigs map synced whenever roster changes
  const kidRigs = new Map<string, KidRig>();
  const syncKidRigs = (): void => {
    const liveIds = new Set<string>();
    for (const f of world.fighters) {
      liveIds.add(f.id);
      if (!kidRigs.has(f.id)) {
        const rig = new KidRig(f.id, f.team, kidTemplate);
        scene.add(rig.root);
        kidRigs.set(f.id, rig);
      }
    }
    for (const [id, rig] of kidRigs) {
      if (!liveIds.has(id)) {
        scene.remove(rig.root);
        kidRigs.delete(id);
      }
    }
  };
  syncKidRigs();

  const useBloom = params.get('bloom') === '1';
  const tod = new TimeOfDayRig(renderer, scene, camera, bank, useBloom);
  let manualTodOverride = hasManualTodParam;
  if (!Number.isNaN(initialTod)) {
    tod.setClock(initialTod);
  }

  runDemoSetup(demoMode, sim, snowMesh);
  if (params.get('sleigh') === '1') {
    sleighFlyover.triggerTestFlyover();
  }

  setLoading(1, 'Ready!');
  hideLoading();

  const sfx = new SfxEngine();
  const inputMgr = new InputManager(camera, renderer.domElement, mayaCam);
  inputMgr.coopMode = initialCoop;
  inputMgr.onFirstInteraction = () => sfx.unlock();

  let currentToolMode: PlayToolMode = bootToolMode;
  inputMgr.enabled = currentToolMode === 'play';

  // Sculpt mode raycast + Snow Menu word click raycast
  const raycaster = new THREE.Raycaster();
  const pointer = new THREE.Vector2();
  const groundPlane = new THREE.Plane(new THREE.Vector3(0, 1, 0), 0);
  const planeHit = new THREE.Vector3();
  let sculptDrag: 'none' | 'wall' | 'dig' | 'mound' = 'none';
  let lastWallPos: THREE.Vector3 | null = null;
  let lastStepPos: THREE.Vector3 | null = null;
  let stepLeft = true;

  const hitSnow = (ev: PointerEvent | MouseEvent): THREE.Vector3 | null => {
    const rect = renderer.domElement.getBoundingClientRect();
    pointer.x = ((ev.clientX - rect.left) / rect.width) * 2 - 1;
    pointer.y = -((ev.clientY - rect.top) / rect.height) * 2 + 1;
    raycaster.setFromCamera(pointer, camera);
    if (!raycaster.ray.intersectPlane(groundPlane, planeHit)) return null;
    if (Math.abs(planeHit.x) > TOWN.F || Math.abs(planeHit.z) > TOWN.F) return null;
    return planeHit.clone();
  };

  renderer.domElement.addEventListener('mousedown', (ev) => {
    if (ev.target !== renderer.domElement || mayaCam.isNavigating() || ev.altKey || ev.button === 1) return;
    if (currentToolMode === 'play' && world.mode === 'menu' && ev.button === 0) {
      const rect = renderer.domElement.getBoundingClientRect();
      pointer.x = ((ev.clientX - rect.left) / rect.width) * 2 - 1;
      pointer.y = -((ev.clientY - rect.top) / rect.height) * 2 + 1;
      raycaster.setFromCamera(pointer, camera);
      const picked = snowMenuRenderer.pickWordAtRay(raycaster.ray);
      if (picked) {
        onSelectMenuWord(picked);
        return;
      }
    }
  });

  renderer.domElement.addEventListener('pointerdown', (ev) => {
    if (currentToolMode !== 'sculpt' || ev.target !== renderer.domElement) return;
    if (mayaCam.isNavigating() || ev.altKey || ev.button === 1) return;
    const p = hitSnow(ev);
    if (!p) return;
    if (ev.button === 2) {
      sculptDrag = 'dig';
      sim.carveSafe(p.x, p.z, 0.8, -0.22, 0.28);
    } else if (ev.button === 0 && ev.shiftKey) {
      sculptDrag = 'mound';
      sim.applyBrush(p.x, p.z, 1.15, 0.35);
    } else if (ev.button === 0) {
      sculptDrag = 'wall';
      lastWallPos = p.clone();
      sim.raiseWall(p.x - 0.25, p.z, p.x + 0.25, p.z, 0.26, 0.42, 2.4, 0.45, 2);
    }
    lastStepPos = p.clone();
  });

  renderer.domElement.addEventListener('pointermove', (ev) => {
    if (currentToolMode !== 'sculpt' || mayaCam.isNavigating() || sculptDrag === 'none') return;
    const p = hitSnow(ev);
    if (!p) return;
    if (sculptDrag === 'wall' && lastWallPos) {
      if (p.distanceTo(lastWallPos) > 0.08) {
        sim.raiseWall(lastWallPos.x, lastWallPos.z, p.x, p.z, 0.26, 0.42, 2.4, 0.45, 2);
        lastWallPos.copy(p);
      }
    } else if (sculptDrag === 'dig') {
      sim.carveSafe(p.x, p.z, 0.8, -0.14, 0.28);
    } else if (sculptDrag === 'mound') {
      sim.applyBrush(p.x, p.z, 1.0, 0.12);
    }
    if (sculptDrag !== 'wall' && lastStepPos && p.distanceTo(lastStepPos) > 0.55) {
      const yaw = Math.atan2(p.z - lastStepPos.z, p.x - lastStepPos.x);
      snowMesh.decals.stampBootPrint(p.x, p.z, yaw, stepLeft);
      stepLeft = !stepLeft;
      lastStepPos.copy(p);
    }
  });

  window.addEventListener('pointerup', () => {
    sculptDrag = 'none';
    lastWallPos = null;
  });

  const hudRoot = document.getElementById('hud')!;
  const setToolMode = (mode: PlayToolMode): void => {
    currentToolMode = mode;
    inputMgr.enabled = mode === 'play';
    sculptDrag = 'none';
    gameHud.setToolMode(mode);
  };
  const setCoop = (coop: boolean): void => {
    world.setCoopMode(coop);
    inputMgr.coopMode = coop;
    syncKidRigs();
    gameHud.setCoop(coop);
  };
  const onSelectMenuWord = (word: SnowMenuWordId): void => {
    manualTodOverride = false;
    world.selectMenuWord(word);
    snowMesh.decals.clear();
    snowMesh.sync();
    syncKidRigs();
  };
  const returnToMenu = (): void => {
    manualTodOverride = false;
    world.startMode('menu', true);
    snowMesh.decals.clear();
    snowMesh.sync();
    syncKidRigs();
  };
  const resetSnowAndDecals = (): void => {
    manualTodOverride = false;
    world.resetAll();
    snowMesh.decals.clear();
    snowMesh.sync();
    syncKidRigs();
  };

  const gameHud = new GameHud(hudRoot, {
    onToolModeChange: setToolMode,
    onCoopChange: setCoop,
    onSelectMenuWord,
    onReturnToMenu: returnToMenu,
    onNextRound: () => world.startNextRound(),
    onResetSnow: resetSnowAndDecals,
    onRevive: () => world.reviveAll(),
    onResetCam: () => mayaCam.resetToArenaCam(),
    onToggleMute: () => {
      sfx.unlock();
      sfx.setMuted(!sfx.muted);
      gameHud.setMuted(sfx.muted);
    },
  });
  gameHud.setToolMode(currentToolMode);
  gameHud.setCoop(initialCoop);

  const lightingPanel = new LightingPanel(hudRoot, tod, [snowMesh.uniforms, town.townSnowUniforms]);
  lightingPanel.setCollapsed(true);
  lightingPanel.onFlySleigh = () => {
    sleighFlyover.triggerTestFlyover();
  };
  // Track manual TOD edits
  lightingPanel.root.addEventListener('input', () => {
    manualTodOverride = true;
  });
  lightingPanel.root.addEventListener('click', (e) => {
    const t = e.target as HTMLElement | null;
    if (t && /Day|Evening|Night/.test(t.textContent ?? '')) {
      manualTodOverride = true;
    }
  });

  window.addEventListener('keydown', (e) => {
    const tag = (e.target as HTMLElement | null)?.tagName;
    if (tag === 'INPUT' || tag === 'TEXTAREA') return;

    if (e.key === '1') {
      manualTodOverride = true;
      tod.setClock(0);
      lightingPanel.syncFromModel();
    } else if (e.key === '2') {
      manualTodOverride = true;
      tod.setClock(1);
      lightingPanel.syncFromModel();
    } else if (e.key === '3') {
      manualTodOverride = true;
      tod.setClock(2);
      lightingPanel.syncFromModel();
    } else if (e.key === 'c' || e.key === 'C') {
      mayaCam.resetToArenaCam();
    } else if (e.key === 'f' || e.key === 'F') {
      mayaCam.frameCenter();
    } else if (e.key === 'l' || e.key === 'L') {
      lightingPanel.setCollapsed(!lightingPanel.isCollapsed());
    } else if (e.key === 'h' || e.key === 'H') {
      gameHud.toggleControlsVisible();
    } else if (e.key === 'r' || e.key === 'R') {
      resetSnowAndDecals();
    } else if (e.key === 'm' || e.key === 'M') {
      sfx.unlock();
      sfx.setMuted(!sfx.muted);
      gameHud.setMuted(sfx.muted);
    } else if ((e.key === ' ' || e.key === 'Enter') && world.matchPhase === 'round_over' && world.phaseElapsed > 0.8) {
      e.preventDefault();
      world.startNextRound();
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

  (window as unknown as Record<string, unknown>).__snowbrawl = {
    world,
    sim,
    traffic,
    crowd,
    snowMesh,
    tod,
    camera,
    mayaCam,
    lightingPanel,
    kidRigs,
    projectileRenderer,
    sleighFlyover,
    setToolMode,
    setCoop,
    startMode: (m: GameMode) => {
      manualTodOverride = false;
      world.startMode(m, true);
      snowMesh.decals.clear();
      snowMesh.sync();
      syncKidRigs();
    },
    flySleigh: () => sleighFlyover.triggerTestFlyover(),
    setTod: (t: number) => {
      manualTodOverride = true;
      tod.setClock(t);
      lightingPanel.syncFromModel();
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
  let lastAutoTod = tod.getClock();

  const tick = (now: number): void => {
    requestAnimationFrame(tick);
    const dt = Math.min((now - lastTime) / 1000, 0.05);
    lastTime = now;

    // 1) Step living town traffic & crowd
    const emitTownEvent = (ev: Parameters<typeof world.events.push>[0]): void => {
      world.events.push(ev);
    };
    traffic.step(dt, emitTownEvent, crowd.people);
    crowd.step(dt, traffic);

    // 2) Step authoritative arena world (+ check mode changes -> syncKidRigs)
    const prevMode = world.mode;
    const inputs = inputMgr.sample(world.fighters);
    world.step(dt, inputs, [traffic, crowd]);
    if (world.mode !== prevMode) {
      snowMesh.decals.clear();
      snowMesh.sync();
      syncKidRigs();
    }

    // Smooth round TOD transition (Round 1 Day -> Round 2 Evening -> Round 3 Night)
    if (!manualTodOverride) {
      const targetTod = world.desiredTodClock;
      if (Math.abs(targetTod - lastAutoTod) > 0.005) {
        const step = Math.sign(targetTod - lastAutoTod) * Math.min(Math.abs(targetTod - lastAutoTod), dt * 0.75);
        lastAutoTod += step;
        tod.setClock(lastAutoTod);
        lightingPanel.syncFromModel();
      }
    } else {
      lastAutoTod = tod.getClock();
    }

    // 3) Dispatch simulation events to decals, VFX, and spatialized SFX
    for (const ev of world.drainEvents()) {
      switch (ev.type) {
        case 'footstep':
          snowMesh.decals.stampBootPrint(ev.x, ev.z, ev.moveYaw, ev.isLeft);
          sfx.playAt('Footstep', ev.x, ev.y, ev.z, camera, ev.isLocalHuman ? 0.5 : 0.22, 1.0, 0.1);
          break;
        case 'throw':
          sfx.playAt('Throw', ev.x, ev.y, ev.z, camera, 0.7, 1.0, 0.1);
          break;
        case 'pack_scoop':
          sfx.playAt('Pack', ev.x, ev.y, ev.z, camera, 0.3, 1.05, 0.06);
          break;
        case 'pack_pat':
          sfx.playAt('Pack', ev.x, ev.y, ev.z, camera, 0.24, 0.9, 0.06);
          break;
        case 'wall_pulse':
          sfx.playAt('Pack', ev.x, ev.y, ev.z, camera, 0.4, 0.85, 0.12);
          break;
        case 'hit_kid':
          sfx.playAt('HitKid', ev.x, ev.y, ev.z, camera, 0.9, 1.0, 0.08);
          break;
        case 'hit_snow':
          sfx.playAt('HitSnow', ev.x, ev.y, ev.z, camera, 0.5, 1.0, 0.12);
          break;
        case 'car_hit':
          sfx.playAt('CarHit', ev.x, ev.y, ev.z, camera, 0.75, 1.0, 0.08);
          break;
        case 'car_horn':
          sfx.playAt('CarHorn', ev.x, ev.y, ev.z, camera, 0.65, 1.0, 0.05);
          break;
        case 'car_skid':
          sfx.playAt('CarSkid', ev.x, ev.y, ev.z, camera, 0.6, 1.0, 0.06);
          break;
        case 'car_crash':
          sfx.playAt('CarCrash', ev.x, ev.y, ev.z, camera, 0.85, 1.0, 0.06);
          break;
        case 'burst':
          projectileRenderer.spawnBurst(
            ev.x,
            ev.y,
            ev.z,
            ev.radius,
            ev.awayX,
            ev.awayZ,
            ev.chunks ?? 20,
            ev.speedScale ?? 1.0,
            ev.life ?? 0.7
          );
          break;
      }
    }

    // 4) Sync all renderers & HUD
    projectileRenderer.sync(world, dt, currentToolMode === 'play');
    for (const f of world.fighters) {
      kidRigs.get(f.id)?.sync(f, dt, projectileRenderer.boulderTransforms);
    }
    snowMenuRenderer.sync(world.mode === 'menu', world.menu, sim, dt);
    trafficRenderer.sync(traffic);
    crowdRenderer.sync(crowd, dt);
    sleighFlyover.sync(dt, world.round, world.roundElapsed, world.matchPhase === 'playing');
    snowMesh.sync();

    gameHud.syncWorld(world, tod.getClock());
    gameHud.updatePadBadge(inputMgr.getConnectedGamepadCount(), inputMgr.isGamepadActiveForP1(), world.coopMode);

    tod.render();

    fpsAccum += dt;
    fpsFrames++;
    if (fpsAccum >= 0.5) {
      gameHud.updateStats(Math.round(fpsFrames / fpsAccum), renderer.info.render.calls);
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
