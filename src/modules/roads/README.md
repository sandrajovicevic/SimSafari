# roads

Owner of `world.roads` (node/edge graph) and every road mesh: dirt/gravel/paved ribbons, junction
patches, timber/concrete bridge decks over water, and instanced signposts/lamps/km-stones. Reference:
Cities: Skylines II road tooling + real safari tracks (Kruger tar, Serengeti dirt two-tracks, gravel
with ruts).

## Files

| file | purpose |
|---|---|
| `index.js` | module definition, public API, dirty-rebuild scheduling, dispose |
| `graph.js` | node/edge graph: `addRoad` (Catmull-Rom smoothing, node/edge snapping, edge splitting), A* `pathfind`/`route`, `nearestEdge`/`nearestNode`, `sampleEdge`, occupancy stamping |
| `ribbon.js` | mesh builder: per-edge ribbons conforming to `world.getHeight`, junction patches, bridge decks, water-span detection |
| `materials.js` | procedural PBR sets (dirt/gravel/asphalt/planks/concrete/staging-ground) + the road surface shader (ruts, shoulder dust, markings) |
| `terrainConform.js` | flattens the heightfield under a road and paints `BIOME.ROAD_DUST` beyond the edge, when `terrain` is present |
| `props.js` | instanced signposts, junction fingerposts, km stones, solar lamps |
| `showcase.js` | presets + `stage()`: lays a fixed loop network, adds a river crossing if none exists, locates the real bridge/edges for camera framing |

## Public API (`ctx.modules.get('roads')`)

```js
KINDS   // { dirt:{width:4.5,cost:1.35,rank:0}, gravel:{width:5.0,cost:1.15,rank:1}, paved:{width:6.0,cost:1.0,rank:2} }

addRoad(points, kind = 'dirt', width) → edgeId[]
// points: [[x,z], ...] or [{x,z}, ...]. Control points within SNAP_DIST (6 m) of an existing node or
// edge snap to it (splitting the edge if needed). Returns the new edge id(s) (one per snapped segment).
removeRoad(edgeId) → boolean
clear()                                   // removes every road
nearestEdge(x, z, maxDist) → { edge, s, dist, point:{x,z} } | null
nearestNode(x, z, maxDist) → node | null
pathfind(a, b) → nodeId[] | null          // A*, node ids only
route(a, b) → { nodes, edges, length } | null
sampleEdge(edgeId, s, out) → { position: Vector3, tangent: Vector3 }
// out is reused if passed; pass null/undefined to get a fresh one (needed the first time — see gap below).
getLanes(edgeId) → { width, laneWidth, count: 2, leftHand: true, lanes: [{index,offset,forward,from,to}, ...] }
graphVersion() → number                   // bumped on every graph mutation
getEdge(id) → edge | null
getNode(id) → node | null
edges() → Map<id, edge>
nodes() → Map<id, node>
stats() → { edges, nodes, length, dirt, gravel, paved, junctions, build:{drawables,triangles,ms,junctions,bridges,edges,props,
                                             conformedEdges,conformMs,meshMs,propsMs} }
rebuild(full=false)                       // force a synchronous mesh rebuild (normally automatic next frame);
                                          //   full=true also re-conforms the terrain under every edge
isDirty() → boolean
setDustColor(r, g, b)                     // recolour the shoulder-dust blend uniform shared by all three kinds
group                                     // (getter) the THREE.Group all road/bridge/prop meshes live under
```

Edge shape: `{ id, a, b, kind, width, points:[x,z,...], cum, length, ys }`. Node shape:
`{ id, x, z, edges:[edgeId,...] }`.

## Events

| event | direction | payload |
|---|---|---|
| `road:added` / `road:removed` / `road:changed` | emits | `{edgeId}` (`edgeId: null` on a full rebuild) |
| `terrain:ready` | consumes | marks the network dirty so it re-flattens/re-paints onto the new heightfield |
| `terrain:modified` | consumes | marks dirty (debounced 0.4 s) unless the edit was roads' own `terrainConform` write |
| `time:set` | consumes | recomputes the night factor for reflective paint / lamp emissive |

## Presets

`overview` (paved spine and dirt track each crossing the river, gravel and dirt spurs, junctions),
`close` (dirt two-track at ~20 m), `paved` (tar road with markings), `junction` (3-way junction),
`bridge` (a timber crossing), `night`. On generated terrain `layRiverNetwork()` authors the network in the real river's frame
and re-aims every preset at it; without `terrain`, or if that fails, `showcase.js` lays a fixed set of control-point paths.

## Rendering technique notes

* **Cross-section**: crown + two darker tyre-rut channels (`aRoad.x` = signed across-metres) on dirt
  and gravel, faded centre dashes + edge lines on paved, a `uSkirt`-wide alpha feather beyond the
  road edge so the mesh boundary itself is invisible, and a **shoulder dust band** — up to 1.8 m wide,
  broken up by two octaves of noise — that blends the surface colour toward `uDust` (terrain-matched
  ochre) before the alpha feather even starts. This is what fixed "ribbon reads as a painted line."
* **Colour**: dirt/gravel/asphalt albedo is authored as **true linear colour** (core's `srgb:true`
  path does the single encode) at values roughly matching the surrounding ground's tone — dirt is a
  mid ochre-brown only slightly lighter than laterite/dry-grass, asphalt is near-black worn tar, not
  light concrete grey.
* **Terrain conform**: when `terrain` exists, `terrainConform.js` flattens the heightfield under
  every edge's width (banked to the local slope) and paints `BIOME.ROAD_DUST` ~3 m beyond, then
  triggers a refresh of only the touched terrain chunks.
* **Bridges**: `ribbon.js` detects water spans along an edge (`world.isWater` sampled every metre,
  merged with a 4 m margin) and swaps that stretch for a timber (dirt/gravel) or concrete (paved)
  deck with railings, arched slightly above the flat chord.
* **Junctions**: nodes with ≥ 3 incident edges get a fanned patch keyed to the highest-rank kind
  present (paved > gravel > dirt); 2-way same-kind nodes get a shared cross-section frame so there is
  no seam; different-kind 2-way nodes get a short trimmed transition patch.

## Measured (this session, SwiftShader software GL, 1280×720, `--settle 15`)

| preset | tod | draw calls | triangles | console errors |
|---|---|---|---|---|
| overview | 15 | 66 | 1,492,149 | 0 |
| close | 16.5 | 60 | 1,197,673 | 0 |
| paved | 10 | 60 | 1,197,673 | 0 |
| junction | 17 | 64 | 1,264,057 | 0 |
| bridge | 9 | 65 | 1,329,169 | 0 |
| night | 21.5 | 67 | 1,361,937 | 0 |

Road-owned draw calls (excluding `terrain`/`environment`/fallback, which dominate the totals above):
at most 3 surface meshes (dirt/gravel/paved, one draw call each — geometry for every edge of a kind
is merged into a single `BufferGeometry`) + up to 2 bridge meshes (wood/concrete, merged the same
way) + instanced sign/lamp/km-stone batches from `props.js` (one draw call per instanced type). For
the 12-edge / 5-junction / several-bridge overview network this is at most ~10 road-owned draw calls
— well inside the ≤ 40 budget for a 20-edge network.

## Known gaps (honest)

* **Surfaces re-authored (2026-09-28, critic r4 #3/#4/#6).** Dirt: the height was 62 % 5-octave fbm,
  which the normal map turned into combed wind-ripple sand; relief now comes from fine grit, sparse
  pebbles and rare size-varied stones (normal scale 1.2 → 0.75). Two over-regular intermediate
  versions (a pebble polka-dot grid, then a 0.5 m stone lattice) were caught in screenshots and
  thinned. Timber planks darkened to weathered grey-brown and concrete to a dust-warmed grey with
  stain runs (both read near-white before, glaring at night). Asphalt: sparse hard-edged repair
  patches of newer tar, one lane wide, on ~1 in 4 of the 17 m cells (independent per-decision
  hashes; the first hash was correlated and placed 2 patches in 40 cells). Before/after: `close`,
  `paved`, `bridge`, `night`. **Remaining:** faint ripple inside the wheel ruts at grazing light;
  patches cover the centre dashes (no repaint); no crack lines on the asphalt.
* **`sampleEdge(edgeId, s, out)` allocates a fresh `{position:Vector3, tangent:Vector3}` only when
  `out` is falsy** — pass `null` the first time and reuse the same object on every later call to stay
  allocation-free. Passing a plain `{x,z}`-shaped object instead (rather than one with real `Vector3`
  members) throws, since the implementation calls `out.position.set(...)`.
* **Showcase network.** The gravel loop is dropped on seed 1 (it touched water), so the overview reads as a spine with
  branches rather than a loop; the concrete deck reads conspicuously pale at night.
* **Junction patches.** A hard seam where a paved apron meets a gravel/dirt leg, and the patch reuses a flat-ish surface (no
  crown continuation). Critic round 5 also saw terrain triangles poke through some patches; not changed since.
* **Rebuild cost (re-measured 2026-09-28, SwiftShader, 9-edge showcase).** The critic's ~1,600 ms
  predates terrain's changed-rows-only upload; a full rebuild now measures **138–166 ms** (terrain
  conform 105–122 ms, meshes 31–42 ms, props ~2 ms). Terrain conform is now **incremental**: only
  edges not yet conformed are flattened and refreshed (an external `terrain:modified` re-queues the
  edges it touches; `terrain:ready` re-queues all), so adding one road measures **59 ms** (conform
  11 ms). What remains is the mesh rebuild, which still regenerates every edge on any edit (~40 ms);
  per-edge mesh caching is the next step if edits ever feel hitchy. `stats().build` reports
  `conformMs / meshMs / propsMs / conformedEdges`. `rebuild(true)` forces a full re-conform.
* **No traffic-facing lane geometry beyond `getLanes()`'s two-lane assumption** — every road kind
  reports exactly 2 lanes with a fixed `leftHand: true` convention; there's no notion of one-lane
  dirt tracks (realistic for a safari track) or shoulder pull-outs.
* **Signs/lamps are placed by `props.js`'s own heuristic** at junctions and along km markers; they
  are not aware of `buildings` or `props` (vegetation) placement, so a sign can in principle end up
  inside a tree canopy once `props` finishes populating the world.
* **Night lighting is self-contained** (emissive lamps + reflective paint) rather than responding to
  `environment`'s moonlight the way daylight materials respond to the sun — see `terrain`'s README for
  the wider near-black-night finding; roads only reads better at night because of its own added
  emissive elements, not because its base material is any brighter under ambient light.
  **Paint self-glow cut 0.35 → 0.003 (2026-10-09):** moonlit ground radiance is ~1e-3, so the old
  glow (and even 0.05, measured) saturated every edge line and dash to a bright white wire across the
  dark park. At 0.003 the lines read pale grey and legible near the lamps. There is still no
  headlight model, so real retroreflection (bright only toward a vehicle's lights) is not simulated.
* **Bridge deck arch height and rail spacing are fixed constants**, not derived from span length, so
  a very long or very short water crossing gets the same rail density and the same arch sag fraction.

## Closed gaps (history)

* **Showcase network on generated terrain (fixed 2026-09-25).** The fixed routes were authored against
  the flat-fallback river, and on generated terrain some ran *along* the channel on 45–80 m bridges
  (critic r4 #2). `layNetworkOnTerrain()` now drops any route whose longest continuous wet run exceeds
  60 m (a clean crossing of the 18–50 m channel), adds crossings perpendicular to the real river from
  `terrain.getFeatures().pointOnRiver()` if fewer than two survive, and joins their ends only outward
  to dry-reachable nodes. The `junction` preset re-targets onto the nearest real ≥3-way node.
  **Re-checked 2026-09-28: that verification was wrong.** The 60 m rule was applied to the sparse
  control polyline, but the graph builds a smoothed curve that takes a different line across the
  water: measured on the built edges, the gravel loop ran 72 m wet over a 30 m channel and the hero
  `bridge` was a ~25° skew. Now every route is judged on its **built** edges (wet run ≤ 60 m and
  ≤ 1.5 × the local channel width, measured as the narrowest wet chord through the crossing), and a
  failing crossing is **re-routed square** at the nearest real river point (`squareCrossing()`,
  dropped only if that fails too — dropping the gravel loop took all 5 junctions with it). Measured
  after: 13 edges, 5 junctions, every crossing's wet run within 2 m of its channel width (22/22,
  24/24, 24/23, 18/16, 42/40 m); `roads-overview-auto.png`, `roads-bridge-auto.png` read square.
  **Superseded 2026-09-28 by a river-frame network** (`layRiverNetwork()`): on generated terrain the
  showcase is now authored in the real river's frame — a paved spine crossing square at river
  t≈0.44 and a dirt track with the timber bridge square at t≈0.64, plus a gravel spur and dirt spurs.
  Every built edge must be dry (or, for the two crossings, ≤ 60 m wet) AND no steeper than 0.18 over
  8 m (the first try ran the spine up the escarpment face; the spine now shortens until it clears
  rock). Measured: 10 edges, 4 junctions, **2 bridges** (32 m and 26 m of water) instead of ~6.
  `overview`/`paved`/`close`/`junction`/`night` are re-aimed at the new subjects. If the builder
  cannot make 2 crossings and a junction it falls back to the ROUTES + square re-routing above.
  Gaps: the gravel loop is dropped on this seed (it touched water), so the overview reads as a
  spine with branches rather than a loop; the concrete deck reads conspicuously pale at night.
* **Junction patches fixed 2026-09-25** (critic r4 #1: torn/folded patch, grass through the asphalt).
  Three bugs in `ribbon.js` §3, found by dumping the real boundary of the showcase T (node n_4):
  (1) fillet corners were taken as the row's ±a ends, but ±a is relative to the EDGE direction, which
  is reversed for arms at an edge's b end — fillets started from the wrong corner and cut diagonally
  through the junction; corners are now chosen geometrically across each arm's outward direction.
  (2) outside-corner arcs always swept in increasing angle and could go the long way round; they now
  sweep through the gap's bisector. (3) a single fan from the node height let bulging ground poke
  through; a mid ring lifted above the terrain was added. Inside corners use the edge-intersection
  bezier only when it lies ahead on both edges; near-straight corners join straight. Verified top-down
  (`roads-jn-top.png` before → `roads-jn-top5.png` after) and in `roads-junction-17.png`,
  `roads-overview-15.png`. Remaining nits: a hard seam where a paved apron meets a gravel/dirt leg, and
  the patch reuses a flat-ish surface (no crown continuation).
