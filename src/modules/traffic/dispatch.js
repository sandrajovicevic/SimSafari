// Sends safari tours from the park's gate while it is open, so the roads never run empty. The opening park starts
// four tours itself (park/build.js); from then on, and in every park a player builds, trucks come from here.
//
// Departures are spaced in real seconds because trucks drive in real seconds: at 10x a game hour is 2 s, and a
// timetable in game hours would send a convoy. The number out is what matters at every speed: a tour takes minutes,
// so at 10x the same trucks simply stay out for days, and only the ones that came home are replaced.
import { getEdge, getNode, nearestEdge, route } from './graph.js';
import { startTour, openGates } from './tours.js';

const OPEN = 7, CLOSE = 16;                // gate hours, as in simulation's arrivals (tables.js gateOpen/gateClose)
const VISITORS_PER_TRUCK = 20;
const MAX_TOURS = 8;                       // trucks are instanced (no extra draw calls), but each is ~25k triangles
const GAP_MIN = 12, GAP_MAX = 30;          // real seconds between departures
const RETRY = 4;                           // real seconds before looking again when none could leave
const GATE_CLEAR = 14;                     // m of free road a departing truck needs
const MIN_TRIP = 40;                       // m from the gate to a stop worth driving to
const PACE = 0.75;                         // share of the road's speed: guests are looking for animals
const VIEWS = ['hide', 'tower', 'lodge'];  // buildings worth driving past, besides the habitats

/** Road distance from a point on a road to every node it can reach → Map(node id → metres). */
function distances(graph, from) {
  const e = getEdge(graph, from.edge), dist = new Map(), open = new Map([[e.a, from.s]]);
  open.set(e.b, Math.min(open.get(e.b) ?? Infinity, e.length - from.s));
  while (open.size) {
    let id = null, d = Infinity;
    for (const [k, n] of open) if (n < d) { id = k; d = n; }
    open.delete(id); dist.set(id, d);
    for (const eid of getNode(graph, id).edges) {
      const n = getEdge(graph, eid), to = n.a === id ? n.b : n.a;
      if (!dist.has(to) && d + n.length < (open.get(to) ?? Infinity)) open.set(to, d + n.length);
    }
  }
  return dist;
}

/** Up to two stops for a tour from this gate, nearest first: a habitat first of all, else a view, else any road's end. */
function pickStops(ctx, graph, dist, rng) {
  const habitats = [], places = [];
  // the far end of the road that passes a place, so that the truck drives the length of it
  const add = (list, x, z, reach) => {
    const e = nearestEdge(graph, x, z, reach)?.edge;
    if (!e || !dist.has(e.a)) return;
    const node = dist.get(e.a) > dist.get(e.b) ? e.a : e.b;
    if (dist.get(node) >= MIN_TRIP && !list.includes(node)) list.push(node);
  };
  for (const h of ctx.world.habitats.values()) {
    if (h.centroid) add(habitats, h.centroid.x, h.centroid.z, Math.hypot(h.bbox.x1 - h.bbox.x0, h.bbox.z1 - h.bbox.z0) / 2 + 60);
  }
  for (const b of ctx.world.buildings.values()) if (VIEWS.includes(b.type)) add(places, b.x, b.z, 60);
  if (!habitats.length && !places.length) {
    for (const [id, d] of dist) if (d >= MIN_TRIP && getNode(graph, id).edges.length !== 2) places.push(id);
  }
  const all = [...habitats, ...places];
  if (!all.length) return all;
  const stops = [rng.pick(habitats.length ? habitats : places)];
  const second = rng.pick(all);
  if (!stops.includes(second)) stops.push(second);
  return stops.sort((a, b) => dist.get(a) - dist.get(b));
}

function sendTour(ctx, kit, graph, mgr, vehicleArr, rng) {
  const gates = openGates(ctx, graph);
  const first = gates.length ? rng.int(0, gates.length - 1) : 0;
  for (let i = 0; i < gates.length; i++) {
    const home = gates[(first + i) % gates.length], e = getEdge(graph, home.edge);
    if (vehicleArr.some((v) => v.edge === home.edge && Math.abs(v.s - home.s) < GATE_CLEAR)) continue;
    const dist = distances(graph, home), stops = pickStops(ctx, graph, dist, rng);
    if (!stops.length) continue;
    // leave toward the first stop; from the very end of a road there is only one way
    const via = (node, d) => d + (route(graph, node, stops[0])?.length ?? Infinity);
    const forward = home.s < 2 || (home.s <= e.length - 2 && via(e.b, e.length - home.s) <= via(e.a, home.s));
    const from = home.s < e.length / 2 ? e.a : e.b;
    if (startTour(ctx, kit, graph, mgr, { from, stops, home, forward, pace: PACE })) return true;
  }
  return false;
}

/** Once per frame. `D` = { rng, wait } is saved with the game. Only a departure allocates. */
export function stepDispatch(ctx, kit, graph, mgr, vehicleArr, D, dt) {
  const T = ctx.world.time;
  if (T.paused || !(T.speed > 0)) return;
  if (D.wait > 0) { D.wait -= dt; return; }
  D.wait = RETRY;
  const inPark = ctx.world.visitors.inPark;
  if (T.hour < OPEN || T.hour >= CLOSE || !(inPark > 0)) return;
  let out = 0;
  for (let i = 0; i < vehicleArr.length; i++) if (vehicleArr[i]._tour) out++;
  if (out >= Math.min(MAX_TOURS, Math.ceil(inPark / VISITORS_PER_TRUCK))) return;
  if (ctx.modules.get('simulation')?.getState?.()?.bankrupt) return; // lodge guests may still be in the park
  if (sendTour(ctx, kit, graph, mgr, vehicleArr, D.rng)) D.wait = D.rng.range(GAP_MIN, GAP_MAX);
}
