import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { NodeIO } from '@gltf-transform/core';
import { ALL_EXTENSIONS, EXTMeshoptCompression } from '@gltf-transform/extensions';
import { meshopt, quantize, simplify } from '@gltf-transform/functions';
import { MeshoptDecoder, MeshoptEncoder, MeshoptSimplifier } from 'meshoptimizer';

const ROOT_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SRC_ROOT = 'Z:\\Snowbrawl\\building_textures\\uv_rows';
const OUT_DIR = path.join(ROOT_DIR, 'public', 'assets', 'buildings');
const UV_DIR = path.join(OUT_DIR, 'uv');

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

function stripEmbeddedTextures(doc) {
  for (const m of doc.getRoot().listMaterials()) {
    m.setBaseColorTexture(null);
    m.setNormalTexture(null);
    m.setMetallicRoughnessTexture(null);
    m.setEmissiveTexture(null);
    m.setOcclusionTexture(null);
  }
  for (const t of doc.getRoot().listTextures()) {
    t.dispose();
  }
}

const ROWS = [
  { src: 'north', dst: 'north' },
  { src: 'left_east', dst: 'east' },
  { src: 'right_west', dst: 'west' },
];

for (const { src, dst } of ROWS) {
  const srcPath = path.join(SRC_ROOT, src, `row_${src}_uv.glb`);

  // Full-resolution meshopt + quantized GLB (external WebP maps wired in runtime)
  const docFull = await io.read(srcPath);
  const fullBeforeTris = countDocTris(docFull);
  stripEmbeddedTextures(docFull);
  await docFull.transform(
    quantize(),
    meshopt({ encoder: MeshoptEncoder, level: 'medium' })
  );
  docFull.createExtension(EXTMeshoptCompression).setRequired(true);
  const fullOut = path.join(OUT_DIR, `row_${dst}_uv.glb`);
  await io.write(fullOut, docFull);
  const fullSize = fs.statSync(fullOut).size;
  if (fullSize >= 5 * 1024 * 1024) {
    throw new Error(`${path.basename(fullOut)} exceeds 5 MB (${fullSize} bytes)`);
  }
  console.log(
    `[uv-opt] ${path.basename(fullOut)}: ${fullBeforeTris.toLocaleString()} tris, ${(fullSize / 1024).toFixed(1)} KB`
  );

  // Mobile LOD simplified + quantized + meshopt GLB
  const docLod = await io.read(srcPath);
  stripEmbeddedTextures(docLod);
  await docLod.transform(
    simplify({ simplifier: MeshoptSimplifier, ratio: 0.45, error: 0.012 }),
    quantize(),
    meshopt({ encoder: MeshoptEncoder, level: 'medium' })
  );
  docLod.createExtension(EXTMeshoptCompression).setRequired(true);
  const lodOut = path.join(OUT_DIR, `row_${dst}_uv_lod.glb`);
  await io.write(lodOut, docLod);
  const lodAfterTris = countDocTris(docLod);
  const lodSize = fs.statSync(lodOut).size;
  if (lodSize >= 5 * 1024 * 1024) {
    throw new Error(`${path.basename(lodOut)} exceeds 5 MB (${lodSize} bytes)`);
  }
  console.log(
    `[uv-opt] ${path.basename(lodOut)}: ${fullBeforeTris.toLocaleString()} -> ${lodAfterTris.toLocaleString()} tris, ${(lodSize / 1024).toFixed(1)} KB`
  );
}

for (const file of fs.readdirSync(UV_DIR)) {
  const p = path.join(UV_DIR, file);
  const sz = fs.statSync(p).size;
  if (sz >= 5 * 1024 * 1024) {
    throw new Error(`${file} exceeds 5 MB (${sz} bytes)`);
  }
}
console.log('[uv-opt] All UV GLBs and WebP textures verified under 5 MB.');
