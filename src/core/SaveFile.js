// The .safari file: one saved park as a file a player can carry to another computer. No game state and no DOM in here,
// so tools/save-file.test.mjs runs it in plain node. Layout:
//   "SAFARI" · u16 container version · gzip of ( u32 length of the JSON · JSON · the raw bytes of every typed array )
// The first 8 bytes stay outside the gzip, so a file from a newer game can say so instead of looking damaged.
// The JSON is the game's own structure. What JSON cannot hold is an object whose only key is "$":
//   "nan" "inf" "-inf" "-0" "undef" "hole" · ["ref", n] the n-th object already read (objects are numbered as they open)
//   ["map", [k, v, …]] · ["set", [v, …]] · ["bytes", type, buffer, offset, length] · ["obj", [k, v, …]] an object with a "$" key
// Numbers are little-endian, as on every computer a browser runs on.
// A file is untrusted: it is parsed, never evaluated, and nothing is allocated from a size it merely claims.
export const FILE_VERSION = 1, FILE_EXT = '.safari';
const MAGIC = [83, 65, 70, 65, 82, 73];                // "SAFARI"
const MAX_FILE = 48 * 2 ** 20, MAX_UNPACKED = 64 * 2 ** 20;   // a park is about 2 MB, 5 MB unpacked
const MAX_DEPTH = 200;
const TYPES = { Int8Array, Uint8Array, Uint8ClampedArray, Int16Array, Uint16Array, Int32Array, Uint32Array, Float32Array, Float64Array };
// a key that reaches an object's prototype has no business in a saved game
const BAD_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

/** Messages end up in front of the player, after "That did not work: ". */
export class SaveFileError extends Error {}
const fail = (text) => { throw new SaveFileError(text); };
const damaged = () => fail('this park file is damaged or incomplete. Copy it again, or export the park again');
const need = (ok) => { if (!ok) damaged(); };
const count = (n) => Number.isSafeInteger(n) && n >= 0;

// ---------- structure ⇄ JSON ----------

function flatten(root) {
  const seen = new Map(), buffers = new Map();
  const tag = (v) => ({ $: v });
  const walk = (v, depth) => {
    if (v === null || typeof v === 'string' || typeof v === 'boolean') return v;
    if (v === undefined) return tag('undef');
    if (typeof v === 'number') return Number.isNaN(v) ? tag('nan') : v === Infinity ? tag('inf') : v === -Infinity ? tag('-inf') : Object.is(v, -0) ? tag('-0') : v;
    if (typeof v !== 'object' || depth > MAX_DEPTH) throw new Error(`a saved game cannot hold a ${depth > MAX_DEPTH ? 'structure this deep' : typeof v}`);
    if (seen.has(v)) return tag(['ref', seen.get(v)]);
    seen.set(v, seen.size);
    if (Array.isArray(v)) {
      const out = new Array(v.length);
      for (let i = 0; i < v.length; i++) out[i] = i in v ? walk(v[i], depth + 1) : tag('hole');
      return out;
    }
    const each = (list) => { const out = []; for (const x of list) out.push(walk(x, depth + 1)); return out; };
    if (v instanceof Map) return tag(['map', each([...v].flat())]);
    if (v instanceof Set) return tag(['set', each(v)]);
    if (ArrayBuffer.isView(v)) {
      const type = Object.prototype.toString.call(v).slice(8, -1);
      if (!Object.hasOwn(TYPES, type)) throw new Error(`a saved game cannot hold a ${type}`);
      if (!buffers.has(v.buffer)) buffers.set(v.buffer, buffers.size);
      return tag(['bytes', type, buffers.get(v.buffer), v.byteOffset, v.length]);
    }
    const proto = Object.getPrototypeOf(v), keys = Object.keys(v);
    // by name, not identity: a game read from storage may come from another realm
    if (proto !== null && Object.getPrototypeOf(proto) !== null) throw new Error(`a saved game cannot hold a ${proto.constructor?.name}`);
    if (keys.some((k) => BAD_KEYS.has(k))) throw new Error('a saved game cannot hold that name');
    if (keys.includes('$')) return tag(['obj', each(Object.entries(v).flat())]);
    const out = {};
    for (const k of keys) out[k] = walk(v[k], depth + 1);
    return out;
  };
  const tree = walk(root, 0);
  return { tree, buffers: [...buffers.keys()] };
}

function rebuild(tree, buffers) {
  const nodes = [];
  const open = (o) => { nodes.push(o); return o; };
  const set = (o, k, v) => { need(typeof k === 'string' && !BAD_KEYS.has(k)); o[k] = v; };
  const walk = (v, depth) => {
    need(depth <= MAX_DEPTH);
    if (v === null || typeof v !== 'object') return v;
    if (Array.isArray(v)) {
      const out = open([]);
      out.length = v.length;
      for (let i = 0; i < v.length; i++) if (v[i]?.$ !== 'hole') out[i] = walk(v[i], depth + 1);
      return out;
    }
    if (!Object.hasOwn(v, '$')) {
      const out = open({});
      for (const k of Object.keys(v)) set(out, k, walk(v[k], depth + 1));
      return out;
    }
    const t = v.$;
    if (t === 'nan') return NaN; if (t === 'inf') return Infinity; if (t === '-inf') return -Infinity; if (t === '-0') return -0; if (t === 'undef') return undefined;
    need(Array.isArray(t));
    const [kind, a, b, c, d] = t;
    if (kind === 'ref') { need(count(a) && a < nodes.length); return nodes[a]; }
    if (kind === 'bytes') {
      const T = Object.hasOwn(TYPES, a) ? TYPES[a] : damaged();
      need(count(b) && b < buffers.length && count(c) && count(d) && c % T.BYTES_PER_ELEMENT === 0 && c + d * T.BYTES_PER_ELEMENT <= buffers[b].byteLength);
      return open(new T(buffers[b], c, d));
    }
    need(Array.isArray(a));
    if (kind === 'set') { const out = open(new Set()); for (const x of a) out.add(walk(x, depth + 1)); return out; }
    need(a.length % 2 === 0);
    if (kind === 'map') { const out = open(new Map()); for (let i = 0; i < a.length; i += 2) { const k = walk(a[i], depth + 1); out.set(k, walk(a[i + 1], depth + 1)); } return out; }
    need(kind === 'obj');
    const out = open({});
    for (let i = 0; i < a.length; i += 2) set(out, a[i], walk(a[i + 1], depth + 1));
    return out;
  };
  return walk(tree, 0);
}

// ---------- structure ⇄ file ----------

const canZip = () => { if (typeof CompressionStream === 'undefined' || typeof DecompressionStream === 'undefined') fail('this browser is too old for park files. Update it, or use another one'); };

/** Any structured-cloneable value made of plain data → Blob. */
export async function pack(value) {
  canZip();
  const { tree, buffers } = flatten(value);
  const json = new TextEncoder().encode(JSON.stringify({ buffers: buffers.map((b) => b.byteLength), root: tree }));
  const head = new Uint8Array(8), size = new Uint8Array(4);
  head.set(MAGIC); new DataView(head.buffer).setUint16(6, FILE_VERSION, true);
  new DataView(size.buffer).setUint32(0, json.length, true);
  const body = new Blob([size, json, ...buffers]).stream().pipeThrough(new CompressionStream('gzip'));
  return new Blob([head, await new Response(body).blob()], { type: 'application/octet-stream' });
}

/** The unpacked body. It stops at the limit, so a small file cannot unpack into all of the memory. */
async function gunzip(blob) {
  const reader = blob.stream().pipeThrough(new DecompressionStream('gzip')).getReader(), parts = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.length;
    if (total > MAX_UNPACKED) { reader.cancel().catch(() => {}); fail('this file is far too large to be a SimSafari park'); }
    parts.push(value);
  }
  const out = new Uint8Array(total);
  let at = 0;
  for (const p of parts) { out.set(p, at); at += p.length; }
  return out;
}

/** Blob/File → what pack() was given. Throws a SaveFileError in plain words. */
export async function unpack(blob) {
  canZip();
  if (!blob.size) fail('this file is empty');
  const head = new Uint8Array(await blob.slice(0, 8).arrayBuffer());
  if (!MAGIC.every((c, i) => i >= head.length || head[i] === c)) fail('this is not a SimSafari park file');
  need(head.length === 8);
  if (blob.size > MAX_FILE) fail('this file is far too large to be a SimSafari park');
  const version = new DataView(head.buffer).getUint16(6, true);
  if (version > FILE_VERSION) fail('this park file comes from a newer version of SimSafari. Update the game here and try again');
  need(version === FILE_VERSION);
  try {
    const body = await gunzip(blob.slice(8));
    need(body.length >= 4);
    const end = 4 + new DataView(body.buffer).getUint32(0, true);
    need(end <= body.length);
    const { buffers: sizes, root } = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(body.subarray(4, end)));
    need(Array.isArray(sizes) && sizes.every(count) && sizes.reduce((a, b) => a + b, end) === body.length);
    let at = end;
    return rebuild(root, sizes.map((n) => body.buffer.slice(at, at += n)));
  } catch (err) {
    if (err instanceof SaveFileError) throw err;
    return damaged();                                  // cut-off gzip, broken JSON, too deep: all one thing to the player
  }
}

// ---------- what a park file must contain ----------

const isObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v) && !ArrayBuffer.isView(v) && !(v instanceof Map) && !(v instanceof Set);
const text = (v, max) => (typeof v === 'string' ? v.replace(/[\p{Cc}\p{Bidi_Control}]+/gu, ' ').trim().slice(0, max) : '');

/** File name for a park: "Test-Ridge-day-4.safari". */
export const fileName = (park, day) => `${text(park, 60).replace(/[^\p{L}\p{N}]+/gu, '-').replace(/^-+|-+$/g, '') || 'park'}-day-${day}${FILE_EXT}`;

/** Checks the contents of an unpacked file before anything is stored. → { name, gameId, data }, or throws. */
export function checkPark(file, format) {
  if (!isObject(file) || file.kind !== 'park' || !isObject(file.data)) fail('this file does not contain a SimSafari park');
  const data = file.data;
  if (Number.isInteger(data.format) && data.format > format) fail('this park was saved by a newer version of SimSafari. Update the game here and try again');
  if (data.format !== format) fail('this park was saved by an old version of SimSafari that this one cannot read');
  const { time, modules: m } = data;
  need(Number.isFinite(data.seed) && Number.isInteger(data.size) && data.size >= 256 && data.size <= 4096 && data.size % 4 === 0);
  need(isObject(time) && Number.isSafeInteger(time.day) && time.day >= 1 && Number.isFinite(time.hour) && time.hour >= 0 && time.hour <= 24);
  need(Number.isFinite(time.speed) && time.speed >= 0 && typeof time.paused === 'boolean' && count(data.nextId));
  need(isObject(m) && ['terrain', 'roads', 'buildings', 'props', 'zoning', 'animals', 'simulation'].every((id) => isObject(m[id])));
  // the grids of core/World.js: a shorter one would be copied without a word and leave half of the map as it was
  const ground = 513 * 513, cells = (data.size / 4) ** 2;
  need(m.terrain.heights instanceof Float32Array && m.terrain.heights.length === ground && m.terrain.heights.every(Number.isFinite));
  for (const [grid, T, n] of [[m.terrain.biome, Uint8Array, ground], [m.terrain.painted, Uint8Array, ground], [m.zoning.zone, Uint8Array, cells], [m.zoning.habitatId, Uint16Array, cells]]) need(grid instanceof T && grid.length === n);
  need([m.roads.nodes, m.roads.edges, m.buildings.list, m.props.items, m.zoning.habitats, m.animals.animals, m.animals.herds].every((l) => Array.isArray(l) && l.every(isObject)));
  need(isObject(m.simulation.economy) && Number.isFinite(m.simulation.economy.cash));
  return { name: text(file.name, 60) || 'Imported park', gameId: /^[a-z0-9]{1,40}$/i.test(file.gameId) ? file.gameId : null, data };
}
