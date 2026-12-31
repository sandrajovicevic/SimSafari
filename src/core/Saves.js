// Saved games. Each module saves and restores its own state (save()/restore(data) on the module definition, see
// ARCHITECTURE §2); this file collects those parts, keeps them in the browser's IndexedDB and applies them again.
// A load always starts from a fresh page: ask for it here, the page reloads, and App.start() calls apply() once
// every module is initialised. That way no state of the previous park can leak into the loaded one.
import { pack, unpack, checkPark, fileName } from './SaveFile.js';

const DB = 'simsafari', FORMAT = 1, NEXT_KEY = 'simsafari:next';
const AUTO = 'auto', AUTO_PREV = 'auto-prev';
// restore order: ground, then what stands on it, then what is measured from both
const ORDER = ['terrain', 'roads', 'buildings', 'props', 'zoning', 'animals', 'simulation', 'traffic', 'environment', 'park', 'ui'];

const wait = (req) => new Promise((ok, fail) => { req.onsuccess = () => ok(req.result); req.onerror = () => fail(req.error); });
const finish = (tx) => new Promise((ok, fail) => { tx.oncomplete = () => ok(); tx.onerror = tx.onabort = () => fail(tx.error || new Error('the browser refused to store the game')); });

let dbPromise = null;
function openDb() {
  if (!dbPromise) {
    dbPromise = new Promise((ok, fail) => {
      const req = indexedDB.open(DB, 1);
      req.onupgradeneeded = () => { req.result.createObjectStore('info', { keyPath: 'id' }); req.result.createObjectStore('data'); };
      req.onsuccess = () => { req.result.onversionchange = () => { req.result.close(); dbPromise = null; }; ok(req.result); };
      req.onerror = () => fail(req.error);
    });
    dbPromise.catch(() => { dbPromise = null; });
  }
  return dbPromise;
}

/** Every saved game, newest first: { id, name, gameId, savedAt, day, hour, cash, animals, mission, seed, size, format }. */
export async function listSaves() {
  const db = await openDb();
  const rows = await wait(db.transaction('info').objectStore('info').getAll());
  return rows.sort((a, b) => b.savedAt - a.savedAt);
}

async function readSave(id) {
  const db = await openDb(), tx = db.transaction(['info', 'data']);
  const [info, data] = await Promise.all([wait(tx.objectStore('info').get(id)), wait(tx.objectStore('data').get(id))]);
  if (!info || !data) throw new Error('that saved game no longer exists');
  if (data.format !== FORMAT) throw new Error('that game was saved by a different version of SimSafari');
  return { info, data };
}

const parkDay = (info, data) => `${data.modules.ui?.parkName || 'My park'}, day ${info.day}`;

/** A saved game as a file for another computer or browser (core/SaveFile.js). → { blob, name }. */
export async function exportSave(id) {
  const { info, data } = await readSave(id);
  // an autosave leaves its slot, so it leaves the slot's name too
  const name = id === AUTO || id === AUTO_PREV ? parkDay(info, data) : info.name;
  return { blob: await pack({ kind: 'park', name, gameId: info.gameId, data }), name: fileName(data.modules.ui?.parkName, info.day) };
}

/** Add a park file to the saved games, always as a new one. → its info row. Nothing is stored unless the file is sound. */
export async function importSave(file) {
  const { name, gameId, data } = checkPark(await unpack(file), FORMAT);
  const rows = await listSaves(), taken = (k, v) => rows.some((r) => r[k] === v), sim = data.modules.simulation;
  let t = Date.now(), title = name;
  while (taken('id', 's' + t.toString(36))) t++;
  for (let n = 2; taken('name', title); n++) title = `${name} (${n})`;
  const info = {
    id: 's' + t.toString(36), name: title, gameId: gameId ?? 'g' + t.toString(36), savedAt: Date.now(), format: FORMAT, seed: data.seed, size: data.size,
    day: data.time.day, hour: data.time.hour, cash: sim.economy.cash, animals: data.modules.animals.animals.length, mission: sim.mission?.status === 'active' ? String(sim.mission.id) : null,
  };
  const db = await openDb(), tx = db.transaction(['info', 'data'], 'readwrite'), done = finish(tx);
  tx.objectStore('info').add(info); tx.objectStore('data').add(data, info.id);   // add, not put: never over another save
  await done;
  return info;
}

/** What the page was reloaded for: { load: id } | { fresh: true } | null. Reading it clears it. */
function takeRequest() {
  try { const v = sessionStorage.getItem(NEXT_KEY); sessionStorage.removeItem(NEXT_KEY); return v ? JSON.parse(v) : null; } catch { return null; }
}
function reloadFor(request, url) {
  sessionStorage.setItem(NEXT_KEY, JSON.stringify(request));
  if (url) window.location.href = url; else window.location.reload();
}

/**
 * Decide what this page load starts: a saved game or a new park. `ask(rows, error)` shows the start screen and resolves
 * to a save id or null (new park); it is only called when there is something to continue. → { info, data } or null.
 */
export async function chooseStart(params, ask) {
  if (params.module || params.modules || params.probe || params.noui || params.mission) return null;
  const request = takeRequest();
  if (request?.fresh) return null;
  let id = request?.load ?? null, error = null;
  for (;;) {
    if (id) { try { return await readSave(id); } catch (err) { error = `Could not load: ${err.message}.`; } }
    let rows = [];
    try { rows = await listSaves(); } catch { /* no storage (private window): there is nothing to continue */ }
    if (!rows.length && !error) return null;
    id = await ask(rows, error);
    if (!id) return null;
  }
}

export class Saves {
  constructor(app, start) {
    this.app = app;
    this.start = start;                                // { info, data } of the game being loaded, or null
    this.gameId = start?.info.gameId ?? 'g' + Date.now().toString(36);
    this.current = start && start.info.id !== AUTO && start.info.id !== AUTO_PREV ? start.info.id : null;
    this.enabled = !app.params.module && !app.params.modules && !app.params.probe && !app.params.noui && typeof indexedDB !== 'undefined';
    this.failed = null;                                // last storage error (shown in the saves panel)
    this._due = false; this._busy = false; this._begun = null; this._touched = false;
  }

  /** Called by App once the game runs: autosave at each new day and when the tab is hidden. */
  watch() {
    if (!this.enabled) return;
    const T = this.app.world.time, on = (n, f) => this.app.events.on(n, f, 'core');
    this._begun = T.day * 24 + T.hour;
    on('sim:day', () => { this._due = true; });
    on('tool:applied', () => { this._touched = true; });
    document.addEventListener('visibilitychange', () => {
      // a park that was only opened, never played, must not push out the last autosave
      if (document.visibilityState === 'hidden' && (this._touched || T.day * 24 + T.hour - this._begun > 1)) this.autosave();
    });
  }

  /** Once per frame. A day end is saved here, between frames, so a fast-forward of many days saves once. */
  update() { if (this._due && !this._busy) { this._due = false; this.autosave(); } }

  _parts() {
    const out = [];
    for (const id of ORDER) { const r = this.app.registry.modules.get(id); if (r?.status === 'ok') out.push([id, r.def]); }
    return out;
  }

  /** The whole game as one detached object, or null while a module is not ready (the park is still being built). */
  collect() {
    const { world, rig } = this.app, parts = this._parts();
    for (const [, def] of parts) if (def.canSave && !def.canSave()) return null;
    for (const [, def] of parts) def.beforeSave?.();   // finish deferred work (road meshes flatten the ground)
    const modules = {};
    for (const [id, def] of parts) if (def.save) modules[id] = def.save();
    // cloned here, not by IndexedDB: opening the database is asynchronous and the game runs on meanwhile
    return structuredClone({ format: FORMAT, seed: world.seed, size: world.size, time: { ...world.time }, nextId: world._nextId, camera: rig.getState(), modules });
  }

  /** Apply a collect() result to a freshly initialised game. → ids of the modules that failed. */
  apply(data) {
    const { world, rig, events, log } = this.app, failed = [];
    Object.assign(world.time, data.time);
    for (const [id, def] of this._parts()) {
      if (!def.restore || data.modules[id] === undefined) continue;
      try { def.restore(data.modules[id]); } catch (err) { failed.push(id); log.error(`[core] loading: "${id}" failed to restore: ${err?.message || err}`, err); }
    }
    world._nextId = data.nextId;
    if (data.camera) rig.apply(data.camera);
    events.emit('time:set', { hour: world.time.hour, day: world.time.day, silent: true });
    events.emit('view:cut');
    return failed;
  }

  async _write(id, name) {
    const data = this.collect();
    if (!data) throw new Error('the park is still being built');
    const w = this.app.world, sim = data.modules.simulation;
    const info = {
      id, name, gameId: this.gameId, savedAt: Date.now(), format: FORMAT, seed: w.seed, size: w.size,
      day: w.time.day, hour: w.time.hour, cash: w.economy.cash, animals: w.animals.size, mission: sim?.mission?.status === 'active' ? sim.mission.id : null,
    };
    const db = await openDb();
    if (id === AUTO) await this._keepOtherPark(db);
    const tx = db.transaction(['info', 'data'], 'readwrite'), done = finish(tx);
    tx.objectStore('info').put(info); tx.objectStore('data').put(data, id);
    await done;
    return info;
  }

  /** The autosave of a different park moves to the "previous park" slot instead of being overwritten. */
  async _keepOtherPark(db) {
    const tx = db.transaction(['info', 'data'], 'readwrite'), done = finish(tx), infos = tx.objectStore('info'), datas = tx.objectStore('data');
    const old = await wait(infos.get(AUTO));
    if (old && old.gameId !== this.gameId) {
      const data = await wait(datas.get(AUTO));
      infos.put({ ...old, id: AUTO_PREV, name: 'Autosave of your previous park' }); datas.put(data, AUTO_PREV);
    }
    await done;
  }

  async autosave() {
    if (!this.enabled || this._busy || !this.app.ready) return false;
    this._busy = true;
    try { await this._write(AUTO, 'Autosave'); this.failed = null; return true; } catch (err) {
      if (!this.failed) this.app.events.emit('ui:notify', { level: 'warn', title: 'Autosave is not working', text: `The park could not be saved: ${err.message}.` });
      this.failed = err.message; this.app.log.warn('[core] autosave failed: ' + err.message);
      return false;
    } finally { this._busy = false; }
  }

  list() { return listSaves(); }
  /** Save under a name; pass the id of an existing save to overwrite it. → its info row. */
  async save(name, id) {
    const info = await this._write(id || 's' + Date.now().toString(36), String(name).trim().slice(0, 60) || 'My park');
    this.current = info.id;
    return info;
  }
  async remove(id) {
    const db = await openDb(), tx = db.transaction(['info', 'data'], 'readwrite'), done = finish(tx);
    tx.objectStore('info').delete(id); tx.objectStore('data').delete(id);
    await done;
    if (this.current === id) this.current = null;
  }
  exportFile(id) { return exportSave(id); }
  importFile(file) { return importSave(file); }
  /** Reload the page into a saved game / a new park. */
  load(id) { reloadFor({ load: id }); }
  newPark() { reloadFor({ fresh: true }); }
  /** Go to another address of this game (a changed setting) and carry on with the same park. */
  async continueAt(url) {
    const known = this.failed;
    while (this._busy) await new Promise((r) => setTimeout(r, 50));
    if (await this.autosave()) reloadFor({ load: AUTO }, url);
    else if (known) window.location.href = url;   // the player was told, and chose it again
    else this.app.events.emit('ui:notify', { level: 'warn', text: 'The park could not be saved, so the page was not reloaded. Choose it again to start a new park with this setting.' });
  }
}
