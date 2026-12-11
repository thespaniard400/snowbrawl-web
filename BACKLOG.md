# Snowbrawl Web Backlog

Tracked issues for `thespaniard400/snowbrawl-web`.

---

## 1. Replace placeholder car headlight boxes with model-fitted headlights, taillights & police/firetruck sirens
- **Status:** `DONE` *(committed — pending deploy)*
- **Affected files:**
  - `src/render/townTrafficRenderer.ts` (`headInst`, `tailInst`, per-model vehicle templates)
  - `public/assets/vehicles/specs.json` & `public/assets/vehicles/*.glb`
  - `src/render/timeOfDay.ts`
- **Details:**
  - Remove the floating placeholder `BoxGeometry(0.16, 0.12, 0.08)` `headInst` / `tailInst` pads in `src/render/townTrafficRenderer.ts`.
  - Add proper model-fitted headlight & taillight illumination across all 7 vehicle GLBs (`car_red`, `car_blue`, `car_suv_yellow`, `car_jeep_green`, `car_pickup_orange`, `car_police`, `car_firetruck`) — via per-model emissive masks or fitted lens geometry matching each model's actual lamp housings, with brake-light brightening when stopped/slowing and intensity synced with `TimeOfDayRig` (`Day` → `Evening` → `Night`).
  - Add animated flashing emergency siren/lightbar lights on `car_police` (alternating red/blue roof lightbar) and `car_firetruck` (flashing red/amber roof beacons).

---

## 2. Add fake night headlight road beams using lightweight ground geometry
- **Status:** `DONE` *(committed — pending deploy)*
- **Affected files:**
  - `src/render/townTrafficRenderer.ts`
  - `src/render/timeOfDay.ts`
  - `src/sim/coords.ts` (`TOWN.ROAD_TOP`)
- **Details:**
  - Project fake forward headlight illumination onto the roads in front of cars at Evening/Night using a lightweight geometry cheat (e.g., batched `InstancedMesh` tapered beam quads hugging `TOWN.ROAD_TOP + 0.03` with a soft radial/cone falloff texture, `THREE.AdditiveBlending`, `depthWrite: false`).
  - Drive opacity smoothly via `TimeOfDayRig` (`0` during `Day`, warm subtle beams at `Evening`, bright snowy-road pools at `Night`) and respect car crashes/swerves so beams follow each vehicle's facing direction.
  - Keep GPU cost to 1 instanced draw call (no extra dynamic `SpotLight`s) to preserve 60fps on mobile/iPad.

---

## 3. Add Christmas light points on wreaths, garlands, and building silhouettes at night
- **Status:** `DONE` *(committed — pending deploy)*
- **Affected files:**
  - `Z:\Snowbrawl\building_textures\scripts\festive_3d_decor.py` & `Z:\SnowbrawlWeb\public\assets\buildings\row_*_uv*.glb`
  - `src/render/townScene.ts` (`festiveBulbsMat`, silhouette roof/cornice string lights)
  - `src/render/timeOfDay.ts` (`TimeOfDayRig` bloom & Day/Evening/Night ramp)
- **Details:**
  - Replace/expand the uniform pale `festiveBulbsMat` dots on the 3D wreaths and garlands with multi-colored festive Christmas light points (warm gold, red, green, blue/amber via vertex/instance color or `THREE.Points` / tiny emissive spheres) that stay subtle/off in Day and glow warmly with bloom at Evening/Night.
  - Add roof-ridge, gable, turret-rim, and cornice silhouette Christmas string-light points tracing the building outlines across the North, East, West, and North-corner rows (no real dynamic `PointLight`s — pure unlit emissive/additive colored points in a batched draw call so mobile FPS stays unaffected).

---

## 4. Host should be able to start the game directly without waiting for everyone on the vote
- **Status:** `DONE` *(committed — pending multiplayer retest & deploy)*
- **Affected files:**
  - `server/src/room.ts`
  - `src/main.ts`
  - `src/ui/lobbyHud.ts`
- **Details:**
  - In an online lobby, allow the host to start Story or Versus directly instead of waiting for every connected player to cast a mode vote.

---

## 5. Game starts muted on first site visit until user toggles mute off and back on
- **Status:** `DONE` *(committed — pending deploy)*
- **Affected files:**
  - `src/audio/sfxEngine.ts`
  - `src/main.ts`
- **Details:**
  - On first visit to the site, sound is effectively muted even when unmuted; toggling Mute on and then back off brings sound back.
  - Investigate `AudioContext` creation/resume on first user gesture and initial `masterGain` / `muted` state sync.

---

## 6. Main menu kid should roll inside snow boulders like in-game instead of teleporting to crash location
- **Status:** `DONE` *(committed — pending deploy)*
- **Affected files:**
  - `src/sim/gameWorld.ts`
  - `src/sim/boulderSim.ts`
  - `src/render/fighterRenderer.ts`
  - `src/render/snowMenuRenderer.ts`
- **Details:**
  - When a rolled snow boulder captures the ambient/menu kid on the main menu, render the kid spinning/trapped inside the boulder as it rolls (matching in-game boulder capture), then have the kid stand back up after the crash and go back to their normal menu behavior rather than teleporting directly to the crash point.

---

## 7. Hitting the bottom edge of the stage with a snow boulder lifts the snow plane and exposes underneath the map
- **Status:** `DONE` *(committed — pending deploy)*
- **Affected files:**
  - `src/sim/snowFieldSim.ts`
  - `src/render/snowFieldMesh.ts`
- **Details:**
  - When a snow boulder crashes into the bottom (south) edge of the stage, the snow deposit lifts the border edge of the snow plane and exposes underneath the stage.
  - Clamp border perimeter vertices or add a solid perimeter skirt so underneath the snow stage is never visible.

---

## 8. Show overhead snowball count while reloading and when trying to throw empty
- **Status:** `DONE` *(committed — pending deploy)*
- **Affected files:**
  - `src/render/fighterRenderer.ts`
  - `src/ui/` (overhead diegetic indicators)
  - `src/sim/fighterSim.ts`
- **Details:**
  - Show how many snowballs the player currently has right above their kid's head while packing/reloading and whenever attempting to throw while at `0` snowballs.

---

## 9. Fix 3-player Return to Menu desync — third player stuck in Versus alone; Host controls transitions
- **Status:** `DONE` *(committed — pending multiplayer retest & deploy)*
- **Affected files:**
  - `server/src/room.ts`
  - `src/net/`
  - `src/main.ts`
- **Details:**
  - Repro: 3 real players online (2 Red, 1 Blue) in Versus; when host clicked Go Back to Main Menu, the Red players returned to the menu while the third (Blue) player got stuck playing Versus alone.
  - Ensure host room state transitions (start match / return to menu) are broadcast and enforced authoritatively for every connected client regardless of team.

---

## 10. Investigate Santa dropping presents as power-ups
- **Status:** `OPEN` *(pending GitHub sync)*
- **Affected files:**
  - `src/render/sleighFlyover.ts`
  - `src/sim/gameWorld.ts`
- **Details:**
  - Investigate and design Santa's sleigh flyover dropping collectible present crates into the snow arena that grant temporary power-ups on pickup.

---

## 11. Fix Time of Day glitches — smooth round-to-round progression in Story and Versus
- **Status:** `DONE` *(committed — pending deploy)*
- **Affected files:**
  - `src/sim/gameWorld.ts`
  - `src/render/timeOfDay.ts`
- **Details:**
  - Fix Time of Day glitches/jumps across rounds.
  - Ensure Time of Day advances steadily throughout each round and arrives at the next keyframe (`Day` -> `Evening` -> `Night`) by the start of the next round in both `Story` and `Versus` modes.

---

## 12. Slowly cycle Time of Day on the main menu
- **Status:** `DONE` *(committed — pending deploy)*
- **Affected files:**
  - `src/render/timeOfDay.ts`
  - `src/main.ts`
- **Details:**
  - Slowly drift Time of Day continuously through the diurnal cycle while idle on the main menu / lobby.

---

## 13. Lobby snowball hits knock players down for 1 second before reviving
- **Status:** `DONE` *(committed — pending multiplayer retest & deploy)*
- **Affected files:**
  - `src/sim/gameWorld.ts`
  - `src/sim/fighterSim.ts`
- **Details:**
  - Hitting other players with snowballs in the online lobby should knock them down temporarily and automatically bring them back to life after `1.0` second.

---

## 14. Fix stuck arm-up throw animation when pressing roll while holding left-click throw
- **Status:** `DONE` *(committed — pending deploy)*
- **Affected files:**
  - `src/sim/fighterSim.ts`
  - `src/render/fighterRenderer.ts`
- **Details:**
  - Holding left click (throw wind-up) and initiating roll snowball leaves the character stuck with the throw arm raised. Clear/cancel active throw wind-up cleanly on roll start.

---

## 15. Simplify boulder rolling to hold-and-release single button (RMB)
- **Status:** `DONE` *(committed — pending deploy)*
- **Affected files:**
  - `src/main.ts` / `src/input/`
  - `src/sim/fighterSim.ts`
- **Details:**
  - Change rolling a snow boulder from 2 separate button pushes (`RMB` start + `LMB` launch) to holding right click to roll/steer and automatically launching the boulder on release.

---

## 16. Face movement direction by default until throwing or rolling a snowball
- **Status:** `DONE` *(committed — pending deploy)*
- **Affected files:**
  - `src/sim/fighterSim.ts`
  - `src/render/fighterRenderer.ts`
  - `src/main.ts`
- **Details:**
  - Character yaw/facing should follow the movement direction while running/walking, only turning toward aim direction when starting a throw or rolling a snowball.

---

## 17. Add alternate aim-relative movement option in Settings menu
- **Status:** `DONE` *(committed — pending deploy)*
- **Affected files:**
  - `src/settings.ts`
  - `src/ui/` (Settings panel)
  - `src/main.ts` / `src/input/`
- **Details:**
  - Keep camera-locked movement as the default, and add an opt-in setting in the Settings menu where pressing forward moves in the character's current aim direction rather than camera-fixed world axes.

---

## 18. Fix cursor-to-aim-line vertical parallax offset so throw line aims directly at cursor
- **Status:** `DONE` *(committed — pending deploy)*
- **Affected files:**
  - `src/input/inputManager.ts` (`aimPlane`, cursor raycast intersection height)
  - `src/render/projectileRenderer.ts` (throw aim line / trajectory preview)
  - `src/sim/fighterSim.ts`
- **Details:**
  - Currently the 3D throw aim line is offset vertically from the mouse cursor because cursor intersection (`aimPlane.constant = -fighter.y`) and the rendered 3D aim line / hand release height differ under the `-50°` camera angle.
  - Ensure the cursor's aimed 3D point is the true target point reflected directly by the throw line and throw direction.

---

## 19. Add progressive snow-boulder rolling sound effect that climaxes at full size
- **Status:** `DONE` *(committed — pending deploy)*
- **Affected files:**
  - `src/audio/sfxEngine.ts`
  - `src/sim/boulderSim.ts` / `src/sim/fighterSim.ts`
  - `src/main.ts`
- **Details:**
  - While rolling a snow boulder and aiming toward an enemy, players can't easily watch both the boulder size and their target.
  - Add a continuous progressive rolling/crunching sound effect whose pitch, fullness, and intensity scale with boulder radius, culminating in a clear audio climax/chime the moment the boulder reaches capture/full power size.

---

## CBB (Could Be Better) Follow-ups

## 20. [CBB — #19] Upgrade snow-boulder rolling base audio
- **Status:** `OPEN`
- **Affected files:**
  - `src/audio/sfxEngine.ts`
- **Details:**
  - Keep the progressive pitch ramp and full-size climax chime, and swap/layer a richer base rolling-snow sound sample/synthesis texture later.

---

## 21. [CBB — #16] Add leg/foot movement animation while throwing on the move
- **Status:** `OPEN`
- **Affected files:**
  - `src/render/kidRig.ts`
  - `public/assets/characters/kid.glb` (or layered lower-body animation blending)
- **Details:**
  - Currently `Throw` overrides the full body clip, causing the character's legs to appear to slide while moving and throwing. Add leg/foot running/stepping animation during throws on the move.

---

## 22. [CBB — #1] Emergency vehicle siren mode (police & firetruck)
- **Status:** `DONE` *(committed — pending deploy)*
- **Affected files:**
  - `src/sim/townTraffic.ts`
  - `src/sim/townCrowd.ts`
  - `src/render/townTrafficRenderer.ts`
- **Details:**
  - Keep police car & firetruck sirens off during normal cruising.
  - Add an occasional active emergency mode where sirens turn on, the emergency vehicle blows through red lights, and nearby traffic and pedestrians stop and yield.

---

## 23. [CBB — #11] Round-transition screen wipe to mask Time-of-Day handoff
- **Status:** `OPEN`
- **Affected files:**
  - `src/ui/`
  - `src/main.ts`
  - `src/render/timeOfDay.ts`
- **Details:**
  - Whip a quick transition screen over the viewport between rounds to mask the day-cycle transition cleanly.

---

## 24. Soften building and cast shadows
- **Status:** `OPEN` *(pending GitHub sync)*
- **Affected files:**
  - `src/render/timeOfDay.ts`
  - `src/main.ts`
- **Details:**
  - Building shadows and other directional cast shadows are currently too sharp.
  - Soften shadow edges/penumbras (e.g., `PCFShadowMap` radius tuning, `VSMShadowMap` blur samples, or softer directional shadow filtering) while keeping mobile performance at 60 fps.
