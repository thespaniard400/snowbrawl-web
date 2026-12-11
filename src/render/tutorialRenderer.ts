import * as THREE from 'three';
import { ActiveInputMode } from '../input/inputManager';
import { SnowFieldSim } from '../sim/snowField';
import { TutorialSim, TutorialStageId } from '../sim/tutorialSim';
import { SnowShaderUniforms } from './snowFieldMesh';
import { createCarvedTextMaterial, WordUniforms } from './snowMenuRenderer';

const TEX_W = 1024;
const TEX_H = 256;
const PANEL_W = 16.5;
const PANEL_H = 4.125;

const STAGE_PANEL_Z: Record<TutorialStageId, number> = {
  move: 6.4,
  reload: -0.2,
  throw: -0.2,
  lob: -9.0,
  build: -7.8,
  boulder: -1.6,
};

function boxBlurHorizontal(src: Float32Array, dst: Float32Array, w: number, h: number, r: number): void {
  const denom = 2 * r + 1;
  for (let y = 0; y < h; y++) {
    const row = y * w;
    let sum = 0;
    for (let k = -r; k <= r; k++) {
      const x = Math.min(w - 1, Math.max(0, k));
      sum += src[row + x];
    }
    for (let x = 0; x < w; x++) {
      dst[row + x] = sum / denom;
      const addX = Math.min(w - 1, x + r + 1);
      const subX = Math.max(0, x - r);
      sum += src[row + addX] - src[row + subX];
    }
  }
}

function boxBlurVertical(src: Float32Array, dst: Float32Array, w: number, h: number, r: number): void {
  const denom = 2 * r + 1;
  for (let x = 0; x < w; x++) {
    let sum = 0;
    for (let k = -r; k <= r; k++) {
      const y = Math.min(h - 1, Math.max(0, k));
      sum += src[y * w + x];
    }
    for (let y = 0; y < h; y++) {
      dst[y * w + x] = sum / denom;
      const addY = Math.min(h - 1, y + r + 1);
      const subY = Math.max(0, y - r);
      sum += src[addY * w + x] - src[subY * w + x];
    }
  }
}

/**
 * Rasterizes crisp 2D tutorial text into a POM-compatible carved-snow DataTexture
 * matching SnowMenuRenderer (R/G = slope gradient, B = carve depth, A = mask).
 */
function writeCarvedSnowTextTexture(tex: THREE.DataTexture, headline: string, subline: string): void {
  const canvas = document.createElement('canvas');
  canvas.width = TEX_W;
  canvas.height = TEX_H;
  const ctx = canvas.getContext('2d')!;
  ctx.clearRect(0, 0, TEX_W, TEX_H);

  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillStyle = '#ffffff';
  ctx.strokeStyle = '#ffffff';
  ctx.lineJoin = 'round';

  if (subline) {
    ctx.font = '900 76px "Trebuchet MS", "Segoe UI", system-ui, sans-serif';
    ctx.lineWidth = 5;
    ctx.strokeText(headline, TEX_W * 0.5, TEX_H * 0.34, TEX_W - 64);
    ctx.fillText(headline, TEX_W * 0.5, TEX_H * 0.34, TEX_W - 64);

    ctx.font = '800 44px "Trebuchet MS", "Segoe UI", system-ui, sans-serif';
    ctx.lineWidth = 3;
    ctx.strokeText(subline, TEX_W * 0.5, TEX_H * 0.72, TEX_W - 72);
    ctx.fillText(subline, TEX_W * 0.5, TEX_H * 0.72, TEX_W - 72);
  } else {
    ctx.font = '900 108px "Trebuchet MS", "Segoe UI", system-ui, sans-serif';
    ctx.lineWidth = 7;
    ctx.strokeText(headline, TEX_W * 0.5, TEX_H * 0.5, TEX_W - 64);
    ctx.fillText(headline, TEX_W * 0.5, TEX_H * 0.5, TEX_W - 64);
  }

  const raw = ctx.getImageData(0, 0, TEX_W, TEX_H).data;
  const n = TEX_W * TEX_H;
  const mask = new Float32Array(n);
  const tmpA = new Float32Array(n);
  const depth = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    mask[i] = raw[i * 4 + 3] / 255;
  }

  // Two-pass separable box blur produces a clean sloped snow groove depth profile
  boxBlurHorizontal(mask, tmpA, TEX_W, TEX_H, 6);
  boxBlurVertical(tmpA, depth, TEX_W, TEX_H, 6);
  boxBlurHorizontal(depth, tmpA, TEX_W, TEX_H, 4);
  boxBlurVertical(tmpA, depth, TEX_W, TEX_H, 4);

  const out = tex.image.data as Uint8Array;
  const gradScale = 3.2;
  for (let y = 0; y < TEX_H; y++) {
    const ym = Math.max(0, y - 1);
    const yp = Math.min(TEX_H - 1, y + 1);
    for (let x = 0; x < TEX_W; x++) {
      const xm = Math.max(0, x - 1);
      const xp = Math.min(TEX_W - 1, x + 1);
      const idx = y * TEX_W + x;

      const d = Math.min(1, depth[idx] * 1.32);
      const gx = (depth[y * TEX_W + xp] - depth[y * TEX_W + xm]) * gradScale;
      const gy = (depth[yp * TEX_W + x] - depth[ym * TEX_W + x]) * gradScale;
      const rx = Math.max(0, Math.min(1, 0.5 + gx * 0.5));
      const ry = Math.max(0, Math.min(1, 0.5 + gy * 0.5));
      const outer = Math.min(1, Math.max(mask[idx], d * 1.45));

      const o = idx * 4;
      out[o] = Math.round(rx * 255);
      out[o + 1] = Math.round(ry * 255);
      out[o + 2] = Math.round(d * 255);
      out[o + 3] = Math.round(outer * 255);
    }
  }
  tex.needsUpdate = true;
}

function getPromptStrings(
  tutorial: TutorialSim,
  inputMode: ActiveInputMode
): { headline: string; subline: string; glowColor: number; glowTarget: number } {
  if (tutorial.completed) {
    return {
      headline: "YOU'RE READY!",
      subline: 'CHOOSE STORY OR MENU ABOVE',
      glowColor: 0x34d399,
      glowTarget: 0.72,
    };
  }
  if (tutorial.celebrating) {
    return {
      headline: tutorial.stageIndex >= tutorial.stageCount - 1 ? "YOU'RE READY!" : 'GOOD!',
      subline: '',
      glowColor: 0x34d399,
      glowTarget: 0.92,
    };
  }

  switch (tutorial.stageId) {
    case 'move':
      return {
        headline: 'MOVE AROUND',
        subline:
          inputMode === 'kbm'
            ? 'USE W A S D TO REACH ALL 4 RINGS'
            : 'USE LEFT STICK TO REACH ALL 4 RINGS',
        glowColor: 0x38bdf8,
        glowTarget: 0.22,
      };
    case 'reload':
      return {
        headline: 'RELOAD SNOWBALLS',
        subline:
          inputMode === 'touch'
            ? 'HOLD PACK TO SCOOP 3 SNOWBALLS'
            : inputMode === 'gamepad'
              ? 'HOLD LB OR X TO PACK 3 SNOWBALLS'
              : 'HOLD Q TO PACK 3 SNOWBALLS',
        glowColor: 0x38bdf8,
        glowTarget: 0.25,
      };
    case 'throw':
      return {
        headline: 'THROW A SNOWBALL',
        subline:
          inputMode === 'touch'
            ? 'AIM & TAP THROW TO KNOCK DOWN KID'
            : inputMode === 'gamepad'
              ? 'AIM & TAP RT TO KNOCK DOWN KID'
              : 'AIM WITH MOUSE & CLICK LMB TO HIT',
        glowColor: 0xf97316,
        glowTarget: 0.25,
      };
    case 'lob':
      return {
        headline: 'LOB OVER THE FORT',
        subline:
          inputMode === 'touch'
            ? 'FEET LOCKED — HOLD & DRAG THROW TO ARC'
            : inputMode === 'gamepad'
              ? 'FEET LOCKED — HOLD RT TO CHARGE LOB'
              : 'FEET LOCKED — HOLD LEFT CLICK TO LOB',
        glowColor: 0xf59e0b,
        glowTarget: 0.28,
      };
    case 'build':
      return {
        headline: 'BUILD A SNOW FORT',
        subline: tutorial.buildGapHit
          ? inputMode === 'touch'
            ? 'A SNOWBALL GOT THROUGH — HOLD WALL TO PATCH!'
            : inputMode === 'gamepad'
              ? 'A SNOWBALL GOT THROUGH — HOLD RB TO PATCH!'
              : 'A SNOWBALL GOT THROUGH — HOLD E TO PATCH THE GAP!'
          : inputMode === 'touch'
            ? 'FEET LOCKED — HOLD WALL & AIM ACROSS FRONT'
            : inputMode === 'gamepad'
              ? 'FEET LOCKED — HOLD RB & AIM ACROSS FRONT'
              : 'FEET LOCKED — HOLD E & AIM ACROSS FRONT',
        glowColor: 0x38bdf8,
        glowTarget: 0.28,
      };
    case 'boulder':
      return {
        headline: 'SMASH WITH A BOULDER',
        subline:
          tutorial.statusHint ??
          (inputMode === 'touch'
            ? 'HOLD ROLL, STEER BIGGER & RELEASE!'
            : inputMode === 'gamepad'
              ? 'HOLD LT, ROLL BIG & RELEASE TO LAUNCH!'
              : 'HOLD RIGHT CLICK, AIM & RELEASE BIG!'),
        glowColor: 0xf97316,
        glowTarget: 0.3,
      };
  }
}

interface MoveRingVisual {
  group: THREE.Group;
  ringMat: THREE.MeshBasicMaterial;
  fillMat: THREE.MeshBasicMaterial;
  badgeSprite: THREE.Sprite;
  lastLabel: string;
}

function makeBadgeTexture(label: string, hit: boolean): THREE.CanvasTexture {
  const c = document.createElement('canvas');
  c.width = 160;
  c.height = 64;
  const ctx = c.getContext('2d')!;
  ctx.clearRect(0, 0, c.width, c.height);
  ctx.fillStyle = hit ? 'rgba(6, 78, 59, 0.92)' : 'rgba(15, 23, 42, 0.88)';
  ctx.beginPath();
  ctx.roundRect(8, 8, c.width - 16, c.height - 16, 14);
  ctx.fill();
  ctx.lineWidth = 4;
  ctx.strokeStyle = hit ? '#4ade80' : '#38bdf8';
  ctx.stroke();

  ctx.font = '800 28px system-ui, -apple-system, sans-serif';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillStyle = hit ? '#bbf7d0' : '#f8fafc';
  ctx.fillText(label, c.width * 0.5, c.height * 0.52);

  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.needsUpdate = true;
  return tex;
}

/**
 * Renders diegetic carved-snow How To Play instructions and Stage 0 movement targets.
 */
export class TutorialRenderer {
  readonly group = new THREE.Group();
  private readonly panelGeom: THREE.PlaneGeometry;
  private readonly panelMesh: THREE.Mesh;
  private readonly panelTex: THREE.DataTexture;
  private readonly panelUniforms: WordUniforms;

  private readonly ringsGroup = new THREE.Group();
  private readonly ringVisuals: MoveRingVisual[] = [];
  private readonly ringGeom = new THREE.RingGeometry(0.76, 1.05, 32);
  private readonly fillGeom = new THREE.CircleGeometry(0.76, 32);

  private cachedPromptKey = '';
  private currentPanelZ = 0;
  private lastDrapeEditSeq = -1;
  private lastDrapePanelZ = NaN;
  private currentGlow = 0;
  private pulseClock = 0;

  constructor() {
    this.group.name = 'SnowTutorialOverlay';
    this.group.visible = false;

    const texBytes = new Uint8Array(TEX_W * TEX_H * 4);
    this.panelTex = new THREE.DataTexture(texBytes, TEX_W, TEX_H, THREE.RGBAFormat);
    this.panelTex.flipY = true;
    this.panelTex.colorSpace = THREE.NoColorSpace;
    this.panelTex.anisotropy = 8;
    this.panelTex.wrapS = THREE.ClampToEdgeWrapping;
    this.panelTex.wrapT = THREE.ClampToEdgeWrapping;
    this.panelTex.minFilter = THREE.LinearMipmapLinearFilter;
    this.panelTex.magFilter = THREE.LinearFilter;
    this.panelTex.generateMipmaps = true;

    this.panelGeom = new THREE.PlaneGeometry(PANEL_W, PANEL_H, 48, 12);
    this.panelGeom.rotateX(-Math.PI * 0.5);
    this.panelGeom.rotateY(Math.PI);

    const { mat, uniforms } = createCarvedTextMaterial(this.panelTex, PANEL_W, PANEL_H, 0.36);
    this.panelUniforms = uniforms;
    this.panelMesh = new THREE.Mesh(this.panelGeom, mat);
    this.panelMesh.receiveShadow = true;
    this.panelMesh.castShadow = false;
    this.group.add(this.panelMesh);

    this.ringGeom.rotateX(-Math.PI * 0.5);
    this.fillGeom.rotateX(-Math.PI * 0.5);
    for (let i = 0; i < 4; i++) {
      const rg = new THREE.Group();
      const ringMat = new THREE.MeshBasicMaterial({
        color: 0x38bdf8,
        transparent: true,
        opacity: 0.92,
        side: THREE.DoubleSide,
        depthWrite: false,
      });
      const fillMat = new THREE.MeshBasicMaterial({
        color: 0x38bdf8,
        transparent: true,
        opacity: 0.22,
        side: THREE.DoubleSide,
        depthWrite: false,
      });
      const ringMesh = new THREE.Mesh(this.ringGeom, ringMat);
      const fillMesh = new THREE.Mesh(this.fillGeom, fillMat);
      const spriteMat = new THREE.SpriteMaterial({
        map: makeBadgeTexture('', false),
        transparent: true,
        depthTest: false,
      });
      const badgeSprite = new THREE.Sprite(spriteMat);
      badgeSprite.scale.set(1.5, 0.6, 1);
      badgeSprite.position.set(0, 0.65, 0);
      badgeSprite.renderOrder = 11;
      rg.add(fillMesh, ringMesh, badgeSprite);
      this.ringsGroup.add(rg);
      this.ringVisuals.push({ group: rg, ringMat, fillMat, badgeSprite, lastLabel: '' });
    }
    this.group.add(this.ringsGroup);
  }

  private drapePanel(field: SnowFieldSim, zPos: number): void {
    this.panelMesh.position.set(0, 0, zPos);
    const posAttr = this.panelGeom.getAttribute('position') as THREE.BufferAttribute;
    for (let i = 0; i < posAttr.count; i++) {
      const wx = posAttr.getX(i);
      const wz = zPos + posAttr.getZ(i);
      posAttr.setY(i, field.sampleHeightBilinear(wx, wz) + 0.018);
    }
    posAttr.needsUpdate = true;
    this.panelGeom.computeVertexNormals();
    this.panelGeom.computeBoundingBox();
    this.panelGeom.computeBoundingSphere();
  }

  sync(
    visible: boolean,
    tutorial: TutorialSim,
    field: SnowFieldSim,
    dt: number,
    inputMode: ActiveInputMode,
    sunDir?: THREE.Vector3,
    snowUniforms?: SnowShaderUniforms
  ): void {
    this.group.visible = visible;
    if (!visible) return;

    this.pulseClock += dt;
    const prompt = getPromptStrings(tutorial, inputMode);
    const key = `${prompt.headline}|${prompt.subline}`;
    if (key !== this.cachedPromptKey) {
      this.cachedPromptKey = key;
      writeCarvedSnowTextTexture(this.panelTex, prompt.headline, prompt.subline);
    }

    this.currentPanelZ = tutorial.celebrating && !tutorial.completed
      ? STAGE_PANEL_Z[tutorial.stageId]
      : STAGE_PANEL_Z[tutorial.stageId];

    if (field.editSeq !== this.lastDrapeEditSeq || this.currentPanelZ !== this.lastDrapePanelZ) {
      this.drapePanel(field, this.currentPanelZ);
      this.lastDrapeEditSeq = field.editSeq;
      this.lastDrapePanelZ = this.currentPanelZ;
    }

    if (sunDir) this.panelUniforms.uSunDir.value.copy(sunDir);
    if (snowUniforms) {
      this.panelUniforms.uPillowSize.value = snowUniforms.uPillowSize.value;
      this.panelUniforms.uPillowDepth.value = snowUniforms.uPillowDepth.value;
      this.panelUniforms.uSmallSize.value = snowUniforms.uSmallSize.value;
      this.panelUniforms.uSmallDepth.value = snowUniforms.uSmallDepth.value;
      this.panelUniforms.uSnowColor.value.copy(snowUniforms.uSnowColor.value);
      this.panelUniforms.uHollowTint.value.copy(snowUniforms.uHollowTint.value);
    }

    this.panelUniforms.uGlowColor.value.setHex(prompt.glowColor);
    this.currentGlow += (prompt.glowTarget - this.currentGlow) * Math.min(1, 10 * dt);
    this.panelUniforms.uGlow.value = this.currentGlow;

    const showRings = (tutorial.stageId === 'move' || tutorial.stageId === 'build') && !tutorial.celebrating && !tutorial.completed;
    this.ringsGroup.visible = showRings;
    if (showRings) {
      for (let i = 0; i < this.ringVisuals.length; i++) {
        const vis = this.ringVisuals[i];
        const tgt = tutorial.moveTargets[i];
        if (!tgt) {
          vis.group.visible = false;
          continue;
        }
        vis.group.visible = true;
        const groundY = field.sampleHeightBilinear(tgt.x, tgt.z);
        vis.group.position.set(tgt.x, groundY + 0.04, tgt.z);
        const pulse = tgt.hit ? 1.0 : 0.94 + 0.08 * Math.sin(this.pulseClock * 5.0 + i);
        vis.group.scale.set(pulse, 1, pulse);

        vis.ringMat.color.setHex(tgt.hit ? 0x22c55e : 0x38bdf8);
        vis.fillMat.color.setHex(tgt.hit ? 0x22c55e : 0x38bdf8);
        vis.fillMat.opacity = tgt.hit ? 0.34 : 0.18;

        const badgeKey = `${tgt.label}|${tgt.hit ? 1 : 0}`;
        if (badgeKey !== vis.lastLabel) {
          vis.lastLabel = badgeKey;
          const sm = vis.badgeSprite.material as THREE.SpriteMaterial;
          sm.map?.dispose();
          sm.map = makeBadgeTexture(tgt.hit ? 'OK!' : tgt.label, tgt.hit);
          sm.needsUpdate = true;
        }
      }
    }
  }
}
