// Behaviour: needs, state machine, herds (boids), predator/prey, sleep. Decisions run in fixed 0.2 s
// steps (deterministic via ctx.rng), movement/blend easing runs per frame in integrate(dt), and needs
// drift in game-hours from tick(). No allocation in steady state.
import { ANIM } from './anim.js';

const STEP = 0.2;
export { STEP };

export const STATES = ['idle', 'graze', 'walk', 'run', 'drink', 'rest', 'sleep', 'alert', 'flee', 'stalk', 'chase', 'eat'];

function wrapAngle(a) { while (a > Math.PI) a -= 2 * Math.PI; while (a < -Math.PI) a += 2 * Math.PI; return a; }
function clamp(v, a, b) { return v < a ? a : v > b ? b : v; }
function lerp(a, b, t) { return a + (b - a) * t; }

const THIRSTY = 0.6;      // a herd below this heads for water
const ON_THE_WAY = 0.55;  // least water need where water is in reach and time runs faster than animals can walk


export function isNight(hour) { return hour < 5.5 || hour > 19.5; }
export function wantsSleep(spec, hour) {
  if (spec.activity === 'nocturnal') return hour > 8 && hour < 16;
  if (spec.activity === 'crepuscular') return (hour > 10.5 && hour < 15.5) || (hour > 23 || hour < 4);
  return hour < 5 || hour > 21;
}

export class Behaviour {
  constructor(S) {
    this.S = S;
    this.rng = S.rng;
    this._scratch = { x: 0, z: 0, d: 0 };
  }

  // ---------------- transitions ----------------
  setState(a, state, duration = 0) {
    if (a.state !== state) {
      a.state = state;
      a._timer = duration;
      this.S.events.emit('animal:state', { id: a.id, species: a.species, state });
    } else a._timer = duration;
    a._targetSpeed = this.stateSpeed(a, state);
  }

  stateSpeed(a, state) {
    const sp = a._spec.speed;
    switch (state) {
      case 'walk': case 'stalk': return sp.walk * (state === 'stalk' ? 0.55 : 1) * a._scale;
      case 'graze': return sp.walk * 0.22;
      case 'run': case 'flee': case 'chase': return sp.run * a._scale;
      default: return 0;
    }
  }

  walkTo(a, x, z, arrive, timeout = 60) {
    a._tx = x; a._tz = z; a._hasTarget = true; a._arrive = arrive;
    this.setState(a, 'walk', timeout);
  }

  // ---------------- herds ----------------
  herdWander(h, dt) {
    const S = this.S, rng = this.rng;
    h.timer -= dt;
    if (h.timer > 0) return;
    h.timer = rng.range(25, 55);
    // thirsty herd → go to water
    let thirst = 0, driest = 1;
    for (const m of h.members) { thirst += m.needs.water; if (m.needs.water < driest) driest = m.needs.water; }
    thirst = h.members.length ? thirst / h.members.length : 1;
    if (h.habitat) {
      if (thirst < THIRSTY || driest < 0.25) {
        const w = this.waterInReach(h.members[0]);
        if (w) { h.tx = w.rx; h.tz = w.rz; h.intent = 'drink'; h.water = null; return; }
      }
    } else if (thirst < 0.45 && S.water.length) {
      let best = null, bd = 1e9;
      for (const w of S.water) { const d = (w.x - h.home.x) ** 2 + (w.z - h.home.z) ** 2; if (d < bd) { bd = d; best = w; } }
      if (best && bd < 500 * 500) { h.tx = best.x + best.nx * 3; h.tz = best.z + best.nz * 3; h.intent = 'drink'; h.water = best; return; }
    }
    const ang = rng.float() * Math.PI * 2, rad = Math.sqrt(rng.float()) * h.home.r;
    h.tx = h.home.x + Math.cos(ang) * rad; h.tz = h.home.z + Math.sin(ang) * rad; h.intent = 'graze'; h.water = null;
    if (h.habitat && !this.openTo(h, h.tx, h.tz)) {
      // over the fence, or behind something: try other places, and settle for any that is inside
      let ok = false;
      for (let i = 0; i < 10 && !ok; i++) {
        const an = rng.float() * Math.PI * 2, ra = Math.sqrt(rng.float()) * h.home.r;
        const x = h.home.x + Math.cos(an) * ra, z = h.home.z + Math.sin(an) * ra;
        if (S.terr.zoned(x, z, h.habitat) && (i > 6 || this.openTo(h, x, z))) { h.tx = x; h.tz = z; ok = true; }
      }
      if (!ok) { h.tx = h.home.x; h.tz = h.home.z; }
    }
    // Wave P5 salt licks: with a chance scaled by the species' graze share, a herd that has a lick
    // inside its habitat makes it the wander target instead — the lick becomes an attraction point
    // visitors can plan around (world.saltLicks is simulation-owned; animals only reads).
    const world = this.S.world;
    if (world.saltLicks?.size && rng.float() < 0.6) {
      const g = world.grid;
      const homeHid = h.habitat || g.habitatId[S.terr.cell(h.home.x, h.home.z)];
      for (const l of world.saltLicks.values()) {
        if (g.habitatId[S.terr.cell(l.x, l.z)] !== homeHid) continue;
        if ((l.x - h.home.x) ** 2 + (l.z - h.home.z) ** 2 > (h.home.r + 60) ** 2) continue;
        h.tx = l.x + (rng.float() - 0.5) * 4; h.tz = l.z + (rng.float() - 0.5) * 4;
        if (h.habitat && !S.terr.inside(h.tx, h.tz, h.habitat, false)) { h.tx = l.x; h.tz = l.z; }
        break;
      }
    }
  }

  herdCentroid(h) {
    let x = 0, z = 0, n = 0;
    for (const m of h.members) { x += m.x; z += m.z; n++; }
    if (n) { x /= n; z /= n; }
    h.cx = x; h.cz = z;
    return n;
  }

  // ---------------- habitat and water ----------------
  /** Is the straight way from the herd to (x, z) inside its habitat? */
  openTo(h, x, z) {
    return this.S.terr.zoned(x, z, h.habitat) && this.clear(h.cx, h.cz, x, z, h.habitat, h.species === 'hippo');
  }

  clear(x0, z0, x1, z1, hid, swims) {
    const T = this.S.terr, n = Math.ceil(Math.hypot(x1 - x0, z1 - z0) / 2);
    for (let i = 1; i < n; i++) if (!T.inside(x0 + (x1 - x0) * i / n, z0 + (z1 - z0) * i / n, hid, swims)) return false;
    return T.inside(x1, z1, hid, swims);
  }

  /** May this animal stand at (x, z)? The river stops all but hippos; the fence of its habitat stops everyone. */
  passable(a, x, z) {
    const world = this.S.world, swims = a.species === 'hippo';
    if (a.habitatId && !this.S.terr.inside(x, z, a.habitatId, swims)) return false;
    return swims || !(world.terrain.waterLevel > -1e8 && world.isWater(x, z));
  }

  /** The heading nearest to `want` that does not run into the fence or the river. */
  steer(a, want) {
    if (!this.passable(a, a.x, a.z)) return want;     // already outside: go straight
    const far = clamp(a.speed * 0.6, 2.5, 9);
    if (this.ahead(a, want, far)) { a._side = 0; return want; }
    if (!a._side) a._side = 1;
    for (let k = 1; k <= 6; k++) {
      const t = k * Math.PI / 6;
      if (this.ahead(a, want + a._side * t, far)) return want + a._side * t;
      if (this.ahead(a, want - a._side * t, far)) { a._side = -a._side; return want + a._side * t; }
    }
    return want;
  }

  ahead(a, ang, far) {
    const sx = Math.sin(ang), sz = Math.cos(ang);
    return this.passable(a, a.x + sx * far, a.z + sz * far) && this.passable(a, a.x + sx * far * 0.5, a.z + sz * far * 0.5);
  }

  /** The drinking place nearest on foot, or null when none can be reached from here. */
  waterInReach(a) {
    const T = this.S.terr, i = T.src[T.cell(a.x, a.z)];
    return i >= 0 && T.points[i].hid === a.habitatId ? T.points[i] : null;
  }

  /** Walk to the nearest water, each animal to its own stretch of the shore. → false when there is none. */
  goDrink(a) {
    const T = this.S.terr, w = this.waterInReach(a);
    if (!w) return false;
    const stand = a._spec.length * 0.45 + 0.3;         // nose at the water
    for (let i = 0; i < 6; i++) {
      const p = i < 5 ? T.points[w.near[Math.floor(this.rng.float() * w.near.length)]] : w;
      let d = Math.max(p.off, stand);
      if (!T.inside(p.x + p.nx * d, p.z + p.nz * d, a.habitatId, false)) d = p.off;
      const x = p.x + p.nx * d, z = p.z + p.nz * d;
      if (i < 5 && !this.passable(a, x, z)) continue;
      a._wx = p.x; a._wz = p.z; a._vx = a.x; a._vz = a.z; a._via = 0;
      this.walkTo(a, x, z, 'drink', 25 + (T.dist[T.cell(a.x, a.z)] * 4 + 14) * 1.5 / (a._spec.speed.walk * a._scale));
      return true;
    }
    return false;
  }

  /** Where to head next on the way to water: along the cells of the path, cutting corners that are clear. */
  followPath(a, dt) {
    a._via -= dt;
    if (a._via > 0 && this.dist2(a, a._vx, a._vz) > 9) return;
    a._via = 2;
    if (this.clear(a.x, a.z, a._tx, a._tz, a.habitatId, false)) { a._vx = a._tx; a._vz = a._tz; return; }
    const T = this.S.terr, g = this.S.world.grid, half = this.S.world.half;
    let c = T.cell(a.x, a.z);
    a._vx = a._tx; a._vz = a._tz;
    if (T.src[c] < 0) return;
    for (let i = 0; i < 16 && T.next[c] !== c; i++) {
      c = T.next[c];
      const ix = c % g.res, x = (ix + 0.5) * g.cell - half, z = ((c - ix) / g.res + 0.5) * g.cell - half;
      if (i > 1 && !this.clear(a.x, a.z, x, z, a.habitatId, false)) break;
      a._vx = x; a._vz = z;
    }
  }

  /** A place for `a` about (x, z), inside its habitat; else where its herd is going. */
  walkNear(a, h, x, z, spread, arrive, timeout) {
    const rng = this.rng;
    let tx = x + rng.range(-spread, spread), tz = z + rng.range(-spread, spread);
    if (a.habitatId) for (let i = 0; i < 4 && !this.S.terr.zoned(tx, tz, a.habitatId); i++) {
      if (i === 3) { tx = h.tx; tz = h.tz; } else { tx = x + rng.range(-spread, spread); tz = z + rng.range(-spread, spread); }
    }
    this.walkTo(a, tx, tz, arrive, timeout);
  }

  // ---------------- main fixed step ----------------
  step(dt) {
    const S = this.S, rng = this.rng;
    const hour = S.world.time.hour;
    for (const h of S.herds.values()) { this.herdWander(h, dt); this.herdCentroid(h); }
    const animals = S.animals;
    for (let i = 0; i < animals.length; i++) {
      const a = animals[i];
      if (!a._spec) continue;
      const spec = a._spec, P = ANIM[spec.id];
      a._timer -= dt; a._hunt -= dt;
      // idle look-around
      a._lookTimer -= dt;
      if (a._lookTimer < 0) { a._lookTimer = rng.range(2, 7); a._lookTarget = a.state === 'graze' || a.state === 'sleep' ? 0 : rng.range(-0.7, 0.7) * (rng.float() < 0.5 ? 1 : 0); }
      // ear flicks (deterministic schedule)
      if (S.time > a._nextFlick) { a._nextFlick = S.time + rng.range(1.5, 7); if (rng.float() < 0.5) a._earFlickL = S.time; else a._earFlickR = S.time; }

      const held = a._hold > 0;
      if (held) a._hold -= dt;

      // fear: prey react to predators that are hunting or moving toward them
      if (spec.prey && !held && a.state !== 'flee' && spec.alertRadius > 0) {
        const pr = this.nearestPredator(a, spec.alertRadius);
        if (pr) {
          // penned with lions that merely walk about, prey keeps its distance; hungry or thirsty it goes on in their sight
          const close = !a.habitatId || this.dist2(a, pr.x, pr.z) < 20 * 20, pressed = a.habitatId && (a.needs.water < 0.45 || a.needs.food < 0.45);
          if (pr.state === 'chase' || pr.state === 'stalk' || (close && pr.speed > 0.5 && rng.float() < 0.4)) this.flee(a, pr);
          else if (!pressed && a.state !== 'alert' && rng.float() < 0.3) this.setState(a, 'alert', rng.range(2, 5));
        }
      }

      const h = a.herd !== null ? S.herds.get(a.herd) : null;
      const sleepy = wantsSleep(spec, hour);
      // a hungry animal finishes its meal before it follows the herd: small herds walked all day and starved on good grass
      const feeding = !!a.habitatId && a.needs.food < 0.5;

      // outside its habitat (a fence moved, an old saved game): walk back in before anything else
      // (not judged while the map waits for an edit to settle: an animal released into a new habitat is not lost)
      if (!S.terrDirty) a._out = !!a.habitatId && !S.terr.inside(a.x, a.z, a.habitatId, spec.id === 'hippo');
      if (a._out && !held && a.state !== 'flee' && !(a.state === 'walk' && a._arrive === 'home') && S.terr.nearestCell(a.x, a.z, a.habitatId, this._scratch)) {
        a._prey = null;
        this.walkTo(a, this._scratch.x, this._scratch.z, 'home', 20 + this._scratch.d * 2 / spec.speed.walk);
      }

      switch (a.state) {
        case 'idle':
          if (held) break;
          if (a._timer < 0) {
            if (sleepy) this.setState(a, 'sleep', rng.range(30, 90));
            else if (spec.predator && a.needs.food < 0.45 && a._hunt <= 0 && this.startHunt(a)) break;
            else if (feeding && !spec.predator && a.needs.water > 0.3) this.setState(a, 'graze', rng.range(20, 40));
            else if (a.habitatId && a.needs.water < (h && h.intent === 'drink' ? 0.8 : 0.3) && this.goDrink(a)) break;
            else if (h && h.intent === 'drink' && h.water && a.needs.water < 0.7) this.walkTo(a, h.tx + rng.range(-4, 4), h.tz + rng.range(-4, 4), 'drink', 90);
            else if (h && this.dist2(a, h.cx, h.cz) > (h.spread * 1.4) ** 2) this.walkNear(a, h, h.cx, h.cz, h.spread * 0.5, 'graze', 60);
            else if (spec.predator) this.setState(a, rng.float() < spec.lieProb ? 'rest' : 'graze', rng.range(15, 60));
            else if (rng.float() < spec.lieProb * 0.5) this.setState(a, 'rest', rng.range(20, 60));
            else this.setState(a, 'graze', rng.range(10, 40));
          }
          break;
        case 'graze':
          // drift with the herd, slow
          if (h && !held) {
            const d2 = this.dist2(a, h.tx, h.tz);
            if (a.habitatId && h.intent === 'drink' && a.needs.water < (feeding ? 0.3 : 0.8) && this.goDrink(a)) break;
            if (feeding) { a._hasTarget = false; if (a._timer < 0) this.setState(a, 'idle', rng.range(2, 8)); break; }
            if (d2 > (h.spread * 2.2) ** 2) { this.walkNear(a, h, h.tx, h.tz, h.spread * 0.6, h.intent === 'drink' && !a.habitatId ? 'drink' : 'graze', 90); break; }
            if (d2 > 4) {
              const tx = h.tx + rng.range(-h.spread, h.spread) * 0.4, tz = h.tz + rng.range(-h.spread, h.spread) * 0.4;
              if (!a.habitatId || S.terr.zoned(tx, tz, a.habitatId)) { a._tx = tx; a._tz = tz; } else { a._tx = h.tx; a._tz = h.tz; }
              a._hasTarget = true;
            }
            else a._hasTarget = false;
          }
          if (!held && a._timer < 0) this.setState(a, 'idle', rng.range(2, 8));
          break;
        case 'walk': {
          const d2 = this.dist2(a, a._tx, a._tz);
          const toWater = a.habitatId && a._arrive === 'drink';
          // a crowded shore: the last ones drink from the second row
          if (d2 < (a._arrive === 'home' ? 0.25 : toWater && a._timer > 15 ? 1.2 * 1.2 : toWater ? 36 : 2.5 * 2.5) || a._timer < 0) {
            a._hasTarget = false;
            const nxt = a._arrive === 'home' || (toWater && d2 > 36) ? 'idle' : a._arrive || 'idle';
            a._arrive = null;
            if (nxt === 'drink') { this.faceWater(a); this.setState(a, 'drink', rng.range(12, 30)); }
            else this.setState(a, nxt, rng.range(10, 40));
          }
          break;
        }
        case 'drink':
          if (!held && a._timer < 0) { a.needs.water = 1; this.setState(a, 'idle', rng.range(3, 8)); }
          break;
        case 'rest':
          if (!held && a._timer < 0 && !sleepy) this.setState(a, 'idle', rng.range(2, 6));
          if (!held && sleepy) this.setState(a, 'sleep', rng.range(30, 90));
          break;
        case 'sleep':
          if (!held && !sleepy && a._timer < 0) this.setState(a, 'idle', rng.range(2, 10));
          break;
        case 'alert':
          if (!held && a._timer < 0) this.setState(a, 'idle', rng.range(1, 4));
          break;
        case 'flee': {
          const pr = a._fleeFrom;
          const far = !pr || !pr._spec || this.dist2(a, pr.x, pr.z) > (spec.alertRadius * 2.2) ** 2;
          if (pr && pr._spec) { a._desired = Math.atan2(a.x - pr.x, a.z - pr.z); }
          // in a fenced habitat "far" may not exist: there the flight ends with the hunt, and the herd stops passing the panic round
          const over = a.habitatId && !(pr && pr._spec && (pr.state === 'stalk' || pr.state === 'chase'));
          if (((far || over) && a._timer < 0) || a._timer < -15) { a._fleeFrom = null; this.setState(a, 'alert', rng.range(2, 5)); }
          // herd mates panic too
          if (h && !over) for (const m of h.members) if (m !== a && m.state !== 'flee' && m._hold <= 0 && this.dist2(m, a.x, a.z) < 30 * 30) this.flee(m, pr || a);
          break;
        }
        case 'stalk': case 'chase': {
          const prey = a._prey;
          if (!prey || !prey._spec || prey.state === 'dead') { a._prey = null; this.setState(a, 'idle', 3); break; }
          const d2 = this.dist2(a, prey.x, prey.z);
          a._desired = Math.atan2(prey.x - a.x, prey.z - a.z);
          if (a.state === 'stalk') {
            if (d2 < 22 * 22) this.setState(a, 'chase', 12);
            else if (d2 > 160 * 160 || a._timer < 0) { this.gaveUp(a); this.setState(a, 'idle', 5); }
          } else {
            if (d2 < 2.0 * 2.0) { this.kill(a, prey); }
            else if (a._timer < 0 || d2 > 90 * 90) { this.gaveUp(a); this.setState(a, 'rest', rng.range(20, 40)); }
          }
          break;
        }
        case 'eat':
          if (a._timer < 0) { a.needs.food = 1; this.setState(a, 'rest', rng.range(30, 80)); }
          break;
        case 'run':
          if (!held && a._timer < 0) this.setState(a, 'idle', 3);
          break;
      }

      // steering (desired heading) for moving states with a target
      if (a.state === 'walk' || a.state === 'graze' || a.state === 'run') {
        if (a._hasTarget) {
          let gx = a._tx, gz = a._tz;
          if (a.state === 'walk' && a._arrive === 'drink' && a.habitatId) { this.followPath(a, dt); gx = a._vx; gz = a._vz; }
          let vx = gx - a.x, vz = gz - a.z;
          const len = Math.hypot(vx, vz) || 1; vx /= len; vz /= len;
          // separation
          const sepR = a._dims.radius * 2.4;
          for (let j = 0; j < animals.length; j++) {
            const o = animals[j]; if (o === a) continue;
            const dx = a.x - o.x, dz = a.z - o.z; const d2 = dx * dx + dz * dz;
            const rr = sepR + o._dims.radius * 1.2;
            if (d2 < rr * rr && d2 > 1e-4) { const d = Math.sqrt(d2); const f = (1 - d / rr) * 1.6; vx += dx / d * f; vz += dz / d * f; }
          }
          a._desired = Math.atan2(vx, vz);
          if (a.state === 'graze') a._targetSpeed = this.dist2(a, a._tx, a._tz) > 2 ? spec.speed.walk * 0.25 : 0;
        } else if (a.state === 'graze') a._targetSpeed = 0;
      } else if (a.state === 'idle' || a.state === 'drink' || a.state === 'alert' || a.state === 'rest' || a.state === 'sleep' || a.state === 'eat') {
        // gentle separation while standing: shuffle apart if overlapping
        a._targetSpeed = 0;
      }
      if (a.habitatId && a._targetSpeed > 0) a._desired = this.steer(a, a._desired);
    }
  }

  dist2(a, x, z) { const dx = a.x - x, dz = a.z - z; return dx * dx + dz * dz; }

  faceWater(a) {
    if (a.habitatId) { a._desired = Math.atan2(a._wx - a.x, a._wz - a.z); return; }
    const h = a.herd !== null ? this.S.herds.get(a.herd) : null;
    const w = h?.water || this.nearestWater(a);
    if (w) a._desired = Math.atan2(w.x - a.x, w.z - a.z);
  }

  nearestWater(a) {
    let best = null, bd = 1e12;
    for (const w of this.S.water) { const d = this.dist2(a, w.x, w.z); if (d < bd) { bd = d; best = w; } }
    return best;
  }

  nearestPredator(a, r) {
    const preds = this.S.predators;
    let best = null, bd = r * r;
    for (let i = 0; i < preds.length; i++) {
      const p = preds[i]; if (p.state === 'rest' || p.state === 'sleep' || p.state === 'eat' || this.fenced(a, p)) continue;
      const d = this.dist2(a, p.x, p.z); if (d < bd) { bd = d; best = p; }
    }
    return best;
  }

  /** Do they live in different habitats, with a fence between them? */
  fenced(a, b) { return !!a.habitatId && !!b.habitatId && a.habitatId !== b.habitatId; }

  flee(a, from) {
    a._fleeFrom = from;
    a._hasTarget = false; a._arrive = null;
    if (from) a._desired = Math.atan2(a.x - from.x, a.z - from.z);
    this.setState(a, 'flee', a.habitatId ? this.rng.range(3, 6) : this.rng.range(6, 12));   // a fenced habitat is crossed in seconds
  }

  startHunt(a) {
    const prey = this.S.prey;
    let best = null, bd = 150 * 150;
    for (let i = 0; i < prey.length; i++) { const p = prey[i]; if (this.fenced(a, p)) continue; const d = this.dist2(a, p.x, p.z); if (d < bd) { bd = d; best = p; } }
    if (!best) return false;
    a._prey = best; a._hasTarget = false; a._arrive = null;
    this.setState(a, 'stalk', 60);
    return true;
  }

  /** A failed hunt costs strength: hours pass before the next, in which prey behind the same fence can eat and drink. */
  gaveUp(a) { a._prey = null; a._hunt = this.rng.range(120, 240); }

  kill(pred, prey) {
    const S = this.S;
    // how much a pride kills is the simulation's figure, and it feeds the lions by it: past that the prey slips away,
    // and the pride is as well fed as after the hunts nobody sees
    if (S.mayCatch && pred.habitatId && !S.mayCatch(pred.habitatId)) {
      this.gaveUp(pred);
      pred.needs.food = Math.max(pred.needs.food, 0.8);
      this.setState(pred, 'rest', this.rng.range(30, 80));
      if (prey.state !== 'flee') this.flee(prey, pred);
      return;
    }
    pred._prey = null;
    this.setState(pred, 'eat', this.rng.range(25, 45));
    S.remove(prey.id, 'killed');
  }

  // ---------------- per-frame ----------------
  integrate(a, dt, live) {
    const spec = a._spec, P = ANIM[spec.id], dims = a._dims, world = this.S.world;
    if (live) {
      // heading
      const maxTurn = (a.state === 'flee' || a.state === 'chase' ? 2.6 : 1.6) * dt;
      const diff = wrapAngle(a._desired - a.heading);
      a.heading += clamp(diff, -maxTurn, maxTurn);
      // speed
      const ts = (a.state === 'walk' || a.state === 'graze') && Math.abs(diff) > 1.2 ? a._targetSpeed * 0.3 : a._targetSpeed;
      const accel = (a.state === 'flee' || a.state === 'chase') ? 9 : 2.5;
      a.speed += clamp(ts - a.speed, -accel * 1.5 * dt, accel * dt);
      if (a.speed < 0.01) a.speed = 0;
      // move
      if (a.speed > 0) {
        const sx = Math.sin(a.heading), sz = Math.cos(a.heading);
        let nx = a.x + sx * a.speed * dt, nz = a.z + sz * a.speed * dt;
        const H = world.half - 12;
        if (nx < -H || nx > H || nz < -H || nz > H) { a._desired = Math.atan2(-a.x, -a.z); nx = clamp(nx, -H, H); nz = clamp(nz, -H, H); }
        if (a.habitatId) {
          // the fence and the river bank: slide along them (the grid's edges run along x and z)
          if (this.passable(a, nx, nz) || !this.passable(a, a.x, a.z)) { a.x = nx; a.z = nz; }
          else if (this.passable(a, nx, a.z)) a.x = nx;
          else if (this.passable(a, a.x, nz)) a.z = nz;
          else a.speed *= 0.5;
        } else if (a.state !== 'drink' && spec.id !== 'hippo' && world.terrain.waterLevel > -1e8 && world.isWater(nx, nz)) {
          a._desired = a.heading + Math.PI * 0.6; a.speed *= 0.5;
        } else { a.x = nx; a.z = nz; }
      }
    }
    a.y = world.getHeight(a.x, a.z);
    // slope pitch/roll (smoothed)
    const n = this.S._n;
    world.getNormal(a.x, a.z, n);
    const sx = Math.sin(a.heading), sz = Math.cos(a.heading);
    const targetPitch = Math.atan2(-(n.x * sx + n.z * sz), n.y);
    const targetRoll = Math.atan2((n.x * sz - n.z * sx), n.y);
    const k = 1 - Math.exp(-dt * 4);
    a._pitch += (targetPitch - a._pitch) * k; a._roll += (targetRoll - a._roll) * k;
    // gait phase
    const walk = spec.speed.walk;
    const runTarget = clamp((a.speed - walk * 1.4) / (walk * 2.5), 0, 1);
    a._runW += (runTarget - a._runW) * (1 - Math.exp(-dt * 3));
    const moveTarget = a.speed > 0.03 ? 1 : 0;
    a._moveW += (moveTarget - a._moveW) * (1 - Math.exp(-dt * 6));
    const stride = dims.legLen * lerp(P.stride, P.stride * 2.1, a._runW);
    if (live) a._phase += (a.speed / Math.max(0.3, stride)) * dt;
    // blends
    const st = a.state;
    const ease = (cur, target, rate) => cur + (target - cur) * (1 - Math.exp(-dt * rate));
    const grazer = spec.diet !== 'predator';
    a._headDown = ease(a._headDown, (st === 'graze' && grazer && a.speed < walk * 0.5) || st === 'eat' ? 1 : 0, 1.4);
    a._drinkW = ease(a._drinkW, st === 'drink' ? 1 : 0, 1.2);
    const lying = (st === 'rest' || (st === 'sleep' && !P.sleepStand) || st === 'eat' && spec.predator);
    a._lieW = ease(a._lieW, lying ? 1 : 0, 0.9);
    a._sleepW = ease(a._sleepW, st === 'sleep' ? 1 : 0, 0.8);
    a._alertW = ease(a._alertW, st === 'alert' || st === 'stalk' ? 1 : 0, 2.5);
    a._lookYaw = ease(a._lookYaw, a._lookTarget, 1.5);
  }

  /** Change of the water need per game-hour. */
  waterRate(a, water, st) {
    if (st === 'drink') return 0.6;
    const thirst = st === 'sleep' ? -0.025 : -0.05;
    if (!a.habitatId || a._out) return thirst;
    const T = this.S.terr, c = T.cell(a.x, a.z);
    if (T.wet[c] === a.habitatId) return 0.6;                              // a hippo in the river
    // water it cannot walk to (across a road, a trough at the fence) still keeps it going as far as the habitat is watered
    if (T.src[c] < 0) return water < (T.level.get(a.habitatId) || 0) ? 0.1 : thirst;
    // a walk to the water takes real seconds: at 3x and 10x a day is too short for it, so the need stops above empty
    return water < ON_THE_WAY && this.S.world.time.speed > 0.1 ? 0.1 : thirst;
  }

  /** Needs drift in game-hours. */
  tick(a, simDt) {
    const n = a.needs, st = a.state, spec = a._spec;
    n.food = clamp(n.food + (st === 'graze' || st === 'eat' ? 0.25 : -0.04) * simDt, 0, 1);
    n.water = clamp(n.water + this.waterRate(a, n.water, st) * simDt, 0, 1);
    n.rest = clamp(n.rest + (st === 'rest' || st === 'sleep' ? 0.2 : st === 'flee' || st === 'chase' ? -0.3 : -0.03) * simDt, 0, 1);
    n.safety = clamp(n.safety + (st === 'flee' || st === 'alert' ? -0.4 : 0.08) * simDt, 0, 1);
    const h = a.herd !== null ? this.S.herds.get(a.herd) : null;
    const social = h ? clamp(h.members.length / Math.max(1, spec.herd[0]), 0, 1) : (spec.herd[0] <= 1 ? 1 : 0.3);
    n.social = lerp(n.social, social, 0.1 * simDt);
    a.age += simDt / 24 / 365;
    // the habitat the animal lives in; outside every habitat the simulation counts 0.4, a park without zoning 0.6
    const zoned = this.S.qualityFn && this.S.world.habitats.size > 0;
    const q = !zoned ? 0.6 : a.habitatId ? clamp(this.S.qualityFn(a.habitatId, a.species) ?? 0.6, 0, 1) : 0.4;
    a.happiness = clamp((n.food * 0.3 + n.water * 0.25 + n.rest * 0.15 + n.safety * 0.15 + n.social * 0.15) * (0.4 + 0.6 * q), 0, 1);
  }
}
