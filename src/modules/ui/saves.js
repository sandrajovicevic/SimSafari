// Save and load panel: named saves, the autosave, park files (export and import), and starting a new park. Storage belongs to core (ctx.app.saves).
import { el, clear, fmtMoney } from './dom.js';
import { icon } from './icons.js';

const when = (t) => new Date(t).toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' });

export function createSaves(root, s) {
  const saves = s.ctx.app.saves;
  let node = null, listEl = null, input = null, picker = null, msgEl = null, asking = null, busy = false;

  function say(text, bad) { if (!msgEl) return; msgEl.textContent = text; msgEl.classList.toggle('low', !!bad); }
  async function run(work, done) {
    if (busy) return;
    busy = true;
    try { const result = await work(); say(typeof done === 'function' ? done(result) : done); } catch (err) { say(`That did not work: ${err.message}.`, true); }
    busy = false; asking = null;
    await render();
  }

  // Loading and starting over leave this park, deleting and overwriting lose a save: each asks once, in its own row.
  function confirmRow(question, yes, act) {
    return el('div.sv-ask', null, el('span', { text: question }),
      el('button.btn.primary', { onclick: act }, yes), el('button.btn', { onclick: () => { asking = null; render(); } }, 'Cancel'));
  }
  function ask(id, what) { asking = { id, what }; render(); }

  // A park file goes out as an ordinary download, and comes in through the browser's own file dialog.
  async function download(r) {
    const { blob, name } = await saves.exportFile(r.id), url = URL.createObjectURL(blob);
    el('a', { href: url, download: name }).click();
    setTimeout(() => URL.revokeObjectURL(url), 60000);      // some browsers read it only after their save dialog
    return name;
  }
  function importPicked() {
    const file = picker.files[0];
    picker.value = '';                                      // the same file can be picked again after an error
    if (!file) return;
    say(`Reading “${file.name}”…`);
    run(() => saves.importFile(file), (info) => `Imported “${info.name}”. Choose Load to play it.`);
  }

  function row(r) {
    const auto = r.id === 'auto' || r.id === 'auto-prev';
    const info = `Day ${r.day} · ${fmtMoney(r.cash)} · ${r.animals} animals · ${when(r.savedAt)}`;
    const node = el('div.sv-row', { 'data-save': r.id }, el('span.k', null, el('b', { text: r.name }), el('small', { text: info + (r.id === saves.current ? ' · this park' : '') })));
    if (asking?.id === r.id) {
      const w = asking.what;
      node.append(w === 'load' ? confirmRow('Leave this park? Anything after its last save is lost.', 'Load', () => { say('Loading…'); saves.load(r.id); })
        : w === 'over' ? confirmRow('Replace this save with the park as it is now?', 'Replace', () => run(() => saves.save(r.name, r.id), `Saved “${r.name}”.`))
          : confirmRow('Delete this save for good?', 'Delete', () => run(() => saves.remove(r.id), `Deleted “${r.name}”.`)));
    } else {
      node.append(el('span.sv-act', null,
        el('button.btn', { onclick: () => ask(r.id, 'load') }, 'Load'),
        el('button.btn', { 'data-tip': 'Save this park as a file', onclick: () => run(() => download(r), (name) => `Exported as “${name}”.`) }, 'Export'),
        auto ? null : el('button.btn', { onclick: () => ask(r.id, 'over') }, 'Replace'),
        auto ? null : el('button.btn', { onclick: () => ask(r.id, 'del') }, 'Delete')));
    }
    return node;
  }

  async function render() {
    if (!node) return;
    let rows = [];
    try { rows = await saves.list(); } catch (err) { say(`This browser is not letting the game store anything (${err.message}).`, true); }
    if (!listEl) return;                       // closed meanwhile
    clear(listEl);
    if (!rows.length) listEl.append(el('p.note', { text: 'Nothing saved yet.' }));
    for (const r of rows) listEl.append(row(r));
    listEl.append(el('div.sv-row', { 'data-save': 'new' }, el('span.k', null, el('b', { text: 'New park' }), el('small', { text: 'Start again from the opening day' })),
      asking?.id === 'new' ? confirmRow('Leave this park? Anything after its last save is lost.', 'Start', () => { say('Starting…'); saves.newPark(); })
        : el('span.sv-act', null, el('button.btn', { onclick: () => ask('new', 'new') }, 'Start'))));
  }

  function saveNew() { run(() => saves.save(input.value), 'Saved.'); }

  function show() {
    hide();
    input = el('input', { type: 'text', maxlength: 60, 'aria-label': 'Name of the save', value: `${s.parkName}, day ${s.world.time.day}` });
    input.addEventListener('keydown', (e) => { if (e.key === 'Enter') saveNew(); if (e.key === 'Escape') hide(); });
    picker = el('input', { type: 'file', accept: '.safari', hidden: true, 'aria-label': 'Park file to import', onchange: importPicked });
    listEl = el('div.sv-list'); msgEl = el('p.note', { role: 'status' });
    const modal = el('div.modal.panel.pe', { role: 'dialog' },
      el('div.modal-h', null, el('span.ico', null, icon('save')),
        el('span.t', null, el('b', { text: 'Save and load' }), el('i', { text: 'Your parks on this computer' })),
        el('button.btn.icon.ghost', { 'data-tip': 'Close', 'data-key': 'Esc', onclick: hide }, icon('close'))),
      el('div.modal-b.sv', null,
        el('div.sv-top', null,
          el('div.sv-new', null, input, el('button.btn.primary', { onclick: saveNew }, icon('save'), 'Save')),
          el('button.btn', { 'data-tip': 'Add a park exported on another computer', onclick: () => picker.click() }, 'Import from file'), picker),
        msgEl, listEl,
        el('p.note', { text: 'The park is also saved by itself at the end of each day. Saves live in this browser, and clearing its site data deletes them. Export a park to keep a copy or to play it on another computer.' })));
    node = el('div.backdrop.pe', { onclick: (e) => { if (e.target.classList.contains('backdrop')) hide(); } }, modal);
    root.appendChild(node);
    render();
  }
  function hide() { if (node) { node.remove(); node = listEl = input = picker = msgEl = asking = null; } }
  return { show, hide, isOpen: () => !!node, refresh: render, dispose: hide };
}
