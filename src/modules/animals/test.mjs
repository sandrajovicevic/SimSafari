#!/usr/bin/env node
// Headless test of where animals walk, drink and feel at home: fence, river, pump, a fence moved through a herd.
//   node src/modules/animals/test.mjs
import { Rng } from '../../core/Rng.js';
import { SPECIES } from './species.js';
import { Behaviour, STEP } from './behaviour.js';
import { Territory } from './territory.js';

let failed = 0;
const check = (name, ok, detail = '') => { if (!ok) failed++; console.log(`${ok ? '  ok  ' : '  FAIL'} ${name}${detail !== '' ? '  (' + detail + ')' : ''}`); };

const RES = 96, CELL = 4, HALF = RES * CELL / 2;
/** A flat park with a river along x = 100…130. paint(ix, iz) → habitat id. */
function makeWorld(paint, { road = null, speed = 0.05 } = {}) {
  const n = RES * RES, grid = { res: RES, cell: CELL, habitatId: new Uint16Array(n), zone: new Uint8Array(n), occupancy: new Uint8Array(n) };
  const w = {
    half: HALF, grid, habitats: new Map(), buildings: new Map(), saltLicks: new Map(), animals: new Map(),
    time: { hour: 8, day: 1, speed }, terrain: { waterLevel: 0 },
    isWater: (x) => x > 100 && x < 130, getHeight: () => 1, getNormal: (x, z, o) => { o.x = 0; o.y = 1; o.z = 0; return o; },
    cellAt: (x, z) => { const ix = Math.floor((x + HALF) / CELL), iz = Math.floor((z + HALF) / CELL); return { ix, iz, index: iz * RES + ix }; },
  };
  w.zone = (f) => {
    grid.habitatId.fill(0); w.habitats.clear();
    for (let iz = 0; iz < RES; iz++) for (let ix = 0; ix < RES; ix++) {
      const c = iz * RES + ix, x = (ix + 0.5) * CELL - HALF, z = (iz + 0.5) * CELL - HALF;
      if (road?.(x, z)) { grid.occupancy[c] = 2; continue; }
      if (w.isWater(x, z) || grid.occupancy[c]) continue;
      const id = f(x, z); if (!id) continue;
      grid.habitatId[c] = id;
      if (!w.habitats.has(id)) w.habitats.set(id, { id, water: 0, cells: [] });
      w.habitats.get(id).cells.push(c);
    }
  };
  w.zone(paint);
  return w;
}

function makeSim(world, seed = 1) {
  const S = {
    world, rng: new Rng(seed), events: { emit() {} }, time: 0, animals: [], predators: [], prey: [], herds: new Map(), water: [], kills: 0,
    qualityFn: () => 0.8, terr: new Territory(world), _n: { x: 0, y: 1, z: 0 },
    remove: (id) => { const a = S.animals.find((q) => q.id === id); a.state = 'dead'; a._spec = null; for (const l of [S.animals, S.predators, S.prey, S.herds.get(a.herd).members]) { const i = l.indexOf(a); if (i >= 0) l.splice(i, 1); } S.kills++; },
  };
  S.map = () => S.terr.rebuild(world.isWater, (b) => b.water || 0);
  S.map();
  const beh = new Behaviour(S);
  S.beh = beh;
  S.add = (species, x, z, n, hid = world.grid.habitatId[world.cellAt(x, z).index]) => {
    const spec = SPECIES[species], id = S.herds.size + 1;
    const h = { id, species, members: [], home: { x, z, r: 35 }, tx: x, tz: z, cx: x, cz: z, timer: 5, intent: 'graze', water: null, spread: Math.max(6, Math.sqrt(n) * spec.body.bodyLen * 2.2), habitat: hid };
    S.herds.set(id, h);
    for (let i = 0; i < n; i++) {
      const px = x + S.rng.range(-4, 4), pz = z + S.rng.range(-4, 4);
      const a = {
        id: species + i, species, x: px, z: pz, y: 1, heading: 0, speed: 0, state: 'idle', herd: id, habitatId: hid || null, needs: { food: 0.8, water: 0.7, rest: 0.8, safety: 1, social: 0.7 }, age: 3,
        _spec: spec, _dims: { radius: spec.body.bodyLen * 0.4, legLen: 1 }, _phase: 0, _moveW: 0, _runW: 0, _headDown: 0, _drinkW: 0, _lieW: 0, _sleepW: 0, _alertW: 0, _lookYaw: 0, _lookTarget: 0, _lookTimer: 1,
        _targetSpeed: 0, _desired: 0, _tx: px, _tz: pz, _hasTarget: false, _arrive: null, _timer: 3, _hold: 0, _pitch: 0, _roll: 0, _nextFlick: 0, _fleeFrom: null, _prey: null, _scale: 1, _out: false, _side: 0, _hunt: 0, _wx: px, _wz: pz, _vx: px, _vz: pz, _via: 0,
      };
      h.members.push(a); S.animals.push(a); if (spec.predator) S.predators.push(a); if (spec.prey) S.prey.push(a);
    }
    return h;
  };
  /** Real seconds, as the game runs them. */
  S.run = (secs, each) => {
    const f = 0.1; let sim = 0;
    for (let i = 0; i < secs / f; i++) {
      S.time += f; world.time.hour += f * world.time.speed; while (world.time.hour >= 24) world.time.hour -= 24;
      sim += f * world.time.speed; while (sim >= 0.1) { sim -= 0.1; for (const a of S.animals) beh.tick(a, 0.1); }
      if (i % 2) beh.step(STEP);
      for (const a of S.animals) beh.integrate(a, f, true);
      if (each && i % 100 === 0) each();
    }
  };
  S.outside = () => S.animals.filter((a) => a.habitatId && !S.terr.inside(a.x, a.z, a.habitatId, a.species === 'hippo')).length;
  S.mean = (sp, k = 'water') => { let s = 0, n = 0; for (const a of S.animals) if (a.species === sp) { s += a.needs[k]; n++; } return s / n; };
  return S;
}
const disc = (cx, cz, r, id) => (x, z) => (Math.hypot(x - cx, z - cz) < r ? id : 0);
const DAY = 480;   // seconds at 1×

// ---- a day and a half beside the river, beside a pump, and in a dry pen
for (const speed of [0.05, 0.15, 0.5]) {
  const w = makeWorld((x, z) => disc(60, 0, 60, 1)(x, z) || disc(-90, 60, 55, 2)(x, z) || disc(-90, -90, 50, 3)(x, z), { speed });
  for (const d of [-1, 0, 1]) for (const e of [-1, 0]) w.grid.occupancy[w.cellAt(-90 + d * 4, 60 + e * 4).index] = 1;   // the pump's footprint
  w.buildings.set('p', { type: 'pump', x: -90, z: 60, rot: 0.6, water: 1 });
  w.zone((x, z) => disc(60, 0, 60, 1)(x, z) || disc(-90, 60, 55, 2)(x, z) || disc(-90, -90, 50, 3)(x, z));
  const S = makeSim(w);
  S.add('zebra', 40, 0, 10); S.add('hippo', 80, 20, 3); S.add('buffalo', 60, -30, 5); S.add('impala', -110, 70, 14); S.add('elephant', -80, 40, 4); S.add('wildebeest', -90, -90, 10);
  let out = 0, samples = 0, drinkers = 0, wsum = {}, far = 0;
  S.run(DAY * 3 * 0.05 / speed, () => {
    out += S.outside(); samples++;
    for (const a of S.animals) { if (a.state === 'drink') { drinkers++; if (Math.hypot(a.x - a._wx, a.z - a._wz) > 9) far++; } wsum[a.species] = (wsum[a.species] || 0) + a.needs.water; }
  });
  for (const k in wsum) wsum[k] = +(wsum[k] / samples / S.animals.filter((a) => a.species === k).length).toFixed(2);
  console.log(`speed ${Math.round(speed / 0.05)}x: water need, mean over three days`, JSON.stringify(wsum), 'drinkers seen', drinkers);
  check('nobody outside its fence', out === 0, out);
  check('herds with a river or a pump keep drinking', ['zebra', 'hippo', 'buffalo', 'impala', 'elephant'].every((k) => wsum[k] > 0.5));
  check('they drink at the water', drinkers > 0 && far === 0, `${drinkers} seen, ${far} away from it`);
  check('the dry pen runs dry', S.mean('wildebeest') < 0.05, S.mean('wildebeest').toFixed(2));
}

// ---- lions and impala share a fenced pen: nobody freezes, nobody gets out
{
  const S = makeSim(makeWorld((x, z) => disc(30, 0, 80, 1)(x, z) && Math.hypot(x - 20, z) > 24 ? 1 : 0)), start = new Map();
  S.add('impala', 80, 0, 14); for (const a of S.add('lion', -30, 0, 3).members) a.needs.food = 0;
  let out = 0, run = 0, still = 0, food = 0, water = 0, n = 0;
  S.run(DAY * 4, () => { out += S.outside(); food += S.mean('impala', 'food'); water += S.mean('impala'); n++; for (const a of S.animals) if (a.state === 'flee' || a.state === 'chase') { run++; if (a._timer < 4 && a.speed < 1) still++; } });
  check('flight and chase stay inside the fence', out === 0, out);
  check('nobody stands still in flight', run > 0 && still <= run * 0.05, `${still} of ${run}`);
  check('prey penned with hungry lions does not starve or dry out', food / n > 0.2 && water / n > 0.2, `mean food ${(food / n).toFixed(2)}, water ${(water / n).toFixed(2)}`);
  console.log('  kills by three lions in four days', S.kills);
}

// ---- strays, a habitat cut down, erased, and crossing a road that ends inside
{
  const w = makeWorld(disc(0, 0, 70, 1)), S = makeSim(w), h = S.add('zebra', 0, 0, 8);
  for (const a of h.members) a.x -= 110;
  S.run(200);
  check('strays walk back in', S.outside() === 0, S.outside());
  w.zone(disc(40, 0, 40, 1)); S.map();
  h.home.x = 40; S.run(200);
  check('a habitat cut down: they follow the fence', S.outside() === 0, S.outside());
  w.zone(() => 0); S.map(); h.habitat = 0; for (const a of h.members) a.habitatId = null;
  const at = h.members.map((a) => [a.x, a.z]); S.run(200);
  check('a habitat erased: they still walk', h.members.some((a, i) => Math.hypot(a.x - at[i][0], a.z - at[i][1]) > 5));
}
{
  const S = makeSim(makeWorld(disc(0, 0, 60, 1), { road: (x, z) => Math.abs(x) < 4 && z > -40 })), T = S.terr;
  check('a road inside a habitat is no barrier, the outside is', T.inside(0, 0, 1) && !T.inside(0, 66, 1) && !T.inside(70, 0, 1));
}
// ---- the same seed gives the same walk
{
  const go = () => { const S = makeSim(makeWorld(disc(60, 0, 60, 1)), 7); S.add('zebra', 40, 0, 10); S.run(300); return S.animals.map((a) => a.x + ':' + a.z).join(); };
  check('same seed, same walk', go() === go());
}
// ---- cost
{
  const S = makeSim(makeWorld((x) => (x < 100 ? 1 : 2)));
  for (let i = 0; i < 9; i++) S.add('zebra', -150 + i * 25, 0, 10);
  S.run(5); let t = performance.now(); S.run(60); const step = (performance.now() - t) / 600;
  t = performance.now(); for (let i = 0; i < 10; i++) S.map();
  console.log(`  90 animals: ${step.toFixed(3)} ms per frame; map rebuilt in ${((performance.now() - t) / 10).toFixed(1)} ms (${RES}² cells)`);
}
console.log(failed ? `\n${failed} FAILED` : '\nall passed');
process.exit(failed ? 1 : 0);
