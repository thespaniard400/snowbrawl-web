# Snowbrawl Web — Agent & Dev Bootstrap

Multiplayer-ready, third-person **snowball fight** ported from Unreal Engine 5.8 (`Z:\Snowbrawl`) to **Vite 6 + TypeScript + Three.js r174**, hosted statically on **Cloudflare Pages** (`base: './'`).

## Architecture & Strict Split

- `src/sim/` — **Pure TypeScript simulation** (zero Three.js or DOM imports). Runs deterministically in meters (`Y-up`).
- `src/render/` — **Three.js presentation layer** (reads sim state, renders deformable pillowy snow + procedural Victorian town + lighting/TOD).
- `scripts/` — **Offline asset pipeline** pulling source assets from `Z:\Snowbrawl\Art\` into `public\assets\`.
- `public/assets/` — Optimized web-ready GLBs, WebP textures, MP3 SFX, and JSON specs.

## Coordinate Convention (Meters, Y-up)

Converted from Unreal (`Z-up`, centimeters, left-handed):
- `three.x = ue.X / 100`
- `three.y = ue.Z / 100`
- `three.z = ue.Y / 100`
- Field half-extent `F = 12.32`, street anchor `F0 = 11.52`, `FRONT = 23.22`, `ROAD_TOP = 0.02`, `SIDEWALK_TOP = 0.10`.
- `ArenaCam` at `(0, 33.71, -28.28)` looking at `(0, 0, 0)` (screen-up = `+Z` North, screen-right = `-X` Red half, screen-left = `+X` Blue half).
- 16:10 horizontal FOV 66° → base vertical FOV `2 * atan(tan(33°) / 1.6) ≈ 44.3°`. Wider viewports keep `vFOV = 44.3°`; narrower viewports widen `vFOV = 2 * atan(tan(33°) / aspect)` so the arena and side shops never clip.

## Commands

```powershell
# Build web assets from Z:\Snowbrawl\Art\
npm run assets:build

# Local dev server (http://localhost:5273)
npm run dev

# Typecheck + production build
npm run typecheck
npm run build
```

## Rules
- Keep `base: './'` in `vite.config.ts` and use relative `./assets/...` URLs everywhere (never `/assets/...`).
- Keep source files modular and under ~600 lines.
- Enforce `< 25 MiB` per file in `public/` and `dist/` (Cloudflare Pages limit).
