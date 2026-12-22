# V3 — visual depth: surfaces that read deeper and truer at every distance

Scoped 2026-12-19 from three honest sources: (a) the residuals V2 recorded in its spec/README
headers while shipping, (b) the items the V2 spec explicitly deferred to "V3 with the perf headroom
V2's budgets preserve", and (c) the modules' current Known-gaps ledgers. Impact × effort ranked.
No new engine machinery — every part is a deepening of a shipped system. **Assumes #37 (V1) and
#41 (V2) merge first**: part 3 builds on V1's imposter ring + its flip fix, and the wave's gates
want V1's `visual-quality` scenario back on the branch.

Baseline to hold — measured on the V2 tree at `720cc54` (real GPU RX 5700 XT, game overview 14 h,
seed 1): **23.9 ms rAF-to-rAF median** (p90 30.0), **378 draws, 4.71 M tris**. These were taken
BEFORE V1's imposter fixes merge into this line, so re-measure the baseline right after the
re-merge (the imposter double-write fix changes distant instance counts) and gate against the
re-measured numbers. **Budgets: no part may add draws; part 2 is expected to REDUCE tris; rAF
wall-clock medians within +0.5 ms per part (never `perf.frameMs`); SwiftShader 0 console errors
everywhere.**

## Status (2026-12-22)

| Part | Outcome |
|---|---|
| 1a. Multi-frequency triplanar rock | **Built, measured, not shipped.** A 1.6 m luminance grain on slopes made no visible difference on the kopje at 60 m; V1's detail normals already carry that band. Not worth 3 extra fetches per slope pixel. |
| 1b. Distance-graded saturation | **Dropped.** It was sized against V2's coral palette. With the corrected hue, far and close laterite read as one colour. |
| 2. Grass triangle reclaim | **Shipped**: LOD0 blades 4 -> 3 segments, no visible change at the `grass` preset, 3.49 M -> 3.36 M there. The ~3.6 M game-overview target is not met by this alone; `lod1Keep` was left untouched. |
| 3. Imposter distance solidity | **Shipped**, as a shader correction instead of a CPU mip chain: see "Distant crowns" in `src/modules/props/README.md`. |
| 4. Night far-cluster detail | **Open.** Part 3 also removes a darkening of far crowns, so re-measure before changing anything. |

No real-GPU timing was taken for this wave: the captures are SwiftShader only.

## 1. Terrain depth (terrain): multi-frequency triplanar rock + distance-graded saturation

Two items, one module, both shader-side (cache key bump follows the v12 line):

* **Multi-frequency triplanar rock** (deferred from V2 with exactly this promise): cliffs and
  kopje faces sample ONE 6.5 m triplanar tile, so the close band reads the same plate scale as the
  overview band — no strata at reading distance. Add a second, finer triplanar frequency blended
  per-face (e.g. 6.5 m for form + ~1.6 m for grain, mixed by a noise-chosen weight so ledges and
  grain interleave rather than stack), inside the existing `tri > 0.004` path so flat ground pays
  nothing. This is the "real depth win but a shader rework" the V2 deferral named.
* **Distance-graded saturation** (V2 part 1's measured residual): far dirt reads ~0.12 R/G below
  close through the characterized ACES+mip path (matrix→screen exponents ≈0.28 close / ≈0.13 far).
  A distance-graded saturation term on the splat's colour out — sized through the measured power
  law, not by eye — restoring distant patches toward their close-view red. Verify the day-close
  view is byte-identical (the term gates to 0 by ~150 m like the existing normal-strength fade).

**Verify**: escarpment + kopje presets before/after magnified face crops (strata at 10–30 m, no
new tiling tell at overview); the patch-colour probe (control-texture cells, as V2 part 1) close
vs far R/G convergence; day-close byte-diff clean; rAF medians on escarpment preset + game
overview (the triplanar path is the risk item — budget +0.5 ms max); SwiftShader 0 errors.

## 2. Grass triangle reclaim (props): pay the ≤ 3 M spec line down

The standing budget overrun: the spec's "≤ 3 M tris at overview" reads ≈ 4.0 M (module README),
4.71 M on the current tree — and V1's close-range density change multiplied LOD0 candidates ×1.5.
The geometry says where the mass is: LOD0 tufts are 5 blades × 4 segments while LOD1/2 are
already minimal (4×2, 2×1). Reclaim **LOD0 blade segments 4 → 3** (−25 % of near-field blade
triangles; the lost curvature sits inside the wind sway + TAA jitter band, so the close read
should not change — prove it), and if the close-up vision read holds, consider `lod1Keep` 0.90 →
0.84 as a second notch. Target: game-overview tris back under ~3.6 M on the re-merged baseline,
 buys perf headroom for every later wave.

**Verify**: tris/draws A/B at the standard views (props/grass preset at 8 m + game overview);
close-up blade vision read describe-first (no visible faceting on curved blades at eye level);
`terrain/plains` mid-field read unchanged; rAF medians (expect a DROP, gate against regression
only); instance audit unchanged; SwiftShader 0 errors.

## 3. Impostor distance solidity (props): stop the canopy thinning at range

Measured in the V1 investigation and left on record: box-filtered foliage alpha erodes toward
coverage — the acacia ring albedo at L3 (the level ~8–14 px distant trees sample) has a median
alpha of 112/255 with 48 % of texels under the 0.42 alphaTest (L4: 64, 64 %; fever/dead worse),
while solid branches survive every level — so at distance the leaves thin out even with V1's
flip fix landing the trees upright. The fix was BUILT and measured during that investigation (CPU
mip chain with a coverage floor: texels with presence floor to α 140 at levels ≥ 2), then
reverted only because it was mis-targeted for the flip bug — the code is ~40 lines, the
instruments exist. Re-land it as its own change: distant canopies read as solid silhouettes with
their true colour instead of thinning.

**Verify**: per-level alpha stats through the baked bytes (0 % under the test at L2+ was the
measured result); treeline vision A/B at `props/overview` + game overview (canopy mass vs
threadbare); L0/L1 resolvable-on-screen gaps preserved (close views byte-checked where the ring
isn't); draws/instances unchanged; the depth twin tests the same texture so shadows follow;
SwiftShader 0 errors. Watch the interaction with part 2's reclaim — both touch the distant band's
pixel mix; ship part 3 second and re-run the treeline read after both.

## 4. Night far-cluster detail (environment + effects, measurement-first)

V2 part 4's re-verification measured the far night band legible overall (0.806 far/near) but
left one residual on record: the DARKEST far clusters lose internal detail at ~13/255. This part
starts with a root-cause measurement, not a fix: capture the cluster class (moon-shadowed
riparian thickets), probe whether the loss is the AO fill floor, the bloom threshold, or the
grade's black point, and only then lift the winning term by a measured amount. If the
measurement says the residual is one cluster class at the visibility floor, document it and ship
nothing — same discipline as V2 part 4.

**Verify**: the horizon-detected band instrument (V2 part 4) + cluster-class magnified reads
before/after; the far/near ratio must not regress past 0.8; day control byte-comparable;
SwiftShader 0 errors.

## Explicitly deferred (with reasons on record)

* **Heat-haze motion verification / motion-capture mode in `screenshot.mjs`** (`--frames N`
  dumping consecutive PNGs) — tooling, not visuals; bundle with a future tooling wave. Unblocks
  the oldest standing verification debt once it lands.
* **Sub-3 m stratified rock** — superseded by part 1 if the finer triplanar frequency covers the
  close band; revisit only if part 1's vision reads say otherwise.
* **Octahedral full impostor bake** — still invisible at billboard range (V1/V2 evidence
  unchanged).
* **Night far-cluster lift beyond part 4's scope** — the legibility instrument reads 0.806; the
  residual is the darkest single class, gated on part 4's root-cause outcome.
* **Buildings no-LOD** — real but a separate module's lever; candidate for a perf wave rather
  than a visual-depth wave.

## Harness & exit

No new scenarios (nothing stateful). Wave exit: per-part README/spec Shipped headers with
measured numbers; re-merge main (with #37 + #41) FIRST and re-measure the baseline; screenshot
set per changed preset; lint + check-harness + full default harness (now process-isolated via
#40 once it merges — otherwise chunked fresh-process runs as V2 did); real-GPU rAF medians for
every part; PR against main.
