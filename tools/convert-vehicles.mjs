// Turns the vinish.dev 4x4 / minibus / pickup models (88k-181k triangles, ~60 materials) into light game
// models: public/assets/models/vinish-vehicles/{safari,ranger,minibus,service,wheel}.glb. Offline tool:
//   mkdir /tmp/conv && cd /tmp/conv && npm i @gltf-transform/core @gltf-transform/extensions meshoptimizer
//   cp <repo>/tools/convert-vehicles.mjs . && node convert-vehicles.mjs <dir with v-*.glb> <out dir>
// Each body is one node per material bucket — paint (tinted at runtime), trim, metal, glass — with the source
// colours baked into vertex colours (linear). Wheels are cut off: all kinds share one wheel (tyre + rim),
// normalised to unit radius and width. Models are mirrored in x to right-hand drive (southern Africa).
// `safari` is an open game viewer: the work pickup cut off at the door line, with three tiered rows of seats,
// grab rails and a low windscreen added here. `guest` is the casual man seated by posing his skeleton.
// A third argument limits the run: node convert-vehicles.mjs <src> <out> safari,guest
import { NodeIO, Document } from '@gltf-transform/core';
import { ALL_EXTENSIONS } from '@gltf-transform/extensions';
import { MeshoptSimplifier, MeshoptDecoder } from 'meshoptimizer';
import path from 'node:path';
import fs from 'node:fs';
const [SRC, OUT, ONLY] = process.argv.slice(2);
const want = (n) => !ONLY || ONLY.split(',').includes(n);
const JOBS = { safari: ['v-work-pickup', 9000], ranger: ['v-ranger-4x4', 11000], minibus: ['v-minibus', 9000], service: ['v-work-pickup', 10000] };
// mechanical parts under the body and hairline gaps: invisible at game distance, expensive in triangles
const DROP = /^(Gap|Spring|Damper|Pad|Caliper|Disc|Axle|Exhaust|Bolt|Belt|Pedal|Speaker|Carpet|Wiper|Handle_Cup|Lens$|Lens_Red|LED|Lamp_Wall|Screen|Nut|Hub|Drum|Seal)/;
const INSIDE = /^(Seat|Headliner|Trim|Skin|Lining|Floor|Dash)/;
const METAL = /^(Chrome|Alu|Satin|Steel|Cast|Mirror$|Lamp_Chrome|Rim_Alu|Alloy|Grab)/;
await Promise.all([MeshoptSimplifier.ready, MeshoptDecoder.ready]);
const io = new NodeIO().registerExtensions(ALL_EXTENSIONS).registerDependencies({ 'meshopt.decoder': MeshoptDecoder });
let sharp = null; try { sharp = (await import('sharp')).default; } catch { /* texture means fall back to grey */ }
const s2l = (c) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);
const means = new Map();
async function colour(mat) {
  if (/^Mesh_Square/.test(mat.getName())) return [0.012, 0.012, 0.013];
  const f = mat.getBaseColorFactor(), t = mat.getBaseColorTexture(); if (!t) return f.slice(0, 3);
  if (!means.has(t)) { let m = [0.05, 0.05, 0.05]; if (sharp) { const d = await sharp(Buffer.from(t.getImage())).removeAlpha().resize(16, 16).raw().toBuffer(); m = [0, 0, 0]; for (let i = 0; i < d.length; i++) m[i % 3] += s2l(d[i] / 255) / 256; } means.set(t, m); }
  return means.get(t).map((x, k) => x * f[k]);
}
/** Append a triangle, keeping only the part below y = top. */
function cutTri(g, a, b, c, top) {
  const y = (i) => g.P[i * 3 + 1], T = [a, b, c]; if (T.every((i) => y(i) <= top)) { g.I.push(a, b, c); return; } if (T.every((i) => y(i) >= top)) return;
  const out = [];
  for (let k = 0; k < 3; k++) {
    const i = T[k], j = T[(k + 1) % 3]; if (y(i) <= top) out.push(i);
    if ((y(i) <= top) !== (y(j) <= top)) { const t = (top - y(i)) / (y(j) - y(i)); for (const A of [g.P, g.N, g.C]) for (let q = 0; q < 3; q++) A.push(A[i * 3 + q] + (A[j * 3 + q] - A[i * 3 + q]) * t); out.push(g.P.length / 3 - 1); }
  }
  for (let k = 1; k + 1 < out.length; k++) g.I.push(out[0], out[k], out[k + 1]);
}
/** Gather triangles per bucket: { name: { P, N, C } } (indexed). */
async function collect(doc, pick, bucketOf, clip = null) {
  const B = {};
  for (const n of doc.getRoot().listNodes()) {
    const mesh = n.getMesh(); if (!mesh || !pick(n.getName())) continue; const M = n.getWorldMatrix();
    for (const p of mesh.listPrimitives()) {
      const mat = p.getMaterial(), name = mat.getName(), b = bucketOf(name, mat); if (!b) continue;
      const g = B[b] || (B[b] = { P: [], N: [], C: [], I: [] }), base = g.P.length / 3, P = p.getAttribute('POSITION'), N = p.getAttribute('NORMAL'), c = b === 'paint' ? [1, 1, 1] : await colour(mat), a = [];
      for (let i = 0; i < P.getCount(); i++) { P.getElement(i, a); g.P.push(-(M[0] * a[0] + M[4] * a[1] + M[8] * a[2] + M[12]), M[1] * a[0] + M[5] * a[1] + M[9] * a[2] + M[13], M[2] * a[0] + M[6] * a[1] + M[10] * a[2] + M[14]); N.getElement(i, a); g.N.push(-(M[0] * a[0] + M[4] * a[1] + M[8] * a[2]), M[1] * a[0] + M[5] * a[1] + M[9] * a[2], M[2] * a[0] + M[6] * a[1] + M[10] * a[2]); g.C.push(...c); }
      const I = p.getIndices().getArray(), top = clip ? clip(name, n.getName()) : Infinity;
      for (let i = 0; i < I.length; i += 3) cutTri(g, base + I[i], base + I[i + 2], base + I[i + 1], top);   // mirrored → flip winding
    }
  }
  return B;
}
function simplify(g, want, opts = ['Prune']) {
  const P = Float32Array.from(g.P), nv = P.length / 3, at = new Float32Array(nv * 6); for (let i = 0; i < nv; i++) at.set([g.N[i * 3], g.N[i * 3 + 1], g.N[i * 3 + 2], g.C[i * 3], g.C[i * 3 + 1], g.C[i * 3 + 2]], i * 6);
  const map = new Map(), re = new Uint32Array(nv); for (let i = 0; i < nv; i++) { const k = [P[i * 3], P[i * 3 + 1], P[i * 3 + 2]].map((x) => x.toFixed(4)).join() + [0, 1, 2].map((j) => g.N[i * 3 + j].toFixed(2)).join() + g.C[i * 3].toFixed(2); if (!map.has(k)) map.set(k, i); re[i] = map.get(k); }
  let I = Uint32Array.from(g.I, (i) => re[i]);
  if (I.length > want * 3) { let [r] = MeshoptSimplifier.simplifyWithAttributes(I, P, 3, at, 6, [0.3, 0.3, 0.3, 0.4, 0.4, 0.4], null, want * 3, 1, opts); if (r.length > want * 3 * 1.7) { const [q] = MeshoptSimplifier.simplifySloppy(r, P, 3, null, want * 3, 1); if (q.length) r = q; } I = r; }
  const m = new Map(), v = []; const idx = Array.from(I, (i) => { if (!m.has(i)) { m.set(i, v.length); v.push(i); } return m.get(i); });
  const f = (A) => Float32Array.from(v.flatMap((i) => [A[i * 3], A[i * 3 + 1], A[i * 3 + 2]])); return { P: f(P), N: f(g.N), C: f(g.C), I: Uint32Array.from(idx) };
}
const join = (a, b) => (b ? { P: Float32Array.from([...a.P, ...b.P]), N: Float32Array.from([...a.N, ...b.N]), C: Float32Array.from([...a.C, ...b.C]), I: Uint32Array.from([...a.I, ...Array.from(b.I, (i) => i + a.P.length / 3)]) } : a);
async function write(name, parts, copyright, xf = null) {
  const doc = new Document(), buf = doc.createBuffer(), sc = doc.createScene('s'); doc.getRoot().getAsset().copyright = copyright + ' — modified for SimSafari: merged, simplified, mirrored to right-hand drive';
  const acc = (a, t, n) => doc.createAccessor().setArray(a).setType(t).setNormalized(!!n).setBuffer(buf); const out = [];
  for (const [k, g] of Object.entries(parts)) { if (xf) xf(g); out.push(k + ' ' + g.I.length / 3);
    const p = doc.createPrimitive().setIndices(acc(g.P.length / 3 < 65536 ? Uint16Array.from(g.I) : g.I, 'SCALAR')).setAttribute('POSITION', acc(g.P, 'VEC3')).setAttribute('NORMAL', acc(Int8Array.from(g.N, (x) => Math.round(Math.max(-1, Math.min(1, x)) * 127)), 'VEC3', true)).setAttribute('COLOR_0', acc(Uint16Array.from(g.C, (x) => Math.round(Math.min(1, x) * 65535)), 'VEC3', true));
    sc.addChild(doc.createNode(k).setMesh(doc.createMesh(k).addPrimitive(p))); }
  const f = path.join(OUT, name + '.glb'); await io.write(f, doc); console.log(name, out.join(', '), 'tris', (fs.statSync(f).size / 1024 | 0) + ' KB');
}
/** Road dust settling on the lower body. */
function dust(g, k) { for (let i = 0; i < g.P.length; i += 3) { const y = g.P[i + 1], t = k * Math.min(1, Math.max(0, (1.05 - y) / 0.8)); const d = k > 0.5 ? [0.62, 0.52, 0.38] : [0.16, 0.115, 0.07]; for (let j = 0; j < 3; j++) g.C[i + j] += (d[j] - g.C[i + j]) * t; } }
/** Small solids for the parts no source model has. Every builder appends to { P, N, C, I }. */
const solid = () => ({ P: [], N: [], C: [], I: [] });
function face(g, pts, n, c) { const b = g.P.length / 3; for (const p of pts) { g.P.push(...p); g.N.push(...n); g.C.push(...c); } for (let k = 1; k + 1 < pts.length; k++) g.I.push(b, b + k, b + k + 1); }
function box(g, [x, y, z], [w, h, d], c) {
  const a = w / 2, b = h / 2, e = d / 2, q = (s) => s.map(([i, j, k]) => [x + i * a, y + j * b, z + k * e]);
  face(g, q([[1, -1, 1], [1, -1, -1], [1, 1, -1], [1, 1, 1]]), [1, 0, 0], c); face(g, q([[-1, -1, -1], [-1, -1, 1], [-1, 1, 1], [-1, 1, -1]]), [-1, 0, 0], c);
  face(g, q([[-1, 1, 1], [1, 1, 1], [1, 1, -1], [-1, 1, -1]]), [0, 1, 0], c); face(g, q([[-1, -1, -1], [1, -1, -1], [1, -1, 1], [-1, -1, 1]]), [0, -1, 0], c);
  face(g, q([[-1, -1, 1], [1, -1, 1], [1, 1, 1], [-1, 1, 1]]), [0, 0, 1], c); face(g, q([[1, -1, -1], [-1, -1, -1], [-1, 1, -1], [1, 1, -1]]), [0, 0, -1], c);
}
const sub = (a, b) => a.map((v, i) => v - b[i]), unit = (a) => { const l = Math.hypot(...a) || 1; return a.map((v) => v / l); }, cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
function tube(g, a, b, r, c, sides = 7) {
  const d = unit(sub(b, a)), u = unit(cross(Math.abs(d[1]) > 0.9 ? [1, 0, 0] : [0, 1, 0], d)), v = cross(d, u), o = g.P.length / 3;
  for (let i = 0; i <= sides; i++) { const t = (i / sides) * Math.PI * 2, n = u.map((x, k) => x * Math.cos(t) + v[k] * Math.sin(t)); for (const p of [a, b]) { g.P.push(...p.map((x, k) => x + n[k] * r)); g.N.push(...n); g.C.push(...c); } }
  for (let i = 0; i < sides; i++) { const k = o + i * 2; g.I.push(k, k + 2, k + 3, k, k + 3, k + 1); }
}
/** Cushion: rounded cross-section (h x d, tipped back by `tilt`) extruded over width w. */
function pad(g, [x, y, z], [w, h, d], tilt, c) {
  const r = Math.min(h, d) * 0.45, ring = [], ct = Math.cos(tilt), st = Math.sin(tilt);
  for (const [sy, sz, a0] of [[1, 1, 0], [1, -1, 1], [-1, -1, 2], [-1, 1, 3]]) for (let i = 0; i < 3; i++) { const t = (a0 + i / 2) * Math.PI / 2, n = [Math.sin(t), Math.cos(t)]; ring.push([sy * (h / 2 - r) + n[0] * r, sz * (d / 2 - r) + n[1] * r, n[0], n[1]]); }
  const turn = (a, b) => [a * ct + b * st, -a * st + b * ct], o = g.P.length / 3, m = ring.length, e = 0.03;
  // four stations across: the two outer ones are pulled in so the ends are soft
  for (const [px, k, nx] of [[-w / 2, 0.8, -0.8], [-w / 2 + e, 1, -0.15], [w / 2 - e, 1, 0.15], [w / 2, 0.8, 0.8]]) for (const q of ring) { const [a, b] = turn(q[0] * k, q[1] * k), [na, nb] = turn(q[2], q[3]); g.P.push(x + px, y + a, z + b); g.N.push(...unit([nx, na, nb])); g.C.push(...c); }
  for (let s = 0; s < 3; s++) for (let i = 0; i < m; i++) { const a = o + s * m + i, b = o + s * m + (i + 1) % m; g.I.push(a, a + m, b, b, a + m, b + m); }
  for (let i = 1; i + 1 < m; i++) { g.I.push(o, o + i, o + i + 1); const q = o + 3 * m; g.I.push(q, q + i + 1, q + i); }
}
/** Every hand-built triangle must face the way its normals point. */
function orient(g) { for (let i = 0; i < g.I.length; i += 3) { const v = [0, 1, 2].map((k) => g.P.slice(g.I[i + k] * 3, g.I[i + k] * 3 + 3)), f = cross(sub(v[1], v[0]), sub(v[2], v[0])), n = g.N.slice(g.I[i] * 3, g.I[i] * 3 + 3); if (f[0] * n[0] + f[1] * n[1] + f[2] * n[2] < 0) [g.I[i + 1], g.I[i + 2]] = [g.I[i + 2], g.I[i + 1]]; } return { P: Float32Array.from(g.P), N: Float32Array.from(g.N), C: Float32Array.from(g.C), I: Uint32Array.from(g.I) }; }

const DOOR = 1.19;                                   // cut height: door tops, just above the bonnet
/** Game-viewer fittings. Row i seats guests at z = ROWS[i][0] with the cushion top at ROWS[i][1] (see models.js). */
const ROWS = [[-0.98, 1.17, 3], [-1.76, 1.37, 3], [-2.54, 1.57, 2]];
function gameViewer() {
  const trim = solid(), paint = solid(), metal = solid(), glass = solid();
  const canvas = [0.20, 0.155, 0.095], seam = [0.055, 0.042, 0.028], black = [0.018, 0.018, 0.018], deck = [0.035, 0.034, 0.032], W = [1, 1, 1];
  ROWS.forEach(([z, top, n], i) => {
    const floor = top - 0.45, w = n === 3 ? 0.50 : 0.60;
    if (i) box(trim, [0, (0.66 + floor) / 2, z + 0.06], [1.58, floor - 0.66, 0.78], deck);
    box(paint, [0, (floor + top - 0.12) / 2, z - 0.03], [n * (w + 0.02) - 0.06, top - 0.12 - floor, 0.38], W);
    for (let k = 0; k < n; k++) { const x = (k - (n - 1) / 2) * (w + 0.02);
      pad(trim, [x, top - 0.055, z + 0.02], [w, 0.13, 0.50], -0.05, canvas); pad(trim, [x, top + 0.27, z - 0.27], [w, 0.54, 0.11], -0.14, canvas); box(trim, [x, top + 0.27, z - 0.335], [w * 0.7, 0.40, 0.012], seam); }
    const y = top + 0.60, r = 0.79; tube(metal, [-r, y, z - 0.37], [r, y, z - 0.37], 0.021, black); for (const x of [-r, 0, r]) tube(metal, [x, Math.max(0.7, floor), z - 0.37], [x, y, z - 0.37], 0.019, black, 6);
  });
  for (const x of [-0.84, 0.84]) {                  // side rails climb with the rows; canvas door cards below them
    const p = [[x, 1.44, -0.56], [x, 1.62, -1.35], [x, 1.82, -2.13], [x, 1.96, -2.92]];
    for (let i = 0; i < 3; i++) tube(metal, p[i], p[i + 1], 0.021, black); for (const q of p) tube(metal, [x, 1.12, q[2]], q, 0.019, black, 6);
    tube(trim, [x * 1.045, DOOR + 0.005, 0.70], [x * 1.045, DOOR + 0.005, -0.50], 0.026, black);      // rubber coaming hides the cut
  }
  tube(trim, [-0.88, DOOR + 0.005, -0.50], [0.88, DOOR + 0.005, -0.50], 0.028, black); tube(trim, [-0.88, DOOR + 0.005, 0.72], [0.88, DOOR + 0.005, 0.72], 0.022, black);
  tube(metal, [-0.86, 1.52, -0.50], [0.86, 1.52, -0.50], 0.024, black); for (const x of [-0.86, 0.86]) tube(metal, [x, 1.15, -0.50], [x, 1.52, -0.50], 0.024, black);
  const a = [0.80, 1.17, 0.74], b = [0.74, 1.60, 0.50], m = ([x, y, z]) => [-x, y, z];                    // windscreen
  for (const [p, q] of [[a, b], [m(a), m(b)], [m(b), b], [m(a), a]]) tube(trim, p, q, 0.022, black); const n = unit([0, 0.24, 0.43]); face(glass, [m(a), a, b, m(b)], n, W); face(glass, [m(b), b, a, m(a)], n.map((v) => -v), W);
  for (const s of [-1, 1]) { box(trim, [s * 0.99, 0.50, -1.30], [0.16, 0.035, 0.55], black); tube(metal, [s * 0.93, 0.62, -1.05], [s * 1.03, 0.51, -1.05], 0.014, black, 5); tube(metal, [s * 0.93, 0.62, -1.55], [s * 1.03, 0.51, -1.55], 0.014, black, 5); }   // steps
  box(metal, [0, 0.86, -3.12], [0.10, 0.36, 0.12], black);                                                 // spare wheel bracket
  return { trim: orient(trim), paint: orient(paint), metal: orient(metal), glass: orient(glass) };
}
fs.mkdirSync(OUT, { recursive: true });
for (const [name, [file, budget]] of Object.entries(JOBS)) {
  if (!want(name)) continue; const open = name === 'safari';
  const doc = await io.read(path.join(SRC, file + '.glb')), cr = doc.getRoot().getAsset().copyright;
  const B = await collect(doc, (n) => !/^(Wheel_|Spare)/.test(n), (m) => (DROP.test(m) || (open && /^(Glass|Frit|Headliner|Tread_Plate|Bed_Liner)/.test(m)) ? null : /^Jerry/.test(m) ? 'cans' : /^(Paint_(Khaki|Rescue|White)|Livery)/.test(m) ? 'paint' : /^Glass/.test(m) ? 'glass' : METAL.test(m) ? 'metal' : open && /^Seat/.test(m) ? 'seats' : INSIDE.test(m) ? 'inside' : 'trim'), open ? (m, node) => (/^(Seat|Mirror$)/.test(m) || node === 'Steering_Wheel' ? Infinity : /^Plastic/.test(m) ? 1.42 : DOOR) : null);
  const share = { paint: 0.42, trim: 0.38, inside: 0.12, seats: 0.09, cans: 0.03, metal: 0.12, glass: 0.05 }, parts = {};
  for (const k of ['paint', 'trim', 'inside', 'seats', 'cans', 'metal', 'glass']) if (B[k]) parts[k] = simplify(B[k], Math.round(budget * share[k]), k === 'inside' ? ['Prune'] : []);
  parts.trim = join(join(join(parts.trim, parts.inside), parts.cans), parts.seats); for (const k of ['inside', 'cans', 'seats']) delete parts[k];
  if (open) for (const [k, g] of Object.entries(gameViewer())) parts[k] = parts[k] ? join(parts[k], g) : g;
  dust(parts.paint, 0.55); dust(parts.trim, 0.45); await write(name, parts, cr);
}
if (want('wheel')) {
  { const doc = await io.read(path.join(SRC, 'v-safari-4x4.glb')), cr = doc.getRoot().getAsset().copyright;
    const W = await collect(doc, (n) => n === 'Wheel_FL', (m) => (/^(Tyre$|Tread|Sidewall)/.test(m) ? 'tyre' : /^(Alloy|Cap|Dark)/.test(m) ? 'rim' : null));
    const parts2 = { tyre: simplify(W.tyre, 900, []), rim: simplify(W.rim, 900, []) }; const lo = [9, 9, 9], hi = [-9, -9, -9]; for (let i = 0; i < parts2.tyre.P.length; i++) { lo[i % 3] = Math.min(lo[i % 3], parts2.tyre.P[i]); hi[i % 3] = Math.max(hi[i % 3], parts2.tyre.P[i]); }
    const c = lo.map((x, i) => (x + hi[i]) / 2), r = (hi[1] - lo[1]) / 2, w = hi[0] - lo[0]; console.log('wheel r', r.toFixed(3), 'w', w.toFixed(3));
    await write('wheel', parts2, cr, (g) => { for (let i = 0; i < g.P.length; i += 3) { g.P[i] = (g.P[i] - c[0]) / w; g.P[i + 1] = (g.P[i + 1] - c[1]) / r; g.P[i + 2] = (g.P[i + 2] - c[2]) / r; for (let j = 0; j < 3; j++) g.C[i + j] = Math.max(g.C[i + j], g === parts2.tyre ? 0.022 : 0.06); } });
  }
}
// ---- seated guest: skin (face, hands, hair, trousers, shoes; tinted by skin tone) and clothing (shirt, hat; tinted by shirt colour)
if (want('guest')) {
  const doc = await io.read(path.join(SRC, 'v-casual-man.glb')), cr = doc.getRoot().getAsset().copyright, joints = doc.getRoot().listSkins()[0].listJoints();
  const J = joints.map((j) => ({ name: j.getName(), p: j.getWorldMatrix().slice(12, 15), up: joints.indexOf(j.getParentNode()) })), by = (n) => J.find((j) => j.name === n);
  const rx = (t) => (v) => [v[0], v[1] * Math.cos(t) - v[2] * Math.sin(t), v[1] * Math.sin(t) + v[2] * Math.cos(t)];
  /** Shortest turn taking direction a to b. */
  const aim = (a, b) => { a = unit(a); b = unit(b); const k = cross(a, b), c = a[0] * b[0] + a[1] * b[1] + a[2] * b[2], f = 1 / (1 + c); return (v) => { const d = k[0] * v[0] + k[1] * v[1] + k[2] * v[2], x = cross(k, v); return v.map((q, i) => q * c + x[i] + k[i] * d * f); }; };
  const dir = (a, b) => sub(by(b).p, by(a).p), lean = -0.10;
  const turn = { Hips: rx(lean), Spine: rx(lean), Chest: rx(lean * 0.6), Neck: rx(0), Head: rx(0.03) };
  for (const [s, k] of [['L', 1], ['R', -1]]) {
    turn['UpperLeg_' + s] = aim(dir('UpperLeg_' + s, 'LowerLeg_' + s), [0.13 * k, -0.06, 1]); turn['LowerLeg_' + s] = aim(dir('LowerLeg_' + s, 'Foot_' + s), [0.02 * k, -1, 0.10]); turn['Foot_' + s] = rx(0);
    turn['UpperArm_' + s] = aim(dir('UpperArm_' + s, 'LowerArm_' + s), [0.16 * k, -0.93, 0.34]); turn['LowerArm_' + s] = turn['Hand_' + s] = aim(dir('LowerArm_' + s, 'Hand_' + s), [-0.22 * k, -0.24, 0.95]);
  }
  for (const j of J) { j.R = turn[j.name]; const u = J[j.up]; j.q = u ? u.R(sub(j.p, u.p)).map((v, i) => v + u.q[i]) : j.p; }
  const G = { face: solid(), hair: solid(), arms: solid(), legs: solid(), shoes: solid(), shirt: solid() }, want3 = { face: 150, hair: 60, arms: 200, legs: 210, shoes: 60, shirt: 240 }, tex = new Map();
  const sample = async (mat, uv) => { const t = mat.getBaseColorTexture(); if (!t) return () => [1, 1, 1]; if (!tex.has(t)) { const { data, info } = await sharp(Buffer.from(t.getImage())).removeAlpha().resize(64, 64).raw().toBuffer({ resolveWithObject: true }); const m = [0, 0, 0]; for (let i = 0; i < data.length; i++) m[i % 3] += s2l(data[i] / 255) / (64 * 64); tex.set(t, { data, info, m }); } const { data, m } = tex.get(t), w = (x) => Math.min(63, Math.floor((((x % 1) + 1) % 1) * 64)); return (i) => { const a = uv.getElement(i, []), o = (w(a[1]) * 64 + w(a[0])) * 3; return [0, 1, 2].map((k) => s2l(data[o + k] / 255) / m[k]); }; };
  for (const n of doc.getRoot().listNodes()) { const mesh = n.getMesh(); if (!mesh) continue; const M = n.getWorldMatrix();
    for (const p of mesh.listPrimitives()) { const mat = p.getMaterial(), name = mat.getName(); if (/^(Steel|Strap)/.test(name)) continue;
      const g = G[/^Tee/.test(name) ? 'shirt' : /^Face/.test(name) ? 'face' : /^Hair/.test(name) ? 'hair' : /^Skin/.test(name) ? 'arms' : /^Denim/.test(name) ? 'legs' : 'shoes'], tone = /^Skin/.test(name) ? [1, 1, 1] : /^Face/.test(name) ? [1, 1, 1] : /^Hair/.test(name) ? [0.07, 0.07, 0.08] : /^Denim/.test(name) ? [0.42, 0.52, 0.62] : /^Tee/.test(name) ? [1, 1, 1] : [0.35, 0.36, 0.38];
      const A = (k) => p.getAttribute(k), P = A('POSITION'), N = A('NORMAL'), JO = A('JOINTS_0'), WE = A('WEIGHTS_0'), at = /^Face/.test(name) ? await sample(mat, A('TEXCOORD_0')) : () => [1, 1, 1], base = g.P.length / 3;
      for (let i = 0; i < P.getCount(); i++) { const a = P.getElement(i, []), b = N.getElement(i, []), w = WE.getElement(i, []), jj = JO.getElement(i, []), v = [0, 1, 2].map((r) => M[r] * a[0] + M[4 + r] * a[1] + M[8 + r] * a[2] + M[12 + r]), nn = [0, 1, 2].map((r) => M[r] * b[0] + M[4 + r] * b[1] + M[8 + r] * b[2]), o = [0, 0, 0], on = [0, 0, 0]; let ws = 0;
        for (let k = 0; k < 4; k++) { if (!w[k]) continue; ws += w[k]; const j = J[jj[k]], q = j.R(sub(v, j.p)), r = j.R(nn); for (let c = 0; c < 3; c++) { o[c] += w[k] * (q[c] + j.q[c]); on[c] += w[k] * r[c]; } }
        g.P.push(...o.map((x) => x / ws)); g.N.push(...unit(on)); g.C.push(...at(i).map((x, k) => Math.min(1.4, x) / 1.4 * tone[k])); }
      const I = p.getIndices().getArray(); for (const i of I) g.I.push(base + i); } }
  // bush hat: brim with a slight dip, crown
  const h = by('Head'), hat = solid(), cx = h.q[0], cy = h.q[1] + 0.105, cz = h.q[2] - 0.005, S = 14, prof = [[0.18, -0.012, 0, -1], [0.185, -0.004, 0.5, 0.8], [0.124, 0.012, 0.3, 0.95], [0.119, 0.02, 1, 0.1], [0.108, 0.088, 0.8, 0.6], [0.068, 0.112, 0.3, 0.95], [0.001, 0.106, 0, 1]];
  for (const [r, y, nr, ny] of prof) for (let i = 0; i < S; i++) { const t = (i / S) * Math.PI * 2, dip = r > 0.17 ? 0.016 * Math.cos(2 * t) : 0; hat.P.push(cx + Math.cos(t) * r, cy + y + dip, cz + Math.sin(t) * r * 1.1); hat.N.push(...unit([Math.cos(t) * nr, ny, Math.sin(t) * nr])); hat.C.push(...(r < 0.122 && y < 0.03 ? [0.25, 0.22, 0.18] : [0.8, 0.76, 0.68])); }
  for (let k = 0; k + 1 < prof.length; k++) for (let i = 0; i < S; i++) { const a = k * S + i, b = k * S + (i + 1) % S; hat.I.push(a, b, b + S, a, b + S, a + S); }
  for (const k in G) { G[k] = simplify(G[k], want3[k], []); console.log('  ' + k, G[k].I.length / 3); }
  const parts = { skin: ['hair', 'arms', 'legs', 'shoes'].reduce((a, k) => join(a, G[k]), G.face), clothing: join(G.shirt, orient(hat)) };
  // seat origin: cushion under the thighs at y = 0.08, hips just in front of the backrest
  let low = 9; const hip = by('Hips').q, L = G.legs.P; for (let i = 0; i < L.length; i += 3) if (Math.abs(L[i + 2] - hip[2] - 0.18) < 0.10) low = Math.min(low, L[i + 1]);
  const dy = 0.08 - low, dz = -0.10 - hip[2];
  await write('guest', parts, cr, (g) => { for (let i = 0; i < g.P.length; i += 3) { g.P[i + 1] += dy; g.P[i + 2] += dz; } });
}
