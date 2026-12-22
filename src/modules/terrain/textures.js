// Procedural PBR layer sets for the terrain splat, packed into two DataArrayTextures so the
// splat shader needs only 2 samplers for 6 layers:
//   tAlb layer i : rgb = sRGB-encoded albedo, a = height (for height-based blending)
//   tNrm layer i : rg  = tangent normal xy (0..1), b = roughness, a = ambient occlusion
// Every map is rendered by ctx.textures.gpu() (GLSL snippets, no assets) and read back once.
import * as THREE from 'three';

export const LAYER = Object.freeze({ GRASS: 0, DRY_GRASS: 1, DIRT: 2, ROCK: 3, SAND: 4, MUD: 5 });
export const LAYER_NAMES = ['grass', 'dryGrass', 'dirt', 'rock', 'sand', 'mud'];

// ---- height / albedo / roughness / ao snippets per layer -------------------------------------
// Conventions: height(uv) in 0..1; albedo(uv,h) returns LINEAR colour; rough(uv,h), ao(uv,h) in 0..1.

// De-regularized grass streak field. The old single `tfbm(uv * vec2(1,7), 40)` stamp repeated
// identically every tile and read as a synthetic squiggle motif from midday overview through
// close range. Orientation now drifts with a low-frequency noise, the streak coordinates are
// domain-warped, a second crossed octave interferes, and a patchy mask lets the streak intensity
// come and go — no two areas of the tile share one motif, so the 3.7 m repeat stops reading.
const GRASS_BLADES = /* glsl */ `
vec2 grot(vec2 p, float a){ float c = cos(a), s = sin(a); return vec2(c * p.x - s * p.y, s * p.x + c * p.y); }
float bladesField(vec2 uv){
  float ang = tnoise(uv, 3.0, uSeed + 33.0) * 2.2;
  vec2 wp = grot(uv, ang) * vec2(1.0, 6.0)
          + 0.12 * vec2(tnoise(uv, 7.0, uSeed + 39.0), tnoise(uv, 7.0, uSeed + 45.0));
  float b1 = tfbm(wp, 34.0, 3, uSeed + 9.0);
  float b2 = tfbm(grot(uv, 1.5 - ang) * vec2(4.5, 2.5) + 0.61, 47.0, 2, uSeed + 51.0);
  return 0.62 * b1 + 0.38 * b2;
}
float bladesMask(vec2 uv){
  return 0.35 + 0.65 * smoothstep(0.30, 0.70, tfbm(uv, 2.0, 2, uSeed + 57.0) * 0.5 + 0.5);
}`;

const GRASS = {
  seed: 11, normalStrength: 0.09,
  height: /* glsl */ `${GRASS_BLADES}
float height(vec2 uv){
  vec2 w = tworley(uv, 34.0, uSeed);
  float tuft = 1.0 - smoothstep(0.05, 0.75, w.x);
  vec2 w2 = tworley(uv + 0.37, 61.0, uSeed + 5.0);
  float tuft2 = 1.0 - smoothstep(0.05, 0.8, w2.x);
  float blades = bladesField(uv) * bladesMask(uv);
  float soil = tfbm(uv, 5.0, 4, uSeed + 1.0) * 0.5 + 0.5;
  float fine = tfbm(uv, 110.0, 2, uSeed + 3.0) * 0.5 + 0.5;
  return clamp(0.22 * soil + 0.32 * tuft + 0.22 * tuft2 + 0.16 * blades + 0.08 * fine, 0.0, 1.0);
}`,
  albedo: /* glsl */ `
vec3 albedo(vec2 uv, float h){
  float pt = tfbm(uv, 3.0, 3, uSeed + 21.0) * 0.5 + 0.5;
  float blades = bladesField(uv) * bladesMask(uv);
  vec3 soil = vec3(0.145, 0.092, 0.056);
  vec3 dark = vec3(0.058, 0.076, 0.034);
  vec3 tip  = vec3(0.160, 0.185, 0.082);
  vec3 dry  = vec3(0.390, 0.295, 0.135);
  vec3 g = mix(dark, tip, smoothstep(0.3, 0.85, h));
  g = mix(g, dry, smoothstep(0.55, 0.8, pt) * 0.55);
  g = mix(g, g * vec3(1.15, 1.1, 0.8), smoothstep(0.55, 0.95, blades) * 0.34);
  vec3 c = mix(soil, g, smoothstep(0.14, 0.38, h));
  c *= 0.94 + 0.12 * hash12(floor(uv * 1024.0) + uSeed);
  return c;
}`,
  roughness: 'float rough(vec2 uv, float h){ return 0.92 - 0.14 * h; }',
  ao: 'float ao(vec2 uv, float h){ return mix(0.55, 1.0, smoothstep(0.1, 0.8, h)); }',
};

const DRY_GRASS = {
  seed: 23, normalStrength: 0.09,
  height: GRASS.height,
  albedo: /* glsl */ `
vec3 albedo(vec2 uv, float h){
  float pt = tfbm(uv, 3.0, 3, uSeed + 21.0) * 0.5 + 0.5;
  float blades = bladesField(uv) * bladesMask(uv);
  vec3 soil = vec3(0.200, 0.122, 0.062);
  vec3 dark = vec3(0.238, 0.163, 0.068);
  vec3 tip  = vec3(0.520, 0.360, 0.115);
  vec3 grn  = vec3(0.215, 0.215, 0.082);
  vec3 g = mix(dark, tip, smoothstep(0.3, 0.85, h));
  g = mix(g, grn, smoothstep(0.62, 0.85, pt) * 0.5);
  g = mix(g, g * vec3(1.12, 1.08, 0.9), smoothstep(0.55, 0.95, blades) * 0.34);
  vec3 c = mix(soil, g, smoothstep(0.14, 0.38, h));
  c *= 0.94 + 0.12 * hash12(floor(uv * 1024.0) + uSeed);
  return c;
}`,
  roughness: 'float rough(vec2 uv, float h){ return 0.9 - 0.12 * h; }',
  ao: GRASS.ao,
};

// Non-repeating dried-crack field. The old single 7-cell worley lattice darkened identically
// every tile and read as a stamped crack motif on the red dirt. Cracks now wobble off the
// voronoi edge, come in two scales, and a low-frequency zone mask fades them in and out, so no
// crack pattern repeats recognisably at close range.
const DIRT_CRACKS = /* glsl */ `
float crackZone(vec2 uv){
  return smoothstep(0.30, 0.62, tfbm(uv, 2.5, 2, uSeed + 41.0) * 0.5 + 0.5);
}
float crackField(vec2 uv){
  vec2 wob = 0.05 * vec2(tnoise(uv, 5.0, uSeed + 21.0), tnoise(uv, 5.0, uSeed + 27.0));
  vec2 c = tworley(uv + wob, 7.0, uSeed + 4.0);
  float cr1 = 1.0 - smoothstep(0.0, 0.045, c.y - c.x);
  vec2 c2 = tworley(uv + 0.43 - wob, 15.0, uSeed + 33.0);
  float cr2 = 1.0 - smoothstep(0.0, 0.035, c2.y - c2.x);
  float zone = crackZone(uv);
  return cr1 * (0.2 + 0.8 * zone) * 0.85 + cr2 * (1.0 - zone) * 0.5;
}`;

const DIRT = {
  seed: 37, normalStrength: 0.07,
  height: /* glsl */ `${DIRT_CRACKS}
float pebbles(vec2 uv){
  vec2 w = tworley(uv, 48.0, uSeed + 2.0);
  float mask = step(0.62, hash12(floor(uv * 48.0) + uSeed));
  return smoothstep(0.42, 0.1, w.x) * mask;
}
float height(vec2 uv){
  float base = tfbm(uv, 6.0, 5, uSeed) * 0.5 + 0.5;
  float peb = pebbles(uv);
  float crack = crackField(uv);
  float fine = tfbm(uv, 90.0, 2, uSeed + 8.0) * 0.5 + 0.5;
  float ruts = tfbm(uv * vec2(3.0, 1.0), 6.0, 3, uSeed + 12.0) * 0.5 + 0.5;
  return clamp(0.36 * base + 0.32 * peb + 0.12 * fine + 0.12 * ruts - 0.12 * crack + 0.1, 0.0, 1.0);
}`,
  albedo: /* glsl */ `
vec3 albedo(vec2 uv, float h){
  float peb = pebbles(uv);
  float crack = crackField(uv);
  float lf = tfbm(uv, 2.0, 3, uSeed + 30.0) * 0.5 + 0.5;
  // V2 part 1a: laterite red, not grey-tan. This layer is BOTH the procedural fallback and the
  // per-channel re-tint anchor for the dry_ground_rocks photo that overwrites it at runtime, so
  // these ratios drive every dirt pixel on the map (patches, cut banks, the apron). The old matrix
  // (hi 0.360/0.200/0.118) plus a COOL lf drift (×(0.88, 0.96, 1.06) + 0.03) and grey-brown stones
  // measured sRGB R/G 1.13–1.18 on the patches — the review-flagged mauve-brown read from altitude.
  // Sizing through the measured display transfer (matrix→screen R/G exponent ≈0.28 close / ≈0.13
  // far — ACES's shoulder plus mip averaging desaturate red at distance): the anchor is the Poly
  // Haven source palette itself, sRGB (148,115,78) R/G 1.29; matrix 3.0 linear lands the close view
  // just past it toward true laterite (2.5YR) and the far view within its drift budget.
  vec3 lo = vec3(0.150, 0.050, 0.030);
  vec3 hi = vec3(0.360, 0.121, 0.075);
  vec3 col = mix(lo, hi, smoothstep(0.2, 0.75, h));
  col = mix(col, col * vec3(1.06, 0.94, 0.82), smoothstep(0.4, 0.7, lf) * 0.45);
  vec3 stone = mix(vec3(0.30, 0.185, 0.115), vec3(0.46, 0.285, 0.175), hash12(floor(uv * 48.0) + 3.0));
  col = mix(col, stone, smoothstep(0.2, 0.6, peb));
  col *= 1.0 - 0.24 * crack;
  col *= 0.92 + 0.16 * hash12(floor(uv * 1024.0) + uSeed);
  return col;
}`,
  roughness: 'float rough(vec2 uv, float h){ return 0.96 - 0.12 * h; }',
  ao: 'float ao(vec2 uv, float h){ return mix(0.6, 1.0, smoothstep(0.1, 0.7, h)); }',
};

const ROCK = {
  seed: 53, normalStrength: 0.16,
  height: /* glsl */ `
float height(vec2 uv){
  float big = tridged(uv, 2.0, 3, uSeed);
  float mid = tfbm(uv, 9.0, 4, uSeed + 3.0) * 0.5 + 0.5;
  vec2 c = tworley(uv, 4.0, uSeed + 7.0);
  float crack = 1.0 - smoothstep(0.0, 0.06, c.y - c.x);
  vec2 c2 = tworley(uv + 0.5, 11.0, uSeed + 17.0);
  float crack2 = 1.0 - smoothstep(0.0, 0.035, c2.y - c2.x);
  float grain = tfbm(uv, 160.0, 2, uSeed + 11.0) * 0.5 + 0.5;
  float exfol = smoothstep(0.3, 0.7, tfbm(uv, 3.0, 2, uSeed + 13.0) * 0.5 + 0.5);
  return clamp(0.42 * big + 0.28 * mid + 0.08 * grain + 0.16 * exfol - 0.22 * crack - 0.1 * crack2 + 0.06, 0.0, 1.0);
}`,
  albedo: /* glsl */ `
vec3 albedo(vec2 uv, float h){
  float mid = tfbm(uv, 9.0, 4, uSeed + 3.0) * 0.5 + 0.5;
  vec2 c = tworley(uv, 4.0, uSeed + 7.0);
  float crack = 1.0 - smoothstep(0.0, 0.06, c.y - c.x);
  float sp = hash12(floor(uv * 1024.0) + uSeed);
  float sp2 = hash12(floor(uv * 512.0) + uSeed + 9.0);
  vec3 col = mix(vec3(0.078, 0.066, 0.056), vec3(0.290, 0.252, 0.212), mid);
  col = mix(col, vec3(0.380, 0.262, 0.205), step(0.86, sp) * 0.7);    // pink feldspar
  col = mix(col, vec3(0.045, 0.042, 0.040), step(0.88, sp2) * 0.6);   // biotite
  float lich = tfbm(uv, 12.0, 3, uSeed + 5.0) * 0.5 + 0.5;
  float lich2 = tfbm(uv + 0.3, 7.0, 3, uSeed + 25.0) * 0.5 + 0.5;
  col = mix(col, vec3(0.300, 0.128, 0.018), smoothstep(0.72, 0.86, lich) * 0.45);  // orange lichen
  col = mix(col, vec3(0.140, 0.155, 0.072), smoothstep(0.72, 0.86, lich2) * 0.45); // grey-green lichen
  float stain = tfbm(uv * vec2(1.0, 5.0), 6.0, 3, uSeed + 31.0) * 0.5 + 0.5;
  col *= mix(0.55, 1.05, smoothstep(0.30, 0.70, stain));                            // water streaks
  col *= mix(0.28, 1.10, smoothstep(0.03, 0.62, h));                                // dark crevices
  col *= 1.0 - 0.62 * crack;
  return col;
}`,
  roughness: 'float rough(vec2 uv, float h){ return 0.7 + 0.22 * (1.0 - h); }',
  ao: 'float ao(vec2 uv, float h){ return mix(0.45, 1.0, smoothstep(0.05, 0.7, h)); }',
};

const SAND = {
  // V2 part 1b (terrain r4 review item #3, spec §1): the ripple field was tuned invisible. The
  // baked normal measured meanTilt 27° but ZERO band coherence at the ripple period — the tilt was
  // all pebble/fine speckle (maxTilt 44.8° already saturating), so raising normalStrength alone
  // would clip the speckle harder and add no bands. The fix REBALANCES the height shares so the
  // ripple is the dominant term: 0.28 → 0.40 ripple, pebble 0.4 → 0.22, fine 0.12 → 0.06, lf
  // 0.30 → 0.22 (shares sum 1.0 + base 0.1); warp 0.6 → 0.25 keeps crests quasi-parallel; and
  // normalStrength 0.05 → 0.08 puts the band tilt near MUD's calibrated plate relief without
  // clipping. The albedo keys on h, so crest-brightening banding follows automatically.
  seed: 71, normalStrength: 0.08,
  height: /* glsl */ `
float height(vec2 uv){
  float warp = tnoise(uv, 3.0, uSeed) * 0.25;
  float ripple = sin((uv.y * 14.0 + warp) * 6.2831853) * 0.5 + 0.5;
  float fine = tfbm(uv, 120.0, 2, uSeed + 3.0) * 0.5 + 0.5;
  float lf = tfbm(uv, 5.0, 3, uSeed + 7.0) * 0.5 + 0.5;
  vec2 w = tworley(uv, 30.0, uSeed + 11.0);
  float peb = smoothstep(0.35, 0.08, w.x) * step(0.82, hash12(floor(uv * 30.0) + uSeed));
  return clamp(0.40 * ripple + 0.22 * lf + 0.06 * fine + 0.22 * peb + 0.1, 0.0, 1.0);
}`,
  albedo: /* glsl */ `
vec3 albedo(vec2 uv, float h){
  float lf = tfbm(uv, 2.0, 3, uSeed + 19.0) * 0.5 + 0.5;
  vec2 w = tworley(uv, 30.0, uSeed + 11.0);
  float peb = smoothstep(0.35, 0.08, w.x) * step(0.82, hash12(floor(uv * 30.0) + uSeed));
  vec3 pale = vec3(0.345, 0.252, 0.145);
  vec3 dark = vec3(0.175, 0.122, 0.068);
  vec3 col = mix(dark, pale, smoothstep(0.2, 0.7, h));
  col = mix(col, col * 0.72, smoothstep(0.55, 0.75, lf));                             // damp patches
  col = mix(col, vec3(0.290, 0.250, 0.205), smoothstep(0.3, 0.7, peb));
  col *= 0.93 + 0.14 * hash12(floor(uv * 1024.0) + uSeed);
  return col;
}`,
  roughness: 'float rough(vec2 uv, float h){ return 0.86; }',
  ao: 'float ao(vec2 uv, float h){ return mix(0.8, 1.0, h); }',
};

const MUD = {
  seed: 89, normalStrength: 0.11,
  height: /* glsl */ `
float height(vec2 uv){
  vec2 c = tworley(uv, 9.0, uSeed);
  float crack = 1.0 - smoothstep(0.0, 0.09, c.y - c.x);
  float plate = 1.0 - c.x * 0.6;
  vec2 c2 = tworley(uv + 0.21, 23.0, uSeed + 3.0);
  float crack2 = 1.0 - smoothstep(0.0, 0.05, c2.y - c2.x);
  float fine = tfbm(uv, 50.0, 3, uSeed + 5.0) * 0.5 + 0.5;
  float lf = tfbm(uv, 4.0, 3, uSeed + 9.0) * 0.5 + 0.5;
  float dried = smoothstep(0.45, 0.7, lf);
  // wet mud is smooth; only dried crusts curl into plates and crack. Cracks and plate domes used to run at
  // half strength through the wet mud too, so every riverbank read as crazy paving at close range
  float plateD = mix(0.62, plate, dried);
  return clamp(0.5 * plateD + 0.15 * fine + 0.2 * lf - 0.45 * crack * dried - 0.15 * crack2 * dried, 0.0, 1.0);
}`,
  albedo: /* glsl */ `
vec3 albedo(vec2 uv, float h){
  vec2 c = tworley(uv, 9.0, uSeed);
  float crack = 1.0 - smoothstep(0.0, 0.09, c.y - c.x);
  float lf = tfbm(uv, 4.0, 3, uSeed + 9.0) * 0.5 + 0.5;
  float dried = smoothstep(0.45, 0.7, lf);
  float algae = smoothstep(0.55, 0.75, tfbm(uv, 6.0, 3, uSeed + 41.0) * 0.5 + 0.5);
  vec3 wetc = vec3(0.075, 0.050, 0.028);
  vec3 dryc = vec3(0.290, 0.195, 0.098);
  vec3 col = mix(wetc, dryc, dried);
  col = mix(col, vec3(0.105, 0.150, 0.030), algae * 0.7 * (1.0 - dried));
  col *= mix(0.55, 1.05, smoothstep(0.1, 0.8, h));
  col *= 1.0 - 0.5 * crack * dried;   // crack lines only in the dried crust (wet mud has none)
  col *= 0.94 + 0.12 * hash12(floor(uv * 1024.0) + uSeed);
  return col;
}`,
  roughness: /* glsl */ `float rough(vec2 uv, float h){
  float lf = tfbm(uv, 4.0, 3, uSeed + 9.0) * 0.5 + 0.5;
  return mix(0.45, 0.85, smoothstep(0.45, 0.7, lf));
}`,
  ao: 'float ao(vec2 uv, float h){ return mix(0.45, 1.0, smoothstep(0.05, 0.7, h)); }',
};

export const LAYER_SPECS = [GRASS, DRY_GRASS, DIRT, ROCK, SAND, MUD];

/**
 * Build the two packed texture arrays. Returns { tAlb, tNrm, size, dispose() }.
 * Each layer costs 3 GPU passes at size²; the intermediate render targets are released after readback.
 */
export function buildLayerArrays(ctx, { size = 1024, anisotropy = 8 } = {}) {
  const tex = ctx.textures;
  const renderer = ctx.renderer;
  const n = LAYER_SPECS.length;
  const albData = new Uint8Array(size * size * 4 * n);
  const nrmData = new Uint8Array(size * size * 4 * n);
  const slice = new Uint8Array(size * size * 4);

  for (let i = 0; i < n; i++) {
    const spec = LAYER_SPECS[i];
    const seed = spec.seed + (ctx.world.seed % 1000) * 0.01;
    const heightTex = tex.gpu(`${spec.height}\nvec4 shade(vec2 uv){ return vec4(vec3(height(uv)), 1.0); }`,
      { size, type: THREE.HalfFloatType, mipmaps: false, seed });
    const albTex = tex.gpu(`${spec.height}\n${spec.albedo}\nvec4 shade(vec2 uv){ float h = texture(uH, uv).r; vec3 c = clamp(albedo(uv, h), 0.0, 1.0); return vec4(linearToSRGBv(c), h); }`,
      { size, uniforms: { uH: heightTex }, mipmaps: false, seed });
    const nrmTex = tex.gpu(`${spec.height}\n${spec.roughness}\n${spec.ao}
vec4 shade(vec2 uv){
  float px = 1.0 / uSize;
  float l = texture(uH, uv + vec2(-px, 0.0)).r, r = texture(uH, uv + vec2(px, 0.0)).r;
  float d = texture(uH, uv + vec2(0.0, -px)).r, u = texture(uH, uv + vec2(0.0, px)).r;
  float h = texture(uH, uv).r;
  vec3 nn = normalize(vec3((l - r) * uStrength * uSize * 0.5, (d - u) * uStrength * uSize * 0.5, 1.0));
  return vec4(nn.xy * 0.5 + 0.5, clamp(rough(uv, h), 0.0, 1.0), clamp(ao(uv, h), 0.0, 1.0));
}`, { size, uniforms: { uH: heightTex, uStrength: spec.normalStrength }, mipmaps: false, seed });

    renderer.readRenderTargetPixels(albTex.userData.renderTarget, 0, 0, size, size, slice);
    albData.set(slice, i * size * size * 4);
    renderer.readRenderTargetPixels(nrmTex.userData.renderTarget, 0, 0, size, size, slice);
    nrmData.set(slice, i * size * size * 4);

    for (const t of [heightTex, albTex, nrmTex]) { t.userData.renderTarget?.dispose(); t.dispose(); }
  }

  const make = (data, name) => {
    const t = new THREE.DataArrayTexture(data, size, size, n);
    t.name = name;
    t.format = THREE.RGBAFormat; t.type = THREE.UnsignedByteType;
    t.colorSpace = THREE.NoColorSpace; // albedo is sRGB-encoded bytes, decoded manually in the splat shader
    t.wrapS = t.wrapT = THREE.RepeatWrapping;
    t.minFilter = THREE.LinearMipmapLinearFilter; t.magFilter = THREE.LinearFilter;
    t.generateMipmaps = true;
    t.anisotropy = Math.max(1, Math.min(anisotropy, tex.maxAnisotropy || 1));
    t.needsUpdate = true;
    return t;
  };
  const tAlb = make(albData, 'terrain-albedo-array');
  const tNrm = make(nrmData, 'terrain-normal-array');
  return { tAlb, tNrm, size, layers: n, dispose() { tAlb.dispose(); tNrm.dispose(); } };
}

/** Tileable water normal map (rg = xy, b = z), 512². */
export function buildWaterNormal(ctx, { size = 512, anisotropy = 4 } = {}) {
  return ctx.textures.gpu(/* glsl */ `
float hgt(vec2 uv){
  float a = tfbm(uv, 5.0, 4, uSeed);
  float b = tfbm(uv * vec2(2.0, 1.0) + 0.3, 9.0, 3, uSeed + 7.0);
  float c = tnoise(uv + 0.6, 21.0, uSeed + 13.0);
  return a * 0.55 + b * 0.3 + c * 0.15;
}
vec4 shade(vec2 uv){
  float px = 1.0 / uSize;
  float l = hgt(uv + vec2(-px, 0.0)), r = hgt(uv + vec2(px, 0.0));
  float d = hgt(uv + vec2(0.0, -px)), u = hgt(uv + vec2(0.0, px));
  vec3 nn = normalize(vec3((l - r) * 26.0, (d - u) * 26.0, 1.0));
  return vec4(nn * 0.5 + 0.5, 1.0);
}`, { key: 'terrain:waterNormal', size, seed: 3, mipmaps: true, anisotropy });
}

// ---- Wave V1 §2: close-range detail normals ------------------------------------------------------
// Two fine tileables layered OVER the composed splat normal (material.js) at tilings the layer
// arrays don't carry: ~1.4 m fractured-rock plates for kopje/boulder faces (the round-2 critic's
// flat-shading tell at raking light) and ~0.55 m grass-ground tuft micro-bump. Generated once
// beside the splat sources; the splat shader fades them 80–220 m so distant pixels never sample.
export function buildDetailNormals(ctx, { size = 512, anisotropy = 4 } = {}) {
  const tRock = ctx.textures.gpu(/* glsl */ `
float dhgt(vec2 uv){
  // fracture plates: tridged facets at two scales, cross-cut by worley cracks, plus grain
  float plates = tridged(uv, 3.0, 3, uSeed);
  float plates2 = tridged(uv + 0.37, 7.0, 2, uSeed + 5.0);
  vec2 c = tworley(uv, 6.0, uSeed + 3.0);
  float crack = 1.0 - smoothstep(0.0, 0.045, c.y - c.x);
  vec2 c2 = tworley(uv + 0.44, 14.0, uSeed + 9.0);
  float crack2 = 1.0 - smoothstep(0.0, 0.035, c2.y - c2.x);
  float grain = tfbm(uv, 90.0, 2, uSeed + 13.0) * 0.5 + 0.5;
  return 0.48 * plates + 0.22 * plates2 + 0.12 * grain - 0.58 * crack - 0.26 * crack2;
}
vec4 shade(vec2 uv){
  float px = 1.0 / uSize;
  float l = dhgt(uv + vec2(-px, 0.0)), r = dhgt(uv + vec2(px, 0.0));
  float d = dhgt(uv + vec2(0.0, -px)), u = dhgt(uv + vec2(0.0, px));
  vec3 nn = normalize(vec3((l - r) * 0.85 * uSize * 0.5, (d - u) * 0.85 * uSize * 0.5, 1.0));
  return vec4(nn * 0.5 + 0.5, 1.0);
}`, { key: 'terrain:detailRock', size, seed: 131, mipmaps: true, anisotropy });
  const tGrass = ctx.textures.gpu(/* glsl */ `
float ghgt(vec2 uv){
  // ground micro-bump: hummocks, a tuft lattice and fine blade grain — gentle, this only has to
  // break the smooth ground plane at grazing light, not compete with the grass instance field
  vec2 w = tworley(uv, 7.0, uSeed + 21.0);
  float clump = 1.0 - smoothstep(0.0, 0.85, w.x);
  float fine = tfbm(uv, 110.0, 2, uSeed + 25.0) * 0.5 + 0.5;
  float mat = tfbm(uv, 5.0, 2, uSeed + 29.0) * 0.5 + 0.5;
  return 0.42 * clump + 0.30 * fine + 0.28 * mat;
}
vec4 shade(vec2 uv){
  float px = 1.0 / uSize;
  float l = ghgt(uv + vec2(-px, 0.0)), r = ghgt(uv + vec2(px, 0.0));
  float d = ghgt(uv + vec2(0.0, -px)), u = ghgt(uv + vec2(0.0, px));
  vec3 nn = normalize(vec3((l - r) * 0.38 * uSize * 0.5, (d - u) * 0.38 * uSize * 0.5, 1.0));
  return vec4(nn * 0.5 + 0.5, 1.0);
}`, { key: 'terrain:detailGrass', size, seed: 137, mipmaps: true, anisotropy });
  return {
    tRock, tGrass,
    dispose() { ctx.textures.dispose('terrain:detailRock'); ctx.textures.dispose('terrain:detailGrass'); },
  };
}

// ---- authored photo layers (ARCHITECTURE §8, 2026-09-24) ---------------------------------------
// Scanned CC0 ground sets replace procedural layers when present. Each set is a colour map plus a
// "surface" map packing tangent normal X/Y (OpenGL) in r/g and roughness in b. The photo's mean colour
// is RE-TINTED to the procedural layer's mean (per channel, in linear) so the scan contributes real
// structure — pebbles, cracks, withered blades — without shifting the art-directed palette or the
// biome colour balance. Height (alpha, drives height-blending) is the scan's luminance, contrast-
// stretched; AO is a gentle cavity term from it. Missing files leave the procedural layer in place.
// Since 2026-09-25 the sets are the Poly Haven 1k originals (colour + OpenGL normal + roughness as
// three separate files); the packed surface map is composed from them at load. The 2026-09-24
// half-res habitta packs stay wired as a fallback in case the originals ever go missing.
export const PHOTO_LAYERS = [
  {
    layer: LAYER.DRY_GRASS,
    color: 'textures/polyhaven/withered_grass/withered_grass_diff_1k.jpg',
    normal: 'textures/polyhaven/withered_grass/withered_grass_nor_gl_1k.jpg',
    rough: 'textures/polyhaven/withered_grass/withered_grass_rough_1k.jpg',
    colorFallback: 'textures/polyhaven-via-habitta/grass-color.jpg',
    surfaceFallback: 'textures/polyhaven-via-habitta/grass-surface.jpg',
  },
  {
    layer: LAYER.DIRT,
    color: 'textures/polyhaven/dry_ground_rocks/dry_ground_rocks_diff_1k.jpg',
    normal: 'textures/polyhaven/dry_ground_rocks/dry_ground_rocks_nor_gl_1k.jpg',
    rough: 'textures/polyhaven/dry_ground_rocks/dry_ground_rocks_rough_1k.jpg',
    colorFallback: 'textures/polyhaven-via-habitta/earth-color.jpg',
    surfaceFallback: 'textures/polyhaven-via-habitta/earth-surface.jpg',
  },
  {
    layer: LAYER.ROCK,
    color: 'textures/polyhaven/rock_boulder_dry/rock_boulder_dry_diff_1k.jpg',
    normal: 'textures/polyhaven/rock_boulder_dry/rock_boulder_dry_nor_gl_1k.jpg',
    rough: 'textures/polyhaven/rock_boulder_dry/rock_boulder_dry_rough_1k.jpg',
    colorFallback: 'textures/polyhaven-via-habitta/rock-color.jpg',
    surfaceFallback: 'textures/polyhaven-via-habitta/rock-surface.jpg',
  },
];

const s2l = (c) => { c /= 255; return c <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4); };
const l2s = (c) => { c = c <= 0.0031308 ? c * 12.92 : 1.055 * Math.pow(c, 1 / 2.4) - 0.055; return Math.max(0, Math.min(255, Math.round(c * 255))); };

/** Pixels of an image scaled to size², rows bottom-up (the render-target readback order). */
function imagePixels(img, size) {
  const cv = new OffscreenCanvas(size, size);
  const g = cv.getContext('2d', { willReadFrequently: true });
  g.translate(0, size); g.scale(1, -1); // flip: match readRenderTargetPixels' bottom-up rows (keeps normal Y sign)
  g.drawImage(img, 0, 0, size, size);
  return g.getImageData(0, 0, size, size).data;
}

/**
 * Load one photo set as { c, s }: colour pixels and a surface pack (normal XY in r/g, roughness in b).
 * Prefers the Poly Haven originals (colour + OpenGL normal + roughness as separate maps, packed here
 * so the splat shader keeps its 2-sampler layout); falls back to the legacy pre-packed pair
 * (2026-09-24 habitta files). Resolves null when neither is available → procedural layer kept.
 * All maps go through the same imagePixels flip, so the normal Y sign stays consistent with the
 * pre-packed path.
 */
async function loadLayerSet(ctx, set, size) {
  if (set.color && set.normal && set.rough) {
    const [col, nrm, rgh] = await Promise.all([
      ctx.assets.texture(set.color, { srgb: true }),
      ctx.assets.texture(set.normal),
      ctx.assets.texture(set.rough),
    ]);
    if (col?.image && nrm?.image && rgh?.image) {
      const c = imagePixels(col.image, size);
      const n = imagePixels(nrm.image, size);
      const r = imagePixels(rgh.image, size);
      const s = new Uint8ClampedArray(size * size * 4);
      for (let i = 0; i < size * size; i++) {
        s[i * 4] = n[i * 4]; s[i * 4 + 1] = n[i * 4 + 1]; s[i * 4 + 2] = r[i * 4]; s[i * 4 + 3] = 255;
      }
      return { c, s };
    }
  }
  if (set.colorFallback && set.surfaceFallback) {
    const [col, surf] = await Promise.all([
      ctx.assets.texture(set.colorFallback, { srgb: true }),
      ctx.assets.texture(set.surfaceFallback),
    ]);
    if (col?.image && surf?.image) return { c: imagePixels(col.image, size), s: imagePixels(surf.image, size) };
  }
  return null;
}

/** Overwrite procedural layers in S.layers with photo sets. Resolves the list of layers replaced. */
export async function applyPhotoLayers(ctx, layers, sets = PHOTO_LAYERS) {
  const { size, tAlb, tNrm } = layers;
  const A = tAlb.image.data, N = tNrm.image.data;
  const px = size * size;
  const done = [];
  await Promise.all(sets.map(async (set) => {
    const pix = await loadLayerSet(ctx, set, size);
    if (!pix) return;
    const { c, s } = pix;
    const base = set.layer * px * 4;
    // procedural and photo means (linear)
    const pm = [0, 0, 0], fm = [0, 0, 0];
    let lmin = 1, lmax = 0;
    for (let i = 0; i < px; i += 7) {
      for (let k = 0; k < 3; k++) { pm[k] += s2l(A[base + i * 4 + k]); fm[k] += s2l(c[i * 4 + k]); }
    }
    const k3 = [0, 1, 2].map((k) => (pm[k] / Math.max(1e-4, fm[k])));
    const lum = new Float32Array(px);
    for (let i = 0; i < px; i++) {
      const l = 0.2126 * s2l(c[i * 4]) + 0.7152 * s2l(c[i * 4 + 1]) + 0.0722 * s2l(c[i * 4 + 2]);
      lum[i] = l; if (l < lmin) lmin = l; if (l > lmax) lmax = l;
    }
    const lr = 1 / Math.max(1e-4, lmax - lmin);
    for (let i = 0; i < px; i++) {
      const o = base + i * 4, h = (lum[i] - lmin) * lr;
      A[o] = l2s(s2l(c[i * 4]) * k3[0]); A[o + 1] = l2s(s2l(c[i * 4 + 1]) * k3[1]); A[o + 2] = l2s(s2l(c[i * 4 + 2]) * k3[2]);
      A[o + 3] = Math.round(h * 255);
      N[o] = s[i * 4]; N[o + 1] = s[i * 4 + 1]; N[o + 2] = s[i * 4 + 2];
      N[o + 3] = Math.round((0.55 + 0.45 * Math.min(1, h * 1.6)) * 255);
    }
    done.push(LAYER_NAMES[set.layer]);
  }));
  if (done.length) { tAlb.needsUpdate = true; tNrm.needsUpdate = true; }
  return done;
}
