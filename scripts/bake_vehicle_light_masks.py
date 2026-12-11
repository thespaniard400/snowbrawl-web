"""Bake 512x512 RGBA UV light masks for all 7 SnowbrawlWeb vehicle GLBs.

Outputs:
  Z:/SnowbrawlWeb/public/assets/vehicles/masks/<name>_lights_mask.webp

Channels (linear 0..255):
  R: Front headlight lenses (plus amber corner/turn markers if part of cluster)
  G: Rear taillight / brake light lenses
  B: Primary emergency roof lightbar pod (car_police red side, car_firetruck red side)
  A: Secondary emergency roof lightbar pod encoded as (255 - 200*sirenB) so alpha is always >= 55
     (prevents libwebp A==0 RGB discarding & browser premultiplication; decode via (1.0 - a) * 255/200)

Usage:
  "C:/Program Files/Blender Foundation/Blender 3.0/blender.exe" --background --python Z:/SnowbrawlWeb/scripts/bake_vehicle_light_masks.py
"""
import json
import os
import shutil
import struct
import subprocess
import tempfile
import zlib
import bpy
import numpy as np
from mathutils import Vector

REPO_ROOT = r"Z:\SnowbrawlWeb"
VEHICLES_DIR = os.path.join(REPO_ROOT, "public", "assets", "vehicles")
SPECS_PATH = os.path.join(VEHICLES_DIR, "specs.json")
MASKS_DIR = os.path.join(VEHICLES_DIR, "masks")
TEX_SIZE = 512

# Per-model refinements anchored to specs.json (head_m, tail_m, size_m)
# Coordinates in Blender scaled car space:
#   X = lateral (symmetric around 0), Y = forward (+Y front, -Y rear), h = height above ground (0..size_m[2])
MODEL_OVERRIDES = {
    "car_blue": {
        "head_x_range": (0.48, 0.92),
        "head_h_range": (0.64, 1.02),
        "tail_x_range": (0.64, 1.04),
        "tail_h_range": (0.68, 1.02),
    },
    "car_firetruck": {
        "head_x_range": (0.58, 1.04),
        "head_h_range": (0.72, 1.04),
        "tail_x_range": (0.68, 1.06),
        "tail_h_range": (0.66, 1.06),
        "siren_y_range": (0.82, 1.52),
        "siren_h_range": (2.50, 2.78),
        "siren_x_min": 0.14,
    },
    "car_jeep_green": {
        "head_x_range": (0.40, 0.72),
        "head_h_range": (0.84, 1.24),
        "tail_x_range": (0.56, 0.86),
        "tail_h_range": (0.98, 1.38),
    },
    "car_pickup_orange": {
        "head_x_range": (0.42, 0.94),
        "head_h_range": (0.86, 1.20),
        "tail_x_range": (0.66, 1.00),
        "tail_h_range": (0.72, 1.16),
    },
    "car_police": {
        # Police headlights sit inboard (0.46..0.82) while outer amber corners sit at ~0.82..0.96
        "head_x_range": (0.44, 0.96),
        "head_h_range": (0.68, 1.00),
        "tail_x_range": (0.62, 0.92),
        "tail_h_range": (0.62, 0.98),
        "siren_y_range": (-0.48, 0.28),
        "siren_h_range": (2.08, 2.46),
        "siren_x_min": 0.14,
    },
    "car_red": {
        "head_x_range": (0.46, 0.84),
        "head_h_range": (0.58, 0.94),
        "tail_x_range": (0.64, 0.96),
        "tail_h_range": (0.72, 1.06),
    },
    "car_suv_yellow": {
        "head_x_range": (0.46, 1.02),
        "head_h_range": (0.70, 1.02),
        "tail_x_range": (0.62, 1.00),
        "tail_h_range": (0.64, 1.00),
    },
}


def unpack_glbs_for_blender(specs, tmp_dir):
    """Decompress meshopt/quantized GLBs and convert WebP baseColor textures to PNG for Blender 3.0."""
    names_json = json.dumps([s["name"] for s in specs])
    js = f"""
import fs from 'node:fs';
import path from 'node:path';
import {{ execFileSync }} from 'node:child_process';
import {{ NodeIO }} from '@gltf-transform/core';
import {{ ALL_EXTENSIONS }} from '@gltf-transform/extensions';
import {{ dequantize }} from '@gltf-transform/functions';
import {{ MeshoptDecoder }} from 'meshoptimizer';

await MeshoptDecoder.ready;
const io = new NodeIO()
  .registerExtensions(ALL_EXTENSIONS)
  .registerDependencies({{ 'meshopt.decoder': MeshoptDecoder }});

const names = {names_json};
const srcDir = {json.dumps(VEHICLES_DIR)};
const dstDir = {json.dumps(tmp_dir)};

for (const name of names) {{
  const doc = await io.read(path.join(srcDir, name + '.glb'));
  await doc.transform(dequantize());
  for (const mat of doc.getRoot().listMaterials()) {{
    const tex = mat.getBaseColorTexture();
    if (tex && tex.getImage()) {{
      const webp = path.join(dstDir, name + '_base.webp');
      const png = path.join(dstDir, name + '_base.png');
      fs.writeFileSync(webp, tex.getImage());
      execFileSync('ffmpeg', ['-y', '-loglevel', 'error', '-i', webp, png]);
      tex.setImage(fs.readFileSync(png));
      tex.setMimeType('image/png');
    }}
  }}
  for (const ext of doc.getRoot().listExtensionsUsed()) {{
    if (['EXT_meshopt_compression', 'KHR_mesh_quantization', 'EXT_texture_webp'].includes(ext.extensionName)) {{
      ext.dispose();
    }}
  }}
  await io.write(path.join(dstDir, name + '.glb'), doc);
}}
"""
    subprocess.run(
        ["node", "--input-type=module", "-e", js],
        cwd=REPO_ROOT,
        check=True,
    )


def rasterize_mesh_uv_buffers(mesh, mw, scale, size):
    """Rasterize triangle 3D positions (meters, z relative to z_min) and normals onto (size, size) UV grid."""
    uv_layer = mesh.uv_layers.active.data
    verts_w = [(mw @ v.co) * scale for v in mesh.vertices]
    z_min = min(p.z for p in verts_w)

    pos_buf = np.zeros((size, size, 3), dtype=np.float32)
    norm_buf = np.zeros((size, size, 3), dtype=np.float32)
    cov_buf = np.zeros((size, size), dtype=bool)

    rot3 = mw.to_3x3()

    def raster_tri(p0, p1, p2, uv0, uv1, uv2, n):
        # glTF UV (0,0) is top-left when flipY=false; Blender uv.y=0 is bottom-left
        x0, y0 = uv0.x * size, (1.0 - uv0.y) * size
        x1, y1 = uv1.x * size, (1.0 - uv1.y) * size
        x2, y2 = uv2.x * size, (1.0 - uv2.y) * size

        min_x = max(0, int(np.floor(min(x0, x1, x2))))
        max_x = min(size - 1, int(np.ceil(max(x0, x1, x2))))
        min_y = max(0, int(np.floor(min(y0, y1, y2))))
        max_y = min(size - 1, int(np.ceil(max(y0, y1, y2))))
        if min_x > max_x or min_y > max_y:
            return

        denom = (y1 - y2) * (x0 - x2) + (x2 - x1) * (y0 - y2)
        if abs(denom) < 1e-8:
            return

        xs = np.arange(min_x, max_x + 1, dtype=np.float32) + 0.5
        ys = np.arange(min_y, max_y + 1, dtype=np.float32) + 0.5
        gx, gy = np.meshgrid(xs, ys)

        w0 = ((y1 - y2) * (gx - x2) + (x2 - x1) * (gy - y2)) / denom
        w1 = ((y2 - y0) * (gx - x2) + (x0 - x2) * (gy - y2)) / denom
        w2 = 1.0 - w0 - w1

        eps = -0.02  # slight tolerance so boundary texels on shared edges are captured cleanly
        inside = (w0 >= eps) & (w1 >= eps) & (w2 >= eps)
        if not np.any(inside):
            return

        w0c = np.clip(w0[inside], 0.0, 1.0)
        w1c = np.clip(w1[inside], 0.0, 1.0)
        w2c = np.clip(w2[inside], 0.0, 1.0)
        wsum = w0c + w1c + w2c
        w0c /= wsum
        w1c /= wsum
        w2c /= wsum

        iy, ix = np.nonzero(inside)
        ry = min_y + iy
        rx = min_x + ix

        pos_buf[ry, rx, 0] = w0c * p0.x + w1c * p1.x + w2c * p2.x
        pos_buf[ry, rx, 1] = w0c * p0.y + w1c * p1.y + w2c * p2.y
        pos_buf[ry, rx, 2] = (w0c * p0.z + w1c * p1.z + w2c * p2.z) - z_min
        norm_buf[ry, rx, 0] = n.x
        norm_buf[ry, rx, 1] = n.y
        norm_buf[ry, rx, 2] = n.z
        cov_buf[ry, rx] = True

    for poly in mesh.polygons:
        n = (rot3 @ poly.normal).normalized()
        loops = poly.loop_indices
        v_ids = poly.vertices
        if len(v_ids) == 3:
            raster_tri(
                verts_w[v_ids[0]], verts_w[v_ids[1]], verts_w[v_ids[2]],
                uv_layer[loops[0]].uv, uv_layer[loops[1]].uv, uv_layer[loops[2]].uv,
                n,
            )
        else:
            for k in range(1, len(v_ids) - 1):
                raster_tri(
                    verts_w[v_ids[0]], verts_w[v_ids[k]], verts_w[v_ids[k + 1]],
                    uv_layer[loops[0]].uv, uv_layer[loops[k]].uv, uv_layer[loops[k + 1]].uv,
                    n,
                )

    return pos_buf, norm_buf, cov_buf


def dilate_within_island(mask_f32, valid_region, radius=1):
    """Dilate mask slightly without spilling across unrelated UV island margins."""
    out = mask_f32.copy()
    for _ in range(radius):
        padded = np.pad(out, 1, mode="constant", constant_values=0.0)
        nbr_max = np.maximum.reduce([
            padded[:-2, :-2], padded[:-2, 1:-1], padded[:-2, 2:],
            padded[1:-1, :-2], padded[1:-1, 1:-1], padded[1:-1, 2:],
            padded[2:, :-2], padded[2:, 1:-1], padded[2:, 2:],
        ])
        out = np.where(valid_region, np.maximum(out, nbr_max * 0.85), out)
    return out


def smoothstep(edge0, edge1, x):
    t = np.clip((x - edge0) / max(edge1 - edge0, 1e-6), 0.0, 1.0)
    return t * t * (3.0 - 2.0 * t)


def read_image_rgba(path, size=TEX_SIZE):
    """Read PNG/WebP as exact top-down (size, size, 4) uint8 RGBA via ffmpeg."""
    raw = subprocess.check_output([
        "ffmpeg", "-y", "-loglevel", "error",
        "-i", path,
        "-vf", f"scale={size}:{size}:flags=bilinear",
        "-f", "rawvideo", "-pix_fmt", "rgba", "pipe:1",
    ])
    return np.frombuffer(raw, dtype=np.uint8).reshape(size, size, 4)


def write_png_rgba(path, rgba_u8):
    """Write exact top-down (H, W, 4) uint8 RGBA PNG using pure stdlib zlib+struct."""
    h, w, c = rgba_u8.shape
    assert c == 4
    raw_rows = b"".join(b"\x00" + rgba_u8[y].tobytes() for y in range(h))

    def chunk(tag, data):
        return struct.pack(">I", len(data)) + tag + data + struct.pack(">I", zlib.crc32(tag + data) & 0xFFFFFFFF)

    ihdr = struct.pack(">IIBBBBB", w, h, 8, 6, 0, 0, 0)
    idat = zlib.compress(raw_rows, level=6)
    with open(path, "wb") as f:
        f.write(b"\x89PNG\r\n\x1a\n")
        f.write(chunk(b"IHDR", ihdr))
        f.write(chunk(b"IDAT", idat))
        f.write(chunk(b"IEND", b""))


def bake_model(spec, tmp_dir):
    name = spec["name"]
    ov = MODEL_OVERRIDES[name]
    s = spec["m_per_glb_unit"]
    hm = spec["head_m"]
    tm = spec["tail_m"]

    bpy.ops.wm.read_factory_settings(use_empty=True)
    bpy.ops.import_scene.gltf(filepath=os.path.join(tmp_dir, f"{name}.glb"))
    obj = [o for o in bpy.context.scene.objects if o.type == "MESH"][0]
    mesh = obj.data
    mw = obj.matrix_world

    pos_buf, norm_buf, cov_buf = rasterize_mesh_uv_buffers(mesh, mw, s, TEX_SIZE)

    base_rgba = read_image_rgba(os.path.join(tmp_dir, f"{name}_base.png"), TEX_SIZE)
    rgb = base_rgba[:, :, :3].astype(np.float32) / 255.0

    r = rgb[:, :, 0]
    g = rgb[:, :, 1]
    b = rgb[:, :, 2]
    lum = 0.299 * r + 0.587 * g + 0.114 * b
    max_c = np.maximum(np.maximum(r, g), b)
    min_c = np.minimum(np.minimum(r, g), b)
    sat = (max_c - min_c) / np.maximum(max_c, 1e-4)

    px = pos_buf[:, :, 0]
    py = pos_buf[:, :, 1]
    ph = pos_buf[:, :, 2]
    nx = norm_buf[:, :, 0]
    ny = norm_buf[:, :, 1]
    nz = norm_buf[:, :, 2]
    ax = np.abs(px)

    # --- R: Front Headlights ---
    hx0, hx1 = ov["head_x_range"]
    hh0, hh1 = ov["head_h_range"]
    head_y_min = hm[0] - ov.get("head_y_depth", 0.30)
    head_geom = (
        cov_buf
        & (py > head_y_min)
        & (ny > 0.35)
        & (nz < 0.65)
        & (ax >= hx0) & (ax <= hx1)
        & (ph >= hh0) & (ph <= hh1)
    )
    # Lens appearance: bright warm-white/yellow lens OR amber turn/headlight marker (avoid dark grille/tires & grey chrome)
    is_bright_lens = (lum > 0.56) & (r > 0.55) & (g > 0.45) & (r >= b * 0.90)
    is_amber_lens = (r > 0.48) & (g > 0.22) & (b < 0.28) & (r > b * 1.7)
    if name == "car_firetruck":
        # Exclude grey/silver chrome headlight bezel around the bright lens (low saturation mid-grey)
        is_bright_lens = is_bright_lens & ((lum > 0.68) | (sat > 0.18))
    if name == "car_suv_yellow":
        # Yellow SUV paint is saturated yellow; headlights are bright pale-cream/white or outer amber
        is_bright_lens = (lum > 0.68) & (b > 0.42)
        is_amber_lens = (r > 0.55) & (g > 0.20) & (g < 0.48) & (b < 0.22)
    head_raw = (head_geom & (is_bright_lens | is_amber_lens)).astype(np.float32)
    head_mask = dilate_within_island(head_raw, head_geom, radius=1)

    # --- G: Rear Taillights / Brake lights ---
    tx0, tx1 = ov["tail_x_range"]
    th0, th1 = ov["tail_h_range"]
    tail_y_max = tm[0] + ov.get("tail_y_depth", 0.30)
    tail_geom = (
        cov_buf
        & (py < tail_y_max)
        & (ny < -0.35)
        & (nz < 0.65)
        & (ax >= tx0) & (ax <= tx1)
        & (ph >= th0) & (ph <= th1)
    )
    if name == "car_red":
        # Tight lens cluster box (avoids red body paint surrounding the bezel)
        tail_lens = (lum > 0.22) & ((r > b * 1.4) | (lum > 0.52))
    elif name == "car_pickup_orange":
        # Pale/clear-orange taillight lens housing inside dark/orange tailgate
        tail_lens = (lum > 0.36) & ~((r > 0.42) & (g > 0.22) & (b < 0.22) & (sat > 0.45) & (lum < 0.50))
    else:
        # Red / orange-red / amber taillight lenses
        tail_lens = (r > 0.36) & (r > b * 1.35) & (lum > 0.16)
    tail_raw = (tail_geom & tail_lens).astype(np.float32)
    tail_mask = dilate_within_island(tail_raw, tail_geom, radius=1)

    # --- B & A: Emergency Roof Lightbars (car_police & car_firetruck only) ---
    siren_a = np.zeros((TEX_SIZE, TEX_SIZE), dtype=np.float32)  # channel B: primary red
    siren_b = np.zeros((TEX_SIZE, TEX_SIZE), dtype=np.float32)  # channel A: secondary blue / amber-white

    if name in ("car_police", "car_firetruck"):
        sy0, sy1 = ov["siren_y_range"]
        sh0, sh1 = ov["siren_h_range"]
        sx_min = ov["siren_x_min"]
        siren_geom = (
            cov_buf
            & (py >= sy0) & (py <= sy1)
            & (ph >= sh0) & (ph <= sh1)
            & (ax >= sx_min)
        )
        if name == "car_police":
            # Left pod (x < 0) = vivid red -> B, Right pod (x > 0) = vivid blue -> A
            red_pod = siren_geom & (px < -sx_min) & (r > 0.38) & (r > b * 1.25)
            blue_pod = siren_geom & (px > sx_min) & (b > 0.36) & (b > r * 1.25)
            siren_a = dilate_within_island(red_pod.astype(np.float32), siren_geom & (px < 0), radius=1)
            siren_b = dilate_within_island(blue_pod.astype(np.float32), siren_geom & (px > 0), radius=1)
        else:
            # Firetruck cab roof lightbar: left pod (x < 0) -> B (red), right pod (x > 0) -> A (amber/white)
            left_pod = siren_geom & (px < -sx_min) & (lum > 0.18)
            right_pod = siren_geom & (px > sx_min) & (lum > 0.18)
            siren_a = dilate_within_island(left_pod.astype(np.float32), siren_geom & (px < 0), radius=1)
            siren_b = dilate_within_island(right_pod.astype(np.float32), siren_geom & (px > 0), radius=1)

    # Encode A as (255 - siren_b * 200) so A is ALWAYS >= 55 across the whole texture.
    # This prevents libwebp (which discards RGB under A==0) and browser premultiplication
    # from ever zeroing out R/G/B headlight/taillight channels while keeping A linear.
    alpha_encoded = 255.0 - np.clip(siren_b, 0.0, 1.0) * 200.0
    rgba = np.stack([
        np.clip(head_mask * 255.0, 0, 255).astype(np.uint8),
        np.clip(tail_mask * 255.0, 0, 255).astype(np.uint8),
        np.clip(siren_a * 255.0, 0, 255).astype(np.uint8),
        np.clip(alpha_encoded, 55, 255).astype(np.uint8),
    ], axis=-1)

    os.makedirs(MASKS_DIR, exist_ok=True)
    png_path = os.path.join(tmp_dir, f"{name}_lights_mask.png")
    webp_path = os.path.join(MASKS_DIR, f"{name}_lights_mask.webp")
    write_png_rgba(png_path, rgba)

    # Convert via ffmpeg libwebp with lossless=1 so all 4 RGBA channels (especially A!) are preserved exactly
    subprocess.run(
        [
            "ffmpeg", "-y", "-loglevel", "error",
            "-i", png_path,
            "-c:v", "libwebp",
            "-lossless", "1",
            "-pix_fmt", "rgba",
            webp_path,
        ],
        check=True,
    )

    # Verify decoded WebP channels round-trip cleanly (including A channel!)
    dec = read_image_rgba(webp_path, TEX_SIZE)
    dec_siren_b = (255 - dec[:, :, 3].astype(np.int16))
    counts = [
        int((dec[:, :, 0] > 16).sum()),
        int((dec[:, :, 1] > 16).sum()),
        int((dec[:, :, 2] > 16).sum()),
        int((dec_siren_b > 16).sum()),
    ]
    max_diff = int(np.abs(dec.astype(np.int16) - rgba.astype(np.int16)).max())
    kb = os.path.getsize(webp_path) / 1024.0
    print(
        f"[mask] {name:18s} -> {os.path.basename(webp_path)} ({kb:.1f} KB) "
        f"px[Head(R)={counts[0]:4d}, Tail(G)={counts[1]:4d}, SirenA(B)={counts[2]:4d}, SirenB(A)={counts[3]:4d}] max_diff={max_diff}"
    )

    # Render debug visualization overlay on 2D UV for visual verification in tmp_dir
    dbg = rgb.copy()
    dbg[:, :, 0] = np.clip(dbg[:, :, 0] * 0.4 + head_mask * 0.8 + siren_a * 0.8, 0, 1)
    dbg[:, :, 1] = np.clip(dbg[:, :, 1] * 0.4 + tail_mask * 0.8 + head_mask * 0.4, 0, 1)
    dbg[:, :, 2] = np.clip(dbg[:, :, 2] * 0.4 + siren_b * 0.9, 0, 1)
    dbg_rgba = np.concatenate([
        (dbg * 255).astype(np.uint8),
        np.full((TEX_SIZE, TEX_SIZE, 1), 255, dtype=np.uint8),
    ], axis=-1)
    write_png_rgba(os.path.join(tmp_dir, f"{name}_uv_overlay.png"), dbg_rgba)


def main():
    with open(SPECS_PATH, "r", encoding="utf-8") as f:
        specs = json.load(f)

    tmp_dir = os.path.join(tempfile.gettempdir(), "sb_cars_bake")
    if os.path.exists(tmp_dir):
        shutil.rmtree(tmp_dir)
    os.makedirs(tmp_dir, exist_ok=True)

    unpack_glbs_for_blender(specs, tmp_dir)
    for spec in specs:
        bake_model(spec, tmp_dir)
    print(f"[mask] Debug overlays written to {tmp_dir}")


if __name__ == "__main__":
    main()
