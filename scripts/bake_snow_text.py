"""Bake organic snow-carved depth + normal maps for Snow Menu words (public/assets/ui/snow_text/*.webp).

Encodes linear channels in 512px-tall textures (fuller rounded strokes, broad soft snow shoulder,
gentle curved inner walls, and luminous cupped floor):
  R, G = tangent-space normal xy (0.5 = flat) of combined broad snow shoulder + carved wall & cupped floor
  B    = recessed cavity depth: 0.0 = undisturbed snow & outer shoulder, 1.0 = deepest cupped letter floor
  A    = smooth opacity covering carved cavity AND broad outer snow shoulder (4 px border cleared)
"""
import hashlib
import json
import os

import numpy as np
from PIL import Image, ImageDraw, ImageFont

FONT_CANDIDATES = [
    "C:/Windows/Fonts/ARLRDBD.TTF",   # Arial Rounded MT Bold (if installed)
    "C:/Windows/Fonts/arlrdbd.ttf",
    "C:/Program Files/Epic Games/UE_5.8/Engine/Content/Slate/Fonts/Roboto-Medium.ttf",
    "C:/Program Files/Epic Games/UE_5.8/Engine/Content/Slate/Fonts/Roboto-Bold.ttf",
    "C:/Program Files/Epic Games/UE_5.8/Engine/Content/Slate/Fonts/Roboto-Black.ttf",
    "C:/Windows/Fonts/segoeuib.ttf",
]
OUT_DIR = "Z:/SnowbrawlWeb/public/assets/ui/snow_text"
META_PATH = os.path.join(OUT_DIR, "snow_text.json")

TEX_H = 512
# (key, text, tex_w, target_px, y_stretch, center_ink_y, is_title)
WORDS = [
    ("SnowBrawl", "SnowBrawl", 2048, 404, 1.13, True, True),
    ("Story", "Story", 1024, 352, 1.02, False, False),
    ("Versus", "Versus", 1536, 352, 1.02, False, False),
    ("HowToPlay", "How To Play", 2304, 352, 1.02, False, False),
    ("Settings", "Settings", 1792, 352, 1.02, False, False),
    ("InviteHost", "Invite / Host", 2304, 300, 1.02, False, False),
]


def resolve_font_path() -> str:
    for path in FONT_CANDIDATES:
        if os.path.exists(path):
            print(f"[snowtext] using font: {path}")
            return path
    raise FileNotFoundError(f"No font found in candidates: {FONT_CANDIDATES}")


def seed_for(name: str) -> int:
    h = hashlib.sha256(name.encode("utf-8")).digest()
    return int.from_bytes(h[:4], "little")


def smoothstep(edge0: float, edge1: float, x: np.ndarray) -> np.ndarray:
    t = np.clip((x - edge0) / max(edge1 - edge0, 1e-6), 0.0, 1.0)
    return t * t * (3.0 - 2.0 * t)


def blur_f32(a: np.ndarray, sigma: float) -> np.ndarray:
    """Exact separable float32 Gaussian blur (avoids 8-bit quantization banding in normals/depth)."""
    if sigma <= 0.0:
        return a.astype(np.float32)
    radius = max(1, int(np.ceil(3.0 * sigma)))
    x = np.arange(-radius, radius + 1, dtype=np.float32)
    k = np.exp(-0.5 * (x / sigma) ** 2)
    k /= k.sum()
    pad_x = np.pad(a.astype(np.float32), ((0, 0), (radius, radius)), mode="edge")
    tmp = np.zeros_like(a, dtype=np.float32)
    for i, w in enumerate(k):
        tmp += w * pad_x[:, i : i + a.shape[1]]
    pad_y = np.pad(tmp, ((radius, radius), (0, 0)), mode="edge")
    out = np.zeros_like(a, dtype=np.float32)
    for i, w in enumerate(k):
        out += w * pad_y[i : i + a.shape[0], :]
    return out


def value_noise_2d(h: int, w: int, cell_px: float, rng: np.random.Generator) -> np.ndarray:
    gh = max(2, int(np.ceil(h / cell_px)) + 2)
    gw = max(2, int(np.ceil(w / cell_px)) + 2)
    grid = rng.random((gh, gw), dtype=np.float32)
    im = Image.fromarray(grid, mode="F").resize((w, h), resample=Image.Resampling.BICUBIC)
    return np.asarray(im, dtype=np.float32)


def edt_2d(fg_mask: np.ndarray) -> np.ndarray:
    """Exact 2D Euclidean distance from True pixels to nearest False pixel."""
    try:
        from scipy.ndimage import distance_transform_edt
        return distance_transform_edt(fg_mask).astype(np.float32)
    except Exception:
        pass

    h, w = fg_mask.shape
    yy, xx = np.mgrid[0:h, 0:w].astype(np.int32)
    seed_mask = ~fg_mask
    ny = np.where(seed_mask, yy, -100000).astype(np.int32)
    nx = np.where(seed_mask, xx, -100000).astype(np.int32)

    best_d2 = np.where(seed_mask, 0.0, 1e12).astype(np.float32)
    for step in (64, 32, 16, 8, 4, 2, 1, 1):
        pad_ny = np.pad(ny, step, mode="constant", constant_values=-100000)
        pad_nx = np.pad(nx, step, mode="constant", constant_values=-100000)
        for dy in (-step, 0, step):
            y0 = step + dy
            for dx in (-step, 0, step):
                if dy == 0 and dx == 0:
                    continue
                x0 = step + dx
                cy = pad_ny[y0 : y0 + h, x0 : x0 + w]
                cx = pad_nx[y0 : y0 + h, x0 : x0 + w]
                dy_f = (yy - cy).astype(np.float32)
                dx_f = (xx - cx).astype(np.float32)
                d2 = dy_f * dy_f + dx_f * dx_f
                better = d2 < best_d2
                best_d2 = np.where(better, d2, best_d2)
                ny = np.where(better, cy, ny)
                nx = np.where(better, cx, nx)
    return np.sqrt(best_d2)


def signed_distance(mask: np.ndarray) -> np.ndarray:
    """Signed distance in pixels: negative inside mask, positive outside mask."""
    return edt_2d(~mask) - edt_2d(mask)


def render_organic_sdf(
    font_path: str,
    key: str,
    text: str,
    w: int,
    h: int,
    target_px: int,
    y_stretch: float,
    center_ink_y: bool,
    is_title: bool,
):
    rng = np.random.default_rng(seed_for(key))
    base_px = target_px
    pad_x = 80

    while base_px > 160:
        font = ImageFont.truetype(font_path, base_px)
        advs = []
        for ch in text:
            if ch == " ":
                adv = base_px * 0.30
            else:
                adv = font.getlength(ch) + 21.0
            advs.append(adv)
        total_w = sum(advs)
        if total_w <= w - pad_x * 2:
            break
        base_px -= 4

    ss = 2
    canvas_ss = Image.new("L", (w * ss, h * ss), 0)
    font_ss = ImageFont.truetype(font_path, base_px * ss)
    l0, t0, r0, b0 = font_ss.getbbox("Hg")
    baseline_y_ss = (h * ss - (b0 - t0)) * 0.5 - t0

    cur_x = (w - total_w) * 0.5 * ss
    for idx, ch in enumerate(text):
        adv_ss = advs[idx] * ss
        if ch != " ":
            dy_ss = float(rng.uniform(-1.8, 1.8)) * ss
            angle = float(rng.uniform(-0.8, 0.8))
            bbox = font_ss.getbbox(ch)
            gw = max(16, int(np.ceil(bbox[2] - bbox[0])) + 56)
            gh = max(16, int(np.ceil(bbox[3] - bbox[1])) + 56)
            glyph = Image.new("L", (gw, gh), 0)
            gx = 28 - bbox[0]
            gy = 28 - bbox[1]
            ImageDraw.Draw(glyph).text((gx, gy), ch, font=font_ss, fill=255)
            if abs(y_stretch - 1.0) > 0.01:
                glyph = glyph.resize(
                    (glyph.width, max(16, int(round(glyph.height * y_stretch)))),
                    resample=Image.Resampling.BICUBIC,
                )
            rot = glyph.rotate(angle, resample=Image.Resampling.BICUBIC, expand=True)
            px = int(round(cur_x + (bbox[0] - 28))) - (rot.width - glyph.width) // 2
            py = int(round(baseline_y_ss + (bbox[1] - 28) * y_stretch + dy_ss)) - (rot.height - glyph.height) // 2
            canvas_ss.paste(rot, (px, py), rot)
        cur_x += adv_ss

    canvas = canvas_ss.resize((w, h), resample=Image.Resampling.LANCZOS)
    raw = np.asarray(canvas, dtype=np.float32) / 255.0

    ys, xs = np.nonzero(raw > 0.2)
    if center_ink_y and len(ys) > 0:
        cur_cy = 0.5 * (ys.min() + ys.max())
        shift_y = int(round(h * 0.5 - cur_cy))
        if abs(shift_y) > 1:
            raw = np.roll(raw, shift_y, axis=0)
            if shift_y > 0:
                raw[:shift_y, :] = 0.0
            else:
                raw[shift_y:, :] = 0.0
            ys, xs = np.nonzero(raw > 0.2)
    elif key == "Versus" and len(ys) > 0:
        shift_y = int(round(0.025 * h))
        raw = np.roll(raw, shift_y, axis=0)
        raw[:shift_y, :] = 0.0
        ys, xs = np.nonzero(raw > 0.2)

    ink_u0 = float(max(0.0, (xs.min() - 16) / w))
    ink_u1 = float(min(1.0, (xs.max() + 16) / w))
    ink_v0 = float(max(0.0, (ys.min() - 16) / h))
    ink_v1 = float(min(1.0, (ys.max() + 16) / h))

    # Signed distance field:
    # Pure Euclidean disk expansion (sdf - R_round) on a medium-bold glyph rounds EVERY outer corner
    # into a true circular arc of radius R_round (plump bubbly pill terminals!) without pinching crossbars
    # or closing counters, followed by light inner-crevice closing only.
    sdf = signed_distance(raw >= 0.5)
    r_round = 12.2 if is_title else 11.4
    sdf = sdf - r_round
    r_in = 3.8 if is_title else 3.2
    sdf = signed_distance(sdf < r_in) + r_in
    sdf = blur_f32(sdf, 2.1)

    # Subtle hand-pressed organic SDF wobble (cohesive, never pinching crossbars)
    drift_coarse = (value_noise_2d(h, w, 72.0, rng) - 0.5) * 2.0 * 1.7
    drift_mid = (value_noise_2d(h, w, 30.0, rng) - 0.5) * 2.0 * 0.65
    sdf_org = sdf + drift_coarse + drift_mid

    margin = 26
    yy, xx = np.mgrid[0:h, 0:w].astype(np.float32)
    edge_dist = np.minimum(np.minimum(xx, w - 1 - xx), np.minimum(yy, h - 1 - yy))
    edge_guard = smoothstep(float(margin - 10), float(margin + 10), edge_dist)

    sdf_flip = sdf_org[::-1, :].copy()
    guard_flip = edge_guard[::-1, :].copy()
    return sdf_flip, guard_flip, rng, {
        "tex_w": w,
        "tex_h": h,
        "aspect": w / h,
        "ink_u0": ink_u0,
        "ink_u1": ink_u1,
        "ink_v0": ink_v0,
        "ink_v1": ink_v1,
    }


def encode_sculpted_snow(sdf: np.ndarray, guard: np.ndarray, rng: np.random.Generator, key: str, is_title: bool) -> None:
    """Build C1-continuous snow-pressed heightfield: broad soft outer shoulder -> sloped wall -> cupped floor."""
    h_px, w_px = sdf.shape

    # Place shoulder crest slightly outside boundary with a broad, gentle pillowy swell
    rim_peak = 3.5 if is_title else 2.8
    s = sdf - rim_peak

    # Broad soft displaced snow shoulder (gentle pillowy swell around each letter)
    w_outer = 24.0 if is_title else 19.5
    rim_amp = 0.12
    u_out = np.clip(s / w_outer, 0.0, 1.0)
    shoulder = rim_amp * np.power(0.5 + 0.5 * np.cos(np.pi * u_out), 2.0)

    # Smooth sloped inner wall + softly cupped floor (menu rows reach full cupped depth cleanly)
    in_d = np.maximum(-s, 0.0)
    w_wall = 15.0 if is_title else 12.6
    w_cup = 31.0 if is_title else 24.5
    u_wall = np.clip(in_d / w_wall, 0.0, 1.0)
    u_cup = np.clip(in_d / w_cup, 0.0, 1.0)
    s_wall = 0.5 - 0.5 * np.cos(np.pi * u_wall)
    s_cup = 0.5 - 0.5 * np.cos(np.pi * u_cup)

    # Subtle hand-pressed floor undulation inside cavity
    floor_var = (value_noise_2d(h_px, w_px, 34.0, rng) - 0.5) * 0.045 * s_wall

    height_in = rim_amp - 0.88 * s_wall - 0.24 * s_cup + floor_var
    height = np.where(s >= 0.0, shoulder, height_in) * guard
    height = blur_f32(height, 1.8)

    # Recessed depth [0, 1] for POM & trough shading
    depth = np.clip(-height, 0.0, 1.0)

    # Tangent-space normal of the FULL heightfield (soft outer shoulder + smooth sloped walls + cupped floor)
    gy, gx = np.gradient(height)
    strength = 11.2
    nx = -gx * strength
    ny = gy * strength
    nz = np.ones_like(nx)
    nlen = np.sqrt(nx * nx + ny * ny + nz * nz)
    nx /= nlen
    ny /= nlen

    # Monotonic alpha from broad outer shoulder edge inward
    alpha = (1.0 - smoothstep(w_outer * 0.35, w_outer, s)) * guard
    alpha[:4, :] = 0.0
    alpha[-4:, :] = 0.0
    alpha[:, :4] = 0.0
    alpha[:, -4:] = 0.0

    rgba = np.stack([nx * 0.5 + 0.5, ny * 0.5 + 0.5, depth, alpha], axis=-1)
    out_path = os.path.join(OUT_DIR, f"T_SnowText_{key}.webp")
    Image.fromarray((np.clip(rgba, 0.0, 1.0) * 255.0).astype(np.uint8), mode="RGBA").save(
        out_path, format="WEBP", lossless=True
    )
    print(f"[snowtext] baked {out_path} ({os.path.getsize(out_path)} bytes, {w_px}x{h_px})")


def main() -> None:
    font_path = resolve_font_path()
    os.makedirs(OUT_DIR, exist_ok=True)
    meta = {}
    if os.path.exists(META_PATH):
        with open(META_PATH, "r", encoding="utf-8") as f:
            meta = json.load(f)

    for key, text, width, target_px, y_stretch, center_ink_y, is_title in WORDS:
        sdf, guard, rng, info = render_organic_sdf(
            font_path, key, text, width, TEX_H, target_px, y_stretch, center_ink_y, is_title
        )
        encode_sculpted_snow(sdf, guard, rng, key, is_title)
        meta[key] = info

    with open(META_PATH, "w", encoding="utf-8") as f:
        json.dump(meta, f, indent=1)
    print(f"[snowtext] updated {META_PATH}")


if __name__ == "__main__":
    main()
