import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { NodeIO } from '@gltf-transform/core';
import { ALL_EXTENSIONS, EXTMeshoptCompression } from '@gltf-transform/extensions';
import { meshopt, quantize, simplify, weld } from '@gltf-transform/functions';
import { MeshoptDecoder, MeshoptEncoder, MeshoptSimplifier } from 'meshoptimizer';

const ROOT_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const ASSETS_DIR = path.join(ROOT_DIR, 'public', 'assets');

await MeshoptDecoder.ready;
await MeshoptEncoder.ready;
await MeshoptSimplifier.ready;

const io = new NodeIO()
  .registerExtensions(ALL_EXTENSIONS)
  .registerDependencies({
    'meshopt.decoder': MeshoptDecoder,
    'meshopt.encoder': MeshoptEncoder,
  });

function countDocTris(doc) {
  let tris = 0;
  for (const m of doc.getRoot().listMeshes()) {
    for (const p of m.listPrimitives()) {
      const idx = p.getIndices();
      if (idx) {
        tris += Math.round(idx.getCount() / 3);
      } else {
        const pos = p.getAttribute('POSITION');
        if (pos) tris += Math.round(pos.getCount() / 3);
      }
    }
  }
  return tris;
}

function logSummary(label, srcPath, dstPath, beforeTris, afterTris) {
  const beforeKb = (fs.statSync(srcPath).size / 1024).toFixed(1);
  const afterKb = (fs.statSync(dstPath).size / 1024).toFixed(1);
  console.log(
    `[lods] ${label}: ${beforeTris.toLocaleString()} -> ${afterTris.toLocaleString()} tris (${beforeKb} KB -> ${afterKb} KB)`
  );
}

async function buildVehicleLods() {
  const dir = path.join(ASSETS_DIR, 'vehicles');
  const files = fs
    .readdirSync(dir)
    .filter((f) => f.startsWith('car_') && f.endsWith('.glb') && !f.endsWith('_lod.glb'))
    .sort();

  for (const file of files) {
    const srcPath = path.join(dir, file);
    const dstPath = path.join(dir, file.replace('.glb', '_lod.glb'));
    const doc = await io.read(srcPath);
    const beforeTris = countDocTris(doc);

    await doc.transform(
      weld({ tolerance: 0.0001 }),
      simplify({ simplifier: MeshoptSimplifier, ratio: 0.2, error: 0.015 }),
      quantize(),
      meshopt({ encoder: MeshoptEncoder, level: 'medium' })
    );
    doc.createExtension(EXTMeshoptCompression).setRequired(true);

    await io.write(dstPath, doc);
    const afterTris = countDocTris(doc);
    logSummary(`vehicles/${path.basename(dstPath)}`, srcPath, dstPath, beforeTris, afterTris);
  }
}

async function buildCrowdKidLod() {
  const dir = path.join(ASSETS_DIR, 'characters');
  const srcPath = path.join(dir, 'kid.glb');
  const dstPath = path.join(dir, 'kid_lod.glb');
  const doc = await io.read(srcPath);
  const beforeTris = countDocTris(doc);

  // Do NOT weld across seams so COLOR_0 coat-tint alpha boundary & JOINTS_0/WEIGHTS_0 skinning stay crisp
  await doc.transform(
    simplify({ simplifier: MeshoptSimplifier, ratio: 0.18, error: 0.02, lockBorder: false }),
    quantize(),
    meshopt({ encoder: MeshoptEncoder, level: 'medium' })
  );
  doc.createExtension(EXTMeshoptCompression).setRequired(true);

  const skins = doc.getRoot().listSkins();
  const anims = doc.getRoot().listAnimations();
  let hasColor0 = false;
  let hasJoints0 = false;
  let hasWeights0 = false;
  for (const m of doc.getRoot().listMeshes()) {
    for (const p of m.listPrimitives()) {
      if (p.getAttribute('COLOR_0')) hasColor0 = true;
      if (p.getAttribute('JOINTS_0')) hasJoints0 = true;
      if (p.getAttribute('WEIGHTS_0')) hasWeights0 = true;
    }
  }
  if (skins.length !== 1 || anims.length < 9 || !hasColor0 || !hasJoints0 || !hasWeights0) {
    throw new Error(
      `kid_lod.glb verification failed: skins=${skins.length}, anims=${anims.length}, COLOR_0=${hasColor0}, JOINTS_0=${hasJoints0}, WEIGHTS_0=${hasWeights0}`
    );
  }

  await io.write(dstPath, doc);
  const afterTris = countDocTris(doc);
  logSummary('characters/kid_lod.glb', srcPath, dstPath, beforeTris, afterTris);
}

async function buildBuildingLods() {
  const dir = path.join(ASSETS_DIR, 'buildings');
  const configs = [
    { file: 'row_west_v.glb', ratio: 0.35, error: 0.015 },
    { file: 'row_east_v.glb', ratio: 0.35, error: 0.015 },
    { file: 'row_north_v.glb', ratio: 0.35, error: 0.015 },
    { file: 'row_ncorner_v.glb', ratio: 0.2, error: 0.025 },
    { file: 'row_nwcorner_v.glb', ratio: 0.2, error: 0.025 },
    { file: 'strip_main_street.glb', ratio: 0.22, error: 0.025 },
  ];

  for (const cfg of configs) {
    const srcPath = path.join(dir, cfg.file);
    const dstPath = path.join(dir, cfg.file.replace('.glb', '_lod.glb'));
    const doc = await io.read(srcPath);
    const beforeTris = countDocTris(doc);
    const beforeMats = doc.getRoot().listMaterials().map((m) => m.getName()).filter(Boolean);

    await doc.transform(
      simplify({ simplifier: MeshoptSimplifier, ratio: cfg.ratio, error: cfg.error }),
      quantize(),
      meshopt({ encoder: MeshoptEncoder, level: 'medium' })
    );
    doc.createExtension(EXTMeshoptCompression).setRequired(true);

    const afterMats = doc.getRoot().listMaterials().map((m) => m.getName()).filter(Boolean);
    let hasColor0 = false;
    for (const m of doc.getRoot().listMeshes()) {
      for (const p of m.listPrimitives()) {
        if (p.getAttribute('COLOR_0')) hasColor0 = true;
      }
    }
    if (!hasColor0 || afterMats.length !== beforeMats.length) {
      throw new Error(
        `${path.basename(dstPath)} verification failed: hasColor0=${hasColor0}, mats ${beforeMats.length} -> ${afterMats.length}`
      );
    }

    await io.write(dstPath, doc);
    const afterTris = countDocTris(doc);
    logSummary(`buildings/${path.basename(dstPath)}`, srcPath, dstPath, beforeTris, afterTris);
  }
}

async function buildPropLods() {
  const dir = path.join(ASSETS_DIR, 'props');
  const srcPath = path.join(dir, 'lamppost_festive.glb');
  if (!fs.existsSync(srcPath)) return;
  const dstPath = path.join(dir, 'lamppost_festive_lod.glb');
  const doc = await io.read(srcPath);
  const beforeTris = countDocTris(doc);

  await doc.transform(
    simplify({ simplifier: MeshoptSimplifier, ratio: 0.48, error: 0.015 }),
    quantize(),
    meshopt({ encoder: MeshoptEncoder, level: 'medium' })
  );
  doc.createExtension(EXTMeshoptCompression).setRequired(true);

  await io.write(dstPath, doc);
  const afterTris = countDocTris(doc);
  logSummary(`props/${path.basename(dstPath)}`, srcPath, dstPath, beforeTris, afterTris);
}

await buildVehicleLods();
await buildCrowdKidLod();
await buildBuildingLods();
await buildPropLods();
console.log('[lods] All mobile LODs built cleanly.');
