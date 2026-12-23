#!/usr/bin/env node
// Offline converter: vinish.dev animal GLBs (CC BY 4.0) → one skinned mesh + one far LOD per species, one
// material, ready for animals/gltfpool.js. Not part of the build; run it only to regenerate the assets:
//
//   mkdir /tmp/conv && cd /tmp/conv && npm i @gltf-transform/core @gltf-transform/extensions meshoptimizer sharp
//   NODE_PATH is not honoured by ESM, so copy this file there and run
//   node convert-animals.mjs <dir with source glbs> <repo>/public/assets/models/vinish
//
// What it does, per animal:
//  * bakes every material's flat colour (× its texture where the texture is a unique coat pattern) into
//    linear vertex colours; the dominant tiled skin/fur map stays as one shared grain + normal texture;
//  * turns rigid node rigs (Head/Tail/Leg_*/Shin_* nodes) into joints, so every model is one skinned mesh;
//  * simplifies with colour-aware meshopt: a near and a far version (mesh names `near` / `far`);
//  * adds the clips the rigid models lack — Eat, Drink, Rest — by posing their own nodes.
import { NodeIO, Document } from '@gltf-transform/core';
import { ALL_EXTENSIONS } from '@gltf-transform/extensions';
import { MeshoptSimplifier } from 'meshoptimizer';
import sharp from 'sharp';
import path from 'node:path';
import fs from 'node:fs';

const [SRC, OUT] = process.argv.slice(2);
const ONLY = process.argv[4]?.split(',');
const io = new NodeIO().registerExtensions(ALL_EXTENSIONS);
await MeshoptSimplifier.ready;

// clips: source clip → output slot name. drop: material-name pattern left out (sex variants).
const PREMIUM = { Idle: 'Idle', Walk: 'Walk', Run: 'Run', Eat: 'Eat', Drink: 'Drink', Rest: 'Rest' };
const CAT = { Idle: 'Idle', Walk: 'Walk', Run: 'Run', Sit: 'Rest' };
const RIGID = { Idle: 'Idle', Walk: 'Walk', Run: 'Run' };
const JOBS = {
  elephant: { src: 'e-african-bush-elephant', clips: RIGID, graze: 'trunk', rest: 'stand' },
  giraffe: { src: 'p-giraffe', clips: PREMIUM },
  zebra: { src: 'p-zebra', clips: PREMIUM },
  rhino: { src: 'p-rhino', clips: PREMIUM },
  hippo: { src: 'e-common-hippopotamus', clips: RIGID, graze: 'head', desat: 0.55, gain: 0.95 },
  lion: { src: 'vin-lion', clips: RIGID, graze: 'head', rest: 'sphinx', near: 11000 },
  lioness: { src: 'b-puma', clips: CAT, drop: /Whisker/, desat: 0.3, gain: 0.85 },
  buffalo: { src: 's-buffalo', clips: RIGID, graze: 'head', horns: [1.45, 0.45] },
  wildebeest: { src: 's-wildebeest', clips: RIGID, graze: 'head' },
  impala: { src: 's-impala', clips: RIGID, graze: 'head', desat: 0.2, gain: 0.9 },
  'impala-ewe': { src: 's-impala', clips: RIGID, graze: 'head', drop: /^Horn/, desat: 0.2, gain: 0.9 },
  cheetah: { src: 'b-cheetah', clips: CAT, drop: /Whisker/ },
  warthog: { src: 's-warthog', clips: RIGID, graze: 'head' },
};
const NEAR = 7500, FAR = 2200, FPS = 20;

// ---- small maths ---------------------------------------------------------------------------------
const mul = (a, b) => { const o = new Array(16); for (let c = 0; c < 4; c++) for (let r = 0; r < 4; r++) o[c * 4 + r] = a[r] * b[c * 4] + a[4 + r] * b[c * 4 + 1] + a[8 + r] * b[c * 4 + 2] + a[12 + r] * b[c * 4 + 3]; return o; };
const trs = (t, q, s) => { const [x, y, z, w] = q; return [(1 - 2 * (y * y + z * z)) * s[0], 2 * (x * y + z * w) * s[0], 2 * (x * z - y * w) * s[0], 0, 2 * (x * y - z * w) * s[1], (1 - 2 * (x * x + z * z)) * s[1], 2 * (y * z + x * w) * s[1], 0, 2 * (x * z + y * w) * s[2], 2 * (y * z - x * w) * s[2], (1 - 2 * (x * x + y * y)) * s[2], 0, t[0], t[1], t[2], 1]; };
const inv = (m) => { // affine inverse
  const [a, b, c, , d, e, f, , g, h, i, , x, y, z] = m; const A = e * i - f * h, B = f * g - d * i, C = d * h - e * g, D = 1 / (a * A + b * B + c * C);
  const o = [A * D, (c * h - b * i) * D, (b * f - c * e) * D, 0, B * D, (a * i - c * g) * D, (c * d - a * f) * D, 0, C * D, (b * g - a * h) * D, (a * e - b * d) * D, 0, 0, 0, 0, 1];
  o[12] = -(o[0] * x + o[4] * y + o[8] * z); o[13] = -(o[1] * x + o[5] * y + o[9] * z); o[14] = -(o[2] * x + o[6] * y + o[10] * z); return o; };
const pt = (m, p) => [m[0] * p[0] + m[4] * p[1] + m[8] * p[2] + m[12], m[1] * p[0] + m[5] * p[1] + m[9] * p[2] + m[13], m[2] * p[0] + m[6] * p[1] + m[10] * p[2] + m[14]];
const dir = (m, p) => { const v = [m[0] * p[0] + m[4] * p[1] + m[8] * p[2], m[1] * p[0] + m[5] * p[1] + m[9] * p[2], m[2] * p[0] + m[6] * p[1] + m[10] * p[2]]; const l = Math.hypot(...v) || 1; return v.map((x) => x / l); };
const qmul = (a, b) => [a[3] * b[0] + a[0] * b[3] + a[1] * b[2] - a[2] * b[1], a[3] * b[1] - a[0] * b[2] + a[1] * b[3] + a[2] * b[0], a[3] * b[2] + a[0] * b[1] - a[1] * b[0] + a[2] * b[3], a[3] * b[3] - a[0] * b[0] - a[1] * b[1] - a[2] * b[2]];
const qx = (r) => [Math.sin(r / 2), 0, 0, Math.cos(r / 2)];
const nlerp = (a, b, t) => { const d = a.reduce((s, x, i) => s + x * b[i], 0) < 0 ? -1 : 1; const o = a.map((x, i) => x + (b[i] * d - x) * t); const l = Math.hypot(...o); return o.map((x) => x / l); };
const s2l = (c) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);
const l2s = (c) => (c <= 0.0031308 ? c * 12.92 : 1.055 * c ** (1 / 2.4) - 0.055);

async function pixels(tex) {
  const { data, info } = await sharp(Buffer.from(tex.getImage())).removeAlpha().raw().toBuffer({ resolveWithObject: true });
  const lin = new Float32Array(data.length); for (let i = 0; i < data.length; i++) lin[i] = s2l(data[i] / 255);
  const mean = [0, 0, 0]; for (let i = 0; i < lin.length; i++) mean[i % 3] += lin[i]; for (let k = 0; k < 3; k++) mean[k] /= lin.length / 3;
  return { data, lin, mean, w: info.width, h: info.height,
    at(u, v) { // bilinear, repeat
      const x = (u - Math.floor(u)) * info.width - 0.5, y = (v - Math.floor(v)) * info.height - 0.5, x0 = Math.floor(x), y0 = Math.floor(y), fx = x - x0, fy = y - y0, W = info.width, H = info.height, o = [0, 0, 0];
      for (const [dx, dy, w] of [[0, 0, (1 - fx) * (1 - fy)], [1, 0, fx * (1 - fy)], [0, 1, (1 - fx) * fy], [1, 1, fx * fy]]) { const i = ((((y0 + dy) % H + H) % H) * W + ((x0 + dx) % W + W) % W) * 3; for (let k = 0; k < 3; k++) o[k] += lin[i + k] * w; }
      return o; } };
}

/** One 4-way split of every triangle: gives a coat pattern enough vertices to be baked into. */
function subdivide(v, idx) {
  const mid = new Map(), out = [];
  const m = (a, b) => { const k = a < b ? a * 1e6 + b : b * 1e6 + a; let i = mid.get(k); if (i === undefined) { i = v.length; const A = v[a], B = v[b], avg = (p, q) => p.map((x, j) => (x + q[j]) / 2); v.push({ ...A, p: avg(A.p, B.p), n: avg(A.n, B.n), uv: avg(A.uv, B.uv), c: avg(A.c, B.c) }); mid.set(k, i); } return i; };
  for (let i = 0; i < idx.length; i += 3) { const [a, b, c] = idx.slice(i, i + 3), ab = m(a, b), bc = m(b, c), ca = m(c, a); out.push(a, ab, ca, ab, b, bc, ca, bc, c, ab, bc, ca); }
  return out;
}

async function convert(name, job) {
  const src = await io.read(path.join(SRC, job.src + '.glb')); const root = src.getRoot();
  const nodes = root.listNodes(); const parent = new Map(); for (const n of nodes) for (const c of n.listChildren()) parent.set(c, n);
  const rest = new Map(nodes.map((n) => [n, { t: n.getTranslation(), r: n.getRotation(), s: n.getScale() }]));
  const world = (pose) => { const W = new Map(); const f = (n) => { if (W.has(n)) return W.get(n); const p = pose.get(n) || rest.get(n); const L = trs(p.t, p.r, p.s), P = parent.get(n); const m = P ? mul(f(P), L) : L; W.set(n, m); return m; }; nodes.forEach(f); return W; };
  const W0 = world(rest);
  const skin = root.listSkins()[0];
  const joints = skin ? skin.listJoints() : nodes.filter((n) => n.getMesh());
  // Rigid models keep the neck on the body, so the head alone could only nod. Give them a Neck joint at the
  // front-leg line: body vertices follow it with a smooth weight and the head hangs off it.
  let neck = null;
  if (!skin && job.graze === 'head') {
    const f = (k) => nodes.find((n) => n.getName() === k), head = f('Head'), body = joints[0], hp = W0.get(head).slice(12, 15), lp = W0.get(f('Leg_FL')).slice(12, 15);
    const base = [0, lp[1] + (hp[1] - lp[1]) * 0.12, Math.min(lp[2], hp[2] - 0.12)], ax = hp.map((x, i) => x - base[i]), L2 = ax.reduce((a, x) => a + x * x, 0);
    const n = src.createNode('Neck'); const iB = inv(W0.get(body)); n.setTranslation(pt(iB, base)); body.addChild(n); body.removeChild(head); n.addChild(head);
    n.setRotation([0, 0, 0, 1]); head.setMatrix(mul(inv(mul(W0.get(body), trs(n.getTranslation(), [0, 0, 0, 1], [1, 1, 1]))), W0.get(head)));
    nodes.push(n); parent.set(n, body); parent.set(head, n); rest.set(n, { t: n.getTranslation(), r: [0, 0, 0, 1], s: [1, 1, 1] }); joints.push(n);
    const old = rest.get(head); rest.set(head, { t: head.getTranslation(), r: head.getRotation(), s: head.getScale() });
    W0.clear(); for (const [k, v] of world(rest)) W0.set(k, v);
    neck = { n, i: joints.length - 1, head, shift: n.getTranslation(), old, w: (p) => { const t = p.reduce((a, x, i) => a + (x - base[i]) * ax[i], 0) / L2; const u = Math.min(1, Math.max(0, (t + 0.05) / 0.75)); return u * u * (3 - 2 * u); } };
  }

  // dominant tiled map = the grain texture kept at runtime
  const px = new Map(); for (const m of root.listMaterials()) { const t = m.getBaseColorTexture(); if (t && !px.has(t)) px.set(t, await pixels(t)); }
  const use = new Map(); const prims = [];
  for (const n of nodes) { const mesh = n.getMesh(); if (!mesh) continue; for (const p of mesh.listPrimitives()) { const mat = p.getMaterial(); if (job.drop?.test(mat.getName())) continue; prims.push({ n, p, mat }); } }
  const unique = (p, mat) => { if (!mat.getBaseColorTexture()) return false; if (/^(Coat_|Eye_)/.test(mat.getName())) return true; const uv = p.getAttribute('TEXCOORD_0'); const a = uv.getMin([]), b = uv.getMax([]); return a[0] > -0.01 && a[1] > -0.01 && b[0] < 1.01 && b[1] < 1.01 && !mat.getNormalTexture(); };
  for (const { p, mat } of prims) if (mat.getBaseColorTexture() && !unique(p, mat)) use.set(mat, (use.get(mat) || 0) + p.getIndices().getCount());
  const grainMat = [...use].sort((a, b) => b[1] - a[1])[0]?.[0];
  const gTex = grainMat?.getBaseColorTexture(), G = gTex && px.get(gTex);
  const gMax = G ? [0, 1, 2].map((k) => { let m = 0; for (let i = k; i < G.lin.length; i += 3) m = Math.max(m, G.lin[i]); return m; }) : [1, 1, 1];
  // UV that reads the grain texture's own mean, for parts that do not use it
  let flatUv = [0, 0]; if (G) { let best = 1e9; for (let y = 0; y < G.h; y++) for (let x = 0; x < G.w; x++) { const i = (y * G.w + x) * 3; const e = Math.abs(G.lin[i] - G.mean[0]) + Math.abs(G.lin[i + 1] - G.mean[1]) + Math.abs(G.lin[i + 2] - G.mean[2]); if (e < best) { best = e; flatUv = [(x + 0.5) / G.w, (y + 0.5) / G.h]; } } }

  const groups = new Map(); // simplified separately: rigid parts must not weld to each other
  for (const { n, p, mat } of prims) {
    const P = p.getAttribute('POSITION'), N = p.getAttribute('NORMAL'), U = p.getAttribute('TEXCOORD_0'), C = p.getAttribute('COLOR_0'), J = p.getAttribute('JOINTS_0'), Wt = p.getAttribute('WEIGHTS_0');
    const f = mat.getBaseColorFactor(), T = mat.getBaseColorTexture() && px.get(mat.getBaseColorTexture()), uniq = unique(p, mat), grain = T && T === G && !uniq, M = skin ? null : W0.get(n);
    let v = []; const e = [];
    for (let i = 0; i < P.getCount(); i++) {
      const pos = P.getElement(i, []), nor = N.getElement(i, []);
      v.push({ p: M ? pt(M, pos) : pos, n: M ? dir(M, nor) : nor, uv: U ? U.getElement(i, []).slice(0, 2) : [0, 0], c: C ? C.getElement(i, []).slice(0, 3) : [1, 1, 1], j: skin ? J.getElement(i, []) : [joints.indexOf(n), 0, 0, 0], w: skin ? Wt.getElement(i, []) : [1, 0, 0, 0] });
      const q = v[i]; if (neck && n === joints[0]) { const w = neck.w(q.p); q.j = [0, neck.i, 0, 0]; q.w = [1 - w, w, 0, 0]; }
    }
    if (job.horns && /^Horn/.test(mat.getName())) { const y0 = Math.min(...v.map((q) => q.p[1])); for (const q of v) { q.p = [q.p[0] * job.horns[0], y0 + (q.p[1] - y0) * job.horns[1], q.p[2]]; } }
    let idx = Array.from(p.getIndices().getArray());
    if (uniq && /^Coat_/.test(mat.getName())) { idx = subdivide(v, idx); idx = subdivide(v, idx); }
    for (const q of v) {
      const t = uniq ? T.at(q.uv[0], q.uv[1]) : T ? (grain ? gMax : T.mean) : [1, 1, 1];
      const k = grain ? [1, 1, 1] : G ? [0, 1, 2].map((c) => gMax[c] / Math.max(1e-4, G.mean[c])) : [1, 1, 1]; // non-grain parts read the mean texel
      q.c = q.c.map((c, i) => Math.min(1, c * f[i] * t[i] * k[i]));
      if (job.desat) { const l = 0.2126 * q.c[0] + 0.7152 * q.c[1] + 0.0722 * q.c[2]; q.c = q.c.map((c) => Math.min(1, (c + (l - c) * job.desat) * job.gain)); }
      if (!grain) q.uv = flatUv;
    }
    const small = /^(Eye|Nose|Inner|Horn|Tusk|Hoof_|Sole|Lash)/.test(mat.getName()), hair = /^(Hair|Fur_Mane)/.test(mat.getName()); const key = hair ? `hair:${n.getName()}` : small ? `small:${n.getName()}` : skin ? 'all' : n.getName(); const g = groups.get(key) || { v: [], i: [], small, hair }; const base = g.v.length;
    for (const q of v) g.v.push(q); for (const i of idx) g.i.push(i + base); groups.set(key, g);
  }

  const total = [...groups.values()].reduce((s, g) => s + g.i.length / 3, 0);
  const lod = (target) => {
    const V = [], I = [];
    const body = [...groups.values()].filter((g) => !g.hair && !g.small).reduce((s, g) => s + g.i.length / 3, 0); // hair and small parts are budgeted apart
    for (const g of groups.values()) {
      const nv = g.v.length, pos = new Float32Array(nv * 3), at = new Float32Array(nv * 6);
      g.v.forEach((q, i) => { pos.set(q.p, i * 3); at.set(q.n, i * 6); at.set(q.c.map(l2s), i * 6 + 3); });
      // weld identical vertices so material borders do not read as open edges
      const map = new Map(), re = new Uint32Array(nv); for (let i = 0; i < nv; i++) { const q = g.v[i], k = [...q.p, ...q.n].map((x) => x.toFixed(4)).join() + q.c.map((x) => x.toFixed(2)) + q.uv.map((x) => x.toFixed(3)); if (!map.has(k)) map.set(k, i); re[i] = map.get(k); }
      let idx = Uint32Array.from(g.i, (i) => re[i]); const k = Math.min(1, target * (g.hair ? 0.25 : 0.75) / (g.hair ? total - body : body)); const sloppy = g.hair && target < 3000; const want = Math.round(Math.max(Math.min(g.i.length / 3, skin || g.small ? 12 : 48), g.i.length / 3 * (g.small ? Math.min(1, Math.max(k, target > 3000 ? 0.3 : 0.12)) : k))) * 3;
      if (want < idx.length) { const cw = 0.9;
        let [r] = MeshoptSimplifier.simplifyWithAttributes(idx, pos, 3, at, 6, [0.25, 0.25, 0.25, cw, cw, cw], null, want, 1, []);
        if (sloppy && r.length > want * 1.3) { const [s] = MeshoptSimplifier.simplifySloppy(r, pos, 3, null, want, 1); if (s.length) r = s; }
        idx = r; }
      const used = new Map(); for (const i of idx) { if (!used.has(i)) { used.set(i, V.length); V.push(g.v[i]); } I.push(used.get(i)); }
    }
    return { V, I };
  };

  // ---- clips -------------------------------------------------------------------------------------
  const sampler = (clip) => { // → (time) => pose Map
    const ch = clip.listChannels().map((c) => { const s = c.getSampler(); return { n: c.getTargetNode(), p: c.getTargetPath(), t: s.getInput().getArray(), o: s.getOutput(), step: s.getInterpolation() === 'STEP' }; });
    const dur = Math.max(...ch.map((c) => c.t[c.t.length - 1]));
    return { dur, at(time) { const pose = new Map(nodes.map((n) => [n, { ...rest.get(n) }])); for (const c of ch) { const off = neck && c.n === neck.head && c.p === 'translation' ? neck.shift : null; let i = 0; while (i < c.t.length - 2 && c.t[i + 1] < time) i++; const j = Math.min(c.t.length - 1, i + 1), u = c.step || j === i ? 0 : Math.min(1, Math.max(0, (time - c.t[i]) / (c.t[j] - c.t[i]))); const a = c.o.getElement(i, []), b = c.o.getElement(j, []); const q = pose.get(c.n); if (c.p === 'rotation') q.r = nlerp(a, b, u); else if (c.p === 'translation') q.t = a.map((x, k) => x + (b[k] - x) * u - (off ? off[k] : 0)); else if (c.p === 'scale') q.s = a.map((x, k) => x + (b[k] - x) * u); } return pose; } }; };
  const clips = {}; for (const c of root.listAnimations()) if (job.clips[c.getName()]) clips[job.clips[c.getName()]] = sampler(c);
  if (!skin) {
    const by = (s) => nodes.find((n) => n.getName() === s), head = by('Head'), trunk = by('Trunk'), body = joints[0], idle = clips.Idle;
    const rot = (pose, n, r) => { if (n) { const q = pose.get(n); q.r = qmul(q.r, qx(r)); } };
    const verts = (n) => (groups.get(n.getName())?.v || []).filter((_, i) => i % 7 === 0).map((q) => pt(inv(W0.get(n)), q.p));
    const H = Math.max(...[...groups.values()].flatMap((g) => g.v.filter((_, i) => i % 11 === 0).map((q) => q.p[1])));
    const lowest = (n, pose) => { const M = world(pose).get(n); return Math.min(...verts(n).map((p) => pt(M, p)[1])); };
    // graze: bend the neck joint down (the head levels out against it, muzzle down and forward) until the muzzle is at the grass
    let ang = 0; const tip = (p, k) => { if (neck) { rot(p, neck.n, ang * k); rot(p, head, (Math.min(ang, 0.7) - ang) * k); } else rot(p, head, ang * k); };
    if (neck) for (; ang < 1.9; ang += 0.03) { const p = idle.at(0); tip(p, 1); if (lowest(head, p) < H * 0.02) break; } else ang = 0.16;
    const eat = (bob, extra) => ({ dur: 4, at(t) { const p = idle.at(t); tip(p, 1); rot(p, head, 0.05 * Math.sin(t * Math.PI * bob)); if (trunk) rot(p, trunk, extra + 0.22 * Math.sin(t * Math.PI / 2)); return p; } });
    clips.Eat = eat(1.5, 0.05); clips.Drink = eat(0.5, -0.1);
    // rest: lower the body to its belly, fold each two-part leg under it
    const legs = ['FL', 'FR', 'HL', 'HR'].map((k) => [by('Leg_' + k), by('Shin_' + k), k[0]]);
    const bv = groups.get(body.getName()).v.map((q) => q.p[1]); bv.sort((a, b) => a - b); const belly = bv[Math.floor(bv.length * 0.02)];
    const F = job.rest === 'sphinx' ? [0.35, -1.85] : [-1.25, 2.45];
    clips.Rest = { dur: 6, at(t) { const p = idle.at(t); if (job.rest === 'stand') { rot(p, head, 0.12); return p; } const q = p.get(body); const sc = W0.get(body)[5]; q.t = [q.t[0], q.t[1] - (belly - 0.02 * H) * (parent.get(body) ? 1 / sc : 1), q.t[2]]; for (const [l, s, k] of legs) { const L = p.get(l), Sh = p.get(s); L.r = qmul(rest.get(l).r, qx(k === 'F' ? F[0] : -0.7)); Sh.r = qmul(rest.get(s).r, qx(k === 'F' ? F[1] : 2.2)); } return p; } };
    console.log(`  graze angle ${(ang * 57.3).toFixed(0)} deg, belly ${belly.toFixed(2)} of ${H.toFixed(2)} m`);
  }

  // ---- write ---------------------------------------------------------------------------------------
  const doc = new Document(); const buf = doc.createBuffer(); const R = doc.getRoot(); R.getAsset().copyright = root.getAsset().copyright + ' — modified for SimSafari: merged, simplified, extra clips'; R.getAsset().generator = 'SimSafari tools/convert-animals.mjs';
  const mat = doc.createMaterial('coat').setRoughnessFactor(0.85).setMetallicFactor(0);
  if (G) { const o = Buffer.alloc(G.data.length); for (let i = 0; i < o.length; i++) o[i] = Math.round(l2s(Math.min(1, G.lin[i] / gMax[i % 3])) * 255);
    mat.setBaseColorTexture(doc.createTexture('grain').setImage(await sharp(o, { raw: { width: G.w, height: G.h, channels: 3 } }).resize(256, 256).jpeg({ quality: 88 }).toBuffer()).setMimeType('image/jpeg'));
    const nt = grainMat.getNormalTexture(); if (nt) { mat.setNormalTexture(doc.createTexture('grain-n').setImage(await sharp(Buffer.from(nt.getImage())).removeAlpha().resize(256, 256).jpeg({ quality: 90 }).toBuffer()).setMimeType('image/jpeg')); mat.setNormalScale(grainMat.getNormalScale()); }
    for (const i of [mat.getBaseColorTextureInfo(), mat.getNormalTextureInfo()]) i?.setWrapS(10497).setWrapT(10497); }
  const acc = (arr, type, norm) => doc.createAccessor().setArray(arr).setType(type).setNormalized(!!norm).setBuffer(buf);
  const JN = joints.map((j) => doc.createNode(j.getName())); const jp = (j) => { let p = parent.get(j); while (p && !joints.includes(p)) p = parent.get(p); return p; };
  const sceneN = doc.createScene('s'); const arm = doc.createNode('rig'); sceneN.addChild(arm); joints.forEach((j, i) => { const p = jp(j); (p ? JN[joints.indexOf(p)] : arm).addChild(JN[i]); });
  const ibmOf = skin ? (() => { const a = skin.getInverseBindMatrices(); return (i) => a.getElement(i, []); })() : (i) => inv(W0.get(joints[i]));
  const sk = doc.createSkin('skin').setInverseBindMatrices(acc(new Float32Array(joints.flatMap((_, i) => ibmOf(i))), 'MAT4')); JN.forEach((n) => sk.addJoint(n)); sk.setSkeleton(JN[0]);
  const local = (pose) => { const Wp = world(pose); return joints.map((j) => { const p = jp(j); return p ? mul(inv(Wp.get(p)), Wp.get(j)) : Wp.get(j); }); };
  const setM = (n, m) => n.setMatrix(m); local(rest).forEach((m, i) => setM(JN[i], m));
  for (const [clip, s] of Object.entries(clips)) {
    const frames = Math.max(2, Math.round(s.dur * FPS) + 1), T = new Float32Array(frames), tr = JN.map(() => new Float32Array(frames * 3)), ro = JN.map(() => new Float32Array(frames * 4)); const tmp = doc.createNode('t');
    for (let f = 0; f < frames; f++) { T[f] = (f / (frames - 1)) * s.dur; local(s.at(T[f])).forEach((m, i) => { tmp.setMatrix(m); tr[i].set(tmp.getTranslation(), f * 3); let q = tmp.getRotation(); if (f && q.reduce((a, x, k) => a + x * ro[i][(f - 1) * 4 + k], 0) < 0) q = q.map((x) => -x); ro[i].set(q, f * 4); }); }
    tmp.dispose(); const A = doc.createAnimation(clip), inA = acc(T, 'SCALAR');
    JN.forEach((n, i) => { const still = (a, k) => { for (let f = 1; f < frames; f++) for (let c = 0; c < k; c++) if (Math.abs(a[f * k + c] - a[c]) > 1e-4) return false; return true; };
      for (const [arr, k, type, pth] of [[tr[i], 3, 'VEC3', 'translation'], [ro[i], 4, 'VEC4', 'rotation']]) { const st = still(arr, k); const smp = doc.createAnimationSampler().setInput(st ? acc(new Float32Array([0, s.dur]), 'SCALAR') : inA).setOutput(acc(st ? new Float32Array([...arr.slice(0, k), ...arr.slice(0, k)]) : arr, type)); A.addSampler(smp).addChannel(doc.createAnimationChannel().setSampler(smp).setTargetNode(n).setTargetPath(pth)); } });
  }
  const counts = {};
  for (const [nm, tgt] of [['near', NEAR], ['far', FAR]]) { const { V, I } = lod(nm === 'near' ? job.near || tgt : tgt); counts[nm] = I.length / 3;
    const p = doc.createPrimitive().setMaterial(mat).setIndices(acc(V.length < 65536 ? new Uint16Array(I) : new Uint32Array(I), 'SCALAR'))
      .setAttribute('POSITION', acc(new Float32Array(V.flatMap((q) => q.p)), 'VEC3')).setAttribute('NORMAL', acc(new Int8Array(V.flatMap((q) => { const l = Math.hypot(...q.n) || 1; return q.n.map((x) => Math.round(x / l * 127)); })), 'VEC3', true))
      .setAttribute('TEXCOORD_0', acc(new Float32Array(V.flatMap((q) => q.uv)), 'VEC2')).setAttribute('COLOR_0', acc(new Uint16Array(V.flatMap((q) => q.c.map((x) => Math.round(x * 65535)))), 'VEC3', true))
      .setAttribute('JOINTS_0', acc(new Uint8Array(V.flatMap((q) => q.j)), 'VEC4')).setAttribute('WEIGHTS_0', acc(new Float32Array(V.flatMap((q) => { const s = q.w.reduce((a, b) => a + b, 0) || 1; return q.w.map((x) => x / s); })), 'VEC4'));
    sceneN.addChild(doc.createNode(nm).setMesh(doc.createMesh(nm).addPrimitive(p)).setSkin(sk)); }
  fs.mkdirSync(OUT, { recursive: true }); const file = path.join(OUT, name + '.glb'); await io.write(file, doc);
  console.log(`${name}: ${total | 0} → near ${counts.near}, far ${counts.far} tris, ${joints.length} joints, ${Object.keys(clips).join('/')}, ${(fs.statSync(file).size / 1024) | 0} KB`);
}
for (const [n, j] of Object.entries(JOBS)) if (!ONLY || ONLY.includes(n)) { try { await convert(n, j); } catch (e) { console.error(n, 'FAILED', e.stack.split('\n').slice(0, 4).join('\n')); } }
