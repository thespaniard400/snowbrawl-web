import * as THREE from 'three';
import { RoomEnvironment } from 'three/examples/jsm/environments/RoomEnvironment.js';
import { ARENA_CAM, TOWN } from './sim/coords';
import { GameMode, GameWorld } from './sim/gameWorld';
import { normalizeRoomCode, PUBLIC_ROOM } from './sim/netProtocol';
import { FULL_BOULDER_RADIUS, SnowballSim } from './sim/projectiles';
import { SnowFieldSim } from './sim/snowField';
import { SnowMenuWordId } from './sim/snowMenu';
import { resolveStoryStage, STORY_STAGES, StoryStageId } from './sim/storyStages';
import { TownCrowdSim } from './sim/townCrowd';
import { TownTrafficSim } from './sim/townTraffic';
import { getStoredPlayerName, OnlineClient } from './net/onlineClient';
import { OnlineModal } from './ui/onlineModal';
import { LobbyBar } from './ui/lobbyBar';
import { SnowFieldMesh } from './render/snowFieldMesh';
import { loadTownMaterials } from './render/townMaterials';
import { buildTownScene } from './render/townScene';
import { advanceMenuTod, GraphicsQuality, stepTodSmooth, TimeOfDayRig, wrapTodClock } from './render/timeOfDay';
import { SnowfallParticles } from './render/snowfall';
import { MayaCameraController } from './render/mayaCamera';
import { KidRig, loadKidTemplate } from './render/kidRig';
import { CastCharacterRig, CastTemplateKey, loadCastTemplates } from './render/castCharacterRig';
import { loadSnowmanTemplates, SnowmanRig } from './render/snowmanRig';
import { ProjectileRenderer } from './render/projectileRenderer';
import { SnowMenuRenderer } from './render/snowMenuRenderer';
import { TutorialRenderer } from './render/tutorialRenderer';
import { TownTrafficRenderer } from './render/townTrafficRenderer';
import { TownCrowdRenderer } from './render/townCrowdRenderer';
import { SleighFlyover } from './render/sleighFlyover';
import { InputManager } from './input/inputManager';
import { SfxEngine } from './audio/sfxEngine';
import { LightingPanel } from './ui/lightingPanel';
import { GameHud, PlayToolMode } from './ui/gameHud';
import { loadSettings, saveSettings, SettingsModal } from './ui/settingsModal';
import { HowToPlayModal } from './ui/howToPlayModal';
import { installViewportLock } from './ui/viewportLock';

function isTouchLayout(): boolean {
  return (
    document.body.classList.contains('touch-active') ||
    (typeof window.matchMedia === 'function' && window.matchMedia('(pointer: coarse)').matches)
  );
}

function computeResponsiveVerticalFovDeg(
  aspect: number,
  availW = window.innerWidth,
  availH = window.innerHeight
): number {
  if (!isTouchLayout()) {
    const halfH = Math.tan(THREE.MathUtils.degToRad(ARENA_CAM.hFovDeg * 0.5));
    return THREE.MathUtils.radToDeg(2 * Math.atan(halfH / Math.max(aspect, 0.5)));
  }
  const minDim = Math.min(availW, availH);
  const isPhone = minDim <= 520;
  const isPortrait = availH > availW;
  const minHFovDeg = isPortrait ? 48 : 52;
  const vFovFromH = THREE.MathUtils.radToDeg(
    2 * Math.atan(Math.tan(THREE.MathUtils.degToRad(minHFovDeg * 0.5)) / Math.max(aspect, 0.5))
  );
  const targetVFovDeg = isPhone ? 35.5 : 37.5;
  return Math.max(targetVFovDeg, vFovFromH);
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
  const initialStoryStage = resolveStoryStage(params.get('stage'));
  const initialCoop = params.get('coop') === '1';
  const hasManualTodParam = params.has('tod');
  const initialTod = Number(params.get('tod') ?? '0');

  let bootGameMode: GameMode = 'menu';
  let bootToolMode: PlayToolMode = 'play';
  if (initialStoryStage) {
    bootGameMode = 'story';
  } else if (rawMode === 'story' || rawMode === 'versus' || rawMode === 'practice') {
    bootGameMode = rawMode;
  } else if (rawMode === 'sculpt') {
    bootGameMode = 'practice';
    bootToolMode = 'sculpt';
  } else if (demoMode) {
    bootGameMode = 'practice';
  }

  const settings = loadSettings();
  const isCompactTouch =
    ((typeof window.matchMedia === 'function' && window.matchMedia('(pointer: coarse)').matches) ||
      navigator.maxTouchPoints > 0) &&
    Math.min(window.innerWidth, window.innerHeight) <= 500;

  const app = document.getElementById('app')!;
  const renderer = new THREE.WebGLRenderer({ antialias: true, powerPreference: 'high-performance' });
  renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
  renderer.setSize(window.innerWidth, window.innerHeight);
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = isCompactTouch ? THREE.PCFShadowMap : THREE.PCFSoftShadowMap;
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
  if (initialStoryStage) {
    world.startStoryStage(initialStoryStage.id, true);
  }
  world.setCoopMode(initialCoop);
  const sim = world.field;
  const snowMesh = new SnowFieldMesh(sim);
  scene.add(snowMesh.mesh);

  const traffic = new TownTrafficSim(101);
  const crowd = new TownCrowdSim();

  const useMobileLods = settings.quality !== 'high' || params.get('mobilelod') === '1';

  setLoading(0.18, 'Loading materials, town, vehicles & characters…');
  const bank = await loadTownMaterials();
  const [town, kidTemplate, crowdKidTemplate, snowmanTemplates, castTemplates, trafficRenderer, sleighFlyover] = await Promise.all([
    buildTownScene(
      bank,
      snowMesh.decals.texture,
      (msg, frac) => setLoading(0.2 + frac * 0.65, msg),
      useMobileLods
    ),
    loadKidTemplate(),
    useMobileLods ? loadKidTemplate('./assets/characters/kid_lod.glb') : loadKidTemplate(),
    loadSnowmanTemplates(),
    loadCastTemplates(),
    TownTrafficRenderer.create(traffic, useMobileLods),
    SleighFlyover.create(),
  ]);
  scene.add(town.group);
  scene.add(trafficRenderer.group);
  scene.add(sleighFlyover.group);

  const crowdRenderer = new TownCrowdRenderer(crowd, crowdKidTemplate, castTemplates);
  scene.add(crowdRenderer.group);

  const snowMenuRenderer = new SnowMenuRenderer(world.menu);
  scene.add(snowMenuRenderer.group);
  scene.add(snowMenuRenderer.lobbyGroup);

  const tutorialRenderer = new TutorialRenderer();
  scene.add(tutorialRenderer.group);

  const projectileRenderer = new ProjectileRenderer();
  scene.add(projectileRenderer.group);

  const snowfall = new SnowfallParticles();
  scene.add(snowfall.points);

  let contextLost = false;
  const contextLostEl = document.getElementById('context-lost-overlay');
  renderer.domElement.addEventListener('webglcontextlost', (e) => {
    e.preventDefault();
    contextLost = true;
    if (contextLostEl) contextLostEl.style.display = 'flex';
  });
  renderer.domElement.addEventListener('webglcontextrestored', () => {
    contextLost = false;
    if (contextLostEl) contextLostEl.style.display = 'none';
    lastTime = performance.now();
  });

  // Dynamic fighter rigs (KidRig, SnowmanRig, or CastCharacterRig) synced whenever roster or archetype changes
  type FighterRig = KidRig | SnowmanRig | CastCharacterRig;
  const kidRigs = new Map<string, FighterRig>();
  const syncKidRigs = (
    fightersList: readonly (typeof world.fighters)[number][] = world.fighters,
    playerByFighter?: Map<string, { id: string; name: string; team: 0 | 1 }>,
    localPlayerId?: string | null
  ): void => {
    const liveIds = new Set<string>();
    for (const f of fightersList) {
      liveIds.add(f.id);
      let rig = kidRigs.get(f.id);
      const curArch =
        rig instanceof SnowmanRig ? rig.archetype : rig instanceof CastCharacterRig ? rig.archetype : rig ? 'kid' : null;
      const curVar = rig instanceof CastCharacterRig ? rig.textureVariant : 0;
      if (!rig || curArch !== f.archetype || curVar !== f.textureVariant) {
        if (rig) {
          scene.remove(rig.root);
        }
        if (f.archetype === 'snowman' || f.archetype === 'frosty') {
          rig = new SnowmanRig(f.id, f.team, f.archetype, snowmanTemplates);
        } else if (f.archetype !== 'kid') {
          const tplKey = f.archetype as CastTemplateKey;
          rig = new CastCharacterRig(f.id, f.team, f.archetype, f.textureVariant, castTemplates[tplKey]);
        } else {
          rig = new KidRig(f.id, f.team, kidTemplate);
        }
        scene.add(rig.root);
        kidRigs.set(f.id, rig);
      }
      const pInfo = playerByFighter?.get(f.id);
      if (pInfo) {
        rig.setNameLabel(pInfo.name, pInfo.team, pInfo.id === localPlayerId);
      } else {
        rig.setNameLabel(null, f.team, false);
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

  runDemoSetup(demoMode, sim, snowMesh);

  // Apply quality/shadow/DPR/light tiers BEFORE shader warmup so mobile compiles 4-light shaders once
  tod.setQuality(settings.quality);
  crowdRenderer.setQuality(settings.quality);
  trafficRenderer.setQuality(settings.quality);
  snowfall.setQuality(settings.quality);
  snowfall.setEnabled(settings.snowfall);

  // Silent GPU shader compile & texture warmup behind loading screen so TOD switches and Santa's sleigh never freeze
  setLoading(0.92, 'Warming up shaders…');
  const prevMenuVis = snowMenuRenderer.group.visible;
  const prevLobbyVis = snowMenuRenderer.lobbyGroup.visible;
  sleighFlyover.setWarmupVisible(true);
  projectileRenderer.setWarmupVisible(true);
  snowMenuRenderer.group.visible = true;
  snowMenuRenderer.lobbyGroup.visible = true;
  tod.setClock(1);
  renderer.compile(scene, camera);
  tod.render();
  sleighFlyover.setWarmupVisible(false);
  projectileRenderer.setWarmupVisible(false);
  snowMenuRenderer.group.visible = prevMenuVis;
  snowMenuRenderer.lobbyGroup.visible = prevLobbyVis;
  snowMesh.decals.clear();
  const bootTod = hasManualTodParam ? (!Number.isNaN(initialTod) ? initialTod : 0) : initialStoryStage ? initialStoryStage.startTod : 0;
  tod.setClock(bootTod);

  if (params.get('sleigh') === '1') {
    sleighFlyover.triggerTestFlyover();
  }

  setLoading(1, 'Ready!');
  hideLoading();

  const sfx = new SfxEngine();
  sfx.setMasterVolume(settings.masterVolume);
  sfx.setAmbientVolume(settings.ambientVolume);
  sfx.setMuted(settings.muted);

  const hudRoot = document.getElementById('hud')!;
  const isDocFullscreen = (): boolean => {
    const doc = document as Document & { webkitFullscreenElement?: Element | null };
    return Boolean(doc.fullscreenElement || doc.webkitFullscreenElement);
  };
  const toggleFullscreen = (): void => {
    const doc = document as Document & {
      webkitFullscreenElement?: Element | null;
      webkitExitFullscreen?: () => Promise<void> | void;
    };
    const docEl = document.documentElement as HTMLElement & {
      webkitRequestFullscreen?: () => Promise<void> | void;
    };
    if (!isDocFullscreen()) {
      if (docEl.requestFullscreen) void docEl.requestFullscreen();
      else docEl.webkitRequestFullscreen?.();
    } else {
      if (doc.exitFullscreen) void doc.exitFullscreen();
      else doc.webkitExitFullscreen?.();
    }
  };
  const syncViewportLock = installViewportLock({
    container: app,
    camera,
    renderer,
    targetAspect: ARENA_CAM.targetAspect,
    getAspectBounds: () =>
      isTouchLayout() ? { min: 1.1, max: 2.25 } : { min: ARENA_CAM.targetAspect, max: ARENA_CAM.targetAspect },
    getMaxDpr: () => (settings.quality === 'high' ? 2 : settings.quality === 'medium' ? 1.5 : 1.35),
    computeFovDeg: computeResponsiveVerticalFovDeg,
    onResize: (w, h) => tod.resize(w, h),
  });

  const online = new OnlineClient();
  online.bindSnowField(sim);

  let currentToolMode: PlayToolMode = bootToolMode;
  const returnToMenu = (): void => {
    if (online.isConnected && online.isHost && online.latestSnap?.phase !== 'lobby') {
      online.returnToLobby();
      return;
    }
    leaveOnlineToOfflineMenu();
  };
  const leaveOnlineToOfflineMenu = (): void => {
    online.disconnect();
    onlineModal.setRoomContext(null, false);
    onlineMenuWasThrowHeld = false;
    lobbyBar.sync(false, null, null, 0, true);
    manualTodOverride = false;
    world.startMode('menu', true);
    crowd.resetForRound(world.fighters);
    snowMesh.decals.clear();
    snowMesh.sync();
    syncKidRigs();
  };
  const toggleMute = (): void => {
    sfx.unlock();
    sfx.setMuted(!sfx.muted);
    settings.muted = sfx.muted;
    saveSettings(settings);
    gameHud.setMuted(sfx.muted);
    settingsModal.syncFromState(settings);
  };

  const inputMgr = new InputManager(camera, renderer.domElement, mayaCam, hudRoot, {
    onReturnToMenu: returnToMenu,
    onToggleMute: toggleMute,
    onOpenSettings: () => settingsModal.setOpen(true),
    onToggleFullscreen: toggleFullscreen,
    onFirstInteraction: () => sfx.unlock(),
  });
  inputMgr.coopMode = initialCoop;
  inputMgr.setAimRelativeMove(settings.aimRelativeMove);
  inputMgr.enabled = currentToolMode === 'play';

  // Sculpt mode raycast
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

  let lastTime = performance.now();
  const syncInputEnabled = (): void => {
    inputMgr.enabled =
      currentToolMode === 'play' &&
      !settingsModal.isOpen() &&
      !howToPlayModal.isOpen() &&
      !onlineModal.isOpen() &&
      !contextLost;
    if (!inputMgr.enabled) {
      inputMgr.clearTransientInputs();
    }
  };
  const setToolMode = (mode: PlayToolMode): void => {
    currentToolMode = mode;
    syncInputEnabled();
    sculptDrag = 'none';
    gameHud.setToolMode(mode);
  };
  const setCoop = (coop: boolean): void => {
    if (online.isConnected) return;
    world.setCoopMode(coop);
    inputMgr.coopMode = coop;
    syncKidRigs();
    gameHud.setCoop(coop);
  };
  const flushPendingMenuAction = (): void => {
    const action = world.consumePendingMenuAction();
    if (action === 'Invite') {
      onlineModal.setRoomContext(online.isConnected ? online.room : null, online.isPublic);
      onlineModal.setOpen(true);
    } else if (action === 'HowToPlay') {
      howToPlayModal.setOpen(true);
    } else if (action === 'Settings') {
      settingsModal.setOpen(true);
    }
  };
  const onSelectMenuWord = (word: SnowMenuWordId): void => {
    manualTodOverride = false;
    world.selectMenuWord(word);
    crowd.resetForRound(world.fighters);
    flushPendingMenuAction();
    snowMesh.decals.clear();
    snowMesh.sync();
    syncKidRigs();
  };
  const resetSnowAndDecals = (): void => {
    if (online.isConnected) {
      online.requestRematch();
      return;
    }
    manualTodOverride = false;
    world.resetAll();
    crowd.resetForRound(world.fighters);
    if (world.mode === 'story' || world.mode === 'versus') {
      const stageTod = world.mode === 'story' ? world.activeStoryStage.startTod : 0;
      lastAutoTod = stageTod;
      tod.setClock(stageTod);
      lightingPanel.syncFromModel();
    }
    snowMesh.decals.clear();
    snowMesh.sync();
    syncKidRigs();
  };

  const jumpToStoryStage = (stageOrId: StoryStageId | number | string): void => {
    if (online.isConnected) {
      online.disconnect();
      onlineModal.setRoomContext(null, false);
      lobbyBar.sync(false, null, null, 0, false);
    }
    manualTodOverride = false;
    const stage = world.startStoryStage(stageOrId, true);
    crowd.resetForRound(world.fighters);
    lastAutoTod = stage.startTod;
    tod.setClock(stage.startTod);
    lightingPanel.syncFromModel();
    snowMesh.decals.clear();
    snowMesh.sync();
    syncKidRigs();
  };

  const advanceRoundOrStage = (): void => {
    if (online.isConnected) {
      online.requestRematch();
      return;
    }
    const prevStageIdx = world.storyStageIndex;
    world.startNextRound();
    crowd.resetForRound(world.fighters);
    if (world.mode === 'story') {
      lastAutoTod = world.activeStoryStage.startTod;
      tod.setClock(world.activeStoryStage.startTod);
      lightingPanel.syncFromModel();
      if (world.storyStageIndex !== prevStageIdx || world.lastRoundWinner === -1) {
        snowMesh.decals.clear();
      }
      snowMesh.sync();
      syncKidRigs();
    }
  };

  const gameHud = new GameHud(hudRoot, {
    onToolModeChange: setToolMode,
    onCoopChange: setCoop,
    onSelectMenuWord,
    onSelectStoryStage: jumpToStoryStage,
    onReturnToMenu: returnToMenu,
    onNextRound: advanceRoundOrStage,
    onResetSnow: resetSnowAndDecals,
    onRevive: () => {
      if (!online.isConnected) {
        world.reviveAll();
        crowd.resetForRound(world.fighters);
      }
    },
    onResetCam: () => mayaCam.resetToArenaCam(),
    onToggleMute: toggleMute,
    onOpenSettings: () => settingsModal.setOpen(true),
  });
  gameHud.setToolMode(currentToolMode);
  gameHud.setCoop(initialCoop);
  gameHud.setMuted(settings.muted);

  const startOnlineJoin = (roomCode: string, name: string): void => {
    manualTodOverride = false;
    snowMesh.decals.clear();
    online.connect(roomCode, name);
  };

  const lobbyBar = new LobbyBar(hudRoot, {
    onHostPrivate: async () => {
      const code = await online.createPrivateRoom();
      startOnlineJoin(code, getStoredPlayerName());
    },
    onJoinCode: (code) => startOnlineJoin(code, getStoredPlayerName()),
    onQuickPlay: () => startOnlineJoin(PUBLIC_ROOM, getStoredPlayerName()),
    onSwapTeam: (team) => online.setTeam(team),
    onStartMode: (mode) => online.requestStart(mode),
    onReturnLobby: () => online.returnToLobby(),
    onLeave: leaveOnlineToOfflineMenu,
  });

  const onlineModal = new OnlineModal(hudRoot, {
    onOpenChange: () => {
      sculptDrag = 'none';
      syncInputEnabled();
      lastTime = performance.now();
    },
    onQuickPlay: (name) => startOnlineJoin(PUBLIC_ROOM, name),
    onHostPrivate: async (name) => {
      const code = await online.createPrivateRoom();
      startOnlineJoin(code, name);
    },
    onJoinCode: (code, name) => startOnlineJoin(code, name),
    onLeaveParty: leaveOnlineToOfflineMenu,
  });

  online.onStatusChange = () => {
    onlineModal.setRoomContext(online.isConnected ? online.room : null, online.isPublic);
    if (online.status === 'connected') {
      onlineModal.setOpen(false);
    } else if (online.status === 'error') {
      onlineModal.setOpen(true);
      onlineModal.setStatus(online.lastError || 'Connection error', true);
      lobbyBar.sync(false, null, null, 0, world.mode === 'menu');
    } else if (online.status === 'disconnected') {
      lobbyBar.sync(false, null, null, 0, world.mode === 'menu');
    }
  };
  online.onPhaseChange = (phase, prevPhase) => {
    if (phase === 'lobby' || phase === 'playing') {
      snowMesh.decals.clear();
      if (phase === 'playing' && prevPhase === 'lobby' && !manualTodOverride) {
        lastAutoTod = 0;
        tod.setClock(0);
        lightingPanel.syncFromModel();
      }
    }
  };
  online.onReturnToMenu = () => {
    snowMesh.decals.clear();
    onlineMenuWasThrowHeld = false;
    sfx.updateBoulderRoll(false, 0, false);
    manualTodOverride = false;
  };

  const lightingPanel = new LightingPanel(hudRoot, tod, [snowMesh.uniforms, town.townSnowUniforms]);
  lightingPanel.setCollapsed(true);

  const settingsModal = new SettingsModal(hudRoot, settings, {
    onOpenChange: () => {
      sculptDrag = 'none';
      syncInputEnabled();
      lastTime = performance.now();
    },
    onRestart: resetSnowAndDecals,
    onReturnToMenu: returnToMenu,
    onToggleFullscreen: toggleFullscreen,
    onMasterVolumeChange: (v) => {
      sfx.unlock();
      settings.masterVolume = v;
      sfx.setMasterVolume(v);
      saveSettings(settings);
    },
    onAmbientVolumeChange: (v) => {
      sfx.unlock();
      settings.ambientVolume = v;
      sfx.setAmbientVolume(v);
      saveSettings(settings);
    },
    onToggleMute: toggleMute,
    onQualityChange: (q: GraphicsQuality) => {
      settings.quality = q;
      tod.setQuality(q);
      crowdRenderer.setQuality(q);
      trafficRenderer.setQuality(q);
      snowfall.setQuality(q);
      syncViewportLock(true);
      saveSettings(settings);
      settingsModal.syncFromState(settings);
    },
    onSnowfallChange: (enabled) => {
      settings.snowfall = enabled;
      snowfall.setEnabled(enabled);
      saveSettings(settings);
      settingsModal.syncFromState(settings);
    },
    onAimRelativeMoveChange: (enabled) => {
      settings.aimRelativeMove = enabled;
      inputMgr.setAimRelativeMove(enabled);
      saveSettings(settings);
      settingsModal.syncFromState(settings);
    },
    onToggleLightingPanel: () => {
      lightingPanel.setCollapsed(!lightingPanel.isCollapsed());
    },
    onToggleHud: () => {
      gameHud.toggleControlsVisible();
    },
    onSelectStoryStage: jumpToStoryStage,
  });

  const howToPlayModal = new HowToPlayModal(hudRoot, {
    onOpenChange: () => {
      sculptDrag = 'none';
      syncInputEnabled();
      lastTime = performance.now();
    },
    onTryPractice: () => {
      if (online.isConnected) {
        online.disconnect();
        onlineModal.setRoomContext(null, false);
        lobbyBar.sync(false, null, null, 0, false);
      }
      manualTodOverride = false;
      world.startMode('practice', true);
      snowMesh.decals.clear();
      snowMesh.sync();
      syncKidRigs();
    },
    onTryTutorial: () => {
      if (online.isConnected) {
        online.disconnect();
        onlineModal.setRoomContext(null, false);
        lobbyBar.sync(false, null, null, 0, false);
      }
      manualTodOverride = false;
      world.startMode('tutorial', true);
      lastAutoTod = 0;
      tod.setClock(0);
      lightingPanel.syncFromModel();
      snowMesh.decals.clear();
      snowMesh.sync();
      syncKidRigs();
    },
  });

  const paramRoom = normalizeRoomCode(params.get('room'));
  if (paramRoom) {
    onlineModal.setOpen(true);
    onlineModal.setStatus(`Joining room ${paramRoom.toUpperCase()}…`, false);
    startOnlineJoin(paramRoom, getStoredPlayerName());
  }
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

    if (e.key === 'Escape') {
      e.preventDefault();
      if (onlineModal.isOpen()) {
        onlineModal.setOpen(false);
      } else if (howToPlayModal.isOpen()) {
        howToPlayModal.setOpen(false);
      } else {
        settingsModal.setOpen(!settingsModal.isOpen());
      }
      return;
    }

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
      settings.muted = sfx.muted;
      saveSettings(settings);
      gameHud.setMuted(sfx.muted);
      settingsModal.syncFromState(settings);
    } else if (e.key === '[' && !online.isConnected) {
      const curIdx = world.mode === 'story' ? world.storyStageIndex : 0;
      const prevIdx = (curIdx - 1 + STORY_STAGES.length) % STORY_STAGES.length;
      jumpToStoryStage(STORY_STAGES[prevIdx].id);
    } else if (e.key === ']' && !online.isConnected) {
      const curIdx = world.mode === 'story' ? world.storyStageIndex : -1;
      const nextIdx = (curIdx + 1) % STORY_STAGES.length;
      jumpToStoryStage(STORY_STAGES[nextIdx].id);
    } else if ((e.key === ' ' || e.key === 'Enter') && world.matchPhase === 'round_over' && world.phaseElapsed > 0.8) {
      e.preventDefault();
      advanceRoundOrStage();
    }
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
    snowfall,
    settingsModal,
    howToPlayModal,
    setToolMode,
    setCoop,
    setQuality: (q: GraphicsQuality) => {
      settings.quality = q;
      tod.setQuality(q);
      crowdRenderer.setQuality(q);
      trafficRenderer.setQuality(q);
      snowfall.setQuality(q);
      syncViewportLock(true);
      saveSettings(settings);
      settingsModal.syncFromState(settings);
    },
    storyStages: STORY_STAGES,
    startStoryStage: jumpToStoryStage,
    hitCarolerTroupe: (troupeId = 1) => {
      const target = crowd.people.find((p) => p.troupeId === troupeId);
      const p1 = world.getFighter('p1');
      if (!target || !p1) return false;
      const dx = target.x - p1.x;
      const dz = target.z - p1.z;
      const d = Math.hypot(dx, dz) || 1;
      const ball = new SnowballSim(9900 + Math.floor(Math.random() * 999), p1.id, p1.team, {
        originX: target.x - (dx / d) * 0.25,
        originY: 1.0,
        originZ: target.z - (dz / d) * 0.25,
        velX: (dx / d) * 16,
        velY: 0,
        velZ: (dz / d) * 16,
      });
      world.snowballs.push(ball);
      return true;
    },
    hitNearestCop: () => {
      const p1 = world.getFighter('p1');
      const cops = crowd.people.filter((p) => p.kind === 'cop');
      if (!p1 || cops.length === 0) return false;
      cops.sort((a, b) => Math.hypot(a.x - p1.x, a.z - p1.z) - Math.hypot(b.x - p1.x, b.z - p1.z));
      const target = cops[0];
      const dx = target.x - p1.x;
      const dz = target.z - p1.z;
      const d = Math.hypot(dx, dz) || 1;
      const ball = new SnowballSim(9800 + Math.floor(Math.random() * 999), p1.id, p1.team, {
        originX: target.x - (dx / d) * 0.2,
        originY: 1.0,
        originZ: target.z - (dz / d) * 0.2,
        velX: (dx / d) * 16,
        velY: 0,
        velZ: (dz / d) * 16,
      });
      world.snowballs.push(ball);
      return true;
    },
    startMode: (m: GameMode) => {
      manualTodOverride = false;
      world.startMode(m, true);
      crowd.resetForRound(world.fighters);
      if (m === 'story' || m === 'versus') {
        lastAutoTod = 0;
        tod.setClock(0);
        lightingPanel.syncFromModel();
      }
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
      programs: renderer.info.programs?.length ?? 0,
      editSeq: sim.editSeq,
    }),
  };

  let lastSlideSfxMs = 0;
  const dispatchSimEvents = (evs: readonly Parameters<typeof world.events.push>[0][]): void => {
    for (const ev of evs) {
      switch (ev.type) {
        case 'footstep':
          snowMesh.decals.stampBootPrint(ev.x, ev.z, ev.moveYaw, ev.isLeft);
          sfx.playAt('Footstep', ev.x, ev.y, ev.z, camera, ev.isLocalHuman ? 0.5 : 0.22, 1.0, 0.1);
          break;
        case 'snow_slide': {
          snowMesh.decals.stampSlideTrail(ev.prevX, ev.prevZ, ev.x, ev.z, ev.radius);
          const nowMs = performance.now();
          if (nowMs - lastSlideSfxMs > 460) {
            lastSlideSfxMs = nowMs;
            sfx.playAt('Footstep', ev.x, ev.y, ev.z, camera, 0.14, 0.85, 0.08);
          }
          break;
        }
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
          sfx.playAt('CarHorn', ev.x, ev.y, ev.z, camera, 0.4, 1.0, 0.05);
          break;
        case 'car_skid':
          sfx.playAt('CarSkid', ev.x, ev.y, ev.z, camera, 0.6, 1.0, 0.06);
          break;
        case 'car_crash':
          sfx.playAt('CarCrash', ev.x, ev.y, ev.z, camera, 0.85, 1.0, 0.06);
          break;
        case 'car_pass':
          sfx.playAt('CarPass', ev.x, ev.y, ev.z, camera, 0.28, 1.0, 0.06);
          break;
        case 'tutorial_step':
          sfx.playTutorialChime();
          break;
        case 'tutorial_clear':
          sfx.playTutorialFanfare(ev.isFinal);
          break;
        case 'bowling_strike':
          sfx.playBowlingStrike(ev.x, ev.y, ev.z, camera);
          break;
        case 'cop_warn':
          sfx.playCopWhistle(ev.x, ev.y, ev.z, camera, false);
          break;
        case 'cop_chase':
          sfx.playCopWhistle(ev.x, ev.y, ev.z, camera, true);
          break;
        case 'carol_chime':
          sfx.playCarolChime(ev.x, ev.y, ev.z, camera);
          break;
        case 'yeti_grab':
          sfx.playYetiRoar(ev.x, ev.y, ev.z, camera);
          break;
        case 'yeti_chomp':
          sfx.playYetiChomp(ev.x, ev.y, ev.z, camera);
          break;
        case 'yeti_stun':
          sfx.playYetiStun(ev.x, ev.y, ev.z, camera);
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
  };

  let prevOnlinePhase: string | null = null;
  let onlineMenuWasThrowHeld = false;
  let lastTutorialStageSeq = -1;
  let lastTutorialWallResetSeq = -1;
  let fpsAccum = 0;
  let fpsFrames = 0;
  let lastAutoTod = tod.getClock();
  const menuSunDir = new THREE.Vector3();

  const tick = (now: number): void => {
    requestAnimationFrame(tick);
    syncViewportLock(false);
    if (contextLost) {
      lastTime = now;
      return;
    }
    const rawDt = Math.max(0, (now - lastTime) / 1000);
    const dt = Math.min(rawDt, 0.05);
    lastTime = now;

    const isPausedOffline = settingsModal.isOpen() || howToPlayModal.isOpen() || onlineModal.isOpen();

    if (online.isConnected && online.latestSnap) {
      const snap = online.latestSnap;
      if (snap.phase !== prevOnlinePhase) {
        if (snap.phase === 'lobby' || snap.phase === 'playing') {
          snowMesh.decals.clear();
        }
        prevOnlinePhase = snap.phase;
      }

      const emitTownEvent = (ev: Parameters<typeof world.events.push>[0]): void => {
        world.events.push(ev);
      };
      const localFid = online.localFighterId ?? 'p1';
      const inputs = inputMgr.sample(online.getCurrentFighters(), localFid);
      const localInput = inputs[localFid] ?? inputs['p1'];
      if (inputMgr.enabled && localInput) {
        online.sendInput(localInput);
      }
      const renderModels = online.syncRenderModels(dt, inputMgr.enabled ? localInput : undefined);

      traffic.step(dt, emitTownEvent, crowd.people);
      crowd.step(dt, traffic, renderModels.fighters, sim, emitTownEvent, snap.phase === 'lobby');

      traffic.handleHits(renderModels.snowballs, renderModels.boulders, sim, emitTownEvent);
      crowd.handleHits(renderModels.snowballs, renderModels.boulders, sim, emitTownEvent, renderModels.fighters);

      dispatchSimEvents(world.drainEvents());
      dispatchSimEvents(online.drainEvents());

      if (!manualTodOverride) {
        const todSpeed = snap.phase === 'playing' ? 0.35 : 0.65;
        lastAutoTod = stepTodSmooth(lastAutoTod, snap.tod, dt, todSpeed);
        tod.setClock(lastAutoTod);
        lightingPanel.syncFromModel();
      } else {
        lastAutoTod = tod.getClock();
      }

      const playerByFighter = new Map<string, { id: string; name: string; team: 0 | 1 }>();
      for (const p of snap.players) {
        playerByFighter.set(p.fighterId, p);
      }
      syncKidRigs(renderModels.fighters, playerByFighter, online.localPlayerId);
      const syncView = {
        field: sim,
        fighters: renderModels.fighters,
        snowballs: renderModels.snowballs,
        boulders: renderModels.boulders,
        getFighter: (id: string) => renderModels.fighters.find((f) => f.id === id),
      };
      projectileRenderer.sync(syncView, dt, currentToolMode === 'play', localFid, false);
      for (const f of renderModels.fighters) {
        kidRigs.get(f.id)?.sync(f, dt, projectileRenderer.boulderTransforms);
      }

      menuSunDir.copy(tod.sun.position).sub(tod.sun.target.position).normalize();
      const me = snap.players.find((p) => p.id === online.localPlayerId);
      const localFighter = renderModels.fighters.find((f) => f.id === localFid);
      const inLobby = snap.phase === 'lobby';
      const hoveredWord = inLobby && localFighter ? world.menu.findWordAt(localFighter.x, localFighter.z) : null;
      world.menu.hoveredId = hoveredWord;

      if (inLobby) {
        const throwNow = Boolean(inputMgr.enabled && localInput?.throwHeld && !localInput?.rollHeld && !(localFighter?.rolling));
        if (throwNow && !onlineMenuWasThrowHeld) {
          if (hoveredWord === 'HowToPlay') {
            howToPlayModal.setOpen(true);
          } else if (hoveredWord === 'Settings') {
            settingsModal.setOpen(true);
          } else if (hoveredWord === 'Invite') {
            onlineModal.setRoomContext(online.room, online.isPublic);
            onlineModal.setOpen(true);
          }
        }
        onlineMenuWasThrowHeld = throwNow;
      } else {
        onlineMenuWasThrowHeld = false;
      }

      const activeVote =
        me?.vote ?? (snap.countdown !== null ? snap.matchMode : null);
      const votedWordId: SnowMenuWordId | null =
        activeVote === 'story' ? 'Story' : activeVote === 'versus' ? 'Versus' : null;

      snowMenuRenderer.sync(inLobby, world.menu, sim, dt, menuSunDir, snowMesh.uniforms, votedWordId);
      snowMenuRenderer.syncOnlineLobby(false, sim, me?.team ?? 0, menuSunDir, snowMesh.uniforms);
      tutorialRenderer.sync(false, world.tutorial, sim, dt, inputMgr.getInputMode(), menuSunDir, snowMesh.uniforms);
      trafficRenderer.sync(traffic);
      crowdRenderer.sync(crowd, dt, sim);
      sleighFlyover.sync(dt, snap.round, snap.roomElapsed, snap.phase === 'playing');
      snowfall.update(dt);
      snowMesh.sync();

      if (localFighter) {
        const rollNorm = localFighter.rolling
          ? Math.max(0, Math.min(1, (localFighter.rollRadius - localFighter.minRollRadius) / (localFighter.maxRollRadius - localFighter.minRollRadius)))
          : 0;
        const isFullBoulder = Boolean(localFighter.rolling && localFighter.rollRadius >= FULL_BOULDER_RADIUS);
        sfx.updateBoulderRoll(Boolean(localFighter.rolling && !localFighter.knockedOut), rollNorm, isFullBoulder);
        inputMgr.setTouchContext({
          inMenu: inLobby,
          hoveredMenu: Boolean(hoveredWord),
          rolling: localFighter.rolling,
          packing: localFighter.packing,
          building: localFighter.building,
          ammo: localFighter.snowballs,
          muted: sfx.muted,
          fullscreen: isDocFullscreen(),
        });
      } else {
        sfx.updateBoulderRoll(false, 0, false);
      }
      lobbyBar.sync(true, snap, online.localPlayerId, online.pingMs, false);
      gameHud.syncOnline(snap, tod.getClock(), inputMgr.isTouchActive(), localFid, hoveredWord, online.isHost);
      gameHud.updatePadBadge(inputMgr.getConnectedGamepadCount(), inputMgr.getInputMode(), false);
    } else {
      prevOnlinePhase = null;
      onlineMenuWasThrowHeld = false;
      lobbyBar.sync(false, null, null, 0, world.mode === 'menu');

      if (!isPausedOffline) {
        // 1) Step living town traffic & crowd
        const emitTownEvent = (ev: Parameters<typeof world.events.push>[0]): void => {
          world.events.push(ev);
        };
        traffic.step(dt, emitTownEvent, crowd.people);
        crowd.step(dt, traffic, world.fighters, sim, emitTownEvent, world.mode === 'menu');

        // 2) Step authoritative arena world (+ check mode changes -> syncKidRigs)
        const prevMode = world.mode;
        const inputs = inputMgr.sample(world.fighters);
        world.step(dt, inputs, [traffic, crowd]);
        flushPendingMenuAction();
        if (world.mode !== prevMode) {
          snowMesh.decals.clear();
          snowMesh.sync();
          syncKidRigs();
          if (world.mode === 'tutorial') {
            lastTutorialStageSeq = world.tutorial.stageChangeSeq;
            lastTutorialWallResetSeq = world.tutorial.wallResetSeq;
          }
          if (prevMode === 'menu' && (world.mode === 'story' || world.mode === 'versus' || world.mode === 'tutorial') && !manualTodOverride) {
            lastAutoTod = 0;
            tod.setClock(0);
            lightingPanel.syncFromModel();
          }
        } else if (
          world.mode === 'tutorial' &&
          (world.tutorial.stageChangeSeq !== lastTutorialStageSeq || world.tutorial.wallResetSeq !== lastTutorialWallResetSeq)
        ) {
          lastTutorialStageSeq = world.tutorial.stageChangeSeq;
          lastTutorialWallResetSeq = world.tutorial.wallResetSeq;
          snowMesh.decals.clear();
          snowMesh.sync();
          syncKidRigs();
        }

        // Smooth forward TOD progression (Day -> Evening -> Night -> Dawn -> Day)
        if (!manualTodOverride) {
          if (world.mode === 'menu') {
            lastAutoTod = advanceMenuTod(lastAutoTod, dt);
            tod.setClock(lastAutoTod);
            lightingPanel.syncFromModel();
          } else {
            const todSpeed = world.matchPhase === 'playing' ? 0.35 : 0.65;
            lastAutoTod = stepTodSmooth(lastAutoTod, world.desiredTodClock, dt, todSpeed);
            tod.setClock(lastAutoTod);
            lightingPanel.syncFromModel();
          }
        } else {
          lastAutoTod = tod.getClock();
        }

        // 3) Dispatch simulation events to decals, VFX, and spatialized SFX
        dispatchSimEvents(world.drainEvents());

        // 4) Sync all renderers & HUD
        projectileRenderer.sync(world, dt, currentToolMode === 'play');
        for (const f of world.fighters) {
          kidRigs.get(f.id)?.sync(f, dt, projectileRenderer.boulderTransforms);
        }
        menuSunDir.copy(tod.sun.position).sub(tod.sun.target.position).normalize();
        snowMenuRenderer.sync(world.mode === 'menu', world.menu, sim, dt, menuSunDir, snowMesh.uniforms);
        snowMenuRenderer.syncOnlineLobby(false, sim, 0, menuSunDir, snowMesh.uniforms);
        tutorialRenderer.sync(
          world.mode === 'tutorial',
          world.tutorial,
          sim,
          dt,
          inputMgr.getInputMode(),
          menuSunDir,
          snowMesh.uniforms
        );
        trafficRenderer.sync(traffic);
        crowdRenderer.sync(crowd, dt, sim);
        sleighFlyover.sync(dt, world.round, world.roundElapsed, world.matchPhase === 'playing');
        snowfall.update(dt);
        snowMesh.sync();
      }

      const p1 = world.getFighter('p1');
      if (p1 && !isPausedOffline) {
        const rollNorm = p1.rolling
          ? Math.max(0, Math.min(1, (p1.rollRadius - p1.minRollRadius) / (p1.maxRollRadius - p1.minRollRadius)))
          : 0;
        const isFullBoulder = Boolean(p1.rolling && p1.rollRadius >= FULL_BOULDER_RADIUS);
        sfx.updateBoulderRoll(Boolean(p1.rolling && !p1.knockedOut), rollNorm, isFullBoulder);
      } else {
        sfx.updateBoulderRoll(false, 0, false);
      }
      if (p1) {
        inputMgr.setTouchContext({
          inMenu: world.mode === 'menu',
          hoveredMenu: Boolean(world.menu.hoveredId),
          rolling: p1.rolling,
          packing: p1.packing,
          building: p1.building,
          ammo: p1.snowballs,
          muted: sfx.muted,
          fullscreen: isDocFullscreen(),
        });
      }
      gameHud.syncWorld(world, tod.getClock(), inputMgr.isTouchActive());
      gameHud.updatePadBadge(inputMgr.getConnectedGamepadCount(), inputMgr.getInputMode(), world.coopMode);
    }

    sfx.updateEmergencySiren(isPausedOffline && !online.isConnected ? null : traffic.getActiveSirenAudioTarget(), camera);
    bank.christmasTimeUniform.value += dt;
    town.christmasLights.visible = bank.windowGlowUniform.value > 0.3;
    const curClock = wrapTodClock(tod.getClock());
    let nightFactor = 0;
    if (curClock >= 0.4 && curClock < 1.2) {
      nightFactor = THREE.MathUtils.smoothstep(curClock, 0.4, 1.2) * 0.65;
    } else if (curClock >= 1.2 && curClock < 2.35) {
      nightFactor = 0.65 + THREE.MathUtils.smoothstep(curClock, 1.2, 1.7) * 0.35;
    } else if (curClock >= 2.35) {
      nightFactor = 1.0 - THREE.MathUtils.smoothstep(curClock, 2.35, 2.95);
    }
    const headlightGlow = nightFactor > 0.05 ? 0.35 + nightFactor * 0.65 : 0;
    trafficRenderer.setLighting(headlightGlow, nightFactor, dt);

    tod.render();

    fpsAccum += rawDt;
    fpsFrames++;
    if (fpsAccum >= 0.5) {
      const avgMs = (fpsAccum / fpsFrames) * 1000;
      gameHud.updateStats(
        Math.round(fpsFrames / fpsAccum),
        renderer.info.render.calls,
        renderer.info.render.triangles,
        avgMs,
        tod.getQuality(),
        renderer.getPixelRatio()
      );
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
