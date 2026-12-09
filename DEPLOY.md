# Deploying Snowbrawl Web

Hosted on Cloudflare as static files via the games hub (`https://games.jorgecereijo.com/snowbrawl/`).

## How to publish a change

1. Test locally: `npm run dev` (`http://localhost:5273`).
2. Build: `npm run build` (outputs to `dist/`).
3. Publish from any folder:
   ```powershell
   Z:\Portfolio\tools\publish-game.ps1 -Slug snowbrawl -BuildDir Z:\SnowbrawlWeb\dist -Title "Snowbrawl" -Description "Three.js snowball fight in a snowy Victorian town square with deformable snow."
   ```
4. Check `https://games.jorgecereijo.com/snowbrawl/` (hard-refresh with `Ctrl+F5`).

## Rules that keep the deploy working

- **Keep `base: './'` in `vite.config.ts`.** The game is served from a subfolder (`/snowbrawl/`), not a site root. Always reference `public/` files relatively (`./assets/...`).
- **No file over 25 MiB** (Cloudflare Pages limit). `npm run assets:build` enforces `< 10 MiB` per file.
- **Keep it static.** No secrets or API keys in `dist/`.
- **Only edit `Z:\Portfolio` through `publish-game.ps1`.** Never hand-edit `Z:\Portfolio\site\`, `wrangler.games.jsonc`, or DNS records.

## Git

- Commit after each working change, excluding `node_modules/`, `dist/`, and `.env`.
- Pushing does NOT deploy; publishing is explicit via `publish-game.ps1`.
