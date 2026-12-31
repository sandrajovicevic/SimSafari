// Tour planning (api.startTour) and the sighting behaviour it drives: a tour vehicle checks the
// nearest animal group every frame while driving, and — within 60 m with an (approximate, terrain-only)
// line of sight — stops for 20-60 s, turns its passengers' heads toward it, and emits
// `visitor:sighting`. Ambient (non-tour) vehicles spawned via api.spawn/setDensity never sight-stop;
// see README "Known gaps".
//
// `mgr` (passed in by index.js) is { addVehicle(v), dropVehicle(v) } — the same helpers that keep the
// module's id->vehicle Map and its flat per-frame update array in sync, so tours never touch either
// structure directly.
import * as THREE from 'three';
import { createVehicle, planRouteTo, planRouteToPoint } from './vehicle.js';
import { getEdge, getNode, sampleEdge, nearestEdge, route as routeBetween } from './graph.js';

const SIGHT_RADIUS = 60;
const SIGHT_MIN_STOP = 20, SIGHT_MAX_STOP = 60;
const SIGHT_COOLDOWN = 40; // s before the same vehicle can sight-stop again
const SIGHT_EVERY = 0.25; // s between looks: animals.nearest() builds a list, too much for every frame of every truck
const ARRIVE_DIST = 2.5; // m from the gate's point on the road at which a truck is home (one step is < 2.8 m)
const SNAP_DIST = 8; // m to another road that still takes a truck whose own road was removed or split
const AVG_TOUR_SPEED_MS = 8; // rough natural pace used only to scale toward a requested durationHours

const _at = { position: new THREE.Vector3(), tangent: new THREE.Vector3() };
const _toDespawn = []; // module-level scratch, reused every stepTours() call — never grows unbounded

function totalRouteLength(graph, waypoints) {
  let total = 0;
  for (let i = 0; i < waypoints.length - 1; i++) {
    const r = routeBetween(graph, waypoints[i], waypoints[i + 1]);
    if (!r) return null;
    total += r.length;
  }
  return total;
}

/** Entrance gates that work and stand at a road → [{ gate: building id, edge, s }], s on the road nearest the gate. */
export function openGates(ctx, graph) {
  const out = [];
  for (const b of ctx.world.buildings.values()) {
    if (!gateWorks(b)) continue;
    // the reach of the gate's own building rule (road within 24 m of its footprint)
    const near = nearestEdge(graph, b.x, b.z, 24 + Math.max(b.w || 0, b.d || 0) / 2);
    if (near) out.push({ gate: b.id, edge: near.edge.id, s: near.s });
  }
  return out;
}

function gateWorks(b) { return !!b && b.type === 'gate' && b.state !== 'burnt' && b.state !== 'construction' && b.state !== 'building'; }

function nodeAhead(graph, v) { const e = getEdge(graph, v.edge); return e ? (v._forward ? e.b : e.a) : null; }

/** Route to a node; a truck already driving toward it just carries on. */
function headTo(graph, v, node) {
  if (!getNode(graph, node)) return false;
  if (nodeAhead(graph, v) === node) { v._route = []; v._routeIdx = 0; return true; }
  return planRouteTo(graph, v, node);
}

/** Send a truck back: to its own gate, or any other it can reach if that one is gone, or the node it started from. */
function planHome(ctx, graph, v) {
  const t = v._tour;
  t.returning = true;
  if (!t.home && headTo(graph, v, t.from)) return true;
  if (t.home && getEdge(graph, t.home.edge) && gateWorks(ctx.world.buildings.get(t.home.gate)) && planRouteToPoint(graph, v, t.home)) return true;
  for (const g of openGates(ctx, graph)) if (planRouteToPoint(graph, v, g)) { t.home = g; return true; }
  t.home = null;
  return headTo(graph, v, t.from);
}

/** Point a truck at its next stop, or home when none is left or can be reached. false: there is nowhere to go. */
function planNext(ctx, graph, v, atNode) {
  const t = v._tour;
  while (!t.returning && t.idx < t.stops.length) {
    const target = t.stops[t.idx++];
    if (atNode && nodeAhead(graph, v) === target) continue; // it is standing there
    if (headTo(graph, v, target)) return true;
  }
  return planHome(ctx, graph, v);
}

/** After roads were removed or split: move trucks whose road is gone onto the one that took its place, plan again
 * where the route was cut, and take away trucks left without a road. */
export function repairRoutes(ctx, graph, vehicleArr, mgr) {
  for (let i = vehicleArr.length - 1; i >= 0; i--) {
    const v = vehicleArr[i];
    let cut = false, ok = true;
    if (!getEdge(graph, v.edge)) {
      cut = true;
      const near = nearestEdge(graph, v.x, v.z, SNAP_DIST);
      if (near) {
        v.edge = near.edge.id; v.s = near.s;
        sampleEdge(graph, v.edge, v.s, _at);
        v._forward = _at.tangent.x * Math.sin(v.heading) + _at.tangent.z * Math.cos(v.heading) >= 0;
      } else ok = false;
    }
    for (let k = v._routeIdx; k < v._route.length && !cut; k++) cut = !getEdge(graph, v._route[k].edgeId);
    if (ok && cut) {
      v._route = []; v._routeIdx = 0;
      if (v._tour) {
        v._tour.needsAdvance = false;
        if (!v._tour.returning) v._tour.idx = Math.max(0, v._tour.idx - 1); // the stop it was driving to
        ok = planNext(ctx, graph, v, false);
      }
    }
    if (!ok) { mgr.dropVehicle(v); ctx.events.emit('vehicle:despawned', { id: v.id }); }
  }
}

/** opts: { from, stops, durationHours } as in the API. The dispatcher adds { home, forward, pace }: start at (and
 * return to) the gate's own point on the road instead of a node, at a fixed share of the road's speed. */
export function startTour(ctx, kit, graph, mgr, opts) {
  const { from, stops = [], durationHours = 1, home = null, forward: homeForward = true, pace = 0 } = opts || {};
  const startNode = getNode(graph, from);
  if (!startNode || !startNode.edges.length) { ctx.log.warn(`[traffic] startTour: unknown or disconnected gate node "${from}"`); return null; }
  const edgeId = home ? home.edge : startNode.edges[0];
  const edge = getEdge(graph, edgeId);
  const forward = home ? homeForward : edge.a === startNode.id;
  const validStops = stops.filter((n) => getNode(graph, n));
  if (validStops.length !== stops.length) ctx.log.warn('[traffic] startTour: some stops are not valid node ids and were dropped');

  const id = ctx.world.nextId('veh');
  const v = createVehicle(ctx, kit, graph, id, 'safari', edgeId, home ? home.s : forward ? 0 : edge.length, forward, {
    tour: { stops: validStops, idx: 1, from, durationHours, returning: false, needsAdvance: false, home }, // idx: the stop after the first
  });
  if (!v) return null;

  const waypoints = [startNode.id, ...validStops, from];
  const total = totalRouteLength(graph, waypoints);
  if (pace) v._paceMul = pace;
  else if (total) v._paceMul = THREE.MathUtils.clamp(total / AVG_TOUR_SPEED_MS / Math.max(1, durationHours * 3600), 0.4, 1.8);

  const firstTarget = validStops.length ? validStops[0] : from;
  if (!headTo(graph, v, firstTarget)) { kit.free(v._handle); return null; }

  mgr.addVehicle(v);
  ctx.events.emit('vehicle:spawned', { id });
  return id;
}

function lineOfSight(world, ax, az, ay, bx, bz, by, steps = 6) {
  for (let i = 1; i < steps; i++) {
    const t = i / steps;
    const x = ax + (bx - ax) * t, z = az + (bz - az) * t;
    const eyeY = ay + (by - ay) * t;
    if (world.getHeight(x, z) > eyeY + 0.15) return false;
  }
  return true;
}

function checkSighting(ctx, v) {
  const animals = ctx.modules.get('animals');
  if (!animals) return false;
  // Salt licks no longer change sightings (owner decision 2026-10-04): a lick boost was measured to
  // make no reliable difference — gathering a roadside herd onto one spot cut sightings as often as it
  // raised them (docs/requests/p5.md #4). Licks act on happiness and herd placement only.
  const near = animals.nearest(v.x, v.z, SIGHT_RADIUS);
  if (!near || !near.length) return false;
  const a = near[0];
  const dist = Math.hypot(a.x - v.x, a.z - v.z);
  if (dist > SIGHT_RADIUS) return false;
  const world = ctx.world;
  if (!lineOfSight(world, v.x, v.z, v.y + 1.6, a.x, a.z, (a.y ?? 0) + 1)) return false;
  v._state = 'sighting';
  v._stopTimer = v._rng.range(SIGHT_MIN_STOP, SIGHT_MAX_STOP);
  v._sightAnimalId = a.id;
  v._sightYaw = Math.atan2(a.x - v.x, a.z - v.z) - v.heading;
  ctx.events.emit('visitor:sighting', { species: a.species, vehicleId: v.id, distance: dist });
  return true;
}

/** Per-frame tour bookkeeping: stop timers, sighting checks, and advancing to the next stop / home.
 * `vehicleArr` is the same flat array update() iterates — read-only here except for the state fields
 * on each vehicle; actual removal is deferred to `mgr.dropVehicle` after the loop so a tour finishing
 * mid-scan can never disturb the array index another vehicle is being read from. */
export function stepTours(ctx, graph, vehicleArr, mgr, dt) {
  _toDespawn.length = 0;
  for (let i = 0; i < vehicleArr.length; i++) {
    const v = vehicleArr[i];
    if (v._sightCooldown > 0) v._sightCooldown -= dt;

    if (v._state === 'sighting' || v._state === 'stopped') {
      v._stopTimer -= dt;
      if (v._stopTimer <= 0) { v._state = 'drive'; v._sightAnimalId = null; v._sightCooldown = SIGHT_COOLDOWN; }
      continue;
    }

    const home = v._tour?.returning ? v._tour.home : null;
    if (home && v.edge === home.edge && Math.abs(v.s - home.s) < ARRIVE_DIST) { _toDespawn.push(v); continue; }

    if (v._tour && v._state === 'drive' && (v._sightCooldown ?? 0) <= 0) {
      v._sightCheck = (v._sightCheck || 0) - dt;
      if (v._sightCheck <= 0) { v._sightCheck = SIGHT_EVERY; checkSighting(ctx, v); }
    }

    if (v._tour && v._tour.needsAdvance) {
      v._tour.needsAdvance = false;
      if (v._tour.returning || !planNext(ctx, graph, v, true)) _toDespawn.push(v);
    }
  }
  for (let i = 0; i < _toDespawn.length; i++) {
    const v = _toDespawn[i];
    mgr.dropVehicle(v);
    ctx.events.emit('vehicle:despawned', { id: v.id });
  }
}
