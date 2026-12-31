// Road tool: click-to-place control points, Catmull-Rom preview ribbon, node/edge snapping,
// grade warning (>12% shown red, see cursors.js), kind selector, bulldoze mode. While a path is being
// drawn its length, price and water crossings go to ui's pill as `tool:preview`.
import { CatmullRomCurve3, Vector3 } from 'three';
import { COST, canAfford, healZones, keepZones, pickEntity, spend } from './common.js';
import { piecesOf, takeAway } from './roadEdit.js';

const SNAP_DIST = 6;
const DOUBLE_CLICK_MS = 320;

export const RoadTool = {
  id: 'road',
  needs: ['roads'],
  defaults: { kind: 'dirt', bulldoze: false },

  activate(ctx, S) {
    S.road = { points: [], lastClickT: 0, lastClickPt: null };
    _committedSnap.valid = false;
  },

  deactivate(ctx, S) {
    S.road = { points: [], lastClickT: 0, lastClickPt: null };
    _committedSnap.valid = false;
    S.ribbon.hide();
    clearQuote(ctx);
  },

  pointerDown(ctx, S, e) {
    if (e.button !== 0) return;
    const roads = ctx.modules.get('roads');
    if (!roads || !e.ground) return;

    if (S.options.bulldoze) {
      // the toolbar's Bulldoze card removes buildings too; a building under the cursor wins over the road beside it
      const hit = pickEntity(ctx, e.ground.x, e.ground.z, { kinds: ['building'] });
      if (hit) { S.remove('building', hit.id); return; }
      const near = roads.nearestEdge(e.ground.x, e.ground.z, 8);
      if (near) S.remove('road', near.edge.id);
      return;
    }

    const now = performance.now();
    const snapped = snapPoint(roads, e.ground.x, e.ground.z);
    const isDouble = S.road.lastClickPt && now - S.road.lastClickT < DOUBLE_CLICK_MS
      && Math.hypot(snapped.x - S.road.lastClickPt.x, snapped.z - S.road.lastClickPt.z) < 2;
    S.road.lastClickT = now; S.road.lastClickPt = { x: snapped.x, z: snapped.z };
    if (snapped.snapped) { _committedSnap.x = snapped.x; _committedSnap.z = snapped.z; _committedSnap.valid = true; }

    S.road.points.push(snapped);
    if (isDouble || S.road.points.length >= 24) commitPath(ctx, S, roads);
  },

  update(ctx, S, dt) {
    const roads = ctx.modules.get('roads');
    const input = ctx.app.input;
    if (!roads || S.options.bulldoze) { S.ribbon.hide(); clearQuote(ctx); return; }
    // committed points + the live cursor point, in reused scratch (no per-frame arrays/objects)
    const pts = _preview;
    pts.length = 0;
    for (let i = 0; i < S.road.points.length; i++) pts.push(S.road.points[i]);
    let snap = null;
    if (input.groundValid) {
      const p = snapPoint(roads, input.ground.x, input.ground.z, _cursor);
      pts.push(p);
      if (p.snapped) snap = p;
    }
    if (!snap && _committedSnap.valid) snap = _committedSnap; // ring also marks the snapped committed point
    const kind = roads.KINDS?.[S.options.kind];
    S.ribbon.update(ctx.world, pts, kind?.width || 5, snap);
    if (S.road.points.length) updateQuote(ctx, pts, S.road.points, S.options.kind); else clearQuote(ctx);
  },

  key(ctx, S, e) {
    if (e.code === 'Enter' || e.code === 'NumpadEnter') {
      const roads = ctx.modules.get('roads');
      if (roads) commitPath(ctx, S, roads);
    } else if (e.code === 'Backspace') {
      S.road.points.pop();
    }
  },

  /** Called by the global Escape handler before it considers leaving the tool. Returns true if it
   * consumed the escape (had pending points to clear). */
  cancelPending(S) {
    if (S.road.points.length) { S.road.points = []; return true; }
    return false;
  },
};

const _preview = [];
const _cursor = { x: 0, z: 0, snapped: null };
// The most recent committed point that snapped to a road node/edge (module-level scratch — no
// per-frame allocation). The snap ring marks it as well as the live cursor, so a preview visibly
// hangs off the node it snapped to (critic tools r4: the ring never showed in the road preset,
// whose committed start point snaps but whose live cursor point does not). Lasts until the tool
// is (de)activated — a later non-snapped point does not unmark the junction the path is pinned to.
const _committedSnap = { x: 0, z: 0, valid: false };

/** Snap (x,z) to a road node or edge. Writes into `out` when given (per-frame preview), else allocates
 *  (committed points must be their own objects). */
function snapPoint(roads, x, z, out = { x: 0, z: 0, snapped: null }) {
  const node = roads.nearestNode?.(x, z, SNAP_DIST);
  if (node) { out.x = node.x; out.z = node.z; out.snapped = 'node'; return out; }
  const edge = roads.nearestEdge?.(x, z, SNAP_DIST);
  if (edge) { out.x = edge.point.x; out.z = edge.point.z; out.snapped = 'edge'; return out; }
  out.x = x; out.z = z; out.snapped = null;
  return out;
}

// ---- live quote -------------------------------------------------------------------------------
// Same pathLength/roadCost as commitPath, so the pill shows what will be charged. `length/cost` run to the
// cursor (what a double-click there builds); `doneLength/doneCost` stop at the last placed point (Enter).
const MAX_PTS = 25;                                // 24 placed points + the cursor
const DRY_GAP = 10;                                // roads joins two decks closer than this into one bridge
const _pathKey = new Float64Array(MAX_PTS * 2);    // the path the numbers below were measured on
const _q = { n: 0, len: 0, doneLen: 0, water: 0, bridges: 0 };
const _sent = { on: false, kind: '', points: 0, len: 0, cost: 0, doneLen: 0, doneCost: 0, affordable: true, doneAffordable: true, water: 0, bridges: 0 };
const _pool = Array.from({ length: MAX_PTS }, () => new Vector3());
const _curvePts = [];
// roads lays the surface along this centripetal curve, so water is looked for on it, not on the straight legs
const _curve = new CatmullRomCurve3(_curvePts, false, 'centripetal', 0.5);
const _at = new Vector3();

function pathChanged(pts) {
  let same = pts.length === _q.n;
  for (let i = 0; i < pts.length && same; i++) same = _pathKey[i * 2] === pts[i].x && _pathKey[i * 2 + 1] === pts[i].z;
  if (same) return false;
  _q.n = pts.length;
  for (let i = 0; i < pts.length; i++) { _pathKey[i * 2] = pts[i].x; _pathKey[i * 2 + 1] = pts[i].z; }
  return true;
}

/** Metres of water under the road and the number of bridges it gets, sampled every metre like roads/ribbon.js. */
function measureWater(ctx, pts) {
  _q.water = 0; _q.bridges = 0;
  _curvePts.length = 0;
  for (let i = 0; i < pts.length; i++) {
    const last = _curvePts[_curvePts.length - 1];
    if (last && Math.hypot(pts[i].x - last.x, pts[i].z - last.z) <= 0.5) continue; // roads drops these too
    _curvePts.push(_pool[i].set(pts[i].x, 0, pts[i].z));
  }
  const legs = _curvePts.length - 1;
  if (legs < 1) return;
  const terrain = ctx.modules.get('terrain'), local = !!terrain?.isWaterAt; // pans have their own water level
  let dry = Infinity, px = _curvePts[0].x, pz = _curvePts[0].z;
  for (let l = 0; l < legs; l++) {
    const n = Math.ceil(Math.hypot(_curvePts[l + 1].x - _curvePts[l].x, _curvePts[l + 1].z - _curvePts[l].z));
    for (let k = 1; k <= n; k++) {
      _curve.getPoint((l + k / n) / legs, _at);
      const step = Math.hypot(_at.x - px, _at.z - pz);
      px = _at.x; pz = _at.z;
      if (local ? terrain.isWaterAt(px, pz) : ctx.world.isWater(px, pz)) {
        if (dry > DRY_GAP) _q.bridges++;
        dry = 0; _q.water += step;
      } else dry += step;
    }
  }
}

/** Emits `tool:preview` only when a number the player sees changes (ui rebuilds the pill each time). */
function updateQuote(ctx, pts, placed, kind) {
  if (pathChanged(pts)) { _q.len = pathLength(pts); _q.doneLen = pathLength(placed); measureWater(ctx, pts); }
  const rate = metrePrice(kind), cash = ctx.modules.get('simulation') ? ctx.world.economy.cash : Infinity;
  const len = Math.round(_q.len), cost = Math.round(_q.len * rate), affordable = _q.len * rate <= cash;
  const doneLen = Math.round(_q.doneLen), doneCost = Math.round(_q.doneLen * rate), doneAffordable = _q.doneLen * rate <= cash;
  const water = _q.bridges ? Math.max(1, Math.round(_q.water)) : 0, points = placed.length, s = _sent;
  if (s.on && s.kind === kind && s.points === points && s.len === len && s.cost === cost && s.doneLen === doneLen && s.doneCost === doneCost
    && s.affordable === affordable && s.doneAffordable === doneAffordable && s.water === water && s.bridges === _q.bridges) return;
  s.on = true; s.kind = kind; s.points = points; s.len = len; s.cost = cost; s.doneLen = doneLen; s.doneCost = doneCost;
  s.affordable = affordable; s.doneAffordable = doneAffordable; s.water = water; s.bridges = _q.bridges;
  ctx.events.emit('tool:preview', { tool: 'road', kind, points, length: len, cost, affordable, doneLength: doneLen, doneCost, doneAffordable, water, bridges: _q.bridges });
}

function clearQuote(ctx) {
  if (!_sent.on) return;
  _sent.on = false; _q.n = 0;
  ctx.events.emit('tool:preview', null);
}

function pathLength(points) {
  let len = 0;
  for (let i = 1; i < points.length; i++) len += Math.hypot(points[i].x - points[i - 1].x, points[i].z - points[i - 1].z);
  return len;
}

/** Building cost of a path. (roads.KINDS[kind].cost is a routing weight, not money.) */
export function roadCost(points, kind) { return pathLength(points) * metrePrice(kind); }

function metrePrice(kind) { return COST.roadPerMetre[kind] ?? COST.roadPerMetre.dirt; }

function commitPath(ctx, S, roads) {
  const points = S.road.points;
  S.road.points = [];
  if (points.length < 2) return;
  const kind = S.options.kind;
  const pts = points.map((p) => [p.x, p.z]);
  const cost = roadCost(points, kind);
  if (!canAfford(ctx, cost, 'this road')) return;
  const zones = keepZones(ctx);
  const ids = roads.addRoad(pts, kind) || [];
  if (!ids.length) { ctx.events.emit('ui:notify', { level: 'warn', text: 'That road is too short to build' }); return; } // nothing built, nothing charged
  spend(ctx, cost, 'roads');
  const state = { pieces: piecesOf(roads, ids) };
  S.undo.push({
    label: 'road:add',
    undo(ctx) {
      const r = ctx.modules.get('roads');
      const gone = r ? takeAway(r, state.pieces) : 0;
      if (!gone) return false;
      r.rebuild?.();   // frees the cells under the road before the zones return
      healZones(ctx, zones);
      spend(ctx, -cost * gone, 'roads');   // the player gets back what really went
    },
    redo(ctx) {
      const r = ctx.modules.get('roads'), again = r?.addRoad(pts, kind) || [];
      if (!again.length) return false;
      state.pieces = piecesOf(r, again);
      spend(ctx, cost, 'roads');
    },
  });
  ctx.events.emit('tool:applied', { tool: 'road', detail: { kind, points: points.length, cost: +cost.toFixed(0), ids } });
}
