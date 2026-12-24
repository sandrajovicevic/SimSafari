// Shown before anything loads, and only when a saved game exists: continue one, or start a new park.
const CSS = `
#start { position: fixed; inset: 0; overflow: auto; display: grid; place-items: center; padding: 24px 16px; box-sizing: border-box; color: #eef2f6;
  background: radial-gradient(ellipse at 50% 110%, #7a4a1c 0, #33261c 34%, #0e1319 72%); font: 15px/1.45 system-ui, sans-serif; }
#start main { width: min(520px, 100%); }
#start h1 { margin: 0 0 4px; font-size: 34px; letter-spacing: -.01em; }
#start p { margin: 0 0 20px; color: #b3bdc7; }
#start .err { color: #ffb4a3; }
#start ul { list-style: none; margin: 0; padding: 0; display: grid; gap: 8px; }
#start button { width: 100%; box-sizing: border-box; text-align: left; font: inherit; color: inherit; cursor: pointer; padding: 12px 16px; border-radius: 10px;
  background: rgba(14,18,24,.72); border: 1px solid rgba(255,255,255,.14); display: flex; justify-content: space-between; gap: 16px; align-items: baseline; }
#start button:hover, #start button:focus-visible { border-color: #f2b23e; outline: none; }
#start button b { font-weight: 650; overflow-wrap: anywhere; }
#start button small { color: #b3bdc7; font-size: 13px; text-align: right; }
#start button.main { background: #f2b23e; border-color: #f2b23e; color: #2a1a05; }
#start button.main small { color: #5a3b0c; }
#start button.new { margin-top: 18px; justify-content: center; }`;

const money = (n) => (n < 0 ? '−$' : '$') + Math.abs(Math.round(n)).toLocaleString('en-US');
export const saveSummary = (r) => `Day ${r.day} · ${money(r.cash)} · ${r.animals} animals`;

/** → Promise of the chosen save id, or null for a new park. */
export function askStart(rows, error) {
  return new Promise((resolve) => {
    const el = (tag, props = {}, ...kids) => { const n = Object.assign(document.createElement(tag), props); n.append(...kids); return n; };
    const boot = document.getElementById('boot'); if (boot) boot.hidden = true;
    const root = el('div', { id: 'start' });
    const pick = (id) => { root.remove(); if (boot) boot.hidden = false; resolve(id); };
    const row = (r, i) => el('li', {}, el('button', { className: i === 0 ? 'main' : '', onclick: () => pick(r.id) },
      el('b', { textContent: i === 0 ? `Continue: ${r.name}` : r.name }),
      el('small', { textContent: `${saveSummary(r)} · ${new Date(r.savedAt).toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' })}` })));
    root.append(el('style', { textContent: CSS }), el('main', {},
      el('h1', { textContent: 'SimSafari' }),
      el('p', { className: error ? 'err' : '', textContent: error || 'Pick up where you left off, or start again.' }),
      el('ul', {}, ...rows.map(row)),
      el('button', { className: 'new', textContent: 'Start a new park', onclick: () => pick(null) })));
    document.body.append(root);
    root.querySelector('button').focus();
  });
}
