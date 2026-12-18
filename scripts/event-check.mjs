#!/usr/bin/env node
/*
  event-check — the Wednesday Event Check, against the board instead of the Google Sheet, unattended.

  A rep's name on the board is a promise; a row in VectorConnect is a booking. This finds every staffed
  show whose promise has no booking behind it, writes VC's live status and event number back onto the
  board, and hands the result to rsd-shift-picking, which builds the texts (JP's list, the rep updates)
  and asks Alan before anything goes out.

  Inputs: the board (Supabase) and a VC "My Events" pull (rsd-shift-picking/pull-vc-events.js: Matt Foss,
  filtered on End Date over a window this script computes). Matching lives in lib/match.mjs.

  Writes, only on --apply and only when the VC pull passes its checks:
    upcoming events: vcNumber, vcStatus (verbatim), status (the board's vocabulary), dead, vcCheckedAt
    past events:     vcNumber, vcStatus, vcCheckedAt (a finished show that VC has since closed out must
                     not turn into "Cancelled" on the board)
  Mesa weekends: only their month's VC number and status (vcNumber, vcStatus, vcMonths when a weekend runs into the
  next month); Mesa is never judged booked or not. Never writes a number two unrelated events both claim, or an event whose
  board VC number is missing from the pull (flagged instead). The Sheet is never written (Alan,
  2026-09-23: the board carries VC status now).
  A show the booking sweep requested ("Booking Request Submitted", vcRequestedAt) keeps that status while
  Olean works it: requestPendingDays (14) with no VC record, then it goes back to "Booking Request Needed"
  and is flagged as a stale request. Once VC has the record, VC's status takes over as for any show.

  Usage:
    event-check.mjs --window [--through YYYY-MM-DD]  print the VC window for today's scope as JSON
    event-check.mjs --vc <pull.json> [--through YYYY-MM-DD] [--apply] [--sync-report <sheet-sync.json>] [--status-defs <defs.json>] [--rulings <event-rulings.json>] [--date YYYY-MM-DD]
  --through: the research runs' scope ends on that day instead of scopeDaysAhead (200) days from today.
  --rulings: rsd-shift-picking's data/event-rulings.json. A global (not rep-scoped) "not-worked" ruling
  whose event text is inside the board name and whose dates cover the event means Alan ruled the show is
  not happening: it is dead on the board whatever VC still says (Cochise County Fair 2026, "we could not
  get in"), and the rep texts use the ruling's repReason. VC's own status is kept verbatim beside it.
  Outputs: out/event-check/latest.json (+ a dated copy), out/reports/Event_Check_<label>_<date>.xlsx,
           out/reports/event-check-<date>.md
  Exit: 0 ok · 1 error · 4 the VC pull is unusable (nothing written) · 5 a safety check refused the write
*/
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { boardApi } from './lib/board-api.mjs';
import { isMain } from './lib/is-main.mjs';
import { matchAll, duplicateClaims, statusCategory, CATEGORY_LABEL, effectiveDate, lastDay, dateCellsOff, inRun, addDaysIso, dayDiff, normName, nameScore } from './lib/match.mjs';
import { boardStatus, isSEday, XLSX_PATHS } from './parse-sheet.mjs';

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const args = process.argv.slice(2);
const flag = f => args.includes(f);
const opt = (f, d = null) => { const i = args.indexOf(f); return i > -1 && args[i + 1] && !args[i + 1].startsWith('--') ? args[i + 1] : d; };
const CFG = JSON.parse(fs.readFileSync(path.join(REPO, 'config', 'event-check.json'), 'utf8'));
const TODAY = opt('--date') || new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Phoenix' }).format(new Date());
const MESA = new RegExp(CFG.mesaPattern, 'i');
const t = v => String(v ?? '').replace(/\s+/g, ' ').trim();
const OUT_BASE = process.env.BOARD_OUT_DIR || path.join(REPO, 'out');          // tests point this at a temp dir
const OUT_EC = path.join(OUT_BASE, 'event-check'), OUT_R = path.join(OUT_BASE, 'reports');

/** Lead reps on real shifts (SE days are never shifts), as the board spells them. */
export function leadReps(e) {
  const out = [];
  for (const b of e.booths || []) for (const s of b.shifts || []) (s.slots || []).forEach((sl, i) => {
    const r = t(sl && sl.rep);
    if (!r || r === '__X__' || isSEday((b.days || [])[i])) return;
    for (const one of r.split(' / ')) if (t(one) && !out.includes(t(one))) out.push(t(one));
  });
  return out;
}
/** The selling days of one board record (never SE days, never a stale cell outside the show's own run), sorted. */
export function sellingDays(e) {
  const first = effectiveDate(e, CFG.effectiveDateMaxDrift), last = lastDay(e, CFG.effectiveDateMaxDrift) || first;
  if (!first) return [];
  const out = new Set();
  const take = (days, dates) => (dates || []).forEach((d, i) => { if (d && d >= first && d <= last && !isSEday((days || [])[i])) out.add(d); });
  take(e.days, e.dates);
  for (const b of e.booths || []) take(b.days || e.days, (b.dates && b.dates.length) ? b.dates : e.dates);
  if (!out.size) out.add(first);
  return [...out].sort();
}
const shiftCount = e => (e.booths || []).reduce((n, b) => n + (b.shifts || []).reduce((m, s) => m + (s.slots || []).filter((sl, i) => t(sl.rep) && t(sl.rep) !== '__X__' && !isSEday((b.days || [])[i])).length, 0), 0);

// --through YYYY-MM-DD (2026-12-08, the first pass and final check): the meeting's range, up to about 8 months past it,
// replaces only the scopeDaysAhead upper bound. The lower bound and the --window padding are as they were; without it
// nothing changes.
const THROUGH = opt('--through');
const realDay = d => /^\d{4}-\d{2}-\d{2}$/.test(d) && !isNaN(Date.parse(d + 'T12:00:00Z')) && new Date(d + 'T12:00:00Z').toISOString().slice(0, 10) === d;
function inScope(e) {
  const d = e.weekend || e.startDate;
  return d && d >= addDaysIso(TODAY, -(CFG.scopeDaysBack ?? 60)) && d <= (THROUGH || addDaysIso(TODAY, CFG.scopeDaysAhead ?? 200));
}
// VC's own text varies in case ("OK to Book" vs the list's "Ok To Book") and truncates long names
// ("Pending CO - See Timeline"); both are on the list. Anything else is worth telling Alan about.
const onList = (s, list) => { const l = String(s || '').toLowerCase(); return list.some(x => x.toLowerCase() === l || (l.length >= 12 && x.toLowerCase().startsWith(l))); };

async function main() {
  if (flag('--through') && !(THROUGH && realDay(THROUGH))) throw new Error(`--through YYYY-MM-DD (got ${THROUGH || 'nothing'})`);
  const api = boardApi({ actor: 'service:event-check' });
  const allEvents = await api.events(), events = allEvents.filter(inScope);

  if (flag('--window')) {
    // Effective dates, not raw end dates: a typo'd year on one row (12/12/2027 for a Dec 2026 show) must not
    // stretch the pull a year. VC filters on End Date, so the far end gets room for a multi-week run.
    const effs = events.map(e => effectiveDate(e, CFG.effectiveDateMaxDrift)).filter(Boolean).sort();
    if (!effs.length) throw new Error('no board events in scope; nothing to check');
    const pad = CFG.vcWindowPadDays ?? 30;
    console.log(JSON.stringify({ from: addDaysIso(effs[0], -pad), to: addDaysIso(effs[effs.length - 1], Math.max(pad, 45)), events: events.length, coordinator: CFG.coordinator }));
    return 0;
  }

  const vcPath = opt('--vc');
  if (!vcPath || !fs.existsSync(vcPath)) throw new Error('--vc <pull.json> is required (rsd-shift-picking/pull-vc-events.js writes it)');
  const vc = JSON.parse(fs.readFileSync(vcPath, 'utf8'));
  const rows = (vc.rows || []).map(r => ({ ...r, eventNumber: t(r.eventNumber) }));
  const syncReport = opt('--sync-report') && fs.existsSync(opt('--sync-report')) ? JSON.parse(fs.readFileSync(opt('--sync-report'), 'utf8')) : null;
  const defs = opt('--status-defs') && fs.existsSync(opt('--status-defs')) ? JSON.parse(fs.readFileSync(opt('--status-defs'), 'utf8')) : null;
  const rulings = opt('--rulings') && fs.existsSync(opt('--rulings')) ? (JSON.parse(fs.readFileSync(opt('--rulings'), 'utf8')).rulings || []) : [];
  // the stat system's matching (lib/reconcile.js rulingFor): the ruling's event text inside the name, dates inside [from, to]
  const notHappening = e => { const n = String(e.name || '').toLowerCase(), d = effectiveDate(e, CFG.effectiveDateMaxDrift);
    return rulings.find(r => !r.rep && r.ruling === 'not-worked' && r.event && n.includes(String(r.event).toLowerCase()) && d && d >= (r.from || '0000') && d <= (r.to || '9999')) || null; };
  const result = { date: TODAY, runAt: new Date().toISOString(), mode: flag('--apply') ? 'apply' : 'dry', written: false,
    vc: { pulledAt: vc.pulledAt || null, rows: rows.length, coordinator: vc.coordinator || CFG.coordinator, window: vc.window || null } };

  if (rows.length < (CFG.checkWrite.minVcRows ?? 20)) {
    result.stopped = `the VC pull has ${rows.length} rows (expected well over ${CFG.checkWrite.minVcRows}); refusing to judge anything against it`;
    await write(result, []);
    console.error('event-check: ' + result.stopped);
    return 4;
  }

  // ---- match
  const byId = new Map(events.map(e => [e.id, e]));
  const facts = events.map(e => {
    const reps = leadReps(e);
    // the show's own last day, not the raw End Date cell: a cell from another edition (Pinetop-Lakeside 2026: Oct 27
    // on a Sep 25-27 show) kept a finished show on JP's list, and last year's dates made a 2027 show count as over
    const end = lastDay(e, CFG.effectiveDateMaxDrift) || '';
    return { e, reps, staffed: reps.length > 0, mesa: MESA.test(e.name), upcoming: end >= TODAY, past: end < TODAY, end, cellsOff: dateCellsOff(e, CFG.effectiveDateMaxDrift) };
  });
  const toMatch = facts.filter(f => !f.mesa && (f.staffed || t(f.e.vcNumber)));
  const { results, claims } = matchAll(toMatch.map(f => f.e), rows, CFG);
  const dupes = duplicateClaims(claims, byId);
  const suspicious = new Set(dupes.filter(d => !d.legit).flatMap(d => d.ids));

  // ---- judge every checked event
  const out = [];
  const patches = [];
  const costChanges = [];
  const statusesSeen = new Map();
  for (const r of rows) statusesSeen.set(r.status, (statusesSeen.get(r.status) || 0) + 1);
  for (const f of toMatch) {
    const e = f.e, m = results.get(e.id) || {};
    const row = m.row || null;
    const beforeStatus = t(e.vcStatus), beforeCat = statusCategory(beforeStatus, { past: f.past });
    let vcStatus = row ? t(row.status) : '', cat = row ? statusCategory(vcStatus, { past: f.past }) : 'no-vc';
    const notes = [];
    if (m.note) notes.push(m.note);
    if (m.numberMissing && !row) { vcStatus = beforeStatus; cat = beforeStatus ? statusCategory(beforeStatus, { past: f.past }) : 'no-vc'; notes.push('last known status kept'); }
    if (suspicious.has(e.id)) notes.push(`VC ${row && row.eventNumber} is also claimed by an unrelated event; not written`);
    const ruled = notHappening(e);
    if (ruled) { cat = 'dead'; notes.push(`Alan's ruling: ${ruled.note || 'not happening'}${row ? ` (VC still shows ${vcStatus})` : ''}`); }
    const openQuestion = !!m.placeholder && !ruled;
    // a booking request the sweep submitted is in Olean's hands until VC shows the record (or it goes stale)
    const requestedAt = t(e.vcRequestedAt), submitted = t(e.status) === 'Booking Request Submitted';
    const requestAge = requestedAt ? dayDiff(TODAY, requestedAt) : null;
    const requestPending = !row && submitted && requestAge !== null && requestAge <= (CFG.requestPendingDays ?? 14);
    const staleRequest = !row && submitted && !requestPending;
    if (requestPending) notes.push(`booking request submitted ${requestedAt}; waiting on Olean`);
    if (staleRequest) notes.push(requestedAt ? `booking request submitted ${requestedAt}, still no VC record after ${requestAge} days` : 'marked Booking Request Submitted with no request date');
    const rec = {
      id: e.id, name: e.name, weekend: e.weekend, startDate: e.startDate, endDate: e.endDate, effective: m.effective || effectiveDate(e),
      lastDay: f.end || null, dateCellsOff: f.cellsOff, upcoming: f.upcoming, staffed: f.staffed, reps: f.reps, shifts: shiftCount(e), sheetStatus: t(e.sheetStatus), boardStatus: t(e.status),
      vcNumber: row ? row.eventNumber : t(e.vcNumber), vcStatus, vcStart: row ? row.startDate : null, vcEnd: row ? row.endDate : null, vcName: row ? row.name : null,
      matchedBy: m.by || null, score: m.score || 0, category: cat, before: { vcStatus: beforeStatus, category: beforeCat, vcNumber: t(e.vcNumber), status: t(e.status) },
      dateMismatch: !!m.dateMismatch, numberMissing: !!m.numberMissing && !row, suspicious: suspicious.has(e.id), openQuestion,
      mismatchRow: m.mismatchRow ? { eventNumber: m.mismatchRow.eventNumber, name: m.mismatchRow.name, startDate: m.mismatchRow.startDate, endDate: m.mismatchRow.endDate, status: m.mismatchRow.status } : null,
      notes, ruling: ruled ? { note: ruled.note || '', reason: ruled.repReason || '' } : null,
      vcRequestedAt: requestedAt || null, requestPending, staleRequest,
    };
    out.push(rec);

    // the write-back
    if (suspicious.has(e.id) || (rec.numberMissing && !ruled)) continue;
    const patch = {};
    if (ruled) {
      // Alan's word outranks VC's status, past or upcoming: the show is not happening.
      if (row && t(e.vcNumber) !== row.eventNumber) patch.vcNumber = row.eventNumber;
      if (row && t(e.vcStatus) !== vcStatus) patch.vcStatus = vcStatus;
      if (t(e.status) !== 'Cancelled') patch.status = 'Cancelled';
      if (!e.dead) patch.dead = true;
      if (Object.keys(patch).length) { patch.vcCheckedAt = TODAY; patches.push({ id: e.id, name: e.name, patch, before: { status: t(e.status), vcStatus: t(e.vcStatus), vcNumber: t(e.vcNumber), dead: !!e.dead } }); }
      continue;
    }
    if (row) {
      if (t(e.vcNumber) !== row.eventNumber) patch.vcNumber = row.eventNumber;
      if (t(e.vcStatus) !== vcStatus) patch.vcStatus = vcStatus;
      // Cost: VectorConnect's Event Cost always wins (Alan, 2026-10-06: "Rule is to ALWAYS go off of VC"). Written for
      // past and upcoming shows alike, in the board's whole-dollar form, and marked costSource VC so the Sheet sync
      // stops carrying the Sheet's cost cell over it. Not when VC has no cost yet, not on a per-month cost (Mesa is
      // never matched here anyway), and not when several board rows share the one VC record (its cost is the whole run's).
      const vcCost = Math.round(Number(row.eventCost) || 0);
      const soleClaim = (claims.get(row.eventNumber) || []).length <= 1;
      if (vcCost > 0 && soleClaim && (t(e.costBasis) || 'date') === 'date') {
        if (Number(e.costNum) !== vcCost) {
          patch.cost = `$${vcCost.toLocaleString('en-US')}`; patch.costNum = vcCost; patch.costSource = 'VC';
          if (t(e.costSource) !== 'VC') patch.costWas = t(e.cost);
          costChanges.push({ id: e.id, name: e.name, weekend: e.weekend, from: t(e.cost) || 'none', to: patch.cost });
        } else if (t(e.costSource) !== 'VC') patch.costSource = 'VC';
      }
      if (f.upcoming) {
        const bs = boardStatus(vcStatus, '', rec.shifts);
        if (t(e.status) !== bs.status) patch.status = bs.status;
        if (!!e.dead !== !!bs.dead) patch.dead = !!bs.dead;
      }
    } else if (f.upcoming && f.staffed && !openQuestion && t(e.status) !== 'Booking Request Needed' && !t(e.vcNumber) && !requestPending) {
      patch.status = 'Booking Request Needed';
    }
    if (Object.keys(patch).length) { patch.vcCheckedAt = TODAY; patches.push({ id: e.id, name: e.name, patch, before: { status: t(e.status), vcStatus: t(e.vcStatus), vcNumber: t(e.vcNumber), dead: !!e.dead } }); }
  }

  // ---- Mesa: one VC record per calendar month, one board record per weekend (Alan, 2026-10-14: "Mesa should be
  // listed as an event"). Each Mesa weekend gets the VC number and status of the month its days are in, so SUNNY can
  // give a rep the number to tab an order under (Leslie Van Hoy could not, 2026-10-10). A weekend that runs into the
  // next month (Oct 30 - Nov 1) also carries vcMonths, day by day: each shift is tabbed in the month of its own date
  // (the shift cost agent's rule). The board status, the cost and the reps are left as they are: Mesa is a standing
  // contract set by hand and the series shares one cost. Mesa is still never judged booked or not here (no JP list,
  // no texts, not in result.events); a month VC does not show as Booked is reported instead.
  const mesaRows = rows.filter(r => MESA.test(r.name) && !(CFG.placeholders || []).includes(r.eventNumber));
  const monthOf = d => { const hits = mesaRows.filter(r => r.startDate <= d && d <= (r.endDate || r.startDate)); return hits.length > 1 ? 'ambiguous' : hits[0] || null; };
  const mesa = { weekends: 0, carrying: 0, months: new Map(), noMonth: [], ambiguous: [] };
  for (const f of facts.filter(x => x.mesa && !x.e.dead)) {
    const e = f.e, days = sellingDays(e);
    if (!days.length) continue;
    mesa.weekends++;
    const spans = [];
    let unclear = false;
    for (const d of days) {
      const r = monthOf(d);
      if (r === 'ambiguous') { unclear = true; break; }
      const num = r ? r.eventNumber : '', status = r ? t(r.status) : '';
      if (r) mesa.months.set(r.eventNumber, r);
      const last = spans[spans.length - 1];
      if (last && last.vcNumber === num) last.to = d; else spans.push({ from: d, to: d, vcNumber: num, vcStatus: status });
    }
    if (unclear) { mesa.ambiguous.push({ id: e.id, weekend: e.weekend }); continue; }
    if (!spans[0].vcNumber) { mesa.noMonth.push({ id: e.id, weekend: e.weekend }); continue; }
    mesa.carrying++;
    const patch = {};
    if (t(e.vcNumber) !== spans[0].vcNumber) patch.vcNumber = spans[0].vcNumber;
    if (t(e.vcStatus) !== spans[0].vcStatus) patch.vcStatus = spans[0].vcStatus;
    const split = spans.length > 1 ? spans : null;
    if (JSON.stringify(e.vcMonths ?? null) !== JSON.stringify(split)) patch.vcMonths = split;
    // The price is never touched here, but once VC has the month Booked at the very price the board shows, it is marked
    // confirmed (Alan, 2026-12-18: label every cost confirmed, last year's or unconfirmed; the page's costState).
    const first = mesa.months.get(spans[0].vcNumber), vcCost = Math.round(Number(first.eventCost) || 0), mk = e.costMark || {};
    if (vcCost > 0 && /^booked/i.test(t(first.status)) && vcCost === Number(e.costNum) && !(mk.kind === 'confirmed' && mk.cost === vcCost)) {
      patch.costMark = { kind: 'confirmed', cost: vcCost, by: 'VectorConnect', at: TODAY };
    }
    if (Object.keys(patch).length) { patch.vcCheckedAt = TODAY; patches.push({ id: e.id, name: e.name, patch, before: { status: t(e.status), vcStatus: t(e.vcStatus), vcNumber: t(e.vcNumber), dead: !!e.dead } }); }
  }
  const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
  result.mesa = {
    weekends: mesa.weekends, carrying: mesa.carrying,
    months: [...mesa.months.values()].sort((a, b) => a.startDate.localeCompare(b.startDate)).map(r => ({ month: MONTHS[+r.startDate.slice(5, 7) - 1], vcNumber: r.eventNumber, status: t(r.status), booked: statusCategory(t(r.status)) === 'booked', from: r.startDate, to: r.endDate })),
    noMonth: mesa.noMonth, ambiguous: mesa.ambiguous,
  };

  // ---- alias candidates: an unmatched staffed show sharing a weekend and a city with an unclaimed VC row
  const claimed = new Set([...claims.keys()]);
  const cityOf = s => normName(String(s || '').split(',')[0]);
  // (never a placeholder, and never for Queen Creek, which matches only on its exact date)
  const QCFM = new RegExp(CFG.qcfmPattern, 'i'), placeholder = new Set((CFG.placeholders || []).map(String));
  for (const r of out.filter(x => x.category === 'no-vc' && x.staffed && !x.numberMissing && !x.openQuestion && !QCFM.test(x.name))) {
    const e = byId.get(r.id), city = cityOf(e.cityState);
    r.aliasCandidates = rows.filter(v => !claimed.has(v.eventNumber) && !placeholder.has(v.eventNumber) && inRun(r.effective, v, CFG.dateSlackDays ?? 4) && city && cityOf(v.city) === city)
      .slice(0, 3).map(v => ({ eventNumber: v.eventNumber, name: v.name, startDate: v.startDate, endDate: v.endDate, status: v.status }));
  }

  // ---- booked in VectorConnect, not on the board (Alan, 2026-10-26). The March 5-7 2027 Maricopa County Home &
  // Landscape Show was Booked in VC (00096371) and on no Sheet, so no load brought it over, and everything above only
  // looks at shows the board has staffed. Here every board show of any year counts, by its VC number or by the usual
  // name-and-date match; Mesa (one record a month, handled above), the placeholder, a holiday mall kiosk (the kiosks
  // table: VC keeps the malls as events), a record in config vcOnlyOk (Alan said it stays off the board) and anything
  // outside the division (config division: Arizona, New Mexico, El Paso) are left out.
  const kiosks = await api.rows('kiosks').catch(() => []);
  const placeholders = new Set((CFG.placeholders || []).map(String));
  const okOff = (CFG.vcOnlyOk || []).map(x => ({ ...x, re: x.match ? new RegExp(x.match, 'i') : null }));
  const leftOff = r => okOff.some(x => String(x.vcNumber || '') === r.eventNumber || (x.re && x.re.test(r.name)));
  // only the division's own ground (Alan, 2026-10-26: "anything not on our division (arizona, new mexico, el paso) please
  // leave it off"), by VC's state field; a record with no state is kept
  const DIV = CFG.division || {};
  const inDivision = r => { const st = t(r.state).toUpperCase(); return !st || (DIV.states || []).includes(st)
    || (DIV.cities || []).some(c => c.state === st && normName(c.city) === normName(r.city)); };
  const boardNums = new Set(allEvents.map(e => t(e.vcNumber)).filter(Boolean));
  const notMesa = allEvents.filter(e => !MESA.test(e.name));
  const anyClaims = matchAll(notMesa, rows, CFG).claims;
  const isKiosk = r => kiosks.some(k => String(k.year) === String(r.startDate).slice(0, 4)
    && [r.name, r.location].some(n => normName(n).includes(normName(k.name)) || nameScore(k.name, n) >= (CFG.minScore ?? 0.5)));
  // the same show on the board on another weekend (Spring Carefree: VC Mar 5-7 Booked, the board 3/26 Prospective) is
  // a date to fix there, not a show to add: the closest same-named board show within 60 days is named beside it
  // ("(Formerly SAHBA)" and the like set aside). Never for Queen Creek Family Market: each date is its own booking.
  const QC = new RegExp(CFG.qcfmPattern, 'i'), bare = s => String(s || '').replace(/\([^)]*\)/g, ' ');
  const elsewhere = r => QC.test(r.name) ? null : notMesa.map(e => ({ e, d: Math.abs(dayDiff(effectiveDate(e, CFG.effectiveDateMaxDrift) || e.weekend || '1900-01-01', r.startDate)) }))
    .filter(x => x.d <= 60 && nameScore(bare(x.e.name), bare(r.name)) >= 0.85).sort((a, b) => a.d - b.d)[0]?.e || null;
  const bookedNotOnBoard = rows.filter(r => /^booked/i.test(t(r.status)) && (r.endDate || r.startDate || '') >= TODAY && !MESA.test(r.name)
      && !placeholders.has(r.eventNumber) && !boardNums.has(r.eventNumber) && !anyClaims.has(r.eventNumber) && !leftOff(r) && !isKiosk(r) && inDivision(r))
    .sort((a, b) => String(a.startDate).localeCompare(String(b.startDate)))
    .map(r => { const b = elsewhere(r);
      return { vcNumber: r.eventNumber, name: t(r.name), startDate: r.startDate, endDate: r.endDate || r.startDate, city: t(r.city), location: t(r.location), status: t(r.status), cost: Math.round(Number(r.eventCost) || 0),
        board: b ? { id: b.id, name: b.name, weekend: b.weekend, status: t(b.status) } : null }; });

  // ---- safety checks before any write
  const numbered = toMatch.filter(f => t(f.e.vcNumber) && !(CFG.placeholders || []).includes(t(f.e.vcNumber)));
  const found = numbered.filter(f => rows.some(r => r.eventNumber === t(f.e.vcNumber))).length;
  const foundShare = numbered.length ? found / numbered.length : 1;
  const matchedUpcoming = out.filter(r => r.upcoming && r.vcStatus).length;
  const statusChanges = patches.filter(p => 'status' in p.patch).length;
  const refuse = [];
  if (foundShare < (CFG.checkWrite.minNumberFoundShare ?? 0.7)) refuse.push(`only ${found} of ${numbered.length} VC numbers already on the board are in this pull; the pull looks incomplete`);
  if (matchedUpcoming >= 10 && statusChanges > matchedUpcoming * (CFG.checkWrite.maxStatusChangeShare ?? 0.6)) refuse.push(`${statusChanges} status changes against ${matchedUpcoming} matched upcoming shows is implausible`);
  result.checks = { numbered: numbered.length, found, foundShare: +foundShare.toFixed(3), statusChanges, matchedUpcoming };

  // more cost changes at once than is believable: none is written (statuses still are), and the report says so
  const maxCost = CFG.checkWrite.maxCostChanges ?? 80;
  let costHeld = null;
  if (costChanges.length > maxCost) {
    costHeld = `${costChanges.length} board costs differ from VectorConnect's at once (limit ${maxCost}); no cost was changed`;
    for (const p of patches) for (const k of ['cost', 'costNum', 'costSource', 'costWas']) delete p.patch[k];
    for (let i = patches.length - 1; i >= 0; i--) if (!Object.keys(patches[i].patch).filter(k => k !== 'vcCheckedAt').length) patches.splice(i, 1);
  }
  result.costs = { changed: costHeld ? [] : costChanges, held: costHeld, wouldChange: costHeld ? costChanges : [] };

  let code = 0;
  if (refuse.length) { result.stopped = refuse.join('; ') + '. Nothing written.'; code = 5; }
  else if (flag('--apply')) {
    for (const p of patches) await api.patchEvent(p.id, p.patch);
    result.written = true;
  }
  result.patches = patches.map(p => ({ id: p.id, name: p.name, fields: Object.keys(p.patch).filter(k => k !== 'vcCheckedAt'), before: p.before, after: p.patch }));

  // ---- the numbers Alan leads with, and the rest of the picture
  const live = out.filter(r => r.upcoming && r.staffed);
  result.headline = {
    staffedUpcoming: live.length,
    noBooking: live.filter(r => r.category === 'no-vc' && !r.numberMissing && !r.openQuestion && !r.requestPending).length,
    requestsPending: live.filter(r => r.requestPending).length,
    notFullyBooked: live.filter(r => r.category !== 'booked').length,
    deadWithReps: live.filter(r => r.category === 'dead').length,
    openQuestions: live.filter(r => r.openQuestion).length,
    mesaExcluded: facts.filter(f => f.mesa && f.staffed && f.upcoming).length,
  };
  result.byCategory = Object.fromEntries(Object.keys(CATEGORY_LABEL).map(k => [k, live.filter(r => r.category === k).length]));
  result.delta = {
    statusMoved: out.filter(r => r.vcStatus && r.before.vcStatus && r.vcStatus !== r.before.vcStatus).map(r => ({ id: r.id, name: r.name, weekend: r.weekend, from: r.before.vcStatus, to: r.vcStatus })),
    resolved: out.filter(r => r.upcoming && r.staffed && r.category === 'booked' && r.before.category !== 'booked').map(r => ({ id: r.id, name: r.name, weekend: r.weekend, from: r.before.vcStatus || 'no VC record', to: r.vcStatus })),
    newlyFlagged: out.filter(r => r.upcoming && r.staffed && r.category !== 'booked' && r.before.category === 'booked').map(r => ({ id: r.id, name: r.name, weekend: r.weekend, from: r.before.vcStatus, to: r.vcStatus || 'no VC record' })),
  };
  result.flags = {
    sheetSaysBooked: live.filter(r => /^booked/i.test(r.sheetStatus) && r.category !== 'booked').map(r => ({ id: r.id, name: r.name, weekend: r.weekend, sheet: r.sheetStatus, vc: r.vcStatus || 'no VC record' })),
    offListStatuses: [...statusesSeen].filter(([s]) => s && !onList(s, CFG.vcStatuses || [])).map(([s, n]) => ({ status: s, count: n })),
    duplicates: dupes.map(d => ({ number: d.number, legit: d.legit, events: d.ids.map(id => byId.get(id)?.name) })),
    numberMissing: out.filter(r => r.numberMissing).map(r => ({ id: r.id, name: r.name, weekend: r.weekend, vcNumber: r.vcNumber, lastKnown: r.vcStatus })),
    dateMismatches: out.filter(r => r.dateMismatch).map(r => ({ id: r.id, name: r.name, weekend: r.weekend, board: `${r.startDate || r.effective}..${r.endDate || ''}`, vc: r.vcStart ? `${r.vcStart}..${r.vcEnd}` : (r.mismatchRow ? `${r.mismatchRow.startDate}..${r.mismatchRow.endDate} (${r.mismatchRow.eventNumber})` : '') })),
    openQuestions: out.filter(r => r.openQuestion).map(r => ({ id: r.id, name: r.name, weekend: r.weekend, note: r.notes.join('; ') })),
    staleRequests: out.filter(r => r.staleRequest && r.upcoming).map(r => ({ id: r.id, name: r.name, weekend: r.weekend, requestedAt: r.vcRequestedAt })),
    aliasCandidates: out.filter(r => (r.aliasCandidates || []).length).map(r => ({ id: r.id, name: r.name, weekend: r.weekend, candidates: r.aliasCandidates })),
    pastProblems: out.filter(r => !r.upcoming && r.staffed && ['no-vc', 'dead'].includes(r.category)).map(r => ({ id: r.id, name: r.name, weekend: r.weekend, vc: r.vcStatus || 'no VC record' })),
    // Start/End Date cells the check set aside for the show's own days: wrong on the board until someone fixes them
    dateCellsOff: out.filter(r => r.dateCellsOff.length).map(r => ({ id: r.id, name: r.name, weekend: r.weekend, startDate: r.startDate || '', endDate: r.endDate || '', days: `${r.effective}..${r.lastDay}`, upcoming: r.upcoming })),
  };
  result.flags.ruledOff = out.filter(r => r.ruling).map(r => ({ id: r.id, name: r.name, weekend: r.weekend, vc: r.vcStatus || 'no VC record', note: r.ruling.note }));
  result.flags.bookedNotOnBoard = bookedNotOnBoard;
  result.aliasesUsed = out.filter(r => r.matchedBy === 'alias').map(r => ({ board: r.name, vc: r.vcName, number: r.vcNumber }));
  result.sync = syncReport ? { mode: syncReport.mode, wrote: syncReport.wrote, eventsTouched: syncReport.eventsTouched, slotChanges: syncReport.slotChanges,
    held: syncReport.held, conflicts: syncReport.conflicts, flagged: syncReport.flagged, created: syncReport.created, stopped: syncReport.stopped || null, unresolved: syncReport.unresolved } : null;
  result.events = out;
  await write(result, out, defs);
  console.log(summaryMd(result));
  return code;
}

// ---------- outputs ----------------------------------------------------------------------------
function fmtRange(a, b) {
  if (!a) return '';
  const d = s => { const [y, m, dd] = s.split('-').map(Number); return new Date(Date.UTC(y, m - 1, dd)); };
  const M = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  const x = d(a), y = b ? d(b) : x;
  if (+x === +y) return `${M[x.getUTCMonth()]} ${x.getUTCDate()}`;
  return x.getUTCMonth() === y.getUTCMonth() ? `${M[x.getUTCMonth()]} ${x.getUTCDate()}-${y.getUTCDate()}` : `${M[x.getUTCMonth()]} ${x.getUTCDate()}-${M[y.getUTCMonth()]} ${y.getUTCDate()}`;
}

export function summaryMd(r) {
  const h = r.headline || {}, md = [];
  md.push(`# Event check, ${r.date} (${r.mode}${r.written ? ', board updated' : ', board not written'})`, '');
  if (r.stopped) md.push(`**STOPPED:** ${r.stopped}`, '');
  if (h.staffedUpcoming != null) {
    md.push(`**${h.noBooking}** staffed upcoming shows have no booking in VectorConnect. **${h.notFullyBooked}** of ${h.staffedUpcoming} are not fully booked.`);
    md.push(`${h.deadWithReps} dead show(s) still have reps on them. Mesa Swapmeet is not judged here (${h.mesaExcluded} staffed weekends). VC pull: ${r.vc.rows} rows for ${r.vc.coordinator}.`);
    const ms = r.mesa;
    if (ms) {
      md.push(`Mesa Swapmeet: ${ms.carrying} weekend(s) carry their month's VectorConnect number${ms.months.length ? ` (${ms.months.map(m => `${m.month} ${m.vcNumber} ${m.status}`).join(', ')})` : ''}.`);
      for (const m of ms.months.filter(x => !x.booked)) md.push(`- ${m.month} ${m.vcNumber} is ${m.status} in VectorConnect; the board keeps the status set by hand.`);
      // one line per month, not per weekend: December through February would be 13 lines every Wednesday
      const waiting = new Map();
      for (const x of ms.noMonth) { const k = String(x.weekend).slice(0, 7); waiting.set(k, (waiting.get(k) || 0) + 1); }
      if (waiting.size) md.push(`- No VectorConnect Mesa record yet for ${[...waiting].map(([k, n]) => `${['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'][+k.slice(5, 7) - 1]} ${k.slice(0, 4)} (${n} weekend${n === 1 ? '' : 's'})`).join(', ')}; those weekends get the number once it is there.`);
      for (const x of ms.ambiguous) md.push(`- ${x.weekend} Mesa Market Place Swapmeet: two VectorConnect records cover the same day; not written.`);
    }
    if (h.openQuestions) md.push(`${h.openQuestions} open question(s) (placeholder records), not counted as missing.`);
    if (h.requestsPending) md.push(`${h.requestsPending} booking request(s) submitted and waiting on Olean, not counted as missing.`);
    md.push('', '## Since last week');
    md.push(`Resolved ${r.delta.resolved.length}, newly flagged ${r.delta.newlyFlagged.length}, status moved on ${r.delta.statusMoved.length}.`);
    for (const x of r.delta.resolved) md.push(`- resolved: ${x.weekend} ${x.name} (${x.from} -> ${x.to})`);
    for (const x of r.delta.newlyFlagged) md.push(`- newly flagged: ${x.weekend} ${x.name} (${x.from} -> ${x.to})`);
    const cc = r.costs || { changed: [] };
    if (cc.held) md.push('', `**Costs not changed:** ${cc.held}.`);
    if (cc.changed.length) { md.push('', `## Costs set from VectorConnect (${cc.changed.length})`); for (const x of cc.changed) md.push(`- ${x.weekend} ${x.name}: ${x.from} -> ${x.to}`); }
    const cats = Object.entries(r.byCategory).filter(([k, n]) => n && k !== 'booked');
    if (cats.length) { md.push('', '## Not fully booked, by what unblocks it'); for (const [k, n] of cats) md.push(`- ${CATEGORY_LABEL[k]}: ${n}`); }
    const f = r.flags;
    const vcOnly = f.bookedNotOnBoard || [], vcLine = x => `${fmtRange(x.startDate, x.endDate)} ${x.name} (${x.vcNumber}, ${x.status}${x.location ? `, ${x.location}` : ''}${x.city ? `, ${x.city}` : ''}${x.cost ? `, $${x.cost.toLocaleString('en-US')}` : ''})`;
    if (vcOnly.some(x => !x.board)) { md.push('', '## Booked in VectorConnect, not on the board (add it, or put it in config vcOnlyOk to leave it off)'); for (const x of vcOnly.filter(x => !x.board)) md.push(`- ${vcLine(x)}`); }
    if (vcOnly.some(x => x.board)) { md.push('', '## Booked in VectorConnect, on the board on another weekend (fix the date there)'); for (const x of vcOnly.filter(x => x.board)) md.push(`- ${vcLine(x)}: the board has ${x.board.name} on ${x.board.weekend}, ${x.board.status || 'no status'}`); }
    if (f.sheetSaysBooked.length) { md.push('', '## Column C says Booked, VectorConnect does not'); for (const x of f.sheetSaysBooked) md.push(`- ${x.weekend} ${x.name}: VC ${x.vc}`); }
    if (f.offListStatuses.length) md.push('', `Statuses not on the definitions list: ${f.offListStatuses.map(x => `${x.status} (${x.count})`).join(', ')}`);
    if ((f.ruledOff || []).length) { md.push('', "## Not happening by Alan's ruling (dead on the board whatever VC shows)"); for (const x of f.ruledOff) md.push(`- ${x.weekend} ${x.name}: VC ${x.vc}. ${x.note}`); }
    if (f.numberMissing.length) { md.push('', '## Board VC number not in this pull'); for (const x of f.numberMissing) md.push(`- ${x.weekend} ${x.name}: ${x.vcNumber} (last known ${x.lastKnown || 'none'})`); }
    const bad = f.duplicates.filter(d => !d.legit);
    if (bad.length) { md.push('', '## One VC number, two unrelated events (not written)'); for (const d of bad) md.push(`- ${d.number}: ${d.events.join(' / ')}`); }
    if (f.aliasCandidates.length) { md.push('', '## Possible name changes (confirm, and they match silently from then on)'); for (const x of f.aliasCandidates) md.push(`- ${x.weekend} ${x.name} -> ${x.candidates.map(c => `${c.eventNumber} ${c.name} (${c.status})`).join('; ')}`); }
    if (f.openQuestions.length) { md.push('', '## Open questions'); for (const x of f.openQuestions) md.push(`- ${x.weekend} ${x.name}: ${x.note}`); }
    if ((f.staleRequests || []).length) { md.push('', `## Booking requests with no VC record after ${CFG.requestPendingDays ?? 14} days (back to Booking Request Needed)`); for (const x of f.staleRequests) md.push(`- ${x.weekend} ${x.name}: requested ${x.requestedAt || '(no date)'}`); }
    if ((f.dateCellsOff || []).length) { md.push('', "## Start/End Date on the board disagrees with the show's own days (judged by the days; fix the cells)"); for (const x of f.dateCellsOff) md.push(`- ${x.weekend} ${x.name}: days ${fmtRange(...x.days.split('..'))}, Start ${x.startDate || '(blank)'}, End ${x.endDate || '(blank)'}`); }
  }
  if (r.sync) md.push('', `Sheet -> board sync: ${r.sync.eventsTouched} event(s), ${r.sync.slotChanges} shift change(s)${r.sync.wrote ? '' : ' (not written)'}; ${r.sync.held.length} held, ${r.sync.conflicts.length} conflict(s), ${r.sync.flagged.length} flagged.`);
  return md.join('\n');
}

async function loadXlsx() {
  const p = XLSX_PATHS.find(x => fs.existsSync(x));
  return p ? import(p) : null;
}

async function write(result, out, defs) {
  fs.mkdirSync(OUT_EC, { recursive: true }); fs.mkdirSync(OUT_R, { recursive: true });
  fs.writeFileSync(path.join(OUT_EC, 'latest.json'), JSON.stringify(result, null, 1));
  fs.writeFileSync(path.join(OUT_EC, `${result.date}.json`), JSON.stringify(result, null, 1));
  fs.writeFileSync(path.join(OUT_R, `event-check-${result.date}.md`), summaryMd(result) + '\n');
  await writeXlsx(result, out, defs).catch(e => { result.xlsxError = e.message; fs.writeFileSync(path.join(OUT_EC, 'latest.json'), JSON.stringify(result, null, 1)); });
}

async function writeXlsx(r, out, defs) {
  if (!out.length) return;
  const XLSX = await loadXlsx();
  if (!XLSX) { r.xlsxError = 'no SheetJS on this machine (see parse-sheet XLSX_PATHS); workbook skipped'; return; }
  const wb = XLSX.utils.book_new();
  const add = (name, rows, widths) => { const ws = XLSX.utils.aoa_to_sheet(rows); if (widths) ws['!cols'] = widths.map(w => ({ wch: w })); XLSX.utils.book_append_sheet(wb, ws, name.slice(0, 31)); };
  const live = out.filter(x => x.upcoming && x.staffed);
  const h = r.headline;
  add('Summary', [
    [`Event check ${r.date}`], [],
    ['Staffed upcoming shows with NO booking in VectorConnect', h.noBooking],
    ['Staffed upcoming shows NOT fully booked', h.notFullyBooked],
    ['Staffed upcoming shows checked', h.staffedUpcoming],
    ['Dead shows with reps still on them', h.deadWithReps],
    ['Open questions (placeholder records)', h.openQuestions],
    ['Mesa Market Place Swapmeet weekends not judged (each carries its month\'s VC number)', h.mesaExcluded],
    [], ['What unblocks it', 'Count'], ...Object.entries(r.byCategory).map(([k, n]) => [CATEGORY_LABEL[k], n]),
    [], ['VC pull', `${r.vc.rows} rows, ${r.vc.coordinator}, End Date ${r.vc.window ? r.vc.window.from + ' to ' + r.vc.window.to : '?'}`],
    ['Board written', r.written ? 'yes' : `no${r.stopped ? ': ' + r.stopped : ''}`],
    [], ['A name on the board is a promise, not a booking. Prospective and OK to Book are not committed shows.'],
  ], [70, 60]);
  const order = ['no-vc', 'dead', 'contract', 'coi', 'promoter', 'olean', 'not-committed', 'detail', 'other'];
  const nfb = live.filter(x => x.category !== 'booked').sort((a, b) => order.indexOf(a.category) - order.indexOf(b.category) || String(a.weekend).localeCompare(String(b.weekend)));
  add('NOT Fully Booked', [['What unblocks it', 'Weekend', 'Event', 'Dates', 'Reps', 'VC #', 'VC status', 'Board status', 'Note'],
    ...nfb.map(x => [CATEGORY_LABEL[x.category], x.weekend, x.name, fmtRange(x.startDate || x.effective, x.endDate), x.reps.join(', '), x.vcNumber, x.vcStatus, x.boardStatus, x.notes.join('; ')])], [30, 11, 44, 14, 28, 10, 34, 26, 50]);
  add('All Staffed Events', [['Weekend', 'Event', 'Reps', 'VC #', 'VC status', 'What it is', 'Matched by', 'Upcoming', 'Note'],
    ...out.filter(x => x.staffed).map(x => [x.weekend, x.name, x.reps.join(', '), x.vcNumber, x.vcStatus, CATEGORY_LABEL[x.category], x.matchedBy || '', x.upcoming ? 'yes' : 'past', x.notes.join('; ')])], [11, 44, 30, 10, 34, 28, 10, 8, 50]);
  add('Dead Shows - Reps Staffed', [['Weekend', 'Event', 'Reps still on it', 'VC #', 'VC status'],
    ...out.filter(x => x.staffed && x.category === 'dead').map(x => [x.weekend, x.name, x.reps.join(', '), x.vcNumber, x.vcStatus])], [11, 44, 30, 10, 34]);
  add('Column C vs VectorConnect', [['Direction', 'Weekend', 'Event', 'Column C (Sheet)', 'VectorConnect'],
    ...live.filter(x => /^booked/i.test(x.sheetStatus) && x.category !== 'booked').map(x => ['C says Booked, VC does not (dangerous)', x.weekend, x.name, x.sheetStatus, x.vcStatus || 'no VC record']),
    ...live.filter(x => x.category === 'booked' && x.sheetStatus && !/^booked/i.test(x.sheetStatus)).map(x => ['C is behind (cosmetic)', x.weekend, x.name, x.sheetStatus, x.vcStatus])], [38, 11, 44, 30, 34]);
  add('Name Changes', [['Kind', 'Board name', 'VectorConnect', 'VC #', 'Status'],
    ...r.aliasesUsed.map(a => ['confirmed alias', a.board, a.vc, a.number, '']),
    ...r.flags.aliasCandidates.flatMap(x => x.candidates.map(c => ['candidate: ask Alan', x.name, c.name, c.eventNumber, c.status]))], [22, 44, 44, 10, 30]);
  add('Date Mismatches', [['Weekend', 'Event', 'Board dates', 'VectorConnect dates'], ...r.flags.dateMismatches.map(x => [x.weekend, x.name, x.board, x.vc])], [11, 44, 24, 40]);
  const defMap = new Map(((defs && defs.statuses) || []).map(d => [d.status, d.definition]));
  const seen = new Map(); for (const x of out) if (x.vcStatus) seen.set(x.vcStatus, (seen.get(x.vcStatus) || 0) + 1);
  add('Status Reference', [['Status', 'Checked shows', 'On the definitions list', 'Definition'],
    ...[...seen].sort((a, b) => b[1] - a[1]).map(([s, n]) => [s, n, onList(s, CFG.vcStatuses || []) ? 'yes' : 'NO', defMap.get(s) || ''])], [44, 14, 22, 80]);
  if (r.sync) add('Sheet Sync', [['What', 'Weekend', 'Event', 'Detail'],
    ...r.sync.held.map(x => ['held', x.weekend, x.name, x.why]), ...r.sync.conflicts.map(x => ['conflict', x.weekend, x.name, x.why]),
    ...r.sync.flagged.map(x => ['flagged', '', '', x]), ...r.sync.created.map(x => ['new event', x.weekend, x.name, `${x.staffed} shift(s), ${x.status}`])], [10, 11, 44, 90]);
  const buf = XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' });
  const label = CFG.sheets.map(s => s.label).join('_');                // the books the board follows: Sept-Feb_Jan-May
  fs.writeFileSync(path.join(OUT_R, `Event_Check_${label}_${r.date}.xlsx`), buf);
  r.xlsx = `out/reports/Event_Check_${label}_${r.date}.xlsx`;
  fs.writeFileSync(path.join(OUT_EC, 'latest.json'), JSON.stringify(r, null, 1));
}

if (isMain(import.meta.url)) {
  main().then(c => process.exit(c)).catch(e => { console.error('event-check: ' + (e.stack || e.message)); process.exit(1); });
}
