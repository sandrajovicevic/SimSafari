// The plain-looking landmarks, rebuilt: termite mounds, the baobab's trunk and limbs, and the flowering aloe.
// Trunk and mound are closed surfaces r(t, a) around a vertical axis with creases and lumps cut into them;
// normals come from finite differences of the same function, so the folds shade correctly at every LOD.
import * as THREE from 'three';

const TAU = Math.PI * 2;

class Buf {
  constructor(color = false) { this.pos = []; this.nrm = []; this.uv = []; this.idx = []; this.col = color ? [] : null; }
  get count() { return this.pos.length / 3; }
  vert(p, n, u, v, c) { this.pos.push(p[0], p[1], p[2]); this.nrm.push(n[0], n[1], n[2]); this.uv.push(u, v); if (this.col) this.col.push(c[0], c[1], c[2]); return this.count - 1; }
  quad(a, b, c, d) { this.idx.push(a, b, c, a, c, d); }
  geometry() {
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(this.pos, 3));
    g.setAttribute('normal', new THREE.Float32BufferAttribute(this.nrm, 3));
    g.setAttribute('uv', new THREE.Float32BufferAttribute(this.uv, 2));
    if (this.col) g.setAttribute('color', new THREE.Float32BufferAttribute(this.col, 3));
    g.setIndex(this.idx);
    g.computeBoundingSphere();
    return g;
  }
}

const unit = (v) => { const l = Math.hypot(v[0], v[1], v[2]) || 1; return [v[0] / l, v[1] / l, v[2] / l]; };
const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];

/** Sweep f(t, a) → [x, y, z] (t up 0..1, a around) into the buffer. uTiles must be whole: the seam is at a = 0. */
function revolve(buf, f, { rings, sides, uTiles = 1, vTiles = 1 }) {
  const base = buf.count, e = 1e-3;
  for (let j = 0; j <= rings; j++) for (let i = 0; i <= sides; i++) {
    const t = j / rings, a = (i / sides) * TAU, s = Math.min(t, 1 - 2 * e);
    const p = f(t, a), q0 = f(s, a), qt = f(s + e, a), qa = f(s, a + e);
    const n = unit(cross([qt[0] - q0[0], qt[1] - q0[1], qt[2] - q0[2]], [qa[0] - q0[0], qa[1] - q0[1], qa[2] - q0[2]]));
    buf.vert(p, n, (i / sides) * uTiles, t * vTiles);
  }
  const w = sides + 1;
  for (let j = 0; j < rings; j++) for (let i = 0; i < sides; i++) { const a = base + j * w + i; buf.quad(a, a + w, a + w + 1, a + 1); }
}

/** Seamless lumps: a sum of travelling waves around and up the surface, roughly in -1..1. */
function lumps(rng, n, fMin, fMax) {
  const w = [];
  for (let i = 0; i < n; i++) w.push([rng.int(fMin, fMax), rng.range(fMin, fMax) * rng.pick([-1, 1]), rng.range(0, TAU)]);
  return (t, a) => { let s = 0; for (const [k, m, p] of w) s += Math.sin(k * a + m * t * 2.2 + p); return s / Math.sqrt(n) / 1.6; };
}

// ---------------------------------------------------------------------------------------------------------
// termite mound
// ---------------------------------------------------------------------------------------------------------

/** Shape parameters, drawn once so the near and far meshes of a variant agree. */
export function moundPlan(rng) {
  const H = rng.range(1.9, 3.1), R = H * rng.range(0.24, 0.31);
  const spires = [];
  const n = rng.int(2, 4), a0 = rng.range(0, TAU);
  for (let i = 0; i < n; i++) {
    const a = a0 + (i / n) * TAU + rng.range(-0.5, 0.5), d = R * rng.range(0.85, 1.2);
    spires.push({ x: Math.cos(a) * d, z: Math.sin(a) * d, H: H * rng.range(0.38, 0.74), R: R * rng.range(0.42, 0.60), lean: rng.range(0.02, 0.10), leanA: a + Math.PI, big: lumps(rng, 4, 2, 4), fine: lumps(rng, 5, 5, 9), skirt: 0.2 });
  }
  spires.push({ x: 0, z: 0, H, R, lean: rng.range(0.03, 0.12), leanA: rng.range(0, TAU), big: lumps(rng, 5, 2, 4), fine: lumps(rng, 6, 6, 11), skirt: 0.85 });
  return { H, R, spires };
}

/** Cathedral mound: a lumpy main spire fused with 2-4 lower chimneys on an eroded apron of washed-down clay. */
export function buildMound(plan, lod = 0) {
  const buf = new Buf();
  for (const s of plan.spires) {
    const main = s.skirt > 0.5;
    const f = (t, a) => {
      const y = s.H * t;
      const body = Math.pow(Math.max(0, 1 - Math.pow(t, 2.1)), 0.62) * (1 - 0.34 * t);     // steep sides, blunt rounded tip
      const apron = s.skirt * Math.exp(-t * (main ? 11 : 16));
      const l = 1 + 0.17 * s.big(t * 1.4, a) + 0.075 * s.fine(t * 1.6, a);
      const r = s.R * (body + apron) * Math.max(0.45, l);
      const k = s.lean * s.H * t * t;
      return [s.x + Math.cos(s.leanA) * k + Math.cos(a) * r, y - 0.08, s.z + Math.sin(s.leanA) * k + Math.sin(a) * r];
    };
    const d = lod ? [main ? 9 : 5, main ? 10 : 6] : [main ? 26 : 14, main ? 26 : 14];
    revolve(buf, f, { rings: d[0], sides: d[1], uTiles: main ? 3 : 2, vTiles: s.H / 1.1 });
  }
  return buf.geometry();
}

// ---------------------------------------------------------------------------------------------------------
// baobab
// ---------------------------------------------------------------------------------------------------------

/**
 * Baobab (Adansonia digitata): a squat, folded trunk nearly as wide at the shoulder as at the ground, closing
 * into thick limbs that taper fast into short knuckled twigs ("planted upside down").
 * Returns a skeleton for bakeBark (limbs only) plus `trunk` for buildBaobabTrunk.
 */
export function baobabPlan(rng) {
  const H = rng.range(11.5, 16), trunkH = H * rng.range(0.46, 0.55), R = H * rng.range(0.135, 0.175);
  const neck = rng.range(0.62, 0.74), segs = [], tips = [];
  const grow = (p, d, r, len, depth) => {
    // each limb is 2-3 segments with a slight wander, then forks
    const n = depth === 0 ? 3 : 2;
    let q = p, rr = r;
    for (let i = 0; i < n; i++) {
      const up = depth === 0 ? 0.10 : 0.16;
      d = unit([d[0] + rng.gaussian(0, 0.13), d[1] + up * rng.float() + rng.gaussian(0, 0.09), d[2] + rng.gaussian(0, 0.13)]);
      const L = len / n * rng.range(0.85, 1.15), e = [q[0] + d[0] * L, q[1] + d[1] * L, q[2] + d[2] * L], r1 = rr * (depth === 0 ? 0.80 : 0.78);
      segs.push({ p0: q, p1: e, r0: rr, r1, depth }); q = e; rr = r1;
    }
    if (depth >= 3) { tips.push({ p: q, depth }); return; }
    if (depth >= 2) tips.push({ p: q, depth });
    const kids = depth === 0 ? rng.int(2, 3) : 2, a0 = rng.range(0, TAU);
    const u = unit(cross(d, Math.abs(d[1]) > 0.9 ? [1, 0, 0] : [0, 1, 0])), v = cross(d, u);
    for (let k = 0; k < kids; k++) {
      const a = a0 + (k / kids) * TAU + rng.range(-0.4, 0.4), s = rng.range(0.45, 0.80);
      const nd = unit([d[0] + (u[0] * Math.cos(a) + v[0] * Math.sin(a)) * s, d[1] + (u[1] * Math.cos(a) + v[1] * Math.sin(a)) * s * 0.8, d[2] + (u[2] * Math.cos(a) + v[2] * Math.sin(a)) * s]);
      grow(q, nd, rr * (k === 0 ? 0.86 : 0.70), len * rng.range(0.58, 0.72), depth + 1);
    }
  };
  const limbs = rng.int(6, 8), a0 = rng.range(0, TAU);
  for (let i = 0; i < limbs; i++) {
    const mid = i === 0, a = a0 + (i / (limbs - 1)) * TAU + rng.range(-0.22, 0.22), out = mid ? 0.15 : rng.range(0.75, 1.35);
    const d = unit([Math.cos(a) * out, 1, Math.sin(a) * out]), o = mid ? 0 : R * neck * 0.46;
    grow([Math.cos(a) * o, trunkH * (mid ? 0.95 : 0.88), Math.sin(a) * o], d, R * neck * (mid ? 0.40 : rng.range(0.34, 0.44)), H * rng.range(0.20, 0.27), 0);
  }
  let top = 0, crownR = 0;
  for (const t of tips) { top = Math.max(top, t.p[1]); crownR = Math.max(crownR, Math.hypot(t.p[0], t.p[2])); }
  return {
    segs, tips, H: top, crownR, trunkR: R,
    trunk: { H: trunkH, R, neck, folds: rng.int(9, 13), deep: rng.int(4, 6), pa: rng.range(0, TAU), pb: rng.range(0, TAU), twist: rng.range(-0.5, 0.5), belly: rng.range(0.03, 0.10), lump: lumps(rng, 5, 2, 4) },
  };
}

export function buildBaobabTrunk(T, lod = 0) {
  const buf = new Buf();
  // a crease is a narrow valley between two broad pillars of wood
  const crease = (n, a) => 1 - Math.pow(Math.abs(Math.sin(n * a * 0.5)), 0.42);
  const f = (t, a) => {
    const dome = t < 0.84 ? 1 : Math.sqrt(Math.max(0, 1 - Math.pow((t - 0.84) / 0.16, 2)));
    const side = 1 - (1 - T.neck) * Math.pow(Math.min(1, t / 0.84), 1.5) + T.belly * Math.sin(Math.min(1, t * 1.5) * Math.PI) + 0.30 * Math.exp(-t * 13);
    const w = a + T.twist * t, k = 1 - 0.55 * t;
    const cut = 0.25 * crease(T.deep, w + T.pa + 0.16 * Math.sin(3 * a + T.pb)) + 0.085 * crease(T.folds, w + T.pb + 0.10 * Math.sin(2 * a + t * 5));
    const r = T.R * side * dome * (1 - cut * k * (1 + 0.9 * Math.exp(-t * 9)) + 0.045 * T.lump(t, a));
    return [Math.cos(a) * r, T.H * t - 0.15, Math.sin(a) * r];
  };
  revolve(buf, f, { rings: lod ? 8 : 24, sides: lod ? 16 : 52, uTiles: lod ? 4 : 4, vTiles: T.H / (T.R * TAU / 4) * 0.8 });
  return buf.geometry();
}

/**
 * Leaf tufts on the limb ends only: a baobab's crown is open, with sky between the branches.
 * Emits 4-vertex cards with 0..1 UVs, the layout remapCards() expects.
 */
export function bakeTipTufts(plan, rng, { perTip = 4, size = 1.5, spread = 0.7 } = {}) {
  const buf = new Buf();
  for (const t of plan.tips) {
    const n = t.depth >= 3 ? perTip : Math.ceil(perTip / 2);
    for (let i = 0; i < n; i++) {
      const c = [t.p[0] + rng.gaussian(0, spread * 0.6), t.p[1] + rng.range(-0.1, 0.9) * spread * 0.7, t.p[2] + rng.gaussian(0, spread * 0.6)];
      const h = size * rng.range(0.75, 1.25) * 0.5, yaw = rng.range(0, TAU), tilt = rng.range(0.3, 1.2), roll = rng.range(0, TAU);
      const e1 = [Math.cos(yaw), 0, -Math.sin(yaw)], e2 = [Math.sin(yaw) * Math.cos(tilt), Math.sin(tilt), Math.cos(yaw) * Math.cos(tilt)];
      const cr = Math.cos(roll), sr = Math.sin(roll), A = [0, 1, 2].map((k) => (e1[k] * cr + e2[k] * sr) * h), B = [0, 1, 2].map((k) => (e2[k] * cr - e1[k] * sr) * h);
      const rad = unit([c[0], 0, c[2]]), nn = unit([rad[0] * 0.45, 1, rad[2] * 0.45]), b = buf.count;
      for (const [x, y] of [[-1, -1], [1, -1], [1, 1], [-1, 1]]) buf.vert([c[0] + A[0] * x + B[0] * y, c[1] + A[1] * x + B[1] * y, c[2] + A[2] * x + B[2] * y], nn, (x + 1) / 2, (y + 1) / 2);
      buf.quad(b, b + 1, b + 2, b + 3);
    }
  }
  return buf.geometry();
}

// ---------------------------------------------------------------------------------------------------------
// aloe
// ---------------------------------------------------------------------------------------------------------

/**
 * Mountain aloe (Aloe marlothii) in flower: a rosette of thick channelled leaves with reddish toothed margins
 * on a short stem skirted by dead leaves, and a candelabra of slanting orange flower spikes. Vertex-coloured.
 */
export function buildAloe(rng) {
  const buf = new Buf(true);
  const stem = 0.42, R = 0.78;
  const G0 = [0.115, 0.190, 0.088], G1 = [0.160, 0.245, 0.115], RED = [0.26, 0.105, 0.055], DRY0 = [0.170, 0.115, 0.066], DRY1 = [0.270, 0.200, 0.120];
  const mix = (a, b, t) => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t];
  /** One leaf: 3 vertices across (margin, channel, margin), arching from pitch p0 (radians above level) by `bend`. */
  const leaf = (az, y0, len, wid, p0, bend, dry) => {
    const segs = dry ? 2 : 4, ca = Math.cos(az), sa = Math.sin(az), tone = rng.range(0.82, 1.15), base = buf.count;
    let r = 0.05, y = y0;
    for (let s = 0; s <= segs; s++) {
      const t = s / segs, pitch = p0 + bend * t;
      if (s) { r += Math.cos(pitch) * len / segs; y += Math.sin(pitch) * len / segs; }
      const hw = wid * 0.5 * Math.pow(1 - t, 0.72) * (0.86 + 0.5 * t) + 0.004, cup = hw * (dry ? 0.25 : 0.42);
      const n = [-Math.sin(pitch) * ca, Math.cos(pitch), -Math.sin(pitch) * sa];
      for (const k of [-1, 0, 1]) {
        const p = [ca * r - sa * hw * k + n[0] * (k ? cup : 0), y + n[1] * (k ? cup : 0), sa * r + ca * hw * k + n[2] * (k ? cup : 0)];
        const nn = unit([n[0] + sa * k * 0.5, n[1] + 0.45, n[2] - ca * k * 0.5]);   // lifted toward the sky: both faces share it
        const c = dry ? mix(DRY0, DRY1, t) : mix(mix(G0, G1, t * 0.8), RED, k ? 0.38 + 0.4 * t : t > 0.9 ? 0.8 : t * t * 0.3);
        buf.vert(p, nn, (k + 1) / 2, t, [c[0] * tone, c[1] * tone, c[2] * tone]);
      }
    }
    for (let s = 0; s < segs; s++) for (let k = 0; k < 2; k++) { const a = base + s * 3 + k; buf.quad(a, a + 1, a + 4, a + 3); }
  };
  // golden-angle rosette: lowest leaves longest and flattest, the heart short and upright
  const n = 25;
  for (let i = 0; i < n; i++) {
    const t = i / (n - 1);
    leaf(i * 2.39996 + rng.gaussian(0, 0.09), stem - 0.05 + t * 0.16, R * (1 - 0.42 * t) * rng.range(0.92, 1.08), 0.190 * (1 - 0.28 * t), 0.10 + 1.02 * t, 0.42 - 0.12 * t, false);
  }
  for (let i = 0; i < 13; i++) leaf(i * 2.39996 + 0.4, stem - 0.03 - (i % 3) * 0.07, R * rng.range(0.42, 0.62), 0.10, -0.35, -1.05, true);
  // tapered tube with a colour ramp: stem, flower stalks and the spikes themselves
  const tube = (pts, rad, cols, sides) => {
    const base = buf.count;
    pts.forEach((p, i) => {
      const a = pts[Math.max(0, i - 1)], b = pts[Math.min(pts.length - 1, i + 1)], d = unit([b[0] - a[0], b[1] - a[1], b[2] - a[2]]);
      const u = unit(cross(d, Math.abs(d[1]) > 0.95 ? [1, 0, 0] : [0, 1, 0])), v = cross(d, u);
      for (let k = 0; k <= sides; k++) { const q = (k / sides) * TAU, c = Math.cos(q), s = Math.sin(q), m = [u[0] * c + v[0] * s, u[1] * c + v[1] * s, u[2] * c + v[2] * s]; buf.vert([p[0] + m[0] * rad[i], p[1] + m[1] * rad[i], p[2] + m[2] * rad[i]], m, k / sides, i, cols[i]); }
    });
    for (let i = 0; i + 1 < pts.length; i++) for (let k = 0; k < sides; k++) { const a = base + i * (sides + 1) + k; buf.quad(a, a + 1, a + sides + 2, a + sides + 1); }
  };
  tube([[0, -0.1, 0], [0, stem, 0]], [0.11, 0.09], [DRY0, DRY0], 6);
  const stalk = [0.14, 0.12, 0.06], h0 = stem + 0.62;
  tube([[0, stem, 0], [0.015, h0, 0.01], [0.02, h0 + 0.34, 0.0]], [0.022, 0.018, 0.012], [stalk, stalk, stalk], 4);
  const arms = 7, bloom = [[0.52, 0.30, 0.045], [0.60, 0.155, 0.022], [0.50, 0.075, 0.016], [0.30, 0.050, 0.018]];
  for (let i = 0; i < arms; i++) {
    const az = i * 2.39996 + rng.range(-0.2, 0.2), y = h0 + (i / arms) * 0.34, c = Math.cos(az), s = Math.sin(az), out = rng.range(0.11, 0.17), L = rng.range(0.25, 0.34), slope = rng.range(0.35, 0.95);
    const a = [c * out, y + 0.10, s * out], d = unit([c, slope, s]);
    tube([[0, y, 0], a], [0.011, 0.010], [stalk, stalk], 3);
    // open flowers low on the spike, tight red buds at the tip
    tube([0, 0.30, 0.68, 1].map((t) => [a[0] + d[0] * L * t, a[1] + d[1] * L * t, a[2] + d[2] * L * t]), [0.028, 0.040, 0.026, 0.004], bloom, 5);
  }
  return buf.geometry();
}
