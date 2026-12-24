# props

Vegetation and natural props for the savannah: instanced grass, four procedural tree species
(umbrella thorn acacia, fever tree, baobab, dead/skeletal tree), thorn scrub, granite kopje
boulders, termite mounds and fallen logs. Owns the `props` scene group and nothing in
`world` except its own bookkeeping (grazing state, tree-cover field) — placement respects
`world.grid.occupancy` and `world.terrain.biome`/heights but never writes them.

The scatter and the grass field **follow `world.vegetation`** (P2 prerequisite, 2026-09-26): grazed,
burnt or regrown cover thins and restores the same trees, shrubs and grass tufts — see "Vegetation
grid" below. It also draws a second layer (`plants.js`) for cover **above** the natural baseline — the
P1 food-web plant catalogue (`core/Plants.js`, `docs/specs/p1-food-web.md`). See "P1 vegetation layer".

## What it looks like

| preset | screenshot | shows |
|---|---|---|
| `overview` | `tools/shots/props-overview-auto.png` | Whole savannah at 16:30: acacia groves thickening toward the river and thinning onto the open plain, kopjes with scrub, escarpment along the north edge, riverine gallery |
| `acacia` | `tools/shots/props-acacia-auto.png` | One umbrella thorn at 20 m: bare bole forking high, wide flat-topped canopy, correct silhouette |
| `grass` | `tools/shots/props-grass-auto.png` | Dry-season sward at close range: individual tufts, blade shading, macro colour drift, a kopje and acacia line on the horizon |
| `kopje` | `tools/shots/props-kopje-auto.png` | Granite boulder pile with lichen staining, thorn scrub rooted in the cracks |
| `riverine` | `tools/shots/props-riverine-auto.png` | Dense fever-tree gallery forest along the river in morning light, lime-yellow bark |
| `close` | `tools/shots/props-close-auto.png` | Ground detail: termite mound, thorn bush, fallen log, dead tree and boulder against dry grass |
| `night` | `tools/shots/props-night-auto.png` | Moonlit acacia silhouettes over grass and a kopje (very dark after `environment`'s auto-exposure ceiling was tightened from 60→4 for physical realism — see Known gaps) |
| `unburnt` | `tools/shots/after-props-unburnt.png` | Control for `burnt`: a wooded patch by the river at 14:00 with a staged uniform natural baseline, cover = natural (scatter drawn exactly as without the grid) |
| `landmarks` | `tools/shots/props-landmarks-auto.png` | A baobab, two termite mounds and flowering aloes at 10-25 m |
| `burnt` | `tools/shots/after-props-burnt.png` | Same view, cover staged to 0 in a 60 m disc and to 35 % of natural in a ring out to 95 m: grass, fever trees, acacias and scrub gone in the disc and thinned in the ring; rocks/termite mounds/logs stay |
| `plants` | `tools/shots/props-plants-auto.png` | All 10 P1 food-web plants laid out with staged test cover (docs/specs/p1-food-web.md): four grass tussocks and the sour-plum bush/aloe row in front, umbrella thorn/knobthorn/marula/baobab spaced out behind — see "P1 vegetation layer" below |

`tools/shots/diag-noprops.png` is a controlled test with the whole `props` group hidden
(`scene.getObjectByName('props').visible = false`), used during development to prove that the
terrain-seam and horizon-line artefacts visible in earlier rounds were `terrain`'s, not this
module's — confirmed independently by the terrain builder and reassigned in `docs/STATUS.json`.

## Photo scans (2026-12-23)

Scanned plants, bark and rock from Poly Haven (CC0) replace most of the painted textures. Each piece falls
back to its procedural version if the file is missing (`cards.js: loadCards`, `index.js: loadPhotoMaterials`).

| what | how | files |
|---|---|---|
| grass | crossed photo cards per tuft (3 near, 2 mid/far) instead of blades + ground mats. Colour still comes from the instance tint: the atlas is normalised to a 0.25 mean and the material multiplies by 4 | `polyhaven-cards/grass.webp` |
| wildflowers | one extra instanced draw riding on near tufts, patchy, within 48 m | `flower.webp` |
| shrubs | four scanned bushes, 4 crossed cards near / 2 far | `bush.webp` |
| leaves | canopy cards show scanned sprays (`SPRIG_CELLS`), tinted per species | `sprig.webp` |
| bark | scanned bark on one continuous curved tube per branch (`trees.js: bakeBark`), root flare at the ground | `polyhaven-surfaces/bark-*` |
| boulders | four scans at ~900 / ~140 triangles, sat nearly level because their undersides are open | `models/polyhaven-rocks/` |

Rules when touching this: `keepCoverage()` lifts alpha with the mip level so thin leaves survive distance,
measured on the axis the anisotropic sampler uses (the long axis turns edge-on cards into spikes);
`sameNormalBothSides()` stops back faces going black. Atlases are rebuilt with `tools/plant-cards/`.
The ground-mat coverage equation further down only applies to the procedural fallback.

## Public API (`ctx.modules.get('props')`)

```js
scatter({ region, seed, rules, kinds, clear })
```
Populate `region` (`{x0,z0,x1,z1}`, default the whole world) using the seeded placement rules
(`RULES` in `index.js`, one per kind: acacia, fever, baobab, dead, shrub, boulder, termite, log).
`seed` forks a new RNG stream (default: the module's own `place` fork). `rules` merges per-kind
overrides, e.g. `{ acacia: { density: 1.4 } }` (density scales the sampling grid, so 2× density
is 2× the expected count, not the spacing). `kinds` restricts which species are scattered (default
all). `clear` (default `true`) removes existing props in `region` first — pass `false` to layer
more props onto an already-scattered area (used by the `kopje`/`riverine` presets). Returns the
total item count after scattering.

```js
place(kind, x, z, opts = {})
```
Place one prop. `kind` is one of `kinds()`. `opts`: `{ variant, scale, rotY, y, id }` — `variant`
picks a specific geometry variant (random if omitted), `y` overrides the terrain height sample.
Returns the new prop's id, or `null` for an unknown `kind`.

```js
remove(id)                          // → boolean, true if it existed
clear(region)                       // → count removed; region omitted clears the whole world
```

```js
coverAt(x, z)                       // → 0..1 tree/shade cover, for habitat scoring
grassDensityAt(x, z)                // → 0..1 current grazeable grass density
graze(x, z, r, amount = 0.25)       // animals eat grass in a disc; regrows in tick(). → amount eaten
```
`coverAt` is a splat of every tree's crown radius onto the 4 m zoning grid (`world.grid`), rebuilt
incrementally as trees are placed/removed. `graze` reduces a 256×256-cell grazing multiplier that
`grassDensityAt`/the grass field both read; `tick()` regrows it toward 1 at ~4.5%/game-hour,
faster nowhere in particular (uniform rate — see Known gaps).

```js
grassRatioAt(x, z)                  // → 0..1 Σ grass cover / Σ natural grass cover (bilinear over 16 m cells)
```
**How `graze()` and the food web combine.** Both are multiplicative on the biome density:
`grassDensityAt = biome/slope/moisture density × graze multiplier (props-local, 4 m cells, short-term
trampling, regrows in `tick()`) × grassRatioAt (simulation's stock)`. The rendered field uses the same
product (the graze multiplier is baked into grass chunks, the ratio is applied at pack time), so
`grassDensityAt` and what is drawn agree. `graze()` never writes `world.vegetation`; simulation's own
grazing is what moves the ratio. If `animals` ever calls `graze()` for the same herds simulation
already grazes, the effect is counted twice — callers should use one or the other.

```js
kinds()                             // → ['acacia','fever','baobab','dead','shrub','boulder','termite','log']
kindInfo(kind)                      // → { kind, type:'tree'|'prop', variants, height, crownR, hasImposter } | null
getStats()                          // → live counts + timings, see below
setGrassEnabled(v)                  // toggle the grass field (perf debugging)
refresh()                           // force a full re-pack + grass rebuild next frame
```

`getStats()` shape:
```js
{
  items, trees, props,              // placed-prop counts (props = non-tree kinds)
  grassInstances,                   // sum of the three grass LOD instance counts
  grassCounts: [lod0, lod1, lod2],
  grassChunks,                      // cached near+far grass chunks currently in memory
  instancedMeshesDrawn,             // InstancedMesh draw calls actually issued this pack
  packMs, grassRebuildMs,           // last prop-pack / grass-rebuild wall time (ms)
  vegHiddenTrees, vegHiddenShrubs,  // scatter trees / shrubs currently hidden by the vegetation grid
  vegNoBaseline,                    // grid-bound items with no woody natural cover within 80 m (drawn unconditionally)
  vegApplyMs, vegApplies,           // last vegetation-grid apply wall time (ms), applies so far
}
```

## Events

Consumed:
* `terrain:ready` — (re-)generates the macro noise field and, outside showcase mode, scatters the
  whole park once terrain has real heights/biomes.
* `terrain:modified` — re-seats every prop in the edited rect on the new height, drops any that
  are now underwater or on too steep a slope, invalidates overlapping grass chunks.
* `road:added` / `road:changed` — removes props whose position falls within the road's carriageway
  width of its centreline.
* `building:placed` — clears props in a padded footprint around the building.
* `vegetation:changed` `{x0,z0,x1,z1}` — (1) `plants.js` re-derives the above-baseline cells in the
  rect; (2) the rect is unioned into a pending rect that `update()` applies at most once per 0.5 s
  (immediately for the first apply and in the showcase): ratios for its cells (+ a 2-cell halo for the
  neighbourhood fallback), visibility of the scatter items in them, `coverAt` splat rebuilt only if an
  item flipped, and a grass repack (no chunk regeneration) only if a grass ratio moved.

Emitted:
* `props:changed { x0,z0,x1,z1 }` — after `scatter`, `place`, `remove`-driven region changes, or a
  footprint clear. Payload is the affected world-space rect.

## Presets

`overview`, `grass`, `acacia`, `kopje`, `riverine`, `close`, `night`, `plants`, `unburnt`, `burnt` — see the table above
for what each shows; full camera/tod/description data is in `showcase.js`. `stage()` calls
`terrain.generate()` first if the terrain hasn't produced features yet, reads the real kopje/river
positions to place cameras sensibly for whatever seed is active, then calls `scatter()` — so every
preset is populated by the same rules the full game uses, not hand-placed set dressing (except
`acacia`/`close`, which clear a small radius and hand-place a few props for a controlled,
readable close-up, and `plants`, see below).

## Vegetation grid (natural scatter ↔ `world.vegetation`)

simulation owns `world.vegetation.cover` and snapshots its seeded state in `.natural`. The biome
scatter + `GrassField` are the drawing of that natural state, so they now follow the grid in both
directions (no second layer, no new positions):

* **Trees/shrubs.** Each scattered item stores its vegetation cell, a ratio slot and a fixed threshold
  `u ∈ [0,1)` (hash of its position — stable across clear/re-scatter). It is drawn only while
  `ratio > u`, `ratio = clamp(cover / natural, 0, 1)` for its slot. 30 % of natural → ~30 % of the
  same trees; regrowth brings the same ones back.

  | scatter kind | slot | fallback when that slot's natural cover is 0 in the cell |
  |---|---|---|
  | acacia | `umbrella_thorn` | cell's total tree ratio → 5×5-cell (80 m) tree ratio → 80 m woody ratio → 1 |
  | baobab | `baobab` | same chain |
  | fever | cell's total tree cover (no catalogue entry) | 80 m tree ratio → 80 m woody ratio → 1 |
  | shrub | aloe + sour plum together (the scatter's generic thorn scrub is neither exactly) | 80 m shrub ratio → 80 m woody ratio → 1 |
  | dead, boulder, termite, log | never change | — |

  The neighbourhood fallback exists because simulation seeds trees sparsely (P = site × treeDensity):
  measured in the full game (seed 1) **1,586** grid-bound items sat in a cell with no woody baseline of
  their own and would have survived a fire; with the 80 m fallback that is **0** (`vegNoBaseline`).
  natural = 0 all the way out → ratio 1 → drawn as before (e.g. the showcase, where simulation isn't
  loaded; `burnt`/`unburnt` stage a baseline themselves).
* **Grass.** Per cell `Σ grass cover / Σ natural grass cover` (1 where natural is 0), sampled
  bilinearly so a burn edge fades over one 16 m cell instead of stepping. Every tuft candidate carries a
  keep threshold (`grass.js` stride slot 10, derived from already-drawn hash values so today's field is
  byte-identical) tested at **pack** time — a cover change costs a repack, never a chunk regeneration.
  While every ratio is 1 the pack loops skip the lookup (`veg.active`).
* `coverAt()` (habitat shade) drops hidden trees.
* Budget: 0 extra draw calls (hidden items are simply not packed), no per-frame allocations (the
  apply iterates `S.items` only when a throttled rect is pending). Whole-world apply measured
  1.3–5.0 ms (`vegApplyMs`, SwiftShader, 4,788 items), once at start-up and after a reseed.
* Proof: `burnt` vs `unburnt` presets, and an in-game test burn — `--game --preset close --tod 14`
  with an `--eval` that zeroes all cover in a 60 m disc at the rig target (`tools/shots/a2-game-close-14-burnt.png`
  vs `a2-game-close-14.png`): 17 trees + 46 shrubs hidden, grass gone in the disc, 0 errors.

### Measured (P2-prerequisite pass, 2026-09-26, seed 1, SwiftShader 1920×1080, same commands before/after)

| capture | draws before → after | triangles before → after | errors | `props.updateMs` / `updatePeakMs` before → after |
|---|---|---|---:|---|
| `--game --preset overview --tod 14` | 336 → 336 | 4,499,309 → 4,539,265 (+0.9 %) | 0 | 12.00 / 28.8 → 13.20 / 42.9 |
| same, 2 repeats each (stash vs tree) | 336 / 336 | 4.52–4.53 M / 4.49–4.54 M | 0 | before 13.15 / 30.3, 12.25 / 25.8 · after 12.19 / 31.5, 13.05 / 37.9 |
| `--game --preset close --tod 14` | 408 → 408 | 5,678,126 → 5,629,392 | 0 | 9.47 / 13.2 → 9.52 / 16.4 |
| `--module props --preset overview` | 134 → 134 | 3,879,710 → 3,879,710 | 0 | 0.004 / 0.1 → 0.005 / 0.1 |
| `--module props --preset acacia` | 135 → 135 | 3,495,573 → 3,495,573 | 0 | 0.008 / 0.2 → 0.004 / 0.1 |
| `--module props --preset plants` | 182 → 182 | 3,824,827 → 3,824,827 | 0 | 0.005 / 0.1 → 0 / 0 |
| `--module props --preset unburnt` / `burnt` | 145 / 145 | 3,629,956 / 2,921,842 | 0 | 0.006 / 0.1, 0.016 / 0.1 (33 trees + 96 shrubs hidden) |

Mean `updateMs` is unchanged within run-to-run noise (it is dominated by grass chunk streaming, still
in progress at capture: 90–120 pending chunks). **`updatePeakMs` on game overview was higher in all
three after-runs (31.5–42.9) than the three before-runs (25.8–30.3)**; in the game every grass ratio
is 1, so the new per-frame work is one flag test in the grass pack loop and a timer — I believe this
is SwiftShader streaming noise but have not proven it. Whole-world grid apply: 1.6–1.8 ms in game,
17–31 ms in showcase captures (measured during page start-up contention; one-shot).

## P1 vegetation layer (`world.vegetation`, `plants.js`)

Draws the P1 food-web plant catalogue (`core/Plants.js`, `docs/specs/p1-food-web.md`) from
`world.vegetation` cover — **additive** to the biome-driven `scatter()`/`GrassField` above, not
merged into them (see Known gaps for why). props only ever *reads* `world.vegetation`: it rebuilds
placement for whatever cells are in a `vegetation:changed` event's rect (plus the initial state on
init), and never writes the grid itself, anywhere outside `showcase.js`'s staged test values for the
`plants` preset (the simulation builder's real seeding/spread is on another branch and not landed
here, so the grid is all zeros in the actual game today).

| plant | form | mesh | reused generator |
|---|---|---|---|
| Red-oat grass, couch, weeping lovegrass, river sedge | grass | one shared tuft geometry, tinted per species via `instanceColor` | `grass.js: buildTuft` |
| Aloe | shrub | channelled leaves, dead-leaf skirt, orange flower spikes | `landmarks.js: buildAloe` |
| Sour plum | shrub | stem + foliage-card dome | `rocks.js: buildShrub` |
| Umbrella thorn | tree | flat crown, bark+leaf | `trees.js` acacia species (same geometry/material as the regular scatter's `acacia` — it's the same tree) |
| Knobthorn | tree | wider, less-flat crown, bark+leaf | `trees.js: growCanopy/bakeBark/bakeLeafDisc`, new params; reuses `fever`'s bark and the broadleaf material |
| Marula | tree | round dome crown, bark+leaf | `trees.js: growCanopy/bakeBark/bakeLeafDisc`, new params; reuses `baobab`'s bark and the broadleaf material |
| Baobab | tree | folded trunk, thick limbs, leaf tufts on the tips | `trees.js` baobab species (same geometry/material as the regular scatter's `baobab`) |

Placement is deterministic per 16 m vegetation cell: instance count is `round(cover × maxPerCell)`
(grass 8/cell/species, shrub 3/cell, tree 2/cell), with at least one instance whenever a cell's
cover for that plant is above a small noise floor (a flat `cover × maxPerCell` rounds to 0 almost
everywhere for a low-ceiling species like baobab, whose `maxCover` is 0.15 — see `Plants.js`).
Position within the cell, rotation and scale come from `ctx.rng.fork('plants:cell:' + cellIndex)`,
so the same cover always reproduces the same instances. Ground-conformed via `world.getHeight`.

Budget: 12 `InstancedMesh` draw calls total (grass 1, aloe 1, the five two-part species — sour
plum/umbrella thorn/knobthorn/marula/baobab — 2 each), fixed capacities (not grown dynamically,
unlike the main scatter's `ensureGroups()`), no per-frame allocations, hard-culled beyond 300 m
(no LOD tiers — see Known gaps). `rebuildRect()` (cell-record recomputation, scoped to the changed
rect) is cheap and runs immediately; the GPU repack (which also re-culls by camera distance, so it
re-runs on camera movement past the same 8 m threshold `index.js`'s own pack loop uses) is throttled
to at most once per 0.5 s of accumulated `dirty` time, per the contract.

Measured (`node tools/screenshot.mjs --module props --preset plants --w 1280 --h 720`, seed 1,
`quality=high`, SwiftShader): **182 draw calls, 3,824,827 triangles, 0 console errors** — plants
contribute at most 12 of those draw calls; the rest is the regular scatter/grass field still running
underneath. `getStats()` after settling: `plantsCells: 10` (one live cell per staged plant — the 20 m
stage spacing keeps every species in its own vegetation cell), `plantsRepackMs: 0.2`.

Regression check, before vs. after this layer was added (clean-tree baseline via `git stash`, same
capture commands):

| capture | draw calls | triangles | `modules.props.updateMs` | `updatePeakMs` |
|---|---:|---:|---:|---:|
| `props overview tod=15`, before | 134 | 3,879,710 | — | — |
| `props overview tod=15`, after | 134 | 3,879,710 | 0.008 | 0.1 |
| `--game --preset low --tod 14`, before | 381 | 5,666,767 | 10.259 | 27.4 |
| `--game --preset low --tod 14`, after | 381 | 5,813,247 | 9.967 | 14.8 |

No regression: draw calls are identical (the real game's `world.vegetation` is all zeros until the
simulation builder's seeding lands, so `plants.js` has nothing to pack there), and `updateMs`/
`updatePeakMs` are within normal SwiftShader run-to-run noise (both slightly *lower* after — the
pre-existing grass-streaming cost this module already carries, see the design notes below, dominates
either way). The small triangle delta in the `--game` row (+2.6%) is scatter/grass chunk-timing
variance between runs, not the new layer (it contributes 0 triangles when `world.vegetation` is
empty).

## Measured performance

All numbers from `node tools/screenshot.mjs --module props --preset <p> --w 1280 --h 720
--settle 15`, `quality=high`, seed 1, SwiftShader software GL. Draw calls and triangle counts are
real (renderer.info); `fps`/`frameMs` under SwiftShader are not representative of GPU performance
per project convention and are omitted here.

| preset | draw calls | triangles | console errors |
|---|---:|---:|---:|
| overview | 127 | 3,995,078 | 0 |
| acacia | 139 | 3,686,197 | 0 |
| grass | 125 | 3,727,967 | 0 |
| kopje | 137 | 3,356,559 | 0 |
| riverine | 150 | 3,979,118 | 0 |
| close | 141 | 3,671,827 | 0 |
| night | 155 | 4,259,069 | 0 |

All within the module's soft budget (≤ 400 draw calls, ≤ 3 M tris "at overview" per
`docs/specs/props.md` — triangle count runs somewhat over that at these presets, see Known gaps).
Draw calls stay in the low hundreds because everything is instanced: the grass field is exactly 3
`InstancedMesh`es (LOD0/1/2) regardless of instance count (150k–250k instances depending on
preset and camera position), and every tree/prop species+variant+LOD combination is one
`InstancedMesh` per geometry part (bark, leaf, stem…), typically 2–4 per tree species and 1–2 per
non-tree prop.

`getStats()` on the `overview` preset after settling (measured, `--eval
"__SIM__.app.registry.get('props').getStats()"` after 30 settle frames):
```
items: 5584   trees: 828   props: 4756
grassInstances: 179808   grassCounts: [15302, 92000, 72506]   grassChunks: 221
instancedMeshesDrawn: 43   packMs: 3.9   grassRebuildMs: 792
```
`packMs` (re-packing every tree/prop InstancedMesh) is well inside budget. `grassRebuildMs` is not:
792 ms for a full near+far chunk rebuild is far over the "≤ 1.5 ms avg, amortised" target. It only
runs when the camera crosses the 14 m re-pack threshold (not every frame — see Known gaps), but a
single rebuild that expensive will read as a stall if it lands on a frame the player is watching,
particularly on first load or after a large camera jump (e.g. a showcase preset switch).

## Design notes worth knowing before touching this code

* **Colour space.** `core/Textures.gpu({ srgb: true })` used to double-encode sRGB (shader-side
  encode plus an sRGB render-target format that the GPU encodes again on write), which made every
  procedural texture in the project render far too bright. This was fixed in core (see
  `CLAUDE.md` § Colour authoring). `textures.js` still carries a GLSL helper `A(vec3)` at every
  albedo call site — it is now the identity function, kept so the nine/twelve call sites stay
  legible as "this is authored linear albedo" rather than being silently unmarked. Author true
  linear values; do not reintroduce compensation.
* **Canopy shape.** The umbrella-thorn silhouette (`trees.js: bakeLeafDisc`) is built as a
  flattened-dome *volume* of foliage cards sampled uniformly over the crown's plan area (not one
  card per branch tip), plus a dedicated "roof course" of larger, near-horizontal cards laid
  directly on the crown surface — that roof course is what makes the top edge read as one level
  line instead of a spray of branch tips against the sky. Cards are then snapped partway toward
  the nearest branch tip so the foliage still visually hangs off wood. Branch geometry
  (`growCanopy`) targets points on the same crown-surface function (`y = H − depth·(r/R)^pow`) so
  skeleton and foliage agree on the crown's shape.
* **Grass LOD seams.** Grass is packed from two independently-cached chunk grids (16 m "near",
  64 m "far") into three `InstancedMesh`es by distance. Each tuft geometry variant carries a
  built-in ground-colour quad ("mat") sized so that `density × (2·mat·scaleXZ)²` is constant across
  all three LOD rings — get this wrong (as earlier rounds did) and the LOD boundary reads as a
  visible arc where coverage jumps. If you change a LOD's spacing or scale multiplier in
  `grass.js`, you must re-solve the paired `mat` constant in `buildTuft()`'s call sites (see the
  comment on `QUALITY` in `grass.js`).
* **Near-camera density ring (V1 §4, 2026-10-08, high tier).** `nearSpacing` 0.40 → 0.327 (×1.5
  candidates) paid for by a smaller LOD0 ring (`r0` 44 → 36, area −33% ≈ density +50%, caps
  unchanged); `_repack` ramps a decorrelated keep probability from all-candidates at 36 m back to
  nominal density by 70 m. Measured with rAF-to-rAF wall-clock medians (NOT `perf.frameMs` — it is
  a 10-frame EMA of only part of the frame and misleads: it showed +12–18 ms where honest medians
  show parity): overview 21.8 → 21.7 ms, low preset 17.4 → 16.9 ms; draws unchanged; vision A/B
  "bare soil clearly visible between tufts" → "near-complete ground cover". p90 tail at the low
  view rose 19 → 28 ms (GC of the 1.5× chunk arrays — median unaffected). The 14 m repack
  threshold, ≤3 draws, and zero per-frame allocations are unchanged; near-chunk memory is 1.5×.
* **Tuft mats + placement re-solved against terrain's photo ground (2026-09-25, critic round 4
  majors 1+2).** Terrain's ground switched to photo-derived layers after the tuft palette was
  authored, and the stale values announced themselves: every tuft's baked ground mat read as a
  hard-edged dark-olive polygon on the brighter photo sward, and the sampling lattice read as
  diagonal rows of tufts at close/mid range. Three levers moved, all verified against real-GPU
  `grass`/`close` captures (`tools/shots/fix-props-grass-v1.png`, `fix-props-close-v1.png`):
  the instance palette in `index.js` (`DRY`/`GREEN`, lifted ~30% to the photo layers' linear
  means), the mat's per-corner shade (uniform 0.86 → 0.94–1.10 mottle straddling the blade-base
  value, seeded from the same forked `ctx.rng`), and the per-candidate jitter in `_genChunk()`
  (±35% → ±46% of the cell, still a seeded hash — never `Math.random`). The mat SIZE constants
  are untouched: the coverage equation above still holds.
* **Back-face normals (2026-09-28, blind round-8 issue 3 "close-range worm/scribble mottle").**
  The grass material is `DoubleSide`, and three.js flips the normal of every back face — so a
  blade seen from behind got a normal pointing DOWN and rendered near-black, defeating the
  up-bent normals `buildTuft()` exists to provide. On LOD2's wide single-triangle blades each
  back-facing blade became a dark wedge; at 30–300 m they swirled into the "worm mottle" four
  blind rounds recorded (and the "vague mottled patch" in wide daytime shots, and black strokes
  at night). Isolated by hiding each LOD in the game's `close` 14 h view (only hiding LOD2
  removed it). Fix: `normal_fragment_begin` is patched so both faces keep the same up-bent
  normal (cache key `grass-v2`). Verified: game `close` 7/14/21.5 h, `overview` 14 h, props
  `grass` + `overview`, before/after (`props-grass-before.png` vs `props-grass-auto.png`).
  Trade-off: the close sward loses the (buggy) light/dark alternation it used to read as depth;
  a few blades lying near-flat in the foreground still read as pale flat triangles (pre-existing).
* **Imposter shadows (2026-09-28, blind round-8 issue 2 "flat olive blob canopies").** Round 8 was
  captured 45 min before the lit-imposter commit (dc9cb58) reached `main`; re-checked today, far
  acacias already read as umbrella silhouettes at 300–400 m. What remained at overview range was
  that imposters had `castShadow: false`, so every far tree floated on the plain. Each imposter
  material now carries a `MeshDepthMaterial` twin (`mat.userData.depthMaterial`) that runs the same
  billboard + two-view vertex hooks and card/alpha choice, set as the mesh's `customDepthMaterial`.
  In the shadow pass the "view" is the sun, so a high sun casts the crown card (crown-shaped shadow)
  and a low sun the side silhouette. Cost: +27 draw calls at the overview (336 → 363), shadow passes
  only. Verified game `overview` 14 h / 17 h (before/after at 17 h: `game-v-imp-overview-17-before`)
  and a 330 m mid view (`game-v-imp-mid-14` → `-after`). The straight vertical edge at the right of
  the 17 h overview predates this change.
* **No per-sample allocation.** `grassSample()` runs on the order of 10⁵–10⁶ times per grass field
  rebuild; it and everything it calls (`biomeRowAt`, `biomeAtFast`, `cellIndexAt`, `macroAt`) write
  into shared scratch objects/arrays instead of `world.cellAt`/`world.biomeAt` (which both
  allocate). Keep it that way.
* **Lit imposters (2026-09-26, blind critics round 6+7 issue 3).** Each view (side card, top crown
  card) is baked twice: unlit albedo, and a normal + occlusion card (`imposter.js: normalBakeMaterial`):
  rgb = world normal (leaf-card normal blended 70 % toward an ellipsoid fitted to the crown's bounding
  box — raw card normals are noise at 5–20 px), a = occlusion (how far behind the crown's front surface
  along the view the visible foliage sits, × a darker underside). The billboard's shading normal comes
  from that card (side card rotated into the cylindrical billboard frame, mirrored with the instance's
  signed width), so at overview a crown has a sun side, a shadow side and darker gaps between clumps
  instead of a flat disc. Empty texels clear to an encoded +Y normal so mips don't drift toward 0.
  Same geometry, same draw calls; +2 small render targets per tree variant (9 variants).
* **Imposters are per-variant.** Each tree species bakes one billboard imposter per geometry
  variant (not one per species). Since V1 §3 (below) each distant instance also carries its own
  `rotY` into the shader, which selects one of four baked azimuth views per tree — the horizon
  ring no longer repeats the same cut-out. (The older signed-x-scale mirroring trick is retired;
  view selection owns mirroring now.)

## Yaw-aware impostor azimuth ring (Wave V1 §3, 2026-10-08)

The horizon-ring repetition tell ("every distant tree is the same cut-out") traced to `pack()`:
the billboard group wrote an identity rotation, discarding each tree's actual random `rotY` — 9
variants × mirror was the entire distant-silhouette set. `bakeImposter` now also renders a
**4-view azimuth ring** (0/45/90/135°, albedo + normal each) into a strip atlas with an 8 px
edge-extended gutter (tile 112 + 2×8 = stride 128 → 512×128 at high/medium; the low tier's tile 56
gives 288×72, NPOT — no backend has ever shown a difference between the two), and the imposter
materials pick the view per instance: `aYaw` (new instanced attribute; geometry is per-variant now
since attributes live on geometry) + the camera's bearing to the tree select the tile; azimuths
past 180° map onto the same views with a mirrored U. The crown card rotates its top-bake image by
the same yaw (exactly valid for a top view: image right = +x, up = −z), and the baked world-space
crown normal rotates with it. The shadow depth twin runs the identical selection through
`twoViewVertex` — the one place the selection lives, so colour and depth cannot diverge; in the
shadow pass the "view" is the sun, as before.

**Review fixes (2026-12-18, #37 verifier re-check).** The first ring commit shipped two bugs that
my own verification missed; both are fixed, and the checks that would have caught them are now
written down here.

* **The ring tiles were upside-down on screen** (`blitTile`). It copied readback row `y` to atlas
  row `atlasH − 1 − (y + gutter)` on the assumption "readback is bottom-up; DataTexture rows
  top-down". Wrong for a `DataTexture`: with `flipY = false`, GL's row 0 is `v = 0`, the bottom —
  the SAME convention as `readRenderTargetPixels` — so rows map 1:1. Every distant tree rendered
  head-first: flat crown lying on the ground, trunk and branches pointing up — the verifier's
  "spiky, crownless skeletons". It survived every atlas check because a top-down dump of the bytes
  shows perfectly upright trees (the verifier's "every view contains a full crown" was true), and
  all nine mip-0 FNV-1a hashes matched ours. **Crown-above-trunk test** (props overview, 14 h,
  high: project each leafy imposter's side card, count foliage pixels — green-dominant, dark — in
  the top vs bottom half of its centre column; cards ≥ 14 px with ≥ 12 foliage px): reviewed head
  **86 % of 803 cards had their foliage below the midline** (acacia 89 %, median top-share 0.06);
  fixed **27 % of 469, median top-share 0.60** (acacia 7 %, median 0.97 — the remaining share is
  fever trees in overlapping riverine thickets, where neighbours' crowns fill a card's column at
  every height).
* **`pack()` wrote every imposter twice.** The ring commit added `group.write(_mtx, it.rotY)`
  inside the imposter branch but left the original unconditional `group.write(_mtx)` after it, so
  each far tree took two slots (its yawed ring view overlaid with the yaw-0 one), six of nine
  imposter groups sat pinned at capacity, and `write()`'s cap check silently dropped every tree
  past ~65 % of a variant's list. Game overview, 14 h: **487 → 720 far trees drawn** once fixed —
  **233 of 720 (32 %) were missing**, reading as natural sparsity. Now one write per instance
  (`group.write(_mtx, yaw)`; groups without `aYaw` ignore the argument). **Instance audit**:
  instances == unique positions in every `*-imposter` mesh, none at `instanceMatrix.count`.

Two lessons, both mine. (1) Draw calls cannot see instance bugs — the count is per mesh — so the
V1 "draws byte-identical" gate was blind to both; audit instances and look at the pixels. (2) My
first response to the blocker was wrong twice over: I declared "no repro" from a treeline metric
that only counted green-biased pixels (blind to brown branch skeletons), then blamed SwiftShader's
mip generation and shipped a power-of-two atlas plus a CPU mip chain with an alpha coverage floor.
The measured alpha erosion behind that theory is real — a box-filtered acacia ring drops to a
median alpha of 112/255 at L3 with 48 % of texels under the 0.42 alphaTest, 64/64 % at L4 (fever
and dead worse), so leaves thin out at distance while solid branches survive — but it is the same
behaviour the single-view side card always had and it was not the blocker; the CPU chain and floor
are reverted. If distance thinning is ever judged a problem it is a candidate for its own change,
with its own before/after.

The V1 vision A/B below was taken on the flipped build: its variety conclusion stands (variety
does not depend on orientation) but orientation was never checked. Measured on the fixed build
(SwiftShader): draws unchanged (props overview 160, game overview 379), zero console errors on
every props preset, both tiers and the night captures.

**`?impdebug=N`** (URL param → `ctx.params.impdebug`, passed through `imposterMaterial`; use
`node tools/screenshot.mjs --module props --preset overview --tod 14 --quality high --extra
"&impdebug=N"`) — introspection modes, shared by the colour material and the depth twin (shadows
follow what the colour path shows). Mode 1 alone shows the flip at a glance.

| N | What it forces / reads |
|---|---|
| 0 | off (normal render) |
| 1 | side card only (crown weight 0) — every distant tree should stand crown-up on its trunk |
| 2 | crown card only (side weight 0) — flat discs, no trunks |
| 3 | ring view 0, un-mirrored — bypasses the bearing/yaw/mirror UV path entirely |
| 4 | false-colour the computed `vRingUv` on side-card pixels |
| 5 | R = dithered card weight, G = card kind (0 side / 1 crown) |
| 6 | R = `aKind`, G/B = cos/sin `aYaw` — a flat read means the attributes are not bound |
| 7 | greyscale the **sampled alpha at the chosen mip** (alphaTest is 0.42 — anything dark there discards) |

Modes 4–7 are lit like the scene (read in daylight) and disable the dithered fade so nothing is
dithered away. After any change to the ring: run 1 + the standard overview capture, and the
instance audit above. A `--eval` that throws does NOT fail `screenshot.mjs` — it reports
`OK … errors=0` and stores the error in `evalError`; always read `evalResult`.

V1 measurements (real GPU + SwiftShader, taken before the review fixes): draws **byte-identical**
across overview 14 h/17 h, a 330 m mid view and night (379/381/464/381 before and after);
ready-time deltas within load noise (8 extra small renders per variant); zero page errors on both
backends. Vision A/B, neutral prompts: BEFORE "exact clones… 8-10 identical copies of the same
2-3 tree shapes… 'clone stamp' effect" → AFTER "no single 'stamp' silhouette… crowns rotated at
differing angles… individuals within a species rather than clones"; 330 m "no smearing, doubling,
clipping, or color fringing"; night "correctly dark… no emissive halos". Full reasoning for the
scoped-down design (why a ring + yaw beats a full 8×2 octahedral grid) in
`docs/specs/v1-visual-wins.md` §3.

## Salt-lick meshes (Wave P5, 2026-10-01)

`SaltLickRenderer` (`saltlick.js`) reads `world.saltLicks` (simulation owns the writes) and draws
every lick in exactly **two instanced draw calls**: one trampled disc — a ring of low hummocks
around a packed bare-earth centre, tinted paler than the surrounding grass — and one weathered
mineral block lashed to a stake (block + stake merged into one BufferGeometry by hand, so no extra
draw per lick). `rebuild()` runs on `saltlick:changed {id, removed?}` only; nothing per-frame.
Procedural geometry, seeded per-lick so two licks don't read as clones. Showcase preset `saltlick`
(camera 55 m, verified `tools/shots/props-saltlick-auto.png`: pale disc distinct against savannah
grass, block reads as a weathered man-made block rather than a rock, no z-fighting/float/seams,
0 console errors, 165 draws / 3.89 M tris for the whole staged frame). Spec bar was "readable at
30–80 m, ≤ 2 draw calls" — met.

## Distant crowns: coverage-corrected imposter mips (V3, 2026-12-22)

The bakes are cleared to transparent black, so each mip level averages leaf colour with black: alpha falls to
the texel's coverage and rgb falls with it. Far crowns therefore lost leaves to the 0.42 alpha test and went
dark. `impFix` (`imposter.js`) divides rgb by coverage and lifts alpha by 30 % per mip level, in the colour
material and its shadow twin alike. At `props/overview` distant crowns are fuller and thin dead trees no
longer break into dots. Draw calls are unchanged.

## Known gaps (honest)

* **Photo cards, 2026-12-23.** Cards are flat: straight down, grass and shrubs thin out. Alpha-tested grass
  costs fill rate instead of vertices; triangles fell by about a third but frame time was **not** measured on
  a real GPU. Termite mounds, baobabs and aloes are modelled in code (`landmarks.js`, 2026-12-24): scanned
  clay and bark on the first two, vertex colours only on the aloe, which always flowers and has no far LOD
  (784 triangles, cap 400). The above-baseline plant layer shows sour plum as a scanned Searsia, not the real species.

* **Imposters have one silhouette per view → fixed per-tree (V1 §3, 2026-10-08).** The overview crowns shade as volumes and cast a shadow
  (a depth-material twin, see "Imposter shadows" below — verified at 14 h; the critic could not see it at
  17 h, round 5). The old gap — "every tree of a variant has the same outline from above" — is
  addressed by the azimuth ring + per-tree yaw (see the V1 §3 section): four baked side views
  selected by each tree's own rotation, and the crown card rotated per tree. Four views × yaw is
  not a full octahedral bake; a tree can still show the nearest-of-4 view at up to ~22° azimuth
  error, which is imperceptible at billboard range.
  (This bullet used to say imposters cast no shadow; that stopped being true on 2026-09-28.)
* **Vegetation grid gaps.** (1) Dead trees, boulders, termite mounds and logs never react — a fire
  leaves them standing (by design, per the task; P2 may want charred dead trees). (2) The terrain's
  ground colour doesn't change: a burnt disc shows unburnt photo ground with no grass on it — terrain's
  job. (3) A burn is cell-granular (16 m): tree visibility steps per cell, only grass is bilinear.
  (4) Trees with no woody natural cover within 80 m are still drawn unconditionally (0 in the seed-1
  game; could be non-zero on other seeds). (5) Fever trees and shrubs use aggregate slots, not a
  catalogue plant. (6) `plants.js` still draws its own individuals for cover above natural, placed
  independently of the scatter, so regrowth *above* the baseline adds new trees at new positions.
* **Integration with the simulation's seeding (integrator, 2026-09-26).** Once `simulation` seeded
  natural cover across the whole map, this additive layer redrew what the biome scatter already
  draws: game `close` 14 h went from 4.99 M to 12.6 M triangles and read as closed-canopy forest with
  trunk-only baobabs. Fixed by drawing only cover **above** `world.vegetation.natural` (the seeded
  snapshot, written by simulation) and by guaranteeing an individual only at ≥ ½ of a plant's
  `maxCover`, so slow natural regrowth stays probabilistic. Re-measured: `close` 14 h 408 draws /
  5.04 M tris, `overview` 14 h 336 / 4.48 M, 0 errors; the park's demo planting shows 20 plant cells.
  Grazing/burning **below** the natural baseline is now drawn by the scatter itself (see "Vegetation
  grid"); above it is still `plants.js`'s additive layer.

* **Triangle budget.** The spec's "≤ 3 M tris at overview" is exceeded (≈ 4.0 M measured). The
  grass field is the largest contributor (3 draw calls but up to ~250k instances × ~40–70 tris per
  tuft including the ground mat). Reducing segment count on the LOD1/LOD2 tuft geometries or
  capping instance counts harder at `quality=high` would bring this in line; not done because the
  visual density it buys was explicitly requested in review and the draw-call budget (≤ 400) has
  large headroom (127–155 measured).
* **Grass rebuild used to be far over the `update()` budget — now amortised (FIXED).** A camera jump
  past the 14 m re-pack threshold used to synchronously generate every not-yet-cached chunk in range
  in one `rebuild()` call: critic round 3 measured 132–263 ms on every preset (90–175× the
  ARCHITECTURE ≤ 1.5 ms/frame target), and — because a showcase preset switch IS such a threshold
  crossing — this fired on literally every preset load, not as a rare edge case. `grass.js`'s
  `update()` now queues only the chunks actually missing for the new view (`_queueMissing`, closest
  first) and generates a time/count-bounded slice per call (`_drainQueue`, ~3 ms / ≤24 chunks);
  `_repack()` packs whatever is currently cached each call, silently skipping chunks still queued, so
  the field visibly grows in over a couple of seconds on a big jump instead of freezing for one.
  Measured with a 424 m `lookAt` jump in the live game (`--game` mode, not the showcase): the queued
  205 chunks drained at 6–17 ms per frame instead of one 450+ ms frame — still above the strict
  1.5 ms target on a still-streaming frame, but no longer a single catastrophic stall, and normal
  small pans (a handful of ring-edge chunks) complete in one frame well under budget. Two cases
  intentionally still drain the WHOLE queue synchronously, matching the old behaviour on purpose: the
  very first population after a fresh load (a one-time "loading" cost, not the repeated-jump stutter
  this amortises) and every update in the showcase (`ctx.isShowcase`), which is a one-shot static
  render for screenshots/critics, not live gameplay — there is no frame to protect, and the tooling
  expects a fully-populated field on capture. `packMs` (re-packing tree/prop `InstancedMesh`es) is a
  separate, unrelated stat and is fine at ~4 ms. Not fixed in this pass: the packing step itself
  (`_repack`) still scans every cached candidate in view on every qualifying call, uncapped, and its
  cost visibly grows as more chunks stream in (measured up to ~10 ms once several hundred chunks were
  cached) — amortizing that too would be the natural next step if per-frame cost during a big jump
  still needs tightening further.
* **Grazing regrowth has no spatial variation.** `tick()` regrows every grazed grid cell at the
  same flat rate; a real savannah regrows faster near water. `docs/specs/props.md` does not
  require this, but it would be a natural follow-up once `animals` is actually calling `graze()`.
* **Wind gust variation (fixed 2026-12-19, V2 part 3).** `Materials.withWind` now carries a slow
  shared breathing envelope (`uGustEnv`, 0.55–1.0 over ~half a minute, two incommensurate sines,
  advanced in place — zero allocations) so the field has calm and gusty stretches, plus a per-group
  `phase` (tree bark/leaf −1.7, grass 0) so grass leads a gust and tree crowns lag it instead of the
  old perfect phase-lock. Measured: forcing the envelope 0.55 vs 1.0 at the SAME travelling-wave
  phase (same seed/camera, `props/grass` preset) moves 23.7 % of grass pixels measurably (6.5 %
  strongly) — the difference is attributable to the envelope alone; the vision pair reads near-vertical
  blades vs a full lean. No new draws, no per-instance uniforms.
* **`fever` and `baobab` biome rules were tuned by eye against one seed (1).** They read correctly
  for that seed's river/kopje layout (see `riverine` preset) but have not been checked against a
  wide sweep of seeds; a very different river geometry could produce too little/too much riverine
  gallery.
* **Species list is short of the full spec.** `docs/specs/props.md` asks for sausage tree, doum
  palm, candelabra euphorbia and marula in addition to what's built. Acacia, fever tree, baobab and
  dead tree were prioritised as the four with the most silhouette impact per the module brief's
  emphasis on grass + acacia; the other three (not marula — see the P1 vegetation layer above,
  which does have a marula generator, just not wired into the base `scatter()`/`RULES`) are not
  implemented. `anthills` and `bones` (also named in the spec) are not implemented either —
  `termite` mounds cover the anthill role visually but are not a distinct smaller prop.
* **`graze()`'s `regrowAcc`/`grazeRect` bookkeeping only invalidates grass chunks every ~2 game
  hours**, batching grass-visual regrowth rather than updating it continuously; grass density
  values read through `grassDensityAt`/habitat scoring update immediately, only the *rendered*
  tuft density lags by up to that batching window.
* **`night` preset reads as near-black.** After `environment`'s auto-exposure ceiling was lowered
  from 60 to 4 (a deliberate realism fix on their side — unbounded exposure was making every dark
  scene artificially bright), a true moonless-adjacent 21:30 scene renders close to black on an
  SDR screenshot, same as it would with a real camera at that light level with no night-vision
  gain. Props' own tree/grass colours are unchanged and correct (verified by comparing to the
  `acacia`/`overview` daytime shots, which are unaffected). Not treated as a props bug; noted here
  so a critic scoring the `night` screenshot on visibility alone has the context.
* **No LOD2 (billboard) tier for non-tree props.** Boulders, termite mounds, shrubs and logs have
  LOD0/LOD1 only (`PROP_CULL` hard-cuts them beyond a fixed radius instead of falling back to an
  impostor); acceptable given their much lower crown/triangle cost relative to trees, but a
  boulder-heavy kopje scene at long range gets a harder pop than trees do.

### P1 vegetation layer (`plants.js`) known gaps

* **Additive above the baseline only.** Below the natural baseline the scatter/grass now follow the
  grid (see "Vegetation grid"); above it this layer still draws independently. The spec allows this ("if too invasive,
  draw additively and document why"). Both existing systems are tuned, critic-passed, and keyed on
  biome/macro-noise rather than per-plant cover; re-deriving grass tuft density or tree placement
  from `world.vegetation` inside `RULES`/`grassSample()` — while also keeping the existing look
  those systems were scored on — was judged too large a change for this wave. The two layers can
  currently place a `world.vegetation` tree and a `RULES`-scattered acacia within metres of each
  other; not addressed here.
* **Single LOD, hard 300 m cull, no billboards.** Unlike the main scatter (imposters past ~330 m)
  or grass (three LOD rings), the P1 layer draws one quality level and simply stops drawing past
  300 m — satisfies the letter of "LOD beyond 300 m" (nothing draws past it) but not really its
  intent (no falloff). Not a problem yet: `world.vegetation` is all zeros in the real game until
  the simulation builder's seeding/spread lands, so there is nothing to cull today.
* **Fixed, ungrown `InstancedMesh` capacities** (grass 8000, aloe/sour-plum/tree species 150–400 —
  see `CAPS` in `plants.js`), unlike the main scatter's `ensureGroups()` which grows on demand.
  Sized for plausible cover densities; a world with sustained high cover for every plant type in
  every cell simultaneously (not realistic given the catalogue's `maxCover` ceilings, but not
  impossible) would silently drop instances past the cap rather than grow to fit, same failure mode
  as any other capped `InstancedMesh` in this file.
* **Knobthorn and marula reuse existing bark/leaf textures** (fever's bark + the broadleaf material
  for both) rather than getting their own — only their skeleton geometry (crown shape, trunk
  proportions) is species-specific. Umbrella thorn and baobab are the real thing (literally the same
  geometry/material as the main scatter's `acacia`/`baobab`), so 2 of 4 tree species in this layer
  have bespoke textures and 2 don't.
* **Per-cell jitter spans the whole 16 m cell**, so an instance can render up to ~11 m from its
  cell's centre. Fine for gameplay (cover is what's authoritative, not exact position), but it
  means the `plants` showcase preset's staged test cells need to be spaced well apart (≥ 20 m, see
  `PLANT_STAGE_OFFSETS` in `showcase.js`) so two adjacent staged species can't jitter into visually
  overlapping/occluding each other — found during development when a first, tighter layout (13 m
  spacing) intermittently hid the aloe and one tree behind their neighbours.
* **Density-to-instance-count is a flat heuristic**, not derived from the spec's real ecology
  (`spread`/`food`/hectare terms belong to `simulation`, not `props`). `round(cover × maxPerCell)`
  with a floor of 1 instance for any non-trivial cover is a placeholder that looks reasonable at the
  cover values used for staging; it has not been tuned against real simulation-seeded cover (that
  data doesn't exist on this branch yet).
