#!/usr/bin/env node
/*
  board — the command line for the RSD Show Shift Board.
  Every routine on the Mac mini reads and writes the board through this, so the page and the
  bots always agree on what a document looks like. No dependencies: Node 18+ and fetch.

  Setup (once, on the machine that runs routines):
    mkdir -p ~/.rsd && cat > ~/.rsd/board.env <<EOF
    BOARD_SUPABASE_URL=https://xxxx.supabase.co
    BOARD_SERVICE_KEY=eyJ...            # Supabase → Project settings → API → service_role (secret)
    EOF

  Usage:
    board list [--year 2027] [--status Prospective] [--staffed] [--no-vc] [--upcoming] [--weekend 2027-01-15] [--json]
    board get <id>
    board set <id> field=value [field=value ...]       (field:=json for arrays/objects/booleans)
        applyOpens= / applyBy= (application opens / deadline, YYYY-MM-DD or empty) are tagged "Manual" [--by "Name"];
        submissionNotes= is what Cutco reads in the Booking Request's Comments (at most 350 characters)
    board add --name "…" --start 2027-03-06 [--end 2027-03-07] [--city "Prescott, AZ"] [field=value ...]
    board delete <id>
    board rollforward <year> [--include-dead] [--dry-run] [--through YYYY-MM [--json]]
                                                        (--through: only shows whose rolled first day is on or before
                                                         that month's end; --json prints {rolled, held, skipped})
                                                        (a Maricopa show's booth names come along as last year's spot,
                                                         tagged until someone fixes them: config boothSpots)
    board never <event-id> [--why "…"]
    board restore <never-id>
    board editors list | add <email> [--role owner|coordinator] [--name "…"] | remove <email>
    board settings get | set field=value ...            (meetings:='["2027-01-15","2027-05-01"]')
    board roster sync [--from <roster.json>] [--apply] [--force] [--json]
                                                        (settings.roster follows the rep master list: who left moves to
                                                         settings.former, a new active rep is added; dry unless --apply)
    board sheet-notes [--apply] [--force] [--json]      (stage 3: what the team wrote in column C that is more than a status
                                                         word goes once into each mirrored show's team notes; dry unless
                                                         --apply, which refuses before config stage3.cutover unless --force)
    board history set <baseId> <year> <cpo> [orders]
    board history fill --year 2026 --from <data.json> [--apply] [--json]
                                                        (a finished year's results, for the page's "last yr": a sales row goes
                                                         to the board show with the same VectorConnect number and dates. Fills
                                                         blanks only, lists what it could not match and why; dry unless --apply.
                                                         The file is the Event Analyzer's data.json, on the mini
                                                         ~/automations/rsd-event-analyzer/pages/data.json:
                                                         { "events": [ { "eventRaw": "00090355 - Show Name",
                                                           "startDate": "2026-01-02T00:00:00.000Z", "endDate": "2026-01-11T…",
                                                           "total": 2374, "orders": 8 } ] }   (other fields are ignored)
                                                         Run it once the year's last campaign is in that file, in January)
    board tick [--date 2027-01-08]                      (which routines are due today; "auto": true = runs itself.
                                                         The show research's first pass (35-21 days before a meeting)
                                                         and final check (10-1 days before) are due each day until
                                                         scripts/board-research.mjs apply has left a "done" mark in
                                                         out/research/done/ for that meeting, or the window ends)
    board changelog [--limit 50]
    board kiosks [--year 2026] [--json]                 (the Kiosk Schedule: each mall's status, captain, days staffed
                                                         and list rates before freshman caps)
    board kiosks seed                                   (add seed/kiosks.json malls the board doesn't have; never touches one it has)
    board seed [--force]                                (load seed/*.json into an empty database)
    board export [dir]                                  (dump every table to JSON — a backup)

  Promoter contact details (contact, phone, email) are not in `events`: they live in the
  `event_contacts` table, keyed by event id (readable on the live page, never in the git seed). `get`, `list --full`, `set`, `add`,
  `delete`, `rollforward`, `seed` and `export` handle the split, so routines still read and write
  them as plain event fields. Their seed is seed/private/event_contacts.json (gitignored).
*/
import fs from 'fs';
import path from 'path';
import os from 'os';
import { fileURLToPath } from 'url';
import { listRates } from './lib/kiosk-rates.mjs';
import { seriesKey } from './lib/series.mjs';
import { readAll, PAGE } from './lib/pages.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO = path.resolve(__dirname, '..');

// ---------- env ----------
function loadEnv() {
  const f = path.join(os.homedir(), '.rsd', 'board.env');
  if (fs.existsSync(f)) for (const line of fs.readFileSync(f, 'utf8').split('\n')) {
    const m = line.match(/^\s*([A-Z_]+)\s*=\s*(.*?)\s*$/); if (m && !process.env[m[1]]) process.env[m[1]] = m[2].replace(/^["']|["']$/g, '');
  }
  const url = process.env.BOARD_SUPABASE_URL, key = process.env.BOARD_SERVICE_KEY;
  if (!url || !key) die('BOARD_SUPABASE_URL and BOARD_SERVICE_KEY are not set. Put them in ~/.rsd/board.env (see the header of this file).');
  return { url: url.replace(/\/$/, ''), key };
}
function die(msg, code = 1) { console.error('board: ' + msg); process.exit(code); }

// ---------- REST ----------
const TABLES = ['events', 'history', 'settings', 'seasons', 'never_work', 'overrides', 'kiosks'];
const CONTACTS = 'event_contacts', PRIVATE = ['contact', 'phone', 'email'];   // own table: shown on the live page, never in `events`, never in the public git seed
const splitPriv = o => { const pub = {}, priv = {}; for (const k of Object.keys(o || {})) (PRIVATE.includes(k) ? priv : pub)[k] = o[k]; return { pub, priv }; };
const hasKeys = o => Object.keys(o).length > 0, hasValue = o => Object.values(o).some(v => v != null && String(v).trim() !== '');
const pickPriv = c => { const o = {}; for (const k of PRIVATE) if (c && c[k] != null) o[k] = c[k]; return o; };
let ENV = null;
async function send(method, pathq, body, extraHeaders = {}) {
  ENV = ENV || loadEnv();
  const r = await fetch(ENV.url + '/rest/v1/' + pathq, {
    method, headers: { apikey: ENV.key, Authorization: 'Bearer ' + ENV.key, 'Content-Type': 'application/json', ...extraHeaders },
    body: body === undefined ? undefined : JSON.stringify(body)
  });
  const text = await r.text();
  if (!r.ok) die(`${method} ${pathq} → ${r.status} ${text.slice(0, 300)}`);
  return { data: text ? JSON.parse(text) : null, range: r.headers.get('content-range') };
}
const rest = async (...a) => (await send(...a)).data;
const all = (t, query) => readAll((q, h) => send('GET', q, undefined, h), t, query);   // the whole table, past 1,000 rows (lib/pages.mjs)
const rows = async t => (await all(t, 'select=id,data,updated_at')).map(r => ({ id: r.id, ...r.data, _updated: r.updated_at }));
const getDoc = async (t, id) => { const r = await rest('GET', `${t}?select=id,data&id=eq.${encodeURIComponent(id)}`); return r[0] ? { id: r[0].id, ...r[0].data } : null; };
const setDoc = (t, id, data) => rest('POST', `${t}?on_conflict=id`, [{ id, data }], { Prefer: 'resolution=merge-duplicates,return=minimal' });
const mergeDoc = (t, id, patch, actor) => rest('POST', 'rpc/merge_doc', { tbl: t, doc_id: id, patch, actor: actor || ACTOR });
const delDoc = (t, id) => rest('DELETE', `${t}?id=eq.${encodeURIComponent(id)}`, undefined, { Prefer: 'return=minimal' });
const ACTOR = process.env.BOARD_ACTOR || 'service:board-cli';
const liveDocs = async t => { const m = {}; for (const r of await all(t)) m[r.id] = r.data || {}; return m; };
const contactMap = () => liveDocs(CONTACTS);
const emptyish = v => v == null || (typeof v === 'string' && v.trim() === '') || (Array.isArray(v) && v.length === 0) || (typeof v === 'object' && !Array.isArray(v) && Object.keys(v).length === 0);
/**
 * A seed must never destroy state the seed file does not carry. `settings` holds `meetings`,
 * which comes from seed/private/go-live.md and can never be committed to this public repo — a
 * plain upsert replaced the whole row and silently emptied it, which would have stopped
 * tick.py ever reporting a pre-meeting run due (caught at cutover, 2026-09-20). So an empty value in
 * the seed never overwrites a filled value in the database. To blank a field, use `set`.
 */
function keepFilled(data, liveDoc) {
  if (!liveDoc) return 0;
  let kept = 0;
  for (const [k, v] of Object.entries(liveDoc)) {
    if (!emptyish(v) && k in data && emptyish(data[k])) { data[k] = v; kept++; }
  }
  return kept;
}

// ---------- args ----------
const argv = process.argv.slice(2);
const cmd = argv.shift();
const flags = {}, pos = [], kv = {};
for (let i = 0; i < argv.length; i++) {
  const a = argv[i];
  if (a.startsWith('--')) { const k = a.slice(2); const nx = argv[i + 1]; if (nx !== undefined && !nx.startsWith('--') && !/^[a-zA-Z_]+:?=/.test(nx)) { flags[k] = nx; i++; } else flags[k] = true; }
  else if (/^[a-zA-Z_][\w.]*:=/.test(a)) { const [k, v] = a.split(/:=(.*)/s); kv[k] = JSON.parse(v); }
  else if (/^[a-zA-Z_][\w.]*=/.test(a)) { const [k, v] = a.split(/=(.*)/s); kv[k] = v; }
  else pos.push(a);
}
const json = !!flags.json;
const out = v => console.log(json ? JSON.stringify(v, null, 1) : v);

// ---------- dates (ported verbatim from the page so both sides agree) ----------
const iso = d => d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');
const fromISO = s => { if (!s) return null; const [y, m, d] = String(s).split('-').map(Number); return (y && m && d) ? new Date(y, m - 1, d) : null; };
const parseUS = s => { if (!s) return null; const m = String(s).match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})$/); if (m) return new Date(+m[3], +m[1] - 1, +m[2]); return /^\d{4}-\d{2}-\d{2}$/.test(s) ? fromISO(s) : null; };
const addDays = (d, n) => { const c = new Date(d); c.setDate(c.getDate() + n); return c; };
const DAYN = { monday: 0, mon: 0, tuesday: 1, tue: 1, tues: 1, wednesday: 2, wed: 2, thursday: 3, thu: 3, thur: 3, thurs: 3, friday: 4, fri: 4, saturday: 5, sat: 5, sunday: 6, sun: 6 };
function dayDates(days, startISO) {
  const sd = fromISO(startISO); if (!sd) return days.map(() => null);
  return days.map(d => {
    const base = (d || '').replace(/\bSE\b/i, '').trim().toLowerCase().replace(/\.$/, '');
    if (/^\d{1,2}\/\d{1,2}$/.test(base)) { const [m, dd] = base.split('/').map(Number); return iso(new Date(sd.getFullYear(), m - 1, dd)); }
    if (!(base in DAYN)) return null;
    const want = (DAYN[base] + 1) % 7;
    for (let k = 0; k < 14; k++) { const c = addDays(sd, k); if (c.getDay() === want) return iso(c); }
    return null;
  });
}
const fridayKey = startISO => { const d = fromISO(startISO); if (!d) return ''; const off = (d.getDay() + 6) % 7; return iso(addDays(d, 4 - off)); };
const baseId = id => String(id).replace(/^\d{4}-/, '');
const rollId = (e, Y) => Y + '-' + baseId(e.id).replace(/[^A-Za-z0-9_\-.~:@+]/g, '-');
const yearOf = e => +(e.year || e.season || 0);
const isSE = d => /\bSE\b/i.test(d || '');
const today = () => { const d = flags.date ? fromISO(flags.date) : new Date(); d.setHours(0, 0, 0, 0); return d; };
// Has this show research run finished for this meeting? (2026-11-13; first pass and final check 2026-12-08.)
// scripts/board-research.mjs apply leaves one small file per run in <out>/research/done/, named
// <run>-<meeting>-on-<day>.json, state "writing" the moment it starts writing the board and "done" when it has
// finished. Only "done" counts: a run that died while writing is run again by the next research drop in its window.
// No folder yet = no run yet; a folder or a mark that cannot be read stops the tick (loud), because guessing either way
// could repeat a run or skip one. Marks are written whole (temp file + rename), so a mark that does not parse is not
// a run caught mid-write.
const OUT_DIR = process.env.BOARD_OUT_DIR || path.join(REPO, 'out');
function researchDone(run, meeting) {
  const dir = path.join(OUT_DIR, 'research', 'done');
  let names;
  try { names = fs.readdirSync(dir); } catch (e) { if (e.code === 'ENOENT') return false; throw e; }
  return names.some(n => {
    const m = n.match(/^(first-pass|final-check)-(\d{4}-\d{2}-\d{2})-on-\d{4}-\d{2}-\d{2}\.json$/);
    if (!m || m[1] !== run || m[2] !== meeting) return false;
    let mark;
    try { mark = JSON.parse(fs.readFileSync(path.join(dir, n), 'utf8')); } catch (e) { throw new Error(`research mark ${path.join(dir, n)} cannot be read (${e.message}); fix or move it, then run the tick again`); }
    return !!mark && mark.state === 'done';
  });
}

// the rolled show's first day: last start + 364 days per year rolled (same weekday), null when it has no start date
const rolledStart = (e, Y) => { const sd = parseUS(e.startDate); return sd ? iso(addDays(sd, 364 * Math.max(0, Y - sd.getFullYear()))) : null; };
// spot(b) = the booth's "last year's spot" tag on a Maricopa show (scripts/lib/booth-spots.mjs), {} on any other
function rollDoc(e, Y, spot = () => ({}), rollAppDates = () => ({})) {
  const startISO = rolledStart(e, Y);
  const booths = (e.booths || []).map(b => ({ label: b.label || '', ...spot(b), status: '', days: b.days, dates: startISO ? dayDates(b.days, startISO) : b.days.map(() => null),
    shifts: (b.shifts || []).map(s => ({ label: s.label, slots: b.days.map(() => ({ rep: '', ft: [] })) })) }));
  let weekend = startISO ? fridayKey(startISO) : '';
  if (!weekend && e.weekend) { const wd = fromISO(e.weekend); if (wd) { const k = Math.max(1, Y - wd.getFullYear()); weekend = iso(addDays(wd, 364 * k)); } }
  const all = booths.flatMap(b => b.dates).filter(Boolean).sort();
  return { year: Y, season: String(Y), source: 'board', name: e.name, weekend, days: e.days, dates: startISO ? dayDates(e.days || [], startISO) : [],
    startDate: startISO, endDate: startISO ? (all.length ? all[all.length - 1] : startISO) : null, datesEstimated: true,
    cityState: e.cityState || '', location: e.location || '', promoter: e.promoter || '', contact: e.contact || '', phone: e.phone || '',
    email: e.email || '', website: e.website || '', address: e.address || '', setting: e.setting || '', applyUrl: e.applyUrl || '', notes: e.notes || '',
    // last year's application dates come along as an estimate, tagged "Taken from last year" (Alan, 2026-10-26)
    ...rollAppDates(e, Y, yearOf(e)), submissionNotes: e.submissionNotes || '',
    cost: e.cost || '', costBasis: e.costBasis || 'date', bestCPO: e.bestCPO || '', bestEver: e.bestEver || null, tier: e.tier || 'Traditional',
    // a level someone picked, never one worked out: a JV with no accessBy was an older roll's (index.html, the show-level block)
    access: e.access && (e.access !== 'JV' || e.accessBy) ? e.access : 'Unassigned', accessBy: e.accessBy || null,
    level: e.level || '', flag: e.flag || '', status: 'Prospective', vcNumber: '', dead: false, skipNext: false, neverWork: false, booths,
    lastYear: { status: e.status, vcNumber: e.vcNumber || '', cost: e.cost || '', row: e.row || null, sheetStatus: e.sheetStatus || '', year: yearOf(e) },
    rolledFrom: String(yearOf(e)), rolledFromId: e.id, createdAt: new Date().toISOString() };
}

// ---------- staffing helpers ----------
const filled = e => { let n = 0; (e.booths || []).forEach(b => (b.shifts || []).forEach(s => (s.slots || []).forEach((sl, di) => { if (isSE(b.days[di])) return; if (sl.rep && sl.rep !== '__X__') n++; }))); return n; };
const reps = e => { const r = new Set(); (e.booths || []).forEach(b => (b.shifts || []).forEach(s => (s.slots || []).forEach(sl => { if (sl.rep && sl.rep !== '__X__') sl.rep.split(' / ').forEach(x => r.add(x)); }))); return [...r]; };
const brief = e => ({ id: e.id, name: e.name, year: yearOf(e), weekend: e.weekend, start: e.startDate, end: e.endDate, status: e.status, vc: e.vcNumber || '', city: e.cityState || '',
  tier: e.tier, access: e.access, filled: filled(e), reps: reps(e), skipNext: !!e.skipNext, neverWork: !!e.neverWork, dead: !!e.dead, notes: e.notes || '' });

// ---------- commands ----------
const commands = {
  async list() {
    let ev = await rows('events');
    if (flags.year) ev = ev.filter(e => yearOf(e) === +flags.year);
    if (flags.status) ev = ev.filter(e => String(e.status).toLowerCase() === String(flags.status).toLowerCase());
    if (flags.weekend) ev = ev.filter(e => e.weekend === flags.weekend);
    if (flags.staffed) ev = ev.filter(e => filled(e) > 0);
    if (flags['no-vc']) ev = ev.filter(e => !e.vcNumber);
    if (flags.upcoming) {                     // the show's own days, not a stale End Date cell (loaded here: the tick's path stays dependency-free)
      const { lastDay } = await import('./lib/match.mjs'), t = iso(today());
      ev = ev.filter(e => (lastDay(e) || '') >= t);
    }
    if (flags.live) ev = ev.filter(e => !e.dead && !e.neverWork);
    ev.sort((a, b) => (a.weekend || '').localeCompare(b.weekend || '') || a.name.localeCompare(b.name));
    if (json && flags.full) { const cm = await contactMap(); ev = ev.map(e => ({ ...e, ...pickPriv(cm[e.id]) })); }
    if (json) return out(flags.full ? ev : ev.map(brief));
    for (const e of ev) console.log(`${(e.weekend || '—').padEnd(11)} ${String(e.status || '').padEnd(28)} ${String(e.vcNumber || '').padEnd(9)} ${String(filled(e)).padStart(2)} filled  ${e.name}  [${e.id}]`);
    console.error(`${ev.length} events`);
  },
  async get() { const e = await getDoc('events', pos[0] || die('get <id>')); if (!e) die('no such event'); out({ ...e, ...pickPriv(await getDoc(CONTACTS, e.id)) }); },
  async set() {
    const id = pos[0] || die('set <id> field=value …'); if (!Object.keys(kv).length) die('nothing to set');
    const { APP_DATES, SUBMISSION_MAX, manualSource, srcKey } = await import('./lib/app-dates.mjs');   // loaded here: the tick's path stays dependency-free
    // a date typed in by hand is tagged as a person's (lib/app-dates.mjs): research never changes it
    // a level set by hand says who and when, so it counts as picked (index.html, the show-level block)
    if ('access' in kv && !('accessBy' in kv)) kv.accessBy = kv.access && kv.access !== 'Unassigned' ? { by: flags.by || process.env.BOARD_BY || '', at: iso(today()) } : null;
    for (const [f] of APP_DATES) if (f in kv) {
      const v = String(kv[f] ?? '').trim();
      if (v && !/^\d{4}-\d{2}-\d{2}$/.test(v)) die(`${f} must be YYYY-MM-DD (or empty to clear it)`);
      kv[f] = v;
      if (!(srcKey(f) in kv)) kv[srcKey(f)] = v ? manualSource(flags.by || process.env.BOARD_BY || '', iso(today())) : null;
    }
    if ('submissionNotes' in kv) { kv.submissionNotes = String(kv.submissionNotes ?? '').trim(); if (kv.submissionNotes.length > SUBMISSION_MAX) die(`submissionNotes is ${kv.submissionNotes.length} characters; VC's Comments hold 500 in all, so keep it to ${SUBMISSION_MAX}`); }
    if (kv.startDate) Object.assign(kv, recomputeDates(await getDoc('events', id), kv.startDate));
    const { pub, priv } = splitPriv(kv); let r = null;
    if (hasKeys(priv)) { if (!(await getDoc('events', id))) die('no such event'); await mergeDoc(CONTACTS, id, priv); }
    if (hasKeys(pub)) r = await mergeDoc('events', id, pub);
    out(json ? r : `updated ${id}: ${Object.keys(kv).join(', ')}`);
  },
  async add() {
    const name = flags.name || kv.name || die('add --name "…" --start YYYY-MM-DD'); const st = flags.start || kv.startDate || die('--start is required');
    const en = flags.end || kv.endDate || st; const s = fromISO(st), e2 = fromISO(en); if (!s) die('bad --start');
    const NAMES = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday']; const days = [];
    for (let d = new Date(s); d <= e2 && days.length < 7; d = addDays(d, 1)) days.push(NAMES[d.getDay()]);
    const dates = dayDates(days, st), Y = s.getFullYear();
    const slug = String(name).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 40);
    const id = `${Y}-${slug}-${Math.random().toString(36).slice(2, 7)}`;
    const doc = { year: Y, season: String(Y), source: 'board', name, weekend: fridayKey(st), days, dates, startDate: st, endDate: en, datesEstimated: false,
      cityState: flags.city || '', location: '', promoter: '', contact: '', phone: '', email: '', website: '', address: '', setting: '', applyUrl: '', applyBy: '', applyOpens: '', submissionNotes: '', notes: '',
      cost: '', costBasis: 'date', bestCPO: '', tier: 'Traditional', access: 'Unassigned', level: '', flag: '', status: 'Prospective', vcNumber: '', dead: false, skipNext: false, neverWork: false,
      booths: [{ label: '', status: '', days, dates, shifts: [{ label: 'Shift 1', slots: days.map(() => ({ rep: '', ft: [] })) }] }], createdAt: new Date().toISOString(), createdBy: ACTOR, ...kv };
    const { APP_DATES, manualSource, srcKey } = await import('./lib/app-dates.mjs');
    for (const [f] of APP_DATES) if (doc[f] && !doc[srcKey(f)]) doc[srcKey(f)] = manualSource(flags.by || process.env.BOARD_BY || '', iso(today()));
    if (doc.access !== 'Unassigned' && !doc.accessBy) doc.accessBy = { by: flags.by || process.env.BOARD_BY || '', at: iso(today()) };
    const { pub, priv } = splitPriv(doc);
    await setDoc('events', id, pub); if (hasValue(priv)) await setDoc(CONTACTS, id, priv);
    out(json ? { id } : `added ${name} as ${id}`);
  },
  async delete() { await delDoc('events', pos[0] || die('delete <id>')); await delDoc(CONTACTS, pos[0]); out('deleted ' + pos[0]); },
  async rollforward() {
    const Y = +pos[0] || die('rollforward <year>');
    // --through YYYY-MM (2026-12-08): only the shows whose rolled first day is on or before that month's last day, so the
    // show research's final check can copy forward just the months it is about to research. --json then prints
    // {rolled, held, skipped} as the one document on stdout. Without --through, everything below is as it was.
    const thru = flags.through;
    if (thru !== undefined && !(typeof thru === 'string' && /^\d{4}-(0[1-9]|1[0-2])$/.test(thru))) die(`--through wants a month as YYYY-MM, got ${thru === true ? 'nothing' : thru}`);
    const thruEnd = thru ? iso(new Date(+thru.slice(0, 4), +thru.slice(5, 7), 0)) : null;
    const all = await rows('events'), never = await rows('never_work'); const nk = new Set(never.map(n => n.seriesKey));
    const have = new Set(all.map(e => e.id));
    const src = all.filter(e => yearOf(e) === Y - 1);
    const held = src.filter(e => e.skipNext || e.neverWork || nk.has(seriesKey(e.name) || e.id));
    const inBound = e => !thruEnd || (rolledStart(e, Y) !== null && rolledStart(e, Y) <= thruEnd);
    const todo = src.filter(e => !held.includes(e)).filter(e => flags['include-dead'] || !e.dead).filter(e => !have.has(rollId(e, Y))).filter(inBound);
    console.error(`${src.length} in ${Y - 1} → ${todo.length} to roll, ${held.length} held (skip-next / never-work), ${src.length - held.length - todo.length} already in ${Y}${thru ? `, dead or past ${thru}` : ' or dead'}`);
    const item = e => ({ from: e.id, to: rollId(e, Y), name: e.name });
    const report = !thru ? null : {
      rolled: todo.map(item),
      held: held.map(e => ({ ...item(e), why: e.skipNext ? 'skip next year' : 'never work' })),
      skipped: src.filter(e => !held.includes(e) && !todo.includes(e)).map(e => ({ ...item(e),
        why: have.has(rollId(e, Y)) ? `already in ${Y}` : (e.dead && !flags['include-dead']) ? 'dead' : rolledStart(e, Y) ? `starts ${rolledStart(e, Y)}, after ${thru}` : 'no start date' }))
    };
    if (flags['dry-run']) return out(report && json ? report : todo.map(item));
    const cm = await contactMap();
    const { spotShow, rollSpot } = await import('./lib/booth-spots.mjs');
    const { rollAppDates } = await import('./lib/app-dates.mjs');
    const spots = JSON.parse(fs.readFileSync(path.join(REPO, 'config', 'event-check.json'), 'utf8')).boothSpots;
    const spotOf = e => spotShow(e.name, spots) ? b => rollSpot(b, yearOf(e)) : undefined;
    let n = 0; for (const e of todo) { const to = rollId(e, Y); await setDoc('events', to, splitPriv(rollDoc(e, Y, spotOf(e), rollAppDates)).pub); const c = pickPriv(cm[e.id]); if (hasValue(c)) await setDoc(CONTACTS, to, c); n++; }
    if (!thru) {
      await setDoc('seasons', String(Y), { id: String(Y), label: String(Y), source: 'board', rolledFrom: String(Y - 1), rolledAt: new Date().toISOString(), count: n, by: ACTOR });
      return out(`rolled ${n} events into ${Y}`);
    }
    // a roll in parts: the season's count adds up across the parts, and `through` is the furthest month rolled so far
    const prev = (await getDoc('seasons', String(Y))) || {};
    await setDoc('seasons', String(Y), { id: String(Y), label: String(Y), source: 'board', rolledFrom: String(Y - 1), rolledAt: new Date().toISOString(),
      count: (+prev.count || 0) + n, through: prev.through && prev.through > thru ? prev.through : thru, by: ACTOR });
    out(json ? report : `rolled ${n} events into ${Y} through ${thru}`);
  },
  async never() {
    const e = await getDoc('events', pos[0] || die('never <event-id> [--why …]')); if (!e) die('no such event');
    const key = seriesKey(e.name) || e.id, nid = key.replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 60);
    await setDoc('never_work', nid, { name: e.name, seriesKey: key, cityState: e.cityState || '', reason: flags.why || '', lastYear: yearOf(e), fromEventId: e.id, addedAt: new Date().toISOString(), addedBy: ACTOR });
    // the years after, not this one: its dates this year keep their status (Alan, 2026-10-27: Salt River Spooktacular
    // 2026 was worked, and showed as Cancelled once marked). The list is what holds the show back from the roll.
    out(`never again: ${e.name} → never_work/${nid} (won't roll into ${yearOf(e) + 1} or after; its ${yearOf(e)} dates are left as they are)`);
  },
  async restore() { const n = await getDoc('never_work', pos[0] || die('restore <never-id>')); if (!n) die('not on the list'); await delDoc('never_work', n.id); if (n.fromEventId) await mergeDoc('events', n.fromEventId, { neverWork: false }).catch(() => {}); out('restored ' + n.name); },
  async editors() {
    const sub = pos[0] || 'list';
    if (sub === 'list') return out(await rest('GET', 'editors?select=email,role,name,added_at&order=added_at'));
    if (sub === 'add') { const email = (pos[1] || die('editors add <email>')).toLowerCase(); await rest('POST', 'editors?on_conflict=email', [{ email, role: flags.role || 'coordinator', name: flags.name || null }], { Prefer: 'resolution=merge-duplicates,return=minimal' }); return out(`${email} can now edit (${flags.role || 'coordinator'})`); }
    if (sub === 'remove') { await rest('DELETE', `editors?email=eq.${encodeURIComponent((pos[1] || die('editors remove <email>')).toLowerCase())}`, undefined, { Prefer: 'return=minimal' }); return out('removed ' + pos[1]); }
    die('editors list | add <email> | remove <email>');
  },
  async settings() {
    const sub = pos[0] || 'get'; const cur = (await getDoc('settings', 'division')) || {};
    if (sub === 'get') return out(cur);
    if (sub === 'set') { if (!Object.keys(kv).length) die('settings set field=value'); await mergeDoc('settings', 'division', kv); return out('settings updated: ' + Object.keys(kv).join(', ')); }
    die('settings get | set');
  },
  async roster() {
    // Alan, 2026-10-21: "update the show shift board roster too (make that automatic)". scripts/lib/roster-sync.mjs plans;
    // this reads the master list and the board, writes with --apply, and reads the board back. Exit 3 = refused (a master
    // list that looks wrong, or too many names coming off at once): nothing written.
    if ((pos[0] || 'sync') !== 'sync') die('roster sync [--from <roster.json>] [--apply] [--force] [--json]');
    const { planRoster } = await import('./lib/roster-sync.mjs');
    const from = flags.from || process.env.BOARD_MASTER_LIST || path.join(os.homedir(), 'automations', 'rsd-rep-master-list', 'data', 'roster.json');
    let reps;
    try { reps = JSON.parse(fs.readFileSync(from, 'utf8')).reps; } catch (e) { die(`cannot read the rep master list (${from}): ${e.code || e.message}`); }
    if (!Array.isArray(reps)) die(`the rep master list (${from}) has no reps array`);
    const cur = (await getDoc('settings', 'division')) || {};
    const plan = planRoster(cur, reps, { maxRemove: flags.force ? Infinity : 12 });
    const res = { from, applied: false, ...plan };
    if (!plan.problems.length && flags.apply && plan.changed) {
      await mergeDoc('settings', 'division', { roster: plan.roster, former: plan.former, rosterSyncedAt: new Date().toISOString() });
      const back = (await getDoc('settings', 'division')) || {};
      if (JSON.stringify(back.roster) !== JSON.stringify(plan.roster) || JSON.stringify(back.former || []) !== JSON.stringify(plan.former)) die('the roster was written but did not read back as written: look at it in Division settings');
      res.applied = true;
    }
    if (json) out(res);
    else {
      const names = xs => xs.map(x => `${x.name} (${x.rep})`).join(', ');
      console.log(plan.problems.length ? `REFUSED: ${plan.problems.join('; ')}` : !plan.changed ? `roster already matches the master list (${(cur.roster || []).length} names)`
        : `${res.applied ? 'roster updated' : 'would update the roster (dry; --apply writes)'}: ${plan.roster.length} names`);
      if (plan.removed.length) console.log(`  off (left the team, kept in former): ${names(plan.removed)}`);
      if (plan.added.length) console.log(`  added: ${names(plan.added)}`);
      if (plan.back.length) console.log(`  back on: ${names(plan.back)}`);
      if (plan.unknown.length) console.log(`  not on the master list, left alone: ${plan.unknown.join(', ')}`);
    }
    if (plan.problems.length) process.exit(3);
  },
  async 'sheet-notes'() {
    // Alan 2026-10-27 (stage 3, default 4): from the cutover (config stage3) column C is the board's status; the team's words there go once
    // into the show's team notes, appended, never over what is there. Only the weekends the mirror owns. Exit 3 = refused.
    const { planSheetNotes } = await import('./lib/sheet-notes.mjs');
    const cfg = JSON.parse(fs.readFileSync(path.join(REPO, 'config', 'event-check.json'), 'utf8')).stage3 || {};
    if (!cfg.cutover || !cfg.mirrorFrom) die('config/event-check.json has no stage3.cutover / stage3.mirrorFrom');
    const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Phoenix' }).format(new Date());
    const plan = planSheetNotes(await rows('events'), { from: cfg.mirrorFrom, on: flags.apply ? today : cfg.cutover });
    const res = { from: cfg.mirrorFrom, applied: 0, ...plan, move: plan.move.map(({ notes, ...m }) => m) };
    if (flags.apply) {
      if (today < cfg.cutover && !flags.force) { console.error(`REFUSED: column C is still the team's until ${cfg.cutover} (the Sheet is still edited); --force to move it now`); process.exit(3); }
      for (const m of plan.move) {
        await mergeDoc('events', m.id, { notes: m.notes }, 'service:sheet-notes');
        const back = await getDoc('events', m.id);
        if (!back || back.notes !== m.notes) die(`${m.id}: the note was written but did not read back as written`);
        res.applied++;
      }
    }
    if (json) return out(res);
    console.log(`${flags.apply ? `moved ${res.applied}` : `would move ${plan.move.length} (dry; --apply on or after ${cfg.cutover} writes)`} column C note(s) into team notes, weekends from ${cfg.mirrorFrom}; ${plan.words} were only a status word (the board's status replaces them); ${plan.already} already moved`);
    for (const m of plan.move) console.log(`  ${m.weekend}  ${m.name}: ${m.text}`);
  },
  async history() {
    if (pos[0] === 'fill') return fillHistory();
    if (pos[0] !== 'set') die('history set <baseId> <year> <cpo> [orders] · history fill --year <year> --from <data.json> [--apply]');
    const [, key, y, cpo, orders] = pos; const cur = (await getDoc('history', key)) || { years: {} };
    cur.years = cur.years || {}; cur.years[y] = { cpo: parseCpo(cpo), orders: orders ? +orders : null }; cur.updatedAt = new Date().toISOString();
    await setDoc('history', key, cur); out(`history ${key} ${y} = ${cur.years[y].cpo}`);
  },
  async tick() {
    const t = today(), s = (await getDoc('settings', 'division')) || {}; const ms = (s.meetings || []).map(fromISO).filter(Boolean);
    const due = [];
    // The booking sweep runs itself two days after a meeting (Alan, 2026-09-23): rsd-shift-picking's com.rsd.bookingsweep
    // asks this command whether it is due, prepares the batch and texts Alan the preview. Two days, not one: the picks
    // have to reach the board (and the coordinators finish the Sheet) before the requests go in. It stays due for a
    // follow-up week (days 3-8), when it texts Alan only if something new is ready: a held show whose missing fields
    // were filled on the board, a late pick, a show that turned Prospective.
    // Before a meeting, the show research (2026-12-08; it replaced the date research 7 days before and the preflight 2
    // days before): the first pass is due from 35 through 21 days before a meeting, the final check from 10 through 1
    // days before, each until it has finished for that meeting (researchDone above: the "done" mark
    // scripts/board-research.mjs apply leaves). The tick only shows them: Show Research Manager's research drop starts
    // them (rsd-shift-picking), and a drop inside the window runs one that has not finished. So both are "auto": logged
    // by deploy/tick.py, never a "go run it" notice.
    for (const m of ms) {
      const d = Math.round((m - t) / 864e5);
      if (d <= 35 && d >= 21 && !researchDone('first-pass', iso(m))) due.push({ routine: 'first-pass', meeting: iso(m), auto: true, daysBefore: d,
        note: `${d} days before: the show research's first pass (due 35 through 21 days before); the research drop starts it` });
      if (d <= 10 && d >= 1 && !researchDone('final-check', iso(m))) due.push({ routine: 'final-check', meeting: iso(m), auto: true, daysBefore: d,
        note: `${d === 1 ? '1 day' : d + ' days'} before: the show research's final check (due 10 through 1 days before); the research drop starts it` });
      if (d <= -2 && d >= -8) due.push({ routine: 'booking-sweep', meeting: iso(m), auto: true, day: -d, followUp: d < -2,
        note: d === -2 ? 'runs itself (rsd-shift-picking com.rsd.bookingsweep): booking requests for staffed shows VC does not have, the Prospective list to Olean, board dates that disagree with VC researched and corrected; Alan approves by text'
          : `follow-up day ${-d}: runs itself, and texts Alan only when something new is ready` });
    }
    // The Wednesday event check runs unattended now (rsd-shift-picking's 08:00 job, 2026-09-23), so it is not "due".
    // New freshmen come from the training sign-in sheet filled at the January and August meetings (Alan,
    // 2026-09-23): ask for it two days after either meeting, or on a fixed day when none is on the calendar.
    const janAug = ms.filter(m => [0, 7].includes(m.getMonth()));
    const freshNote = "ask Alan for this season's training sign-in sheet, so the new freshmen get onto the roster";
    for (const m of janAug) if (Math.round((t - m) / 864e5) === 2) due.push({ routine: 'freshmen-roster', meeting: iso(m), note: freshNote });
    if (((t.getMonth() === 0 && t.getDate() === 20) || (t.getMonth() === 7 && t.getDate() === 15)) && !janAug.some(m => m.getFullYear() === t.getFullYear() && m.getMonth() === t.getMonth()))
      due.push({ routine: 'freshmen-roster', note: freshNote + ' (no meeting on the calendar this month)' });
    // (the Dec 28 "add the Jan-May book" reminder is gone: the sync has followed both books since 2026-10-23). The day
    // before a book hands its weekends to another (config sheets handover.on), preview that first sync: a stop on handover
    // morning (over the limits, two books on one show) would otherwise land on meeting day.
    const books = JSON.parse(fs.readFileSync(path.join(REPO, 'config', 'event-check.json'), 'utf8')).sheets || [];
    const handovers = [...new Set(books.map(b => b.handover && b.handover.on).filter(Boolean))];
    for (const on of handovers) if (iso(addDays(fromISO(on), -1)) === iso(t))
      due.push({ routine: 'handover-preview', handover: on, note: `tomorrow (${on}) the schedule books hand over their weekends: preview that sync today (node scripts/sheet-sync.mjs --date ${on}, dry) and fix what it would stop on` });
    out(json ? { date: iso(t), due } : (due.length ? due.map(d => `${d.routine}${d.meeting ? ' (meeting ' + d.meeting + ')' : ''} — ${d.note}`).join('\n') : `nothing due on ${iso(t)}`));
  },
  async changelog() {
    if (+flags.limit > PAGE) die(`changelog shows at most 1,000 lines (the database hands out no more at once): --limit ${PAGE} or less`);
    out(await rest('GET', `changelog?select=at,actor,tbl,doc_id,op,patch&order=at.desc&limit=${+flags.limit || 50}`));
  },
  async seed() {
    const existing = await rest('GET', 'events?select=id&limit=1');
    if (existing.length && !flags.force) die('events already has rows — pass --force to upsert the seed over them');
    for (const t of TABLES) {
      const f = path.join(REPO, 'seed', t + '.json'); if (!fs.existsSync(f)) continue;
      let docs = JSON.parse(fs.readFileSync(f, 'utf8')); if (!Array.isArray(docs)) docs = [docs];
      if (t === 'events') { const leak = docs.filter(d => hasValue(splitPriv(d).priv)); if (leak.length) die(`seed/events.json carries contact/phone/email on ${leak.length} event(s) (first: ${leak[0].id}). That table is public. Move them to seed/private/${CONTACTS}.json, then seed again. Nothing was written.`); }
      const live = await liveDocs(t);
      let kept = 0;
      for (let i = 0; i < docs.length; i += 100) {
        const chunk = docs.slice(i, i + 100).map(d => {
          const { id, ...data } = d;
          kept += keepFilled(data, live[id]);
          return { id, data };
        });
        await rest('POST', `${t}?on_conflict=id`, chunk, { Prefer: 'resolution=merge-duplicates,return=minimal' });
      }
      console.error(`${t}: ${docs.length}${kept ? ` (kept ${kept} field(s) the seed would have emptied)` : ''}`);
    }
    // promoter contacts: machine-local, gitignored. Missing file = loud, not fatal (a fresh clone won't have it).
    const cf = path.join(REPO, 'seed', 'private', CONTACTS + '.json');
    if (fs.existsSync(cf)) {
      const docs = JSON.parse(fs.readFileSync(cf, 'utf8'));
      for (let i = 0; i < docs.length; i += 100) await rest('POST', `${CONTACTS}?on_conflict=id`, docs.slice(i, i + 100).map(d => ({ id: d.id, data: pickPriv(d) })), { Prefer: 'resolution=merge-duplicates,return=minimal' });
      console.error(`${CONTACTS}: ${docs.length}`);
    } else console.error(`WARNING: ${cf} not found — NO promoter contacts were seeded. Copy it from the mini (or a backup) and run: board seed --force`);
    out('seeded');
  },
  // The Kiosk Schedule tab (2026-10-14): one `kiosks` row per mall per season, one shift per day in shifts[date].rep
  // ("A / B" = a split day, "__X__" = closed). Nothing else in this repo reads the table.
  async kiosks() {
    const sub = pos[0] || 'list';
    if (sub === 'seed') {
      const docs = JSON.parse(fs.readFileSync(path.join(REPO, 'seed', 'kiosks.json'), 'utf8'));
      const live = await liveDocs('kiosks'), add = docs.filter(d => !(d.id in live));
      for (let i = 0; i < add.length; i += 100)
        await rest('POST', 'kiosks?on_conflict=id', add.slice(i, i + 100).map(({ id, ...data }) => ({ id, data })), { Prefer: 'resolution=ignore-duplicates,return=minimal' });
      return out(json ? { added: add.map(d => d.id), kept: docs.length - add.length } : `kiosks: added ${add.length}${docs.length - add.length ? `, left ${docs.length - add.length} the board already has as they are` : ''}`);
    }
    if (sub !== 'list') die('kiosks [--year 2026] [--json] | kiosks seed');
    let ks = await rows('kiosks'); if (flags.year) ks = ks.filter(k => +k.year === +flags.year);
    ks.sort((a, b) => (+a.year - +b.year) || ((+a.order || 99) - (+b.order || 99)) || String(a.name).localeCompare(String(b.name)));
    const t = iso(today());
    const brief = k => { const days = Object.entries(k.shifts || {}).filter(([d]) => d >= (k.startDate || '') && d <= (k.endDate || ''));
      const staffed = days.filter(([, s]) => s && s.rep && s.rep !== '__X__');
      let open = 0; if (k.status === 'Booked' && k.startDate && k.endDate) for (let d = fromISO(k.startDate); iso(d) <= k.endDate; d = addDays(d, 1)) { const s = (k.shifts || {})[iso(d)]; if (iso(d) >= t && !(s && s.rep)) open++; }
      // perDay is the older flat figure: the season's cost over its days not marked closed, and once the season is
      // over, over the days worked. The page shows `rates` instead (list rates before freshman caps).
      const cm = k.costNum != null && k.costNum !== '' ? +k.costNum : (String(k.cost || '').match(/\d[\d,]*(?:\.\d+)?/) || [])[0];
      const cost = cm == null ? null : +String(cm).replace(/,/g, '');
      let season = 0, closed = 0; if (k.startDate && k.endDate) for (let d = fromISO(k.startDate); iso(d) <= k.endDate; d = addDays(d, 1)) { season++; if (((k.shifts || {})[iso(d)] || {}).rep === '__X__') closed++; }
      const over = !!k.endDate && k.endDate < t, perDays = over ? staffed.length : season - closed;
      const rated = listRates(k);
      const rates = rated.rates ? { weekday: rated.rates.weekday / 100, weekend: rated.rates.weekend / 100, peak: rated.rates.peak / 100 } : null;
      return { id: k.id, name: k.name, year: +k.year, status: k.status || 'Prospective', captain: k.captain || '', start: k.startDate || '', end: k.endDate || '', staffed: staffed.length, open,
        cost, perDay: cost != null && perDays ? Math.round(cost / perDays * 100) / 100 : null, perDays,
        rates, ratesWhy: rated.problem || null,
        reps: [...new Set(staffed.flatMap(([, s]) => s.rep.split(' / ').map(x => x.trim())))] }; };
    const rateBit = b => b.rates ? ` · list rates before freshman caps weekday $${b.rates.weekday.toFixed(2)} / weekend $${b.rates.weekend.toFixed(2)} / peak $${b.rates.peak.toFixed(2)}` : (b.ratesWhy ? ` · ${b.ratesWhy}` : '');
    out(json ? ks.map(brief) : ks.map(brief).map(b => `${b.id}  ${b.status}${b.captain ? ' · captain ' + b.captain : ''} · ${b.start}..${b.end} · ${b.staffed} staffed, ${b.open} open${b.cost != null ? ` · $${b.cost}` : ''}${rateBit(b)}`).join('\n') || 'no malls');
  },
  async export() {
    const dir = pos[0] || path.join(REPO, 'backups', new Date().toISOString().slice(0, 10)); fs.mkdirSync(dir, { recursive: true });
    for (const t of [...TABLES, CONTACTS]) { const r = await rows(t); fs.writeFileSync(path.join(dir, t + '.json'), JSON.stringify(r.map(({ _updated, ...d }) => d), null, 1)); console.error(`${t}: ${r.length}`); }
    fs.writeFileSync(path.join(dir, 'editors.json'), JSON.stringify(await rest('GET', 'editors?select=email,role,name'), null, 1));
    out('exported to ' + dir);
  },
};
async function fillHistory() {
  const { salesRows, planHistoryFill, blank } = await import('./lib/history-fill.mjs');
  if (!/^\d{4}$/.test(String(flags.year))) die('history fill needs --year, the year the shows ran (--year 2026)');
  if (typeof flags.from !== 'string') die('history fill needs --from <data.json>, the Event Analyzer\'s file (board --help has its shape)');
  const year = +flags.year;
  let file; try { file = JSON.parse(fs.readFileSync(flags.from, 'utf8')); } catch (e) { die(`${flags.from} cannot be read: ${e.message}`); }
  const [events, history] = await Promise.all([rows('events'), rows('history')]);
  const plan = planHistoryFill({ events, history, rows: salesRows(file, year), year, today: iso(today()) });
  const res = { year, from: flags.from, applied: 0, ...plan };
  if (flags.apply) for (const f of plan.fill) {
    const { id: _id, ...cur } = (await getDoc('history', f.base)) || { name: f.name };     // read again: someone may have typed it in since
    if (!blank((cur.years || {})[year])) continue;
    const cell = { ...(cur.years || {})[year], cpo: f.cpo, orders: f.orders, date: f.date, vc: f.vc };
    await setDoc('history', f.base, { ...cur, years: { ...cur.years, [year]: cell }, updatedAt: new Date().toISOString() });
    const back = (((await getDoc('history', f.base)) || {}).years || {})[year] || {};
    if (Object.keys(cell).some(k => back[k] !== cell[k])) die(`history ${f.base} ${year}: written but did not read back as written (${res.applied} before it were)`);
    res.applied++;
  }
  if (json) return out(res);
  const $ = n => '$' + Number(n).toLocaleString('en-US'), of = n => `${n} order${n === 1 ? '' : 's'}`;
  console.log(flags.apply ? `filled ${res.applied} of ${plan.fill.length} ${year} results, each read back` : `would fill ${plan.fill.length} ${year} results (dry; --apply writes)`);
  for (const f of plan.fill) console.log(`  ${f.date}  ${f.name}: ${$(f.cpo)} on ${of(f.orders)}  (${f.vc})`);
  console.log(`already there: ${plan.already.length}`);
  for (const a of plan.already) if (+a.board !== a.cpo) console.log(`  ${a.name}: the board says ${$(a.board)}, the file ${$(a.cpo)}: kept`);
  console.log(`could not match: ${plan.unmatched.length}`);
  for (const u of plan.unmatched) console.log(`  ${u.start}  ${u.vc || '(no number)'} ${u.name}, ${$(u.cpo)} on ${of(u.orders)}: ${u.why}${u.hint ? `\n      if it is ${u.hintName}: board ${u.hint}` : ''}`);
  console.log(`no result yet: ${plan.missing} finished ${year} show${plan.missing === 1 ? '' : 's'} someone worked`);
}
function parseCpo(s) { s = String(s || '').trim().toLowerCase().replace(/[$,]/g, ''); const m = s.match(/^(\d+(?:\.\d+)?)\s*(k)?$/); if (!m) return null; let n = parseFloat(m[1]); if (m[2]) n *= 1000; else if (n < 100) n *= 1000; return Math.round(n); }
function recomputeDates(e, startISO) {
  if (!e) return {}; const booths = JSON.parse(JSON.stringify(e.booths || [])); booths.forEach(b => { b.dates = dayDates(b.days, startISO); });
  const all = booths.flatMap(b => b.dates).filter(Boolean).sort();
  return { startDate: startISO, endDate: all.length ? all[all.length - 1] : startISO, dates: dayDates(e.days || [], startISO), booths, weekend: fridayKey(startISO), datesEstimated: false, datesNote: '', datesSource: null };
}

if (!cmd || flags.help || !commands[cmd]) { console.log(fs.readFileSync(fileURLToPath(import.meta.url), 'utf8').split('*/')[0].replace(/^\/\*\s*/, '')); process.exit(cmd && !commands[cmd] ? 1 : 0); }
commands[cmd]().catch(e => die(e.message || String(e)));
