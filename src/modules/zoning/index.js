// zoning — habitat/visitor/service zone painting, habitat quality tracking, ground overlay decal and
// boundary fences. Owns world.grid.zone, world.grid.habitatId, world.habitats. See README.md for the
// full API and docs/specs/zoning.md for the brief.
import * as THREE from 'three';
import { ZONE } from '../../core/World.js';
import { Z } from './state.js';
import {
  paint, paintCells, erase, fill, getZone, cellsInRadius, isBuildable, nearestHabitat,
  recomputeNoBuild, rectFromWorld,
} from './grid.js';
import { rebuildHabitats, refreshSpeciesOnly, boundary, getHabitatQuality } from './habitats.js';
import { buildOverlay, setOverlay, updateOverlay, markOverlayDirty, markOverlayHeightsDirty, disposeOverlay } from './overlay.js';
import { buildFences, rebuildFences, disposeFences } from './fences.js';
import { presets, stage } from './showcase.js';

let ctx = null;
let pendingSpeciesRefresh = false;
let speciesRefreshFrames = 0;
// Frame-count throttle, not wall-clock (critic r6 #5): under slow/software rendering a single
// update() call can carry a much-larger-than-real dt (fast-settle advances the sim in big steps),
// so a 1.2s wall-clock accumulator tripped almost every frame. ~72 frames is ~1.2s at 60 fps, but the
// guarantee that matters here is "not every frame", not the exact wall-clock interval.
const SPECIES_REFRESH_INTERVAL = 72;

// Terrain edits arrive every frame of a brush stroke. A habitat's region only changes when a cell flips
// to/from NO_BUILD, so that case still rebuilds at once (topology must be right for whoever reads it
// next); a pure height change only moves fence posts and habitat stats, which are coalesced into one
// rebuild after TERRAIN_SETTLE_FRAMES frames without an edit (was: full rebuild on every edit, 8–12 ms).
const TERRAIN_SETTLE_FRAMES = 8;
let terrainDirty = false, terrainQuiet = 0;

function onTerrainModified(p) {
  const rect = (p && Number.isFinite(p.x0)) ? rectFromWorld(p.x0, p.z0, p.x1, p.z1, 1) : undefined;
  if (recomputeNoBuild(rect) || !rect) { rebuildHabitats(); rebuildFences(); terrainDirty = false; }
  else { terrainDirty = true; terrainQuiet = 0; }
  markOverlayDirty();
  markOverlayHeightsDirty();
}

/** Run a pending terrain-driven habitat/fence rebuild now (callers that read habitat stats right after an edit). */
function flushTerrain() {
  if (!terrainDirty) return false;
  terrainDirty = false; rebuildHabitats(); rebuildFences();
  return true;
}

function onRoadChanged() {
  recomputeNoBuild(); // roads rebuild wholesale and carry no bounds — sweep the whole grid
  rebuildHabitats();
  rebuildFences();
  markOverlayDirty();
}

function onBuildingChanged(p) {
  const b = ctx.world.buildings.get(p?.id);
  const rect = b ? rectFromWorld(b.x - (b.w || 10), b.z - (b.d || 10), b.x + (b.w || 10), b.z + (b.d || 10), 1) : undefined;
  recomputeNoBuild(rect);
  rebuildHabitats();
  rebuildFences();
  markOverlayDirty();
}

const api = {
  ZONE,
  // ---- painting ----
  paint, paintCells, erase, fill, getZone,
  /** Apply a pending terrain-edit habitat/fence rebuild now (otherwise it runs a few frames after the last edit). */
  flushTerrain,
  // ---- queries ----
  cellsInRadius, isBuildable, nearestHabitat,
  // ---- habitats ----
  getHabitat: (id) => Z.world.habitats.get(id) || null,
  habitatAt(x, z) {
    const { index } = Z.world.cellAt(x, z);
    const id = Z.world.grid.habitatId[index];
    return id ? Z.world.habitats.get(id) || null : null;
  },
  listHabitats: () => [...Z.world.habitats.values()],
  getHabitatQuality,
  boundary,
  renameHabitat(id, name) {
    const h = Z.world.habitats.get(id);
    if (!h) return false;
    h.name = String(name);
    ctx.events.emit('habitat:changed', { id });
    return true;
  },
  // ---- overlay ----
  setOverlay,
  getOverlay: () => Z.overlayOn,
};

export default {
  id: 'zoning',
  version: 1,
  dependencies: [],
  optional: ['terrain', 'roads', 'props', 'animals', 'simulation', 'environment'],
  api,

  async init(c) {
    ctx = c;
    Z.ctx = ctx;
    Z.world = ctx.world;
    Z.group = new THREE.Group();
    Z.group.name = 'zoning';
    ctx.scene.add(Z.group);
    try {
      recomputeNoBuild(); // whole grid: flag every existing road/water cell before anything paints over it
      buildOverlay(ctx);
      buildFences(ctx);
      rebuildHabitats();
      rebuildFences();
    } catch (err) {
      ctx.log.error('[zoning] init build failed', err);
    }
    ctx.events.on('terrain:modified', onTerrainModified);
    ctx.events.on('terrain:ready', () => { recomputeNoBuild(); rebuildHabitats(); rebuildFences(); markOverlayDirty(); markOverlayHeightsDirty(); });
    ctx.events.on('road:changed', onRoadChanged);
    ctx.events.on('building:placed', onBuildingChanged);
    ctx.events.on('building:removed', onBuildingChanged);
    // species-set changes are cheap to fold into the next habitat rebuild but frequent (herds spawning/
    // dying) — batch them instead of a full flood-fill rebuild per animal.
    ctx.events.on('animal:spawned', () => { pendingSpeciesRefresh = true; });
    ctx.events.on('animal:died', () => { pendingSpeciesRefresh = true; });
    ctx.events.on('animal:moved', () => { pendingSpeciesRefresh = true; });
  },

  beforeSave() { flushTerrain(); },
  save() { const g = ctx.world.grid; return { zone: g.zone, habitatId: g.habitatId, habitats: [...ctx.world.habitats.values()], nextHabitatId: Z.nextHabitatId }; },
  /** Habitats come back as saved, not re-measured, so their quality does not jump on loading. */
  restore(data) {
    const w = ctx.world, g = w.grid;
    g.zone.set(data.zone); g.habitatId.set(data.habitatId); g.version++;
    w.habitats.clear();
    for (const h of data.habitats) w.habitats.set(h.id, h);
    Z.nextHabitatId = data.nextHabitatId;
    terrainDirty = false;
    rebuildFences(); markOverlayDirty(); markOverlayHeightsDirty();
    for (const h of data.habitats) ctx.events.emit('habitat:changed', { id: h.id });
  },

  update(dt, t) {
    if (terrainDirty && ++terrainQuiet >= TERRAIN_SETTLE_FRAMES) flushTerrain();
    updateOverlay(dt);
    if (pendingSpeciesRefresh) {
      speciesRefreshFrames++;
      if (speciesRefreshFrames >= SPECIES_REFRESH_INTERVAL) {
        speciesRefreshFrames = 0; pendingSpeciesRefresh = false; refreshSpeciesOnly();
      }
    }
  },

  tick() {},

  dispose() {
    disposeOverlay();
    disposeFences();
    Z.group?.removeFromParent();
    Z.ctx = null; Z.world = null; Z.group = null;
    Z.nextHabitatId = 1; Z.overlayOn = false;
    ctx = null; pendingSpeciesRefresh = false; speciesRefreshFrames = 0;
  },

  showcase: { presets, stage },
};
