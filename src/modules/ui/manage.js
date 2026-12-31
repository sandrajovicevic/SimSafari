// Park management panel: ticket price, staff (hire, let go, wages) and the bank loan. DOM only; rebuilt on open and
// on sim:day while open, never per frame. Every number and rule belongs to the simulation (getManagement()).
import { el, clear, setText, fmtMoney } from './dom.js';
import { icon } from './icons.js';

const JOB = {
  ranger: 'Patrol against poachers', keeper: 'Keep animals healthy and breeding', guide: 'Give visitors better sightings',
  maintenance: 'Keep roads and buildings in shape', lodge: 'Look after overnight guests',
};
const LOAN_STEP = 50000;

/** How well roads and buildings are kept, in words. The opening park sits at 0.29 (2 of 7 maintenance staff): neutral. */
function upkeepState(c) {
  if (c < 0.2) return ['Falling apart', 'bad', 'Upkeep costs more, roads get rough and visitors complain. Hire maintenance staff; repairs take about a month.'];
  if (c < 0.35) return ['Fair', '', 'Good enough: no extra cost and no complaints. More maintenance staff would lower upkeep.'];
  if (c < 0.75) return ['Good', 'good', 'Small repairs in time: upkeep is a little lower and visitors notice.'];
  return ['Very good', 'good', 'Everything works: the lowest upkeep, and happier visitors.'];
}

export function createManage(root, s) {
  let node = null, bodyEl = null;
  const sim = () => { try { return s.ctx.modules.get('simulation'); } catch { return null; } };

  function slider(min, max, step, value, fmt, apply) {
    const input = el('input', { type: 'range', min, max, step, value });
    const v = el('span.v', { text: fmt(value) });
    input.addEventListener('input', () => { const r = apply(+input.value); setText(v, fmt(r ?? +input.value)); });
    return el('span.slider', null, input, v);
  }

  function staffRow(role, r) {
    const short = r.n < r.need;
    const sub = `${JOB[role]} · today needs ${r.need}`;
    const change = (n) => { if (n > 0) sim().hire(role, n); else sim().fire(role, -n); render(); };
    return el('div.mg-row', { 'data-role': role }, el('span.k', null, el('b', { text: r.label }), el('small' + (short ? '.low' : ''), { text: short ? sub + ' — short-handed' : sub })),
      el('span.mg-step', null,
        el('button.btn', { 'data-tip': 'Let one go. The village remembers layoffs', 'aria-label': 'Let one go', disabled: r.n <= 0, onclick: () => change(-1) }, '−'),
        el('b', { text: String(r.n) }),
        el('button.btn', { 'data-tip': 'Hire one for ' + fmtMoney(r.wage) + ' a day', 'aria-label': 'Hire one', onclick: () => change(1) }, '+')),
      slider(Math.round(r.refWage * 0.5), Math.round(r.refWage * 1.5), 5, r.wage, (v) => fmtMoney(v) + '/day', (v) => sim().setWage(role, v)));
  }

  function render() {
    if (!bodyEl) return;
    const top = bodyEl.scrollTop;
    clear(bodyEl);
    const m = sim()?.getManagement?.();
    if (!m) { bodyEl.appendChild(el('div.ev', null, icon('info'), 'The park has no economy to manage right now.')); return; }
    const payroll = Object.values(m.staff).reduce((a, r) => a + r.n * r.wage, 0);
    const [word, tone, meaning] = upkeepState(m.condition ?? 0.29);
    bodyEl.append(
      ...(m.gateOpen === false ? [el('div.ev.error', { 'data-row': 'gate', style: 'margin-bottom:12px' }, icon('error'), 'No visitors can come in: the park has no working entrance gate. Build one beside a road, or wait until the burned one is rebuilt.')] : []),
      el('div.sec-h', null, icon('coin'), 'Tickets'),
      el('div.mg-row', { 'data-row': 'ticket' }, el('span.k', null, el('b', { text: 'Entry price' }), el('small', { text: `Above ${fmtMoney(m.fairPrice)} visitors feel overcharged` })), el('span'),
        slider(0, 100, 1, m.ticketPrice, (v) => fmtMoney(v), (v) => sim().setTicketPrice(v))),
      el('p.note', { text: 'Dearer tickets turn people away quickly, so a low price often earns more. A new price counts from the next day.' }),
      el('div.sec-h', { style: 'margin-top:16px' }, icon('staff'), 'Staff', el('span.sp'), el('span', { text: `${fmtMoney(payroll)} a day · morale ${Math.round(m.morale * 100)}%` })),
      ...Object.entries(m.staff).map(([k, r]) => staffRow(k, r)),
      el('p.note', { text: 'Low wages hurt morale, which raises upkeep and the risk of poaching.' }),
      el('div.sec-h', { style: 'margin-top:16px' }, icon('building'), 'Roads and buildings'),
      el('div.kv' + (tone ? '.' + tone : ''), { 'data-row': 'condition' }, el('span.muted', { text: 'Condition' }), el('b', { text: `${word} · ${Math.round((m.condition ?? 0) * 100)}%` })),
      el('p.note', { text: meaning }),
      el('div.sec-h', { style: 'margin-top:16px' }, icon('loan'), 'Bank loan'),
      el('div.kv', { 'data-row': 'loan' }, el('span.muted', { text: 'Owed' }), el('b', { text: `${fmtMoney(m.loans)} of ${fmtMoney(m.maxLoan)}` })),
      el('div.kv', null, el('span.muted', { text: 'Interest' }), el('b', { text: fmtMoney(m.interestPerDay) + ' a day' })),
      ...(m.bankrupt ? [el('div.ev.error', null, icon('error'), 'The park is closed. Bring the balance back above zero and visitors return the day after.')] : []),
      el('div.actions', null,
        el('button.btn.primary', { disabled: m.loans >= m.maxLoan, onclick: () => { sim().takeLoan(LOAN_STEP); changed(); } }, icon('loan'), 'Borrow ' + fmtMoney(LOAN_STEP)),
        el('button.btn', { disabled: m.loans <= 0 || m.cash <= 0, onclick: () => { sim().repayLoan(LOAN_STEP); changed(); } }, 'Repay ' + fmtMoney(Math.min(LOAN_STEP, m.loans || LOAN_STEP)))));
    bodyEl.scrollTop = top;
  }
  function changed() { s.api.refresh(); render(); }

  function show() {
    hide();
    bodyEl = el('div.modal-b.mg');
    const modal = el('div.modal.panel.pe', { role: 'dialog' },
      el('div.modal-h', null, el('span.ico', null, icon('staff')),
        el('span.t', null, el('b', { text: 'Park management' }), el('i', { text: 'Tickets, staff and the bank' })),
        el('button.btn.icon.ghost', { 'data-tip': 'Close', 'data-key': 'Esc', onclick: hide }, icon('close'))),
      bodyEl);
    node = el('div.backdrop.pe', { onclick: (e) => { if (e.target.classList.contains('backdrop')) hide(); } }, modal);
    render();
    root.appendChild(node);
  }
  function hide() { if (node) { node.remove(); node = null; bodyEl = null; } }
  function isOpen() { return !!node; }
  return { show, hide, isOpen, refresh: render, dispose: hide };
}
