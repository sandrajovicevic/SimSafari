// Bottom toolbar: category bar + item cards. Choosing an item emits tool:request {tool, options}; `tools` answers with tool:selected.
import { el, clear, append, fmtMoney, fmtInt, titleCase } from './dom.js';
import { icon, hasIcon, animalIconName } from './icons.js';
import { SPECIES_ORDER, BUILDINGS, OVERLAYS, speciesFacts } from './species.js';
import { PLANTS } from '../../core/Plants.js';

// in the order of core's BIOME numbers 0-4
const SURFACES = [
  ['grass', 'Turn the ground under the brush into green grassland.'],
  ['dry grass', 'Turn the ground under the brush into dry savannah grass.'],
  ['dirt', 'Bare earth under the brush.'],
  ['rock', 'Rocky ground under the brush. Counts as cover for animals.'],
  ['sand', 'Sand under the brush.'],
];

const ZONE_CARD = { 1: 'habitat', 2: 'visitor', 3: 'service' };   // core's ZONE numbers

const DIET_TAG = { predator: 'predator', browser: 'browser', grazer: 'grazer', mixed: 'mixed' };

/** Build the default category list from whatever modules are present. */
export function defaultCategories(s) {
  const get = (id) => { try { return s.ctx.modules.get(id); } catch { return null; } };
  const pr = get('tools')?.prices?.() || { terrainPerM3: 2, levelPerM2: 1, roadPerMetre: { dirt: 40, gravel: 110, paved: 260 } };
  const zoneCost = `$${Math.round((pr.zonePerCell ?? 0.15) * 625)}/ha`;   // 625 cells of 4 m in a hectare
  const cats = [];
  cats.push({ id: 'select', name: 'Select', icon: 'select', key: 'Esc', tool: null, tip: 'Select tool — click animals, buildings, habitats and roads' });
  cats.push({ id: 'terrain', name: 'Terrain', icon: 'raise', key: '1', hint: 'Left-drag to sculpt. [ and ] change the brush size.', items: [
    { id: 'raise', name: 'Raise', icon: 'raise', tool: 'terrain.raise', cost: `$${pr.terrainPerM3}/m³`, desc: 'Push the ground up under the brush.' },
    { id: 'lower', name: 'Lower', icon: 'lower', tool: 'terrain.lower', cost: `$${pr.terrainPerM3}/m³`, desc: 'Dig the ground down. Dig below the water table for a lake.' },
    { id: 'flatten', name: 'Flatten', icon: 'flatten', tool: 'terrain.flatten', cost: `$${pr.levelPerM2}/m²`, desc: 'Level the ground to the height where you started the stroke.' },
    { id: 'smooth', name: 'Smooth', icon: 'smooth', tool: 'terrain.smooth', cost: `$${pr.levelPerM2}/m²`, desc: 'Soften bumps and cliffs.' },
    ...SURFACES.map(([name, desc], biome) => ({ id: 'paint-' + biome, name: 'Paint ' + name, icon: 'paint', tool: 'terrain.paint', options: { biome }, cost: 'free', desc })),
  ] });
  cats.push({ id: 'roads', name: 'Roads', icon: 'road', key: '2', hint: 'Click to add points. Double-click or press Enter to finish.', items: [
    { id: 'dirt', name: 'Dirt track', icon: 'roadDirt', tool: 'road.dirt', cost: `$${pr.roadPerMetre.dirt}/m`, desc: 'Cheap, bumpy; visitors tolerate it for short stretches.' },
    { id: 'gravel', name: 'Gravel road', icon: 'roadGravel', tool: 'road.gravel', cost: `$${pr.roadPerMetre.gravel}/m`, desc: 'Standard safari road. Good comfort, low upkeep.' },
    { id: 'paved', name: 'Paved road', icon: 'roadPaved', tool: 'road.paved', cost: `$${pr.roadPerMetre.paved}/m`, desc: 'Smooth and fast; required near the lodge and gate.' },
    { id: 'bulldoze', name: 'Bulldoze', icon: 'bulldoze', tool: 'bulldoze', cost: 'refund 50%', desc: 'Click a road or building to remove it.' },
  ] });
  cats.push({ id: 'zones', name: 'Zones', icon: 'zone', key: '3', hint: 'Paint cells (4 m). Habitats become enclosures once fenced.', items: [
    { id: 'habitat', name: 'Habitat', icon: 'habitat', tool: 'zone.habitat', cost: zoneCost, desc: 'Land reserved for animals. Fence it to make an enclosure.' },
    { id: 'visitor', name: 'Visitor', icon: 'visitorZone', tool: 'zone.visitor', cost: zoneCost, desc: 'Where visitors may walk: lodge grounds, viewpoints, shops.' },
    { id: 'service', name: 'Service', icon: 'service', tool: 'zone.service', cost: zoneCost, desc: 'Staff-only: ranger stations, depots, feed stores.' },
    { id: 'erase', name: 'Erase zone', icon: 'erase', tool: 'zone.erase', cost: zoneCost, desc: 'Clear zoning from cells.' },
  ] });

  // buildings — from the buildings module catalogue when present. Real catalogue rows (catalogue.js)
  // identify a type by `key`, not `type`/`id` (only the species.js fallback list uses `type`) — reading
  // the wrong field left every card's tool options as {type: undefined}, so no card could ever be
  // resolved back from an active tool (and, live, placement itself would have gotten no type).
  let blds = null;
  try { blds = get('buildings')?.catalogue?.() || null; } catch { blds = null; }
  if (Array.isArray(blds)) blds = blds.filter((b) => b.buildable !== false);
  const bList = Array.isArray(blds) ? blds : blds && typeof blds === 'object' ? Object.entries(blds).map(([k, v]) => ({ key: k, ...v })) : BUILDINGS;
  cats.push({ id: 'buildings', name: 'Buildings', icon: 'building', key: '4', hint: 'Click to place, R rotates, right-click cancels.', items: bList.map((b) => {
    const bkey = b.key || b.type || b.id;
    return {
      id: bkey, name: b.name || titleCase(bkey), icon: hasIcon(b.icon) ? b.icon : hasIcon(bkey) ? bkey : 'building',
      tool: 'building.place', options: { type: bkey }, cost: b.perM ? fmtMoney(b.cost) + '/m' : b.cost, upkeep: b.upkeep, desc: b.effect || b.desc || b.description || '',
    };
  }) });

  // animals — species list from the animals module when present
  const animals = get('animals');
  let ids = null;
  try { ids = animals?.allSpecies?.() || null; } catch { ids = null; }
  const speciesIds = Array.isArray(ids) && ids.length ? ids.map((x) => (typeof x === 'string' ? x : x.id || x.name)) : SPECIES_ORDER;
  cats.push({ id: 'animals', name: 'Animals', icon: 'paw', key: '5', hint: 'Click inside a habitat to release one animal.', items: speciesIds.map((sid) => {
    const f = speciesFacts(sid, animals);
    return { id: sid, name: f.name, icon: animalIconName(sid), tool: 'animal.place', options: { species: sid }, cost: f.cost, tag: DIET_TAG[f.diet] || null, tagCls: f.diet === 'predator' ? 'warn' : '', desc: f.desc };
  }) });

  // fire fighting (Wave P2) — only when the simulation has the firebreak API
  if (get('simulation')?.firebreak) {
    const cats0 = cats;
    cats0.push({ id: 'fire', name: 'Fire', icon: 'heat', key: '8', hint: 'Firebreak: drag a cleared line the fire cannot cross ($200/ha). Water drop: click to wet a disc ($120/ha).', items: [
      { id: 'firebreak', name: 'Firebreak', icon: 'firebreak', tool: 'fire.firebreak', options: { mode: 'firebreak' }, cost: '$200/ha', tag: 'drag', desc: 'Drag a bulldozed line: the strip carries too little fuel to burn. Regrows over time — re-cut as needed.' },
      { id: 'water', name: 'Water drop', icon: 'water', tool: 'fire.water', options: { mode: 'water' }, cost: '$120/ha', tag: 'click', desc: 'Click to wet a disc: cells cannot ignite or carry fire for about a week. [ ] resize.' },
    ] });
  }
  // wildlife enrichment (Wave P5) — only when the simulation has the verbs
  if (get('simulation')?.placeSaltLick) {
    cats.push({ id: 'wildlife', name: 'Wildlife', icon: 'paw', key: '9', hint: 'Salt lick: click inside a habitat ($3,500) — grazers gather there. Spray: click over a locust swarm ($180/ha).', items: [
      { id: 'saltlick', name: 'Salt lick', icon: 'habitat', tool: 'wildlife.saltlick', options: { mode: 'saltlick' }, cost: '$3,500', tag: 'click', desc: 'Place a mineral lick on a trampled patch: grazers and mixed feeders gather (a small happiness bonus), and tours can plan a stop.' },
      { id: 'spray', name: 'Locust spray', icon: 'spray', tool: 'wildlife.spray', options: { mode: 'spray' }, cost: '$180/ha', tag: 'click', desc: 'Insecticide over a disc: locust swarms inside lose 80% of their density. [ ] resize.' },
    ] });
  }
  // plants (Wave P1 food web) — only when the simulation can plant
  if (get('simulation')?.plant) {
    const RAIN = { drought: 'drought-hardy', low: 'dry', medium: 'moderate rain', high: 'wet ground' };
    cats.push({ id: 'plants', name: 'Plants', icon: 'grass', key: '6', hint: 'Click to plant a disc; [ ] resize. Plants feed the species listed and spread on their own.', items: PLANTS.map((p) => {
      const eaters = p.attracts.map((sid) => speciesFacts(sid, animals).name).join(', ');
      return { id: p.id, name: p.name, icon: p.form, tool: 'plant.' + p.id, options: { plant: p.id }, cost: fmtMoney(p.cost) + '/ha', tag: p.form,
        desc: `${p.latin}. Feeds ${eaters}. Prefers ${RAIN[p.rainfall] || p.rainfall}; ${p.form === 'tree' ? 'slow to spread' : p.form === 'shrub' ? 'spreads slowly' : 'spreads quickly'}.` };
    }) });
  }

  cats.push({ id: 'view', name: 'View', icon: 'eye', key: '7', hint: 'Overlays are drawn on the terrain. They do not cost anything.', items: OVERLAYS.map((o) => ({
    id: o.id, name: o.name, icon: o.icon, tool: 'overlay', options: { overlay: o.id }, cost: '', desc: o.desc, sticky: true,
  })) });
  return cats;
}

export function createToolbar(root, s) {
  const node = el('div.toolbar');
  const pill = el('div.active-tool-pill.panel.pe', { hidden: true });
  const items = el('div.tb-items.panel.pe', { hidden: true });
  const cats = el('div.tb-cats.panel.pe');
  // second line over the pill (road across water); no .pe, so the map under it stays clickable
  const note = el('div.active-tool-pill.panel', { hidden: true });
  node.append(note, pill, items, cats);
  root.appendChild(node);

  let categories = [];
  let open = null;          // open category id
  let overlay = 'none';
  const catButtons = new Map();
  let drawnTool, drawnPreview; // what the last refresh() showed

  function setCategories(list) {
    categories = list;
    clear(cats); catButtons.clear();
    for (const c of categories) {
      if (c.id === 'select') {
        const b = el('button.cat.small', { 'data-tip': c.tip || c.name, 'data-key': c.key, onclick: () => { s.requestTool(null, null, null); openCategory(null); } }, icon(c.icon), el('span.cl', { text: c.name }));
        catButtons.set(c.id, b); cats.appendChild(b); cats.appendChild(el('span.cat.sep'));
        continue;
      }
      const b = el('button.cat', { 'data-tip': c.tip || c.name + ' tools', 'data-key': c.key, onclick: () => openCategory(open === c.id ? null : c.id) },
        icon(c.icon), el('span.cl', { text: c.name }), c.key ? el('span.key', { text: c.key }) : null);
      catButtons.set(c.id, b); cats.appendChild(b);
    }
    renderItems();
  }

  function openCategory(id) {
    open = id && categories.some((c) => c.id === id) ? id : null;
    for (const [cid, b] of catButtons) b.classList.toggle('on', cid === open);
    renderItems();
  }

  function renderItems() {
    clear(items);
    const c = categories.find((x) => x.id === open);
    if (!c || !c.items) { items.hidden = true; return; }
    items.hidden = false;
    const activeItem = resolveActiveItem();
    const head = el('div.tb-items-h', null,
      el('span.title', null, icon(c.icon), c.name, c.hint ? el('span.hint', { text: c.hint }) : null),
      el('span.sp'),
      el('button.btn.icon.ghost', { 'data-tip': 'Close', 'data-key': 'Esc', onclick: () => openCategory(null) }, icon('close')));
    const row = el('div.cards');
    c.items.forEach((it, i) => {
      const active = it.sticky ? (it.tool === 'overlay' && it.options?.overlay === overlay) : (it === activeItem);
      const costTxt = typeof it.cost === 'number' ? fmtMoney(it.cost) : (it.cost || '');
      const tip = it.desc || it.name;
      const sub = typeof it.upkeep === 'number' ? 'Upkeep ' + fmtMoney(it.upkeep) + '/day' : undefined;
      const card = el('button.card' + (active ? '.on' : ''), {
        'data-tip': tip, 'data-sub': sub, 'data-tip-pos': 'side',
        onclick: () => choose(it),
      },
        it.tag ? el('span.tag' + (it.tagCls ? '.' + it.tagCls : ''), { text: it.tag }) : null,
        el('span.card-ic', null, icon(it.icon || 'select')),
        el('span.card-n', { text: it.name }),
        costTxt ? el('span.card-c' + (costTxt === 'free' ? '.free' : ''), { text: costTxt }) : null);
      card._item = it;
      row.appendChild(card);
    });
    items.append(head, row);
  }

  function choose(it) {
    if (it.tool === 'overlay') {
      // a view, not a tool: put the active tool away, or the next click on the map still digs
      overlay = it.options?.overlay || 'none';
      s.ctx.events.emit('ui:overlay', { overlay });
      s.requestTool(null, null, null);
    } else s.requestTool(it.tool, it.options || null, it);
    renderItems();
  }

  function refresh() {
    // a new quote for the same tool only touches the pill: a road quote changes with every mouse move,
    // and rebuilding all the cards for it would be wasted work
    const quoteOnly = s.activeTool === drawnTool && s.toolPreview !== drawnPreview;
    drawnTool = s.activeTool; drawnPreview = s.toolPreview;
    if (quoteOnly) { renderPill(resolveActiveItem()); return; }
    const activeItem = resolveActiveItem();
    for (const c of categories) {
      if (!c.items) continue;
      const b = catButtons.get(c.id);
      const has = !!activeItem && c.items.includes(activeItem);
      b?.classList.toggle('active-tool', has);
    }
    renderPill(activeItem);
    renderItems();
  }

  function renderPill(item) {
    const t = s.activeTool;
    const road = t?.tool === 'road' && s.toolPreview?.tool === 'road' ? s.toolPreview : null;
    const bridge = road ? bridgeText(road) : '';
    note.hidden = !bridge;
    if (bridge) { clear(note); append(note, [icon('warn'), el('span', { text: bridge })]); }
    if (t && t.tool) {
      clear(pill);
      let cost = item ? (typeof item.cost === 'number' ? fmtMoney(item.cost) : item.cost) : '';
      const pv = s.toolPreview; // live quote from the active tool (plant: cost of the disc under the cursor)
      if (pv && pv.tool === t.tool && pv.ha > 0) cost = fmtMoney(pv.cost) + ' · ' + pv.ha.toFixed(2) + ' ha' + (pv.affordable ? '' : ' · can\'t afford');
      // pill is a raw DOM element — native Element.append() stringifies a null/undefined argument
      // into a literal "null"/"undefined" text node instead of skipping it (confirmed by the
      // independent critic pass, 2026-09-22: DOM readback showed `...<span>Building.Place</span>
      // null<span class="muted">·</span>...` whenever `cost` is falsy). This project's own
      // append() helper (dom.js) exists exactly to skip null/undefined/false children — use it.
      append(pill, [icon(item?.icon || 'select'), el('span', { text: item?.name || titleCase(t.tool) }),
        road ? roadQuote(road) : cost ? el('span.muted', { text: cost }) : null, el('span.muted', { text: '·' }), el('span.muted', null, 'Cancel', el('span.key', { text: 'Esc' }))]);
      pill.hidden = false;
    } else pill.hidden = true;
  }

  /** Length, price and how to finish. The price runs to the cursor; Enter stops at the last placed point, so its price is named when it differs. */
  function roadQuote(q) {
    const out = [el('span', { text: fmtInt(q.length) + ' m' }),
      el('span.' + (q.affordable ? 'good' : 'bad'), { text: fmtMoney(q.cost) + (q.affordable ? '' : ' · can\'t afford') })];
    if (q.points < 2) return out;
    const same = q.doneCost === q.cost;
    out.push(el('span.muted', { text: '·' }));
    if (!same) out.push(el('span.muted', { text: 'Double-click to finish here' }), el('span.muted', { text: '·' }));
    out.push(el('span.muted', null, el('span.key', { text: 'Enter' }), same ? ' or double-click to finish'
      : ` to stop at the last point (${fmtMoney(q.doneCost)}${q.doneAffordable ? '' : ', can\'t afford'})`));
    return out;
  }

  /** Plain words for what roads builds over water: timber decks, concrete under paved roads, at the normal price per metre. */
  function bridgeText(q) {
    if (!q.bridges) return '';
    const what = q.kind === 'paved' ? 'concrete' : 'timber';
    return `Crosses ${fmtInt(q.water)} m of water: ${q.bridges === 1 ? `a ${what} bridge` : `${q.bridges} ${what} bridges`} will be built there, included in the price`;
  }

  /** The catalogue card for the current active tool, if any (used by the pill and card/category highlighting). */
  function resolveActiveItem() {
    const t = s.activeTool;
    return t ? (t.item || findItem(t.tool, t.options)) : null;
  }

  function findItem(tool, options) {
    for (const c of categories) for (const it of c.items || []) if (it.tool === tool && sameOptions(it.options, options)) return it;
    // A tool module may normalize and re-broadcast its own {tool, options} via tool:selected instead of
    // echoing what was requested (e.g. 'building.place' comes back as 'building' with extra rot/bulldoze
    // fields) — fall back to matching the catalogue by the option that actually identifies the item.
    if (options) {
      // roads and terrain come back as 'road' + kind and 'terrain' + mode: without this the pill says just "Road",
      // and every terrain tool matched "Paint biome" below because they all carry a biome option
      const name = tool === 'road' ? (options.bulldoze ? 'bulldoze' : 'road.' + options.kind)
        : tool === 'fire' || tool === 'wildlife' ? tool + '.' + options.mode
        : tool === 'terrain' ? 'terrain.' + (options.mode === 'paintBiome' ? 'paint' : options.mode) : null;
      if (name) for (const c of categories) for (const it of c.items || []) if (it.tool === name && (name !== 'terrain.paint' || it.options.biome === options.biome)) return it;
      if (tool === 'zone') { const z = options.mode === 'erase' ? 'erase' : ZONE_CARD[options.zone]; for (const c of categories) for (const it of c.items || []) if (it.tool === 'zone.' + z) return it; }
      for (const key of ['type', 'species', 'overlay', 'biome', 'plant']) {
        if (options[key] === undefined) continue;
        for (const c of categories) for (const it of c.items || []) if (it.options?.[key] === options[key]) return it;
      }
    }
    return null;
  }

  function pressNumber(n) {
    const c = categories.find((x) => x.id === open);
    if (!c || !c.items) return false;
    const it = c.items[n - 1];
    if (!it) return false;
    choose(it);
    return true;
  }

  function categoryByKey(key) { return categories.find((c) => c.key && c.key.toLowerCase() === key.toLowerCase() && c.items); }

  setCategories(defaultCategories(s));

  return {
    el: node, setCategories, openCategory, refresh, pressNumber, categoryByKey,
    getOpen: () => open,
    getOverlay: () => overlay,
    hoverCard(index) { return items.querySelectorAll('.card')[index] || null; },
    dispose() { node.remove(); },
  };
}

function sameOptions(a, b) {
  if (a === b) return true;
  if (!a || !b) return !a && !b;
  const ka = Object.keys(a), kb = Object.keys(b);
  if (ka.length !== kb.length) return false;
  for (const k of ka) if (a[k] !== b[k]) return false;
  return true;
}
