// Chunked heightfield mesh. CH×CH chunks, seamless normals from the global heightfield,
// alternating diagonals, castShadow only on chunks with real relief.
import * as THREE from 'three';
import { OCC } from '../../core/World.js';
import { normalAt } from './generate.js';

const _n = [0, 0, 0];

// ---- cliff rim: the drawn ground is slightly smoother than the walked ground --------------------------------
// The cliff flutes are 8–26 m noise ridges on a 2 m grid, and where they run out at the top of the face each
// one ended in a spire two to four samples wide, so the whole escarpment wore a row of teeth. World heights stay
// as they are (routes, habitats and saves hang on them); only the drawn surface cuts what stands proud of its
// 7×7 neighbourhood, inside the band gen.rim marks. Hollows are kept, so the flutes on the face survive.
const RIM_R = 3;
const RIM_K = Array.from({ length: RIM_R * 2 + 1 }, (_, i) => Math.exp(-((i - RIM_R) ** 2) / (2 * 1.2 * 1.2)));
{ const sum = RIM_K.reduce((a, b) => a + b, 0); for (let i = 0; i < RIM_K.length; i++) RIM_K[i] /= sum; }

/** Drawn band of the cliff, 0..1 per sample, from the generator's cliff mask. 0 at the world border (the apron joins there). */
export function buildRim(cliffMask, res) {
  const rim = new Float32Array(cliffMask.length), R = 7, s = 3;
  const k = Array.from({ length: R * 2 + 1 }, (_, i) => Math.exp(-((i - R) ** 2) / (2 * s * s))), sum = k.reduce((a, b) => a + b, 0);
  const at = (v) => (v < 0 ? 0 : v > res - 1 ? res - 1 : v), tmp = new Float32Array(rim.length);
  for (let j = 0; j < res; j++) for (let i = 0; i < res; i++) { let v = 0; for (let q = -R; q <= R; q++) v += cliffMask[j * res + at(i + q)] * k[q + R]; tmp[j * res + i] = v / sum; }
  for (let j = 0; j < res; j++) for (let i = 0; i < res; i++) {
    let v = 0; for (let q = -R; q <= R; q++) v += tmp[at(j + q) * res + i] * k[q + R];
    const t = Math.min(1, Math.max(0, (v / sum - 0.02) / 0.23)), edge = Math.min(i, j, res - 1 - i, res - 1 - j);
    rim[j * res + i] = t * t * (3 - 2 * t) * Math.min(1, Math.max(0, (edge - 1) / 6));
  }
  return rim;
}

/** Is there a road or building within a build cell of sample (ix, iz)? Those sit on the true height. */
function built(world, ix, iz) {
  const g = world.grid, k = world.terrain.cell / g.cell, cx = Math.floor(ix * k), cz = Math.floor(iz * k);
  for (let z = Math.max(0, cz - 1); z <= Math.min(g.res - 1, cz + 1); z++) for (let x = Math.max(0, cx - 1); x <= Math.min(g.res - 1, cx + 1); x++) {
    const o = g.occupancy[z * g.res + x];
    if (o === OCC.ROAD || o === OCC.BUILDING) return true;
  }
  return false;
}

/**
 * Recompute the drawn heights `surf` inside a clamped sample rect. → bounds of the samples that differ from before
 * ({ ix0, iz0, ix1, iz1 }, ix1 < ix0 when none; reused by the next call).
 */
const _diff = { ix0: 0, iz0: 0, ix1: -1, iz1: -1 };
export function updateSurface(world, rim, surf, ix0, iz0, ix1, iz1) {
  const T = world.terrain, res = T.res, H = T.heights, d = _diff;
  d.ix0 = d.iz0 = res; d.ix1 = d.iz1 = -1;
  for (let iz = iz0; iz <= iz1; iz++) for (let ix = ix0; ix <= ix1; ix++) {
    const i = iz * res + ix;
    let h = H[i];
    if (rim[i] > 0 && !built(world, ix, iz)) {
      let mean = 0;
      for (let q = -RIM_R; q <= RIM_R; q++) {
        const jz = iz + q < 0 ? 0 : iz + q > res - 1 ? res - 1 : iz + q;
        let row = 0;
        for (let p = -RIM_R; p <= RIM_R; p++) row += H[jz * res + (ix + p < 0 ? 0 : ix + p > res - 1 ? res - 1 : ix + p)] * RIM_K[p + RIM_R];
        mean += row * RIM_K[q + RIM_R];
      }
      const w = (h - mean) / 3 + 0.7;
      if (w > 0) h += (mean - h) * rim[i] * (w > 1 ? 1 : w);
    }
    h = Math.fround(h);
    if (h !== surf[i]) { surf[i] = h; if (ix < d.ix0) d.ix0 = ix; if (ix > d.ix1) d.ix1 = ix; if (iz < d.iz0) d.iz0 = iz; if (iz > d.iz1) d.iz1 = iz; }
  }
  return d;
}

export function buildChunks(world, surf, material, { chunksPerSide = 4 } = {}) {
  const T = world.terrain;
  const res = T.res, cell = T.cell, half = world.half;
  const cells = (res - 1) / chunksPerSide; // samples per chunk edge minus one
  const chunks = [];
  for (let cz = 0; cz < chunksPerSide; cz++) for (let cx = 0; cx < chunksPerSide; cx++) {
    const ix0 = cx * cells, iz0 = cz * cells;
    const nv = (cells + 1) * (cells + 1);
    const pos = new Float32Array(nv * 3);
    const nrm = new Float32Array(nv * 3);
    const idx = new Uint32Array(cells * cells * 6);
    let k = 0;
    for (let j = 0; j < cells; j++) for (let i = 0; i < cells; i++) {
      const a = j * (cells + 1) + i, b = a + 1, c = a + cells + 1, d = c + 1;
      if (((i + j) & 1) === 0) { idx[k++] = a; idx[k++] = c; idx[k++] = b; idx[k++] = b; idx[k++] = c; idx[k++] = d; }
      else { idx[k++] = a; idx[k++] = c; idx[k++] = d; idx[k++] = a; idx[k++] = d; idx[k++] = b; }
    }
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    geo.setAttribute('normal', new THREE.BufferAttribute(nrm, 3));
    geo.setIndex(new THREE.BufferAttribute(idx, 1));
    const mesh = new THREE.Mesh(geo, material);
    mesh.name = `terrain-chunk-${cx}-${cz}`;
    // Was `false // BENCH` — a leftover benchmarking flag. Its effect: nothing in the game can cast
    // a visible shadow onto the ground, anywhere, ever (filed by `animals` as the root cause of their
    // round-1 "no contact shadow" blocker, which they worked around with a drawn decal in the
    // meantime). Fixed by the integrator since it is a one-line, well-evidenced leftover flag.
    mesh.receiveShadow = true;
    mesh.frustumCulled = true;
    mesh.matrixAutoUpdate = false;
    const chunk = {
      cx, cz, ix0, iz0, ix1: ix0 + cells, iz1: iz0 + cells, cells, mesh, geo,
      x0: ix0 * cell - half, z0: iz0 * cell - half, x1: (ix0 + cells) * cell - half, z1: (iz0 + cells) * cell - half,
      minH: 0, maxH: 0,
    };
    refreshChunk(world, surf, chunk);
    chunks.push(chunk);
  }
  return chunks;
}

/** Recompute positions/normals of one chunk from the drawn heights (updateSurface). */
export function refreshChunk(world, H, chunk) {
  const T = world.terrain, res = T.res, cell = T.cell, half = world.half;
  const pos = chunk.geo.attributes.position.array, nrm = chunk.geo.attributes.normal.array;
  const cells = chunk.cells;
  let mn = Infinity, mx = -Infinity, maxSlope = 0;
  let o = 0;
  for (let j = 0; j <= cells; j++) {
    const iz = chunk.iz0 + j;
    for (let i = 0; i <= cells; i++) {
      const ix = chunk.ix0 + i;
      const h = H[iz * res + ix];
      pos[o] = ix * cell - half; pos[o + 1] = h; pos[o + 2] = iz * cell - half;
      normalAt(H, res, cell, ix, iz, _n);
      nrm[o] = _n[0]; nrm[o + 1] = _n[1]; nrm[o + 2] = _n[2];
      if (h < mn) mn = h; if (h > mx) mx = h;
      const s = 1 - _n[1]; if (s > maxSlope) maxSlope = s;
      o += 3;
    }
  }
  chunk.minH = mn; chunk.maxH = mx; chunk.maxSlope = maxSlope;
  chunk.geo.attributes.position.needsUpdate = true;
  chunk.geo.attributes.normal.needsUpdate = true;
  chunk.geo.computeBoundingSphere();
  chunk.geo.computeBoundingBox();
  // only chunks with real relief cast shadows (kopjes, escarpment, river banks are not enough)
  chunk.mesh.castShadow = (mx - mn) > 18 || maxSlope > 0.35;
}

/**
 * Recompute only the vertices of `chunk` inside sample rect [ix0..ix1]×[iz0..iz1] (grown by 1 for the
 * normals), uploading just those rows through BufferAttribute update ranges instead of the whole chunk.
 * Height bounds only grow here (a dig can leave them slightly loose until the next full refresh; they
 * feed culling and the shadow flag, both conservative when loose).
 */
export function refreshChunkRect(world, H, chunk, ix0, iz0, ix1, iz1) {
  const T = world.terrain, res = T.res, cell = T.cell, half = world.half;
  const cells = chunk.cells, n = cells + 1;
  const i0 = Math.max(0, ix0 - 1 - chunk.ix0), i1 = Math.min(cells, ix1 + 1 - chunk.ix0);
  const j0 = Math.max(0, iz0 - 1 - chunk.iz0), j1 = Math.min(cells, iz1 + 1 - chunk.iz0);
  if (i0 > i1 || j0 > j1) return;
  const posA = chunk.geo.attributes.position, nrmA = chunk.geo.attributes.normal;
  const pos = posA.array, nrm = nrmA.array;
  let mn = chunk.minH, mx = chunk.maxH, maxSlope = chunk.maxSlope || 0;
  for (let j = j0; j <= j1; j++) {
    const iz = chunk.iz0 + j;
    for (let i = i0; i <= i1; i++) {
      const ix = chunk.ix0 + i, o = (j * n + i) * 3;
      const h = H[iz * res + ix];
      pos[o] = ix * cell - half; pos[o + 1] = h; pos[o + 2] = iz * cell - half;
      normalAt(H, res, cell, ix, iz, _n);
      nrm[o] = _n[0]; nrm[o + 1] = _n[1]; nrm[o + 2] = _n[2];
      if (h < mn) mn = h; if (h > mx) mx = h;
      const sl = 1 - _n[1]; if (sl > maxSlope) maxSlope = sl;
    }
    const start = (j * n + i0) * 3, count = (i1 - i0 + 1) * 3;
    posA.addUpdateRange(start, count); nrmA.addUpdateRange(start, count);
  }
  posA.needsUpdate = true; nrmA.needsUpdate = true;
  chunk.minH = mn; chunk.maxH = mx; chunk.maxSlope = maxSlope;
  const bb = chunk.geo.boundingBox;
  if (bb) { if (mn < bb.min.y) bb.min.y = mn; if (mx > bb.max.y) bb.max.y = mx; bb.getBoundingSphere(chunk.geo.boundingSphere); }
  chunk.mesh.castShadow = (mx - mn) > 18 || maxSlope > 0.35;
}

export function chunkAt(chunks, chunksPerSide, world, x, z) {
  const T = world.terrain, cell = T.cell, half = world.half;
  const cells = (T.res - 1) / chunksPerSide;
  let cx = Math.floor((x + half) / cell / cells), cz = Math.floor((z + half) / cell / cells);
  cx = cx < 0 ? 0 : cx >= chunksPerSide ? chunksPerSide - 1 : cx;
  cz = cz < 0 ? 0 : cz >= chunksPerSide ? chunksPerSide - 1 : cz;
  return chunks[cz * chunksPerSide + cx];
}
