// Shared constants + small pure helpers used by every tool. No THREE objects live here except
// scratch math — geometry helpers live in cursors.js.
import { ZONE } from '../../core/World.js';

export const COST = {
  // These are the prices on the toolbar cards (ui reads them through tools.prices()).
  terrainPerM3: 2,         // raise/lower: earth moved
  levelPerM2: 1,           // flatten/smooth: ground touched, once per stroke
  roadPerMetre: { dirt: 40, gravel: 110, paved: 260 },
  zonePerCell: 0.15,       // painting or erasing one 4 m cell ($94 a hectare)
  animalFallback: 1500,    // only without the simulation, which owns the species price list
  animalSaleFrac: 0.6,     // share of the price another park pays
  bulldozeRefundFrac: 0.5, // fraction of build cost refunded on bulldoze
};

export const DELETE_CONFIRM_WINDOW = 3; // seconds a second Delete press has to land

export function clamp(v, a, b) { return v < a ? a : v > b ? b : v; }

/** Distance from (x,z) to a flat [x,z,...] polyline. */
export function distToPolyline(p, x, z) {
  let best = Infinity;
  for (let i = 0; i < p.length - 2; i += 2) {
    const ax = p[i], az = p[i + 1], dx = p[i + 2] - ax, dz = p[i + 3] - az, l2 = dx * dx + dz * dz;
    const t = l2 > 1e-9 ? clamp(((x - ax) * dx + (z - az) * dz) / l2, 0, 1) : 0;
    best = Math.min(best, Math.hypot(ax + dx * t - x, az + dz * t - z));
  }
  return best;
}

/** The painted zones as they are now, for healZones() after an undo. */
export function keepZones(ctx) { return ctx.world.grid.zone.slice(); }

/**
 * Whatever stands on a cell takes its zone away, and removing it leaves the cell unzoned: undoing a pump or a road inside
 * a habitat left a hole, or cut it in two. Paint those cells as they were before the action. Cells that are still
 * blocked, or that something else has zoned, are left alone.
 */
export function healZones(ctx, before) {
  const zoning = ctx.modules.get('zoning'), zone = ctx.world.grid.zone;
  if (!zoning?.paintCells) return;
  const lost = {};
  for (let i = 0; i < zone.length; i++) if (zone[i] === ZONE.NONE && before[i] !== ZONE.NONE && before[i] !== ZONE.NO_BUILD) (lost[before[i]] ||= []).push(i);
  for (const z in lost) zoning.paintCells(lost[z], +z);
}

/** Price of one animal: the simulation's species table, which the missions are balanced on. */
export function animalPrice(ctx, species) {
  const p = ctx.modules.get('simulation')?.species?.(species)?.price;
  return Number.isFinite(p) ? p : COST.animalFallback;
}

/** False (with a toast) when the park cannot pay. Free play without a simulation is never refused. */
export function canAfford(ctx, cost, what) {
  if (!ctx.modules.get('simulation') || ctx.world.economy.cash >= cost) return true;
  ctx.events.emit('ui:notify', { level: 'warn', text: `Not enough money: ${what} costs $${Math.round(cost).toLocaleString('en-US')}` });
  return false;
}

/** Subtract cost from world.economy.cash, only when a `simulation` module is loaded (per spec).
 * There is no public "spend" API on world.economy (it's owner-written by `simulation`) — this is a
 * pragmatic direct write, flagged as a core-change-request (docs/requests/tools.md). */
export function spend(ctx, amount, reason = 'tools') {
  if (!amount) return true;
  const sim = ctx.modules.get('simulation');
  if (!sim) return false;
  // simulation.spend (since 2026-09-08) charges cash, logs it (getSpendLog) and emits economy:updated
  if (typeof sim.spend === 'function' && sim.spend(amount, reason) !== null) return true;
  const eco = ctx.world.economy;
  eco.cash -= amount;
  ctx.events.emit('economy:updated', { cash: eco.cash, income: eco.income, expenses: eco.expenses, day: ctx.world.time.day });
  return true;
}

/** Iterate integer sample-grid cells whose centre falls within radius r of (x,z), against
 * world.terrain (res/cell/half). Mirrors the private falloff-iteration terrain's edit API uses
 * internally, reimplemented here (against public World fields only) purely for undo bookkeeping —
 * it does not touch terrain state. */
export function forEachTerrainCell(world, x, z, r, fn) {
  const T = world.terrain, cell = T.cell, half = world.half, res = T.res;
  const ix0 = Math.max(0, Math.floor((x - r + half) / cell)), ix1 = Math.min(res - 1, Math.ceil((x + r + half) / cell));
  const iz0 = Math.max(0, Math.floor((z - r + half) / cell)), iz1 = Math.min(res - 1, Math.ceil((z + r + half) / cell));
  for (let iz = iz0; iz <= iz1; iz++) for (let ix = ix0; ix <= ix1; ix++) {
    const sx = ix * cell - half, sz = iz * cell - half;
    if (Math.hypot(sx - x, sz - z) > r) continue;
    fn(iz * res + ix, ix, iz);
  }
  return { ix0, ix1, iz0, iz1 };
}

/** Iterate zoning-grid cells (world.grid, 4 m) within radius r of (x,z). */
export function forEachGridCell(world, x, z, r, fn) {
  const g = world.grid, half = world.half;
  const ix0 = Math.max(0, Math.floor((x - r + half) / g.cell)), ix1 = Math.min(g.res - 1, Math.ceil((x + r + half) / g.cell));
  const iz0 = Math.max(0, Math.floor((z - r + half) / g.cell)), iz1 = Math.min(g.res - 1, Math.ceil((z + r + half) / g.cell));
  for (let iz = iz0; iz <= iz1; iz++) for (let ix = ix0; ix <= ix1; ix++) {
    const cx = (ix + 0.5) * g.cell - half, cz = (iz + 0.5) * g.cell - half;
    if (Math.hypot(cx - x, cz - z) > r) continue;
    fn(iz * g.res + ix, ix, iz);
  }
  return { ix0, ix1, iz0, iz1 };
}

/** Pick the nearest world entity to (x,z): building | animal | road | habitat.
 * Implemented as radius/nearest-lookup against public world state and module query APIs rather than
 * a true mesh raycast — buildings/animals expose no per-instance pick id (their InstancedMesh slot
 * bookkeeping is private), so this is the robust option the public contract actually supports.
 * Returns { kind, id, dist } | null. */
export function pickEntity(ctx, x, z, opts = {}) {
  const world = ctx.world;
  const kinds = opts.kinds || ['building', 'animal', 'road', 'habitat'];
  const candidates = [];

  if (kinds.includes('building')) {
    for (const rec of world.buildings.values()) {
      const rad = Math.max(2, Math.hypot(rec.w || 4, rec.d || 4) * 0.5);
      const d = Math.hypot(rec.x - x, rec.z - z);
      if (d <= rad + 1.2) candidates.push({ kind: 'building', id: rec.id, dist: d });
    }
  }
  if (kinds.includes('animal')) {
    for (const rec of world.animals.values()) {
      const rad = 2.4;
      const d = Math.hypot(rec.x - x, rec.z - z);
      if (d <= rad) candidates.push({ kind: 'animal', id: rec.id, dist: d });
    }
  }
  if (kinds.includes('road')) {
    const roads = ctx.modules.get('roads');
    if (roads?.nearestEdge) {
      const near = roads.nearestEdge(x, z, 6);
      if (near) candidates.push({ kind: 'road', id: near.edge.id, dist: near.dist });
    }
  }
  if (kinds.includes('habitat')) {
    const cell = world.cellAt(x, z);
    const hid = world.grid.habitatId[cell.index];
    if (hid) candidates.push({ kind: 'habitat', id: hid, dist: 999 }); // lowest priority
  }

  if (!candidates.length) return null;
  candidates.sort((a, b) => a.dist - b.dist);
  return candidates[0];
}

/** Approximate world-space anchor point for a selected entity (for the selection marker / camera). */
export function entityPosition(ctx, kind, id) {
  const world = ctx.world;
  if (kind === 'building') { const r = world.buildings.get(id); return r ? { x: r.x, y: r.y, z: r.z } : null; }
  if (kind === 'animal') { const r = world.animals.get(id); return r ? { x: r.x, y: r.y ?? world.getHeight(r.x, r.z), z: r.z } : null; }
  if (kind === 'road') {
    const roads = ctx.modules.get('roads');
    const edge = roads?.getEdge?.(id);
    if (!edge) return null;
    const mid = Math.floor(edge.points.length / 4) * 2;
    const x = edge.points[mid] ?? edge.points[0], z = edge.points[mid + 1] ?? edge.points[1];
    return { x, y: world.getHeight(x, z), z };
  }
  if (kind === 'habitat') {
    const h = world.habitats.get(id);
    if (!h || !h.cells || !h.cells.length) return null;
    let sx = 0, sz = 0;
    for (const idx of h.cells) { const ix = idx % world.grid.res, iz = (idx - ix) / world.grid.res; const c = world.cellCenter(ix, iz); sx += c.x; sz += c.z; }
    const x = sx / h.cells.length, z = sz / h.cells.length;
    return { x, y: world.getHeight(x, z), z };
  }
  return null;
}
