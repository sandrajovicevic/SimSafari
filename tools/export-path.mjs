// Carries a park to another computer through the real interface: change it, save, Export; then, in a browser that has
// never seen the game, Import from file and Load. The loaded park must equal the exported one, and so must its next days.
//   npm run dev            (or: vite preview, with --url)
//   node tools/export-path.mjs [--url http://127.0.0.1:5173] [--dir <dir for the file and the pictures>] [--only export|import]
// --only runs one half, for machines where the three game loads take too long in one go.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { chromium } from 'playwright';

const arg = (k, d) => { const i = process.argv.indexOf('--' + k); return i > 0 ? process.argv[i + 1] : d; };
const URL_BASE = arg('url', process.env.SIM_URL || 'http://127.0.0.1:5173'), DIR = arg('dir', path.join(os.tmpdir(), 'simsafari-export')), ONLY = arg('only', null);
fs.mkdirSync(DIR, { recursive: true });
const FILE = path.join(DIR, 'Test-Ridge-day-4.safari'), EXPECT = path.join(DIR, 'expected.json'), NAME = 'Before <i>the</i> rains';
const args = ['--use-angle=swiftshader', '--use-gl=angle', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist', '--no-sandbox'];
const exe = process.env.CHROMIUM_PATH || '/opt/pw-browsers/chromium';
const browser = await chromium.launch(fs.existsSync(exe) ? { executablePath: exe, args } : { args });

let failed = 0;
const errors = [];
const check = (name, ok, detail = '') => { if (!ok) failed++; console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${detail !== '' ? '  (' + detail + ')' : ''}`); };

/** A new browser profile: nothing stored, as on another computer. */
async function computer() {
  const context = await browser.newContext({ viewport: { width: 1280, height: 720 }, acceptDownloads: true }), page = await context.newPage();
  page.setDefaultTimeout(180000);
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text().slice(0, 300)); });
  await page.addInitScript(() => {
    /** Every value of a game as text, with what JSON cannot tell apart spelled out. */
    window.__spell = (c) => {
      const one = (k, v) => (v instanceof Map ? { map: [...v] } : v instanceof Set ? { set: [...v] } : ArrayBuffer.isView(v) ? { array: v.constructor.name, of: Array.from(v) }
        : typeof v === 'number' && (!Number.isFinite(v) || Object.is(v, -0)) ? { number: Object.is(v, -0) ? '-0' : String(v) } : v === undefined ? { undefined: true } : v);
      const out = { seed: c.seed, size: c.size, nextId: c.nextId, time: JSON.stringify(c.time) };
      for (const id in c.modules) for (const k in c.modules[id]) out[id + '.' + k] = JSON.stringify(c.modules[id][k], one);
      return out;
    };
    // animals move between any two frames, so the loaded park is caught at core:ready, before its first one
    let sim;
    Object.defineProperty(window, '__SIM__', { get: () => sim, set: (v) => { sim = v; sim.events.on('core:ready', () => { const c = sim.app.saves.collect(); window.__loaded = c && window.__spell(c); }); } });
  });
  const c = {
    page, ev: (fn, a) => page.evaluate(fn, a),
    open: () => page.goto(`${URL_BASE}/?quality=low&speed=0&tod=12&seed=1`, { waitUntil: 'domcontentloaded' }),
    ready: async () => {
      await page.waitForFunction(() => window.__SIM__?.ready === true && window.__SIM__.app.registry.modules.get('park')?.def.api.isBuilt(), null, { timeout: 900000 });
      await page.evaluate(() => { window.__m = (id) => window.__SIM__.app.registry.modules.get(id)?.def?.api; window.__days = (n) => { window.__m('simulation').runDays(n); return JSON.stringify(window.__m('simulation').getReports(n)); }; });
    },
    shot: (n) => page.screenshot({ path: path.join(DIR, n + '.png'), timeout: 180000 }),
    row: (name) => page.locator('.sv-row', { hasText: name }),
    status: (re) => page.locator('.sv p[role=status]', { hasText: re }).waitFor(),
    close: () => context.close(),
  };
  return c;
}

if (ONLY !== 'import') {
  const { page, ev, open, ready, shot, row, status, close } = await computer();
  await open(); await ready();
  await ev(() => {
    const S = window.__SIM__, m = window.__m, w = S.world, sim = m('simulation');
    S.app.setSpeed(0);
    m('terrain').raise(-300, 380, 30, 6); m('terrain').paintBiome(-240, 380, 20, 2);
    m('roads').addRoad([[-330, 330], [-270, 330]], 'gravel'); m('roads').rebuild();
    m('buildings').place('hide', -300, 345, 0.4, { force: true });
    m('zoning').paint(-200, 420, 26, 1); m('zoning').renameHabitat([...w.habitats.keys()].pop(), '<img src=x onerror="window.__hit=1">');
    sim.buyAnimals('cheetah', [...w.habitats.keys()].pop(), 2); sim.setTicketPrice(17); sim.hire('ranger', 1); sim.takeLoan(50000); sim.plant('marula', -200, 420, 20, 0.4);
    sim.startMission('pride'); sim.runDays(3);
    m('ui').setParkName('Test Ridge');
    const cars = S.app.registry.modules.get('traffic').def, an = S.app.registry.modules.get('animals').def;
    w.time.paused = false; for (let i = 0; i < 600; i++) { cars.update(0.05, i * 0.05); an.update(0.05, i * 0.05); } w.time.paused = true;
    for (const a of w.animals.values()) if (['flee', 'chase', 'stalk'].includes(a.state)) m('animals').setState(a.id, 'idle'); // a chase is not saved
    w.time.hour = 13.5; w.time.day = 4;
  });
  await page.waitForFunction(async () => (await window.__SIM__.app.saves.list()).some((r) => r.id === 'auto'));
  await page.keyboard.press('l');
  await page.locator('.sv-new input').fill(NAME);
  await page.locator('.sv-new .btn').click();
  await row(NAME).waitFor();
  check('a save name with markup is shown as text', (await page.locator('.sv i:not(.ic)').count()) === 0);
  const [file] = await Promise.all([page.waitForEvent('download'), row(NAME).getByRole('button', { name: 'Export' }).click()]);
  await file.saveAs(FILE);
  await status(/Exported as/);
  check('Export downloads a file named after the park and day', file.suggestedFilename() === path.basename(FILE), `${file.suggestedFilename()}, ${fs.statSync(FILE).size} bytes`);
  const [auto] = await Promise.all([page.waitForEvent('download'), row('Autosave').getByRole('button', { name: 'Export' }).click()]);
  await auto.saveAs(path.join(DIR, 'autosave.safari'));
  check('so does the autosave', /^.+-day-\d+\.safari$/.test(auto.suggestedFilename()), auto.suggestedFilename());
  await page.waitForTimeout(500); await shot('panel-export');
  await row(NAME).getByRole('button', { name: 'Delete' }).click(); await page.waitForTimeout(500); await shot('panel-confirm');
  const parts = await ev(async (n) => {
    const id = (await window.__SIM__.app.saves.list()).find((r) => r.name === n).id;
    const db = await new Promise((ok) => { const q = indexedDB.open('simsafari'); q.onsuccess = () => ok(q.result); });
    const data = await new Promise((ok) => { const q = db.transaction('data').objectStore('data').get(id); q.onsuccess = () => ok(q.result); });
    db.close();
    return window.__spell(data);
  }, NAME);
  fs.writeFileSync(EXPECT, JSON.stringify({ parts, onward: await ev(() => window.__days(10)) }));
  await close();
}

if (ONLY !== 'export') {
  const { page, ev, open, ready, shot, row, status, close } = await computer(), { parts, onward } = JSON.parse(fs.readFileSync(EXPECT, 'utf8'));
  await open(); await ready();
  check('a computer without saves starts straight away', !(await page.locator('#start').count()) && (await ev(async () => (await window.__SIM__.app.saves.list()).length)) === 0);
  await page.keyboard.press('l');
  const pick = async (file) => { const [dialog] = await Promise.all([page.waitForEvent('filechooser'), page.getByRole('button', { name: 'Import from file' }).click()]); await dialog.setFiles(file); };
  const bytes = fs.readFileSync(FILE), as = (buffer) => ({ name: 'broken.safari', mimeType: 'application/octet-stream', buffer });
  await pick(as(bytes.subarray(0, bytes.length >> 1)));
  await status(/damaged or incomplete/); await page.waitForTimeout(500); await shot('panel-damaged');
  await pick(as(Buffer.from('just some text'))); await status(/not a SimSafari park file/);
  const newer = Buffer.from(bytes); newer[6] = 99; await pick(as(newer)); await status(/newer version/);
  check('damaged, foreign and newer files are refused, and nothing is stored', (await ev(async () => (await window.__SIM__.app.saves.list()).length)) === 0);
  await pick(FILE); await status(/Imported/);
  check('the import is in the list as a named save', (await row(NAME).getByRole('button').allInnerTexts()).join() === 'Load,Export,Replace,Delete', (await row(NAME).innerText()).replace(/\s+/g, ' '));
  await page.waitForTimeout(500); await shot('panel-imported');
  await ev(() => { window.__old = true; });
  await row(NAME).getByRole('button', { name: 'Load' }).click();
  await page.locator('.sv-ask').getByRole('button', { name: 'Load' }).click();
  await page.waitForFunction(() => !window.__old); await ready();
  const after = await ev(() => window.__loaded), keys = [...new Set([...Object.keys(parts), ...Object.keys(after)])];
  const differ = keys.filter((k) => JSON.stringify(parts[k]) !== JSON.stringify(after[k]));
  for (const k of differ) { const a = JSON.stringify(parts[k] ?? null), b = JSON.stringify(after[k] ?? null); let i = 0; while (i < a.length && a[i] === b[i]) i++; console.log(`     ${k}: …${a.slice(Math.max(0, i - 60), i + 60)}\n     ${' '.repeat(k.length)}  …${b.slice(Math.max(0, i - 60), i + 60)}`); }
  check(`all ${keys.length} parts of the park arrive as exported`, differ.length === 0, differ.join(', '));
  check('its name too', (await page.locator('.topbar .name').innerText()) === 'Test Ridge');
  await ev(() => { const h = [...window.__SIM__.world.habitats.values()].find((q) => q.name.startsWith('<img')); Object.assign(window.__SIM__.world.selection, { kind: 'habitat', id: h.id }); window.__SIM__.events.emit('selection:changed', { kind: 'habitat', id: h.id }); });
  await page.waitForTimeout(3000); await shot('loaded');
  check('a habitat name with markup is only text', (await ev(() => window.__hit)) === undefined && (await page.locator('.sf img').count()) === 0 && (await page.locator('.sf').getByText('<img src=x').count()) > 0);
  check('the next 10 days are the same as on the first computer', onward === await ev(() => window.__days(10)));
  await open(); await page.locator('#start button').first().waitFor();
  await pick(as(bytes.subarray(0, 900))); await page.locator('#start .err', { hasText: 'damaged' }).waitFor(); await shot('start-damaged');
  await pick(FILE); await page.locator('#start p', { hasText: 'Imported' }).waitFor(); await shot('start-imported');
  const offered = (await page.locator('#start button').allInnerTexts()).map((t) => t.replace(/\s+/g, ' '));
  check('the start screen imports as well, next to the save of the same name', offered[0].startsWith(`Continue: ${NAME} (2)`) && offered.some((t) => t.startsWith(NAME + ' Day')) && offered.at(-1) === 'Start a new park', offered.join(' | '));
  check('markup is only text there too', (await page.locator('#start i').count()) === 0);
  await page.locator('#start button').first().click();
  await page.waitForFunction(() => window.__SIM__?.app.saves.start);
  check('and starts the imported park', (await ev(() => window.__SIM__.app.saves.start.info.name)) === `${NAME} (2)`);
  await close();
}

check('no console errors', errors.length === 0, errors.slice(0, 3).join(' | '));
await browser.close();
console.log(failed ? `${failed} check(s) failed` : 'all checks passed');
process.exit(failed ? 1 : 0);
