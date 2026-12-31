// SimSafari headless simulation: habitats → animal happiness → breeding/migration; visitors → satisfaction →
// reputation → arrivals; economy (tickets/lodge/shop vs staff/upkeep/feed/vet/interest); staff morale + village;
// seeded random events; daily report. Pure JS: runs in Node (test.mjs) and in the browser (index.js wrapper).
// No three, no DOM, no Math.random — every random draw goes through the injected Rng.
import { Rng } from '../../core/Rng.js';
import { SPECIES, SPECIES_ORDER, HABITAT_WEIGHTS, BUILDINGS, ROADS, STAFF, STAFF_ORDER, CONST, FOOD, DIET, PREY_YIELD, VEG, LODGING_TIERS, TIER_ORDER, TRUST } from './tables.js';
import { PLANTS, PLANT_INDEX } from '../../core/Plants.js';
import { Vegetation, PLANT_COUNT } from './vegetation.js';
import { MissionRunner } from './missions.js';
import { computeBiodiversity } from './biodiversity.js';
import { advise } from './advisors.js';
import { LocustSwarms } from './locusts.js';
import { rainfallFit } from '../../core/Plants.js';
import { STRESS, CARE, LOCUSTS as LOC, LICKS } from './tables.js';

const clamp = (v, a, b) => (v < a ? a : v > b ? b : v);
const lerp = (a, b, t) => a + (b - a) * t;
const clamp01 = (v) => (v < 0 ? 0 : v > 1 ? 1 : v);

/** Poisson sample with the injected rng (Knuth for small λ, gaussian approximation above 30). */
function poisson(rng, lambda) {
  if (!(lambda > 0)) return 0;
  if (lambda > 30) return Math.max(0, Math.round(rng.gaussian(lambda, Math.sqrt(lambda))));
  const L = Math.exp(-lambda);
  let k = 0, p = 1;
  do { k++; p *= rng.float(); } while (p > L);
  return k - 1;
}

/** Closeness of an actual stat to a preferred one, 1 at match, 0 when |Δ| ≥ 0.8. */
function match(pref, actual) { return clamp01(1 - Math.abs(pref - actual) * 1.25); }

const MAX_LOAN = 500000;

// Everything else on a Simulation is saved. These are links to other objects (saved separately) or caches.
const NOT_SAVED = new Set(['world', 'hooks', 'rng', 'veg', 'mission', 'locusts', '_speciesCache', '_buildingCache', '_food', '_Pt']);

/** Building type → catalogue entry (fallback table, keyword match). */
function buildingKind(type) {
  const t = String(type || '').toLowerCase().replace(/[^a-z]/g, '');
  for (const b of BUILDINGS) for (const m of b.match) if (t.includes(m)) return b;
  return BUILDINGS[BUILDINGS.length - 1];
}

/** A building under construction or burnt down gives the park nothing: no water, beds, income or comfort. */
function inService(b) { return !!b && b.state !== 'construction' && b.state !== 'building' && b.state !== 'burnt'; }

function edgeLength(edge) {
  if (Number.isFinite(edge.length) && edge.length > 0) return edge.length;
  const p = edge.points;
  if (!p || p.length < 4) return 0;
  let L = 0;
  for (let i = 2; i < p.length; i += 2) L += Math.hypot(p[i] - p[i - 2], p[i + 1] - p[i - 1]);
  return L;
}

/** Bell-shaped hourly arrival weights over the gate window, normalised to sum 1. */
function arrivalProfile() {
  const w = new Float64Array(24);
  const a = CONST.gateOpen, b = CONST.gateClose, mid = a + (b - a) * 0.4, sd = (b - a) / 3.2;
  let s = 0;
  for (let h = a; h < b; h++) { w[h] = Math.exp(-0.5 * ((h + 0.5 - mid) / sd) ** 2); s += w[h]; }
  for (let h = 0; h < 24; h++) w[h] /= s;
  return w;
}
const ARRIVAL_PROFILE = arrivalProfile();

/** species → indices of the plants that attract it (core/Plants.js `attracts`). */
const EATS = (() => {
  const m = {};
  PLANTS.forEach((p, t) => { for (const s of p.attracts) (m[s] || (m[s] = [])).push(t); });
  return m;
})();

export class Simulation {
  /**
   * @param {object} world  shared world model (World instance or a plain object with the same shape)
   * @param {Rng} rng       seeded generator (ctx.rng.fork('sim') in the game, new Rng(seed) in tests)
   * @param {object} hooks  optional bridges to other modules; every hook may be absent:
   *   speciesInfo(species) → partial species record merged over the fallback table
   *   buildingInfo(type)   → {upkeep, beds, quality, rate, ...} merged over the fallback catalogue
   *   spawn(species, habitatId, n) / remove(species, habitatId, n) → animals module keeps world.animals in sync
   *   takeSightings()      → Map<species, count> of real sightings since the last call (traffic module)
   *   notify(level, text)  → ui:notify
   *   emit(name, payload)  → event bus
   *   setSpeed(n)          → core time speed
   *   hasModule(id)        → whether another module is present (environment shows the weather)
   *   setWeather({season, rain, cloud}) → today's weather, for environment to show
   *   log(text)
   */
  constructor(world, rng, hooks = {}) {
    this.world = world;
    this.hooks = hooks || {};
    this.rng = rng || new Rng(world?.seed ?? 1);
    this.seed = this.rng.seed;
    this._speciesCache = new Map();
    this._buildingCache = new Map();
    this.initialPopulation = null;
    this._vegStart = null;
    this._food = new Map();                 // habitatId → { version, Y: Float64Array(plants) } yield cache
    this._Pt = new Float64Array(PLANT_COUNT);
    this.veg = new Vegetation(world, this.seed);
    this.mission = new MissionRunner(this); // Wave P3: mission state (cleared by _init/reset)
    this.locusts = new LocustSwarms(this);   // Wave P5: world.locusts swarms (cleared by _init/reset)
    this.seedVegetation();
    this._init();
  }

  /** (Re)seed natural vegetation from the terrain biomes — on construction, and again when the terrain
   * finishes generating (index.js: terrain:ready / whole-world terrain:modified). Emits vegetation:changed. */
  seedVegetation() {
    try {
      this.veg.seedFromBiomes();
      this._food.clear();
      this._emit('vegetation:changed', this.veg.wholeRect());
    } catch (e) { this._log('vegetation seeding failed: ' + e.message); }
  }

  // ------------------------------------------------------------------ lifecycle

  _init() {
    const w = this.world;
    this.clock = { hour: w.time?.hour ?? 8, day: w.time?.day ?? 1, prevHour: w.time?.hour ?? 8 };
    this._lastDay = this.clock.day;
    this._firstDay = this.clock.day;
    this._peakInPark = 0;
    this._overnight = 0;
    this._arrivalAcc = 0;
    this.pop = new Map();          // habitatId → Map<species, record>
    this.staff = {};
    for (const r of STAFF_ORDER) this.staff[r] = { n: 0, wage: STAFF[r].wage };
    this.morale = 0.6;
    this.prosperity = 0.5;
    this.efficiency = 0.8;
    this.reputation = 0.5;
    this.satisfaction = w.visitors?.satisfaction ?? 0.5;
    this.attraction = 0;
    this.roadComfort = 0.15;
    this.staffCoverage = {};
    this.condition = CARE.maintenanceAt; // roads and buildings: follows maintenance coverage slowly
    this.gateOpen = true; this._gateTold = false;
    this.dayPlan = { arrivals: 0, weatherFactor: 1, seasonFactor: 1 };
    this.departures = new Float64Array(24);
    this.todayArrivals = 0;
    this.inPark = 0;
    this.lodgeNights = 0;
    this.expectedSightings = new Map();
    this.activeEvents = [];
    this.arrivalsMult = 1;
    this.eventsToday = [];
    this.spendToday = {};
    this.spendLog = [];
    this.negativeDays = 0;
    this.bankrupt = false;
    this.speedValue = 1;
    this.lastReport = null;
    this.reports = [];
    this.habitatStats = new Map();
    this.totals = { born: 0, died: 0, left: 0, poached: 0, predation: 0, adopted: 0, unmanaged: 0, planted: 0, plantCost: 0 };
    this.vegToday = { rain: 0, stepMs: 0, changed: null };
    // Wave P2 fire counters + Wave P3 mission/biodiversity state: reset() must return a run to the
    // byte-identical start (natural-fire recency and the ignition counter are part of that)
    this.seasonShift = 0;
    this.hunted = new Map();       // habitat → animals lions caught in view, not yet set against the day's hunting
    this._fireSeenBuildings = new Set(); // burnt down and not rebuilt yet
    this.firesIgnited = 0;
    this._lastNaturalFire = -999;
    this._bioCache = null;
    this.mission.reset();
    // Wave P4: tiered lodging + village trust + advisors
    this.roomRates = {}; for (const t of TIER_ORDER) this.roomRates[t] = LODGING_TIERS[t].refRate;
    this.lodgingToday = null;   // per-tier occupancy captured at 17:00 (getLodging falls back to on-demand)
    this.trust = TRUST.start;   // village trust: a layoff is a memory, not an event
    this._layoffDay = -1; this._layoffHitToday = 0; // per-day layoff cap bookkeeping (fire())
    this.todayPoachP = 0;       // yesterday's poach probability (report.poachRisk)
    this.adviceState = null;    // advisors' hysteresis/cooldown memo (advise() is pure)
    this.lastAdvice = [];
    // Wave P5: locust swarms and salt licks reset with the game (world.locusts/saltLicks are ours)
    this.locusts.reset();
    if (this.world.saltLicks) this.world.saltLicks.clear();
    this._stressed = [];
    if (w.visitors) {
      w.visitors.count = 0; w.visitors.inPark = 0;
      if (!(w.visitors.seenSpecies instanceof Map)) w.visitors.seenSpecies = new Map();
      if (!Array.isArray(w.visitors.log)) w.visitors.log = [];
    }
    if (w.economy) {
      w.economy.income = 0; w.economy.expenses = 0;
      if (!Array.isArray(w.economy.history)) w.economy.history = [];
      if (!Number.isFinite(w.economy.loans)) w.economy.loans = 0;
    }
    this._planDay();
  }

  /** Restart with a new seed. Keeps the world (habitats, buildings, roads) and restores the starting population. */
  reset(seed = this.seed) {
    this.rng = new Rng(seed);
    this.seed = seed;
    const w = this.world;
    if (w.economy) { w.economy.cash = this._startCash ?? w.economy.cash; w.economy.loans = this._startLoans ?? 0; w.economy.history = []; }
    if (w.visitors) { w.visitors.seenSpecies = new Map(); w.visitors.log = []; w.visitors.satisfaction = 0.5; }
    const staff = this.staff;
    this._init();
    for (const r of STAFF_ORDER) if (staff[r]) this.staff[r] = { ...staff[r] };
    if (this._vegStart) { this.veg.restore(this._vegStart); this._food.clear(); this._emit('vegetation:changed', this.veg.wholeRect()); }
    else this.seedVegetation();
    this.veg.resetFire(); // a fresh game starts unburnt (burn/scorch/wet/cleared cleared; fireVersion bumps)
    if (this.initialPopulation) for (const [hid, m] of this.initialPopulation) for (const [s, n] of m) this.setPopulation(hid, s, n);
  }

  /** The whole simulation as plain data for a saved game (references to live objects: the caller clones). */
  saveState() {
    const w = this.world, fields = {};
    for (const k of Object.keys(this)) if (!NOT_SAVED.has(k)) fields[k] = this[k];
    return {
      fields, rng: this.rng.getState(), veg: this.veg.saveState(), mission: this.mission.saveState(), locusts: this.locusts.saveState(),
      economy: w.economy, visitors: w.visitors, saltLicks: w.saltLicks, swarms: w.locusts?.swarms ?? [],
    };
  }

  /** Continue from saveState(): the next days run exactly as they would have without the interruption. */
  restoreState(s) {
    const w = this.world;
    // fields that saves from before 2026-12-30 lack: this game's own values must not leak into them
    this.hunted = new Map();
    this.seasonShift = 0; this.condition = CARE.maintenanceAt; this.gateOpen = true; this._gateTold = false;
    this._fireSeenBuildings = new Set();
    // a park can come from a file: its values never replace a method or a link to the rest of the game
    for (const k of Object.keys(s.fields)) if (!NOT_SAVED.has(k) && typeof this[k] !== 'function') this[k] = s.fields[k];
    // those saves also remember every building that ever burnt, rebuilt or not
    if (!('seasonShift' in s.fields)) for (const id of [...this._fireSeenBuildings]) if (w.buildings?.get(id)?.state !== 'burnt') this._fireSeenBuildings.delete(id);
    this.rng.setState(s.rng);
    this.veg.restoreState(s.veg); this._food.clear();
    this.mission.restoreState(s.mission); this.locusts.restoreState(s.locusts);
    if (w.economy) Object.assign(w.economy, s.economy);
    if (w.visitors) Object.assign(w.visitors, s.visitors);
    if (w.saltLicks) { w.saltLicks.clear(); for (const [id, l] of s.saltLicks) w.saltLicks.set(id, l); }
    if (w.locusts) { w.locusts.swarms = s.swarms; w.locusts.version++; }
    this._emit('vegetation:changed', this.veg.wholeRect());
    this._emit('fire:changed', { version: this.veg.fireVersion, stats: this.veg.fireStats() });
    this._emit('locusts:changed', { version: w.locusts?.version ?? 0 });
    this._emit('saltlick:changed', {});
  }

  /** Snapshot the current population/cash as the "start" state used by reset(). */
  markStart() {
    this.initialPopulation = new Map();
    for (const [hid, m] of this.pop) this.initialPopulation.set(hid, new Map([...m].map(([s, r]) => [s, r.n])));
    this._startCash = this.world.economy?.cash;
    this._startLoans = this.world.economy?.loans;
    this._vegStart = this.veg.snapshot();
    // seed the predators' hunger memory from today's prey (never overwrite a running memory), so prey
    // removed after this point reaches them with the lag instead of being their first impression
    for (const [hid, m] of this.pop) for (const [s, r] of m) {
      if (!DIET[s] || Number.isFinite(r.preyN)) continue;
      const live = this._preyIn(hid, s);
      r.preyN = live.n; r.preyKg = live.kg;
    }
  }

  // ------------------------------------------------------------------ species / buildings

  species(name) {
    let s = this._speciesCache.get(name);
    if (s) return s;
    const base = SPECIES[name] || { diet: 'grazer', rarity: 0.4, visibility: 0.7, herd: 8, space: 1500, prefs: { grass: 0.6, trees: 0.3, water: 0.5, roughness: 0.2, cover: 0.3 }, predatorTolerance: 0.4, breed: 0.004, lifespan: 15 * 365, feed: 15, vet: 3, price: 1500, nocturnal: 0.2 };
    let ext = null;
    try { ext = this.hooks.speciesInfo?.(name) || null; } catch { ext = null; }
    s = { ...base, prefs: { ...base.prefs }, name };
    if (ext) {
      // Accept the animals module's shape defensively: flat numeric fields and a nested prefs/habitat object.
      const src = ext.prefs || ext.habitat || ext.preferences || {};
      const map = { grass: ['grass', 'grassDensity'], trees: ['trees', 'treeCover', 'shade'], water: ['water', 'waterNeed'], roughness: ['roughness', 'terrainRoughness'], cover: ['cover'] };
      for (const k in map) for (const alias of map[k]) if (Number.isFinite(src[alias])) { s.prefs[k] = clamp01(src[alias]); break; }
      for (const k of ['rarity', 'visibility', 'herd', 'space', 'predatorTolerance', 'breed', 'lifespan', 'feed', 'vet', 'price', 'nocturnal']) if (Number.isFinite(ext[k])) s[k] = ext[k];
      if (Number.isFinite(ext.appeal)) s.rarity = clamp01(ext.appeal);
      if (Number.isFinite(ext.spacePerAnimal)) s.space = ext.spacePerAnimal;
      if (Number.isFinite(ext.cost)) s.price = ext.cost;
      if (typeof ext.diet === 'string') s.diet = ext.diet;
    }
    this._speciesCache.set(name, s);
    return s;
  }

  allSpecies() { return SPECIES_ORDER.slice(); }

  building(type) {
    let b = this._buildingCache.get(type);
    if (b) return b;
    b = { ...buildingKind(type), type };
    let ext = null;
    try { ext = this.hooks.buildingInfo?.(type) || null; } catch { ext = null; }
    if (ext) for (const k of ['cost', 'upkeep', 'beds', 'quality', 'rate', 'closeness', 'water', 'shop', 'vet', 'morale', 'efficiency', 'patrol', 'lodgeQuality', 'tier']) if (Number.isFinite(ext[k]) || typeof ext[k] === 'string') b[k] = ext[k];
    this._buildingCache.set(type, b);
    return b;
  }

  invalidateCaches() { this._speciesCache.clear(); this._buildingCache.clear(); }

  // ------------------------------------------------------------------ population API

  _rec(habitatId, species, create = true) {
    let m = this.pop.get(habitatId);
    if (!m) { if (!create) return null; m = new Map(); this.pop.set(habitatId, m); }
    let r = m.get(species);
    if (!r && create) { r = { n: 0, happiness: 0.6, quality: 0.6, unhappyDays: 0, born: 0, died: 0, left: 0, capacity: 1 }; m.set(species, r); }
    return r || null;
  }

  /** Set the count of a species in a habitat (no cost, no spawn hook) — used by staging and tests. */
  setPopulation(habitatId, species, n) {
    const r = this._rec(habitatId, species);
    r.n = Math.max(0, Math.round(n));
    return r;
  }

  /** Buy animals: costs cash (price × n), asks the animals module to spawn them. Returns {ok, cost}. */
  buyAnimals(species, habitatId, n = 1) {
    const sp = this.species(species);
    const cost = sp.price * n;
    const eco = this.world.economy;
    if (eco && eco.cash < cost) { this._notify('warn', `Cannot afford ${n} ${species} ($${cost.toLocaleString()})`); return { ok: false, cost }; }
    if (eco) eco.cash -= cost;
    const r = this._rec(habitatId, species);
    r.n += n;
    this._spawn(species, habitatId, n);
    this._notify('info', `Bought ${n} ${species} for $${cost.toLocaleString()}`);
    return { ok: true, cost };
  }

  /** Total count of a species across the park (or all animals when species is omitted). */
  count(species) {
    let n = 0;
    for (const m of this.pop.values()) for (const [s, r] of m) if (!species || s === species) n += r.n;
    return n;
  }

  population() {
    const out = {};
    for (const m of this.pop.values()) for (const [s, r] of m) if (r.n > 0) out[s] = (out[s] || 0) + r.n;
    return out;
  }

  happinessBySpecies() {
    const sum = {}, cnt = {};
    for (const m of this.pop.values()) for (const [s, r] of m) if (r.n > 0) { sum[s] = (sum[s] || 0) + r.happiness * r.n; cnt[s] = (cnt[s] || 0) + r.n; }
    const out = {};
    for (const s in sum) out[s] = +(sum[s] / cnt[s]).toFixed(3);
    return out;
  }

  _spawn(species, habitatId, n) { try { this.hooks.spawn?.(species, habitatId, n); } catch (e) { this._log('spawn hook failed: ' + e.message); } }
  _remove(species, habitatId, n) { try { this.hooks.remove?.(species, habitatId, n); } catch (e) { this._log('remove hook failed: ' + e.message); } }
  _notify(level, text) { try { this.hooks.notify?.(level, text); } catch {} }
  _emit(name, payload) { try { this.hooks.emit?.(name, payload); } catch {} }
  _log(text) { try { this.hooks.log?.(text); } catch {} }

  /** When the animals module owns world.animals, reconcile the ledger against it: the world census
   * decides how many animals of each species exist and where they stand (habitat = grid cell the
   * animal stands on), but nothing may vanish uncounted. Diff per species, then place by census:
   *   • world has more than the ledger → the surplus is ADOPTED into the ledger (booked in
   *     totals.adopted) — e.g. the park demo spawning herds through the animals module directly;
   *   • the ledger has more than the world → the absent animals are written off as a COUNTED
   *     removal (r.left += k, totals.unmanaged += k, logged) — never silently zeroed.
   * With the spawn/remove hooks in sync (the normal live game) both diffs are 0 every day and the
   * result is identical to a plain census copy. Returns true when a reconciliation ran. */
  reconcileFromWorld() {
    const w = this.world;
    if (!w.animals || w.animals.size === 0 || !w.grid || typeof w.cellAt !== 'function') return false;
    // world census: species → habitat → count
    const census = new Map();
    for (const a of w.animals.values()) {
      if (!a || !a.species) continue;
      let hid = a.habitat ?? a.habitatId;
      if (hid === undefined || hid === null) {
        const c = w.cellAt(a.x, a.z);
        const id = w.grid.habitatId[c.index];
        hid = id || 0;
      }
      let m = census.get(a.species);
      if (!m) { m = new Map(); census.set(a.species, m); }
      m.set(hid, (m.get(hid) || 0) + 1);
    }
    // ledger census by species
    const ledger = new Map();
    for (const m of this.pop.values()) for (const [s, r] of m) if (r.n > 0) ledger.set(s, (ledger.get(s) || 0) + r.n);
    // per-species diff: every animal crosses between ledger and world through a counted path
    let adopted = 0, unmanaged = 0;
    const species = new Set([...ledger.keys()].concat([...census.keys()]));
    for (const s of species) {
      let worldN = 0;
      const m = census.get(s);
      if (m) for (const n of m.values()) worldN += n;
      const have = ledger.get(s) || 0;
      if (worldN > have) {
        adopted += worldN - have;
      } else if (have > worldN) {
        const missing = have - worldN;
        unmanaged += missing;
        let left = missing;
        const hids = [...this.pop.keys()].sort();
        for (const hid of hids) { // book the write-off on the records that claimed them
          if (left <= 0) break;
          const r = this.pop.get(hid).get(s);
          if (!r || r.n <= 0) continue;
          const k = Math.min(r.n, left);
          r.n -= k; r.left += k; left -= k;
        }
        this._log(`reconcile: ${missing} ${s} on the books but absent from world.animals — written off as left`);
      }
    }
    if (adopted) this.totals.adopted += adopted;
    if (unmanaged) this.totals.unmanaged += unmanaged;
    // placement follows the world census
    for (const m of this.pop.values()) for (const r of m.values()) r.n = 0;
    for (const [s, m] of census) for (const [hid, n] of m) this._rec(hid, s).n += n;
    return true;
  }

  // ------------------------------------------------------------------ habitat statistics + quality

  /** Derive the per-habitat statistics the scorer needs. Cached per day; call with force=true after edits. */
  habitatStat(habitat, force = false) {
    const hid = habitat.id;
    const key = `${this.clock.day}`;
    let st = this.habitatStats.get(hid);
    if (st && st.key === key && !force) return st;
    const w = this.world;
    const cells = habitat.cells || [];
    const cellArea = (w.grid?.cell || 4) ** 2;
    const area = habitat.area > 0 ? habitat.area : cells.length * cellArea;
    // grass / roughness from terrain when the terrain module has built it, otherwise from hints on the habitat
    let grass = Number.isFinite(habitat.grass) ? habitat.grass : 0.6;
    let roughness = Number.isFinite(habitat.roughness) ? habitat.roughness : 0.15;
    const terrainReady = w.terrain && w.terrain.version > 0 && cells.length > 0 && w.grid;
    if (terrainReady) {
      const step = Math.max(1, Math.floor(cells.length / 48));
      let g = 0, rsum = 0, n = 0;
      const gres = w.grid.res, gcell = w.grid.cell, half = w.half ?? w.size / 2;
      for (let i = 0; i < cells.length; i += step) {
        const idx = cells[i];
        const ix = idx % gres, iz = (idx - ix) / gres;
        const x = (ix + 0.5) * gcell - half, z = (iz + 0.5) * gcell - half;
        const b = typeof w.biomeAt === 'function' ? w.biomeAt(x, z) : 0;
        g += b === 0 ? 1 : b === 1 ? 0.6 : b === 5 ? 0.7 : 0;
        if (typeof w.getHeight === 'function') {
          const h0 = w.getHeight(x, z), h1 = w.getHeight(x + gcell, z), h2 = w.getHeight(x, z + gcell);
          rsum += (Math.abs(h1 - h0) + Math.abs(h2 - h0)) / gcell;
        }
        n++;
      }
      if (n > 0) { grass = g / n; roughness = clamp01(rsum / n * 2.5); }
    }
    // buildings inside the habitat — a building's own footprint is carved out of its habitat as
    // NO_BUILD (zoning recomputeNoBuild zeroes habitatId under occupancy), so a water pump or hide
    // placed inside a habitat never sits ON a habitat cell: attribute it by probing the surrounding
    // cells too (round-3 fix — without this the demo's pumps were invisible and the vital-water gate
    // stayed crushed; measured elephant q 0.23 before and after placing a pump inside its habitat).
    let waterholes = 0, hidesNear = 0, feed = 0;
    if (w.buildings && w.grid && typeof w.cellAt === 'function') {
      for (const b of w.buildings.values()) {
        if (!inService(b) || !this._inHabitat(b, hid)) continue;
        const k = this.building(b.type);
        if (k.water) waterholes += k.water; if (k.closeness) hidesNear++; if (k.feed) feed += k.feed;
      }
    }
    const drought = this._eventStrength('drought');
    const water = clamp01((habitat.water ?? 0.3) + waterholes - drought * 0.35);
    const shade = clamp01(habitat.shade ?? 0.3);
    const cover = clamp01(habitat.cover ?? 0.3);
    const roadCoverage = this._roadCoverage(habitat);
    st = { key, id: hid, area, water, shade, cover, grass: clamp01(grass * (1 - drought * 0.3)), roughness, roadCoverage, waterholes, hidesNear, feed, drought };
    this.habitatStats.set(hid, st);
    return st;
  }

  /** True when building b sits on, or borders, habitat hid. zoning's recomputeNoBuild carves a
   * building's footprint out of its habitat (occupancy → NO_BUILD → habitatId 0) — measured, the
   * carve for a 9×7 m pump is a ~4×3-cell block, so probe the 5×5 cell neighbourhood (±10 m): a
   * water pump or hide placed inside a habitat borders habitat cells, while a building outside
   * every habitat has none within reach. */
  _inHabitat(b, hid) {
    const w = this.world;
    const c = w.cellAt(b.x, b.z);
    const g = w.grid, res = g.res;
    for (let dz = -2; dz <= 2; dz++) for (let dx = -2; dx <= 2; dx++) {
      const nx = c.ix + dx, nz = c.iz + dz;
      if (nx < 0 || nz < 0 || nx >= res || nz >= res) continue;
      if (g.habitatId[nz * res + nx] === hid) return true;
    }
    return false;
  }

  /** Fraction of a habitat's cells within 80 m of a road point (visitors can only see what roads reach). */
  _roadCoverage(habitat) {
    const w = this.world;
    const cells = habitat.cells || [];
    const edges = w.roads?.edges;
    if (!edges || edges.size === 0 || !cells.length || !w.grid) return Number.isFinite(habitat.roadCoverage) ? habitat.roadCoverage : 0;
    // road points (subsampled)
    const pts = [];
    for (const e of edges.values()) { const p = e.points; if (!p) continue; for (let i = 0; i < p.length; i += 8) pts.push(p[i], p[i + 1]); }
    if (!pts.length) return 0;
    const gres = w.grid.res, gcell = w.grid.cell, half = w.half ?? w.size / 2;
    const step = Math.max(1, Math.floor(cells.length / 40));
    let near = 0, n = 0;
    const R2 = 80 * 80;
    for (let i = 0; i < cells.length; i += step) {
      const idx = cells[i];
      const ix = idx % gres, iz = (idx - ix) / gres;
      const x = (ix + 0.5) * gcell - half, z = (iz + 0.5) * gcell - half;
      let hit = false;
      for (let j = 0; j < pts.length; j += 2) { const dx = pts[j] - x, dz = pts[j + 1] - z; if (dx * dx + dz * dz < R2) { hit = true; break; } }
      if (hit) near++;
      n++;
    }
    return n ? near / n : 0;
  }

  /** Prey head count a predator perceives in a habitat: its diet's prey (DIET table), lagged by the
   * hunger EMA once the record has one; predators outside the table see every non-predator (`prey`). */
  _perceivedPrey(hid, species, prey) {
    if (!DIET[species]) return prey;
    const rec = this._rec(hid, species, false);
    return rec && Number.isFinite(rec.preyN) ? rec.preyN : this._preyIn(hid, species).n;
  }

  _habitatCounts(hid) {
    const m = this.pop.get(hid);
    let predators = 0, prey = 0;
    if (m) for (const [s, r] of m) { if (r.n <= 0) continue; if (this.species(s).diet === 'predator') predators += r.n; else prey += r.n; }
    return { predators, prey };
  }

  // ------------------------------------------------------------------ food web

  /** Daily food yield per plant for a habitat (cached until the vegetation layer changes). */
  _habitatYield(h) {
    const v = this.world.vegetation.version;
    let f = this._food.get(h.id);
    if (!f) { f = { version: -1, Y: new Float64Array(PLANT_COUNT) }; this._food.set(h.id, f); }
    if (f.version !== v) { this.veg.habitatYield(h, f.Y); f.version = v; }
    return f.Y;
  }

  /** Food units/day available to one herbivore species in a habitat: Σ plants attracting it + feeding stations. */
  _foodFor(h, species) {
    const eats = EATS[species];
    if (!eats || !h) return 0;
    const Y = this._habitatYield(h);
    let s = 0;
    for (let j = 0; j < eats.length; j++) s += Y[eats[j]];
    return s + (this.habitatStat(h).feed || 0);
  }

  /** Live biomass (kg) of a predator's prey species in a habitat, and their head count. */
  _preyIn(hid, predator) {
    const d = DIET[predator], m = this.pop.get(hid);
    let kg = 0, n = 0;
    if (d && m) for (const s of d.prey) { const r = m.get(s); if (r && r.n > 0) { kg += r.n * (FOOD[s]?.mass ?? 100); n += r.n; } }
    return { kg, n };
  }

  /**
   * Carrying capacity of a habitat for a species: min(space ceiling, food term), at least 1.
   *   herbivores (FOOD table): food term = food units/day ÷ need per animal (docs/specs/p1-food-web.md §3)
   *   predators  (DIET table): food term = LAGGED prey biomass × PREY_YIELD ÷ kg need per animal (§4)
   * Species in neither table keep the space term alone. Returns {capacity, space, food, foodCap}.
   */
  _capacity(h, species, st = null) {
    const sp = this.species(species);
    st = st || this.habitatStat(h);
    const space = Math.max(1, Math.floor(st.area / sp.space));
    let food = null, foodCap = Infinity;
    if (DIET[species]) {
      const rec = this._rec(h.id, species, false);
      const kg = rec && Number.isFinite(rec.preyKg) ? rec.preyKg : this._preyIn(h.id, species).kg;
      food = kg * PREY_YIELD;
      foodCap = Math.floor(food / DIET[species].needKg);
    } else if (FOOD[species] && EATS[species]) {
      food = this._foodFor(h, species);
      foodCap = Math.floor(food / FOOD[species].need);
    }
    return { capacity: Math.max(1, Math.min(space, foodCap)), space, food, foodCap: Number.isFinite(foodCap) ? foodCap : null };
  }

  /**
   * Daily vegetation step (before the population step): herd demand → grazing pressure per plant →
   * growth/overgrazing of world.vegetation → vegetation:changed for the rect that moved. Pressure on a
   * plant in a habitat is P = Σ over the species eating it of (herd need ÷ that species' food), i.e. the
   * share of the plant's yield the herds take when each species spreads its demand over its plants by
   * yield. P ≤ 1 slows regrowth; P > 1 eats into the standing cover (overgrazing).
   */
  _vegetationStep() {
    const w = this.world, veg = this.veg, Pt = this._Pt;
    veg.clearPressure();
    const hids = [...this.pop.keys()].sort();
    for (const hid of hids) {
      const h = w.habitats?.get(hid), m = this.pop.get(hid);
      if (!h || !m) continue;
      Pt.fill(0);
      let any = false;
      for (const [s, r] of m) {
        if (r.n <= 0 || !FOOD[s] || !EATS[s] || DIET[s]) continue;
        const F = this._foodFor(h, s);
        const D = r.n * FOOD[s].need;
        const share = F > 0 ? D / F : 4; // nothing to eat: the maximum bite on whatever grows back
        for (const t of EATS[s]) Pt[t] += share;
        any = true;
      }
      if (any) veg.addPressure(h, Pt);
    }
    const rain = veg.rainfall(this._season(), this._eventStrength('drought'), this.dayPlan.weather?.rain ?? 0);
    const rect = veg.step(rain);
    this.vegToday = { rain: +rain.toFixed(3), changed: rect }; // timing lives in getState(), not the (deterministic) report
    if (rect) this._emit('vegetation:changed', rect);
    this._fireStep(rain);
  }

  /**
   * Daily fire step (Wave P2): natural ignition roll in the dry season, spread/burn-out on the
   * vegetation grid, then building loss — a burnt cell that carries a building emits 'fire:building'
   * once per fire (the buildings/park side owns the burnt state and rebuild). Deterministic: the
   * natural roll uses this.rng, spread uses vegetation's per-cell/day hash.
   */
  _fireStep(rain) {
    const veg = this.veg, w = this.world, season = this._season();
    const wind = w.weather?.wind || { x: 1, z: 0 };
    // natural strike: dry season, essentially rainless day, none recently
    // (`rain` is what the plants get, 0.4 on an ordinary dry day: the sky's own rain decides whether it is a dry day)
    if (season === 'dry' && (this.dayPlan.weather?.rain ?? 0) <= VEG.fire.naturalRain && this.clock.day - (this._lastNaturalFire ?? -999) >= VEG.fire.minInterval
      && this.rng.float() < VEG.fire.naturalP) {
      const spot = veg.pickFireSite(this.rng.float());
      if (spot) {
        this._lastNaturalFire = this.clock.day;
        const r = veg.ignite(spot.x, spot.z, spot.radius ?? 24, VEG.fire.stamina);
        if (r.cells) {
          this.firesIgnited = (this.firesIgnited ?? 0) + 1;
          this._addEvent(this.clock.day, { type: 'fire', level: 'error', text: `Wildfire ignited by lightning near ${Math.round(spot.x)}, ${Math.round(spot.z)} — about ${r.ha} ha alight!` });
        }
      }
    }
    const before = veg.fireVersion;
    veg.stepFire({ rain, windX: wind.x ?? 0, windZ: wind.z ?? 0, day: this.clock.day });
    if (veg.fireVersion !== before) this._emit('fire:changed', { version: veg.fireVersion, stats: veg.fireStats() });
    this._fireBuildings();
  }

  /** The park rebuilt a burnt building ('fire:rebuilt'): it works again, and it can burn again. */
  noteRebuilt(id) { this._fireSeenBuildings.delete(id); this._staleHabitats(); }

  /** Measure every habitat again at the next look (kept objects: only their day key goes). */
  _staleHabitats() { for (const h of this.habitatStats.values()) h.key = ''; }

  /** Burnt buildings: any burning 16 m vegetation cell that OVERLAPS a building's footprint emits
   * fire:building once. AABB-vs-cell test on the whole cell (not just its centre), so small hides in
   * a big cell are caught too. */
  _fireBuildings() {
    const veg = this.veg, w = this.world;
    if (!w.buildings?.size) return;
    const B = veg.burn, N = veg.nCells;
    const half = w.half ?? w.size / 2, cell = veg.cell;
    for (let i = 0; i < N; i++) {
      if (B[i] !== 1) continue;
      const iz = (i / veg.res) | 0, ix = i - iz * veg.res;
      const cx = (ix + 0.5) * cell - half, cz = (iz + 0.5) * cell - half;
      const cx0 = cx - cell / 2, cx1 = cx + cell / 2, cz0 = cz - cell / 2, cz1 = cz + cell / 2;
      for (const b of w.buildings.values()) {
        if (this._fireSeenBuildings.has(b.id) || b.state === 'burnt') continue;
        const hw = (b.w ?? 8) / 2, hd = (b.d ?? 8) / 2;
        if (cx1 >= b.x - hw && cx0 <= b.x + hw && cz1 >= b.z - hd && cz0 <= b.z + hd) {
          this._fireSeenBuildings.add(b.id);
          const rebuildCost = Math.round((this.building(b.type).cost ?? 5000) * CONST.rebuildShare);
          this._emit('fire:building', { id: b.id, type: b.type, x: b.x, z: b.z, day: this.clock.day, rebuildCost });
          this.mission.noteBuildingLost(); // Wave P3: counts against a survive-fire mission's limit
          this._addEvent(this.clock.day, { type: 'fire', level: 'error', text: `The ${b.type} at ${Math.round(b.x)}, ${Math.round(b.z)} caught fire and burned down! Rebuilding it costs $${rebuildCost.toLocaleString('en-US')}.` });
          this._staleHabitats(); // a burnt pump waters nothing from today on
        }
      }
    }
  }

  /**
   * Habitat quality for a species in [0,1]: weighted match of preferences (grass, trees/shade, water, roughness,
   * cover) + space (area vs carrying capacity) + predator pressure (prey) / prey availability (predators).
   * habitat: habitat object or id. opts.n overrides the animal count used for the space term.
   */
  scoreHabitat(habitat, species, opts = {}) {
    const w = this.world;
    const h = typeof habitat === 'object' && habitat ? habitat : w.habitats?.get(habitat);
    if (!h) return 0;
    const sp = this.species(species);
    const st = this.habitatStat(h);
    const W = HABITAT_WEIGHTS, p = sp.prefs;
    const waterScore = st.water >= p.water ? 1 : clamp01(st.water / Math.max(0.05, p.water)) ** 1.5;
    const rec = this._rec(h.id, species, false);
    const n = Number.isFinite(opts.n) ? opts.n : rec ? rec.n : 0;
    const capacity = this._capacity(h, species, st).capacity;
    const spaceScore = n <= 0 ? 1 : clamp01(capacity / n) ** 0.7;
    const { predators, prey } = this._habitatCounts(h.id);
    let predScore;
    if (sp.diet === 'predator') predScore = clamp01(this._perceivedPrey(h.id, species, prey) / Math.max(1, predators * 8)); // 8 prey per predator
    else { const pressure = clamp01(predators * 3 / Math.max(1, prey)); predScore = 1 - pressure * (1 - sp.predatorTolerance); }
    const q = W.grass * match(p.grass, st.grass) + W.trees * match(p.trees, st.shade) + W.water * waterScore
      + W.roughness * match(p.roughness, st.roughness) + W.cover * match(p.cover, st.cover) + W.space * spaceScore + W.predator * predScore;
    // vital needs gate the whole score: no water for a water-dependent species, or no prey for a predator,
    // makes the habitat unliveable no matter how nice the grass is.
    const vital = Math.pow(0.3 + 0.7 * waterScore, p.water) * (sp.diet === 'predator' ? 0.4 + 0.6 * predScore : 1);
    return clamp01(q * vital);
  }

  /** Per-term breakdown of a habitat score (for UI tooltips and tests). */
  explainHabitat(habitat, species) {
    const h = typeof habitat === 'object' && habitat ? habitat : this.world.habitats?.get(habitat);
    if (!h) return null;
    const sp = this.species(species), st = this.habitatStat(h), p = sp.prefs;
    const { predators, prey } = this._habitatCounts(h.id);
    const rec = this._rec(h.id, species, false);
    const n = rec ? rec.n : 0;
    const cap = this._capacity(h, species, st), capacity = cap.capacity;
    const water = st.water >= p.water ? 1 : clamp01(st.water / Math.max(0.05, p.water)) ** 1.5;
    const predator = sp.diet === 'predator' ? clamp01(this._perceivedPrey(h.id, species, prey) / Math.max(1, predators * 8)) : 1 - clamp01(predators * 3 / Math.max(1, prey)) * (1 - sp.predatorTolerance);
    return {
      grass: match(p.grass, st.grass), trees: match(p.trees, st.shade), water,
      roughness: match(p.roughness, st.roughness), cover: match(p.cover, st.cover), space: n <= 0 ? 1 : clamp01(capacity / n) ** 0.7,
      predator, vital: Math.pow(0.3 + 0.7 * water, p.water) * (sp.diet === 'predator' ? 0.4 + 0.6 * predator : 1),
      weights: HABITAT_WEIGHTS, capacity, spaceCapacity: cap.space, foodCapacity: cap.foodCap, food: cap.food, n, stats: st, total: this.scoreHabitat(h, species),
    };
  }

  // ------------------------------------------------------------------ time

  /**
   * Advance the simulation. simDt in game-hours. When hour/day are given (core-driven), the clock follows them;
   * otherwise it advances internally (headless runs).
   */
  tick(simDt, hour, day) {
    const c = this.clock;
    if (Number.isFinite(hour) && Number.isFinite(day)) { c.hour = hour; c.day = day; }
    else { c.hour += simDt; while (c.hour >= 24) { c.hour -= 24; c.day++; } }
    // day rollover(s) — bounded so a paused/jumped clock cannot run away
    let guard = 0;
    while (c.day > (this._lastDay ?? c.day) && guard++ < 5) { this._endDay(this._lastDay); this._lastDay++; this._planDay(); }
    this._lastDay = c.day;
    // hour boundary
    const h0 = Math.floor(c.prevHour), h1 = Math.floor(c.hour);
    if (h1 !== h0) this._hourBoundary(h1);
    // continuous visitor arrivals inside the gate window
    if (this.gateOpen && c.hour >= CONST.gateOpen && c.hour < CONST.gateClose) {
      const slot = Math.floor(c.hour);
      const n = this.dayPlan.arrivals * ARRIVAL_PROFILE[slot] * simDt;
      this._arrivalAcc = (this._arrivalAcc || 0) + n;
      const whole = Math.floor(this._arrivalAcc);
      if (whole > 0) {
        this._arrivalAcc -= whole;
        this.todayArrivals += whole;
        this.inPark += whole;
        this.departures[(slot + CONST.tourHours) % 24] += whole;
      }
    }
    c.prevHour = c.hour;
    if (this.inPark > this._peakInPark) this._peakInPark = this.inPark;
    const v = this.world.visitors;
    if (v) { v.count = this.todayArrivals; v.inPark = Math.round(this.inPark); }
  }

  /** Run n whole days headlessly at 10 ticks per game-hour (matches core's fixed sim rate). */
  runDays(n, ticksPerHour = 10) {
    const step = 1 / ticksPerHour;
    const total = n * 24 * ticksPerHour;
    for (let i = 0; i < total; i++) this.tick(step);
    return this.lastReport;
  }

  _hourBoundary(h) {
    this.checkGate();
    const leaving = this.departures[h];
    if (leaving > 0) { this.inPark = Math.max(0, this.inPark - leaving); this.departures[h] = 0; }
    if (h === 17) {
      // lodge check-in (Wave P4: per tier — demand splits over the tiers that have beds, each with
      // its own rate response (refRate/rate)^eps; occupied caps at that tier's beds)
      this.lodgingToday = this._lodgingNow();
      let nights = 0;
      for (const t of TIER_ORDER) nights += this.lodgingToday[t]?.occupied ?? 0;
      this.lodgeNights = nights;
      this.inPark += this.lodgeNights;
    }
    if (h === 9 && this._overnight > 0) { this.inPark = Math.max(0, this.inPark - this._overnight); this._overnight = 0; }
  }

  /** Visitors come in by an entrance gate that works. Looked at every hour and when a building comes or goes; the
   * player is told once each time the last gate is gone (an empty world, before anything is built, says nothing). */
  checkGate(tell = true) {
    const w = this.world;
    let open = !w.buildings;
    if (!open) for (const b of w.buildings.values()) if (inService(b) && this.building(b.type).entrance) { open = true; break; }
    if (open) this._gateTold = false;
    else if (tell && !this._gateTold && (w.buildings.size > 0 || this.count() > 0)) {
      this._gateTold = true;
      let ruin = false;
      for (const b of w.buildings.values()) if (b?.state === 'burnt' && this.building(b.type).entrance) ruin = true;
      this._notify('warn', ruin ? 'The entrance gate burned down: no visitors can come in until it is rebuilt' : 'The park has no entrance gate: no visitors can come in. Build one beside a road');
    }
    return (this.gateOpen = open);
  }

  // ------------------------------------------------------------------ daily plan

  /** The calendar: dry and wet seasons take turns, starting dry on day 1. `seasonShift` days were added by a
   * fire-season mission that held the rains back. */
  calendarSeason(day) { return Math.floor((day - 1 - this.seasonShift) / CONST.seasonLength) % 2 === 0 ? 'dry' : 'wet'; }
  /** Today's season: the calendar's, except that a fire-season mission stays dry to its end. */
  _season() { return this.mission.holdsDry() ? 'dry' : this.calendarSeason(this.clock.day); }
  /** Move the calendar so that `day` is the first day of a wet season. */
  startWetSeason(day) { this.seasonShift = day - 1 - CONST.seasonLength; }

  /** Today's weather, rolled once per day: the wet season rains on ~40 % of its days, the dry season on ~5 %.
   * environment only shows it (setWeather hook). The opening day keeps the sky the game starts with. */
  _weatherToday() {
    if (this.clock.day === this._firstDay && this.hooks.hasModule?.('environment')) {
      const w = this.world.weather || {};
      return { cloud: w.cloud ?? 0.2, rain: w.rain ?? 0 };
    }
    const season = this._season(), wet = season === 'wet';
    const rain = this.rng.bool(wet ? 0.4 : 0.05) ? this.rng.range(0.3, 1) : 0;
    const cloud = clamp01(rain > 0 ? 0.6 + rain * 0.4 : this.rng.range(0, wet ? 0.6 : 0.35));
    try { this.hooks.setWeather?.({ season, rain, cloud }); } catch (e) { this._log('setWeather hook failed: ' + e.message); }
    const before = this.dayPlan.season; // yesterday's plan is still in place here
    if (this.clock.day > this._firstDay && before && before !== season) {
      this._notify('info', wet ? 'The wet season has begun: plants grow faster, fewer visitors come, and locusts may follow the rain'
        : 'The dry season has begun: visitors return, water runs short, and lightning can start fires');
    }
    return { cloud, rain };
  }

  _planDay() {
    const eco = this.world.economy || { ticketPrice: CONST.refPrice };
    const price = Math.max(1, eco.ticketPrice || CONST.refPrice);
    const priceFactor = clamp(Math.pow(CONST.refPrice / price, CONST.priceElasticity), 0.05, 2.0);
    const season = this._season();
    const seasonFactor = season === 'dry' ? 1.0 : CONST.wetSeasonVisitors;
    const wx = this._weatherToday();
    const weatherFactor = clamp(1 - CONST.rainDeters * wx.rain - CONST.cloudDeters * wx.cloud, 0.3, 1);
    const repFactor = 0.25 + 1.5 * this.reputation;
    this.attraction = this._attraction();
    const attractionFactor = 0.4 + 0.8 * this.attraction;
    const noise = clamp(this.rng.gaussian(1, 0.08), 0.7, 1.3);
    const arrivals = CONST.baseArrivals * repFactor * priceFactor * seasonFactor * weatherFactor * attractionFactor * this.arrivalsMult * noise;
    this.dayPlan = { arrivals: this.bankrupt ? 0 : Math.max(0, arrivals), price, priceFactor, season, seasonFactor, weather: wx, weatherFactor, repFactor, attractionFactor, noise };
    this.todayArrivals = 0;
    this._arrivalAcc = 0;
    this._overnight = this.lodgeNights;
    this.lodgeNights = 0;
    this.eventsToday = [];
    this.spendToday = {};
    this._stressed = [];
  }

  /** Attraction index of the park: rarity-weighted species presence (0..1). */
  _attraction() {
    const pop = this.population();
    let a = 0;
    for (const s in pop) { const sp = this.species(s); a += sp.rarity * Math.min(1, pop[s] / Math.max(1, sp.herd * 0.5)); }
    return clamp01(a / 6);
  }

  // ------------------------------------------------------------------ end of day

  _endDay(day) {
    const w = this.world;
    // 0a. take the animals module's counts as truth if it is running
    this.reconcileFromWorld();
    // 0b. Wave P3: a survive-fire mission's scheduled ignition for today — before the vegetation/
    // fire step so the fire starts spreading this evening and the ignition lands in today's report.
    // No mission active → no-op, no rng draw (free play stays bit-identical).
    this.mission.ignitions(day);
    // 1. visitors of the day → satisfaction → reputation
    const vis = this._visitorsEndDay();
    // 2a. vegetation: herd grazing pressure → growth / overgrazing (food web, docs/specs/p1-food-web.md)
    try { this._vegetationStep(); } catch (e) { this._log('vegetation step failed: ' + e.message); }
    // 2a′. Wave P5 locusts: seeded outbreak roll + one day of swarm life (eats grass/shrub cover,
    // bounded budgets; the forked 'locust:' stream keeps the main stream untouched)
    try {
      this.locusts.maybeOutbreak(day, this._season());
      this.locusts.step(w.weather?.wind || { x: 1, z: 0 }, this._season());
    } catch (e) { this._log('locust step failed: ' + e.message); }
    // 2b. habitats → happiness → births/deaths/migration
    const popInfo = this._populationStep(day);
    // 3. staff morale, upkeep efficiency, village prosperity
    this._staffStep(vis);
    // 4. random events
    this._eventsStep(day, vis);
    // 5. economy
    const eco = this._economyStep(day, vis);
    // 6. report
    const report = {
      day, cash: Math.round(eco.cash), income: Math.round(eco.income), expenses: Math.round(eco.expenses), net: Math.round(eco.income - eco.expenses),
      incomeBreakdown: eco.incomeBreakdown, expenseBreakdown: eco.expenseBreakdown,
      visitors: vis.arrivals, inParkPeak: vis.peak, lodgeNights: vis.lodgeNights, satisfaction: +vis.satisfaction.toFixed(3), satisfactionBreakdown: vis.breakdown,
      reputation: +this.reputation.toFixed(3), attraction: +this.attraction.toFixed(3),
      population: this.population(), happiness: this.happinessBySpecies(), habitats: popInfo.habitats,
      born: popInfo.born, died: popInfo.died, left: popInfo.left, predation: popInfo.predation,
      staff: Object.fromEntries(STAFF_ORDER.map((r) => [r, this.staff[r].n])), staffCoverage: this.staffCoverage,
      morale: +this.morale.toFixed(3), prosperity: +this.prosperity.toFixed(3), efficiency: +this.efficiency.toFixed(3), condition: +this.condition.toFixed(3),
      spend: Object.fromEntries(Object.entries(this.spendToday).map(([k, v]) => [k, Math.round(v)])),
      season: this.dayPlan.season, weather: this.dayPlan.weather, loans: Math.round(w.economy?.loans || 0), bankrupt: this.bankrupt,
      vegetation: { ...this.vegToday },
      biodiversity: this.getBiodiversity(),
      lodging: this.lodgingToday || this._lodgingNow(),
      rainfall: { rain: +this.veg.lastRain.toFixed(3), stressed: [...new Set(this._stressed)] },
      locusts: this.locusts.stats(),
      fire: this._fireToday(),
      villageTrust: +this.trust.toFixed(3),
      poachRisk: +this.todayPoachP.toFixed(4),
      events: this.eventsToday.slice(), activeEvents: this.activeEvents.map((e) => ({ type: e.type, daysLeft: e.until - day, species: e.species })),
    };
    this.lastReport = report;
    this.reports.push(report);
    if (this.reports.length > 120) this.reports.shift();
    // 7a. Wave P4 advisors — pure pass over the fresh report; state (hysteresis + cooldown) is
    // carried between days, never drawn from the sim's rng stream
    const advice = advise(report, this.adviceState);
    this.adviceState = advice.state;
    this.lastAdvice = advice.messages;
    // 7. Wave P3 mission evaluator — once per day end, after the report is built (docs/specs/
    // p3-biodiversity-missions.md §3). Reads the fresh report; free play (no mission) is a no-op.
    this.mission.step(day, report);
    if (w.visitors) {
      w.visitors.satisfaction = vis.satisfaction;
      w.visitors.log.push({ day, arrivals: vis.arrivals, satisfaction: +vis.satisfaction.toFixed(3), sightings: vis.sightings });
      if (w.visitors.log.length > 60) w.visitors.log.shift();
    }
    this._emit('economy:updated', { cash: report.cash, income: report.income, expenses: report.expenses, day });
    this._emit('sim:day', { day, report });
  }

  // ---- visitors

  _lodge() {
    let beds = 0, quality = 0, extra = 0, count = 0;
    const w = this.world;
    if (w.buildings) for (const b of w.buildings.values()) {
      if (!inService(b)) continue;
      const k = this.building(b.type);
      if (k.beds) { beds += k.beds; quality += k.quality ?? 0.6; count++; }
      if (k.lodgeQuality) extra += k.lodgeQuality;
    }
    quality = count ? clamp01(quality / count + extra) : 0;
    return { beds, quality, rate: this.building('lodge').rate || 120 };
  }

  /**
   * Per-tier lodging right now (Wave P4, docs/specs/p4-camp-advisors.md §1). Beds are summed from
   * the tier of every guest building; travellers' base shares (LODGING_TIERS.share) renormalise
   * over the tiers that have beds; want_t applies the rate response (refRate/rate)^eps and occupied
   * caps at that tier's beds. Unmet demand in a cheaper tier spills HALF of its overflow up one
   * tier (a sold-out camp sends guests to the cottage; the lodge's overflow is lost) — an
   * extension of the spec's formula recorded in docs/requests/p4.md: without it a park whose
   * budget beds are full strands the demand instead of upselling it. Called at the 17:00 check-in
   * (lodgingToday) and on demand by getLodging()/the report.
   */
  _lodgingNow() {
    const w = this.world;
    const bedsBy = { tent: 0, cottage: 0, lodge: 0 };
    if (w.buildings) {
      for (const b of w.buildings.values()) {
        if (!inService(b)) continue;
        const k = this.building(b.type);
        if (k.tier && bedsBy[k.tier] !== undefined) bedsBy[k.tier] += k.beds || 0;
      }
    }
    let shareSum = 0;
    for (const t of TIER_ORDER) if (bedsBy[t] > 0) shareSum += LODGING_TIERS[t].share;
    const out = {};
    const base = this.todayArrivals * CONST.lodgeShare * (0.5 + 0.5 * this.satisfaction);
    let spill = 0;
    const care = this._lodgeCare();
    for (const t of TIER_ORDER) { // tent → cottage → lodge (ascending price)
      const T = LODGING_TIERS[t];
      const beds = bedsBy[t];
      if (!(beds > 0)) {
        out[t] = { beds: 0, open: 0, occupied: 0, want: 0, rate: this.roomRates[t], occupancy: 0, revenue: 0 };
        spill *= 0.5; // no beds to sell here: only half the overflow carries past the gap
        continue;
      }
      const rate = this.roomRates[t] || T.refRate;
      const want = base * (T.share / shareSum) * T.quality * Math.pow(T.refRate / rate, T.eps) + spill;
      const open = Math.round(beds * care.open); // beds somebody makes up
      const occupied = Math.min(open, Math.round(want));
      spill = Math.max(0, want - occupied) * 0.5;
      out[t] = { beds, open, occupied, want: +want.toFixed(2), rate, occupancy: +(occupied / beds).toFixed(3), revenue: +(occupied * rate * (0.8 + 0.4 * T.quality) * care.spend).toFixed(2) };
    }
    return out;
  }

  /** What the lodge staff make of the beds (CARE): { open: share of beds that can be let, spend: guests' spending × }. */
  _lodgeCare() {
    const { beds } = this._lodge();
    if (!(beds > 0)) return { open: 1, spend: 1 };
    const cov = clamp01(this.staff.lodge.n / Math.max(1, Math.ceil(beds / STAFF.lodge.covers)));
    return { open: clamp01(cov / CARE.lodgeAt), spend: 1 + CARE.service * clamp01((cov - CARE.lodgeAt) / (1 - CARE.lodgeAt)) };
  }

  /** Wear of roads and buildings against the opening park's: −1 falling apart … 0 as opened … +1 in top shape. */
  _shape() {
    const at = CARE.maintenanceAt, c = this.condition;
    return c < CARE.wornAt ? c / CARE.wornAt - 1 : c > at ? (c - at) / (1 - at) : 0;
  }

  _buildingCounts() {
    const out = { hides: 0, shops: 0, vet: 0, rangerStations: 0, morale: 0, efficiency: 0, closeness: 0, toilets: 0, parking: 0, total: 0 };
    const w = this.world;
    if (w.buildings) for (const b of w.buildings.values()) {
      if (!inService(b)) continue;
      const k = this.building(b.type);
      out.total++;
      if (k.closeness) { out.hides++; out.closeness += k.closeness; }
      if (k.shop) out.shops += k.shop;
      if (k.vet) out.vet += k.vet;
      if (k.patrol) out.rangerStations += k.patrol;
      if (k.morale) out.morale += k.morale;
      if (k.efficiency) out.efficiency += k.efficiency;
      if (k.comfort) out.toilets += k.comfort;
      if (k.parking) out.parking += k.parking;
    }
    out.morale = Math.min(CONST.buildingBonusCap, out.morale);
    out.efficiency = Math.min(CONST.buildingBonusCap, out.efficiency);
    return out;
  }

  _roads() {
    const w = this.world;
    let km = 0, comfortSum = 0;
    const byKind = { dirt: 0, gravel: 0, paved: 0 };
    if (w.roads?.edges) for (const e of w.roads.edges.values()) {
      const L = edgeLength(e) / 1000;
      const kind = ROADS[e.kind] ? e.kind : 'dirt';
      km += L; byKind[kind] += L; comfortSum += L * ROADS[kind].comfort;
    }
    return { km, byKind, comfort: km > 0 ? comfortSum / km : 0 };
  }

  _visitorsEndDay() {
    const w = this.world;
    const arrivals = this.todayArrivals;
    const roads = this._roads();
    const bld = this._buildingCounts();
    const lodge = this._lodge();
    // expected sighting probability per species (statistical tour)
    const P = new Map();
    let realTotal = 0, real = null;
    try { real = this.hooks.takeSightings?.() || null; } catch { real = null; }
    if (real) for (const n of real.values()) realTotal += n;
    const hids = [...this.pop.keys()].sort();
    const bySpecies = {};
    for (const hid of hids) {
      const h = w.habitats?.get(hid);
      const cov = h ? this.habitatStat(h).roadCoverage : 0.5;
      for (const [s, r] of this.pop.get(hid)) { if (r.n <= 0) continue; bySpecies[s] = (bySpecies[s] || 0) + r.n * (0.25 + 0.75 * cov); }
    }
    for (const s in bySpecies) {
      const sp = this.species(s);
      let p = 1 - Math.exp(-bySpecies[s] * sp.visibility * (1 - 0.5 * sp.nocturnal) * CONST.sightingK);
      // an animal a truck stopped for can only help: averaged in, a handful of sightings among hundreds of visitors
      // pulled the expectation down, and trucks on the road cost the park 6 % of its income
      if (realTotal > 0 && real.has(s)) p = Math.max(p, 0.5 * p + 0.5 * clamp01(real.get(s) * CONST.groupSize / Math.max(CONST.groupSize, arrivals)));
      P.set(s, p);
    }
    this.expectedSightings = P;
    // seenSpecies bookkeeping
    let sightings = 0, variety = 0, rarity = 0;
    for (const [s, p] of P) {
      const seen = Math.round(p * arrivals);
      if (w.visitors?.seenSpecies) w.visitors.seenSpecies.set(s, (w.visitors.seenSpecies.get(s) || 0) + seen);
      sightings += seen; variety += p; rarity += p * this.species(s).rarity;
    }
    // road condition (maintenance efficiency) → comfort
    const condition = 0.6 + 0.4 * this.efficiency;
    const shape = this._shape();
    this.roadComfort = roads.km > 0 ? roads.comfort * condition * (1 + CARE.roadWear * Math.min(0, shape)) : 0.15;
    const guideCov = this.staffCoverage.guide ?? 0;
    const closeness = clamp01(bld.closeness + 0.5 * this._avgRoadCoverage() + 0.2 * guideCov);
    const lodgeScore = lodge.beds > 0 ? lerp(0.35, clamp01(0.4 + 0.6 * lodge.quality), this._lodgeCare().open) : 0.35;
    const price = this.dayPlan.price;
    const fairPrice = 12 + 40 * this.attraction;
    const fairness = clamp01(1 - (price - fairPrice) / fairPrice); // gouging above the fair price is punished linearly
    // the first car park is worth the 30 visitors every park used to get for free
    const capacity = roads.km * 25 + bld.hides * 10 + Math.max(20, bld.parking * CONST.parkingRelief - 10);
    const crowd = clamp01(this._peakInPark / capacity);
    const breakdown = {
      variety: clamp01(variety / 7), rarity: clamp01(rarity / 2.5), closeness, roadComfort: clamp01(this.roadComfort), lodge: lodgeScore, fairness, crowding: 1 - crowd,
    };
    let S = 0.25 * breakdown.variety + 0.15 * breakdown.rarity + 0.15 * breakdown.closeness + 0.10 * breakdown.roadComfort + 0.10 * breakdown.lodge + 0.15 * breakdown.fairness + 0.10 * breakdown.crowding;
    S += shape * (shape < 0 ? CARE.annoys : CARE.pleases);
    S += CONST.toiletComfort * Math.min(2, bld.toilets);
    S += this._eventStrength('badpress') * -0.1;
    S = clamp01(S + this.rng.gaussian(0, 0.02));
    if (arrivals > 0) this.satisfaction = S; // no visitors → no new opinion
    // reputation: EMA of satisfaction, weighted by how many people had an opinion
    const weight = clamp01(arrivals / 20);
    this.reputation = clamp01(this.reputation + CONST.reputationRate * weight * (S - this.reputation));
    const out = { arrivals, peak: Math.round(this._peakInPark || 0), lodgeNights: this.lodgeNights, satisfaction: this.satisfaction, breakdown, sightings, roads, buildings: bld, lodge, P };
    this._peakInPark = 0;
    return out;
  }

  _avgRoadCoverage() {
    const w = this.world;
    if (!w.habitats || w.habitats.size === 0) return 0.5;
    let s = 0, n = 0;
    for (const h of w.habitats.values()) { s += this.habitatStat(h).roadCoverage; n++; }
    return n ? s / n : 0;
  }

  // ---- population

  _populationStep(day) {
    const w = this.world;
    const wet = this._season() === 'wet';
    const keeperCov = this.staffCoverage.keeper ?? 0.5;
    const bld = this._buildingCounts();
    const habitats = {};
    let born = 0, died = 0, left = 0, predation = 0;
    const hids = [...this.pop.keys()].sort();
    for (const hid of hids) {
      const m = this.pop.get(hid);
      const h = w.habitats?.get(hid);
      const st = h ? this.habitatStat(h) : null;
      const { predators, prey: prey0 } = this._habitatCounts(hid);
      // hunger: each diet-table predator's perceived prey (count + biomass) follows the live prey after a lag
      // (EMA, CONST.hungerRate) — a prey crash reaches the predators' capacity and happiness days later
      const inDiet = new Set();
      for (const [s, r] of m) {
        const d = DIET[s];
        if (!d || r.n <= 0) continue;
        for (const q of d.prey) inDiet.add(q);
        const live = this._preyIn(hid, s);
        r.preyN = Number.isFinite(r.preyN) ? lerp(r.preyN, live.n, CONST.hungerRate) : live.n;
        r.preyKg = Number.isFinite(r.preyKg) ? lerp(r.preyKg, live.kg, CONST.hungerRate) : live.kg;
      }
      // predators outside the DIET table (unknown species) keep the old rule: every non-predator is prey
      let untabled = false;
      for (const [s, r] of m) if (r.n > 0 && this.species(s).diet === 'predator' && !DIET[s]) untabled = true;
      let prey = 0;
      for (const [s, r] of m) if (r.n > 0 && this.species(s).diet !== 'predator' && (untabled || inDiet.has(s))) prey += r.n;
      if (!predators) prey = prey0;
      // predation: type-III saturating response (predator–prey stability, 2026-10-02). Per-predator
      // kill rate = predationRate × r²/(1+r²) with r = prey / (predators × preyPerPredatorHalf): half
      // speed at prey = P×10 prey/predator, collapsing as r² below — a scarce prey herd becomes hard to
      // find, so a habitat's predators cannot hunt their base to zero. The old flat rate killed at full
      // speed until the last prey (verifier-measured on the demo kopje: 3 lions ate 14 impala to 0 by
      // day 270 then starved; every predator habitat was unstable by construction). Hunger still bites
      // through the unchanged lagged-biomass path: remove the prey and the lions starve on schedule.
      const ratio = prey / (predators * CONST.preyPerPredatorHalf);
      const killRate = CONST.predationRate * (ratio * ratio) / (1 + ratio * ratio);
      const kills = predators > 0 && prey > 0 ? poisson(this.rng, Math.min(prey, predators * killRate)) : 0;
      let seen = this.hunted.get(hid) || 0; // kills the player already saw: they pay for today's, the rest for later days'
      let killsLeft = kills;
      const info = { id: hid, name: h?.name || String(hid), species: {} };
      const order = SPECIES_ORDER.filter((k) => m.has(k)).concat([...m.keys()].filter((k) => !SPECIES[k]).sort());
      for (const s of order) {
        const r = m.get(s);
        const sp = this.species(s);
        if (r.n <= 0) { r.happiness = 0.6; r.unhappyDays = 0; continue; }
        // quality + happiness
        const Q = h ? this.scoreHabitat(h, s) : 0.4;
        r.quality = Q;
        const cap = h ? this._capacity(h, s, st) : null;
        r.capacity = cap ? cap.capacity : 1;
        const disease = this._diseaseFor(s);
        // Wave P5 drought stress: rainfallFit(species tier, vegetation rain) below 0.6 lowers the
        // happiness target and raises mortality, mitigated by the habitat's water access (pump/river)
        const stress = this._rainStress(s, st);
        if (stress.h > 0) this._stressed.push(s);
        // happiness = habitat quality, modulated by keeper care (a well-kept animal in a bad habitat is still unhappy)
        const care = clamp01(keeperCov) * (0.6 + 0.4 * this.morale);
        let hTarget = Q * (0.7 + 0.3 * care) - 0.10 * disease - stress.h + this._lickBonus(hid, s);
        if (r.n > r.capacity) hTarget -= 0.2 * (r.n / r.capacity - 1);
        hTarget = clamp01(hTarget);
        // blend with the animals module's own happiness if it reports one
        const observed = this._observedHappiness(hid, s);
        if (observed !== null) hTarget = 0.5 * hTarget + 0.5 * observed;
        r.happiness = clamp01(lerp(r.happiness, hTarget, 0.35));
        // births: drive ramps from happiness 0.45 to full at 0.75 (a herd needs a genuinely good
        // habitat to breed — SimSafari's "population growth needs happiness > threshold" — but a
        // merely-decent one still breeds slowly instead of never; measured 2026-09-08, the old
        // hard 0.5 gate × small breed constants gave the demo park 0 births in 30 days)
        let b = 0;
        if (r.n >= 2) {
          const drive = clamp01((r.happiness - 0.45) / 0.3);
          const room = clamp01(1 - r.n / r.capacity);
          b = poisson(this.rng, r.n * sp.breed * drive * room * (wet ? 1.3 : 1));
        }
        // deaths: age + unhappiness + disease + drought (water lovers) + Wave P5 rainfall stress
        let mort = 1 / sp.lifespan + CONST.unhappyMortality * clamp01((0.55 - r.happiness) / 0.55) ** 2;
        if (disease) mort += 0.03 * (1 - 0.5 * Math.min(1, bld.vet)) * (1 - 0.3 * keeperCov);
        if (st && st.drought > 0 && sp.prefs.water > 0.6) mort += 0.004 * st.drought;
        mort += stress.m;
        let d = Math.min(r.n, poisson(this.rng, r.n * mort));
        // starvation: a predator herd above what its (lagged) prey can feed loses the excess — the direct
        // hunger path; happiness alone can stall at the migration threshold when the animals module's own
        // happiness is blended in (measured on the live park: lions held at exactly 0.30 with no prey)
        if (DIET[s] && cap && cap.foodCap !== null && r.n > cap.foodCap) {
          const starved = Math.min(r.n - d, poisson(this.rng, (r.n - Math.max(0, cap.foodCap)) * CONST.starveRate));
          if (starved > 0) { d += starved; this._notify('warn', `${starved} ${s} starved in ${info.name}: not enough prey`); }
        }
        // predation share for prey
        if (killsLeft > 0 && sp.diet !== 'predator' && prey > 0 && (untabled || inDiet.has(s))) {
          const share = Math.min(killsLeft, Math.round(kills * r.n / prey));
          const paid = Math.min(share, seen);
          d = Math.min(r.n, d + share - paid); killsLeft -= share; seen -= paid; predation += share - paid;
        }
        // migration: 3 consecutive days under the threshold → a share leaves each day
        let l = 0;
        if (r.happiness < CONST.migrationThreshold) r.unhappyDays++; else r.unhappyDays = 0;
        if (r.unhappyDays >= CONST.migrationDays && r.n - d > 0) {
          l = Math.min(r.n - d, Math.max(1, Math.round((r.n - d) * CONST.migrationShare)));
          if (r.unhappyDays === CONST.migrationDays) this._notify('warn', `${s} are leaving ${info.name}: habitat unsuitable (happiness ${(r.happiness * 100).toFixed(0)} %)`);
        }
        const n0 = r.n;
        r.n = Math.max(0, r.n + b - d - l);
        r.born += b; r.died += d; r.left += l;
        born += b; died += d; left += l;
        if (b > 0) this._spawn(s, hid, b);
        if (d + l > 0) this._remove(s, hid, Math.min(n0, d + l));
        if (b > 0 && sp.rarity >= 0.8) this._notify('info', `A ${s} was born in ${info.name}`);
        info.species[s] = { n: r.n, happiness: +r.happiness.toFixed(3), quality: +Q.toFixed(3), capacity: r.capacity, spaceCapacity: cap?.space ?? null, foodCapacity: cap?.foodCap ?? null, food: cap?.food != null ? +cap.food.toFixed(2) : null,
          // Wave P4: daily food need (same n × per-animal need as habitatFood()) so the ecologist's overgrazing rule can read it
          need: (DIET[s] ? DIET[s].needKg : FOOD[s]?.need) != null ? +(r.n * (DIET[s] ? DIET[s].needKg : FOOD[s].need)).toFixed(2) : null,
          born: b, died: d, left: l, unhappyDays: r.unhappyDays };
      }
      if (seen) this.hunted.set(hid, seen); else this.hunted.delete(hid);
      habitats[hid] = info;
    }
    this.totals.born += born; this.totals.died += died; this.totals.left += left; this.totals.predation += predation;
    return { habitats, born, died, left, predation };
  }

  _observedHappiness(hid, species) {
    const w = this.world;
    if (!w.animals || w.animals.size === 0 || !w.grid || typeof w.cellAt !== 'function') return null;
    let s = 0, n = 0;
    for (const a of w.animals.values()) {
      if (!a || a.species !== species || !Number.isFinite(a.happiness)) continue;
      const ahid = a.habitat ?? a.habitatId ?? (w.grid.habitatId[w.cellAt(a.x, a.z).index] || 0);
      if (ahid !== hid) continue;
      s += a.happiness; n++;
    }
    return n ? clamp01(s / n) : null;
  }

  // ---- staff / village

  _staffNeeds(arrivals) {
    const w = this.world;
    let areaHa = 0;
    if (w.habitats) for (const h of w.habitats.values()) areaHa += this.habitatStat(h).area / 10000;
    const animals = this.count();
    const roads = this._roads();
    const bld = this._buildingCounts();
    const lodge = this._lodge();
    return {
      ranger: Math.max(1, Math.ceil(areaHa / STAFF.ranger.covers)),
      keeper: Math.max(animals > 0 ? 1 : 0, Math.ceil(animals / STAFF.keeper.covers)),
      guide: Math.max(1, Math.ceil(Math.max(arrivals, this.gateOpen ? this.dayPlan.arrivals : 0) / STAFF.guide.covers)),
      maintenance: Math.max(1, Math.ceil((bld.total + roads.km) / STAFF.maintenance.covers)),
      lodge: lodge.beds > 0 ? Math.max(1, Math.ceil(lodge.beds / STAFF.lodge.covers)) : 0,
    };
  }

  _staffStep(vis) {
    const needs = this._staffNeeds(vis.arrivals);
    const cov = {};
    let wageSum = 0, wageN = 0, covSum = 0, covN = 0;
    for (const r of STAFF_ORDER) {
      const have = this.staff[r].n, need = needs[r];
      cov[r] = need > 0 ? clamp01(have / need) : 1;
      if (need > 0) { covSum += cov[r]; covN++; }
      if (have > 0) { wageSum += (this.staff[r].wage / STAFF[r].wage) * have; wageN += have; }
    }
    this.staffCoverage = cov;
    this.staffNeeds = needs;
    this.condition = lerp(this.condition, cov.maintenance, CARE.rate);
    const wageFactor = wageN ? clamp(wageSum / wageN, 0, 1.4) : 1;
    const coverage = covN ? covSum / covN : 1;
    const bld = this._buildingCounts();
    // morale: wages vs reference, park success (reputation), workload; staff village helps
    const target = clamp01(0.45 * clamp01(wageFactor - 0.3) / 0.7 * 0.7 + 0.30 * this.reputation + 0.25 * coverage + bld.morale);
    this.morale = clamp01(lerp(this.morale, target, CONST.moraleRate));
    this.efficiency = clamp01(0.5 + 0.5 * this.morale + bld.efficiency);
    // village prosperity: park visitors + morale + employment
    const totalStaff = STAFF_ORDER.reduce((a, r) => a + this.staff[r].n, 0);
    const totalNeed = STAFF_ORDER.reduce((a, r) => a + needs[r], 0);
    const pTarget = clamp01(0.5 * clamp01(vis.arrivals / 200) + 0.3 * this.morale + 0.2 * clamp01(totalStaff / Math.max(1, totalNeed)));
    this.prosperity = clamp01(lerp(this.prosperity, pTarget, CONST.prosperityRate));
    // Wave P4: village trust drifts slowly (2%/day) toward prosperity + employment — a layoff's
    // immediate hit is therefore remembered for ~5 weeks after everyone is re-hired
    const employment = clamp01(totalStaff / Math.max(1, totalNeed));
    this.trust = clamp01(this.trust + TRUST.drift * (clamp01(0.5 * this.prosperity + 0.5 * employment) - this.trust));
  }

  // ---- events

  _eventStrength(type) {
    let s = 0;
    for (const e of this.activeEvents) if (e.type === type) s = Math.max(s, e.strength ?? 1);
    return s;
  }
  _diseaseFor(species) { for (const e of this.activeEvents) if (e.type === 'disease' && e.species === species) return 1; return 0; }

  _addEvent(day, ev) {
    ev.day = day;
    if (ev.duration) { ev.until = day + ev.duration; this.activeEvents.push(ev); }
    this.eventsToday.push({ type: ev.type, text: ev.text, day, level: ev.level || 'info', species: ev.species, duration: ev.duration || 0, cost: ev.cost || 0 });
    this._notify(ev.level || 'info', ev.text);
    this._emit('sim:event', { day, type: ev.type, text: ev.text, species: ev.species });
  }

  _eventsStep(day, vis) {
    const rng = this.rng;
    const season = this._season();
    // expire
    for (let i = this.activeEvents.length - 1; i >= 0; i--) {
      const e = this.activeEvents[i];
      if (day >= e.until) {
        this.activeEvents.splice(i, 1);
        if (e.type === 'viral') this.arrivalsMult = 1;
        if (e.type === 'drought') { this._notify('info', 'The rains have returned: the drought is over'); for (const h of this.habitatStats.values()) h.key = ''; }
        if (e.type === 'disease') this._notify('info', `The ${e.species} outbreak has run its course`);
      }
    }
    const rangerCov = this.staffCoverage.ranger ?? 0;
    const bld = this._buildingCounts();
    const pop = this.population();
    const speciesPresent = Object.keys(pop);
    // drought (dry season only, one at a time)
    if (season === 'dry' && !this._eventStrength('drought') && rng.bool(0.012)) {
      const d = rng.int(10, 25);
      this._addEvent(day, { type: 'drought', level: 'warn', duration: d, strength: rng.range(0.6, 1), text: `Drought: water holes are shrinking across the park (about ${d} days)` });
      for (const h of this.habitatStats.values()) h.key = '';
    }
    // poachers: more likely with low morale, poor ranger coverage, low village prosperity — and
    // (Wave P4) when the village does not trust the park after layoffs. Same single rng roll: the
    // trust term only reshapes the probability, it draws nothing extra.
    const poachP = clamp(0.004 + 0.03 * (1 - this.morale) + 0.02 * (1 - rangerCov) - 0.008 * this.prosperity - 0.004 * Math.min(2, bld.rangerStations)
      + TRUST.poachK * Math.max(0, 0.5 - this.trust), 0.001, 0.08);
    this.todayPoachP = poachP; // the report carries the day's expected rate (harness asserts on its sum)
    if (speciesPresent.length && rng.bool(poachP)) {
      const targets = speciesPresent.filter((s) => this.species(s).rarity >= 0.7);
      const s = targets.length ? rng.pick(targets) : rng.pick(speciesPresent);
      const n = Math.min(pop[s], rng.int(1, 3));
      if (n > 0) {
        this._killAnimals(s, n);
        this.totals.poached += n;
        this.reputation = clamp01(this.reputation - 0.05);
        this._addEvent(day, { type: 'poachers', level: 'error', species: s, text: `Poachers killed ${n} ${s}! Rangers ${rangerCov < 0.7 ? 'are stretched thin' : 'gave chase'}` });
      }
    }
    // disease: more likely when crowded, less with a vet clinic
    let crowding = 0;
    for (const m of this.pop.values()) for (const r of m.values()) if (r.n > 0) crowding = Math.max(crowding, r.n / Math.max(1, r.capacity));
    const diseaseP = clamp(0.005 * (1 + crowding) * (1 - 0.4 * Math.min(1, bld.vet)), 0.001, 0.05);
    if (speciesPresent.length && !this.activeEvents.some((e) => e.type === 'disease') && rng.bool(diseaseP)) {
      const s = rng.pick(speciesPresent);
      const d = rng.int(7, 14);
      this._addEvent(day, { type: 'disease', level: 'warn', species: s, duration: d, text: `Disease outbreak among the ${s} (vet costs up, ${d} days)` });
    }
    // viral review (good) / bad press
    if (vis.arrivals > 20 && vis.satisfaction > 0.7 && !this._eventStrength('viral') && rng.bool(0.02)) {
      this.reputation = clamp01(this.reputation + 0.12);
      this.arrivalsMult = 1.6;
      this._addEvent(day, { type: 'viral', level: 'info', duration: 5, text: 'A travel writer raved about the park: bookings surge for a week' });
    } else if (vis.arrivals > 20 && vis.satisfaction < 0.4 && !this._eventStrength('badpress') && rng.bool(0.03)) {
      this.reputation = clamp01(this.reputation - 0.10);
      this._addEvent(day, { type: 'badpress', level: 'warn', duration: 6, strength: 1, text: 'Bad press: a newspaper calls the park "a dusty disappointment"' });
    }
    // conservation grant
    if (this.reputation > 0.6 && rng.bool(0.005)) {
      const amt = 20000;
      if (this.world.economy) this.world.economy.cash += amt;
      this._addEvent(day, { type: 'grant', level: 'info', cost: -amt, text: `Conservation grant received: $${amt.toLocaleString()}` });
    }
    // vehicle breakdown
    if (vis.arrivals > 0 && rng.bool(0.01 * (1.5 - this.efficiency))) {
      this._addEvent(day, { type: 'breakdown', level: 'warn', cost: 1500, text: 'A safari vehicle broke down on the loop road: $1,500 repairs' });
    }
  }

  /** May a hunt in view end in a kill? Lions in the scene hunt far more often than the calibrated rate (0.02 a day against
   * 0.4), so a kill has to be paid for by the day's own hunting before the next one succeeds. */
  mayCatch(hid) { return !this.hunted.get(hid); }

  /** The animals module's lions caught one: it is off the books at once, as prey rather than as a runaway. */
  noteHunted(species, hid) {
    const r = this._rec(hid, species, false);
    if (!r || r.n <= 0) return;
    r.n--; r.died++; this.totals.predation++;
    this.hunted.set(hid, (this.hunted.get(hid) || 0) + 1);
  }

  _killAnimals(species, n) {
    const hids = [...this.pop.keys()].sort();
    let left = n;
    for (const hid of hids) {
      const r = this.pop.get(hid).get(species);
      if (!r || r.n <= 0 || left <= 0) continue;
      const k = Math.min(r.n, left);
      r.n -= k; r.died += k; left -= k;
      this._remove(species, hid, k);
    }
  }

  // ---- economy

  _economyStep(day, vis) {
    const w = this.world;
    const eco = w.economy || (w.economy = { cash: 0, income: 0, expenses: 0, ticketPrice: CONST.refPrice, loans: 0, history: [] });
    const lodge = vis.lodge, bld = vis.buildings, roads = vis.roads;
    const S = vis.satisfaction;
    // Wave P4: per-tier room revenue (occupied_t × rate_t × quality multiplier) replaces the old
    // single-rate `lodgeNights × lodge.rate` — see _lodgingNow(); lodgeNights is still Σ occupied.
    const lodging = this.lodgingToday || this._lodgingNow();
    let lodgeRevenue = 0;
    for (const t of TIER_ORDER) lodgeRevenue += lodging[t]?.revenue ?? 0;
    const income = {
      tickets: vis.arrivals * this.dayPlan.price,
      lodge: lodgeRevenue,
      shop: vis.arrivals * CONST.shopSpend * Math.min(1.5, 0.25 + bld.shops) * (0.5 + S),
    };
    const shape = this._shape(); // small repairs in time are cheaper than big ones late
    const upkeepMult = (1 + (1 - this.efficiency) * 0.6) * (1 - shape * (shape < 0 ? CARE.wastes : CARE.saves));
    let buildings = 0;
    if (w.buildings) for (const b of w.buildings.values()) if (b && b.state !== 'burnt') buildings += this.building(b.type).upkeep; // a ruin has nothing to keep up
    let roadsCost = 0;
    for (const k in roads.byKind) roadsCost += roads.byKind[k] * ROADS[k].upkeepPerKm;
    let staff = 0;
    for (const r of STAFF_ORDER) staff += this.staff[r].n * this.staff[r].wage;
    let feed = 0, vet = 0;
    const drought = this._eventStrength('drought');
    for (const m of this.pop.values()) for (const [s, r] of m) {
      if (r.n <= 0) continue;
      const sp = this.species(s);
      feed += r.n * sp.feed * (1 + 0.3 * drought) * (1.15 - 0.15 * this.prosperity);
      vet += r.n * sp.vet * (this._diseaseFor(s) ? 2.5 : 1);
    }
    let events = 0;
    for (const e of this.eventsToday) if (e.cost > 0) events += e.cost;
    const expenses = { staff, buildings: buildings * upkeepMult, roads: roadsCost * upkeepMult, feed, vet, interest: (eco.loans || 0) * CONST.loanInterestDaily, events };
    const inc = income.tickets + income.lodge + income.shop;
    const exp = Object.values(expenses).reduce((a, b) => a + b, 0);
    eco.cash += inc - exp;
    eco.income = inc; eco.expenses = exp;
    eco.history.push({ day, cash: Math.round(eco.cash), income: Math.round(inc), expenses: Math.round(exp), visitors: vis.arrivals, population: this.count(), satisfaction: +S.toFixed(3), reputation: +this.reputation.toFixed(3), morale: +this.morale.toFixed(3) });
    if (eco.history.length > CONST.historyCap) eco.history.shift();
    // bankruptcy
    if (this.bankrupt && eco.cash >= 0) { // debts covered (loan, sales): the bank lets the gate reopen
      this.bankrupt = false;
      this._notify('good', 'Debts settled: the park reopens to visitors tomorrow');
    }
    if (eco.cash < CONST.bankruptcyCash) this.negativeDays++; else this.negativeDays = 0;
    if (this.negativeDays >= CONST.bankruptcyDays && !this.bankrupt) {
      this.bankrupt = true;
      this._notify('error', 'The park is bankrupt: the bank has foreclosed');
      this._emit('sim:bankrupt', { day, cash: eco.cash });
    } else if (this.negativeDays === 1) {
      this._notify('warn', `Cash below $${CONST.bankruptcyCash.toLocaleString()}: ${CONST.bankruptcyDays} days to recover`);
    }
    return { cash: eco.cash, income: inc, expenses: exp, incomeBreakdown: income, expenseBreakdown: expenses };
  }

  // ------------------------------------------------------------------ public API (mirrored by index.js api)

  setTicketPrice(p) { if (this.world.economy) this.world.economy.ticketPrice = clamp(+p || 0, 0, 500); return this.world.economy?.ticketPrice; }
  takeLoan(amount) {
    const eco = this.world.economy; if (!eco) return 0;
    amount = Math.max(0, Math.round(+amount || 0));
    amount = Math.min(amount, Math.max(0, MAX_LOAN - (eco.loans || 0)));
    eco.cash += amount; eco.loans = (eco.loans || 0) + amount;
    if (amount > 0) this._notify('info', `Loan taken: $${amount.toLocaleString()} (now owing $${eco.loans.toLocaleString()})`);
    return amount;
  }
  repayLoan(amount) {
    const eco = this.world.economy; if (!eco) return 0;
    amount = Math.min(Math.max(0, Math.round(+amount || 0)), eco.loans || 0, Math.max(0, eco.cash));
    eco.cash -= amount; eco.loans -= amount;
    return amount;
  }

  /** Charge (positive) or refund (negative) `amount` against cash — the public way for other modules
   * (tools charging for a terraform stroke / road / building placement; docs/requests/tools.md #1) to
   * move money without writing world.economy.cash directly. The move is logged under `reason` (the
   * daily report's `spend` map + getSpendLog) and economy:updated is emitted. Returns the new cash
   * balance, or null when there is no economy. */
  spend(amount, reason = 'misc') {
    const eco = this.world.economy;
    if (!eco) return null;
    const amt = Math.round((+amount || 0) * 100) / 100;
    if (!Number.isFinite(amt) || amt === 0) return Math.round(eco.cash);
    eco.cash -= amt; // positive = charge, negative = refund
    const why = String(reason || 'misc').slice(0, 80);
    this.spendToday[why] = (this.spendToday[why] || 0) + amt;
    this.spendLog.push({ day: this.clock.day, amount: amt, reason: why });
    if (this.spendLog.length > 400) this.spendLog.shift();
    this._emit('economy:updated', { cash: Math.round(eco.cash), income: 0, expenses: 0, day: this.clock.day, spend: amt, reason: why });
    return Math.round(eco.cash);
  }

  /** The recent spend()/refund log, oldest last: {day, amount, reason} (docs/requests/tools.md #1). */
  getSpendLog(n = 50) { return this.spendLog.slice(-Math.max(1, n)); }

  /** Recompute today's arrival plan from the current live state (demo/debug). A park built after this
   * module's init() spawns its animals and sets its price after _init() already planned day 1 from an
   * empty park (attraction 0 → ~25 arrivals instead of ~250); call replan() once after building to
   * plan day 1 from the real population. Safe before the day's first tick; mid-day it zeroes today's
   * arrivals ledger. Returns the planned arrivals. */
  replan() { this._planDay(); if (!this.checkGate()) return 0; return Math.round(this.dayPlan.arrivals); }

  /** Debug/demo: force an event now through the same code paths the daily roll uses (fidelity harness,
   * ui debug). type: 'drought' | 'disease' | 'poachers'. opts: {species, n, strength, duration}.
   * Draws only from the injected rng — same seed, same outcome. Returns the event record, or null for
   * an unknown type or when no animals are present for the animal events. */
  injectEvent(type, opts = {}) {
    const day = this.clock.day;
    const rng = this.rng;
    const record = () => this.eventsToday[this.eventsToday.length - 1] || null;
    if (type === 'drought') {
      const d = opts.duration ?? rng.int(10, 25);
      this._addEvent(day, { type: 'drought', level: 'warn', duration: d, strength: opts.strength ?? rng.range(0.6, 1), text: `Drought: water holes are shrinking across the park (about ${d} days)` });
      for (const h of this.habitatStats.values()) h.key = '';
      return record();
    }
    if (type === 'disease') {
      const present = Object.keys(this.population());
      if (!present.length) return null;
      const s = opts.species && present.includes(opts.species) ? opts.species : rng.pick(present);
      const d = opts.duration ?? rng.int(7, 14);
      this._addEvent(day, { type: 'disease', level: 'warn', species: s, duration: d, text: `Disease outbreak among the ${s} (vet costs up, ${d} days)` });
      return record();
    }
    if (type === 'fire') {
      const spot = opts.x === undefined
        ? (this.veg.pickFireSite(this.rng.float()) || { x: (this.rng.float() - 0.5) * this.world.size * 0.8, z: (this.rng.float() - 0.5) * this.world.size * 0.8, radius: opts.radius })
        : { x: opts.x, z: opts.z, radius: opts.radius };
      // opts.stamina: cells this fire may claim before it self-contains (default unlimited — a scripted
      // fire runs until fuel or rain stops it; pass VEG.fire.stamina for a natural-sized fire)
      const r = this.veg.ignite(spot.x, spot.z, spot.radius ?? (opts.radius ?? 24), opts.stamina ?? Infinity);
      if (!r.cells) return null;
      this.firesIgnited = (this.firesIgnited ?? 0) + 1;
      this._addEvent(day, { type: 'fire', level: 'error', text: `Fire! About ${r.ha} ha are alight near ${Math.round(spot.x)}, ${Math.round(spot.z)}.` });
      return record();
    }
    if (type === 'locusts') {
      const s = this.locusts.inject({ x: opts.x, z: opts.z, radius: opts.radius, days: opts.days, budget: opts.budget, density: opts.density });
      return s ? this.eventsToday[this.eventsToday.length - 1] || null : null;
    }
    if (type === 'poachers') {
      const pop = this.population();
      const present = Object.keys(pop);
      if (!present.length) return null;
      const targets = present.filter((s) => this.species(s).rarity >= 0.7);
      const s = opts.species && present.includes(opts.species) ? opts.species : targets.length ? rng.pick(targets) : rng.pick(present);
      const n = Math.max(1, Math.min(pop[s], opts.n ?? rng.int(1, 3)));
      this._killAnimals(s, n);
      this.totals.poached += n;
      this.reputation = clamp01(this.reputation - 0.05);
      this._addEvent(day, { type: 'poachers', level: 'error', species: s, text: `Poachers killed ${n} ${s}!` });
      return record();
    }
    return null;
  }
  /**
   * Plant `type` (core/Plants.js id) in a disc of `radius` m at (x, z): cells get cover ≥ `cover` (capped at
   * the plant's maxCover) on prepared ground. Charges cost × planted hectares through spend(…, 'plant')
   * and emits vegetation:changed for the planted rect. Refused (nothing written) when the park cannot
   * afford it. Returns {ok, cost, cells, ha}.
   */
  plant(type, x, z, radius, cover = 0.25) {
    const t = PLANT_INDEX[type];
    if (t === undefined) return { ok: false, cost: 0, cells: 0, error: `unknown plant "${type}"` };
    const p = PLANTS[t];
    // price the disc before writing: count the cells the planting would touch
    const est = this.veg.plant(type, x, z, radius, 0, true);
    const cost = Math.round(p.cost * est.ha * 100) / 100;
    const eco = this.world.economy;
    if (!est.cells) return { ok: false, cost: 0, cells: 0, error: 'no plantable cells in the disc' };
    if (eco && eco.cash < cost) { this._notify('warn', `Cannot afford planting ${p.name} ($${Math.round(cost).toLocaleString()})`); return { ok: false, cost, cells: est.cells }; }
    const res = this.veg.plant(type, x, z, radius, cover);
    this.spend(cost, 'plant');
    this.totals.planted += res.ha; this.totals.plantCost += cost;
    this._food.clear();
    if (res.rect) this._emit('vegetation:changed', res.rect);
    return { ok: true, cost, cells: res.cells, ha: +res.ha.toFixed(4), undo: { prev: res.prev, cost, ha: res.ha } };
  }

  /** Price a planting without doing it: → { cells, ha, cost, affordable }. */
  plantQuote(type, x, z, radius) {
    const t = PLANT_INDEX[type];
    if (t === undefined) return { cells: 0, ha: 0, cost: 0, affordable: false };
    const est = this.veg.plant(type, x, z, radius, 0, true);
    const cost = Math.round(PLANTS[t].cost * est.ha * 100) / 100;
    const cash = this.world.economy?.cash;
    return { cells: est.cells, ha: +est.ha.toFixed(4), cost, affordable: est.cells > 0 && (cash == null || cash >= cost) };
  }

  /** Undo a plant() with the `undo` token it returned: restores cover, refunds the cost. */
  unplant(token) {
    if (!token?.prev) return false;
    const rect = this.veg.unplant(token.prev);
    this.spend(-token.cost, 'plant');
    this.totals.planted -= token.ha; this.totals.plantCost -= token.cost;
    this._food.clear();
    if (rect) this._emit('vegetation:changed', rect);
    return true;
  }

  /** { [plantId]: cover 0..1 } at world (x, z). */
  getVegetation(x, z) { return this.veg.at(x, z); }

  /** Firebreak (Wave P2): bulldoze a stroke to mineral soil through world.vegetation — cells in the
   * strip drop to stubble (they regrow, so breaks need re-cutting) and carry too little fuel to
   * ignite or carry fire. Charges CONST.firebreakCost per ha via spend(…, 'firebreak').
   * → {ok, cells, ha, cost}. */
  firebreak(x0, z0, x1, z1, width = 12) {
    const res = this.veg.clearLine(x0, z0, x1, z1, width);
    const cost = +(res.ha * CONST.firebreakCost).toFixed(2);
    if (res.cells) {
      this.spend(cost, 'firebreak');
      if (res.rect) this._emit('vegetation:changed', res.rect); // props/overlay rebuild the strip now
    }
    return { ok: res.cells > 0, ...res, cost };
  }

  /** Water drop (Wave P2): wet a disc for ~6-7 days so it cannot ignite or carry fire, and put out
   * whatever burns in it. Charges CONST.waterCost per ha via spend(…, 'water'). → {ok, cells, ha, out, cost}. */
  waterDrop(x, z, radius = 32) {
    const res = this.veg.wetRing(x, z, radius);
    const cost = +(res.ha * CONST.waterCost).toFixed(2);
    if (res.cells) this.spend(cost, 'water');
    if (res.out) this._emit('fire:changed', { version: this.veg.fireVersion, stats: this.veg.fireStats() }); // the flames go now, not at day end
    return { ok: res.cells > 0, ...res, cost };
  }

  /** The day's fire for the report: cells burning tonight and hectares still burnt. */
  _fireToday() { const f = this.veg.fireStats(); return { burning: f.burning, burntHa: f.burntHa }; }

  /** Live fire counters: { burning, burntHa, wetCells, fires, version }. */
  fireStats() { return this.veg.fireStats(); }

  // ------------------------------------------------------------------ Wave P3: biodiversity + missions

  /** Biodiversity of the park (docs/specs/p3-biodiversity-missions.md §1):
   * { richness, shannon, evenness, bigFive, plantRichness, index } — leopard is reported as null
   * (not in this park). Pure function of the ledger + vegetation; cached per (day, veg version). */
  getBiodiversity() {
    const key = this.clock.day + ':' + (this.world.vegetation?.version ?? 0);
    if (this._bioCache && this._bioCache.key === key) return this._bioCache.value;
    const b = computeBiodiversity(this.population(), this.veg.plantMeanCover());
    const value = {
      richness: b.richness, shannon: +b.shannon.toFixed(4), evenness: +b.evenness.toFixed(4),
      bigFive: b.bigFive, plantRichness: b.plantRichness, index: +b.index.toFixed(2),
    };
    this._bioCache = { key, value };
    return value;
  }

  /** Mission table rows (frozen): { id, name, brief, goal, deadlineDays, stars }. */
  listMissions() { return this.mission.list(); }

  /** Start a mission by id (resets mission state, not the park) → { ok, error? }. */
  startMission(id) {
    const wasWet = this._season() === 'wet', r = this.mission.start(id, this.clock.day);
    if (r.ok && wasWet && this._season() === 'dry') this._notify('info', 'The rains stay away until the fire season is over');
    return r;
  }

  /** Abandon the active mission (back to no mission; no completed event). */
  abandonMission() { this.mission.abandon(); }

  /** { id, status: 'none'|'active'|'won'|'failed', day, deadline, progress, stars, detail }. */
  getMissionState() { return this.mission.state(); }

  // ------------------------------------------------------------------ Wave P4: lodging tiers + trust + advisors

  /** Room rate for a lodging tier ('tent' | 'cottage' | 'lodge'), clamped 10..500. */
  setRoomRate(tier, rate) {
    if (!LODGING_TIERS[tier]) return null;
    this.roomRates[tier] = clamp(Math.round(+rate || 0), 10, 500);
    return this.roomRates[tier];
  }

  /** Per-tier lodging state (last 17:00 check-in, or on-demand if none yet):
   * { [tier]: { beds, occupied, want, rate, occupancy, revenue } } — `want` is uncapped demand
   * (the elasticity harness reads it; occupancy caps at the tier's beds). */
  getLodging() { return this.lodgingToday ? JSON.parse(JSON.stringify(this.lodgingToday)) : this._lodgingNow(); }

  /** Village trust 0..1 (also report.villageTrust). */
  getVillageTrust() { return this.trust; }

  /** Today's advisor messages [{advisor, level, key, text, since}] — pure data from advise(). */
  getAdvice() { return this.lastAdvice; }

  // ------------------------------------------------------------------ Wave P5: rainfall stress, locusts, licks

  /** Drought stress for one species in a habitat (docs/specs/p5-rainfall-locusts-licks.md §2-3):
   * fit = rainfallFit(species tier, vegetation rain); below 0.6 the happiness target drops by
   * (0.6 − fit) × s and mortality rises by mort × the same — both × (1 − 0.6 × waterAccess).
   * Pure arithmetic, no rng. */
  _rainStress(species, st) {
    const sp = this.species(species);
    if (!sp.rainfall) return { h: 0, m: 0, fit: 1 };
    const fit = rainfallFit(sp.rainfall, this.veg.lastRain);
    if (fit >= STRESS.fitFloor) return { h: 0, m: 0, fit };
    const mitigate = 1 - 0.6 * clamp01(st?.water ?? 0);
    const shortfall = (STRESS.fitFloor - fit) * mitigate;
    return { h: STRESS.s * shortfall, m: STRESS.mort * shortfall, fit };
  }

  /** Salt-lick happiness bonus for grazer/mixed species in a habitat: +bonus per lick, capped. */
  _lickBonus(hid, species) {
    const sp = this.species(species);
    if (sp.diet !== 'grazer' && sp.diet !== 'mixed') return 0;
    let n = 0;
    for (const l of this.world.saltLicks?.values() || []) {
      const c = this.world.cellAt(l.x, l.z);
      if (this.world.grid.habitatId[c.index] === hid) n++;
    }
    return Math.min(LICKS.bonusCap, n * LICKS.bonus);
  }

  /** Place a salt lick (must be inside a habitat). Charges LICKS.cost via spend(…, 'saltlick');
   * emits saltlick:changed. → { ok, id, cost, error? }. */
  placeSaltLick(x, z) {
    const w = this.world;
    if (!w.saltLicks) return { ok: false, id: null, cost: 0, error: 'world.saltLicks unavailable' };
    const c = w.cellAt(x, z);
    const hid = w.grid.habitatId[c.index];
    if (!hid) { this._notify('warn', 'Salt licks go inside a habitat'); return { ok: false, id: null, cost: 0, error: 'not inside a habitat' }; }
    const eco = w.economy;
    if (eco && eco.cash < LICKS.cost) { this._notify('warn', `Cannot afford a salt lick ($${LICKS.cost.toLocaleString()})`); return { ok: false, id: null, cost: LICKS.cost, error: 'unaffordable' }; }
    const id = w.nextId ? w.nextId('lick') : `lick_${w.saltLicks.size + 1}`;
    w.saltLicks.set(id, { id, x, z, radius: LICKS.radius, strength: 1 });
    this.spend(LICKS.cost, 'saltlick');
    this._emit('saltlick:changed', { id });
    this._notify('info', 'Salt lick placed — grazers will gather');
    return { ok: true, id, cost: LICKS.cost };
  }

  /** Remove a salt lick (no refund). → boolean. */
  removeSaltLick(id) {
    const w = this.world;
    if (!w.saltLicks?.delete(id)) return false;
    this._emit('saltlick:changed', { id, removed: true });
    return true;
  }

  /** Salt licks the sim owns (ui/tools read; the world Map is the render source). */
  listSaltLicks() { return [...(this.world.saltLicks?.values() || [])]; }

  /** Insecticide spray over a disc: every swarm centred inside loses 80% density. Charges
   * LOC.sprayCost × ha via spend(…, 'spray'). → { ok, swarms, ha, cost }. */
  sprayLocusts(x, z, radius = 48) {
    const r = this.locusts.spray(x, z, radius);
    const cost = +(r.ha * LOC.sprayCost).toFixed(2);
    if (r.swarms) this.spend(cost, 'spray');
    return { ok: r.swarms > 0, ...r, cost };
  }

  /**
   * Food report for a habitat: per species present (and every herbivore the habitat's plants attract)
   * { n, food, need, capacity, foodCapacity, spaceCapacity } — food/need in plant food units per day for
   * herbivores, kg/day of prey offtake (lagged biomass × PREY_YIELD) for predators.
   */
  getFoodReport(habitatId) {
    const h = this.world.habitats?.get(habitatId);
    if (!h) return null;
    const st = this.habitatStat(h);
    const m = this.pop.get(habitatId);
    const out = {};
    const names = new Set(m ? [...m.keys()] : []);
    for (const s in FOOD) if (this._foodFor(h, s) > 0) names.add(s);
    for (const s of [...names].sort()) {
      const r = m?.get(s);
      const n = r ? r.n : 0;
      const cap = this._capacity(h, s, st);
      const per = DIET[s] ? DIET[s].needKg : FOOD[s]?.need ?? null;
      out[s] = { n, food: cap.food != null ? +cap.food.toFixed(2) : null, need: per != null ? +(n * per).toFixed(2) : null, perAnimal: per,
        capacity: cap.capacity, foodCapacity: cap.foodCap, spaceCapacity: cap.space };
    }
    return out;
  }

  hire(role, n = 1) { if (!this.staff[role]) return 0; this.staff[role].n = Math.max(0, this.staff[role].n + Math.round(n)); return this.staff[role].n; }
  fire(role, n = 1) {
    if (!this.staff[role]) return 0;
    const before = this.staff[role].n;
    this.staff[role].n = Math.max(0, before - Math.round(n));
    // Wave P4: every layoff is remembered — trust drops immediately, and only the slow drift can bring
    // it back (re-hiring does NOT undo the hit). The hit counts the people actually let go (firing from
    // an empty role costs nothing) and the cap is per DAY across calls: the ui fires one person per
    // click, so a per-call cap never bound (12 clicks cost 0.36, two 10-person calls 0.6).
    const removed = before - this.staff[role].n;
    if (removed > 0) {
      const day = this.clock.day;
      if (this._layoffDay !== day) { this._layoffDay = day; this._layoffHitToday = 0; }
      const hit = Math.min(TRUST.layoffDayCap - this._layoffHitToday, TRUST.layoffHit * removed);
      if (hit > 0) { this.trust = clamp01(this.trust - hit); this._layoffHitToday += hit; }
    }
    return this.staff[role].n;
  }
  setWage(role, wage) { if (!this.staff[role]) return 0; this.staff[role].wage = clamp(+wage || 0, 0, 1000); return this.staff[role].wage; }
  /** Everything the management panel shows: per role count, wage, today's need, and the ticket and loan terms. */
  getManagement() {
    const eco = this.world.economy || {}, need = this._staffNeeds(this.todayArrivals || 0);
    const staff = {};
    for (const r of STAFF_ORDER) staff[r] = { label: STAFF[r].label, covers: STAFF[r].covers, per: STAFF[r].per, n: this.staff[r].n, wage: this.staff[r].wage, refWage: STAFF[r].wage, need: need[r] };
    return {
      staff, morale: this.morale, condition: this.condition, gateOpen: this.gateOpen, bankrupt: this.bankrupt,
      ticketPrice: eco.ticketPrice ?? CONST.refPrice, fairPrice: Math.round(12 + 40 * this.attraction),
      loans: eco.loans || 0, maxLoan: MAX_LOAN, interestPerDay: (eco.loans || 0) * CONST.loanInterestDaily, cash: eco.cash || 0,
    };
  }
  /** An animal left through a sale: take it off the books, or the day-end census reports it as run away. */
  recordSale(species, habitatId) {
    let r = this._rec(habitatId, species, false);
    if (!r || r.n <= 0) for (const m of this.pop.values()) { const q = m.get(species); if (q && q.n > 0) { r = q; break; } }
    if (r && r.n > 0) r.n--;
  }
  speed(n) { this.speedValue = n; try { this.hooks.setSpeed?.(n); } catch {} return n; }
  getReport() { return this.lastReport; }
  getVisitorSatisfaction() { return this.satisfaction; }
  getState() {
    const eco = this.world.economy || {};
    return {
      day: this.clock.day, hour: this.clock.hour, seed: this.seed,
      cash: eco.cash, loans: eco.loans || 0, ticketPrice: eco.ticketPrice, bankrupt: this.bankrupt,
      visitorsToday: this.todayArrivals, inPark: Math.round(this.inPark), plannedArrivals: this.gateOpen ? Math.round(this.dayPlan.arrivals) : 0,
      satisfaction: this.satisfaction, reputation: this.reputation, attraction: this.attraction,
      population: this.population(), happiness: this.happinessBySpecies(),
      staff: Object.fromEntries(STAFF_ORDER.map((r) => [r, { ...this.staff[r] }])), staffNeeds: this.staffNeeds || null, staffCoverage: this.staffCoverage,
      morale: this.morale, prosperity: this.prosperity, efficiency: this.efficiency,
      season: this._season(), activeEvents: this.activeEvents.map((e) => ({ type: e.type, until: e.until, species: e.species })),
      totals: { ...this.totals }, speed: this.speedValue,
      vegetation: { version: this.world.vegetation?.version ?? 0, rain: this.vegToday.rain, stepMs: +this.veg.lastStepMs.toFixed(3) },
    };
  }
  getHistory(days = 60) { return (this.world.economy?.history || []).slice(-days); }
  getReports(days = 30) { return this.reports.slice(-days); }
}

export { poisson, buildingKind, edgeLength };
