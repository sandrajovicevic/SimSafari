# tools

Owner of `world.selection`. The in-game build tools — the player's hands: terraform, road draw,
zone paint, place building, release animal, and select/inspect (the default tool). Drives
`terrain`/`roads`/`zoning`/`buildings`/`animals` through their public APIs with null checks
throughout (any of them may be absent), renders every cursor/ghost/preview ribbon in the WebGL
canvas, and keeps a >= 50-step undo/redo history. Reference: Cities: Skylines II tool feel —
snapping, guides, previews, undo.

## Files

| file | purpose |
|---|---|
| `index.js` | module definition: the tool framework (`activate`/`deactivate`/`current`), undo/redo, `world.selection` ownership, global key handling (Esc/Delete/Ctrl+Z/Ctrl+Y), the render-loop hookup for cursors |
| `common.js` | shared cost constants, `spend()`, cell-iteration helpers used for undo bookkeeping, `pickEntity()`/`entityPosition()` for select/inspect |
| `cursors.js` | `RingCursor` (terrain/zone brush decal), `RoadRibbon` (Catmull-Rom preview + node markers + snap indicator), `SelectionMarker` — pre-allocated and mutated in place. The ribbon reuses one curve over a fixed `Vector3` pool and rebuilds only when its control points change; that rebuild re-creates three's arc-length table (one small array), so a moving cursor still allocates a little, an idle one nothing |
| `UndoStack.js` | bounded (64) undo/redo stack of `{label, undo(ctx), redo(ctx)}` ops |
| `SelectTool.js` | default tool: click to pick, sets `world.selection` |
| `TerrainTool.js` | raise/lower/flatten/smooth/paint-biome |
| `RoadTool.js` | click-to-place road path, bulldoze mode |
| `roadEdit.js` | finding, removing, re-laying and upgrading roads after the graph has changed (see Undo/redo model) |
| `ZoneTool.js` | brush/fill/erase zone painting via `zoning` |
| `BuildingTool.js` | ghost preview + place/bulldoze via `buildings` |
| `AnimalTool.js` | release-into-habitat + inspect via `animals` |
| `showcase.js` | scripted deterministic session + 6 presets |

## Public API — `ctx.modules.get('tools')`

```js
activate(name, options = {}) → boolean
// name: 'select' | 'terrain' | 'road' | 'zone' | 'building' | 'animal'.
// Fails (returns false, emits ui:notify) if any of the tool's `needs` modules is not loaded —
// "missing modules → tool disabled with a ui:notify", per spec. Deactivates the previous tool first.
// Always sets ctx.input.toolActive = true (the left mouse button belongs to the active tool,
// select included — CameraRig then reserves left-drag-to-pan for when no game exists yet).
deactivate()                              // → activate('select')
current() → { tool, options }             // options is a shallow copy — safe to inspect, not mutate
availableTools() → string[]               // tool names whose `needs` are all currently loaded
isActive(name) → boolean

setOption(key, value)                     // patches the current tool's options object in place
getOptions() → object                     // shallow copy of the current tool's options

undo() → boolean                          // pop + invert the most recent op; false if the stack is empty
redo() → boolean
canUndo() / canRedo() → boolean
historySize() → { undo, redo }            // stack depths (cap 64, spec asks >= 50)

select(kind, id)                          // sets world.selection directly + emits selection:changed
clearSelection()                          // select(null, null)
upgradeQuote(id) → { from, to, length, cost, affordable } | null   // next surface of a road; null when paved
upgradeRoad(id) → boolean                 // dirt → gravel → paved where it lies, undoable
requestDelete() → boolean                 // see "Delete confirmation" below

group                                     // (getter) THREE.Group 'tools' — ring cursor, road ribbon, selection marker
```

### Per-tool `options` (passed to `activate(name, options)`, patched via `setOption`)

| tool | options | defaults |
|---|---|---|
| `terrain` | `mode` (`raise\|lower\|flatten\|smooth\|paintBiome`), `radius`, `strength`, `biome` | `raise`, 8, 6, `BIOME.GRASS` |
| `road` | `kind` (`dirt\|gravel\|paved`), `bulldoze` | `dirt`, false |
| `zone` | `zone` (a `ZONE.*` id), `radius`, `mode` (`paint\|erase\|fill`) | `ZONE.HABITAT`, 12, `paint` |
| `building` | `type` (a buildings catalogue key or `null`), `rot` (radians), `bulldoze` | `null`, 0, false |
| `animal` | `species` (a species id or `null` — `null` means "click an animal to inspect instead of releasing") | `null` |
| `select` | (none) | |

### Plant tool (Wave P1, 2026-09-26)
`plant` (`PlantTool.js`, needs `simulation`), options `{ plant: <core/Plants.js id>, radius: 16 }`; ui asks for it
as `tool:request {tool: 'plant.<id>'}`. Click plants one disc through `simulation.plant()` at 60 % of the plant's
`maxCover`; `[`/`]` resize 8–64 m. The ring is green when `simulation.plantQuote()` says the disc is affordable,
red otherwise; each quote (re-priced only when the disc moves by half a 16 m cell) is emitted as
`tool:preview {tool:'plant', plant, cost, ha, affordable}` for ui's pill. Undo calls `simulation.unplant(token)`
(exact prior cover restored, cost refunded); redo plants again. While active, `overlays.js` drapes a
vertex-coloured sheet showing that plant's cover / `maxCover`; ui's View → Vegetation (`ui:overlay
{overlay:'vegetation'}`) keeps it on with total forage (Σ cover × food) instead. Verified 2026-09-26 in the live
game: aloe disc quoted and charged $92.16 for 0.10 ha, undo refunds to the cent, redo re-charges, 0 console
errors (`tools/shots/p1ui-plant-hover.png`, `p1ui-planted.png`, `p1ui-veg-overlay.png`).

### Road quote (2026-12-30)
While a path has at least one placed point, `RoadTool` emits `tool:preview {tool:'road', kind, points, length, cost,
affordable, doneLength, doneCost, doneAffordable, water, bridges}` (metres and dollars rounded), and `tool:preview null` once
the path is finished, cancelled or the tool changes. It is sent only when one of these values changes. `length`/`cost` run
to the cursor, which is what a double-click there builds; `doneLength`/`doneCost` stop at the last placed point, which is what
Enter builds. ui's pill shows both when they differ.

* Price: the quote and the charge use the same measure, the straight legs between the snapped points. `roads` then lays a smooth
  curve through them, so a bent road comes out slightly longer than it is billed: 0 % for two points, 0.7 % for a gentle S,
  2.4 % for a sharp zigzag.
* Water: sampled every metre along that same curve with `terrain.isWaterAt` (river and pans). `water` is metres of water,
  `bridges` the decks expected (gaps under 10 m join, as in `roads/ribbon.js`). A bridge costs nothing extra; the pill
  only says that one will be built.
* A path `roads` refuses (under 2 m) is no longer charged.

### Held terrain stroke cost (2026-09-26)
The P2 prerequisite "held-stroke cost under budget" is met by the terrain/zoning changes (rect-limited
uploads, deferred habitat/fence/overlay/water rebuilds; see terrain and zoning READMEs), not by tools code:
60-frame raise stroke, radius 10, SwiftShader container — tools update **0.71 ms mean, p95 1.2 ms, max
1.3 ms** (was 49 / 68 / 90 ms). Budget ≤ 1.5 ms (ARCHITECTURE §7).

## Tool framework mechanics

* Every tool implements a shared shape: `activate(ctx,S,opts)`, `deactivate(ctx,S)`,
  `pointerDown(ctx,S,e)`, `pointerUp(ctx,S,e)`, `update(ctx,S,dt)`, `key(ctx,S,e)`. `index.js` wires
  these to the core's own `input:down` / `input:up` / `input:key` events (emitted by `App.js` from
  real DOM pointer/keyboard events) — every tool method is error-isolated (a throw is logged and does
  not break the next frame).
* **Cursor**: `ctx.app.input.ground`/`.groundValid` (core raycasts the heightfield every frame) drives
  the ring cursor (terrain/zone) and the building ghost every frame in `update()`; the road ribbon
  reads the same point as its live "next point" preview.
* **Continuous drag**: terrain/zone read `ctx.app.input.buttons & 1` each frame to keep applying while
  the left button stays down, rather than only on the initiating `pointerdown`.

## Undo/redo model

A >= 50-step (actually 64) bounded stack of `{label, undo(ctx), redo(ctx)}`. Every op replays through
the owning module's own public API wherever the operation is exactly invertible that way, rather than
poking module-owned state directly:

* **Terrain raise/lower** — a pure additive falloff (`H[i] += amount·f`), so the exact inverse is
  calling `terrain.raise` again with `-amount`. Every `(x,z,r,amount)` applied during a stroke is
  recorded and replayed (negated for undo, forward for redo) through `terrain.raise` — terrain's own
  chunk/water/texture refresh pipeline always runs correctly as a result.
* **Terrain flatten/smooth/paintBiome** — lossy (blend-to-target / averaging / hard set), so instead
  the *touched cells'* value is captured the first time each is touched in the stroke (a `Map`, not a
  full-array clone — cheap even for a large radius), and undo/redo write those exact values back into
  `world.terrain.heights`/`.biome` directly, then call `terrain.raise(cx, cz, coverR, 0)` — a
  zero-amount call that runs terrain's complete `afterEdit()` pipeline (chunk rebuild, water check,
  control-texture upload, `terrain:modified`) with no actual height change. No terrain-internal access
  is used; both tricks work purely through the public API in `terrain/README.md`.
* **Zone paint/erase/fill** — replays through `zoning.paintCells(indices, zone)` (grouped by each
  cell's captured before/after zone value), so `zoning`'s own habitat/fence rebuild and NO_BUILD
  recompute always run — never a raw `world.grid.zone` write.
* **Road add/bulldoze, building place/bulldoze, animal release/delete** — these are id-returning
  operations with no in-place inverse (`roads.addRoad`/`buildings.place`/`animals.spawn` all mint a
  *new* id), so undo/redo call the module's own add/remove function with the recorded parameters and
  rewrite the op's own closure state with whatever new id comes back, so a further undo/redo cycle
  keeps working. Known consequence: an undone-then-redone road/building/animal has a **different id**
  than the original (documented in Known gaps).
* **2026-12-30, no refund without effect.** An op returns `false` when it found nothing to change; then no money moves, the step
  is dropped and the player is told. Roads: a branch splits the road it starts from, so the ids an op recorded are gone. Ops
  keep the course of each edge instead (`roadEdit.pieceOf`) and act on whatever lies there now, refunding the share removed.
  Buildings come back under their old id (`place(..., {id})`), a ruin comes back as a ruin and is worth $0 both ways. Animals get a
  new id; `S.liveAnimal(old)` follows it. Zones: a building or road takes the zone off its cells and removal leaves them
  unzoned, so every such op keeps a copy of the zone grid (64 KB) and `healZones()` repaints what the undo freed.
* **Road upgrade** changes `kind`/`width` on the live edge from `roads.getEdge()`, bumps `world.roads.version` and calls
  `roads.rebuild()`: a write into roads' data, because remove + add would strand every truck on the edge. `roads.setKind(id, kind,
  width)` is used instead as soon as roads has it.
* Cost (see below) is refunded/recharged symmetrically inside every op's `undo`/`redo`.

## Player path (2026-12-24)

`node tools/player-path.mjs` plays the real game with mouse and keyboard. It exists because the fidelity scenarios call module
APIs directly and never noticed that every animal cost $750, that *Relocate* and three of the four overlays did nothing, or that
the Bulldoze card ignored buildings. What changed:

* Prices: animals cost `simulation.species(id).price`, roads `COST.roadPerMetre`, earthworks by volume, levelling by area. The
  toolbar reads the same numbers through `prices()`; `salePrice(species)` is what *Sell* pays (60 %). Nothing is bought on credit.
* `animal` option `move: <id>` relocates one animal (`animals.relocate`), undoable.
* `overlays.js` (was `vegoverlay.js`): `MapOverlay` modes `vegetation | habitat | happiness`, plus `RoadUseOverlay`.
  Live overlays refresh every 2 s while shown.

## Cost model (`common.js` `COST`, `spend()`)

`world.economy` is owned by `simulation`. `spend(ctx, amount, reason = 'tools')` charges through
`simulation.spend(amount, reason)` (public since 2026-09-08, `docs/requests/tools.md` #1), so every
tool cost lands in `getSpendLog()`; only when simulation is not loaded is nothing charged (per spec:
"cost charged to world.economy if simulation is present").

| action | cost |
|---|---|
| terrain raise/lower | `|Δheight| · radius² · 0.5 · 3.5` accumulated over the stroke |
| terrain flatten | `radius² · 0.35 · 3.5` per application |
| terrain smooth | `radius² · 0.12 · 4` per application |
| terrain paintBiome | `π·radius² · 0.6 · 0.02` per application |
| road add | `length(m) · 22 · KINDS[kind].cost` |
| road bulldoze | refunds 50% of the same formula |
| zone paint/erase/fill, deleting a habitat | `cellsChanged · 0.15` ($94 a hectare); repainting a cell with its own zone is free |
| road upgrade | length × the difference in price per metre |
| building place | the catalogue's `cost` (`buildings.getType(type).cost`) |
| building/generic bulldoze | refunds 50% of the building's `cost`; a burnt building pays nothing |
| animal release | flat 750 per animal |

These are original numbers (not sourced from a spec table) tuned only to be non-trivial relative to
the default starting cash (250,000) — see Known gaps for how quickly a lodge (320,000 alone) still
puts the demo session into debt.

## Delete confirmation

`requestDelete()` (bound to Delete/Backspace while the select tool is active and something is
selected) is a **two-press confirm**: the first press starts a 3-second window and emits
`tool:confirmRequest` + `ui:notify`; a second press on the *same* selection within that window
performs the bulldoze (building/animal/road). On a habitat it erases the zone; the first message names the price and
how many animals stay behind without a habitat. Undo restores the cells and the name. Escape cancels a pending confirmation.

## Select/inspect tool — how picking works

`pickEntity(ctx, x, z)` in `common.js` finds the nearest building (within `hypot(w,d)/2 + 1.2`
of its footprint), animal (within 2.4 m), road (`roads.nearestEdge(x,z,6)`) or habitat
(`world.grid.habitatId` at the clicked cell), in that priority order by distance. This is a
radius/nearest-lookup against public world state, **not a true mesh raycast**: `buildings` and
`animals` render everything through `InstancedMesh` and expose no public per-instance→record-id
mapping (that bookkeeping is private to each module), so a real raycast-and-resolve-instanceId
pipeline is not available through the documented contract. Documented as a known simplification, not
a bug — it is reliable and cheap, and degrades gracefully (never throws) when a module is absent.

## Events

| event | direction | payload |
|---|---|---|
| `tool:selected` | emits | `{tool, options}` — on every successful `activate()` |
| `tool:preview` | emits | live quote for ui's pill, or `null` to clear it — road (see Road quote), plant, fire, wildlife |
| `tool:applied` | emits | `{tool, detail}` — after every committed action (stroke end, road commit/bulldoze, building place/bulldoze, animal release/delete, zone stroke/fill, undo, redo) |
| `tool:confirmRequest` | emits | `{kind, id, message}` — first Delete press on a selection |
| `selection:changed` | emits | `{kind, id}` — `world.selection` owner |
| `ui:notify` | emits | `{level, text}` — missing-module refusals, placement failures, confirm prompts |
| `economy:updated` | emits (via `simulation.spend`) | `{cash, income, expenses, day, spend, reason}` — after every `spend()` |
| `selection:clear` | consumes | ui closed the panel (X or Esc): clears `world.selection` |
| `input:down` / `input:up` | consumes | core's raw pointer events (`{button, ground}`) |
| `input:key` | consumes | core's raw key events (`{code, key, shift, ctrl}`) — Escape / Delete / Ctrl+Z / Ctrl+Y handled centrally, then forwarded to the active tool |
| `tool:request` | consumes | `{tool, options}` from `ui` (toolbar cards, sidepanel Demolish/Sell/Remove) — ui's dotted names are translated to `activate()`: `terrain.raise` → `('terrain',{mode:'raise'})`, `road.gravel` → `('road',{kind:'gravel'})`, `zone.habitat`/`zone.erase` → `('zone', …)`, `building.place` → `('building', options)`, `animal.place` → `('animal', options)`, `bulldoze`/`animal.sell` with `options.id` → delete that entity (panel buttons skip the second confirm; no id → road-bulldoze mode), `select`/`null` → `deactivate()` (wired 2026-09-25 — before that nothing subscribed and every ui button was dead, critic tools round 4) |

## Presets (`showcase.js`)

`stage()` always replays the same **scripted, deterministic session** first — no real pointer events;
every action goes through `ctx.modules.get('tools')`'s own public API plus synthetic
`input:down`/`input:up`/`input:key` events on `ctx.events` (exactly the path a real click takes):
generate terrain -> raise at 3 points -> draw a gravel road (5 points, an S-curve over the seed's
river, picking up a bridge) -> paint a habitat (if `zoning` is loaded) -> place a lodge + a gate
(spiral-search for a valid `canPlace()` spot, force-placing only as a last resort) -> release 3
zebras inside the painted habitat. Then each preset leaves a different tool live in-frame:

| preset | tod | what it shows |
|---|---|---|
| `overview` | 15 | wide shot after the scripted session: the curving gravel road and its bridge, the gate, the lodge, and the painted habitat. The three scripted terrain raises are single clicks (~8 cm each) — they exercise the tool and undo stack but are not visible at 640 m |
| `road` | 16 | road tool **live**: a new paved path whose start point node-snaps onto the end of the committed gravel road, with the preview ribbon, per-segment grade colouring, and the cyan snap-indicator ring on that snapped start point (2026-09-25: the ring also marks the committed point the path is pinned to — before, it only tracked the live cursor, which never snaps in this preset, so `snap.visible` was false) |
| `terrain` | 16.5 | terrain tool **live**: the ring cursor over a mound raised by a bounded, deterministic number of applications (see Known gaps for why the drag is frame-bounded, not wall-clock-bounded) |
| `building` | 17 | building tool **live**: the real placed lodge, plus a ghost preview nudged onto it — red (invalid: `occupied`) — demonstrating `canPlace()` validity colouring |
| `close` | 16.5 | select tool: the lodge picked (`tools.select('building', id)`), the pulsing selection-marker ring visible |
| `night` | 21.5 | the same park after dark, lodge still selected |

## Measured (SwiftShader software GL, 1280×720, seed 1, re-measured 2026-09-25)

Re-measured via `__SIM__.capture(false)` in headless Chrome (`tools/screenshot.mjs`'s PNG capture is broken in
this environment — `dataUrl` comes back null — but the stats path is the same). This session's environment ran
several other builder agents' own headless Chrome captures concurrently, which under SwiftShader's software
rasterizer makes `elapsedMs`/`fps` wildly unrepresentative from run to run (correctly: `CLAUDE.md`/
`ARCHITECTURE.md` both call out that fps under SwiftShader is not the budget metric). `errors`/`drawCalls`/
`triangles` were stable and 0 errors across every capture.

| preset | draw calls | triangles | console errors | tools `updateMs` |
|---|---|---|---|---|
| `overview` | 107 | 3,556,096 | 0 | 0.008 |
| `road` | 140 | 3,654,537 | 0 | 0.022 |
| `terrain` | 120 | 3,197,319 | 0 | 288.7 during the held stroke (peak 671.8) — the known-gap terrain cost, see below |
| `building` | 96 | 3,244,605 | 0 | 0.091 |
| `close` | 121 | 3,100,958 | 0 | 0.000 |
| `night` | 108 | 3,510,374 | 0 | 0.000 |

Outside the `terrain` preset's deliberately held stroke, the steady-state `tools.update()` cost is ≤0.1 ms
(the marker/ring/ribbon updates are typed-array writes and a handful of reused scratch vectors). The `terrain`
EMA is the documented stroke cost: every held frame calls `terrain.raise()`, which runs terrain's full
`afterEdit()` — see Known gaps.

These totals are the **whole frame**: `tools` auto-loads every optional module that exists in this
repo (`terrain`, `roads`, `zoning`, `buildings`, `animals`, `simulation`, plus `environment`/`props`
as *their* dependents), so terrain's chunked splat mesh and props' instanced vegetation dominate the
count the same way they do in every other builder's showcase — `tools`' own contribution is the ring
cursor (1 draw call), the road ribbon + markers + snap ring (3 draw calls), the selection marker (1
draw call) and the building ghost (drawn by `buildings.preview()`, not this module) — at most ~5 draw
calls and a few hundred triangles, well inside any reasonable per-module soft cap.

## Fire tool (Wave P2, 2026-09-26)

`FireTool` (id `fire`, needs `simulation`) has two modes, exposed as a toolbar "Fire" category (hotkey 8):

* **Firebreak** (`fire.firebreak`, drag): extends a cleared stroke through
  `simulation.firebreak(x0,z0,x1,z1,width)` in ~16 m segments while the button is held
  ($200/ha). The strip's total fuel drops below the 0.06 carry-fire line, so wildfire cannot cross
  it; regrowth is slowed to ~15 % rate, so long games need re-cutting. Emits
  `vegetation:changed` for the strip so props/overlay rebuild immediately.
* **Water drop** (`fire.water`, click): `simulation.waterDrop(x,z,radius)` wets a disc
  ($120/ha); wet cells cannot ignite or carry fire while wetness (> 6 days) lasts. `[` `]` resize.

No undo in v1: the ground change regrows naturally and the charges are in
`simulation.getSpendLog()`. Verified live: `fire` in `availableTools()`, Fire category rendered,
firebreak 0.23 ha/$46 and water 0.33 ha/$40 charged (`tools/shots/p2-tools-eval.json`).

## Wildlife tool (Wave P5, 2026-10-01)

`WildlifeTool` (id `wildlife`, needs `simulation`) — toolbar "Wildlife" category (hotkey 9), two modes:

* **Salt lick** (`wildlife.saltlick`, click): `simulation.placeSaltLick(x, z)` — $3,500, refused
  outside a habitat (the sim's own notify explains why; the tool draws nothing on refusal).
* **Spray** (`wildlife.spray`, click): `simulation.sprayLocusts(x, z, radius)` — cuts locust swarm
  density in the disc by 80 %, $180/ha; `[` `]` resizes the disc. Useless on a swarm that has
  already moved on — the sim charges nothing when no swarm overlaps.

Both route through simulation APIs (`spend` books `saltlick` / `spray` reasons); the tool never
writes `world.*` itself. No undo: licks are removable via `removeSaltLick` (no refund), spray is
instant. The P5-era `fire` tool's water drop shares the disc-resize pattern.

## Overlay tone escape (V2 part 2, 2026-12-19)

Every cursor/preview material here is authored flat (`toneMapped: false`, additive or alpha-blended)
— but that flag is a CANVAS-path contract: through the effects pipeline the chain renders linear and
`OutputPass` ACES's the buffer with the frame's exposure, which at night washed the authored colours
toward white (the ring cursor read 251/255/252 at 21.5 h). At init the module now wraps all six
overlay materials (ring, ribbon, node markers, snap indicator, selection marker, vegetation overlay)
in `ctx.materials.withToneMapEscape`: the colour is divided by the pipeline's full ACES input scale
while the chain is on, so `final = ACES(authored)` at any time of day; the pipeline clears the flag
when it is off and the direct path is bit-unchanged. Measured (effects README, part 2): the mint
reads within 32/255 of the direct path at night vs a 258/255 wash before; draws unchanged.

## Known gaps (honest)

* **Plant tool:** click-per-disc only (no drag strokes — `plant()` charges every cell in the disc, so a drag
  would re-charge overlapping cells); the overlay is draped at 8 m vertex spacing and can clip into steep
  slopes; on the untouched map the forage overlay is mostly uniform straw (the seeded savannah is uniform) —
  it becomes informative after grazing, drought or planting.

- **Terrain drags are still over the 1.5 ms guide**, but no longer pathological. Every held frame calls
  `terrain.raise()`, which runs terrain's `afterEdit()`. Profiled 2026-09-25 (CPU profile of a held
  drag, 30 frames, full game): 187 ms/frame, 135 ms of it terrain re-packing the *whole* 513² control
  texture per edit. Terrain now repacks only the edited rect (byte-identical weights): tools
  `updateMs` 83 → **14 ms mean, 34 ms peak**. What remains: chunk rebuild/height texture/reclassify per
  edit, roads re-conforming on `terrain:modified`, and three re-uploading the full control textures
  on the render side. Coalescing brush applications across frames would divide it further.
- **Road preview has no straight mode** (the spec asks for straight/curve modes; two points give a straight
  road). The ribbon now follows the terrain under each edge
  (2026-09-25) instead of a flat cross-section, but still draws with depth test on.
- **Selection marker**: sized from the building footprint (half-diagonal + 1.5 m) with a thin band for
  large radii (2026-09-25: the fixed 4 m ring sat hidden under the lodge); it follows walking animals
  every frame. Large rings are draped over the terrain; the ring is depth-tested, so the building hides
  the far arc of its own ring.

* **Terrain stroke amount is now frame-count-capped, not truly continuous-real-time.** A raise/lower
  stroke stops accumulating height once it has moved 14 m total (`MAX_STROKE_RISE` in
  `TerrainTool.js`), regardless of how long the drag is held. This was added as a direct fix for a
  real bug found while shooting the `terrain` preset in this shared, heavily-contended environment: an
  open stroke left running across the screenshot tool's ready+settle window grew by
  `strength · Σdt` — and `Σdt` scales with how many real animation frames land in that wall-clock
  window, which under concurrent SwiftShader load in this session ranged from a handful of frames to
  several hundred over minutes, once producing a mound so tall the preset's camera ended up **inside**
  it (a blank sky-coloured capture, 0 console errors, drawCalls/triangles matching the real scene — the
  camera was simply embedded in solid terrain looking through unrendered backfaces). The cap fixes
  this for real gameplay too (a stuck mouse button can no longer dig/build without bound), not only for
  the showcase.
* **Select/inspect picking is radius/nearest-based, not a true mesh raycast** (see "How picking
  works" above) — a deliberate simplification given the public API contract, not a bug, but it means a
  click just outside a building's true (rotated) footprint but inside its bounding circle can still
  pick it, and a click on a building that visually overlaps another from the camera's angle always
  resolves to whichever is *nearest in (x,z)*, not whichever is topmost on screen.
  Documented in `docs/requests/tools.md` if the alternative (a real per-instance pick id) is ever added.
  Roads (`nearestEdge`) is the only kind that would already support closer-to-true picking.
  Not fixed this round: there is nothing to raycast against that resolves to a stable id.
- **Undo/redo of road/building/animal actions changes the entity's id.** `roads.addRoad`,
  `buildings.place` and `animals.spawn` all mint a fresh id on every call — there is no "restore under
  this exact id" entry point in any of the three modules — so undoing a bulldoze and then redoing it
  (or vice versa) leaves a *different* id than whatever existed before, even though position/type/kind
  are identical. After every undo/redo, a selection whose entity no longer exists is cleared
  (`selection:changed` → `{kind: null, id: null}`); before 2026-09-25 undoing a placement left the
  selection on the deleted id (critic round 4). Terrain and zone undo/redo have no such issue (they mutate the shared array in place).
- **`zoning`'s `paintCells` cannot directly restore a captured `NO_BUILD` cell** (only
  `HABITAT|VISITOR|SERVICE|NONE` are valid paint targets) — zone undo/redo remap any captured
  `NO_BUILD` value to `NONE` on restore and rely on `zoning`'s own `recomputeNoBuild()` (called from
  every `paintCells`) to re-assert `NO_BUILD` on any cell that is still actually blocked by water/road.
  This is correct today (`recomputeNoBuild` is a pure function of terrain/road/water state, not
  history) but is a documented assumption — see `docs/requests/tools.md` #2.
* **No true per-tool DOM UI** — the toolbar/panel/radius-and-strength readout the player would see is
  `ui`'s job; this module only exposes `activate()`/`setOption()`/events for `ui` to drive and renders
  every visual cue directly in the WebGL canvas (ring cursor, road ribbon, ghost, selection marker),
  per ARCHITECTURE §2's DOM-ownership rule.
* **Shift+wheel radius adjustment is only a best-effort extra.** `CameraRig`'s `wheel` listener always
  zooms the camera with no modifier check (`src/core/CameraRig.js`), and `tools` cannot intercept or
  cancel that from its own `wheel` listener on the same canvas — both fire. `[`/`]` (radius) and
  `,`/`.` (strength) are the reliable keyboard path. See `docs/requests/tools.md` #3 for the one-line
  `CameraRig` change that would let `tools` own shift+wheel exclusively.
* **`ZoneTool` is exercised through the now-real `zoning` module** (it did not exist for part of this
  build) — `paint`/`erase`/`fill`/`setOverlay`/`getZone` signatures match `zoning/grid.js` exactly and
  the showcase's habitat-paint step runs for real (see Measured), but fill-mode and erase-mode have
  only been exercised by hand, not through a dedicated showcase preset (the spec's five named presets
  don't include one) — `mode: 'fill'`/`'erase'` are implemented and lint-clean but less battle-tested
  than `mode: 'paint'`.
* **Building/road/animal cost numbers are original, not sourced from a design doc** — see "Cost
  model" above; a full-price lodge (320,000) alone exceeds the default starting cash (250,000), so the
  showcase session's final `world.economy.cash` is deliberately negative. This is not a bug (there is
  no hard floor on `spend()`, matching there being no bankruptcy enforcement in this module — that is
  `simulation`'s job) but is worth knowing before reading the measured-numbers economy snapshot.
* **Grade-warning threshold (12%) is checked per preview-ribbon sample against the previous sample**,
  not against the eventual baked road mesh's actual per-vertex grade (`roads`' own ribbon builder may
  smooth/bank differently) — the preview is a good guide, not a guarantee that a red-highlighted
  stretch will still read as steep once `roads.addRoad()` builds the real terrain-conforming mesh.
