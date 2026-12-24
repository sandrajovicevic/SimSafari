// Packs Poly Haven texture sets into the project's pair format: `<name>-color.jpg` (retinted so its linear
// mean is `tint`) and `<name>-surface.jpg` (normal x, normal y, roughness). Offline tool, needs `sharp`:
//   node pack-textures.mjs <dir with <id>/{Diffuse,nor_gl,Rough}.jpg> <out dir>
import sharp from 'sharp';
import path from 'node:path';
import fs from 'node:fs';
const [SRC, OUT] = process.argv.slice(2);
// name: [Poly Haven id, linear tint, desaturation 0..1, crop [x, y, w, h] in 1024 px or null, contrast]
const JOBS = {
  'bark-acacia': ['bark_brown_02', [0.118, 0.092, 0.068], 0.9], 'bark-dead': ['bark_brown_02', [0.215, 0.190, 0.160], 0.95],
  'bark-fever': ['fever_tree_bark', [0.235, 0.250, 0.085], 0], 'bark-baobab': ['bark_bluegum', [0.250, 0.212, 0.180], 0.55], termite: ['excavated_soil_wall', [0.185, 0.080, 0.038], 0.35],
  thatch: ['thatch_roof_angled', [0.300, 0.235, 0.145], 0.5], timber: ['weathered_planks', [0.190, 0.115, 0.055], 0], pole: ['bark_brown_02', [0.165, 0.130, 0.095], 0.9],
  stone: ['old_stone_wall', [0.235, 0.205, 0.165], 0.3], plaster: ['plastered_wall_02', [0.480, 0.425, 0.340], 0], iron: ['corrugated_iron_02', [0.150, 0.155, 0.158], 0],
};
const s2l = Float32Array.from({ length: 256 }, (_, i) => { const c = i / 255; return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4; });
const l2s = (c) => { c = Math.min(1, Math.max(0, c)); return Math.round(255 * (c <= 0.0031308 ? c * 12.92 : 1.055 * c ** (1 / 2.4) - 0.055)); };
fs.mkdirSync(OUT, { recursive: true }); const only = process.argv[4]?.split(',');
for (const [name, [id, tint, desat]] of Object.entries(JOBS)) {
  if (only && !only.includes(name)) continue;
  const raw = (f) => sharp(path.join(SRC, id, f)).resize(512, 512).removeAlpha().toColourspace('srgb').raw().toBuffer();
  const c = await raw('Diffuse.jpg'), n = await raw('nor_gl.jpg'), r = await raw('Rough.jpg'), L = new Float32Array(c.length), m = [0, 0, 0], N = c.length / 3;
  for (let i = 0; i < N; i++) for (let k = 0; k < 3; k++) m[k] += (L[i * 3 + k] = s2l[c[i * 3 + k]]) / N;
  const t = tint || m;
  if (id === 'bark_brown_02') { // even out the broad light and dark stripes: they read as bands once the bark repeats
    const { data: b } = await sharp(c, { raw: { width: 512, height: 512, channels: 3 } }).extend({ top: 96, bottom: 96, left: 96, right: 96, extendWith: 'repeat' }).blur(32).raw().toBuffer({ resolveWithObject: true });
    for (let y = 0; y < 512; y++) for (let x = 0; x < 512; x++) { const q = ((y + 96) * 704 + x + 96) * 3, i = (y * 512 + x) * 3; for (let k = 0; k < 3; k++) L[i + k] *= (m[k] / Math.max(0.01, s2l[b[q + k]])) ** 0.85; }
    m.fill(0); for (let i = 0; i < L.length; i++) m[i % 3] += L[i] / N;
  }
  for (let i = 0; i < N; i++) { const y = (L[i * 3] / m[0] + L[i * 3 + 1] / m[1] + L[i * 3 + 2] / m[2]) / 3; for (let k = 0; k < 3; k++) { const v = L[i * 3 + k] / m[k]; c[i * 3 + k] = l2s((v + (y - v) * desat) * t[k]); } n[i * 3 + 2] = r[i * 3]; }
  const o = { raw: { width: 512, height: 512, channels: 3 } };
  await sharp(c, o).jpeg({ quality: 86 }).toFile(path.join(OUT, name + '-color.jpg')); await sharp(n, o).jpeg({ quality: 90, chromaSubsampling: '4:4:4' }).toFile(path.join(OUT, name + '-surface.jpg'));
  console.log(name, id, 'mean', m.map((x) => x.toFixed(3)).join(), '→', t.map((x) => x.toFixed(3)).join());
}
