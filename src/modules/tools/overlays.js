// Map overlays for ui's View menu. MapOverlay is a terrain-draped, vertex-coloured sheet with three modes:
//   vegetation  world.vegetation cover (Wave P1): one plant's cover against its ceiling, or total forage
//   habitat     how well each habitat suits the species living in it (habitat.quality)
//   happiness   mean happiness of the animals nearby, so it follows the herds
// RoadUseOverlay paints ribbons over the roads by how many vehicles used them. All read-only on world.
// Geometry is allocated once; colours are rewritten only on show / vegetation:changed, never per frame.
import * as THREE from 'three';
import { PLANTS, PLANT_INDEX } from '../../core/Plants.js';

const SEG = 128;            // 8 m vertex spacing over the 1024 m world
const LIFT = 1.2;           // metres above the ground (depth-tested, so trees and animals stay in front)
const MAX_FORAGE = PLANTS.reduce((a, p) => a + p.maxCover * p.food, 0) * 0.6; // "lush" reference (seeded savannah reads mid-straw)

// brown (bare) → straw → green (full)
function ramp(t, out, o) {
  t = t < 0 ? 0 : t > 1 ? 1 : t;
  const r = t < 0.5 ? 0.55 + (0.85 - 0.55) * (t / 0.5) : 0.85 + (0.25 - 0.85) * ((t - 0.5) / 0.5);
  const g = t < 0.5 ? 0.30 + (0.75 - 0.30) * (t / 0.5) : 0.75 + (0.80 - 0.75) * ((t - 0.5) / 0.5);
  const b = t < 0.5 ? 0.15 + (0.25 - 0.15) * (t / 0.5) : 0.25 + (0.20 - 0.25) * ((t - 0.5) / 0.5);
  out[o] = r; out[o + 1] = g; out[o + 2] = b;
}

/** Red (bad) → amber → green (good), for quality and happiness. */
function score(t, out, o) {
  t = t < 0 ? 0 : t > 1 ? 1 : t;
  out[o] = t < 0.5 ? 0.86 : 0.86 - 0.66 * (t - 0.5) * 2; out[o + 1] = t < 0.5 ? 0.14 + 0.56 * t * 2 : 0.70; out[o + 2] = 0.10;
}
const HERD_REACH = 28;      // metres an animal colours around itself

export class MapOverlay {
  constructor() {
    const n = SEG + 1;
    this.geo = new THREE.BufferGeometry();
    this.pos = new Float32Array(n * n * 3);
    this.col = new Float32Array(n * n * 4);
    const idx = new Uint32Array(SEG * SEG * 6);
    let k = 0;
    for (let j = 0; j < SEG; j++) for (let i = 0; i < SEG; i++) {
      const a = j * n + i, b = a + 1, c = a + n, d = c + 1;
      idx[k++] = a; idx[k++] = c; idx[k++] = b; idx[k++] = b; idx[k++] = c; idx[k++] = d;
    }
    this.geo.setAttribute('position', new THREE.BufferAttribute(this.pos, 3));
    this.geo.setAttribute('color', new THREE.BufferAttribute(this.col, 4));
    this.geo.setIndex(new THREE.BufferAttribute(idx, 1));
    this.mat = new THREE.MeshBasicMaterial({
      vertexColors: true, transparent: true, depthWrite: false, toneMapped: false,
      polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2,
    });
    this.mesh = new THREE.Mesh(this.geo, this.mat);
    this.mesh.name = 'tools-vegetation-overlay';
    this.mesh.frustumCulled = false;
    this.mesh.renderOrder = 40;
    this.mesh.visible = false;
    this.mode = 'vegetation';
    this.sum = new Float32Array(n * n); this.wgt = new Float32Array(n * n);   // happiness splat
    this.plant = null;       // plant id, or null for total forage
    this.world = null;
  }

  /** Show for `plant` (id or null = total forage). Re-drapes on the current terrain. */
  show(world, plant = null, mode = 'vegetation') {
    this.world = world;
    this.mode = mode;
    this.plant = plant && PLANT_INDEX[plant] !== undefined ? plant : null;
    this._drape();
    this.recolor();
    this.mesh.visible = true;
  }

  hide() { this.mesh.visible = false; }
  get visible() { return this.mesh.visible; }

  setPlant(plant) {
    const p = plant && PLANT_INDEX[plant] !== undefined ? plant : null;
    if (p === this.plant && this.mode === 'vegetation') return;
    this.mode = 'vegetation';
    this.plant = p;
    if (this.mesh.visible) this.recolor();
  }

  _drape() {
    const w = this.world, n = SEG + 1, step = w.size / SEG, half = w.half;
    for (let j = 0; j < n; j++) for (let i = 0; i < n; i++) {
      const x = i * step - half, z = j * step - half, o = (j * n + i) * 3;
      this.pos[o] = x; this.pos[o + 1] = w.getHeight(x, z) + LIFT; this.pos[o + 2] = z;
    }
    this.geo.attributes.position.needsUpdate = true;
  }

  /** Rewrite vertex colours for the current mode (allocation-free). */
  recolor() {
    if (this.mode === 'habitat') this._habitats();
    else if (this.mode === 'happiness') this._happiness();
    else this._vegetation();
    this.geo.attributes.color.needsUpdate = true;
  }

  _habitats() {
    const w = this.world, n = SEG + 1, step = w.size / SEG, g = w.grid;
    for (let j = 0; j < n; j++) for (let i = 0; i < n; i++) {
      const o = (j * n + i) * 4;
      const ix = Math.min(g.res - 1, Math.floor((i * step) / g.cell)), iz = Math.min(g.res - 1, Math.floor((j * step) / g.cell));
      const h = w.habitats.get(g.habitatId[iz * g.res + ix]);
      if (!h) { this.col[o + 3] = 0; continue; }
      // 0.3 and below is where animals start to leave; 0.9 is as good as a habitat gets in practice
      score(((h.quality ?? 0.5) - 0.3) / 0.6, this.col, o);
      this.col[o + 3] = h.species?.size ? 0.5 : 0.2;
    }
  }

  _happiness() {
    const w = this.world, n = SEG + 1, step = w.size / SEG, half = w.half, S = this.sum, W = this.wgt;
    S.fill(0); W.fill(0);
    const R = HERD_REACH;
    for (const a of w.animals.values()) {
      const h = a.happiness ?? 0.5;
      const i0 = Math.max(0, Math.ceil((a.x - R + half) / step)), i1 = Math.min(SEG, Math.floor((a.x + R + half) / step));
      const j0 = Math.max(0, Math.ceil((a.z - R + half) / step)), j1 = Math.min(SEG, Math.floor((a.z + R + half) / step));
      for (let j = j0; j <= j1; j++) for (let i = i0; i <= i1; i++) {
        const dx = i * step - half - a.x, dz = j * step - half - a.z, k = 1 - (dx * dx + dz * dz) / (R * R);
        if (k > 0) { S[j * n + i] += h * k; W[j * n + i] += k; }
      }
    }
    for (let q = 0; q < n * n; q++) {
      if (W[q] <= 0) { this.col[q * 4 + 3] = 0; continue; }
      score((S[q] / W[q] - 0.2) / 0.6, this.col, q * 4);
      this.col[q * 4 + 3] = 0.6 * Math.min(1, W[q] * 1.5);
    }
  }

  _vegetation() {
    const w = this.world; if (!w?.vegetation) return;
    const v = w.vegetation, res = v.res, N = res * res, n = SEG + 1, step = w.size / SEG, half = w.half;
    const wl = w.terrain?.waterLevel ?? -Infinity;
    const t = this.plant ? PLANT_INDEX[this.plant] : -1;
    const maxC = t >= 0 ? PLANTS[t].maxCover : 1;
    for (let j = 0; j < n; j++) for (let i = 0; i < n; i++) {
      const x = i * step - half, z = j * step - half;
      let ix = Math.floor((x + half) / v.cell), iz = Math.floor((z + half) / v.cell);
      if (ix >= res) ix = res - 1; if (iz >= res) iz = res - 1;
      const c = iz * res + ix, o = (j * n + i) * 4;
      let val;
      if (t >= 0) val = v.cover[t * N + c] / maxC;
      else { let f = 0; for (let p = 0; p < PLANTS.length; p++) f += v.cover[p * N + c] * PLANTS[p].food; val = f / MAX_FORAGE; }
      ramp(val, this.col, o);
      const under = this.pos[(j * n + i) * 3 + 1] - LIFT < wl;
      this.col[o + 3] = under ? 0 : val > 0.02 ? 0.45 : 0.25;
    }
  }

  dispose() { this.geo.dispose(); this.mat.dispose(); }
}

/** Ribbons over every road: blue = quiet, amber = steady, red = the busiest road in the park. */
export class RoadUseOverlay {
  constructor() {
    this.geo = new THREE.BufferGeometry();
    this.mat = new THREE.MeshBasicMaterial({ vertexColors: true, transparent: true, opacity: 0.8, depthTest: false, depthWrite: false, toneMapped: false, side: THREE.DoubleSide });
    this.mesh = new THREE.Mesh(this.geo, this.mat);
    this.mesh.name = 'tools-road-use-overlay';
    this.mesh.frustumCulled = false; this.mesh.renderOrder = 41; this.mesh.visible = false;
  }

  get visible() { return this.mesh.visible; }
  show(ctx) { this.rebuild(ctx); this.mesh.visible = true; }
  hide() { this.mesh.visible = false; }

  /** Runs when switched on and every two seconds after, never per frame, so building arrays here is fine. */
  rebuild(ctx) {
    const w = ctx.world, traffic = ctx.modules.get('traffic'), pos = [], col = [], idx = [];
    for (const e of w.roads.edges.values()) {
      const p = e.points, n = p ? p.length / 2 : 0;
      if (n < 2) continue;
      const u = traffic?.edgeUsage?.(e.id)?.usage ?? 0, hw = (e.width || 5) * 0.5 + 0.8, base = pos.length / 3;
      const r = u < 0.5 ? 0.12 + 1.6 * u : 0.92, g = u < 0.5 ? 0.42 + 0.5 * u : 0.67 - 1.1 * (u - 0.5), b = u < 0.5 ? 0.85 - 1.5 * u : 0.10;
      for (let i = 0; i < n; i++) {
        const a = Math.max(0, i - 1) * 2, c = Math.min(n - 1, i + 1) * 2, dx = p[c] - p[a], dz = p[c + 1] - p[a + 1], l = Math.hypot(dx, dz) || 1;
        const x = p[i * 2], z = p[i * 2 + 1], nx = (-dz / l) * hw, nz = (dx / l) * hw, y = Math.max(w.getHeight(x, z), w.terrain.waterLevel ?? -1e9) + 0.6;
        pos.push(x + nx, y, z + nz, x - nx, y, z - nz); col.push(r, g, b, r, g, b);
        if (i) { const q = base + i * 2; idx.push(q - 2, q, q - 1, q - 1, q, q + 1); }
      }
    }
    this.geo.dispose();
    this.geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    this.geo.setAttribute('color', new THREE.Float32BufferAttribute(col, 3));
    this.geo.setIndex(idx);
  }

  dispose() { this.geo.dispose(); this.mat.dispose(); }
}
