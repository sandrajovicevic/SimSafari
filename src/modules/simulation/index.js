// simulation — module wrapper around the headless Simulation (sim.js). Owns world.economy + world.visitors.
// Bridges to other modules through ctx.modules.get() with null checks; everything works when they are absent.
import * as THREE from 'three';
import { Simulation } from './sim.js';
import { STAFF_ORDER } from './tables.js';
import { presets, stage, updateStage, disposeStage } from './showcase.js';

let ctx = null;
let sim = null;
let group = null;
const sightings = new Map(); // species → count since the last daily report (fed by visitor:sighting)
const _catalogue = { list: null, version: -1 };

function catalogueLookup(type) {
  const b = ctx?.modules.get('buildings');
  if (!b?.catalogue) return null;
  try {
    const cat = b.catalogue();
    if (Array.isArray(cat)) return cat.find((e) => e && (e.type === type || e.id === type || e.key === type)) || null;
    if (cat && typeof cat === 'object') return cat[type] || null;
  } catch {}
  return null;
}

/** Random cell centre inside a habitat (for spawning). */
function habitatPoint(world, habitatId) {
  const h = world.habitats.get(habitatId);
  if (!h || !h.cells || !h.cells.length) return null;
  const idx = h.cells[Math.floor(ctx.rng.float() * h.cells.length)];
  const ix = idx % world.grid.res, iz = (idx - ix) / world.grid.res;
  return world.cellCenter(ix, iz);
}

function animalHabitat(world, a) {
  if (a.habitat !== undefined && a.habitat !== null) return a.habitat;
  if (a.habitatId !== undefined && a.habitatId !== null) return a.habitatId;
  return world.grid.habitatId[world.cellAt(a.x, a.z).index] || 0;
}

export function makeHooks(c) {
  return {
    speciesInfo: (s) => c.modules.get('animals')?.speciesInfo?.(s) ?? null,
    buildingInfo: (t) => catalogueLookup(t),
    spawn: (species, habitatId, n) => {
      const a = c.modules.get('animals');
      if (!a?.spawn) return;
      const p = habitatPoint(c.world, habitatId);
      if (!p) return;
      a.spawn(species, p.x, p.z, n, { habitat: habitatId, source: 'simulation' });
    },
    remove: (species, habitatId, n) => {
      const a = c.modules.get('animals');
      if (!a?.remove) return;
      let left = n;
      for (const an of c.world.animals.values()) {
        if (left <= 0) break;
        if (!an || an.species !== species) continue;
        if (animalHabitat(c.world, an) !== habitatId) continue;
        a.remove(an.id); left--;
      }
    },
    takeSightings: () => { if (!sightings.size) return null; const m = new Map(sightings); sightings.clear(); return m; },
    notify: (level, text) => c.events.emit('ui:notify', { level, text }),
    emit: (name, payload) => c.events.emit(name, payload),
    // speed(n) takes the top bar's multiplier: 1x is 0.05 game-hours per real second (it used to pass n on as it came,
    // which undid ui's own conversion and ran every speed 20 times too fast)
    setSpeed: (n) => c.app?.setSpeed?.(0.05 * n),
    // a showcase stages its own sky, and ?weather= pins it
    setWeather: (w) => { if (!c.isShowcase && !c.params?.weather) c.modules.get('environment')?.setWeather?.(w); },
    hasModule: (id) => c.modules.has(id),
    log: (t) => c.log.warn(t),
  };
}

const api = {
  /** Habitat quality for a species in [0,1]. habitat: id or habitat object. */
  scoreHabitat: (habitat, species, opts) => (sim ? sim.scoreHabitat(habitat, species, opts) : 0),
  explainHabitat: (habitat, species) => (sim ? sim.explainHabitat(habitat, species) : null),
  /** Measured per-habitat statistics (water/shade/cover/grass/roughness/area) the scorer uses; cached
   * per day, `force=true` recomputes (after terrain/zone edits or a forced event). */
  habitatStat: (habitat, force) => (sim ? sim.habitatStat(habitat, force) : null),
  getReport: () => sim?.getReport() ?? null,
  getReports: (days) => sim?.getReports(days) ?? [],
  getState: () => sim?.getState() ?? null,
  getHistory: (days) => sim?.getHistory(days) ?? [],
  getVisitorSatisfaction: () => sim?.getVisitorSatisfaction() ?? 0.5,
  setTicketPrice: (p) => sim?.setTicketPrice(p),
  takeLoan: (amount) => sim?.takeLoan(amount) ?? 0,
  repayLoan: (amount) => sim?.repayLoan(amount) ?? 0,
  /** Snapshot for the management panel: { staff:{role:{label,n,wage,refWage,need,…}}, ticketPrice, fairPrice, loans, maxLoan, interestPerDay, … }. */
  getManagement: () => sim?.getManagement() ?? null,
  /** Take one sold animal off the books (tools calls this when it removes an animal for money). */
  /** May the animals module's hunters kill in this habitat now? Otherwise the prey gets away. */
  mayCatch: (habitatId) => sim?.mayCatch(habitatId) ?? true,
  recordSale: (species, habitatId) => sim?.recordSale(species, habitatId),
  /** Charge (positive) or refund (negative) `amount` against cash — the public economy API other
   * modules use instead of writing world.economy.cash (docs/requests/tools.md #1). */
  spend: (amount, reason) => (sim ? sim.spend(amount, reason) : null),
  /** Recent spend()/refund log: {day, amount, reason}, oldest last. */
  getSpendLog: (n) => (sim ? sim.getSpendLog(n) : []),
  /** Recompute today's arrival plan from the live state (demo/debug — a park built after init()
   * spawns animals and sets its price after day 1 was already planned). */
  replan: () => (sim ? sim.replan() : 0),
  /** Force a seeded event now through the normal event paths: 'drought' | 'disease' | 'poachers'
   * (debug / fidelity harness). opts: {species, n, strength, duration}. */
  injectEvent: (type, opts) => (sim ? sim.injectEvent(type, opts) : null),
  /** Plant a core/Plants.js plant in a disc: charges cost × ha via spend(…, 'plant'), writes
   * world.vegetation, emits vegetation:changed. → {ok, cost, cells, ha} (docs/specs/p1-food-web.md §5). */
  plant: (type, x, z, radius, cover = 0.25) => sim?.plant(type, x, z, radius, cover) ?? { ok: false, cost: 0, cells: 0 },
  /** Price a planting without doing it → { cells, ha, cost, affordable }. */
  plantQuote: (type, x, z, radius) => sim?.plantQuote(type, x, z, radius) ?? { cells: 0, ha: 0, cost: 0, affordable: false },
  /** Undo a plant() using the `undo` token it returned (restores cover, refunds). → boolean. */
  unplant: (token) => sim?.unplant(token) ?? false,
  /** Firebreak (Wave P2): clear a stroke to mineral soil ($200/ha) so fire cannot cross. → {ok, cells, ha, cost}. */
  firebreak: (x0, z0, x1, z1, width = 12) => sim?.firebreak(x0, z0, x1, z1, width) ?? { ok: false, cells: 0, ha: 0, cost: 0 },
  /** Water drop (Wave P2): wet a disc ($120/ha) so it cannot ignite or carry fire for ~a week. → {ok, cells, ha, cost}. */
  waterDrop: (x, z, radius = 32) => sim?.waterDrop(x, z, radius) ?? { ok: false, cells: 0, ha: 0, cost: 0 },
  /** Live fire counters { burning, burntHa, wetCells, fires, version } (Wave P2). */
  fireStats: () => sim?.fireStats() ?? null,
  /** Biodiversity of the park (Wave P3): { richness, shannon, evenness, bigFive, plantRichness, index }
   *  — leopard is reported as null (not in this park). Pure read; no mission needed. */
  getBiodiversity: () => sim?.getBiodiversity() ?? null,
  /** Mission rows (Wave P3): { id, name, brief, goal, deadlineDays, stars }[]. */
  listMissions: () => sim?.listMissions() ?? [],
  /** Start a mission by id (resets mission state, not the park) → { ok, error? }. */
  startMission: (id) => sim?.startMission(id) ?? { ok: false, error: 'simulation not ready' },
  /** Abandon the active mission (back to no mission). */
  abandonMission: () => sim?.abandonMission(),
  /** { id, status 'none'|'active'|'won'|'failed', day, deadline, progress, stars, detail }. */
  getMissionState: () => sim?.getMissionState() ?? { id: null, status: 'none', day: 1, deadline: null, progress: 0, stars: 0, detail: null },
  /** Room rate for a lodging tier (Wave P4): 'tent' | 'cottage' | 'lodge', clamped 10..500. */
  setRoomRate: (tier, rate) => sim?.setRoomRate(tier, rate) ?? null,
  /** Per-tier lodging (Wave P4): { [tier]: { beds, occupied, want, rate, occupancy, revenue } }. */
  getLodging: () => sim?.getLodging() ?? null,
  /** Village trust 0..1 (Wave P4) — a lagged memory of layoffs (also report.villageTrust). */
  getVillageTrust: () => sim?.getVillageTrust() ?? 0.6,
  /** Wave P5: the locust manager (stats + eatenTotal counters; read-only use). */
  get locusts() { return sim?.locusts ?? null; },
  /** Today's advisor messages (Wave P4): [{advisor, level, key, text, since}] — pure data. */
  getAdvice: () => sim?.getAdvice() ?? [],

  /** Wave P5: place a salt lick inside a habitat (→ {ok, id, cost}); removeSaltLick(id) → bool. */
  placeSaltLick: (x, z) => sim?.placeSaltLick(x, z) ?? { ok: false, id: null, cost: 0 },
  removeSaltLick: (id) => sim?.removeSaltLick(id) ?? false,
  listSaltLicks: () => sim?.listSaltLicks() ?? [],
  /** Wave P5: insecticide over a disc (swarms inside lose 80% density; $180/ha via spend). */
  sprayLocusts: (x, z, radius = 48) => sim?.sprayLocusts(x, z, radius) ?? { ok: false, swarms: 0, ha: 0, cost: 0 },
  /** { [plantId]: cover 0..1 } of the 16 m vegetation cell at world (x, z). */
  getVegetation: (x, z) => sim?.getVegetation(x, z) ?? null,
  /** Per species in a habitat: { n, food, need, perAnimal, capacity, foodCapacity, spaceCapacity }. */
  getFoodReport: (habitatId) => sim?.getFoodReport(habitatId) ?? null,
  hire: (role, n = 1) => sim?.hire(role, n) ?? 0,
  fire: (role, n = 1) => sim?.fire(role, n) ?? 0,
  setWage: (role, wage) => sim?.setWage(role, wage) ?? 0,
  buyAnimals: (species, habitatId, n = 1) => sim?.buyAnimals(species, habitatId, n) ?? { ok: false, cost: 0 },
  setPopulation: (habitatId, species, n) => sim?.setPopulation(habitatId, species, n),
  speed: (n) => sim?.speed(n),
  reset: (seed) => sim?.reset(seed),
  /** Fast-forward n whole days headlessly (used by the showcase and debugging). */
  runDays: (n) => sim?.runDays(n) ?? null,
  species: (name) => sim?.species(name) ?? null,
  allSpecies: () => sim?.allSpecies() ?? [],
  staffRoles: () => STAFF_ORDER.slice(),
  /** Mark the current population/cash as the state reset() returns to. */
  markStart: () => sim?.markStart(),
  /** Raw Simulation instance (debugging / demos). */
  getSim: () => sim,
};

export default {
  id: 'simulation',
  version: 1,
  dependencies: [],
  optional: ['animals', 'zoning', 'buildings', 'traffic', 'roads'],
  api,

  async init(c) {
    ctx = c;
    group = new THREE.Group();
    group.name = 'simulation';
    ctx.scene.add(group);
    try {
      sim = new Simulation(ctx.world, ctx.rng.fork('sim'), makeHooks(ctx));
      sim.reconcileFromWorld();
      sim.markStart();
      const inval = () => { if (sim) sim.habitatStats.clear(); };
      // lions caught an animal in front of the player: part of the day's hunting, not on top of it
      ctx.events.on('animal:died', (p) => { if (p?.reason === 'killed') sim?.noteHunted(p.species, p.habitat); });
      ctx.events.on('visitor:sighting', (p) => { if (p?.species) sightings.set(p.species, (sightings.get(p.species) || 0) + 1); });
      // vegetation is seeded from the terrain biomes: reseed once the terrain exists (it may generate after
      // this init — terrain is not a declared dependency) and after a whole-world regeneration
      ctx.events.on('terrain:ready', () => sim?.seedVegetation());
      ctx.events.on('terrain:modified', (r) => {
        const W = ctx.world;
        if (sim && r && r.x0 <= -W.half && r.z0 <= -W.half && r.x1 >= W.half && r.z1 >= W.half) sim.seedVegetation();
      });
      ctx.events.on('habitat:changed', () => sim?.veg.invalidateHabitats());
      ctx.events.on('zone:changed', () => sim?.veg.invalidateHabitats());
      for (const ev of ['building:placed', 'building:removed']) ctx.events.on(ev, () => sim?.checkGate(false)); // told at the next hour: the park may still be going up
      for (const ev of ['habitat:changed', 'zone:changed', 'road:added', 'road:removed', 'road:changed', 'building:placed', 'building:removed', 'terrain:modified']) ctx.events.on(ev, inval);
      ctx.events.on('fire:rebuilt', ({ id }) => sim?.noteRebuilt(id));
      ctx.events.on('building:placed', () => sim?.invalidateCaches());
      ctx.log.info('simulation ready (headless)');
    } catch (err) {
      ctx.log.error('simulation init failed', err);
    }
  },

  save: () => ({ ...sim.saveState(), sightings, spawnRng: ctx.rng.getState() }),
  restore(data) {
    sim.restoreState(data);
    sightings.clear(); for (const [k, n] of data.sightings) sightings.set(k, n);
    ctx.rng.setState(data.spawnRng);
  },

  update(dt, t) { updateStage(ctx, dt, t); },

  tick(simDt) {
    if (!sim || !ctx) return;
    const T = ctx.world.time;
    sim.tick(simDt, T.hour, T.day);
  },

  dispose() {
    disposeStage(ctx);
    group?.removeFromParent();
    group = null; sim = null; sightings.clear(); ctx = null;
  },

  showcase: {
    presets,
    stage: (c, preset) => stage(c, preset, { group, hooks: makeHooks(c), setSim: (s) => { sim = s; } }),
  },
};
