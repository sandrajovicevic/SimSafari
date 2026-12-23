// Shared material factory: consistent PBR defaults, wind sway injection, shared time uniform.
import * as THREE from 'three';

export class Materials {
  constructor() {
    this.uniforms = {
      uTime: { value: 0 },
      uWindDir: { value: new THREE.Vector2(1, 0.2).normalize() },
      uWindSpeed: { value: 1.2 },
      uWindStrength: { value: 1 },
      // V2 part 3 gust layer (see update): a slow breathing envelope over the wind, shared by
      // every wind material (one lull for the whole field; only the travelling wave takes a per-group phase).
      uGustEnv: { value: 1 },
      uGustPhase: { value: 0 },
      // V2 part 2 tone-escape (see withToneMapEscape): the effects pipeline's per-frame exposure
      // and on/off state, so overlay-class materials can cancel it inside their own shader.
      uToneExposure: { value: 1 },
      uToneEscape: { value: 0 },
    };
    this.envMapIntensity = 1;
    this._tracked = new Set();
  }

  /** MeshStandardMaterial with project defaults. */
  standard(opts = {}) {
    const m = new THREE.MeshStandardMaterial({ roughness: 0.85, metalness: 0, ...opts });
    m.envMapIntensity = opts.envMapIntensity ?? this.envMapIntensity;
    this._tracked.add(m);
    return m;
  }

  /** MeshPhysicalMaterial with project defaults (use sparingly: water, glass, vehicle paint). */
  physical(opts = {}) {
    const m = new THREE.MeshPhysicalMaterial({ roughness: 0.6, metalness: 0, ...opts });
    m.envMapIntensity = opts.envMapIntensity ?? this.envMapIntensity;
    this._tracked.add(m);
    return m;
  }

  /** Apply a PBR set from Textures.pbr() to a material with a repeat in metres. */
  applyPbr(material, set, { repeatMetres = 4, tileUv = 1 } = {}) {
    material.map = set.map; material.normalMap = set.normalMap;
    material.roughnessMap = set.roughnessMap; material.aoMap = set.aoMap; material.metalnessMap = set.metalnessMap;
    material.userData.repeatMetres = repeatMetres;
    material.userData.tileUv = tileUv;
    material.needsUpdate = true;
    return material;
  }

  /**
   * Inject wind sway. Vertices above `pivotY` (object space) sway proportional to (y - pivotY)^2.
   * Works with instancing. strength in metres at 1 m height under uWindStrength 1 (typical grass 0.35, tree 0.02).
   * `phase` (V2 part 3) offsets this material's travelling wave from the other wind groups, so grass and
   * tree crowns do not sway in step. The slow envelope (uGustEnv) is shared: a lull is a lull everywhere.
   */
  withWind(material, { strength = 0.3, pivotY = 0, frequency = 1, phase = 0 } = {}) {
    const uni = this.uniforms;
    const own = { uSway: { value: strength }, uPivot: { value: pivotY }, uFreq: { value: frequency }, uGustPhase: { value: phase } };
    material.userData.wind = own;
    const prev = material.onBeforeCompile;
    material.onBeforeCompile = (shader, renderer) => {
      prev?.(shader, renderer);
      Object.assign(shader.uniforms, uni, own);
      shader.vertexShader = shader.vertexShader
        .replace('#include <common>', `#include <common>
uniform float uTime; uniform vec2 uWindDir; uniform float uWindSpeed; uniform float uWindStrength;
uniform float uSway; uniform float uPivot; uniform float uFreq;
uniform float uGustEnv; uniform float uGustPhase;`)
        .replace('#include <begin_vertex>', `#include <begin_vertex>
{
  vec4 wp = modelMatrix * vec4(transformed, 1.0);
  #ifdef USE_INSTANCING
  wp = modelMatrix * instanceMatrix * vec4(transformed, 1.0);
  #endif
  float hh = max(0.0, transformed.y - uPivot);
  float ph = dot(wp.xz, uWindDir) * 0.15 * uFreq + uTime * uWindSpeed * 1.7 + uGustPhase;
  float gust = sin(ph) * 0.6 + sin(ph * 2.31 + 1.3) * 0.3 + sin(ph * 5.7 + wp.x * 0.37) * 0.1;
  // V2 part 3: the travelling 3-octave wave rides a slow breathing envelope (uGustEnv,
  // 0.55..1.0 over ~half a minute, shared by all wind materials) so the field has calm and
  // gusty stretches; uGustPhase offsets only the travelling wave between material groups.
  float sway = gust * uSway * uWindStrength * uGustEnv * hh * hh;
  transformed.xz += uWindDir * sway;
}`);
    };
    material.customProgramCacheKey = () => 'wind' + (material.userData.cacheKeyExtra || '');
    return material;
  }

  /**
   * V2 part 2 — overlay tone escape. three only tone-maps material shaders when rendering to the
   * CANVAS (r185 WebGLProgram: `currentRenderTarget === null`), so through the effects pipeline
   * every material skips material-level ACES and OutputPass ACES's the whole buffer with
   * exposure/0.6 — a `toneMapped: false` overlay's authored colour rides that exposure and washes
   * toward white at night (measured: the tools ring cursor 0x7dffb0 read sRGB 251/255/252 through
   * the chain at tod 21.5, exposure 12, vs 129/239/160 direct). This helper divides the material's
   * diffuse by the pipeline's exposure while the pipeline is ON (shared uniforms the pipeline
   * writes each frame), so OutputPass's exposure multiply cancels and the overlay displays at its
   * authored colour at any time of day; with the pipeline OFF the divisor is 1 (the direct path
   * renders the authored colour unmodified, as before). For flat-authored UI overlay materials
   * (cursors, markers, brush previews) — not for scene content.
   */
  withToneMapEscape(material) {
    const uni = this.uniforms;
    const prev = material.onBeforeCompile;
    material.onBeforeCompile = (shader, renderer) => {
      prev?.(shader, renderer);
      Object.assign(shader.uniforms, uni);
      shader.fragmentShader = shader.fragmentShader
        .replace('#include <common>', '#include <common>\nuniform float uToneExposure; uniform float uToneEscape;')
        // ACES's shader applies exposure/0.6 (three r185: `color *= toneMappingExposure / 0.6`),
        // so the escape divides by the full scale — final = ACES(diffuse): exposure-invariant UI
        // colour at every time of day; the residual vs direct is ACES's own tone curve (measured
        // in the effects README), not a wash.
        .replace('#include <color_fragment>', '#include <color_fragment>\n  diffuseColor.rgb *= mix(1.0, 0.6 / max(uToneExposure, 1e-3), uToneEscape);');
    };
    material.userData.cacheKeyExtra = (material.userData.cacheKeyExtra || '') + 'tone-escape';
    material.customProgramCacheKey = () => 'tone-escape' + (material.userData.cacheKeyExtra || '');
    return material;
  }

  /**
   * Mark a material as belonging to something that MOVES (animals, vehicles). Its pixels leave alpha 0 in the
   * scene buffer (every other opaque surface writes 1), which the temporal anti-aliasing reads: TAA can only
   * reproject for camera motion, so without this a walking animal drags ghost copies of itself through the
   * grass. Costs nothing and changes no colour. Call it LAST, after any other onBeforeCompile hook.
   */
  markMoving(material) {
    const prev = material.onBeforeCompile, prevKey = material.customProgramCacheKey;
    material.onBeforeCompile = (shader, renderer) => {
      prev?.call(material, shader, renderer);
      shader.fragmentShader = shader.fragmentShader.replace('#include <dithering_fragment>', '#include <dithering_fragment>\n  gl_FragColor.a = 0.0;');
    };
    material.customProgramCacheKey = () => (prevKey ? prevKey.call(material) : '') + '+moving';
    return material;
  }

  /** Call once per frame from core. */
  update(dt, world) {
    const u = this.uniforms;
    u.uTime.value += dt;
    // V2 part 3 gust envelope: 0.55..1.0 over ~half a minute, two incommensurate sines so it
    // never reads as a metronome. One scalar advanced in place — zero allocations; the wind
    // shaders multiply it in (see withWind).
    u.uGustEnv.value = 0.775 + 0.1575 * Math.sin(u.uTime.value * 0.147) + 0.0675 * Math.sin(u.uTime.value * 0.061 + 2.1);
    if (world?.weather?.wind) {
      const w = world.weather.wind;
      u.uWindDir.value.set(w.x, w.z).normalize();
      u.uWindStrength.value = Math.min(3, (w.speed ?? 3) / 3);
    }
  }

  /** Set environment map on every tracked material (environment module calls this). */
  setEnvMap(envMap, intensity = 1) {
    this.envMap = envMap; this.envMapIntensity = intensity;
    for (const m of this._tracked) { m.envMap = envMap; m.envMapIntensity = intensity; m.needsUpdate = true; }
  }

  untrack(m) { this._tracked.delete(m); }
}
