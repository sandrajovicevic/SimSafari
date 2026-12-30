// terrain module — owner of world.terrain (heights, biome, waterLevel). See README.md.
import * as THREE from 'three';
import { BIOME } from '../../core/World.js';
import { presets, stage } from './showcase.js';
import { buildLayerArrays, buildWaterNormal, buildDetailNormals, applyPhotoLayers } from './textures.js';
import { generateSavannah, classifyRange, classifyAll, packControl, packControlRect, sampleMoisture, BIOME_NAMES, normalAt } from './generate.js';
import { buildChunks, buildRim, updateSurface, refreshChunk, refreshChunkRect, chunkAt } from './mesh.js';
import { createTerrainMaterial, createControlTextures, createHeightTexture, updateHeightTexture, updateHeightTextureRect } from './material.js';
import { buildWaterGeometry, createWaterMaterial, updateWaterSky } from './water.js';
import { buildApronGeometry, createApronMaterial } from './apron.js';

const CHUNKS = 4;
// frames without a near-water edit before the (whole-map) water mesh is rebuilt
const WATER_SETTLE_FRAMES = 6;
// frames after a road or building change before the drawn cliff is checked against the new occupancy (roads rebuilds 0.4 s later)
const BUILT_SETTLE_FRAMES = 40;
const _n = [0, 0, 0];

const S = {
  ctx: null, group: null, layers: null, control: null, heightTex: null, waterNormal: null,
  material: null, chunks: [], water: null, waterMat: null, apron: null, apronMat: null,
  gen: null, ctlBytes: null, generated: false, textureSize: 1024,
  waterDirty: false, waterQuiet: 0,
  burnTex: null, burnVersionSeen: -1,
  before: null,
  rim: null, surf: null, builtDirty: false, builtQuiet: 0,   // drawn heights: world heights with the cliff spires cut (mesh.js)
};

function log(...a) { S.ctx?.log?.info?.(...a); }

function isSoftwareGL(renderer) {
  try {
    const gl = renderer.getContext();
    const dbg = gl.getExtension('WEBGL_debug_renderer_info');
    const name = dbg ? gl.getParameter(dbg.UNMASKED_RENDERER_WEBGL) : '';
    return /swiftshader|llvmpipe|software/i.test(String(name));
  } catch { return false; }
}

// ---------- water -----------------------------------------------------------------------------------------
function waterBodies() {
  const world = S.ctx.world, gen = S.gen;
  const res = world.terrain.res, cell = world.terrain.cell, half = world.half;
  const bodies = [];
  for (const p of gen.pans) {
    const r = p.r * 1.3;
    bodies.push({ level: p.level, contains: (ix, iz) => { const x = ix * cell - half, z = iz * cell - half; return (x - p.x) * (x - p.x) + (z - p.z) * (z - p.z) < r * r; } });
  }
  bodies.push({ level: world.terrain.waterLevel, contains: () => true });
  return bodies;
}

function rebuildWater() {
  const world = S.ctx.world;
  const geo = buildWaterGeometry(world, waterBodies());
  if (S.water) { S.water.geometry.dispose(); S.water.geometry = geo; }
  else {
    S.water = new THREE.Mesh(geo, S.waterMat);
    S.water.name = 'terrain-water';
    S.water.receiveShadow = true; S.water.castShadow = false;
    S.water.renderOrder = 10;
    S.water.matrixAutoUpdate = false;
    S.group.add(S.water);
  }
}

/** Low-detail continuation ring beyond the playable 1024 m so the map does not float on a slab cut. */
function rebuildApron() {
  const ctx = S.ctx;
  try {
    if (!S.apronMat) S.apronMat = createApronMaterial(ctx, S.layers, S.control);
    const geo = buildApronGeometry(ctx.world, ctx.noise);
    if (S.apron) { S.apron.geometry.dispose(); S.apron.geometry = geo; }
    else {
      S.apron = new THREE.Mesh(geo, S.apronMat);
      S.apron.name = 'terrain-apron';
      S.apron.receiveShadow = false; S.apron.castShadow = false;
      S.apron.matrixAutoUpdate = false;
      S.apron.renderOrder = -1;
      S.group.add(S.apron);
    }
  } catch (err) { ctx.log.warn('[terrain] apron build failed: ' + (err?.message || err)); }
}

/**
 * Upload only rows iz0..iz1 (columns ix0..ix1) of a res² DataTexture on its next use, through three's
 * texture update ranges (one texSubImage2D per row) instead of re-sending the whole texture. three's
 * range path counts in RGBA components (stride 4) for every format, so start/count are pixel × 4 for the
 * single-channel height texture as well. A texture not yet on the GPU gets a full upload instead.
 */
function markRows(tex, ix0, iz0, ix1, iz1) {
  const res = S.ctx.world.terrain.res;
  const onGpu = !!S.ctx.renderer?.properties?.get(tex)?.__webglTexture;
  if (!onGpu) { tex.clearUpdateRanges(); tex.needsUpdate = true; return; }
  const w = (ix1 - ix0 + 1) * 4;
  for (let iz = iz0; iz <= iz1; iz++) tex.addUpdateRange((iz * res + ix0) * 4, w);
  tex.needsUpdate = true;
}

/** Repack the control textures: the whole map, or only sample rect {ix0,iz0,ix1,iz1} after an edit. */
function uploadControl(rect) {
  const world = S.ctx.world;
  const C = S.control;
  if (rect) {
    // packControlRect pads by one sample (blur kernel); upload the same padded columns, and only the rows
    // whose bytes changed: most brush frames change no biome at all, and a control texture upload also
    // rebuilds its mip chain
    const { ctl, aux } = packControlRect(world, S.gen, S.ctlBytes.ctl0, S.ctlBytes.ctl1, S.ctlBytes.aux, rect.ix0, rect.iz0, rect.ix1, rect.iz1);
    const ix0 = Math.max(0, rect.ix0 - 1), ix1 = Math.min(world.terrain.res - 1, rect.ix1 + 1);
    if (ctl.iz1 >= ctl.iz0) { markRows(C.tCtl0, ix0, ctl.iz0, ix1, ctl.iz1); markRows(C.tCtl1, ix0, ctl.iz0, ix1, ctl.iz1); }
    if (aux.iz1 >= aux.iz0) markRows(C.tAux, ix0, aux.iz0, ix1, aux.iz1);
    return;
  }
  packControl(world, S.gen, S.ctx.noise, S.ctlBytes.ctl0, S.ctlBytes.ctl1, S.ctlBytes.aux);
  for (const t of [C.tCtl0, C.tCtl1, C.tAux]) { t.clearUpdateRanges(); t.needsUpdate = true; }
}

// ---------- generation ------------------------------------------------------------------------------------
function generate({ preset = 'savannah', seed } = {}) {
  const ctx = S.ctx, world = ctx.world;
  const rng = seed !== undefined ? ctx.rng.fork('gen:' + seed) : ctx.rng.fork('gen');
  const t0 = performance.now();
  S.gen = generateSavannah(world, ctx.noise, rng, { preset });
  if (!S.ctlBytes) {
    const n = world.terrain.res * world.terrain.res * 4;
    S.ctlBytes = { ctl0: new Uint8Array(n), ctl1: new Uint8Array(n), aux: new Uint8Array(n) };
    S.control = createControlTextures(world, S.ctlBytes.ctl0, S.ctlBytes.ctl1, S.ctlBytes.aux);
  }
  uploadControl();
  if (!S.heightTex) S.heightTex = createHeightTexture(world); else updateHeightTexture(world, S.heightTex);
  if (!S.material) S.material = createTerrainMaterial(ctx, S.layers, S.control, S.detail);
  S.rim = buildRim(S.gen.cliffMask, world.terrain.res);
  if (!S.surf) S.surf = new Float32Array(world.terrain.heights.length);
  updateSurface(world, S.rim, S.surf, 0, 0, world.terrain.res - 1, world.terrain.res - 1);
  if (!S.chunks.length) {
    S.chunks = buildChunks(world, S.surf, S.material, { chunksPerSide: CHUNKS });
    for (const c of S.chunks) S.group.add(c.mesh);
  } else for (const c of S.chunks) refreshChunk(world, S.surf, c);
  if (!S.waterMat) S.waterMat = createWaterMaterial(ctx, S.heightTex, S.waterNormal);
  rebuildWater();
  rebuildApron();
  S.generated = true;
  log(`[terrain] generated in ${(performance.now() - t0).toFixed(0)} ms: h ${world.terrain.minHeight.toFixed(1)}..${world.terrain.maxHeight.toFixed(1)} m, water ${world.terrain.waterLevel}`);
  ctx.events.emit('terrain:ready', {});
  return { kopjes: S.gen.kopjes, pans: S.gen.pans, river: S.gen.river, escarpment: S.gen.escarp };
}

// ---------- edits ------------------------------------------------------------------------------------------
function sampleRect(x, z, r) {
  const world = S.ctx.world, T = world.terrain, cell = T.cell, half = world.half, res = T.res;
  const ix0 = Math.max(0, Math.floor((x - r + half) / cell)), ix1 = Math.min(res - 1, Math.ceil((x + r + half) / cell));
  const iz0 = Math.max(0, Math.floor((z - r + half) / cell)), iz1 = Math.min(res - 1, Math.ceil((z + r + half) / cell));
  return { ix0, ix1, iz0, iz1 };
}

function forRadius(x, z, r, fn) {
  const world = S.ctx.world, T = world.terrain, cell = T.cell, half = world.half, res = T.res;
  const { ix0, ix1, iz0, iz1 } = sampleRect(x, z, r);
  for (let iz = iz0; iz <= iz1; iz++) for (let ix = ix0; ix <= ix1; ix++) {
    const sx = ix * cell - half, sz = iz * cell - half;
    const d = Math.hypot(sx - x, sz - z);
    if (d > r) continue;
    const t = d / r, f = (1 - t * t) * (1 - t * t);
    fn(iz * res + ix, ix, iz, f);
  }
  return { ix0, ix1, iz0, iz1 };
}

/**
 * world.updateHeightStats() without its scan of all 263 000 samples on every brush frame: the extremes only
 * need a new search when the sample that held one was edited away from it. `ix0..iz1` must cover every height
 * written since the last call; a height version we did not set ourselves means someone else rescanned.
 */
const STAT = { version: -1, lo: 0, hi: 0, min: 0, max: 0 };
function updateStats(ix0, iz0, ix1, iz1) {
  const T = S.ctx.world.terrain, H = T.heights, res = T.res;
  let lo = STAT.lo, hi = STAT.hi;
  if (STAT.version === T.version && T.minHeight === STAT.min && T.maxHeight === STAT.max) {
    for (let iz = iz0; iz <= iz1; iz++) for (let i = iz * res + ix0, e = iz * res + ix1; i <= e; i++) { const h = H[i]; if (h < H[lo]) lo = i; if (h > H[hi]) hi = i; }
    if (H[lo] <= T.minHeight && H[hi] >= T.maxHeight) { commitStats(lo, hi); return; }
  }
  lo = hi = 0;
  for (let i = 1; i < H.length; i++) { const h = H[i]; if (h < H[lo]) lo = i; if (h > H[hi]) hi = i; }
  commitStats(lo, hi);
}
function commitStats(lo, hi) {
  const T = S.ctx.world.terrain;
  STAT.lo = lo; STAT.hi = hi; STAT.min = T.minHeight = T.heights[lo]; STAT.max = T.maxHeight = T.heights[hi];
  STAT.version = ++T.version;
}

/** Redraw the ground of a sample rect. On the cliff an edit also moves the smoothed samples around it. */
function refreshMesh(ix0, iz0, ix1, iz1) {
  const world = S.ctx.world, last = world.terrain.res - 1;
  const d = updateSurface(world, S.rim, S.surf, Math.max(0, ix0 - 3), Math.max(0, iz0 - 3), Math.min(last, ix1 + 3), Math.min(last, iz1 + 3));
  if (d.ix1 < d.ix0) return;
  // one more than the change: refreshChunkRect grows by 1 for the normals, and a chunk border belongs to both chunks
  for (const c of S.chunks) if (!(c.ix1 < d.ix0 - 1 || c.ix0 > d.ix1 + 1 || c.iz1 < d.iz0 - 1 || c.iz0 > d.iz1 + 1)) refreshChunkRect(world, S.surf, c, d.ix0, d.iz0, d.ix1, d.iz1);
}

function afterEdit(rect, { heights = true } = {}) {
  const world = S.ctx.world, T = world.terrain, cell = T.cell, half = world.half;
  const pad = 2;
  const ix0 = rect.ix0 - pad, ix1 = rect.ix1 + pad, iz0 = rect.iz0 - pad, iz1 = rect.iz1 + pad;
  if (heights) {
    // rect-limited: re-encode + upload only the edited rows of the height texture and the chunks' vertex
    // buffers (was: the whole 513² texture and every overlapping chunk's full buffers, every edit)
    const res = T.res, cx0 = Math.max(0, ix0), cz0 = Math.max(0, iz0), cx1 = Math.min(res - 1, ix1), cz1 = Math.min(res - 1, iz1);
    updateStats(cx0, cz0, cx1, cz1);
    updateHeightTextureRect(world, S.heightTex, cx0, cz0, cx1, cz1);
    markRows(S.heightTex, cx0, cz0, cx1, cz1);
    refreshMesh(ix0, iz0, ix1, iz1);
    // wetness / slope may have changed → reclassify (painted samples are preserved)
    classifyRange(world, S.gen, ix0, iz0, ix1, iz1);
    // rebuild water if the edited region is anywhere near a water level
    let near = false;
    for (let iz = Math.max(0, iz0); iz <= Math.min(T.res - 1, iz1) && !near; iz++) for (let ix = Math.max(0, ix0); ix <= Math.min(T.res - 1, ix1); ix++) {
      const i = iz * T.res + ix; if (T.heights[i] < S.gen.localLevel[i] + 1.5) { near = true; break; }
    }
    // the water mesh is a whole-map rebuild (~20 ms): during a drag, coalesce to once the brush pauses
    if (near) { S.waterDirty = true; S.waterQuiet = 0; }
  }
  uploadControl({ ix0, iz0, ix1, iz1 });
  const x0 = Math.max(0, ix0) * cell - half, z0 = Math.max(0, iz0) * cell - half, x1 = Math.min(T.res - 1, ix1) * cell - half, z1 = Math.min(T.res - 1, iz1) * cell - half;
  S.ctx.events.emit('terrain:modified', { x0, z0, x1, z1 });
}

const api = {
  /** Fill world.terrain from the seeded savannah generator; returns feature positions. */
  generate,
  /** World extents + height range. */
  getBounds() { const w = S.ctx.world; return { x0: -w.half, z0: -w.half, x1: w.half, z1: w.half, minHeight: w.terrain.minHeight, maxHeight: w.terrain.maxHeight, waterLevel: w.terrain.waterLevel }; },
  /** Chunk record { cx, cz, x0, z0, x1, z1, minH, maxH, mesh } covering (x,z). */
  getChunkAt(x, z) { return S.chunks.length ? chunkAt(S.chunks, CHUNKS, S.ctx.world, x, z) : null; },
  /** 0..1 moisture (river proximity, low ground, pans). */
  sampleMoisture(x, z) { return S.gen ? sampleMoisture(S.ctx.world, S.gen, x, z) : 0; },
  getBiomeName(id) { return BIOME_NAMES[id] ?? 'unknown'; },
  /** Feature layout: river polyline (+ pointOnRiver(t)), kopjes, pans (with own water levels), escarpment. */
  getFeatures() { return S.gen ? { river: S.gen.river, pointOnRiver: S.gen.pointOnRiver, kopjes: S.gen.kopjes, pans: S.gen.pans, escarpment: S.gen.escarp } : null; },
  /** Water level of the body covering (x,z): pans have their own; else world.terrain.waterLevel. */
  getWaterLevelAt(x, z) {
    if (!S.gen) return S.ctx.world.terrain.waterLevel;
    for (const p of S.gen.pans) if (Math.hypot(x - p.x, z - p.z) < p.r * 1.3) return p.level;
    return S.ctx.world.terrain.waterLevel;
  },
  /** True when the ground at (x,z) is under the local water body (includes pans, unlike world.isWater). */
  isWaterAt(x, z) { return S.ctx.world.getHeight(x, z) < api.getWaterLevelAt(x, z); },
  /** Half-float R16F DataTexture of world.terrain.heights (513²), updated on every edit. */
  getHeightTexture() { return S.heightTex; },
  getMaterial() { return S.material; },
  /** Height of the drawn ground at (x,z): world.getHeight() except on cliff rims, where spires are cut (mesh.js). */
  getSurfaceHeight(x, z) {
    const w = S.ctx.world, T = w.terrain, res = T.res, V = S.surf;
    if (!V) return w.getHeight(x, z);
    const fx = Math.min(res - 1.001, Math.max(0, (x + w.half) / T.cell)), fz = Math.min(res - 1.001, Math.max(0, (z + w.half) / T.cell));
    const ix = Math.floor(fx), iz = Math.floor(fz), u = fx - ix, v = fz - iz, i = iz * res + ix;
    return (V[i] * (1 - u) + V[i + 1] * u) * (1 - v) + (V[i + res] * (1 - u) + V[i + res + 1] * u) * v;
  },

  raise(x, z, r, amount) {
    const H = S.ctx.world.terrain.heights;
    const rect = forRadius(x, z, r, (i, ix, iz, f) => { H[i] += amount * f; });
    afterEdit(rect);
  },
  lower(x, z, r, amount) { api.raise(x, z, r, -amount); },
  /**
   * Refresh everything derived from world.terrain.heights/biome inside world rect [x0,x1]×[z0,z1] after a
   * caller wrote those arrays directly (roads' conform, tools' undo): height texture rows, chunk vertices,
   * classification, control textures, water, and a `terrain:modified` event. Edits are rect-limited since
   * 2026-09-26, so a direct write outside an edit's own rect is only picked up through this.
   */
  refreshRegion(x0, z0, x1, z1) {
    const world = S.ctx.world, T = world.terrain, cell = T.cell, half = world.half, res = T.res;
    const ix0 = Math.max(0, Math.floor((Math.min(x0, x1) + half) / cell)), ix1 = Math.min(res - 1, Math.ceil((Math.max(x0, x1) + half) / cell));
    const iz0 = Math.max(0, Math.floor((Math.min(z0, z1) + half) / cell)), iz1 = Math.min(res - 1, Math.ceil((Math.max(z0, z1) + half) / cell));
    afterEdit({ ix0, ix1, iz0, iz1 });
  },
  flatten(x, z, r, targetH) {
    const H = S.ctx.world.terrain.heights;
    const h = targetH ?? S.ctx.world.getHeight(x, z);
    const rect = forRadius(x, z, r, (i, ix, iz, f) => { H[i] += (h - H[i]) * Math.min(1, f * 1.5); });
    afterEdit(rect);
  },
  smooth(x, z, r, strength = 1) {
    const T = S.ctx.world.terrain, H = T.heights, res = T.res;
    // the kernel must read the ground as it was before this pass: copy the brush area, not the whole map
    const src = (S.before ||= new Float32Array(H.length)), a = sampleRect(x, z, r);
    for (let iz = Math.max(0, a.iz0 - 1); iz <= Math.min(res - 1, a.iz1 + 1); iz++) {
      for (let i = iz * res + Math.max(0, a.ix0 - 1), e = iz * res + Math.min(res - 1, a.ix1 + 1); i <= e; i++) src[i] = H[i];
    }
    const rect = forRadius(x, z, r, (i, ix, iz, f) => {
      const xl = ix > 0 ? ix - 1 : ix, xr = ix < res - 1 ? ix + 1 : ix, zd = iz > 0 ? iz - 1 : iz, zu = iz < res - 1 ? iz + 1 : iz;
      const avg = (src[i] * 4 + src[iz * res + xl] + src[iz * res + xr] + src[zd * res + ix] + src[zu * res + ix]
        + (src[zd * res + xl] + src[zd * res + xr] + src[zu * res + xl] + src[zu * res + xr]) * 0.5) / 10;
      H[i] += (avg - src[i]) * Math.min(1, f * strength * 1.5);
    });
    afterEdit(rect);
  },
  paintBiome(x, z, r, biome) {
    const T = S.ctx.world.terrain;
    if (!(biome >= 0 && biome <= 7)) return;
    const rect = forRadius(x, z, r, (i) => { T.biome[i] = biome; S.gen.painted[i] = 1; });
    afterEdit(rect, { heights: false });
  },
  clearPaint(x, z, r) {
    const rect = forRadius(x, z, r, (i) => { S.gen.painted[i] = 0; });
    classifyRange(S.ctx.world, S.gen, rect.ix0, rect.iz0, rect.ix1, rect.iz1);
    afterEdit(rect, { heights: false });
  },
  setWaterLevel(h) {
    const world = S.ctx.world, T = world.terrain;
    T.waterLevel = h; S.gen.waterLevel = h;
    const L = S.gen.localLevel;
    for (let i = 0; i < L.length; i++) if (!S.gen.pans.some((p) => L[i] === p.level)) L[i] = h;
    classifyAll(world, S.gen);
    uploadControl();
    rebuildWater();
    world.updateHeightStats();
    S.ctx.events.emit('terrain:modified', { x0: -world.half, z0: -world.half, x1: world.half, z1: world.half });
  },
  /** Surface normal at (x,z) into out[3] (array), from the heightfield. */
  normalAt(x, z, out = [0, 1, 0]) {
    const world = S.ctx.world, T = world.terrain;
    const ix = Math.round((x + world.half) / T.cell), iz = Math.round((z + world.half) / T.cell);
    return normalAt(T.heights, T.res, T.cell, Math.max(0, Math.min(T.res - 1, ix)), Math.max(0, Math.min(T.res - 1, iz)), out);
  },
  BIOME, BIOME_NAMES,
};

export default {
  id: 'terrain',
  version: 1,
  dependencies: [],
  // environment is optional: without it the core fallback sun leaves vertical faces unlit and the
  // sky is a flat pastel plate. With it the showcase gets the real sky, PMREM ambient, fog and exposure.
  optional: ['environment'],
  api,

  async init(ctx) {
    S.ctx = ctx;
    S.group = new THREE.Group(); S.group.name = 'terrain';
    ctx.scene.add(S.group);
    // Software GL (SwiftShader/llvmpipe, used by the screenshot tool) pays per texel fetch: drop anisotropy and
    // tile size there so a frame stays affordable; hardware gets 1024² tiles with 8× anisotropy.
    S.soft = isSoftwareGL(ctx.renderer);
    S.textureSize = (ctx.quality === 'low' || S.soft) ? 512 : 1024;
    S.anisotropy = S.soft ? 1 : 8;
    try {
      const t0 = performance.now();
      S.layers = buildLayerArrays(ctx, { size: S.textureSize, anisotropy: S.anisotropy });
      S.waterNormal = buildWaterNormal(ctx, { anisotropy: S.soft ? 1 : 4 });
      S.detail = buildDetailNormals(ctx, { size: S.soft ? 256 : 512, anisotropy: S.soft ? 1 : 4 });
      log(`[terrain] ${S.layers.layers} layer sets @ ${S.textureSize}² aniso ${S.anisotropy} (${S.soft ? 'software' : 'hardware'} GL) in ${(performance.now() - t0).toFixed(0)} ms`);
    } catch (err) {
      ctx.log.error('[terrain] texture generation failed', err);
    }
    // scanned ground sets over the procedural layers (awaited so the first frame is final)
    if (S.layers && ctx.assets) {
      try {
        const photo = await applyPhotoLayers(ctx, S.layers);
        if (photo.length) log(`[terrain] photo layers: ${photo.join(', ')}`);
      } catch (err) { ctx.log.warn('[terrain] photo layers failed; procedural layers kept', err); }
    }
    for (const ev of ['road:changed', 'building:placed', 'building:removed']) ctx.events.on(ev, () => { S.builtDirty = true; S.builtQuiet = 0; });
    try { generate(); } catch (err) { ctx.log.error('[terrain] generation failed', err); }
  },

  save() { const T = S.ctx.world.terrain; return { heights: T.heights, biome: T.biome, painted: S.gen.painted, waterLevel: T.waterLevel }; },
  /** Runs on the terrain init() generated from the same seed, so river, pans and kopjes are already in place. */
  restore(data) {
    const world = S.ctx.world, T = world.terrain;
    if (data.heights.length !== T.heights.length) throw new Error('the saved ground has a different size');
    if (data.waterLevel !== T.waterLevel) api.setWaterLevel(data.waterLevel);
    T.heights.set(data.heights); T.biome.set(data.biome); S.gen.painted.set(data.painted);
    world.updateHeightStats();
    updateHeightTexture(world, S.heightTex); uploadControl();
    updateSurface(world, S.rim, S.surf, 0, 0, T.res - 1, T.res - 1); S.builtDirty = true; S.builtQuiet = 0;   // roads and buildings come back after us
    for (const c of S.chunks) refreshChunk(world, S.surf, c);
    rebuildWater(); rebuildApron(); S.waterDirty = false;
    S.ctx.events.emit('terrain:modified', { x0: -world.half, z0: -world.half, x1: world.half, z1: world.half });
  },

  update(dt, t) {
    if (S.builtDirty && ++S.builtQuiet >= BUILT_SETTLE_FRAMES) { S.builtDirty = false; if (S.surf) refreshMesh(0, 0, S.ctx.world.terrain.res, S.ctx.world.terrain.res); }
    if (S.waterDirty && ++S.waterQuiet >= WATER_SETTLE_FRAMES) { S.waterDirty = false; rebuildWater(); }
    if (S.waterMat) updateWaterSky(S.waterMat, S.ctx.world, S.ctx.renderer);
    // Wave P2 fire: push the simulation's scorch grid into the terrain's burn texture whenever the
    // fire version moves (a 64² R8 upload is ~4 kB — no rect bookkeeping needed at this size).
    const veg = S.ctx.world.vegetation;
    const u = S.material?.userData.uniforms;
    if (!u || !veg?.scorch) return;
    if (S.burnVersionSeen !== veg.fireVersion) {
      S.burnVersionSeen = veg.fireVersion;
      if (!S.burnTex || S.burnTex.image.width !== veg.res) {
        S.burnTex?.dispose();
        const data = new Uint8Array(veg.res * veg.res);
        S.burnTex = new THREE.DataTexture(data, veg.res, veg.res, THREE.RedFormat, THREE.UnsignedByteType);
        S.burnTex.magFilter = THREE.LinearFilter; S.burnTex.minFilter = THREE.LinearFilter;
        S.burnTex.wrapS = S.burnTex.wrapT = THREE.ClampToEdgeWrapping;
        S.burnTex.needsUpdate = true;
        u.uBurnTex.value = S.burnTex;
      }
      const d = S.burnTex.image.data;
      for (let i = 0; i < d.length; i++) d[i] = Math.min(255, (veg.scorch[i] * 255) | 0);
      S.burnTex.needsUpdate = true;
      u.uBurnOn.value = 1.0;
    }
  },

  tick() {},

  dispose() {
    for (const c of S.chunks) { c.geo.dispose(); c.mesh.removeFromParent(); }
    S.chunks = [];
    if (S.water) { S.water.geometry.dispose(); S.water.removeFromParent(); S.water = null; }
    if (S.apron) { S.apron.geometry.dispose(); S.apron.removeFromParent(); S.apron = null; }
    if (S.apronMat) { S.ctx.materials.untrack(S.apronMat); S.apronMat.dispose(); S.apronMat = null; }
    // the apron samples the shared splat layer arrays / control textures — owned and disposed via
    // S.layers / S.control below, so there is no separate apron texture set to release.
    if (S.material) { S.ctx.materials.untrack(S.material); S.material.dispose(); S.material = null; }
    if (S.waterMat) { S.ctx.materials.untrack(S.waterMat); S.waterMat.dispose(); S.waterMat = null; }
    S.burnTex?.dispose(); S.burnTex = null; S.burnVersionSeen = -1;
    S.layers?.dispose(); S.layers = null;
    if (S.control) { for (const t of Object.values(S.control)) t.dispose(); S.control = null; }
    S.heightTex?.dispose(); S.heightTex = null;
    S.ctx?.textures.dispose('terrain:waterNormal'); S.waterNormal = null;
    S.detail?.dispose(); S.detail = null;
    S.group?.removeFromParent(); S.group = null;
    S.gen = null; S.ctlBytes = null; S.before = null; S.generated = false;
  },

  showcase: { presets, stage },
};
