// Shown before anything loads, and only when a saved game exists: continue one, import one, or start a new park.
import { importSave, listSaves } from './Saves.js';

const CSS = `
#start { position: fixed; inset: 0; overflow: auto; display: grid; place-items: center; padding: 24px 16px; box-sizing: border-box; color: #eef2f6;
  background: radial-gradient(ellipse at 50% 110%, #7a4a1c 0, #33261c 34%, #0e1319 72%); font: 15px/1.45 system-ui, sans-serif; }
#start main { width: min(520px, 100%); }
#start h1 { margin: 0 0 4px; font-size: 34px; letter-spacing: -.01em; }
#start p { margin: 0 0 20px; color: #b3bdc7; }
#start .err { color: #ffb4a3; }
#start ul { list-style: none; margin: 0; padding: 0; display: grid; gap: 8px; }
#start button { width: 100%; box-sizing: border-box; text-align: left; font: inherit; color: inherit; cursor: pointer; padding: 12px 16px; border-radius: 10px;
  background: rgba(14,18,24,.72); border: 1px solid rgba(255,255,255,.14); display: grid; gap: 2px; }
#start button:hover, #start button:focus-visible { border-color: #f2b23e; outline: none; }
#start button b { font-weight: 650; overflow-wrap: anywhere; }
#start button small { color: #b3bdc7; font-size: 13px; }
#start button.main { background: #f2b23e; border-color: #f2b23e; color: #2a1a05; }
#start button.main small { color: #5a3b0c; }
#start .more { display: grid; grid-template-columns: 1fr 1fr; gap: 8px; margin-top: 18px; }`;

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
    const note = el('p'), list = el('ul');
    const say = (text, bad) => { note.textContent = text; note.className = bad ? 'err' : ''; };
    const show = () => list.replaceChildren(...rows.map(row));
    let busy = false;
    const picker = el('input', { type: 'file', accept: '.safari', hidden: true, ariaLabel: 'Park file to import' });
    picker.onchange = async () => {
      const file = picker.files[0];
      picker.value = '';                               // the same file can be picked again after an error
      if (!file || busy) return;
      busy = true; say(`Reading “${file.name}”…`);
      try { const info = await importSave(file); rows = await listSaves(); show(); say(`Imported “${info.name}”. Choose it to play.`); list.querySelector('button').focus(); } catch (err) { say(`That did not work: ${err.message}.`, true); }
      busy = false;
    };
    say(error || 'Pick up where you left off, or start again.', error); show();
    root.append(el('style', { textContent: CSS }), el('main', {}, el('h1', { textContent: 'SimSafari' }), note, list,
      el('div', { className: 'more' },
        el('button', { textContent: 'Import from file', onclick: () => picker.click() }),
        el('button', { textContent: 'Start a new park', onclick: () => pick(null) })), picker));
    document.body.append(root);
    root.querySelector('button').focus();
  });
}
