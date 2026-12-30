#!/usr/bin/env node
// Park files (.safari): exact round trips, and refusal of everything that is not a sound park.
//   node tools/save-file.test.mjs
import assert from 'node:assert/strict';
import { gunzipSync, gzipSync } from 'node:zlib';
import { pack, unpack, checkPark, fileName, SaveFileError, FILE_VERSION } from '../src/core/SaveFile.js';

let failed = 0, passed = 0;
async function test(name, fn) { try { await fn(); passed++; console.log('  ok   ' + name); } catch (err) { failed++; console.log(`  FAIL ${name}\n${err.stack}`); } }
const trip = async (v) => unpack(await pack(v));
const bytes = async (blob) => Buffer.from(await blob.arrayBuffer());
const refused = (promise, words) => assert.rejects(promise, (err) => { assert.ok(err instanceof SaveFileError, 'a plain-language error, not ' + err); assert.match(err.message, words); return true; });
/** A file with a correct envelope around any JSON and tail. */
const forge = (json, tail = Buffer.alloc(0), { version = FILE_VERSION, length } = {}) => {
  const text = Buffer.from(typeof json === 'string' ? json : JSON.stringify(json)), size = Buffer.alloc(4), head = Buffer.from('SAFARI\0\0');
  size.writeUInt32LE(length ?? text.length); head.writeUInt16LE(version, 6);
  return new Blob([head, gzipSync(Buffer.concat([size, text, tail]))]);
};

console.log('\nRound trips');
await test('every kind of value', async () => {
  const v = {
    n: null, t: true, f: false, zero: 0, minus: -0, nan: NaN, inf: Infinity, ninf: -Infinity, undef: undefined, tiny: 5e-324, third: 1 / 3, big: Number.MAX_VALUE,
    text: 'Žirafa 🦒 "quoted" \n \u2028 </script>', lone: '\ud800', empty: '', arr: [1, [2, []], -0, undefined, NaN], obj: {},
    map: new Map([['a', 1], [2, { x: 1 }], [{ k: 1 }, new Map([[null, new Set([1, 'x', NaN])]])]]), set: new Set([[1], 'a', undefined]),
    dollar: { $: 'nan' }, dollar2: { a: 1, $: ['ref', 0] }, dollarArray: ['$', { $: 1 }],
    10: 'order', 2: 'of keys', 'with space': 1,
  };
  const r = await trip(v);
  assert.deepStrictEqual(r, v);
  assert.deepStrictEqual(Object.keys(r), Object.keys(v));
  assert.ok('undef' in r && Object.is(r.minus, -0) && Object.is(r.arr[2], -0));
});
await test('every typed array, bit for bit', async () => {
  const raw = Uint8Array.from({ length: 64 }, (_, i) => (i * 37 + 200) & 255);
  for (const T of [Int8Array, Uint8Array, Uint8ClampedArray, Int16Array, Uint16Array, Int32Array, Uint32Array, Float32Array, Float64Array]) {
    const v = new T(raw.slice().buffer), r = await trip({ pad: new Uint8Array(3), v, none: new T(0) });
    assert.equal(r.v.constructor, T); assert.equal(r.none.length, 0);
    assert.deepEqual(new Uint8Array(r.v.buffer), raw);
  }
});
await test('shared references stay shared, equal copies stay apart', async () => {
  const water = { x: 1, z: 2 }, grid = new Float32Array([1, 2]), key = { id: 1 }, m = new Map([[key, water]]), a = [];
  const v = { water: [water, { x: 1, z: 2 }], herds: [{ water, grid }, { water, m }], grid, m, key, a, b: a, copy: new Float32Array([1, 2]) };
  const r = await trip(v);
  assert.deepStrictEqual(r, v);
  assert.equal(r.herds[0].water, r.water[0]); assert.equal(r.herds[1].water, r.water[0]); assert.notEqual(r.water[1], r.water[0]);
  assert.equal(r.herds[0].grid, r.grid); assert.notEqual(r.copy, r.grid); assert.notEqual(r.copy.buffer, r.grid.buffer);
  assert.equal(r.herds[1].m, r.m); assert.equal(r.m.get(r.key), r.water[0]); assert.equal(r.a, r.b);
});
await test('views on one buffer still share it', async () => {
  const b = new Float32Array([1, 2, 3, 4]), r = await trip({ b, part: b.subarray(1, 3) });
  assert.deepEqual([...r.part], [2, 3]); r.b[1] = 9; assert.equal(r.part[0], 9);
});
await test('loops and holes', async () => {
  const v = { list: [1, , 3] }; v.self = v; v.list.push(new Map([[v, new Set([v.list])]])); // eslint-disable-line no-sparse-arrays
  const r = await trip(v);
  assert.equal(r.self, r); assert.ok(!(1 in r.list)); assert.equal(r.list.length, 4); assert.ok(r.list[3].get(r).has(r.list));
});
await test('what the game cannot hold is refused when writing', async () => {
  for (const v of [() => 1, 1n, new Date(0), new DataView(new ArrayBuffer(1)), JSON.parse('{"__proto__":1}')]) await assert.rejects(pack({ v }));
});

console.log('\nBroken and hostile files');
const good = await bytes(await pack({ g: new Float32Array(500).map((_, i) => Math.sin(i)), t: 'x' }));
await test('cut off at every length', async () => {
  for (let n = 0; n < good.length; n += n < 40 ? 1 : 61) await refused(unpack(new Blob([good.subarray(0, n)])), n ? /damaged/ : /empty/);
  await refused(unpack(new Blob([good.subarray(0, -1)])), /damaged/);
});
await test('one changed byte', async () => { for (const at of [8, 30, good.length >> 1, good.length - 6]) { const b = Buffer.from(good); b[at] ^= 0x55; await refused(unpack(new Blob([b])), /damaged/); } });
await test('other files', async () => {
  await refused(unpack(new Blob([Uint8Array.from({ length: 5000 }, (_, i) => (i * i * 31 + 7) & 255)])), /not a SimSafari park/);
  await refused(unpack(new Blob(['{"hello":1}'])), /not a SimSafari park/);
  await refused(unpack(new Blob([gzipSync('hello')])), /not a SimSafari park/);
});
await test('a newer file', () => refused(unpack(forge({}, undefined, { version: FILE_VERSION + 1 })), /newer version/));
await test('the envelope itself is accepted', async () => assert.deepEqual(await unpack(forge({ buffers: [4], root: { a: { $: ['bytes', 'Uint8Array', 0, 1, 3] } } }, Buffer.from([1, 2, 3, 4]))), { a: new Uint8Array([2, 3, 4]) }));
await test('typed arrays with a wrong length, place or type', async () => {
  const tail = Buffer.alloc(8);
  for (const t of [['Float32Array', 0, 0, 3], ['Float32Array', 0, 2, 1], ['Float32Array', 0, 8, 1], ['Uint8Array', 0, -1, 2], ['Uint8Array', 0, 0, 2.5], ['Uint8Array', 1, 0, 1], ['Uint8Array', 0, 0, 1e15],
    ['Uint8Array', 0, 0, null], ['Uint8Array', 'length', 0, 1], ['Function', 0, 0, 1], ['constructor', 0, 0, 1], ['__proto__', 0, 0, 1]]) await refused(unpack(forge({ buffers: [8], root: { $: ['bytes', ...t] } }, tail)), /damaged/);
});
await test('absurd declared sizes', async () => {
  for (const sizes of [[1e15], [2 ** 53], [-8, 16], [8, 1], [7], [], [1e308, 1e308], 'x', { length: 1e9 }]) await refused(unpack(forge({ buffers: sizes, root: {} }, Buffer.alloc(8))), /damaged/);
  await refused(unpack(forge({ buffers: [], root: {} }, undefined, { length: 0xffffffff })), /damaged/);
});
await test('a small file that unpacks into an enormous one', async () => {
  const head = Buffer.from('SAFARI\0\0'); head.writeUInt16LE(FILE_VERSION, 6);
  await refused(unpack(new Blob([head, gzipSync(Buffer.alloc(80 * 2 ** 20))])), /too large/);
});
await test('names that reach a prototype', async () => {
  for (const k of ['__proto__', 'constructor', 'prototype']) {
    await refused(unpack(forge(`{"buffers":[],"root":{"a":{"${k}":{"polluted":1}}}}`)), /damaged/);
    await refused(unpack(forge(`{"buffers":[],"root":{"$":["obj",["${k}",{"polluted":1}]]}}`)), /damaged/);
  }
  assert.equal({}.polluted, undefined);
});
await test('broken structure', async () => {
  for (const root of [{ $: 'what' }, { $: 1 }, { $: null }, { $: ['ref', 0] }, { $: ['ref', 'push'] }, { $: ['map', [1]] }, { $: ['map', 5] }, { $: ['set'] }, { $: ['obj', [1, 2]] }, { $: ['eval', ['1']] }]) await refused(unpack(forge({ buffers: [], root })), /damaged/);
  await refused(unpack(forge(`{"buffers":[],"root":${'['.repeat(5000)}${']'.repeat(5000)}}`)), /damaged/);
  for (const j of ['null', '[]', '{"buffers":[]', '']) await refused(unpack(forge(j)), /damaged/);
});

console.log('\nWhat a park must contain');
const N = 513 * 513, C = 256 * 256;
const park = () => ({ kind: 'park', name: 'Test', gameId: 'g1', data: { format: 1, seed: 1, size: 1024, time: { hour: 12, day: 4, speed: 0.05, paused: false }, nextId: 9, camera: {}, modules: {
  terrain: { heights: new Float32Array(N), biome: new Uint8Array(N), painted: new Uint8Array(N), waterLevel: 1 }, roads: { nodes: [], edges: [] }, buildings: { list: [] }, props: { items: [] },
  zoning: { zone: new Uint8Array(C), habitatId: new Uint16Array(C), habitats: [] }, animals: { animals: [], herds: [] }, simulation: { economy: { cash: 5 } }, ui: { parkName: 'Test' } } } });
await test('a sound park passes', async () => { const p = park(), c = checkPark(await trip(p), 1); assert.deepStrictEqual(c.data, p.data); assert.equal(c.name, 'Test'); assert.equal(c.gameId, 'g1'); });
await test('other formats are named as such', () => {
  const p = park(); p.data.format = 2; assert.throws(() => checkPark(p, 1), /newer version/);
  p.data.format = 1; assert.throws(() => checkPark(p, 2), /old version/); delete p.data.format; assert.throws(() => checkPark(p, 1), SaveFileError);
});
await test('anything missing or of the wrong shape is refused', () => {
  const spoil = [(d) => { d.seed = 'x'; }, (d) => { d.size = 1e9; }, (d) => { d.size = 1023; }, (d) => { d.time = null; }, (d) => { d.time.day = NaN; }, (d) => { d.time.hour = 99; }, (d) => { d.nextId = '1'; }, (d) => { d.modules = []; }, (d) => { d.modules = new Map(); },
    (d) => { delete d.modules.animals; }, (d) => { d.modules.terrain.heights = new Float32Array(N - 1); }, (d) => { d.modules.terrain.heights = new Float64Array(N); }, (d) => { d.modules.terrain.heights[7] = NaN; },
    (d) => { d.modules.zoning.zone = new Uint8Array(10); }, (d) => { d.modules.zoning.habitatId = null; }, (d) => { d.modules.animals.animals = [null]; }, (d) => { d.modules.roads.edges = {}; }, (d) => { d.modules.simulation.economy.cash = '<b>'; }];
  spoil.forEach((f, i) => { const p = park(); f(p.data); assert.throws(() => checkPark(p, 1), SaveFileError, 'case ' + i); });
  for (const v of [null, 5, [], {}, { kind: 'park' }, { kind: 'zoo', data: {} }]) assert.throws(() => checkPark(v, 1), /does not contain/);
});
await test('names', () => {
  const p = park(); p.name = '  a\u0000b\u202e' + 'c'.repeat(99); assert.match(checkPark(p, 1).name, /^a b c+$/); assert.equal(checkPark(p, 1).name.length, 60);
  p.name = { toString: 1 }; p.gameId = '<img>'; assert.equal(checkPark(p, 1).name, 'Imported park'); assert.equal(checkPark(p, 1).gameId, null);
  assert.equal(fileName('Test Ridge', 4), 'Test-Ridge-day-4.safari'); assert.equal(fileName('../../Šuma: "x"', 12), 'Šuma-x-day-12.safari'); assert.equal(fileName(undefined, 1), 'park-day-1.safari');
});

console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
