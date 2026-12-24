// Terrain splat material: MeshStandardMaterial + onBeforeCompile (keeps three's lights, shadows, fog, envMap).
// Layers come from two DataArrayTextures (see textures.js); per-sample control from three 513² data textures:
//   tCtl0 = (grass, dryGrass, dirt, rock) weights, tCtl1 = (sand, wetland, riverbed, roadDust) weights,
//   tAux  = (moisture, wetness, macro variation, 1).
// Techniques: two-scale UV blending (uScaleA / uScaleB metres), height-based layer blending, slope-driven rock,
// FULL TRIPLANAR on every layer above ~25° (fully triplanar past ~60°) so cliff faces never get stretched texels,
// an orthonormal tangent frame built from the world normal (valid at N.y == 0, unlike the old XZ-biased blend),
// macro colour variation, moisture greening, wet darkening near water, road-dust tint, ACES saturation compensation.
import * as THREE from 'three';
import { GLSL_NOISE } from '../../core/Textures.js';

const L = 6;

function splatGLSL() {
  let s = /* glsl */ `
vec3 tAlbedo; float tRough; float tAo; vec3 tNormalW;
{
  vec3 N = normalize(vWNormal);
  vec2 wxz = vWPos.xz;
  // Biome weights live on a 2 m control grid, so a linear fetch gives a hard 2 m boundary.
  // Warping the lookup with two octaves of noise turns every boundary into organic fingers
  // at 4-30 m without touching the CPU-side classification.
  vec2 warp = vec2(snoise(wxz * 0.037 + 3.1), snoise(wxz * 0.037 + 11.7)) * uWarpA
            + vec2(snoise(wxz * 0.17 + 5.3), snoise(wxz * 0.17 + 19.1)) * uWarpB
            + vec2(snoise(wxz * 0.63 + 1.9), snoise(wxz * 0.63 + 7.5)) * uWarpC;
  vec2 cuv = clamp(((wxz + warp + uHalf) * uInvCell + 0.5) * uInvRes, 0.0, 1.0);
  float camD = distance(vWPos, cameraPosition);
  // Biome weights are near-binary on the 2 m grid, so from altitude every patch ended in a one-pixel
  // cut-out edge. Past 120 m the weights come from the control mips (up to ~8 m cells): the boundary
  // becomes a dusty fringe. Lod 0 below that, so ground-level views are unchanged.
  float cFar = smoothstep(120.0, 500.0, camD);
  float cLod = 2.0 * cFar;
  vec4 c0 = textureLod(tCtl0, cuv, cLod); vec4 c1 = textureLod(tCtl1, cuv, cLod); vec4 aux = texture2D(tAux, cuv);
  float moist = aux.r; float wet = aux.g; float macro = aux.b;
  float slope = 1.0 - N.y;
  float m2 = snoise(wxz * 0.021) * 0.5 + 0.5;
  float m3 = snoise(wxz * 0.083 + 7.0) * 0.5 + 0.5;
  // triplanar ramp: 0 below ~25°, 0.5 at ~40°, 1 past ~60°
  float tri = smoothstep(0.09, 0.50, slope + 0.06 * (m3 - 0.5));
  vec3 bw = abs(N); bw = bw * bw; bw /= max(bw.x + bw.y + bw.z, 1e-4);
  float wRockS = smoothstep(0.10, 0.34, slope + 0.05 * (m3 - 0.5));
  // slope-dirt is a plains effect only: on rock (kopjes, cliff) it used to draw an orange laterite
  // outline around every block edge, which read as piping. c0.a is the rock control weight.
  float wDirtS = smoothstep(0.05, 0.16, slope) * (1.0 - wRockS) * (1.0 - c0.a);
  float keep = 1.0 - max(wRockS, wDirtS);
  float w[${L}];
  w[0] = c0.r * keep; w[1] = c0.g * keep; w[2] = (c0.b + c1.a) * keep + wDirtS;
  w[3] = c0.a * keep + wRockS; w[4] = (c1.r + c1.b) * keep; w[5] = c1.g * keep;
  float wsum = w[0] + w[1] + w[2] + w[3] + w[4] + w[5] + 1e-5;
  ${Array.from({ length: L }, (_, i) => `w[${i}] /= wsum;`).join(' ')}
  // World-border handoff (2026-09-28): the apron (apron.js) has no baked control, so it derives plains
  // weights analytically. Inside, the baked biome patches (blocky, 2 m grid) met those smooth analytic
  // patches along the border as a ruler-straight seam across the game's default overview. Over the
  // last 80 m the splat now fades to the apron's exact formula (same noise, same moisture source), so
  // both sides agree at the border. Riverbed/dust tints fade with it (the apron has neither).
  float edgeD = uHalf - max(abs(wxz.x), abs(wxz.y));
  float eb = 1.0 - smoothstep(4.0, 80.0, edgeD);
  if (eb > 0.001) {
    float ptE = fbm(wxz * (1.0 / 90.0) + vec2(37.3, 91.7), 3);
    float gE = smoothstep(0.50, 0.62, moist + 0.22 * ptE);
    float latE = ptE + 1.2 * fbm(wxz * (1.0 / 380.0) + vec2(11.9, 53.1), 2) + 0.06 * fbm(wxz * (1.0 / 24.0) + vec2(5.7, 19.3), 2);
    float dE = smoothstep(0.63 - 0.06 * cFar, 0.73 + 0.06 * cFar, latE) * (1.0 - smoothstep(0.30, 0.45, moist)) * mix(0.8, 1.0, cFar);
    float wDirtSE = smoothstep(0.05, 0.16, slope) * (1.0 - wRockS);
    float keepE = 1.0 - max(wRockS, wDirtSE);
    float a0 = gE * keepE, a1 = max(1.0 - max(gE, dE), 0.0) * keepE, a2 = min(dE * keepE + wDirtSE, 1.0), a3 = wRockS;
    float as = max(a0 + a1 + a2 + a3, 1e-4);
    w[0] = mix(w[0], a0 / as, eb); w[1] = mix(w[1], a1 / as, eb); w[2] = mix(w[2], a2 / as, eb);
    w[3] = mix(w[3], a3 / as, eb); w[4] *= 1.0 - eb; w[5] *= 1.0 - eb;
    c1.a *= 1.0 - eb; c1.b *= 1.0 - eb;
  }
  // The two tile scales are sampled at fixed odd-angle rotations (and the B scale is offset) so
  // their repeats can never line up with each other or with the world axes into a visible grid.
  // The layer textures are tileable, so a rotated lookup wraps seamlessly.
  vec2 uvA = rot2(wxz * uInvScaleA, 0.13);
  vec2 uvB = rot2(wxz * uInvScaleB, 0.37) + 0.31;
  float mb = 0.5 + 0.2 * (m2 - 0.5);
  vec4 A[${L}]; vec4 Bn[${L}];
`;
  for (let i = 0; i < L; i++) {
    s += `
  if (w[${i}] > 0.004) sampleLayer(${i}.0, tri, uvA, uvB, bw, vWPos, mb, A[${i}], Bn[${i}]);
  else { A[${i}] = vec4(0.0); Bn[${i}] = vec4(0.5, 0.5, 1.0, 1.0); }`;
  }
  s += /* glsl */ `
  // height-based blend
  float hh[${L}]; float ma = 0.0;
  ${Array.from({ length: L }, (_, i) => `hh[${i}] = A[${i}].a * 0.9 + w[${i}]; ma = max(ma, hh[${i}]);`).join('\n  ')}
  float b[${L}]; float bs = 0.0;
  ${Array.from({ length: L }, (_, i) => `b[${i}] = max(hh[${i}] - ma + uBlendDepth, 0.0) * step(0.004, w[${i}]); bs += b[${i}];`).join('\n  ')}
  bs = max(bs, 1e-4);
  ${Array.from({ length: L }, (_, i) => `b[${i}] = mix(b[${i}] / bs, w[${i}], cFar);`).join(' ')}   // height detail is sub-pixel at range: blend by weight
  vec3 alb = vec3(0.0); vec2 tn = vec2(0.0); float rough = 0.0; float ao = 0.0;
  ${Array.from({ length: L }, (_, i) => `alb += srgb2lin(A[${i}].rgb) * b[${i}]; rough += Bn[${i}].b * b[${i}]; ao += Bn[${i}].a * b[${i}]; tn += (Bn[${i}].rg * 2.0 - 1.0) * b[${i}];`).join('\n  ')}
  // Wave V1 §2: close-range detail normals — a finer world tiling than the layer arrays, perturbing
  // the composed tangent normal through the same frame. Rock faces get fractured plates (the flat-
  // shading tell at raking light, close preset tod 8-9), ground layers get tuft micro-bump. Faded
  // out 80–220 m and the whole branch is skipped beyond that, so overview pixels never sample;
  // triplanar on slopes like the layers (the tell lives on cliff/boulder faces).
  float dFade = uDetail * (1.0 - smoothstep(80.0, 220.0, camD));
  if (dFade > 0.004) {
    vec2 tnR = texture2D(tDetRock, rot2(wxz * uInvScaleDR, 0.71) + 0.19).rg * 2.0 - 1.0;
    vec2 tnG = texture2D(tDetGrass, rot2(wxz * uInvScaleDG, 0.29) + 0.61).rg * 2.0 - 1.0;
    if (tri > 0.004) {
      vec2 nXR = texture2D(tDetRock, vWPos.zy * uInvScaleDR).rg * 2.0 - 1.0;
      vec2 nZR = texture2D(tDetRock, vWPos.xy * uInvScaleDR).rg * 2.0 - 1.0;
      vec2 nXG = texture2D(tDetGrass, vWPos.zy * uInvScaleDG).rg * 2.0 - 1.0;
      vec2 nZG = texture2D(tDetGrass, vWPos.xy * uInvScaleDG).rg * 2.0 - 1.0;
      tnR = tnR * bw.y + nXR * bw.x + nZR * bw.z;
      tnG = tnG * bw.y + nXG * bw.x + nZG * bw.z;
    }
    float wDetR = b[3];
    float wDetG = clamp(b[0] + b[1] + 0.35 * b[2], 0.0, 1.0);
    tn += (tnR * wDetR + tnG * wDetG) * dFade;
  }
  // world-space detail normal through an orthonormal frame built on N (works for vertical faces)
  vec3 tnv = vec3(tn, sqrt(max(0.04, 1.0 - dot(tn, tn))));
  vec3 upv = abs(N.y) < 0.995 ? vec3(0.0, 1.0, 0.0) : vec3(1.0, 0.0, 0.0);
  vec3 Tg = normalize(cross(upv, N)); vec3 Bt = cross(N, Tg);
  vec3 nW = normalize(Tg * tnv.x + Bt * tnv.y + N * tnv.z);
  // Detail normal flattens almost completely at range: at overview distances the sub-texel normal
  // variance concentrates the specular lobe into the white blotch clusters seen on waterlines.
  float nStr = uNormalStr * (1.0 - 0.85 * smoothstep(150.0, 700.0, camD));
  nW = normalize(mix(N, nW, nStr));
  // ---- tints -------------------------------------------------------------------------------
  float rockShare = b[3];
  float rmac = snoise(vWPos.xz * 0.013 + vWPos.y * 0.021) * 0.5 + 0.5;
  float rmac2 = snoise(vWPos.xz * 0.055 + vWPos.y * 0.09 + 4.0) * 0.5 + 0.5;
  // rock macro floor 0.58 → 0.72: the darkest bands compounded with shade into charcoal on the escarpment
  alb *= mix(1.0, mix(0.72, 1.22, rmac) * mix(0.85, 1.12, rmac2), rockShare);
  // Cliffs are layered: beds of slightly different tone and warmth that undulate along the face, with
  // dark water streaks running down it. Sized in tens of metres, so a face reads as one formation.
  if (rockShare * tri > 0.02) {
    float along = wxz.x * 0.8 + wxz.y * 0.6;
    float yb = vWPos.y + 2.2 * snoise(wxz * 0.018 + 3.7) + 0.5 * snoise(wxz * 0.11);
    float bed = snoise(vec2(yb * 0.16, along * 0.004)) * 0.6 + snoise(vec2(yb * 0.47 + 9.0, along * 0.011)) * 0.4;
    float streak = smoothstep(0.25, 0.85, snoise(vec2(along * 0.21, vWPos.y * 0.022)) * 0.6 + snoise(vec2(along * 0.63 + 5.0, vWPos.y * 0.05)) * 0.4);
    vec3 strata = mix(vec3(0.80, 0.77, 0.76), vec3(1.26, 1.12, 0.94), smoothstep(-0.55, 0.55, bed)) * mix(1.0, 0.70, streak);
    alb *= mix(vec3(1.0), strata, rockShare * tri);
  }
  float dust = c1.a; float rbed = c1.b;
  alb = mix(alb, alb * vec3(1.10, 0.98, 0.84) + vec3(0.10, 0.075, 0.045), clamp(dust * 1.2, 0.0, 1.0) * b[2]);
  alb *= mix(1.0, 0.55, rbed);
  float grassShare = b[1] + b[0] * 0.5;
  // riverine green band: darker, much greener than the plains gold
  alb = mix(alb, alb * vec3(0.82, 1.00, 0.72), moist * grassShare * 0.5);
  // macro variation: baked (150–300 m) + in-shader (50 m, 12 m)
  alb *= mix(0.74, 1.16, macro) * mix(0.90, 1.10, m2) * mix(0.95, 1.05, m3);
  alb *= mix(vec3(1.04, 0.98, 0.90), vec3(0.94, 1.00, 0.96), m2);
  // wetness
  alb *= mix(1.0, 0.40, wet);
  rough = mix(rough, 0.50, wet);
  // No saturation/contrast compensation here: core's sRGB double-encode is fixed, so the layer
  // textures are authored as true linear colour and are used as-is. uSat/uContrast stay at neutral.
  float lum = dot(alb, vec3(0.2126, 0.7152, 0.0722));
  alb = max(vec3(0.0), mix(vec3(lum), alb, uSat));
  alb = clamp(alb * uGain, 0.0, 1.0);
  alb = alb * alb * (3.0 - 2.0 * alb) * uContrast + alb * (1.0 - uContrast);
  // Specular-AA roughness floor: past ~200 m the specular lobe is far narrower than a screen
  // pixel, and the mip-averaged detail normals turn it into white speckle clusters on the wet
  // band (river banks, pan rims). Letting roughness climb with distance takes the distant ground
  // matte; close range (< 200 m) is untouched, so the wet sheen at ground level survives.
  rough += 0.35 * smoothstep(200.0, 800.0, camD);
  tAlbedo = clamp(alb, 0.0, 1.0); tRough = clamp(rough, 0.2, 1.0); tAo = mix(1.0, ao, 0.7); tNormalW = nW;
  // Wave P2 fire: scorch mask from simulation's burn grid (16 m cells, linear-filtered, noise-edged).
  // Char the albedo toward ash, kill the wet-band sheen, lift roughness. uBurnOn is 0 until the
  // simulation module attaches its scorch array, so showcases without fire pay nothing.
  if (uBurnOn > 0.0) {
    float scorch = texture2D(uBurnTex, clamp((wxz + uHalf) / uSize, 0.002, 0.998)).r;
    scorch = clamp(scorch * (0.72 + 0.56 * (snoise(wxz * 0.09) * 0.5 + 0.5)), 0.0, 1.0);
    if (scorch > 0.003) {
      // char: near-black with pale ash drifts (two noise scales) — the ground photo's crack relief
      // is flattened under the ash (normal toward up, AO lifted), else a burn read as grey dried mud
      // soft, low-contrast ash (a hard high-contrast mask read as white worms at 160 m)
      float ash = smoothstep(0.25, 0.95, snoise(wxz * 0.12) * 0.5 + 0.5) * 0.7 + 0.3 * (snoise(wxz * 0.9) * 0.5 + 0.5);
      vec3 charCol = mix(vec3(0.030, 0.026, 0.023), vec3(0.085, 0.080, 0.075), ash);
      float sc = clamp(scorch * 1.15, 0.0, 1.0);
      tAlbedo = mix(tAlbedo, charCol, sc * 0.94);
      tRough = mix(tRough, 0.97, sc * 0.8);
      tNormalW = normalize(mix(tNormalW, vec3(0.0, 1.0, 0.0), sc * 0.65));
      tAo = mix(tAo, 1.0, sc * 0.5);
    }
  }
}
diffuseColor.rgb *= tAlbedo;
`;
  return s;
}

const PARS = /* glsl */ `
uniform sampler2DArray tAlb; uniform sampler2DArray tNrm;
uniform sampler2D tCtl0; uniform sampler2D tCtl1; uniform sampler2D tAux;
uniform float uHalf; uniform float uInvCell; uniform float uInvRes;
uniform float uInvScaleA; uniform float uInvScaleB; uniform float uInvScaleT;
uniform float uNormalStr; uniform float uBlendDepth;
uniform float uWarpA; uniform float uWarpB; uniform float uWarpC;
uniform float uSat; uniform float uGain; uniform float uContrast;
uniform sampler2D uBurnTex; uniform float uBurnOn; uniform float uSize;
uniform sampler2D tDetRock; uniform sampler2D tDetGrass;
uniform float uInvScaleDR; uniform float uInvScaleDG; uniform float uDetail;
varying vec3 vWPos; varying vec3 vWNormal;
vec3 srgb2lin(vec3 c){ return mix(c / 12.92, pow((c + 0.055) / 1.055, vec3(2.4)), step(0.04045, c)); }
vec2 rot2(vec2 p, float a){ float c = cos(a), s = sin(a); return vec2(c * p.x - s * p.y, s * p.x + c * p.y); }
${GLSL_NOISE}
// Two-scale planar (XZ) sample blended with X/Z projections by the squared normal.
// tri = 0 → pure planar (flat ground, cheapest path); tri = 1 → full triplanar (cliff faces).
// Mud's crack cells are sized for the A tile (9 cells / 3.7 m ≈ 0.4 m plates); sampled at the B tile
// (29 m) the same cells became 3.2 m polygons — the "metre-scale voronoi webbing" on every river bank
// (critic terrain r5). Its B lookup is mip-biased +5 (≈ 32× blur: a 114 px cell → ~3 px) so the B
// scale contributes only tone variation, not a second, giant crack lattice.
// Non-repeating lookup for rock faces: the same photo at two pseudo-random offsets, the pair picked by a
// slow noise and cross-faded where it changes (after I. Quilez, "texture repetition"). Gradients come from
// the unshifted uv, so mips stay continuous across the switch. Rotated so no tile edge is ever level.
void sampleFree(vec2 p, float layer, out vec4 A, out vec4 Nn){
  float k = clamp(snoise(p * 0.055) * 0.5 + 0.5, 0.0, 1.0) * 8.0;
  float i = floor(k), f = fract(k);
  vec2 oa = sin(vec2(3.0, 7.0) * i) * 3.1, ob = sin(vec2(3.0, 7.0) * (i + 1.0)) * 3.1;
  vec2 uv = p * uInvScaleT, gx = dFdx(uv), gy = dFdy(uv);
  vec4 a0 = textureGrad(tAlb, vec3(uv + oa, layer), gx, gy), a1 = textureGrad(tAlb, vec3(uv + ob, layer), gx, gy);
  vec4 n0 = textureGrad(tNrm, vec3(uv + oa, layer), gx, gy), n1 = textureGrad(tNrm, vec3(uv + ob, layer), gx, gy);
  float m = smoothstep(0.2, 0.8, f - 0.1 * dot(a0.rgb - a1.rgb, vec3(1.0)));
  A = mix(a0, a1, m); Nn = mix(n0, n1, m);
}
void sampleLayer(float layer, float tri, vec2 uvA, vec2 uvB, vec3 bw, vec3 P, float mb, out vec4 A, out vec4 Nn){
  float bB = layer > 4.5 ? 5.0 : 0.0;
  A  = mix(texture(tAlb, vec3(uvA, layer)), texture(tAlb, vec3(uvB, layer), bB), mb);
  Nn = mix(texture(tNrm, vec3(uvA, layer)), texture(tNrm, vec3(uvB, layer), bB), mb);
  if (tri > 0.004) {
    vec2 uX = P.zy * uInvScaleT, uZ = P.xy * uInvScaleT;
    vec4 aX, aZ, nX, nZ;
    if (layer == 3.0) {           // rock is the only layer whose faces are tall enough to show the tile
      sampleFree(rot2(P.zy, 0.19), layer, aX, nX); sampleFree(rot2(P.xy, -0.23) + 17.0, layer, aZ, nZ);
    } else {
      aX = texture(tAlb, vec3(uX, layer)); aZ = texture(tAlb, vec3(uZ, layer));
      nX = texture(tNrm, vec3(uX, layer)); nZ = texture(tNrm, vec3(uZ, layer));
    }
    A  = mix(A,  aX * bw.x + A  * bw.y + aZ * bw.z, tri);
    Nn = mix(Nn, nX * bw.x + Nn * bw.y + nZ * bw.z, tri);
  }
}
`;

// 1×1 flat tangent normal (128,128,255): bound when detail textures are missing so the samplers
// are never undefined (sampling an unbound sampler is undefined behaviour on some drivers) — it
// contributes exactly (0,0), and uDetail is forced 0 alongside it anyway.
function flatNormal() {
  if (!flatNormal.t) {
    flatNormal.t = new THREE.DataTexture(new Uint8Array([128, 128, 255, 255]), 1, 1);
    flatNormal.t.needsUpdate = true;
  }
  return flatNormal.t;
}

export function createTerrainMaterial(ctx, layers, control, detail) {
  const world = ctx.world;
  const m = ctx.materials.standard({ color: 0xffffff, roughness: 1, metalness: 0, side: THREE.FrontSide });
  m.name = 'terrain-splat';
  const hasDetail = !!(detail?.tRock && detail?.tGrass);
  const uniforms = {
    tAlb: { value: layers.tAlb }, tNrm: { value: layers.tNrm },
    tCtl0: { value: control.tCtl0 }, tCtl1: { value: control.tCtl1 }, tAux: { value: control.tAux },
    uHalf: { value: world.half }, uInvCell: { value: 1 / world.terrain.cell }, uInvRes: { value: 1 / world.terrain.res },
    uInvScaleA: { value: 1 / 3.7 }, uInvScaleB: { value: 1 / 29 }, uInvScaleT: { value: 1 / 6.5 },
    uNormalStr: { value: 1.0 }, uBlendDepth: { value: 0.30 },
    uWarpA: { value: 11.0 }, uWarpB: { value: 3.4 }, uWarpC: { value: 1.1 },
    uSat: { value: 1.0 }, uGain: { value: 1.0 }, uContrast: { value: 0.0 },
    uBurnTex: { value: null }, uBurnOn: { value: 0.0 }, uSize: { value: world.size },
    tDetRock: { value: hasDetail ? detail.tRock : flatNormal() },
    tDetGrass: { value: hasDetail ? detail.tGrass : flatNormal() },
    uInvScaleDR: { value: 1 / 1.4 }, uInvScaleDG: { value: 1 / 0.55 },
    uDetail: { value: hasDetail ? 1.0 : 0.0 },
  };
  m.userData.uniforms = uniforms;
  m.onBeforeCompile = (shader) => {
    Object.assign(shader.uniforms, uniforms);
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', '#include <common>\nvarying vec3 vWPos; varying vec3 vWNormal;')
      .replace('#include <defaultnormal_vertex>', '#include <defaultnormal_vertex>\nvWNormal = normalize(mat3(modelMatrix) * objectNormal);')
      .replace('#include <worldpos_vertex>', '#include <worldpos_vertex>\nvWPos = (modelMatrix * vec4(transformed, 1.0)).xyz;');
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', '#include <common>\n' + PARS)
      .replace('#include <map_fragment>', splatGLSL())
      .replace('#include <roughnessmap_fragment>', 'float roughnessFactor = roughness * tRough;')
      .replace('#include <normal_fragment_maps>', 'normal = normalize((viewMatrix * vec4(tNormalW, 0.0)).xyz);')
      // steep faces get bounce light off the sunlit plain (2026-10-09): a cliff in its own shadow
      // still sees the bright ground below, but the hemisphere light gives a vertical face only the
      // weak sky/ground mean, so the escarpment read near-black from the overview. Indirect on steep
      // faces is lifted up to ×2.3, gated by the brightest directional light's elevation so the lift
      // fades out at dusk — ungated, the faces glowed pale against the unlit plain at 18 h (measured);
      // an additive physically-scaled bounce (k × the ground's direct irradiance) stayed too weak to
      // see at 14 h even at k = 0.45. Tuned by eye at 14 h / 18 h / 21.5 h.
      .replace('#include <aomap_fragment>', `reflectedLight.indirectDiffuse *= tAo; reflectedLight.directDiffuse *= mix(1.0, tAo, 0.35);
#if NUM_DIR_LIGHTS > 0
{
  float steepB = smoothstep(0.35, 0.80, 1.0 - vWNormal.y);
  if (steepB > 0.0) {
    vec3 upV = normalize((viewMatrix * vec4(0.0, 1.0, 0.0, 0.0)).xyz);
    float bestL = -1.0, elev = 0.0;
    for (int i = 0; i < NUM_DIR_LIGHTS; i++) {
      float L = dot(directionalLights[i].color, vec3(0.2126, 0.7152, 0.0722));
      if (L > bestL) { bestL = L; elev = dot(directionalLights[i].direction, upV); }
    }
    reflectedLight.indirectDiffuse *= 1.0 + 1.3 * steepB * smoothstep(0.08, 0.35, elev);
  }
}
#endif`);
  };
  // v14: non-repeating rock faces with strata. v13: control mips + wider blend at range. v12: #38 (landed first) took v11; this branch bumps per the PR #37 review note
  m.customProgramCacheKey = () => 'terrain-splat-v14';
  return m;
}

/** Control textures from packed byte arrays (513² RGBA8, clamp, linear; ctl0/ctl1 carry mips for the splat's distance fringe). */
export function createControlTextures(world, ctl0, ctl1, aux) {
  const res = world.terrain.res;
  const mk = (data, name, mips) => {
    const t = new THREE.DataTexture(data, res, res, THREE.RGBAFormat, THREE.UnsignedByteType);
    t.name = name; t.colorSpace = THREE.NoColorSpace;
    t.wrapS = t.wrapT = THREE.ClampToEdgeWrapping;
    t.minFilter = mips ? THREE.LinearMipmapLinearFilter : THREE.LinearFilter; t.magFilter = THREE.LinearFilter; t.generateMipmaps = mips;
    t.needsUpdate = true;
    return t;
  };
  return { tCtl0: mk(ctl0, 'terrain-ctl0', true), tCtl1: mk(ctl1, 'terrain-ctl1', true), tAux: mk(aux, 'terrain-aux', false) };
}

/** Half-float height texture (R16F) for shaders that need terrain height under a point (water depth). */
export function createHeightTexture(world) {
  const res = world.terrain.res;
  const data = new Uint16Array(res * res);
  const t = new THREE.DataTexture(data, res, res, THREE.RedFormat, THREE.HalfFloatType);
  t.name = 'terrain-height';
  t.wrapS = t.wrapT = THREE.ClampToEdgeWrapping;
  t.minFilter = THREE.LinearFilter; t.magFilter = THREE.LinearFilter; t.generateMipmaps = false;
  t.colorSpace = THREE.NoColorSpace;
  updateHeightTexture(world, t);
  return t;
}

/** Re-encode only sample rect [ix0..ix1]×[iz0..iz1] of the height texture (caller marks the upload rows). */
export function updateHeightTextureRect(world, tex, ix0, iz0, ix1, iz1) {
  const H = world.terrain.heights, d = tex.image.data, res = world.terrain.res;
  for (let iz = iz0; iz <= iz1; iz++) for (let ix = ix0; ix <= ix1; ix++) { const i = iz * res + ix; d[i] = THREE.DataUtils.toHalfFloat(H[i]); }
}

export function updateHeightTexture(world, tex) {
  const H = world.terrain.heights, d = tex.image.data;
  for (let i = 0; i < H.length; i++) d[i] = THREE.DataUtils.toHalfFloat(H[i]);
  tex.clearUpdateRanges();
  tex.needsUpdate = true;
}
