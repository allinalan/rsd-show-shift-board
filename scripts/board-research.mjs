#!/usr/bin/env node
/*
  board-research — the board's side of researching shows on the web (Alan, 2026-09-24).

  Three runs use it, all started by rsd-shift-picking (which owns the Claude API calls that do the research, the
  texts and the email). Since 2026-12-08 the two pre-meeting runs are:
    first pass      35 to 21 days before a shift-picking meeting: every show in the meeting's range (dates, venue,
                    address, promoter info, and the blanks the booking sweep needs)
    final check     10 to 1 days before: the shows not yet sure, and application dates of sure shows
    booking sweep   2+ days after: the shows whose dates disagree with VectorConnect
  (the date research 7 days before and the preflight 2 days before are retired)

  Alan's date rule (2026-09-24): when the board and VC disagree, research the actual date. The researched date
  wins. When nothing online confirms it, go with VC's date and put a note on the board. A show whose board days
  sit inside VC's run (VC often carries a set-up day) is not a disagreement.

    board-research.mjs targets --mode dates|full|mismatches --check <out/event-check/latest.json> [--exclude-file <json>] [--skip-tiers Elite,...] [--skip-names golf,builder]
                               [--through YYYY-MM-DD] [--out <file>] [--date YYYY-MM-DD]
    board-research.mjs apply --targets <file> --research <file> --mode dates|full [--label first-pass|final-check|booking-sweep]
                             [--apply] [--max-date-changes N] [--cancel-staffed <id,id,...>] [--date YYYY-MM-DD] [--app-dates on|off] [--manual-wins on|off]

  targets: upcoming, live (not dead or never-work), not Mesa (outside VC), not on the exclude list, not of a tier in
  --skip-tiers (Alan, 2026-09-24: Elite events are handled by the team, never researched; they are counted), not a show
  rolled forward for next year that nobody has touched and that starts more than config research.rolledLaterDays (183)
  out (Alan, 2026-10-24; listed as rolledLater, researched once inside the window or once touched). Each target
  carries what the research needs (and, for the preflight, the promoter contacts: the file is mode 600, machine-
  local). Refuses an event check that is not from today or did not trust its VC data (exit 4).
  Each target also carries series ("<year>|<lib/series.mjs seriesKey(name)>": the weeks of one show share it), tier
  (tierOf), start (the first selling day) and datesSource (2026-12-08: the board's datesSource.basis for its current
  dates, 'researched' or 'vc', or null when the board has none; the Show Research email says where the old dates of a
  moved show came from), and applyBySource / applyOpensSource (2026-12-16, Alan: "fix the deadline gap"; lib/app-dates.mjs
  sourceForExport: null for a blank date, else { kind: 'research' | 'manual' | 'rolled' }, the page's url for a research
  date, untagged: true for a date saved before tags existed) beside applyBy and applyOpens, so the Show Research report
  can list the real deadlines of every show in the run, the sure ones too, and leave last year's estimate out.
  --through YYYY-MM-DD (2026-12-08, the first pass and final check): only
  shows whose first selling day is on or before it, and the rolled-for-later rule is off for that call; every other
  rule above stays.

  targets --mode mismatches (the booking sweep): only shows whose board days are not inside VC's run, multi-week
  shows left out (never moved; the sweep lists them for Alan).
  apply, dates (every mode):
    - the research found this year's dates (a page states them; a quote is kept) -> they win: if the board's days
      are not inside them, the show moves, when the page is the show's own (confidence "official": the event's, the
      promoter's or the host city's). Dates found only on a third-party listing never move a show: they are a
      question in the report and nothing is written, unless VC already disagrees with the board and the listing
      sits inside VC's run, which leaves it to the VC rule below (2026-11-13)
      (lib/dates.mjs planMove: days that still happen keep their reps, a day
      that moves to the same weekday carries its reps, a day that is gone is reported with its reps, except that a
      shift row one person held on every day of a run that keeps its length moves whole, and the report says the
      day they got for the day they lost (Alan, 2026-10-27); start and end are the selling days, never an SE day; a day with no
      date whose label names a weekday moves like the others; a set-up or tear-down day keeps its weekday beside the
      run, or is gone and reported with its reps; a day that names no weekday stays as it was and is listed)
    - not found online, and VC disagrees with the board -> the board moves to VC's dates, noted on the board
    - not found, no disagreement -> nothing changes (listed when the dates are still last year's +364 guess)
    - the show's own page (confidence "official") says this year's edition is cancelled (2026-12-08): nobody staffed
      -> marked Cancelled on the board (status Cancelled, dead, datesNote "Cancelled per <host>", datesSource the
      page), through the same fresh read, write, read-back and put-back as a move (cancelledWritten); someone staffed
      -> nothing written, a question with its reps (cancelledAsk), written like the unstaffed ones only when its row
      id is in --cancel-staffed <id,id,...> (Alan's word, per show; an id that is not a staffed cancellation is
      ignored and listed in cancelStaffedIgnored), each rep's days listed as gone in the shape a move uses ({rep,
      from, to: null}, on the cancelledWritten row's `affected`). "Cancelled" from any other page is a question and
      nothing is written: a dead show is never researched again. Only --label first-pass or final-check writes
      cancellations; any other label (the booking sweep) only reports them in `cancelled`, as before, and they do not
      count toward the cap
    - not found, and VC's run holds the board's -> Vector date only (vcOnlyRows); a last-year guess (datesEstimated)
      becomes "Dates match Vector; no page found" with datesSource basis vc; dates the team set are not touched
    - a failed lookup changes nothing (it is not "not found"); a multi-week show on one VC record is reported, never
      moved; a row no longer on the board is listed in gone (and failed, "no longer on the board"), nothing written
    - a result marked appDatesOnly (the final check's re-check of a sure show) makes no date decision and is listed
      under none of them: only its application dates are applied
    Every change writes datesNote (shown on the board), datesSource and datesMoved. More than --max-date-changes
    (default 25) changes at once, moves and cancellations counted together, is refused: no date is moved and no show
    is marked cancelled (exit 5); every one is listed in held, in a move's row shape (a cancellation with cancel:
    true and to: null), so the run that applies them (--max-date-changes past the count, on Alan's word) can be shown first. Confirmed
    rows are listed in confirmedRows with the page's host.
  apply, full (the preflight) also: blanks are filled from the event's or promoter's own pages (venue, address,
    city/state, promoter, website, application link, contact name/phone/e-mail, indoor/outdoor, cost); venue,
    promoter, website and application link are corrected when the official page says otherwise; an existing contact,
    cost, address or indoor/outdoor answer is never overwritten, only reported.
  apply, full, application dates (Alan, 2026-10-26; lib/app-dates.mjs; --app-dates off leaves them alone): when the
    applications open and the deadline, each only from words on the event's or promoter's own page that fit THIS
    edition (last year's dates and guesses are set aside and listed). A found date fills a blank, replaces last year's
    estimate (a roll's "Taken from last year") or an earlier research date, tagged Research with the page, the words
    and the day checked. A date a person typed (Manual) is never changed while --manual-wins is on (the default): a
    different finding is flagged on the show (shown on the board) and listed. No page states it = left as it is and
    listed as not found. A failed lookup changes nothing.
  The run's mark (2026-11-13): with --apply, for the first pass and the final check of a meeting (2026-12-08; the
    date research and the preflight are retired and leave none; the research results carry the meeting), apply
    leaves out/research/done/<label>-<meeting>-on-<date>.json the moment it starts writing the board, and stamps it
    "done" at the end. board.mjs tick reads those names: a run that reached the board
    is not due again in its window, so it is never repeated by itself; a run that failed before this step is. A dry
    apply leaves no mark. To let the scheduled run go again, delete that one file.
  Output: out/research/latest.json (+ dated copy, 600), out/reports/<label>-<date>.md (no contacts).
  Exit: 0 ok · 1 error · 4 no trustworthy event check · 5 refused (too many date changes and cancellations; none made, all listed in held)
*/
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { boardApi } from './lib/board-api.mjs';
import { isMain } from './lib/is-main.mjs';
import { normName, dayDiff, tierOf, lastDay } from './lib/match.mjs';
import { sellingRun, within, sameRun, planMove, runDays, isSE, rolledForLater, everyDayGone } from './lib/dates.mjs';
import { APP_DATES, checkFinding, decideAppDate, wantsAppDates, sourceOf, sourceForExport } from './lib/app-dates.mjs';
import { seriesKey } from './lib/series.mjs';

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const argv = process.argv.slice(2);
const cmd = argv[0];
const flag = f => argv.includes(f);
const opt = (f, d = null) => { const i = argv.indexOf(f); return i > -1 && argv[i + 1] && !argv[i + 1].startsWith('--') ? argv[i + 1] : d; };
const CFG = JSON.parse(fs.readFileSync(path.join(REPO, 'config', 'event-check.json'), 'utf8'));
const TODAY = opt('--date') || new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Phoenix' }).format(new Date());
const MESA = new RegExp(CFG.mesaPattern, 'i');
const LATER_DAYS = (CFG.research && CFG.research.rolledLaterDays) ?? 183;
const t = v => String(v ?? '').replace(/\s+/g, ' ').trim();
const OUT_BASE = process.env.BOARD_OUT_DIR || path.join(REPO, 'out');
const MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const md = iso => `${MON[+iso.slice(5, 7) - 1]} ${+iso.slice(8, 10)}`;
export const fmt = r => (r ? (r.start === r.end ? md(r.start) : r.start.slice(0, 7) === r.end.slice(0, 7) ? `${md(r.start)}-${+r.end.slice(8, 10)}` : `${md(r.start)}-${md(r.end)}`) : 'no usable dates');
const host = u => { try { return new URL(u).hostname.replace(/^www\./, ''); } catch (e) { return ''; } };
const writeJson = (f, obj) => { fs.mkdirSync(path.dirname(f), { recursive: true, mode: 0o700 }); fs.writeFileSync(f + '.tmp', JSON.stringify(obj, null, 1), { mode: 0o600 }); fs.renameSync(f + '.tmp', f); };

// ---------- targets ----------
async function targets() {
  const mode = opt('--mode');
  if (!['dates', 'full', 'mismatches'].includes(mode)) throw new Error('--mode dates|full|mismatches');
  // --through (2026-12-08, the first pass and final check): the meeting's range. Only shows whose first selling day is
  // on or before it, and the rolled-for-later rule is off (the range is the cut-off). Without it nothing changes.
  const through = opt('--through');
  const realDay = d => /^\d{4}-\d{2}-\d{2}$/.test(d) && !isNaN(Date.parse(d + 'T12:00:00Z')) && new Date(d + 'T12:00:00Z').toISOString().slice(0, 10) === d;
  if (argv.includes('--through') && !(through && realDay(through))) throw new Error(`--through YYYY-MM-DD (got ${through || 'nothing'})`);
  const checkPath = opt('--check') || path.join(OUT_BASE, 'event-check', 'latest.json');
  const check = fs.existsSync(checkPath) ? JSON.parse(fs.readFileSync(checkPath, 'utf8')) : null;
  if (!check || check.stopped || check.date !== TODAY) { console.error(`board-research: no trustworthy event check from today (${!check ? 'none' : check.stopped ? 'it stopped: ' + check.stopped : 'it is from ' + check.date})`); return 4; }
  const excl = opt('--exclude-file') && fs.existsSync(opt('--exclude-file')) ? (JSON.parse(fs.readFileSync(opt('--exclude-file'), 'utf8')).exclude || []) : [];
  const exclude = new Set(excl.map(normName));
  const skipTiers = new Set(String(opt('--skip-tiers') || '').split(',').map(x => x.trim().toLowerCase()).filter(Boolean));
  // name words never looked up (Alan, 2026-10-06: no search money on golf tournaments or builder expos)
  const skipNames = String(opt('--skip-names') || '').split(',').map(x => x.trim().toLowerCase()).filter(Boolean);
  const skipped = [];
  const later = [];                                                    // rolled for next year, untouched, too far out (lib/dates.mjs rolledForLater)
  const recById = new Map((check.events || []).map(r => [r.id, r]));
  // one VC record claimed by several shows = a multi-week show: researched, never moved
  const claims = new Map();
  for (const r of check.events || []) if (r.vcNumber && r.category !== 'no-vc' && r.upcoming) claims.set(r.vcNumber, (claims.get(r.vcNumber) || 0) + 1);
  const api = boardApi({ actor: 'service:board-research' });
  const out = [];
  for (const e of await api.events()) {
    const run = sellingRun(e);
    const end = lastDay(e) || '';                                      // the show's own days, not a stale End Date cell
    if (!end || end < TODAY || e.dead || e.neverWork || MESA.test(e.name || '') || exclude.has(normName(e.name))) continue;
    const start = (run && run.start) || e.startDate || end;            // the first selling day
    if (through ? start > through : rolledForLater(e, TODAY, LATER_DAYS)) { if (!through) later.push({ id: e.id, name: t(e.name), weekend: e.weekend }); continue; }
    const tier = t(tierOf(e, CFG.tierRules));                          // a tier rule (Maricopa = Elite) wins over the tag
    if (skipTiers.has(tier.toLowerCase())) { skipped.push({ id: e.id, name: t(e.name), tier }); continue; }
    const word = skipNames.find(p => t(e.name).toLowerCase().includes(p));
    if (word) { skipped.push({ id: e.id, name: t(e.name), tier: `"${word}" shows` }); continue; }
    const r = recById.get(e.id);
    const vc = r && r.vcStart && r.category !== 'no-vc' ? { number: r.vcNumber, name: r.vcName, status: r.vcStatus, start: r.vcStart, end: r.vcEnd || r.vcStart } : null;
    const mismatch = !!(vc && run && !within(run, { start: vc.start, end: vc.end }));
    if (mismatch === false && mode === 'mismatches') continue;
    if (r && (r.ruling || r.category === 'dead')) continue;
    // one key for every row of a show in a year (Tyson Wells WK 1 and WK 2); a name of only month and year words keeps its id
    const year = +(e.year || e.season || 0) || +start.slice(0, 4);
    const tgt = { id: e.id, name: t(e.name), weekend: e.weekend, series: `${year}|${seriesKey(e.name) || e.id}`, tier, start, run, datesEstimated: !!e.datesEstimated, datesSource: (e.datesSource && e.datesSource.basis) || null, cityState: t(e.cityState), location: t(e.location),
      address: t(e.address), promoter: t(e.promoter), website: t(e.website), applyUrl: t(e.applyUrl), applyBy: t(e.applyBy), applyOpens: t(e.applyOpens), cost: t(e.cost), setting: t(e.setting),
      applyBySource: sourceForExport(e, 'applyBy'), applyOpensSource: sourceForExport(e, 'applyOpens'),
      appDatesWanted: wantsAppDates(e, TODAY), staffed: !!(r && r.staffed), reps: r ? r.reps || [] : [], vc, mismatch, multiWeek: !!(vc && (claims.get(vc.number) || 0) > 1), lastYear: e.lastYear || null };
    if (mode === 'full') Object.assign(tgt, { contact: t(e.contact), phone: t(e.phone), email: t(e.email) });
    if (mode === 'mismatches' && tgt.multiWeek) continue;          // never moved anyway: the sweep asks Alan about it
    out.push(tgt);
  }
  // research order: disagreements first, then guessed dates, then staffed shows soonest first, then the rest
  const rank = x => (x.mismatch ? 0 : x.datesEstimated ? 1 : x.staffed ? 2 : 3);
  out.sort((a, b) => rank(a) - rank(b) || String(a.weekend).localeCompare(String(b.weekend)));
  const file = opt('--out');
  const payload = { date: TODAY, mode, count: out.length, targets: out, skippedTiers: skipped, rolledLater: later };
  if (file) writeJson(file, payload); else console.log(JSON.stringify(payload, null, 1));
  console.error(`board-research targets (${mode}): ${out.length} show(s)${mode !== 'mismatches' ? `, ${out.filter(x => x.mismatch).length} disagree with VC` : ''}` +
    (through ? `; first day through ${through}` : '') + (later.length ? `; ${later.length} rolled for next year and untouched, left until within ${LATER_DAYS} days` : ''));
  return 0;
}

// ---------- apply ----------
const validRun = d => d && /^\d{4}-\d{2}-\d{2}$/.test(d.start || '') && /^\d{4}-\d{2}-\d{2}$/.test(d.end || '') && d.start <= d.end && dayDiff(d.end, d.start) <= 21;
const official = g => g && g.confidence === 'official' && /^https?:\/\//i.test(t(g.sourceUrl));
const differs = (a, b) => { const x = normName(a), y = normName(b); return !!x && !!y && x !== y && !x.includes(y) && !y.includes(x); };
// the same site is not a correction: http vs https, www, a trailing slash (a website: any page on the same host)
const urlKey = (u, withPath) => { try { const x = new URL(/^https?:\/\//i.test(u) ? u : `https://${u}`); return x.hostname.replace(/^www\./i, '').toLowerCase() + (withPath ? x.pathname.replace(/\/+$/, '').toLowerCase() : ''); } catch (e) { return null; } };
export const sameUrl = (a, b, withPath = true) => { const x = urlKey(t(a), withPath), y = urlKey(t(b), withPath); return !!x && x === y; };

/**
 * The decision for one show's dates. Pure: returns { kind, truth?, basis?, source?, why? }.
 * kind: not-researched | failed | cancelled | confirmed | move | question | unconfirmed. Only "move" changes dates, and
 * "cancelled" (the show's own page says so) can mark a show Cancelled.
 */
export function decideDates(tgt, res, run) {
  const vcRun = tgt.vc ? { start: tgt.vc.start, end: tgt.vc.end } : null;
  if (!res || res.notResearched) return { kind: 'not-researched' };
  if (!res.ok) return { kind: 'failed', why: res.error || 'the lookup failed' };
  const d = res.result && res.result.dates;
  if (d && d.cancelled && /^https?:\/\//i.test(t(d.sourceUrl))) {
    // since 2026-12-08 a cancellation can be written (a dead show is never researched again), so like a move it needs the
    // show's own page: anything else saying "cancelled" (a listing, no confidence) is a question, nothing written
    if (d.confidence === 'official') return { kind: 'cancelled', source: d.sourceUrl, why: t(d.evidence) || t(d.note) };
    return { kind: 'question', source: d.sourceUrl, confidence: d.confidence, cancelled: true, evidence: t(d.evidence) || t(d.note),
      why: `${host(d.sourceUrl)} (not the show's own page) says this year's show is cancelled${t(d.evidence) ? `: "${t(d.evidence).slice(0, 200)}"` : ''}. Only the show's own page marks a show cancelled, so nothing was changed; if it is, mark it on the board` };
  }
  const found = d && d.found && validRun(d) && d.confidence !== 'none' && /^https?:\/\//i.test(t(d.sourceUrl)) && t(d.evidence)
    && (!run || Math.abs(dayDiff(d.start, run.start)) <= 150);
  if (found) {
    const truth = { start: d.start, end: d.end };
    // VC disagrees unless its run covers the show's (a VC set-up day is fine; VC holding one day of two is not)
    if (run && within(run, truth)) return { kind: 'confirmed', truth, basis: 'researched', source: d.sourceUrl, confidence: d.confidence, vcDisagrees: !!(vcRun && !within(truth, vcRun)) };
    // A MOVE needs the show's own page (the rule: the date the show's own page states wins). Until 2026-11-13 any
    // confidence but "none" moved a show, so a third-party listing could. Dates found only on a secondary source are
    // never written: they are a question in the report. One case goes on to the VC rule below, exactly as if nothing
    // had been found online: VC already disagrees with the board and the listing's dates sit inside VC's run.
    if (d.confidence === 'official') return { kind: 'move', truth, basis: 'researched', source: d.sourceUrl, confidence: d.confidence };
    if (!(vcRun && run && !within(run, vcRun) && within(truth, vcRun))) {
      return { kind: 'question', truth, source: d.sourceUrl, confidence: d.confidence,
        why: `${host(d.sourceUrl)} (a third-party listing, not the show's own page) gives ${fmt(truth)}; the board has ${fmt(run)}${vcRun ? ` and VC ${fmt(vcRun)}` : ''}. Only the show's own page moves a date, so nothing was changed; if ${fmt(truth)} is right, change it on the board` };
    }
  }
  if (vcRun && run && !within(run, vcRun)) return { kind: 'move', truth: vcRun, basis: 'vc' };
  return { kind: 'unconfirmed', why: d && d.notYetAnnounced ? "this year's dates aren't announced yet" : 'no page online confirms the dates' };
}

/** The preflight's field decisions for one show. Pure: returns { patch, changes: [{field, from, to, source}], notes: [...] }. */
export function decideFields(e, R) {
  const patch = {}, changes = [], notes = [];
  if (!R) return { patch, changes, notes };
  const set = (field, to, source, from = t(e[field])) => { patch[field] = to; changes.push({ field, from, to, source }); };
  const fill = (field, value, g) => { const v = t(value); if (v && !t(e[field]) && official(g)) set(field, v, g.sourceUrl); };
  const correct = (field, value, g, same = null) => {
    const v = t(value);
    if (!v || !official(g)) return;
    if (!t(e[field])) set(field, v, g.sourceUrl);
    else if (same ? !same(e[field], v) : differs(e[field], v)) set(field, v, g.sourceUrl);
  };
  const report = (field, value, g) => { const v = t(value); if (v && t(e[field]) && differs(e[field], v) && official(g)) notes.push({ field, board: t(e[field]), found: v, source: g.sourceUrl }); };
  if (R.venue) correct('location', R.venue.value, R.venue);
  if (R.address) {
    const a = R.address, full = [t(a.street), [t(a.city), [t(a.state), t(a.zip)].filter(Boolean).join(' ')].filter(Boolean).join(', ')].filter(Boolean).join(', ');
    if (t(a.street) && t(a.zip)) { fill('address', full, a); report('address', full, a); }
    if (t(a.city) && t(a.state)) fill('cityState', `${t(a.city)}, ${t(a.state)}`, a);
  }
  if (R.promoter) {
    const p = R.promoter;
    correct('promoter', p.name, p); correct('website', p.website, p, (a, b) => sameUrl(a, b, false));
    fill('contact', p.contactName, p); fill('phone', p.phone, p); fill('email', p.email, p);
    report('contact', p.contactName, p); report('phone', p.phone, p);
  }
  if (R.application) correct('applyUrl', R.application.url, R.application, (a, b) => sameUrl(a, b, true));   // its dates: decideAppDates
  if (R.indoorOutdoor && ['indoor', 'outdoor', 'both'].includes(R.indoorOutdoor.value) && t(R.indoorOutdoor.evidence)) {
    const g = { confidence: 'official', sourceUrl: R.indoorOutdoor.sourceUrl };
    if (/^https?:\/\//i.test(t(g.sourceUrl))) { fill('setting', R.indoorOutdoor.value, g); report('setting', R.indoorOutdoor.value, g); }
  }
  if (R.boothCost) {
    const n = parseFloat(String(R.boothCost.amount || '').replace(/[$,\s]/g, ''));
    const g = { confidence: 'official', sourceUrl: R.boothCost.sourceUrl };
    if (n > 0 && /^https?:\/\//i.test(t(g.sourceUrl))) {
      const money = `$${Number.isInteger(n) ? n.toLocaleString('en-US') : n.toFixed(2)}`;
      if (!t(e.cost)) set('cost', money, g.sourceUrl);
      else if (parseFloat(String(e.cost).replace(/[$,\s]/g, '')) !== n) notes.push({ field: 'cost', board: t(e.cost), found: money, source: g.sourceUrl, note: t(R.boothCost.note) });
    }
  }
  return { patch, changes, notes };
}

/**
 * The application dates for one researched show (lib/app-dates.mjs). Pure.
 * @returns { patch, found: [...], kept: [...], notFound: [...], rejected: [...] } (report rows: { which, ... })
 */
export function decideAppDates(e, R, run, { today, manualWins = true } = {}) {
  const out = { patch: {}, found: [], kept: [], notFound: [], rejected: [] };
  const app = R && R.application;
  const deadline = checkFinding(app, 'deadline', run, null);
  const byAfter = deadline && deadline.date ? deadline.date : (sourceOf(e, 'applyBy') || {}).kind === 'rolled' ? '' : t(e.applyBy);
  const opens = checkFinding(app, 'opens', run, byAfter);
  for (const [field, which] of APP_DATES) {
    let f = which === 'opens' ? opens : deadline;
    if (f && f.rejected) { out.rejected.push({ which, why: f.rejected }); f = null; }
    const d = decideAppDate(e, field, f, { today, manualWins });
    Object.assign(out.patch, d.patch);
    if (d.kind === 'set') out.found.push({ which, from: d.from, fromKind: d.fromKind, to: d.to, source: d.url });
    else if (d.kind === 'kept') out.kept.push({ which, board: d.board, by: d.by, found: d.found.date, source: d.found.url });
    else if (d.kind === 'not-found') out.notFound.push({ which, estimate: d.estimate, board: t(e[field]) });
  }
  return out;
}

/**
 * The mark board.mjs tick reads (its researchDone): this pre-meeting run reached the board on TODAY, for that meeting;
 * the tick counts it once its state is "done".
 * Only the first pass and the final check of a known meeting get one (2026-12-08: the date research and the preflight
 * are retired and leave none). @returns the file, or null when none is due
 */
const RUNS = ['first-pass', 'final-check'];
function markRun(label, meeting, state) {
  if (!RUNS.includes(label) || !/^\d{4}-\d{2}-\d{2}$/.test(meeting || '')) return null;
  const f = path.join(OUT_BASE, 'research', 'done', `${label}-${meeting}-on-${TODAY}.json`);
  writeJson(f, { label, meeting, date: TODAY, state, at: new Date().toISOString() });
  return f;
}

async function apply() {
  const mode = opt('--mode'), label = opt('--label', mode === 'full' ? 'preflight' : 'date-research');
  if (!['dates', 'full'].includes(mode)) throw new Error('--mode dates|full');
  const tf = opt('--targets'), rf = opt('--research');
  if (!tf || !fs.existsSync(tf) || !rf || !fs.existsSync(rf)) throw new Error('--targets <file> and --research <file> are required');
  const T = JSON.parse(fs.readFileSync(tf, 'utf8')), RS = JSON.parse(fs.readFileSync(rf, 'utf8'));
  const results = RS.results || {};
  const api = boardApi({ actor: `service:${label}` });
  const byId = new Map((await api.events()).map(e => [e.id, e]));
  const appDates = mode === 'full' && opt('--app-dates', 'on') !== 'off', manualWins = opt('--manual-wins', 'on') !== 'off';
  // --cancel-staffed <id,id,...> (2026-12-08, Alan's word on the question): the staffed shows whose own page says they are
  // cancelled that he approved, by row id. Only those are written; every other staffed cancellation stays a question.
  if (flag('--cancel-staffed') && !opt('--cancel-staffed')) throw new Error('--cancel-staffed needs the row ids Alan approved: --cancel-staffed <id,id,...>');
  const approved = new Set(String(opt('--cancel-staffed') || '').split(',').map(x => x.trim()).filter(Boolean));
  // only the two Show Research runs write cancellations (2026-12-08). Any other label (the booking sweep) keeps the old
  // behaviour exactly: every cancellation is only reported in `cancelled`, nothing written, held or counted toward the cap
  const writesCancels = RUNS.includes(label);
  const approvedWhy = new Map();                                       // an approved id that turned out not to be a staffed cancellation: why
  const out = { date: TODAY, label, mode, apply: flag('--apply'), written: false, researched: 0, confirmed: 0, skippedTiers: T.skippedTiers || [], changes: [], vcDisagrees: [], unconfirmed: [], cancelled: [], failed: [],
    notResearched: [], questions: [], fieldChanges: [], fieldNotes: [], appDates: appDates ? { manualWins, found: [], kept: [], notFound: [], rejected: [] } : null, usage: RS.usage || null, cost: RS.cost ?? null, capped: RS.capped || 0, maxCost: RS.maxCost ?? null,
    model: RS.model || null, meeting: RS.meeting || null, perMeeting: RS.perMeeting ?? null, spentBefore: RS.spentBefore ?? null,
    reused: Object.values(results).filter(x => x && x.reused).length,
    // the first pass and the final check (2026-12-08): rsd-shift-picking scores each row from these
    confirmedRows: [], vcOnlyRows: [], held: [], cancelledWritten: [], cancelledAsk: [], gone: [], cancelStaffedIgnored: [] };
  // a row deleted from the board since the targets were made: listed, never a crash, nothing written
  const goneRow = (id, name, why = 'no longer on the board') => { out.gone.push({ id, name }); out.failed.push({ id, name, why }); };
  const repsOf = g => [...new Set([...g.affected.map(a => a.rep), ...g.loose.flatMap(l => l.reps)])];
  const moves = [], fieldPatches = [], cancels = [];
  for (const tgt of T.targets || []) {
    const e = byId.get(tgt.id);
    if (!e) { goneRow(tgt.id, tgt.name); continue; }
    const run = sellingRun(e), res = results[tgt.id];
    if (res && res.ok) out.researched++;
    const tier = t(tgt.tier ?? tierOf(e, CFG.tierRules));
    const base = { id: tgt.id, name: tgt.name, run, staffed: tgt.staffed, reps: tgt.reps, vc: tgt.vc };
    // an application-dates-only lookup (the final check's re-check of a sure show): no date decision, only its dates to apply
    if (res && res.appDatesOnly) {
      if (approved.has(tgt.id)) approvedWhy.set(tgt.id, 'it had an application-dates-only lookup');
      if (!res.ok) out.failed.push({ ...base, why: `application dates: ${res.error || 'the lookup failed'}` });
      else if (appDates) {
        const a = decideAppDates(e, res.result, run, { today: TODAY, manualWins });
        if (Object.keys(a.patch).length) fieldPatches.push({ id: e.id, patch: a.patch });
        for (const k of ['found', 'kept', 'notFound', 'rejected']) for (const x of a[k]) out.appDates[k].push({ id: e.id, name: tgt.name, ...x });
      }
      continue;
    }
    const d = decideDates(tgt, res, run);
    if (approved.has(tgt.id) && d.kind !== 'cancelled') approvedWhy.set(tgt.id, d.kind === 'question' && res.result && res.result.dates && res.result.dates.cancelled
      ? "the page that says it is cancelled is not the show's own" : d.kind === 'failed' ? 'its lookup failed' : d.kind === 'not-researched' ? 'it was not researched' : 'its page does not say it is cancelled');
    if (d.kind === 'not-researched') out.notResearched.push(base);
    else if (d.kind === 'failed') out.failed.push({ ...base, why: d.why });
    else if (!writesCancels && (d.kind === 'cancelled' || (d.kind === 'question' && d.cancelled))) out.cancelled.push({ ...base, source: d.source, why: d.kind === 'cancelled' ? d.why : d.evidence });
    else if (d.kind === 'cancelled') {
      // the page says this year's edition is cancelled (2026-12-08): nobody staffed = marked Cancelled on the board; someone
      // staffed = a question for Alan with its reps, written only when its id is in --cancel-staffed (his word)
      out.cancelled.push({ ...base, source: d.source, why: d.why });
      const g = everyDayGone(e);
      if (repsOf(g).length && !approved.has(tgt.id)) out.cancelledAsk.push({ id: tgt.id, name: tgt.name, tier, source: d.source, reps: repsOf(g) });
      else {
        if (approved.has(tgt.id) && !repsOf(g).length) approvedWhy.set(tgt.id, 'nobody is staffed on it, so it is written as any unstaffed cancellation');
        cancels.push({ e, tgt, tier, d, g, staffedOk: approved.has(tgt.id) && repsOf(g).length > 0 });
      }
    }
    else if (d.kind === 'question') out.questions.push({ ...base, why: d.why, source: d.source });   // a third-party listing: never written
    else if (d.kind === 'unconfirmed') {
      const vcRun = tgt.vc ? { start: tgt.vc.start, end: tgt.vc.end } : null;
      if (vcRun && run && within(run, vcRun)) {
        // no page found, and Vector's run holds the board's: Vector date only. A last-year guess becomes Vector's; dates
        // the team set are left as they are
        out.vcOnlyRows.push({ id: tgt.id, name: tgt.name, tier, vcRun, vcNumber: tgt.vc.number || '' });
        if (e.datesEstimated) fieldPatches.push({ id: e.id, patch: { datesEstimated: false, datesNote: `Dates match Vector; no page found (checked ${TODAY})`, datesSource: { basis: 'vc', url: null, vcNumber: tgt.vc.number || null, checkedAt: TODAY } } });
      } else if (tgt.datesEstimated || tgt.mismatch) out.unconfirmed.push({ ...base, why: d.why, estimated: tgt.datesEstimated });
    }
    else if (d.kind === 'confirmed') {
      out.confirmed++;
      out.confirmedRows.push({ id: tgt.id, name: tgt.name, tier, run, source: d.source, host: host(d.source) });
      if (d.vcDisagrees) out.vcDisagrees.push({ ...base, web: d.truth, source: d.source });
      if (e.datesEstimated) fieldPatches.push({ id: e.id, patch: { datesEstimated: false, datesNote: `Dates confirmed on ${host(d.source)} (checked ${TODAY})`, datesSource: { basis: 'researched', url: d.source, checkedAt: TODAY } } });
    } else if (d.kind === 'move') {
      if (tgt.multiWeek) { out.questions.push({ ...base, why: `one VC record covers several weeks; ${d.basis === 'vc' ? "VC's" : 'the researched'} dates are ${fmt(d.truth)}, the board has ${fmt(run)}. Multi-week shows are never moved unattended` }); continue; }
      const plan = planMove(e, d.truth);
      if (plan.error) { out.questions.push({ ...base, why: `${d.basis === 'vc' ? "VC's" : 'the researched'} dates are ${fmt(d.truth)}, the board has ${fmt(run)}, but ${plan.error}` }); continue; }
      const note = d.basis === 'vc'
        ? `Dates per VectorConnect ${tgt.vc ? tgt.vc.number : ''}; not confirmed online (moved from ${fmt(run)}, checked ${TODAY})`
        : `Dates moved from ${fmt(run)} to ${fmt(d.truth)} per ${host(d.source)} (checked ${TODAY})`;
      moves.push({ e, tgt, d, plan, note });
    }
    if (mode === 'full' && res && res.ok) {
      const f = decideFields(e, res.result);
      if (appDates) {
        const a = decideAppDates(e, res.result, run, { today: TODAY, manualWins });
        Object.assign(f.patch, a.patch);
        for (const k of ['found', 'kept', 'notFound', 'rejected']) for (const x of a[k]) out.appDates[k].push({ id: e.id, name: tgt.name, ...x });
      }
      if (Object.keys(f.patch).length) fieldPatches.push({ id: e.id, patch: f.patch });
      for (const c of f.changes) out.fieldChanges.push({ id: e.id, name: tgt.name, ...c, private: ['contact', 'phone', 'email'].includes(c.field) });
      for (const n of f.notes) out.fieldNotes.push({ id: e.id, name: tgt.name, ...n });
    }
  }
  const max = opt('--max-date-changes') !== null ? Number(opt('--max-date-changes')) : 25;
  let code = 0;
  // one move's row in the report: the same for a move made and a move held
  const changeRow = m => { const p = m.plan.patch;
    return { id: m.tgt.id, name: m.tgt.name, from: sellingRun(m.e), to: m.d.truth, basis: m.d.basis, source: m.d.source || null, host: m.d.source ? host(m.d.source) : null,
      vcNumber: m.tgt.vc ? m.tgt.vc.number : '', vcStatus: m.tgt.vc ? m.tgt.vc.status : '', vcRun: m.tgt.vc ? { start: m.tgt.vc.start, end: m.tgt.vc.end } : null,
      staffed: m.tgt.staffed, affected: m.plan.affected, added: m.plan.added, removed: m.plan.removed, loose: m.plan.loose, note: m.note, applied: false,
      // the show as the Wednesday check will see it after the move (rsd-shift-picking records what reps were told from it)
      after: { startDate: p.startDate, endDate: p.endDate, weekend: p.weekend, first: p.dates.filter((d, i) => d && !isSE(p.days[i]))[0] || p.startDate } }; };
  // a held cancellation in a move's row shape (cancel: true, no new dates; affected = its reps' days, all gone)
  const cancelRow = c => ({ id: c.tgt.id, name: c.tgt.name, tier: c.tier, from: sellingRun(c.e), to: null, basis: 'researched', source: c.d.source, host: host(c.d.source),
    vcNumber: c.tgt.vc ? c.tgt.vc.number : '', vcStatus: c.tgt.vc ? c.tgt.vc.status : '', vcRun: c.tgt.vc ? { start: c.tgt.vc.start, end: c.tgt.vc.end } : null,
    staffed: c.g.affected.length + c.g.loose.length > 0, affected: c.g.affected, added: [], removed: [], loose: c.g.loose, note: `Cancelled per ${host(c.d.source)} (checked ${TODAY})`,
    applied: false, after: null, cancel: true });
  // the cap (2026-12-08): a cancellation counts as a change with the moves (a dead show is never researched again, so a
  // bad batch must not cancel many at once). Past it, no date moves and no show is marked cancelled.
  if (moves.length + cancels.length > max) {
    out.stopped = `${moves.length + cancels.length} changes at once (${moves.length} date move${moves.length === 1 ? '' : 's'}, ${cancels.length} cancellation${cancels.length === 1 ? '' : 's'}) is more than ${max}; that looks systematic, so no dates were moved and no show was marked cancelled; all of them are held. `
      + (flag('--apply') ? 'Filled or corrected fields, application dates, and the confirmed and Vector-date-only notes were written.' : 'This was a dry run: nothing was written.');
    // every held change in full (2026-12-08), so the run that applies them (--max-date-changes past the count) can be shown first
    for (const m of moves) {
      out.questions.push({ id: m.tgt.id, name: m.tgt.name, run: sellingRun(m.e), why: `would move to ${fmt(m.d.truth)} (${m.d.basis === 'vc' ? 'VC' : host(m.d.source)}), held: too many changes at once` });
      out.held.push(changeRow(m));
    }
    for (const c of cancels) {
      out.questions.push({ id: c.tgt.id, name: c.tgt.name, run: sellingRun(c.e), why: `would be marked cancelled (${host(c.d.source)}), held: too many changes at once` });
      out.held.push(cancelRow(c));
    }
    moves.length = 0; cancels.length = 0; code = 5;
  }
  // an approved id (--cancel-staffed) that is not a staffed cancellation from the show's own page: ignored, and said
  for (const id of approved) if (!cancels.some(c => c.tgt.id === id && c.staffedOk) && !out.held.some(h => h.id === id && h.cancel && h.staffed))
    out.cancelStaffedIgnored.push({ id, why: !writesCancels ? `a ${label} run never writes cancellations (only first-pass and final-check do)` : approvedWhy.get(id) || ((T.targets || []).some(x => x.id === id) ? 'no longer on the board' : 'not in this research file') });
  // from here on the board may change: the run is marked first, so the tick never starts it again by itself (a second
  // run costs money and can move dates). If the mark cannot be written, this stops before anything is written.
  if (flag('--apply')) markRun(label, RS.meeting, 'writing');
  for (const m of moves) {
    const change = changeRow(m);
    if (flag('--apply')) {
      const cur = (await api.events()).find(x => x.id === m.e.id);
      if (!cur) { goneRow(change.id, change.name); continue; }
      if (!sameRun(sellingRun(cur), change.from)) { out.questions.push({ id: change.id, name: change.name, why: 'the board changed while the research ran; left alone' }); continue; }
      const snapshot = { startDate: cur.startDate, endDate: cur.endDate, weekend: cur.weekend, days: cur.days, dates: cur.dates, booths: cur.booths, datesEstimated: cur.datesEstimated ?? false };
      await api.patchEvent(m.e.id, { ...m.plan.patch, datesNote: m.note, datesSource: { basis: m.d.basis, url: m.d.source || null, vcNumber: change.vcNumber || null, checkedAt: TODAY },
        datesMoved: { from: change.from, to: change.to, at: TODAY, basis: m.d.basis, by: `service:${label}` } });
      const after = (await api.events()).find(x => x.id === m.e.id);
      const nr = after && sellingRun(after);
      if (nr && within(nr, change.to)) change.applied = true;
      else { await api.patchEvent(m.e.id, snapshot); out.questions.push({ id: change.id, name: change.name, why: `the move to ${fmt(change.to)} did not read back right (${fmt(nr)}), so it was put back` }); continue; }
    }
    out.changes.push(change);
  }
  // a cancellation goes the way a move does: a fresh read, the write, a read-back, and the show put back if it did not stick
  for (const c of cancels) {
    const row = { id: c.tgt.id, name: c.tgt.name, tier: c.tier, source: c.d.source, affected: c.g.affected, loose: c.g.loose, applied: false };
    if (flag('--apply')) {
      const cur = (await api.events()).find(x => x.id === c.e.id);
      if (!cur) { goneRow(row.id, row.name); continue; }
      const g = everyDayGone(cur);                                    // someone may have picked a day since the board was read
      if (repsOf(g).length && !approved.has(row.id)) { out.cancelledAsk.push({ id: row.id, name: row.name, tier: row.tier, source: row.source, reps: repsOf(g) }); continue; }
      Object.assign(row, { affected: g.affected, loose: g.loose });
      const snapshot = { status: cur.status ?? null, dead: cur.dead ?? false, datesNote: cur.datesNote ?? null, datesSource: cur.datesSource ?? null };
      await api.patchEvent(c.e.id, { status: 'Cancelled', dead: true, datesNote: `Cancelled per ${host(c.d.source)} (checked ${TODAY})`, datesSource: { basis: 'researched', url: c.d.source, checkedAt: TODAY } });
      const after = (await api.events()).find(x => x.id === c.e.id);
      if (after && after.status === 'Cancelled' && after.dead === true) row.applied = true;
      else { await api.patchEvent(c.e.id, snapshot); out.questions.push({ id: row.id, name: row.name, why: 'marking it cancelled did not read back right, so it was put back' }); continue; }
    }
    out.cancelledWritten.push(row);
  }
  if (flag('--apply')) for (const p of fieldPatches) await api.patchEvent(p.id, p.patch);
  out.written = flag('--apply') && (out.changes.some(c => c.applied) || out.cancelledWritten.some(c => c.applied) || fieldPatches.length > 0);
  out.counts = { targets: (T.targets || []).length, researched: out.researched, reused: out.reused, confirmed: out.confirmed, changes: out.changes.length, vcDisagrees: out.vcDisagrees.length,
    unconfirmed: out.unconfirmed.length, cancelled: out.cancelled.length, failed: out.failed.length, notResearched: out.notResearched.length, questions: out.questions.length,
    fieldChanges: out.fieldChanges.length, fieldNotes: out.fieldNotes.length, vcOnly: out.vcOnlyRows.length, held: out.held.length, cancelledWritten: out.cancelledWritten.length,
    cancelledAsk: out.cancelledAsk.length, gone: out.gone.length, cancelStaffedIgnored: out.cancelStaffedIgnored.length,
    ...(out.appDates ? { appDatesFound: out.appDates.found.length, appDatesKept: out.appDates.kept.length, appDatesNotFound: out.appDates.notFound.length, appDatesRejected: out.appDates.rejected.length } : {}) };
  const dir = path.join(OUT_BASE, 'research');
  writeJson(path.join(dir, 'latest.json'), out); writeJson(path.join(dir, `${label}-${TODAY}.json`), out);
  fs.mkdirSync(path.join(OUT_BASE, 'reports'), { recursive: true });
  fs.writeFileSync(path.join(OUT_BASE, 'reports', `${label}-${TODAY}.md`), summaryMd(out) + '\n');
  if (flag('--apply')) markRun(label, RS.meeting, 'done');
  console.log(summaryMd(out));
  return code;
}

export function summaryMd(r) {
  const c = r.counts || {}, L = [`# ${r.label}, ${r.date} (${r.apply ? (r.written ? 'board updated' : 'nothing to write') : 'dry'})`, ''];
  if (r.stopped) L.push(`**STOPPED:** ${r.stopped}`, '');
  const n = (k, one, many = one + 's') => `${k} ${k === 1 ? one : many}`;
  if ((r.skippedTiers || []).length) L.push(`Not researched, the team handles them: ${r.skippedTiers.map(x => `${x.name} (${x.tier})`).join(', ')}.`, '');
  L.push(`${n(c.targets, 'show')}, ${c.researched} researched${c.reused ? ` (${c.reused} already known from earlier runs, not looked up again)` : ''}: ${n(c.confirmed, 'date')} confirmed, ${c.changes} moved, ${c.unconfirmed} not confirmed online, ${n(c.failed, 'lookup')} failed.`);
  if (r.appDates) L.push(`Application dates: ${c.appDatesFound || 0} found, ${c.appDatesKept || 0} typed in by hand that research disagrees with (kept), ${c.appDatesNotFound || 0} not posted yet.`);
  if (c.vcOnly || c.held || c.cancelledWritten || c.cancelledAsk || c.gone)
    L.push(`${c.vcOnly || 0} Vector date only, ${c.held || 0} held, ${c.cancelledWritten || 0} marked cancelled, ${c.cancelledAsk || 0} cancelled with reps on it (asked), ${c.gone || 0} no longer on the board.`);
  const sec = (title, xs, line) => { if (xs && xs.length) { L.push('', `## ${title}`); for (const x of xs) L.push('- ' + line(x)); } };
  const repLine = xs => xs.map(a => `${a.rep} ${a.to ? `${a.from}->${a.to}` : `${a.from} gone`}`).join(', ');
  sec('Dates moved', r.changes, x => `${x.name}: ${fmt(x.from)} -> ${fmt(x.to)} (${x.basis === 'vc' ? `VectorConnect ${x.vcNumber}, not confirmed online` : x.host})${x.affected.length ? `; reps: ${repLine(x.affected)}` : ''}${x.applied ? '' : ' (not applied)'}`);
  sec('Held, not changed (more changes than the cap at once; nothing changes until they are applied)', r.held, x => `${x.name}: ${fmt(x.from)} -> ${x.cancel ? 'cancelled' : fmt(x.to)} (${x.basis === 'vc' ? `Vector ${x.vcNumber}, no page found` : x.host})${x.affected.length ? `; reps: ${repLine(x.affected)}` : ''}`);
  sec('Days a move could not date (left as they were; set them on the board)', (r.changes || []).flatMap(x => (x.loose || []).map(l => ({ ...l, name: x.name }))),
    x => `${x.name}: "${x.label}"${x.booth ? ` (${x.booth})` : ''}${x.reps.length ? `, ${x.reps.join(', ')} on it` : ''}`);
  sec('VectorConnect disagrees with the event\'s own page (fix VC)', r.vcDisagrees, x => `${x.name}: VC ${x.vc.number} has ${fmt({ start: x.vc.start, end: x.vc.end })}, ${host(x.source)} says ${fmt(x.web)}`);
  // a run that never writes cancellations (the booking sweep), or a report from before 2026-12-08: reported only, as before
  if (!r.cancelledWritten || !RUNS.includes(r.label)) sec('Cancelled, per the web (not changed on the board)', r.cancelled, x => `${x.name}: ${x.why} (${host(x.source)})`);
  sec('Cancelled, per the show\'s page (marked Cancelled on the board)', r.cancelledWritten, x => `${x.name} (${host(x.source)})${x.affected.length ? `; reps: ${repLine(x.affected)}` : ''}${x.applied ? '' : ' (not applied)'}`);
  sec('Cancelled, per the show\'s page, but reps are on it (nothing changed; asked)', r.cancelledAsk, x => `${x.name}: ${x.reps.join(', ')} (${host(x.source)})`);
  sec('Vector date only (no page found; Vector\'s dates hold the board\'s)', r.vcOnlyRows, x => `${x.name}: Vector ${x.vcNumber} ${fmt(x.vcRun)}`);
  sec('No longer on the board (nothing written)', r.gone, x => x.name);
  sec('Approved to cancel (--cancel-staffed) but not written that way', r.cancelStaffedIgnored, x => `${x.id}: ${x.why}`);
  sec('Not confirmed online', r.unconfirmed, x => `${x.name} ${fmt(x.run)}: ${x.why}${x.estimated ? " (still last year's +364 guess)" : ''}`);
  sec('Questions (nothing changed)', r.questions, x => `${x.name}: ${x.why}`);
  sec('Lookups that failed (nothing changed)', r.failed, x => `${x.name}: ${x.why}`);
  sec('Filled or corrected on the board', r.fieldChanges, x => `${x.name}: ${x.field} ${x.private ? '(contact detail)' : `"${x.from || '(blank)'}" -> "${x.to}"`} per ${host(x.source)}`);
  sec('Different online, left alone', r.fieldNotes, x => `${x.name}: ${x.field} ${['contact', 'phone', 'email'].includes(x.field) ? '(contact detail)' : `board "${x.board}", online "${x.found}"`} per ${host(x.source)}`);
  const A = r.appDates, W = { opens: 'opens', deadline: 'deadline' };
  if (A) {
    sec('Application dates typed in by hand that research disagrees with (the board kept yours)', A.kept, x => `${x.name}: ${W[x.which]} ${x.board}${x.by ? ` (Manual, ${x.by})` : ' (Manual)'}, ${host(x.source)} says ${x.found}`);
    sec('Application dates found', A.found, x => `${x.name}: ${W[x.which]} ${x.to} per ${host(x.source)}${x.from ? ` (was ${x.from}${x.fromKind === 'rolled' ? ", last year's estimate" : x.fromKind === 'manual' ? ', typed in by hand' : ''})` : ''}`);
    const nf = new Map();
    for (const x of A.notFound) { if (!nf.has(x.id)) nf.set(x.id, { name: x.name, parts: [] }); nf.get(x.id).parts.push(`${W[x.which]}${x.estimate ? ` (still last year's estimate, ${x.board})` : ''}`); }
    sec('Application dates no page states yet', [...nf.values()], x => `${x.name}: ${x.parts.join(', ')}`);
    sec('Application dates set aside (last year\'s, another edition\'s, or no words that state them)', A.rejected, x => `${x.name}: ${W[x.which]}: ${x.why}`);
  }
  return L.join('\n');
}

if (isMain(import.meta.url)) {
  const run = { targets, apply }[cmd];
  if (!run) { console.error('usage: board-research.mjs targets|apply ... (see the header)'); process.exit(64); }
  run().then(c => process.exit(c)).catch(e => { console.error('board-research: ' + (e.stack || e.message)); process.exit(1); });
}
