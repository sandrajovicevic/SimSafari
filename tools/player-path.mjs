// Plays the full game the way a person does: real key presses, button clicks and mouse clicks on the map, then checks
// money, animals and panels. The fidelity scenarios call module APIs directly, so they never noticed a dead button.
//   npm run dev            (or: vite preview, with --url)
//   node tools/player-path.mjs [--url http://127.0.0.1:5173] [--shots <dir>]
import fs from 'node:fs';
import path from 'node:path';
import { chromium } from 'playwright';

const arg = (k, d) => { const i = process.argv.indexOf('--' + k); return i > 0 ? process.argv[i + 1] : d; };
const URL_BASE = arg('url', process.env.SIM_URL || 'http://127.0.0.1:5173'), SHOTS = arg('shots', null);
const args = ['--use-angle=swiftshader', '--use-gl=angle', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist', '--no-sandbox'];
const exe = process.env.CHROMIUM_PATH || '/opt/pw-browsers/chromium';
const browser = await chromium.launch(fs.existsSync(exe) ? { executablePath: exe, args } : { args });
const page = await browser.newPage({ viewport: { width: 1280, height: 720 } });
page.setDefaultTimeout(120000);
const errors = [];
page.on('pageerror', (e) => errors.push(e.message));
page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text().slice(0, 300)); });

let failed = 0;
const check = (name, ok, detail = '') => { if (!ok) failed++; console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${detail !== '' ? '  (' + detail + ')' : ''}`); };
const near = (a, b, tol = 1) => Math.abs(a - b) <= tol;
const ev = (fn, a) => page.evaluate(fn, a);
const frames = (n = 2) => ev((k) => new Promise((r) => { let i = 0; const f = () => (++i > k ? r() : requestAnimationFrame(f)); requestAnimationFrame(f); }), n);
const cash = () => ev(() => window.__SIM__.world.economy.cash);
const shot = async (n) => { if (SHOTS) { fs.mkdirSync(SHOTS, { recursive: true }); await frames(4); await page.screenshot({ path: path.join(SHOTS, n + '.png'), timeout: 180000 }); } };
/** Bring a map point to a part of the screen no panel covers, then click it with the mouse. */
async function aim(x, z, dist = 60) {
  const at = await ev(([X, Z, d]) => {
    const S = window.__SIM__, r = S.app.rig, v = S.app.camera.position.clone();
    for (const side of [0.35, -0.3, 0.2, 0]) for (const down of [0.25, 0.1, 0.35]) {
      S.lookAt(X + d * side, Z + d * down, d, 60, 0); r.update(0); S.app.camera.updateMatrixWorld();
      v.set(X, S.world.getHeight(X, Z), Z).project(S.app.camera);
      const x = (v.x + 1) * 640, y = (1 - v.y) * 360;
      if (document.elementFromPoint(x, y)?.tagName === 'CANVAS') return { x, y };
    }
    return null;
  }, [x, z, dist]);
  if (!at) throw new Error(`no free piece of map on screen for ${x}, ${z}`);
  await page.mouse.move(at.x, at.y + 1); await page.mouse.move(at.x, at.y);
  await frames(2);
  return at;
}
async function clickMap(x, z, dist) { await aim(x, z, dist); await page.mouse.down(); await page.mouse.up(); await frames(1); }
/** Open a toolbar category with its number key (the key also closes it) and return one of its cards. */
async function openCard(key, re) {
  if (!(await card(re).count())) await page.keyboard.press(key);
  return card(re);
}
const card = (re) => page.locator('.tb-items .card').filter({ hasText: re }).first();

const t0 = Date.now();
await page.goto(`${URL_BASE}/?seed=1&quality=low&speed=0&tod=12`, { waitUntil: 'domcontentloaded' });
await page.waitForFunction(() => window.__SIM__?.ready === true, null, { timeout: 900000 });
await ev(() => {
  const m = (id) => window.__SIM__.app.registry.modules.get(id)?.def?.api;
  window.__T = { m, hab: (name) => { const w = window.__SIM__.world, h = [...w.habitats.values()].find((q) => q.name === name), g = w.grid;
    // a cell with only habitat, and no animal or building, around it
    for (let k = Math.floor(h.cells.length / 2); k < h.cells.length; k++) { const i = h.cells[k], p = w.cellCenter(i % g.res, Math.floor(i / g.res)); let ok = true;
      for (const [dx, dz] of [[8, 0], [-8, 0], [0, 8], [0, -8]]) if (g.habitatId[w.cellAt(p.x + dx, p.z + dz).index] !== h.id) ok = false;
      for (const a of w.animals.values()) if (Math.hypot(a.x - p.x, a.z - p.z) < 6) ok = false;
      if (ok) return { x: p.x, z: p.z, id: h.id }; }
    return null; } };
});
console.log(`game ready in ${((Date.now() - t0) / 1000).toFixed(0)} s`);

// ---- buying, selling, moving animals
await page.keyboard.press('5');
const rhino = card(/rhino/i);
const text = await rhino.innerText();
check('rhino card shows the price the game charges', /\$15,000/.test(text), text.replace(/\s+/g, ' '));
check('every top-bar button is on screen', await page.locator('.tb-btns .btn').last().evaluate((n) => n.getBoundingClientRect().right <= innerWidth));
check('card names are light on dark', await rhino.locator('.card-n').evaluate((n) => Math.min(...getComputedStyle(n).color.match(/\d+/g).slice(0, 3).map(Number)) > 150));
await shot('animals');
await rhino.click();
const plains = await ev(() => window.__T.hab('Plains')), n0 = await ev(() => window.__SIM__.world.animals.size);
let c = await cash();
await clickMap(plains.x, plains.z);
check('a click releases one rhino', await ev(() => window.__SIM__.world.animals.size) === n0 + 1);
check('and charges $15,000', near(c - await cash(), 15000), c - await cash());
await page.keyboard.press('Escape'); await page.keyboard.press('Escape');
const bought = await ev(() => [...window.__SIM__.world.animals.keys()].pop());
await ev((id) => window.__T.m('tools').select('animal', id), bought); await frames(2);
c = await cash();
await page.locator('.side .btn', { hasText: 'Sell' }).click(); await frames(1);
check('Sell removes the animal', !(await ev((id) => window.__SIM__.world.animals.has(id), bought)));
check('and pays 60% of the price', near(await cash() - c, 9000), await cash() - c);
await page.keyboard.press('Control+z'); await frames(1);
check('undo brings the animal back and takes the money back', near(await cash(), c) && await ev(() => window.__SIM__.world.animals.size) === n0 + 1);

const zebra = await ev(() => [...window.__SIM__.world.animals.values()].find((a) => a.species === 'zebra').id);
const wood = await ev(() => window.__T.hab('Acacia Woodland'));
await ev((id) => window.__T.m('tools').select('animal', id), zebra); await frames(2);
await page.locator('.side .btn', { hasText: 'Relocate' }).click();
await clickMap(wood.x, wood.z);
const at = await ev((id) => { const w = window.__SIM__.world, a = w.animals.get(id); return w.grid.habitatId[w.cellAt(a.x, a.z).index]; }, zebra);
check('Relocate moves the same animal to the clicked habitat', at === wood.id, `habitat ${at}`);

// ---- speed: a day lasts 8 minutes at 1x
const pace = [];
for (let i = 0; i < 4; i++) { await page.locator('.speed button').nth(i).click(); pace.push(await ev(() => window.__SIM__.world.time.speed)); }
await page.keyboard.press('Comma'); pace.push(await ev(() => window.__SIM__.world.time.speed));
await page.locator('.speed button').first().click();
check('the speed buttons and keys give 1x, 3x and 10x', [0, 0.05, 0.15, 0.5, 0.15].every((v, i) => near(pace[i], v, 1e-6)), pace.join(' '));

// ---- management panel
await page.keyboard.press('Escape'); await page.keyboard.press('Escape');
await page.keyboard.press('p');
const set = (sel, v) => page.locator(sel).evaluate((n, x) => { n.value = x; n.dispatchEvent(new Event('input', { bubbles: true })); }, String(v));
const mg = () => ev(() => window.__T.m('simulation').getManagement());
const m0 = await mg();
check('the management panel shows no stray values', !/null|undefined|NaN/.test(await page.locator('.mg').innerText()));
await shot('manage');
await set('.mg [data-row=ticket] input', 22);
await page.locator('.mg [data-role=keeper] button[aria-label="Hire one"]').click();
await page.locator('.mg [data-role=ranger] button[aria-label="Let one go"]').click();
await set('.mg [data-role=guide] input', 120);
const m1 = await mg();
check('ticket price slider', m1.ticketPrice === 22, m1.ticketPrice);
check('hire and let go', m1.staff.keeper.n === m0.staff.keeper.n + 1 && m1.staff.ranger.n === m0.staff.ranger.n - 1);
check('wage slider', m1.staff.guide.wage === 120, m1.staff.guide.wage);
c = await cash();
await page.locator('.mg .btn', { hasText: 'Borrow' }).click();
check('borrowing adds $50,000', near(await cash() - c, 50000) && (await mg()).loans === 50000);
await page.locator('.mg .btn', { hasText: 'Repay' }).click();
check('repaying takes it off again', near(await cash(), c) && (await mg()).loans === 0);

// ---- bankruptcy can be survived
await ev(() => { const w = window.__SIM__.world, s = window.__T.m('simulation'); w.economy.cash = -120000; s.markStart(); s.runDays(6); });
check('five days deep in debt closes the park', (await mg()).bankrupt);
await page.keyboard.press('p'); if (!(await page.locator('.mg').count())) await page.keyboard.press('p');
for (let i = 0; i < 8; i++) await page.locator('.mg .btn', { hasText: 'Borrow' }).click();
await ev(() => window.__T.m('simulation').runDays(1));
check('a loan that covers the debt reopens it', !(await mg()).bankrupt);
await ev(() => window.__T.m('simulation').runDays(2));
check('and visitors come back', (await ev(() => window.__T.m('simulation').getReport().visitors)) > 20, await ev(() => window.__T.m('simulation').getReport().visitors));
await page.keyboard.press('Escape'); await page.keyboard.press('Escape');

// ---- roads, bulldozer, terrain
await ev(() => { window.__SIM__.world.economy.cash = 400000; });
await (await openCard('2', /dirt/i)).click();
const open = await ev(() => { const w = window.__SIM__.world; for (let x = -300; x < 300; x += 20) for (let z = 330; z < 460; z += 20) { let ok = !window.__T.m('roads').nearestEdge(x + 15, z, 60) && !w.isWater(x, z) && !w.isWater(x + 30, z); if (ok) return { x, z }; } return null; });
c = await cash();
const pill = () => page.locator('.active-tool-pill.pe').innerText();
await clickMap(open.x, open.z); await page.waitForTimeout(400); await clickMap(open.x + 30, open.z); await frames(2);
const quoteText = await pill(), quoted = Number(quoteText.match(/\$([\d,]+)/)?.[1].replace(/,/g, ''));
check('while drawing, the length, price and how to finish are shown', /\d+ m/.test(quoteText) && /enter/i.test(quoteText), quoteText.replace(/\s+/g, ' '));
await page.keyboard.press('Enter'); await frames(2);
check('30 m of dirt road costs $40 a metre', near(c - await cash(), 1200, 60), c - await cash());
check('and exactly what was quoted', near(c - await cash(), quoted), quoted);
await page.keyboard.press('Escape');
await (await openCard('2', /bulldoze/i)).click();
const tent = await ev(() => [...window.__SIM__.world.buildings.values()].filter((b) => b.type === 'tent').map((b) => ({ id: b.id, x: b.x, z: b.z })).pop());
c = await cash();
await clickMap(tent.x, tent.z);
check('the bulldozer removes a building and refunds half', !(await ev((id) => window.__SIM__.world.buildings.has(id), tent.id)) && near(await cash() - c, 6500), await cash() - c);
await page.keyboard.press('Escape');
await (await openCard('1', /flatten/i)).click();
c = await cash();
await aim(open.x, open.z + 25);
await page.mouse.down(); await frames(6); await page.mouse.up(); await frames(2);
const flat = c - await cash();
check('flattening is charged by area, not by how long it takes', flat > 100 && flat < 400, flat);
await page.keyboard.press('Escape');

// ---- panels, selection and undo
await ev(() => { window.__SIM__.world.economy.cash = 400000; });
const pick = (kind, id) => ev(([k, i]) => window.__T.m('tools').select(k, i), [kind, id]);
const lodge = await ev(() => [...window.__SIM__.world.buildings.values()].find((b) => b.type === 'lodge').id);
await pick('building', lodge); await frames(2);
check('the building panel shows the upkeep the park pays', /\$1,850/.test(await page.locator('.side').innerText()));
await page.locator('.side button[data-tip="Close"], .side .btn.ghost').first().click(); await frames(1);
await page.keyboard.press('Delete'); await page.keyboard.press('Delete'); await frames(1);
check('a building whose panel was closed is not demolished by Delete', await ev((id) => window.__SIM__.world.buildings.has(id) && !window.__SIM__.world.selection.id, lodge));

const roadCount = () => ev(() => window.__T.m('roads').edges().size), edges0 = await roadCount();
c = await cash();
const track = await ev(({ x, z }) => { const T = window.__T.m('tools'); T.activate('road', { kind: 'dirt', bulldoze: false }); return [[x, z + 40], [x + 60, z + 40], [x + 30, z + 40], [x + 30, z + 80]]; }, open);
for (const [a, b] of [[0, 1], [2, 3]]) { await clickMap(...track[a]); await page.waitForTimeout(400); await clickMap(...track[b]); await page.keyboard.press('Enter'); await frames(3); }
const edges1 = await roadCount();
await page.keyboard.press('Escape');
await page.keyboard.press('Control+z'); await frames(2); await page.keyboard.press('Control+z'); await frames(2);
check('undoing a road and its branch removes both and returns the money', edges1 >= edges0 + 3 && await roadCount() === edges0 && near(await cash(), c, 2), `${edges0} → ${edges1} → ${await roadCount()} roads, ${Math.round(await cash() - c)}`);

const gravel = await ev(() => [...window.__T.m('roads').edges().values()].find((e) => e.kind === 'gravel').id);
await pick('road', gravel); await frames(2);
const upgrade = page.locator('.side .btn', { hasText: 'Upgrade' }), upText = await upgrade.innerText();
c = await cash(); await upgrade.click(); await frames(3);
check('Upgrade paves the road in place for the price on the button', await ev((id) => window.__T.m('roads').getEdge(id)?.kind, gravel) === 'paved' && near(c - await cash(), Number(upText.match(/\$([\d,]+)/)[1].replace(/,/g, '')), 1), upText);
await page.keyboard.press('Escape');

await (await openCard('1', /^raise/i)).click();
await (await openCard('7', /Habitat quality/)).click();
const h0 = await ev(({ x, z }) => window.__SIM__.world.getHeight(x, z), open);
await clickMap(open.x, open.z); await frames(3);
check('with an overlay chosen, a click no longer raises the ground', await ev(({ x, z }) => window.__SIM__.world.getHeight(x, z), open) === h0);
await page.keyboard.press('Escape');

// ---- overlays
for (const [name, mode] of [['Habitat quality', 'habitat'], ['Happiness heat', 'happiness'], ['Vegetation', 'vegetation']]) {
  await (await openCard('7', new RegExp(name))).click();
  const seen = await ev(() => { const o = window.__SIM__.app.scene.getObjectByName('tools-vegetation-overlay'), a = o.geometry.attributes.color.array; let n = 0; for (let i = 3; i < a.length; i += 4) if (a[i] > 0.05) n++; return o.visible ? n : 0; });
  check(`${name} overlay draws something`, seen > 50, `${seen} points`);
  await ev(() => window.__SIM__.lookAt(-90, 40, 420, 55, 20)); await shot('overlay-' + mode);
}
await ev(() => { const t = window.__SIM__.app.registry.modules.get('traffic').def; const T = window.__SIM__.world.time; T.paused = false; for (let i = 0; i < 6000; i++) t.update(0.05, i * 0.05); T.paused = true; });
await card(/Road usage/).click();
const roads = await ev(() => { const o = window.__SIM__.app.scene.getObjectByName('tools-road-use-overlay'), a = o.geometry.attributes.color?.array || []; const s = new Set(); for (let i = 0; i < a.length; i += 3) s.add(a[i].toFixed(2)); return { on: o.visible, points: a.length / 3, shades: s.size }; });
check('Road usage overlay colours busy and quiet roads differently', roads.on && roads.points > 50 && roads.shades > 1, JSON.stringify(roads));
await shot('overlay-traffic');
await card(/No overlay/).click();
check('No overlay clears the map', await ev(() => !window.__SIM__.app.scene.getObjectByName('tools-road-use-overlay').visible && !window.__SIM__.app.scene.getObjectByName('tools-vegetation-overlay').visible));

check('no console errors', errors.length === 0, errors.slice(0, 3).join(' | '));
await browser.close();
console.log(failed ? `${failed} check(s) failed` : 'all checks passed');
process.exit(failed ? 1 : 0);
