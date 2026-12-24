// Saves, loads and continues the real game through its own interface, and proves nothing is lost on the way: the loaded
// park must equal the saved one, and the days after loading must equal the days of the park that was never interrupted.
//   npm run dev            (or: vite preview, with --url)
//   node tools/save-path.mjs [--url http://127.0.0.1:5173] [--shots <dir>]
import fs from 'node:fs';
import path from 'node:path';
import { chromium } from 'playwright';

const arg = (k, d) => { const i = process.argv.indexOf('--' + k); return i > 0 ? process.argv[i + 1] : d; };
const URL_BASE = arg('url', process.env.SIM_URL || 'http://127.0.0.1:5173'), SHOTS = arg('shots', null);
const args = ['--use-angle=swiftshader', '--use-gl=angle', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist', '--no-sandbox'];
const exe = process.env.CHROMIUM_PATH || '/opt/pw-browsers/chromium';
const browser = await chromium.launch(fs.existsSync(exe) ? { executablePath: exe, args } : { args });
const page = await browser.newPage({ viewport: { width: 1280, height: 720 } });
page.setDefaultTimeout(180000);
const errors = [];
page.on('pageerror', (e) => errors.push(e.message));
page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text().slice(0, 300)); });

let failed = 0;
const check = (name, ok, detail = '') => { if (!ok) failed++; console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${detail !== '' ? '  (' + detail + ')' : ''}`); };
const ev = (fn, a) => page.evaluate(fn, a);
const shot = async (n) => { if (SHOTS) { fs.mkdirSync(SHOTS, { recursive: true }); await page.screenshot({ path: path.join(SHOTS, n + '.png'), timeout: 180000 }); } };
const ready = () => page.waitForFunction(() => window.__SIM__?.ready === true && window.__SIM__.app.registry.modules.get('park')?.def.api.isBuilt(), null, { timeout: 900000 });
const open = () => page.goto(`${URL_BASE}/?quality=low&speed=0&tod=12&seed=1`, { waitUntil: 'domcontentloaded' });
const tools = () => ev(() => {
  window.__m = (id) => window.__SIM__.app.registry.modules.get(id)?.def?.api;
  window.__days = (n) => { window.__m('simulation').runDays(n); return JSON.stringify(window.__m('simulation').getReports(n)); };
});

// Trucks and animals keep moving between any two frames, so both sides are caught exactly: the stored game itself, and
// the loaded park at core:ready, before its first frame.
await page.addInitScript(() => {
  /** Every value of a game as text, with typed arrays, Maps and Sets spelled out. */
  window.__spell = (c) => {
    const one = (k, v) => (v instanceof Map ? { map: [...v] } : v instanceof Set ? { set: [...v] } : ArrayBuffer.isView(v) ? { array: Array.from(v) } : v === Infinity ? 'Infinity' : v);
    const out = { nextId: c.nextId, time: c.time };
    for (const id in c.modules) for (const k in c.modules[id]) out[id + '.' + k] = JSON.stringify(c.modules[id][k], one);
    return out;
  };
  let sim;
  Object.defineProperty(window, '__SIM__', { get: () => sim, set: (v) => { sim = v; sim.events.on('core:ready', () => { const c = sim.app.saves.collect(); window.__loaded = c && window.__spell(c); }); } });
});
const stored = (name) => ev(async (n) => {
  const row = (await window.__SIM__.app.saves.list()).find((r) => r.name === n);
  const db = await new Promise((ok) => { const q = indexedDB.open('simsafari'); q.onsuccess = () => ok(q.result); });
  const data = await new Promise((ok) => { const q = db.transaction('data').objectStore('data').get(row.id); q.onsuccess = () => ok(q.result); });
  db.close();
  return window.__spell(data);
}, name);

await open(); await ready(); await tools();
check('a browser without saves starts straight away', !(await page.locator('#start').count()));

// ---- change something in every part of the park
await ev(() => {
  const S = window.__SIM__, m = window.__m, w = S.world, sim = m('simulation');
  m('tools'); S.app.setSpeed(0);
  m('terrain').raise(-300, 380, 30, 6); m('terrain').paintBiome(-240, 380, 20, 2);
  m('roads').addRoad([[-330, 330], [-270, 330]], 'gravel'); m('roads').rebuild();
  m('buildings').place('hide', -300, 345, 0.4, { force: true });
  const lodge = [...w.buildings.values()].find((b) => b.type === 'tent'); S.events.emit('fire:building', { id: lodge.id, type: lodge.type, x: lodge.x, z: lodge.z, rebuildCost: 900 });
  m('zoning').paint(-200, 420, 26, 1); m('zoning').renameHabitat([...w.habitats.keys()].pop(), 'My corner');
  m('simulation').buyAnimals('cheetah', [...w.habitats.keys()].pop(), 2);
  sim.setTicketPrice(17); sim.hire('ranger', 1); sim.takeLoan(50000); sim.plant('marula', -200, 420, 20, 0.4);
  sim.placeSaltLick([...w.animals.values()][0].x, [...w.animals.values()][0].z);
  sim.startMission('pride'); sim.runDays(3); sim.injectEvent('drought', { strength: 0.5, duration: 6 });
  m('ui').setParkName('Test Ridge');
  const def = S.app.registry.modules.get('traffic').def, an = S.app.registry.modules.get('animals').def;
  w.time.paused = false; for (let i = 0; i < 900; i++) { def.update(0.05, i * 0.05); an.update(0.05, i * 0.05); } w.time.paused = true;
  // a chase in progress is the one thing a save does not carry on: the animals look up and decide again
  for (const a of w.animals.values()) if (['flee', 'chase', 'stalk'].includes(a.state)) m('animals').setState(a.id, 'idle');
  w.time.hour = 13.5; w.time.day = 4;
});

// ---- save through the panel
await page.keyboard.press('l');
await page.locator('.sv-new input').fill('Before the rains');
await page.locator('.sv-new .btn').click();
await page.locator('.sv-row b', { hasText: 'Before the rains' }).waitFor();
await shot('panel');
const before = await stored('Before the rains');
const onward = await ev(() => window.__days(10));
await page.waitForFunction(async () => (await window.__SIM__.app.saves.list()).some((r) => r.id === 'auto'));
check('the end of a day saves the park by itself', true);

// ---- load it back
await page.locator('.sv-row', { hasText: 'Before the rains' }).locator('.btn', { hasText: 'Load' }).click();
await page.locator('.sv-ask .btn', { hasText: 'Load' }).click();
await page.waitForFunction(() => !window.__days); await ready(); await tools();
check('loading goes straight into the park', !(await page.locator('#start').count()));
const after = await ev(() => window.__loaded);
const differ = Object.keys(before).filter((k) => JSON.stringify(before[k]) !== JSON.stringify(after[k]));
for (const k of differ) { const a = JSON.stringify(before[k]), b = JSON.stringify(after[k] ?? null); let i = 0; while (i < a.length && a[i] === b[i]) i++; console.log(`     ${k}: …${a.slice(Math.max(0, i - 60), i + 60)}\n     ${' '.repeat(k.length)}  …${b.slice(Math.max(0, i - 60), i + 60)}`); }
check(`all ${Object.keys(before).length} parts of the park come back as saved`, differ.length === 0, differ.join(', '));
check('its name too', (await page.locator('.topbar .name').innerText()) === 'Test Ridge');
await page.waitForTimeout(3000); await shot('loaded');
const onward2 = await ev(() => window.__days(10));
check('the next 10 days are the same as without the interruption', onward === onward2);

// ---- come back another day
await page.waitForFunction(async () => (await window.__SIM__.app.saves.list()).find((r) => r.id === 'auto')?.savedAt > Date.now() - 60000);
await open();
await page.locator('#start button').first().waitFor();
await shot('start');
const offered = await page.locator('#start button').allInnerTexts();
check('the start screen offers to continue, the other saves and a new park', /^Continue: Autosave/.test(offered[0]) && offered.some((t) => /Before the rains/.test(t)) && /new park/i.test(offered.at(-1)), offered.map((t) => t.replace(/\s+/g, ' ')).join(' | '));
await page.locator('#start button').last().click();
await ready(); await tools();
check('a new park is the opening one', await ev(() => window.__SIM__.world.time.day === 1 && window.__m('simulation').getManagement().loans === 0));
await ev(() => window.__days(1));
await page.waitForFunction(async () => (await window.__SIM__.app.saves.list()).some((r) => r.id === 'auto-prev'));
check('and its autosave keeps the previous park', true);
await page.keyboard.press('l');
await page.locator('.sv-row', { hasText: 'Before the rains' }).locator('.btn', { hasText: 'Delete' }).click();
await page.locator('.sv-ask .btn', { hasText: 'Delete' }).click();
await page.waitForFunction(async () => (await window.__SIM__.app.saves.list()).length === 2);
check('a save can be deleted', true);

// ---- the two saves a player does not ask for
await ev(() => {
  const S = window.__SIM__; S.world.economy.cash = 123456; S.events.emit('tool:applied', { tool: 'test' });
  Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'hidden' });
  document.dispatchEvent(new Event('visibilitychange'));
  delete document.visibilityState;
});
await page.waitForFunction(async () => (await window.__SIM__.app.saves.list()).find((r) => r.id === 'auto').cash === 123456);
check('leaving the tab saves the park', true);
await ev(() => { window.__SIM__.world.economy.cash = 98765; });
await page.keyboard.press('Escape'); await page.keyboard.press('o');
await page.locator('.settings .seg button', { hasText: 'Medium' }).click();
await page.waitForFunction(() => !window.__days); await ready();
check('changing the graphics quality carries on with the same park', await ev(() => window.__SIM__.world.economy.cash === 98765 && window.__SIM__.params.quality === 'medium'));

check('no console errors', errors.length === 0, errors.slice(0, 3).join(' | '));
await browser.close();
console.log(failed ? `${failed} check(s) failed` : 'all checks passed');
process.exit(failed ? 1 : 0);
