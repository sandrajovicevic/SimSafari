// Slims Poly Haven's scanned boulders (65k-98k triangles) into public/assets/models/polyhaven-rocks/*.glb:
// a `near` (~900 tris) and `far` (~140 tris) mesh sharing one 512 px colour + normal texture. Offline tool:
//   mkdir /tmp/conv && cd /tmp/conv && npm i @gltf-transform/core @gltf-transform/extensions meshoptimizer sharp
//   cp <repo>/tools/convert-rocks.mjs . && node convert-rocks.mjs <dir with <id>/<id>.gltf + maps> <out dir>
// Unit size: the longest horizontal half-extent is 1, the origin sits just above the flat underside.
import { NodeIO, Document } from '@gltf-transform/core';
import { MeshoptSimplifier } from 'meshoptimizer';
import sharp from 'sharp';
import path from 'node:path';
import fs from 'node:fs';
const [SRC, OUT] = process.argv.slice(2);
const TINT = [0.150, 0.128, 0.104];   // linear mean of the park's granite
const JOBS = [['slab', 'namaqualand_boulder_02', 0], ['tor', 'namaqualand_boulder_03', 0], ['ledge', 'namaqualand_boulder_05', 0], ['block', 'namaqualand_boulders_01', 0]];
const s2l = (c) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4), l2s = (c) => (c <= 0.0031308 ? c * 12.92 : 1.055 * c ** (1 / 2.4) - 0.055);
await MeshoptSimplifier.ready; const io = new NodeIO(); fs.mkdirSync(OUT, { recursive: true });
for (const [name, id, mi] of JOBS) {
  const d = path.join(SRC, id), src = await io.read(path.join(d, id + '.gltf'));
  const p = src.getRoot().listMeshes()[mi].listPrimitives()[0];
  const P = Float32Array.from(p.getAttribute('POSITION').getArray()), N = p.getAttribute('NORMAL').getArray(), U = p.getAttribute('TEXCOORD_0').getArray(), I = Uint32Array.from(p.getIndices().getArray());
  const lo = [9, 9, 9], hi = [-9, -9, -9]; P.forEach((v, i) => { lo[i % 3] = Math.min(lo[i % 3], v); hi[i % 3] = Math.max(hi[i % 3], v); });
  const k = 2 / Math.max(hi[0] - lo[0], hi[2] - lo[2]), c = [(lo[0] + hi[0]) / 2, lo[1] + 0.12 / k, (lo[2] + hi[2]) / 2];
  for (let i = 0; i < P.length; i++) P[i] = (P[i] - c[i % 3]) * k;
  const nv = P.length / 3, at = new Float32Array(nv * 5); for (let i = 0; i < nv; i++) at.set([N[i * 3], N[i * 3 + 1], N[i * 3 + 2], U[i * 2], U[i * 2 + 1]], i * 5);
  const doc = new Document(), buf = doc.createBuffer(), scene = doc.createScene('s');
  doc.getRoot().getAsset().copyright = `Poly Haven "${id}", CC0 — simplified for SimSafari`;
  const mat = doc.createMaterial('rock').setRoughnessFactor(0.93).setMetallicFactor(0);
  const { data, info } = await sharp(path.join(d, 'Diffuse.jpg')).resize(512, 512).removeAlpha().raw().toBuffer({ resolveWithObject: true });
  // mean over texels the mesh uses, so unused atlas background does not skew the tint
  const m = [0, 0, 0]; for (let i = 0; i < nv; i++) { const x = Math.min(511, Math.max(0, U[i * 2] * 512 | 0)), y = Math.min(511, Math.max(0, U[i * 2 + 1] * 512 | 0)), q = (y * 512 + x) * 3; for (let j = 0; j < 3; j++) m[j] += s2l(data[q + j] / 255) / nv; }
  for (let i = 0; i < data.length; i += 3) { // 65 % desaturated: the scans' orange lichen fought the park's grey granite
    const v = [0, 1, 2].map((j) => s2l(data[i + j] / 255) / m[j]), y = (v[0] + v[1] + v[2]) / 3;
    for (let j = 0; j < 3; j++) data[i + j] = Math.round(255 * Math.min(1, l2s((v[j] + (y - v[j]) * 0.65) * TINT[j])));
  }
  mat.setBaseColorTexture(doc.createTexture('c').setImage(await sharp(data, { raw: info }).jpeg({ quality: 86 }).toBuffer()).setMimeType('image/jpeg'));
  mat.setNormalTexture(doc.createTexture('n').setImage(await sharp(path.join(d, 'nor_gl.jpg')).resize(512, 512).jpeg({ quality: 88, chromaSubsampling: '4:4:4' }).toBuffer()).setMimeType('image/jpeg'));
  const acc = (a, t, n) => doc.createAccessor().setArray(a).setType(t).setNormalized(!!n).setBuffer(buf), got = [];
  for (const [lod, want, w] of [['near', 900, 1.0], ['far', 140, 0.4]]) {
    const [r] = MeshoptSimplifier.simplifyWithAttributes(I, P, 3, at, 5, [0.15, 0.15, 0.15, w, w], null, want * 3, 1, []);
    const map = new Map(), v = []; const idx = Uint16Array.from(r, (i) => { if (!map.has(i)) { map.set(i, v.length); v.push(i); } return map.get(i); }); got.push(idx.length / 3);
    const pr = doc.createPrimitive().setMaterial(mat).setIndices(acc(idx, 'SCALAR')).setAttribute('POSITION', acc(Float32Array.from(v.flatMap((i) => [P[i * 3], P[i * 3 + 1], P[i * 3 + 2]])), 'VEC3'))
      .setAttribute('NORMAL', acc(Float32Array.from(v.flatMap((i) => [N[i * 3], N[i * 3 + 1], N[i * 3 + 2]])), 'VEC3')).setAttribute('TEXCOORD_0', acc(Float32Array.from(v.flatMap((i) => [U[i * 2], U[i * 2 + 1]])), 'VEC2'));
    scene.addChild(doc.createNode(lod).setMesh(doc.createMesh(lod).addPrimitive(pr)));
  }
  const f = path.join(OUT, name + '.glb'); await io.write(f, doc); console.log(name, I.length / 3, '→', got.join(' / '), 'tris, height', ((hi[1] - lo[1]) * k).toFixed(2), (fs.statSync(f).size / 1024 | 0) + ' KB');
}
