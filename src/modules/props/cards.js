// Photo plant cards. The atlases in public/assets/textures/polyhaven-cards/ are orthographic renders of
// Poly Haven's scanned plants (tools/plant-cards/): colour is dilated past the silhouette so mips never go
// dark, and `grass`/`sprig` are normalised to a linear mean of 0.25 per channel, so the material (or
// instance) tint still decides the colour of the sward and of each tree species.
// Every loader resolves null when a file is missing; callers then keep their procedural geometry.
import * as THREE from 'three';

const DIR = 'textures/polyhaven-cards/';
const NAMES = ['grass', 'sprig', 'bush', 'flower'];
export const CARD_GAIN = 4;   // 1 / 0.25: undoes the normalisation of `grass` and `sprig`

/** [u0, v0, u1, v1] of one cell; row 0 is the TOP row of the image. */
function cell(c, r, cols, rows) { return [c / cols, 1 - (r + 1) / rows, (c + 1) / cols, 1 - r / rows]; }
export const GRASS_CELLS = [0, 1, 2, 3].map((c) => cell(c, 0, 4, 1));
/** 0 loose fan, 1 long sprays, 2 dense clump, 3 open spray. */
export const SPRIG_CELLS = [cell(0, 0, 2, 2), cell(1, 0, 2, 2), cell(0, 1, 2, 2), cell(1, 1, 2, 2)];
/** Bushes: two side views (90° apart) of one scanned plant, with the tile's size in metres. */
export const BUSHES = [
  { cells: [cell(0, 0, 4, 2), cell(1, 0, 4, 2)], w: 2.5, h: 2.42 },    // Searsia lucida, tall
  { cells: [cell(2, 0, 4, 2), cell(3, 0, 4, 2)], w: 1.85, h: 1.75 },   // Searsia lucida, low
  { cells: [cell(0, 1, 4, 2), cell(1, 1, 4, 2)], w: 1.5, h: 2.0 },     // Othonna cerarioides
  { cells: [cell(2, 1, 4, 2), cell(3, 1, 4, 2)], w: 0.9, h: 0.6 },     // wild rooibos, dry scrub
];
export const FLOWERS = [
  { cell: cell(0, 0, 4, 1), w: 0.30, h: 0.26 }, { cell: cell(1, 0, 4, 1), w: 0.30, h: 0.26 },
  { cell: cell(2, 0, 4, 1), w: 0.32, h: 0.30 }, { cell: cell(3, 0, 4, 1), w: 0.28, h: 0.26 },
];

export async function loadCards(ctx) {
  const out = {};
  const tex = await Promise.all(NAMES.map((n) => ctx.assets.texture(`${DIR}${n}.webp`, { srgb: true, repeat: false, anisotropy: 4 })));
  NAMES.forEach((n, i) => { out[n] = tex[i]; });
  return out;
}

/**
 * Alpha falls to a texel's coverage in the mips, so thin blades and twigs vanish with distance. Lift it
 * with the mip level so the plant keeps its silhouette (same idea as the tree imposters' impFix). The level is
 * the one the anisotropic sampler really uses: lifting by the long axis smeared edge-on cards into spikes.
 */
export function keepCoverage(mat, lift = 0.35) {
  const prev = mat.onBeforeCompile;
  mat.onBeforeCompile = (shader, renderer) => {
    prev?.call(mat, shader, renderer);
    shader.fragmentShader = shader.fragmentShader.replace('#include <map_fragment>', `#include <map_fragment>
#ifdef USE_MAP
  { vec2 cp = vMapUv * vec2( textureSize( map, 0 ) ); vec2 cdx = dFdx( cp ), cdy = dFdy( cp );
    float ca = dot( cdx, cdx ), cb = dot( cdy, cdy );   // squared footprint; the sampler is 4x anisotropic
    diffuseColor.a *= 1.0 + ${lift.toFixed(2)} * max( 0.0, 0.5 * log2( max( max( min( ca, cb ), max( ca, cb ) / 16.0 ), 1e-8 ) ) );
    // a card seen edge-on is a hard line, not a plant: fade it out over the last ~10 degrees
    vec3 cn = normalize( cross( dFdx( vViewPosition ), dFdy( vViewPosition ) ) );
    diffuseColor.a *= smoothstep( 0.03, 0.17, abs( dot( cn, normalize( vViewPosition ) ) ) ); }
#endif`);
  };
  mat.userData.cacheKeyExtra = (mat.userData.cacheKeyExtra || '') + '+cov' + lift;
  return mat;
}

/** Both faces of a thin card take the authored normal: a blade seen from behind must not turn black. */
export function sameNormalBothSides(mat) {
  const prev = mat.onBeforeCompile;
  mat.onBeforeCompile = (shader, renderer) => {
    prev?.call(mat, shader, renderer);
    shader.fragmentShader = shader.fragmentShader.replace('#include <normal_fragment_begin>', `#include <normal_fragment_begin>
#ifdef DOUBLE_SIDED
  normal *= faceDirection;
  nonPerturbedNormal = normal;
#endif`);
  };
  return mat;
}

/** Point each 4-vertex card of a leaf geometry (UVs 0..1) at a random cell of an atlas. */
export function remapCards(geo, cells, rng) {
  const uv = geo.attributes.uv.array;
  for (let i = 0; i < uv.length; i += 8) {
    const c = cells[rng.int(0, cells.length - 1)];
    for (let k = 0; k < 8; k += 2) {
      uv[i + k] = c[0] + (c[2] - c[0]) * uv[i + k];
      uv[i + k + 1] = c[1] + (c[3] - c[1]) * uv[i + k + 1];
    }
  }
  return geo;
}

/**
 * A star of upright cards crossing at the plant's axis.
 * cards: [{ cell, w, h, yaw, lean, x, z, mirror }] in metres; `lean` tips the card away from vertical so
 * the plant still covers ground when seen from above. up: how far normals bend toward +Y (0..1).
 */
export function cardStar(cards, { up = 0.85, color = false } = {}) {
  const pos = [], nrm = [], uv = [], col = [], idx = [];
  for (const c of cards) {
    const ca = Math.cos(c.yaw), sa = Math.sin(c.yaw), st = Math.sin(c.lean || 0), ct = Math.cos(c.lean || 0);
    const hw = c.w / 2, b = pos.length / 3, y0 = c.y || 0;
    let nx = -sa * (1 - up), ny = up, nz = ca * (1 - up);
    const nl = Math.hypot(nx, ny, nz); nx /= nl; ny /= nl; nz /= nl;
    const [u0, v0, u1, v1] = c.cell;
    const ul = c.mirror ? u1 : u0, ur = c.mirror ? u0 : u1;
    for (const [sx, t] of [[-1, 0], [1, 0], [1, 1], [-1, 1]]) {
      const l = t * c.h;
      pos.push((c.x || 0) + ca * hw * sx - sa * st * l, y0 + ct * l, (c.z || 0) + sa * hw * sx + ca * st * l);
      nrm.push(nx, ny, nz); uv.push(sx < 0 ? ul : ur, t ? v1 : v0); col.push(1, 1, 1);
    }
    idx.push(b, b + 1, b + 2, b, b + 2, b + 3);
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('normal', new THREE.Float32BufferAttribute(nrm, 3));
  g.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
  if (color) g.setAttribute('color', new THREE.Float32BufferAttribute(col, 3));
  g.setIndex(idx);
  g.computeBoundingSphere();
  return g;
}

/** One grass clump, unit height: `n` crossed photo cards. */
export function grassClump(rng, { n = 3, width = 0.62, lean = 0.3, spread = 0.06 } = {}) {
  const a0 = rng.range(0, Math.PI);
  const first = rng.int(0, GRASS_CELLS.length - 1);
  const cards = [];
  for (let i = 0; i < n; i++) {
    cards.push({
      cell: GRASS_CELLS[(first + i) % GRASS_CELLS.length], w: width * rng.range(0.9, 1.1), h: rng.range(0.95, 1.2),
      yaw: a0 + (i / n) * Math.PI + rng.range(-0.2, 0.2), lean: rng.range(0.4, 1) * lean * (i % 2 ? -1 : 1),
      x: rng.range(-spread, spread), z: rng.range(-spread, spread), mirror: rng.bool(0.5),
    });
  }
  return cardStar(cards, { up: 0.9 });
}

/** A loose patch of wildflowers, ~0.9 m across: two crossed cards per plant, orange and yellow mixed. */
export function flowerPatch(rng) {
  const cards = [];
  for (let i = 0; i < 5; i++) {
    const f = FLOWERS[i % FLOWERS.length], a = rng.range(0, Math.PI * 2), r = 0.45 * Math.sqrt(rng.float()), k = rng.range(1.0, 1.5), yaw = rng.range(0, Math.PI);
    const x = Math.cos(a) * r, z = Math.sin(a) * r;
    for (const [dy, lean] of [[0, 0.35], [Math.PI / 2, -0.35]]) cards.push({ cell: f.cell, w: f.w * k, h: f.h * k, yaw: yaw + dy, lean, x, y: 0.03, z });
  }
  return cardStar(cards, { up: 0.9 });
}
