import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { NodeIO } from '@gltf-transform/core';
import { ALL_EXTENSIONS, EXTMeshoptCompression, EXTTextureWebP } from '@gltf-transform/extensions';
import { meshopt, quantize } from '@gltf-transform/functions';
import { MeshoptEncoder, MeshoptDecoder } from 'meshoptimizer';

const ART_ROOT = 'Z:/Snowbrawl/Art';
const HARNESS_ROOT = 'Z:/Snowbrawl/harness';
const OUT_ROOT = path.resolve('public/assets');
const BLENDER_EXE = 'C:/Program Files/Blender Foundation/Blender 3.0/blender.exe';
const MAX_FILE_BYTES = 10 * 1024 * 1024; // 10 MiB hard guard (Cloudflare Pages limit is 25 MiB)

await MeshoptEncoder.ready;
await MeshoptDecoder.ready;

const io = new NodeIO()
  .registerExtensions(ALL_EXTENSIONS)
  .registerDependencies({
    'meshopt.decoder': MeshoptDecoder,
    'meshopt.encoder': MeshoptEncoder,
  });

function ensureDir(dir) {
  fs.mkdirSync(dir, { recursive: true });
}

function convertImageToWebp(srcPath, dstPath, { maxSize = 1024, quality = 85, lossless = false } = {}) {
  ensureDir(path.dirname(dstPath));
  const args = ['-y', '-loglevel', 'error', '-i', srcPath];
  if (maxSize > 0) {
    args.push('-vf', `scale='min(${maxSize},iw)':'min(${maxSize},ih)':force_original_aspect_ratio=decrease`);
  }
  args.push('-c:v', 'libwebp');
  if (lossless) {
    args.push('-lossless', '1');
  } else {
    args.push('-quality', String(quality));
  }
  args.push(dstPath);
  execFileSync('ffmpeg', args, { stdio: 'inherit' });
}

function compressGlbTexturesWithFfmpeg(doc, { maxSize = 1024, quality = 85 } = {}) {
  const textures = doc.getRoot().listTextures();
  if (textures.length === 0) return;

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sb_tex_'));
  try {
    let idx = 0;
    for (const tex of textures) {
      const bytes = tex.getImage();
      if (!bytes) continue;
      const mime = tex.getMimeType();
      const ext = mime === 'image/jpeg' ? '.jpg' : mime === 'image/webp' ? '.webp' : '.png';
      const inFile = path.join(tmpDir, `in_${idx}${ext}`);
      const outFile = path.join(tmpDir, `out_${idx}.webp`);
      idx++;
      fs.writeFileSync(inFile, bytes);
      convertImageToWebp(inFile, outFile, { maxSize, quality });
      tex.setImage(fs.readFileSync(outFile));
      tex.setMimeType('image/webp');
      const uri = tex.getURI();
      if (uri) {
        tex.setURI(uri.replace(/\.\w+$/, '.webp'));
      }
    }
    doc.createExtension(EXTTextureWebP).setRequired(false);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

async function optimizeGlb(srcPath, dstPath, { compressTextures = true, maxTex = 1024, useMeshopt = true, verify } = {}) {
  ensureDir(path.dirname(dstPath));
  const doc = await io.read(srcPath);

  if (compressTextures) {
    compressGlbTexturesWithFfmpeg(doc, { maxSize: maxTex, quality: 85 });
  }

  if (useMeshopt) {
    await doc.transform(
      quantize(),
      meshopt({ encoder: MeshoptEncoder, level: 'medium' })
    );
    doc.createExtension(EXTMeshoptCompression).setRequired(true);
  }

  if (verify) {
    verify(doc, srcPath);
  }

  await io.write(dstPath, doc);
}

async function buildCharacters() {
  const charOut = path.join(OUT_ROOT, 'characters');
  ensureDir(charOut);
  const rawKid = path.join(charOut, 'kid.glb');
  const rawSanta = path.join(charOut, 'santa.glb');
  const rawReindeer = path.join(charOut, 'reindeer.glb');

  if (!fs.existsSync(rawKid) || !fs.existsSync(rawSanta) || !fs.existsSync(rawReindeer) || process.argv.includes('--reconvert-fbx')) {
    console.log('[assets] Running Blender 3.0 FBX -> GLB character conversion...');
    execFileSync(BLENDER_EXE, ['--background', '--python', path.resolve('scripts/convert_characters.py')], {
      stdio: 'inherit',
    });
  }

  const verifyKid = (doc) => {
    const meshes = doc.getRoot().listMeshes();
    const anims = doc.getRoot().listAnimations().map((a) => a.getName());
    let hasColor0 = false;
    for (const m of meshes) {
      for (const p of m.listPrimitives()) {
        if (p.getAttribute('COLOR_0')) hasColor0 = true;
      }
    }
    if (!hasColor0) throw new Error('kid.glb lost COLOR_0 attribute during optimization!');
    if (anims.length < 9) throw new Error(`kid.glb expected 9 animations, got ${anims.length}: ${anims.join(', ')}`);
  };

  for (const [name, fn] of [
    ['kid.glb', verifyKid],
    ['santa.glb', null],
    ['reindeer.glb', null],
  ]) {
    const target = path.join(charOut, name);
    const tmp = target + '.tmp.glb';
    await optimizeGlb(target, tmp, { maxTex: 1024, useMeshopt: true, verify: fn });
    fs.renameSync(tmp, target);
  }

  await optimizeGlb(
    path.join(ART_ROOT, 'Props/sleigh/export/sleigh_tris_tex.glb'),
    path.join(charOut, 'sleigh.glb'),
    { maxTex: 1024, useMeshopt: true }
  );
}

async function buildRoads() {
  const roadDir = path.join(OUT_ROOT, 'roads');
  const texDir = path.join(roadDir, 'tex');
  ensureDir(texDir);

  for (const name of ['ROAD_STRAIGHT', 'ROAD_INTERSECTION', 'PAVERS', 'CURB', 'SNOW']) {
    await optimizeGlb(
      path.join(ART_ROOT, `Town/roads/ue/${name}.glb`),
      path.join(roadDir, `${name}.glb`),
      { compressTextures: false, useMeshopt: true }
    );
  }

  for (const surf of ['ROAD_STRAIGHT', 'ROAD_INTERSECTION', 'PAVERS', 'CURB']) {
    for (const map of ['basecolor', 'roughness', 'normal']) {
      convertImageToWebp(
        path.join(ART_ROOT, `Town/roads/tex/detail/${surf}_${map}.png`),
        path.join(texDir, `${surf}_${map}.webp`),
        { maxSize: 1024, quality: map === 'basecolor' ? 85 : 90 }
      );
    }
  }
}

async function buildProceduralBuildings() {
  const bldDir = path.join(OUT_ROOT, 'buildings');
  const texDir = path.join(bldDir, 'tex');
  ensureDir(texDir);

  // Only the 5 Victorian procedural row GLBs (hero buildings are intentionally ignored)
  const rows = [
    'row_west_v.glb',
    'row_east_v.glb',
    'row_north_v.glb',
    'row_ncorner_v.glb',
    'row_nwcorner_v.glb',
  ];

  const verifyBuilding = (doc, srcPath) => {
    const mats = doc.getRoot().listMaterials().map((m) => m.getName());
    if (mats.length < 3) {
      throw new Error(`${srcPath}: expected multiple named material slots, found ${mats.join(', ')}`);
    }
    let hasColor0 = false;
    for (const mesh of doc.getRoot().listMeshes()) {
      for (const prim of mesh.listPrimitives()) {
        if (prim.getAttribute('COLOR_0')) hasColor0 = true;
      }
    }
    if (!hasColor0) {
      throw new Error(`${srcPath}: missing COLOR_0 vertex colors!`);
    }
  };

  for (const file of rows) {
    await optimizeGlb(
      path.join(ART_ROOT, `Buildings/procedural/ue/${file}`),
      path.join(bldDir, file),
      { compressTextures: false, useMeshopt: true, verify: verifyBuilding }
    );
  }

  const allSpecs = JSON.parse(fs.readFileSync(path.join(ART_ROOT, 'Buildings/procedural/ue/specs.json'), 'utf8'));
  const rowSpecs = allSpecs.filter((s) => rows.includes(path.basename(s.glb)));
  fs.writeFileSync(path.join(bldDir, 'specs.json'), JSON.stringify(rowSpecs, null, 2));

  const texSets = ['brick', 'siding', 'plaster', 'stone', 'wood', 'timber', 'capstone', 'shingle', 'window', 'flat'];
  for (const set of texSets) {
    for (const kind of ['mask', 'normal']) {
      const src = path.join(ART_ROOT, `Buildings/procedural/tex/${set}_${kind}.png`);
      if (!fs.existsSync(src)) continue;
      convertImageToWebp(src, path.join(texDir, `${set}_${kind}.webp`), {
        maxSize: set === 'flat' || set === 'window' ? 256 : 512,
        quality: 88,
      });
    }
  }
  convertImageToWebp(
    path.join(ART_ROOT, 'Buildings/procedural/tex/sign_atlas.png'),
    path.join(texDir, 'sign_atlas.webp'),
    { maxSize: 1024, quality: 90 }
  );
}

async function buildVehicles() {
  const vehDir = path.join(OUT_ROOT, 'vehicles');
  ensureDir(vehDir);
  const rawSpecs = JSON.parse(fs.readFileSync(path.join(HARNESS_ROOT, 'ue_python/vehicle_specs.json'), 'utf8'));
  const outSpecs = [];

  for (const spec of rawSpecs) {
    await optimizeGlb(
      path.join(ART_ROOT, `Vehicles/final/${spec.name}/model.glb`),
      path.join(vehDir, `${spec.name}.glb`),
      { maxTex: 512, useMeshopt: true }
    );
    outSpecs.push({
      name: spec.name,
      m_per_glb_unit: +(spec.uu_per_glb_unit / 100.0).toFixed(4),
      size_m: spec.size_uu.map((v) => +(v / 100.0).toFixed(4)),
      head_m: spec.head.map((v) => +(v / 100.0).toFixed(4)),
      tail_m: spec.tail.map((v) => +(v / 100.0).toFixed(4)),
    });
  }
  fs.writeFileSync(path.join(vehDir, 'specs.json'), JSON.stringify(outSpecs, null, 2));
}

function buildUi() {
  const uiDir = path.join(OUT_ROOT, 'ui');
  const snowTextDir = path.join(uiDir, 'snow_text');
  ensureDir(snowTextDir);

  const srcSnowText = path.join(ART_ROOT, 'UI/SnowText');
  for (const f of fs.readdirSync(srcSnowText)) {
    if (f.endsWith('.png')) {
      const base = f.replace(/\.png$/i, '.webp');
      convertImageToWebp(path.join(srcSnowText, f), path.join(snowTextDir, base), {
        maxSize: 1024,
        lossless: true,
      });
    } else if (f === 'snow_text.json') {
      fs.copyFileSync(path.join(srcSnowText, f), path.join(snowTextDir, f));
    }
  }

  convertImageToWebp(
    path.join(ART_ROOT, 'UI/Lobby/T_LobbyArrow.png'),
    path.join(uiDir, 'T_LobbyArrow.webp'),
    { maxSize: 512, lossless: true }
  );
}

function buildAudio() {
  const srcDir = path.join(ART_ROOT, 'Audio/SFX');
  const outDir = path.join(OUT_ROOT, 'audio');
  ensureDir(outDir);
  const manifest = {};

  const files = fs.readdirSync(srcDir).filter((f) => f.endsWith('.wav')).sort();
  for (const f of files) {
    const outName = f.replace(/\.wav$/i, '.mp3');
    const srcPath = path.join(srcDir, f);
    const dstPath = path.join(outDir, outName);
    execFileSync(
      'ffmpeg',
      ['-y', '-loglevel', 'error', '-i', srcPath, '-ac', '1', '-ar', '44100', '-b:a', '96k', dstPath],
      { stdio: 'inherit' }
    );
    const key = f.replace(/_\d+\.wav$/i, '');
    if (!manifest[key]) manifest[key] = [];
    manifest[key].push(outName);
  }
  fs.writeFileSync(path.join(outDir, 'manifest.json'), JSON.stringify(manifest, null, 2));
}

function reportSizes() {
  const categories = {};
  let total = 0;
  let count = 0;

  function walk(dir, topCat) {
    for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, ent.name);
      if (ent.isDirectory()) {
        walk(full, topCat || ent.name);
      } else {
        const size = fs.statSync(full).size;
        if (size > MAX_FILE_BYTES) {
          throw new Error(`File exceeds ${(MAX_FILE_BYTES / 1048576).toFixed(1)} MiB limit: ${full} (${(size / 1048576).toFixed(2)} MiB)`);
        }
        const cat = topCat || 'root';
        if (!categories[cat]) categories[cat] = { files: 0, bytes: 0, maxFile: '', maxBytes: 0 };
        categories[cat].files++;
        categories[cat].bytes += size;
        if (size > categories[cat].maxBytes) {
          categories[cat].maxBytes = size;
          categories[cat].maxFile = ent.name;
        }
        total += size;
        count++;
      }
    }
  }

  walk(OUT_ROOT, null);
  console.log('\n=== Web Asset Bundle Summary ===');
  for (const [cat, info] of Object.entries(categories)) {
    console.log(
      `  ${cat.padEnd(12)} ${String(info.files).padStart(3)} files  ${(info.bytes / 1048576).toFixed(2).padStart(6)} MiB  (largest: ${info.maxFile} ${(info.maxBytes / 1024).toFixed(0)} KB)`
    );
  }
  console.log(`  TOTAL       ${String(count).padStart(3)} files  ${(total / 1048576).toFixed(2).padStart(6)} MiB\n`);
}

const onlyCharacters = process.argv.includes('--only-characters');
console.log(onlyCharacters ? '[assets] Rebuilding character GLBs only...' : '[assets] Building web assets from Z:\\Snowbrawl\\Art...');
await buildCharacters();
if (!onlyCharacters) {
  await buildRoads();
  await buildProceduralBuildings();
  await buildVehicles();
  buildUi();
  buildAudio();
}
reportSizes();
