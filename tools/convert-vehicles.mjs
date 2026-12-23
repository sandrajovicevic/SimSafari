// Turns the vinish.dev 4x4 / minibus / pickup models (88k-181k triangles, ~60 materials) into light game
// models: public/assets/models/vinish-vehicles/{safari,ranger,minibus,service,wheel}.glb. Offline tool:
//   mkdir /tmp/conv && cd /tmp/conv && npm i @gltf-transform/core @gltf-transform/extensions meshoptimizer
//   cp <repo>/tools/convert-vehicles.mjs . && node convert-vehicles.mjs <dir with v-*.glb> <out dir>
// Each body is one node per material bucket — paint (tinted at runtime), trim, metal, glass — with the source
// colours baked into vertex colours (linear). Wheels are cut off: all kinds share one wheel (tyre + rim),
// normalised to unit radius and width. Models are mirrored in x to right-hand drive (southern Africa).
import { NodeIO, Document } from '@gltf-transform/core';
import { ALL_EXTENSIONS } from '@gltf-transform/extensions';
import { MeshoptSimplifier, MeshoptDecoder } from 'meshoptimizer';
import path from 'node:path';
import fs from 'node:fs';
const [SRC, OUT] = process.argv.slice(2);
const JOBS = { safari: ['v-safari-4x4', 11000], ranger: ['v-ranger-4x4', 11000], minibus: ['v-minibus', 9000], service: ['v-work-pickup', 10000] };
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
/** Gather triangles per bucket: { name: { P, N, C } } (indexed). */
async function collect(doc, pick, bucketOf) {
  const B = {};
  for (const n of doc.getRoot().listNodes()) {
    const mesh = n.getMesh(); if (!mesh || !pick(n.getName())) continue; const M = n.getWorldMatrix();
    for (const p of mesh.listPrimitives()) {
      const mat = p.getMaterial(), name = mat.getName(), b = bucketOf(name, mat); if (!b) continue;
      const g = B[b] || (B[b] = { P: [], N: [], C: [], I: [] }), base = g.P.length / 3, P = p.getAttribute('POSITION'), N = p.getAttribute('NORMAL'), c = b === 'paint' ? [1, 1, 1] : await colour(mat), a = [];
      for (let i = 0; i < P.getCount(); i++) { P.getElement(i, a); g.P.push(-(M[0] * a[0] + M[4] * a[1] + M[8] * a[2] + M[12]), M[1] * a[0] + M[5] * a[1] + M[9] * a[2] + M[13], M[2] * a[0] + M[6] * a[1] + M[10] * a[2] + M[14]); N.getElement(i, a); g.N.push(-(M[0] * a[0] + M[4] * a[1] + M[8] * a[2]), M[1] * a[0] + M[5] * a[1] + M[9] * a[2], M[2] * a[0] + M[6] * a[1] + M[10] * a[2]); g.C.push(...c); }
      const I = p.getIndices().getArray(); for (let i = 0; i < I.length; i += 3) g.I.push(base + I[i], base + I[i + 2], base + I[i + 1]);   // mirrored → flip winding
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
fs.mkdirSync(OUT, { recursive: true });
for (const [name, [file, budget]] of Object.entries(JOBS)) {
  const doc = await io.read(path.join(SRC, file + '.glb')), cr = doc.getRoot().getAsset().copyright;
  const B = await collect(doc, (n) => !/^(Wheel_|Spare)/.test(n), (m) => (DROP.test(m) ? null : /^Jerry/.test(m) ? 'cans' : /^(Paint_(Khaki|Rescue|White)|Livery)/.test(m) ? 'paint' : /^Glass/.test(m) ? 'glass' : METAL.test(m) ? 'metal' : INSIDE.test(m) ? 'inside' : 'trim'));
  const share = { paint: 0.42, trim: 0.38, inside: 0.12, cans: 0.03, metal: 0.12, glass: 0.05 }, parts = {};
  for (const k of ['paint', 'trim', 'inside', 'cans', 'metal', 'glass']) if (B[k]) parts[k] = simplify(B[k], Math.round(budget * share[k]), k === 'inside' ? ['Prune'] : []);
  parts.trim = join(join(parts.trim, parts.inside), parts.cans); delete parts.inside; delete parts.cans;
  dust(parts.paint, 0.55); dust(parts.trim, 0.45); await write(name, parts, cr);
  if (name === 'safari') {
    const W = await collect(doc, (n) => n === 'Wheel_FL', (m) => (/^(Tyre$|Tread|Sidewall)/.test(m) ? 'tyre' : /^(Alloy|Cap|Dark)/.test(m) ? 'rim' : null));
    const parts2 = { tyre: simplify(W.tyre, 900, []), rim: simplify(W.rim, 900, []) }; const lo = [9, 9, 9], hi = [-9, -9, -9]; for (let i = 0; i < parts2.tyre.P.length; i++) { lo[i % 3] = Math.min(lo[i % 3], parts2.tyre.P[i]); hi[i % 3] = Math.max(hi[i % 3], parts2.tyre.P[i]); }
    const c = lo.map((x, i) => (x + hi[i]) / 2), r = (hi[1] - lo[1]) / 2, w = hi[0] - lo[0]; console.log('wheel r', r.toFixed(3), 'w', w.toFixed(3));
    await write('wheel', parts2, cr, (g) => { for (let i = 0; i < g.P.length; i += 3) { g.P[i] = (g.P[i] - c[0]) / w; g.P[i + 1] = (g.P[i + 1] - c[1]) / r; g.P[i + 2] = (g.P[i + 2] - c[2]) / r; for (let j = 0; j < 3; j++) g.C[i + j] = Math.max(g.C[i + j], g === parts2.tyre ? 0.022 : 0.06); } });
  }
}
