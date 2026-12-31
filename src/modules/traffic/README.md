# traffic

Safari vehicles and the visitors riding them. Vehicles drive the real `roads` graph (or a built-in
fallback loop when `roads` is absent), hold seated passengers, stop for animal sightings on tours,
kick up dust, and run synthesised engines through `audio`. Owns `world.vehicles`.

## How it works

* `kinds.js` — vehicle kinds: `safari` (8 seats), `ranger`, `minibus`, `service` (dimensions,
  colours, seat rows, speed multipliers).
* `VehicleKit.js` (instanced pools) / `vehicle.js` (movement and pose) / `build.js` — the procedural fallback bodies
  (chassis, ribbed canopy, roof rack, spare wheel, tiered bench seats with individually coloured passengers).
* `models.js` — authored bodies (2026-12-23): vinish.dev 4x4s, minibus and pickup (CC BY 4.0), ~11k
  triangles each, split into paint / trim / metal / glass, plus one shared wheel and one shared seated guest. Used for every kind when all
  files load; otherwise the procedural bodies below are used for all of them.
* `graph.js` — adapter over `roads`' node/edge graph; `fallback.js` supplies a loop when roads is
  missing (`graphBackend()` reports which one is live).
* `pool.js` — ambient vehicle pool maintained toward `setDensity(n)`.
* `tours.js` — tour vehicles: a stop list of graph nodes, sight-stops near animals (20–60 s) that
  emit `visitor:sighting`. Also the way home, and what happens to trucks whose road changes under them (`repairRoutes`).
* `dispatch.js` — keeps tours leaving the gate, see "Tours" below.
* Speeds follow the road kind (dirt 25 / gravel 40 / paved 60 km/h) scaled by the vehicle's
  `speedMul`; traffic keeps to the left (`roads.getLanes`).

## Public API — `ctx.modules.get('traffic')`

```js
KINDS → object                          // vehicle kinds + metadata
spawn(kind, edgeId, s=0) → id|null      // one ambient vehicle on edge `edgeId` at arc length s
                                        // (a→b direction). Needs a real edge id:
                                        //   roads.nearestEdge(x, z, maxDist) → {edge, s}
remove(id) / get(id) / list() → record[]
setDensity(n) / getDensity() → number   // ambient (non-tour) vehicle target, maintained incrementally
startTour({from, stops, durationHours}) → vehicleId|null
//   from: gate node id; stops: [nodeId,...]; returns null if from is unknown/disconnected
stats() → object                        // {vehicles, drawCalls, bodyPools, wheels, seats}
edgeUsage(id) → {today, yesterday, usage}   // how busy a road is, see below
graphBackend() → 'roads' | 'fallback'
```

### Events

| event | direction | payload |
|---|---|---|
| `vehicle:spawned` | emits | `{id}` |
| `vehicle:despawned` | emits | `{id}` |
| `road:removed` | consumes | routes are checked before the next frame's driving |
| `sim:day` | consumes | starts a new day of road-use counts |
| `visitor:sighting` | emits | `{species, vehicleId, distance}` (tours only; feeds `simulation`) |
| `audio:play` / `engine()` | emits | dust puffs via `effects.spawnDust`, engine loops via `audio` |

## Modules consumed (all optional, all null-checked)

`roads` (the graph — without it the fallback loop appears), `simulation` (is the park bankrupt; `world.visitors.inPark`), `animals` (sighting stops), `effects`
(dust), `audio` (engines).

## Tours

The opening park starts four tours itself (`park/build.js`). Everything after that, and every park a player builds, comes
from `dispatch.js` (2026-12-30; before it the four trucks came home and the roads stayed empty for good).

* **When:** 7:00–16:00 (simulation's gate hours), while visitors are in the park, the park is not bankrupt and the clock runs.
  A tour under way at closing time finishes, with its headlights on.
* **How many:** one truck per 20 visitors in the park, at most 8, the opening four included. Trucks are instanced, so more of
  them cost triangles, not draw calls.
* **Spacing:** 12–30 real seconds between departures, at every game speed, because trucks drive in real seconds. At 10× a day
  is 48 s and a tour lasts longer than that, so the same trucks stay out for days and only those that came home are replaced.
* **From where:** any working `gate` building with a road in reach of its building rule; the truck starts at, and returns to,
  the road's nearest point. A burnt or demolished gate sends nothing; its trucks go to another gate, or to the node they
  started from.
* **Where to:** one or two stops: always a habitat if a reachable road passes one, then habitats, hides, towers and lodges;
  with none of those, the ends and junctions of the roads. Nothing leaves if no stop is at least 40 m from the gate.
* **Roads that change:** a truck whose road was split, or bulldozed within 8 m of another, moves onto the other road; one whose
  route was cut plans again; one left without a road, or with no way anywhere, is taken away (`vehicle:despawned`).
* Showcases keep the vehicles they stage: nothing is dispatched there.
* Saved: the time to the next departure, the dispatcher's rng and each truck's tour. An older save starts a fresh dispatcher.

While the game is paused (`world.time.paused`) every vehicle stands still and nothing is sighted. A script that pumps
`update()` on a page opened with `speed=0` must clear `paused` first; with `speed` still 0 no new tours leave.

## Presets

| preset | tod | what it shows (from `showcase.js`, 2026-09-25) |
|---|---|---|
| `overview` | 16 | 6 vehicles (2 safari, ranger, 2 minibus, service) on a paved/gravel/dirt loop with a junction and two bridges — at 430 m a 4–5 m vehicle is a speck (see gaps) |
| `close` | 16.5 | one **parked** open safari truck at ~11 m, 3/4 rear-side: three tiered rows with 8 hatted guests, grab rails, folding-style windscreen, spare wheel |
| `sighting` | 17.5 | a tour truck stopped on the gravel road ~40 m from a **zebra** herd (needs `animals`; plain stop otherwise) |
| `night` | 21.5 | the same parked truck as `close` at night: headlights lit with a warm pool on the asphalt ahead; a minibus and a ranger vehicle drive elsewhere on the loop (not in frame). The taillights read as two red lamps at the rear even from this side view — the lens geometry has wrap-around side wings and the emissive was raised (2.2 → ~6.2 at full night) after critic round 4; re-verified in `tools/shots/traffic-night-21_5-gpu.png` (2026-09-25) |

The `close` and `night` hero trucks are pinned (`_state = 'stopped'`, like `sighting`): before
2026-09-25 they spawned driving, and the capture's 3.6 s settle drove them out of an 11–14 m frame
(critic round 4: both presets rendered an empty road).

## Measured

* **Historical:** both entries predate the 2026-12-23 vehicle models; not re-measured.
* `close` preset: **106 draw calls, 0 console errors** (wave-2 integration review, independently
  re-checked 2026-09-04). Re-verified 2026-09-25 on the real GPU (ANGLE D3D11, 1280×720, seed 1,
  default settle): `close` 108 draws / 3.19 M tris, `night` 130 draws / 3.06 M tris, 0 console
  errors, and both hero trucks stay in frame (`tools/shots/traffic-close-16_5-gpu.png`,
  `traffic-night-21_5-gpu.png`).
* World-state check in the same review: 6 vehicles with plausible in-bounds positions on the live
  graph; `graphBackend()` = `'roads'`.

## Salt licks: no sightings effect (Wave P5; owner decision 2026-10-04)

Licks do **not** change sightings. History, kept short: the spec's emergent route (herd wanders to a
lick → more sightings) measured as noise (15/15, 19/20, 25/20); the ×1.5 sightline fallback turned out
to be dead code (the candidate pool was pre-filtered to 60 m, so the raised radius never fired); the
×2 rework with a widened pool flipped sign by seed (2 vs 17 and 18 vs 5 where the herd started out of
sight; 16 vs 16, 6 vs 19, 16 vs 22 where it already lined the road — even with the lick moved to
25–40 m). The reason is structural: a sighting is a stop along the route, and a spread-out roadside
herd offers more stops than one gathered onto a single spot. The boost was removed; `checkSighting`
is back to its pre-P5 form (`docs/requests/p5.md` #5). Licks act on happiness and herd placement only.

`edgeUsage(id)` → `{ today, yesterday, usage 0..1 }` counts vehicles entering each road (2026-12-24); it feeds ui's road panel
and tools' road-use overlay.

## Known gaps (honest)

* **Open game viewer, 2026-12-24.** The safari truck is the vinish.dev pickup cut open, with rows of 3, 3 and 2:
  the driver and all 8 bookable seats are drawn. It has no canopy on purpose, because the game camera looks down.
  Every guest is the same seated man; only shirt, hat and skin colours and a small turn differ. Vehicles have no far LOD.

* **`overview`'s default camera (430 m) makes vehicles nearly invisible** — verification was
  repeatedly misread as "nothing renders" before the `close` preset settled it. The preset's
  framing is a legitimate presentation flaw, not a rendering bug; a closer default or a labelled
  inset would fix it. Not yet changed.
* Ambient vehicles never sight-stop (only tours do), appear and vanish at random points on the roads, and run no schedules.
  Nothing in the game calls `setDensity()`, so the live park has none: its only vehicles are the tours.
* Tours appear and vanish at the gate's point on the road, turn round on the spot at the end of a road, and drive past a hide
  or lodge without stopping.
* **Real sightings make visitors less satisfied, not more.** `simulation` averages its own expected chance of seeing a species
  with (sightings × 4 ÷ arrivals), which for the 4–20 sightings a day the trucks make is nearly always lower. Opening park,
  seed 1, the same 30 days with the sightings of measured tours fed in and without (2026-12-30): satisfaction 0.62–0.63 instead of
  0.65, income −6 %. The change belongs in `simulation/sim.js` `_visitorsEndDay`.
* No boarding animation, and no individual visitors entering or leaving buildings. On a sighting the guests turn as whole
  figures toward the animal (`vehicle.js` `poseVehicle`), not their heads alone.
* Several draw calls per vehicle when kinds do not share pools: each kind and colour is a body of 4 materials, plus 6 shared
  wheel, lamp and guest draws (`VehicleKit.stats()`). Above the spec's ≤3-per-vehicle guidance.
* No vehicle–animal collision avoidance beyond slowing: a truck stops near a herd only on tour
  sight-stops; ambient trucks drive through anything (roads only, so in practice they miss animals).
* No dust settling/puddles after rain stops: any vehicle moving faster than 1.2 m/s on dirt raises dust at a fixed rate, wet or
  dry.
* Engine sound is one diesel loop per vehicle (see audio README); no gear shifts.
