# terrain

Owner of `world.terrain` (heights, biome ids, water level). Builds the heightfield mesh, the
triplanar PBR splat shader, the river/pan water surfaces, a low-detail world-edge apron, and the
terrain edit API (`raise`/`lower`/`flatten`/`smooth`/`paintBiome`/`setWaterLevel`). Reference:
Serengeti / Masai Mara / Kruger aerial and ground photography.

## Files

| file | purpose |
|---|---|
| `index.js` | module definition, edit API, generation entry point, dispose |
| `generate.js` | CPU heightfield generation (river, kopjes, escarpment, pans) + biome classification |
| `mesh.js` | chunked heightfield geometry (4×4 chunks), per-chunk normals, shadow-cast heuristic |
| `material.js` | the splat `MeshStandardMaterial` (`onBeforeCompile`) — two-scale UV blend + triplanar |
| `textures.js` | six procedural PBR layer sets (grass/dryGrass/dirt/rock/sand/mud), packed into two `DataArrayTexture`s |
| `water.js` | river/pan water geometry + material (depth absorption, tight sun glint) |
| `apron.js` | world-edge continuation ring (~6.5× world half-size) sampling the splat's own layer textures so the map doesn't end in a floating slab |
| `showcase.js` | presets + `stage()`, repositions cameras onto the seed's actual generated features |

## Public API (`ctx.modules.get('terrain')`)

```js
generate({ preset = 'savannah', seed } = {})
// Fills world.terrain from the seeded generator. Sets waterLevel, classifies biome, calls
// world.updateHeightStats(), emits 'terrain:ready'. Returns { kopjes, pans, river, escarpment }.

getBounds() → { x0, z0, x1, z1, minHeight, maxHeight, waterLevel }
getChunkAt(x, z) → { cx, cz, x0, z0, x1, z1, minH, maxH, maxSlope, mesh } | null
sampleMoisture(x, z) → number            // 0..1, river proximity / low ground / pan proximity
getBiomeName(id) → string                // BIOME_NAMES[id]
getFeatures() → { river, pointOnRiver(t), kopjes, pans, escarpment } | null
getWaterLevelAt(x, z) → number           // a pan's own level inside its footprint, else world.terrain.waterLevel
isWaterAt(x, z) → boolean                // ground height below the LOCAL water body (pans included)
getHeightTexture() → THREE.DataTexture   // R16F 513², updated on every edit — used by water depth/dust shaders
getSurfaceHeight(x, z) → number          // height of the DRAWN ground; = world.getHeight() except on the cliff, see "Cliff rim"
getMaterial() → THREE.MeshStandardMaterial  // the splat material, for other modules that want to match it
normalAt(x, z, out = [0,1,0]) → out      // heightfield normal via central differences (array, not Vector3)

raise(x, z, r, amount)
lower(x, z, r, amount)                   // = raise(x, z, r, -amount)
flatten(x, z, r, targetH)                // targetH defaults to the current height at (x,z)
smooth(x, z, r, strength = 1)
paintBiome(x, z, r, biome)               // biome ∈ [0,7]; sets gen.painted so it survives reclassification
clearPaint(x, z, r)                      // un-paint and reclassify from the procedural rules
setWaterLevel(h)                         // rewrites world.terrain.waterLevel and every non-pan localLevel

BIOME, BIOME_NAMES                       // { grass:0, dryGrass:1, dirt:2, rock:3, sand:4, wetland:5, riverbed:6, roadDust:7 }
```

Every edit call is a localized falloff (`(1-t²)²` over radius `r`), updates only the touched chunks
and the control textures, calls `world.updateHeightStats()`, and emits `terrain:modified {x0,z0,x1,z1}`.

### Edit cost (P2 prerequisite, 2026-09-26)
Every edit (`raise/flatten/smooth/paintBiome/clearPaint` and the new `refreshRegion(x0, z0, x1, z1)`) now
touches only its own sample rect: the height texture and the three control textures upload just the edited
rows (three's texture update ranges), and each overlapping chunk rewrites and uploads just the edited rows of
its position/normal buffers (`mesh.js refreshChunkRect`). The whole-map water mesh rebuild is coalesced to
6 frames after the last near-water edit. **Callers that write `world.terrain.heights`/`biome` directly must
call `refreshRegion()` over what they wrote** — roads' conform does (it probed for this API; before, it
relied on edits refreshing whole chunks). Verified exact: after a 40-step stroke + paint + flatten, every
texel of all four textures read back from the GPU equals the CPU arrays, and all 266k chunk normals equal
`normalAt()` (0 mismatches). Measured (SwiftShader container, radius 8–10): one `raise()` including every
`terrain:modified` listener **39 ms → 0.73 ms**; held tools stroke **49 ms → 0.71 ms** per frame
(p95 68 → 1.2 ms) together with zoning's deferral below.

### Brush cost, round 2 (2026-12-30)
The "14 ms mean, 34 ms peak" in the tools README is from 2026-09-25, before the rect-limited uploads above. Measured again
with the real mouse in the full game (seed 1, quality=low, 16 m brush, CPU time of one brush call including every
`terrain:modified` listener; terrain's own part = that minus the listeners):

| held frame | before | after |
|---|---|---|
| Raise: median / mean / peak | 1.6 / 4.9 / 14.5 ms | 0.8 / 4.1 / 14.4 ms |
| Smooth: median / mean / peak | 1.2 / 1.3 / 1.9 ms | 0.3 / 0.4 / 1.1 ms |
| terrain's own part, mean (raise / smooth) | 1.0 / 1.0 ms | 0.3 / 0.15 ms |

The raise mean and peak are not terrain: while the brush lifts wet ground, cells flip in zoning's no-build map and its
listener rebuilds habitats and fences at once (mean 3.4, peak 13.3 ms). After the button is released there are one-off
frames for the water mesh (~27 ms before and after in the game), the road rebuild (33–47 ms) and zoning (8–16 ms).
What changed, all of it immediate (nothing is deferred, so save, undo and `world.getHeight()` need no flush):
* `packControlRect` writes only the bytes an edit can change (biome weights, wetness). Moisture and the macro
  noise depend on the generator alone; recomputing five noise octaves per sample was most of its cost.
* A control texture is uploaded only when, and only for the rows where, a byte really changed. Most brush frames
  change no biome, and an upload of `tCtl0`/`tCtl1` also rebuilt their mip chains.
* Height min/max are tracked (`updateStats`) instead of rescanning 263 000 samples; a rescan happens only when the
  sample holding an extreme was edited away from it, or when someone else bumped `terrain.version`.
* `smooth()` copies the brush area instead of the whole heightfield.
* The whole-map water mesh rebuild after a stroke near water took 22 → 11 ms in Node, but showed no gain in the game (26–32 → 27 ms).

Proof of "same result": 700 random edits (every edit call, direct writes + `refreshRegion`, writes + zero raise as undo
does, brushes on the highest and lowest point) run side by side against the previous code in Node. After every one,
heights, biome, painted, the three control textures, the height texture, min/max/version, the mesh of every chunk off the
cliff, and all events were byte-identical; replaying the upload ranges gave a GPU copy equal to the CPU arrays.

## Events

| event | direction | payload |
|---|---|---|
| `terrain:ready` | emits | `{}` — after `generate()` completes |
| `terrain:modified` | emits | `{x0,z0,x1,z1}` — after any edit, including `setWaterLevel` (whole map) |

Consumes nothing directly; `roads` listens for both of the above to know when to re-flatten/re-paint
under its network.

## Presets

`overview`, `plains`, `kopje`, `river`, `escarpment`, `close`, `night` (per spec). `showcase.js`
computes real feature positions from `getFeatures()` each stage and re-anchors every preset's
camera target onto them (kopje = tallest kopje, river/close/night = points along the actual river
centreline, escarpment = the actual ridge line), so the views are correct for any seed, not just
seed 1.

## Rendering technique notes (see file-header comments for the shader source)

* **Triplanar on steep faces**: `material.js` ramps a `tri` factor from `smoothstep(0.09, 0.50, slope)`
  and blends the usual two-scale XZ planar sample with X/Y-projected samples weighted by the squared
  world normal, using an orthonormal tangent frame built on N (valid at `N.y == 0`, i.e. vertical
  faces) instead of the old world-XZ-biased frame. This is what fixed the black vertically-stretched
  cliff-face smear from round 1.
* **Biome-boundary softening**: the control-texture lookup UV is domain-warped by three octaves of
  simplex noise (`uWarpA/B/C`, ~1–11 m amplitude) before sampling, so a boundary that is a hard 2 m
  step on the CPU-side classification grid reads as organic noisy fingers in the render.
  `uBlendDepth` also height-blends the six layers rather than hard-cutting them.
* **Distance specular anti-aliasing (round 3)**: the wet band (`aux.g`, river banks / pan rims)
  used to drop roughness to 0.34, and at overview distances the GGX lobe was far narrower than a
  screen pixel while mip-averaged detail normals fed it variance — that rendered as the white
  speckle clusters hugging every waterline (blind round 3, "waterline sparkle blotches").
  Cross-checked on real hardware (AMD RX 5700 XT, ANGLE D3D11 — `tools/shots/gpu-check-*.png`)
  before fixing: a genuine shader aliasing bug, not a SwiftShader artifact. Fix: wet roughness
  floor raised to 0.50, roughness climbs +0.35 over 200–800 m camera distance (distant ground
  goes matte; close range untouched), detail normal flattens to 15 % past 700 m. `water.js`
  fades its explicit Blinn glint (×0.1 by 800 m) and flattens wave normals over the same range.
  The round-3 "fence ring" sparkle was the same wet band — the night rings are circular pan rims,
  not zoning fences (no zoning change needed); remaining night sparkle on road lines belongs to
  `roads`' reflective paint, out of terrain's scope.
* **De-regularized layer stamps (round 3)**: the grass/dryGrass streak motif (old single
  anisotropic `tfbm(uv·(1,7))` stamp that repeated identically every tile) is now a
  locally-rotated, domain-warped two-octave field with a patchy intensity mask
  (`bladesField`/`bladesMask` in `textures.js`), and the dirt crack motif wobbles off the
  voronoi edge in two scales whose intensity comes and goes (`crackField`) at half its old
  albedo contrast. The splat shader also samples the two tile scales at fixed odd-angle
  rotations (`rot2`, 0.13 / 0.37 rad) so their repeats cannot align into a visible grid.
  Palette/layer colours are unchanged — pattern redistribution only, no albedo shift.
  Cost is one shader-side warp; the CPU classification grid itself is unchanged.
* **Water**: `water.js` no longer relies on the standard PBR specular lobe (roughness raised to 0.96
  so it contributes almost nothing) and instead adds one explicit, narrow Blinn-Phong sun glint term.
  Colour is Beer–Lambert depth absorption (`uExt` per-channel extinction) between a wet-sand/mud bed
  colour and a dark silt/tannin body colour — this is what fixed the water blowing out to white.
  `envMapIntensity` is forced to 0.10 in `updateWaterSky()` every frame because `environment`'s
  `setEnvMap()` rewrites `envMapIntensity` on every tracked material whenever the PMREM regenerates.
* **Apron**: `apron.js` builds a ring of decreasing detail from the world border out to ~6.5×
  `world.half`, sharing height samples with the true edge at ring 0 (no seam at the handoff), rising
  into low distant "highlands" (`rise = 45·t² + ridged noise`) so the rim always sits above a
  ground-level camera's horizon instead of leaving a gap that shows the sky dome's below-horizon
  colour as a dark band. Since round 3 the apron's material samples the SAME packed layer texture
  arrays as the playable splat (`layers.tAlb`/`tNrm`) through the splat's two-scale UV scheme,
  height blend and full tint chain, with an analytic plains control (dry grass dominant, laterite
  `pt` patches, slope dirt/rock mirroring `classifySample`). Near the border the baked control aux
  (moisture/wet/macro) is sampled clamped and faded to the analytic field over 20–220 m, so
  macro-variation blotches and the riverine green band continue across the world border instead of
  stepping to a different-detail slab.
  **Sharp border features no longer extend radially (2026-09-25, round-5 major fix).** Hard-sharing
  the border heights along every ray turned the escarpment's west/east border crossings (~86–90 m
  columns over a ~150–190 m stretch) into two ruler-straight hairline ridges across the apron
  (critic-unprojected to ≈(−504,−355)→(−945,−625) and (511,−342)→(761,−487)). Now ring 0 keeps the
  exact border heights, while beyond it the border height's deviation from a wide low-passed plains
  baseline (two ±384 m wrapped box passes along the perimeter) decays radially (`exp(−(t/0.07)²)`,
  gone by ring 5 ≈ 450 m) and is smeared along the perimeter with a kernel widening from 0 to ±384 m,
  so the ridge ends in a short broad shoulder instead of a fin. Verified at both reported segments:
  `tools/shots/seb-before-terrain-overview-15.png` (before, both lines) →
  `seb-after2-terrain-overview-15.png` / `seb-after2-terrain-overview-12.png` (after, both clean at
  two sun angles) and `seb-after2-terrain-escarpment-7.png` (grazing dawn light); geometry-only
  change — same draw calls (35 overview) and triangle count (1,090,924).
* **Colour**: all albedo is authored as **true linear colour** consumed by `ctx.textures.pbr()`
  (core's `srgb:true` path does the single sRGB encode — see `CLAUDE.md`). No saturation/contrast
  compensation is applied in the shader (`uSat`/`uContrast` sit at neutral); the earlier round's
  compensation for the (now-fixed) core double-encode bug has been removed.
* **Photo layers (2026-09-25)**: the dryGrass/dirt/rock layer slices are overwritten at init with
  the Poly Haven 1k originals (`textures/polyhaven/<asset>/`, colour + OpenGL normal + roughness as
  three CC0 maps; the packed normal-XY+roughness surface map is composed at load, `textures.js` →
  `applyPhotoLayers`). The photo's mean colour is re-tinted per channel (linear) to the procedural
  layer's mean, so the scans contribute real structure without shifting the art-directed palette.
  Fallback chain: originals → 2026-09-24 habitta 512 px packs (`textures/polyhaven-via-habitta/`,
  kept registered and on disk) → fully procedural layers; every step is verified by capture
  (2026-09-25: `d3d11-after-*` vs `d3d11-before-*`, plus `fallback-habitta-close` and
  `fallback-procedural-close` on SwiftShader — draw calls and triangles identical across all
  three paths, palette unchanged).
* **Kopjes**: `generate.js` builds each kopje as a stack of angular blocks — superellipse footprints
  (`|u|^p + |v|^p = 1`, p = 3..7 → rounded-rectangular in plan), near-vertical sides, flat tops, each
  sliced by 2–3 tilted fracture planes (the exfoliation joints real kopjes show), unioned with `max()`
  so intersections stay sharp. Plinth → mid blocks → cap block, plus a talus of small half-buried
  slabs around the foot. Angular, not the old rounded-dome `max(rounded domes)` cauliflower shape.

## Measured (this session, SwiftShader software GL, 1280×720, `--settle 15`)

| preset | tod | draw calls | triangles | console errors |
|---|---|---|---|---|
| overview | 15 | 35 | 1,090,924 | 0 |
| plains | 16.5 | 24 | 730,476 | 0 |
| kopje | 17 | 36 | 1,123,692 | 0 |
| river | 9 | 38 | 1,189,228 | 0 |
| escarpment | 7 | 40 | 1,254,764 | 0 |
| cliff | 10 | 30 | 927,084 | 0 |
| night | 21.5 | 44 | 1,353,068 | 0 |

Terrain + water draw calls: 16 chunk meshes (4×4, always resident) + 1 water mesh + 1 apron mesh =
18 base, plus whatever `environment` and the fallback add to the total shown above. Well inside the
≤ 64 terrain+water budget. Triangle count is mesh-resolution-bound (513² heightfield, 4×4 chunks,
128 apron segments × 22 rings), not draw-call-bound.

## Fire scorch (Wave P2, 2026-09-26)

The splat shader samples a burn texture by world XZ (`uBurnTex`, R8 64² DataTexture fed from
`world.vegetation.scorch` whenever the simulation bumps `fireVersion`; ~4 kB upload, allocation-free)
and chars the albedo toward ash with a noise-modulated organic edge (roughness up, AO down ~30 %).
`uBurnOn` is 0 until the simulation module exists, so showcases without fire pay nothing. Verified:
organic mottled burn patch reads against unburnt grassland (`tools/shots/p2-scorch-check3.png`,
`nfog-after-fire-night.png`, real GPU).

## Laterite patch distribution (2026-10-02)

Bare-laterite patches used to be `pt > 0.42` on the single 90 m patch noise: equal-sized blobs at even
spacing over every plain, which read as a camouflage print from the overview. `gen.laterite` adds a
380 m cluster term (×1.2) and a 24 m outline octave (×0.06); the rule is `laterite > 0.68`. About a
third of 128 m blocks now carry no patch at all, others merge into larger pans, and outlines are
ragged. Total DIRT share is unchanged (11.83 % → 11.74 % of the map; `simulation` seeds plant
suitability from it). The apron and the splat's 80 m border fade use the same formula in GLSL
(different noise, same frequencies and threshold). Checked: `terrain/overview`, `terrain/plains`,
`savannah/overview`, 0 errors. V2 part 1a (2026-12-18) re-authored the DIRT palette to laterite red — see "V2 part 1" below.

## V2 part 1: laterite red + water-edge ripples (2026-12-18, spec docs/specs/v2-visual-polish.md §1)

Two review-flagged open items, both fixed in the layer bakes (`textures.js`) — bake-time constants
only, so no shader change and no cache-key bump (layer arrays regenerate per init; `tex.gpu`
caches only on explicit keys).

**Laterite red (the "mauve from altitude" open item, 2026-10-02).** The DIRT layer is BOTH the
procedural fallback and the per-channel re-tint anchor for the Poly Haven `dry_ground_rocks` photo
that overwrites it at runtime — its ratios drive every dirt pixel on the map (patches, cut banks,
slope-dirt, the apron). The old matrix (hi 0.360/0.200/0.118) plus a COOL `lf` drift
(×(0.88, 0.96, 1.06)+0.03) and grey-brown stones measured **sRGB R/G 1.13–1.18** at control-defined
patch cells (probe: `tCtl0.b ≥ 200` cells projected through the capture camera; plains close
141/120/99, savannah overview far 120/106/78) — the mauve read, quantified. Fix: matrix hi →
(0.360, 0.121, 0.075), lo → (0.150, 0.050, 0.030) (R/G 3.0 linear), the `lf` drift flipped to a
warm pale-crust wash (×(1.06, 0.94, 0.82)), stones red-brown laterite gravel. Sizing was measured,
not guessed: matrix→screen transfer is a power law (exponent ≈ 0.28 close / ≈ 0.13 far — the ACES
shoulder plus mip averaging desaturate red with distance), and the anchor is the source photo's own
palette, sRGB (148, 115, 78) R/G 1.29; the first push (2.4 linear) undershot and was re-measured
before the final value. Landed: **plains close 1.18 → 1.32 (140/106/87), savannah far 1.13 → 1.20,
river 1.13–1.14 → 1.27–1.29, R/B 1.30–1.42 → 1.46–1.64** (the mauve's blue cast gone); the close
view sits just past the photo anchor toward true laterite. **Locality proven**: same-code captures
are byte-identical (median/p90 0.0/255 — the showcase is deterministic), the fix moved dirt cells
by median +9.3/255, off-patch movers are the slope-dirt class and patch-boundary halos (the same
layer by design). Vision read, describe-first: far patches "rust-tan/laterite-brown with a red-earth
cast" (was "grey, lilac/mauve-grey tint"). Night control (`night` preset, ×12 exposure) loaded 0
errors. Residual, on record: the far view still desaturates ~0.12 below the close view through the
measured ACES/mip path — a distance-graded saturation compensation would be a shader change and is
a V3 candidate, not bundled here.

**Water-edge ripples (terrain r4 review item #3, "illegible at the river preset").** The SAND
bake's normal measured meanTilt 27.3° but **zero band coherence at the ripple period (−0.02)** — the
tilt was all pebble/fine speckle (maxTilt 44.8° already saturating), so no strength raise could
have fixed it (that theory was measured and discarded before shipping). Rebalanced the height
shares so the ripple is the dominant term — ripple 0.28 → 0.40, pebble 0.4 → 0.22, fine 0.12 → 0.06,
lf 0.30 → 0.22; warp 0.6 → 0.25 so crests stay quasi-parallel; normalStrength 0.05 → 0.08 (→ band
tilt near MUD's calibrated plate relief without clipping). The albedo keys on `h`, so
crest-brightening banding follows automatically. Measured: **bandAuto −0.02 → +0.209, meanTilt
27.3° → 33.2°, every other layer byte-identical**; the river-preset margin crop shows parallel
ridge banding on the bars (was featureless tan at the same crop). The A/B exposure band is the
A-tile's 26 cm period; at the preset's 130 m only the B-tile's 2 m bands resolve, which is the
intended readable scale. Draws/tris byte-stable on every preset (plains 24/730476, river 37–38,
game overview 378).

### V2 part 1 follow-up (2026-12-22): what of the above still stands

* **Laterite hue corrected.** The V2 palette (hi 0.360/0.121/0.075) fixed the mauve but landed on coral pink:
  green and blue ended up nearly equal on screen. The palette is now hi 0.335/0.153/0.062, lo 0.140/0.062/0.025
  (G/B about 2.5), which reads rust-orange both at the `plains` close view and from the overview. The numbers in
  the section above describe the superseded palette.
* **Ripples reverted.** The stronger SAND ripple raised band coherence but turned the river banks into
  corrugated slabs at the `river` preset. SAND is back to its pre-V2 recipe; review item #3 (ripples hard to
  read from the river preset) is open again.
* **Soft patch edges at range.** Biome weights are near-binary on the 2 m grid, so every patch ended in a
  one-pixel cut-out edge from altitude. `tCtl0/tCtl1` now carry mips, and between 120 and 500 m the splat fades
  to the coarser weights and from height blending to plain weight blending. The apron fades the same way, so the
  world border still matches. Views under 120 m are unaffected.

## Close-range detail normals (Wave V1 §2, 2026-10-08)

Two GPU-generated tileables (`buildDetailNormals`, textures.js — 512² hardware / 256² software GL,
cached keys `terrain:detailRock` / `terrain:detailGrass`) layered over the composed splat normal in
material.js at tilings the 1024² layer arrays don't carry: **1.4 m fractured rock** (tridged facets
at two scales, worley cross-cracks, grain) weighted by the rock splat weight `b[3]`, and **0.55 m
ground micro-bump** (hummocks, tuft lattice, blade grain) over grass + dry-grass + 0.35·dirt. Both
perturb the same world tangent frame the layer normals use, and go **triplanar on slopes** through
the existing `bw` axis blend — the round-2 critic's flat-shading tell lived on kopje/cliff faces.
Faded out **80→220 m** (`uDetail` scales it, 0 kills it; the branch is skipped entirely beyond the
fade so distant pixels never sample). Zero new draws — fragment cost only inside the fade ring; a
1×1 flat normal binds if generation ever fails, with `uDetail` forced 0. Program cache key v12
(#38 landed first and took v11; this branch bumped per the PR #37 review note).

Measured (real GPU, quality=medium for a deterministic FXAA chain, both per-frame clocks frozen):
A/B mean-abs diff close@8.5 **0.199**, close@14 **0.120**, kopje@17 **0.062** (the fade is already
≈⅔ down at 175 m), overview@1150 m **byte-identical** (the fade provably holds); draws 31–36
unchanged; SwiftShader 0 errors. Vision A/B (neutral prompts): kopje OFF "fairly smooth and
somewhat flat-shaded… like a continuous skin", ON "a collection of angled facets and plates…
articulated pile of stone slabs"; grass OFF "reads more as a painted texture", ON "tufts and clumps
catch the grazing light with distinct micro-shadows". Numbers and method in
`docs/specs/v1-visual-wins.md` §2.

**Verification recipe gotcha**: to prove "unchanged pixels are byte-identical", freeze BOTH
per-frame clocks — `registry.update` (module dt) *and* `materials.update` (the shared core `uTime`
that animates the water runs from `materials.update(dt)` inside `_simulate`, not through the
registry; freezing only the registry leaves ~0.001/frame of river shimmer). And use quality=medium:
the high tier's TAA wobbles ~0.06/frame at rest, the same order as the kopje effect itself.

## Escarpment shade (2026-10-09, #38)

The escarpment's shaded faces read near-black from the overview at 14 h: the hemisphere light gives a
vertical face only the weak sky/ground mean, and the rock macro tint's darkest band (×0.58) compounded
it. Fix in `material.js`: rock macro floor 0.58 → 0.72, and indirect light on steep faces
(`1 − N.y` 0.35 → 0.80) lifted up to ×2.3 as bounce off the sunlit plain, **gated by the brightest
directional light's elevation** (smoothstep 0.08 → 0.35) so it fades out at dusk. Ungated, the faces
glowed pale against the unlit plain at 18 h; an additive physically-scaled bounce (k × the ground's
direct irradiance) stayed invisible at 14 h even at k = 0.45. Tuned by eye on SwiftShader overview
shots at 14 h / 18 h / 21.5 h against `main` — renders and composes correctly there, not checked on a
real GPU. Cache key `terrain-splat-v11` at landing; **v12** after the V1 merge (#38 took v11, this
branch bumped — see the V1 §2 section above).

## Cliff rim (2026-12-30)
The escarpment's top edge was a row of teeth. Cause: the generator's flutes (`ridged2D` at 26 m and 8.5 m, up to ~11 m
deep) run out at the top of the face, and on the 2 m grid each ridge ends in a spire two to four samples wide. Not chunk
LOD (there is none) and not the material: an untextured render of the same heights shows the same teeth, and choosing
each quad's diagonal by height did not help.

Heights and biome are untouched, because routes, habitats and saves hang on them. Only the mesh is softer: `mesh.js
updateSurface` keeps a second array of drawn heights (`S.surf`), equal to the world heights except inside a band around
the cliff mask (`buildRim`), where samples standing above their 7×7 Gaussian mean are cut towards it. Hollows are kept,
so the flutes on the face survive. The band fades to 0 at the world border, where the apron joins, and is off
within a build cell (4 m) of any road or building, which need the true height; after `road:changed` / `building:*` the band
is checked again 40 frames later. Smoothing the whole band both ways was tried and rejected: the face melted.

Same three cameras at quality=high before and after: the teeth are gone near and far, face and strata unchanged, 363 draw
calls both times. Height and biome hashes of the loaded park are equal before and after. Up to 10.9 m is cut from a spire,
nothing is raised by more than 0.4 m, and no road point, building or animal of seed 1's park is affected.

**Things that stand on a cut spire now float**, because `props` seats them on the world height: 114 of 4742 items by more
than 0.5 m (101 boulders, 13 shrubs), 28 of them by more than 1.5 m. Seen in the pictures only when zoomed in, as a few boulders
hovering at the rim. The cure is in props: seat items on `getSurfaceHeight()`. The brush ring has the same offset there.

## Known gaps (honest)

* **World-border seam fixed (2026-09-28).** A ruler-straight line crossed the game's default overview at
  the east border: inside, the splat reads its baked 2 m biome control (blocky dirt/grass patches);
  the apron has no control and derives plains weights analytically, so the two patch patterns met
  along the border. Located by projecting the world square into the camera and a 3× contrast crop
  (shadows and apron shadow-receiving were ruled out first). The splat now fades its layer weights
  to the apron's exact formula over the last 80 m (and fades riverbed/dust tints), cache key
  `terrain-splat-v9`. Verified: game `overview` 14 h before/after + contrast crops. Remaining: where
  the escarpment meets the border its cliff still ends in a short straight cut (geometry, not
  texture); props (trees) also stop at the border by design.
* **Mud crack scale fixed (2026-09-28, critic r5 "metre-scale angular voronoi webbing").** Every layer
  is sampled at two tiles (A = 3.7 m, B = 29 m, mixed ~50/50). Mud's crack cells (9 per tile) are
  0.4 m plates at A but became **3.2 m polygons at B** — the webbing on every bank. Mud's B lookup is
  now mip-biased +5 in `sampleLayer()` (cache key `terrain-splat-v8`), so B adds only tone. Before/
  after at the same camera: `terrain-close-before.png` / `terrain-close-auto.png`,
  `terrain-river-before.png` / `terrain-river-auto.png`. Remaining: steep banks take the triplanar
  path (6.5 m tile → ~0.7 m plates), which still shows a few polygons at close range — within real
  dried-mud plate sizes, left as is; the stripe/terrace pattern along bank edges is unrelated.
* **Edit cost (2026-09-25).** `afterEdit()` used to re-pack the whole 513² splat control texture on
  every edit (~135 ms each, so every frame of a brush drag). It now calls `packControlRect()` for the
  edited sample rect (+1 for the blur): verified byte-identical weight textures against a full repack,
  one `raise()` ~8–13 ms under SwiftShader. `setWaterLevel()`/`generate()` still do the full repack.
  Fixed 2026-09-26 (P2 prerequisites, commit 55193cd): edits now upload only the edited rows of the
  height + control textures (update ranges) and refresh only the overlapping chunk buffers
  (`refreshChunkRect`); GPU readback verified equal to the CPU arrays after a 40-step stroke.

* **Night water fixed 2026-09-25** (critic r4 #1: water ~2.5–3× brighter than ground and sky at night).
  Cause: the in-column scatter floor in `water.js` was divided by exposure, so its *displayed*
  brightness stayed at its daytime level all night. It now also scales with a daylight factor `uDay`
  (1 by day, 0.08 at night). Verified: `terrain-night-21_5.png` and `game-overview-21_5.png` show dark
  water with a faint sky reflection, lamps the brightest points; `terrain-river-auto.png` (9 h)
  unchanged. Still open from the same review: illegible ripples (#3, see the V2 part 1 follow-up).

* **Escarpment fluted-column motif broken up, 2026-09-25** (critic r4 #2: uniform, equal-width
  vertical grooves the full length of the ridge). Root cause: `flute`/`flute2` in `generate.js` fed
  `ridged2D` a raw, unwarped `(x, z)` at a single fixed wavelength (26 m), so every groove along the
  whole 1024 m ridge came out the same width and spacing — visible at every distance tested, not just
  close range, exactly as the critic found. Fixed with three changes, all gated by the existing cliff
  mask (`cm`), same heightfield/mesh, no new draw call:
  1. domain-warp the sample position before `ridged2D`, using two warp octaves (34 m and 130 m —
     comparable to the groove period itself, not just a slow large-scale shift, which was tried first
     and only moved whole runs of grooves sideways together without changing their relative spacing);
  2. a slow along-ridge multiplier (0.22×–1.5×) on flute amplitude so some stretches read deeply
     fluted and others read almost smooth, instead of uniform depth everywhere;
  3. a `de`-keyed (height-keyed) terrace term giving horizontal ledges/strata banding across the
     flutes, and a worley boulder-clump term added to the talus cone at the base for irregular
     rockfall lobes instead of a smooth uniform cone.
  Verified with a same-camera before/after pixel diff (8.7% of pixels changed by >6/255, up to 157/255
  in places) and by eye at both showcase distances: `escarpment` preset
  (`tools/shots/terrain-escarpment-auto.png`, post-fix) now shows a visibly jagged, irregular skyline
  and varying groove width/depth instead of a uniform comb, and `overview`/15h
  (`tools/shots/terrain-overview-15.png`) confirms it at the module's other standard distance. This is
  a heightfield-geometry fix (`generate.js`), not a shader/material change — the fluting is real
   relief, not a texture pattern. **Still open**: at very close range (<3 m) the underlying ridged noise
  is still recognisable as noise rather than true stratified rock, and no vegetation/talus breakup
  from other modules (props) was added — out of this module's scope.

* **Two-scale texture repeats are broken up, not eliminated.** The round-3 rotations, warps and
  masks stop the 3.7 m grass stamp and the dirt crack lattice from reading as motifs (verified
  in round-3 after shots), but the underlying 1024² tiles still repeat; a dedicated texture
  bombing / per-cell UV variation pass would be the next step if a critic ever catches the
  repeat again at extreme close range.

* **Night is close to unlit black.** Confirmed this is not terrain-specific: `environment`'s own
  night showcase (`tools/shots/env-night-exposurefix.png`) and `props`'s night showcase
  (`tools/shots/props-night-auto.png`) show the same near-total-black ground with almost no ambient
  fill, even for plain test geometry. `roads` reads better at night only because it adds its own
  emissive lamp point-lights and reflective paint on top of the same base lighting — the ground
  material itself is not brighter. This looks like an `environment`-owned ambient/moonlight
  intensity issue, out of scope for this module to fix.
* **Rock faces no longer tile (2026-12-24)**, `material.js: sampleFree`. On steep rock the X and Z projections
  cross-fade two randomly offset copies of the photo and are rotated, and `strata` adds undulating beds and water
  streaks. This costs 8 texture reads instead of 4 on steep rock pixels; frame time was **not** measured on a real
  GPU. The 1.4 m detail normal (faded out by 220 m) still repeats close up.
* **Cliff rim: drawn ground differs from walked ground (2026-12-30).** See "Cliff rim" above for how much, and what
  that does to things standing there.
* **Kopje boulders are still one shared parametric block generator** (superellipse + fracture
  planes) rather than hand-varied forms; three kopjes from three different seeds will feel like the
  same "species" of rock formation, just recombined.
* **No LOD beyond the 4×4 chunk split.** All 16 chunks render at full 513² resolution regardless of
  camera distance; the spec's "optional LOD for far chunks" was not implemented. Not currently a
  budget problem (35–44 draw calls vs. a 64 soft cap), but a far/overview camera pays the same
  per-vertex cost as a close one.
* **Escarpment fracture pattern is fbm/ridged-noise-driven**, not a true stratified rock-layer model.
  The repeating-column artifact this used to produce at showcase distances is fixed (see above,
  2026-09-25); what remains is that a slow close flythrough along the whole 1024 m ridge would still
  reveal the underlying noise as noise rather than distinct rock strata.
* **Water is a flat-shaded per-cell mesh** (built only where the heightfield dips near a body's
  level), not a continuous surface with wave geometry — ripples are entirely a normal-map effect, so
  silhouette/edge waves are absent.
* **`paintBiome`/`clearPaint` do not repaint the apron** — the apron is a fixed procedural material
  independent of `world.terrain.biome`, so a paint edit right at the world border will not be
  reflected past x/z = ±512.
* **Apron continuation residuals (round 3, after the splat-material extension)**: the ground texture,
  detail frequency and tint chain now continue across the border, but (a) props' tree/shrub cover and
  roads still stop at the world edge (other modules), so at overview the apron is ~15% brighter than
  tree-shaded interior plains (a 0.95 albedo gain compensates most of the rest); (b) far-field
  macro-variation blotches use GLSL noise, so their exact positions differ from the CPU-baked interior
  field across the seam (frequency and contrast match; the 20–220 m clamped-aux fade keeps the near
  border continuous); (c) the escarpment plateau exits the north border as flat plains, since the
  apron ring deliberately continues plains only.
