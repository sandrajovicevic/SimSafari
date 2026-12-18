# V2 — visual polish: the modules' own open items

Scoped 2026-10-10 from the rendering modules' Known-gaps sections (the honest ledger after nine
critic rounds + V1), impact × effort ranked, one module per part. No new engine machinery — every
part is a fix or polish of shipped systems. Builds on V1 (PR #37, assumed merged first; the
`visual-quality` harness scenario from V1 gates the TAA regression for free).

Baseline to hold (measured on the V1 tree, real GPU RX 5700 XT): overview 21.7 ms rAF wall-clock,
4.59 M tris, 379 draws, 28.6 fps (`gpu-check`). **Budgets: no part may add draws; frame tris stay
≤ today's per view; rAF wall-clock medians within +0.5 ms per part (V1's measurement lesson: use
rAF-to-rAF medians, never `perf.frameMs`).** SwiftShader 0 console errors everywhere (compat gate).

## 1. Terrain colour & water edge (terrain)

**SHIPPED 2026-12-18.** Both items fixed in the layer bakes (`terrain/textures.js`), bake-time
constants only — no shader change, no added draws (plains 24, river 37–38, game overview 378,
byte-stable), 0 console errors everywhere.

* **Laterite red**: the DIRT layer (procedural fallback AND the photo re-tint anchor) was authored
  grey-tan with a cool drift — measured sRGB R/G **1.13–1.18** at control-defined patch cells across
  four views (plains 141/120/99; savannah far 120/106/78). Re-authored to laterite red sized through
  the MEASURED matrix→screen transfer (power law, exponent ≈0.28 close / ≈0.13 far; anchor = the
  Poly Haven source palette sRGB 148/115/78 R/G 1.29): landed **1.18 → 1.32 close, 1.13 → 1.20
  far, 1.13–1.14 → 1.27–1.29 river, R/B 1.30–1.42 → 1.46–1.64**. Locality proven: same-code
  captures byte-identical (p90 0.0/255); dirt cells moved median +9.3/255; off-patch movers are
  the slope-dirt class + halos (same layer by design). First push (2.4 linear) was measured,
  found to undershoot through ACES's shoulder, and re-sized — the full A/B is on record.
  Residual on record: far view desaturates ~0.12 below close through ACES/mip (distance-graded
  saturation = V3 candidate, not bundled).
* **Water-edge ripples**: the SAND bake had meanTilt 27° but ZERO band coherence (−0.02) — all
  pebble speckle, so the strength-only theory was measured and discarded BEFORE shipping.
  Rebalanced shares (ripple 0.28→0.40 dominant, pebble 0.4→0.22, fine 0.12→0.06, lf 0.30→0.22,
  warp 0.6→0.25, strength 0.05→0.08): **bandAuto −0.02 → +0.209, meanTilt 27.3° → 33.2°**, other
  layers byte-identical; the river-preset margin shows parallel ridge banding (was featureless
  tan). At the preset's 130 m the readable scale is the B-tile's 2 m bands, as designed.

The original two review-flagged open items this part chased:

Two review-flagged open items in one module:

* **Laterite reads mauve-brown from altitude** (open since 2026-10-02): the bare-patch albedo
  reads wrong at overview distance even though the DIRT share is calibrated. Likely a distance-mip
  colour drift in the patch tint path (`gen.laterite` + the splat's dirt macro tint). Fix the
  colour, verify from `terrain/plains` and `savannah/overview` at 1150 m against a reference
  laterite red (the Poly Haven dry-ground source palette is the anchor).
* **Water-edge ripples illegible** (terrain r4 review item #3, open): the sand-ripple field at the
  river margin doesn't read at the `river` preset. Likely amplitude/normal-strength too low against
  the photo-ground. Tune in `water.js`/`SAND` layer, verify at `river` 9 h + 14 h close-ups.

**Verify**: before/after vision reads at the two presets (neutral describe-first), overview
byte-diff unchanged where the patches aren't (the fix is local), SwiftShader 0 errors. No draws
added.

## 2. Emissive escape + bloom verification debt (effects)

* **`toneMapped: false` materials are still tone-mapped by `OutputPass`** (found 2026-09-25):
  anything routed around tone mapping inside the chain (animals' eye glints, possibly fire
  emitters) gets ACES'd anyway. Root-cause the bypass (likely needs a luminance-escape uniform in
  OutputPass or routing emissive content above the AA stage), then verify with a night fire +
  eye-glint capture: emissive pixels must stay at their authored brightness.
* **Verification debt: `setBloomMode('unreal')` has never been screenshotted.** One capture at
  17.5 h + one night, documented in the effects README (keep 'mip' as default; this only closes
  the "implemented but never observed" gap).

**Verify**: night-fire vision read (bright core, no ACES dulling), the two bloom captures read +
documented, aliasing gate + grey-card re-run green (OutputPass touched), SwiftShader 0 errors.

## 3. Wind gusts (props, small core request)

One shared wind source drives grass and trees with no gust variation (`withWind` off the same
clock) — both Known-gaps-listed. Add a slow gust layer (1–2 octaves of low-frequency noise in the
existing wind uniform block, decorrelated per material group: grass, foliage, particles) so the
field breathes: gusts travel across the sward, trees lag the grass. **Zero per-frame allocations**
(advance phase scalars in `update`), no new uniforms per instance.

**Verify**: low-preset video-equivalent (3 frames across a gust period captured and vision-read:
blade lean visibly varies between frames at the same camera), wall-clock parity (medians, not
EMA), SwiftShader 0 errors.

## 4. Night aerial perspective (environment, cross-module read)

The round-9 night floor "cannot reach `overview-21.5`'s bottom" — the far ground at night reads as
a flat unreadable band while the near field is moonlit. Add aerial-perspective consistency: the
night fog colour (round 9b) should grade distant ground toward the same moonlit-air grey the
lights fade into, lifting the bottom band's legibility by a measured amount (target: bottom-third
mean luma within ~35 % of the mid band at 21.5 h, from today's ~24 %). `environment` owns sky/fog;
`effects` owns the fog colour application point — one request-doc note if the fog uniform needs an
environment-side writer.

**Verify**: `overview-21.5` bottom/mid band luma measured before/after (the 35 % target), night
vision read ("can you distinguish grass / river / treeline in the lower third?"), day control
byte-comparable (daytime aerial unchanged), SwiftShader 0 errors.

## Explicitly deferred (with reasons on record)

* **Octahedral full bake** — V1 §3's ring + yaw selection already broke the repetition tell; the
  remaining 22.5° nearest-view error is invisible at billboard range.
* **Sub-3 m stratified rock** — V1 §2's detail normals cover the readable band; the camera rarely
  holds < 3 m; cost (another tiling octave) not justified.
* **Triplanar multi-frequency rock** — real depth win but a shader rework; candidate for V3 with
  the perf headroom V2's budgets preserve.
* **Grass triangle reclaim** (LOD1/2 tuft segments) — hold as a V3 lever; V2 must simply not grow
  the count.
* **Heat-haze single-shot verifiability** — needs a motion capture mode in the screenshot tool;
  bundle with a future tooling wave.

## Harness & exit

No new scenarios (nothing here is stateful; `visual-quality` from V1 gates the TAA side). Wave
exit: per-part README/spec Shipped headers with measured numbers, screenshot set per changed
preset, `check-harness` + full default harness (now process-isolated via PR #40, so unattended),
real-GPU `gpu-check`, merge main before push.
