// Advisors (Wave P4, docs/specs/p4-camp-advisors.md §4). Advisors are DATA, not sim: `advise()` is
// a pure function of one daily report plus the memo it returned yesterday — no DOM, no rng, no
// timing — so it is node-testable and free play stays bit-identical (it draws nothing).
//
// Signature note (recorded in docs/requests/p4.md): the spec sketches `advise(report, prevAdvice)
// → [{advisor, level, key, text}]`. Hysteresis ("a message that fired stays until its metric
// recovers past a second threshold") is derivable from yesterday's message list, but the ≥ 3-day
// cooldown per key needs the day a key last CLEARED, which a bare list cannot carry. `advise`
// therefore takes/returns a small state object and returns `{ messages, state }`; the messages are
// exactly the spec's rows (plus `since`, the day the message first fired). The sim stores the
// state between days and exposes the message list via `getAdvice()`.
//
// Personas (ours): ecologist (animals, vegetation, fire), treasurer (cash, rates, occupancy),
// community liaison (staff balance, trust, poaching).

import { DIET } from './tables.js';

/** Occupancy of the beds that have staff: a closed bed is no pricing problem (beds-closed speaks for it). */
const idleShare = (l) => (l.open === undefined || l.open === l.beds ? l.occupancy ?? 0 : l.open > 0 ? l.occupied / l.open : 1);
const clamp01 = (v) => (v < 0 ? 0 : v > 1 ? 1 : v);

/**
 * Rule table. Each rule: { advisor, key, level, metric(report) → number | null, start, clear, text }.
 * A rule FIRES when its metric crosses `start` (warn) / `start` (critical's own line) and CLEARS
 * only when the metric recovers past `clear` (hysteresis band). null metric = rule not applicable
 * today (e.g. no fires at all) — treated as clear. A metric must therefore return its RAW value
 * inside the band, never null: a metric that returned null below `start` cleared the next day and
 * re-fired after the cooldown (idle demo, 120 days: 'losing-money' 12 separate firings in 16 days
 * shown, 'understaffed' 12 in 77) — the band was dead code.
 * `smooth: N` rules judge the mean of their last N daily values (kept in the advise state, so the
 * function stays pure): net income and room occupancy swing day to day with arrivals and weather,
 * and one loss day in a profitable week is not advice — a raw daily metric re-fired 'losing-money'
 * 12 times in 120 idle days even with the band restored. text(report, value) gets the judged value.
 */
const RULES = [
  // ---- ecologist: animals, vegetation, fire
  { advisor: 'ecologist', key: 'herd-unhappy', level: 'warn', start: 0.45, clear: 0.55, dir: 'below',
    metric: (r) => { const h = r.happiness || {}; let worst = 1; for (const k in h) worst = Math.min(worst, h[k]); return Object.keys(h).length ? worst : null; },
    text: (r) => { const h = r.happiness || {}; let w = '?'; for (const k in h) if (h[k] < (h[w] ?? 9)) w = k; return `The ${w.replace('_', ' ')}s are miserable — their habitat is missing something they need.`; } },
  { advisor: 'ecologist', key: 'animals-dying', level: 'critical', start: 3, clear: 1,
    // deaths beyond births: a park of 900 loses three animals of old age on many ordinary days
    metric: (r) => (r.died == null ? null : r.died - (r.born ?? 0)),
    text: () => 'Animals are dying faster than the herd can replace them. Check water, food and crowding today.' },
  { advisor: 'ecologist', key: 'overgrazed', level: 'warn', start: 1.0, clear: 0.85,
    // report.habitats[*].species[*] carries food (supply) and need (n × per-animal need); it used to read
    // a `perAnimal` field only habitatFood() has, so the rule could never fire. Grazers only: a hungry
    // pride (need above its prey) is not overgrazing
    metric: (r) => { const hs = r.habitats || {}; let worst = 0; for (const h of Object.values(hs)) for (const [k, s] of Object.entries(h.species || {})) { if (!DIET[k] && s.food > 0 && s.need > 0) worst = Math.max(worst, s.need / s.food); } return worst > 0 ? worst : null; },
    text: () => 'A habitat is being grazed faster than it regrows — the herds will feel it within weeks.' },
  { advisor: 'ecologist', key: 'fire-burning', level: 'critical', start: 1, clear: 1,
    // as long as anything burns: judged by the day's events alone it went silent the day after the ignition
    metric: (r) => (r.fire?.burning > 0 || (r.events || []).some((e) => e.type === 'fire') ? 1 : null),
    text: () => 'Fire on the range! Cut breaks ahead of the front and wet what matters.' },
  { advisor: 'ecologist', key: 'biodiversity-low', level: 'warn', start: 60, clear: 70, dir: 'below',
    metric: (r) => r.biodiversity?.index ?? null,
    text: () => 'The range is slipping toward a monoculture — species balance and plants matter as much as head-count.' },
  // ---- community liaison again: what too few hands do to the place
  { advisor: 'liaison', key: 'run-down', level: 'warn', start: 0.17, clear: 0.2, dir: 'below',
    metric: (r) => r.condition ?? null,
    text: () => 'Roads and buildings are falling apart: repairs cost more and visitors notice. We need more maintenance staff.' },
  { advisor: 'liaison', key: 'beds-closed', level: 'warn', start: 1, clear: 1,
    metric: (r) => { const L = r.lodging || {}; let shut = 0; for (const t in L) shut += L[t].beds - (L[t].open ?? L[t].beds); return shut; },
    text: (r, v) => `${v} beds stay closed: there is nobody to look after the guests. Hire lodge staff.` },
  // ---- treasurer: cash, rates, occupancy
  { advisor: 'treasurer', key: 'losing-money', level: 'warn', start: -1, clear: 1000, dir: 'below', smooth: 7,
    metric: (r) => r.net ?? null,
    // inside the hysteresis band the week's mean is a small profit, which used to be shown as a loss
    text: (r, v) => (v < 0 ? `The books are under water (−$${Math.abs(Math.round(v)).toLocaleString('en-US')} a day this past week). Ticket price, staffing or the feed bill.`
      : `The books barely balance (+$${Math.round(v).toLocaleString('en-US')} a day this past week). One bad week and we are losing money again.`) },
  { advisor: 'treasurer', key: 'near-bankrupt', level: 'critical', start: -20000, clear: -5000, dir: 'below',
    metric: (r) => r.cash ?? null,
    text: () => 'The bank is at the door. Cut costs or raise the gate before foreclosure.' },
  { advisor: 'treasurer', key: 'rooms-idle', level: 'warn', start: 0.5, clear: 0.6, dir: 'below', smooth: 7,
    metric: (r) => { const L = r.lodging || {}; let worst = null; for (const t in L) if ((L[t].beds ?? 0) > 6) worst = Math.min(worst ?? 1, idleShare(L[t])); return worst; },
    text: (r) => { const L = r.lodging || {}; const idle = Object.keys(L).filter((t) => (L[t].beds ?? 0) > 6 && idleShare(L[t]) < 0.6); return `Half the ${idle.length ? idle.join(' and ') + ' ' : ''}beds sit empty — the room rate is above what travellers will pay.`; } },
  { advisor: 'treasurer', key: 'rooms-turning-away', level: 'info', start: 5, clear: 2, smooth: 7,
    metric: (r) => { const L = r.lodging || {}; let lost = 0, any = false; for (const t in L) { any = true; lost += Math.max(0, (L[t].want ?? 0) - (L[t].occupied ?? 0)); } return any ? lost : null; },
    text: (r, v) => `We turned away about ${Math.round(v)} would-be guests a night this past week — beds, not price, are the constraint.` },
  // ---- community liaison: staff balance, trust, poaching
  { advisor: 'liaison', key: 'layoff-memory', level: 'warn', start: 0.5, clear: 0.58, dir: 'below',
    metric: (r) => r.villageTrust ?? null,
    text: () => 'The village has not forgotten the layoffs. Trust returns slowly — poaching will stay high until it does.' },
  { advisor: 'liaison', key: 'poach-risk', level: 'critical', start: 0.02, clear: 0.008,
    metric: (r) => r.poachRisk ?? null,
    text: () => 'Poachers are circling. Rangers, wages and the village\'s goodwill are the only things they respect.' },
  { advisor: 'liaison', key: 'understaffed', level: 'warn', start: 0.7, clear: 0.8, dir: 'below',
    metric: (r) => { const c = r.staffCoverage || {}; let worst = null; for (const k in c) worst = Math.min(worst ?? 1, c[k]); return worst; },
    text: (r) => { const c = r.staffCoverage || {}; const gaps = Object.keys(c).filter((k) => c[k] <= 0.8); const last = gaps.pop(); return `Not enough ${gaps.length ? gaps.join(', ') + ' and ' : ''}${last} staff to cover the park — care, guiding and morale all suffer.`; } },
  { advisor: 'liaison', key: 'morale-low', level: 'warn', start: 0.4, clear: 0.5, dir: 'below',
    metric: (r) => r.morale ?? null,
    text: () => 'Crew morale is low — wages, workload or the village. Unhappy staff cost you everywhere.' },
];

const LEVEL_RANK = { info: 0, warn: 1, critical: 2 };
const COOLDOWN_DAYS = 3;

/**
 * One advisory pass.
 * @param {object} report  the day's report (sim.js shape)
 * @param {object|null} prevState  the state returned yesterday ({day, active, cleared}) or null
 * @returns {{messages: [{advisor, level, key, text, since}], state: {day, active, cleared, hist}}}
 */
export function advise(report, prevState = null) {
  const day = report?.day ?? 0;
  const prev = prevState && prevState.day === day - 1 ? prevState : null;
  const activeIn = prev?.active || {};   // key → {level, since}
  const clearedIn = prev?.cleared || {}; // key → day it cleared
  const active = {};
  const cleared = { ...clearedIn };
  const histIn = prev?.hist || {};         // key → last N raw daily values (smooth rules)
  const hist = {};
  const messages = [];
  for (const rule of RULES) {
    let v = rule.metric(report);
    if (rule.smooth && v !== null) {
      const h = (hist[rule.key] = [...(histIn[rule.key] || []), v].slice(-rule.smooth));
      v = h.reduce((a, b) => a + b, 0) / h.length;
    }
    if (v === null) {
      // not applicable today (no fires, no idle wings, …): an active message clears immediately
      if (activeIn[rule.key]) cleared[rule.key] = day;
      continue;
    }
    const crossed = (rule.dir === 'below')
      ? v <= rule.start                 // bad when at/below start (trust, cash, morale, biodiversity)
      : v >= rule.start;                // bad when at/above start (deaths, poach risk…)
    const recovered = (rule.dir === 'below')
      ? v > rule.clear
      : v < rule.clear;
    const was = activeIn[rule.key];
    if (was) {
      if (recovered) {
        cleared[rule.key] = day; // hysteresis band left: clear and start the cooldown clock
      } else {
        active[rule.key] = was;  // sticky until the recovery line is crossed
        messages.push({ advisor: rule.advisor, level: was.level, key: rule.key, since: was.since, text: rule.text(report, v) });
      }
    } else if (crossed) {
      const cooled = cleared[rule.key] === undefined || day - cleared[rule.key] >= COOLDOWN_DAYS;
      if (cooled) {
        active[rule.key] = { level: rule.level, since: day };
        messages.push({ advisor: rule.advisor, level: rule.level, key: rule.key, since: day, text: rule.text(report, v) });
        delete cleared[rule.key];
      }
      // still on cooldown: stay silent this cycle (the metric will still be bad tomorrow)
    }
  }
  messages.sort((a, b) => LEVEL_RANK[b.level] - LEVEL_RANK[a.level] || a.key.localeCompare(b.key));
  return { messages, state: { day, active, cleared, hist } };
}

/** The three personas (ui portraits). */
export const ADVISORS = Object.freeze([
  { id: 'ecologist', name: 'Ecologist', icon: 'species' },
  { id: 'treasurer', name: 'Treasurer', icon: 'coin' },
  { id: 'liaison', name: 'Community liaison', icon: 'social' },
]);

export { clamp01 };
