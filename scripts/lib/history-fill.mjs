// Last year's results for the board's `history` table (the page's "last yr"), from the Event Analyzer's published data.json
// (2026-12-24). A sales row goes to a board show when both carry the same VectorConnect event number and the same dates, give
// or take the set-up and tear-down days; a result already there is never touched. Everything else is listed with why. This
// file decides; `board history fill` reads the board and writes. Pure.
import { seriesKey } from './series.mjs';

const NUMBER = /^\s*([A-Za-z]{0,2}\d{1,10})\s*[-–—]\s*(.*)$/;      // "00090355 - Tyson Wells Show": the analyzer's own rule (its lib/merge.js idOf)
const DAY = /^\d{4}-\d{2}-\d{2}/;
const SLACK_DAYS = 3;                                              // VectorConnect's days include set-up or tear-down (0 to 2 apart on 2026's 60 matches)
const key = n => String(n ?? '').trim().replace(/^0+/, '').toUpperCase();
const apart = (a, b) => Math.abs(Date.parse(a) - Date.parse(b)) / 864e5;
const yearOf = e => +(e.year || e.season || 0);
const baseId = id => String(id).replace(/^\d{4}-/, '');
export const blank = cell => !cell || cell.cpo == null || cell.cpo === '';
const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
const span = (a, b) => { const [y, m, d] = a.split('-').map(Number), [, m2, d2] = b.split('-').map(Number); return `${MONTHS[m - 1]} ${d}${a === b ? '' : `-${m2 === m ? '' : MONTHS[m2 - 1] + ' '}${d2}`}, ${y}`; };
function days(e) {
  const all = [e.startDate, e.endDate, ...(e.dates || []), ...(e.booths || []).flatMap(b => b.dates || [])].filter(d => DAY.test(d || '')).sort();
  return all.length ? [all[0], all[all.length - 1]] : null;
}

const worked = e => (e.booths || []).some(b => (b.shifts || []).some(s => (s.slots || []).some(x => x && x.rep && x.rep !== '__X__' && !x.notWorked)));

/** The file's rows for one year. Throws on a file of another shape, or one with nothing for that year. */
export function salesRows(file, year) {
  const list = file && Array.isArray(file.events) ? file.events : null;
  const right = 'It reads the Event Analyzer\'s data.json: { events: [ { eventRaw: "00090355 - Show Name", startDate, endDate, total, orders } ] }';
  if (!list || !list.length || !list.every(r => r && typeof r.eventRaw === 'string' && DAY.test(r.startDate || '') && DAY.test(r.endDate || '') && Number.isFinite(r.total) && Number.isFinite(r.orders)))
    throw new Error(`not a file this can use: every row needs eventRaw, startDate, endDate, total and orders. ${right}`);
  const rows = list.filter(r => +r.startDate.slice(0, 4) === year).map(r => {
    const m = NUMBER.exec(r.eventRaw);
    return { vc: m ? m[1] : '', name: (m ? m[2] : r.eventRaw).trim(), start: r.startDate.slice(0, 10), end: r.endDate.slice(0, 10), cpo: Math.round(r.total), orders: r.orders };
  });
  if (!rows.length) throw new Error(`the file has no ${year} events`);
  return rows;
}

/** -> { fill, already, unmatched, missing }. missing = the year's finished shows someone worked that would still have no result. */
export function planHistoryFill({ events, history, rows, year, today }) {
  const shows = events.filter(e => yearOf(e) === year), hist = new Map(history.map(h => [h.id, h]));
  const cellOf = base => ((hist.get(base) || {}).years || {})[year];
  const byNumber = new Map(); for (const e of shows) if (key(e.vcNumber)) byNumber.set(key(e.vcNumber), [...(byNumber.get(key(e.vcNumber)) || []), e]);
  const kept = new Map(); for (const h of history) { const c = (h.years || {})[year]; if (c && key(c.vc) && !blank(c)) kept.set(key(c.vc), h.id); }
  const sold = new Map(); for (const r of rows) sold.set(key(r.vc), (sold.get(key(r.vc)) || 0) + 1);
  const fill = [], already = [], unmatched = [];
  for (const r of rows) {
    const no = (why, extra = {}) => unmatched.push({ ...r, why, ...extra });
    const there = (base, name) => already.push({ base, name, vc: r.vc, board: cellOf(base).cpo, cpo: r.cpo });
    if (!r.vc) { no('no event number in its name'); continue; }
    const same = byNumber.get(key(r.vc)) || [];
    if (!same.length) {
      if (kept.has(key(r.vc))) { there(kept.get(key(r.vc)), r.name); continue; }
      // the board started in September 2026: a spring show is on it only as next year's. Said as a command to run, never filled:
      // the name alone is not proof
      const next = r.cpo > 0 && seriesKey(r.name) ? events.filter(e => yearOf(e) === year + 1 && DAY.test(e.startDate || '') && seriesKey(e.name) === seriesKey(r.name)
        && apart(e.startDate, `${year + 1}${r.start.slice(4)}`) <= 14 && blank(cellOf(baseId(e.id)))) : [];
      no(`no ${year} show on the board has this number`, next.length === 1 ? { hint: `history set ${baseId(next[0].id)} ${year} ${r.cpo} ${r.orders}`, hintName: next[0].name } : {}); continue;
    }
    if (same.length > 1) { no(`${same.length} shows on the board share this number, and the file has one total for all of them`); continue; }
    if (sold.get(key(r.vc)) > 1) { no('the file has this number more than once'); continue; }
    const e = same[0], base = baseId(e.id), d = days(e);
    if (!blank(cellOf(base))) { there(base, e.name); continue; }
    if (!d) { no(`${e.name} has no dates on the board`); continue; }
    if (apart(r.start, d[0]) > SLACK_DAYS || apart(r.end, d[1]) > SLACK_DAYS) { no(`the dates don't agree: sales ${span(r.start, r.end)}, the board has ${e.name} on ${span(...d)}`); continue; }
    if (r.end >= today || d[1] >= today) { no('the show is not over'); continue; }
    if (!r.cpo && !r.orders) { no('$0 on 0 orders: not worked, or its orders are not in yet'); continue; }
    const cur = cellOf(base) || {};
    fill.push({ base, name: e.name, cpo: r.cpo, orders: cur.orders ?? r.orders, date: r.start, vc: r.vc });
  }
  const now = new Set(fill.map(f => f.base));
  const missing = shows.filter(e => { const d = days(e); return d && d[1] < today && worked(e) && !now.has(baseId(e.id)) && blank(cellOf(baseId(e.id))); }).length;
  return { fill, already, unmatched, missing };
}
