// props — vegetation and natural props: grass, acacias, fever trees, baobabs, dead trees, thorn scrub,
// granite boulders, termite mounds and fallen logs. See README.md for the public API.
//
// Everything is instanced. Grass lives in its own camera-centred chunked field (grass.js, 3 draw calls);
// every other prop is an item in `S.items` and is packed into per-(kind, variant, LOD) InstancedMeshes
// whenever the camera moves far enough to change an LOD bucket.
import * as THREE from 'three';
import { SaltLickRenderer } from './saltlick.js';
import { BIOME, OCC } from '../../core/World.js';
import { presets, stage } from './showcase.js';
import * as TEX from './textures.js';
import { buildTreeVariant } from './trees.js';
import { buildBoulder, buildLog, buildShrub } from './rocks.js';
import { moundPlan, buildMound } from './landmarks.js';
import { GrassField } from './grass.js';
import { loadCards, keepCoverage, sameNormalBothSides, cardStar, CARD_GAIN, SPRIG_CELLS, BUSHES } from './cards.js';
import { bakeImposter, imposterMaterial, imposterGeometry } from './imposter.js';
import { buildPlantAssets, VegetationLayer } from './plants.js';
import { PLANTS, PLANT_INDEX } from '../../core/Plants.js';

const clamp = (v, a, b) => (v < a ? a : v > b ? b : v);
const smoothstep = (a, b, x) => { const t = clamp((x - a) / (b - a), 0, 1); return t * t * (3 - 2 * t); };
const lerp = (a, b, t) => a + (b - a) * t;

const TREE_KINDS = ['acacia', 'fever', 'baobab', 'dead'];
let scorchTex = null, scorchVersionSeen = -1;
const ALL_KINDS = ['acacia', 'fever', 'baobab', 'dead', 'shrub', 'boulder', 'termite', 'log'];

// LOD switch distances in metres: [full → reduced, reduced → billboard]
const TREE_LOD = [95, 330];
const PROP_CULL = { shrub: 230, boulder: 900, termite: 420, log: 260 };

// grass density and nominal blade height per biome id (World.BIOME)
const GRASS_BIOME = [
  //  density, height(m), greenness
  [1.00, 0.42, 1.00],  // 0 grass
  [0.92, 0.50, 0.10],  // 1 dry grass
  [0.20, 0.26, 0.20],  // 2 dirt
  [0.05, 0.22, 0.15],  // 3 rock
  [0.07, 0.24, 0.10],  // 4 sand
  [0.98, 0.70, 1.00],  // 5 wetland
  [0.03, 0.30, 0.60],  // 6 riverbed
  [0.00, 0.20, 0.00],  // 7 road dust
];

// linear-RGB. Authored dark: ACES tone mapping lifts and desaturates on the way to the screen.
// Round 4 re-solve against terrain's photo ground layers (terrain/textures.js GRASS / DRY_GRASS
// albedo means: dry sward ≈ 0.30/0.20/0.075, moist sward ≈ 0.10/0.11/0.045, both linear): the old
// values were solved against the pre-photo procedural ground and ran ~25-35% darker, so every tuft
// — and its baked ground mat especially — read as a dark polygon on the new ground (critic
// props-round4 majors 1+2). Re-verified at grass/close range against real-GPU captures.
const DRY = [0.2920, 0.2110, 0.0680];   // golden dry-season grass
const GREEN = [0.0890, 0.1140, 0.0390]; // damp riverine sward — olive, not blue-green

const S = {
  ctx: null, world: null, group: null, terrain: null, env: null,
  mats: {}, species: new Map(), grass: null, plants: null,
  items: new Map(), byKind: new Map(), nextId: 1,
  cover: null, graze: null, grazed: new Set(), macro: null, macroRes: 0, macroCell: 8,
  camX: 1e9, camZ: 1e9, dirty: true, ready: false, scattered: false,
  stats: { trees: 0, props: 0, grass: 0, drawGroups: 0 },
  _t: 0, _grassMs: 0, _packMs: 0,
  // natural vegetation ↔ world.vegetation (see "Vegetation grid" below)
  vegRatio: null, vegGrass: null, vegSums: null, vegNoBase: null, vegRect: { x0: 0, z0: 0, x1: 0, z1: 0 }, vegDirty: false, vegSince: 1e9,
  vegStats: { hiddenTrees: 0, hiddenShrubs: 0, noBaseline: 0, applyMs: 0, applies: 0 },
};

// ---------------------------------------------------------------------------------------------------------
// fields
// ---------------------------------------------------------------------------------------------------------

/** Macro patchiness at 8 m resolution: two octave bands (≈ 30 m and ≈ 190 m) baked once per world. */
function buildMacro() {
  const w = S.world, n = S.ctx.noise;
  const cell = S.macroCell;
  const res = Math.round(w.size / cell) + 1;
  const a = new Float32Array(res * res * 2);
  for (let j = 0; j < res; j++) {
    const z = j * cell - w.half;
    for (let i = 0; i < res; i++) {
      const x = i * cell - w.half;
      a[(j * res + i) * 2] = n.fbm2D(x / 190 + 5.3, z / 190 + 2.7, 3) * 0.5 + 0.5;
      a[(j * res + i) * 2 + 1] = n.fbm2D(x / 31 + 41.1, z / 31 + 17.9, 2) * 0.5 + 0.5;
    }
  }
  S.macro = a; S.macroRes = res;
}

function macroAt(x, z, band) {
  const res = S.macroRes, cell = S.macroCell, half = S.world.half, a = S.macro;
  if (!a) return 0.5;
  let fx = (x + half) / cell, fz = (z + half) / cell;
  fx = clamp(fx, 0, res - 1); fz = clamp(fz, 0, res - 1);
  const ix = Math.floor(fx), iz = Math.floor(fz);
  const ix1 = Math.min(res - 1, ix + 1), iz1 = Math.min(res - 1, iz + 1);
  const tx = fx - ix, tz = fz - iz;
  const i00 = (iz * res + ix) * 2 + band, i10 = (iz * res + ix1) * 2 + band;
  const i01 = (iz1 * res + ix) * 2 + band, i11 = (iz1 * res + ix1) * 2 + band;
  return (a[i00] * (1 - tx) + a[i10] * tx) * (1 - tz) + (a[i01] * (1 - tx) + a[i11] * tx) * tz;
}

/** world.cellAt() and world.biomeAt() both allocate; these run ~250 000 times per grass rebuild. */
function cellIndexAt(x, z) {
  const g = S.world.grid, half = S.world.half;
  let ix = Math.floor((x + half) / g.cell), iz = Math.floor((z + half) / g.cell);
  ix = ix < 0 ? 0 : ix >= g.res ? g.res - 1 : ix;
  iz = iz < 0 ? 0 : iz >= g.res ? g.res - 1 : iz;
  return iz * g.res + ix;
}

/**
 * Bilinear blend of the per-biome grass row, sampled through a noise-warped position.
 * Nearest-neighbour biome lookups produce dead-straight edges along the 2 m sample grid — that is
 * what put a hard rectangular seam between the green and yellow grass. Bilinear removes the step,
 * the domain warp breaks the remaining axis alignment into an organic boundary.
 */
function biomeRowAt(x, z, out) {
  const T = S.world.terrain, half = S.world.half, r = T.res, c = T.cell, B = T.biome;
  const wx = x + (macroAt(x, z, 1) - 0.5) * 11.0 + (macroAt(x, z, 0) - 0.5) * 5.0;
  const wz = z + (macroAt(z * 0.97 + 131, x * 1.03 - 77, 1) - 0.5) * 11.0 + (macroAt(z + 311, x - 47, 0) - 0.5) * 5.0;
  let fx = (wx + half) / c, fz = (wz + half) / c;
  fx = clamp(fx, 0, r - 1); fz = clamp(fz, 0, r - 1);
  const ix = Math.floor(fx), iz = Math.floor(fz);
  const ix1 = ix < r - 1 ? ix + 1 : ix, iz1 = iz < r - 1 ? iz + 1 : iz;
  const tx = fx - ix, tz = fz - iz;
  const w00 = (1 - tx) * (1 - tz), w10 = tx * (1 - tz), w01 = (1 - tx) * tz, w11 = tx * tz;
  const a = GRASS_BIOME[B[iz * r + ix]], b = GRASS_BIOME[B[iz * r + ix1]];
  const d = GRASS_BIOME[B[iz1 * r + ix]], e = GRASS_BIOME[B[iz1 * r + ix1]];
  out[0] = a[0] * w00 + b[0] * w10 + d[0] * w01 + e[0] * w11;
  out[1] = a[1] * w00 + b[1] * w10 + d[1] * w01 + e[1] * w11;
  out[2] = a[2] * w00 + b[2] * w10 + d[2] * w01 + e[2] * w11;
  return out;
}

function biomeAtFast(x, z) {
  const T = S.world.terrain, half = S.world.half, r = T.res;
  let ix = Math.round((x + half) / T.cell), iz = Math.round((z + half) / T.cell);
  ix = ix < 0 ? 0 : ix >= r ? r - 1 : ix;
  iz = iz < 0 ? 0 : iz >= r ? r - 1 : iz;
  return T.biome[iz * r + ix];
}

function moistureAt(x, z) { return S.terrain?.sampleMoisture ? S.terrain.sampleMoisture(x, z) : 0.28; }
function waterLevelAt(x, z) { return S.terrain?.getWaterLevelAt ? S.terrain.getWaterLevelAt(x, z) : S.world.terrain.waterLevel; }

/** Shared scratch — grassSample must not allocate, it runs ~250 000 times per field rebuild. */
const gout = { y: 0, height: 0.4, r: 0, g: 0, b: 0 };
const _row = [0, 0, 0];

function grassSample(x, z) {
  const w = S.world;
  if (x < -w.half || x > w.half || z < -w.half || z > w.half) return 0;
  const h = w.getHeight(x, z);
  if (h < waterLevelAt(x, z) + 0.10) return 0;
  const row = biomeRowAt(x, z, _row);
  let d = row[0];
  if (d <= 0.004) return 0;
  const ci = cellIndexAt(x, z);
  const occ = w.grid.occupancy[ci];
  if (occ === OCC.BUILDING || occ === OCC.ROAD) return 0;
  d *= 1 - smoothstep(0.30, 0.72, w.getSlope(x, z));
  if (d <= 0.001) return 0;
  const m1 = macroAt(x, z, 0), m2 = macroAt(x, z, 1);
  d *= clamp(0.74 + 0.46 * m1 * (0.78 + 0.30 * m2), 0, 1.18);
  const moist = moistureAt(x, z);
  d *= 0.80 + 0.45 * moist;
  d *= S.graze ? S.graze[ci] : 1;
  if (d <= 0.02) return 0;
  // colour: dry ochre → riverine green, plus a macro tone band so the plain is never one flat colour
  const green = clamp((moist - 0.48) * 2.4 * row[2] + (m2 - 0.64) * 0.40 * row[2], 0, 1);
  const tone = 0.80 + 0.38 * m1;
  gout.y = h - 0.04;
  gout.height = row[1] * (0.78 + 0.50 * moist + 0.26 * m2);
  gout.r = lerp(DRY[0], GREEN[0], green) * tone;
  gout.g = lerp(DRY[1], GREEN[1], green) * tone;
  gout.b = lerp(DRY[2], GREEN[2], green) * tone;
  return Math.min(1, d);
}
grassSample.out = gout;

// ---------------------------------------------------------------------------------------------------------
// materials + species geometry
// ---------------------------------------------------------------------------------------------------------

// Wave P2: crown char — tree/shrub/imposter materials sample the simulation's scorch grid by world
// position and char toward charcoal in burnt cells. Chains after withWind's onBeforeCompile.
function barkMaterial(name, set, extra = {}) {
  const m = S.ctx.materials.standard({
    map: set.map, normalMap: set.normalMap, roughnessMap: set.roughnessMap,
    aoMap: set.aoMap, metalnessMap: set.metalnessMap, metalness: 0, roughness: 1,
    envMapIntensity: 0.7, normalScale: new THREE.Vector2(1.4, 1.4), ...extra,
  });
  m.userData.cacheKeyExtra = 'bark:' + name;
  // V2 part 3: per-group gust phases — grass leads the gust, tree crowns lag it (travelling wave
  // only; the lull/gust envelope is shared by all wind materials)
  S.ctx.materials.withWind(m, { strength: 0.0035, pivotY: 2.2, frequency: 0.55, phase: -1.7 });
  return withScorch(m, 'bark');
}

function leafMaterial(name, tex, extra = {}) {
  const m = S.ctx.materials.standard({
    map: tex, alphaTest: 0.36, side: THREE.DoubleSide, roughness: 0.94, metalness: 0,
    transparent: false, envMapIntensity: 0.35, ...extra,
  });
  m.userData.cacheKeyExtra = 'leaf:' + name;
  S.ctx.materials.withWind(m, { strength: 0.0035, pivotY: 2.2, frequency: 0.55, phase: -1.7 });
  return withScorch(m, 'leaf');
}

const NL = String.fromCharCode(10); // shader-string newline
const SCORCH_UNIFORMS = { uScorchTex: { value: null }, uScorchOn: { value: 0 }, uScorchHalf: { value: 512 }, uScorchSize: { value: 1024 } };
function withScorch(m, part = 'bark') {
  // part: 'bark' chars to charcoal; 'leaf' turns to dead brown foliage and thins (canopy holes);
  // 'imp' (distant imposters) browns + darkens. Injected after <color_fragment>, which every props
  // material keeps: imposters replace <map_fragment> with their own sampling, so hooking that include
  // left distant crowns uncharred.
  const prev = m.onBeforeCompile;
  const code = part === 'leaf'
    ? '  float hsh = fract(sin(dot(floor(vScorchW * 1.7), vec3(12.9898, 78.233, 37.719))) * 43758.5453);' + NL +
      '  if (hsh < sc * 0.62) discard;' + NL +
      '  diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.20, 0.13, 0.07) * (0.55 + 0.6 * hsh), sc * 0.9);' + NL
    : part === 'imp'
      ? '  diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.12, 0.08, 0.05), sc * 0.85);' + NL
      : '  diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.030, 0.026, 0.022), sc * 0.92);' + NL;
  m.onBeforeCompile = (shader, renderer) => {
    prev?.call(m, shader, renderer);
    Object.assign(shader.uniforms, SCORCH_UNIFORMS);
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', '#include <common>\nvarying vec3 vScorchW;')
      .replace('#include <fog_vertex>', '#include <fog_vertex>\n vScorchW = (' + NL +
        '#ifdef USE_INSTANCING\n modelMatrix * instanceMatrix *\n #endif\n vec4(transformed, 1.0)).xyz;');
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', '#include <common>\nvarying vec3 vScorchW;\nuniform sampler2D uScorchTex;\nuniform float uScorchOn;\nuniform float uScorchHalf;\nuniform float uScorchSize;')
      .replace('#include <color_fragment>', '#include <color_fragment>' + NL + ' if (uScorchOn > 0.0) {' + NL +
        '  float sc = texture2D(uScorchTex, clamp((vScorchW.xz + uScorchHalf) / uScorchSize, 0.002, 0.998)).r;' + NL +
        '  sc = clamp(sc * 1.25, 0.0, 1.0);' + NL + code + ' }');
  };
  const prevKey = m.customProgramCacheKey;
  m.customProgramCacheKey = () => (prevKey ? prevKey.call(m) : m.userData.cacheKeyExtra || '') + '+scorch2' + part;
  return m;
}


function buildMaterials() {
  const T = S.ctx.textures;
  const size = S.ctx.quality === 'low' ? 256 : 512;
  const leafSize = S.ctx.quality === 'low' ? 128 : 256;
  const M = S.mats;
  M.barkAcacia = barkMaterial('acacia', TEX.barkAcacia(T, { size }));
  M.barkFever = barkMaterial('fever', TEX.barkFever(T, { size }));
  M.barkBaobab = barkMaterial('baobab', TEX.barkBaobab(T, { size }));
  M.barkDead = barkMaterial('dead', TEX.barkDead(T, { size }));
  // Linear LEAF albedo (2026-09-24): set from measured green-leaf reflectance (~0.10-0.12 green,
  // ~0.06 red, ~0.03 blue). The old values (green ~0.065) were half that and rendered canopies as
  // near-black blobs; canopy-level darkness comes from the rendered self-shadowing, not the albedo.
  // Acacia grey-green, fever tree yellow-green, riverine broadleaf a darker green.
  M.leafAcacia = leafMaterial('acacia', TEX.foliageAcacia(T, { size: leafSize, seed: 5, key: 'props:leaf:acacia', tint: [0.0750, 0.0980, 0.0400] }));
  M.leafFever = leafMaterial('fever', TEX.foliageAcacia(T, { size: leafSize, seed: 27, key: 'props:leaf:fever', tint: [0.0800, 0.1150, 0.0380] }));
  M.leafBroad = leafMaterial('broad', TEX.foliageBroad(T, { size: leafSize, seed: 8, key: 'props:leaf:broad', tint: [0.0500, 0.0900, 0.0300] }));
  M.leafScrub = leafMaterial('scrub', TEX.foliageScrub(T, { size: leafSize, seed: 12, key: 'props:leaf:scrub', tint: [0.0750, 0.0820, 0.0380] }));
  M.leafScrubDry = leafMaterial('scrubdry', TEX.foliageScrub(T, { size: leafSize, seed: 63, key: 'props:leaf:scrubdry', tint: [0.1000, 0.0880, 0.0450] }));

  const gran = TEX.granite(T, { size });
  M.rock = S.ctx.materials.standard({
    map: gran.map, normalMap: gran.normalMap, roughnessMap: gran.roughnessMap, aoMap: gran.aoMap,
    metalnessMap: gran.metalnessMap, metalness: 0, normalScale: new THREE.Vector2(1.1, 1.1),
  });
  const cl = TEX.clay(T, { size });
  M.clay = S.ctx.materials.standard({
    map: cl.map, normalMap: cl.normalMap, roughnessMap: cl.roughnessMap, aoMap: cl.aoMap,
    metalnessMap: cl.metalnessMap, metalness: 0, normalScale: new THREE.Vector2(1, 1),
  });
  M.shrubStem = barkMaterial('shrubstem', TEX.barkAcacia(T, { size }), { color: 0x8c7b62 });
  M.shrubStem.userData.wind.uSway.value = 0.045;   // bushes bend much more than a tree trunk
  M.shrubStem.userData.wind.uPivot.value = 0.1;
}

// species → linear leaf tint and the sprig cells its crown uses (cards.js SPRIG_CELLS)
const LEAF_PHOTO = {
  leafAcacia: ['acacia', [0.0900, 0.1080, 0.0420], [0, 2]],
  leafFever: ['fever', [0.1000, 0.1330, 0.0400], [0, 2, 3]],
  leafBroad: ['broad', [0.0600, 0.0950, 0.0320], [3, 0]],
};
const BARK_PHOTO = { barkAcacia: 'bark-acacia', barkFever: 'bark-fever', barkBaobab: 'bark-baobab', barkDead: 'bark-dead', clay: 'termite' };
const ROCKS = ['slab', 'tor', 'ledge', 'block'];

/** Swap scanned bark, leaves, bushes and boulders in. Anything missing keeps its procedural version. */
async function loadPhotoMaterials(ctx, cards) {
  const M = S.mats;
  await Promise.all(Object.entries(BARK_PHOTO).map(async ([k, n]) => {
    const set = await TEX.photoSet(ctx, `textures/polyhaven-surfaces/${n}-color.jpg`, `textures/polyhaven-surfaces/${n}-surface.jpg`, null);
    if (!set) return;
    Object.assign(M[k], { ...set, aoMap: null, metalnessMap: null, metalness: 0, roughness: 1 });
    M[k].needsUpdate = true;
  }));
  if (cards.sprig) {
    for (const [k, [name, t]] of Object.entries(LEAF_PHOTO)) {
      M[k].map = cards.sprig; M[k].color.setRGB(t[0] * CARD_GAIN, t[1] * CARD_GAIN, t[2] * CARD_GAIN, THREE.LinearSRGBColorSpace);
      M[k].userData.cacheKeyExtra = 'leafcard:' + name;
      keepCoverage(sameNormalBothSides(M[k]), 0.12); M[k].needsUpdate = true;
    }
  }
  if (cards.bush) {
    M.bush = leafMaterial('bush', cards.bush, { alphaTest: 0.4 });
    M.bush.color.setRGB(1.15, 1.05, 0.75, THREE.LinearSRGBColorSpace);
    M.bush.userData.wind.uSway.value = 0.018; M.bush.userData.wind.uPivot.value = 0.15;
    keepCoverage(sameNormalBothSides(M.bush), 0.25);
  }
  S.rocks = (await Promise.all(ROCKS.map((n) => ctx.assets.gltf(`models/polyhaven-rocks/${n}.glb`)))).map((g, i) => {
    const near = g?.scene.getObjectByName('near'), far = g?.scene.getObjectByName('far');
    if (!near?.geometry || !far?.geometry) return null;
    const m = ctx.materials.standard({ map: near.material.map, normalMap: near.material.normalMap, roughness: 0.93, metalness: 0 });
    M['rock:' + ROCKS[i]] = m;
    return { near: near.geometry, far: far.geometry, mat: m };
  }).filter(Boolean);
}

/** A scanned bush as crossed photo cards. n = 4 near, 2 far; height in metres. */
function bushGeo(rng, B, height, n) {
  const k = height / B.h, cards = [];
  for (let i = 0; i < n; i++) {
    cards.push({
      cell: B.cells[i % 2], w: B.w * k * rng.range(0.92, 1.08), h: height * (i < 2 ? 1 : rng.range(0.74, 0.9)),
      yaw: (i * Math.PI) / n + (i % 2) * 0.12, lean: i < 2 ? 0 : rng.range(0.25, 0.5) * (i % 2 ? 1 : -1), mirror: i > 1,
    });
  }
  return cardStar(cards, { up: 0.72 });
}

/** An instanced draw group: several parts (bark + leaf, stem + foliage …) sharing one instance matrix set. */
class InstGroup {
  constructor(parts, cap, { castShadow = true, receiveShadow = true, name = 'props', yaw = false } = {}) {
    this.cap = Math.max(1, cap);
    this.count = 0;
    this.hasYaw = yaw;
    this.meshes = parts.filter((p) => p && p.geo).map((p) => {
      const m = new THREE.InstancedMesh(p.geo, p.mat, this.cap);
      m.name = name;
      m.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
      m.castShadow = castShadow; m.receiveShadow = receiveShadow;
      m.frustumCulled = false;
      m.count = 0;
      return m;
    });
    if (yaw) {
      // V1 §3: per-instance yaw drives the imposter's azimuth-ring view pick (each geometry is
      // owned by one variant, so the attribute can live directly on it)
      const attr = new THREE.InstancedBufferAttribute(new Float32Array(this.cap), 1);
      attr.setUsage(THREE.DynamicDrawUsage);
      for (const p of parts) if (p?.geo) p.geo.setAttribute('aYaw', attr);
      this.yawAttr = attr;
    }
  }
  addTo(group) { for (const m of this.meshes) group.add(m); return this; }
  reset() { this.count = 0; }
  write(mtx, yaw = 0) {
    if (this.count >= this.cap) return false;
    const o = this.count * 16;
    for (const m of this.meshes) m.instanceMatrix.array.set(mtx.elements, o);
    if (this.hasYaw) this.yawAttr.array[this.count] = yaw;
    this.count++;
    return true;
  }
  finish() {
    for (const m of this.meshes) { m.count = this.count; m.instanceMatrix.needsUpdate = true; }
    if (this.hasYaw) this.yawAttr.needsUpdate = true;
  }
  dispose() {
    scorchTex?.dispose(); scorchTex = null; scorchVersionSeen = -1; SCORCH_UNIFORMS.uScorchOn.value = 0; for (const m of this.meshes) { m.removeFromParent(); m.dispose?.(); } this.meshes.length = 0; }
}

function makeTreeSpecies(kind, nVariants, barkMat, leafMat, leafCells = null) {
  const rngRoot = S.ctx.rng.fork('species:' + kind);
  const variants = [];
  for (let v = 0; v < nVariants; v++) {
    const built = buildTreeVariant(kind, rngRoot.fork('v' + v), leafCells);
    variants.push({
      height: built.height, crownR: built.crownR, trunkR: built.trunkR,
      lodParts: built.lods.map((l) => [{ geo: l.bark, mat: barkMat }, l.leaf ? { geo: l.leaf, mat: leafMat } : null].filter(Boolean)),
      groups: [null, null],
      imposter: null, imposterGroup: null,
    });
  }
  return { kind, type: 'tree', variants, imposter: null, imposterGroup: null };
}

function makePropSpecies(kind, variants) {
  return { kind, type: 'prop', variants, imposter: null, imposterGroup: null };
}

function buildSpecies(cards = {}) {
  const M = S.mats;
  const cells = (k) => (cards.sprig ? LEAF_PHOTO[k][2].map((i) => SPRIG_CELLS[i]) : null);
  const nV = S.ctx.quality === 'low' ? 2 : 3;
  S.species.set('acacia', makeTreeSpecies('acacia', nV, M.barkAcacia, M.leafAcacia, cells('leafAcacia')));
  S.species.set('fever', makeTreeSpecies('fever', 2, M.barkFever, M.leafFever, cells('leafFever')));
  S.species.set('baobab', makeTreeSpecies('baobab', 2, M.barkBaobab, M.leafBroad, cells('leafBroad')));
  S.species.set('dead', makeTreeSpecies('dead', 2, M.barkDead, null));

  const rng = S.ctx.rng.fork('props-geo');
  const noise = S.ctx.noise;

  // boulders — four silhouettes, scaled per instance
  const boulders = [];
  for (let i = 0; i < 4; i++) {
    const scan = S.rocks?.length ? S.rocks[i % S.rocks.length] : null;
    if (scan) { boulders.push({ height: 1, crownR: 1, lodParts: [[{ geo: scan.near, mat: scan.mat }], [{ geo: scan.far, mat: scan.mat }]], groups: [null, null] }); continue; }
    boulders.push({
      height: 1, crownR: 1,
      lodParts: [[{ geo: buildBoulder(rng, noise, { detail: 2 }), mat: M.rock }],
        [{ geo: buildBoulder(rng, noise, { detail: 1 }), mat: M.rock }]],
      groups: [null, null],
    });
  }
  S.species.set('boulder', makePropSpecies('boulder', boulders));

  // thorn scrub / bushes
  const shrubs = [];
  const shrubMats = [M.leafScrub, M.leafScrubDry, M.leafBroad];
  if (M.bush) {
    for (const [b, h] of [[0, 1.9], [1, 1.25], [2, 1.5], [3, 0.95]]) {
      const B = BUSHES[b];
      shrubs.push({ height: h, crownR: (B.w / B.h) * h * 0.5, lodParts: [[{ geo: bushGeo(rng, B, h, 4), mat: M.bush }], [{ geo: bushGeo(rng, B, h, 2), mat: M.bush }]], groups: [null, null] });
    }
  } else for (let i = 0; i < 3; i++) {
    const hi = buildShrub(rng, { height: rng.range(0.9, 2.1), cards: 20, cardSize: 0.85, stems: 5 });
    const lo = buildShrub(rng.fork('lo' + i), { height: hi.height, cards: 7, cardSize: 1.35, stems: 2 });
    shrubs.push({
      height: hi.height, crownR: hi.radius,
      lodParts: [[{ geo: hi.stem, mat: M.shrubStem }, { geo: hi.leaf, mat: shrubMats[i] }],
        [{ geo: lo.leaf, mat: shrubMats[i] }]],
      groups: [null, null],
    });
    lo.stem.dispose();
  }
  S.species.set('shrub', makePropSpecies('shrub', shrubs));

  // termite mounds
  const mounds = [];
  for (let i = 0; i < 3; i++) {
    const plan = moundPlan(rng.fork('mound' + i));
    mounds.push({
      height: 2, crownR: 1,
      lodParts: [[{ geo: buildMound(plan, 0), mat: M.clay }], [{ geo: buildMound(plan, 1), mat: M.clay }]],
      groups: [null, null],
    });
  }
  S.species.set('termite', makePropSpecies('termite', mounds));

  // fallen logs
  const logs = [];
  for (let i = 0; i < 2; i++) {
    logs.push({ height: 0.5, crownR: 2, lodParts: [[{ geo: buildLog(rng), mat: M.barkDead }]], groups: [null] });
  }
  S.species.set('log', makePropSpecies('log', logs));
}

/**
 * One imposter per VARIANT. Baking only the first variant made every tree past the LOD1 range an
 * identical cut-out, which read as a hedge along the horizon.
 */
function buildImposters() {
  for (const kind of TREE_KINDS) {
    const sp = S.species.get(kind);
    if (!sp) continue;
    for (let vi = 0; vi < sp.variants.length; vi++) {
      const v = sp.variants[vi];
      const meshes = v.lodParts[0].map((p) => new THREE.Mesh(p.geo, p.mat));
      let baked = null;
      try { baked = bakeImposter(S.ctx, meshes, { size: S.ctx.quality === 'low' ? 128 : 256 }); }
      catch (err) { S.ctx.log.warn(`[props] imposter bake failed for ${kind} v${vi}: ${err?.message || err}`); }
      if (!baked) continue;
      // geometry is per-VARIANT now: it carries the aYaw instanced attribute this variant's group writes
      v.imposter = {
        ...baked,
        // ?impdebug=N → imposter introspection modes on any container (props/README.md "Azimuth ring")
        mat: withScorch(imposterMaterial(S.ctx, baked.texture, kind + vi, baked.top, baked.topExtent, baked.crownY, baked.width, baked.sideN, baked.topN, baked, S.ctx.params?.impdebug || 0), 'imp'),
        geo: imposterGeometry(),
        refHeight: v.height,
      };
    }
    sp.hasImposter = sp.variants.some((v) => !!v.imposter);
  }
}

// ---------------------------------------------------------------------------------------------------------
// vegetation grid — the scatter's trees/shrubs and the grass field follow world.vegetation
// ---------------------------------------------------------------------------------------------------------
//
// simulation owns world.vegetation.cover (per 16 m cell per plant) and snapshots its seeded state in
// .natural. The biome scatter below IS the drawing of that natural state, so each scattered tree/shrub
// is tied to a vegetation cell + a ratio slot and drawn only while ratio = cover / natural > u, u being
// a fixed per-instance threshold. Grazed or burnt to 30 % → ~30 % of the same trees; regrowth brings
// the same trees back. Grass tufts do the same against the cell's grass ratio (grass.js). natural = 0
// means "no baseline to compare against": the ratio is 1 and today's scatter is drawn unchanged.

const VEG_THROTTLE = 0.5;    // s — rebuild at most this often (contract §props.4)
const VEG_EPS = 1e-4;
const NPLANT = PLANTS.length;
const SLOT_TREES = NPLANT, SLOT_SHRUBS = NPLANT + 1, SLOT_GRASS = NPLANT + 2, NSLOT = NPLANT + 3;
const TREE_T = PLANTS.map((p, i) => (p.form === 'tree' ? i : -1)).filter((i) => i >= 0);
const SHRUB_T = PLANTS.map((p, i) => (p.form === 'shrub' ? i : -1)).filter((i) => i >= 0);
const GRASS_T = PLANTS.map((p, i) => (p.form === 'grass' ? i : -1)).filter((i) => i >= 0);
// scatter kind → ratio slot. fever tree has no catalogue entry: it follows the cell's total tree
// cover. Shrubs (the scatter's generic thorn scrub) follow aloe + sour plum together. Dead trees,
// boulders, termite mounds and logs never change (-1).
const KIND_SLOT = {
  acacia: PLANT_INDEX.umbrella_thorn, baobab: PLANT_INDEX.baobab, fever: SLOT_TREES, shrub: SLOT_SHRUBS,
  dead: -1, boulder: -1, termite: -1, log: -1,
};

/** Fixed per-instance threshold in [0, 1) from the item's position (stable across clear/re-scatter). */
function hashU(x, z) {
  let h = (Math.imul(Math.round(x * 64) | 0, 0x27d4eb2d) ^ Math.imul(Math.round(z * 64) | 0, 0x165667b1)) >>> 0;
  h ^= h >>> 15; h = Math.imul(h, 0x2c1b3c6d) >>> 0; h ^= h >>> 12; h = Math.imul(h, 0x297a2d39) >>> 0; h ^= h >>> 15;
  return (h >>> 0) / 4294967296;
}

function vegRatioOf(sum, nat) { if (nat <= VEG_EPS) return -1; const r = sum / nat; return r < 0 ? 0 : r > 1 ? 1 : r; }

const VEG_NB = 2;   // neighbourhood radius in cells (5×5 = 80 m) for woody fallbacks

/**
 * Recompute the ratio slots for vegetation cells [i0..i1]×[j0..j1] (and the VEG_NB halo whose
 * neighbourhood sums they feed). Fallback chain for a woody slot whose own natural cover is 0:
 * cell's total trees (or shrubs) → the 5×5 neighbourhood's trees (or shrubs) → the neighbourhood's
 * woody total → 1 (no baseline anywhere near: drawn as today). simulation seeds trees sparsely, so
 * most scattered trees sit in a cell with no natural tree cover of their own; the neighbourhood is
 * what makes a burnt / browsed patch thin them. Returns true if any grass ratio moved.
 */
function computeVegRatios(i0, j0, i1, j1) {
  const v = S.world.vegetation, res = v.res, N = res * res, cov = v.cover, nat = v.natural;
  const R = S.vegRatio, G = S.vegGrass, W = S.vegSums;   // W: [tc, tn, sc, sn] × N
  for (let j = j0; j <= j1; j++) for (let i = i0; i <= i1; i++) {
    const c = j * res + i;
    let tc = 0, tn = 0, sc = 0, sn = 0;
    for (const t of TREE_T) { tc += cov[t * N + c]; tn += nat ? nat[t * N + c] : 0; }
    for (const t of SHRUB_T) { sc += cov[t * N + c]; sn += nat ? nat[t * N + c] : 0; }
    W[c] = tc; W[N + c] = tn; W[2 * N + c] = sc; W[3 * N + c] = sn;
  }
  let grassMoved = false;
  const a0 = Math.max(0, i0 - VEG_NB), a1 = Math.min(res - 1, i1 + VEG_NB);
  const b0 = Math.max(0, j0 - VEG_NB), b1 = Math.min(res - 1, j1 + VEG_NB);
  for (let j = b0; j <= b1; j++) for (let i = a0; i <= a1; i++) {
    const c = j * res + i;
    let ntc = 0, ntn = 0, nsc = 0, nsn = 0;
    const q0 = Math.max(0, i - VEG_NB), q1 = Math.min(res - 1, i + VEG_NB);
    for (let jj = Math.max(0, j - VEG_NB), jz = Math.min(res - 1, j + VEG_NB); jj <= jz; jj++) {
      for (let ii = q0; ii <= q1; ii++) {
        const k = jj * res + ii;
        ntc += W[k]; ntn += W[N + k]; nsc += W[2 * N + k]; nsn += W[3 * N + k];
      }
    }
    let rw = vegRatioOf(ntc + nsc, ntn + nsn);
    S.vegNoBase[c] = rw < 0 ? 1 : 0;
    if (rw < 0) rw = 1;
    let rtn = vegRatioOf(ntc, ntn); if (rtn < 0) rtn = rw;
    let rsn = vegRatioOf(nsc, nsn); if (rsn < 0) rsn = rw;
    let rt = vegRatioOf(W[c], W[N + c]); if (rt < 0) rt = rtn;
    let rs = vegRatioOf(W[2 * N + c], W[3 * N + c]); if (rs < 0) rs = rsn;
    let gc = 0, gn = 0;
    for (const t of GRASS_T) { gc += cov[t * N + c]; gn += nat ? nat[t * N + c] : 0; }
    let rg = vegRatioOf(gc, gn); if (rg < 0) rg = 1;
    for (let t = 0; t < NPLANT; t++) {
      const r = vegRatioOf(cov[t * N + c], nat ? nat[t * N + c] : 0);
      const form = PLANTS[t].form;
      R[t * N + c] = r >= 0 ? r : form === 'tree' ? rt : form === 'shrub' ? rs : 1;
    }
    R[SLOT_TREES * N + c] = rt; R[SLOT_SHRUBS * N + c] = rs; R[SLOT_GRASS * N + c] = rg;
    if (G[c] !== rg) { G[c] = rg; grassMoved = true; }
  }
  return grassMoved;
}

function itemHidden(it) {
  if (it.slot < 0 || !S.vegRatio) return false;
  const v = S.world.vegetation;
  return S.vegRatio[it.slot * v.res * v.res + it.vc] <= it.u;
}

/** Queue a vegetation rect (union with anything pending); applied from update(), throttled. */
function markVegetation(x0, z0, x1, z1) {
  const r = S.vegRect;
  if (!S.vegDirty) { r.x0 = x0; r.z0 = z0; r.x1 = x1; r.z1 = z1; S.vegDirty = true; return; }
  if (x0 < r.x0) r.x0 = x0; if (z0 < r.z0) r.z0 = z0; if (x1 > r.x1) r.x1 = x1; if (z1 > r.z1) r.z1 = z1;
}

/** Apply the pending rect: ratios for its cells, visibility for the items in them, grass repack. */
function applyVegetation() {
  const t0 = performance.now();
  const v = S.world.vegetation, cell = v.cell, half = S.world.half, res = v.res, r = S.vegRect;
  const i0 = clamp(Math.floor((r.x0 + half) / cell), 0, res - 1), i1 = clamp(Math.floor((r.x1 + half) / cell), 0, res - 1);
  const j0 = clamp(Math.floor((r.z0 + half) / cell), 0, res - 1), j1 = clamp(Math.floor((r.z1 + half) / cell), 0, res - 1);
  S.vegDirty = false;
  S.vegSince = 0;
  const grassMoved = computeVegRatios(i0, j0, i1, j1);
  let flips = 0;
  for (const it of S.items.values()) {
    if (it.slot < 0) continue;
    const ci = it.vc % res, cj = (it.vc - ci) / res;
    if (ci < i0 - VEG_NB || ci > i1 + VEG_NB || cj < j0 - VEG_NB || cj > j1 + VEG_NB) continue;
    const h = itemHidden(it);
    if (h !== it.hidden) { it.hidden = h; flips++; }
  }
  if (flips) { rebuildCover(); S.dirty = true; }
  if (grassMoved && S.grass) {
    let active = false;
    for (let k = 0; k < S.vegGrass.length; k++) if (S.vegGrass[k] < 1) { active = true; break; }
    S.grass.veg.active = active;
    S.grass.requestRepack();
  }
  countHidden();
  S.vegStats.applyMs = performance.now() - t0;
  S.vegStats.applies++;
}

function countHidden() {
  let ht = 0, hs = 0, nb = 0;
  for (const it of S.items.values()) {
    if (it.slot < 0) continue;
    if (it.hidden) { if (it.kind === 'shrub') hs++; else ht++; }
    if (S.vegNoBase[it.vc]) nb++;   // no woody baseline within 80 m: drawn unconditionally
  }
  S.vegStats.hiddenTrees = ht; S.vegStats.hiddenShrubs = hs; S.vegStats.noBaseline = nb;
}

/** Grass ratio 0..1 at (x, z), bilinear across vegetation cells (same lookup the grass field uses). */
function grassRatioAt(x, z) {
  const G = S.vegGrass;
  if (!G) return 1;
  const v = S.world.vegetation, res = v.res;
  let fx = (x + S.world.half) / v.cell - 0.5, fz = (z + S.world.half) / v.cell - 0.5;
  fx = clamp(fx, 0, res - 1); fz = clamp(fz, 0, res - 1);
  const ix = Math.floor(fx), iz = Math.floor(fz), ix1 = ix < res - 1 ? ix + 1 : ix, iz1 = iz < res - 1 ? iz + 1 : iz;
  const tx = fx - ix, tz = fz - iz;
  return (G[iz * res + ix] * (1 - tx) + G[iz * res + ix1] * tx) * (1 - tz) + (G[iz1 * res + ix] * (1 - tx) + G[iz1 * res + ix1] * tx) * tz;
}

// ---------------------------------------------------------------------------------------------------------
// items
// ---------------------------------------------------------------------------------------------------------

function kindList(kind) {
  let a = S.byKind.get(kind);
  if (!a) { a = []; S.byKind.set(kind, a); }
  return a;
}

const _pos = new THREE.Vector3();
const _quat = new THREE.Quaternion();
const _scl = new THREE.Vector3();
const _mtx = new THREE.Matrix4();
const _euler = new THREE.Euler();

function addCover(item) {
  if (!S.cover || item.hidden) return;
  const sp = S.species.get(item.kind);
  if (!sp || sp.type !== 'tree') return;
  const R = (sp.variants[item.vi].crownR || 3) * item.scale;
  const g = S.world.grid, cell = g.cell, res = g.res, half = S.world.half;
  const i0 = Math.max(0, Math.floor((item.x - R + half) / cell)), i1 = Math.min(res - 1, Math.ceil((item.x + R + half) / cell));
  const j0 = Math.max(0, Math.floor((item.z - R + half) / cell)), j1 = Math.min(res - 1, Math.ceil((item.z + R + half) / cell));
  for (let j = j0; j <= j1; j++) for (let i = i0; i <= i1; i++) {
    const cx = (i + 0.5) * cell - half, cz = (j + 0.5) * cell - half;
    const d = Math.hypot(cx - item.x, cz - item.z);
    if (d > R) continue;
    const w = 1 - (d / R) * (d / R) * 0.55;
    const idx = j * res + i;
    S.cover[idx] = Math.min(1, S.cover[idx] + w * 0.8);
  }
}

function rebuildCover() {
  if (!S.cover) return;
  S.cover.fill(0);
  for (const it of S.items.values()) addCover(it);
}

/** The ground as it is drawn: on cliff rims it lies below world.getHeight() (terrain/mesh.js). */
function surfaceAt(x, z) { return S.terrain?.getSurfaceHeight ? S.terrain.getSurfaceHeight(x, z) : S.world.getHeight(x, z); }

function placeItem(kind, x, z, opts = {}) {
  const sp = S.species.get(kind);
  if (!sp) return null;
  const rng = opts.rng || S.rng;
  const vi = opts.variant !== undefined ? clamp(opts.variant | 0, 0, sp.variants.length - 1) : rng.int(0, sp.variants.length - 1);
  const y = opts.y !== undefined ? opts.y : surfaceAt(x, z);
  const item = {
    id: opts.id || ('prop_' + (S.nextId++)),
    kind, vi, x, z, y,
    scale: opts.scale ?? (sp.type === 'tree' ? rng.range(0.62, 1.30) : 1),
    rotY: opts.rotY ?? rng.range(0, Math.PI * 2),
    tiltX: 0, tiltZ: 0,
    mirror: rng.bool(0.5),
    // vegetation grid binding (see "vegetation grid" above)
    vc: S.world.vegCell(x, z), slot: KIND_SLOT[kind] ?? -1, u: hashU(x, z), hidden: false,
  };
  item.hidden = itemHidden(item);
  if (kind === 'boulder') {
    item.scale = opts.scale ?? rng.range(0.55, 3.1);
    // scans have a flat, open underside: keep them close to level so it never shows
    const tilt = S.rocks?.length ? 0.16 : 0.5;
    item.tiltX = rng.range(-tilt, tilt); item.tiltZ = rng.range(-tilt, tilt);
    item.y = y - item.scale * rng.range(0.18, 0.42) * (S.rocks?.length ? 0.6 : 1);
  } else if (kind === 'log') {
    item.tiltX = rng.range(-0.12, 0.12); item.tiltZ = rng.range(-0.10, 0.10);
    item.scale = opts.scale ?? rng.range(0.8, 1.2);
  } else if (kind === 'shrub' || kind === 'termite') {
    item.scale = opts.scale ?? rng.range(0.75, 1.35);
    item.y = y - 0.05;
  } else {
    // trees settle a little into the ground so the trunk never floats on a slope
    item.y = y - 0.12;
  }
  S.items.set(item.id, item);
  kindList(kind).push(item);
  addCover(item);
  return item;
}

function removeItem(id) {
  const it = S.items.get(id);
  if (!it) return false;
  S.items.delete(id);
  const a = S.byKind.get(it.kind);
  if (a) { const i = a.indexOf(it); if (i >= 0) a.splice(i, 1); }
  return true;
}

// ---------------------------------------------------------------------------------------------------------
// packing
// ---------------------------------------------------------------------------------------------------------

function ensureGroups() {
  for (const sp of S.species.values()) {
    const items = kindList(sp.kind);
    const perVariant = new Array(sp.variants.length).fill(0);
    for (const it of items) perVariant[it.vi]++;
    for (let v = 0; v < sp.variants.length; v++) {
      const variant = sp.variants[v];
      const need = Math.max(8, Math.ceil(perVariant[v] * 1.3));
      for (let lod = 0; lod < variant.lodParts.length; lod++) {
        const g = variant.groups[lod];
        if (g && g.cap >= perVariant[v]) continue;
        g?.dispose();
        variant.groups[lod] = new InstGroup(variant.lodParts[lod], need, {
          castShadow: lod === 0,
          receiveShadow: true,
          name: `props-${sp.kind}-v${v}-lod${lod}`,
        }).addTo(S.group);
      }
    }
    for (let v = 0; v < sp.variants.length; v++) {
      const variant = sp.variants[v];
      if (!variant.imposter) continue;
      const need = Math.max(8, Math.ceil(perVariant[v] * 1.3));
      if (variant.imposterGroup && variant.imposterGroup.cap >= perVariant[v]) continue;
      variant.imposterGroup?.dispose();
      // far trees cast shadows through the billboarded depth twin (imposter.js) — without one they
      // floated on the plain with no ground shadow at overview range
      const depthMat = variant.imposter.mat.userData.depthMaterial || null;
      variant.imposterGroup = new InstGroup([{ geo: variant.imposter.geo, mat: variant.imposter.mat }], need, {
        castShadow: !!depthMat, receiveShadow: true, name: `props-${sp.kind}-v${v}-imposter`, yaw: true,
      }).addTo(S.group);
      if (depthMat) for (const m of variant.imposterGroup.meshes) m.customDepthMaterial = depthMat;
    }
  }
}

function pack(cx, cz) {
  const t0 = performance.now();
  let groups = 0;
  for (const sp of S.species.values()) {
    for (const v of sp.variants) { for (const g of v.groups) g?.reset(); v.imposterGroup?.reset(); }
    const items = kindList(sp.kind);
    const cull = PROP_CULL[sp.kind] ?? Infinity;
    for (let i = 0; i < items.length; i++) {
      const it = items[i];
      if (it.hidden) continue;
      const dx = it.x - cx, dz = it.z - cz;
      const d = Math.sqrt(dx * dx + dz * dz);
      const variant = sp.variants[it.vi];
      let group = null;
      if (sp.type === 'tree') {
        if (d < TREE_LOD[0]) group = variant.groups[0];
        else if (d < TREE_LOD[1] || !variant.imposterGroup) group = variant.groups[1];
        else group = variant.imposterGroup;
      } else {
        if (d > cull) continue;
        group = (d < 90 || variant.lodParts.length === 1) ? variant.groups[0] : variant.groups[1];
      }
      if (!group) continue;
      let yaw = 0;
      if (group === variant.imposterGroup) {
        const s = it.scale;
        _pos.set(it.x, it.y, it.z);
        _quat.identity();
        // V1 §3: the tree's own rotY reaches the billboard through the aYaw attribute — the ring
        // shader picks the baked view for it (mirroring is handled by the view selection now, so the
        // width scale stays positive)
        _scl.set(variant.imposter.width * s, variant.imposter.height * s, 1);
        _mtx.compose(_pos, _quat, _scl);
        yaw = it.rotY;
      } else {
        _pos.set(it.x, it.y, it.z);
        _euler.set(it.tiltX, it.rotY, it.tiltZ, 'YXZ');
        _quat.setFromEuler(_euler);
        _scl.set(it.scale, it.scale, it.scale);
        _mtx.compose(_pos, _quat, _scl);
      }
      // ONE write per instance (groups without aYaw ignore the yaw argument). 2026-10-12: the ring
      // commit left a second write inside the imposter branch, so every far tree took two slots —
      // drawn twice (its yawed ring view overlaid with the yaw-0 one), the groups pinned at
      // capacity, and every tree past 65 % of a variant's list silently dropped by write()'s cap
      // check (game overview: 210 of 771 far trees missing). The instance audit that catches this
      // is in props/README.md ("azimuth ring").
      group.write(_mtx, yaw);
    }
    for (const v of sp.variants) {
      for (const g of v.groups) { if (g) { g.finish(); if (g.count) groups += g.meshes.length; } }
      if (v.imposterGroup) { v.imposterGroup.finish(); if (v.imposterGroup.count) groups += 1; }
    }
  }
  S.stats.drawGroups = groups;
  S._packMs = performance.now() - t0;
}

// ---------------------------------------------------------------------------------------------------------
// scatter rules
// ---------------------------------------------------------------------------------------------------------

function blocked(x, z) {
  const occ = S.world.grid.occupancy[cellIndexAt(x, z)];
  return occ === OCC.BUILDING || occ === OCC.ROAD;
}

function siteInfo(x, z, out) {
  const w = S.world;
  out.h = w.getHeight(x, z);
  out.wl = waterLevelAt(x, z);
  out.above = out.h - out.wl;
  out.biome = biomeAtFast(x + (macroAt(x, z, 1) - 0.5) * 11.0, z + (macroAt(z * 0.97 + 131, x * 1.03 - 77, 1) - 0.5) * 11.0);
  out.slope = w.getSlope(x, z);
  out.moist = moistureAt(x, z);
  out.macro = macroAt(x, z, 0);
  out.macro2 = macroAt(x, z, 1);
  return out;
}

const _si = { h: 0, wl: 0, above: 0, biome: 0, slope: 0, moist: 0, macro: 0, macro2: 0 };

const RULES = {
  acacia: {
    spacing: 20, minDist: 6.5,
    weight(s) {
      if (s.above < 1.2 || s.slope > 0.34) return 0;
      if (s.biome === BIOME.ROCK || s.biome === BIOME.SAND || s.biome === BIOME.RIVERBED || s.biome === BIOME.ROAD_DUST) return 0;
      // Two noise bands: a broad one carves open plain from woodland, a finer one clumps the trees
      // inside a grove. Without this the park reads as an orchard.
      const grove = smoothstep(0.46, 0.74, s.macro);
      const clump = 0.25 + 0.95 * smoothstep(0.35, 0.80, s.macro2);
      const wet = 1 - smoothstep(0.55, 0.85, s.moist);
      const dry = smoothstep(-0.05, 0.16, s.moist);
      return 0.92 * (0.06 + 0.94 * grove) * clump * wet * dry * (1 - smoothstep(0.16, 0.34, s.slope) * 0.7);
    },
  },
  fever: {
    spacing: 12, minDist: 5.5,
    weight(s) {
      if (s.above < 0.6 || s.above > 9 || s.slope > 0.40) return 0;
      if (s.biome === BIOME.ROAD_DUST) return 0;
      // riverine gallery: only where the ground is genuinely damp
      const m = smoothstep(0.50, 0.80, s.moist);
      return 0.85 * m * (0.55 + 0.45 * s.macro2);
    },
  },
  baobab: {
    spacing: 105, minDist: 60,
    weight(s) {
      if (s.above < 2.5 || s.slope > 0.26) return 0;
      if (s.biome === BIOME.WETLAND || s.biome === BIOME.RIVERBED || s.biome === BIOME.ROAD_DUST) return 0;
      return 0.55 * (1 - smoothstep(0.32, 0.62, s.moist));
    },
  },
  dead: {
    spacing: 78, minDist: 40,
    weight(s) {
      if (s.above < 0.8 || s.slope > 0.42) return 0;
      if (s.biome === BIOME.ROAD_DUST) return 0;
      return 0.45;
    },
  },
  shrub: {
    spacing: 9.5, minDist: 3.0,
    weight(s) {
      if (s.above < 0.35 || s.slope > 0.55) return 0;
      if (s.biome === BIOME.ROAD_DUST || s.biome === BIOME.RIVERBED) return 0;
      const rocky = s.biome === BIOME.ROCK ? 1.25 : 1;   // scrub clings to kopje skirts
      return 0.34 * rocky * (0.35 + 0.95 * s.macro2) * (0.5 + 0.7 * smoothstep(0.05, 0.6, s.moist));
    },
  },
  boulder: {
    spacing: 5.5, minDist: 1.6,
    weight(s) {
      const rock = s.biome === BIOME.ROCK ? 1 : 0;
      const steep = smoothstep(0.16, 0.42, s.slope);
      if (!rock && steep < 0.25) return 0;
      // slope is in RADIANS: loose rock cannot rest past its angle of repose (~35°), so boulders fade
      // out from 36° to 49° — before this cap the weight kept rising up vertical cliff faces and stuck
      // "popcorn" boulders all over the escarpment and kopje walls (verified props-kopje, 2026-09-24).
      const repose = 1 - smoothstep(0.62, 0.85, s.slope);
      return 0.55 * Math.max(rock * 0.9, steep) * repose * (0.35 + 0.9 * s.macro2);
    },
  },
  termite: {
    spacing: 46, minDist: 22,
    weight(s) {
      if (s.above < 1.5 || s.slope > 0.20) return 0;
      if (s.biome !== BIOME.DRY_GRASS && s.biome !== BIOME.GRASS && s.biome !== BIOME.DIRT) return 0;
      return 0.62 * (0.4 + 0.8 * s.macro);
    },
  },
  log: {
    spacing: 70, minDist: 30,
    weight(s) {
      if (s.above < 1.0 || s.slope > 0.30) return 0;
      if (s.biome === BIOME.ROAD_DUST || s.biome === BIOME.RIVERBED) return 0;
      return 0.5 * smoothstep(0.30, 0.65, s.macro);
    },
  },
};

/** Cheap spatial hash used to enforce a minimum spacing between props. */
class SpacingGrid {
  constructor(cell, half) { this.cell = cell; this.half = half; this.map = new Map(); }
  key(x, z) { return (Math.floor((x + this.half) / this.cell)) + ',' + (Math.floor((z + this.half) / this.cell)); }
  ok(x, z, minDist) {
    const c = this.cell, half = this.half;
    const ix = Math.floor((x + half) / c), iz = Math.floor((z + half) / c);
    const r = Math.ceil(minDist / c);
    const d2 = minDist * minDist;
    for (let j = iz - r; j <= iz + r; j++) for (let i = ix - r; i <= ix + r; i++) {
      const list = this.map.get(i + ',' + j);
      if (!list) continue;
      for (let k = 0; k < list.length; k += 2) {
        const dx = list[k] - x, dz = list[k + 1] - z;
        if (dx * dx + dz * dz < d2) return false;
      }
    }
    return true;
  }
  add(x, z) {
    const k = this.key(x, z);
    let l = this.map.get(k);
    if (!l) { l = []; this.map.set(k, l); }
    l.push(x, z);
  }
}

function scatter({ region, seed, rules = {}, kinds = ALL_KINDS, clear: doClear = true } = {}) {
  const w = S.world;
  const r = region || { x0: -w.half, z0: -w.half, x1: w.half, z1: w.half };
  if (doClear) clearRegion(r);
  const rng = seed !== undefined ? S.ctx.rng.fork('scatter:' + seed) : S.ctx.rng.fork('scatter');
  const t0 = performance.now();

  // seed the spacing grid with everything that already exists so re-scatters do not overlap
  const grid = new SpacingGrid(8, w.half);
  for (const it of S.items.values()) grid.add(it.x, it.z);

  for (const kind of kinds) {
    const base = RULES[kind];
    if (!base || !S.species.has(kind)) continue;
    const R = { ...base, ...(rules[kind] || {}) };
    const density = R.density ?? 1;
    const step = R.spacing / Math.sqrt(Math.max(0.05, density));
    const krng = rng.fork(kind);
    const nx = Math.max(1, Math.ceil((r.x1 - r.x0) / step));
    const nz = Math.max(1, Math.ceil((r.z1 - r.z0) / step));
    for (let j = 0; j < nz; j++) {
      for (let i = 0; i < nx; i++) {
        const x = r.x0 + (i + 0.12 + 0.76 * krng.float()) * step;
        const z = r.z0 + (j + 0.12 + 0.76 * krng.float()) * step;
        if (x < -w.half || x > w.half || z < -w.half || z > w.half) continue;
        if (blocked(x, z)) continue;
        siteInfo(x, z, _si);
        const p = R.weight(_si);
        if (p <= 0 || krng.float() > p) continue;
        if (!grid.ok(x, z, R.minDist)) continue;
        grid.add(x, z);
        placeItem(kind, x, z, { rng: krng });
      }
    }
  }
  ensureGroups();
  S.dirty = true;
  S.scattered = true;
  const n = S.items.size;
  S.stats.trees = 0; S.stats.props = 0;
  for (const it of S.items.values()) (TREE_KINDS.includes(it.kind) ? S.stats.trees++ : S.stats.props++);
  S.ctx.log.info(`[props] scatter: ${n} props (${S.stats.trees} trees) in ${(performance.now() - t0).toFixed(0)} ms`);
  S.ctx.events.emit('props:changed', { x0: r.x0, z0: r.z0, x1: r.x1, z1: r.z1 });
  return n;
}

function clearRegion(region) {
  const w = S.world;
  const r = region || { x0: -w.half, z0: -w.half, x1: w.half, z1: w.half };
  const doomed = [];
  for (const it of S.items.values()) {
    if (it.x < r.x0 || it.x > r.x1 || it.z < r.z0 || it.z > r.z1) continue;
    doomed.push(it.id);
  }
  for (const id of doomed) removeItem(id);
  if (doomed.length) { rebuildCover(); S.dirty = true; }
  return doomed.length;
}

// ---------------------------------------------------------------------------------------------------------
// events
// ---------------------------------------------------------------------------------------------------------

function onTerrainModified(p) {
  if (!S.scattered) return;
  const pad = 8;
  const r = { x0: p.x0 - pad, z0: p.z0 - pad, x1: p.x1 + pad, z1: p.z1 + pad };
  // re-seat everything in the rect on the new height, drop what is now under water or too steep
  const doomed = [];
  for (const it of S.items.values()) {
    if (it.x < r.x0 || it.x > r.x1 || it.z < r.z0 || it.z > r.z1) continue;
    const h = S.world.getHeight(it.x, it.z);
    if (h < waterLevelAt(it.x, it.z) + 0.2) { doomed.push(it.id); continue; }
    it.y = surfaceAt(it.x, it.z) - (it.kind === 'boulder' ? it.scale * 0.28 : it.kind === 'shrub' || it.kind === 'termite' ? 0.05 : 0.12);
  }
  for (const id of doomed) removeItem(id);
  S.grass?.invalidate(r.x0, r.z0, r.x1, r.z1);
  S.dirty = true;
  if (doomed.length) rebuildCover();
}

function clearFootprint(x0, z0, x1, z1) {
  clearRegion({ x0, z0, x1, z1 });
  S.grass?.invalidate(x0, z0, x1, z1);
  S.ctx.events.emit('props:changed', { x0, z0, x1, z1 });
}

function onRoadAdded(p) {
  const edge = S.world.roads.edges.get(p?.edgeId);
  if (!edge) return;
  const pts = edge.points || [];
  const w = (edge.width || 5) * 0.5 + 1.5;
  let x0 = Infinity, z0 = Infinity, x1 = -Infinity, z1 = -Infinity;
  for (let i = 0; i < pts.length; i += 2) {
    x0 = Math.min(x0, pts[i] - w); x1 = Math.max(x1, pts[i] + w);
    z0 = Math.min(z0, pts[i + 1] - w); z1 = Math.max(z1, pts[i + 1] + w);
  }
  if (!Number.isFinite(x0)) return;
  // remove only props actually on the carriageway
  const doomed = [];
  for (const it of S.items.values()) {
    if (it.x < x0 || it.x > x1 || it.z < z0 || it.z > z1) continue;
    let near = false;
    for (let i = 0; i < pts.length - 2 && !near; i += 2) {
      const ax = pts[i], az = pts[i + 1], bx = pts[i + 2], bz = pts[i + 3];
      const dx = bx - ax, dz = bz - az, l2 = dx * dx + dz * dz;
      let t = l2 > 0 ? ((it.x - ax) * dx + (it.z - az) * dz) / l2 : 0;
      t = clamp(t, 0, 1);
      const ex = ax + dx * t - it.x, ez = az + dz * t - it.z;
      if (ex * ex + ez * ez < w * w) near = true;
    }
    if (near) doomed.push(it.id);
  }
  for (const id of doomed) removeItem(id);
  if (doomed.length) rebuildCover();
  S.grass?.invalidate(x0, z0, x1, z1);
  S.dirty = true;
}

function onBuildingPlaced(p) {
  const b = S.world.buildings.get(p?.id);
  if (!b) return;
  const r = Math.max(b.w || 8, b.d || 8) * 0.75 + 2;
  clearFootprint(b.x - r, b.z - r, b.x + r, b.z + r);
}

// ---------------------------------------------------------------------------------------------------------
// public API
// ---------------------------------------------------------------------------------------------------------

const api = {
  /** Populate a region using the seeded rules. region {x0,z0,x1,z1} defaults to the world. */
  scatter(opts) { return scatter(opts || {}); },

  /** Place one prop. opts: { variant, scale, rotY, y, id }. Returns its id (or null for an unknown kind). */
  place(kind, x, z, opts = {}) {
    const it = placeItem(kind, x, z, opts);
    if (it) { ensureGroups(); S.dirty = true; S.ctx.events.emit('props:changed', { x0: x - 8, z0: z - 8, x1: x + 8, z1: z + 8 }); }
    return it ? it.id : null;
  },

  /** Remove one prop by id. */
  remove(id) {
    const ok = removeItem(id);
    if (ok) { rebuildCover(); S.dirty = true; }
    return ok;
  },

  /** Remove every prop inside region {x0,z0,x1,z1} (whole world when omitted). Returns the count removed. */
  clear(region) {
    const n = clearRegion(region);
    if (n) S.ctx.events.emit('props:changed', region || { x0: -S.world.half, z0: -S.world.half, x1: S.world.half, z1: S.world.half });
    return n;
  },

  /** Tree/shade cover 0..1 at (x, z) — habitat scoring reads this. */
  coverAt(x, z) {
    if (!S.cover) return 0;
    return S.cover[cellIndexAt(x, z)];
  },

  /** Grazeable grass density 0..1 at (x, z), including the current grazing/regrowth state. */
  grassDensityAt(x, z) { const d = grassSample(x, z); return d > 0 ? d * grassRatioAt(x, z) : 0; },

  /** Grass ratio 0..1 (Σ grass cover / Σ natural grass cover, bilinear) the grass field is drawn at. */
  grassRatioAt(x, z) { return grassRatioAt(x, z); },

  /** Animals eat: reduce grass in a disc. amount 0..1. Regrows in tick(). */
  graze(x, z, r, amount = 0.25) {
    if (!S.graze) return 0;
    const g = S.world.grid, cell = g.cell, res = g.res, half = S.world.half;
    const i0 = Math.max(0, Math.floor((x - r + half) / cell)), i1 = Math.min(res - 1, Math.ceil((x + r + half) / cell));
    const j0 = Math.max(0, Math.floor((z - r + half) / cell)), j1 = Math.min(res - 1, Math.ceil((z + r + half) / cell));
    let eaten = 0;
    for (let j = j0; j <= j1; j++) for (let i = i0; i <= i1; i++) {
      const cx = (i + 0.5) * cell - half, cz = (j + 0.5) * cell - half;
      const d = Math.hypot(cx - x, cz - z);
      if (d > r) continue;
      const idx = j * res + i;
      const before = S.graze[idx];
      const after = Math.max(0.06, before - amount * (1 - (d / r) * 0.7));
      S.graze[idx] = after;
      eaten += before - after;
      S.grazed.add(idx);
    }
    if (eaten > 0) {
      S._grazeRect = S._grazeRect || { x0: Infinity, z0: Infinity, x1: -Infinity, z1: -Infinity };
      const R = S._grazeRect;
      R.x0 = Math.min(R.x0, x - r); R.x1 = Math.max(R.x1, x + r);
      R.z0 = Math.min(R.z0, z - r); R.z1 = Math.max(R.z1, z + r);
    }
    return eaten;
  },

  /** Every prop kind this module can place. */
  kinds() { return ALL_KINDS.slice(); },

  /** Species metadata: nominal height and crown radius per kind (for placement UIs and habitat scoring). */
  kindInfo(kind) {
    const sp = S.species.get(kind);
    if (!sp) return null;
    const h = sp.variants.reduce((a, v) => a + v.height, 0) / sp.variants.length;
    const c = sp.variants.reduce((a, v) => a + (v.crownR || 0), 0) / sp.variants.length;
    return { kind, type: sp.type, variants: sp.variants.length, height: h, crownR: c, hasImposter: !!sp.hasImposter };
  },

  /** Live counts, for critics and the perf HUD. */
  getStats() {
    return {
      items: S.items.size, trees: S.stats.trees, props: S.stats.props,
      grassInstances: S.grass ? S.grass.instanceCount : 0,
      grassCounts: S.grass ? S.grass.counts.slice() : [0, 0, 0],
      grassChunks: S.grass ? S.grass.near.size + S.grass.far.size : 0,
      instancedMeshesDrawn: S.stats.drawGroups,
      packMs: +S._packMs.toFixed(2), grassRebuildMs: +(S.grass?.lastUpdateMs || 0).toFixed(2),
      grassPackMs: +(S.grass?.lastPackMs || 0).toFixed(2),
      grassPendingChunks: S.grass ? S.grass._genQueue.length : 0,
      plantsCells: S.plants ? S.plants.cells.size : 0,
      vegHiddenTrees: S.vegStats.hiddenTrees, vegHiddenShrubs: S.vegStats.hiddenShrubs,
      vegNoBaseline: S.vegStats.noBaseline, vegApplyMs: +S.vegStats.applyMs.toFixed(2), vegApplies: S.vegStats.applies,
      plantsRepackMs: +(S.plants?.lastRepackMs || 0).toFixed(2),
    };
  },

  /** Turn the grass field on/off (perf debugging). */
  setGrassEnabled(v) { S.grass?.setEnabled(v); },

  /** Force a re-pack on the next frame. */
  refresh() { S.dirty = true; S.camX = 1e9; },
};

// ---------------------------------------------------------------------------------------------------------
// module
// ---------------------------------------------------------------------------------------------------------

const _cam = new THREE.Vector3();

export default {
  id: 'props',
  version: 1,
  dependencies: [],
  optional: ['terrain', 'environment'],
  api,

  async init(ctx) {
    S.ctx = ctx;
    S.world = ctx.world;
    S.rng = ctx.rng.fork('place');
    S.group = new THREE.Group();
    S.group.name = 'props';
    ctx.scene.add(S.group);
    try {
      S.terrain = ctx.modules.get('terrain');
      S.env = ctx.modules.get('environment');
      const gres = S.world.grid.res;
      S.cover = new Float32Array(gres * gres);
      S.graze = new Float32Array(gres * gres).fill(1);
      const vr = S.world.vegetation.res;
      S.vegRatio = new Float32Array(NSLOT * vr * vr).fill(1);
      S.vegGrass = new Float32Array(vr * vr).fill(1);
      S.vegSums = new Float32Array(4 * vr * vr);
      S.vegNoBase = new Uint8Array(vr * vr).fill(1);
      buildMacro();
      buildMaterials();
      // scanned granite over the procedural one (awaited: boulders must not pop on frame 1)
      try {
        const rock = await TEX.photoSet(ctx, 'textures/polyhaven-via-habitta/rock-color.jpg', 'textures/polyhaven-via-habitta/rock-surface.jpg', [0.150, 0.128, 0.104]);
        if (rock) {
          Object.assign(S.mats.rock, { map: rock.map, normalMap: rock.normalMap, roughnessMap: rock.roughnessMap, aoMap: null, metalnessMap: null, roughness: 1 });
          S.mats.rock.needsUpdate = true;
        }
      } catch (err) { ctx.log.warn('[props] photo rock unavailable; procedural granite kept', err); }
      const cards = await loadCards(ctx);
      try { await loadPhotoMaterials(ctx, cards); } catch (err) { ctx.log.warn('[props] photo materials incomplete', err); }
      buildSpecies(cards);
      buildImposters();
      S.grass = new GrassField(ctx, S.group, grassSample, cards);
      S.grass.veg = { grid: S.vegGrass, res: vr, cell: S.world.vegetation.cell, half: S.world.half, active: false };
      try {
        const { assets, ownedGeo, ownedMat } = buildPlantAssets(ctx, S.mats, S.species, cards);
        S.plants = new VegetationLayer(ctx, S.group, assets);
        S.plants._ownedGeo = ownedGeo; S.plants._ownedMat = ownedMat;
      } catch (err) { ctx.log.error('[props] vegetation layer init failed', err); }
      S.ready = true;
    } catch (err) {
      ctx.log.error('[props] init failed', err);
      return;
    }

    ctx.events.on('terrain:ready', () => {
      S.terrain = ctx.modules.get('terrain');
      S.grass?.clearCache();
      if (!ctx.isShowcase) { try { scatter({}); } catch (e) { ctx.log.error('[props] scatter failed', e); } }
      S.dirty = true;
    });
    ctx.events.on('terrain:modified', (p) => onTerrainModified(p));
    // Wave P5: salt licks (world.saltLicks is simulation-owned; props only renders)
    try {
      S.saltLicks = new SaltLickRenderer(ctx.world, S.group);
      ctx.events.on('saltlick:changed', () => S.saltLicks?.rebuild());
    } catch (err) { ctx.log.error('[props] salt-lick renderer failed', err); }
    ctx.events.on('road:added', (p) => onRoadAdded(p));
    ctx.events.on('road:changed', (p) => onRoadAdded(p));
    ctx.events.on('building:placed', (p) => onBuildingPlaced(p));
    // props never writes world.vegetation — only reads it, on the initial state and on every
    // simulation-driven change (docs/specs/p1-food-web.md §props.3).
    ctx.events.on('vegetation:changed', (p) => {
      if (!p) return;
      S.plants?.rebuildRect(p.x0, p.z0, p.x1, p.z1);
      markVegetation(p.x0, p.z0, p.x1, p.z1);
    });

    // In the full game the terrain is generated during its own init(), i.e. before ours, so the
    // terrain:ready above has already fired. Scatter now.
    if (!ctx.isShowcase && S.terrain) {
      try { scatter({}); } catch (err) { ctx.log.error('[props] initial scatter failed', err); }
    }
    // pick up whatever world.vegetation already holds (all-zero until the simulation builder's
    // seeding lands; showcase presets stage their own test cover in showcase.js).
    if (S.plants) { try { S.plants.rebuildRect(-S.world.half, -S.world.half, S.world.half, S.world.half); } catch (err) { ctx.log.error('[props] initial vegetation rebuild failed', err); } }
    markVegetation(-S.world.half, -S.world.half, S.world.half, S.world.half);
  },

  save: () => ({
    items: [...S.items.values()].map(({ id, kind, vi, x, z, y, scale, rotY, tiltX, tiltZ, mirror }) => ({ id, kind, vi, x, z, y, scale, rotY, tiltX, tiltZ, mirror })),
    nextId: S.nextId, rng: S.rng.getState(), graze: S.graze, grazed: S.grazed,
  }),
  restore(data) {
    S.items.clear(); S.byKind.clear();
    for (const it of data.items) {
      const sp = S.species.get(it.kind);
      if (!sp) continue;
      const item = { ...it, vi: Math.min(it.vi, sp.variants.length - 1), vc: S.world.vegCell(it.x, it.z), slot: KIND_SLOT[it.kind] ?? -1, u: hashU(it.x, it.z), hidden: false };
      // parks saved before 2026-12-30 have boulders on the old, taller cliff rim: let those down
      const drawn = surfaceAt(it.x, it.z);
      if (it.y > drawn + 0.01) item.y -= Math.max(0, S.world.getHeight(it.x, it.z) - drawn);
      S.items.set(item.id, item); kindList(item.kind).push(item);
    }
    S.stats.trees = 0; S.stats.props = 0;
    for (const it of S.items.values()) (TREE_KINDS.includes(it.kind) ? S.stats.trees++ : S.stats.props++);
    S.nextId = data.nextId; S.rng.setState(data.rng);
    S.graze.set(data.graze); S.grazed.clear(); for (const i of data.grazed) S.grazed.add(i);
    S.scattered = true;
    rebuildCover(); ensureGroups(); S.dirty = true;
    const h = S.world.half, all = { x0: -h, z0: -h, x1: h, z1: h };
    S.grass?.invalidate(all.x0, all.z0, all.x1, all.z1); // hidden trees follow from simulation's vegetation:changed
    S.ctx.events.emit('props:changed', all);
  },

  update(dt, t) {
    // Wave P2: push the simulation's scorch grid into the shared props scorch texture (crown char)
    const veg = S.world?.vegetation;
    if (veg?.scorch && SCORCH_UNIFORMS.uScorchOn.value === 0) { SCORCH_UNIFORMS.uScorchOn.value = 1; SCORCH_UNIFORMS.uScorchHalf.value = S.world.half ?? S.world.size / 2; SCORCH_UNIFORMS.uScorchSize.value = S.world.size; }
    if (veg?.scorch && scorchVersionSeen !== veg.fireVersion) {
      scorchVersionSeen = veg.fireVersion;
      if (!scorchTex || scorchTex.image.width !== veg.res) {
        scorchTex?.dispose();
        scorchTex = new THREE.DataTexture(new Uint8Array(veg.res * veg.res), veg.res, veg.res, THREE.RedFormat, THREE.UnsignedByteType);
        scorchTex.magFilter = THREE.LinearFilter; scorchTex.minFilter = THREE.LinearFilter;
        SCORCH_UNIFORMS.uScorchTex.value = scorchTex;
      }
      const d = scorchTex.image.data;
      for (let i = 0; i < d.length; i++) d[i] = Math.min(255, (veg.scorch[i] * 255) | 0);
      scorchTex.needsUpdate = true;
    }
    if (!S.ready) return;
    S._t += dt;
    const cam = S.ctx.camera;
    const tgt = S.ctx.rig?.target;
    // grass ring centre: between the camera's ground point and what it is looking at, so both a
    // low eye-level view and a tilted overview keep grass in the foreground.
    const gx = tgt ? cam.position.x * 0.45 + tgt.x * 0.55 : cam.position.x;
    const gz = tgt ? cam.position.z * 0.45 + tgt.z * 0.55 : cam.position.z;
    // vegetation grid: throttled to VEG_THROTTLE, except the first apply and the one-shot showcase
    S.vegSince += dt;
    if (S.vegDirty && (S.vegSince >= VEG_THROTTLE || S.vegStats.applies === 0 || S.ctx.isShowcase)) applyVegetation();
    const g0 = performance.now();
    S.grass?.update(gx, gz, 14, S.ctx.isShowcase);
    S._grassMs = performance.now() - g0;

    const dx = cam.position.x - S.camX, dz = cam.position.z - S.camZ;
    if (S.dirty || dx * dx + dz * dz > 64) {
      S.camX = cam.position.x; S.camZ = cam.position.z;
      S.dirty = false;
      pack(S.camX, S.camZ);
    }
    S.plants?.update(dt);
  },

  tick(simDt) {
    if (!S.graze || !S.grazed.size) return;
    // regrowth: ~4 % of the missing density per game-hour, faster where it is wetter
    const rate = 0.045 * simDt;
    const done = [];
    for (const idx of S.grazed) {
      const v = S.graze[idx] + (1 - S.graze[idx]) * rate;
      S.graze[idx] = v > 0.999 ? 1 : v;
      if (S.graze[idx] >= 0.999) done.push(idx);
    }
    for (const i of done) S.grazed.delete(i);
    S._regrowAcc = (S._regrowAcc || 0) + simDt;
    if (S._grazeRect && S._regrowAcc > 2) {
      S._regrowAcc = 0;
      const R = S._grazeRect;
      S.grass?.invalidate(R.x0, R.z0, R.x1, R.z1);
      S._grazeRect = null;
    }
  },

  dispose() {
    S.grass?.dispose(); S.grass = null;
    S.plants?.dispose(); S.plants = null;
    for (const sp of S.species.values()) {
      for (const v of sp.variants) {
        for (const g of v.groups) g?.dispose();
        for (const parts of v.lodParts) for (const p of parts) p.geo?.dispose();
      }
      for (const v of sp.variants) {
        v.imposterGroup?.dispose();
        if (!v.imposter) continue;
        v.imposter.texture?.userData?.renderTarget?.dispose();
        v.imposter.top?.userData?.renderTarget?.dispose();
        v.imposter.sideN?.userData?.renderTarget?.dispose();
        v.imposter.topN?.userData?.renderTarget?.dispose();
        v.imposter.ring?.dispose(); v.imposter.ringN?.dispose();
        v.imposter.geo?.dispose();
        v.imposter.mat.userData.depthMaterial?.dispose();
        S.ctx.materials.untrack(v.imposter.mat); v.imposter.mat.dispose();
      }
    }
    for (const m of Object.values(S.mats)) { if (m?.isMaterial) { S.ctx.materials.untrack(m); m.dispose(); } }
    S.ctx?.textures.dispose('props:bark:acacia'); S.ctx?.textures.dispose('props:bark:fever');
    S.ctx?.textures.dispose('props:bark:baobab'); S.ctx?.textures.dispose('props:bark:dead');
    S.ctx?.textures.dispose('props:granite'); S.ctx?.textures.dispose('props:clay');
    S.species.clear(); S.items.clear(); S.byKind.clear();
    S.mats = {}; S.cover = null; S.graze = null; S.grazed.clear(); S.macro = null;
    S.vegRatio = null; S.vegGrass = null; S.vegSums = null; S.vegNoBase = null; S.vegDirty = false; S.vegStats.applies = 0;
    S.group?.removeFromParent(); S.group = null;
    S.ready = false; S.scattered = false;
  },

  showcase: { presets, stage },
};
