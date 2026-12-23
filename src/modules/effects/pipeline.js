// Post-processing pipeline. Pass order (high tier), draw calls in [brackets]:
//   ScenePass      scene → sceneRT (HalfFloat, MSAA, float depth texture)          [scene]
//   AOPass         GTAO from depth only (normals reconstructed) + Poisson denoise  [2]
//   ResolvePass    sceneRT × AO, heat-haze refraction → composer read buffer        [1]
//   ParticlesPass  instanced soft particles drawn over the read buffer              [1]
//   BloomPass      threshold → 4-level 13-tap mip chain → tent upsample (¼ res)     [7]
//   GradePass      + bloom, exposure/contrast/saturation/warmth, vignette, grain    [1]
//   FXAAPass | SMAAPass                                                             [1 | 3]
//   OutputPass     ACES tone mapping + sRGB (renderer.toneMappingExposure)          [1]
// sceneRT is never a render target while its depth is sampled, so there are no feedback loops.
import * as THREE from 'three';
import { EffectComposer } from 'three/examples/jsm/postprocessing/EffectComposer.js';
import { Pass, FullScreenQuad } from 'three/examples/jsm/postprocessing/Pass.js';
import { GTAOPass } from 'three/examples/jsm/postprocessing/GTAOPass.js';
import { UnrealBloomPass } from 'three/examples/jsm/postprocessing/UnrealBloomPass.js';
import { SMAAPass } from 'three/examples/jsm/postprocessing/SMAAPass.js';
import { FXAAPass } from 'three/examples/jsm/postprocessing/FXAAPass.js';
import { OutputPass } from 'three/examples/jsm/postprocessing/OutputPass.js';
import { GLSL_NOISE } from '../../core/Textures.js';
import { HAZE_GLSL } from './heatHaze.js';

export const TIERS = {
  high: { msaa: 4, ao: true, aoSamples: 16, aoScale: 1.0, bloom: true, haze: true, aa: 'taa' },   // Wave V1: TAA at high; setAA('fxaa') is the A/B + fallback escape
  medium: { msaa: 2, ao: true, aoSamples: 8, aoScale: 0.5, bloom: true, haze: true, aa: 'fxaa' },
  low: { msaa: 0, ao: false, aoSamples: 0, aoScale: 0.5, bloom: false, haze: false, aa: 'fxaa' },
};

// scene-linear radiance of the scotopic floor, per unit of environment's getNightFloor() (round 9).
// 0.13 × the full-moon floor (~0.048) puts the floor at ~10/255-equivalent — just below the moonlit-
// field level in the same frames, so shadowed geometry lifts to legible without inverting (shadows
// must never read brighter than moonlit ground, or the frame stops reading as night). Calibrated on
// the real GPU against the blind-round-8 gates; art-directed, see GradePass shader note.
const NIGHT_FLOOR_GAIN = 0.13;

const VERT = /* glsl */ `
varying vec2 vUv;
void main() { vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }
`;

// ---------------------------------------------------------------- passes

class ScenePass extends Pass {
  constructor(scene, camera, target) {
    super();
    this.scene = scene; this.camera = camera; this.target = target;
    this.needsSwap = false;
  }
  render(renderer) {
    const oc = renderer.autoClear;
    renderer.autoClear = false;
    renderer.setRenderTarget(this.target);
    renderer.clear();
    renderer.render(this.scene, this.camera);
    renderer.autoClear = oc;
  }
  setSize(w, h) { this.target.setSize(w, h); }
}

/** GTAO fed with the scene depth texture only: no second scene render for normals. */
class AOPass extends GTAOPass {
  constructor(scene, camera, w, h, depthTexture, scale, params) {
    const sw = Math.max(2, Math.round(w * scale)), sh = Math.max(2, Math.round(h * scale));
    super(scene, camera, sw, sh);
    this.scaleFactor = scale;
    this.setGBuffer(depthTexture, undefined);
    this.normalRenderTarget.dispose(); // unused: normals are reconstructed from depth
    this.output = GTAOPass.OUTPUT.Off;
    this.needsSwap = false;
    this.updateGtaoMaterial({
      radius: params.radius, distanceExponent: 1, thickness: params.thickness ?? 1, distanceFallOff: 1,
      scale: params.scale ?? 1, samples: params.samples, screenSpaceRadius: false,
    });
    this.updatePdMaterial({ lumaPhi: 10, depthPhi: 2, normalPhi: 3, radius: 4, radiusExponent: 1, rings: 2, samples: 16 });
    this.gtaoMaterial.needsUpdate = true;
    this.pdMaterial.needsUpdate = true;
  }
  setSize(w, h) {
    const sw = Math.max(2, Math.round(w * this.scaleFactor)), sh = Math.max(2, Math.round(h * this.scaleFactor));
    this.width = sw; this.height = sh;
    this.gtaoRenderTarget.setSize(sw, sh);
    this.pdRenderTarget.setSize(sw, sh);
    this.gtaoMaterial.uniforms.resolution.value.set(sw, sh);
    this.pdMaterial.uniforms.resolution.value.set(sw, sh);
  }
}

class ResolvePass extends Pass {
  constructor(sceneRT, aoTexture, camera) {
    super();
    this.sceneRT = sceneRT; this.camera = camera;
    this.needsSwap = true;
    this.uniforms = {
      tScene: { value: null }, tAO: { value: aoTexture }, uAO: { value: 1 },
      uHaze: { value: 0 }, uHazeNear: { value: 120 }, uHazeFar: { value: 650 }, uHazeAmp: { value: 3 }, uHazeHeight: { value: 18 }, uGroundY: { value: 0 },
      uTime: { value: 0 }, uResolution: { value: new THREE.Vector2(1, 1) }, uProjInv: { value: new THREE.Matrix4() }, uCamWorld: { value: new THREE.Matrix4() },
      tDepth: { value: null },
    };
    this.material = new THREE.ShaderMaterial({
      uniforms: this.uniforms, vertexShader: VERT,
      fragmentShader: /* glsl */ `
uniform sampler2D tScene;
uniform sampler2D tAO;
uniform float uAO;
varying vec2 vUv;
${GLSL_NOISE}
${HAZE_GLSL}
void main() {
  vec2 uv = hazeUv(vUv);
  vec3 col = texture2D(tScene, uv).rgb;
  float ao = texture2D(tAO, uv).r;
  col *= mix(1.0, ao, uAO);
  gl_FragColor = vec4(col, 1.0);
}`,
      depthTest: false, depthWrite: false, blending: THREE.NoBlending,
    });
    this.fsQuad = new FullScreenQuad(this.material);
  }
  render(renderer, writeBuffer) {
    const u = this.uniforms;
    u.tScene.value = this.sceneRT.texture;
    u.tDepth.value = this.sceneRT.depthTexture;
    u.uProjInv.value.copy(this.camera.projectionMatrixInverse);
    u.uCamWorld.value.copy(this.camera.matrixWorld);
    renderer.setRenderTarget(this.renderToScreen ? null : writeBuffer);
    this.fsQuad.render(renderer);
  }
  setSize(w, h) { this.uniforms.uResolution.value.set(w, h); }
  dispose() { this.material.dispose(); this.fsQuad.dispose(); }
}

class ParticlesPass extends Pass {
  constructor(particles, camera, sceneRT) {
    super();
    this.particles = particles; this.camera = camera; this.sceneRT = sceneRT;
    this.needsSwap = false;
  }
  render(renderer, writeBuffer, readBuffer) {
    if (!this.particles || !this.particles.enabled) return;
    const oc = renderer.autoClear;
    renderer.autoClear = false;
    renderer.setRenderTarget(this.renderToScreen ? null : readBuffer);
    this.particles.renderInto(renderer, this.camera, this.sceneRT.depthTexture, this.sceneRT.width, this.sceneRT.height);
    renderer.autoClear = oc;
  }
}

/** Wave V1 TAA: camera-only temporal anti-aliasing (docs/specs/v1-visual-wins.md §1). The scene
 * renders with a per-frame Halton sub-pixel projection jitter (rig.jitter, set by Pipeline.render);
 * this pass reprojects each pixel through its depth into the PREVIOUS frame's view-projection
 * (rig.prevViewProjection) to sample the accumulated history, clamps it into the current frame's
 * 3×3 colour box (kills ghost trails), and blends — 90 % history when valid, 0 % on rejection
 * (reprojected uv off-screen; sky capped at 80 %; ground a moving object just left). The blended result is written into the next
 * history slot AND copied to the composer buffer: 2 draws. Movers
 * (animals, vehicles) are not reprojected per object; their materials flag their pixels instead
 * (core Materials.markMoving: scene alpha 0). Flagged pixels keep a short history, and pixels they
 * have just uncovered drop theirs. Relying on the neighbourhood clamp alone left ghost trails: over
 * grass the colour box is wide enough to accept an animal. */
const HALTON8 = (() => {
  // Halton(2,3), 8 samples, centred (−0.5..0.5). Frozen deterministic table — no per-frame cost,
  // and the sequence is stable if the tier's sample count is ever tuned.
  const h = (i, b) => { let f = 1, r = 0, n = i; while (n > 0) { f /= b; r += f * (n % b); n = Math.floor(n / b); } return r; };
  return Array.from({ length: 8 }, (_, i) => [h(i + 1, 2) - 0.5, h(i + 1, 3) - 0.5]);
})();

class TAAPass extends Pass {
  constructor(camera, rig, sceneRT, w, h) {
    super();
    this.camera = camera; this.rig = rig; this.sceneRT = sceneRT;
    this.needsSwap = true;
    this._h = 0;              // history ping-pong index
    this._reset = true;       // first frame after build/resize: accept current, no history
    this._frames = 0;         // frames since reset — drives the convergence ramp
    this._blendTarget = 0.98; // steady-state history weight (uBlend ramps up to this)
    this._vp = new THREE.Matrix4();
    const mkRT = () => new THREE.WebGLRenderTarget(w, h, {
      type: THREE.HalfFloatType, depthBuffer: false, stencilBuffer: false,
      minFilter: THREE.LinearFilter, magFilter: THREE.LinearFilter, generateMipmaps: false,
    });
    this.hist = [mkRT(), mkRT()];
    this.uniforms = {
      uCurr: { value: null }, uHist: { value: null }, uDepth: { value: null }, uScene: { value: sceneRT.texture },
      uCurrInvVP: { value: new THREE.Matrix4() }, uPrevVP: { value: new THREE.Matrix4() },
      // blend 0.98 / gamma 2.5 (measured, V1 §1): the fixed point of the recursion needs the deep
      // blend to hold the accumulated supersample against the clamp (0.9 pinned it back to the raw
      // frame — mean edge energy 8.42 vs fxaa 6.58; the deep blend converges to ~6.3 with ~27-60%
      // lower per-frame churn depending on scene animation). gamma 2.5 (variance-clip radius) is the
      // widest that stayed ghost-free in the sweep test.
      uTexel: { value: new THREE.Vector2(1 / w, 1 / h) }, uBlend: { value: 0.98 }, uSlack: { value: 0.002 }, uGamma: { value: 2.5 }, uDebug: { value: 0 },
    };
    this.material = new THREE.ShaderMaterial({
      uniforms: this.uniforms, vertexShader: VERT,
      fragmentShader: /* glsl */ `
uniform sampler2D uCurr;
uniform sampler2D uHist;
uniform sampler2D uDepth;
uniform sampler2D uScene;
uniform mat4 uCurrInvVP;
uniform mat4 uPrevVP;
uniform vec2 uTexel;
uniform float uBlend;
uniform float uSlack;
uniform float uGamma;
uniform float uDebug;
varying vec2 vUv;
void main() {
  vec3 curr = texture2D(uCurr, vUv).rgb;
  float d = texture2D(uDepth, vUv).x;
  // depth → world → previous frame's uv (camera-only reprojection; the park is static)
  vec4 clip = vec4(vUv * 2.0 - 1.0, d * 2.0 - 1.0, 1.0);
  vec4 wpos = uCurrInvVP * clip;
  vec4 pclip = uPrevVP * (wpos / wpos.w);
  vec2 puv = pclip.xy / pclip.w * 0.5 + 0.5;
  bool inside = puv.x > 0.001 && puv.x < 0.999 && puv.y > 0.001 && puv.y < 0.999;
  float w = inside ? uBlend : 0.0;
  if (d > 0.99999) w = min(w, 0.8);                 // far plane (sky): keep some history, weaker
  // shader introspection (setAATuning({ debug })): 1 puv · 2 depth · 3 blend weight · 4 inside mask ·
  // 5 history at vUv (no reprojection) · 6 current at vUv (passthrough view)
  if (uDebug > 0.5) {
    if (uDebug < 1.5) { gl_FragColor = vec4(puv, 0.0, 1.0); return; }
    else if (uDebug < 2.5) { gl_FragColor = vec4(vec3(d), 1.0); return; }
    else if (uDebug < 3.5) { gl_FragColor = vec4(vec3(w), 1.0); return; }
    else if (uDebug < 4.5) { gl_FragColor = vec4(vec3(inside ? 1.0 : 0.0), 1.0); return; }
    else if (uDebug < 5.5) { gl_FragColor = vec4(texture2D(uHist, vUv).rgb, 1.0); return; }
    else { gl_FragColor = vec4(texture2D(uCurr, vUv).rgb, 1.0); return; }
  }
  vec4 h4 = texture2D(uHist, clamp(puv, 0.0, 1.0));   // a = 1 where last frame was static
  vec3 hist = h4.rgb;
  // variance clipping (Salvi): clamp history to mu ± gamma*sigma of the 3×3 neighbourhood, not its
  // min/max — a min/max box pins the fixed point to the current frame's samples and the jitter never
  // integrates (measured: mean edge energy == raw, blend-insensitive). mu/gamma*sigma stays tight on
  // flats (ghost protection) and opens up on edges + shading noise (accumulation).
  vec3 m1 = vec3(0.0), m2 = vec3(0.0); float moving = 0.0;
  for (int dy = -1; dy <= 1; dy++) for (int dx = -1; dx <= 1; dx++) {
    vec3 c = texture2D(uCurr, vUv + vec2(float(dx), float(dy)) * uTexel).rgb;
    m1 += c; m2 += c * c;
    moving = max(moving, 1.0 - texture2D(uScene, vUv + vec2(float(dx), float(dy)) * uTexel).a);
  }
  vec3 mu = m1 / 9.0;
  vec3 sigma = sqrt(max(m2 / 9.0 - mu * mu, vec3(0.0)));
  float g = uGamma;
  if (d < 0.99999) {
    if (moving > 0.05) { w = min(w, 0.5); g = 1.0; }
    else if (h4.a < 0.95) w = 0.0;
  } else moving = 0.0;
  hist = clamp(hist, mu - vec3(g) * sigma - vec3(uSlack), mu + vec3(g) * sigma + vec3(uSlack));
  gl_FragColor = vec4(mix(curr, hist, w), 1.0 - clamp(moving, 0.0, 1.0));
}`,
      depthTest: false, depthWrite: false, blending: THREE.NoBlending,
    });
    this.fsQuad = new FullScreenQuad(this.material);
    this.copyMat = new THREE.ShaderMaterial({
      uniforms: { tMap: { value: null } }, vertexShader: VERT,
      // alpha 1 always: in history it means 'static' (a seed is), and the moving flag must not reach the canvas
      fragmentShader: 'uniform sampler2D tMap; varying vec2 vUv; void main() { gl_FragColor = vec4(texture2D(tMap, vUv).rgb, 1.0); }',
      depthTest: false, depthWrite: false, blending: THREE.NoBlending,
    });
    this.copyQuad = new FullScreenQuad(this.copyMat);
  }
  render(renderer, writeBuffer, readBuffer) {
    const u = this.uniforms;
    if (!this.rig || !this.rig.prevViewProjection) { this._blit(renderer, readBuffer.texture, writeBuffer); return; }
    // current frame's jittered view-projection (the rig captured prevViewProjection with the same
    // convention at the end of its update, so current/previous clip spaces match)
    this._vp.multiplyMatrices(this.camera.projectionMatrix, this.camera.matrixWorldInverse);
    u.uCurrInvVP.value.copy(this._vp).invert();
    u.uPrevVP.value.copy(this.rig.prevViewProjection);
    // camera cut (minimap jump, preset, screenshot): reprojection cannot help, start over
    const cp = this.camera.position, cq = this.camera.quaternion;
    if (this._cp && (cp.distanceTo(this._cp) > Math.max(8, 0.15 * (this.rig.distance || 0)) || Math.abs(cq.dot(this._cq)) < 0.98)) this._reset = true;
    if (!this._cp) { this._cp = cp.clone(); this._cq = cq.clone(); } else { this._cp.copy(cp); this._cq.copy(cq); }
    if (this._reset) {
      this._reset = false;
      this._frames = 0;
      this._blit(renderer, readBuffer.texture, this.hist[this._h]);
      this._blit(renderer, readBuffer.texture, writeBuffer);
      // flip so the NEXT frame READS the slot just seeded — without this the next frame sampled
      // the never-written slot (black) and spent ~150 frames blending out of it (1-0.98^n), which
      // is exactly the "night captures near-black / much darker with --slow" verifier report: at
      // ×12 night exposure even the 4-frame screenshot captures sat at ~8 % luma.
      this._h = 1 - this._h;
      return;
    }
    // convergence ramp: after a reset the blend climbs to the steady state over ~12 frames
    // (w_k = 1 - 0.5^(k/2.5)) so short captures (screenshot.mjs renders ~4) are already converged —
    // a constant blend leaves a 40-frame capture at 55 % luma and smears movers mid-recovery.
    // After 30 frames uBlend is left alone, so setAATuning({blend}) overrides still stick at
    // steady state (maintenance hook contract).
    this._frames++;
    if (this._frames <= 30) this.uniforms.uBlend.value = Math.min(this._blendTarget, 1 - Math.pow(0.5, this._frames / 2.5));
    u.uCurr.value = readBuffer.texture;
    u.uDepth.value = this.sceneRT.depthTexture;
    const next = 1 - this._h;
    u.uHist.value = this.hist[next].texture;   // blend READS the other slot, WRITES into this one
    renderer.setRenderTarget(this.hist[this._h]);
    this.fsQuad.render(renderer);
    this._h = next;
    this._blit(renderer, this.hist[1 - this._h].texture, writeBuffer);
  }
  _blit(renderer, tex, target) {
    this.copyMat.uniforms.tMap.value = tex;
    renderer.setRenderTarget(target);
    this.copyQuad.render(renderer);
  }
  setSize(w, h) {
    this.hist[0].setSize(w, h); this.hist[1].setSize(w, h);
    this.uniforms.uTexel.value.set(1 / w, 1 / h);
    this._reset = true;                        // history no longer matches the resolution
  }
  dispose() { this.fsQuad.dispose(); this.copyQuad.dispose(); this.material.dispose(); this.copyMat.dispose(); this.hist[0].dispose(); this.hist[1].dispose(); }
}

/** Lean bloom: soft-knee threshold + Karis-weighted 13-tap prefilter into a 4-level mip chain (13-tap
 *  downsample), 3×3 tent upsample. Result at ¼ res. 7 draws. */
class BloomPass extends Pass {
  constructor(w, h, { threshold = 1.35, knee = 0.4, levels = 4, radius = 1.0 } = {}) {
    super();
    this.needsSwap = false;
    this.levels = levels;
    this.mips = [];
    for (let i = 0; i < levels; i++) {
      const rt = new THREE.WebGLRenderTarget(1, 1, { type: THREE.HalfFloatType, depthBuffer: false, stencilBuffer: false, minFilter: THREE.LinearFilter, magFilter: THREE.LinearFilter });
      rt.texture.name = 'effects.bloom' + i;
      this.mips.push(rt);
    }
    this.uPre = { tDiffuse: { value: null }, uTexel: { value: new THREE.Vector2() }, uThreshold: { value: threshold }, uKnee: { value: knee } };
    this.uDown = { tDiffuse: { value: null }, uTexel: { value: new THREE.Vector2() } };
    this.uUp = { tDiffuse: { value: null }, uTexel: { value: new THREE.Vector2() }, uRadius: { value: radius } };
    const common = { vertexShader: VERT, depthTest: false, depthWrite: false };
    // 13-tap downsample (Jimenez, "Next Generation Post Processing in Call of Duty", 2014): five
    // overlapping 2×2 boxes. The old 4-tap box chain left visibly square halos (critic effects r4).
    const DOWN13 = /* glsl */ `
vec3 box4(vec3 a, vec3 b, vec3 c, vec3 d) { return (a + b + c + d) * 0.25; }
float karisW(vec3 c) { return 1.0 / (1.0 + max(c.r, max(c.g, c.b))); }
vec3 down13(sampler2D t, vec2 uv, vec2 px, bool karis) {
  vec3 A = texture2D(t, uv + px * vec2(-2.0, -2.0)).rgb, B = texture2D(t, uv + px * vec2(0.0, -2.0)).rgb, C = texture2D(t, uv + px * vec2(2.0, -2.0)).rgb;
  vec3 D = texture2D(t, uv + px * vec2(-1.0, -1.0)).rgb, E = texture2D(t, uv + px * vec2(1.0, -1.0)).rgb;
  vec3 F = texture2D(t, uv + px * vec2(-2.0, 0.0)).rgb, G = texture2D(t, uv).rgb, H = texture2D(t, uv + px * vec2(2.0, 0.0)).rgb;
  vec3 I = texture2D(t, uv + px * vec2(-1.0, 1.0)).rgb, J = texture2D(t, uv + px * vec2(1.0, 1.0)).rgb;
  vec3 K = texture2D(t, uv + px * vec2(-2.0, 2.0)).rgb, L = texture2D(t, uv + px * vec2(0.0, 2.0)).rgb, M = texture2D(t, uv + px * vec2(2.0, 2.0)).rgb;
  vec3 b0 = box4(D, E, I, J), b1 = box4(A, B, F, G), b2 = box4(B, C, G, H), b3 = box4(F, G, K, L), b4 = box4(G, H, L, M);
  if (!karis) return b0 * 0.5 + (b1 + b2 + b3 + b4) * 0.125;
  // Karis average on the first level: weights each box by 1/(1+luma) so single hot pixels do not flicker
  float w0 = karisW(b0) * 0.5, w1 = karisW(b1) * 0.125, w2 = karisW(b2) * 0.125, w3 = karisW(b3) * 0.125, w4 = karisW(b4) * 0.125;
  return (b0 * w0 + b1 * w1 + b2 * w2 + b3 * w3 + b4 * w4) / (w0 + w1 + w2 + w3 + w4);
}`;
    this.matPre = new THREE.ShaderMaterial({ ...common, uniforms: this.uPre, blending: THREE.NoBlending, fragmentShader: /* glsl */ `
uniform sampler2D tDiffuse; uniform vec2 uTexel; uniform float uThreshold; uniform float uKnee;
varying vec2 vUv;
${DOWN13}
void main() {
  vec3 c = min(down13(tDiffuse, vUv, uTexel * 2.0, true), vec3(24.0));
  float br = max(c.r, max(c.g, c.b));
  float soft = clamp(br - uThreshold + uKnee, 0.0, 2.0 * uKnee);
  soft = soft * soft / (4.0 * uKnee + 1e-4);
  float contrib = max(soft, br - uThreshold) / max(br, 1e-4);
  gl_FragColor = vec4(c * contrib, 1.0);
}` });
    this.matDown = new THREE.ShaderMaterial({ ...common, uniforms: this.uDown, blending: THREE.NoBlending, fragmentShader: /* glsl */ `
uniform sampler2D tDiffuse; uniform vec2 uTexel;
varying vec2 vUv;
${DOWN13}
void main() { gl_FragColor = vec4(down13(tDiffuse, vUv, uTexel, false), 1.0); }` });
    this.matUp = new THREE.ShaderMaterial({ ...common, uniforms: this.uUp, blending: THREE.AdditiveBlending, transparent: true, fragmentShader: /* glsl */ `
uniform sampler2D tDiffuse; uniform vec2 uTexel; uniform float uRadius;
varying vec2 vUv;
void main() {
  vec2 d = uTexel * uRadius;
  vec3 c = texture2D(tDiffuse, vUv + vec2(-d.x, -d.y)).rgb * 1.0 + texture2D(tDiffuse, vUv + vec2(0.0, -d.y)).rgb * 2.0 + texture2D(tDiffuse, vUv + vec2(d.x, -d.y)).rgb * 1.0
         + texture2D(tDiffuse, vUv + vec2(-d.x, 0.0)).rgb * 2.0 + texture2D(tDiffuse, vUv).rgb * 4.0 + texture2D(tDiffuse, vUv + vec2(d.x, 0.0)).rgb * 2.0
         + texture2D(tDiffuse, vUv + vec2(-d.x, d.y)).rgb * 1.0 + texture2D(tDiffuse, vUv + vec2(0.0, d.y)).rgb * 2.0 + texture2D(tDiffuse, vUv + vec2(d.x, d.y)).rgb * 1.0;
  gl_FragColor = vec4(c / 16.0, 1.0);
}` });
    this.fsQuad = new FullScreenQuad(null);
    this.setSize(w, h);
  }
  get texture() { return this.mips[0].texture; }
  setSize(w, h) {
    this.srcTexel = new THREE.Vector2(1 / w, 1 / h);
    let mw = Math.max(1, Math.round(w / 4)), mh = Math.max(1, Math.round(h / 4));
    for (let i = 0; i < this.levels; i++) { this.mips[i].setSize(mw, mh); mw = Math.max(1, Math.round(mw / 2)); mh = Math.max(1, Math.round(mh / 2)); }
  }
  render(renderer, writeBuffer, readBuffer) {
    const oc = renderer.autoClear; renderer.autoClear = false;
    // prefilter: read buffer → mip0
    this.uPre.tDiffuse.value = readBuffer.texture; this.uPre.uTexel.value.copy(this.srcTexel);
    this.fsQuad.material = this.matPre;
    renderer.setRenderTarget(this.mips[0]); this.fsQuad.render(renderer);
    // downsample chain
    for (let i = 0; i < this.levels - 1; i++) {
      const src = this.mips[i];
      this.uDown.tDiffuse.value = src.texture; this.uDown.uTexel.value.set(1 / src.width, 1 / src.height);
      this.fsQuad.material = this.matDown;
      renderer.setRenderTarget(this.mips[i + 1]); this.fsQuad.render(renderer);
    }
    // upsample (additive) back to mip0
    for (let i = this.levels - 1; i > 0; i--) {
      const src = this.mips[i];
      this.uUp.tDiffuse.value = src.texture; this.uUp.uTexel.value.set(1 / src.width, 1 / src.height);
      this.fsQuad.material = this.matUp;
      renderer.setRenderTarget(this.mips[i - 1]); this.fsQuad.render(renderer);
    }
    renderer.autoClear = oc;
  }
  dispose() { for (const m of this.mips) m.dispose(); this.matPre.dispose(); this.matDown.dispose(); this.matUp.dispose(); this.fsQuad.dispose(); }
}

class GradePass extends Pass {
  constructor(bloomTexture, aoTexture) {
    super();
    this.needsSwap = true;
    this.uniforms = {
      tDiffuse: { value: null }, tBloom: { value: bloomTexture }, uBloom: { value: 0 },
      tAO: { value: aoTexture }, uFloor: { value: 0 }, uFloorTint: { value: new THREE.Vector3(0.45, 0.58, 1.0) },
      uExposure: { value: 1 }, uPivot: { value: 0.18 }, uContrast: { value: 1 }, uSaturation: { value: 1 }, uTint: { value: new THREE.Vector3(1, 1, 1) }, uLift: { value: 0 },
      uVignette: { value: 0 }, uGrain: { value: 0 }, uTime: { value: 0 }, uResolution: { value: new THREE.Vector2(1, 1) }, uNight: { value: 0 },
    };
    this.material = new THREE.ShaderMaterial({
      uniforms: this.uniforms, vertexShader: VERT, depthTest: false, depthWrite: false, blending: THREE.NoBlending,
      fragmentShader: /* glsl */ `
uniform sampler2D tDiffuse; uniform sampler2D tBloom; uniform float uBloom;
uniform sampler2D tAO; uniform float uFloor; uniform vec3 uFloorTint;
uniform float uExposure; uniform float uPivot; uniform float uContrast; uniform float uSaturation; uniform vec3 uTint; uniform float uLift;
uniform float uVignette; uniform float uGrain; uniform float uTime; uniform vec2 uResolution; uniform float uNight;
varying vec2 vUv;
float hash12(vec2 p) { vec3 p3 = fract(vec3(p.xyx) * 0.1031); p3 += dot(p3, p3.yzx + 33.33); return fract((p3.x + p3.y) * p3.z); }
void main() {
  vec3 c = texture2D(tDiffuse, vUv).rgb;
  if (uBloom > 0.0) c += texture2D(tBloom, vUv).rgb * uBloom;
  // Moonlit ambient fill (round 9, blind round 8): GTAO removes interreflection bounce, and at night
  // that bounce is the ONLY light a self-shadowed surface gets — so occluded near-field geometry
  // (canopy interiors, grass walls) sat at ~5/255 while open ground read 2-4x brighter. This lifts
  // occluded pixels TOWARD a scotopic floor rather than adding a fixed amount: the need term
  // (floor - pixel) is exactly zero for anything already above the floor (open ground, sky, lamp
  // pools — nothing to gate), rises only below it, and the AO mask scales the fill by how occluded
  // the pixel is. Driven by environment's getNightFloor() (0 by day), so day frames are untouched
  // by construction. An art-directed stand-in for the missing bounce term, not a physical simulation.
  if (uFloor > 0.0) {
    float occ = 1.0 - texture2D(tAO, vUv).r;
    vec3 need = max(uFloorTint * uFloor - c, vec3(0.0));
    c += need * occ;
  }
  c = max(c * uExposure * uTint, vec3(0.0));
  // contrast about middle grey AS DISPLAYED: this pass runs before OutputPass applies
  // renderer.toneMappingExposure (4 by day, up to 12 at night), so the pivot is 0.18 / exposure.
  // A fixed 0.18 pivot crushed the whole night frame (linear ~0.015 before exposure) by ~15 %.
  // Toe-protected: the curve fades in from lp 0.25 (display-linear ~0.045, ~60/255) to full strength
  // at lp 0.7 (~100/255). The old fade-in from lp 0.04 left the whole low-mid band exposed to the
  // full 1.06 pull-down, which measured as a -1..-3 % global dip on any frame sitting between
  // ~60 and ~100/255 (dusk; measured grey-card series, see measure.mjs) - a re-exposure that grew
  // as the sun fell. Deep blacks were already protected; now the low mids are too.
  float lp = dot(c, vec3(0.2126, 0.7152, 0.0722)) / uPivot;
  float k = mix(1.0, uContrast, smoothstep(0.25, 0.7, lp));
  c = uPivot * pow(c / uPivot, vec3(k));
  float l = dot(c, vec3(0.2126, 0.7152, 0.0722));
  c = mix(vec3(l), c, uSaturation);
  // Night: Purkinje-style scotopic shift. Dim areas lose colour and drift blue-grey (rod vision);
  // lamps, fires and anything bright keep their warm colour. Driven by displayed luminance.
  // The target is luma-normalised (rec709 weights): the shift re-colours dim pixels without
  // re-exposing them. An earlier non-normalised target (0.70, 0.90, 1.55; luma 0.904) darkened
  // every shifted pixel by ~6 % linear, which measured as -5..-7 % frame mean at night while the
  // bypass path stayed put - the single largest time-of-day gain in the chain.
  if (uNight > 0.0) {
    float le = dot(c, vec3(0.2126, 0.7152, 0.0722)) / uPivot * 0.18;
    float s = uNight * (1.0 - smoothstep(0.03, 0.45, le));
    c = mix(c, vec3(dot(c, vec3(0.2126, 0.7152, 0.0722))) * vec3(0.774, 0.995, 1.714), s * 0.6);
  }
  c += uLift;
  // elliptical vignette, gentle
  vec2 q = vUv * 2.0 - 1.0;
  float v = smoothstep(0.35, 1.25, dot(q, q) * 0.5);
  c *= 1.0 - uVignette * v;
  // fine multiplicative grain (keeps blacks black)
  float g = hash12(gl_FragCoord.xy + vec2(fract(uTime * 7.31) * 173.0, fract(uTime * 3.17) * 91.0)) - 0.5;
  c *= 1.0 + g * 2.0 * uGrain;
  gl_FragColor = vec4(c, 1.0);
}` });
    this.fsQuad = new FullScreenQuad(this.material);
  }
  render(renderer, writeBuffer, readBuffer) {
    this.uniforms.tDiffuse.value = readBuffer.texture;
    renderer.setRenderTarget(this.renderToScreen ? null : writeBuffer);
    this.fsQuad.render(renderer);
  }
  setSize(w, h) { this.uniforms.uResolution.value.set(w, h); }
  dispose() { this.material.dispose(); this.fsQuad.dispose(); }
}

// ---------------------------------------------------------------- pipeline

export class Pipeline {
  constructor(ctx, particles, opts = {}) {
    this.ctx = ctx; this.renderer = ctx.renderer; this.camera = ctx.camera; this.scene = ctx.scene; this.particles = particles;
    this.log = ctx.log;
    // shared core material uniforms (the tone-escape state for overlay materials; see render())
    this.matUniforms = ctx.materials.uniforms;
    this.enabled = { pipeline: true, ao: true, bloom: true, haze: true, grade: true, vignette: true, grain: true, aa: true, particles: true };
    // warmth 0.35 -> 0.18 (2026-10-02): the tint re-applies the sun colour to the WHOLE frame, on top of
    // lighting that already carries it, so at golden hour shadows, whites and foliage all collapsed to one
    // orange-sepia hue (park/lodge 17.5 h). Half strength keeps the warm cast; noon is unaffected (neutral sun).
    this.grade = { exposure: 1, contrast: 1.06, saturation: 1.05, warmth: 0.18, lift: 0, vignette: 0.28, grain: 0.02, bloom: 0.18, floor: 1 };
    this.aoParams = { radius: 2.5, intensity: 1.0, scale: 1.2, thickness: 1.0 };
    this.bloomParams = { threshold: 1.0, knee: 0.5, mode: opts.bloomMode || 'mip' };
    this.haze = { strength: 0, near: 120, far: 650, amplitude: 3, height: 18, groundY: 0 };
    this.tint = new THREE.Vector3(1, 1, 1);
    this.failed = {};
    this.quality = ctx.quality || 'high';
    this.aaMode = opts.aa || null;
    this.time = 0;
    this._size = new THREE.Vector2();
    this._white = new THREE.DataTexture(new Uint8Array([255, 255, 255, 255]), 1, 1);
    this._white.needsUpdate = true;
    this._build();
  }

  get tier() { return TIERS[this.quality] || TIERS.high; }
  get composer() { return this._composer; }

  _pass(name, fn) {
    try { return fn(); } catch (err) { this.failed[name] = String(err?.message || err); this.log.error(`[effects] ${name} pass failed to build, disabled:`, err); return null; }
  }

  _build() {
    this._destroy();
    const r = this.renderer, tier = this.tier;
    const pr = r.getPixelRatio();
    r.getSize(this._size);
    const W = Math.max(2, Math.floor(this._size.x * pr)), H = Math.max(2, Math.floor(this._size.y * pr));
    const samples = Math.min(tier.msaa, r.capabilities.maxSamples || 0);
    const depthTexture = new THREE.DepthTexture(W, H, THREE.FloatType);
    depthTexture.name = 'effects.depth';
    this.sceneRT = new THREE.WebGLRenderTarget(W, H, {
      type: THREE.HalfFloatType, samples, depthTexture, depthBuffer: true, stencilBuffer: false,
      minFilter: THREE.LinearFilter, magFilter: THREE.LinearFilter, generateMipmaps: false,
    });
    this.sceneRT.texture.name = 'effects.scene';
    const rt1 = new THREE.WebGLRenderTarget(W, H, { type: THREE.HalfFloatType, depthBuffer: false, stencilBuffer: false });
    rt1.texture.name = 'effects.rt1';
    const c = new EffectComposer(r, rt1);
    c.setSize(this._size.x, this._size.y);
    this._composer = c;

    this.scenePass = new ScenePass(this.scene, this.camera, this.sceneRT);
    c.addPass(this.scenePass);
    this.aoPass = tier.ao ? this._pass('ao', () => new AOPass(this.scene, this.camera, W, H, depthTexture, tier.aoScale,
      { radius: this.aoParams.radius, scale: this.aoParams.scale, thickness: this.aoParams.thickness, samples: tier.aoSamples })) : null;
    if (this.aoPass) c.addPass(this.aoPass);
    this.resolvePass = new ResolvePass(this.sceneRT, this.aoPass ? this.aoPass.gtaoMap : this._white, this.camera);
    c.addPass(this.resolvePass);
    this.particlesPass = new ParticlesPass(this.particles, this.camera, this.sceneRT);
    c.addPass(this.particlesPass);
    this.bloomPass = null; this.unrealBloom = null;
    if (tier.bloom) {
      if (this.bloomParams.mode === 'unreal') {
        this.unrealBloom = this._pass('bloom', () => new UnrealBloomPass(new THREE.Vector2(W, H), this.grade.bloom, 0.4, this.bloomParams.threshold));
        if (this.unrealBloom) c.addPass(this.unrealBloom);
      } else {
        this.bloomPass = this._pass('bloom', () => new BloomPass(W, H, { threshold: this.bloomParams.threshold, knee: this.bloomParams.knee }));
        if (this.bloomPass) c.addPass(this.bloomPass);
      }
    }
    this.gradePass = new GradePass(this.bloomPass ? this.bloomPass.texture : this._white, this.aoPass ? this.aoPass.gtaoMap : this._white);
    c.addPass(this.gradePass);
    const aa = this.aaMode || tier.aa;
    this.aaPass = null; this.taaPass = null;
    if (aa === 'taa') this.aaPass = this.taaPass = this._pass('taa', () => new TAAPass(this.camera, this.ctx.rig, this.sceneRT, W, H));
    else if (aa === 'smaa') this.aaPass = this._pass('smaa', () => new SMAAPass());
    else if (aa === 'fxaa') this.aaPass = this._pass('fxaa', () => new FXAAPass());
    if (this.aaPass) c.addPass(this.aaPass);
    this._jIdx = 0; this._devW = W; this._devH = H;
    this.outputPass = new OutputPass();
    c.addPass(this.outputPass);
    this.msaaSamples = samples;
    this._applyState();
  }

  _destroy() {
    this.matUniforms.uToneEscape.value = 0;   // no chain, nothing to escape: a direct render must see authored colours
    if (!this._composer) return;
    for (const p of this._composer.passes) { try { p.dispose?.(); } catch { /* ignore */ } }
    this._composer.dispose();
    this.sceneRT?.depthTexture?.dispose();
    this.sceneRT?.dispose();
    this._composer = null;
  }

  /** Push enabled flags + parameters into the passes (cheap; called after any setter). */
  _applyState() {
    const e = this.enabled, g = this.grade, tier = this.tier;
    if (this.aoPass) this.aoPass.enabled = e.ao;
    this.resolvePass.uniforms.uAO.value = this.aoPass && e.ao ? this.aoParams.intensity : 0;
    const bloomOn = e.bloom && tier.bloom;
    if (this.bloomPass) this.bloomPass.enabled = bloomOn;
    if (this.unrealBloom) { this.unrealBloom.enabled = bloomOn; this.unrealBloom.strength = g.bloom; this.unrealBloom.threshold = this.bloomParams.threshold; }
    const gu = this.gradePass.uniforms;
    gu.uBloom.value = bloomOn && this.bloomPass ? g.bloom : 0;
    const grade = e.grade;
    gu.uExposure.value = g.exposure;
    gu.uContrast.value = grade ? g.contrast : 1;
    gu.uSaturation.value = grade ? g.saturation : 1;
    gu.uLift.value = grade ? g.lift : 0;
    gu.uVignette.value = grade && e.vignette ? g.vignette : 0;
    gu.uGrain.value = grade && e.grain ? g.grain : 0;
    if (!grade) gu.uTint.value.set(1, 1, 1);
    if (this.aaPass) this.aaPass.enabled = e.aa;
    if (this.bloomPass) { this.bloomPass.uPre.uThreshold.value = this.bloomParams.threshold; this.bloomPass.uPre.uKnee.value = this.bloomParams.knee; }
    if (this.aoPass) this.aoPass.updateGtaoMaterial({ radius: this.aoParams.radius, scale: this.aoParams.scale, thickness: this.aoParams.thickness });
    const ru = this.resolvePass.uniforms, h = this.haze;
    ru.uHazeNear.value = h.near; ru.uHazeFar.value = h.far; ru.uHazeAmp.value = h.amplitude; ru.uHazeHeight.value = h.height;
  }

  // ---------- public ----------

  setEnabled(name, on) {
    if (!(name in this.enabled)) return false;
    this.enabled[name] = !!on;
    if (name === 'particles' && this.particles) this.particles.enabled = !!on;
    this._applyState();
    return true;
  }
  isEnabled(name) { return !!this.enabled[name]; }

  setQuality(q) {
    if (!TIERS[q]) return false;
    this.quality = q;
    this._build();
    return true;
  }

  /** Drop the temporal history (camera cut, time jump). */
  cutHistory() { if (this.taaPass) this.taaPass._reset = true; }
  setAA(mode) { this.aaMode = mode; this._build(); }
  setBloomMode(mode) { this.bloomParams.mode = mode === 'unreal' ? 'unreal' : 'mip'; this._build(); }

  setGrade(g = {}) { Object.assign(this.grade, g); this._applyState(); }
  setAO(o = {}) { Object.assign(this.aoParams, o); this._applyState(); }
  setHazeParams(o = {}) { Object.assign(this.haze, o); this._applyState(); }
  setBloom(o = {}) { Object.assign(this.bloomParams, o); this._applyState(); }

  /** Per-frame inputs from the module: sun colour (linear, unnormalised ok), sun elevation factor, haze strength, ground y,
   *  and environment's night ambient floor (0 by day) driving the AO-masked moonlit fill. */
  setFrame(sunColor, sunUp = 1, haze = 0, groundY = 0, nightFloor = 0) {
    const e = this.enabled, g = this.grade;
    if (e.grade && sunColor) {
      // warm tint follows the (luminance-normalised) sun colour while the sun is up; cool at night
      const lum = Math.max(1e-3, sunColor.r * 0.2126 + sunColor.g * 0.7152 + sunColor.b * 0.0722);
      const day = Math.min(1, sunUp * 12);
      const w = g.warmth;
      const tr = 1 + (sunColor.r / lum - 1) * w * day, tg = 1 + (sunColor.g / lum - 1) * w * day, tb = 1 + (sunColor.b / lum - 1) * w * day;
      this.tint.set(tr, tg, tb);
      this.gradePass.uniforms.uTint.value.copy(this.tint);
      // night look: scotopic shift in the grade (sun below ~-2°: fully on)
      this.gradePass.uniforms.uNight.value = 1 - Math.min(1, sunUp * 12);
    } else this.gradePass.uniforms.uNight.value = 0;
    // AO-masked moonlit fill: needs the grade pass and live AO data (no AO → no occlusion signal)
    this.gradePass.uniforms.uFloor.value = (e.grade && this.aoPass && e.ao && this.tier.ao)
      ? g.floor * NIGHT_FLOOR_GAIN * nightFloor : 0;
    this.resolvePass.uniforms.uHaze.value = e.haze && this.tier.haze ? haze : 0;
    this.resolvePass.uniforms.uGroundY.value = groundY;
  }

  resize(width, height) {
    this._composer.setSize(width, height);
    const pr = this.renderer.getPixelRatio();
    this.taaPass?.setSize(Math.max(2, Math.floor(width * pr)), Math.max(2, Math.floor(height * pr)));
  }

  render(scene, camera, dt) {
    const r = this.renderer;
    if (!this.enabled.pipeline) {
      this.matUniforms.uToneEscape.value = 0;   // direct path: overlays render authored colour, as before
      r.render(scene, camera);
      if (this.particles && this.enabled.particles) this.particles.renderDirect(r, camera);
      return;
    }
    this.time += dt;
    if (this.taaPass && this.enabled.aa) {
      const j = HALTON8[this._jIdx & 7]; this._jIdx++;
      // ~0.75 px amplitude in NDC (2/W spans one pixel), centred (Halton spans (0,1), so -0.5 makes
      // the phase grid symmetric). Set before the NEXT rig.update — deterministic.
      if (this.ctx.rig) this.ctx.rig.jitter = [(j[0] - 0.5) * 1.5 / this._devW, (j[1] - 0.5) * 1.5 / this._devH];
    } else if (this.ctx.rig) this.ctx.rig.jitter = null;
    this.gradePass.uniforms.uPivot.value = 0.18 / Math.max(1e-4, r.toneMappingExposure);
    // V2 part 2 tone-escape state for overlay materials (core Materials.withToneMapEscape): while
    // the chain is ON, an overlay's colour is divided by the frame's exposure so OutputPass's
    // exposure multiply cancels (authored colour at every time of day); pipeline OFF leaves the
    // divisor at 1 (uToneEscape 0) and the direct path renders the authored colour as before.
    this.matUniforms.uToneExposure.value = r.toneMappingExposure;
    this.matUniforms.uToneEscape.value = 1;
    this.resolvePass.uniforms.uTime.value = this.time;
    this.gradePass.uniforms.uTime.value = this.time;
    this._composer.render(dt);
  }

  /** Render once directly and once through the chain; returns draw-call counts for both. */
  measure(scene, camera) {
    const r = this.renderer;
    r.info.reset(); r.render(scene, camera); const direct = r.info.render.calls;
    this.gradePass.uniforms.uPivot.value = 0.18 / Math.max(1e-4, r.toneMappingExposure);
    r.info.reset(); this._composer.render(0); const chain = r.info.render.calls;
    return { direct, pipeline: chain, extra: chain - direct, msaa: this.msaaSamples, quality: this.quality, failed: { ...this.failed } };
  }

  dispose() {
    this._destroy();
    this._white.dispose();
  }
}
