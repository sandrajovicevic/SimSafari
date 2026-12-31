// tools — the player's hands. Tool framework (activate/deactivate/current, undo/redo >=50 steps),
// owner of world.selection, drives terrain/roads/zoning/buildings/animals through their public APIs,
// renders cursors/ghosts/preview ribbons in the WebGL canvas. See README.md for the full API.
import { ZONE } from '../../core/World.js';
import * as THREE from 'three';
import { UndoStack } from './UndoStack.js';
import { RingCursor, RoadRibbon, SelectionMarker } from './cursors.js';
import { COST, DELETE_CONFIRM_WINDOW, animalPrice, canAfford, entityPosition, healZones, keepZones, spend } from './common.js';
import { NEXT_KIND, edgesOn, layAgain, pieceOf, piecesOf, setKind, takeAway } from './roadEdit.js';
import { SelectTool } from './SelectTool.js';
import { TerrainTool } from './TerrainTool.js';
import { RoadTool } from './RoadTool.js';
import { ZoneTool } from './ZoneTool.js';
import { BuildingTool, isRuin, putBack } from './BuildingTool.js';
import { AnimalTool } from './AnimalTool.js';
import { PlantTool } from './PlantTool.js';
import { WildlifeTool } from './WildlifeTool.js';
import { FireTool } from './FireTool.js';
import { MapOverlay, RoadUseOverlay } from './overlays.js';
import { presets, stage } from './showcase.js';

const TOOLS = {
  select: SelectTool, terrain: TerrainTool, road: RoadTool, zone: ZoneTool, building: BuildingTool, animal: AnimalTool, plant: PlantTool, fire: FireTool, wildlife: WildlifeTool,
};

let ctx = null;
const S = {
  group: null, undo: null, ring: null, ribbon: null, marker: null,
  current: 'select', toolObj: null, options: {},
  vegOverlay: null, roadOverlay: null, overlay: 'none', overlayAge: 0, plantQuote: null,
  road: { points: [], lastClickT: 0, lastClickPt: null },
  stroke: null, zoneStroke: null,
  pendingDelete: null, // { kind, id, expires }
  animalNow: new Map(),   // id of an animal that was removed -> id it came back with
};
/** An undone sale or release brings the animal back under a new id; older undo steps still name the old one. */
S.liveAnimal = (id) => { while (S.animalNow.has(id)) id = S.animalNow.get(id); return id; };
S.reviveAnimal = (id, species, x, z) => {
  const [now] = ctx.modules.get('animals')?.spawn(species, x, z, 1) || [];
  if (now) S.animalNow.set(S.liveAnimal(id), now);
  return now || null;
};
S.select = (kind, id) => setSelection(kind, id);
S.remove = (kind, id) => performDelete(kind, id);
S.leave = () => activate('select');

let offDown, offUp, offKey, offReq, offOverlay, offVeg, offClear;
let markerTarget = null;

/** Draw whatever the View menu asks for (the plant tool calls this when it lets go of the sheet). */
S.showOverlay = (planting = S.current === 'plant') => {
  S.overlayAge = 0;
  if (S.overlay === 'traffic') S.roadOverlay.show(ctx); else S.roadOverlay.hide();
  if (planting) S.vegOverlay.show(ctx.world, S.options.plant);
  else if (S.overlay === 'none' || S.overlay === 'traffic') S.vegOverlay.hide();
  else S.vegOverlay.show(ctx.world, null, S.overlay);
};

function setSelection(kind, id) {
  ctx.world.selection.kind = kind || null;
  ctx.world.selection.id = id ?? null;
  S.pendingDelete = null;
  ctx.events.emit('selection:changed', { kind: ctx.world.selection.kind, id: ctx.world.selection.id });
}

function missingModules(tool) {
  return (tool.needs || []).filter((id) => !ctx.modules.get(id));
}

function activate(name, options = {}) {
  const tool = TOOLS[name];
  if (!tool) { ctx.log.warn(`[tools] unknown tool "${name}"`); return false; }
  const missing = missingModules(tool);
  if (missing.length) {
    ctx.events.emit('ui:notify', { level: 'warn', text: `${name} tool needs ${missing.join(', ')} (not loaded)` });
    return false;
  }
  if (S.toolObj?.deactivate) { try { S.toolObj.deactivate(ctx, S); } catch (err) { ctx.log.error(`[tools] ${S.current}.deactivate threw`, err); } }
  S.current = name;
  S.options = { ...tool.defaults, ...options };
  S.toolObj = tool;
  S.pendingDelete = null;
  ctx.input.toolActive = true; // left button always belongs to the active tool (select included)
  try { tool.activate?.(ctx, S, S.options); } catch (err) { ctx.log.error(`[tools] ${name}.activate threw`, err); }
  ctx.events.emit('tool:selected', { tool: name, options: { ...S.options } });
  return true;
}

function deactivate() { activate('select'); }
function current() { return { tool: S.current, options: { ...S.options } }; }

function requestDelete() {
  const sel = ctx.world.selection;
  if (!sel.id) return false;
  const now = performance.now() / 1000;
  const pending = S.pendingDelete;
  if (pending && pending.kind === sel.kind && pending.id === sel.id && now < pending.expires) {
    S.pendingDelete = null;
    performDelete(sel.kind, sel.id);
    return true;
  }
  S.pendingDelete = { kind: sel.kind, id: sel.id, expires: now + DELETE_CONFIRM_WINDOW };
  const message = deleteQuestion(sel.kind, sel.id);
  ctx.events.emit('tool:confirmRequest', { kind: sel.kind, id: sel.id, message });
  ctx.events.emit('ui:notify', { level: 'warn', text: message });
  return true;
}

const money = (n) => '$' + Math.round(n).toLocaleString('en-US');
const habitat = (id) => ctx.world.habitats.get(id) ?? ctx.world.habitats.get(Number(id));

function animalsIn(hid) {
  let n = 0;
  for (const a of ctx.world.animals.values()) if (ctx.world.grid.habitatId[ctx.world.cellAt(a.x, a.z).index] === hid) n++;
  return n;
}

function deleteQuestion(kind, id) {
  if (kind === 'habitat') {
    const h = habitat(id), n = h ? animalsIn(h.id) : 0;
    const animals = n === 0 ? '' : n === 1 ? ' Its animal stays in the park without a habitat.' : ` Its ${n} animals stay in the park without a habitat.`;
    return `Press Delete again to erase ${h?.name || 'this habitat'} for ${money((h?.cells.length || 0) * COST.zonePerCell)}.${animals}`;
  }
  if (kind === 'animal') return `Press Delete again to sell this animal for ${money(api.salePrice(ctx.world.animals.get(id)?.species))}`;
  if (kind === 'building' && isRuin(ctx.world.buildings.get(id))) return 'Press Delete again to clear this ruin. It pays nothing.';
  return `Press Delete again to bulldoze this ${kind}`;
}

/** The next surface of a road and what it costs: the price difference over its length. Null when it is paved already. */
function upgradeQuote(id) {
  const e = ctx.modules.get('roads')?.getEdge?.(id), to = e && NEXT_KIND[e.kind];
  if (!to) return null;
  const cost = Math.round(e.length * (COST.roadPerMetre[to] - COST.roadPerMetre[e.kind]));
  return { from: e.kind, to, length: e.length, cost, affordable: !ctx.modules.get('simulation') || ctx.world.economy.cash >= cost };
}

function upgradeRoad(id) {
  const q = upgradeQuote(id), roads = ctx.modules.get('roads');
  if (!q || !canAfford(ctx, q.cost, `upgrading this road to ${q.to}`)) return false;
  const edge = roads.getEdge(id), old = pieceOf(edge), oldWidth = old.width;
  if (!setKind(ctx, roads, edge, q.to)) return false;
  spend(ctx, q.cost, 'roads');
  const now = { ...old, kind: q.to };
  // a branch built later splits the road, so the whole stretch is looked up again each time
  const turn = (from, kind, width) => { const found = edgesOn(ctx.modules.get('roads'), from); for (const e of found) setKind(ctx, ctx.modules.get('roads'), e, kind, width); return found.length > 0; };
  S.undo.push({
    label: 'road:upgrade',
    undo(ctx) { if (!turn(now, q.from, oldWidth)) return false; spend(ctx, -q.cost, 'roads'); },
    redo(ctx) { if (!turn(old, q.to)) return false; spend(ctx, q.cost, 'roads'); },
  });
  ctx.events.emit('tool:applied', { tool: 'road', detail: { upgraded: id, kind: q.to, cost: q.cost } });
  ctx.events.emit('ui:notify', { level: 'good', text: `Road upgraded to ${q.to} for ${money(q.cost)}` });
  setSelection('road', id);   // the panel shows the new surface
  return true;
}

function performDelete(kind, id) {
  const zones = keepZones(ctx);
  if (kind === 'building') {
    const buildings = ctx.modules.get('buildings');
    const rec = buildings?.get(id);
    if (!rec) return;
    const ruin = isRuin(rec), refund = ruin ? 0 : (rec.cost || 0) * COST.bulldozeRefundFrac;   // nothing left of a ruin to sell
    if (!buildings.remove(id)) return;
    spend(ctx, -refund, 'buildings');
    S.undo.push({
      label: 'delete:building',
      undo(ctx) { if (!putBack(ctx, rec, ruin)) return false; spend(ctx, refund, 'buildings'); },
      redo(ctx) { if (!ctx.modules.get('buildings')?.remove(id)) return false; spend(ctx, -refund, 'buildings'); },
    });
  } else if (kind === 'animal') {
    const animals = ctx.modules.get('animals');
    const rec = animals?.get(id);
    if (!rec) return;
    const species = rec.species, x = rec.x, z = rec.z;
    const hid = ctx.world.grid.habitatId[ctx.world.cellAt(x, z).index] || 0;
    if (!animals.remove(id)) return;
    const price = Math.round(animalPrice(ctx, species) * COST.animalSaleFrac);
    const book = (c, sign) => { spend(c, -price * sign, 'animal sales'); if (sign > 0) c.modules.get('simulation')?.recordSale?.(species, hid); };
    book(ctx, 1);
    S.undo.push({
      label: 'delete:animal',
      undo(ctx) { if (!S.reviveAnimal(id, species, x, z)) return false; book(ctx, -1); },
      redo(ctx) { if (!ctx.modules.get('animals')?.remove(S.liveAnimal(id))) return false; book(ctx, 1); },
    });
  } else if (kind === 'road') {
    const roads = ctx.modules.get('roads');
    const edge = roads?.getEdge(id);
    if (!edge) return;
    const piece = pieceOf(edge);
    if (!roads.removeRoad(id)) return;
    const refund = piece.length * (COST.roadPerMetre[piece.kind] ?? COST.roadPerMetre.dirt) * COST.bulldozeRefundFrac;
    spend(ctx, -refund, 'roads');
    const state = { pieces: [piece] };
    S.undo.push({
      label: 'delete:road',
      undo(ctx) {
        const r = ctx.modules.get('roads'), ids = r ? layAgain(r, piece) : [];
        if (!ids.length) return false;
        state.pieces = piecesOf(r, ids);
        spend(ctx, refund, 'roads');
      },
      redo(ctx) { const r = ctx.modules.get('roads'), gone = r ? takeAway(r, state.pieces) : 0; if (!gone) return false; spend(ctx, -refund * gone, 'roads'); },
    });
  } else if (kind === 'habitat') {
    const zoning = ctx.modules.get('zoning'), h = habitat(id);
    if (!zoning?.paintCells || !h) return;
    const cells = Array.from(h.cells), name = h.name, n = animalsIn(h.id), cost = cells.length * COST.zonePerCell;
    if (!canAfford(ctx, cost, `erasing ${name}`)) return;
    zoning.paintCells(cells, ZONE.NONE);
    spend(ctx, cost, 'zones');
    S.undo.push({
      label: 'delete:habitat',
      undo(ctx) {
        const z = ctx.modules.get('zoning'); if (!z) return false;
        healZones(ctx, zones);
        const back = ctx.world.grid.habitatId[cells[cells.length >> 1]];
        if (back) z.renameHabitat?.(back, name);   // it comes back with a new number
        spend(ctx, -cost, 'zones');
      },
      redo(ctx) { const z = ctx.modules.get('zoning'); if (!z) return false; z.paintCells(cells, ZONE.NONE); spend(ctx, cost, 'zones'); },
    });
    ctx.events.emit('ui:notify', { level: 'info', text: `${name} erased for ${money(cost)}.${n ? ` ${n} animal${n === 1 ? '' : 's'} now live${n === 1 ? 's' : ''} without a habitat: relocate or sell them, or paint a new one.` : ''}` });
  } else {
    ctx.events.emit('ui:notify', { level: 'info', text: `${kind} cannot be bulldozed` });
    return;
  }
  ctx.events.emit('tool:applied', { tool: S.current, detail: { deleted: kind, id } });
  setSelection(null, null);
}

/**
 * ui → tools bridge (spec: "Listens to tool:request from ui"). This listener was never written, so no
 * toolbar card or panel Demolish/Sell/Remove button did anything in the real game (critic tools
 * round 4, verified: nothing in src/ handled the event). ui speaks dotted names; translate them.
 */
const ZONE_BY_NAME = { habitat: ZONE.HABITAT, visitor: ZONE.VISITOR, service: ZONE.SERVICE };
function handleToolRequest(req = {}) {
  const name = req.tool, o = req.options || {};
  if (!name || name === 'select') { activate('select'); return; }
  if (name === 'overlay') return; // ui-local map overlay, not a tool
  const [cat, sub] = String(name).split('.');
  if (cat === 'bulldoze' || (cat === 'animal' && sub === 'sell')) {
    if (o.id == null) { activate('road', { bulldoze: true }); return; } // toolbar card: bulldoze mode
    let kind = cat === 'animal' ? 'animal' : null;
    if (!kind && ctx.modules.get('buildings')?.get?.(o.id)) kind = 'building';
    if (!kind && ctx.modules.get('roads')?.getEdge?.(o.id)) kind = 'road';
    if (!kind && ctx.modules.get('animals')?.get?.(o.id)) kind = 'animal';
    if (kind) performDelete(kind, o.id); // explicit panel button: no second confirmation
    else ctx.log.warn(`[tools] tool:request ${name}: unknown id ${o.id}`);
    return;
  }
  if (cat === 'terrain') { activate('terrain', { ...o, mode: sub === 'paint' ? 'paintBiome' : (sub || 'raise') }); return; }
  if (name === 'road.upgrade') { upgradeRoad(o.id); return; }
  if (cat === 'road') { activate('road', { ...o, kind: sub || 'dirt', bulldoze: false }); return; }
  if (cat === 'zone') {
    if (sub === 'erase') activate('zone', { ...o, mode: 'erase' });
    else activate('zone', { ...o, zone: ZONE_BY_NAME[sub] ?? ZONE.HABITAT, mode: 'paint' });
    return;
  }
  if (cat === 'building') { activate('building', { ...o, bulldoze: false }); return; }
  if (cat === 'animal' && sub === 'move') { activate('animal', { move: o.id }); return; }
  if (cat === 'animal') { activate('animal', o); return; }
  if (cat === 'plant') { activate('plant', { ...o, plant: sub || o.plant || 'red_oat' }); return; }
  if (TOOLS[cat]) { activate(cat, o); return; }
  ctx.log.warn(`[tools] tool:request: unknown tool "${name}"`);
}

function handleGlobalKey(e) {
  if (e.code === 'Escape') {
    if (S.pendingDelete) { S.pendingDelete = null; return; }
    if (S.current === 'road' && RoadTool.cancelPending(S)) return;
    if (S.current !== 'select') { deactivate(); return; }
    setSelection(null, null);
    return;
  }
  if (e.code === 'Delete' || e.code === 'Backspace') {
    if (S.current === 'select') { requestDelete(); return; }
  }
  if (e.ctrl && e.code === 'KeyZ') { if (e.shift) api.redo(); else api.undo(); return; }
  if (e.ctrl && e.code === 'KeyY') { api.redo(); return; }
}

function updateMarker(dt) {
  const sel = ctx.world.selection;
  if (!sel.id) { S.marker.update(dt, null); return; }
  if (!markerTarget || markerTarget.kind !== sel.kind || markerTarget.id !== sel.id) {
    const pos = entityPosition(ctx, sel.kind, sel.id);
    const b = sel.kind === 'building' ? ctx.world.buildings.get(sel.id) : null;
    // ring sized from the footprint (a fixed 4 m ring sat hidden under a 30 m lodge)
    const radius = b ? Math.hypot(b.w || 8, b.d || 8) * 0.5 + 1.5 : sel.kind === 'habitat' ? 6 : 2;
    markerTarget = { kind: sel.kind, id: sel.id, pos: pos ? { x: pos.x, y: pos.y, z: pos.z } : null, radius };
    S.marker.drape(ctx.world, markerTarget.pos, radius);
  }
  if (sel.kind === 'animal' && markerTarget.pos) {
    // animals walk: follow the live record (written into the cached object, no allocation)
    const a = ctx.world.animals.get(sel.id);
    if (a) { markerTarget.pos.x = a.x; markerTarget.pos.z = a.z; markerTarget.pos.y = a.y ?? ctx.world.getHeight(a.x, a.z); }
  }
  S.marker.update(dt, markerTarget.pos, markerTarget.radius);
}

/** After undo/redo: drop a selection whose entity no longer exists (ui would show a ghost panel). */
function dropStaleSelection() {
  const sel = ctx.world.selection;
  if (sel.id && !entityPosition(ctx, sel.kind, sel.id)) setSelection(null, null);
}

const api = {
  activate(name, options) { return activate(name, options); },
  deactivate() { deactivate(); },
  current() { return current(); },
  availableTools() { return Object.keys(TOOLS).filter((n) => missingModules(TOOLS[n]).length === 0); },
  isActive(name) { return S.current === name; },

  setOption(key, value) { S.options[key] = value; },
  getOptions() { return { ...S.options }; },

  undo() { if (!S.undo.canUndo()) return false; const op = S.undo.undo(ctx); dropStaleSelection(); if (op) ctx.events.emit('tool:applied', { tool: 'undo', detail: { label: op.label } }); return !!op; },
  redo() { if (!S.undo.canRedo()) return false; const op = S.undo.redo(ctx); dropStaleSelection(); if (op) ctx.events.emit('tool:applied', { tool: 'redo', detail: { label: op.label } }); return !!op; },
  canUndo() { return S.undo.canUndo(); },
  canRedo() { return S.undo.canRedo(); },
  historySize() { return S.undo.sizes(); },

  select(kind, id) { setSelection(kind, id); },
  clearSelection() { setSelection(null, null); },
  /** Next surface of a road → { from, to, length, cost, affordable }, or null when it is paved. */
  upgradeQuote(id) { return upgradeQuote(id); },
  /** Upgrade a road where it lies (undoable) → boolean. */
  upgradeRoad(id) { return upgradeRoad(id); },
  /** What the tools charge: { terrainPerM3, levelPerM2, roadPerMetre:{dirt,gravel,paved}, … } (the toolbar cards show these). */
  prices() { return COST; },
  /** What another park pays for one animal of a species. */
  salePrice(species) { return Math.round(animalPrice(ctx, species) * COST.animalSaleFrac); },
  requestDelete() { return requestDelete(); },

  get group() { return S.group; },
};

export default {
  id: 'tools',
  version: 1,
  dependencies: [],
  optional: ['terrain', 'roads', 'zoning', 'buildings', 'animals', 'simulation'],
  api,

  async init(c) {
    ctx = c;
    S.group = new THREE.Group(); S.group.name = 'tools';
    ctx.scene.add(S.group);
    S.undo = new UndoStack(64); S.animalNow.clear();
    S.ring = new RingCursor();
    S.ribbon = new RoadRibbon();
    S.marker = new SelectionMarker();
    S.vegOverlay = new MapOverlay();
    S.roadOverlay = new RoadUseOverlay();
    S.overlay = 'none'; S.overlayAge = 0;
    // V2 part 2: authored UI overlay colours escape the pipeline's exposure wash via
    // Materials.withToneMapEscape (colour ÷ exposure while the chain is on, so OutputPass's
    // exposure multiply cancels; divisor 1 with the pipeline off). Overlay materials only.
    for (const m of [S.ring.mat, S.ribbon.mat, S.ribbon.markMat, S.ribbon.snapMat, S.marker.mat, S.vegOverlay.mat, S.roadOverlay.mat]) {
      ctx.materials.withToneMapEscape(m);
    }
    S.group.add(S.ring.mesh, S.ribbon.group, S.marker.mesh, S.vegOverlay.mesh, S.roadOverlay.mesh);
    S.current = 'select'; S.options = {}; S.toolObj = null;
    S.pendingDelete = null;
    markerTarget = null;

    offDown = ctx.events.on('input:down', (e) => { try { S.toolObj?.pointerDown?.(ctx, S, e); } catch (err) { ctx.log.error(`[tools] ${S.current}.pointerDown threw`, err); } });
    offUp = ctx.events.on('input:up', (e) => { try { S.toolObj?.pointerUp?.(ctx, S, e); } catch (err) { ctx.log.error(`[tools] ${S.current}.pointerUp threw`, err); } });
    offKey = ctx.events.on('input:key', (e) => {
      try { handleGlobalKey(e); } catch (err) { ctx.log.error('[tools] global key handler threw', err); }
      try { S.toolObj?.key?.(ctx, S, e); } catch (err) { ctx.log.error(`[tools] ${S.current}.key threw`, err); }
    });

    // ui's View overlays, sticky until another one is chosen. The plant tool borrows the sheet while active.
    offOverlay = ctx.events.on('ui:overlay', (p) => { S.overlay = p?.overlay || 'none'; S.showOverlay(); });
    offVeg = ctx.events.on('vegetation:changed', () => { if (S.vegOverlay?.visible && S.vegOverlay.mode === 'vegetation') S.vegOverlay.recolor(); });

    // the panel's X: without this the thing stayed selected unseen, and Delete twice demolished it
    offClear = ctx.events.on('selection:clear', () => { if (ctx.world.selection.kind) setSelection(null, null); });

    offReq = ctx.events.on('tool:request', (r) => { try { handleToolRequest(r); } catch (err) { ctx.log.error('[tools] tool:request handler threw', err); } });

    activate('select');
    ctx.log.info('[tools] ready');
  },

  update(dt) {
    if (!ctx) return;
    if (S.pendingDelete && performance.now() / 1000 > S.pendingDelete.expires) S.pendingDelete = null;
    try { S.toolObj?.update?.(ctx, S, dt); } catch (err) { ctx.log.error(`[tools] ${S.current}.update threw`, err); }
    updateMarker(dt);
    // animals and trucks move: refresh the live overlays every two seconds while one is on
    if (S.overlay !== 'none' && S.overlay !== 'vegetation' && (S.overlayAge += dt) > 2) { S.overlayAge = 0; if (S.vegOverlay.visible) S.vegOverlay.recolor(); if (S.roadOverlay.visible) S.roadOverlay.rebuild(ctx); }
  },

  tick() {},

  dispose() {
    if (!ctx) return;
    offDown?.(); offUp?.(); offKey?.(); offReq?.(); offOverlay?.(); offVeg?.(); offClear?.();
    S.ring?.dispose(); S.ribbon?.dispose(); S.marker?.dispose(); S.vegOverlay?.dispose(); S.vegOverlay = null; S.roadOverlay?.dispose(); S.roadOverlay = null;
    S.group?.removeFromParent();
    S.group = null; S.undo = null; S.ring = null; S.ribbon = null; S.marker = null;
    S.toolObj = null; markerTarget = null;
    ctx = null;
  },

  showcase: { presets, stage },
};
