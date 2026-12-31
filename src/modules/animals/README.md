# `animals`

Owner of `world.animals`. Species catalogue, procedurally modelled / textured / animated animals,
needs, and behaviour (herds, predation, sleep). Since 2026-12-23 11 of the 12 species use authored models with baked
clips (`gltfpool.js`); the ostrich, and any species whose file fails to load, is built, skinned and animated from code.

## What it does

* **Catalogue** (`species.js`) — 12 species (elephant, giraffe, zebra, wildebeest, buffalo, lion,
  cheetah, hippo, white rhino, warthog, ostrich, impala) with real sizes in metres, diet, herd size,
  walk/run speed, habitat preferences, appeal/rarity and day/night activity.
* **Mesh** (`builder.js` + `geom.js` + `rig.js`) — a parametric body builder. Torso, neck, head, ears,
  four legs, tail and per-species features (trunk, tusks, horns, ossicones, mane, beard, wings) are
  built as Catmull-Rom-pathed `Tube` parts with per-ring radii and cross-section shaping, shelf-packed
  into one UV atlas at uniform texel density, and merged into **one indexed `BufferGeometry`** carrying
  `aBoneIndex` / `aBoneWeight` / `aInfo`. A 25-bone skeleton (29 with the elephant trunk chain) is built
  in code from the same proportions. The same code at `detail: 0.5` emits the far LOD with identical
  UVs. **Legs** (round 2): tapered thigh → cannon → pastern profile, an exponential bulge at the
  stifle/knee and hock/ankle so the joints read as anatomy, and a real foot volume per gait
  (`hoof`/`pad`/`column`/`bird`) that flares and flattens below the fetlock instead of a blunt cylinder
  end; the cross-section is oval front-to-back on the upper limb, not round.
* **Skin** (`skin.js`) — per-species GLSL evaluated in **bind-pose object space** (so patterns are
  seamless across parts), rasterised through position/info maps into the UV atlas as albedo, height →
  normal, and ORM. Zebra stripes are noise-warped, giraffe patches are 3D worley, cheetah spots worley,
  lion has a separate mane part. Elephant hide (round 3) is an **organic wrinkle network**
  (`wrinkles()`): ridged noise on a domain rotated by a slowly varying direction field, stretched
  anisotropically so crest lines run long instead of closing into round dimples, with a continuously
  frequency-jittered spacing and a second octave at the non-harmonic ratio ×2.618 (so the two crest
  sets never align into the lattice that still read as a faint "golf ball" in round 2's
  domain-warped crack noise, which rhino/hippo keep). Wrinkle amplitude varies by body region —
  deepest at the neck, head, shoulder/hip masses and the knee/hock band, calmest across the flank
  panel. The per-variant bake seed (forked from `ctx.rng` in `builder.js`) enters the shader as
  `uSeed`, so each variant wrinkles differently.
  **Colour is authored as true linear albedo** — elephant hide ~0.29-0.40, zebra black ~0.035 /
  white ~0.55, lion tawny ~0.38 — per `core/Textures.js`'s `srgb:true` contract (see
  `CLAUDE.md` "Colour authoring"; the module carried compensation for the core double-encode bug
  mid-round and that compensation has been removed now that the core bug is fixed).
* **Animation** (`anim.js`) — procedural skeletal. Walk↔gallop blend with lateral-sequence and transverse
  phase offsets, body bounce, spine flex, head/neck targets (graze, drink, alert, sleep, look-around),
  lying/sphinx pose, tail swish, ear flicks, breathing, chewing, elephant trunk cycle. Feet track
  `world.getHeight`; the body pitches and rolls with the slope.
* **Behaviour** (`behaviour.js`) — needs (food, water, rest, safety, social) drift on `tick()`; a state
  machine picks graze/walk-to-water/drink/rest/socialise/flee/hunt; herds use boids-style
  cohesion/separation/alignment behind a wandering leader; predators stalk and chase when hungry, prey
  flee inside the alert radius; diurnal species sleep at night. Fully deterministic through `ctx.rng`.
* **Habitats** (`territory.js`) — every herd has a home habitat (`herd.habitat`, copied to `animal.habitatId`, which the
  simulation reads when it books animals). Wander targets and every step stay inside it; animals slide along the fence and
  steer away from it, also in flight, and predators and prey ignore each other across a fence. Roads and footprints up to
  24 m wide inside the habitat may be crossed; hippos may also use the first 12 m of the river. An animal outside walks
  straight back. After an edit a herd keeps its habitat, else takes the one it stands in or one within 60 m, else roams free;
  a new fence through a herd splits it. The map is rebuilt once edits pause, never per frame. Happiness uses the quality of
  the home habitat (outside every habitat 0.4, as in the simulation).
* **Water** — drinking places are found from the terrain (each edge cell of a habitat that touches river or pan) and at the
  troughs of buildings with a `water` value. A herd whose Water need averages below 60 % walks there along a path map, each
  animal to its own stretch of shore. Where no place can be reached on foot the need recovers in place as far as the
  habitat counts as watered; in a dry habitat it falls to 0. At 3x and 10x a day is too short for the walk, so with water in
  reach the need does not drop below about 55 %.
* **Authored species models, current set** (2026-12-23) — 11 of 12 species (all but the ostrich) use one matching
  set by vinish.dev (CC BY 4.0), converted by `tools/convert-animals.mjs` to one skinned mesh and one material each,
  6-14 k triangles near and 2-3 k past 250 m (`far` mesh in the same file). Zebra, giraffe, rhino, cheetah and the
  lioness have real skinned rigs. Elephant, hippo, lion, buffalo, wildebeest, impala and warthog are jointed rigid parts:
  the converter gives them a bending neck and builds their graze, drink and rest clips, so joints can look stiff up
  close. Lions and impalas now have separate female models. **Known gaps:** the look is lightly stylised, not
  photoreal; lionesses and cheetahs sit to rest and have no graze or drink clip. The entry below describes the previous set.
* **Historical: the previous authored models** (`gltfpool.js`, 2026-09-25, replaced 2026-12-23; these files are no longer
  in `public/assets/`) — 9 of the 12 species load a rigged or
  static glTF through `ctx.assets` (ARCHITECTURE §8) instead of the procedural builder:
  hippo/rhino (Gobkit, CC0, rigged idle/walk), zebra (Poly Pizza / Poly by Google, CC-BY 3.0 —
  static mesh **with the real stripe texture and UVs**: the Quaternius Horse_White stand-in it
  replaces had no UVs, so stripes were impossible and the animal read as a white horse — critic
  round 6 major 1. The pack's actual rigged Zebra was evaluated and rejected: it is flat-shaded
  white/black materials with no UVs either, so it would have traded the markings away for
  articulation; §8 asks for silhouettes AND markings), buffalo + wildebeest (both Quaternius Bull,
  CC0 — one file, two runtime tints), impala (Quaternius Deer, CC0), giraffe/elephant/lion
  (Poly Pizza / Poly by Google, CC-BY 3.0 — **static meshes**: no rig exists for them on that
  source, so `loadModel()` synthesises a one-bone identity rig and they translate/turn but do not
  articulate — no walk cycle, no graze pose; legs slide while the animal moves).
  Every clip is baked once at load into skinning matrices (30 fps), so per-frame cost is one array
  copy per visible animal — no AnimationMixer. The Quaternius meshes are honest stand-ins
  (horse/bull/deer) recoloured toward the target species at load (`tint` in ASSET_SPECIES, linear
  albedo). Any load failure falls back to the procedural species (log warn, never throws).
  Register rows: `docs/requests/assets-species-rows.md`.
  **Elephant skin detail (2026-09-25, critic round 6 major 3).** The close-preset regression was
  not a lost texture: the Poly elephant's shipped "BaseColor" PNG is itself a near-featureless
  dark grey bake (verified by extracting the image from the GLB — the other Poly elephants on the
  source are flat colour swatches, so this is the best of them). Two mitigations, gated per
  species via `skinDetail` in ASSET_SPECIES: the map's albedo is lifted to the hide albedo the
  module authors anyway (`gain`), and a procedural wrinkle-grain (two stretched value-noise
  octaves at the non-harmonic ×2.618 ratio plus a fine grain, evaluated in UV space) modulates it
  in the fragment shader — the same construction the procedural elephant hide uses. Documented
  under Custom shaders below. Residual: the mesh is low-poly and the facets remain visible at
  12 m; no painted elephant texture was found on the approved source.
  **Per-variant models and the lioness search (2026-09-25).** `ASSET_VARIANTS` loads models keyed
  `species:variant` (getPool looks up `lion:female` before `lion`), so a mane-less female lion
  would stage prides automatically — every lion on poly.pizza was checked (3 results) and all are
  maned males; two alternates were downloaded and rendered (one flat-swatch maned male, one
  cartoon with an orange mane), and a derived mane-less variant built by removing the mane
  triangles of the textured lion (a permitted CC-BY modification) either kept a visible mane or
  chewed the head/neck at three tuning settings (verified `fix-lioness-v4/-v5/-v6` crops). The
  map ships empty and the pride stays all-maned-male: a fact the savannah composer's README
  states rather than hides.
  Loading detail: the gobkit files store position/normal/uv/joints/weights as ONE interleaved vertex
  record; `loadModel()` de-interleaves attributes before use (reading `.array` of an interleaved
  attribute silently mixes neighbouring data and skinned the hippo/rhino into NaN — invisible
  animals, found and fixed 2026-09-25, `tools/shots/species-hippo-fixed.png`).
* **Rendering** — one *pool* per `(species, variant)`. A pool owns the near geometry, the far LOD, the
  baked skin set, a `FloatType` bone texture (one row per animal, `texelFetch`ed by `aSlot`) and two
  `InstancedMesh`es, so **every animal of a species is one draw call**. Instanced skinning is injected
  into a `MeshStandardMaterial` via `onBeforeCompile`, with a matching `MeshDepthMaterial` as
  `customDepthMaterial` so the shadow pass is animated too.
* **Contact shadows** — a `ContactShadows` instanced disc per animal, one extra draw call for the
  whole module. Originally the primary grounding cue (see "Contact shadows" below for why); now that
  `terrain` receives real shadows, it is a small contact-AO term layered under the real shadow.

## Public API — `ctx.modules.get('animals')`

| signature | returns | notes |
|---|---|---|
| `spawn(species, x, z, count = 1, opts = {})` | `string[]` | ids. `opts`: `heading`, `state`, `hold`, `sex`, `scale`, `spread`, `target:[x,z]`, `arrive`, `duration`, `herd`, `homeRadius`. One animal joins a herd of its kind within 150 m in the same habitat; two or more form a herd of their own |
| `remove(id)` | `boolean` | deferred if called during a behaviour step |
| `relocate(id, x, z)` | `boolean` | moves one animal, keeping id, age and sex; joins a nearby herd of its kind; emits `animal:moved` |
| `clear()` | `void` | removes every animal and any staged showcase props |
| `list(species?)` | `animal[]` | live records (the same objects as in `world.animals`) |
| `get(id)` | `animal \| null` | |
| `count(species?)` | `number` | |
| `speciesInfo(id)` | `object \| null` | catalogue entry without the `body` build data |
| `guideEntry(species)` | `entry \| null` | Wave P6 field guide: `{ name, latin, summary (60–120 words), facts[3–5], diet, social, prey, predators, attracts, herd, lifespanYears }` — pure data from `guide.js`; leopard and unknown ids → null. `guideIds()` lists the 12 in table order |
| `allSpecies()` | `string[]` | 12 ids |
| `getHappiness(id)` | `number \| null` | 0–1; null for an id this module does not know |
| `setHabitatQualityFn(fn)` | `void` | `fn(habitatId, species) → 0..1`; auto-wired to `zoning.getHabitatQuality` when present |
| `nearest(x, z, r)` | `animal[]` | sorted by distance |
| `setState(id, state, hold = 0)` | `boolean` | one of `states()`; `hold` seconds before behaviour may override |
| `addWaterPoint(x, z, nx = 0, nz = 1)` | `void` | extra shore for animals that live in no habitat (showcases); in a park the places are found automatically |
| `waterPoints()` | `{x,z,nx,nz}[]` | added ones and those found in habitats (with `hid`) |
| `herds()` | `{id, species, count, home, target, intent, habitat}[]` | |
| `states()` | `string[]` | `idle graze walk run drink rest sleep alert flee stalk chase eat` |
| `stats()` | `{animals, pools, nearInstances, farInstances, triangles, drawCallsEstimate}` | |

`_group()` and `_stageMeshes()` are internal hooks used by `showcase.js`; do not call them from other modules.

Animal records in `world.animals` follow the shape in ARCHITECTURE §3 (`id, species, x, z, y, heading,
speed, state, herd, needs, happiness, age, sex`). Fields prefixed `_` are private runtime state.

## Events

**Emitted:** `animal:spawned {id, species}` · `animal:died {id, species, reason}` ·
`animal:state {id, species, state}` · `animal:moved {id, species}` (after `relocate`).

**Consumed:** `time:set` — re-reads the scene's sun direction for the contact-shadow decals.
`zone:changed`, `building:placed`, `building:removed`, `road:changed`, `terrain:modified`, `terrain:ready` — rebuild the walking map.

Test without a browser: `node src/modules/animals/test.mjs` (fence, drinking, dry pen, flight, strays, erased habitat, determinism, cost).

## Contact shadows

Round-1's blocker: animals cast no visible contact shadow — an elephant looked pasted onto the ground.
Root cause was in `terrain`, not here (`terrain/mesh.js:31` shipped `mesh.receiveShadow = false`), so
`castShadow` on the animals' near mesh (which was always correctly configured, with an animated
`customDepthMaterial`) had nothing to land on. Filed as `docs/requests/animals.md` §1 and since **fixed
upstream** — verified by A/B: hiding the module's own shadow decal still leaves a full, correctly
silhouetted, soft-edged cast shadow (`tools/shots/dbg-noshadow.png`).

`ContactShadows` in `index.js` (one instanced draw call for the whole module: a domed radial disc per
animal, `ContactShadows.disc()`, coverage carried in a **per-vertex RGBA colour attribute** — see below
for why not a texture) is kept, but demoted from primary grounding cue to a small, low-opacity (0.30),
undirected contact-AO term sized to the belly footprint. It no longer offsets/stretches away from the
sun — that shaping is the real shadow's job now, and doing it twice read as a second, slightly
misaligned shadow next to the first. It still sits on the *highest* ground sample under its own
footprint (a footprint several metres across can get buried by ±5-10 cm of heightfield noise) so it
does not disappear into terrain micro-relief.

Coverage is carried in a per-vertex RGBA colour attribute, not a texture, because a texture baked with
`Textures.gpu()` read back correctly via `readRenderTargetPixels` but sampled as ~0 through both `map`
and `alphaMap` in a live `MeshBasicMaterial` in this environment (WebGL2 + SwiftShader). Noted as
`docs/requests/animals.md` §2 for whoever hits it next; not filed as a fix request since it wasn't
reproduced on a real GPU.

## Custom shaders (per ARCHITECTURE §9)

* `skin.js / injectSkinning()` — `onBeforeCompile` on `MeshStandardMaterial` and on a
  `MeshDepthMaterial`, replacing `<skinbase_vertex>` / `<skinnormal_vertex>` / `<skinning_vertex>` with a
  four-influence skin read from a shared float bone texture indexed by the per-instance `aSlot` attribute.
  `customProgramCacheKey` is `'animals-instanced-skin-v2'`.
* `gltfpool.js / injectSkinDetail()` — a second `onBeforeCompile` chained AFTER the skinning one
  (ordering matters: `injectSkinning` assigns `onBeforeCompile` directly, so a wrapper applied
  first would be overwritten), only for a species that sets `skinDetail` in `ASSET_SPECIES` — none does since 2026-12-23;
  it was written for the previous elephant. It multiplies the glTF map's albedo
  by a per-species gain and by stretched hash value-noise evaluated in `vMapUv` (no sampler, no
  allocation). `customProgramCacheKey` composes to `'animals-instanced-skin-v2+skindetail'`.

## Presets (`showcase.js`)

| preset | tod | what it stages |
|---|---|---|
| `overview` | 16 | mixed herds across the plains — all 12 species, ~140 animals |
| `herd` | 16.5 | zebra + wildebeest walking across frame at eye level, impala grazing behind |
| `waterhole` | 8 | three elephants and a giraffe drinking at a pool, zebra at the shore, impala/warthog behind |
| `predators` | 17.5 | lion pride at rest (the models have a rest clip since 2026-12-23), a cheetah walking past, prey herds at distance |
| `close` | 15 | one elephant at 12 m |
| `night` | 21.5 | hippos leaving the water, zebra and giraffe asleep, lions moving |
| `species` | 15 | the 11 authored-model species in a row at ~26 m (asset verification lineup) |

`stage()` works with or without `terrain`: `waterhole`/`night` look for real water within 45 m of the
requested spot (was up to 260 m, which could adopt water far outside the preset camera's frame whenever
the terrain regenerated) and otherwise build a staged pool: an irregular (non-circular) water shape with
a muddy, alpha-faded trampled bank rather than a flat coloured disc with a hard rim. The preset's camera
target is re-aimed at whichever water point was actually used, since which one that is can change every
time terrain regenerates. The staged pool's own ground height is the **average of samples inside its
footprint**, not the highest point at its outer rim — sampling the rim once picked up an unrelated rise
elsewhere in the terrain and floated the whole pool over a metre above the animals drinking at it.

## Measured performance

**Historical.** Every number in this section predates the 2026-12-23 models and was not re-measured after them.

SwiftShader software GL, 1280×720, `quality=high`, `seed=1`. `drawCalls` and `triangles` are
`renderer.info.render` totals for the **whole frame** (terrain, water, any other loaded module's
showcase furniture, and the CSM/fallback shadow passes), not the animals module in isolation.
`stats().drawCallsEstimate` gives the module's own contribution. `fps` under SwiftShader is meaningless
and is not reported.

| preset | draw calls | triangles | console errors | shot |
|---|---|---|---|---|
| `close` | 38 | 1 015 004 | 0 | `tools/shots/animals-close-r6.png` |
| `overview` | 88 | 2 598 084 | 0 | `tools/shots/animals-overview-r3.png` |
| `herd` | 53 | 1 781 164 | 0 | `tools/shots/animals-herd-r4.png` |
| `waterhole` | 62 | 1 485 540 | 0 | `tools/shots/animals-waterhole-r6.png` |
| `predators` | 56 | 1 563 900 | 0 | `tools/shots/animals-predators-r4.png` |
| `night` | 52 | 1 310 332 | 0 | `tools/shots/animals-night-r4.png` |

## LOD0 density bump (Wave V1 §4, 2026-10-08, `quality=high` only)

Since 2026-12-23 this applies to the ostrich and to procedural fallbacks only.

Procedural species build their near mesh at `detail √1.5 ≈ 1.22` (segment counts scale ~linearly
in detail, triangles ~detail² → ×1.5 LOD0 tris); the far LOD stays 0.5. The GLTF species
(elephant, giraffe, zebra, lion, impala) render their authored assets at full density already —
there is no knob for them, which is why the V1 spec's tour-species list mapped onto the procedural
seven instead (wildebeest, buffalo, cheetah, hippo, rhino, warthog, ostrich). Measured (real GPU,
game overview, whole frame): 4.66 M → 4.59 M tris (≤ the wave's 5 M bar; slightly down — the
grass ring shrank in the same wave), draws unchanged, rAF-to-rAF wall-clock parity (21.8 → 21.7
ms). Vision A/B at the herd preset: wildebeest "decidedly low-poly… sides read as a series of
connected chords" → "smooth, slightly faceted transitions, curvature mostly continuous". Caveat:
`perf.frameMs` is a partial-frame EMA and misleads for A/B — use rAF-to-rAF wall-clock medians.

Draw calls and triangles are geometry-driven and unaffected by the lighting fixes below; re-measured
after them anyway to confirm nothing regressed. All six still zero console errors.

**2026-09-25 asset pass (real-GPU D3D11, 1920×1080 — different backend, do NOT compare against the
SwiftShader table above).** With 9 of 12 species on authored glTF models (see "Authored species
models" above), whole-frame numbers at `quality=high`, `seed=1`, zero console errors everywhere:

| preset | draw calls | triangles | errors | shot |
|---|---|---|---|---|
| `close` | 55 | 3 149 174 | 0 | `tools/shots/species-final-close.png` |
| `herd` | 138 | 3 593 086 | 0 | `tools/shots/species-final-herd.png` |
| `waterhole` | 123 | 3 425 420 | 0 | `tools/shots/species-final-waterhole.png` |
| `predators` | 117 | 3 462 099 | 0 | `tools/shots/species-final-predators.png` |
| `species` (9 authored species) | 185 | 3 282 147 | 0 | `tools/shots/species-final-lineup.png` |
| `overview` | 168 | 4 019 908 | 0 | `tools/shots/species-overview-16.png` |

Animals' own `updateMs` with the asset species: 1.65 ms mean at `overview` (budget 3 ms). Frame
triangle totals include the props module's grass sharing the showcase frame.

**2026-09-25 second asset pass — zebra swap + elephant skin (real-GPU D3D11, same conditions,
zero console errors everywhere).** Supersedes the table above for the current code: the zebra is
now the striped Poly by Google mesh (static) and the elephant carries the skinDetail material
(gain + wrinkle grain). Verified reads: `herd` shows unmistakably striped zebras among the
wildebeest; `close` shows the elephant's skin texture at 12 m; `species` shows all 9 authored
species with the striped zebra.

| preset | draw calls | triangles | errors | shot |
|---|---|---|---|---|
| `close` | 55 | 3 149 341 | 0 | `tools/shots/final-animals-close-15.png` |
| `herd` | 142 | 3 521 609 | 0 | `tools/shots/final-animals-herd-16.5.png` |
| `waterhole` | 127 | 3 401 319 | 0 | `tools/shots/final-animals-waterhole-8.png` |
| `predators` | 97 | 3 408 455 | 0 | `tools/shots/final-animals-predators-17.5.png` |
| `species` (9 authored species) | 161 | 3 276 204 | 0 | `tools/shots/final-animals-species-15.png` |
| `overview` | 177 | 3 921 061 | 0 | `tools/shots/final-animals-overview-16.png` |
| `night` | 69 | 3 223 320 | 0 | `tools/shots/final-animals-night-21.5.png` |

Round 3 (elephant skin rework, `wrinkles()`): shader-only — draw calls and triangles are bit-identical
to the round-2 numbers above (before/after `close` both 53 / 3 286 900). Frame totals are now higher
than the table (close 3.29 M tris) because another module's dense grass now loads into the showcase
frame; the elephant's own geometry is unchanged. Re-verified at 1280×720, zero console errors:
`animals-el-after-close-14` / `-waterhole-8` (77 draws) / `-night-21_5` (67 draws) plus four 3.4-5 m
macro angles (`-macroA-14`, `-macroB-9`, `-macroC-14`, `-macroD-9`) showing the organic wrinkle field
and round-2 leg anatomy (taper, joint swell, foot flare) holding up fresh.

Round-1 baseline for `close`/`overview` (the only two the round-1 critic screenshotted): 21 / 652 054 / 0
errors and 47 / 1 274 878 / **2 errors**. The round-2 rise is expected and accounted for: the giraffe
skin shader used to fail to compile (`docs/requests` — a GLSL ES 3.00 reserved word, `patch`, used as an
identifier; renamed), so six giraffes in `overview` drew as untextured black and their programs were
never linked; leg ring counts went from 11–13 to 12–18 for taper and joint bulges; and the contact-shadow
pass adds one instanced draw call for the whole module.

Budget position: draw calls are far inside the ≤1500 total / 200 per-module budget everywhere.
**Triangles at `overview` (2.60 M frame total) are over the module spec's 1.5 M** — see Known gaps.

## Salt-lick wander bias (Wave P5, 2026-10-01)

`herdWander` retargets now check `world.saltLicks` (read-only — the ledger is simulation's): with
probability 0.6, a herd picks a lick that lies in the same habitat and within `home.r + 60` as its
next waypoint, scattered ±2 m so herds don't stack on the block. Predators are unaffected (no bias
path). This is the "attraction point the animals module reads" from the spec. (Licks make no sightings
claim — the traffic boost was removed 2026-10-04; see docs/requests/p5.md #5.) Gotcha discovered while measuring (and now
encoded in the harness): `update()` is pause-gated (`!world.time.paused || ctx.isShowcase`), so at
`?speed=0` no herd ever moves toward anything — a settle phase must pump the clock.

## Field guide entries (Wave P6, 2026-10-03)

`guide.js` owns the species side of the field guide (docs/specs/p6-field-guide.md): 12 entries —
one per species in the simulation table, **leopard none** (not in the park). Every word is ours;
the contract's content rule forbids copying or close paraphrase from the original game's guide,
Wikipedia or any published source, and no page carries numbers that contradict the simulation:
`herd`, `lifespanYears` and `diet` are repeated in the data and cross-checked against
`simulation/tables.js` by `tools/guide-animals.test.mjs`, which also proves the prey/predator lists mirror
`DIET` in **both** directions (lion/cheetah menus, and every prey species' hunters). Attractors
(`attracts`) are computed live from `core/Plants.js`, never duplicated. Summaries all landed in
the 60–120-word band on the first pass; 124 checks green. The ui reads this only through the api
(`guideEntry`, `guideIds`) — no cross-module imports at runtime.

## Known gaps (honest)

* **Update budget (re-measured 2026-09-25).** Critic round 5 reported `update()` at 4.2–5.0 ms. A CPU
  profile of 60 steady frames shows 0.6–0.8 ms in the module showcase and 0.39 ms in the full game; the
  reported number came from core's `updateMs` metric, an EMA seeded with the first (start-up) sample.
  Core now skips warm-up samples and also reports `updatePeakMs`: full game overview 14 h → animals
  0.20 ms mean, 0.4 ms peak (`tools/shots/game-perf-probe.json`). Within the 3 ms budget then; not re-measured with the
  2026-12-23 models.

1. **Contact shadows float slightly on rough ground / their outer penumbra can clip.** The decal sits on
   the *highest* terrain sample under its footprint plus a size-proportional lift, with the disc's rim
   curled down. On terrain rougher than roughly ±10 cm under one animal the near edge can lift off or
   the penumbra can be swallowed by relief.
2. **Triangle count at `overview` was over spec** when last measured (2.60 M frame total vs the spec's 1.5 M, procedural
   models). The 2026-12-23 models carry their own far mesh of 2.0–2.7 k triangles, used past `LOD_FAR` (250 m); the total
   was not re-measured.
3. **`night` (21.5 h) read as unlit black and `predators` (17.5 h) as slightly overexposed** in the last captures looked at.
   Both were lighting, not this module. `environment` has since got a night exposure ceiling of 12 and a night floor, and
   `effects` a moonlit fill; the two presets were not looked at again.
4. **The far LOD is a reduced skinned mesh, not an imposter.** The spec asks for a rigid low-poly or
   billboard imposter beyond 250 m; what exists is the models' `far` mesh (ostrich: the same rig at `detail: 0.5`) with
   pose evaluation skipped. Cheaper than the near mesh, but not as cheap as the spec intends.
5. **Pale species (zebra white, ostrich, giraffe cream) still read light at distance.** Mip-averaging
   collapses zebra stripes and giraffe patches into their mean at range, so a herd reads a shade lighter
   in `overview` than in the `herd` close-up. Not corrected further this round to avoid re-introducing
   darkening as compensation. Written about the procedural skins; not re-checked on the current models.
6. **Feet do not conform to slope.** The body pitches and rolls with the ground plane, but individual
   hooves/pads are not IK-planted, so on ground steeper than ~20° a foot can hover or sink.
7. **`world.getHeight` is sampled per animal per frame** for the contact shadow (up to 9 taps) on top of
   the behaviour sampling. Fine at the ~200-animal budget; would want caching well beyond that.
8. **No juveniles, no death animation, no carcasses.** Newborns appear full-size, and predation removes the prey record immediately and
   emits `animal:died`; nothing is staged for it visually.
10. **zoning fences the river bank too**, so animals drink with the muzzle over the wire; and a pump's own footprint is
    fenced off as unzoned cells which the drinkers walk over.
11. **Hungry animals graze before they follow the herd, and a failed hunt is followed by 2-4 minutes without another**;
    prey penned with lions is still often on the run and the least happy herd of the opening park.
9. **The staged waterhole's water colour is a flat physical material** (dark, low-saturation, a little
    clearcoat), not a shader with ripples/refraction — good enough at showcase distance, would not hold
    up in a dedicated water closeup (that is `terrain`'s water surface's job for real park water; this
    is only the showcase fallback used when no real water is nearby).
