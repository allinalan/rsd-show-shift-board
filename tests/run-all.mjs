#!/usr/bin/env node
/*
  Tests for scripts/board.mjs against an in-memory stand-in for Supabase's REST API.
  No network, no real database, no ~/.rsd/board.env (HOME points at a temp dir). The stand-in listens on 127.0.0.1,
  or on a socket file where no port may open (the workroom's contained run): tests/helpers/local-server.cjs.
      node tests/run-all.mjs
  The point of most of these: promoter contact/phone/email must never land in `events` (public).
  Every block is a section(): one that throws is one named failure, the rest still run, and the last line is
  always the count. Exit 1 on any failure (install.sh --check and --arm read that).
*/
import http from 'http';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { execFile } from 'child_process';
import { fileURLToPath } from 'url';
import localServer from './helpers/local-server.cjs';   // 127.0.0.1, or a socket file in a contained run
const { listenLocal, childEnv } = localServer;

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const db = {};                                   // table -> Map(id -> data)
const T = t => (db[t] = db[t] || new Map());
const FLAT = new Set(['sheet_syncs']); let flatId = 0, flatReads = 0;   // flatReads: GETs on a plain table (did the listener ask at all?)
let flatDrop = 0;                                // answer this many reads of a plain table with a 503 (a blip), then recover
const actors = new Set();                        // who merge_doc was told did the write (the changelog's actor)
const gets = []; let faulty = null;               // every GET on a document table · a server that stops short: { table } gives no second page (and with `denies` says nothing is left), { noCount } never says how many
let failMerge = null;                            // a doc id whose merge_doc write fails with a 500 (a run that dies mid-write)
const pgMatch = (row, u) => {
  for (const [k, v] of u.searchParams) {
    if (['select', 'order', 'limit', 'on_conflict'].includes(k)) continue;
    const m = v.match(/^(eq|in)\.(.*)$/); if (!m) continue;
    const vals = m[1] === 'eq' ? [m[2]] : m[2].replace(/^\(|\)$/g, '').split(',');
    if (!vals.includes(String(row[k]))) return false;
  }
  return true;
};
const server = http.createServer((req, res) => {
  let body = ''; req.on('data', c => body += c); req.on('end', () => {
    const u = new URL(req.url, 'http://x'); const p = u.pathname.replace('/rest/v1/', ''); const send = (code, v) => { res.writeHead(code, { 'Content-Type': 'application/json' }); res.end(v === undefined ? '' : JSON.stringify(v)); };
    if (FLAT.has(p)) {                           // a plain table (sheet_syncs): numbered rows, eq./in. filters, PATCH
      const rows = [...T(p).values()];
      if (req.method === 'GET') {
        if (flatDrop > 0) { flatDrop--; return send(503, { message: 'a blip' }); }
        flatReads++;
        const [col, dir] = (u.searchParams.get('order') || 'id').split('.'), lim = +u.searchParams.get('limit');
        const key = r => r[col] == null ? null : r[col], cmp = (a, b) => key(a) === key(b) ? 0 : key(a) === null ? 1 : key(b) === null ? -1 : (key(a) < key(b) ? -1 : 1) * (dir === 'desc' ? -1 : 1);
        const out = rows.filter(r => pgMatch(r, u)).sort(cmp); return send(200, lim ? out.slice(0, lim) : out);
      }
      if (req.method === 'POST') { for (const r of JSON.parse(body)) { const id = ++flatId; T(p).set(id, { id, requested_at: new Date().toISOString(), requested_by: '', status: 'pending', started_at: null, finished_at: null, result: null, ...r }); } return send(201); }
      if (req.method === 'PATCH') { const hit = rows.filter(r => pgMatch(r, u)); const patch = JSON.parse(body); hit.forEach(r => Object.assign(r, patch)); return send(200, hit); }
    }
    if (p === 'rpc/set_slot') {                 // what supabase/schema.sql set_slot does: one slot, only if it still holds p_seen
      const a = JSON.parse(body); actors.add(a.p_actor); const d = T('events').get(a.p_event);
      const sh = d && d.booths && d.booths[a.p_booth] && d.booths[a.p_booth].shifts[a.p_shift];
      if (!sh || a.p_day >= Math.max((d.booths[a.p_booth].days || []).length, (sh.slots || []).length)) return send(200, { ok: false, why: 'gone' });
      const cur = (sh.slots || [])[a.p_day] || {}, now = { rep: cur.rep || '', ft: cur.ft || [] };
      if (now.rep !== (a.p_seen.rep || '') || JSON.stringify(now.ft) !== JSON.stringify(a.p_seen.ft || [])) return send(200, { ok: false, why: 'changed', now });
      sh.slots[a.p_day] = { ...cur, rep: a.p_value.rep || '', ft: a.p_value.ft || [] }; return send(200, { ok: true, slot: sh.slots[a.p_day] });
    }
    if (p === 'rpc/set_kiosk_day') {            // what supabase/kiosk-day.sql set_kiosk_day does: one day, only if it is still p_seen
      const a = JSON.parse(body); actors.add(a.p_actor); const k = T('kiosks').get(a.p_kiosk);
      const cur = k && k.shifts && k.shifts[a.p_date];
      if (!cur) return send(200, { ok: false, why: 'gone' });
      const keys = o => JSON.stringify(Object.keys(o).sort().map(x => [x, o[x]]));
      if (keys(cur) !== keys(a.p_seen || {})) return send(200, { ok: false, why: 'changed', now: cur });
      const nv = { ...cur, rep: a.p_value.rep };
      if ('note' in a.p_value) { if (a.p_value.note) nv.note = a.p_value.note; else delete nv.note; }
      if ('notWorked' in a.p_value) { if (a.p_value.notWorked) nv.notWorked = true; else delete nv.notWorked; } else if (cur.rep !== nv.rep) delete nv.notWorked;
      k.shifts[a.p_date] = nv; return send(200, { ok: true, day: nv });
    }
    if (p === 'rpc/merge_doc' && failMerge && JSON.parse(body).doc_id === failMerge) return send(500, { message: 'test: this write fails' });
    if (p === 'rpc/merge_doc') { const { tbl, doc_id, patch, actor } = JSON.parse(body); actors.add(actor); const cur = T(tbl).get(doc_id) || {}; const next = { ...cur, ...patch }; T(tbl).set(doc_id, next); return send(200, next); }
    const eq = u.searchParams.get('id'); const id = eq && eq.startsWith('eq.') ? decodeURIComponent(eq.slice(3)) : null;
    if (req.method === 'GET') {                  // as Supabase answers: never more than 1,000 rows, and nothing said about the rest unless the count is asked for
      let r = [...T(p)].map(([i, data]) => ({ id: i, data, updated_at: 'now' })); if (id !== null) r = r.filter(x => x.id === id); r.sort((a, b) => a.id.localeCompare(b.id));
      const after = eq && eq.startsWith('gt.') ? eq.slice(3) : null; if (after !== null) r = r.filter(x => x.id.localeCompare(after) > 0);
      if (faulty && faulty.denies && faulty.table === p && after !== null) r = [];
      const all = r.length, counted = /count=exact/.test(req.headers.prefer || '') && !(faulty && faulty.noCount);
      r = r.slice(0, Math.min(+u.searchParams.get('limit') || 1000, 1000)); if (faulty && faulty.table === p && after !== null) r = [];
      gets.push({ table: p, rows: r.length });
      res.writeHead(r.length < all ? 206 : 200, { 'Content-Type': 'application/json', 'Content-Range': `${r.length ? `0-${r.length - 1}` : '*'}/${counted ? all : '*'}` }); return res.end(JSON.stringify(r));
    }
    if (req.method === 'POST') { for (const row of JSON.parse(body)) T(p).set(row.id, row.data); return send(201); }
    if (req.method === 'DELETE') { T(p).delete(id); return send(204); }
    send(405, { message: 'unsupported' });
  });
});

let pass = 0, failN = 0;
const ok = (cond, name) => { if (cond) pass++; else { failN++; console.error('  FAIL  ' + name); } };
// One block of tests. A check that fails is usually followed by code that leaned on it (autos[0] of an empty list),
// and that throw used to end the run on the spot, with no count and every later block unrun: on 2026-10-06 a
// listener failure hid the event-check and booking-sweep tests. A throw is now one more failure, named, with the
// line it came from, and the blocks after it still run.
const section = async (name, fn) => {
  try { await fn(); } catch (e) {
    failN++; console.error(`  FAIL  ${name}: threw, so the rest of this block did not run\n        ${String((e && e.stack) || e).split('\n').slice(0, 2).map(l => l.trim()).join('\n        ')}`);
  }
};
let r;                                           // the last command's result; every block reuses it
const home = fs.mkdtempSync(path.join(os.tmpdir(), 'board-test-'));
let base = '';
// The tick reads which research runs already finished from <out>/research/done/ (scripts/board-research.mjs apply
// leaves a file per run there, state "writing" while it writes the board and "done" when it has finished). board()
// gets a temp out dir, never this checkout's own out/, so no run of these tests depends on what the machine's real
// research runs have left behind.
const tickOut = path.join(home, 'tick-out');
const ranIn = (dir, routine, meeting, on, state = 'done') => { const d = path.join(dir, 'research', 'done'); fs.mkdirSync(d, { recursive: true });
  fs.writeFileSync(path.join(d, `${routine}-${meeting}-on-${on}.json`), JSON.stringify({ label: routine, meeting, date: on, state })); };
const ran = (routine, meeting, on, state) => ranIn(tickOut, routine, meeting, on, state);      // that run's mark, as apply leaves it
const noRuns = () => fs.rmSync(path.join(tickOut, 'research'), { recursive: true, force: true });
const board = (args, env = {}) => new Promise(r => execFile(process.execPath, [path.join(REPO, 'scripts/board.mjs'), ...args],
  { env: { ...childEnv(), PATH: process.env.PATH, HOME: home, BOARD_SUPABASE_URL: base, BOARD_SERVICE_KEY: 'test', BOARD_OUT_DIR: tickOut, ...env } }, (err, stdout, stderr) => r({ code: err ? err.code : 0, stdout, stderr })));
// TMPDIR: without it git asks the system for the user's temp dir, which a contained run cannot, and puts a warning
// in front of its own error ("confstr() failed ... DARWIN_USER_TEMP_DIR"), so tick.py's alert names the warning
const run = (bin, args) => new Promise(r => execFile(bin, args, { env: { ...childEnv(), PATH: process.env.PATH, HOME: home, TMPDIR: os.tmpdir() } }, (err, stdout, stderr) => r({ code: err ? err.code : 0, stdout, stderr })));
const stage = path.join(home, 'stage'), tickLog = path.join(stage, 'logs', 'tick.log');   // tick.py's staged copy: two blocks run it
const PRIV = ['contact', 'phone', 'email'];
const leaked = () => [...T('events').values()].filter(d => PRIV.some(k => k in d));
const isSE = l => /set\s*up|tear\s*down|\bse\b/i.test(String(l || ''));
const staffedOf = e => (e.booths || []).reduce((n, b) => n + (b.shifts || []).reduce((m, s) =>
  m + (s.slots || []).filter((sl, i) => sl.rep && sl.rep !== '__X__' && !isSE(b.days[i])).length, 0), 0);

base = await listenLocal(server, 'board');
try {
  await section('board.mjs: add, set, get, list, rollforward, delete', async () => {
    // ---- add: contacts go to event_contacts, not events
    r = await board(['add', '--name', 'Test Fair', '--start', '2026-03-06', '--end', '2026-03-07', '--json', 'phone=(928) 555-0100', 'contact=Jane Doe', 'promoter=Fair Co']);
    ok(r.code === 0, 'add exits 0: ' + r.stderr); const id = JSON.parse(r.stdout).id;
    ok(leaked().length === 0, 'add: no contact field in events');
    ok(T('event_contacts').get(id)?.phone === '(928) 555-0100', 'add: phone stored in event_contacts');
    ok(T('events').get(id)?.promoter === 'Fair Co', 'add: promoter (public) stays in events');

    // ---- set: mixed patch is split
    r = await board(['set', id, 'email=jane@example.com', 'cityState=Prescott, AZ']);
    ok(r.code === 0, 'set exits 0: ' + r.stderr);
    ok(leaked().length === 0, 'set: no contact field in events');
    ok(T('event_contacts').get(id)?.email === 'jane@example.com' && T('event_contacts').get(id)?.phone === '(928) 555-0100', 'set: email merged, phone kept');
    ok(T('events').get(id)?.cityState === 'Prescott, AZ', 'set: public field written');
    r = await board(['set', '2026-nope', 'phone=(928) 555-0101']);
    ok(r.code !== 0 && !T('event_contacts').has('2026-nope'), 'set: contact patch on a missing event is refused');

    // ---- get / list --full merge contacts back for routines; brief list does not
    r = await board(['get', id, '--json']); ok(JSON.parse(r.stdout).phone === '(928) 555-0100', 'get: contacts merged');
    r = await board(['list', '--json', '--full']); ok(JSON.parse(r.stdout)[0].contact === 'Jane Doe', 'list --full: contacts merged');
    r = await board(['list', '--json']); ok(!('phone' in JSON.parse(r.stdout)[0]), 'list (brief): no contacts');

    // ---- startDate recompute still works and clears datesEstimated
    r = await board(['set', id, 'startDate=2026-03-13']); const ev = T('events').get(id);
    ok(ev.weekend === '2026-03-13' && ev.endDate === '2026-03-14' && ev.datesEstimated === false, 'set startDate: weekend/end recomputed');

    // ---- rollforward: contacts follow the show, held-back rules hold, idempotent
    T('events').set('2026-skip', { year: 2026, name: 'Skip Show', startDate: '2026-04-03', booths: [], skipNext: true });
    T('events').set('2026-staffed', { year: 2026, name: 'Staffed Show', startDate: '2026-05-01', days: ['Friday'], booths: [{ label: '', days: ['Friday', 'Saturday SE'], shifts: [{ label: 'Shift 1', slots: [{ rep: 'Alan', ft: [] }, { rep: 'Matt A.', ft: [] }] }] }] });
    // booth spots: a Maricopa show's booth names roll as last year's spot; an unfixed one keeps the year it was for
    const bo = (label, extra = {}) => ({ label, days: ['Friday'], ...extra, shifts: [{ label: 'Shift 1', slots: [{ rep: 'Eli', ft: [] }] }] });
    T('events').set('2026-mchgs', { year: 2026, name: 'Maricopa County Home & Garden Show', startDate: '2026-10-02', days: ['Friday'],
      booths: [bo('Booth #1 (606-608)'), bo('Booth #2 (Ag Building) (820/822)', { rolledLabel: 'Booth #2 (Ag Building) (820/822)', rolledLabelYear: 2025 }), bo('')] });
    T('events').set('2026-mcfair', { year: 2026, name: 'Maricopa County Fair - WK 1', startDate: '2026-04-03', days: ['Friday'], booths: [bo('Booth #1 (Ag Building)')] });
    r = await board(['rollforward', '2027']); ok(r.code === 0, 'rollforward exits 0: ' + r.stderr);
    const mb = (T('events').get('2027-mchgs') || {}).booths || [];
    ok(mb[0]?.label === 'Booth #1 (606-608)' && mb[0]?.rolledLabel === 'Booth #1 (606-608)' && mb[0]?.rolledLabelYear === 2026, 'rollforward: a Maricopa booth name comes along, tagged as 2026\'s spot: ' + JSON.stringify(mb[0]));
    ok(mb[1]?.rolledLabelYear === 2025, 'rollforward: a name nobody fixed in 2026 is still 2025\'s spot');
    ok(mb[2] && !('rolledLabel' in mb[2]), 'rollforward: a booth with no name gets no tag');
    ok(T('events').get('2027-mcfair')?.booths[0].label === 'Booth #1 (Ag Building)' && !('rolledLabel' in T('events').get('2027-mcfair').booths[0])
      && !('rolledLabel' in T('events').get('2027-staffed').booths[0]), 'rollforward: the Maricopa County Fair and other shows keep their names, untagged');
    const rolled = '2027-' + id.replace(/^\d{4}-/, '');
    ok(T('events').has(rolled) && T('events').get(rolled).status === 'Prospective' && T('events').get(rolled).datesEstimated === true, 'rollforward: event rolled as Prospective, dates estimated');
    ok(T('event_contacts').get(rolled)?.phone === '(928) 555-0100', 'rollforward: contacts copied to the new id');
    ok(leaked().length === 0, 'rollforward: no contact field in events');
    ok(!T('events').has('2027-skip'), 'rollforward: skipNext held back');
    ok(T('events').get('2027-staffed').booths[0].shifts[0].slots.every(s => s.rep === ''), 'rollforward: shifts cleared');
    const n = T('events').size; await board(['rollforward', '2027']); ok(T('events').size === n, 'rollforward: idempotent');

    // ---- rollforward --through: the final check copies next year's shows forward only for the months it is about to research
    T('events').set('2027-thru-mar', { year: 2027, name: 'Through March Show', startDate: '2027-03-12', days: ['Friday'], booths: [] });
    T('events').set('2027-thru-jun', { year: 2027, name: 'Through June Show', startDate: '2027-06-04', days: ['Friday'], booths: [] });
    T('events').set('2027-thru-skip', { year: 2027, name: 'Through Skip Show', startDate: '2027-03-19', booths: [], skipNext: true });
    const before = T('events').size;
    r = await board(['rollforward', '2028', '--through', '2028-04', '--dry-run', '--json']);
    let th = r.code === 0 ? JSON.parse(r.stdout) : {};
    ok(r.code === 0 && T('events').size === before && th.rolled?.some(x => x.from === '2027-thru-mar' && x.to === '2028-thru-mar' && x.name === 'Through March Show'),
      'rollforward --through --dry-run --json: one JSON document on stdout, nothing written: ' + r.stdout + r.stderr);
    r = await board(['rollforward', '2028', '--through', '2028-04', '--json']);
    th = r.code === 0 ? JSON.parse(r.stdout) : {};
    ok(r.code === 0 && Array.isArray(th.rolled) && Array.isArray(th.held) && Array.isArray(th.skipped), 'rollforward --through --json: {rolled, held, skipped} on stdout: ' + r.stdout + r.stderr);
    const mar = T('events').get('2028-thru-mar');
    ok(mar?.startDate === '2028-03-10' && mar.datesEstimated === true && mar.rolledFrom === '2027', 'rollforward --through 2028-04: the March show rolls to 2028-03-10, dates estimated, from 2027: ' + JSON.stringify(mar));
    ok(!T('events').has('2028-thru-jun') && th.skipped?.some(x => x.from === '2027-thru-jun'), 'rollforward --through 2028-04: the June show (2028-06-02) is past the bound, skipped');
    ok((th.rolled || []).every(x => T('events').get(x.to)?.startDate <= '2028-04-30'), 'rollforward --through 2028-04: nothing rolled starts after April 30: ' + JSON.stringify(th.rolled));
    ok(th.held?.some(x => x.from === '2027-thru-skip') && !T('events').has('2028-thru-skip'), 'rollforward --through: a skip-next show is held');
    const rolledThru = (th.rolled || []).map(x => x.to);
    r = await board(['rollforward', '2028', '--through', '2028-04', '--json']);
    th = r.code === 0 ? JSON.parse(r.stdout) : {};
    ok(r.code === 0 && th.rolled?.length === 0 && th.skipped?.some(x => x.from === '2027-thru-mar'), 'rollforward --through: a second run rolls nothing (the 2028 row is there): ' + r.stdout + r.stderr);
    r = await board(['rollforward', '2028', '--through', '2028-13', '--json']);
    ok(r.code !== 0 && /--through/.test(r.stderr), 'rollforward --through: a month that is not YYYY-MM is refused: ' + r.stderr);
    for (const id of [...rolledThru, '2027-thru-mar', '2027-thru-jun', '2027-thru-skip']) { T('events').delete(id); T('event_contacts').delete(id); }
    T('seasons').delete('2028');

    // ---- staffed: SE days never count
    T('events').set('2026-se-only', { year: 2026, name: 'SE Only', startDate: '2026-06-05', booths: [{ days: ['Friday SE'], shifts: [{ label: 'S', slots: [{ rep: 'Alan', ft: [] }] }] }] });
    r = await board(['list', '--year', '2026', '--staffed', '--json']); const staffed = JSON.parse(r.stdout).map(e => e.id);
    ok(staffed.includes('2026-staffed') && !staffed.includes('2026-se-only'), 'staffed: an SE-day-only name is not a shift');
    ok(JSON.parse(r.stdout).find(e => e.id === '2026-staffed').filled === 1, 'staffed: the SE slot on a mixed booth is not counted');

    // ---- delete removes the contact row too
    await board(['delete', id]); ok(!T('events').has(id) && !T('event_contacts').has(id), 'delete: event and its contacts removed');
  });

  await section('board.mjs: tick and seed', async () => {
    // ---- tick
    // The two show research runs (2026-12-08): the first pass is due from 35 through 21 days before a meeting, the final
    // check from 10 through 1 days before, each until a "done" mark for that meeting is in out/research/done/. The tick
    // only shows them: Show Research Manager's research drop starts them. The meeting is Jan 13 2027: day 35 is Dec 9,
    // day 21 Dec 23, day 10 Jan 3, day 1 Jan 12. ran() is the mark scripts/board-research.mjs apply leaves (the
    // end-to-end check is in the run-mark block).
    T('settings').set('division', { meetings: ['2027-01-13'] });
    const due = async d => JSON.parse((await board(['tick', '--json', '--date', d])).stdout).due.map(x => x.routine);
    const dueFullEarly = async d => JSON.parse((await board(['tick', '--json', '--date', d])).stdout).due;
    const research = async d => (await due(d)).filter(x => ['first-pass', 'final-check', 'date-research', 'preflight'].includes(x)).join();
    const each = async (days, want) => { for (const d of days) if ((await research(d)) !== want) return `${d}: ${await research(d)}`; return true; };
    const span = (from, to) => { const o = []; for (let d = new Date(from + 'T12:00:00Z'); d.toISOString().slice(0, 10) <= to; d.setUTCDate(d.getUTCDate() + 1)) o.push(d.toISOString().slice(0, 10)); return o; };
    noRuns();
    ok((await research('2026-12-08')) === '', 'tick: no first pass 36 days before a meeting');
    ok((await research('2026-12-09')) === 'first-pass' && (await research('2026-12-23')) === 'first-pass', 'tick: the first pass is due 35 days before a meeting and still 21 days before');
    ok((await each(span('2026-12-09', '2026-12-23'), 'first-pass')) === true, 'tick: the first pass is due every day from 35 through 21 days before');
    ok((await research('2026-12-24')) === '' && (await each(span('2026-12-24', '2027-01-02'), '')) === true, 'tick: nothing from 20 through 11 days before');
    ok((await research('2027-01-03')) === 'final-check' && (await research('2027-01-12')) === 'final-check', 'tick: the final check is due 10 days before a meeting and still the day before');
    ok((await each(span('2027-01-03', '2027-01-12'), 'final-check')) === true, 'tick: the final check is due every day from 10 through 1 days before (date-research and preflight never are)');
    ok((await research('2027-01-13')) === '' && (await research('2027-01-14')) === '', 'tick: nothing on the meeting day or after it');
    const fp = (await dueFullEarly('2026-12-09'))[0], fc = (await dueFullEarly('2027-01-12'))[0];
    ok(fp.routine === 'first-pass' && fp.meeting === '2027-01-13' && fp.auto === true && fp.daysBefore === 35 && /drop/.test(fp.note)
      && fc.routine === 'final-check' && fc.meeting === '2027-01-13' && fc.auto === true && fc.daysBefore === 1 && /drop/.test(fc.note),
      'tick: each entry names the meeting, how many days before it is, and is auto (the research drop starts it): ' + JSON.stringify([fp, fc]));
    ran('first-pass', '2027-01-13', '2026-12-15', 'writing');
    ok((await research('2026-12-16')) === 'first-pass', 'tick: a first pass that started writing the board and never finished (state "writing") is still due');
    ran('first-pass', '2027-01-13', '2026-12-15');
    ok((await each(['2026-12-09', '2026-12-15', '2026-12-16', '2026-12-23'], '')) === true, 'tick: a first pass with a "done" mark for the meeting is not due again');
    ok((await research('2027-01-03')) === 'final-check', 'tick: the first pass being done does not stop the final check');
    ran('final-check', '2027-01-13', '2027-01-05');
    ok((await each(['2027-01-05', '2027-01-06', '2027-01-12'], '')) === true, 'tick: a final check with a "done" mark for the meeting is not due again');
    noRuns(); ran('first-pass', '2027-04-28', '2026-12-10'); ran('final-check', '2027-01-13', '2026-12-10'); ran('preflight', '2027-01-13', '2026-12-10'); ran('date-research', '2027-01-13', '2026-12-10');
    fs.writeFileSync(path.join(tickOut, 'research', 'done', 'first-pass-2027-01-13.json'), '{"state":"done"}'); fs.writeFileSync(path.join(tickOut, 'research', 'done', 'notes.txt'), 'x');
    fs.writeFileSync(path.join(tickOut, 'research', 'done', 'first-pass-2027-01-13-on-2026-12-10.json.tmp'), '{"state":"done"}');
    ok((await research('2026-12-11')) === 'first-pass', 'tick: another meeting\'s mark, the other run\'s mark, a retired run\'s mark, a half-written .tmp or a stray file is not this run\'s');
    noRuns(); ran('first-pass', '2027-01-13', '2026-12-15'); fs.writeFileSync(path.join(tickOut, 'research', 'done', 'first-pass-2027-01-13-on-2026-12-15.json'), 'not json');
    r = await board(['tick', '--json', '--date', '2026-12-16']);
    ok(r.code === 1 && /first-pass-2027-01-13-on-2026-12-15\.json/.test(r.stderr) && r.stdout === '', 'tick: a mark that cannot be read stops the tick and names the file (never a guess that could repeat a run or skip one): ' + r.stderr.slice(0, 160));
    noRuns(); fs.mkdirSync(path.join(tickOut, 'research'), { recursive: true }); fs.writeFileSync(path.join(tickOut, 'research', 'done'), 'not a folder');
    r = await board(['tick', '--json', '--date', '2026-12-16']);
    ok(r.code === 1 && /ENOTDIR|not a directory/.test(r.stderr) && r.stdout === '', 'tick: marks that cannot be read stop the tick with the reason: ' + r.stderr.slice(0, 120));
    // the rest of this block asks about ordinary days around a Jan 15 meeting: both runs finished on their first morning
    T('settings').set('division', { meetings: ['2027-01-15'] });
    noRuns(); ran('first-pass', '2027-01-15', '2026-12-15'); ran('final-check', '2027-01-15', '2027-01-05');
    ok((await due('2027-01-16')).length === 0, 'tick: nothing the day after a meeting (the sweep waits a day for the picks to reach the board)');
    const dueFull = async d => JSON.parse((await board(['tick', '--json', '--date', d])).stdout).due;
    let bs = (await dueFull('2027-01-17')).find(x => x.routine === 'booking-sweep');
    ok(bs && bs.auto === true && bs.day === 2 && bs.followUp === false && bs.meeting === '2027-01-15', 'tick: the booking sweep is due two days after a meeting, and runs itself (auto)');
    bs = (await dueFull('2027-01-23')).find(x => x.routine === 'booking-sweep');
    ok(bs && bs.followUp === true && bs.day === 8, 'tick: the booking sweep follows up through day 8');
    ok((await due('2027-01-24')).length === 0, 'tick: and not on day 9');
    ok((await due('2027-01-06')).length === 0, 'tick: Wednesday is no longer "due" (the event check runs unattended at 08:00)');
    ok((await due('2027-01-14')).length === 0, 'tick: nothing on an ordinary Thursday');
    ok((await due('2027-01-17')).join() === 'booking-sweep,freshmen-roster', 'tick: freshmen roster two days after a January meeting (the sweep\'s first day too)');
    T('settings').set('division', { meetings: ['2027-04-28'] });
    ok((await due('2027-08-15')).join() === 'freshmen-roster', 'tick: freshmen roster on Aug 15 when no August meeting is on the calendar');
    T('settings').set('division', { meetings: ['2027-08-03'] });
    ok((await due('2027-08-15')).length === 0 && (await due('2027-08-05')).join() === 'booking-sweep,freshmen-roster', 'tick: with an August meeting, the reminder follows the meeting, not the fixed day');
    ok((await due('2026-12-28')).length === 0, 'tick: no Dec 28 changeover reminder (the board has followed the Jan-May book since 2026-10-23)');
    T('settings').set('division', { meetings: ['2027-01-15'] });
    ok((await due('2027-01-12')).join() === 'handover-preview' && (await due('2027-01-11')).length === 0, 'tick: the day before the books hand over (config sheets handover.on), preview that sync');
    T('settings').set('division', { meetings: ['2027-01-15'] });

    noRuns();                                    // the seed checks below start with no research run on record
    // ---- seed: refuses a public seed that carries contacts; the real seed is clean
    const real = JSON.parse(fs.readFileSync(path.join(REPO, 'seed/events.json'), 'utf8'));
    ok(real.filter(e => PRIV.some(k => e[k] && String(e[k]).trim())).length === 0, 'seed/events.json carries no contact fields');
    for (const t of Object.keys(db)) db[t].clear();
    r = await board(['seed']); ok(r.code === 0 && T('events').size === real.length, 'seed: loads the public seed: ' + r.stderr.slice(-200));
    ok(leaked().filter(d => PRIV.some(k => d[k])).length === 0, 'seed: no contact values in events');
    if (fs.existsSync(path.join(REPO, 'seed/private/event_contacts.json'))) ok(T('event_contacts').size > 0, 'seed: private contacts loaded when the file exists');

    // ---- seed never empties a field the database has filled. seed/settings.json ships
    // meetings: [] because the dates live in seed/private/go-live.md and this repo is public;
    // a plain upsert wiped them, and tick.py would then never report a pre-meeting run due.
    T('settings').set('division', { ...T('settings').get('division'), meetings: ['2027-01-15'], name: 'Hand-edited Division' });
    r = await board(['seed', '--force']);
    ok(r.code === 0, 'seed --force exits 0: ' + r.stderr.slice(-200));
    ok(JSON.stringify(T('settings').get('division').meetings) === '["2027-01-15"]', 'seed: keeps meeting dates the seed file does not carry');
    ok(T('settings').get('division').name === 'Rising Sun Division', 'seed: a filled field in the seed still overwrites the database');
    ok(/kept \d+ field/.test(r.stderr), 'seed: says out loud which fields it kept');
    ok((await due('2027-01-08')).join() === 'final-check', 'seed: tick still reports the final check due afterwards');
  });

  await section('board.mjs: kiosks (the Kiosk Schedule tab)', async () => {
    const seed = JSON.parse(fs.readFileSync(path.join(REPO, 'seed/kiosks.json'), 'utf8'));
    // ---- the public seed: one shift per mall per day, inside the mall's own dates, nothing private
    ok(seed.every(k => k.id.startsWith(k.year + '-') && k.name && k.startDate <= k.endDate), 'kiosks seed: every mall has a YYYY- id, a name and its dates in order');
    ok(seed.every(k => Object.entries(k.shifts || {}).every(([d, s]) => d >= k.startDate && d <= k.endDate && typeof s.rep === 'string' && s.rep)), 'kiosks seed: every shift sits inside its mall\'s dates and names someone (or __X__ = closed)');
    ok(seed.every(k => !PRIV.some(p => p in k)), 'kiosks seed: no contact fields');
    ok(seed.filter(k => k.year === 2026).every(k => k.status === 'Prospective' && k.shifts['2026-12-25']?.rep === '__X__'), 'kiosks seed: 2026 malls start Prospective, Christmas closed');
    ok(!seed.some(k => /park-place/.test(k.id)) && seed.some(k => k.id === '2026-kierland'), 'kiosks seed: no Park Place in any season; Kierland in 2026, Prospective (Alan, 2026-10-14)');
    ok(seed.find(k => k.id === '2026-arrowhead').costNum === 7300 && seed.find(k => k.id === '2026-chandler-fashion-center').costNum === 7000, 'kiosks seed: 2026 Arrowhead $7,300, Chandler $7,000 (Alan, 2026-10-14)');
    ok(seed.every(k => k.cost === '' ? k.costNum == null : +k.cost.replace(/[$,]/g, '') === k.costNum), 'kiosks seed: every cost carries its number, and they agree');

    // ---- kiosks seed adds what is missing and never touches a mall the board already has
    T('kiosks').clear();
    r = await board(['kiosks', 'seed']); ok(r.code === 0 && T('kiosks').size === seed.length, 'kiosks seed: loads every mall into an empty table: ' + r.stderr);
    const ah = T('kiosks').get('2026-arrowhead');
    T('kiosks').set('2026-arrowhead', { ...ah, status: 'Booked', shifts: { ...ah.shifts, '2026-11-27': { rep: 'Cameron' } } });
    T('kiosks').delete('2026-kierland');
    r = await board(['kiosks', 'seed']);
    ok(r.code === 0 && /added 1\b/.test(r.stdout), 'kiosks seed: adds only the missing mall: ' + r.stdout);
    ok(T('kiosks').get('2026-arrowhead').status === 'Booked' && T('kiosks').get('2026-arrowhead').shifts['2026-11-27'].rep === 'Cameron', 'kiosks seed: an edited mall is left as the board has it');

    // ---- list: staffed and open days per mall
    r = await board(['kiosks', '--year', '2026', '--json', '--date', '2026-11-01']); const l = JSON.parse(r.stdout);
    ok(l.length === 5 && l.every(k => k.year === 2026), 'kiosks: --year lists that season only');
    const a = l.find(k => k.id === '2026-arrowhead');
    ok(a && a.staffed === 1 && a.open === 29 && a.reps.join() === 'Cameron', 'kiosks: a booked mall counts staffed and open days, and Christmas (closed) is neither');
    ok(a && a.cost === 7300 && a.perDays === 30 && a.perDay === 243.33, 'kiosks: cost per day before the season = the cost over the 30 days not closed: ' + JSON.stringify(a && [a.cost, a.perDay, a.perDays]));
    const KR = await import(path.join(REPO, 'scripts/lib/kiosk-rates.mjs'));
    const rated = KR.listRates(T('kiosks').get('2026-arrowhead'));
    ok(a.rates && a.rates.weekday === rated.rates.weekday / 100 && a.rates.weekend === rated.rates.weekend / 100 && a.rates.peak === rated.rates.peak / 100 && a.ratesWhy == null,
      'kiosks: the list reports the weighted list rates (weekday, weekend, peak), before freshman caps: ' + JSON.stringify(a && a.rates));
    const cielo = l.find(k => k.id === '2026-cielo-vista-mall');
    ok(cielo && cielo.rates == null && cielo.ratesWhy === 'cost not set', 'kiosks: a mall with no season cost says cost not set');
    ok(l.find(k => k.id === '2026-kierland')?.open === 0, 'kiosks: a Prospective mall has no open shifts');
    r = await board(['kiosks', '--year', '2025', '--json']); const c = JSON.parse(r.stdout).find(k => k.id === '2025-chandler-fashion-center');
    ok(c && c.staffed === 30 && c.reps.includes('J. Parker'), 'kiosks: 2025 Chandler, 30 staffed days, as the mall sheet had them');
    const sv = JSON.parse(r.stdout).find(k => k.id === '2025-sierra-vista');
    ok(sv && sv.perDay === 31.25 && sv.perDays === 16, 'kiosks: a season that is over spreads its cost over the days worked (Sierra Vista 2025: $500 / 16 = $31.25, as the sheet had it)');
  });

  await section('kiosk list rates: weekday, weekend, peak, before freshman caps', async () => {
    const R = await import(path.join(REPO, 'scripts/lib/kiosk-rates.mjs'));
    const html = fs.readFileSync(path.join(REPO, 'index.html'), 'utf8');
    const m = html.match(/\/\* kiosk-rates:start[\s\S]*?\*\/([\s\S]*?)\/\* kiosk-rates:end \*\//);
    ok(!!m, 'index.html: the kiosk-rates block is marked');
    const P = new Function(m[1] + '\nreturn { kListRates, kRateMoney };')();
    const xmas = { '2026-12-25': { rep: '__X__', note: 'Christmas' } };
    // Arrowhead's published check: $7,238, Nov 24–Dec 28, Christmas closed. Peak is the last 14 days plus Black Friday weekend.
    const ah = { costNum: 7238, startDate: '2026-11-24', endDate: '2026-12-28', shifts: xmas };
    const got = R.listRates(ah);
    ok(got.open === 34 && got.closed === 1 && got.points === 43, 'list rates: 34 open days, Christmas closed, 43 points: ' + JSON.stringify(got && { open: got.open, closed: got.closed, points: got.points }));
    ok(got.rates.weekday === 16833 && got.rates.weekend === 21041 && got.rates.peak === 25249, 'list rates: $168.33 weekday / $210.41 weekend / $252.49 peak');
    ok(got.rates.peak === 25249 && Math.round(got.rates.weekday * 1.5) !== got.rates.peak, 'list rates: each rate is rounded from the point price, not from the weekday rate');
    const openAll = R.listRates({ ...ah, shifts: {} });
    ok(openAll.open === 35 && openAll.rates.weekday === 16265 && openAll.rates.weekend === 20331 && openAll.rates.peak === 24398, 'list rates: leaving Christmas open changes the points and every rate');
    ok(R.weightOf('2026-11-26', { start: ah.startDate, end: ah.endDate }).kind === 'weekday', 'list rates: Thanksgiving Thursday is a weekday');
    ok(R.weightOf('2026-11-27', { start: ah.startDate, end: ah.endDate }).kind === 'peak' && R.weightOf('2026-11-29', { start: ah.startDate, end: ah.endDate }).kind === 'peak', 'list rates: Black Friday weekend is peak, before the last 14 days');
    ok(R.weightOf('2026-11-22', { start: ah.startDate, end: ah.endDate }).kind === 'weekend', 'list rates: a Sunday outside the peak window is a weekend');
    ok(R.weightOf('2026-12-19', { start: ah.startDate, end: ah.endDate }).kind === 'peak', 'list rates: a Saturday in the last 14 days is peak');
    const staffed = { ...ah, shifts: { ...xmas, '2026-11-24': { rep: 'A / B' }, '2026-11-30': { rep: 'A' } } };
    ok(JSON.stringify(R.listRates(staffed).rates) === JSON.stringify(got.rates) && R.listRates(staffed).points === got.points, 'list rates: a name or a split does not change the points; an empty day counts');
    ok(R.listRates({ startDate: '2026-11-24', endDate: '2026-12-28', cost: '', costNum: null }).problem === 'cost not set', 'list rates: no season cost is cost not set');
    ok(R.listRates({ cost: '$7,238', startDate: ah.startDate, endDate: ah.endDate, shifts: xmas }).rates.weekday === 16833, 'list rates: a plain dollar amount with no costNum is the season cost');
    ok(R.listRates({ cost: '$96.65/day', startDate: ah.startDate, endDate: ah.endDate, shifts: xmas }).problem === 'cost not set', 'list rates: a per-day note is not a season cost');
    ok(R.listRates({ costNum: 0, startDate: '2026-12-24', endDate: '2026-12-24', shifts: {} }).rates.weekday === 0, 'list rates: a season cost of $0 is a rate of $0.00, not a missing cost');
    ok(R.listRates({ costNum: 1000, shifts: xmas }).problem === 'dates not set', 'list rates: a cost with no run says dates not set');
    ok(R.listRates({ costNum: 1000, startDate: '2026-12-25', endDate: '2026-12-25', shifts: xmas }).problem === 'no open day', 'list rates: a run that is only a closed day has no rate');
    ok(R.rateMoney(16833) === '$168.33' && R.rateMoney(21041) === '$210.41' && R.rateMoney(25249) === '$252.49' && R.rateMoney(123456) === '$1,234.56', 'list rates: money is dollars and cents');
    ok(!/uplift|freshmanCap|10000/.test(m[1]), 'index.html: the rate math has no per-person ceiling and no leftover spread');
    const cases = [ah, openAll && { ...ah, shifts: {} }, staffed, { cost: '', costNum: null, startDate: ah.startDate, endDate: ah.endDate },
      { cost: '$7,238', startDate: ah.startDate, endDate: ah.endDate, shifts: xmas }, { cost: '$96.65/day', startDate: ah.startDate, endDate: ah.endDate },
      { costNum: 0, startDate: '2026-12-24', endDate: '2026-12-24', shifts: {} }, { costNum: 1000 }, { costNum: 500, startDate: '2026-12-25', endDate: '2026-12-25', shifts: xmas },
      { costNum: 7475, startDate: '2026-11-27', endDate: '2026-12-27', shifts: xmas }];
    for (const [i, c] of cases.entries()) {
      const a = R.listRates(c), b = P.kListRates(c);
      const slim = x => JSON.stringify(x.problem ? { problem: x.problem, cost: x.cost ?? null, points: x.points ?? null, rates: x.rates ?? null } : { points: x.points, open: x.open, closed: x.closed, rates: x.rates, counts: x.counts });
      ok(slim(a) === slim(b), `index.html kListRates agrees with the lib (case ${i})`);
    }
    ok(P.kRateMoney(16833) === '$168.33' && /List rates, before freshman caps/.test(html) && /cost not set/.test(html), 'the page labels the rates as list rates before freshman caps, and a mall with no cost says cost not set');
  });

  await section('deploy/tick.py', async () => {
    // ---- deploy/tick.py --dry: decides and prints, never sends. HOME is the temp dir, so it reads a fake board.env.
    // The launcher runs from a staged copy: tick.py takes its root from where it sits, so the stage has its own
    // PAUSED, logs/ and .git, and the real repo's kill switch or a dirty tree cannot reach these tests.
    fs.mkdirSync(path.join(home, '.rsd'), { recursive: true });
    fs.writeFileSync(path.join(home, '.rsd', 'board.env'), `BOARD_SUPABASE_URL=${base}\nBOARD_SERVICE_KEY=test\nBOARD_ALAN_IMESSAGE=+15555550100\n`);
    T('settings').set('division', { meetings: ['2027-01-15'] });
    for (const f of ['deploy/tick.py', 'scripts/board.mjs', 'scripts/lib/roster-sync.mjs', 'scripts/lib/kiosk-rates.mjs', 'scripts/lib/series.mjs', 'scripts/lib/pages.mjs', 'config/event-check.json', '.gitignore']) { fs.mkdirSync(path.dirname(path.join(stage, f)), { recursive: true }); fs.copyFileSync(path.join(REPO, f), path.join(stage, f)); }
    fs.writeFileSync(path.join(stage, 'ROSTER-PAUSED'), '');     // these blocks are about the due list; the roster step has its own block
    // Jan 14 is the "nothing due" day of these blocks. It is the day before the meeting, so it is an ordinary day only
    // once the final check has finished (2026-12-08): the stage's own out/ says it did, 10 days before.
    ranIn(path.join(stage, 'out'), 'final-check', '2027-01-15', '2027-01-05');
    const tickpy = (...a) => run('/usr/bin/python3', ['-B', path.join(stage, 'deploy/tick.py'), '--dry', ...a]);
    r = await tickpy('--date', '2027-01-17');
    ok(r.code === 0 && /WOULD POST TO SLACK/.test(r.stdout) && /WOULD iMESSAGE ALAN/.test(r.stdout) && /training sign-in sheet/.test(r.stdout), 'tick.py --dry: a due routine produces one Slack + one iMessage notice: ' + r.stderr);
    r = await tickpy('--date', '2026-12-11');
    ok(r.code === 0 && /due, runs itself: first pass \(meeting 2027-01-15, 35 days before; the research drop starts it\)/.test(r.stdout) && !/WOULD/.test(r.stdout) && !/VectorConnect|\bVC\b/.test(r.stdout),
      'tick.py --dry: the first pass is logged in words, no notice: ' + r.stdout);
    r = await tickpy('--date', '2027-01-14');
    ok(r.code === 0 && /nothing due/.test(r.stdout) && !/WOULD/.test(r.stdout), 'tick.py --dry: nothing due means no notices');
    T('settings').set('division', { meetings: ['2027-01-15', '2027-04-28'] });
    r = await tickpy('--date', '2027-04-20');
    T('settings').set('division', { meetings: ['2027-01-15'] });
    ok(r.code === 0 && /due, runs itself: final check \(meeting 2027-04-28, 8 days before; the research drop starts it\)/.test(r.stdout) && !/WOULD/.test(r.stdout) && !/first.pass|date-research|preflight/.test(r.stdout),
      'tick.py --dry: the final check is logged in words, no notice: ' + r.stdout);
    r = await tickpy('--date', '2027-01-20');
    ok(r.code === 0 && /due, runs itself: booking-sweep/.test(r.stdout) && !/WOULD/.test(r.stdout), 'tick.py --dry: a routine that runs itself (the booking sweep) is logged, never a "go run it" notice: ' + r.stdout);
    r = await tickpy('--date', '2027-01-17');
    ok(r.code === 0 && /WOULD iMESSAGE ALAN/.test(r.stdout) && /training sign-in sheet/.test(r.stdout) && !/booking sweep/.test(r.stdout.split('WOULD iMESSAGE ALAN')[1] || ''), 'tick.py --dry: on the sweep\'s first day the notice is only the freshmen sheet: ' + r.stdout);

    // ---- a real (not --dry) run, with slack() and imessage_alan() swapped for printers before main() starts, so the
    // pull and the log are exercised and nothing is sent. The guard on subprocess.run is the backstop: whatever tick.py
    // grows into, a process rooted in node never reaches Messages.app or the Keychain (messages-tcc.md).
    const REAL = `import subprocess, sys
sys.path.insert(0, ${JSON.stringify(path.join(stage, 'deploy'))})
real_run = subprocess.run
def guarded(cmd, *a, **k):
      assert cmd[0] not in ('/usr/bin/osascript', '/usr/bin/security'), 'a test reached for Messages or the Keychain'
      return real_run(cmd, *a, **k)
subprocess.run = guarded
import tick
assert callable(tick.slack) and callable(tick.imessage_alan)
tick.slack = lambda text: print('SLACK: ' + text) or True
tick.imessage_alan = lambda text, env: print('IMESSAGE: ' + text) or (True, 'fake')
sys.exit(tick.main())
`;
    const tickreal = async (...a) => { fs.rmSync(tickLog, { force: true }); const o = await run('/usr/bin/python3', ['-B', '-c', REAL, ...a]); return { ...o, log: fs.existsSync(tickLog) ? fs.readFileSync(tickLog, 'utf8') : '' }; };
    const git = (...a) => run('/usr/bin/git', ['-C', stage, '-c', 'user.name=test', '-c', 'user.email=test@example.com', ...a]);
    const count = (s, re) => (s.match(re) || []).length;

    // the kill switch, on a day a routine IS due: one log line, exit 0, nothing decided, nothing sent
    fs.writeFileSync(path.join(stage, 'PAUSED'), '');
    r = await tickreal('--date', '2026-12-11');
    ok(r.code === 0 && /PAUSED file present: doing nothing/.test(r.log) && count(r.log, /\n/g) === 1 && r.stdout === '', 'tick.py: PAUSED present logs one line, exits 0, sends no notices: ' + r.stderr + r.stdout);
    r = await tickpy('--date', '2026-12-11');
    ok(r.code === 0 && /PAUSED file present: doing nothing/.test(r.stdout) && !/WOULD/.test(r.stdout), 'tick.py --dry: PAUSED present means no notices either');
    fs.rmSync(path.join(stage, 'PAUSED'));

    // the pull: a skipped or failed one means stale code on the mini, so it alerts; the two harmless skips do not
    r = await tickreal('--date', '2027-01-14');
    ok(r.code === 0 && /not a git checkout/.test(r.log) && /nothing due/.test(r.log) && r.stdout === '', 'tick.py: not a git checkout is no alert: ' + r.stderr + r.stdout);
    await git('init', '-q');
    r = await tickreal('--date', '2027-01-14');
    ok(r.code === 0 && /no remote yet/.test(r.log) && r.stdout === '', 'tick.py: no remote yet is no alert: ' + r.stderr + r.stdout);
    await git('init', '-q', '--bare', path.join(home, 'origin.git')); await git('remote', 'add', 'origin', path.join(home, 'origin.git'));
    await git('add', '-A'); await git('commit', '-q', '-m', 'stage'); r = await git('push', '-q', '-u', 'origin', 'HEAD');
    ok(r.code === 0, 'stage: a clean checkout with a remote to pull from: ' + r.stderr);
    r = await tickreal('--date', '2027-01-14');
    ok(r.code === 0 && /— pulled: /.test(r.log) && r.stdout === '', 'tick.py: a clean pull is no alert (and logs/ does not dirty the tree): ' + r.log + r.stdout);

    fs.writeFileSync(path.join(stage, 'stray.txt'), 'left behind by some other tool');
    r = await tickreal('--date', '2027-01-14');
    ok(r.code === 0 && count(r.stdout, /^SLACK: /gm) === 1 && /AUTOMATION FAILURE/.test(r.stdout) && /tree is dirty, pull skipped: \?\? stray\.txt/.test(r.stdout) && r.stdout.includes(stage), 'tick.py: a dirty tree posts one Slack alert naming the repo and the path: ' + r.stdout + r.stderr);
    ok(/tree is dirty/.test(r.log) && /nothing due/.test(r.log), 'tick.py: a dirty tree is not fatal, the tick still decides');
    r = await tickreal('--date', '2027-01-17');
    ok(r.code === 0 && count(r.stdout, /^SLACK: /gm) === 2 && count(r.stdout, /^IMESSAGE: /gm) === 1 && /training sign-in sheet/.test(r.stdout), 'tick.py: a dirty tree on a due day sends the alert and still the due notice: ' + r.stdout + r.stderr);
    r = await tickpy('--date', '2027-01-14');
    ok(r.code === 0 && /nothing due/.test(r.stdout) && !/WOULD/.test(r.stdout), 'tick.py --dry: a dirty tree sends nothing, --dry pulls nothing');
    fs.rmSync(path.join(stage, 'stray.txt'));

    await git('remote', 'set-url', 'origin', path.join(home, 'gone.git'));
    r = await tickreal('--date', '2027-01-14');
    ok(r.code === 0 && count(r.stdout, /^SLACK: /gm) === 1 && /could not update its code: PULL FAILED: .*gone\.git/.test(r.stdout) && r.stdout.includes(stage), 'tick.py: a failed pull posts one Slack alert with git\'s reason: ' + r.stdout + r.stderr);
    ok(/PULL FAILED/.test(r.log) && /nothing due/.test(r.log), 'tick.py: a failed pull is not fatal, the tick still decides');

    // the net under main(): an exception nobody planned for is a loud failure, not a traceback only launchd.log sees
    await git('remote', 'set-url', 'origin', path.join(home, 'origin.git'));   // a clean pull again, so one failure is one alert
    fs.chmodSync(path.join(home, '.rsd', 'board.env'), 0o000);
    r = await tickreal('--date', '2027-01-14');
    ok(r.code === 1 && count(r.stdout, /^SLACK: /gm) === 1 && /AUTOMATION FAILURE.*unexpected PermissionError in read_env\(\), tick\.py line \d+/.test(r.stdout) && /launchd\.log/.test(r.stdout), 'tick.py: an unexpected exception posts one Slack alert naming the function and line, exit 1: ' + r.stdout);
    ok(/FAILED: unexpected PermissionError/.test(r.log) && /Traceback/.test(r.stderr), 'tick.py: an unexpected exception is logged, and the full trace goes to stderr');
    r = await tickpy('--date', '2027-01-14');
    ok(r.code === 1 && count(r.stdout, /WOULD POST TO SLACK/g) === 1 && /unexpected PermissionError/.test(r.stdout), 'tick.py --dry: an unexpected exception is reported, still nothing sent');
    fs.chmodSync(path.join(home, '.rsd', 'board.env'), 0o600);
    fs.rmSync(tickLog, { force: true }); fs.chmodSync(path.dirname(tickLog), 0o500);
    r = await tickreal('--date', '2027-01-14');
    ok(r.code === 1 && count(r.stdout, /^SLACK: /gm) === 1 && /unexpected PermissionError in log\(\)/.test(r.stdout) && r.log === '', 'tick.py: when the log is what broke, the Slack alert still goes out: ' + r.stdout);
    fs.chmodSync(path.dirname(tickLog), 0o700);

    // ---- channels, not texts to Alan (2026-10-07): with slackroom on the machine the due notice is one message in
    // #rsd-board that names him, and no iMessage; alerts go to #rsd-alerts. A pretend slackroom in the temp HOME
    // records what it was handed. Only imessage_alan() is swapped here: slack() itself is under test.
    const roomDir = path.join(home, 'ai-system', 'lib', 'slackroom'), roomPosts = path.join(roomDir, 'posts.jsonl');
    fs.mkdirSync(roomDir, { recursive: true });
    fs.writeFileSync(path.join(roomDir, 'slackroom.py'), `import json, os
HERE = os.path.dirname(os.path.abspath(__file__))
def _cfg():
    try:
        return json.load(open(os.path.join(HERE, "box.json")))
    except Exception:
        return {}
def live(route):
    return route in _cfg().get("live", [])
def resolve(route):
    return {"live": live(route), "why": "not set up (test)"}
def post(route, text, mention=None, fallback=True, **k):
    ok = route not in _cfg().get("fail", [])
    with open(os.path.join(HERE, "posts.jsonl"), "a") as f:
        f.write(json.dumps({"route": route, "text": text, "mention": mention, "fallback": fallback}) + "\\n")
    return {"ok": ok, "via": "route" if ok else None, "error": None if ok else "channel_not_found"}
`);
    const roomSays = cfg => { fs.writeFileSync(path.join(roomDir, 'box.json'), JSON.stringify(cfg)); fs.rmSync(roomPosts, { force: true }); };
    const roomGot = () => (fs.existsSync(roomPosts) ? fs.readFileSync(roomPosts, 'utf8').trim().split('\n').filter(Boolean).map(l => JSON.parse(l)) : []);
    const ROOMED = REAL.replace("tick.slack = lambda text: print('SLACK: ' + text) or True\n", '');
    const tickroom = async (...a) => { fs.rmSync(tickLog, { force: true }); const o = await run('/usr/bin/python3', ['-B', '-c', ROOMED, ...a]); return { ...o, log: fs.existsSync(tickLog) ? fs.readFileSync(tickLog, 'utf8') : '' }; };
    roomSays({ live: ['rsd.board'] });
    r = await tickroom('--date', '2027-01-17');
    let got = roomGot();
    ok(r.code === 0 && got.length === 1 && got[0].route === 'rsd.board' && got[0].mention === true && got[0].fallback === false && /Due today, waiting on you/.test(got[0].text) && /training sign-in sheet/.test(got[0].text),
      'tick.py: #rsd-board live, a due routine is one message there, naming Alan, strict: ' + JSON.stringify(got) + r.stderr);
    ok(!/IMESSAGE: /.test(r.stdout) && /due list posted in #rsd-board/.test(r.log), 'tick.py: #rsd-board live, no iMessage goes to Alan: ' + r.stdout);
    r = await tickpy('--date', '2027-01-17');
    ok(r.code === 0 && /WOULD POST IN #rsd-board/.test(r.stdout) && !/WOULD iMESSAGE ALAN/.test(r.stdout) && roomGot().length === 1, 'tick.py --dry: #rsd-board live, it says so and posts nothing');
    roomSays({ live: [] });
    r = await tickroom('--date', '2027-01-17');
    got = roomGot();
    ok(r.code === 0 && got.length === 1 && got[0].route === 'rsd.alerts' && got[0].fallback === true && /Due today/.test(got[0].text) && count(r.stdout, /^IMESSAGE: /gm) === 1,
      'tick.py: #rsd-board not live, the notice goes the old way (the alert route and an iMessage): ' + JSON.stringify(got) + r.stdout);
    roomSays({ live: ['rsd.board'], fail: ['rsd.board'] });
    r = await tickroom('--date', '2027-01-17');
    got = roomGot();
    ok(r.code === 0 && got.map(g => g.route).join() === 'rsd.board,rsd.alerts' && count(r.stdout, /^IMESSAGE: /gm) === 1 && /SLACK FAILED \(#rsd-board: channel_not_found\); notifying the old way/.test(r.log),
      'tick.py: #rsd-board live but Slack refuses it, the old notice goes instead, so a due routine is never left unseen: ' + JSON.stringify(got) + r.log);
    roomSays({ live: ['rsd.board'] });
    r = await tickroom('--date', '2027-01-14');
    ok(r.code === 0 && roomGot().length === 0 && /nothing due/.test(r.log), 'tick.py: nothing due posts nothing in any channel');
    fs.rmSync(path.join(home, 'ai-system'), { recursive: true, force: true });

    fs.writeFileSync(path.join(home, '.rsd', 'board.env'), 'BOARD_SUPABASE_URL=\n');
    r = await tickpy(); ok(r.code === 1 && /AUTOMATION FAILURE/.test(r.stdout), 'tick.py --dry: missing env is a loud failure, exit 1');
    fs.rmSync(path.join(home, '.rsd'), { recursive: true, force: true });
  });

  // ---- parse-sheet: the Sheet's shape, read the way the 2026-09-13 migration read it.
  // A synthetic grid, because the real schedule is 800 rows of promoter contacts and cannot live
  // in a public repo. The real check is `parse-sheet.mjs <xlsx> --verify` against seed/events.json.
  await section('parse-sheet', async () => {
    const G = [];
    const row = o => { const r = new Array(27).fill(null); for (const [i, v] of Object.entries(o)) r[+i] = v; G.push(r); };
    const SER = d => Math.round((Date.parse(d + 'T00:00:00Z') - Date.UTC(1899, 11, 30)) / 86400000);
    row({ 2: 'Status', 4: 'HEADER ROW IS SKIPPED' });                       // row 1
    row({ 1: 'Weekend 09-04' });                                            // row 2
    row({ 1: 'JV', 2: 'Booked', 3: '17k', 4: 'Corn Fest', 5: 'Saturday', 6: 'Sunday', 7: 'Monday SE',
          12: '166.66', 13: SER('2026-09-05'), 14: SER('2026-09-06'), 15: 'Phoenix, AZ', 16: 'The Park',
          18: 'Corn Co', 19: 'Rich', 20: '(602) 555-0100', 21: 'rich@example.com', 22: 'corn.example.com',
          25: 'Booked', 26: '00101800' });                                  // row 3
    row({ 4: 'Shift 1', 5: 'Cam (Ft. Reed & Jo)', 6: '(ft. Chris)', 7: 'Eli' });   // row 4
    row({ 4: 'Shift 2', 5: 'x', 6: 'Matt A' });                             // row 5
    row({ 2: 'Prospective', 4: 'Stale Dates Fair', 5: 'Saturday', 6: 'Sunday (SE)', 7: '45318',
          12: '100', 13: SER('2025-09-06'), 14: SER('2025-09-07') });       // row 6 — start a year out
    row({ 4: 'Shift 1', 5: 'JP' });                                         // row 7
    row({ 2: 'Booked', 4: 'Mesa Market Place Swapmeet A ROW', 5: 'Friday', 6: 'Saturday', 12: '2089' }); // row 8
    row({ 4: 'Shift 1', 5: 'Kendall' });                                    // row 9
    row({ 2: 'Booked', 4: 'Mesa Market Place Swapmeet B ROW', 5: 'Friday', 6: 'Saturday', 12: '2089' }); // row 10
    row({ 4: 'Shift 1', 6: 'Sarah' });                                      // row 11
    const gridFile = path.join(home, 'grid.json');
    fs.writeFileSync(gridFile, JSON.stringify(G));

    const ps = (...a) => new Promise(res => execFile(process.execPath, [path.join(REPO, 'scripts/parse-sheet.mjs'), '--grid', gridFile, '--tab', '2026', ...a],
      { env: { ...childEnv(), PATH: process.env.PATH, HOME: home } }, (err, stdout, stderr) => res({ code: err ? err.code : 0, stdout, stderr })));

    r = await ps('--json');
    ok(r.code === 0, 'parse-sheet: exits 0: ' + r.stderr);
    const ev = JSON.parse(r.stdout);
    ok(ev.length === 3, `parse-sheet: header row is not an event, Mesa A/B merge into one (got ${ev.length})`);

    const corn = ev[0];
    ok(corn.name === 'Corn Fest' && corn.weekend === '2026-09-04', 'parse-sheet: event row and weekend banner');
    ok(corn.days.join('|') === 'Saturday|Sunday|Monday SE', 'parse-sheet: day labels come off the event row');
    ok(corn.dates.join('|') === '2026-09-05|2026-09-06|2026-09-07', 'parse-sheet: dates step from the banner, SE day included');
    ok(corn.cost === '$167' && corn.costNum === 167, 'parse-sheet: cost rounds to whole dollars');
    ok(corn.level === 'JV' && corn.vcNumber === '00101800', 'parse-sheet: level and VC number');
    ok(corn.phone === '(602) 555-0100' && corn.email === 'rich@example.com', 'parse-sheet: contact block read straight when it is straight');
    const s1 = corn.booths[0].shifts[0].slots, s2 = corn.booths[0].shifts[1].slots;
    ok(s1[0].rep === 'Cam' && s1[0].ft.join(',') === 'Reed,Jo', 'parse-sheet: "(Ft. X & Y) Rep" keeps the rep and the trainees');
    ok(s1[1].rep === '' && s1[1].ft.join(',') === 'Chris', 'parse-sheet: helper-only cell is not a staffed shift');
    ok(s2[0].rep === '__X__', 'parse-sheet: an x is a closed slot, not a rep');
    ok(s1[2].rep === 'Eli', 'parse-sheet: the SE-day cell is still read into the slot');
    ok(staffedOf(corn) === 2, `parse-sheet: Cam and Matt A are the shifts — Eli's SE day is not one (got ${staffedOf(corn)})`);

    const stale = ev[1];
    ok(stale.dates[0] === '2026-09-05', 'parse-sheet: a Start Date a year out does not move the dates off the banner');
    ok(stale.dates[1] === null, 'parse-sheet: a day label with a parenthetical gets no date');
    ok(stale.days[2] === '1/27/2024' && stale.dates[2] === null, 'parse-sheet: a day cell holding a date stays a label, undated');

    const mesa = ev[2];
    ok(mesa.name === 'Mesa Market Place Swapmeet' && mesa.booths.length === 2, 'parse-sheet: Mesa A/B is one event with two booths');
    ok(mesa.booths[0].label === 'A Row' && mesa.booths[1].label === 'B Row', 'parse-sheet: the two Mesa rows keep their row labels');
    ok(mesa.costBasis === 'month' && String(mesa.mergedRows) === '8,10', 'parse-sheet: Mesa bills by the month, and says which rows it merged');

    // the drift guard: a structural field that moves on most events is the parser, not the Sheet
    const asSeed = evs => evs.map((e, i) => ({ ...e, id: `t-${i}` }));
    const seedOk = path.join(home, 'seed-ok.json');
    fs.writeFileSync(seedOk, JSON.stringify(asSeed(ev)));
    r = await ps('--verify', '--seed', seedOk);
    ok(r.code === 0 && /cityState   differs on    0/.test(r.stdout), 'parse-sheet --verify: a faithful parse differs on nothing: ' + r.stdout.slice(0, 200));

    const seedDrift = path.join(home, 'seed-drift.json');
    fs.writeFileSync(seedDrift, JSON.stringify(asSeed(ev).map(e => ({ ...e, cityState: 'MOVED' }))));
    r = await ps('--verify', '--seed', seedDrift);
    ok(r.code === 2 && /cityState/.test(r.stderr), 'parse-sheet --verify: exits 2 and names the field when a structural field drifts');

    // a rep the roster cannot place must be named, never passed through quietly
    const seedAlias = path.join(home, 'seed-alias.json');
    fs.writeFileSync(seedAlias, JSON.stringify(asSeed(ev)));
    r = await ps('--verify', '--seed', seedAlias);
    ok(!/reps the roster cannot place/.test(r.stdout), 'parse-sheet --verify: Cam, JP and Matt A all resolve to the roster');
  });

  await section('parse-sheet: booth names typed in column B (Maricopa Summer, the May-Sept book)', async () => {
    const { parseAll } = await import(path.join(REPO, 'scripts/parse-sheet.mjs'));
    const G = [], row = o => { const r = new Array(27).fill(null); for (const [i, v] of Object.entries(o)) r[+i] = v; G.push(r); };
    row({ 4: 'HEADER' });
    row({ 1: 'Weekend 07-17' });
    row({ 1: 'Invite Only', 2: 'Booked', 4: 'Maricopa County Summer Home & Landscape Show', 5: 'Friday', 6: 'Saturday', 7: 'Sunday', 12: '7100' });
    row({ 1: 'Booth #301-303', 4: 'Shift 1', 5: 'Alan', 6: 'Alan', 7: 'Adam C.' });
    row({ 4: 'Shift 2', 5: 'Jason', 6: 'Jason', 7: 'Jason' });
    row({});
    row({ 1: 'Booth #421-423', 4: 'Shift 1', 5: 'Matt', 6: 'Matt', 7: 'Matt' });
    row({ 4: 'Shift 2', 5: 'JP', 6: 'Luke', 7: 'Luke' });
    row({ 1: 'Elite', 4: 'Maricopa County Home & Flower Show', 5: 'Friday', 6: 'Saturday', 12: '7000' });
    row({ 4: 'Booth #1 (10x10 Corner) #1038' });
    row({ 1: 'Booth #1 (10x10 Corner) #1038', 4: 'Shift 1', 5: 'Foss', 6: 'Foss' });    // column B repeats the booth row above
    row({ 4: 'Shift 2', 5: 'Adam C', 6: 'Adam C' });
    row({ 4: 'Booth #2 (10x10 Corner) #520' });
    row({ 1: 'Booth #2 (10x10 Corner)', 4: 'Shift 1', 5: 'Luke', 6: 'Luke' });
    row({ 2: 'Booked', 4: 'Plain Fair', 5: 'Saturday', 12: '100' });
    row({ 4: 'Shift 1', 5: 'Eli' });
    const ev = parseAll(G, { seasonYear: 2027, seasonStartMonth: 5 }).events;
    const [sum, flower, plain] = ev, lab = e => e.booths.map(b => `${b.label}=${b.shifts.map(s => s.slots[0].rep).join('+')}`).join(' | ');
    ok(ev.length === 3 && lab(sum) === 'Booth #301-303=Alan+Jason | Booth #421-423=Matt+JP', 'column B "Booth ..." on a shift row starts a named booth: ' + lab(sum));
    ok(lab(flower) === 'Booth #1 (10x10 Corner) #1038=Foss+Adam C | Booth #2 (10x10 Corner) #520=Luke', 'under a booth row, column B only repeats it (no extra booth, the fuller name kept): ' + lab(flower));
    ok(lab(plain) === '=Eli', 'a show with no booth names still has its one unnamed booth');
  });

  await section('parse-sheet: a booth written as its own row with no days works the show\'s (January Maricopa, Sept-Feb book)', async () => {
    const { parseAll } = await import(path.join(REPO, 'scripts/parse-sheet.mjs'));
    const G = [], row = o => { const r = new Array(27).fill(null); for (const [i, v] of Object.entries(o)) r[+i] = v; G.push(r); };
    row({ 4: 'HEADER' });
    row({ 1: 'Weekend 1/15' });
    row({ 0: 'MF', 2: 'Booked', 4: 'Maricopa County Home & Garden Show (South Entrance Tent)', 5: 'Friday', 6: 'Saturday', 7: 'Sunday', 12: '10000', 13: 46402 });
    row({ 4: 'Shift 1', 5: 'Foss', 6: 'Foss', 7: 'Foss' });
    row({ 4: 'Shift 2', 5: 'Jason', 6: 'Jason', 7: 'Jason' });
    row({ 2: 'Booked', 4: 'Maricopa Booth #2 (Ag Building) (820/822)' });     // no day labels of its own
    row({ 4: 'Shift 1', 5: 'Jeremy', 6: 'Jeremy', 7: 'Jeremy' });
    row({ 4: 'Shift 2', 5: 'Alec', 6: 'Alec', 7: 'Alec', 8: 'Eli' });          // Eli sits past Sunday
    row({ 2: 'Booked', 4: 'Maricopa Booth #3 (Exhibit Building)' });
    row({ 4: 'Shift 1', 5: 'Alan', 6: 'Alan', 7: 'Alan' });
    row({ 1: 'Weekend 1/22' });
    row({ 2: 'Booked', 4: 'Bare Fair' });                                     // a show with no day labels at all
    row({ 4: 'Shift 1', 5: 'Luke' });
    const { events, warnings } = parseAll(G, { seasonYear: 2026, dateLabels: 'weekday' });
    const [mc, bare] = events, shape = b => `${b.days.join('/')}:${b.dates.length}:${b.shifts.map(s => s.slots.map(x => x.rep || '·').join(',')).join(' ')}`;
    ok(events.length === 2 && mc.booths.length === 3 && mc.booths.map(b => b.label).join(' | ') === 'Booth #1 South Entrance Tent | Booth #2 (Ag Building) (820/822) | Booth #3 (Exhibit Building)',
      'the booth rows fold into the show as its booths: ' + mc.booths.map(b => b.label).join(' | '));
    ok(shape(mc.booths[1]) === 'Friday/Saturday/Sunday:3:Jeremy,Jeremy,Jeremy Alec,Alec,Alec' && shape(mc.booths[2]) === 'Friday/Saturday/Sunday:3:Alan,Alan,Alan',
      'a booth row with no days takes the show\'s days and dates, names under them, three slots (not seven with no days): ' + shape(mc.booths[1]) + ' / ' + shape(mc.booths[2]));
    ok(warnings.some(w => /"Eli" sits in a column Maricopa County Home & Garden Show has no day for/.test(w)), 'a name past the show\'s last day is a warning, not dropped quietly: ' + warnings.join(' | '));
    ok(warnings.some(w => /Bare Fair has names but no day labels; the board cannot place them/.test(w)) && !bare.booths[0].days.length, 'a show whose names have no days at all is a warning');
  });

  await section('lib/booth-spots.mjs, and the page\'s copy of it', async () => {
    const S = await import(path.join(REPO, 'scripts/lib/booth-spots.mjs'));
    const cfg = JSON.parse(fs.readFileSync(path.join(REPO, 'config/event-check.json'), 'utf8')).boothSpots;
    const names = ['Maricopa County Home & Garden Show', 'Maricopa County Summer Home & Landscape Show', 'Maricopa County Fair - WK 1', 'maricopa county fair', 'Maricopan Days', 'Phoenix Home Show', ''];
    ok(names.map(n => S.spotShow(n, cfg)).join() === 'true,true,false,false,false,false,false', 'spotShow: the Maricopa home shows, not the Maricopa County Fair, whole words only');
    const b = { label: 'Booth #2 (Ag Building) (820/822)' };
    ok(JSON.stringify(S.rollSpot(b, 2026)) === JSON.stringify({ rolledLabel: b.label, rolledLabelYear: 2026 }) && JSON.stringify(S.rollSpot({ label: ' ' }, 2026)) === '{}', 'rollSpot: tags a named booth with the year it is rolled from, never an unnamed one');
    ok(S.rollSpot({ ...b, rolledLabel: b.label, rolledLabelYear: 2025 }, 2026).rolledLabelYear === 2025 && S.rollSpot({ ...b, rolledLabel: 'Booth #2 (old)', rolledLabelYear: 2025 }, 2026).rolledLabelYear === 2026, 'rollSpot: an unfixed name keeps its year; a fixed one is this year\'s');
    ok(S.lastYearsSpot({ label: 'X ', rolledLabel: 'X' }) && !S.lastYearsSpot({ label: 'Y', rolledLabel: 'X' }) && !S.lastYearsSpot({ label: 'X' }) && !S.lastYearsSpot(null), 'lastYearsSpot: only while the name still says what was rolled');
    const kept = S.keepSpotTags([{ label: 'X' }, { label: 'Z' }, { label: 'Y', rolledLabel: 'Y', rolledLabelYear: 2024 }], [{ label: 'X', rolledLabel: 'X', rolledLabelYear: 2026 }, { label: 'Q', rolledLabel: 'Z', rolledLabelYear: 2026 }]);
    ok(kept[0].rolledLabelYear === 2026 && !('rolledLabel' in kept[1]) && kept[2].rolledLabelYear === 2024, 'keepSpotTags: a rebuilt booth still named as rolled keeps its tag; a fixed one does not get it back');
    // the page keeps its own copy (it cannot read config): run that block by itself and hold it to the same answers
    const html = fs.readFileSync(path.join(REPO, 'index.html'), 'utf8');
    const m = html.match(/\/\* booth-spots:start[\s\S]*?\*\/([\s\S]*?)\/\* booth-spots:end \*\//);
    ok(!!m, 'index.html: the booth-spots block is marked');
    const P = new Function(m[1] + '\nreturn { spotShow, lastYearsSpot, rollSpot, spotTag, unspot };')();
    ok(names.every(n => P.spotShow(n) === S.spotShow(n, cfg)), 'index.html spotShow agrees with config boothSpots on every name');
    ok(JSON.stringify(P.rollSpot({ ...b, rolledLabel: b.label, rolledLabelYear: 2025 }, 2026)) === JSON.stringify(S.rollSpot({ ...b, rolledLabel: b.label, rolledLabelYear: 2025 }, 2026)), 'index.html rollSpot agrees with the lib');
    ok(/2026's spot/.test(P.spotTag({ label: 'X', rolledLabel: 'X', rolledLabelYear: 2026 })) && P.spotTag({ label: 'Y', rolledLabel: 'X', rolledLabelYear: 2026 }) === ''
      && /Last year's spot/.test(P.spotTag({ label: 'X', rolledLabel: 'X', rolledLabelYear: '<b>' })), 'index.html: the tag shows while unfixed, says the year, and never prints a stored value that is not a year');
    const u = { label: 'X', rolledLabel: 'X', rolledLabelYear: 2026 }; P.unspot(u);
    ok(JSON.stringify(u) === '{"label":"X"}', 'index.html unspot: "same spot this year" drops the tag, keeps the name');
    ok(/const spot=spotShow\(e\.name\)\?b=>rollSpot\(b,yearOf\(e\)\)/.test(html), 'index.html: Roll forward tags the Maricopa shows\' booth names');
    ok(/source:'board',madeBy:/.test(html), 'index.html: every database row is editable as a board show, whatever made it (the 166 Sheet-sync shows were read-only)');
  });

  await section('index.html: Mesa Market Place is the Freshmen show (Alan, 2026-11-12)', async () => {
    const html = fs.readFileSync(path.join(REPO, 'index.html'), 'utf8');
    const m = html.match(/const MESA_RE=\/(.+?)\/i;/);
    ok(!!m, 'index.html: MESA_RE is there');
    const cfgPat = JSON.parse(fs.readFileSync(path.join(REPO, 'config/event-check.json'), 'utf8')).mesaPattern;
    ok(m && new RegExp(m[1]).source === new RegExp(cfgPat).source, `index.html MESA_RE is config mesaPattern (${m && m[1]} vs ${cfgPat})`);
    const a = html.match(/\/\* show-level:start[\s\S]*?\*\/([\s\S]*?)\/\* show-level:end \*\//);
    ok(!!a, 'index.html: the show-level block is marked');
    const { levelOf, pickedLevel } = new Function(a[1] + '\nreturn { levelOf, pickedLevel };')();
    const accOf = (e, per = null) => levelOf(e, per);
    ok(accOf({ name: 'Mesa Market Place Swapmeet', source: 'board', tier: 'Traditional', access: 'Unassigned' }) === 'Freshmen'
      && accOf({ name: 'Mesa Market Place Swapmeet', source: 'board', tier: 'Traditional' }) === 'Freshmen', 'accOf: a Mesa show with no access set is Freshmen');
    const by = { accessBy: { by: 'JP', at: '2027-01-13' } };
    ok(accOf({ name: 'Mesa Market Place Swapmeet', source: 'board', access: 'JV', ...by }) === 'JV', 'accOf: an access someone picked still wins');
    ok(accOf({ name: 'Mesa Market Place Swapmeet', tier: 'Traditional' }, 400) === 'Freshmen', 'and Mesa stays Freshmen whatever it costs');
    // the $150 a shift rule (Alan, 2026-12-18: "Yes, use $150 rule"; the team policy: "JV Level Events (under $150/shift, non-Key)")
    const T = (per, x = {}) => accOf({ name: 'Copper Lantern Fest', tier: 'Traditional', ...x }, per);
    ok(T(149) === 'JV' && T(35) === 'JV' && T(150) === 'Varsity' && T(250) === 'Varsity', 'a Traditional show is JV under $150 a shift, Varsity from $150');
    ok(T(149.4) === 'JV' && T(149.6) === 'Varsity', 'by the whole dollars the show says: $150/shift on the page is Varsity');
    ok(T(null) === 'JV' && T(0) === 'JV', 'no price yet, or a free show: JV until a price says otherwise');
    ok(T(35, { tier: 'Key' }) === 'Varsity' && T(35, { tier: 'Elite' }) === 'Elite' && T(900, { tier: 'Elite' }) === 'Elite', 'Key is Varsity and Elite is Elite at any price');
    ok(T(250, { access: 'JV' }) === 'Varsity', 'a JV nobody picked (every one a roll wrote) does not hold a show at JV');
    ok(T(250, { access: 'JV', ...by }) === 'JV' && T(35, { access: 'Varsity' }) === 'Varsity' && T(35, { access: 'Elite' }) === 'Elite', 'a level someone picked wins, either way');
    ok(pickedLevel({ access: 'Unassigned', ...by }) === '' && pickedLevel({}) === '' && pickedLevel({ access: 'JV' }) === '' && pickedLevel({ access: 'JV', ...by }) === 'JV', 'what counts as picked');
    const lp = (html.match(/function levelPer\(e\)\{[\s\S]*?\n\}/) || [''])[0];
    ok(!!lp, 'index.html: levelPer found');
    if (lp) {
      const per = (e, n) => new Function('costKey', 'sellableSlots', lp + '\nreturn levelPer;')(x => x.k, () => n)(e);
      ok(per({ k: 1000 }, 4) === 250 && per({ k: 1000, costBasis: 'date' }, 8) === 125, 'the whole cost over every shift the show has');
      ok(per({ k: null }, 4) === null && per({ k: 1000 }, 0) === null && per({ k: 2089, costBasis: 'month' }, 12) === null, 'no price, no shifts, or a cost that covers a month: no price a shift to go by');
    }
    ok(/const accOf=e=>levelOf\(e,levelPer\(e\)\);/.test(html), 'every level on the page comes from the one rule');
    const rd = (html.match(/function rollDoc\(e,Y\)\{[\s\S]*?\n\}/) || [''])[0];
    ok(/access:pickedLevel\(e\)\|\|\(MESA_RE\.test\(e\.name\|\|''\)\?'Freshmen':'Unassigned'\),accessBy:e\.accessBy\|\|null/.test(rd) && !/accOf\(e\)/.test(rd), 'a roll carries a level someone picked, never one worked out');
    ok(/setField\(e,k,tg\.value,k==='access'\?\{accessBy:tg\.value==='Unassigned'\?null:\{by:editorName,at:iso\(TODAY\)\}\}:null\)/.test(html), 'picking a level on the board says who and when');
    ok(accOf({ name: 'Mesa Fall Fest', source: 'board', tier: 'Traditional' }) === 'JV' && accOf({ name: 'Crossroads of the West - Mesa', source: 'board', tier: 'Traditional' }) === 'JV',
      'accOf: other shows in Mesa keep their tier\'s level');
    ok(/lvlKeeps\(lvlNow\(\),accOf\(e\)\)/.test(html) && /tierKeeps\(F\.tier,tierOf\(e\)\)/.test(html), 'matches() filters by the level and tier rules');
  });

  await section('index.html: a card\'s date label is Confirmed, Vector date only or Date not confirmed (Alan, 2026-12-08)', async () => {
    const html = fs.readFileSync(path.join(REPO, 'index.html'), 'utf8');
    const dl = html.match(/\nfunction dateLabel\(e\)\{[\s\S]*?\n\}/), cd = html.match(/\nfunction card\(e\)\{[\s\S]*?\n\}/), es = html.match(/\nconst esc=[^\n]*/);
    ok(!!dl && !!cd && !!es, 'index.html: dateLabel, card and esc found');
    // card()'s other helpers, stubbed: a plain closed Traditional show with nothing else on its meta line
    const stub = { tierOf: () => 'Traditional', levelWord: () => 'JV', bookWord: () => '', pickState: () => ({ key: 'closed' }), open: new Set(),
      KLABEL: { closed: 'Closed' }, dshort: d => d, fdate: d => d, plan: () => false, seriesOf: e => [e], mixed: () => false,
      span: () => 'Jan 9–11', resultsLine: () => '', bodyHtml: () => '' };
    const P = new Function(...Object.keys(stub), es[0] + dl[0] + cd[0] + '\nreturn { dateLabel, card };')(...Object.values(stub));
    const show = x => ({ id: 'x', name: 'Show', status: 'Booked', booths: [], ...x });
    const note = 'Dates per example.com (looked up 2026-12-08)';
    const cases = [
      [{ datesEstimated: true, datesNote: note }, { cls: 'est', text: 'Date not confirmed', title: note }],
      [{ datesEstimated: true, datesSource: { basis: 'researched' } }, { cls: 'est', text: 'Date not confirmed', title: '' }],
      [{ datesSource: { basis: 'researched', url: 'https://example.com' }, datesNote: note }, { cls: 'lbl-ok', text: 'Confirmed', title: note }],
      [{ datesSource: { basis: 'vc', vcNumber: '123' }, datesNote: 'Dates match Vector; no page found' }, { cls: 'lbl-vc', text: 'Vector date only', title: 'Dates match Vector; no page found' }],
      [{}, null], [{ datesNote: 'typed in by hand' }, null], [{ datesSource: { basis: 'other' } }, null], [{ datesEstimated: false, datesSource: null }, null],
    ];
    const WORDS = ['Confirmed', 'Vector date only', 'Date not confirmed'];
    const labels = h => [...h.matchAll(/<span class="(est|lbl-ok|lbl-vc)"[^>]*>([^<]*)<\/span>/g)].map(m => m[1] + ':' + m[2]).filter(x => x !== 'est:est.');   // est. is datesStale's own mark
    cases.forEach(([x, want], i) => {
      const got = P.dateLabel(show(x));
      ok(JSON.stringify(got) === JSON.stringify(want), `dateLabel case ${i}: ${JSON.stringify(x)} -> ${JSON.stringify(got)}, want ${JSON.stringify(want)}`);
      const h = P.card(show(x)), l = labels(h);
      ok(want ? l.length === 1 && l[0] === want.cls + ':' + want.text : l.length === 0, `card case ${i}: one label with the exact words, or none: ${JSON.stringify(l)}`);
      ok(!/>checked<|>VC dates<|>est\.</.test(h), `card case ${i}: no "checked", "VC dates" or "est." mark`);
      ok(WORDS.filter(w => h.includes('>' + w + '<')).length === (want ? 1 : 0), `card case ${i}: no second label`);
      if (want && want.title) ok(h.includes(`title="${want.title}"`), `card case ${i}: the note is the label's hover text`);
    });
    // a dead show gets no label (review T6-a): the cancellation board-research.mjs writes is not a green Confirmed
    const cx = { status: 'Cancelled', dead: true, datesNote: 'Cancelled per example.com (checked 2026-12-08)', datesSource: { basis: 'researched', url: 'https://example.com', checkedAt: '2026-12-08' } };
    ok(P.dateLabel(show(cx)) === null, 'dateLabel: a show research marked cancelled has no label');
    ok(WORDS.every(w => !P.card(show(cx)).includes('>' + w + '<')), 'card: a cancelled show shows none of the three labels');
    ok(P.dateLabel(show({ dead: true, datesEstimated: true })) === null, 'dateLabel: a dead show with estimated dates has no label');
    ok(P.dateLabel(show({ status: 'Declined', datesSource: { basis: 'vc' } })) === null, 'dateLabel: a Declined show has no label');
    ok(JSON.stringify(P.dateLabel(show({ status: 'Booked', dead: false, datesSource: { basis: 'researched' } }))) === JSON.stringify({ cls: 'lbl-ok', text: 'Confirmed', title: '' }),
      'dateLabel: a live show with researched dates is still Confirmed');
    // a stale Sheet date keeps its own est. mark, beside the label
    const st = P.card(show({ datesStale: true, datesSource: { basis: 'researched' }, datesNote: note }));
    ok(labels(st).join() === 'lbl-ok:Confirmed' && /<span class="est" title="The Sheet row still carries[^"]*">est\.<\/span>/.test(st), 'card: datesStale keeps its est. mark: ' + st.match(/<span class="mono">[^\n]*/));
    ok(!/>est\.</.test(P.card(show({ datesStale: true, datesEstimated: true }))), 'card: an estimated stale date shows only Date not confirmed');
    ok(P.card(show({ datesSource: { basis: 'vc' }, datesNote: 'a "quoted" <b>note</b>' })).includes('title="a &quot;quoted&quot; &lt;b&gt;note&lt;/b&gt;"'), 'card: the hover text is escaped');
    // the styles: green, blue, and the dashed warning edge with --ink-2 text (4.5:1)
    ok(/\n\.est\{[^}]*color:var\(--ink-2\)[^}]*border:1px dashed var\(--warn\)/.test(html), 'index.html: .est is the dashed warning edge with --ink-2 text');
    ok(/\n\.lbl-ok\{[^}]*color:var\(--ok\)/.test(html) && /\n\.lbl-vc\{[^}]*color:var\(--info\)/.test(html), 'index.html: Confirmed is green, Vector date only is blue');
    // the page's own words about rolled dates use the label, not "est."
    ok(!/marked <b>est\.<\/b>|show <b>est\.<\/b>/.test(html) && /Dates are marked <b>Date not confirmed<\/b>/.test(html) && /Rolled dates show <b>Date not confirmed<\/b>/.test(html),
      'index.html: the Roll forward panel and the plan note say Date not confirmed');
  });

  await section('the offline mode: the page\'s saved copy (index.html offline block) (Alan, 2026-11-14)', async () => {
    const html = fs.readFileSync(path.join(REPO, 'index.html'), 'utf8');
    const m = html.match(/\/\* offline:start[\s\S]*?\*\/([\s\S]*?)\/\* offline:end \*\//);
    ok(!!m, 'index.html: the offline block is marked');
    const O = new Function(m[1] + '\nreturn { COPY_WAIT_MS, COPY_OLD_MS, COPY_PARTS, asOfLabel, offlineLine, copyOf, copyOk, copyPick, mayKeep };')();
    const at = new Date(2026, 10, 14, 9, 41).getTime(), H = 3600e3, DAY = 24 * H;
    ok(O.COPY_WAIT_MS === 5000 && O.COPY_OLD_MS === 2 * DAY, 'Alan\'s defaults: the copy after 5 seconds with no answer, red after 2 days');
    ok(O.asOfLabel(at) === 'Sat 11/14 9:41 AM' && O.asOfLabel(new Date(2026, 10, 10, 0, 5).getTime()) === 'Tue 11/10 12:05 AM'
      && O.asOfLabel(new Date(2026, 10, 14, 12, 0).getTime()) === 'Sat 11/14 12:00 PM' && O.asOfLabel(NaN) === 'an unknown time', 'asOfLabel: "Sat 11/14 9:41 AM", noon and midnight right');
    const line = (why, later) => O.offlineLine({ kind: 'copy', at, why }, at + later);
    ok(line('offline', 3 * H).text === 'Offline · the board as of Sat 11/14 9:41 AM, saved on this phone. View only until you\'re back online.' && !line('offline', 3 * H).old,
      'the bar with no signal: what it is, when it is from, that it is view only');
    ok(/^Weak signal · the board as of Sat 11\/14 9:41 AM, saved on this phone\. View only while it keeps trying\.$/.test(line('slow', H).text)
      && /^Can't reach the board · /.test(line('failed', H).text), 'the bar on a weak signal, and when the board answers with an error');
    ok(!line('offline', 2 * DAY).old && line('offline', 2 * DAY + 60e3).old && /That copy is 2 days old\./.test(line('offline', 2 * DAY + 60e3).text)
      && /That copy is 9 days old\./.test(line('slow', 9 * DAY + H).text), 'over 2 days old: red, and it says how old');
    const lost = O.offlineLine({ kind: 'lost', at }, at + 10 * DAY);
    ok(!lost.old && /^No connection since Sat 11\/14 9:41 AM\. /.test(lost.text) && /changes won't save until you're back online/.test(lost.text),
      'signal gone mid-visit: the board on screen stays, and the bar says changes will not save');
    const parts = { events: [{ id: '2026-x', name: 'X', phone: '(928) 555-0100', booths: [] }], never: [{ id: 'n' }], settings: { roster: ['Alan'] },
      overrides: {}, history: { x: { 2025: {} } }, kiosks: [{ id: '2026-mall', year: 2026, shifts: {} }], coverage: [['k', { requester: 'Eli' }]] };
    ok(O.COPY_PARTS.join() === 'events,never,settings,overrides,history,kiosks,coverage', 'every season (events, history), the Kiosk tab and the coverage asks are in the copy');
    const c = O.copyOf(parts, at, new Set(O.COPY_PARTS), null);
    ok(O.copyOk(c) && c.v === 1 && c.savedAt === at && O.COPY_PARTS.every(k => c[k] === parts[k]), 'copyOf: every part as read, stamped with the time');
    ok(c.events[0].phone === '(928) 555-0100', 'copyOf: the promoter contacts stay in (Alan\'s default: anyone can read them on the live page, and reps call promoters from the show)');
    const prev = { ...c, history: { kept: {} } };
    const c2 = O.copyOf({ ...parts, history: {} }, at + H, new Set(O.COPY_PARTS.filter(k => k !== 'history')), prev);
    ok(c2.history === prev.history && c2.events === parts.events && c2.savedAt === at + H, 'copyOf: a part that failed to load keeps the last copy\'s; never an empty one over it');
    ok(O.copyOf(parts, at, new Set(['events']), null).history === parts.history, 'copyOf: the first copy takes what the page has');
    ok(!O.copyOk(null) && !O.copyOk('x') && !O.copyOk({ v: 2, savedAt: at, events: [] }) && !O.copyOk({ v: 1, savedAt: NaN, events: [] })
      && !O.copyOk({ v: 1, savedAt: at, events: {} }) && !O.copyOk({ v: 1, savedAt: 0, events: [] }), 'copyOk: only a copy this page wrote is used');
    ok(!O.copyOk({ ...c, coverage: 'x' }) && !O.copyOk({ ...c, events: [null] }) && !O.copyOk({ ...c, kiosks: {} }) && !O.copyOk({ ...c, settings: [] })
      && O.copyOk({ v: 1, savedAt: at, events: [] }), 'copyOk: a copy with a part of the wrong shape is not used (it would throw halfway into the board)');
    ok(O.offlineLine({ kind: 'none' }, at).text === 'Can\'t reach the board right now.', 'no copy on this phone yet: the bar still shows, to carry Try again');
    const pick = O.copyPick(c, new Set(['settings', 'kiosks']));
    ok(!('settings' in pick) && !('kiosks' in pick) && pick.events === c.events && pick.history === c.history && pick.coverage === c.coverage,
      'copyPick: what was already read live stays; only the rest comes from the copy');
    const S = (dbKind, offline, ...p) => O.mayKeep({ dbKind, offline, liveParts: new Set(p) });
    ok(S('supabase', null, 'events') && !S('supabase', { kind: 'copy' }, 'events') && !S('supabase', { kind: 'lost' }, 'events') && !S('static', null, 'events') && !S('supabase', null, 'settings', 'kiosks'),
      'mayKeep: a copy is kept only from the live database\'s shows, never from a copy, a lost signal or the seed preview');
    ok(!O.mayKeep({ dbKind: 'supabase', offline: null, liveParts: new Set(['events']), contactsOk: false }) && O.mayKeep({ dbKind: 'supabase', offline: null, liveParts: new Set(['events']), contactsOk: true }),
      'mayKeep: a read of the shows that lost the promoter contacts (a flaky network) keeps the last copy, contacts and all');
    // the page around the block
    ok(/const plan=\(\)=>[^\n]*&& !onCopy\(\);/.test(html), 'index.html: Plan mode is off on the saved copy (view only: nothing is saved to send later)');
    ok(/db=wired\?\(window\.supabase\?makeSupabaseDb\(cfg\):null\):makeStaticDb\(\);/.test(html),
      'index.html: a board with a database never falls back to the September seed when the Supabase library fails to load');
    const got = (html.match(/gotLive\('(\w+)'\)/g) || []).map(s => s.slice(9, -2)).sort().join();
    ok(got === [...O.COPY_PARTS].sort().join(), 'index.html: every part of the copy is marked live where the page reads it: ' + got);
    ok(/<div class="offbar" id="offbar" role="status" hidden>/.test(html) && /textContent=l\.text/.test(html), 'index.html: the bar is announced, hidden while live, and never prints HTML');
    ok(/COPY_WAIT_MS-performance\.now\(\)/.test(html), 'index.html: the 5 seconds count from the tap, not from when the page finished loading');
    ok(/P\('planMode'\)\.checked=!!store\.plan; loadCoverage\(\); checkEditor\(\)/.test(html) && /\.maybeSingle\(\); if\(error\) return;/.test(html),
      'index.html: going back live leaves the Plan mode switch as the person left it, and a failed editor check keeps what was known (it took editors out of Plan mode on a weak signal)');
    ok(/contactsOk=true; return m; \}catch\(e\)\{ contactsOk=false;/.test(html) && /contactsOk:db&&db\.contactsRead\?db\.contactsRead\(\):true/.test(html), 'index.html: the contacts read\'s outcome reaches mayKeep');
    ok(/const o=offline\|\|\(wired&&dbState==='none'\?\{kind:'none'\}:null\);/.test(html) && /location\.reload\(\)/.test(html.match(/function retryLive[^\n]*\n[^\n]*\n[^\n]*/)[0])
      && /dbState==='none'&&navigator\.onLine!==false/.test(html), 'index.html: couldn\'t load and no copy: the bar shows Try again, and with the library missing the page loads again by itself (a Home Screen app has no reload button)');
    ok(/const notLive=\(\)=>!!offline\|\|\(wired&&dbState==='none'\);/.test(html) && /if\(part==='events'&&\(offline\|\|dbState==='none'\)\) backLive\(\);/.test(html),
      'index.html: a board that could not load at all (no copy yet) also tries again, and goes live when it can');
    ok(/navigator\.serviceWorker\.register\('sw\.js'\)/.test(html) && /COPY_CACHE='rsd-board-copy-v1'/.test(html), 'index.html: registers sw.js; the copy has a cache sw.js never clears');
  });

  await section('the offline mode: sw.js keeps the page, network first (Alan, 2026-11-14)', async () => {
    const html = fs.readFileSync(path.join(REPO, 'index.html'), 'utf8');
    const src = fs.readFileSync(path.join(REPO, 'sw.js'), 'utf8');
    const SCOPE = 'https://allinalan.github.io/rsd-show-shift-board/', LIB = 'https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2/dist/umd/supabase.js';
    const sleep = ms => new Promise(r => setTimeout(r, ms));
    function makeSW() {   // sw.js against a fake network and cache; its waits run 50 times faster
      const store = new Map(), names = new Set(['rsd-board-shell-v0', 'rsd-board-copy-v1', 'rep-hub-v1']), handlers = {}, asked = [];
      const sw = { store, names, asked, skipped: false, claimed: false, net: () => Promise.reject(new TypeError('Load failed')) };
      const cache = { put: async (k, res) => { store.set(String(k.url || k), await res.text()); }, match: async k => store.has(String(k)) ? new Response(store.get(String(k))) : undefined };
      const cachesFake = { open: async n => { names.add(n); return cache; }, keys: async () => [...names], delete: async n => names.delete(n) };
      const fetchFake = (req, init) => { const u = typeof req === 'string' ? req : req.url; asked.push(u); return sw.net(u, init); };
      const self = { location: new URL(SCOPE + 'sw.js'), addEventListener: (t, f) => { handlers[t] = f; }, skipWaiting: () => { sw.skipped = true; }, clients: { claim: () => { sw.claimed = true; } } };
      new Function('self', 'caches', 'fetch', 'setTimeout', src)(self, cachesFake, fetchFake, (f, ms) => setTimeout(f, ms / 50));
      sw.fire = async (type, req) => {
        const waits = []; let answer = null;
        handlers[type]({ request: req, waitUntil: p => waits.push(p), respondWith: p => { answer = p; } });
        const out = { answered: !!answer };
        if (answer) { try { const res = await answer; out.status = res.status; out.body = await res.text(); } catch (e) { out.error = e; } }
        await Promise.all(waits); return out;
      };
      return sw;
    }
    const nav = url => ({ url, method: 'GET', mode: 'navigate' }), get = url => ({ url, method: 'GET', mode: 'no-cors' });
    const okNet = body => () => Promise.resolve(new Response(body));

    const sw = makeSW();
    sw.net = u => Promise.resolve(new Response('v1 ' + u));
    await sw.fire('install');
    const ext = [...html.matchAll(/<script src="(https:[^"]+)"/g), ...html.matchAll(/<link rel="stylesheet" href="(https:[^"]+)"/g)].map(x => x[1]);
    const manifest = JSON.parse(fs.readFileSync(path.join(REPO, 'manifest.webmanifest'), 'utf8'));
    const own = ['config.js', 'manifest.webmanifest', ...manifest.icons.map(i => i.src), ...[...html.matchAll(/rel="apple-touch-icon" href="([^"]+)"/g)].map(x => x[1])].map(f => SCOPE + f);
    ok(ext.length === 2 && ext.includes(LIB), 'index.html loads two outside files (the Supabase library, the title font): ' + ext.join(' '));
    const missing = [SCOPE, ...own, ...ext].filter(u => !sw.store.has(u));
    ok(!missing.length && sw.skipped, 'install keeps the page and everything it needs to start, so it opens with no signal' + (missing.length ? '; missing: ' + missing.join(' ') : ''));

    await sw.fire('activate');
    ok(!sw.names.has('rsd-board-shell-v0') && sw.names.has('rsd-board-shell-v1') && sw.names.has('rsd-board-copy-v1') && sw.names.has('rep-hub-v1') && sw.claimed,
      'activate clears only its own old caches: the page\'s copy of the board and other sites\' caches stay');

    sw.net = okNet('page v2');
    let r = await sw.fire('fetch', nav(SCOPE));
    ok(r.body === 'page v2' && sw.store.get(SCOPE) === 'page v2', 'with signal the page comes from the network, as with no worker, and replaces the phone\'s copy');
    sw.net = () => Promise.reject(new TypeError('Load failed'));
    r = await sw.fire('fetch', nav(SCOPE + '?code=12345678'));
    ok(r.body === 'page v2', 'no signal: the page opens from the phone (a sign-in link\'s ?code= too)');
    sw.net = () => Promise.resolve(new Response('down', { status: 503 }));
    r = await sw.fire('fetch', nav(SCOPE + 'index.html'));
    ok(r.body === 'page v2' && sw.store.get(SCOPE) === 'page v2', 'GitHub answering with an error: the phone\'s page, and the error is not kept');
    sw.net = () => sleep(400).then(() => new Response('page v3'));
    const t0 = Date.now(); r = await sw.fire('fetch', nav(SCOPE)); const took = Date.now() - t0;
    ok(r.body === 'page v2' && sw.store.get(SCOPE) === 'page v3', 'a weak signal: the phone\'s page after the wait, and the network\'s answer kept for next time when it comes');
    ok(took >= 400, 'the worker stays alive until the slow answer is kept (waitUntil): ' + took + ' ms');

    sw.net = () => Promise.reject(new TypeError('Load failed'));
    r = await sw.fire('fetch', get(LIB));
    ok(r.body === 'v1 ' + LIB, 'the Supabase library opens from the phone with no signal');
    sw.net = okNet('lib v2');
    r = await sw.fire('fetch', get(LIB));
    ok(r.body === 'v1 ' + LIB && sw.store.get(LIB) === 'lib v2', 'the library comes from the phone at once and is refreshed behind it for the next visit');
    r = await sw.fire('fetch', get('https://fonts.gstatic.com/s/bricolagegrotesque/v1/x.woff2'));
    ok(r.body === 'lib v2' && sw.store.has('https://fonts.gstatic.com/s/bricolagegrotesque/v1/x.woff2'), 'the title font\'s files are kept the first time they load');

    sw.asked.length = 0;
    const passed = [];
    for (const req of [get('https://example-project.supabase.co/rest/v1/events?select=id,data'), { url: SCOPE + 'config.js', method: 'POST', mode: 'cors' },
      nav(SCOPE + 'docs/design-directions.html'), get(SCOPE + 'seed/events.json'), get('https://allinalan.github.io/other-site/')]) {
      if (!(await sw.fire('fetch', req)).answered) passed.push(req.url);
    }
    ok(passed.length === 5 && !sw.asked.length, 'the database\'s traffic, non-GETs, other pages and the seed go straight to the network, untouched');

    const fresh = makeSW();
    fresh.net = () => Promise.reject(new TypeError('Load failed'));
    r = await fresh.fire('fetch', nav(SCOPE));
    ok(r.error instanceof TypeError, 'nothing kept yet and no signal: the browser\'s own error, as with no worker');
    fresh.net = okNet('first');
    r = await fresh.fire('fetch', get(SCOPE + 'config.js'));
    ok(r.body === 'first' && fresh.store.get(SCOPE + 'config.js') === 'first', 'nothing kept yet: the network\'s answer, kept');
    fresh.net = okNet('new key');
    r = await fresh.fire('fetch', get(SCOPE + 'config.js'));
    ok(r.body === 'new key', 'config.js is network first: a new key is in use on the next open, not the one after');
    fresh.net = () => Promise.reject(new TypeError('Load failed'));
    r = await fresh.fire('fetch', get(SCOPE + 'config.js'));
    ok(r.body === 'new key', 'config.js with no signal: the phone\'s');
  });

  await section('application dates: lib/app-dates.mjs, the page\'s copy, board set, the roll, the research', async () => {
    const A = await import(path.join(REPO, 'scripts/lib/app-dates.mjs'));
    const html = fs.readFileSync(path.join(REPO, 'index.html'), 'utf8');
    const m = html.match(/\/\* app-dates:start[\s\S]*?\*\/([\s\S]*?)\/\* app-dates:end \*\//);
    ok(!!m, 'index.html: the app-dates block is marked');
    const P = new Function(m[1] + '\nreturn { APP_DATES, SUBMISSION_MAX, appSrc, rollAppDates, appTag, nextYearLikely, appNext };')();
    ok(P.APP_DATES.map(x => x[0]).join() === A.APP_DATES.map(x => x[0]).join() && P.SUBMISSION_MAX === A.SUBMISSION_MAX, 'index.html: the same two dates and the same 350-character limit as the lib');
    const research = { kind: 'research', url: 'https://www.fairtest.org/vendors', quote: 'Applications due January 15', checked: '2026-10-26' };
    const cases = [
      { year: 2026, applyBy: '2026-01-15', applyBySource: research, applyOpens: '2025-10-01', applyOpensSource: { kind: 'manual', by: 'Matt Foss', at: '2026-10-20' } },
      { year: 2026, applyBy: '2026-01-15', applyBySource: { kind: 'rolled', from: '2024-01-16', fromYear: 2024 }, applyOpens: '' },
      { year: 2024, applyBy: '2024-02-29', applyOpens: 'soon' },
      { year: 2026, applyBy: '2026-01-15', applyBySource: { kind: 'odd' } },
    ];
    for (const [i, c] of cases.entries()) for (const Y of [2027, 2028, 2030])
      ok(JSON.stringify(P.rollAppDates(c, Y, c.year)) === JSON.stringify(A.rollAppDates(c, Y, c.year)), `index.html rollAppDates agrees with the lib (case ${i}, into ${Y})`);
    const r1 = A.rollAppDates(cases[0], 2027, 2026), r2 = A.rollAppDates(cases[1], 2027, 2026), r3 = A.rollAppDates(cases[2], 2025, 2024);
    ok(r1.applyBy === '2027-01-15' && r1.applyBySource.kind === 'rolled' && r1.applyBySource.from === '2026-01-15' && r1.applyBySource.fromYear === 2026 && r1.applyOpens === '2026-10-01',
      'rollAppDates: last year\'s dates come along a year on, tagged with the date they came from (Alan, 2026-10-26: a good estimate)');
    ok(r2.applyBy === '2027-01-16' && r2.applyBySource.from === '2024-01-16' && r2.applyOpens === '' && r2.applyOpensSource === null, 'rollAppDates: an estimate nobody confirmed keeps its real date and year; a blank stays blank');
    ok(r3.applyBy === '2025-02-28' && r3.applyOpens === '', 'rollAppDates: Feb 29 lands on Feb 28; a value that is not a date is not carried');
    ok(A.rollAppDates({ applyBy: '2020-01-10' }, 2027, 2020).applyBy === '', 'rollAppDates: a date more than three years old is not carried');
    const tagR = P.appTag(cases[0], 'applyBy'), tagM = P.appTag(cases[0], 'applyOpens'), tagE = P.appTag({ year: 2027, ...r1 }, 'applyBy'), tag2 = P.appTag({ year: 2026, ...cases[1] }, 'applyBy');
    ok(/Research · <a href="https:\/\/www\.fairtest\.org\/vendors"[^>]*>fairtest\.org<\/a> · checked Oct 26/.test(tagR) && /Applications due January 15/.test(tagR), 'the page: a researched date says Research, links the page, says the day checked and shows its words');
    ok(/Manual · Matt Foss · Oct 20/.test(tagM) && /Taken from last year/.test(tagE) && /Taken from 2024/.test(tag2), 'the page: Manual · <editor> · <date>; a rolled date says Taken from last year (or the year it really came from)');
    const found = { ...cases[0], applyOpensSource: { ...cases[0].applyOpensSource, found: { date: '2025-10-15', url: 'https://fairtest.org/apply', quote: 'x', checked: '2026-10-26' } } };
    ok(/Research found Oct 15 on <a[^>]*>fairtest\.org<\/a>, your date kept/.test(P.appTag(found, 'applyOpens')), 'the page: research disagreeing with a date typed by hand shows under it; the date stays');
    const evil = { applyBy: '2026-01-15', applyBySource: { kind: 'research', url: 'javascript:alert(1)', quote: '<img src=x onerror=alert(1)>', checked: '2026-10-26' } };
    ok(!/javascript:|<img/.test(P.appTag(evil, 'applyBy')) && P.appTag({ applyBy: '' }, 'applyBy') === '' && /Manual/.test(P.appTag({ applyBy: '2026-01-15' }, 'applyBy')), 'the page: a stored link or quote never runs; no date, no tag; an old untagged date counts as a person\'s');
    // next year's deadline, a guess under a passed one (Alan, 2026-12-15, Start on The Sun's plan): display only
    const ny = [['2026-01-15', '2026-12-16', '2027-01-15'], ['2025-12-20', '2026-12-16', '2026-12-20'], ['2025-12-10', '2026-12-16', '2027-12-10'],
      ['2022-03-10', '2026-12-16', '2027-03-10'], ['2024-02-29', '2024-12-01', '2025-02-28'], ['2024-02-29', '2027-03-01', '2028-02-29'],
      ['2027-01-15', '2026-12-16', ''], ['2026-12-16', '2026-12-16', ''], ['Jan 5', '2026-12-16', ''], ['', '2026-12-16', ''], ['2026-01-15', '', ''], ['2026-01-15', 'today', '']];
    for (const [d, today, want] of ny) {
      ok(A.nextYearLikely(d, today) === want, `nextYearLikely(${JSON.stringify(d)}, ${JSON.stringify(today)}) is ${JSON.stringify(want)}: got ${JSON.stringify(A.nextYearLikely(d, today))}`);
      ok(P.nextYearLikely(d, today) === A.nextYearLikely(d, today), `index.html nextYearLikely agrees with the lib (${JSON.stringify(d)}, ${JSON.stringify(today)})`);
    }
    const nxR = P.appNext(cases[0], 'applyBy', '2026-12-16');
    ok(/^<span class="srctag est next"[^>]*>Next year's likely about Jan 15, 2027 \(estimate\)<\/span>$/.test(nxR), 'the page: under a passed deadline, "Next year\'s likely about Jan 15, 2027 (estimate)" on the dashed estimate edge: ' + nxR);
    ok(/Next year's likely about Jan 15, 2027 \(estimate\)/.test(P.appNext({ applyBy: '2026-01-15' }, 'applyBy', '2026-12-16')) && /Jan 15, 2027/.test(P.appNext({ ...cases[0], applyBySource: { kind: 'manual', by: 'JP' } }, 'applyBy', '2026-12-16')),
      'the page: the guess shows under a passed deadline whatever its source (an old untagged date, a Manual one)');
    ok(P.appNext(cases[0], 'applyBy', '2026-01-15') === '' && P.appNext(cases[0], 'applyBy', '2026-01-14') === '' && P.appNext({ applyBy: '' }, 'applyBy', '2026-12-16') === ''
      && P.appNext({ applyBy: 'soon' }, 'applyBy', '2026-12-16') === '' && P.appNext(cases[0], 'applyOpens', '2026-12-16') === '', 'the page: no guess on a deadline not yet passed (the day itself included), a blank or a non-date, or an applications-open date');
    const leap = { year: 2025, applyBy: '2025-02-28', applyBySource: { kind: 'rolled', from: '2024-02-29', fromYear: 2024 } };
    ok(/Feb 29, 2028/.test(P.appNext(leap, 'applyBy', '2027-03-01')) && /Feb 28, 2028/.test(P.appNext({ applyBy: '2025-02-28' }, 'applyBy', '2027-03-01')) && /Feb 28, 2025/.test(P.appNext({ applyBy: '2024-02-29' }, 'applyBy', '2024-12-01')),
      'the page: Feb 29 lands on Feb 28, and a rolled deadline counts from the date it really came from, so it never drifts');
    // display only: the page uses the guess in the deadline's read line and under its date field, nowhere else (never a
    // value, never saved, never in quick add, the roll or anything sent); nothing in scripts/ but the lib knows it
    const outside = html.replace(m[0], '');
    const uses = outside.match(/.*appNext\(.*/g) || [];
    ok(!/nextYearLikely/.test(outside) && uses.length === 2 && /const appDl=.*appTag\(e,k\)\+appNext\(e,k,iso\(TODAY\)\)/.test(uses.join('\n')) && /const appEd=.*value="\$\{esc\(e\[k\]\|\|''\)\}".*>\$\{appTag\(e,k\)\}\$\{appNext\(e,k,iso\(TODAY\)\)\}<\/dd>/.test(uses.join('\n')),
      'index.html: the guess is only drawn (the read line, and under the date field with the field\'s value left as the saved date), never saved or sent');
    const scriptsUsing = fs.readdirSync(path.join(REPO, 'scripts'), { recursive: true }).filter(f => /\.(m?js|py)$/.test(f) && /nextYearLikely/.test(fs.readFileSync(path.join(REPO, 'scripts', f), 'utf8')));
    ok(scriptsUsing.join() === path.join('lib', 'app-dates.mjs'), 'scripts/: only the lib defines nextYearLikely; no routine saves or sends it: ' + scriptsUsing.join());
    // research's finding, checked by code
    const run = { start: '2027-03-06', end: '2027-03-07' }, app = (x = {}) => ({ url: 'https://fairtest.org/apply', opens: '2026-11-01', opensQuote: 'Applications open November 1', deadline: '2027-01-15', deadlineQuote: 'Apply by January 15', confidence: 'official', sourceUrl: 'https://fairtest.org/apply', ...x });
    ok(A.checkFinding(app(), 'deadline', run).date === '2027-01-15' && A.checkFinding(app(), 'opens', run, '2027-01-15').date === '2026-11-01', 'checkFinding: an official page, a date, the words, this edition');
    ok(A.checkFinding(app({ deadline: '2026-01-15' }), 'deadline', run).rejected && A.checkFinding(app({ deadline: '2027-04-01' }), 'deadline', run).rejected, 'checkFinding: last year\'s date, or one after the show, is set aside (never carried as this year\'s)');
    ok(A.checkFinding(app({ confidence: 'secondary' }), 'deadline', run).rejected && A.checkFinding(app({ deadlineQuote: '' }), 'deadline', run).rejected && A.checkFinding(app({ deadline: 'mid January' }), 'deadline', run).rejected, 'checkFinding: a third-party page, no words, or not a date is set aside');
    ok(A.checkFinding(app({ opens: '2027-02-01' }), 'opens', run, '2027-01-15').rejected && A.checkFinding(app({ deadline: '' }), 'deadline', run) === null && A.checkFinding(app(), 'deadline', null).rejected, 'checkFinding: opens after the deadline is set aside; nothing stated is null; no board dates to check against is set aside');
    const f = { date: '2027-01-15', url: 'https://fairtest.org/apply', quote: 'Apply by January 15' }, opt = { today: '2026-10-26' };
    const man = { applyBy: '2027-01-10', applyBySource: { kind: 'manual', by: 'JP', at: '2026-10-01' } };
    const dk = A.decideAppDate(man, 'applyBy', f, opt);
    ok(dk.kind === 'kept' && !('applyBy' in dk.patch) && dk.patch.applyBySource.found.date === '2027-01-15' && dk.patch.applyBySource.by === 'JP', 'decideAppDate: a date typed by hand is never changed; the different finding is flagged on it');
    ok(Object.keys(A.decideAppDate({ ...man, applyBySource: dk.patch.applyBySource }, 'applyBy', f, opt).patch).length === 0, 'decideAppDate: the same disagreement again writes nothing new');
    const ag = A.decideAppDate({ applyBy: '2027-01-15', applyBySource: { ...dk.patch.applyBySource } }, 'applyBy', f, opt);
    ok(ag.kind === 'agrees' && !('found' in ag.patch.applyBySource), 'decideAppDate: research agreeing with a person clears the flag');
    ok(A.decideAppDate(man, 'applyBy', f, { ...opt, manualWins: false }).patch.applyBy === '2027-01-15', 'decideAppDate: with "a date typed by hand wins" off, research replaces it');
    const est = A.decideAppDate({ applyBy: '2027-01-16', applyBySource: { kind: 'rolled', from: '2026-01-16', fromYear: 2026 } }, 'applyBy', f, opt);
    ok(est.kind === 'set' && est.patch.applyBy === '2027-01-15' && est.patch.applyBySource.kind === 'research' && est.fromKind === 'rolled', 'decideAppDate: this year\'s date replaces last year\'s estimate');
    ok(A.decideAppDate({ applyBy: '' }, 'applyBy', null, opt).kind === 'not-found' && A.decideAppDate({ applyBy: '2027-01-16', applyBySource: { kind: 'rolled', from: '2026-01-16', fromYear: 2026 } }, 'applyBy', null, opt).estimate
      && A.decideAppDate({ applyBy: '2027-01-15', applyBySource: research }, 'applyBy', null, opt).kind === 'none', 'decideAppDate: not stated anywhere leaves it as it is (blank or estimate listed as not found); a research date is not cleared');
    ok(A.wantsAppDates({ applyBy: '' }, '2026-10-26') && A.wantsAppDates({ applyBy: '2027-01-16', applyBySource: { kind: 'rolled' } }, '2026-10-26') && !A.wantsAppDates({ applyBy: '2026-10-01', applyOpens: '' }, '2026-10-26')
      && !A.wantsAppDates({ applyBy: '2027-01-15', applyBySource: research, applyOpens: '2026-11-01', applyOpensSource: research }, '2026-10-26'), 'wantsAppDates: blank or last year\'s estimate, and the deadline not passed');
    const { decideAppDates } = await import(path.join(REPO, 'scripts/board-research.mjs'));
    const both = decideAppDates({ applyBy: '' }, { application: app() }, run, opt);
    ok(both.patch.applyBy === '2027-01-15' && both.patch.applyOpens === '2026-11-01' && both.found.length === 2, 'decideAppDates: both dates from one page');
    const bad = decideAppDates({ applyBy: '' }, { application: app({ opens: '2026-01-01', deadline: '2026-02-01' }) }, run, opt);
    ok(!('applyBy' in bad.patch) && bad.rejected.length === 2 && bad.notFound.length === 2, 'decideAppDates: last year\'s pair is set aside and listed, nothing written');
    // board set: a date typed in is a person's; the CLI refuses a bad date and over-long notes
    T('events').set('2026-ad1', { name: 'App Dates Test Fair', year: 2026, startDate: '2026-12-05', booths: [] });
    r = await board(['set', '2026-ad1', 'applyBy=2026-11-01', 'submissionNotes=Ask for booth 12, returning vendor', '--by', 'Matt Foss', '--date', '2026-10-26']);
    const ad = T('events').get('2026-ad1');
    ok(r.code === 0 && ad.applyBy === '2026-11-01' && ad.applyBySource.kind === 'manual' && ad.applyBySource.by === 'Matt Foss' && ad.applyBySource.at === '2026-10-26' && ad.submissionNotes === 'Ask for booth 12, returning vendor', 'board set: a date typed in is tagged Manual with who and when');
    r = await board(['set', '2026-ad1', 'applyBy=']);
    ok(r.code === 0 && T('events').get('2026-ad1').applyBy === '' && T('events').get('2026-ad1').applyBySource === null, 'board set: clearing a date clears its tag');
    r = await board(['set', '2026-ad1', 'applyOpens=Jan 5']);
    // a level set from the command line is a pick: who and when go with it, and clearing it takes them away (2026-12-18)
    await board(['set', '2026-ad1', 'access=JV', '--by', 'JP', '--date', '2026-12-18']);
    const lvA = T('events').get('2026-ad1');
    ok(lvA.access === 'JV' && JSON.stringify(lvA.accessBy) === JSON.stringify({ by: 'JP', at: '2026-12-18' }), 'board set access: the level and who picked it: ' + JSON.stringify(lvA.accessBy));
    await board(['set', '2026-ad1', 'access=Unassigned']);
    ok(T('events').get('2026-ad1').accessBy === null, 'board set access=Unassigned: automatic again');
    const r2b = await board(['set', '2026-ad1', 'submissionNotes=' + 'x'.repeat(351)]);
    ok(r.code !== 0 && r2b.code !== 0 && T('events').get('2026-ad1').submissionNotes === 'Ask for booth 12, returning vendor', 'board set: a date that is not YYYY-MM-DD, or Submission Notes over 350 characters, is refused');
    // the roll carries the dates as last year's estimate, and the Submission Notes as they are
    await board(['set', '2026-ad1', 'applyBy=2026-11-01', 'applyOpens=2026-08-01', '--by', 'JP', '--date', '2026-10-26']);
    T('events').set('2026-ad1', { ...T('events').get('2026-ad1'), days: ['Saturday'], weekend: '2026-12-04', booths: [{ label: '', days: ['Saturday'], dates: ['2026-12-05'], shifts: [] }] });
    r = await board(['rollforward', '2027']);
    const rolled = T('events').get('2027-ad1');
    ok(r.code === 0 && rolled && rolled.applyBy === '2027-11-01' && rolled.applyBySource.kind === 'rolled' && rolled.applyBySource.from === '2026-11-01' && rolled.applyOpens === '2027-08-01'
      && rolled.submissionNotes === 'Ask for booth 12, returning vendor', 'board rollforward: application dates roll as last year\'s estimate, Submission Notes as they are');
    ok(/applyOpens:P\('qaApplyOpens'\)\.value/.test(html) && /\.\.\.rollAppDates\(e,Y,yearOf\(e\)\)/.test(html) && /Team notes \(never sent to Cutco\)/.test(html) && !/Notes for the booking request/.test(html),
      'index.html: quick add takes both dates and the Submission Notes; Roll forward carries the dates; the team\'s notes say they never go to Cutco');
    for (const id of [...T('events').keys()].filter(k => /^202[67]-ad1$/.test(k))) T('events').delete(id);
    T('seasons').delete('2027');
  });

  await section('maricopa-booths: reading the promoter\'s plans, and what it writes', async () => {
    const M = await import(path.join(REPO, 'scripts/maricopa-booths.mjs'));
    const links = M.parseMapLinks(`<a href="/x">Download Floor Plans</a>
      <a href="https://m.example/wp-content/uploads/2026/10/Jan-2027.pdf"><strong>January 15-17, 2027</strong> Fairgrounds Show Map</a>
      <a href="/wp-content/uploads/May.pdf">April 30-May 2, 2027 Scottsdale Show Map</a>
      <a href="/wp-content/uploads/2025/09/Unknown-1.jpeg">October 8-10, 2027 Scottsdale Show Map</a>`, 'https://m.example/exhibit/');
    ok(links.length === 3 && links.map(l => `${l.start}/${l.venue}/${l.pdf}`).join() === '2027-01-15/Fairgrounds/true,2027-04-30/Scottsdale/true,2027-10-08/Scottsdale/false'
      && links[1].href === 'https://m.example/wp-content/uploads/May.pdf', 'parseMapLinks: each "<dates> <venue> Show Map" link, its start date, venue and whether it is a PDF: ' + JSON.stringify(links));
    // one page: Cutco in a box from 820 down to 822, the next column 20pt over, the next booth down past 822 (824)
    const w = (t, x, y) => ({ t, x, y, x0: x - 5, x1: x + 5, y0: y - 2.5, y1: y + 2.5 });
    const page = { page: 2, width: 612, height: 792, words: [w('Cutco', 237, 98), w('820', 234, 83), w('822', 234.1, 113), w('824', 233.9, 118), w('819', 224, 83), w('821', 274, 91), w('Cutco', 500, 400), w('1223', 498, 390), w('1225', 498, 409), w('738', 516, 403)] };
    const spots = M.findSpots(page, { wallBetween: (pg, n) => n.t === '1225' });
    ok(spots.map(s => s.numbers.join('-')).join() === '820-822,1223', 'findSpots: the corner numbers above and below in the nearest column (822, not 824 a hair closer in x); a wall below makes it one booth (1223); a number level with the name is the booth beside it: ' + JSON.stringify(spots));
    ok(M.areaOf('Fairgrounds', 821) === 'Ag Building' && M.areaOf('Scottsdale', 2049) === 'Concourse' && M.areaOf('State Farm Stadium', 301) === '' && M.areaOf('Somewhere', 5) === '', 'areaOf: the venue\'s number ranges from config; none for one-hall State Farm Stadium or an unknown venue');
    ok(M.spotName(1, { area: 'Ag Building', numbers: [820, 822] }) === 'Booth #2 (Ag Building) (820-822)' && M.spotName(0, { area: '', numbers: [709] }) === 'Booth #1 (709)', 'spotName: "Booth #N (Area) (numbers)"');
    const tag = (label, y = 2026) => ({ label, rolledLabel: label, rolledLabelYear: y, shifts: [] });
    const ev = { id: '2027-x', name: 'Maricopa County Summer Home & Landscape Show', booths: [tag('Booth #301-303'), tag('Booth #421-423'), tag('Booth #921-923')] };
    const S = (...n) => ({ page: 1, numbers: n, area: '' });
    let p = M.planShow(ev, [S(921, 923), S(221, 223), S(301, 303)]);
    ok(p.ok && p.writes.length === 1 && p.writes[0].booth === 1 && p.writes[0].to === 'Booth #2 (221-223)' && p.kept.map(k => `${k.booth}:${k.confirm}`).sort().join() === '0:true,2:true',
      'planShow: a spot a booth already names is kept (and its tag comes off); the new one goes to the tagged booth left: ' + JSON.stringify(p));
    p = M.planShow({ ...ev, booths: [{ label: 'Booth #1 South Entrance Tent', shifts: [] }, tag('Booth #421-423'), { label: 'Booth #3 (#135/137)', shifts: [] }] }, [S(3128, 3130), S(221, 223), S(125, 127)]);
    ok(p.writes.length === 0 && p.report.some(r => /3128-3130/.test(r)) && p.report.some(r => /221-223/.test(r)) && p.report.filter(r => /named this season/.test(r)).length === 2,
      'planShow: a name set this season is never overwritten, and beside one no spot is guessed onto a tagged booth either: ' + JSON.stringify(p.report));
    p = M.planShow(ev, [S(921, 923), S(221, 223)]);
    ok(!p.ok && p.writes.length === 0 && p.kept.every(k => !k.confirm) && /2 Cutco booth\(s\), the board has 3/.test(p.report.join()), 'planShow: a different number of Cutco booths than the board has: nothing written, no tag dropped');
    p = M.planShow(ev, [S(921, 923), S(), S(301, 303)]);
    ok(!p.ok && p.writes.length === 0 && /no booth number beside them/.test(p.report.join()), 'planShow: a Cutco with no number beside it: nothing written for the show');
  });

  await section('tick.py: the freshmen reminder', async () => {
    // ---- tick.py words the freshmen reminder as an ask, not an "open Claude on this repo" routine
    fs.mkdirSync(path.join(home, '.rsd'), { recursive: true });
    fs.writeFileSync(path.join(home, '.rsd', 'board.env'), `BOARD_SUPABASE_URL=${base}\nBOARD_SERVICE_KEY=test\nBOARD_ALAN_IMESSAGE=+15555550100\n`);
    T('settings').set('division', { meetings: ['2027-01-15'] });
    r = await run('/usr/bin/python3', ['-B', path.join(stage, 'deploy/tick.py'), '--dry', '--date', '2027-01-17']);
    ok(r.code === 0 && /New freshmen: send Claude this season's training sign-in sheet/.test(r.stdout), 'tick.py --dry: the freshmen reminder reads as an ask: ' + r.stdout.slice(0, 300));
    fs.rmSync(path.join(home, '.rsd'), { recursive: true, force: true });
  });

  // ---- lib/match.mjs: the event-check skill's rules, as code
  await section('lib/match.mjs', async () => {
    const M = await import(path.join(REPO, 'scripts/lib/match.mjs'));
    ok(M.nameScore('Santa Cruz County Fair', 'Navajo County Fair') === 0, 'match: two county fairs share no distinctive word, so they score zero');
    ok(M.nameScore('Kierland Fine Art & Wine Festival', 'Waterfront Fine Art & Wine Festival') === 0, 'match: "<City> Fine Art & Wine" family scores zero across cities');
    ok(M.nameScore('Oro Valley Festival of the Arts', 'Tempe Fall Festival of the Arts') < 0.5, 'match: Oro Valley vs Tempe festival of the arts stays under the bar');
    ok(M.nameScore('Lake Havasu City Oktoberfest', 'Lake Havasu City Octoberfest') >= 0.5, 'match: Oktoberfest and Octoberfest are the same word');
    ok(M.nameScore('Sahaurita Art on the Lake', 'Sahuarita Art on the Lake Festival') >= 0.5, 'match: a one-letter typo in a long word still matches');
    ok(M.nameScore("Women's Day Out Expo - Glendale", "Women's Day Out Expo - Mesa") === 0, 'match: a family of same-named expos never matches across cities');
    ok(M.effectiveDate({ weekend: '2027-01-29', startDate: '2027-01-28', days: ['1/25/2024', '1/26/2024', 'Sunday SE'], dates: [null, null, '2027-01-31'] }) === '2027-01-28', 'match: a set-up day is never the effective date');
    ok(M.effectiveDate({ weekend: '2026-10-09', startDate: '2026-11-01', days: ['Saturday'], dates: ['2026-10-10'] }) === '2026-10-10', 'match: the banner-resolved day beats a stale start date');
    const pinetop = { weekend: '2026-09-25', startDate: '2026-10-27', endDate: '2026-10-27', days: ['Friday', 'Saturday', 'Sunday', 'Monday SE'], dates: ['2026-09-25', '2026-09-26', '2026-09-27', '2026-09-28'] };
    ok(M.lastDay(pinetop) === '2026-09-27' && M.dateCellsOff(pinetop).join() === 'startDate,endDate', 'match: a Start/End Date cell weeks after the show\'s own days never makes a finished show upcoming (Pinetop-Lakeside 2026)');
    const havasu = { weekend: '2027-01-22', startDate: '2026-01-22', endDate: '2026-01-25', days: ['Thursday', 'Friday', 'Saturday', 'Sunday'], dates: ['2027-01-21', '2027-01-22', '2027-01-23', '2027-01-24'] };
    ok(M.lastDay(havasu) === '2027-01-24', 'match: last year\'s Start/End Date cells never make a show count as over (Havasu Island Balloon 2027)');
    ok(M.lastDay({ weekend: '2026-11-13', startDate: '2026-11-28', endDate: '2026-11-28', days: ['Saturday'], dates: ['2026-11-14'] }) === '2026-11-14', 'match: an End Date copied from the next market\'s row is not this row\'s last day');
    ok(M.lastDay({ weekend: '2027-02-12', startDate: '2027-02-12', endDate: '2027-02-21', days: ['Friday', 'Saturday', 'Sunday'], dates: ['2027-02-12', '2027-02-13', '2027-02-14'] }) === '2027-02-21'
      && M.lastDay({ weekend: '2027-02-19', startDate: '2027-02-20', endDate: '2027-02-28' }) === '2027-02-28' && M.dateCellsOff({ weekend: '2027-02-19', startDate: '2027-02-20', endDate: '2027-02-28' }).length === 0,
      'match: an End Date that belongs to the show (a run longer than the staffed days) still counts');
    ok(M.lastDay({ weekend: '2026-10-16' }) === '2026-10-16' && M.lastDay({ weekend: '2026-12-11', startDate: '2026-12-12', endDate: 'TBD' }) === '2026-12-12', 'match: a weekend alone, or a junk End Date, falls back to the show\'s start');
    const cat = (s, past) => M.statusCategory(s, { past });
    ok(cat('OK to Book - Need Contract') === 'contract' && cat('Pending Promoter - Acceptance') === 'promoter' && cat('Show Full - on Waiting List') === 'dead'
      && cat('Booked Own') === 'booked' && cat('Booked - Needs Insurance') === 'coi' && cat('Prospective') === 'not-committed' && cat('OK to Book') === 'not-committed'
      && cat('Missed Event - No Response From CO') === 'dead' && cat('Pending Promo - Payment Needed') === 'promoter' && cat('Check Requested') === 'olean' && cat('') === 'no-vc',
      'match: VC statuses land in the right work-list bucket, whatever their case or truncation');
    ok(cat('Closed', true) === 'booked' && cat('Closed', false) === 'dead', 'match: Closed is a finished show in the past, a dead one ahead');
    const vc = [
      { eventNumber: '00100001', name: 'Graham County Fair', status: 'Booked', startDate: '2026-10-08', endDate: '2026-10-11' },
      { eventNumber: '00100002', name: 'Navajo County Fair', status: 'Booked', startDate: '2026-09-17', endDate: '2026-09-20' },
      { eventNumber: '00103124', name: 'Queen Creek Family Market 1/24', status: 'Prospective', startDate: '2026-10-24', endDate: '2026-10-24' },
      { eventNumber: '00092192', name: 'Queen Creek Family Market 11/1', status: 'Booked', startDate: '2026-11-01', endDate: '2026-11-30' },
      { eventNumber: '00100005', name: 'Prescott Fall Arts & Crafts Show', status: 'Booked', startDate: '2026-10-03', endDate: '2026-10-04' },
      { eventNumber: '00100006', name: 'Quartzsite RV Show', status: 'Booked', startDate: '2027-01-15', endDate: '2027-01-25' },
      { eventNumber: '00100007', name: 'Tucson Home Show', status: 'Booked', startDate: '2027-03-12', endDate: '2027-03-14' },
    ];
    const boardEv = [
      { id: 'a', name: 'Santa Cruz County Fair', weekend: '2026-09-18', startDate: '2026-09-18' },
      { id: 'b', name: 'Graham Co. Fair renamed on the board', weekend: '2026-10-09', startDate: '2026-10-09', vcNumber: '00100001' },
      { id: 'c', name: 'Queen Creek Family Market-October', weekend: '2026-10-23', startDate: '2026-11-01', days: ['Saturday'], dates: ['2026-10-24'], vcNumber: '00092192' },
      { id: 'd', name: 'Queen Creek Family Market-November', weekend: '2026-11-13', startDate: '2026-11-14', days: ['Saturday'], dates: ['2026-11-14'] },
      { id: 'e', name: 'FallFest In the Park', weekend: '2026-10-02', startDate: '2026-10-03' },
      { id: 'f', name: 'Quartzsite RV Show w 1', weekend: '2027-01-15', startDate: '2027-01-15' },
      { id: 'g', name: 'Quartzsite RV Show W 2', weekend: '2027-01-22', startDate: '2027-01-22' },
      { id: 'h', name: 'Tucson Home Show', weekend: '2027-01-08', startDate: '2027-01-09' },
    ];
    const cfg = JSON.parse(fs.readFileSync(path.join(REPO, 'config/event-check.json'), 'utf8'));
    const { results, claims } = M.matchAll(boardEv, vc, cfg);
    ok(!results.get('a').row, 'match: Santa Cruz County Fair does not steal Navajo County Fair');
    ok(results.get('b').by === 'number' && results.get('b').row.eventNumber === '00100001', 'match: a board VC number wins over the name');
    ok(results.get('c').by === 'qcfm' && results.get('c').row.eventNumber === '00103124', 'match: Queen Creek matches the exact date, ignoring the placeholder number the board carried');
    ok(!results.get('d').row && results.get('d').placeholder === '00092192', 'match: a date only the placeholder covers is an open question, not a booking');
    ok(results.get('e').by === 'alias' && results.get('e').row.eventNumber === '00100005', 'match: a confirmed alias matches a name that shares no words');
    ok(results.get('f').row && results.get('g').row && results.get('f').row.eventNumber === results.get('g').row.eventNumber, 'match: both weeks of a two-week show land on the one VC record');
    ok(!results.get('h').row && results.get('h').dateMismatch, 'match: a perfect name two months off is a date mismatch, not a match and not a missing booking');
    const dup = M.duplicateClaims(claims, new Map(boardEv.map(x => [x.id, x])));
    ok(dup.length === 1 && dup[0].legit, 'match: the week-split show is a legitimate duplicate claim');
    ok(!M.duplicateClaims(new Map([['1', ['a', 'b']]]), new Map(boardEv.map(x => [x.id, x])))[0].legit, 'match: two unrelated events claiming one number is flagged');
  });

  // ---- sheet-sync: three-way, VC wins, board edits win, held changes stay pending
  await section('sheet-sync: the three-way merge', async () => {
    const S = await import(path.join(REPO, 'scripts/sheet-sync.mjs'));
    const PS = await import(path.join(REPO, 'scripts/parse-sheet.mjs'));
    const resolve = PS.makeRepResolver(['Cameron', 'Eli', 'Kendall', 'Kendall H.', 'Sarah', 'Jerry']);
    const ev = (reps, extra = {}) => ({ name: 'Corn Fest', weekend: '2026-09-04', startDate: '2026-09-05', endDate: '2026-09-06', days: ['Saturday', 'Sunday'], dates: ['2026-09-05', '2026-09-06'],
      booths: [{ label: '', days: ['Saturday', 'Sunday'], dates: ['2026-09-05', '2026-09-06'], shifts: [{ label: 'Shift 1', slots: reps.map(r => ({ rep: r, ft: [] })) }] }], ...extra });
    let p = S.planEvent({ base: ev(['Cameron', '']), sheet: ev(['Cam', 'Sarah']), board: ev(['Cameron', '']), resolve, vcRow: null, today: '2026-08-01' });
    ok(p.patch.booths && p.patch.booths[0].shifts[0].slots[1].rep === 'Sarah' && p.slotChanges === 1, 'sync: a shift added on the Sheet reaches an untouched board (Cam is Cameron, not a change)');
    p = S.planEvent({ base: ev(['Kendall', '']), sheet: ev(['Kendall G.', '']), board: ev(['Kendall', '']), resolve, vcRow: null, today: '2026-08-01' });
    ok(!p.patch.booths && !p.conflicts.length, 'sync: "Kendall G." on the Sheet is the board\'s "Kendall", not a change');
    p = S.planEvent({ base: ev(['Cameron', '']), sheet: ev(['Sarah', '']), board: ev(['Eli', '']), resolve, vcRow: null, today: '2026-08-01' });
    ok(!p.patch.booths && p.conflicts.length === 1 && p.keepBase.slots.has('0.0.0'), 'sync: when the Sheet and the board both changed a shift, neither wins and it is held');
    const dead = { eventNumber: '9', status: 'Promoter Cancelled Event', startDate: '2026-09-05', endDate: '2026-09-06' };
    p = S.planEvent({ base: ev(['Cameron', ''], { cost: '$300', costNum: 300 }), sheet: ev(['Cameron', ''], { cost: '$350', costNum: 350 }), board: ev(['Cameron', ''], { cost: '$450', costNum: 450, costSource: 'VC' }), resolve, vcRow: null, today: '2026-08-01' });
    ok(!('cost' in p.patch) && !p.conflicts.some(c => /cost/.test(c)), 'sheet-sync: a cost the event check took from VC is not overwritten by the Sheet and is not a conflict');
    p = S.planEvent({ base: ev(['Cameron', ''], { cost: '$300', costNum: 300 }), sheet: ev(['Cameron', ''], { cost: '$350', costNum: 350 }), board: ev(['Cameron', ''], { cost: '$300', costNum: 300 }), resolve, vcRow: null, today: '2026-08-01' });
    ok(p.patch.cost === '$350', 'sheet-sync: without a VC cost the Sheet\'s cost still carries');
    p = S.planEvent({ base: ev(['Cameron', '']), sheet: ev(['', 'Sarah']), board: ev(['Cameron', '']), resolve, vcRow: dead, today: '2026-08-01' });
    ok(p.patch.booths && p.patch.booths[0].shifts[0].slots[0].rep === '' && p.patch.booths[0].shifts[0].slots[1].rep === '' && p.held.length === 1, 'sync: on a show VC calls dead, a removal applies but a new rep is held');
    const booked = { eventNumber: '8', status: 'Booked', startDate: '2026-09-05', endDate: '2026-09-06' };
    p = S.planEvent({ base: ev(['Cameron', '']), sheet: ev(['Cameron', ''], { startDate: '2026-10-10', endDate: '2026-10-11', dates: ['2026-10-10', '2026-10-11'] }), board: ev(['Cameron', '']), resolve, vcRow: booked, today: '2026-08-01' });
    ok(!('startDate' in p.patch) && p.held.length === 1 && p.keepBase.fields.has('startDate'), 'sync: a date moved away from a VC-booked record is held');
    p = S.planEvent({ base: ev(['Cameron', '']), sheet: ev(['Cameron', ''], { startDate: '2026-09-06', endDate: '2026-09-06' }), board: ev(['Cameron', '']), resolve, vcRow: null, today: '2026-08-01' });
    ok(p.patch.startDate === '2026-09-06', 'sync: a date change with no VC record behind it is carried');
    p = S.planEvent({ base: ev(['Cameron', '']), sheet: ev(['Cameron', ''], { startDate: '2026-11-01', endDate: '2026-11-01' }), board: ev(['Cameron', '']), resolve, vcRow: null, today: '2026-08-01' });
    ok(!('startDate' in p.patch) && !p.held.length, 'sync: a start date weeks away from the event\'s own days is a stale cell, never copied (QCFM\'s 11/1)');
    const two = reps => ({ ...ev(reps.slice(0, 2)), booths: [{ label: '', days: ['Saturday', 'Sunday'], dates: ['2026-09-05', '2026-09-06'], shifts: [{ label: 'Shift 1', slots: reps.slice(0, 2).map(r => ({ rep: r, ft: [] })) }, { label: 'Shift 2', slots: reps.slice(2).map(r => ({ rep: r, ft: [] })) }] }] });
    p = S.planEvent({ base: ev(['Cameron', '']), sheet: two(['Cameron', '', 'Eli', 'Eli']), board: ev(['Cameron', '']), resolve, vcRow: null, today: '2026-08-01' });
    ok(p.patch.booths && p.patch.booths[0].shifts.length === 2, 'sync: a shift row added on the Sheet is carried when the board still has the old shape');
    p = S.planEvent({ base: ev(['Cameron', '']), sheet: two(['Cameron', '', 'Eli', 'Eli']), board: ev(['Sarah', '']), resolve, vcRow: null, today: '2026-08-01' });
    ok(!p.patch.booths && p.keepBase.whole && p.conflicts.length === 1, 'sync: a Sheet row change on top of a board edit is held whole');
    p = S.planEvent({ base: two(['Cameron', '', 'Eli', 'Eli']), sheet: ev(['Cameron', '']), board: ev(['Cameron', '']), resolve, vcRow: null, today: '2026-08-01' });
    ok(!p.patch.booths && !p.conflicts.length && !p.keepBase.whole, 'sync: a row removed on the board and then on the Sheet too is settled, not a conflict, and the baseline moves on');
    p = S.planEvent({ base: ev(['Cameron', '']), sheet: two(['Cameron', '', 'Eli', 'Eli']), board: two(['Cameron', '', 'Eli', 'Eli']), resolve, vcRow: null, today: '2026-08-01' });
    ok(!p.patch.booths && !p.conflicts.length && !p.keepBase.whole, 'sync: a row added on the board and then on the Sheet with the same reps is settled');
    p = S.planEvent({ base: two(['Cameron', '', 'Eli', 'Eli']), sheet: ev(['Sarah', '']), board: ev(['Cameron', '']), resolve, vcRow: null, today: '2026-08-01' });
    ok(!p.patch.booths && p.keepBase.whole && p.conflicts.length === 1, 'sync: the same row removed on both, but different reps on what is left, is still held whole');
    p = S.planEvent({ base: two(['Cameron', '', 'Eli', 'Eli']), sheet: two(['Sarah', '', 'Eli', 'Eli']), board: ev(['Cameron', '']), resolve, vcRow: null, today: '2026-08-01' });
    ok(!p.patch.booths && p.keepBase.whole && p.conflicts.length === 1, 'sync: a Sheet re-staff on top of a row removed on the board is held whole');
  });

  // ---- sheet-sync end to end: the fake database, a synthetic grid, a baseline file, --apply twice
  await section('sheet-sync end to end', async () => {
    const PS = await import(path.join(REPO, 'scripts/parse-sheet.mjs'));
    const G = [], row = o => { const r = new Array(27).fill(null); for (const [i, v] of Object.entries(o)) r[+i] = v; G.push(r); };
    const SER = d => Math.round((Date.parse(d + 'T00:00:00Z') - Date.UTC(1899, 11, 30)) / 86400000);
    row({ 2: 'Status', 4: 'header' });
    row({ 1: 'Weekend 09-04' });
    row({ 2: 'Booked', 4: 'Corn Fest', 5: 'Saturday', 6: 'Sunday', 12: '100', 13: SER('2026-09-05'), 14: SER('2026-09-06'), 15: 'Phoenix, AZ' });
    row({ 4: 'Shift 1', 5: 'Cam', 6: '' });
    row({ 2: 'Booked', 4: 'Dead Fest', 5: 'Saturday', 6: 'Sunday', 12: '100', 13: SER('2026-09-05'), 14: SER('2026-09-06'), 15: 'Mesa, AZ' });
    row({ 4: 'Shift 1', 5: 'Eli', 6: '' });
    const baseGrid = JSON.parse(JSON.stringify(G));
    const { events: baseEvents } = PS.parseAll(baseGrid, { seasonYear: 2026 });
    const ids = ['2026-corn-fest-t1', '2026-dead-fest-t2'];
    const baseline = baseEvents.map((e, i) => ({ ...e, id: ids[i] }));
    for (const t of Object.keys(db)) db[t].clear();
    baseline.forEach((e, i) => { const { id, ...d } = e; T('events').set(id, { ...d, year: 2026, vcStatus: i === 1 ? 'Promoter Cancelled Event' : 'Booked', vcNumber: i === 1 ? '00200002' : '00200001', booths: JSON.parse(JSON.stringify(d.booths)).map(b => ({ ...b, shifts: b.shifts.map(s => ({ ...s, slots: s.slots.map(sl => ({ ...sl, rep: sl.rep === 'Cam' ? 'Cameron' : sl.rep })) })) })) }); });
    T('settings').set('division', { roster: ['Cameron', 'Eli', 'Sarah', 'Kendall'] });
    const state = path.join(home, 'sync-state'), outd = path.join(home, 'sync-out');
    fs.mkdirSync(state, { recursive: true }); fs.writeFileSync(path.join(state, 'sheet-baseline.json'), JSON.stringify(baseline));
    G[3][6] = 'Sarah';        // Corn Fest Sunday: a rep added
    G[5][5] = '';             // Dead Fest Saturday: Eli removed
    G[5][6] = 'Sarah';        // Dead Fest Sunday: a rep added to a show VC calls dead
    row({ 2: 'Prospective', 4: 'Corn Fest', 5: 'Saturday', 6: 'Sunday', 12: '100', 13: SER('2026-09-05'), 14: SER('2026-09-06'), 15: 'Phoenix, AZ' });
    row({ 4: 'Shift 1', 5: 'Cameron', 6: 'Sarah' });   // the same market, same weekend, same staffing, written twice
    const gridFile = path.join(home, 'sync-grid.json'); fs.writeFileSync(gridFile, JSON.stringify(G));
    const vcFile = path.join(home, 'sync-vc.json');
    fs.writeFileSync(vcFile, JSON.stringify({ rows: [{ eventNumber: '00200001', name: 'Corn Fest', status: 'Booked', startDate: '2026-09-05', endDate: '2026-09-06' }, { eventNumber: '00200002', name: 'Dead Fest', status: 'Promoter Cancelled Event', startDate: '2026-09-05', endDate: '2026-09-06' }] }));
    const sync = (...a) => new Promise(res => execFile(process.execPath, [path.join(REPO, 'scripts/sheet-sync.mjs'), '--grid', gridFile, '--vc', vcFile, '--date', '2026-08-01', '--json', ...a],
      { env: { ...childEnv(), PATH: process.env.PATH, HOME: home, BOARD_SUPABASE_URL: base, BOARD_SERVICE_KEY: 'test', BOARD_STATE_DIR: state, BOARD_OUT_DIR: outd } }, (err, stdout, stderr) => res({ code: err ? err.code : 0, stdout, stderr })));
    r = await sync();
    const dry = JSON.parse(r.stdout);
    ok(r.code === 0 && dry.eventsTouched === 2 && dry.held.length === 1 && !dry.wrote, 'sheet-sync dry: two events planned, one addition held, nothing written: ' + r.stderr.slice(0, 200));
    ok(dry.duplicates.length === 1 && dry.created.length === 0, 'sheet-sync: the same event written twice on the Sheet is reported, and the board keeps one');
    ok(T('events').get('2026-corn-fest-t1').booths[0].shifts[0].slots[1].rep === '', 'sheet-sync dry: the board is untouched');
    r = await sync('--apply');
    ok(r.code === 0 && JSON.parse(r.stdout).wrote, 'sheet-sync --apply exits 0 and writes: ' + r.stderr.slice(0, 200));
    ok(T('events').get('2026-corn-fest-t1').booths[0].shifts[0].slots[1].rep === 'Sarah', 'sheet-sync --apply: the new shift is on the board');
    const df = T('events').get('2026-dead-fest-t2').booths[0].shifts[0].slots;
    ok(df[0].rep === '' && df[1].rep === '', 'sheet-sync --apply: the removal on the dead show applied, the addition did not');
    r = await sync('--apply');
    const again = JSON.parse(r.stdout);
    ok(r.code === 0 && again.eventsTouched === 0 && again.held.length === 1, 'sheet-sync: a second run changes nothing, and the held change comes back until someone decides');
    ok(fs.statSync(path.join(state, 'sheet-baseline.json')).mode % 0o1000 === 0o600, 'sheet-sync: the baseline (it can carry promoter contacts) is mode 600');
    const runs = [...T('sheet_syncs').values()];
    ok(runs.length === 2 && runs.every(x => x.status === 'done' && x.requested_by === 'service:sheet-sync' && x.finished_at) && runs[0].result.eventsTouched === 2 && runs[0].result.counts.held === 1,
      'sheet-sync --apply: each run is on the record for the page (the dry run is not): ' + JSON.stringify(runs.map(x => [x.status, x.requested_by, x.result && x.result.eventsTouched])));
    ok(!fs.existsSync(path.join(state, 'sheet-sync.lock')), 'sheet-sync --apply: the lock is released when the run ends');
  });

  // ---- two books (Alan, 2026-10-23): the Sept-Feb and Jan-May schedules, each feeding its own weekends, the Jan-May
  // book's first load (last year's March-May rows: no reps, estimated days, Cancelled, Elite, skips), and the handover
  await section('sheet-sync: two books, a first load, the handover', async () => {
    const S = await import(path.join(REPO, 'scripts/sheet-sync.mjs'));
    const PS = await import(path.join(REPO, 'scripts/parse-sheet.mjs'));
    const SER = d => Math.round((Date.parse(d + 'T00:00:00Z') - Date.UTC(1899, 11, 30)) / 86400000);
    const grid = () => { const G = []; G.row = o => { const r = new Array(27).fill(null); for (const [i, v] of Object.entries(o)) r[+i] = v; G.push(r); return G.length - 1; }; return G; };

    // the reader: a year-old header means its week's Friday, set-up in a rep cell is no shift, the Jan-May book's date
    // cells read as weekdays, the service-call row is not a show, column B Elite is kept
    const P = grid();
    P.row({ 2: 'Status', 4: 'header' });
    P.row({ 1: 'Weekend 03/13' });
    P.row({ 1: 'Elite', 2: 'Booked', 4: 'Spring Fest', 5: SER('2024-03-15'), 6: 'Saturday', 7: 'Sunday SE', 12: '4250', 13: SER('2026-03-13'), 14: SER('2026-03-15') });
    P.row({ 4: 'Shift 1', 5: 'set-up 11-7', 6: 'Eli', 7: 'SET UP DAY' });
    P.row({ 4: 'Service Events', 5: 'Monday (3/10)', 6: 'Tuesday' });
    P.row({ 4: 'Shift 1', 5: 'Sarah' });
    let pe = PS.parseAll(P, { seasonYear: 2026, dateLabels: 'weekday' }).events;
    ok(pe.length === 1 && pe[0].weekend === '2027-03-12', 'parse: "Weekend 03/13" in the Jan-May 2027 book (a Saturday) is the 2027-03-12 weekend, and the service-call row is not a show: ' + JSON.stringify(pe.map(e => [e.name, e.weekend])));
    ok(pe[0].days.join('|') === 'Friday|Saturday|Sunday SE' && pe[0].dates.join('|') === '2027-03-12|2027-03-13|2027-03-14', 'parse: a day cell holding an old date reads as its weekday, so the days fall in 2027: ' + JSON.stringify([pe[0].days, pe[0].dates]));
    ok(pe[0].booths[0].shifts.length === 1 && pe[0].booths[0].shifts[0].slots.map(s => s.rep).join('|') === '__X__|Eli|__X__', 'parse: set-up text in a rep cell is no shift, and the service-call row\'s names went nowhere: ' + JSON.stringify(pe[0].booths[0].shifts));
    ok(pe[0].tierTag === 'Elite' && pe[0].level === '', 'parse: column B "Elite" is kept as the tier tag');
    pe = PS.parseAll(P, { seasonYear: 2026 }).events;
    ok(pe[0].days[0] === '3/15/2024', 'parse: without dateLabels a date cell stays as the migration wrote it (what --verify lines up with the seed)');
    const books = JSON.parse(fs.readFileSync(path.join(REPO, 'config/event-check.json'), 'utf8'));
    ok([...books.sheets, ...(books.rollIns || [])].every(b => b.dateLabels === 'weekday'),
      'config: every schedule book reads a date cell as the weekday it shows (2026-10-27: Sept-Feb rows held 2024 dates formatted as "Friday", and the page could not place "1/26/2024"): ' +
      JSON.stringify([...books.sheets, ...(books.rollIns || [])].map(b => [b.key, b.dateLabels])));

    // planEvent: a blank Start Date never blanks the board; estimated board dates give way to the Sheet's; column C carries
    const resolve = PS.makeRepResolver(['Cameron', 'Eli', 'Sarah', 'Kendall', 'Zach']);
    const ev = (extra = {}) => ({ name: 'Corn Fest', weekend: '2027-03-12', startDate: '2027-03-13', endDate: '2027-03-14', days: ['Saturday', 'Sunday'], dates: ['2027-03-13', '2027-03-14'],
      booths: [{ label: '', days: ['Saturday', 'Sunday'], dates: ['2027-03-13', '2027-03-14'], shifts: [{ label: 'Shift 1', slots: [{ rep: '', ft: [] }, { rep: '', ft: [] }] }] }], ...extra });
    let p = S.planEvent({ base: ev(), sheet: ev({ startDate: '', endDate: '' }), board: ev(), resolve, vcRow: null, today: '2026-10-24' });
    ok(!('startDate' in p.patch) && !p.conflicts.length && p.keepBase.fields.has('startDate'), 'sync: a Start Date cell emptied on the Sheet does not empty the board\'s, and the baseline keeps the date (the next one typed is a move, not a conflict)');
    // Bluegrass on the Beach 2027 (2026-12-18): no Start Date on the Sheet, moved a week on the board. When the parser
    // learned to read its "3/1/2024" cell as Friday, the days it works out changed, the team's row had not, and every
    // hourly sync from 2026-10-28 on listed "the Sheet moved them to .. but the board was edited"
    const bg = (startDate, endDate, days, dates, extra = {}) => ev({ startDate, endDate, days, dates, booths: [{ label: '', days, dates, shifts: [{ label: 'Shift 1', slots: days.map(() => ({ rep: 'Zach', ft: [] })) }] }], ...extra });
    const bgDays = ['Friday', 'Saturday', 'Sunday'], bgRead = ['2027-02-26', '2027-02-27', '2027-02-28'];
    const bgSheet = bg('', '', bgDays, bgRead, { weekend: '2027-02-26' });
    const bgBase = { ...bgSheet, dates: [null, '2027-02-27', '2027-02-28'] };
    const bgBoard = bg('2027-03-05', '2027-03-07', bgDays, ['2027-03-05', '2027-03-06', '2027-03-07'], { weekend: '2027-03-05', datesEstimated: false });
    p = S.planEvent({ base: bgBase, sheet: bgSheet, board: bgBoard, resolve, vcRow: null, today: '2026-12-18' });
    ok(!p.conflicts.length && !p.held.length && !Object.keys(p.patch).length, 'sync: a row with no Start Date that nobody touched is not a date conflict with a show moved on the board: ' + JSON.stringify([p.conflicts, p.held, p.patch]));
    const bgTwo = JSON.parse(JSON.stringify(bgSheet)); bgTwo.booths[0].shifts.push({ label: 'Shift 2', slots: bgDays.map(() => ({ rep: '', ft: [] })) });
    p = S.planEvent({ base: bgBase, sheet: bgTwo, board: bgBoard, resolve, vcRow: null, today: '2026-12-18' });
    ok(!('booths' in p.patch) && !('dates' in p.patch) && p.held.length === 1, 'sync: that show\'s moved dates stay protected: a shift row added on the Sheet is held and said, never written over them: ' + JSON.stringify([p.held, p.patch]));
    p = S.planEvent({ base: bgBase, sheet: bg('', '', ['Saturday', 'Sunday', 'Monday'], ['2027-02-27', '2027-02-28', '2027-03-01'], { weekend: '2027-02-26' }), board: bgBoard, resolve, vcRow: null, today: '2026-12-18' });
    ok(p.conflicts.length === 1 && /2027-02-27\.\.2027-03-01/.test(p.conflicts[0]) && /no start date/i.test(p.conflicts[0]) && !/moved them to \.\./.test(p.conflicts[0]), 'sync: when the team does change that row\'s days it is still a conflict, and it says which days: ' + JSON.stringify(p.conflicts));
    p = S.planEvent({ base: ev(), sheet: ev({ startDate: '2027-03-14', endDate: '2027-03-15' }), board: ev({ startDate: '2027-03-12' }), resolve, vcRow: null, today: '2026-12-18' });
    ok(p.conflicts.length === 1 && /moved them to 2027-03-14\.\.2027-03-15 but the board was edited to 2027-03-12/.test(p.conflicts[0]), 'sync: a real date typed on the Sheet against an edited board is a conflict as before: ' + JSON.stringify(p.conflicts));
    // the first sync after the Sept-Feb book reads its date cells as weekdays (2026-10-27): the baseline still has the
    // date text, so a show the board still has that way gets the weekdays, and one already fixed on the board is left alone
    const dl = (days, dates) => ev({ days, dates, booths: [{ label: '', days, dates, shifts: [{ label: 'Shift 1', slots: [{ rep: '', ft: [] }, { rep: 'Zach', ft: [] }] }] }] });
    const asDates = dl(['3/16/2024', '3/17/2024'], [null, null]), asDays = dl(['Saturday', 'Sunday'], ['2027-03-13', '2027-03-14']);
    p = S.planEvent({ base: asDates, sheet: asDays, board: asDates, resolve, vcRow: null, today: '2026-10-27' });
    ok(!p.conflicts.length && p.patch.booths && p.patch.booths[0].days.join() === 'Saturday,Sunday' && p.patch.booths[0].dates.join() === '2027-03-13,2027-03-14' && p.patch.booths[0].shifts[0].slots[1].rep === 'Zach',
      'sync: a show still carrying "3/16/2024" gets the weekday the Sheet shows and its date, reps untouched: ' + JSON.stringify([p.patch.booths, p.conflicts]));
    p = S.planEvent({ base: asDates, sheet: asDays, board: asDays, resolve, vcRow: null, today: '2026-10-27' });
    ok(!p.conflicts.length && !p.held.length && !('booths' in p.patch), 'sync: a show already fixed on the board is left alone, no conflict: ' + JSON.stringify([p.patch, p.conflicts]));
    p = S.planEvent({ base: ev({ startDate: '2026-03-14', endDate: '2026-03-15' }), sheet: ev({ startDate: '2027-03-20', endDate: '2027-03-21' }), board: ev({ datesEstimated: true }), resolve, vcRow: null, today: '2026-10-24' });
    ok(p.patch.startDate === '2027-03-20' && p.patch.datesEstimated === false && !p.conflicts.length, 'sync: the Sheet\'s real date replaces an estimated one on the board (not a conflict): ' + JSON.stringify([p.patch, p.conflicts]));
    p = S.planEvent({ base: ev({ startDate: '2026-03-14', endDate: '2026-03-15' }), sheet: ev(), board: ev({ datesEstimated: true }), resolve, vcRow: null, today: '2026-10-24' });
    ok(p.patch.datesEstimated === false && !('startDate' in p.patch), 'sync: the Sheet confirming the estimate just clears "est."');
    p = S.planEvent({ base: ev({ sheetStatus: 'Prospective' }), sheet: ev({ sheetStatus: 'Booked' }), board: ev({ sheetStatus: 'In Progress' }), resolve, vcRow: null, today: '2026-10-24' });
    ok(p.patch.sheetStatus === 'Booked' && !p.conflicts.length, 'sync: column C is the Sheet\'s own words, so its change carries even where the board holds another book\'s');
    ok(S.owned(S.rangeOn({ weekends: { from: '2027-03-01' }, handover: { on: '2027-01-13', weekends: { from: '2027-01-01' } } }, '2027-01-12'), '2027-01-08') === false
      && S.owned(S.rangeOn({ weekends: { from: '2027-03-01' }, handover: { on: '2027-01-13', weekends: { from: '2027-01-01' } } }, '2027-01-13'), '2027-01-08') === true, 'sync: a book feeds January only from handover morning');

    // the two books end to end. Sept-Feb: a December show and a January one. Jan-May: the same January show (its Sunday
    // differs from day one: Alan's call keeps Sept-Feb's), and last year's March rows.
    const A = grid();
    A.row({ 2: 'Status', 4: 'header' });
    A.row({ 1: 'Weekend 12-04' });
    A.row({ 2: 'Booked', 4: 'Winter Fair', 5: 'Saturday', 6: 'Sunday', 12: '100', 13: SER('2026-12-05'), 14: SER('2026-12-06'), 15: 'Mesa, AZ' });
    A.row({ 4: 'Shift 1', 5: 'Eli', 6: '' });
    A.row({ 1: 'Weekend 01-08' });
    const aJan = A.row({ 2: 'Booked', 4: 'Jan Show', 5: 'Saturday', 6: 'Sunday', 12: '200', 13: SER('2027-01-09'), 14: SER('2027-01-10'), 15: 'Phoenix, AZ' });
    A.row({ 4: 'Shift 1', 5: 'Cam', 6: 'Sarah' });
    A.row({ 1: 'Weekend 02-12' });                                   // only in this book (Casa Grande's case)
    A.row({ 2: 'Booked', 4: 'Feb Only Show', 5: 'Saturday', 12: '75', 13: SER('2027-02-13'), 14: SER('2027-02-13'), 15: 'Casa Grande, AZ' });
    A.row({ 4: 'Shift 1', 5: 'Eli' });
    A.row({ 1: 'Weekend 02-26' });                                   // moved to the 3/5 weekend on the board (research)
    A.row({ 2: 'Booked', 4: 'Border Fest', 5: 'Saturday', 12: '300', 13: SER('2027-02-27'), 14: SER('2027-02-27'), 15: 'Yuma, AZ' });
    A.row({ 4: 'Shift 1', 5: 'Sarah' });
    const B = grid();
    B.row({ 2: 'Status', 4: 'header' });
    B.row({ 1: 'Weekend 1/8' });
    const bJan = B.row({ 2: 'Prospective', 4: 'Jan Show', 5: 'Saturday', 6: 'Sunday', 12: '200', 13: SER('2027-01-09'), 14: SER('2027-01-10'), 15: 'Phoenix, AZ' });
    B.row({ 4: 'Shift 1', 5: 'Cameron', 6: 'Kendall' });
    B.row({ 1: 'Weekend 03/06' });
    const bElPaso = B.row({ 2: 'Booked', 4: 'El Paso Home & Garden Show', 5: 'Friday', 6: 'Saturday', 12: '1315', 15: 'El Paso, TX' });   // config skip: last year's row
    B.row({ 4: 'Shift 1', 5: 'Jerry', 6: 'Jerry' });
    B.row({ 1: 'Weekend 03/13' });
    const bSpring = B.row({ 1: 'Elite', 2: 'Booked', 4: 'Spring Fest', 5: 'Friday', 6: 'Saturday', 7: 'Sunday', 12: '4250', 13: SER('2026-03-13'), 14: SER('2026-03-15'), 15: 'Tempe, AZ' });
    B.row({ 4: 'Shift 1', 5: 'TC', 6: 'TC', 7: 'TC' });
    B.row({ 4: 'Shift 2', 5: 'Zach', 6: 'Zach', 7: 'x' });
    const bCorner = B.row({ 2: 'Prospective', 4: 'Corner Market', 5: 'Saturday', 12: '50', 15: 'Gilbert, AZ' });
    B.row({ 4: 'Shift 1', 5: 'Kendall' });                            // one name only: too few to recognise a rename by
    B.row({ 1: 'no dates', 2: 'Prospective', 4: 'Gone Fair', 5: 'Saturday', 12: '90', 15: 'Mesa, AZ' });
    B.row({ 4: 'Shift 1', 5: '' });
    B.row({ 4: 'Service Events', 5: 'Monday (3/10)', 6: 'Tuesday' });

    for (const t of Object.keys(db)) db[t].clear();
    T('settings').set('division', { roster: ['Cameron', 'Eli', 'Sarah', 'Kendall', 'Zach', 'Jerry'] });
    const { events: aEvents } = PS.parseAll(JSON.parse(JSON.stringify(A)), { seasonYear: 2026 });
    const aIds = ['2026-winter-fair-t1', '2027-jan-show-t2', '2027-feb-only-t3', '2027-border-fest-t4'];
    const legacy = aEvents.map((e, i) => ({ ...e, id: aIds[i] }));
    legacy.forEach(e => { const { id, ...d } = e; T('events').set(id, { ...JSON.parse(JSON.stringify(d)), year: +d.weekend.slice(0, 4), booths: d.booths.map(b => ({ ...b, shifts: b.shifts.map(s => ({ ...s, slots: s.slots.map(sl => ({ ...sl, rep: sl.rep === 'Cam' ? 'Cameron' : sl.rep })) })) })) }); });
    T('events').get('2027-border-fest-t4').weekend = '2027-03-05';
    const state = path.join(home, 'books-state'), outd = path.join(home, 'books-out');
    fs.mkdirSync(state, { recursive: true }); fs.writeFileSync(path.join(state, 'sheet-baseline.json'), JSON.stringify(legacy));   // the one-book baseline, as on the mini
    const gA = path.join(home, 'books-a.json'), gB = path.join(home, 'books-b.json');
    const save = () => { fs.writeFileSync(gA, JSON.stringify(A)); fs.writeFileSync(gB, JSON.stringify(B)); };
    save();
    const sync = (...a) => new Promise(res => execFile(process.execPath, [path.join(REPO, 'scripts/sheet-sync.mjs'), '--json', ...a],
      { env: { ...childEnv(), PATH: process.env.PATH, HOME: home, BOARD_SUPABASE_URL: base, BOARD_SERVICE_KEY: 'test', BOARD_STATE_DIR: state, BOARD_OUT_DIR: outd } }, (err, stdout, stderr) => res({ code: err ? err.code : 0, stdout, stderr })));
    const J = r => { try { return JSON.parse(r.stdout); } catch { return {}; } };
    const ev2 = id => T('events').get(id), named = n => [...T('events')].find(([, d]) => d.name === n);
    const reps = d => d.booths.map(b => b.shifts.map(s => s.slots.map(sl => sl.rep).join(',')).join(' / ')).join(' | ');

    r = await sync('--grid', gA, '--grid-jan-may', gB, '--date', '2026-10-24', '--apply');
    ok(r.code === 5 && /Jan-May book has no baseline yet \(run sheet-sync\.mjs --first-load jan-may/.test(J(r).stopped || '') && T('events').size === 4 && !fs.existsSync(path.join(state, 'sheet-baseline-sept-feb.json')),
      'two books: a book with no baseline stops the whole run (exit 5) and says to first-load it; nothing written: ' + r.code + ' ' + (J(r).stopped || r.stderr.slice(0, 200)));

    r = await sync('--first-load', 'jan-may', '--grid-jan-may', gB, '--date', '2026-10-24');
    let fl = J(r);
    ok(r.code === 0 && fl.created.length === 3 && fl.skipped.length === 1 && fl.later.length === 1 && fl.later[0].id === '2027-jan-show-t2' && T('events').size === 4,
      'first load (dry): three new shows, last year\'s El Paso row skipped, the January show remembered against the board\'s id, nothing written: ' + JSON.stringify({ code: r.code, created: fl.created, skipped: fl.skipped, later: fl.later, err: r.stderr.slice(0, 300) }));
    ok((fl.onlyInOther || []).map(x => x.id).sort().join() === '2027-border-fest-t4,2027-feb-only-t3', 'first load: the report names the Sept-Feb shows on January-February weekends this book does not have: ' + JSON.stringify(fl.onlyInOther));

    r = await sync('--first-load', 'jan-may', '--grid-jan-may', gB, '--date', '2026-10-24', '--apply');
    fl = J(r);
    const spring = named('Spring Fest'), gone = named('Gone Fair');
    ok(r.code === 0 && fl.readBack && fl.readBack.ok === 3 && spring && gone && T('events').size === 7, 'first load --apply: all three shows written and read back: ' + JSON.stringify({ code: r.code, readBack: fl.readBack, err: r.stderr.slice(0, 300) }));
    const sp = spring[1];
    ok(sp.year === 2027 && sp.weekend === '2027-03-12' && sp.startDate === '2027-03-12' && sp.endDate === '2027-03-14' && sp.datesEstimated === true, 'first load: last year\'s row lands on its 2027 weekend, days placed from the header and marked estimated: ' + JSON.stringify([sp.weekend, sp.startDate, sp.endDate, sp.datesEstimated]));
    ok(sp.status === 'Prospective' && sp.tier === 'Elite' && reps(sp) === ',, / ,,' && ![sp, gone[1]].some(d => PRIV.some(k => k in d)), 'first load: Prospective (last year\'s "Booked" is not this year\'s), Elite from column B, no reps, no contacts in events: ' + JSON.stringify([sp.status, sp.tier, reps(sp)]));
    ok(gone[1].status === 'Cancelled' && gone[1].dead === true, 'first load: a row column B marks "no dates" is Cancelled');
    ok(!named('El Paso Home & Garden Show') && ![...T('events').values()].some(d => /service events/i.test(d.name)), 'first load: the skipped row and the service-call row are not on the board');
    const mode = f => fs.statSync(path.join(state, f)).mode % 0o1000;
    ok(['sheet-baseline-jan-may.json', 'sheet-stale-jan-may.json', 'sheet-baseline-sept-feb.json', 'sheet-baseline.json'].every(f => fs.existsSync(path.join(state, f)) && mode(f) === 0o600),
      'first load: each book\'s baseline, the stale cells and the combined baseline are written, mode 600 (the Sept-Feb book\'s moved out of the one-book file)');
    let combined = JSON.parse(fs.readFileSync(path.join(state, 'sheet-baseline.json'), 'utf8'));
    ok(combined.filter(e => e.id === '2027-jan-show-t2').map(e => e.book).join() === 'sept-feb' && combined.some(e => e.book === 'jan-may' && e.name === 'Spring Fest'),
      'combined baseline (the coverage agent\'s): the January show once, from the book that feeds it today: ' + JSON.stringify(combined.map(e => [e.book, e.name, e.id])));
    r = await sync('--first-load', 'jan-may', '--grid-jan-may', gB, '--date', '2026-10-24', '--apply');
    ok(r.code === 1 && /already on the board/.test(r.stderr) && T('events').size === 7, 'first load runs once: a second refuses');
    const staleN = () => JSON.parse(fs.readFileSync(path.join(state, 'sheet-stale-jan-may.json'), 'utf8')).length;
    ok(staleN() === 7, 'first load: last year\'s seven filled cells are kept, by show: ' + staleN());

    r = await sync('--grid', gA, '--grid-jan-may', gB, '--date', '2026-10-25', '--apply');
    ok(r.code === 0 && J(r).wrote && J(r).eventsTouched === 0 && J(r).books.length === 2 && !J(r).conflicts.length, 'two books: right after the first load, both books agree with the board: ' + JSON.stringify(J(r).books) + r.stderr.slice(0, 200));

    // the team edits: last year's TC overwritten on Friday, Spring Fest's real dates, a January pick in the Jan-May book,
    // a December pick in the Sept-Feb book
    B[bSpring + 1][5] = 'Zach';
    B[bSpring][13] = SER('2027-03-12'); B[bSpring][14] = SER('2027-03-14');
    B[bJan + 1][5] = 'Eli';
    A[3][6] = 'Sarah';
    B[bSpring + 2][6] = '';                                          // last year's Zach on Saturday, Shift 2, cleared
    B[bElPaso][4] = 'El Paso Home & Garden Expo';                    // the skipped row renamed: it stays skipped
    B.row({ 1: 'Weekend 03/06' });                                   // the show the Sept-Feb book feeds, added to this book too
    B.row({ 2: 'Prospective', 4: 'Border Fest', 5: 'Saturday', 12: '300', 15: 'Yuma, AZ' });
    B.row({ 4: 'Shift 1', 5: 'Cameron' });
    save();
    r = await sync('--grid', gA, '--grid-jan-may', gB, '--date', '2026-10-26', '--apply');
    let s2 = ev2(spring[0]);
    ok(r.code === 0 && reps(s2) === 'Zach,, / ,,' && s2.datesEstimated === false, 'two books: a name written over last year\'s comes over; last year\'s names nobody touched do not; the real dates clear "est.": ' + JSON.stringify([reps(s2), s2.datesEstimated]) + r.stderr.slice(0, 200));
    ok(ev2('2026-winter-fair-t1').booths[0].shifts[0].slots[1].rep === 'Sarah' && ev2('2027-jan-show-t2').booths[0].shifts[0].slots[0].rep === 'Cameron', 'two books: the Sept-Feb book still feeds December and January; the Jan-May book\'s January pick waits for the handover');
    ok(T('events').size === 7 && J(r).flagged.some(f => /Border Fest .*the other book feeds today \(2027-border-fest-t4\): not linked/.test(f)) && ev2('2027-border-fest-t4').booths[0].shifts[0].slots[0].rep === 'Sarah',
      'one show, one book: a row matching a show the other book feeds is not linked, and the board keeps that book\'s: ' + JSON.stringify(J(r).flagged));
    ok(!named('El Paso Home & Garden Expo'), 'a skipped row renamed stays skipped (never created with last year\'s names)');
    ok(staleN() === 5, 'held-back cells are used up once the Sheet says anything else there, a blank included: ' + staleN());
    B[bSpring + 2][6] = 'Zach'; save();                              // Zach picks Saturday again, typed in fresh
    r = await sync('--grid', gA, '--grid-jan-may', gB, '--date', '2026-10-27', '--apply');
    s2 = ev2(spring[0]);
    ok(r.code === 0 && reps(s2) === 'Zach,, / ,Zach,', 'a rep typed back into a cleared cell of last year\'s comes over (it is not held back for ever): ' + reps(s2));
    B[bCorner][4] = 'Totally New Thing'; save();                     // renamed past recognition, last year's Kendall still on it
    r = await sync('--grid', gA, '--grid-jan-may', gB, '--date', '2026-10-28', '--apply');
    ok(r.code === 0 && T('events').size === 7 && J(r).held.some(h => h.name === 'Totally New Thing' && /may be that show renamed/.test(h.why)),
      'a new row carrying the names of a show gone from that weekend is held, not created with last year\'s names: ' + JSON.stringify(J(r).held) + JSON.stringify(J(r).created));
    B[bCorner][4] = 'Corner Market'; B[bSpring][4] = 'Spring Fest Tempe'; save();
    r = await sync('--grid', gA, '--grid-jan-may', gB, '--date', '2026-10-29', '--apply');
    s2 = ev2(spring[0]);
    ok(r.code === 0 && reps(named('Corner Market')[1]) === '' && s2.name === 'Spring Fest Tempe' && reps(s2) === 'Zach,, / ,Zach,',
      'renames do not set last year\'s names loose: the cells stay held back by show, not by name: ' + JSON.stringify([reps(named('Corner Market')[1]), s2.name, reps(s2)]));

    r = await sync('--grid', gA, '--grid-jan-may', gB, '--date', '2027-01-13', '--apply');
    const jan = ev2('2027-jan-show-t2').booths[0].shifts[0].slots;
    ok(r.code === 0 && jan[0].rep === 'Eli' && jan[1].rep === 'Sarah', 'handover morning: what changed in the Jan-May book since its first load comes over (Eli); where the books disagreed that day, the board keeps what it had (Sarah, not Kendall): ' + JSON.stringify(jan) + r.stderr.slice(0, 200));
    combined = JSON.parse(fs.readFileSync(path.join(state, 'sheet-baseline.json'), 'utf8'));
    ok(combined.filter(e => e.id === '2027-jan-show-t2').map(e => e.book).join() === 'jan-may', 'handover: the combined baseline follows the January show to the Jan-May book');
    const fl13 = J(r).flagged;
    ok(fl13.some(f => /Feb Only Show .*only in the Sept-Feb book/.test(f)) && !fl13.some(f => /Border Fest .*only in the Sept-Feb book/.test(f)) && combined.some(e => e.id === '2027-feb-only-t3' && e.book === 'sept-feb') && combined.some(e => e.id === '2027-border-fest-t4' && e.book === 'jan-may'),
      'handover: a show only the Sept-Feb book had is flagged (and stays in the combined baseline); one the Jan-May book takes the same morning is not: ' + JSON.stringify(fl13));
    A[aJan + 1][6] = 'Zach'; save();
    r = await sync('--grid', gA, '--grid-jan-may', gB, '--date', '2027-01-14', '--apply');
    ok(r.code === 0 && ev2('2027-jan-show-t2').booths[0].shifts[0].slots[1].rep === 'Sarah' && J(r).eventsTouched === 0, 'after the handover the Sept-Feb book no longer feeds January');
    ok(!J(r).flagged.some(f => /Feb Only Show/.test(f)), 'a show left behind at the handover is said once');
    ok(ev2('2027-border-fest-t4').booths[0].shifts[0].slots[0].rep === 'Sarah' && J(r).conflicts.some(c => c.id === '2027-border-fest-t4'),
      'a show both sides had, on which the Jan-May book disagrees (Cameron vs the board\'s Sarah), stays a conflict run after run: the Sheet does not quietly win the second time: ' + JSON.stringify(J(r).conflicts));
    r = await sync('--grid', gA, '--grid-jan-may', gB, '--book', 'sept-feb', '--date', '2027-01-14');
    ok(r.code === 0 && J(r).books.length === 1 && J(r).books[0].key === 'sept-feb', '--book runs one book alone');
  });

  // ---- the May-Sept roll-in (Alan, 2026-10-24: "upload also events from this link without names to 2027"): last summer's
  // tab into 2027 once, no names, leaving alone what the board has in 2027 and what the 2026 roll-forward will bring
  await section('sheet-sync: the May-Sept roll-in', async () => {
    const SER = d => Math.round((Date.parse(d + 'T00:00:00Z') - Date.UTC(1899, 11, 30)) / 86400000);
    const G = [], row = o => { const r = new Array(27).fill(null); for (const [i, v] of Object.entries(o)) r[+i] = v; G.push(r); return G.length - 1; };
    row({ 0: ' ' });                                                                              // row 1: blank
    row({ 1: 'Type', 2: 'Status', 4: 'Event Description', 5: 'Elite,Key, Traditional, Pros' });   // row 2: the header
    row({ 1: 'Weekend 05/01' });
    row({ 2: 'Booked', 4: 'May Fair', 5: 'Saturday', 12: '100', 13: SER('2026-05-02'), 14: SER('2026-05-02') });   // the Jan-May load has it
    row({ 4: 'Shift 1', 5: 'Eli' });
    row({ 2: 'promoter declined', 4: 'Valley Fair', 5: 'Friday', 6: 'Saturday', 12: '300' });
    row({ 4: 'Shift 1', 5: 'Sarah', 6: 'Sarah' });
    row({ 1: 'Weekend 06-05' });
    row({ 1: 'Invite Only', 2: 'Booked', 4: 'Maricopa County Summer Home Show', 5: 'Friday', 6: 'Saturday', 7: 'Sunday', 12: '7099.52', 13: SER('2026-06-05'), 14: SER('2026-06-07') });
    row({ 1: 'Booth #301-303', 4: 'Shift 1', 5: 'Foss', 6: 'Foss', 7: 'Foss' });
    row({ 1: 'Booth #421-423', 4: 'Shift 1', 5: 'Eli', 6: 'Eli', 7: 'Eli' });
    row({ 2: 'Prospective', 4: 'Gary Rodeo', 5: 'Friday', 12: '350' });
    row({ 4: 'Booked' });                                                                         // a status typed into a shift label
    row({ 1: 'Weekend 07-03' });
    row({ 2: 'moved to OCT', 4: 'Pine Crafts', 5: 'Saturday', 12: '95' });
    row({ 1: 'Weekend 08-28' });
    row({ 2: 'Booked', 4: 'Corn Fest', 5: 'Saturday', 12: '125' });                               // fall 2026: same weekend a year earlier
    row({ 2: 'Booked', 4: 'County Fair', 5: 'Thursday', 6: 'Friday', 12: '100' });                // fall 2026: on 10/2 (it moved)
    row({ 2: 'Prospective', 4: 'Business Expo', 5: 'Saturday', 12: '100' });                      // not in the fall book
    for (const t of Object.keys(db)) db[t].clear();
    T('settings').set('division', { roster: ['Eli', 'Sarah', 'Foss'] });
    const show = (id, name, weekend, year) => T('events').set(id, { name, weekend, year, startDate: weekend, endDate: weekend, days: ['Saturday'], dates: [weekend], booths: [], status: 'Prospective' });
    show('2027-may-fair-j1', 'May Fair', '2027-04-30', 2027);
    show('2026-corn-fest-r3', 'Corn Fest', '2026-08-28', 2026);
    show('2026-county-fair-r9', 'County Fair', '2026-10-02', 2026);
    const state = path.join(home, 'rollin-state'), outd = path.join(home, 'rollin-out'), gridFile = path.join(home, 'rollin-grid.json');
    fs.mkdirSync(state, { recursive: true }); fs.writeFileSync(gridFile, JSON.stringify(G));
    const roll = (...a) => new Promise(res => execFile(process.execPath, [path.join(REPO, 'scripts/sheet-sync.mjs'), '--roll-in', 'may-sept-2026', '--grid-may-sept-2026', gridFile, '--date', '2026-10-24', '--json', ...a],
      { env: { ...childEnv(), PATH: process.env.PATH, HOME: home, BOARD_SUPABASE_URL: base, BOARD_SERVICE_KEY: 'test', BOARD_STATE_DIR: state, BOARD_OUT_DIR: outd } }, (err, stdout, stderr) => res({ code: err ? err.code : 0, stdout, stderr })));
    const J = x => { try { return JSON.parse(x.stdout); } catch { return {}; } };

    r = await roll();
    ok(r.code === 1 && /run the Jan-May book's first load before/.test(r.stderr) && T('events').size === 3, 'roll-in: refuses before the Jan-May first load (its May duplicates are judged against the board)');
    fs.writeFileSync(path.join(state, 'sheet-baseline-jan-may.json'), '[]');
    r = await roll();
    let ri = J(r);
    ok(r.code === 0 && ri.parsed === 8 && T('events').size === 3, 'roll-in (dry): the header row and the "Booked" label row are not shows; nothing written: ' + JSON.stringify({ code: r.code, parsed: ri.parsed, err: r.stderr.slice(0, 300) }));
    ok(ri.created.map(c => c.name).join() === 'Valley Fair,Maricopa County Summer Home Show,Gary Rodeo,Business Expo' && ri.already.map(c => c.id).join() === '2027-may-fair-j1'
      && ri.withRoll.map(c => c.id).sort().join() === '2026-corn-fest-r3,2026-county-fair-r9' && ri.skipped.map(c => c.name).join() === 'Pine Crafts',
      'roll-in: new shows made; the board\'s 2027 May show left alone; the fall book\'s shows (same weekend, or moved) left to the 2026 roll-forward; "moved to OCT" skipped: ' + JSON.stringify({ created: ri.created.map(c => c.name), already: ri.already, withRoll: ri.withRoll, skipped: ri.skipped }));
    r = await roll('--apply');
    ri = J(r);
    const made = name => [...T('events').values()].find(d => d.name === name);
    const msh = made('Maricopa County Summer Home Show'), vf = made('Valley Fair');
    ok(r.code === 0 && ri.readBack && ri.readBack.ok === 4 && T('events').size === 7, 'roll-in --apply: four shows written and read back: ' + JSON.stringify({ code: r.code, readBack: ri.readBack, err: r.stderr.slice(0, 300) }));
    ok(msh && msh.year === 2027 && msh.weekend === '2027-06-04' && msh.startDate === '2027-06-04' && msh.datesEstimated === true && msh.tier === 'Elite' && msh.status === 'Prospective'
      && msh.booths.every(b => b.shifts.every(s => s.slots.every(sl => !sl.rep))), 'roll-in: last summer\'s row is a 2027 show on its Friday, estimated, Elite by the Maricopa rule, Prospective, no names: ' + JSON.stringify(msh && [msh.weekend, msh.startDate, msh.tier, msh.status]));
    ok(vf && vf.status === 'Cancelled' && vf.dead === true && made('Business Expo').weekend === '2027-08-27', 'roll-in: "promoter declined" is Cancelled; a show the fall book does not have is made on its own weekend');
    ok(msh && msh.booths.map(b => `${b.label}/${b.rolledLabel}/${b.rolledLabelYear}`).join() === 'Booth #301-303/Booth #301-303/2026,Booth #421-423/Booth #421-423/2026',
      'roll-in: the Maricopa show\'s booth names (column B) come over as 2026\'s spots: ' + JSON.stringify(msh && msh.booths.map(b => [b.label, b.rolledLabel, b.rolledLabelYear])));
    ok(vf && vf.booths.every(b => !('rolledLabel' in b)), 'roll-in: a show that is not Maricopa gets no spot tag');
    ok(fs.existsSync(path.join(state, 'roll-in-may-sept-2026.json')) && JSON.parse(fs.readFileSync(path.join(state, 'roll-in-may-sept-2026.json'), 'utf8')).created.length === 4, 'roll-in: what it made is recorded in state/');
    r = await roll('--apply');
    ok(r.code === 1 && /already ran/.test(r.stderr) && T('events').size === 7, 'roll-in runs once: a second refuses');
  });

  // ---- tier rules (Alan, 2026-09-24: Maricopa is Elite, always, except the Maricopa County Fair)
  await section('tier rules', async () => {
    const { ruleTier, tierOf } = await import(path.join(REPO, 'scripts/lib/match.mjs'));
    const R = JSON.parse(fs.readFileSync(path.join(REPO, 'config', 'event-check.json'), 'utf8')).tierRules;
    ok(ruleTier('Maricopa County Home & Garden Show', R) === 'Elite' && ruleTier('Maricopa County Fair', R) === null && ruleTier('Maricopa County Fair & Rodeo', R) === null
      && ruleTier('Queen Creek Family Market', R) === null && ruleTier('Maricopan Days', R) === null, 'tier rules: every Maricopa show is Elite except the Maricopa County Fair (whole words only)');
    ok(tierOf({ name: 'Maricopa County Home & Garden Show', tier: 'Traditional' }, R) === 'Elite' && tierOf({ name: 'Maricopa County Fair', tier: 'Key' }, R) === 'Key' && tierOf({ name: 'Corn Fest', tier: 'Traditional' }, R) === 'Traditional',
      'tier rules: a rule wins over the tag on the board; without one the tag stands');
    const PS = await import(path.join(REPO, 'scripts/parse-sheet.mjs'));
    const G = [], row = o => { const r = new Array(27).fill(null); for (const [i, v] of Object.entries(o)) r[+i] = v; G.push(r); };
    const SER = d => Math.round((Date.parse(d + 'T00:00:00Z') - Date.UTC(1899, 11, 30)) / 86400000);
    row({ 2: 'Status', 4: 'header' });
    row({ 1: 'Weekend 09-18' });
    row({ 2: 'Booked', 4: 'Maricopa County Home & Garden Show', 5: 'Saturday', 6: 'Sunday', 12: '100', 13: SER('2026-09-19'), 14: SER('2026-09-20'), 15: 'Phoenix, AZ' });
    row({ 4: 'Shift 1', 5: 'Eli', 6: 'Sarah' });
    row({ 2: 'Booked', 4: 'Maricopa County Fair', 5: 'Saturday', 6: 'Sunday', 12: '100', 13: SER('2026-09-19'), 14: SER('2026-09-20'), 15: 'Phoenix, AZ' });
    row({ 4: 'Shift 1', 5: 'Cameron', 6: '' });
    for (const t of Object.keys(db)) db[t].clear();
    T('settings').set('division', { roster: ['Cameron', 'Eli', 'Sarah', 'Kendall'] });
    const state = path.join(home, 'tier-state'), outd = path.join(home, 'tier-out');
    fs.mkdirSync(state, { recursive: true }); fs.writeFileSync(path.join(state, 'sheet-baseline.json'), '[]');
    const gridFile = path.join(home, 'tier-grid.json'); fs.writeFileSync(gridFile, JSON.stringify(G));
    const vcFile = path.join(home, 'tier-vc.json'); fs.writeFileSync(vcFile, JSON.stringify({ rows: [] }));
    r = await new Promise(res => execFile(process.execPath, [path.join(REPO, 'scripts/sheet-sync.mjs'), '--grid', gridFile, '--vc', vcFile, '--date', '2026-08-01', '--json', '--apply'],
      { env: { ...childEnv(), PATH: process.env.PATH, HOME: home, BOARD_SUPABASE_URL: base, BOARD_SERVICE_KEY: 'test', BOARD_STATE_DIR: state, BOARD_OUT_DIR: outd } }, (err, stdout, stderr) => res({ code: err ? err.code : 0, stdout, stderr })));
    const made = [...T('events').values()];
    const mc = made.find(e => e.name === 'Maricopa County Home & Garden Show'), fair = made.find(e => e.name === 'Maricopa County Fair');
    ok(r.code === 0 && mc && mc.tier === 'Elite' && fair && fair.tier === 'Traditional', 'sheet-sync: a new Maricopa show is created Elite; the Maricopa County Fair is not: ' + JSON.stringify({ code: r.code, tiers: made.map(e => [e.name, e.tier]), err: r.stderr.slice(0, 200) }));
  });

  // ---- lib/is-main.mjs: "am I the script that was started?" must not depend on how the path was spelled. A Mac's
  // temp folder is reached through a link (/var -> /private/var) and node gives a module its real path, so comparing
  // the two as text made a script started from a staged copy exit 0 having done nothing: the listener's tests failed
  // on the mini from 2026-09-28 to 2026-10-06 and passed on Linux. The link here is made on purpose, so this is
  // checked on any machine.
  await section('lib/is-main.mjs', async () => {
    const { isMain } = await import(path.join(REPO, 'scripts/lib/is-main.mjs'));
    const dir = path.join(home, 'is main'), linked = path.join(home, 'is-main-link');          // a space in the name, and a link to it
    fs.mkdirSync(path.join(dir, 'lib'), { recursive: true }); fs.symlinkSync(dir, linked);
    fs.copyFileSync(path.join(REPO, 'scripts/lib/is-main.mjs'), path.join(dir, 'lib', 'is-main.mjs'));
    fs.writeFileSync(path.join(dir, 'probe.mjs'), "import { isMain } from './lib/is-main.mjs';\nif (isMain(import.meta.url)) console.log('ran');\nexport const loaded = true;\n");
    fs.writeFileSync(path.join(dir, 'importer.mjs'), "import { loaded } from './probe.mjs';\nconsole.log('imported ' + loaded);\n");
    const node = (file, cwd) => new Promise(res => execFile(process.execPath, [file], { cwd }, (err, stdout, stderr) => res({ code: err ? err.code : 0, stdout, stderr })));
    r = await node(path.join(dir, 'probe.mjs')); ok(r.stdout === 'ran\n', 'is-main: started by its full path, a space in a folder name, it runs: ' + r.stdout + r.stderr);
    r = await node(path.join(linked, 'probe.mjs')); ok(r.stdout === 'ran\n', 'is-main: started through a link, it runs: ' + r.stdout + r.stderr);
    r = await node('probe.mjs', linked); ok(r.stdout === 'ran\n', 'is-main: started by a relative path from a linked folder, it runs: ' + r.stdout + r.stderr);
    r = await node(path.join(linked, 'importer.mjs')); ok(r.stdout === 'imported true\n', 'is-main: imported by another script, it does not run: ' + r.stdout + r.stderr);
    ok(isMain(import.meta.url) === true && isMain(import.meta.url, '') === false && isMain(import.meta.url, path.join(REPO, 'scripts/board.mjs')) === false, 'is-main: true for the file node started, false for any other and when nothing was started from a file');
    const byHand = fs.readdirSync(path.join(REPO, 'scripts')).filter(f => f.endsWith('.mjs') && /import\.meta\.url\s*===?/.test(fs.readFileSync(path.join(REPO, 'scripts', f), 'utf8')));
    ok(byHand.length === 0, 'is-main: no script compares import.meta.url to a path by hand: ' + byHand.join(', '));
  });

  // ---- Sync from the Sheet (2026-09-28): the no-VC date hold, the lock, the record, the button's listener
  await section('Sync from the Sheet: the lock, the record, the listener, the hourly sync', async () => {
    const S = await import(path.join(REPO, 'scripts/sheet-sync.mjs'));
    const PS = await import(path.join(REPO, 'scripts/parse-sheet.mjs'));
    const resolve = PS.makeRepResolver(['Cameron', 'Sarah']);
    const ev = (extra = {}) => ({ name: 'Corn Fest', weekend: '2026-09-04', startDate: '2026-09-05', endDate: '2026-09-06', days: ['Saturday', 'Sunday'], dates: ['2026-09-05', '2026-09-06'],
      booths: [{ label: '', days: ['Saturday', 'Sunday'], dates: ['2026-09-05', '2026-09-06'], shifts: [{ label: 'Shift 1', slots: [{ rep: 'Cameron', ft: [] }, { rep: '', ft: [] }] }] }], ...extra });
    const moved = ev({ startDate: '2026-09-06', endDate: '2026-09-06' });
    let p = S.planEvent({ base: ev(), sheet: moved, board: ev({ vcNumber: '00300001', vcStatus: 'Booked' }), resolve, vcRow: null, today: '2026-08-01', noVcPull: true });
    ok(!('startDate' in p.patch) && p.held.length === 1 && /no VC pull/.test(p.held[0]), 'sync, no VC pull: a date moved on a show VC has a record for is held for the Wednesday run');
    p = S.planEvent({ base: ev(), sheet: moved, board: ev({ vcNumber: '', vcStatus: '' }), resolve, vcRow: null, today: '2026-08-01', noVcPull: true });
    ok(p.patch.startDate === '2026-09-06' && !p.held.length, 'sync, no VC pull: a date move on a show VC has no record for is carried');
    p = S.planEvent({ base: ev(), sheet: moved, board: ev({ vcNumber: '00092192', vcStatus: 'Booked' }), resolve, vcRow: null, today: '2026-08-01', noVcPull: true });
    ok(p.patch.startDate === '2026-09-06', 'sync, no VC pull: the placeholder record holds no date');
    const sum = S.syncSummary({ date: '2026-08-01', wrote: true, eventsTouched: 1, slotChanges: 1, applied: Array.from({ length: 50 }, (_, i) => ({ id: 'x' + i, name: 'E' + i, weekend: '2026-09-04', changes: ['a'] })),
      created: [{ id: 'n', name: 'New', weekend: '2026-09-04', staffed: 2, status: 'Booking Request Needed', phone: '(928) 555-0100' }], held: [], conflicts: [], flagged: [], unresolved: [], duplicates: [] });
    ok(sum.applied.length === 40 && sum.counts.applied === 50 && !JSON.stringify(sum).includes('555-0100') && !('id' in sum.created[0]), 'sync record: lists are capped (counts say how many), and nothing but names, weekends and changes goes on it');

    // a small Sheet, a baseline, a board: then the listener, run the way launchd runs it, from a staged copy
    const G = [], row = o => { const r = new Array(27).fill(null); for (const [i, v] of Object.entries(o)) r[+i] = v; G.push(r); };
    const SER = d => Math.round((Date.parse(d + 'T00:00:00Z') - Date.UTC(1899, 11, 30)) / 86400000);
    row({ 2: 'Status', 4: 'header' });
    row({ 1: 'Weekend 09-04' });
    row({ 2: 'Booked', 4: 'Corn Fest', 5: 'Saturday', 6: 'Sunday', 12: '100', 13: SER('2026-09-05'), 14: SER('2026-09-06'), 15: 'Phoenix, AZ' });
    row({ 4: 'Shift 1', 5: 'Cameron', 6: '' });
    const { events: baseEvents } = PS.parseAll(JSON.parse(JSON.stringify(G)), { seasonYear: 2026 });
    const baseline = [{ ...baseEvents[0], id: '2026-corn-fest-b1' }];
    for (const t of Object.keys(db)) db[t].clear();
    { const { id, ...d } = baseline[0]; T('events').set(id, { ...JSON.parse(JSON.stringify(d)), year: 2026, vcNumber: '', vcStatus: '' }); }
    T('settings').set('division', { roster: ['Cameron', 'Sarah'] });
    G[3][6] = 'Sarah';                                              // the team adds a rep on the Sheet
    const state = path.join(home, 'btn-state'), outd = path.join(home, 'btn-out');
    fs.mkdirSync(state, { recursive: true }); fs.writeFileSync(path.join(state, 'sheet-baseline.json'), JSON.stringify(baseline));
    const gridFile = path.join(home, 'btn-grid.json'); fs.writeFileSync(gridFile, JSON.stringify(G));
    const stage2 = path.join(home, 'stage-sync');
    fs.cpSync(path.join(REPO, 'scripts'), path.join(stage2, 'scripts'), { recursive: true });
    fs.cpSync(path.join(REPO, 'config'), path.join(stage2, 'config'), { recursive: true });
    const stageCfg = path.join(stage2, 'config', 'event-check.json');
    const setAuto = auto => { const c = JSON.parse(fs.readFileSync(stageCfg, 'utf8')); c.sync.auto = auto; fs.writeFileSync(stageCfg, JSON.stringify(c)); };
    setAuto(null);                                                  // the button first; the hourly sync has its own tests below
    const setSync = patch => { const c = JSON.parse(fs.readFileSync(stageCfg, 'utf8')); Object.assign(c.sync, patch); fs.writeFileSync(stageCfg, JSON.stringify(c)); };
    const setWatch = patch => setSync({ watch: { ...JSON.parse(fs.readFileSync(stageCfg, 'utf8')).sync.watch, ...patch } });
    setWatch({ retrySeconds: 0 });                                  // a failed read is tried again at once here; the real wait is in config
    const env = { ...childEnv(), PATH: process.env.PATH, HOME: home, BOARD_SUPABASE_URL: base, BOARD_SERVICE_KEY: 'test', BOARD_STATE_DIR: state, BOARD_OUT_DIR: outd, BOARD_SYNC_LOCK_WAIT_MS: '0' };
    const listen = (grid = gridFile) => new Promise(res => execFile(process.execPath, [path.join(stage2, 'scripts/sync-requests.mjs'), '--', '--grid', grid, '--date', '2026-08-01'],
      { env }, (err, stdout, stderr) => res({ code: err ? err.code : 0, stdout, stderr })));
    const ring = (extra = {}) => { const id = ++flatId; T('sheet_syncs').set(id, { id, requested_at: new Date().toISOString(), requested_by: 'matt@example.com', status: 'pending', started_at: null, finished_at: null, result: null, ...extra }); return id; };
    const rowOf = id => T('sheet_syncs').get(id);

    // "prints nothing, writes nothing" is also what a listener that never started looks like (2026-09-28 to 10-06,
    // lib/is-main.mjs), so the one read is counted: silence only passes when it really asked the board.
    let reads = flatReads;
    r = await listen();
    ok(r.code === 0 && r.stdout === '' && r.stderr === '' && T('sheet_syncs').size === 0 && flatReads - reads === 1, `listener: nobody pressed Sync, so it reads once (${flatReads - reads}), prints nothing, writes nothing: ` + r.stdout + r.stderr);

    fs.writeFileSync(path.join(stage2, 'PAUSED'), '');
    const a = ring(); reads = flatReads;
    r = await listen();
    ok(r.code === 0 && rowOf(a).status === 'pending' && T('events').get('2026-corn-fest-b1').booths[0].shifts[0].slots[1].rep === '' && flatReads === reads, 'listener: PAUSED leaves the request waiting and the board alone (not even a read)');
    fs.rmSync(path.join(stage2, 'PAUSED'));

    fs.writeFileSync(path.join(state, 'sheet-sync.lock'), JSON.stringify({ pid: process.pid, at: new Date().toISOString() }));
    r = await listen();
    ok(r.code === 0 && rowOf(a).status === 'pending' && rowOf(a).started_at === null && /another sync was running/.test(r.stdout), 'listener: while another sync holds the lock, the request goes back to waiting: ' + r.stdout + r.stderr);
    fs.writeFileSync(path.join(state, 'sheet-sync.lock'), JSON.stringify({ pid: 999999, at: new Date().toISOString() }));   // a sync that died

    const b = ring();
    r = await listen();
    const ra = rowOf(a), rb = rowOf(b);
    ok(r.code === 0 && ra.status === 'done' && rb.status === 'done' && ra.result.eventsTouched === 1 && ra.result.slotChanges === 1 && ra.result.noVcPull === true,
      'listener: two presses are one sync, and both rows get its result: ' + JSON.stringify([ra.status, rb.status, ra.result]) + r.stderr.slice(0, 300));
    ok(T('events').get('2026-corn-fest-b1').booths[0].shifts[0].slots[1].rep === 'Sarah', 'listener: the Sheet\'s new rep is on the board');
    ok(actors.has('service:sheet-sync:button'), 'listener: the changelog says the button did it: ' + [...actors].join(', '));
    ok(T('sheet_syncs').size === 2 && fs.existsSync(path.join(outd, 'reports', `sheet-sync-2026-08-01-req${a}.json`)), 'listener: no extra record row, and the report is named for the request (the Wednesday report is not overwritten)');
    ok(!fs.existsSync(path.join(state, 'sheet-sync.lock')), 'listener: a lock left by a dead sync is taken over, then released');
    ok(new RegExp(`requests ${a},${b} \\(matt@example\\.com\\): written, 1 event\\(s\\), 1 shift change`).test(r.stdout), 'listener: one log line per sync, naming who asked: ' + r.stdout);

    const c = ring();
    r = await listen(path.join(home, 'no-such-grid.json'));
    ok(r.code === 0 && rowOf(c).status === 'failed' && /no-such-grid/.test(rowOf(c).result.error), 'listener: a sync that fails marks the request failed, with the reason: ' + JSON.stringify(rowOf(c)));

    const d = ring({ status: 'running', started_at: new Date(Date.now() - 20 * 60000).toISOString() });
    r = await listen();
    ok(r.code === 0 && rowOf(d).status === 'failed' && /interrupted/.test(rowOf(d).result.error), 'listener: a request left running by a restart is marked failed, not left spinning on the page');

    const e1 = ring({ status: 'running', started_at: new Date().toISOString() }), e2 = ring();
    r = await listen();
    ok(r.code === 0 && rowOf(e2).status === 'pending', 'listener: while a sync is under way, a new press waits for the next look');
    T('sheet_syncs').delete(e1);

    // Until 2026-11-13 every run that could not read the board exited 1, so a one-run blip was an incident for the mini's job watcher.
    // Now the first failed runs exit 0 (still logged once) and only failuresBeforeExit (4) in a row exit 1.
    const down = () => new Promise(res => execFile(process.execPath, [path.join(stage2, 'scripts/sync-requests.mjs')], { env: { ...env, BOARD_SUPABASE_URL: 'http://127.0.0.1:9' } }, (err, stdout, stderr) => res({ code: err ? err.code : 0, stdout, stderr })));
    r = await down();
    const r2 = await down();
    ok(/sync-requests:/.test(r.stderr) && r2.stderr === '', 'listener: the board unreachable is said once, not every 30 seconds: ' + r.stderr + '|' + r2.stderr);
    ok(r.code === 0 && r2.code === 0, `listener: one or two runs that cannot read the board are a blip, not a failed run (exit ${r.code}, ${r2.code})`);
    const r3 = await down(), r4 = await down(), r5 = await down();
    ok(r3.code === 0 && r4.code === 1 && /4 runs in a row could not read the board \(fetch failed\)/.test(r4.stderr) && r5.code === 1 && r5.stderr === '',
      `listener: the fourth run in a row that cannot read the board, and each one after, exits non-zero, and says so once: ${[r3.code, r4.code, r5.code]} ${r4.stderr}|${r5.stderr}`);
    r = await listen();
    ok(r.code === 0 && /reachable again/.test(r.stdout), 'listener: and it says when the board is back');
    r = await down();
    ok(r.code === 0 && /sync-requests:/.test(r.stderr), 'listener: once the board has been read again the count starts over: ' + r.code + r.stderr);
    r = await listen();
    ok(r.code === 0 && /reachable again/.test(r.stdout), 'listener: back again');
    // a read that fails once is tried once more (a write never is); a read that fails twice is the failure above
    flatDrop = 1;
    r = await listen();
    ok(r.code === 0 && r.stdout === '' && r.stderr === '' && flatDrop === 0 && !fs.existsSync(path.join(state, 'sync-requests.error')), 'listener: one dropped read is tried again and nothing is said: ' + r.stdout + r.stderr);
    flatDrop = 2;
    r = await listen();
    ok(r.code === 0 && /sync-requests: GET sheet_syncs -> 503/.test(r.stderr) && flatDrop === 0, 'listener: a read that fails twice in one run is given up on, said once, and is still only a blip: ' + r.code + r.stderr);
    r = await listen();
    ok(r.code === 0 && /reachable again/.test(r.stdout), 'listener: and the next run is fine');

    // ---- the hourly sync (Alan, 2026-09-28): on from config sync.auto.from, 7am-9pm Phoenix, an hour after the last run
    const SR = await import(path.join(REPO, 'scripts/sync-requests.mjs'));
    const AUTO = JSON.parse(fs.readFileSync(path.join(REPO, 'config', 'event-check.json'), 'utf8')).sync.auto;
    ok(AUTO && AUTO.from === '2026-10-15' && AUTO.everyMinutes === 60 && JSON.stringify(AUTO.hours) === '[7,21]', 'hourly sync: configured to start 2026-10-15, hourly, 7am-9pm');
    const at = s => Date.parse(s), ago = (s, min) => new Date(at(s) - min * 60000).toISOString();
    ok(JSON.stringify(SR.phoenix(at('2026-10-20T14:30:00Z'))) === '{"date":"2026-10-20","hour":7}' && SR.phoenix(at('2026-10-16T03:30:00Z')).date === '2026-10-15', 'hourly sync: Phoenix date and hour (UTC-7, no daylight saving)');
    const why = (now, last = null, auto = AUTO) => SR.autoWhyNot({ auto, last, now: at(now) });
    ok(why('2026-10-14T20:00:00Z') === 'off until 2026-10-15' && why('2026-10-15T13:59:00Z') === 'outside hours' && why('2026-10-15T14:00:00Z') === '' && why('2026-10-16T04:00:00Z') === 'outside hours',
      'hourly sync: nothing before the start date, nothing before 7am or from 9pm, due at 7am on the first day');
    ok(why('2026-10-20T18:00:00Z', { status: 'done', finished_at: ago('2026-10-20T18:00:00Z', 30) }) === 'synced recently' && why('2026-10-20T18:00:00Z', { status: 'failed', finished_at: ago('2026-10-20T18:00:00Z', 61) }) === '',
      'hourly sync: not within an hour of the last run (a button press counts), and a failed run is retried an hour later');
    ok(/paused/.test(why('2026-10-20T18:00:00Z', { status: 'stopped', finished_at: ago('2026-10-20T18:00:00Z', 300) })) && why('2026-10-20T18:00:00Z', null, null) === 'off' && why('2026-10-20T18:00:00Z', null, { from: null }) === 'off',
      'hourly sync: a run that stopped pauses it until a sync gets through; null turns it off');

    T('sheet_syncs').clear();
    setAuto({ from: '2000-01-01', everyMinutes: 60, hours: [0, 24] });   // any hour: the clock of the day the tests run must not matter
    G[3][5] = '';                                                   // on the Sheet, Cameron comes off Saturday
    fs.writeFileSync(gridFile, JSON.stringify(G));
    r = await listen();
    let autos = [...T('sheet_syncs').values()];
    ok(r.code === 0 && autos.length === 1 && autos[0].requested_by === 'service:sheet-sync:auto' && autos[0].status === 'done' && autos[0].result.eventsTouched === 1 && /hourly sync: written, 1 event/.test(r.stdout),
      'hourly sync: with nobody pressing, it runs by itself, records itself, and logs one line: ' + r.stdout + r.stderr.slice(0, 200) + JSON.stringify(autos.map(x => [x.requested_by, x.status])));
    ok(T('events').get('2026-corn-fest-b1').booths[0].shifts[0].slots[0].rep === '' && actors.has('service:sheet-sync:auto'), 'hourly sync: the Sheet\'s change is on the board, and the changelog says the hourly sync did it');
    r = await listen();
    ok(r.code === 0 && r.stdout === '' && T('sheet_syncs').size === 1, 'hourly sync: not again within the hour');
    autos[0].finished_at = new Date(Date.now() - 2 * 3600000).toISOString();
    r = await listen();
    autos = [...T('sheet_syncs').values()];
    ok(r.code === 0 && autos.length === 2 && autos[1].status === 'done' && autos[1].result.eventsTouched === 0, 'hourly sync: an hour later it runs again (already up to date)');
    autos[1].status = 'stopped'; autos[1].finished_at = new Date(Date.now() - 2 * 3600000).toISOString();
    r = await listen();
    ok(r.code === 0 && T('sheet_syncs').size === 2, 'hourly sync: after a run that stopped, it waits for a person');
    const p1 = ring();
    r = await listen();
    ok(r.code === 0 && rowOf(p1).status === 'done' && T('sheet_syncs').size === 3, 'hourly sync: a press still goes through while it is paused, and that sync is the only run');
    r = await listen();
    ok(r.code === 0 && T('sheet_syncs').size === 3, 'hourly sync: the press counts as the latest sync, so the hour starts over');

    // ---- what the listener says to Alan (2026-11-13). slackroom's node door is stood in for at the path the
    // listener loads it from (HOME is the tests' temp folder): it records every post, and refuses them while a
    // `node-down` file sits beside it. Nothing here can reach Slack.
    const roomJs = path.join(home, 'ai-system', 'lib', 'slackroom'), roomLog = path.join(roomJs, 'node-posts.jsonl'), roomDown = path.join(roomJs, 'node-down');
    fs.mkdirSync(roomJs, { recursive: true });
    fs.writeFileSync(path.join(roomJs, 'slackroom.js'), [
      "const fs = require('fs'), path = require('path');",
      "exports.post = (route, text) => { const ok = !fs.existsSync(path.join(__dirname, 'node-down'));",
      "  fs.appendFileSync(path.join(__dirname, 'node-posts.jsonl'), JSON.stringify({ route, text, ok }) + '\\n');",
      "  return ok ? { ok: true, via: 'route' } : { ok: false, via: null, error: 'channel_not_found' }; };", ''].join('\n'));
    const posts = () => (fs.existsSync(roomLog) ? fs.readFileSync(roomLog, 'utf8').trim().split('\n').filter(Boolean).map(l => JSON.parse(l)) : []);
    const memFile = path.join(state, 'sync-requests.watch.json'), memory = () => JSON.parse(fs.readFileSync(memFile, 'utf8'));
    const later = () => { const m = memory(); m.unsent.forEach(u => { u.next = 0; }); fs.writeFileSync(memFile, JSON.stringify(m), { mode: 0o600 }); };   // "ten minutes on": an unsent alert is due again
    const sheet = sat => { G[3][5] = sat; fs.writeFileSync(gridFile, JSON.stringify(G)); };

    // a guard stops a sync: one alert, once
    sheet('Cameron'); setSync({ maxEventsTouched: 0 });            // one show would change and the limit is none: over the limits
    const s1 = ring();
    r = await listen();
    let got = posts();
    ok(r.code === 0 && rowOf(s1).status === 'stopped' && got.length === 1 && got[0].route === 'rsd.alerts', 'listener: a sync that stops is one alert in #rsd-alerts through slackroom: ' + JSON.stringify(got).slice(0, 300) + r.stdout + r.stderr);
    ok(got.length === 1 && /sync stopped and changed nothing \(the Sync button\)/.test(got[0].text) && /over the limits: .*1 events would change \(limit 0\)/.test(got[0].text) && /hourly sync is now paused until a sync gets through/.test(got[0].text)
      && got[0].text.includes(`out/reports/sheet-sync-2026-08-01-req${s1}.md`), 'listener: the alert says it stopped, why in the guard\'s own words, that the hourly sync is paused, and where the refused plan is: ' + (got[0] || {}).text);
    ok(got.length === 1 && !/matt@example\.com/.test(got[0].text) && /alert sent: /.test(r.stdout), 'listener: the alert names nobody who pressed the button, and the log says it went: ' + r.stdout);
    ok((fs.statSync(memFile).mode & 0o777) === 0o600 && memory().stop.kind === 'over the limits' && memory().unsent.length === 0, 'listener: what it has said is kept in state, mode 600: ' + JSON.stringify(memory()));
    const s2 = ring();
    r = await listen();
    ok(r.code === 0 && rowOf(s2).status === 'stopped' && posts().length === 1, 'listener: pressing Sync into the same stop is not a second alert');
    r = await listen();
    ok(r.code === 0 && r.stdout === '' && posts().length === 1 && T('sheet_syncs').size === 5, 'listener: with the hourly sync paused by the stop, the next looks say nothing more: ' + r.stdout);

    // a sync gets through again: said once
    setSync({ maxEventsTouched: 40 });
    const s3 = ring();
    r = await listen();
    got = posts();
    ok(r.code === 0 && rowOf(s3).status === 'done' && got.length === 2 && /syncing from the Sheet again/.test(got[1].text) && /The stop is cleared and the hourly sync is running again/.test(got[1].text) && !/AUTOMATION FAILURE/.test(got[1].text),
      'listener: when a sync gets through after a stop, it says so once: ' + JSON.stringify(got.slice(1)));
    r = await listen();
    ok(r.code === 0 && r.stdout === '' && posts().length === 2 && memory().stop === null, 'listener: and then it is quiet again: ' + r.stdout);

    // an alert Slack will not take: kept, offered again later (not every 30 seconds), and a failed run after four tries
    fs.writeFileSync(roomDown, '');
    sheet(''); setSync({ maxEventsTouched: 0 });
    const s4 = ring();
    r = await listen();
    ok(r.code === 0 && rowOf(s4).status === 'stopped' && /ALERT NOT SENT \(channel_not_found\); kept/.test(r.stdout) && memory().unsent.length === 1 && posts().length === 3, 'listener: an alert Slack refuses is kept, and the log says so: ' + r.stdout);
    r = await listen();
    ok(r.code === 0 && r.stdout === '' && posts().length === 3, 'listener: it is not offered again 30 seconds later: ' + r.stdout);
    later(); r = await listen(); later(); const t3 = await listen(); later(); const t4 = await listen(); const t5 = await listen();
    ok(r.code === 0 && t3.code === 0 && t4.code === 1 && t5.code === 1 && posts().length === 6 && memory().unsent[0].tries === 4 && (r.stdout + t3.stdout + t4.stdout + t5.stdout) === '',
      `listener: offered again each time it is due, and still unsent after four tries the run ends non-zero (not a silent miss): ${[r.code, t3.code, t4.code, t5.code]} ${posts().length} ${JSON.stringify(memory().unsent.map(u => u.tries))}`);
    fs.rmSync(roomDown); later();
    r = await listen();
    got = posts();
    ok(r.code === 0 && /alert sent: /.test(r.stdout) && memory().unsent.length === 0 && got.length === 7 && got[6].ok && /over the limits/.test(got[6].text), 'listener: and it goes out, once, when Slack takes it: ' + r.stdout);

    // nothing through for too long while the board cannot be read (quietHours is 0 here: a test cannot wait three hours)
    setWatch({ quietHours: 0 });
    r = await down();
    const q2 = await down();
    got = posts();
    ok(r.code === 0 && q2.code === 0 && got.length === 8 && /no Sheet -> board sync has got through/.test(got[7].text) && /The mini cannot read the board \(fetch failed\)/.test(got[7].text) && /AUTOMATION FAILURE/.test(got[7].text),
      'listener: no sync through for too long is said once, with why: ' + JSON.stringify(got.slice(7)));
    // PAUSED is the kill switch for this too: with it down nothing is counted and nothing is said
    setSync({ maxEventsTouched: 40 }); setWatch({ quietHours: 3 });
    fs.writeFileSync(path.join(stage2, 'PAUSED'), '');
    const frozen = JSON.stringify(memory());
    r = await down();
    ok(r.code === 0 && r.stdout === '' && r.stderr === '' && posts().length === 8 && JSON.stringify(memory()) === frozen, 'listener: PAUSED silences the alerts and the counting too: ' + r.stdout + r.stderr);
    fs.rmSync(path.join(stage2, 'PAUSED'));
    const s5 = ring();
    r = await listen();
    got = posts();
    ok(r.code === 0 && rowOf(s5).status === 'done' && got.length === 9 && /syncing from the Sheet again/.test(got[8].text) && /, the first since \d/.test(got[8].text) && /The stop is cleared/.test(got[8].text)
      && memory().quiet === null && memory().stop === null && memory().fails === 0, 'listener: and when a sync gets through again it says so, once, and starts clean: ' + JSON.stringify(got.slice(8)) + r.stdout);
    r = await listen();
    ok(r.code === 0 && posts().length === 9, 'listener: nothing more after that');
  });

  // ---- the listener's rules for what it says, with the clock in the tests' hands (2026-11-13)
  await section('Sync listener: when it speaks (a stop, three quiet hours, back again), and when it does not', async () => {
    const SR = await import(path.join(REPO, 'scripts/sync-requests.mjs'));
    const SYNC = JSON.parse(fs.readFileSync(path.join(REPO, 'config', 'event-check.json'), 'utf8')).sync;
    ok(JSON.stringify(SYNC.watch) === '{"quietHours":3,"retrySeconds":5,"failuresBeforeExit":4,"alertRetryMinutes":10}' && typeof SYNC._watch === 'string', 'watch: its numbers sit beside the other sync settings: ' + JSON.stringify(SYNC.watch));
    ok(JSON.stringify(SR.watchSettings({})) === JSON.stringify(SYNC.watch) && SR.watchSettings({ watch: { quietHours: 5 } }).quietHours === 5 && SR.watchSettings({ watch: { quietHours: 5 } }).retrySeconds === 5, 'watch: without a setting the code uses the same numbers; a setting wins');
    const at = iso => Date.parse(iso);                             // Phoenix is UTC-7: 16:00Z is 9:00 AM
    const step = (st, seen, now) => SR.watch({ st, seen: { sync: null, last: undefined, error: null, ...seen }, now: at(now), sync: SYNC });
    const DRIFT = 'parser drift: the header row is not where it was. Nothing written. Fix parse-sheet.mjs (or the column map) first.';
    const stopped = (via, reason) => ({ sync: { status: 'stopped', via, reason, report: 'out/reports/sheet-sync-2026-11-16-auto.md' } });
    ok(SR.stopKind(DRIFT) === 'parser drift' && SR.stopKind('over the limits: 57 events would change (limit 40). Nothing written.') === 'over the limits' && SR.stopKind('') === 'stopped', 'watch: a stop is known by its guard, not by its numbers');
    ok(SR.clock(at('2026-11-16T16:02:00Z'), at('2026-11-16T19:00:00Z')) === '9:02 AM' && SR.clock(at('2026-11-17T03:30:00Z'), at('2026-11-17T17:00:00Z')) === 'Nov 16, 8:30 PM', 'watch: times are said in Phoenix, with the day when it is not today');
    ok(SR.windowStart(at('2026-11-17T03:30:00Z'), SYNC.auto) === at('2026-11-16T14:00:00Z') && SR.windowStart(at('2026-11-17T17:00:00Z'), SYNC.auto) === at('2026-11-17T14:00:00Z'), 'watch: the hourly window opens at 7am Phoenix');

    // a morning: synced at 8:00, the 9:00 hourly sync is stopped by a guard
    let m = { since: at('2026-11-10T14:00:00Z'), done: at('2026-11-16T15:00:03Z') };
    let x = step(m, { last: { status: 'done', finished_at: '2026-11-16T15:00:03Z' } }, '2026-11-16T15:30:00Z');
    ok(x.say.length === 0 && x.st.unsent.length === 0, 'watch: an ordinary look says nothing');
    x = step(x.st, stopped('auto', DRIFT), '2026-11-16T16:00:05Z');
    ok(x.say.length === 1 && /AUTOMATION FAILURE — rsd-show-shift-board sync: a Sheet -> board sync stopped and changed nothing \(the hourly sync\)/.test(x.say[0]) && x.say[0].includes(DRIFT) && /paused until a sync gets through, so a person has to look first/.test(x.say[0])
      && x.say[0].includes('out/reports/sheet-sync-2026-11-16-auto.md') && x.st.stop.kind === 'parser drift' && x.st.unsent.length === 1, 'watch: a stop is one alert: that it stopped, why, that the hourly sync is paused, where the plan is: ' + x.say[0]);
    ok(!/logs\/sync-requests\.log|rsd-show-shift-board tick/.test(x.say[0]), 'watch: the alert names neither the job\'s log nor the tick, so the mini\'s job watcher does not take a guard\'s stop for a broken job');
    let y = step(x.st, { last: { status: 'stopped', finished_at: '2026-11-16T16:00:04Z' } }, '2026-11-16T16:00:35Z');
    ok(y.say.length === 0, 'watch: 30 seconds later, and every look after, it is not said again');
    y = step(y.st, stopped('button', 'parser drift: two columns moved this time. Nothing written. Fix parse-sheet.mjs (or the column map) first.'), '2026-11-16T16:10:00Z');
    ok(y.say.length === 0, 'watch: pressing Sync into the same stop is the same stop');
    y = step(y.st, stopped('button', 'over the limits: 57 events would change (limit 40). Nothing written. Read the plan; re-run with --force if it is right.'), '2026-11-16T16:20:00Z');
    ok(y.say.length === 1 && /\(the Sync button\)/.test(y.say[0]) && /over the limits: 57 events/.test(y.say[0]) && y.st.stop.kind === 'over the limits', 'watch: a different guard stopping it is news');
    // three hours with nothing through, counted inside the window
    let z = step(y.st, { last: { status: 'stopped', finished_at: '2026-11-16T16:20:00Z' } }, '2026-11-16T18:00:02Z');
    ok(z.say.length === 0, 'watch: a second short of three hours, nothing yet');
    z = step(z.st, { last: { status: 'stopped', finished_at: '2026-11-16T16:20:00Z' } }, '2026-11-16T18:00:03Z');
    ok(z.say.length === 1 && /no Sheet -> board sync has got through for 3 hours inside the hourly window \(the last one through: 8:00 AM\)/.test(z.say[0]) && /The last sync stopped, and the hourly sync stays paused/.test(z.say[0]) && /Changes made on the Sheet are not reaching the board/.test(z.say[0]),
      'watch: three hours with no sync through is said once, with the last one through and why: ' + z.say[0]);
    z = step(z.st, { last: { status: 'stopped', finished_at: '2026-11-16T16:20:00Z' } }, '2026-11-16T18:00:33Z');
    let z2 = step(z.st, { last: { status: 'stopped', finished_at: '2026-11-16T16:20:00Z' } }, '2026-11-17T17:30:00Z');
    ok(z.say.length === 0 && z2.say.length === 0, 'watch: not again 30 seconds later, and not again the next morning while it is the same quiet spell');
    // a sync gets through: one line, and the slate is clean
    let b = step(z2.st, { sync: { status: 'done', via: 'button' } }, '2026-11-17T20:14:00Z');
    ok(b.say.length === 1 && /^rsd-show-shift-board sync: the board is syncing from the Sheet again\. A sync got through at 1:14 PM, the first since Nov 16, 8:00 AM\. The stop is cleared and the hourly sync is running again\.$/.test(b.say[0])
      && b.st.stop === null && b.st.quiet === null && b.st.done === at('2026-11-17T20:14:00Z'), 'watch: when a sync gets through it says so once, and the stop and the quiet spell are over: ' + b.say[0]);
    ok(b.st.unsent.length === 1 && b.st.unsent[0].text === b.say[0], 'watch: alerts Slack never took are overtaken by the line that it is back');
    ok(step(b.st, { last: { status: 'done', finished_at: '2026-11-17T20:14:00Z' } }, '2026-11-17T20:14:30Z').say.length === 0, 'watch: and nothing more after that');
    // a stop that is cleared inside the hour: one line back, no quiet alert in between
    let c = step({ since: at('2026-11-10T14:00:00Z'), done: at('2026-11-16T15:00:03Z') }, stopped('auto', DRIFT), '2026-11-16T16:00:05Z');
    c = step(c.st, { last: { status: 'done', finished_at: '2026-11-16T16:40:00Z' } }, '2026-11-16T16:40:20Z');
    ok(c.say.length === 1 && /A sync got through at 9:40 AM, the first since 8:00 AM\. The stop is cleared/.test(c.say[0]), 'watch: a stop someone cleared within the hour gets its one line back (seen on the board\'s record): ' + c.say[0]);

    // an outage across a night: the board cannot be read from 8:40pm
    m = { since: at('2026-11-10T14:00:00Z'), done: at('2026-11-17T03:30:00Z') };       // last through: Nov 16, 8:30 PM
    const dark = { error: 'fetch failed' };
    ok(step(m, dark, '2026-11-17T03:59:00Z').say.length === 0, 'watch, outage: 29 minutes in, before the window closes, nothing');
    ok(step(m, dark, '2026-11-17T10:00:00Z').say.length === 0, 'watch, outage: nothing is counted outside the hourly window (3am)');
    ok(step(m, dark, '2026-11-17T16:59:59Z').say.length === 0, 'watch, outage: the window reopened at 7am, so 9:59am is not three hours yet');
    let o = step(m, dark, '2026-11-17T17:00:00Z');
    ok(o.say.length === 1 && /got through for 3 hours inside the hourly window \(the last one through: Nov 16, 8:30 PM\)/.test(o.say[0]) && /The mini cannot read the board \(fetch failed\)/.test(o.say[0]), 'watch, outage: at 10am it is said once, with the last sync through and why: ' + o.say[0]);
    ok(step(o.st, dark, '2026-11-17T17:00:30Z').say.length === 0 && step(o.st, dark, '2026-11-18T01:00:00Z').say.length === 0, 'watch, outage: once, however long it lasts');
    o = step(o.st, { last: { status: 'done', finished_at: '2026-11-17T17:20:00Z' } }, '2026-11-17T17:20:30Z');
    ok(o.say.length === 1 && /A sync got through at 10:20 AM, the first since Nov 16, 8:30 PM\.$/.test(o.say[0]) && !/stop is cleared/.test(o.say[0]) && o.st.quiet === null, 'watch, outage: and once more when it recovers: ' + o.say[0]);
    // when the hourly sync is off, nobody expects a sync, so quiet is never an alert; a fresh memory starts counting from now
    const off = (sync, now) => SR.watch({ st: m, seen: { sync: null, error: 'fetch failed' }, now: at(now), sync }).say.length;
    ok(off({ ...SYNC, auto: null }, '2026-11-17T20:00:00Z') === 0 && off({ ...SYNC, auto: { ...SYNC.auto, from: null } }, '2026-11-17T20:00:00Z') === 0 && off({ ...SYNC, auto: { ...SYNC.auto, from: '2026-12-01' } }, '2026-11-17T20:00:00Z') === 0,
      'watch: with the hourly sync off or not started, a quiet board is not an alert');
    let f = SR.watch({ st: null, seen: { sync: null, error: 'fetch failed' }, now: at('2026-11-17T16:00:00Z'), sync: SYNC });
    ok(f.say.length === 0 && f.st.since === at('2026-11-17T16:00:00Z') && f.st.done === null, 'watch: a listener with no memory starts its count now, not from nothing');
    f = SR.watch({ st: f.st, seen: { sync: null, error: 'fetch failed' }, now: at('2026-11-17T19:00:00Z'), sync: SYNC });
    ok(f.say.length === 1 && /the last one through: none seen yet/.test(f.say[0]), 'watch: and three hours later says what it knows: ' + f.say[0]);
    ok(step(m, { sync: { status: 'failed', via: 'auto' } }, '2026-11-17T15:00:00Z').say.length === 0, 'watch: one failed sync is not an alert by itself (three quiet hours are)');

    // offering alerts to Slack
    const W = SR.watchSettings(SYNC), lines = [], took = [];
    let slackUp = false;
    const alert = text => { took.push(text); return slackUp ? { ok: true, via: 'route' } : { ok: false, error: 'channel_not_found' }; };
    const give = (st, now) => SR.deliver({ st, now: at(now), alert, W, log: l => lines.push(l) });
    const box = { unsent: [{ text: 'one', at: 0, tries: 0, next: 0 }] };
    ok(give(box, '2026-11-17T17:00:00Z') === false && box.unsent.length === 1 && box.unsent[0].tries === 1 && lines.length === 1 && /^ALERT NOT SENT \(channel_not_found\); kept, and offered again every 10 minutes: one$/.test(lines[0]), 'deliver: an alert Slack refuses is kept and the log says so: ' + lines[0]);
    ok(give(box, '2026-11-17T17:09:59Z') === false && took.length === 1, 'deliver: not offered again before alertRetryMinutes are up');
    give(box, '2026-11-17T17:10:00Z'); give(box, '2026-11-17T17:20:00Z');
    ok(took.length === 3 && lines.length === 1 && box.unsent[0].tries === 3, 'deliver: offered again every ten minutes, logged the first time only');
    ok(give(box, '2026-11-17T17:30:00Z') === true && box.unsent[0].tries === 4 && give(box, '2026-11-17T17:30:30Z') === true, 'deliver: after failuresBeforeExit tries it reports the run as failed, until it is sent');
    slackUp = true;
    ok(give(box, '2026-11-17T17:40:00Z') === false && box.unsent.length === 0 && /^alert sent: one$/.test(lines[1]), 'deliver: sent once Slack takes it, and the run is fine again: ' + lines[1]);
    ok(give(box, '2026-11-17T17:50:00Z') === false && took.length === 5, 'deliver: nothing to offer, nothing asked of Slack');

    // one more try for a read
    const waits = []; let calls = 0;
    const wait = ms => { waits.push(ms); return Promise.resolve(); };
    ok(await SR.readTwice(async () => { calls++; return 'rows'; }, 5000, wait) === 'rows' && calls === 1 && waits.length === 0, 'readTwice: a read that works is asked once, with no wait');
    calls = 0;
    ok(await SR.readTwice(async () => { if (++calls === 1) throw new Error('fetch failed'); return 'rows'; }, 5000, wait) === 'rows' && calls === 2 && JSON.stringify(waits) === '[5000]', 'readTwice: a read that fails once is tried once more after the wait');
    calls = 0; let threw = '';
    try { await SR.readTwice(async () => { calls++; throw new Error('fetch failed ' + calls); }, 5000, wait); } catch (e) { threw = e.message; }
    ok(calls === 2 && threw === 'fetch failed 2', 'readTwice: a read that fails twice is given up on, with the second error: ' + threw);
  });

  // ---- event-check end to end: write-back rules, Mesa, the past, the placeholder, the safety refusal
  await section('Look it up: the form from a lookup, the shows already on the board, the listener\'s turn, the page (2026-11-25)', async () => {
    // tests/show-lookup.mjs: all in-process (fakes for the board and for rsd-shift-picking's lookup-show.js); it runs alone too
    const { showLookupTests } = await import(path.join(REPO, 'tests/show-lookup.mjs'));
    await showLookupTests({ ok, REPO });
  });

  await section('event-check end to end', async () => {
    for (const t of Object.keys(db)) db[t].clear();
    const e = (id, name, weekend, reps, extra = {}) => T('events').set(id, { year: 2026, name, weekend, startDate: weekend, endDate: weekend, days: ['Friday'], dates: [weekend],
      booths: [{ label: '', days: ['Friday'], dates: [weekend], shifts: [{ label: 'Shift 1', slots: reps.map(r => ({ rep: r, ft: [] })) }] }], status: 'Booked', ...extra });
    e('2026-a', 'Alpha Days', '2026-10-09', ['Eli'], { vcNumber: '00300001', vcStatus: 'OK to Book - Need Contract', status: 'OK to Book - Need Contract', cost: '$300', costNum: 300, costBasis: 'date' });
    e('2026-b', 'Graham County Fair', '2026-10-09', ['Sarah'], { status: 'Prospective' });
    e('2026-c', 'Mesa Market Place Swapmeet', '2026-10-09', ['Reed']);
    e('2026-d', 'Past Show', '2026-09-11', ['Eli'], { vcNumber: '00300004', vcStatus: 'Booked', status: 'Booked' });
    e('2026-e', 'Queen Creek Family Market-November', '2026-11-13', ['Kendall'], { vcNumber: '00092192', vcStatus: 'Booked', status: 'Booked', dates: ['2026-11-14'], days: ['Saturday'] });
    e('2026-f', 'Beta Fest', '2026-10-16', ['Cameron'], { vcNumber: '00300006', vcStatus: 'Booked', status: 'Booked' });
    e('2026-k', 'Cochise County Fair', '2026-10-02', ['J. Parker'], { vcNumber: '00300011', vcStatus: 'OK to Book - Need Contract', status: 'OK to Book - Need Contract' });
    e('2026-l', 'Lambda Market', '2026-11-20', ['Eli'], { status: 'Booking Request Submitted', vcRequestedAt: '2026-09-28' });
    e('2026-m', 'Mu Pageant', '2026-11-27', ['Sarah'], { status: 'Booking Request Submitted', vcRequestedAt: '2026-09-01' });
    e('2026-n', 'Nu Artisan Fair', '2026-09-18', ['Adam'], { startDate: '2026-10-20', endDate: '2026-10-20', vcNumber: '00300012', vcStatus: 'Promoter Cancelled Event', status: 'Cancelled', dead: true });
    e('2026-o', 'Omicron Balloon Fest', '2026-10-23', ['Sarah'], { startDate: '2025-10-24', endDate: '2025-10-26', vcNumber: '00300013', vcStatus: 'Booked', status: 'Booked', days: ['Friday', 'Saturday', 'Sunday'], dates: ['2026-10-23', '2026-10-24', '2026-10-25'] });
    // Mesa: VC keeps one record per calendar month, the board one per weekend (Alan, 2026-10-14: "Mesa should be listed as an event")
    const fss = ['Friday', 'Saturday', 'Sunday'];
    e('2026-p', 'Mesa Market Place Swapmeet', '2026-10-30', ['Foss'], { days: fss, dates: ['2026-10-30', '2026-10-31', '2026-11-01'], endDate: '2026-11-01', cost: '$2,089', costNum: 2089, costBasis: 'month' });
    e('2026-q', 'Mesa Market Place Swapmeet', '2026-12-11', ['Sean'], { days: fss, dates: ['2026-12-11', '2026-12-12', '2026-12-13'] });
    e('2026-r', 'Mesa Market Place Swapmeet', '2026-11-13', ['Kendall'], { days: fss, dates: ['2026-11-13', '2026-11-14', '2026-11-15'], vcNumber: '00300099', vcMonths: [{ from: 'x' }], cost: '$2,089', costNum: 2089, costBasis: 'month' });
    // booked in VC, not on the board (Alan, 2026-10-26): unstaffed board shows count too; a show on another weekend is named
    e('2026-s', 'Sigma Art Walk', '2026-12-18', [], { status: 'Prospective' });
    e('2026-t', 'Tau Craft Fair', '2026-11-06', [], { status: 'Prospective' });
    T('kiosks').set('2026-arrowhead', { name: 'Arrowhead', year: 2026, status: 'Prospective', startDate: '2026-11-27', endDate: '2026-12-28', shifts: {} });
    const filler = Array.from({ length: 22 }, (_, i) => ({ eventNumber: String(310000 + i), name: `Filler Show ${String.fromCharCode(65 + i)}`, status: 'Booked', startDate: '2026-12-0' + (1 + (i % 9)), endDate: '2026-12-0' + (1 + (i % 9)) }));
    const rows = [
      { eventNumber: '00300001', name: 'Alpha Days', status: 'Booked', startDate: '2026-10-09', endDate: '2026-10-11', eventCost: 450.4 },
      { eventNumber: '00300002', name: 'Graham County Fair', status: 'Pending Promoter - Acceptance into Event', startDate: '2026-10-08', endDate: '2026-10-11' },
      { eventNumber: '00300004', name: 'Past Show', status: 'Closed', startDate: '2026-09-11', endDate: '2026-09-13', eventCost: 200 },
      { eventNumber: '00092192', name: 'Queen Creek Family Market 11/1', status: 'Booked', startDate: '2026-11-01', endDate: '2026-11-30' },
      { eventNumber: '00300006', name: 'Beta Fest', status: 'Promoter Cancelled Event', startDate: '2026-10-16', endDate: '2026-10-18' },
      { eventNumber: '00300011', name: 'Cochise County Fair', status: 'OK to Book - Need Contract', startDate: '2026-10-01', endDate: '2026-10-04' },
      { eventNumber: '00300012', name: 'Nu Artisan Fair', status: 'Promoter Cancelled Event', startDate: '2026-09-18', endDate: '2026-09-20' },
      { eventNumber: '00300013', name: 'Omicron Balloon Fest', status: 'Booked', startDate: '2026-10-23', endDate: '2026-10-25' },
      { eventNumber: '00300020', name: 'Mesa Market Place Swapmeet - October', status: 'Booked', startDate: '2026-10-01', endDate: '2026-10-31', eventCost: 2089 },
      { eventNumber: '00300021', name: 'Mesa Market Place Swapmeet - November', status: 'Prospective', startDate: '2026-11-01', endDate: '2026-11-30', eventCost: 2089 },
      { eventNumber: '00300030', name: 'Zeta Home Show', status: 'Booked', startDate: '2026-11-06', endDate: '2026-11-08', city: 'Glendale', location: 'State Farm Stadium', eventCost: 11668.05 },
      { eventNumber: '00300031', name: 'Sigma Art Walk', status: 'Booked - Needs Insurance', startDate: '2026-11-27', endDate: '2026-11-29' },
      { eventNumber: '00300032', name: 'Gilbert Service & Sales Event @ Desert Monks', status: 'Booked', startDate: '2026-11-16', endDate: '2026-11-16' },
      { eventNumber: '00300033', name: 'Arrowhead Towne Center', status: 'Booked', startDate: '2026-11-24', endDate: '2026-12-28', location: 'Arrowhead Towne Center' },
      { eventNumber: '00300034', name: 'Tau Craft Fair', status: 'Booked', startDate: '2026-11-06', endDate: '2026-11-07' },
      { eventNumber: '00300035', name: 'Old Expo', status: 'Booked', startDate: '2026-09-01', endDate: '2026-09-02' },
      { eventNumber: '00300036', name: 'Upsilon Expo', status: 'Prospective', startDate: '2026-11-13', endDate: '2026-11-14' },
      { eventNumber: '00300037', name: 'Mecum Kansas City', status: 'Booked', startDate: '2026-12-03', endDate: '2026-12-05', city: 'Kansas City', state: 'MO' },
      { eventNumber: '00300038', name: 'Laughlin River Run', status: 'Booked', startDate: '2026-11-20', endDate: '2026-11-22', city: 'Laughlin', state: 'NV' },
      { eventNumber: '00300039', name: 'Houston Home Show', status: 'Booked', startDate: '2026-11-20', endDate: '2026-11-22', city: 'Houston', state: 'TX' },
      { eventNumber: '00300040', name: 'El Paso Winter Expo', status: 'Booked', startDate: '2026-11-20', endDate: '2026-11-22', city: 'El Paso', state: 'TX' },
      { eventNumber: '00300041', name: 'Las Cruces Craft Fair', status: 'Booked', startDate: '2026-11-20', endDate: '2026-11-21', city: 'Las Cruces', state: 'NM' },
      ...filler];
    const vcFile = path.join(home, 'ec-vc.json'); fs.writeFileSync(vcFile, JSON.stringify({ coordinator: 'Matt Foss', rows }));
    const outd = path.join(home, 'ec-out');
    const ec = (...a) => new Promise(res => execFile(process.execPath, [path.join(REPO, 'scripts/event-check.mjs'), ...a],
      { env: { ...childEnv(), PATH: process.env.PATH, HOME: home, BOARD_SUPABASE_URL: base, BOARD_SERVICE_KEY: 'test', BOARD_OUT_DIR: outd } }, (err, stdout, stderr) => res({ code: err ? err.code : 0, stdout, stderr })));
    r = await ec('--window', '--date', '2026-10-01');
    const win = JSON.parse(r.stdout);
    ok(r.code === 0 && win.from < '2026-09-11' && win.to > '2026-11-14', 'event-check --window covers every event in scope with room: ' + r.stdout);
    const rulingsFile = path.join(home, 'ec-rulings.json');
    fs.writeFileSync(rulingsFile, JSON.stringify({ rulings: [{ event: 'Cochise County Fair', from: '2026-09-25', to: '2026-10-10', ruling: 'not-worked', note: 'we could not get in', repReason: "we couldn't get in" },
      { event: 'Alpha Days', from: '2026-10-01', to: '2026-10-31', ruling: 'not-worked', rep: 'eli-camacho', note: 'rep-scoped: does not kill the show' }] }));
    r = await ec('--vc', vcFile, '--apply', '--date', '2026-10-01', '--rulings', rulingsFile);
    ok(r.code === 0, 'event-check --apply exits 0: ' + r.stderr.slice(0, 300));
    const A = T('events').get('2026-a'), B = T('events').get('2026-b'), C = T('events').get('2026-c'), D = T('events').get('2026-d'), E = T('events').get('2026-e'), F = T('events').get('2026-f');
    ok(A.vcStatus === 'Booked' && A.status === 'Booked' && A.vcCheckedAt === '2026-10-01', 'event-check: a status change is written in VC\'s words and the board\'s');
    ok(B.vcNumber === '00300002' && B.status === 'Pending Promoter Acceptance', 'event-check: a name match gets its VC number and status');
    ok(C.vcNumber === '00300020' && C.vcStatus === 'Booked' && C.vcCheckedAt === '2026-10-01' && C.status === 'Booked' && C.cost === undefined && C.costMark === undefined && C.vcMonths === undefined,
      'event-check: a Mesa weekend gets its month\'s VC number and status, and nothing else');
    const P = T('events').get('2026-p'), Q = T('events').get('2026-q'), Rm = T('events').get('2026-r');
    ok(P.costMark && P.costMark.kind === 'confirmed' && P.costMark.cost === 2089 && P.costMark.by === 'VectorConnect' && P.cost === '$2,089' && P.costSource === undefined,
      'event-check: a Mesa price VC has Booked for that month is marked confirmed, and the price itself is left alone: ' + JSON.stringify(P.costMark));
    ok(Rm.costMark === undefined, 'event-check: a Mesa month VC does not have Booked confirms no price');
    ok(P.vcNumber === '00300020' && P.vcStatus === 'Booked' && JSON.stringify(P.vcMonths) === JSON.stringify([
      { from: '2026-10-30', to: '2026-10-31', vcNumber: '00300020', vcStatus: 'Booked' }, { from: '2026-11-01', to: '2026-11-01', vcNumber: '00300021', vcStatus: 'Prospective' }]),
      'event-check: a Mesa weekend that runs into the next month carries both months, day by day: ' + JSON.stringify(P.vcMonths));
    ok(!Q.vcCheckedAt && !Q.vcNumber, 'event-check: a Mesa weekend whose month has no VC record yet is left alone');
    ok(Rm.vcNumber === '00300021' && Rm.vcStatus === 'Prospective' && Rm.status === 'Booked' && Rm.vcMonths === null,
      'event-check: a wrong Mesa number is corrected, the board status Alan set is kept, and a stale month split is cleared');
    const ecMd = fs.readFileSync(path.join(outd, 'reports', 'event-check-2026-10-01.md'), 'utf8');
    ok(/Mesa Swapmeet: 3 weekend\(s\) carry their month's VectorConnect number/.test(ecMd) && /November 00300021 is Prospective/.test(ecMd) && /No VectorConnect Mesa record yet for December 2026 \(1 weekend\)/.test(ecMd),
      'event-check: the report says which Mesa months VC has, which are not Booked, and which weekends have no month yet');
    ok(A.cost === '$450' && A.costNum === 450 && A.costSource === 'VC' && A.costWas === '$300', 'event-check: VC\'s Event Cost replaces the board\'s, in whole dollars, and the old one is kept beside it');
    ok(D.cost === '$200' && D.costNum === 200 && D.costSource === 'VC', 'event-check: a finished show gets VC\'s cost too');
    ok(B.cost === undefined && F.cost === undefined, 'event-check: a VC record with no cost yet leaves the board\'s cost alone');
    ok(D.vcStatus === 'Closed' && D.status === 'Booked' && !D.dead, 'event-check: a finished show VC has closed out stays Booked, not Cancelled');
    ok(!E.vcCheckedAt && E.status === 'Booked', 'event-check: a placeholder-only date is not written either way');
    ok(F.dead === true && F.status === 'Cancelled', 'event-check: a show VC cancelled is marked dead');
    const K = T('events').get('2026-k');
    ok(K.dead === true && K.status === 'Cancelled' && K.vcStatus === 'OK to Book - Need Contract', 'event-check: Alan\'s not-worked ruling kills the show whatever VC still says, and VC\'s status is kept beside it');
    ok(A.status === 'Booked' && !A.dead, 'event-check: a rep-scoped ruling never kills the show');
    const latest = JSON.parse(fs.readFileSync(path.join(outd, 'event-check', 'latest.json'), 'utf8'));
    ok(latest.headline.deadWithReps === 2 && latest.headline.openQuestions === 1 && latest.written, 'event-check: the headline counts the dead shows and the open question');
    const ecNu = latest.events.find(x => x.id === '2026-n'), ecOmicron = latest.events.find(x => x.id === '2026-o');
    ok(ecNu.upcoming === false && ecNu.lastDay === '2026-09-18', 'event-check: a finished show with a stale End Date cell weeks later is past, so it never reaches JP\'s list or a rep (Pinetop-Lakeside, 2026-10-14)');
    ok(ecOmicron.upcoming === true && ecOmicron.lastDay === '2026-10-25', 'event-check: a show still carrying last year\'s Start/End Date is upcoming');
    ok(latest.flags.dateCellsOff.map(x => x.id).sort().join() === '2026-n,2026-o' && /disagrees with the show's own days[^]*Omicron Balloon Fest: days Oct 23-25, Start 2025-10-24, End 2025-10-26/.test(fs.readFileSync(path.join(outd, 'reports', 'event-check-2026-10-01.md'), 'utf8')),
      'event-check: the report names every row whose Start/End Date cells were set aside, with what they say');
    ok(latest.costs.changed.length === 2 && latest.costs.changed.some(x => x.name === 'Alpha Days' && x.from === '$300' && x.to === '$450') && /Costs set from VectorConnect \(2\)/.test(fs.readFileSync(path.join(outd, 'reports', 'event-check-2026-10-01.md'), 'utf8')), 'event-check: the report lists every cost it set from VC');
    ok(latest.flags.ruledOff.length === 1 && latest.events.find(x => x.id === '2026-k').ruling.reason === "we couldn't get in", 'event-check: the ruling travels to the texts with its reason');
    const vcOnly = latest.flags.bookedNotOnBoard.filter(x => !/^Filler/.test(x.name)), byNum = n => vcOnly.find(x => x.vcNumber === n);
    ok(byNum('00300030') && !byNum('00300030').board && byNum('00300030').cost === 11668 && byNum('00300030').location === 'State Farm Stadium',
      'event-check: an upcoming show VC has Booked that no board show claims is listed, with where and what it costs: ' + JSON.stringify(vcOnly));
    ok(byNum('00300031') && byNum('00300031').board && byNum('00300031').board.id === '2026-s' && byNum('00300031').board.weekend === '2026-12-18',
      'event-check: "Booked - ..." counts, and a show the board has on another weekend is named beside it (a date to fix, not a show to add)');
    ok(!byNum('00300034') && !byNum('00300032') && !byNum('00300033') && !byNum('00300035') && !byNum('00300036') && !byNum('00300020') && !byNum('00300013') && !byNum('00092192'),
      'event-check: never listed: a show the board has unstaffed (by name and date), a Service & Sales event (config vcOnlyOk), a mall kiosk, a past show, a show VC has not booked, Mesa, anything the board claims');
    ok(!byNum('00300037') && !byNum('00300038') && !byNum('00300039') && byNum('00300040') && byNum('00300041'),
      'event-check: only the division is listed: Arizona, New Mexico and El Paso, not Missouri, Nevada or the rest of Texas (Alan, 2026-10-26)');
    ok(vcOnly.length === 4 && latest.flags.bookedNotOnBoard.length === 4 + filler.length, 'event-check: nothing else is listed (the filler rows, no state, are booked shows the board does not have)');
    const ecMd2 = fs.readFileSync(path.join(outd, 'reports', 'event-check-2026-10-01.md'), 'utf8');
    ok(/## Booked in VectorConnect, not on the board[^]*Nov 6-8 Zeta Home Show \(00300030, Booked, State Farm Stadium, Glendale, \$11,668\)/.test(ecMd2)
      && /## Booked in VectorConnect, on the board on another weekend[^]*Sigma Art Walk[^]*the board has Sigma Art Walk on 2026-12-18, Prospective/.test(ecMd2), 'event-check: the report has both lists');
    ok(!JSON.stringify(latest).includes('555-'), 'event-check: the result carries no contact data');
    ok(T('events').get('2026-l').status === 'Booking Request Submitted' && latest.events.find(x => x.id === '2026-l').requestPending === true, 'event-check: a booking request inside 14 days keeps "Booking Request Submitted" (it is with Olean)');
    ok(T('events').get('2026-m').status === 'Booking Request Needed' && latest.flags.staleRequests.some(x => x.id === '2026-m'), 'event-check: a request with no VC record after 14 days goes back to "Booking Request Needed" and is flagged');
    ok(latest.headline.requestsPending === 1 && !latest.events.find(x => x.id === '2026-l').notes.join().includes('stale'), 'event-check: the headline counts requests with Olean apart from shows with no booking');
    const { boardStatus } = await import(path.join(REPO, 'scripts/parse-sheet.mjs'));
    ok(boardStatus('Request to Book', '', 1).status === 'Booking Request Submitted', 'event-check: VC\'s "Request to Book" reads as Booking Request Submitted on the board');
    // a pull that lacks the numbers the board already has must not be trusted
    T('events').set('2026-g', { ...T('events').get('2026-f'), name: 'Gamma', vcNumber: '00300099', dead: false, status: 'Booked', vcCheckedAt: undefined });
    T('events').set('2026-h', { ...T('events').get('2026-f'), name: 'Delta', vcNumber: '00300098', dead: false, status: 'Booked', vcCheckedAt: undefined });
    T('events').set('2026-i', { ...T('events').get('2026-f'), name: 'Epsilon', vcNumber: '00300097', dead: false, status: 'Booked', vcCheckedAt: undefined });
    T('events').set('2026-j', { ...T('events').get('2026-f'), name: 'Zeta', vcNumber: '00300096', dead: false, status: 'Booked', vcCheckedAt: undefined });
    r = await ec('--vc', vcFile, '--apply', '--date', '2026-10-01');
    ok(r.code === 5 && !T('events').get('2026-g').vcCheckedAt, 'event-check: when the pull is missing the board\'s VC numbers, it refuses to write (exit 5)');
    fs.writeFileSync(vcFile, JSON.stringify({ rows: rows.slice(0, 3) }));
    r = await ec('--vc', vcFile, '--apply', '--date', '2026-10-01');
    ok(r.code === 4, 'event-check: a VC pull too small to judge against exits 4 and writes nothing');

    // --through (2026-12-08): the first pass and final check research up to the meeting's range, well past 200 days out;
    // the date replaces only the scopeDaysAhead upper bound (the lower bound and the window padding are unchanged)
    for (const t of Object.keys(db)) db[t].clear();
    e('2026-old', 'Old Fall Fair', '2026-10-09', ['Eli'], { vcNumber: '00500000', vcStatus: 'Booked', status: 'Booked' });   // 67 days back: out either way
    e('2027-near', 'Near Winter Fest', '2027-01-15', ['Eli'], { year: 2027, vcNumber: '00500001', vcStatus: 'Booked', status: 'Booked' });
    e('2027-far', 'Far Harvest Fest', '2027-09-10', [], { year: 2027, vcNumber: '00500002', vcStatus: 'Booked', status: 'Booked' });  // 269 days out
    const thruFile = path.join(home, 'ec-thru-vc.json');
    fs.writeFileSync(thruFile, JSON.stringify({ coordinator: 'Matt Foss', rows: [
      { eventNumber: '00500000', name: 'Old Fall Fair', status: 'Booked', startDate: '2026-10-09', endDate: '2026-10-11' },
      { eventNumber: '00500001', name: 'Near Winter Fest', status: 'Booked', startDate: '2027-01-15', endDate: '2027-01-17' },
      { eventNumber: '00500002', name: 'Far Harvest Fest', status: 'Booked', startDate: '2027-09-10', endDate: '2027-09-12' }, ...filler] }));
    r = await ec('--window', '--date', '2026-12-15');
    let tw = JSON.parse(r.stdout || '{}');
    ok(r.code === 0 && tw.to === '2027-03-01' && tw.from === '2026-12-16' && tw.events === 1,
      'event-check --window, no --through: the 2027-09-10 show is past the 200 days and does not move `to` (2027-01-15 + 45): ' + r.stdout);
    r = await ec('--window', '--date', '2026-12-15', '--through', '2027-12-31');
    tw = JSON.parse(r.stdout || '{}');
    ok(r.code === 0 && tw.to === '2027-10-25' && tw.from === '2026-12-16' && tw.events === 2,
      'event-check --window --through: `to` is the latest in-scope show + max(pad, 45) days (2027-09-10 + 45), `from` unchanged: ' + r.stdout);
    const thruIds = async (...a) => { const x = await ec('--vc', thruFile, '--date', '2026-12-15', ...a);
      return { code: x.code, ids: JSON.parse(fs.readFileSync(path.join(outd, 'event-check', 'latest.json'), 'utf8')).events.map(v => v.id).sort().join() }; };
    let ti = await thruIds();
    ok(ti.code === 0 && ti.ids === '2027-near', 'event-check, no --through: a VC-numbered show 269 days out is out of scope: ' + ti.ids);
    ti = await thruIds('--through', '2027-12-31');
    ok(ti.code === 0 && ti.ids === '2027-far,2027-near', 'event-check --through 2027-12-31: it is in scope, and a show 67 days back still is not: ' + ti.ids);
    for (const bad of [['--through', '2027-02-30'], ['--through', '2027-12'], ['--through']]) {
      r = await ec('--window', '--date', '2026-12-15', ...bad);
      ok(r.code === 1 && /--through YYYY-MM-DD \(got (2027-02-30|2027-12|nothing)\)/.test(r.stderr) && !r.stdout, `event-check: a bad --through (${bad.slice(1).join() || 'none'}) exits 1 and says why: ` + r.stderr.split('\n')[0]);
    }
  });

  // ---- fill-dates: a blank Start Date comes from the show's own days, then VC, then a page online (Alan, 2026-10-06)
  {
    for (const t of Object.keys(db)) db[t].clear();
    const ev = (id, name, weekend, dates, extra = {}) => T('events').set(id, { year: 2026, name, weekend, startDate: '', endDate: '', days: dates.map(() => 'Saturday'), dates,
      booths: [{ label: '', days: dates.map(() => 'Saturday'), dates, shifts: [{ label: 'Shift 1', slots: dates.map(() => ({ rep: 'Eli', ft: [] })) }] }], status: 'Booked', ...extra });
    ev('2026-days', 'Own Days Fair', '2026-10-09', ['2026-10-09', '2026-10-10']);
    ev('2026-vc', 'VC Only Fest', '2026-10-16', [], { vcNumber: '00400001' });
    ev('2026-web', 'Search Me Harvest Fest', '2026-10-23', []);
    ev('2026-golf', 'Fall Golf Tournament', '2026-10-23', []);
    ev('2026-x', 'x', '2026-10-23', []);
    ev('2026-elite', 'Maricopa County Something', '2026-10-30', []);
    ev('2026-has', 'Already Dated', '2026-10-09', ['2026-10-09'], { startDate: '2026-10-09', endDate: '2026-10-09' });
    const vcFile = path.join(home, 'fd-vc.json'); fs.writeFileSync(vcFile, JSON.stringify({ rows: [{ eventNumber: '00400001', name: 'VC Only Fest', status: 'Booked', startDate: '2026-10-16', endDate: '2026-10-18' }] }));
    const outd = path.join(home, 'fd-out'), tgt = path.join(home, 'fd-targets.json');
    const fd = (...a) => new Promise(res => execFile(process.execPath, [path.join(REPO, 'scripts/fill-dates.mjs'), '--vc', vcFile, '--date', '2026-10-06', '--skip-names', 'golf,builder', '--skip-tiers', 'Elite', ...a],
      { env: { ...childEnv(), PATH: process.env.PATH, HOME: home, BOARD_SUPABASE_URL: base, BOARD_SERVICE_KEY: 'test', BOARD_OUT_DIR: outd } }, (err, stdout, stderr) => res({ code: err ? err.code : 0, stdout, stderr })));
    r = await fd('--targets-out', tgt);
    ok(r.code === 0 && T('events').get('2026-days').startDate === '', 'fill-dates: a dry run writes nothing: ' + r.stderr.slice(0, 200));
    r = await fd('--apply', '--targets-out', tgt);
    const D = id => T('events').get(id);
    ok(r.code === 0 && D('2026-days').startDate === '2026-10-09' && D('2026-days').endDate === '2026-10-10' && D('2026-days').startDateSource === 'sheet-days' && !D('2026-days').datesNote, 'fill-dates: the show\'s own day columns fill a blank Start Date, with no "checked" note');
    ok(D('2026-vc').startDate === '2026-10-16' && D('2026-vc').endDate === '2026-10-18' && D('2026-vc').datesSource.basis === 'vc', 'fill-dates: no days on the row, so VC\'s dates, marked as VC dates');
    const targets = JSON.parse(fs.readFileSync(tgt, 'utf8'));
    ok(targets.count === 1 && targets.targets[0].id === '2026-web' && targets.mode === 'dates', 'fill-dates: only the show nothing answers goes to the search');
    const latest = JSON.parse(fs.readFileSync(path.join(outd, 'fill-dates', 'latest.json'), 'utf8'));
    ok(latest.skipped.some(x => x.id === '2026-golf' && /golf/.test(x.why)) && latest.skipped.some(x => x.id === '2026-x') && latest.skipped.some(x => x.id === '2026-elite' && /Elite/.test(x.why)) && D('2026-golf').startDate === '',
      'fill-dates: golf, a junk row name and an Elite show are never searched, and stay blank');
    ok(D('2026-has').startDateSource === undefined, 'fill-dates: a show that has its dates is not touched');
    const resFile = path.join(home, 'fd-res.json');
    fs.writeFileSync(resFile, JSON.stringify({ cost: 0.5, results: { '2026-web': { ok: true, result: { dates: { found: true, start: '2026-10-24', end: '2026-10-25', confidence: 'official', sourceUrl: 'https://searchmefest.example/dates', evidence: 'October 24-25, 2026' } } } } }));
    r = await fd('--apply', '--research', resFile);
    ok(r.code === 0 && D('2026-web').startDate === '2026-10-24' && D('2026-web').endDate === '2026-10-25' && D('2026-web').datesSource.basis === 'researched' && /searchmefest\.example/.test(D('2026-web').datesNote), 'fill-dates: a date a page states fills it, with the page named');
    T('events').get('2026-web').startDate = ''; T('events').get('2026-web').endDate = '';
    fs.writeFileSync(resFile, JSON.stringify({ results: { '2026-web': { ok: true, result: { dates: { found: false } } } } }));
    r = await fd('--apply', '--research', resFile);
    ok(D('2026-web').startDate === '' && JSON.parse(fs.readFileSync(path.join(outd, 'fill-dates', 'latest.json'), 'utf8')).unfound.length === 1, 'fill-dates: a show no page dates stays blank and is listed');
    fs.writeFileSync(resFile, JSON.stringify({ results: { '2026-web': { ok: true, result: { dates: { found: true, start: '2027-02-20', end: '2027-02-21', confidence: 'official', sourceUrl: 'https://searchmefest.example/next', evidence: 'February 20-21, 2027' } } } } }));
    r = await fd('--apply', '--research', resFile);
    ok(D('2026-web').startDate === '' && /not this row's weekend/.test(JSON.parse(fs.readFileSync(path.join(outd, 'fill-dates', 'latest.json'), 'utf8')).unfound[0].why), 'fill-dates: a page that dates ANOTHER edition of the show (months from the row\'s weekend) is never written');
    // only the show's own page fills a blank date (2026-11-13): a date found only on a third-party listing is a question
    fs.writeFileSync(resFile, JSON.stringify({ results: { '2026-web': { ok: true, result: { dates: { found: true, start: '2026-10-24', end: '2026-10-25', confidence: 'secondary', sourceUrl: 'https://www.festlistings.example/search-me', evidence: 'Oct 24-25, 2026' } } } } }));
    const webBefore = JSON.stringify(D('2026-web'));
    r = await fd('--apply', '--research', resFile);
    const asked = JSON.parse(fs.readFileSync(path.join(outd, 'fill-dates', 'latest.json'), 'utf8'));
    ok(r.code === 0 && D('2026-web').startDate === '' && D('2026-web').endDate === '' && JSON.stringify(D('2026-web')) === webBefore && !asked.filled.length && asked.written === false,
      'fill-dates: a date found only on a third-party listing is NOT written: the show stays blank and nothing on it changes');
    const q = asked.unfound.find(x => x.id === '2026-web');
    ok(asked.unfound.length === 1 && q && q.listing && q.listing.start === '2026-10-24' && q.listing.end === '2026-10-25' && /festlistings\.example/.test(q.listing.url)
      && q.why === "festlistings.example (a third-party listing, not the show's own page) gives Oct 24-25, 2026. Only the show's own page fills a date, so it was left blank; if Oct 24-25 is right, fill in the row's Start Date",
      'fill-dates: ...it is a question in `unfound`, which the weekly note to Alan reads: which listing, what it gives, and that only the show\'s own page fills a date');
    const fdMd = fs.readFileSync(path.join(outd, 'reports', 'fill-dates-2026-10-06.md'), 'utf8');
    ok(/Filled 0; 0 need a search; 0 not found; 1 dated only by a third-party listing, not written; 3 left alone\./.test(fdMd) && /## Questions \(nothing written, still blank\)\n- Search Me Harvest Fest \(2026-10-23\): festlistings\.example \(a third-party listing/.test(fdMd)
      && !/## Not found/.test(fdMd) && !/## Filled/.test(fdMd), 'fill-dates: ...and the report lists it under Questions, apart from the shows nothing dates');
    const FDm = await import(path.join(REPO, 'scripts/fill-dates.mjs'));
    { const page = (confidence, extra = {}) => ({ ok: true, result: { dates: { found: true, start: '2026-10-24', end: '2026-10-25', confidence, sourceUrl: 'https://festlistings.example/x', evidence: 'Oct 24-25, 2026', ...extra } } });
      const blankRow = { id: 'b', name: 'Blank Row Fest', weekend: '2026-10-23', startDate: '', endDate: '', booths: [] };
      const kinds = ['official', 'secondary', 'high', ''].map(c => FDm.decide(blankRow, { res: page(c), researched: true }).kind);
      ok(JSON.stringify(kinds) === JSON.stringify(['fill', 'unfound', 'unfound', 'unfound']), 'fill-dates: only confidence "official" fills; "secondary", or anything else that is not "official", never does: ' + kinds.join());
      ok(FDm.webRun(page('official'), '2026-10-23').official === true && FDm.webRun(page('secondary'), '2026-10-23').official === false, 'fill-dates: webRun says whether the page is the show\'s own');
      const fromVc = FDm.decide({ ...blankRow, vcNumber: '00400009' }, { vcRow: { startDate: '2026-10-23', endDate: '2026-10-25' }, res: page('secondary'), researched: true });
      const fromDays = FDm.decide({ ...blankRow, booths: [{ label: '', days: ['Saturday', 'Sunday'], dates: ['2026-10-24', '2026-10-25'], shifts: [] }] }, { res: page('secondary'), researched: true });
      ok(fromVc.kind === 'fill' && fromVc.source === 'vc' && fromVc.start === '2026-10-23' && fromDays.kind === 'fill' && fromDays.source === 'sheet-days', 'fill-dates: a date VectorConnect supplies, and the row\'s own day columns, still fill as before, whatever a listing says');
      ok(/not this row's weekend/.test(FDm.decide(blankRow, { res: page('secondary', { start: '2027-02-20', end: '2027-02-21' }), researched: true }).why), 'fill-dates: a listing that dates another edition is still the "not this row\'s weekend" line, as before');
      const capped = FDm.decide(blankRow, { res: { ok: false, error: 'not researched: the run reached its $3 cap', notResearched: true }, researched: true });
      ok(capped.kind === 'unfound' && !capped.listing && /the run reached its \$3 cap/.test(capped.why) && FDm.decide(blankRow, {}).kind === 'search', 'fill-dates: a show the week\'s search money did not reach is reported as before, and one never looked up still goes to the search'); }
    const rec = FDm.recentFills([{ id: 'a', name: 'New', weekend: '2026-10-09', startDate: '2026-10-09', endDate: '2026-10-10', startDateSource: 'sheet-days', startDateFilledAt: '2026-10-06' },
      { id: 'b', name: 'Old', startDate: '2026-09-01', endDate: '2026-09-02', startDateSource: 'vc', startDateFilledAt: '2026-09-20' }, { id: 'c', name: 'Typed by hand', startDate: '2026-10-12', endDate: '2026-10-12' }], '2026-10-07');
    ok(rec.length === 1 && rec[0].id === 'a' && rec[0].source === 'sheet-days', 'fill-dates: the weekly list is the fills of the last 7 days, read from the board; a date typed in the Sheet is not a fill');
    ok(Array.isArray(JSON.parse(fs.readFileSync(path.join(outd, 'fill-dates', 'latest.json'), 'utf8')).recent), 'fill-dates: every run records the recent fills');
    ok(FDm.webRun({ ok: true, result: { dates: { found: true, start: '2026-10-24', end: '2026-10-25', confidence: 'official', sourceUrl: '', evidence: 'x' } } }, '2026-10-23') === null, 'fill-dates: a found date without a source page is not used');
    { const rolled = { id: '2027-rolled', name: 'Rolled Test Fair', weekend: '2027-09-10', startDate: null, rolledFrom: '2026', datesEstimated: true, status: 'Prospective',
        booths: [{ days: ['Saturday'], dates: [null], shifts: [{ label: 'Shift 1', slots: [{ rep: '', ft: [] }] }] }] };
      ok(FDm.decide(rolled, { today: '2026-10-24' }).kind === 'skip' && FDm.decide(rolled, { today: '2027-04-01' }).kind === 'search' && FDm.decide({ ...rolled, status: 'Booked' }, { today: '2026-10-24' }).kind === 'search',
        'fill-dates: an untouched show rolled for next year is not searched while it is more than 183 days out; inside the window, or once touched, it is (Alan, 2026-10-24)');
      const rolledIn = { ...rolled, rolledFrom: undefined, createdBy: 'service:sheet-sync:roll-in' };
      ok(FDm.decide(rolledIn, { today: '2026-10-24' }).kind === 'skip' && FDm.decide({ ...rolledIn, createdBy: 'service:sheet-sync' }, { today: '2026-10-24' }).kind === 'search',
        'fill-dates: a sheet-sync roll-in show counts as rolled; a show the Sheet itself added does not'); }
  }

  // ---- booking-sweep end to end: the buckets, the only write (whole-week date moves), and its refusals
  await section('booking-sweep end to end', async () => {
    for (const t of Object.keys(db)) db[t].clear();
    const addD = (iso, n) => new Date(Date.parse(iso + 'T00:00:00Z') + n * 864e5).toISOString().slice(0, 10);
    const ev = (id, name, weekend, reps, extra = {}) => { const days = ['Friday', 'Saturday', 'Sunday']; const dates = days.map((_, i) => addD(weekend, i));
      T('events').set(id, { year: 2026, name, weekend, startDate: dates[0], endDate: dates[2], days, dates,
        booths: [{ label: '', days, dates, shifts: [{ label: 'Shift 1', slots: days.map((_, i) => ({ rep: reps[i] || '', ft: [] })) }] }], status: 'Prospective', ...extra }); };
    ev('2026-r1', 'Pinecone Craft Fair', '2026-11-13', ['Eli', 'Eli'], { cityState: 'Flagstaff, AZ', promoter: 'Pinecone Co', cost: '$300', setting: 'outdoor', notes: 'north lot, not south',
      submissionNotes: 'Returning vendor since 2022', applyBy: '2026-10-20', applyBySource: { kind: 'rolled', from: '2025-10-20', fromYear: 2025 }, applyOpens: '2026-08-01', applyOpensSource: { kind: 'manual', by: 'JP', at: '2026-09-01' } });
    T('event_contacts').set('2026-r1', { contact: 'Jane Doe', phone: '(928) 555-0100', email: 'jane@example.com' });
    ev('2026-r2', 'Estimated Expo', '2026-11-20', ['Sarah'], { datesEstimated: true });
    ev('2026-r3', 'Soon Fest', '2026-10-02', ['Reed']);
    ev('2026-p1', 'Prospect Days', '2026-11-06', ['Kendall']);
    ev('2026-f1', 'Shifted Show', '2026-10-16', ['Cameron', 'Eli', 'Sarah'], { vcNumber: '00400002' });
    ev('2026-q1', 'Off By One Fest', '2026-10-16', ['Reed'], { vcNumber: '00400003' });
    ev('2026-q2', 'Pending Promo Show', '2026-10-30', ['Reed'], { vcNumber: '00400004' });
    ev('2026-x1', 'Wigwam Holiday Festival of Art', '2026-11-27', ['Eli']);
    ev('2026-d1', 'Duplicate Rodeo', '2026-11-20', ['Kendall']);
    ev('2026-s1', 'Sent Already Show', '2026-11-13', ['Sarah'], { status: 'Booking Request Submitted', vcRequestedAt: '2026-09-29' });
    ev('2026-c1', 'Contained Show', '2026-10-23', ['Eli'], { vcNumber: '00400006' });
    ev('2026-d2', 'Placeholder Bazaar', '2026-11-27', ['Reed'], { cityState: 'Queen Creek, AZ' });
    const filler = Array.from({ length: 22 }, (_, i) => ({ eventNumber: String(410000 + i), name: `Filler Show ${String.fromCharCode(65 + i)}`, status: 'Booked', startDate: '2026-12-0' + (1 + (i % 9)), endDate: '2026-12-0' + (1 + (i % 9)) }));
    const vcRows = [
      { eventNumber: '00400001', name: 'Prospect Days', status: 'Prospective', startDate: '2026-11-06', endDate: '2026-11-08' },
      { eventNumber: '00400002', name: 'Shifted Show', status: 'Booked', startDate: '2026-10-23', endDate: '2026-10-25' },
      { eventNumber: '00400003', name: 'Off By One Fest', status: 'Booked', startDate: '2026-10-17', endDate: '2026-10-18' },
      { eventNumber: '00400004', name: 'Pending Promo Show', status: 'Pending Promoter - Acceptance into Event', startDate: '2026-11-06', endDate: '2026-11-08' },
      { eventNumber: '00400005', name: 'Duplicate Rodeo', status: 'Booked', startDate: '2026-11-06', endDate: '2026-11-08' },
      { eventNumber: '00400006', name: 'Contained Show', status: 'Booked', startDate: '2026-10-21', endDate: '2026-10-25' },
      { eventNumber: '00092192', name: 'Placeholder Bazaar', status: 'Booked', startDate: '2026-11-01', endDate: '2026-11-30' },
      ...filler];
    const vcFile = path.join(home, 'bs-vc.json'); fs.writeFileSync(vcFile, JSON.stringify({ coordinator: 'Matt Foss', rows: vcRows }));
    const outd = path.join(home, 'bs-out'), exFile = path.join(home, 'bs-exclude.json');
    fs.writeFileSync(exFile, JSON.stringify({ exclude: ['Wigwam Holiday Festival of Art'] }));
    const envB = { ...childEnv(), PATH: process.env.PATH, HOME: home, BOARD_SUPABASE_URL: base, BOARD_SERVICE_KEY: 'test', BOARD_OUT_DIR: outd };
    const node = (script, ...a) => new Promise(res => execFile(process.execPath, [path.join(REPO, script), ...a], { env: envB }, (err, stdout, stderr) => res({ code: err ? err.code : 0, stdout, stderr })));
    r = await node('scripts/event-check.mjs', '--vc', vcFile, '--apply', '--date', '2026-10-01');
    ok(r.code === 0, 'booking-sweep fixture: the event check ran: ' + r.stderr.slice(0, 300));
    const before = JSON.stringify(T('events').get('2026-f1'));
    r = await node('scripts/booking-sweep.mjs', '--vc', vcFile, '--exclude-file', exFile, '--meeting', '2026-09-29', '--date', '2026-10-01');
    const dry = JSON.parse(fs.readFileSync(path.join(outd, 'booking-sweep', 'latest.json'), 'utf8'));
    ok(r.code === 0 && dry.mode === 'dry' && JSON.stringify(T('events').get('2026-f1')) === before, 'booking-sweep dry: writes nothing: ' + r.stderr.slice(0, 200));
    r = await node('scripts/booking-sweep.mjs', '--vc', vcFile, '--exclude-file', exFile, '--meeting', '2026-09-29', '--date', '2026-10-01', '--apply');
    const out = JSON.parse(fs.readFileSync(path.join(outd, 'booking-sweep', 'latest.json'), 'utf8'));
    const ids = k => out[k].map(x => x.id).sort().join();
    ok(r.code === 0 && out.mode === 'apply', 'booking-sweep --apply exits 0: ' + r.stderr.slice(0, 300));
    ok(ids('requests') === '2026-d2,2026-r1', 'booking-sweep: a staffed show VC does not have is a request (a placeholder record is never a duplicate): ' + ids('requests'));
    const req = out.requests.find(x => x.id === '2026-r1');
    ok(req && req.fields.submissionNotes === 'Returning vendor since 2022' && req.fields.applyOpens === '2026-08-01' && req.fields.applyBy === '2026-10-20' && req.fields.applyByKind === 'rolled' && req.fields.applyOpensKind === 'manual',
      'booking-sweep: the request carries the Submission Notes and each application date with where it came from (lib/booking-sweep.js writes the Comments)');
    ok(req.fields.phone === '(928) 555-0100' && req.fields.contact === 'Jane Doe' && req.fields.setting === 'outdoor' && req.fields.notes === 'north lot, not south' && req.run.start === '2026-11-13' && req.run.end === '2026-11-15', 'booking-sweep: the request carries what the form needs, contacts included');
    ok(ids('holds') === '2026-d1,2026-r2,2026-r3', 'booking-sweep: estimated dates, a show days away and a same-name VC record at other dates are held: ' + ids('holds'));
    ok(out.holds.find(x => x.id === '2026-d1').why.join().includes('00400005'), 'booking-sweep: the duplicate hold names the VC record');
    ok(ids('email') === '2026-p1' && out.email[0].vcNumber === '00400001' && out.email[0].datesDiffer === false, 'booking-sweep: a Prospective VC record goes on the Olean email');
    ok(JSON.stringify(T('events').get('2026-f1')) === before && out.written === false, 'booking-sweep: never writes dates any more (the date research does, before it runs)');
    ok(ids('questions') === '2026-f1,2026-q1,2026-q2' && /could not settle/.test(out.questions.find(x => x.id === '2026-f1').why), 'booking-sweep: a date disagreement still standing is a question for Alan: ' + ids('questions'));
    ok(!out.questions.some(x => x.id === '2026-c1'), 'booking-sweep: board selling days inside VC\'s run (a set-up day in VC) are not a date problem');
    ok(out.claimedVc.includes('00400006') && !out.claimedVc.includes('00092192'), 'booking-sweep: the VC numbers the board already claims travel with the result');
    ok(ids('pending') === '2026-s1' && ids('excluded') === '2026-x1', 'booking-sweep: a request already with Olean waits; Alan\'s direct shows are left out');
    ok((fs.statSync(path.join(outd, 'booking-sweep', 'latest.json')).mode & 0o777) === 0o600, 'booking-sweep: the output (it carries promoter contacts) is mode 600');
    const md = fs.readFileSync(path.join(outd, 'reports', 'booking-sweep-2026-10-01.md'), 'utf8');
    ok(!md.includes('555-') && !md.includes('jane@') && md.includes('Pinecone Craft Fair'), 'booking-sweep: the report carries no contacts');
    T('events').set('2026-p1', { ...T('events').get('2026-p1'), tier: 'Elite' });
    const elFile = path.join(home, 'bs-elite.json');
    fs.writeFileSync(elFile, JSON.stringify({ exclude: ['Wigwam Holiday Festival of Art'], excludeTiers: ['Elite'] }));
    r = await node('scripts/booking-sweep.mjs', '--vc', vcFile, '--exclude-file', elFile, '--meeting', '2026-09-29', '--date', '2026-10-01', '--apply');
    const elo = JSON.parse(fs.readFileSync(path.join(outd, 'booking-sweep', 'latest.json'), 'utf8'));
    ok(r.code === 0 && !elo.email.some(x => x.id === '2026-p1') && elo.excluded.some(x => x.id === '2026-p1' && x.tier === 'Elite') && /Elite shows\)\n- .*Prospect Days \(Elite\)/.test(fs.readFileSync(path.join(outd, 'reports', 'booking-sweep-2026-10-01.md'), 'utf8')), 'booking-sweep: an Elite show is never sent to Olean or requested; the team books it (Alan, 2026-09-24)');
    { const p1 = T('events').get('2026-p1'); delete p1.tier; T('events').set('2026-p1', p1); }
    const spFile = path.join(home, 'bs-sponsor.json');
    fs.writeFileSync(spFile, JSON.stringify({ exclude: ['Wigwam Holiday Festival of Art'], sponsorships: [{ name: 'Pinecone Craft Fair', kind: 'Gold Sponsorship', until: '2026-12-31' }, { name: 'Prospect Days', kind: 'Silver Sponsorship', until: '2026-10-01' }] }));
    r = await node('scripts/booking-sweep.mjs', '--vc', vcFile, '--exclude-file', spFile, '--meeting', '2026-09-29', '--date', '2026-10-01', '--apply');
    const sp = JSON.parse(fs.readFileSync(path.join(outd, 'booking-sweep', 'latest.json'), 'utf8'));
    ok(r.code === 0 && sp.sponsored.map(x => x.id).join() === '2026-r1' && !sp.requests.some(x => x.id === '2026-r1') && sp.sponsored[0].kind === 'Gold Sponsorship' && sp.counts.sponsored === 1, 'booking-sweep: a show under a sponsorship is covered, never requested: ' + JSON.stringify(sp.sponsored.map(x => x.id)));
    ok(sp.email.some(x => x.id === '2026-p1'), 'booking-sweep: a sponsorship past its "until" lapses, and the show is swept normally again');
    ok(/## Covered by a sponsorship/.test(fs.readFileSync(path.join(outd, 'reports', 'booking-sweep-2026-10-01.md'), 'utf8')), 'booking-sweep: the report lists what a sponsorship covers');
    const resFile = path.join(home, 'bs-research.json');
    fs.writeFileSync(resFile, JSON.stringify({ date: '2026-10-01', label: 'booking-sweep', vcDisagrees: [{ id: '2026-f1', name: 'Shifted Show', web: { start: '2026-10-16', end: '2026-10-18' }, source: 'https://www.shiftedshow.org/dates' }],
      failed: [{ id: '2026-q1', name: 'Off By One Fest', why: 'the lookup failed (API 529)' }] }));
    r = await node('scripts/booking-sweep.mjs', '--vc', vcFile, '--exclude-file', exFile, '--research', resFile, '--meeting', '2026-09-29', '--date', '2026-10-01', '--apply');
    const withR = JSON.parse(fs.readFileSync(path.join(outd, 'booking-sweep', 'latest.json'), 'utf8'));
    const qf = withR.questions.find(x => x.id === '2026-f1'), qq = withR.questions.find(x => x.id === '2026-q1');
    ok(r.code === 0 && qf.kind === 'vc-wrong' && /shiftedshow\.org says Oct 16-18, which is what the board has: VC is the one to fix/.test(qf.why), 'booking-sweep --research: when the show\'s own page backs the board, the question says VC is wrong: ' + (qf && qf.why));
    ok(/lookup failed \(the lookup failed \(API 529\)\), so nothing was changed/.test(qq.why), 'booking-sweep --research: a failed lookup is named as such: ' + (qq && qq.why));
    fs.writeFileSync(resFile, JSON.stringify({ date: '2026-09-30', label: 'booking-sweep', vcDisagrees: [{ id: '2026-f1', web: { start: '2026-10-16', end: '2026-10-18' }, source: 'https://x.org' }] }));
    r = await node('scripts/booking-sweep.mjs', '--vc', vcFile, '--exclude-file', exFile, '--research', resFile, '--meeting', '2026-09-29', '--date', '2026-10-01', '--apply');
    ok(/could not settle/.test(JSON.parse(fs.readFileSync(path.join(outd, 'booking-sweep', 'latest.json'), 'utf8')).questions.find(x => x.id === '2026-f1').why), 'booking-sweep --research: a research result from another day is ignored');
    r = await node('scripts/booking-sweep.mjs', '--vc', vcFile, '--date', '2026-10-02', '--apply');
    ok(r.code === 4 && T('events').get('2026-f1').weekend === '2026-10-16', 'booking-sweep: an event check from another day is not swept on (exit 4)');
    const { sellingRun } = await import(path.join(REPO, 'scripts/booking-sweep.mjs'));
    ok(sellingRun({ weekend: '2026-10-16', booths: [{ days: ['Thursday SE', 'Friday', 'Saturday'], dates: ['2026-10-15', '2026-10-16', '2026-10-17'] }] }).start === '2026-10-16', 'sellingRun: a set-up day is not a selling day');
    ok(sellingRun({ weekend: '2027-01-29', booths: [{ days: ['Friday'], dates: ['2024-01-26'] }] }) === null, 'sellingRun: stale day cells a year off are not trusted');
  });

  // ---- lib/dates.mjs planMove: moving a show to its true dates, shifts and all
  await section('lib/dates.mjs planMove', async () => {
    const { planMove, fridayKey, weekday } = await import(path.join(REPO, 'scripts/lib/dates.mjs'));
    const show = (days, dates, reps, extra = {}) => ({ weekend: fridayKey(dates.find(d => d) || '2026-10-09'), days, dates, booths: [{ label: '', days, dates, shifts: [{ label: 'Shift 1', slots: reps.map(r => ({ rep: r, ft: [] })) }] }], ...extra });
    let p = planMove(show(['Saturday', 'Sunday'], ['2026-10-10', '2026-10-11'], ['Eli', 'Sarah']), { start: '2026-10-09', end: '2026-10-10' });
    ok(p.patch.booths[0].days.join() === 'Friday,Saturday' && p.patch.booths[0].dates.join() === '2026-10-09,2026-10-10' && p.patch.booths[0].shifts[0].slots.map(x => x.rep).join() === ',Eli', 'planMove: Sat-Sun to Fri-Sat keeps Saturday\'s rep, adds an empty Friday');
    ok(p.affected.length === 1 && p.affected[0].rep === 'Sarah' && p.affected[0].to === null && p.removed.join() === '2026-10-11' && p.added.join() === '2026-10-09', 'planMove: the Sunday rep is reported, her day is gone');
    ok(p.patch.startDate === '2026-10-09' && p.patch.endDate === '2026-10-10' && p.patch.weekend === '2026-10-09' && p.patch.datesEstimated === false, 'planMove: start, end, weekend and the estimate flag follow');
    p = planMove(show(['Friday', 'Saturday', 'Sunday', 'Monday SE'], ['2026-10-16', '2026-10-17', '2026-10-18', '2026-10-19'], ['Cameron', 'Eli', 'Sarah', 'Reed']), { start: '2026-10-23', end: '2026-10-25' });
    ok(p.patch.booths[0].dates.join() === '2026-10-23,2026-10-24,2026-10-25,2026-10-26' && p.patch.booths[0].days.join() === 'Friday,Saturday,Sunday,Monday SE' && p.patch.booths[0].shifts[0].slots.map(x => x.rep).join() === 'Cameron,Eli,Sarah,Reed', 'planMove: a whole week later carries every rep and the tear-down day');
    ok(p.affected.map(a => `${a.rep}:${a.to}`).join() === 'Cameron:2026-10-23,Eli:2026-10-24,Sarah:2026-10-25', 'planMove: every selling-day rep is told the new date (the SE rep is not)');
    p = planMove(show(['Saturday', 'Sunday'], ['2027-02-27', '2027-02-28'], ['Eli', 'Sarah']), { start: '2027-03-05', end: '2027-03-07' });
    ok(p.patch.booths[0].days.join() === 'Friday,Saturday,Sunday' && p.patch.booths[0].shifts[0].slots.map(x => x.rep).join() === ',Eli,Sarah' && p.added.join() === '2027-03-05', 'planMove: to a longer run the next week, reps keep their weekday and the new day is empty');
    ok(planMove(show(['Saturday'], [null], ['Eli']), { start: '2026-10-10', end: '2026-10-10' }).error, 'planMove: a show with no usable days is not moved');
    // the whole-show pick (Alan, 2026-10-27): the 2026-09-24 moves kept Adam C on Saturday of a Fri-Sat show that turned
    // out Sat-Sun and left Sunday open; one person on every day of a run that keeps its length moves whole
    p = planMove(show(['Friday', 'Saturday'], ['2027-01-29', '2027-01-30'], ['Adam C', 'Adam C']), { start: '2027-01-30', end: '2027-01-31' });
    ok(p.patch.booths[0].days.join() === 'Saturday,Sunday' && p.patch.booths[0].shifts[0].slots.map(x => x.rep).join() === 'Adam C,Adam C' && p.added.join() === '2027-01-31' && p.removed.join() === '2027-01-29', 'planMove: a whole-show pick moves whole (Havasu Spring, Adam C on Sat and Sun): ' + JSON.stringify(p.patch.booths[0].shifts[0].slots));
    ok(p.affected.map(a => `${a.rep}:${a.from}>${a.to}`).join() === 'Adam C:2027-01-29>2027-01-31', 'planMove: the day lost is reported with the day gained: ' + JSON.stringify(p.affected));
    p = planMove(show(['Saturday', 'Sunday', 'Monday SE'], ['2026-10-10', '2026-10-11', '2026-10-12'], ['Adam J', 'Adam J', 'Adam J']), { start: '2026-10-09', end: '2026-10-10' });
    ok(p.patch.booths[0].days.join() === 'Friday,Saturday,Monday SE' && p.patch.booths[0].shifts[0].slots.map(x => x.rep).join() === 'Adam J,Adam J,Adam J' && p.patch.startDate === '2026-10-09' && p.patch.endDate === '2026-10-10', 'planMove: Heber keeps Adam J on Fri, Sat and the Mon SE, and ends on Saturday, not on the SE day: ' + JSON.stringify([p.patch.booths[0].days, p.patch.startDate, p.patch.endDate]));
    const trainee = show(['Friday', 'Saturday'], ['2026-11-13', '2026-11-14'], ['Adam C', 'Adam C']);
    trainee.booths[0].shifts[0].slots[0].ft = ['Jo'];
    p = planMove(trainee, { start: '2026-11-14', end: '2026-11-15' });
    ok(p.patch.booths[0].shifts[0].slots.map(x => x.rep).join() === 'Adam C,' && p.affected[0].to === null, 'planMove: a pick that differs by day (a trainee on Friday only) is not whole, so the new day stays open and the loss is reported');
    p = planMove(show(['Friday', 'Saturday', 'Sunday'], ['2027-01-22', '2027-01-23', '2027-01-24'], ['Matt A.', 'Matt A.', 'Matt A.']), { start: '2027-01-23', end: '2027-01-23' });
    ok(p.patch.booths[0].shifts[0].slots.map(x => x.rep).join() === 'Matt A.' && p.affected.map(a => `${a.from}>${a.to}`).join() === '2027-01-22>null,2027-01-24>null', 'planMove: a run that gets shorter takes the lost days away and reports them (Buckeye Days)');
    p = planMove(show(['Saturday', 'Sunday'], ['2027-02-27', '2027-02-28'], ['Zach', 'Zach']), { start: '2027-03-05', end: '2027-03-07' });
    ok(p.patch.booths[0].shifts[0].slots.map(x => x.rep).join() === ',Zach,Zach', 'planMove: a run that gets longer does not hand the extra day to anyone');
    // Bluegrass on the Beach 2027, moved 2027-02-27..28 -> 03-05..07 on 2026-09-24: its Friday cell held "3/1/2024" (the
    // Sheet shows it as "Friday") with no date, and the Mon SE shifted six days landed on Sunday and was dropped unreported
    const bluegrass = () => show(['3/1/2024', 'Saturday', 'Sunday', 'Mon SE'], [null, '2027-02-27', '2027-02-28', '2027-03-01'], ['Zach', 'Zach', 'Zach', 'Zach']);
    p = planMove(bluegrass(), { start: '2027-03-05', end: '2027-03-07' });
    ok(p.patch.booths[0].days.join() === 'Friday,Saturday,Sunday,Monday SE' && p.patch.booths[0].dates.join() === '2027-03-05,2027-03-06,2027-03-07,2027-03-08' && p.patch.booths[0].shifts[0].slots.map(x => x.rep).join() === 'Zach,Zach,Zach,Zach', 'planMove: Bluegrass keeps Zach on Fri, Sat, Sun and the Mon SE: ' + JSON.stringify([p.patch.booths[0].days, p.patch.booths[0].dates]));
    ok(p.added.length === 0 && p.removed.length === 0 && p.loose.length === 0 && p.affected.map(a => `${a.rep}:${a.from}>${a.to}`).join() === 'Zach:2027-02-26>2027-03-05,Zach:2027-02-27>2027-03-06,Zach:2027-02-28>2027-03-07', 'planMove: Bluegrass adds no empty Friday and tells Zach each new date: ' + JSON.stringify(p.affected));
    p = planMove(show(['Saturday', 'Sunday', 'Mon SE'], ['2027-02-27', '2027-02-28', '2027-03-01'], ['Eli', 'Sarah', 'Reed']), { start: '2027-03-05', end: '2027-03-07' });
    ok(p.patch.booths[0].days.join() === 'Friday,Saturday,Sunday,Monday SE' && p.patch.booths[0].dates.join() === '2027-03-05,2027-03-06,2027-03-07,2027-03-08' && p.patch.booths[0].shifts[0].slots.map(x => x.rep).join() === ',Eli,Sarah,Reed', 'planMove: a Mon SE after the run stays the Monday after, rep and all (not shifted onto Sunday)');
    p = planMove(show(['Friday SE', 'Saturday', 'Sunday'], ['2026-10-09', '2026-10-10', '2026-10-11'], ['Reed', 'Eli', 'Sarah']), { start: '2026-10-09', end: '2026-10-11' });
    ok(p.patch.booths[0].days.join() === 'Friday,Saturday,Sunday' && p.patch.booths[0].shifts[0].slots.map(x => x.rep).join() === ',Eli,Sarah' && p.affected.map(a => `${a.rep}:${a.from}>${a.to}`).join() === 'Reed:2026-10-09>null' && p.removed.join() === '2026-10-09', 'planMove: a set-up day the run now sells on has nowhere to go, and its rep is reported: ' + JSON.stringify(p.affected));
    p = planMove(show(['Thursday SE', 'Friday', 'Saturday', 'Sunday', 'Monday SE'], ['2026-10-15', '2026-10-16', '2026-10-17', '2026-10-18', '2026-10-19'], ['Reed', 'Cameron', 'Eli', 'Sarah', 'Jo']), { start: '2026-10-17', end: '2026-10-18' });
    ok(p.patch.booths[0].dates.join() === '2026-10-15,2026-10-17,2026-10-18,2026-10-19' && p.patch.booths[0].shifts[0].slots.map(x => x.rep).join() === 'Reed,Eli,Sarah,Jo' && p.affected.map(a => `${a.rep}:${a.to}`).join() === 'Cameron:null', 'planMove: set-up and tear-down days stay put when the run shrinks inside them');
    p = planMove(bluegrass(), { start: '2027-03-06', end: '2027-03-07' });
    ok(p.patch.booths[0].days.join() === 'Saturday,Sunday,Monday SE' && p.patch.booths[0].shifts[0].slots.map(x => x.rep).join() === 'Zach,Zach,Zach' && p.affected[0].rep === 'Zach' && p.affected[0].from === '2027-02-26' && p.affected[0].to === null && p.removed.join() === '2027-02-26', 'planMove: an undated Friday whose day is gone is reported with the date it stood for');
    p = planMove(show(['Saturday', 'Sunday', 'Tucson, AZ'], ['2027-02-27', '2027-02-28', null], ['Eli', 'Sarah', 'Jo']), { start: '2027-03-06', end: '2027-03-07' });
    ok(p.patch.booths[0].days.join() === 'Saturday,Sunday,Tucson, AZ' && p.patch.booths[0].dates[2] === null && p.patch.booths[0].shifts[0].slots[2].rep === 'Jo' && p.loose.length === 1 && p.loose[0].label === 'Tucson, AZ' && p.loose[0].reps.join() === 'Jo', 'planMove: a column that names no day stays as it was and is listed: ' + JSON.stringify(p.loose));
    p = planMove(show(['Friday', 'Friday', 'Saturday'], [null, null, '2027-02-27'], ['Jo', 'Eli', 'Sarah']), { start: '2027-03-05', end: '2027-03-06' });
    ok(p.loose.length === 2 && p.patch.booths[0].dates.join() === '2027-03-05,2027-03-06,,' && p.affected.map(a => `${a.rep}:${a.to}`).join() === 'Sarah:2027-03-06', 'planMove: two undated days that would be the same day are not guessed at, they are listed: ' + JSON.stringify(p.loose));
    const { summaryMd: researchMd } = await import(path.join(REPO, 'scripts/board-research.mjs'));
    const md = researchMd({ label: 'date-check', date: '2026-10-27', counts: {}, changes: [{ name: 'Rodeo Test', from: { start: '2027-02-27', end: '2027-02-28' }, to: { start: '2027-03-06', end: '2027-03-07' }, basis: 'web', host: 'rodeotest.org', affected: [], loose: p.loose, applied: true }] });
    ok(/## Days a move could not date[^\n]*\n- Rodeo Test: "Friday", Jo on it\n- Rodeo Test: "Friday", Eli on it/.test(md), 'board-research: the report lists the days a move could not date, with their reps: ' + md);
    const { labelWeekday } = await import(path.join(REPO, 'scripts/lib/dates.mjs'));
    ok([['Friday (SE)', 5], ['Wed (set-up', 3], ['Thursday\n (SET UP DAY)', 4], ['1/26/2024', 5], ['3/1/2024', 5], ['Sat.', 6], ['Mon SE', 1], ['Tucson, AZ', null], ['Service Events', null], ['SE Surprise', null], ['', null]].every(([l, w]) => labelWeekday(l) === w), 'dates: labelWeekday reads a weekday the way the page does');
    ok(weekday('2026-10-09') === 'Friday' && fridayKey('2026-10-11') === '2026-10-09' && fridayKey('2026-10-12') === '2026-10-16', 'dates: weekday names and the board\'s Friday key');
  });

  // ---- board-research end to end: targets, the date rule, the preflight's fields, the cap
  await section('board-research end to end', async () => {
    for (const t of Object.keys(db)) db[t].clear();
    const addD = (iso, n) => new Date(Date.parse(iso + 'T00:00:00Z') + n * 864e5).toISOString().slice(0, 10);
    const ev = (id, name, first, n, reps, extra = {}) => { const dates = Array.from({ length: n }, (_, i) => addD(first, i)); const W = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
      const days = dates.map(d => W[new Date(d + 'T12:00:00Z').getUTCDay()]);
      const wk = (() => { const off = (new Date(first + 'T12:00:00Z').getUTCDay() + 6) % 7; return addD(first, 4 - off); })();
      T('events').set(id, { year: 2026, name, weekend: wk, startDate: dates[0], endDate: dates[n - 1], days, dates, booths: [{ label: '', days, dates, shifts: [{ label: 'Shift 1', slots: days.map((_, i) => ({ rep: reps[i] || '', ft: [] })) }] }], status: 'Booked', ...extra }); };
    ev('2026-m1', 'Heber Test Oktoberfest', '2026-10-10', 2, ['Eli', 'Sarah'], { vcNumber: '00500001' });
    ev('2026-m2', 'Havasu Test Craft Show', '2026-11-13', 2, ['Reed', 'Kendall'], { vcNumber: '00500002' });
    ev('2026-m3', 'Page Test Balloon Fest', '2026-11-07', 2, ['Eli'], { vcNumber: '00500003' });
    ev('2026-c1', 'Estimated Test Fair', '2026-12-05', 2, [], { datesEstimated: true, status: 'Prospective' });
    ev('2026-x1', 'Cancelled Test Fest', '2026-12-12', 2, ['Reed'], { status: 'Prospective' });
    ev('2026-p1', 'Promoter Test Market', '2026-12-19', 1, [], { status: 'Prospective' });
    T('event_contacts').set('2026-p1', { contact: 'Existing Person' });
    const vcRows = [
      { eventNumber: '00500001', name: 'Heber Test Oktoberfest', status: 'Booked', startDate: '2026-10-09', endDate: '2026-10-10' },
      { eventNumber: '00500002', name: 'Havasu Test Craft Show', status: 'Booked', startDate: '2026-11-14', endDate: '2026-11-15' },
      { eventNumber: '00500003', name: 'Page Test Balloon Fest', status: 'Booked', startDate: '2026-11-06', endDate: '2026-11-07' },
      ...Array.from({ length: 22 }, (_, i) => ({ eventNumber: String(510000 + i), name: `Filler Show ${String.fromCharCode(65 + i)}`, status: 'Booked', startDate: '2027-01-0' + (1 + (i % 9)), endDate: '2027-01-0' + (1 + (i % 9)) }))];
    const vcFile = path.join(home, 'br-vc.json'); fs.writeFileSync(vcFile, JSON.stringify({ coordinator: 'Matt Foss', rows: vcRows }));
    const outd = path.join(home, 'br-out');
    const envB = { ...childEnv(), PATH: process.env.PATH, HOME: home, BOARD_SUPABASE_URL: base, BOARD_SERVICE_KEY: 'test', BOARD_OUT_DIR: outd };
    const node = (script, ...a) => new Promise(res => execFile(process.execPath, [path.join(REPO, script), ...a], { env: envB }, (err, stdout, stderr) => res({ code: err ? err.code : 0, stdout, stderr })));
    r = await node('scripts/event-check.mjs', '--vc', vcFile, '--apply', '--date', '2026-10-01');
    ok(r.code === 0, 'board-research fixture: the event check ran: ' + r.stderr.slice(0, 200));
    const check = path.join(outd, 'event-check', 'latest.json'), tfile = path.join(home, 'br-targets.json'), mfile = path.join(home, 'br-mismatch.json');
    r = await node('scripts/board-research.mjs', 'targets', '--mode', 'mismatches', '--check', check, '--out', mfile, '--date', '2026-10-01');
    const mm = JSON.parse(fs.readFileSync(mfile, 'utf8'));
    ok(r.code === 0 && mm.targets.map(x => x.id).sort().join() === '2026-m1,2026-m2,2026-m3', 'board-research targets: the shows whose dates disagree with VC: ' + mm.targets.map(x => x.id).join());
    r = await node('scripts/board-research.mjs', 'targets', '--mode', 'full', '--check', check, '--out', tfile, '--date', '2026-10-01');
    const tg = JSON.parse(fs.readFileSync(tfile, 'utf8'));
    ok(r.code === 0 && tg.count === 6 && tg.targets[0].mismatch && tg.targets.find(x => x.id === '2026-p1').contact === 'Existing Person' && (fs.statSync(tfile).mode & 0o777) === 0o600, 'board-research targets (full): every upcoming show, disagreements first, contacts included, mode 600');
    { // where each show's board dates came from (2026-12-08): the report says "typed by hand" only when the board has no source
      const src = path.join(home, 'br-source.json');
      T('events').set('2026-m3', { ...T('events').get('2026-m3'), datesSource: { basis: 'researched', url: 'https://pagetest.org/', checkedAt: '2026-09-01' } });
      T('events').set('2026-p1', { ...T('events').get('2026-p1'), datesSource: { basis: 'vc', url: null, vcNumber: null, checkedAt: '2026-09-01' } });
      r = await node('scripts/board-research.mjs', 'targets', '--mode', 'full', '--check', check, '--out', src, '--date', '2026-10-01');
      const by = Object.fromEntries(JSON.parse(fs.readFileSync(src, 'utf8')).targets.map(x => [x.id, x]));
      ok(r.code === 0 && by['2026-m3'].datesSource === 'researched' && by['2026-p1'].datesSource === 'vc' && by['2026-m1'].datesSource === null && 'datesSource' in by['2026-c1'] && by['2026-c1'].datesSource === null,
        'board-research targets: each target carries its dates\' source (researched, vc, or null for none): ' + JSON.stringify(Object.values(by).map(x => [x.id, x.datesSource])));
      for (const id of ['2026-m3', '2026-p1']) { const e = T('events').get(id); delete e.datesSource; T('events').set(id, e); }
    }
    { // where each application date came from (2026-12-16, Alan: "fix the deadline gap"): the Show Research report lists the
      // real deadlines of every show in the run and leaves last year's estimate out, so the list says which is which
      const src = path.join(home, 'br-app-source.json'), keep = new Map(['2026-m1', '2026-m2', '2026-m3', '2026-c1', '2026-x1'].map(id => [id, JSON.parse(JSON.stringify(T('events').get(id)))]));
      const set = (id, x) => T('events').set(id, { ...T('events').get(id), ...x });
      set('2026-m1', { applyBy: '2026-09-20', applyBySource: { kind: 'research', url: 'https://hebertest.org/vendors', quote: 'Apply by September 20', checked: '2026-09-01' },
        applyOpens: '2026-08-01', applyOpensSource: { kind: 'manual', by: 'Matt Foss', at: '2026-08-02', found: { date: '2026-08-05', url: 'https://hebertest.org/vendors', quote: 'x', checked: '2026-09-01' } } });
      set('2026-m2', { applyBy: '2026-10-20', applyBySource: { kind: 'rolled', from: '2025-10-20', fromYear: 2025 }, applyOpens: '' });
      set('2026-m3', { applyBy: '2026-10-15' });                                             // saved before tags existed
      set('2026-c1', { applyBy: 'soon', applyBySource: { kind: 'manual', by: 'JP' } });     // not a date: no date, no source
      set('2026-x1', { applyBy: '2026-11-01', applyBySource: { kind: 'research', url: 'javascript:alert(1)' } });
      r = await node('scripts/board-research.mjs', 'targets', '--mode', 'full', '--check', check, '--out', src, '--date', '2026-10-01');
      const out = JSON.parse(fs.readFileSync(src, 'utf8')), by = Object.fromEntries(out.targets.map(x => [x.id, x])), J = JSON.stringify;
      ok(r.code === 0 && J(by['2026-m1'].applyBySource) === J({ kind: 'research', url: 'https://hebertest.org/vendors' }) && J(by['2026-m1'].applyOpensSource) === J({ kind: 'manual' })
        && J(by['2026-m2'].applyBySource) === J({ kind: 'rolled' }) && by['2026-m2'].applyOpensSource === null && J(by['2026-m3'].applyBySource) === J({ kind: 'manual', untagged: true })
        && by['2026-c1'].applyBySource === null && J(by['2026-x1'].applyBySource) === J({ kind: 'research' }) && by['2026-p1'].applyBySource === null && 'applyOpensSource' in by['2026-p1'],
        'board-research targets: each application date says where it came from (research and its page, manual, rolled; untagged: true for one saved before tags; null for none): ' + J(out.targets.map(x => [x.id, x.applyBySource, x.applyOpensSource])));
      ok(by['2026-m1'].applyBy === '2026-09-20' && by['2026-m1'].applyOpens === '2026-08-01' && by['2026-m3'].applyBy === '2026-10-15' && out.count === 6 && Object.keys(by).join() === out.targets.map(x => x.id).join()
        && !/Apply by September 20|Matt Foss|found/.test(J(out.targets.map(x => [x.applyBySource, x.applyOpensSource]))),
        'board-research targets: additive only (the dates, the count and the order as before); never the quote, who typed it, or a finding flagged on a typed date');
      for (const [id, e] of keep) T('events').set(id, e);
    }
    T('events').set('2026-x1', { ...T('events').get('2026-x1'), tier: 'Elite' });
    const efile = path.join(home, 'br-elite.json');
    r = await node('scripts/board-research.mjs', 'targets', '--mode', 'full', '--check', check, '--out', efile, '--date', '2026-10-01', '--skip-tiers', 'Elite');
    const el = JSON.parse(fs.readFileSync(efile, 'utf8'));
    ok(r.code === 0 && el.count === 5 && !el.targets.some(x => x.id === '2026-x1') && el.skippedTiers.map(x => x.id).join() === '2026-x1', 'board-research targets: an Elite show is never researched (Alan, 2026-09-24), and is counted');
    { const x1 = T('events').get('2026-x1'); delete x1.tier; T('events').set('2026-x1', x1); }
    { // a roll into next year: untouched shows more than 183 days out wait; a near one, or one somebody touched, is researched
      const rolled = { rolledFrom: '2026', datesEstimated: true, status: 'Prospective' };
      ev('2027-r-far', 'Rolled Far Test Fair', '2027-06-05', 2, [], { year: 2027, ...rolled });
      ev('2027-r-near', 'Rolled Near Test Fair', '2027-03-06', 2, [], { year: 2027, ...rolled });
      ev('2027-r-staffed', 'Rolled Staffed Test Fair', '2027-06-12', 2, ['Eli'], { year: 2027, ...rolled });
      ev('2027-r-booked', 'Rolled Booked Test Fair', '2027-06-19', 2, [], { year: 2027, ...rolled, status: 'Booked', vcNumber: '00500009' });
      // a sheet-sync roll-in (no rolledFrom, createdBy says so) is rolled too; a show the Sheet itself added is not
      const rolledIn = { datesEstimated: true, status: 'Prospective', createdBy: 'service:sheet-sync:roll-in' };
      ev('2027-ri-far', 'Rolled In Far Test Fair', '2027-07-10', 2, [], { year: 2027, ...rolledIn });
      ev('2027-ri-dated', 'Rolled In Dated Test Fair', '2027-07-17', 2, [], { year: 2027, ...rolledIn, datesEstimated: false });
      ev('2027-sync-far', 'Sheet Added Far Test Fair', '2027-07-24', 2, [], { year: 2027, ...rolledIn, createdBy: 'service:sheet-sync' });
      const rfile2 = path.join(home, 'br-rolled.json');
      r = await node('scripts/board-research.mjs', 'targets', '--mode', 'dates', '--check', check, '--out', rfile2, '--date', '2026-10-01');
      const rt = JSON.parse(fs.readFileSync(rfile2, 'utf8')), ids = rt.targets.map(x => x.id);
      ok(r.code === 0 && rt.rolledLater.map(x => x.id).sort().join() === '2027-r-far,2027-ri-far' && !ids.includes('2027-r-far') && !ids.includes('2027-ri-far')
        && ['2027-r-near', '2027-r-staffed', '2027-r-booked', '2027-ri-dated', '2027-sync-far'].every(id => ids.includes(id)) && /2 rolled for next year/.test(r.stderr),
        'board-research targets: an untouched rolled show (the board\'s roll or a sheet-sync roll-in) more than 183 days out is left for later, and counted; a near, dated or touched one, or one the Sheet added, is researched (Alan, 2026-10-24): ' + ids.join());
      for (const id of ['2027-r-far', '2027-r-near', '2027-r-staffed', '2027-r-booked', '2027-ri-far', '2027-ri-dated', '2027-sync-far']) T('events').delete(id);
    }
    const found =(s, e2, url, extra = {}) => ({ ok: true, result: { dates: { found: true, start: s, end: e2, confidence: 'official', sourceUrl: url, evidence: `the show runs ${s} to ${e2}`, cancelled: false, notYetAnnounced: false, note: '' }, summary: '', ...extra } });
    const none = { ok: true, result: { dates: { found: false, start: '', end: '', confidence: 'none', sourceUrl: '', evidence: '', cancelled: false, notYetAnnounced: false, note: '' }, summary: '' } };
    const research = { results: {
      '2026-m1': found('2026-10-09', '2026-10-10', 'https://www.hebertest.org/oktoberfest'),
      '2026-m2': none,
      '2026-m3': { ok: false, error: 'the lookup failed (API 529)' },
      '2026-c1': found('2026-12-05', '2026-12-06', 'https://estimatedtestfair.com/'),
      '2026-x1': { ok: true, result: { dates: { found: false, start: '', end: '', confidence: 'official', sourceUrl: 'https://cancelledtest.org/news', evidence: 'The 2026 festival is cancelled', cancelled: true, notYetAnnounced: false, note: '' }, summary: '' } },
      '2026-p1': found('2026-12-19', '2026-12-19', 'https://promotertest.com/market', {
        venue: { value: 'Test Park Pavilion', confidence: 'official', sourceUrl: 'https://promotertest.com/market' },
        address: { street: '12 Park Rd', city: 'Mesa Verde', state: 'AZ', zip: '85001', confidence: 'official', sourceUrl: 'https://promotertest.com/market' },
        promoter: { name: 'Promoter Test LLC', contactName: 'New Person', phone: '(480) 555-0199', email: 'promoter@example.com', website: 'https://promotertest.com', confidence: 'official', sourceUrl: 'https://promotertest.com/vendors' },
        indoorOutdoor: { value: 'outdoor', evidence: 'all booths are outdoors on the lawn', sourceUrl: 'https://promoterest.com/vendors' },
        boothCost: { amount: '150', note: '10x10', sourceUrl: 'https://promotertest.com/vendors' },
        application: { url: 'https://promotertest.com/apply', opens: '2026-09-01', opensQuote: 'Vendor applications open September 1', deadline: '2026-11-15', deadlineQuote: 'Applications are due November 15, 2026',
          confidence: 'official', sourceUrl: 'https://promotertest.com/apply' } }),
    } };
    const rfile = path.join(home, 'br-research.json'); fs.writeFileSync(rfile, JSON.stringify(research));
    const before = JSON.stringify(T('events').get('2026-m1'));
    r = await node('scripts/board-research.mjs', 'apply', '--targets', tfile, '--research', rfile, '--mode', 'full', '--label', 'preflight', '--date', '2026-10-01');
    let out = JSON.parse(fs.readFileSync(path.join(outd, 'research', 'latest.json'), 'utf8'));
    ok(r.code === 0 && !out.written && JSON.stringify(T('events').get('2026-m1')) === before && out.changes.length === 2, 'board-research apply (dry): lists the moves, writes nothing: ' + r.stderr.slice(0, 200));
    r = await node('scripts/board-research.mjs', 'apply', '--targets', tfile, '--research', rfile, '--mode', 'full', '--label', 'preflight', '--date', '2026-10-01', '--apply');
    out = JSON.parse(fs.readFileSync(path.join(outd, 'research', 'latest.json'), 'utf8'));
    const M1 = T('events').get('2026-m1'), M2 = T('events').get('2026-m2');
    ok(r.code === 0 && out.written, 'board-research apply: exits 0 and writes: ' + r.stderr.slice(0, 300));
    ok(M1.booths[0].days.join() === 'Friday,Saturday' && M1.booths[0].shifts[0].slots.map(x => x.rep).join() === ',Eli' && /per hebertest\.org/.test(M1.datesNote) && M1.datesSource.basis === 'researched', 'board-research: found online -> the web\'s dates win, noted on the board');
    const c1 = out.changes.find(x => x.id === '2026-m1');
    ok(c1.affected.length === 1 && c1.affected[0].rep === 'Sarah' && c1.affected[0].to === null && c1.applied, 'board-research: the rep whose day is gone is reported for the text');
    ok(c1.after && c1.after.first === '2026-10-09' && c1.after.startDate === '2026-10-09' && c1.after.endDate === '2026-10-10' && c1.vcRun && c1.vcRun.start === '2026-10-09', 'board-research: a move records the show as it now stands (what reps are told is compared against it)');
    ok(M2.booths[0].dates.join() === '2026-11-14,2026-11-15' && /Dates per VectorConnect 00500002; not confirmed online/.test(M2.datesNote) && M2.datesSource.basis === 'vc', 'board-research: not found online -> VC\'s dates, with a note on the board (Alan\'s rule)');
    ok(T('events').get('2026-m3').booths[0].dates.join() === '2026-11-07,2026-11-08' && out.failed.some(x => x.id === '2026-m3'), 'board-research: a failed lookup changes nothing (it is not "not found")');
    const C1 = T('events').get('2026-c1');
    ok(C1.datesEstimated === false && /confirmed on estimatedtestfair\.com/.test(C1.datesNote) && out.confirmed >= 2, 'board-research: confirmed dates clear the +364 guess');
    ok(out.cancelled.some(x => x.id === '2026-x1') && !out.cancelledAsk.length && !out.cancelledWritten.length && !T('events').get('2026-x1').dead,
      'board-research: in a run that is not first-pass or final-check (here --label preflight) a cancellation found online is reported, never written (as before)');
    const P1 = T('events').get('2026-p1'), PC = T('event_contacts').get('2026-p1');
    ok(P1.location === 'Test Park Pavilion' && P1.address === '12 Park Rd, Mesa Verde, AZ 85001' && P1.promoter === 'Promoter Test LLC' && P1.applyUrl === 'https://promotertest.com/apply' && P1.applyBy === '2026-11-15' && P1.cost === '$150' && P1.setting === 'outdoor', 'board-research (full): blanks filled from the official pages');
    ok(P1.applyOpens === '2026-09-01' && P1.applyBySource.kind === 'research' && P1.applyBySource.url === 'https://promotertest.com/apply' && /due November 15/.test(P1.applyBySource.quote)
      && P1.applyBySource.checked === '2026-10-01' && P1.applyOpensSource.kind === 'research' && out.appDates.found.length === 2, 'board-research (full): the application dates, each tagged Research with the page, its words and the day checked');
    ok(out.appDates.notFound.some(x => x.id === '2026-m1' && x.which === 'deadline') && /Application dates no page states yet/.test(fs.readFileSync(path.join(outd, 'reports', 'preflight-2026-10-01.md'), 'utf8')), 'board-research (full): a show no page gives application dates for is listed as not found');
    ok(PC.contact === 'Existing Person' && PC.phone === '(480) 555-0199' && PC.email === 'promoter@example.com' && !('phone' in P1), 'board-research (full): an existing contact is never overwritten; new contact details go to event_contacts');
    ok(out.fieldNotes.some(x => x.id === '2026-p1' && x.field === 'contact'), 'board-research (full): the different contact online is reported instead');
    const md = fs.readFileSync(path.join(outd, 'reports', 'preflight-2026-10-01.md'), 'utf8');
    ok(!md.includes('555-0199') && !md.includes('promoter@example') && !md.includes('New Person') && md.includes('Heber Test Oktoberfest'), 'board-research: the report carries no contact details');
    for (const id of ['2026-m1', '2026-m2']) T('events').set(id, JSON.parse(id === '2026-m1' ? before : JSON.stringify({ ...M2, booths: [{ ...M2.booths[0], days: ['Friday', 'Saturday'], dates: ['2026-11-13', '2026-11-14'] }], dates: ['2026-11-13', '2026-11-14'], days: ['Friday', 'Saturday'] })));
    r = await node('scripts/board-research.mjs', 'apply', '--targets', tfile, '--research', rfile, '--mode', 'dates', '--date', '2026-10-01', '--apply', '--max-date-changes', '1');
    ok(r.code === 5 && JSON.stringify(T('events').get('2026-m1')) === before, 'board-research: more date changes than the cap moves none (exit 5)');
    r = await node('scripts/board-research.mjs', 'targets', '--mode', 'dates', '--check', check, '--date', '2026-10-02');
    ok(r.code === 4, 'board-research targets: an event check from another day is refused (exit 4)');
    const { decideDates, decideFields, sameUrl } = await import(path.join(REPO, 'scripts/board-research.mjs'));
    ok(sameUrl('http://www.heberovergaard.org', 'https://heberovergaard.org/') && sameUrl('heberovergaard.org', 'https://heberovergaard.org/event/oktoberfest/', false) && !sameUrl('https://a.org/apply', 'https://a.org/apply-2027'), 'board-research: the same site is the same URL (http/https, www, trailing slash)');
    const sf = decideFields({ website: 'http://www.heberovergaard.org', applyUrl: 'https://heberovergaard.org/apply/' }, { promoter: { name: '', contactName: '', phone: '', email: '', website: 'https://heberovergaard.org/event/oktoberfest/', confidence: 'official', sourceUrl: 'https://heberovergaard.org/' },
      application: { url: 'https://www.heberovergaard.org/apply', deadline: '', confidence: 'official', sourceUrl: 'https://heberovergaard.org/apply' } });
    ok(!sf.changes.length, 'board-research (full): a website on the same site, or the same application page, is not a correction: ' + JSON.stringify(sf.changes));
    ok(decideDates({ vc: null }, { ok: false, notResearched: true, error: 'not researched: the run reached its $40 spend cap' }, { start: '2026-10-10', end: '2026-10-11' }).kind === 'not-researched', 'board-research: a show past the spend cap is "not researched", not a failed lookup');
    const two = found('2026-09-25', '2026-09-26', 'https://chilitest.org/');
    const dShort = decideDates({ vc: { number: '1', start: '2026-09-25', end: '2026-09-25' } }, two, { start: '2026-09-25', end: '2026-09-26' });
    const dSetup = decideDates({ vc: { number: '1', start: '2026-09-24', end: '2026-09-26' } }, two, { start: '2026-09-25', end: '2026-09-26' });
    ok(dShort.kind === 'confirmed' && dShort.vcDisagrees && dSetup.kind === 'confirmed' && !dSetup.vcDisagrees, 'board-research: VC holding one day of a two-day show is VC\'s to fix; a VC set-up day is not');
    const withReuse = { results: { ...research.results, '2026-m1': { ...research.results['2026-m1'], reused: 'confirmed' } }, model: 'claude-sonnet-5', meeting: '2027-01-13', perMeeting: 60, spentBefore: 12.5, cost: 3.1 };
    fs.writeFileSync(rfile, JSON.stringify(withReuse));
    r = await node('scripts/board-research.mjs', 'apply', '--targets', tfile, '--research', rfile, '--mode', 'full', '--label', 'preflight', '--date', '2026-10-01');
    const ru = JSON.parse(fs.readFileSync(path.join(outd, 'research', 'latest.json'), 'utf8'));
    ok(r.code === 0 && ru.counts.reused === 1 && ru.meeting === '2027-01-13' && ru.perMeeting === 60 && ru.spentBefore === 12.5 && ru.model === 'claude-sonnet-5' && /1 already known from earlier runs/.test(r.stdout), 'board-research: findings reused from earlier runs are counted, and the meeting\'s budget travels with the result');

    // a date MOVE needs the show's own page (2026-11-13): until then any confidence but "none" moved a show, so a
    // third-party listing could. A listing's dates are a question in the report; nothing is written from them.
    const listing = (s, e2) => { const f = found(s, e2, 'https://azfairs.example/listing'); f.result.dates.confidence = 'secondary'; return f; };
    const onBoard = { start: '2026-09-25', end: '2026-09-26' };
    const own = decideDates({ vc: null }, found('2026-10-02', '2026-10-03', 'https://chilitest.org/'), onBoard);
    ok(own.kind === 'move' && own.basis === 'researched' && own.truth.start === '2026-10-02' && own.source === 'https://chilitest.org/', 'board-research: the show\'s own page still moves a date');
    const q1 = decideDates({ vc: null }, listing('2026-10-02', '2026-10-03'), onBoard);
    ok(q1.kind === 'question' && q1.why === "azfairs.example (a third-party listing, not the show's own page) gives Oct 2-3; the board has Sep 25-26. Only the show's own page moves a date, so nothing was changed; if Oct 2-3 is right, change it on the board",
      'board-research: dates found only on a third-party listing never move a show; they are a question that says what the listing gives: ' + JSON.stringify(q1));
    const q2 = decideDates({ vc: { number: '1', start: '2026-09-25', end: '2026-09-26' } }, listing('2026-10-02', '2026-10-03'), onBoard);
    ok(q2.kind === 'question' && /the board has Sep 25-26 and VC Sep 25-26\./.test(q2.why), 'board-research: a listing against a board that VC agrees with is a question, and the question says what VC has');
    const q3 = decideDates({ vc: { number: '1', start: '2026-10-09', end: '2026-10-10' } }, listing('2026-10-02', '2026-10-03'), onBoard);
    ok(q3.kind === 'question' && /and VC Oct 9-10\./.test(q3.why), 'board-research: a listing that disagrees with the board and with VC moves nothing, not even to VC\'s dates (three answers: ask)');
    const v1 = decideDates({ vc: { number: '1', start: '2026-10-01', end: '2026-10-03' } }, listing('2026-10-02', '2026-10-03'), onBoard);
    ok(v1.kind === 'move' && v1.basis === 'vc' && v1.truth.start === '2026-10-01' && v1.truth.end === '2026-10-03' && !v1.source, 'board-research: a listing inside VC\'s run leaves it to the VC rule, as if nothing had been found online (VC\'s dates, never the listing\'s)');
    ok(decideDates({ vc: null }, listing('2026-09-25', '2026-09-26'), onBoard).kind === 'confirmed', 'board-research: a listing that agrees with the board moves nothing (as before)');
    const odd = found('2026-10-02', '2026-10-03', 'https://chilitest.org/'); odd.result.dates.confidence = 'high';
    ok(decideDates({ vc: null }, odd, onBoard).kind === 'question' && decideDates({ vc: null }, listing('2026-10-02', '2026-10-03'), null).kind === 'question', 'board-research: only "official" moves a date: any other label, or a show with no dates on the board, is a question');
    // end to end: m1 (board Oct 10-11, VC Oct 9-10) and c1 (no VC) each get a listing nobody else backs; m2's listing sits in VC's run
    const m1Before = JSON.stringify(T('events').get('2026-m1')), c1Before = JSON.stringify(T('events').get('2026-c1'));
    fs.writeFileSync(rfile, JSON.stringify({ results: { '2026-m1': listing('2026-10-16', '2026-10-17'), '2026-m2': listing('2026-11-14', '2026-11-15'), '2026-c1': listing('2026-12-12', '2026-12-13') } }));
    r = await node('scripts/board-research.mjs', 'apply', '--targets', tfile, '--research', rfile, '--mode', 'dates', '--label', 'date-research', '--date', '2026-10-01', '--apply');
    const lo = JSON.parse(fs.readFileSync(path.join(outd, 'research', 'latest.json'), 'utf8'));
    ok(r.code === 0 && JSON.stringify(T('events').get('2026-m1')) === m1Before && JSON.stringify(T('events').get('2026-c1')) === c1Before, 'board-research apply: a third-party listing writes nothing to the show: ' + r.stderr.slice(0, 200));
    ok(lo.questions.map(x => x.id).sort().join() === '2026-c1,2026-m1' && lo.questions.every(x => /azfairs\.example \(a third-party listing/.test(x.why) && x.source === 'https://azfairs.example/listing') && lo.counts.questions === 2,
      'board-research apply: each one is a question in the result (rsd-shift-picking puts the questions in the text and the email): ' + JSON.stringify(lo.questions.map(x => x.id)));
    const L2 = T('events').get('2026-m2');
    ok(lo.changes.map(x => x.id).join() === '2026-m2' && lo.changes[0].basis === 'vc' && lo.changes[0].applied && !lo.changes[0].source && L2.booths[0].dates.join() === '2026-11-14,2026-11-15' && L2.datesSource.basis === 'vc' && !L2.datesSource.url
      && /Dates per VectorConnect 00500002; not confirmed online/.test(L2.datesNote), 'board-research apply: the only move is the VC rule\'s, noted as VC\'s dates and not confirmed online; the listing is not its source');
    const lmd = fs.readFileSync(path.join(outd, 'reports', 'date-research-2026-10-01.md'), 'utf8');
    ok(/## Questions \(nothing changed\)\n- (Heber Test Oktoberfest|Estimated Test Fair): azfairs\.example \(a third-party listing/.test(lmd) && !/Heber Test Oktoberfest: Oct 10-11 ->/.test(lmd), 'board-research apply: the report lists them under Questions, not under Dates moved');

    // multi-week: one VC record over two board weeks is never moved, so the sweep's research leaves it out
    for (const t of Object.keys(db)) db[t].clear();
    ev('2026-w1', 'Quartz Test Show', '2027-01-15', 2, ['Eli'], { vcNumber: '00500009' });
    ev('2026-w2', 'Quartz Test Show', '2027-01-22', 2, ['Reed'], { vcNumber: '00500009' });
    fs.writeFileSync(vcFile, JSON.stringify({ coordinator: 'Matt Foss', rows: [{ eventNumber: '00500009', name: 'Quartz Test Show', status: 'Booked', startDate: '2027-01-16', endDate: '2027-01-24' }, ...vcRows.slice(3)] }));
    r = await node('scripts/event-check.mjs', '--vc', vcFile, '--apply', '--date', '2026-10-01');
    r = await node('scripts/board-research.mjs', 'targets', '--mode', 'mismatches', '--check', check, '--out', mfile, '--date', '2026-10-01');
    const mw = JSON.parse(fs.readFileSync(mfile, 'utf8'));
    r = await node('scripts/board-research.mjs', 'targets', '--mode', 'dates', '--check', check, '--out', tfile, '--date', '2026-10-01');
    const dw = JSON.parse(fs.readFileSync(tfile, 'utf8'));
    ok(mw.count === 0 && dw.targets.filter(x => x.multiWeek).length === 2 && dw.targets.find(x => x.id === '2026-w1').mismatch, 'board-research targets: a multi-week show is researched by the date runs but left out of the sweep\'s mismatches: ' + JSON.stringify({ mm: mw.count, mw: dw.targets.map(x => [x.id, x.multiWeek, x.mismatch]) }));

    // ---- the first pass and the final check (2026-12-08): cancelled shows, Vector date only, confirmed rows, held
    // moves, application-dates-only lookups, a row gone from the board
    for (const t of Object.keys(db)) db[t].clear();
    ev('2026-k-free', 'Free Cancel Test Fest', '2026-12-04', 2, []);
    ev('2026-k-staffed', 'Staffed Cancel Test Fest', '2026-12-11', 2, ['Reed', 'Eli']);
    ev('2026-k-staffed2', 'Second Staffed Cancel Test Fest', '2026-12-18', 2, ['Sam']);
    ev('2026-k-listing', 'Listing Cancel Test Fest', '2026-12-25', 2, []);
    ev('2026-v-est', 'Vector Est Test Fair', '2027-01-08', 2, [], { datesEstimated: true, status: 'Prospective', vcNumber: '00600001' });
    ev('2026-v-plain', 'Vector Plain Test Fair', '2027-01-15', 2, [], { vcNumber: '00600002' });
    ev('2026-cf-est', 'Confirmed Est Test Fair', '2027-01-22', 2, [], { datesEstimated: true, status: 'Prospective' });
    ev('2026-cf-plain', 'Confirmed Plain Test Fair', '2027-01-29', 2, []);
    ev('2026-app-only', 'App Only Test Fair', '2027-02-05', 2, []);
    const tgOf = (id, extra = {}) => { const e = T('events').get(id) || { name: 'Deleted Test Fair', startDate: '2027-02-12', endDate: '2027-02-13' };
      return { id, name: e.name, tier: 'Traditional', run: { start: e.startDate, end: e.endDate }, vc: null, mismatch: false, multiWeek: false, staffed: false, reps: [], datesEstimated: !!e.datesEstimated, ...extra }; };
    const vcOf = (n, s, e2) => ({ number: n, name: '', status: 'Booked', start: s, end: e2 });
    const ntfile = path.join(home, 'br-new-targets.json'), nrfile = path.join(home, 'br-new-research.json');
    fs.writeFileSync(ntfile, JSON.stringify({ targets: [tgOf('2026-k-free'), tgOf('2026-k-staffed', { staffed: true, reps: ['Reed', 'Eli'] }),
      tgOf('2026-k-staffed2', { staffed: true, reps: ['Sam'] }), tgOf('2026-k-listing'),
      tgOf('2026-v-est', { vc: vcOf('00600001', '2027-01-07', '2027-01-10') }), tgOf('2026-v-plain', { vc: vcOf('00600002', '2027-01-15', '2027-01-16') }),
      tgOf('2026-cf-est'), tgOf('2026-cf-plain'), tgOf('2026-app-only'), tgOf('2026-gone')] }));
    const cancelledAt = (url, confidence = 'official') => ({ ok: true, result: { dates: { found: false, start: '', end: '', confidence, sourceUrl: url, evidence: 'The 2026 festival is cancelled', cancelled: true, notYetAnnounced: false, note: '' }, summary: '' } });
    const appOnly = { ...found('2027-02-12', '2027-02-13', 'https://apponlytest.org/', { application: { url: 'https://apponlytest.org/apply', opens: '', opensQuote: '', deadline: '2027-01-10',
      deadlineQuote: 'Vendor applications are due January 10, 2027', confidence: 'official', sourceUrl: 'https://apponlytest.org/apply' } }), appDatesOnly: true };
    fs.writeFileSync(nrfile, JSON.stringify({ meeting: '2027-01-13', results: { '2026-k-free': cancelledAt('https://www.freecanceltest.org/news'), '2026-k-staffed': cancelledAt('https://staffedcanceltest.org/news'),
      '2026-k-staffed2': cancelledAt('https://secondstaffedtest.org/news'), '2026-k-listing': cancelledAt('https://azfairs.example/listing-cancelled', 'secondary'),
      '2026-v-est': none, '2026-v-plain': none, '2026-cf-est': found('2027-01-22', '2027-01-23', 'https://www.confirmedesttest.org/'), '2026-cf-plain': found('2027-01-29', '2027-01-30', 'https://confirmedplaintest.org/dates'),
      '2026-app-only': appOnly, '2026-gone': found('2027-02-12', '2027-02-13', 'https://deletedtest.org/') } }));
    const snap = () => JSON.stringify([...T('events').entries()]);
    const fresh = snap(), vPlain = JSON.stringify(T('events').get('2026-v-plain'));
    const newApply = (...more) => node('scripts/board-research.mjs', 'apply', '--targets', ntfile, '--research', nrfile, '--mode', 'full', '--label', 'first-pass', '--date', '2026-10-01', ...more);
    const latest = () => JSON.parse(fs.readFileSync(path.join(outd, 'research', 'latest.json'), 'utf8'));
    r = await newApply();
    let nw = latest();
    ok(r.code === 0 && snap() === fresh && !nw.written, 'first pass (dry): writes nothing: ' + r.stderr.slice(0, 200));
    ok((nw.cancelledWritten || []).map(x => x.id).join() === '2026-k-free' && (nw.cancelledAsk || []).map(x => x.id).join() === '2026-k-staffed,2026-k-staffed2', 'first pass (dry): lists the cancellation it would write and the one it would ask about: ' + JSON.stringify([nw.cancelledWritten, nw.cancelledAsk]));
    r = await newApply('--apply');
    nw = latest();
    const KF = T('events').get('2026-k-free'), KS = T('events').get('2026-k-staffed');
    ok(r.code === 0 && nw.written, 'first pass: exits 0 and writes: ' + r.stderr.slice(0, 300));
    ok(KF.status === 'Cancelled' && KF.dead === true && KF.datesNote === 'Cancelled per freecanceltest.org (checked 2026-10-01)'
      && JSON.stringify(KF.datesSource) === JSON.stringify({ basis: 'researched', url: 'https://www.freecanceltest.org/news', checkedAt: '2026-10-01' }),
      'cancelled, nobody staffed: marked Cancelled and dead on the board, the page as its source: ' + JSON.stringify([KF.status, KF.dead, KF.datesNote, KF.datesSource]));
    const cw = (nw.cancelledWritten || [])[0] || {};
    ok(nw.cancelledWritten.length === 1 && cw.id === '2026-k-free' && cw.name === 'Free Cancel Test Fest' && cw.tier === 'Traditional' && cw.source === 'https://www.freecanceltest.org/news', 'cancelled, nobody staffed: listed in cancelledWritten: ' + JSON.stringify(nw.cancelledWritten));
    const ca = (nw.cancelledAsk || []).find(x => x.id === '2026-k-staffed') || {};
    ok(KS.status === 'Booked' && !KS.dead && !KS.datesNote && nw.cancelledAsk.length === 2 && ca.id === '2026-k-staffed' && ca.tier === 'Traditional' && ca.source === 'https://staffedcanceltest.org/news' && ca.reps.join() === 'Reed,Eli',
      'cancelled, staffed: nothing written, a question in cancelledAsk with its reps: ' + JSON.stringify(nw.cancelledAsk));
    const KL = T('events').get('2026-k-listing'), kl = nw.questions.find(x => x.id === '2026-k-listing') || {};
    ok(KL.status === 'Booked' && !KL.dead && !KL.datesNote && kl.source === 'https://azfairs.example/listing-cancelled' && /not the show's own page\) says this year's show is cancelled/.test(kl.why || '')
      && !['cancelled', 'cancelledWritten', 'cancelledAsk'].some(k => nw[k].some(x => x.id === '2026-k-listing')),
      'cancelled per a third-party listing (confidence secondary), nobody staffed: a question with the page, the board unchanged: ' + JSON.stringify(kl));
    const VE = T('events').get('2026-v-est');
    ok(VE.datesEstimated === false && VE.datesNote === 'Dates match Vector; no page found (checked 2026-10-01)'
      && JSON.stringify(VE.datesSource) === JSON.stringify({ basis: 'vc', url: null, vcNumber: '00600001', checkedAt: '2026-10-01' }) && VE.startDate === '2027-01-08',
      'not found, estimated, Vector\'s run holds the board\'s: the guess is cleared and the source is Vector: ' + JSON.stringify([VE.datesEstimated, VE.datesNote, VE.datesSource]));
    const vo = Object.fromEntries((nw.vcOnlyRows || []).map(x => [x.id, x]));
    ok(vo['2026-v-est'] && vo['2026-v-est'].vcNumber === '00600001' && vo['2026-v-est'].vcRun.start === '2027-01-07' && vo['2026-v-est'].vcRun.end === '2027-01-10' && vo['2026-v-est'].tier === 'Traditional' && vo['2026-v-est'].name === 'Vector Est Test Fair'
      && !nw.unconfirmed.some(x => x.id === '2026-v-est'), 'not found, estimated, Vector agrees: listed in vcOnlyRows, not as unconfirmed: ' + JSON.stringify(nw.vcOnlyRows));
    ok(JSON.stringify(T('events').get('2026-v-plain')) === vPlain && vo['2026-v-plain'] && vo['2026-v-plain'].vcNumber === '00600002', 'not found, not estimated, Vector agrees: no patch (the dates are the team\'s), listed in vcOnlyRows');
    const cr = Object.fromEntries((nw.confirmedRows || []).map(x => [x.id, x]));
    ok(cr['2026-cf-est'] && cr['2026-cf-est'].host === 'confirmedesttest.org' && cr['2026-cf-est'].source === 'https://www.confirmedesttest.org/' && cr['2026-cf-est'].run.start === '2027-01-22' && cr['2026-cf-est'].run.end === '2027-01-23' && cr['2026-cf-est'].tier === 'Traditional'
      && cr['2026-cf-plain'] && cr['2026-cf-plain'].host === 'confirmedplaintest.org' && Object.keys(cr).length === 2, 'confirmed rows, estimated or not, are in confirmedRows with the page\'s host: ' + JSON.stringify(nw.confirmedRows));
    const AO = T('events').get('2026-app-only'), dateKeys = ['changes', 'confirmedRows', 'vcOnlyRows', 'unconfirmed', 'questions', 'notResearched', 'failed', 'cancelled', 'cancelledWritten', 'cancelledAsk', 'held', 'gone', 'vcDisagrees'];
    ok(AO.startDate === '2027-02-05' && !AO.datesNote && dateKeys.every(k => !(nw[k] || []).some(x => x.id === '2026-app-only')),
      'an application-dates-only lookup makes no date decision and is listed under none: ' + dateKeys.filter(k => (nw[k] || []).some(x => x.id === '2026-app-only')).join());
    ok(AO.applyBy === '2027-01-10' && AO.applyBySource.kind === 'research' && nw.appDates.found.some(x => x.id === '2026-app-only' && x.which === 'deadline'), 'an application-dates-only lookup still sets the application dates: ' + JSON.stringify([AO.applyBy, nw.appDates.found]));
    ok((nw.gone || []).length === 1 && nw.gone[0].id === '2026-gone' && nw.gone[0].name === 'Deleted Test Fair' && !T('events').has('2026-gone') && nw.failed.some(x => x.id === '2026-gone' && /no longer on the board/.test(x.why)),
      'a target no longer on the board is listed in gone (and failed: "no longer on the board"), nothing written: ' + JSON.stringify([nw.gone, nw.failed]));
    ok(nw.counts.cancelledWritten === 1 && nw.counts.cancelledAsk === 2 && nw.counts.vcOnly === 2 && nw.counts.gone === 1 && nw.counts.held === 0, 'the counts carry the new lists: ' + JSON.stringify(nw.counts));
    const nmd = fs.readFileSync(path.join(outd, 'reports', 'first-pass-2026-10-01.md'), 'utf8');
    ok(/Free Cancel Test Fest/.test(nmd) && /Staffed Cancel Test Fest/.test(nmd) && /Vector Est Test Fair/.test(nmd) && /Deleted Test Fair/.test(nmd), 'the report names the cancelled, Vector-only and gone rows');
    { // only a row the board no longer has: nothing written, exit 0
      const gt = path.join(home, 'br-gone-targets.json'); fs.writeFileSync(gt, JSON.stringify({ targets: [tgOf('2026-gone')] }));
      const before2 = snap();
      r = await node('scripts/board-research.mjs', 'apply', '--targets', gt, '--research', nrfile, '--mode', 'full', '--label', 'first-pass', '--date', '2026-10-01', '--apply');
      const g = latest();
      ok(r.code === 0 && !g.written && snap() === before2 && g.gone.map(x => x.id).join() === '2026-gone', 'a run whose only target is gone writes nothing and exits 0: ' + r.code + ' ' + r.stderr.slice(0, 200));
    }
    const noIds = snap();
    r = await newApply('--apply', '--cancel-staffed');
    ok(r.code === 1 && /--cancel-staffed needs the row ids/.test(r.stderr) && snap() === noIds, '--cancel-staffed with no ids is refused loudly, nothing written: ' + r.code + ' ' + r.stderr.slice(0, 200));
    const KT2before = JSON.stringify(T('events').get('2026-k-staffed2'));
    r = await newApply('--apply', '--cancel-staffed', '2026-k-staffed,2026-nope,2026-v-plain');
    nw = latest();
    const KS2 = T('events').get('2026-k-staffed');
    ok(r.code === 0 && KS2.status === 'Cancelled' && KS2.dead === true && KS2.datesNote === 'Cancelled per staffedcanceltest.org (checked 2026-10-01)' && KS2.datesSource.basis === 'researched' && KS2.datesSource.url === 'https://staffedcanceltest.org/news',
      '--cancel-staffed: the staffed cancellation is written the same way: ' + JSON.stringify([KS2.status, KS2.dead, KS2.datesNote]) + r.stderr.slice(0, 200));
    const cs = (nw.cancelledWritten || []).find(x => x.id === '2026-k-staffed') || {};
    ok(!nw.cancelledAsk.some(x => x.id === '2026-k-staffed') && cs.source === 'https://staffedcanceltest.org/news' && JSON.stringify(cs.affected) === JSON.stringify([{ rep: 'Reed', from: '2026-12-11', to: null }, { rep: 'Eli', from: '2026-12-12', to: null }]),
      '--cancel-staffed: listed in cancelledWritten, its reps\' days gone as for a move ({rep, from, to: null}): ' + JSON.stringify(nw.cancelledWritten));
    ok(JSON.stringify(T('events').get('2026-k-staffed2')) === KT2before && nw.cancelledAsk.map(x => x.id).join() === '2026-k-staffed2' && !nw.cancelledWritten.some(x => x.id === '2026-k-staffed2'),
      '--cancel-staffed <id>: a staffed cancellation whose id was not given stays a question, unchanged: ' + JSON.stringify(nw.cancelledAsk));
    const ign = Object.fromEntries((nw.cancelStaffedIgnored || []).map(x => [x.id, x.why]));
    ok(r.code === 0 && ign['2026-nope'] === 'not in this research file' && ign['2026-v-plain'] === 'its page does not say it is cancelled' && Object.keys(ign).length === 2
      && /2026-nope: not in this research file/.test(fs.readFileSync(path.join(outd, 'reports', 'first-pass-2026-10-01.md'), 'utf8')),
      '--cancel-staffed: an id that is not a staffed cancellation from the show\'s own page is ignored, with a line in the report: ' + JSON.stringify(nw.cancelStaffedIgnored));

    // held moves: more than --max-date-changes moves none, every one listed in held; a higher cap moves them all
    for (const t of Object.keys(db)) db[t].clear();
    const hids = Array.from({ length: 26 }, (_, i) => `2026-h${String(i).padStart(2, '0')}`);
    hids.forEach((id, i) => ev(id, `Held Test Show ${i}`, addD('2027-01-08', 7 * i), 2, []));
    ev('2026-h-cancel', 'Held Cancel Test Show', '2027-08-06', 2, []);
    const htfile = path.join(home, 'br-held-targets.json'), hrfile = path.join(home, 'br-held-research.json');
    fs.writeFileSync(htfile, JSON.stringify({ targets: [...hids, '2026-h-cancel'].map(id => tgOf(id)) }));
    fs.writeFileSync(hrfile, JSON.stringify({ meeting: '2027-01-13', results: Object.fromEntries(hids.map((id, i) => [id, found(addD('2027-01-08', 7 * i + 1), addD('2027-01-08', 7 * i + 2), `https://heldtest${i}.org/`)]).concat([['2026-h-cancel', cancelledAt('https://heldcanceltest.org/news')]])) }));
    const held0 = snap();
    const heldApply = max => node('scripts/board-research.mjs', 'apply', '--targets', htfile, '--research', hrfile, '--mode', 'dates', '--label', 'first-pass', '--date', '2026-10-01', '--apply', '--max-date-changes', max);
    r = await heldApply('25');
    const hd = latest(), h3 = (hd.held || []).find(x => x.id === '2026-h03') || {};
    const hc = (hd.held || []).find(x => x.id === '2026-h-cancel') || {};
    ok(r.code === 5 && snap() === held0 && !hd.changes.length && !hd.cancelledWritten.length && (hd.held || []).length === 27 && hd.held.filter(x => !x.cancel).length === 26,
      '26 moves and 1 cancellation with --max-date-changes 25: exit 5, nothing moved, nothing cancelled, all 27 held: ' + r.code + ' ' + (hd.held || []).length);
    ok(hc.cancel === true && hc.to === null && hc.source === 'https://heldcanceltest.org/news' && hc.host === 'heldcanceltest.org' && hc.from && hc.from.start === '2027-08-06' && hc.applied === false && !T('events').get('2026-h-cancel').dead,
      'an unstaffed cancellation from the show\'s own page counts toward the cap: held (cancel: true, a move\'s row shape), not written: ' + JSON.stringify(hc));
    ok(/27 changes at once \(26 date moves, 1 cancellation\) is more than 25; .*no dates were moved and no show was marked cancelled; all of them are held\. Filled or corrected fields, application dates, and the confirmed and Vector-date-only notes were written\./.test(hd.stopped || ''),
      'the exit-5 note says what was and was not written: ' + hd.stopped);
    ok(h3.from && h3.from.start === '2027-01-29' && h3.to && h3.to.start === '2027-01-30' && h3.to.end === '2027-01-31' && h3.source === 'https://heldtest3.org/' && h3.host === 'heldtest3.org' && h3.basis === 'researched' && h3.applied === false && Array.isArray(h3.affected),
      'each held row carries its from, to, page and reps, as a move\'s row does: ' + JSON.stringify(h3));
    ok(hd.counts.held === 27 && /Held/.test(fs.readFileSync(path.join(outd, 'reports', 'first-pass-2026-10-01.md'), 'utf8')), 'the held moves are counted and in the report');
    r = await heldApply('100000');
    const ha = latest();
    ok(r.code === 0 && ha.changes.length === 26 && ha.changes.every(c => c.applied) && !(ha.held || []).length && T('events').get('2026-h03').startDate === '2027-01-30'
      && T('events').get('2026-h-cancel').dead === true && ha.cancelledWritten.map(x => x.id).join() === '2026-h-cancel' && ha.cancelledWritten[0].applied, 'the same files with --max-date-changes 100000: all 26 applied: ' + r.code + ' ' + ha.changes.length);

    // only the two Show Research runs write cancellations; the booking sweep reports them, as it always has
    for (const t of Object.keys(db)) db[t].clear();
    ev('2026-s-free', 'Sweep Cancel Test Fest', '2026-12-04', 2, []);
    ev('2026-s-staffed', 'Sweep Staffed Cancel Test Fest', '2026-12-11', 2, ['Reed']);
    ev('2026-s-listing', 'Sweep Listing Cancel Test Fest', '2026-12-18', 2, []);
    const stfile = path.join(home, 'br-sweep-targets.json'), srfile = path.join(home, 'br-sweep-research.json');
    fs.writeFileSync(stfile, JSON.stringify({ targets: ['2026-s-free', '2026-s-staffed', '2026-s-listing'].map(id => tgOf(id)) }));
    fs.writeFileSync(srfile, JSON.stringify({ meeting: '2027-01-13', results: { '2026-s-free': cancelledAt('https://sweepcanceltest.org/news'), '2026-s-staffed': cancelledAt('https://sweepstaffedtest.org/news'),
      '2026-s-listing': cancelledAt('https://azfairs.example/sweep-listing', 'secondary') } }));
    const sweep0 = snap();
    const sweepApply = (lbl, ...more) => node('scripts/board-research.mjs', 'apply', '--targets', stfile, '--research', srfile, '--mode', 'full', '--label', lbl, '--date', '2026-10-01', '--apply', ...more);
    r = await sweepApply('booking-sweep', '--max-date-changes', '0', '--cancel-staffed', '2026-s-staffed');
    const sw = latest(), swmd = fs.readFileSync(path.join(outd, 'reports', 'booking-sweep-2026-10-01.md'), 'utf8');
    ok(r.code === 0 && snap() === sweep0 && !sw.written && sw.cancelled.map(x => x.id).sort().join() === '2026-s-free,2026-s-listing,2026-s-staffed'
      && !sw.cancelledWritten.length && !sw.cancelledAsk.length && !sw.held.length && !sw.stopped && !sw.questions.length,
      'booking sweep: an official unstaffed cancellation (and a staffed one, and a listing\'s) is only reported in cancelled, as before: nothing written, held, asked or counted toward the cap: ' + r.code + ' ' + JSON.stringify([sw.cancelled.map(x => x.id), sw.cancelledWritten, sw.held.length, sw.stopped]));
    ok(sw.cancelled.find(x => x.id === '2026-s-free').why === 'The 2026 festival is cancelled' && /## Cancelled, per the web \(not changed on the board\)\n- Sweep/.test(swmd)
      && sw.cancelStaffedIgnored.length === 1 && /never writes cancellations/.test(sw.cancelStaffedIgnored[0].why), 'booking sweep: its report still lists them under "Cancelled, per the web (not changed on the board)": ' + JSON.stringify(sw.cancelStaffedIgnored));
    r = await sweepApply('first-pass');
    const fpw = latest(), SF = T('events').get('2026-s-free');
    ok(r.code === 0 && SF.status === 'Cancelled' && SF.dead === true && fpw.cancelledWritten.map(x => x.id).join() === '2026-s-free' && fpw.cancelledAsk.map(x => x.id).join() === '2026-s-staffed'
      && !T('events').get('2026-s-listing').dead, 'first pass: the same official unstaffed cancellation is written: ' + r.code + ' ' + JSON.stringify([SF.status, SF.dead, fpw.cancelledWritten.map(x => x.id)]));
  });

  // ---- the redesigned Show Research runs (2026-12-08): one series key per multi-week show, and a --through range
  await section('board-research targets: series and range', async () => {
    const { seriesKey } = await import(path.join(REPO, 'scripts/lib/series.mjs'));
    ok(seriesKey('Tyson Wells Show WK 2') === seriesKey('Tyson Wells Show WK 1') && seriesKey('Tyson Wells Show WK 1') === 'tyson wells show',
      'lib/series.mjs seriesKey: the week marker is not part of a series: ' + seriesKey('Tyson Wells Show WK 2'));
    ok(seriesKey('Scottsdale Market January 2027') === seriesKey('Scottsdale Market February 2027') && seriesKey('Scottsdale Market January 2027') === 'scottsdale market',
      'lib/series.mjs seriesKey: month and year words are not part of a series: ' + seriesKey('Scottsdale Market January 2027'));
    for (const t of Object.keys(db)) db[t].clear();
    const addD = (iso, n) => new Date(Date.parse(iso + 'T00:00:00Z') + n * 864e5).toISOString().slice(0, 10);
    const W = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
    const ev = (id, name, first, n, extra = {}) => { const dates = Array.from({ length: n }, (_, i) => addD(first, i));
      const days = dates.map(d => W[new Date(d + 'T12:00:00Z').getUTCDay()]);
      const wk = (() => { const off = (new Date(first + 'T12:00:00Z').getUTCDay() + 6) % 7; return addD(first, 4 - off); })();
      T('events').set(id, { year: +id.slice(0, 4), name, weekend: wk, startDate: dates[0], endDate: dates[n - 1], days, dates,
        booths: [{ label: '', days, dates, shifts: [{ label: 'Shift 1', slots: days.map(() => ({ rep: '', ft: [] })) }] }], status: 'Booked', ...extra }); };
    const rolled = { rolledFrom: '2026', datesEstimated: true, status: 'Prospective' };
    ev('2027-fall-fest', 'Fall Test Festival', '2027-10-01', 3, rolled);            // rolled, estimated, unstaffed, Prospective, 290 days out
    ev('2028-jan-fair', 'January Test Fair', '2028-01-08', 2, rolled);              // past a 2027-12-31 bound
    ev('2027-tyson-wells-1', 'Tyson Wells Show WK 1', '2027-01-08', 3, { tier: 'Gold' });
    ev('2027-tyson-wells-2', 'Tyson Wells Show WK 2', '2027-01-15', 3, { tier: 'Gold' });
    ev('2027-scottsdale-jan', 'Scottsdale Market January 2027', '2027-01-23', 2);
    ev('2027-month-only', 'October 2027', '2027-10-15', 2);                         // no series key: its id keeps it apart
    const vcRows = Array.from({ length: 22 }, (_, i) => ({ eventNumber: String(520000 + i), name: `Filler Range Show ${String.fromCharCode(65 + i)}`, status: 'Booked', startDate: '2027-02-0' + (1 + (i % 9)), endDate: '2027-02-0' + (1 + (i % 9)) }));
    const vcFile = path.join(home, 'sr-vc.json'); fs.writeFileSync(vcFile, JSON.stringify({ coordinator: 'Matt Foss', rows: vcRows }));
    const outd = path.join(home, 'sr-out');
    const envB = { ...childEnv(), PATH: process.env.PATH, HOME: home, BOARD_SUPABASE_URL: base, BOARD_SERVICE_KEY: 'test', BOARD_OUT_DIR: outd };
    const node = (script, ...a) => new Promise(res => execFile(process.execPath, [path.join(REPO, script), ...a], { env: envB }, (err, stdout, stderr) => res({ code: err ? err.code : 0, stdout, stderr })));
    r = await node('scripts/event-check.mjs', '--vc', vcFile, '--apply', '--date', '2026-12-15');
    ok(r.code === 0, 'series and range fixture: the event check ran: ' + r.stderr.slice(0, 200));
    const check = path.join(outd, 'event-check', 'latest.json');
    // with --through: the rolled-for-later rule is off for the call, the bound decides
    const thru = path.join(home, 'sr-through.json');
    r = await node('scripts/board-research.mjs', 'targets', '--mode', 'dates', '--check', check, '--out', thru, '--date', '2026-12-15', '--through', '2027-12-31');
    const th = r.code === 0 ? JSON.parse(fs.readFileSync(thru, 'utf8')) : { targets: [], rolledLater: [] }, tids = th.targets.map(x => x.id);
    ok(r.code === 0 && tids.includes('2027-fall-fest') && !th.rolledLater.some(x => x.id === '2027-fall-fest'),
      'targets --through 2027-12-31: a rolled, estimated, unstaffed show on 2027-10-01 is researched, not left for later: ' + r.stderr.slice(0, 300) + ' ' + tids.join());
    ok(r.code === 0 && !tids.includes('2028-jan-fair') && !th.rolledLater.some(x => x.id === '2028-jan-fair'), 'targets --through 2027-12-31: a show starting 2028-01-08 is past the bound and left out: ' + tids.join());
    const tw1 = th.targets.find(x => x.id === '2027-tyson-wells-1'), tw2 = th.targets.find(x => x.id === '2027-tyson-wells-2');
    ok(!!tw1 && !!tw2 && tw1.series === tw2.series && tw1.series === '2027|tyson wells show', 'targets: the two Tyson Wells weeks share one series: ' + JSON.stringify([tw1 && tw1.series, tw2 && tw2.series]));
    const sc = th.targets.find(x => x.id === '2027-scottsdale-jan');
    ok(!!sc && sc.series === '2027|scottsdale market' && sc.series !== (tw1 || {}).series, 'targets: another show has its own series: ' + JSON.stringify(sc && sc.series));
    const mo = th.targets.find(x => x.id === '2027-month-only');
    ok(!!mo && mo.series === '2027|2027-month-only', 'targets: a name of only month and year words is a series of its own, never "2027|": ' + JSON.stringify(mo && mo.series));
    ok(th.targets.length > 0 && th.targets.every(x => typeof x.tier === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(x.start || '') && x.start === (x.run || {}).start && typeof x.series === 'string')
      && tw1 && tw1.tier === 'Gold' && tw1.start === '2027-01-08', 'targets: every target carries tier, start (its first selling day) and series: ' + JSON.stringify(th.targets.map(x => [x.id, x.tier, x.start, x.series])));
    // without --through: today's behaviour, pinned
    const plain = path.join(home, 'sr-plain.json');
    r = await node('scripts/board-research.mjs', 'targets', '--mode', 'dates', '--check', check, '--out', plain, '--date', '2026-12-15');
    const pl = r.code === 0 ? JSON.parse(fs.readFileSync(plain, 'utf8')) : { targets: [], rolledLater: [] };
    ok(r.code === 0 && pl.rolledLater.some(x => x.id === '2027-fall-fest') && !pl.targets.some(x => x.id === '2027-fall-fest') && pl.rolledLater.some(x => x.id === '2028-jan-fair'),
      'targets without --through: the 2027-10-01 rolled show is left for later as before: ' + JSON.stringify(pl.rolledLater.map(x => x.id)));
    r = await node('scripts/board-research.mjs', 'targets', '--mode', 'dates', '--check', check, '--out', plain, '--date', '2026-12-15', '--through', '2027-13-40');
    ok(r.code !== 0 && /--through/.test(r.stderr), 'targets --through: a bound that is not a date is refused, loudly: ' + r.stderr.slice(0, 200));
    for (const t of Object.keys(db)) db[t].clear();
  });

  await section('research runs: the done mark, from board-research apply (2026-11-13; first pass and final check 2026-12-08)', async () => {
    // apply --apply leaves out/research/done/<label>-<meeting>-on-<date>.json when it starts writing the board (state
    // "writing") and stamps it "done" when it finishes; board.mjs tick reads it: a finished run is not due again (the
    // tick's own rules are tested in 'board.mjs: tick and seed'; the round trip is checked here). Since 2026-12-08 the
    // runs are first-pass and final-check; the retired date-research and preflight leave no mark.
    for (const t of Object.keys(db)) db[t].clear();
    const show = (id, name, first, extra = {}) => { const dates = [first, new Date(Date.parse(first + 'T12:00:00Z') + 864e5).toISOString().slice(0, 10)], days = ['Saturday', 'Sunday'];
      T('events').set(id, { year: 2027, name, weekend: first, startDate: dates[0], endDate: dates[1], days, dates, booths: [{ label: '', days, dates, shifts: [{ label: 'Shift 1', slots: [{ rep: '', ft: [] }, { rep: '', ft: [] }] }] }], status: 'Prospective', ...extra }); };
    show('2027-wa', 'Window Test Fair', '2027-03-06'); show('2027-wb', 'Window Test Market', '2027-03-13');
    const outd = path.join(home, 'rw-out'), tfile = path.join(home, 'rw-targets.json'), rfile = path.join(home, 'rw-research.json');
    const node = (...a) => new Promise(res => execFile(process.execPath, [path.join(REPO, 'scripts/board-research.mjs'), ...a], { env: { ...childEnv(), PATH: process.env.PATH, HOME: home, BOARD_SUPABASE_URL: base, BOARD_SERVICE_KEY: 'test', BOARD_OUT_DIR: outd } }, (err, stdout, stderr) => res({ code: err ? err.code : 0, stdout, stderr })));
    const tgt = (id, name, start, end) => ({ id, name, run: { start, end }, vc: null, mismatch: false, staffed: false, reps: [], datesEstimated: false });
    fs.writeFileSync(tfile, JSON.stringify({ targets: [tgt('2027-wa', 'Window Test Fair', '2027-03-06', '2027-03-07'), tgt('2027-wb', 'Window Test Market', '2027-03-13', '2027-03-14')] }));
    const dates = (s, e2) => ({ found: true, start: s, end: e2, confidence: 'official', sourceUrl: 'https://windowtest.example/', evidence: `the show runs ${s} to ${e2}`, cancelled: false, notYetAnnounced: false, note: '' });
    const research = meeting => ({ ...(meeting ? { meeting } : {}), results: { '2027-wa': { ok: true, result: { dates: dates('2027-03-13', '2027-03-14'), summary: '' } },
      '2027-wb': { ok: true, result: { dates: dates('2027-03-13', '2027-03-14'), venue: { value: 'Window Test Hall', confidence: 'official', sourceUrl: 'https://windowtest.example/' }, summary: '' } } } });
    const apply = (label, date, ...more) => node('apply', '--targets', tfile, '--research', rfile, '--mode', 'full', '--label', label, '--date', date, ...more);
    const doneDir = path.join(outd, 'research', 'done'), marks = () => (fs.existsSync(doneDir) ? fs.readdirSync(doneDir).sort() : []);
    const waBefore = JSON.stringify(T('events').get('2027-wa'));
    fs.writeFileSync(rfile, JSON.stringify(research('2027-01-13')));
    r = await apply('first-pass', '2026-12-15');
    ok(r.code === 0 && marks().length === 0 && JSON.stringify(T('events').get('2027-wa')) === waBefore, 'run mark: a dry run for the meeting leaves no mark, so the real run is still due: ' + r.stderr.slice(0, 200));
    fs.writeFileSync(rfile, JSON.stringify(research(null)));
    r = await apply('first-pass', '2026-12-15', '--apply');
    ok(r.code === 0 && marks().length === 0 && T('events').get('2027-wa').startDate === '2027-03-13', 'run mark: a run that names no meeting (by hand) writes the board and leaves no mark: ' + r.stderr.slice(0, 200));
    T('events').set('2027-wa', JSON.parse(waBefore)); { const wb = T('events').get('2027-wb'); delete wb.location; T('events').set('2027-wb', wb); }
    fs.writeFileSync(rfile, JSON.stringify(research('2027-01-13')));
    failMerge = '2027-wb';                                       // the second show's write fails: the run dies while it is writing the board
    r = await apply('first-pass', '2026-12-15', '--apply');
    failMerge = null;
    const half = marks().length === 1 ? JSON.parse(fs.readFileSync(path.join(doneDir, marks()[0]), 'utf8')) : {};
    ok(r.code === 1 && /this write fails/.test(r.stderr) && T('events').get('2027-wa').startDate === '2027-03-13' && marks().join() === 'first-pass-2027-01-13-on-2026-12-15.json' && half.state === 'writing' && half.meeting === '2027-01-13' && half.label === 'first-pass',
      'run mark: a first pass that dies while writing the board (one show moved, the next write failed) has already left its mark, state "writing": ' + r.code + ' ' + marks().join());
    // end to end with the tick: it reads these very files (BOARD_OUT_DIR = this block's out dir)
    T('settings').set('division', { meetings: ['2027-01-13'] });
    const tickDue = async d => { const t = await board(['tick', '--json', '--date', d], { BOARD_OUT_DIR: outd }); return t.code === 0 ? JSON.parse(t.stdout).due.map(x => x.routine).join() : 'tick failed: ' + t.stderr; };
    ok((await tickDue('2026-12-16')) === 'first-pass', 'run mark → tick: a first pass that died while writing is still due the next day: ' + await tickDue('2026-12-16'));
    r = await apply('final-check', '2027-01-05', '--apply');
    const fc = 'final-check-2027-01-13-on-2027-01-05.json', full = marks().includes(fc) ? JSON.parse(fs.readFileSync(path.join(doneDir, fc), 'utf8')) : {};
    ok(r.code === 0 && marks().join() === `${fc},first-pass-2027-01-13-on-2026-12-15.json` && full.state === 'done' && full.label === 'final-check' && full.meeting === '2027-01-13' && full.date === '2027-01-05'
      && T('events').get('2027-wb').location === 'Window Test Hall' && (fs.statSync(path.join(doneDir, fc)).mode & 0o777) === 0o600, 'run mark: a final check that finishes stamps its mark "done": ' + marks().join() + r.stderr.slice(0, 200));
    r = await apply('first-pass', '2026-12-16', '--apply');
    const fp = 'first-pass-2027-01-13-on-2026-12-16.json', fpm = marks().includes(fp) ? JSON.parse(fs.readFileSync(path.join(doneDir, fp), 'utf8')) : {};
    ok(r.code === 0 && fpm.state === 'done' && fpm.label === 'first-pass', 'run mark: first-pass for 2027-01-13 writes first-pass-2027-01-13-on-<today>.json, state "done": ' + marks().join());
    ok((await tickDue('2026-12-17')) === '' && (await tickDue('2026-12-23')) === '', 'run mark → tick: once a first pass for the meeting finishes, the tick no longer shows it due: ' + await tickDue('2026-12-17'));
    ok((await tickDue('2027-01-06')) === '' && (await tickDue('2027-01-11')) === '', 'run mark → tick: the finished final check is not due again either: ' + await tickDue('2027-01-06'));
    const n = marks().length;
    r = await apply('preflight', '2027-01-11', '--apply');
    ok(r.code === 0 && marks().length === n, 'run mark: the retired preflight leaves no mark: ' + marks().join());
    r = await apply('date-research', '2027-01-06', '--apply');
    ok(r.code === 0 && marks().length === n, 'run mark: the retired date research leaves no mark: ' + marks().join());
    r = await apply('booking-sweep', '2027-01-15', '--apply');
    ok(r.code === 0 && marks().length === n, 'run mark: the booking sweep\'s research leaves none (it has its own days): ' + marks().join());
    for (const t of Object.keys(db)) db[t].clear();
  });

  await section('board roster sync (settings.roster follows the rep master list)', async () => {
    // fictional people only: this repo is public
    const rep = (id, name, tier, status = 'active', aliases = []) => ({ id, name, tier, status, aliases });
    const master = [
      rep('avery-stone', 'Avery Stone', 'Elite', 'active', ['Avery']), rep('blake-rivers', 'Blake Rivers', 'Varsity', 'active', ['B. Rivers']),
      rep('casey-moon', 'Casey Moon', 'JV', 'active', ['Casey M', 'Casey M.']), rep('casey-lake', 'Casey Lake', 'JV', 'active', ['Casey']),
      rep('drew-park', 'Drew Park', 'Freshmen', 'left'), rep('emery-cole', 'Emery Cole', 'Freshmen', 'left'),
      rep('finley-ash', 'Finley Ash', 'Freshmen'), rep('gray-hill', 'Gray Hill', 'Freshmen'), rep('harper-vale', 'Harper Vale', 'Freshmen'),
      rep('indy-reed', 'Indy Reed', 'Freshmen'), rep('jules-fox', 'Jules Fox', 'Freshmen'), rep('kai-brook', 'Kai Brook', 'Coordinator', 'active', ['Brook']),
      rep('lane-gale', 'Lane Gale', 'Leader'), rep('finley-oak', 'Finley Oak', 'Freshmen'),
    ];
    fs.mkdirSync(path.join(home, '.rsd'), { recursive: true });
    fs.writeFileSync(path.join(home, '.rsd', 'board.env'), `BOARD_SUPABASE_URL=${base}\nBOARD_SERVICE_KEY=test\nBOARD_ALAN_IMESSAGE=+15555550100\n`);
    const mdir = path.join(home, 'automations', 'rsd-rep-master-list', 'data'); fs.mkdirSync(mdir, { recursive: true });
    const mfile = path.join(mdir, 'roster.json'); fs.writeFileSync(mfile, JSON.stringify({ reps: master }));
    const boardRoster = ['Avery', 'B. Rivers', 'Casey', 'Casey M.', 'Drew', 'Emery', 'Finley A.', 'Gray', 'Brook', 'Oldtimer'];
    T('settings').set('division', { meetings: ['2027-01-15'], roster: boardRoster, name: 'Rising Sun Division' });

    r = await board(['roster', 'sync', '--json', '--from', mfile]);
    let p = JSON.parse(r.stdout);
    ok(r.code === 0 && p.changed && !p.applied && JSON.stringify(T('settings').get('division').roster) === JSON.stringify(boardRoster), 'roster sync: dry by default, nothing written');
    ok(JSON.stringify(p.removed.map(x => x.name)) === '["Drew","Emery"]', 'roster sync: the two who left come off: ' + JSON.stringify(p.removed));
    ok(JSON.stringify(p.added.map(x => `${x.name}=${x.rep}`).sort()) === JSON.stringify(['Finley O.=Finley Oak', 'Harper=Harper Vale', 'Indy=Indy Reed', 'Jules=Jules Fox', 'Lane=Lane Gale']), 'roster sync: new active reps are added, first name, or "First L." when it is taken: ' + JSON.stringify(p.added));
    ok(p.roster.includes('Lane') && p.added.some(x => x.rep === 'Lane Gale'), 'roster sync: a Leader goes on too (Alan, 2026-10-21: Luke Mills works shifts)');
    ok(JSON.stringify(p.unknown) === '["Oldtimer"]' && p.roster.includes('Oldtimer'), 'roster sync: a name the master list does not know is left alone, and named');
    ok(p.roster.includes('Casey') && p.roster.includes('Casey M.') && p.roster.includes('Finley A.') && p.roster.includes('Brook'), 'roster sync: existing spellings stay as they are (aliases, "First L.", a last-name nickname)');

    r = await board(['roster', 'sync', '--apply', '--from', mfile]);
    const st = T('settings').get('division');
    ok(r.code === 0 && /roster updated/.test(r.stdout) && JSON.stringify(st.former) === '["Drew","Emery"]' && !st.roster.includes('Drew') && st.roster.includes('Harper'), 'roster sync --apply: written, read back, the leavers kept in former: ' + r.stdout + r.stderr);
    ok(st.name === 'Rising Sun Division' && JSON.stringify(st.meetings) === '["2027-01-15"]', 'roster sync --apply: the rest of the settings are untouched');
    r = await board(['roster', 'sync', '--apply', '--from', mfile]);
    ok(r.code === 0 && /already matches/.test(r.stdout), 'roster sync: a second run changes nothing');

    // someone comes back: their old spelling, off former
    fs.writeFileSync(mfile, JSON.stringify({ reps: master.map(x => (x.id === 'drew-park' ? { ...x, status: 'active' } : x)) }));
    r = await board(['roster', 'sync', '--apply', '--json', '--from', mfile]); p = JSON.parse(r.stdout);
    ok(p.applied && p.back.length === 1 && p.back[0].name === 'Drew' && T('settings').get('division').roster.includes('Drew') && JSON.stringify(T('settings').get('division').former) === '["Emery"]', 'roster sync: a rep who rejoins gets their old spelling back');

    // guards: a master list that looks wrong, or too many off at once, changes nothing (exit 3)
    const before = JSON.stringify(T('settings').get('division'));
    fs.writeFileSync(mfile, JSON.stringify({ reps: master.slice(0, 3) }));
    r = await board(['roster', 'sync', '--apply', '--from', mfile]);
    ok(r.code === 3 && /REFUSED/.test(r.stdout) && JSON.stringify(T('settings').get('division')) === before, 'roster sync: a master list with too few active reps is refused, nothing written');
    const many = master.map(x => ({ ...x, status: 'left' })).concat(Array.from({ length: 12 }, (_, i) => rep(`new-${i}`, `New Person${i} Zed${i}`, 'Freshmen')));
    T('settings').set('division', { ...T('settings').get('division'), roster: Array.from({ length: 13 }, (_, i) => `Old${i}`).concat(['Avery', 'B. Rivers', 'Casey', 'Casey M.', 'Gray', 'Harper', 'Indy', 'Jules', 'Brook', 'Finley A.', 'Finley O.', 'Drew', 'Emery']) });
    fs.writeFileSync(mfile, JSON.stringify({ reps: many }));
    const before2 = JSON.stringify(T('settings').get('division'));
    r = await board(['roster', 'sync', '--apply', '--from', mfile]);
    ok(r.code === 3 && /would come off at once/.test(r.stdout) && JSON.stringify(T('settings').get('division')) === before2, 'roster sync: more than 12 off at once is refused unless --force: ' + r.stdout);
    r = await board(['roster', 'sync', '--from', path.join(home, 'nope.json')]);
    ok(r.code !== 0 && /cannot read the rep master list/.test(r.stderr), 'roster sync: no master list is a loud failure');

    // the tick runs it every morning: --dry prints the change; ROSTER-PAUSED stops this step alone
    fs.writeFileSync(mfile, JSON.stringify({ reps: master }));
    T('settings').set('division', { meetings: ['2027-01-15'], roster: boardRoster });
    fs.rmSync(path.join(stage, 'ROSTER-PAUSED'), { force: true });
    ranIn(path.join(stage, 'out'), 'final-check', '2027-01-15', '2027-01-05');   // Jan 14 below is an ordinary day: the final check finished 10 days before
    const tickpy = (...a) => run('/usr/bin/python3', ['-B', path.join(stage, 'deploy/tick.py'), '--dry', ...a]);
    r = await tickpy('--date', '2027-01-14');
    ok(r.code === 0 && /WOULD UPDATE THE ROSTER/.test(r.stdout) && /Off \(left the team\): Drew \(Drew Park\), Emery \(Emery Cole\)/.test(r.stdout) && /nothing due/.test(r.stdout) && JSON.stringify(T('settings').get('division').roster) === JSON.stringify(boardRoster), 'tick.py --dry: the roster change is printed, nothing written, the due list still decided: ' + r.stdout + r.stderr);
    fs.writeFileSync(path.join(stage, 'ROSTER-PAUSED'), '');
    r = await tickpy('--date', '2027-01-14');
    ok(r.code === 0 && /ROSTER-PAUSED present: roster not synced/.test(r.stdout) && !/WOULD UPDATE THE ROSTER/.test(r.stdout) && /nothing due/.test(r.stdout), 'tick.py: ROSTER-PAUSED stops the roster step alone');
    fs.rmSync(mfile);
    fs.rmSync(path.join(stage, 'ROSTER-PAUSED'));
    r = await tickpy('--date', '2027-01-14');
    ok(r.code === 0 && /WOULD POST TO SLACK/.test(r.stdout) && /no rep master list/.test(r.stdout) && /nothing due/.test(r.stdout), 'tick.py: no master list on the mini is an alert, and the tick carries on');
    fs.writeFileSync(path.join(stage, 'ROSTER-PAUSED'), '');
    fs.rmSync(path.join(home, '.rsd'), { recursive: true, force: true });   // as the blocks before left it: the next block checks a missing env
  });

  await section('board-api setSlot: one slot through set_slot (the coverage agent\'s move, stage 3)', async () => {
    // in-process against the stand-in server: these two win over ~/.rsd/board.env (loadEnv only fills what is unset)
    const keep = { url: process.env.BOARD_SUPABASE_URL, key: process.env.BOARD_SERVICE_KEY };
    process.env.BOARD_SUPABASE_URL = base; process.env.BOARD_SERVICE_KEY = 'test';
    try {
      const { boardApi } = await import((await import('url')).pathToFileURL(path.join(REPO, 'scripts', 'lib', 'board-api.mjs')).href);
      T('events').set('ss-1', { name: 'Slot test', booths: [{ label: '', days: ['Friday', 'Saturday'], shifts: [{ label: 'Shift 1', slots: [{ rep: 'Marcus R.', ft: ['Nina'] }, { rep: '', ft: [] }] }] }] });
      const api = boardApi({ actor: 'service:coverage' });
      const slot = () => T('events').get('ss-1').booths[0].shifts[0].slots;
      let r = await api.setSlot('ss-1', 0, 0, 0, { rep: 'Marcus R.', ft: ['Nina'] }, { rep: 'Jordan L.', ft: ['Nina'] });
      ok(r.ok && slot()[0].rep === 'Jordan L.' && JSON.stringify(slot()[0].ft) === '["Nina"]' && slot()[1].rep === '' && actors.has('service:coverage'),
        'setSlot: the slot still holds what was read, so it moves; the helper stays; the actor reaches the changelog');
      r = await api.setSlot('ss-1', 0, 0, 0, { rep: 'Marcus R.', ft: ['Nina'] }, { rep: 'Tyler B.', ft: [] });
      ok(!r.ok && r.why === 'changed' && r.now.rep === 'Jordan L.' && slot()[0].rep === 'Jordan L.', 'setSlot: a slot that changed since it was read is not touched, and the answer says what it holds');
      ok((await api.setSlot('ss-1', 0, 4, 0, { rep: '' }, { rep: 'x' })).why === 'gone' && (await api.setSlot('nope', 0, 0, 0, { rep: '' }, { rep: 'x' })).why === 'gone',
        'setSlot: a row or show that is not there is "gone", never a throw');
    } finally {
      T('events').delete('ss-1');
      if (keep.url === undefined) delete process.env.BOARD_SUPABASE_URL; else process.env.BOARD_SUPABASE_URL = keep.url;
      if (keep.key === undefined) delete process.env.BOARD_SERVICE_KEY; else process.env.BOARD_SERVICE_KEY = keep.key;
    }
  });

  await section('board-api setKioskDay: one Kiosk tab day through set_kiosk_day (ALMA Stats, 2026-12-06)', async () => {
    const keep = { url: process.env.BOARD_SUPABASE_URL, key: process.env.BOARD_SERVICE_KEY };
    process.env.BOARD_SUPABASE_URL = base; process.env.BOARD_SERVICE_KEY = 'test';
    try {
      const { boardApi } = await import((await import('url')).pathToFileURL(path.join(REPO, 'scripts', 'lib', 'board-api.mjs')).href);
      T('kiosks').set('2026-kd', { name: 'Kiosk test', shifts: { '2026-11-30': { rep: 'Joaquin' }, '2026-12-01': { rep: 'Kendall / Matt', note: 'Matt leaves at 3' } } });
      const api = boardApi({ actor: 'service:alma-stats' });
      const day = d => T('kiosks').get('2026-kd').shifts[d];
      let r = await api.setKioskDay('2026-kd', '2026-11-30', { rep: 'Joaquin' }, { rep: 'Joaquin', notWorked: true });
      ok(r.ok && day('2026-11-30').notWorked === true && day('2026-11-30').rep === 'Joaquin' && actors.has('service:alma-stats'),
        'setKioskDay: the day still holds what was read, so it is marked; the actor reaches the changelog');
      r = await api.setKioskDay('2026-kd', '2026-12-01', { rep: 'Kendall / Matt' }, { rep: 'Matt' });
      ok(!r.ok && r.why === 'changed' && r.now.note === 'Matt leaves at 3' && day('2026-12-01').rep === 'Kendall / Matt',
        'setKioskDay: a day that is not exactly what was read (its note) is not touched, and the answer says what it holds');
      ok((await api.setKioskDay('2026-kd', '2026-12-09', {}, { rep: 'x' })).why === 'gone' && (await api.setKioskDay('nope', '2026-11-30', {}, { rep: 'x' })).why === 'gone',
        'setKioskDay: a mall or day that is not there is "gone", never a throw');
    } finally {
      T('kiosks').delete('2026-kd');
      if (keep.url === undefined) delete process.env.BOARD_SUPABASE_URL; else process.env.BOARD_SUPABASE_URL = keep.url;
      if (keep.key === undefined) delete process.env.BOARD_SERVICE_KEY; else process.env.BOARD_SERVICE_KEY = keep.key;
    }
  });

  await section('index.html: safe saves, two coordinators at once (set_slot / set_booths, stage 3)', async () => {
    // The page's safe-save block, run by itself against a stand-in for the two database functions. The stand-in does
    // what supabase/schema.sql does (checked live in a rolled-back transaction on 2026-10-27); `between` lets a test
    // put another screen's save between this page's read and its write.
    const html = fs.readFileSync(path.join(REPO, 'index.html'), 'utf8');
    const m = html.match(/\/\* safe-saves:start[\s\S]*?\*\/([\s\S]*?)\/\* safe-saves:end \*\//);
    ok(!!m, 'index.html: the safe-saves block is marked');
    const P = new Function(m[1] + '\nreturn { slotOf, boothShape, saveSlotSafe, saveBoothsSafe, slotTaken, showChanged };')();
    const clone = x => JSON.parse(JSON.stringify(x));
    const mk = () => ({ id: 'e1', name: 'Test show', booths: [{ label: '', days: ['Friday', 'Saturday'], shifts: [{ label: 'Shift 1', slots: [{ rep: '', ft: [] }, { rep: '', ft: [] }] }] }] });
    const store = { row: mk() }; let between = null, calls = 0;
    const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
    const rpc = async (name, a) => {
      calls++;
      if (between) { const f = between; between = null; f(); }
      const d = store.row; if (!d || d.id !== a.p_event) return { ok: false, why: 'gone' };
      if (name === 'set_slot') {
        const sh = d.booths[a.p_booth] && d.booths[a.p_booth].shifts[a.p_shift]; if (!sh) return { ok: false, why: 'gone' };
        const cur = sh.slots[a.p_day] || {}, now = { rep: cur.rep || '', ft: cur.ft || [] };
        if (now.rep !== (a.p_seen.rep || '') || !same(now.ft, a.p_seen.ft || [])) return { ok: false, why: 'changed', now };
        sh.slots[a.p_day] = { ...cur, rep: a.p_value.rep, ft: a.p_value.ft }; return { ok: true, slot: sh.slots[a.p_day] };
      }
      if (name === 'set_booths') {
        if (!same(d.booths, a.p_seen)) return { ok: false, why: 'changed' };
        Object.assign(d, a.p_extra, { booths: a.p_booths }); return { ok: true };
      }
      throw new Error('unknown rpc ' + name);
    };
    const read = async () => clone(store.row);
    const names = () => store.row.booths.flatMap(b => b.shifts.flatMap(s => s.slots.map(x => x.rep)));

    // two pages that loaded the same show; each saves a different day
    let A = clone(store.row), B = clone(store.row);
    ok((await P.saveSlotSafe(rpc, A, 0, 0, 0, { rep: 'Ann', ft: [] })).ok, 'page A puts Ann on Friday');
    ok((await P.saveSlotSafe(rpc, B, 0, 0, 1, { rep: 'Bo', ft: [] })).ok, 'page B, which never saw Ann, puts Bo on Saturday');
    ok(same(names(), ['Ann', 'Bo']), 'both names are on the show (the old whole-show write put Friday back to empty)');
    // the old way, for the record: B writing its whole copy back would have lost Ann
    const old = clone(B.booths); old[0].shifts[0].slots[1] = { rep: 'Bo', ft: [] };
    ok(old[0].shifts[0].slots[0].rep === '', 'the whole-show copy page B held still had Friday empty: writing it back is what lost picks');

    // the same day from two pages: the second is refused and told who has it
    const r3 = await P.saveSlotSafe(rpc, B, 0, 0, 0, { rep: 'Cy', ft: [] });
    ok(!r3.ok && r3.why === 'changed' && r3.now.rep === 'Ann' && names()[0] === 'Ann', 'page B on Friday too: refused, Ann stays, and the answer says Ann has it');
    ok(/^Ann was just put in that spot on another screen, so nothing was saved/.test(P.slotTaken(r3.now))
      && /marked no shift/.test(P.slotTaken({ rep: '__X__' })) && /opened up/.test(P.slotTaken({ rep: '' })) && /changed/.test(P.slotTaken(null)),
      'what the coordinator is told: who has it, no shift, opened up');
    ok(same(P.slotOf(B, 0, 0, 0), { rep: '', ft: [] }) && P.slotOf(B, 0, 5, 0) === null && P.slotOf(null, 0, 0, 0) === null, 'slotOf: what the page saw, or nothing for a row that is not there');
    calls = 0; ok((await P.saveSlotSafe(rpc, B, 0, 3, 0, { rep: 'Cy' })).why === 'gone' && calls === 0, 'a slot the page does not have is never sent');
    ok((await P.saveSlotSafe(rpc, { ...A, booths: [{ ...A.booths[0], shifts: [{ label: 'x', slots: [{ rep: 'Ann', ft: [] }] }] }] }, 0, 0, 0, { rep: 'Ann', ft: ['Dee'] })).ok
      && same(store.row.booths[0].shifts[0].slots[0].ft, ['Dee']), 'a field-training helper added to a slot that still holds the lead');

    // a shift row added from a page whose names are out of date: made on a fresh copy, so nobody's name is lost
    A = clone(mk());   // A never saw Ann or Bo
    let r = await P.saveBoothsSafe(rpc, read, A, f => ({ booths: (bs => (bs[0].shifts.push({ label: 'Shift 2', slots: [{ rep: '', ft: [] }, { rep: '', ft: [] }] }), bs))(clone(f.booths)) }));
    ok(r.ok && store.row.booths[0].shifts.length === 2 && same(names(), ['Ann', 'Bo', '', '']), 'add a shift row from a page that never saw Ann or Bo: the row is added, both names stay');
    ok(same(r.patch.booths, store.row.booths), 'the patch handed back is what was written (the page keeps it, so a second tap sees the new row)');

    // someone saved a name between this page's read and its write: read again, and both stay
    A = clone(store.row);
    between = () => { store.row.booths[0].shifts[1].slots[0] = { rep: 'Eve', ft: [] }; };
    r = await P.saveBoothsSafe(rpc, read, A, f => ({ booths: (bs => (bs[0].label = 'Booth #1', bs))(clone(f.booths)), startDate: '2027-01-15' }));
    ok(r.ok && store.row.booths[0].label === 'Booth #1' && store.row.startDate === '2027-01-15' && names().includes('Eve'), 'a name saved between the read and the write: the write is refused once, read again, and Eve stays');

    // another page added or removed a booth or row: the index may point at another one now, so nothing is written
    const before = clone(store.row);
    A = clone(store.row); store.row.booths.push({ label: 'Booth #2', days: ['Friday'], shifts: [{ label: 'Shift 1', slots: [{ rep: '', ft: [] }] }] });
    const shaped = clone(store.row);
    r = await P.saveBoothsSafe(rpc, read, A, f => ({ booths: (bs => (bs[0].shifts.splice(1, 1), bs))(clone(f.booths)) }));
    ok(!r.ok && r.why === 'changed' && r.fresh && same(store.row, shaped), 'a booth added on another page: removing a row from the old copy writes nothing and hands back the show as it is');
    ok(same(before.booths, A.booths) && P.boothShape(before.booths) !== P.boothShape(shaped.booths) && P.boothShape(before.booths) === P.boothShape(before.booths.map(b => ({ ...b, shifts: b.shifts.map(s => ({ ...s, slots: [] })) }))),
      'boothShape: booths, days and row labels count, names do not');

    // kept changing: three tries, then it says so and has written nothing of its own
    A = clone(store.row); let n = 0;
    const rpc2 = async (name, a) => { n++; store.row.booths[0].shifts[0].slots[1] = { rep: 'R' + n, ft: [] }; return rpc(name, a); };
    const snap = clone(store.row.booths[0].label);
    r = await P.saveBoothsSafe(rpc2, read, A, f => ({ booths: (bs => (bs[0].label = 'Never', bs))(clone(f.booths)) }));
    ok(!r.ok && r.why === 'busy' && n === 3 && store.row.booths[0].label === snap, 'a show that changes between every read and write: 3 tries, then "busy", its own change never written');
    ok(P.showChanged.changed && P.showChanged.gone && P.showChanged.busy && P.showChanged.bad, 'every refusal has words for the coordinator');
    store.row = null;
    ok((await P.saveBoothsSafe(rpc, async () => null, A, f => ({ booths: f.booths }))).why === 'gone', 'a show removed meanwhile: gone, nothing written');

    // the page uses them: no slot or booth change writes a whole show copied from the page any more
    ok(/const r=await saveSlotSafe\(db\.rpc,e,bi,si,di,val\)/.test(html), 'setSlot saves one slot through set_slot');
    const whole = html.match(/patchEvent\((?:id|e\.id),\{booths\}\)/g) || [];
    ok(whole.length === 1 && /if\(!db\.rpc\)\{ const booths=withBooths[^\n]*return await patchEvent\(e\.id,\{booths\}\); \}/.test(html),
      'the only whole-booths patchEvent left is the read-only preview\'s (no rpc there)');
    ok((html.match(/await saveShow\(e,f=>/g) || []).length + (html.match(/!await saveShow\(e,f=>/g) || []).length >= 7 && /saveShow\(e,f=>recomputeDates\(f,v\)\)/.test(html),
      'add / remove a booth or a row, a booth\'s name, the spot tag and a date move all go through saveShow, built on the fresh copy');
    ok(/async rpc\(name,args\)\{ const \{data,error\}=await sb\.rpc\(name,args\); if\(error\) throw mapErr\(error\)/.test(html), 'the data layer\'s rpc maps a refusal like every other write (edit access)');
    const sql = fs.readFileSync(path.join(REPO, 'supabase', 'schema.sql'), 'utf8');
    for (const fn of ['set_slot', 'set_booths']) {
      const body = (sql.match(new RegExp(`create or replace function ${fn}\\([\\s\\S]*?end \\$\\$;`)) || [''])[0];
      ok(/if not \(is_editor\(\) or auth\.role\(\) = 'service_role'\) then raise exception 'not an editor' using errcode = '42501'/.test(body)
        && /for update/.test(body) && /p_actor is not null and auth\.role\(\) = 'service_role' then perform set_config\('board\.actor'/.test(body), `${fn}: editors only, locks the row, only the service key names the actor`);
      ok(new RegExp(`revoke all on function ${fn}\\(`).test(sql) && new RegExp(`revoke execute on function ${fn}\\([^)]*\\) from anon;`).test(sql) && new RegExp(`grant execute on function ${fn}\\([^)]*\\) to authenticated, service_role;`).test(sql), `${fn}: not callable by anon`);
    }
    ok(/x \?\| array\['booths', 'contact', 'phone', 'email'\]/.test(sql), 'set_booths never takes a promoter contact or a second booths into events');
  });

  await section('fill the days: one name on every open day of a row (Alan, 2026-12-18)', async () => {
    const { fillDaysTests } = await import(path.join(REPO, 'tests/fill-days.mjs'));
    await fillDaysTests({ ok, REPO });
  });

  await section('kiosk days: didn\'t work on the Kiosk tab (ALMA Stats marks it, 2026-12-06)', async () => {
    const html = fs.readFileSync(path.join(REPO, 'index.html'), 'utf8');
    const line = re => (html.match(re) || [''])[0];
    const K = new Function(line(/const kSame=[^\n]*/) + '\n' + line(/const kDayNext=[^\n]*/) + '\nreturn { kSame, kDayNext };')();
    ok(JSON.stringify(K.kDayNext({ rep: 'Joaquin', note: 'n', notWorked: true }, 'Joaquin')) === '{"rep":"Joaquin","note":"n","notWorked":true}',
      'kiosk: picking the same person again keeps the day\'s note and its "didn\'t work" mark');
    ok(JSON.stringify(K.kDayNext({ rep: 'Joaquin', note: 'n', notWorked: true }, 'Zach')) === '{"rep":"Zach"}', 'kiosk: another person starts clean');
    ok(JSON.stringify(K.kDayNext({ rep: 'Joaquin' }, 'Joaquin', true)) === '{"rep":"Joaquin","notWorked":true}'
      && JSON.stringify(K.kDayNext({ rep: 'Joaquin', notWorked: true }, 'Joaquin', false)) === '{"rep":"Joaquin"}',
      'kiosk: "didn\'t work" and "worked it after all" set and clear the mark');
    ok(JSON.stringify(K.kDayNext({ rep: 'A / B', notWorked: true }, 'A / B')) === '{"rep":"A / B"}' && JSON.stringify(K.kDayNext({ rep: '__X__' }, '__X__', true)) === '{"rep":"__X__"}',
      'kiosk: the mark is one person\'s, never a split or a closed day (as set_kiosk_day)');
    ok(!K.kSame({ rep: 'A' }, { rep: 'A', notWorked: true }) && K.kSame({ rep: 'A', notWorked: true }, { rep: 'A', notWorked: true }),
      'kiosk: a day read back is the same only with the same mark');
    ok(/async function setKioskDay\(id,date,rep,notWorked\)/.test(html) && /shifts\[date\]=kDayNext\(prev,rep,notWorked\)/.test(html)
      && /const next=kDayNext\(prev,rep\)/.test(html), 'kiosk: a day and a run of days are written through kDayNext');
    ok((html.match(/const nwt=day\.notWorked&&v&&v!=='__X__'&&!\/\\\/\/\.test\(v\)\?'<span class="nwtag">didn\\'t work<\/span>':''/g) || []).length === 2,
      'kiosk: the month view and the day cell draw the "didn\'t work" tag');
    ok(/if\(c\.past&&reps\.length===1\) u\+=c\.nw\?`<button class="pickrow util" data-v="__WORKED__"/.test(html)
      && /data-v="__NOTWORKED__" role="option">\$\{esc\(reps\[0\]\)\} didn't work this day/.test(html),
      'kiosk: the picker offers "didn\'t work this day" / "worked it after all" on a past day with one person');
    ok(/pickCtx=\{kind:'kiosk',[^}]*past:btn\.dataset\.kday<=iso\(TODAY\),nw:!!kd\.notWorked/.test(html)
      && /if\(v==='__NOTWORKED__'\|\|v==='__WORKED__'\)\{ if\(kReps\(c\.rep\)\.length!==1\) return; await savingSlot\(c\.btn,setKioskDay\(c\.id,c\.date,c\.rep,v==='__NOTWORKED__'\)\); return; \}/.test(html),
      'kiosk: a tap on either saves only that day, with the same person');
    ok(/if\(typeof notWorked==='boolean'&&\(prev\.rep\|\|''\)!==rep\)\{ toastErr\(`That day is \$\{prev\.rep==='__X__'\?'closed':kReps\(prev\.rep\|\|''\)\.join\(' \/ '\)\|\|'open'\} now: nothing was changed\.`\); build\(\); return false; \}/.test(html),
      'kiosk: the mark is refused when the fresh day is no longer that person (ALMA or another screen moved it), never written over them');
  });

  await section('stage 3 board fields: didn\'t work, MF, column C (Alan 2026-10-27, all defaults)', async () => {
    const html = fs.readFileSync(path.join(REPO, 'index.html'), 'utf8');
    const sql = fs.readFileSync(path.join(REPO, 'supabase', 'schema.sql'), 'utf8');
    // didn't work: set_slot takes it, only with a person on the slot, and a new person clears it
    const fn = (sql.match(/create or replace function set_slot\([\s\S]*?end \$\$;/) || [''])[0];
    ok(/if p_value \? 'notWorked' then/.test(fn) && /jsonb_typeof\(p_value->'notWorked'\) is distinct from 'boolean'/.test(fn) && /if nw and \(rep = '' or rep = '__X__'\)/.test(fn)
      && /elsif coalesce\(cur->>'rep', ''\) <> rep then nv := nv - 'notWorked'/.test(fn), 'set_slot: "didn\'t work" is a boolean, only on a person, and a different person in the slot clears it');
    const m = html.match(/\/\* safe-saves:start[\s\S]*?\*\/([\s\S]*?)\/\* safe-saves:end \*\//);
    const P = new Function(m[1] + '\nreturn { saveSlotSafe };')();
    const e = { id: 'e1', booths: [{ days: ['Friday'], shifts: [{ label: 'Shift 1', slots: [{ rep: 'Kendall', ft: [] }] }] }] };
    let sent = null; const rpc = async (n, a) => { sent = a; return { ok: true }; };
    await P.saveSlotSafe(rpc, e, 0, 0, 0, { rep: 'Kendall', ft: [], notWorked: true });
    ok(sent.p_value.notWorked === true && sent.p_seen.rep === 'Kendall', 'the page sends the mark with the slot it saw');
    await P.saveSlotSafe(rpc, e, 0, 0, 0, { rep: 'Alec', ft: [] });
    ok(!('notWorked' in sent.p_value), 'a plain pick sends no mark (the database clears it when the person changes)');
    ok(/past:!!day&&day<=iso\(TODAY\),nw:!!sl\.notWorked/.test(html) && /if\(pickCtx&&pickCtx\.past&&rep&&rep!=='__X__'&&!se\) u\+=pickCtx\.nw\?/.test(html)
      && /didn't work this day<\/button>/.test(html) && /worked it after all<\/button>/.test(html), 'the picker offers it only on a day that has come, with a person on it, never an SE day, and offers to take it back');
    ok(/v==='__NOTWORKED__'\|\|v==='__WORKED__'\)\{ const cs=/.test(html) && /val=\{rep:cs\.rep,ft:cs\.ft\|\|\[\],notWorked:v==='__NOTWORKED__'\}/.test(html), 'picking it keeps the person and their helpers, and sets or clears only the mark');
    ok(/nw=!!sl\.notWorked&&!!v&&v!=='__X__'/.test(html) && /<s>\$\{esc\(v\)\}<\/s>/.test(html) && /, didn\\'t work':''/.test(html) && /\.nwtag\{/.test(html), 'a marked slot: the name struck through, "didn\'t work" under it, and in the label a screen reader reads');
    // the Sheet sync keeps the mark where the same person still sits when a show's rows are rebuilt
    const S = await import(path.join(REPO, 'scripts/sheet-sync.mjs'));
    const PS = await import(path.join(REPO, 'scripts/parse-sheet.mjs'));
    const resolve = PS.makeRepResolver(['Cameron', 'Eli', 'Kendall', 'Sarah']);
    const kept = S.keepNotWorked([{ shifts: [{ slots: [{ rep: 'Kendall', ft: [] }, { rep: 'Sarah', ft: [] }, { rep: 'Cam', ft: [] }] }] }],
      [{ shifts: [{ slots: [{ rep: 'Kendall', notWorked: true }, { rep: 'Eli', notWorked: true }, { rep: 'Cameron', notWorked: true }] }] }], resolve)[0].shifts[0].slots;
    ok(kept[0].notWorked === true && !kept[1].notWorked && kept[2].notWorked === true, 'keepNotWorked: same person (Cam is Cameron) keeps it; a new person does not');
    const ev = (rows, extra = {}) => ({ name: 'Corn Fest', weekend: '2026-09-04', startDate: '2026-09-05', endDate: '2026-09-06', days: ['Saturday', 'Sunday'], dates: ['2026-09-05', '2026-09-06'],
      booths: [{ label: '', days: ['Saturday', 'Sunday'], dates: ['2026-09-05', '2026-09-06'], shifts: rows.map((reps, i) => ({ label: 'Shift ' + (i + 1), slots: reps.map(r => typeof r === 'string' ? { rep: r, ft: [] } : r) })) }], ...extra });
    const p = S.planEvent({ base: ev([['Cameron', 'Sarah']]), sheet: ev([['Cameron', 'Sarah'], ['Eli', '']]), board: ev([[{ rep: 'Cameron', ft: [], notWorked: true }, 'Sarah']]), resolve, vcRow: null, today: '2026-10-01' });
    ok(p.patch.booths && p.patch.booths[0].shifts.length === 2 && p.patch.booths[0].shifts[0].slots[0].notWorked === true && !p.patch.booths[0].shifts[0].slots[1].notWorked,
      'sync: the Sheet adds a shift row, the rebuilt show keeps Cameron\'s "didn\'t work"');
    const p2 = S.planEvent({ base: ev([['Cameron', 'Sarah']]), sheet: ev([['Eli', 'Sarah']]), board: ev([[{ rep: 'Cameron', ft: [], notWorked: true }, 'Sarah']]), resolve, vcRow: null, today: '2026-10-01' });
    ok(p2.patch.booths && p2.patch.booths[0].shifts[0].slots[0].rep === 'Eli' && !p2.patch.booths[0].shifts[0].slots[0].notWorked, 'sync: the Sheet puts someone else in that slot, and the mark goes with the old person');
    // MF: a tick in Plan mode, a pill when set
    ok(/<label class="tagfield mf" title="Column A on the Sheet"><span>MF<\/span><input type="checkbox" data-mf/.test(html) && /patchEvent\(id,\{flag:mf\.checked\?'MF':''\}\); if\(ok\) toast\(mf\.checked\?'Marked MF':'MF taken off'\); else mf\.checked=!mf\.checked;/.test(html)
      && /e\.flag==='MF'\?`<span class="acc mini pillish acc-none"/.test(html), 'MF: a tick beside Tier, Access and Booking in Plan mode, saved as flag "MF" or nothing, and a pill on the card');
    // column C: the decision and the command
    const N = await import(path.join(REPO, 'scripts/lib/sheet-notes.mjs'));
    ok(['Booked', ' booked ', 'Prospective', 'Pending', 'Pending Promoter Acceptance', 'In Progress', 'Ok to Book - need contract', 'Show full', 'CANCELLED', 'submitted', 'Booking Request Needed'].every(N.isStatusWord)
      && !['expensive, maybe 2027, not working', 'no dates 2026', 'vendors not allowed', 'waitlist', 'Highly Prospective?', 'promoter declined', '2027', 'no contract'].some(N.isStatusWord),
      'column C: a status word is replaced by the board\'s status; anything more is the team\'s words and moves to notes');
    const evs = [
      { id: 'a', name: 'A', weekend: '2027-01-15', sheetStatus: 'vendors not allowed', notes: 'call first' },
      { id: 'b', name: 'B', weekend: '2027-01-22', sheetStatus: 'Booked' },
      { id: 'c', name: 'C', weekend: '2027-01-08', sheetStatus: 'expensive' },
      { id: 'd', name: 'D', weekend: '2027-02-05', sheetStatus: 'no dates 2026', notes: 'x\nSheet column C (moved 2027-01-13): no dates 2026' },
      { id: 'f', name: 'F', weekend: '2027-03-05', sheetStatus: '' }];
    const plan = N.planSheetNotes(evs, { from: '2027-01-15', on: '2027-01-13' });
    ok(plan.move.length === 1 && plan.move[0].id === 'a' && plan.move[0].notes === 'call first\nSheet column C (moved 2027-01-13): vendors not allowed' && plan.words === 1 && plan.already === 1,
      'planSheetNotes: only the mirror\'s weekends, appended under what is there, never twice, status words and blanks left out');
    T('events').set('sn-1', { name: 'Notes Fair', weekend: '2027-05-07', sheetStatus: 'expensive, maybe 2027, not working', notes: 'Team note' });
    T('events').set('sn-3', { name: 'March Fair', weekend: '2027-03-12', sheetStatus: 'expensive, maybe 2027, not working', notes: '' });   // before the mirror's first weekend: the Sheet keeps it
    T('events').set('sn-2', { name: 'Word Fair', weekend: '2027-05-07', sheetStatus: 'Booked' });
    try {
      r = await board(['sheet-notes', '--json']); let j = JSON.parse(r.stdout);
      ok(r.code === 0 && j.move.some(x => x.id === 'sn-1') && !j.move.some(x => x.id === 'sn-2' || x.id === 'sn-3') && T('events').get('sn-1').notes === 'Team note', 'board sheet-notes: dry by default, lists what would move, writes nothing');
      r = await board(['sheet-notes', '--apply']);
      ok(r.code === 3 && /REFUSED: column C is still the team's until 2027-04-28/.test(r.stderr) && T('events').get('sn-1').notes === 'Team note', 'board sheet-notes --apply before the switch: refused (exit 3), nothing written');
      r = await board(['sheet-notes', '--apply', '--force', '--json']); j = JSON.parse(r.stdout);
      ok(r.code === 0 && j.applied >= 1 && /^Team note\nSheet column C \(moved \d{4}-\d{2}-\d{2}\): expensive, maybe 2027, not working$/.test(T('events').get('sn-1').notes), 'board sheet-notes --apply --force: appended under the team\'s note and read back');
      r = await board(['sheet-notes', '--json']); j = JSON.parse(r.stdout);
      ok(!j.move.some(x => x.id === 'sn-1') && j.already >= 1, 'a second run moves nothing again');
    } finally { for (const k of ['sn-1', 'sn-2', 'sn-3']) T('events').delete(k); }
    const cfg = JSON.parse(fs.readFileSync(path.join(REPO, 'config', 'event-check.json'), 'utf8'));
    ok(cfg.stage3 && cfg.stage3.cutover === '2027-04-28' && cfg.stage3.mirrorFrom === '2027-04-30', 'config: the one cutover date (Alan, 2026-12-24: the April 28 meeting, not January 13) and the first weekend the mirror owns');
    ok(cfg.stage3.copiesFrom === '2027-01-15' && cfg.sheets.every(b => b.handover.on === '2027-01-13'), 'config: until then the mirror\'s copies still start January 15, and the two books still hand over on January 13 (the Sheet stays the record)');
    // one date, said the same everywhere: nobody reads "January 13" as the day the board takes over
    const said = ['CLAUDE.md', 'docs/ROADMAP.md', 'docs/stage-3-january.md', 'docs/rulebook/schedule-board.md', 'index.html', 'config/event-check.json', ...['', 'lib/'].flatMap(d => fs.readdirSync(path.join(REPO, 'scripts', d)).filter(f => f.endsWith('.mjs')).map(f => 'scripts/' + d + f))];
    const stale = said.filter(f => /(until|from|the) January 13(, 2027)?[\s/*#]+(cutover|switch\b)|sync still runs until[\s/*#]+(the )?January 13|of the two books until January 13/.test(fs.readFileSync(path.join(REPO, f), 'utf8')));
    ok(!stale.length, 'nothing still says the board takes over on January 13: ' + stale.join(', '));
    const doc = fs.readFileSync(path.join(REPO, 'docs', 'stage-3-january.md'), 'utf8');
    ok(/## What must be true before April 28/.test(doc) && ['February 21', 'March 14', 'March 16', 'April 8', 'April 21', 'April 27'].every(d => doc.includes(d)), 'the stage 3 doc lists what must be true first, with dates');
  });

  await section('sheet mirror (stage 3): the layout, the comparison, the copies and the write', async () => {
    const R = await import(path.join(REPO, 'scripts/lib/mirror-render.mjs'));
    const X = await import(path.join(REPO, 'scripts/lib/mirror-compare.mjs'));
    const PS = await import(path.join(REPO, 'scripts/parse-sheet.mjs'));
    const resolve = PS.makeRepResolver(['Craig', 'Matt A.', 'Foss', 'Jason', 'Jeremy', 'Alec', 'Kendall', 'Eli', 'Braylee']);
    const show = (id, name, weekend, booths, extra = {}) => ({ id, name, weekend, year: 2027, status: 'Booked', tier: 'Traditional', startDate: weekend, endDate: weekend,
      days: booths[0] ? booths[0].days : ['Friday'], booths, ...extra });
    const booth = (label, days, rows) => ({ label, days, dates: [], shifts: rows.map((reps, i) => ({ label: 'Shift ' + (i + 1), slots: reps.map(r => (typeof r === 'string' ? { rep: r, ft: [] } : r)) })) });
    const evs = [
      show('a', 'Maricopa County Home & Garden Show', '2027-01-15', [booth('Booth #1 South Tent', ['Friday', 'Saturday', 'Sunday'], [['Foss', 'Foss', 'Foss']]), booth('Booth #2 (Ag Building)', [], [['Jeremy', 'Jeremy', { rep: 'Jeremy', ft: ['Braylee'] }]])],
        { tier: 'Elite', flag: 'MF', cost: '$10,000', costNum: 10000, startDate: '2027-01-15', endDate: '2027-01-17', cityState: 'Phoenix, AZ', location: 'State Fairgrounds', vcNumber: '00091019', vcStatus: 'Booked', bestCPO: '98k' }),
      show('m', 'Mesa Market Place Swapmeet', '2027-01-15', [booth('A Row', ['Fri', 'Sat', 'Sun'], [['Craig', 'Craig', 'Craig']]), booth('B Row', ['Fri', 'Sat', 'Sun'], [['Matt A.', '__X__', 'Matt A.']])], { startDate: '2027-01-15', endDate: '2027-01-17' }),
      show('k', 'Winter Fine Art', '2027-01-22', [booth('', ['Friday', 'Saturday'], [[{ rep: 'Eli', ft: [], notWorked: true }, 'Eli']])], { tier: 'Key', startDate: '2027-01-22', endDate: '2027-01-23' }),
      show('x', 'Too Early', '2027-01-08', [booth('', ['Friday'], [['Eli']])]),
    ];
    const rd = R.renderWeekends(evs, { from: '2027-01-15', to: '2027-01-29' });
    ok(R.bannerText('2027-01-15') === 'Weekend 01/15' && rd.rows.filter((_, i) => rd.kinds[i] === 'banner').length === 3 && rd.rows[0][1] === 'Weekend 01/15',
      'a banner for every weekend in range, empty ones too, "Weekend 01/15" in column B (the one form every reader takes)');
    ok(!rd.rows.some(row => row.includes('Too Early')), 'a show before the first owned weekend is not written');
    const ev = rd.rows.find(row => row[4] === 'Maricopa County Home & Garden Show');
    ok(ev[0] === 'MF' && ev[1] === 'Elite' && ev[2] === 'Booked' && ev[3] === '98k' && ev.slice(5, 8).join() === 'Friday,Saturday,Sunday' && ev[12] === 10000 && ev[13] === '2027-01-15' && ev[14] === '2027-01-17' && ev[15] === 'Phoenix, AZ' && ev[25] === 'Booked' && ev[26] === '00091019',
      'the event row: flag, Elite, the board\'s status, Best CPO, name, days, cost, dates, city, VC status and number in their columns');
    ok(rd.rows.some(row => row[4] === 'Booth #2 (Ag Building)') && rd.rows.some(row => row[4] === 'Booth #1 South Tent'), 'each booth of a show with several gets its "Booth #N" row');
    const jer = rd.rows.find(row => row[5] === 'Jeremy');
    ok(jer && jer.slice(5, 8).join('|') === 'Jeremy|Jeremy|Jeremy (ft. Braylee)', 'a booth with no days of its own is written under the show\'s days; a helper is "(ft. Name)"');
    ok(rd.rows.some(row => row[4] === 'Mesa Market Place Swapmeet A Row') && rd.rows.some(row => row[4] === 'Mesa Market Place Swapmeet B Row') && rd.rows.some(row => row.slice(5, 8).join('|') === 'Matt A.|X|Matt A.'),
      'Mesa: one board show back to the Sheet\'s two rows, A Row and B Row; no shift is "X"');
    const iTitle = rd.rows.findIndex(row => row[4] === 'Maricopa County Home & Garden Show'), iK = rd.rows.findIndex(row => row[4] === 'Winter Fine Art');
    ok(rd.colors[iTitle][4] === '#9900ff' && rd.colors[iK][4] === '#46bdc6' && rd.colors[rd.rows.findIndex(row => row[4] === 'Mesa Market Place Swapmeet A Row')][4] === '#000000', 'title color by tier: purple Elite, teal Key, black Traditional');
    const iEli = iK + 1;
    ok(rd.colors[iEli][5] === R.NOT_WORKED && rd.colors[iEli][6] === '#46bdc6', '"didn\'t work" is a red name; the next day\'s name keeps the show\'s color');
    // the picking order's own parser (rsd-shift-picking lib/schedule.js, when that checkout is here): what the colors mean to it
    const spPath = path.join(os.homedir(), 'automations', 'rsd-shift-picking', 'lib', 'schedule.js');
    if (fs.existsSync(spPath)) {
      const { parseSchedule } = (await import('module')).createRequire(import.meta.url)(spPath);
      const grid = { values: [new Array(27).fill(''), ...rd.rows], fontColors: [[], ...rd.colors] };
      const ps = parseSchedule(grid, { sourceName: 'mirror test', fontColors: grid.fontColors }).shifts;
      const at = (name, date) => ps.filter(s => s.date === date && String(s.repName || '').toLowerCase().startsWith(name.toLowerCase()));
      ok(at('Eli', '2027-01-22')[0] && at('Eli', '2027-01-22')[0].dead === true && at('Eli', '2027-01-23')[0] && at('Eli', '2027-01-23')[0].dead === false,
        'picking order: the red name is a shift not worked, the next day is worked');
      ok(at('Eli', '2027-01-23')[0].scheduledType === 'Key' && at('Matt F', '2027-01-15').concat(at('Foss', '2027-01-15'))[0].scheduledType === 'Key', 'picking order: teal is Key, purple (Elite) is Key');
      ok(['2027-01-15', '2027-01-16', '2027-01-17'].every(d => at('Craig', d).length === 1) && ['2027-01-15', '2027-01-17'].every(d => at('Matt', d).some(s => /aragon|matt a/i.test(s.repName))) && !at('Matt A', '2027-01-16').length,
        'picking order: Mesa\'s A and B rows both count, every day dated, and "X" is no shift');
      ok(ps.filter(s => /jeremy/i.test(s.repName)).length === 3 && ps.filter(s => /jeremy/i.test(s.repName)).every(s => /maricopa/i.test(s.event)), 'picking order: shifts under a "Booth #2" row count for the show above');
    } else console.log('  (picking order\'s parser not on this machine: its checks were not run)');
    // the board's own parser reads it back as the board
    ok(X.compareBoard(evs, rd, { from: '2027-01-15', to: '2027-01-29', resolve }).length === 0, 'round trip: the board\'s parser reads the rendered rows back as the board (Mesa merged, booths, helpers, dates)');
    // the comparison: paired by rep and day, then by show words
    ok(X.sameShow('Maricopa County Home & Garden Show\n(South Entrance Tent) (3134/3136)', 'Maricopa County Home & Garden Show') && X.sameShow('Maricopa Booth #2 (Ag Building)', 'Maricopa County Home & Garden Show')
      && !X.sameShow('4th Ave Street Fair Spring', 'Prescott Off Street Festival'), 'sameShow: Maricopa\'s booth rows are the show; two street festivals are not');
    ok(X.bannerFriday('Weekend 1/15', { seasonYear: 2026 }) === '2027-01-15' && X.bannerFriday('weekend 10-09', { seasonYear: 2026 }) === '2026-10-09' && X.bannerFriday('Weekend 05/29', { seasonYear: 2026 }) === '2027-05-28',
      'bannerFriday: a January header is the next year in a fall-start book; a Saturday header is its Friday');
    const sh = (date, repId, event, extra = {}) => ({ date, repId, repName: repId, event, dead: false, tentative: false, scheduledType: 'Traditional', nonSelling: false, ...extra });
    const cmp = X.comparePicking(
      [sh('2027-01-15', 'foss', 'Maricopa County Home & Garden Show\n(South Tent)'), sh('2027-01-16', 'eli', 'Winter Fine Art', { dead: true, status: 'Prospective' }), sh('2027-01-22', 'kendall', 'Buckeye Days'), sh('2027-02-20', 'eli', 'Out Of Range')],
      [sh('2027-01-15', 'foss', 'Maricopa County Home & Garden Show'), sh('2027-01-16', 'eli', 'Winter Fine Art', { status: 'Booked' }), sh('2027-01-29', 'craig', 'Mesa Market Place Swapmeet A Row')],
      { from: '2027-01-15', to: '2027-01-29', explain: (k) => k });
    ok(cmp.same === 1 && cmp.renamed === 1 && cmp.changed.length === 1 && cmp.changed[0].fields.dead.real === true && cmp.onlyReal.length === 1 && cmp.onlyReal[0].why === 'real' && cmp.onlyMirror.length === 1 && cmp.onlyMirror[0].why === 'mirror',
      'comparePicking: the same rep and day at the same show pairs (renamed counted), a dead flag that differs is listed, one-sided shifts carry the reason, out-of-range days are left out');

    // the copies and the write, against a stand-in for Google
    const cfg = JSON.parse(fs.readFileSync(path.join(REPO, 'config', 'event-check.json'), 'utf8'));
    const jm = cfg.sheets.find(b => b.key === 'jan-may'), sf = cfg.sheets.find(b => b.key === 'sept-feb');
    const G = new Map(); let nextId = 1, calls = [];
    const cell = v => (v === '' ? {} : typeof v === 'number' ? { userEnteredValue: { numberValue: v } } : { userEnteredValue: { stringValue: String(v) } });
    const book = (title, tab, rows) => ({ title, tabs: [{ sheetId: 7, title: tab, rowCount: rows.length, columnCount: 27, cells: rows.map(r => r.map(cell)) }] });
    const realRows = tab => [['', '', 'Status', 'BEST CPO', 'Event Description'], ['', 'Weekend 1/1'], ['', '', 'Booked', '', 'New Year Show', 'Friday'], ['', '', '', '', 'Shift 1', 'Eli'],
      ['', 'Weekend 1/15'], ['', '', 'Prospective', '', 'Old Row', 'Friday'], ['', '', '', '', 'Shift 1', 'Kendall'], ['', 'Weekend 1/22'], ['', '', '', '', 'Stray']];
    G.set(jm.fileId, book('Jan-May Show Shift Schedule', '2027', realRows('2027')));
    G.set(sf.fileId, book('Sept-Feb Show Shift Schedule', '2026', realRows('2026')));
    const gsrv = http.createServer((req, res) => { let body = ''; req.on('data', c => body += c); req.on('end', () => {
      const u = new URL(req.url, 'http://g'), send = (code, v) => { res.writeHead(code, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(v)); };
      calls.push(req.method + ' ' + u.pathname);
      if (u.pathname === '/token') return send(200, { access_token: 'at', expires_in: 3600 });
      if (req.headers.authorization !== 'Bearer at') return send(401, { error: { message: 'no' } });
      const m = u.pathname.match(/^\/v4\/spreadsheets(?:\/([^/:]+))?(?:\/sheets\/(\d+):copyTo|:(batchUpdate))?$/);
      if (!m) return send(404, { error: { message: 'unknown ' + u.pathname } });
      const [, id, copySheet, bu] = m, s = id && G.get(id);
      const props = t => ({ sheetId: t.sheetId, title: t.title, index: s.tabs.indexOf(t), gridProperties: { rowCount: t.rowCount, columnCount: t.columnCount } });
      if (!id && req.method === 'POST') { const nid = 'COPY' + (nextId++); G.set(nid, { title: JSON.parse(body).properties.title, tabs: [{ sheetId: 0, title: 'Sheet1', rowCount: 1000, columnCount: 26, cells: [] }] }); const n = G.get(nid);
        return send(200, { spreadsheetId: nid, properties: { title: n.title }, sheets: [{ properties: { sheetId: 0, title: 'Sheet1' } }] }); }
      if (!s) return send(404, { error: { message: 'no spreadsheet ' + id } });
      if (copySheet) { const t = s.tabs.find(x => x.sheetId === +copySheet), d = G.get(JSON.parse(body).destinationSpreadsheetId);
        const nt = { ...JSON.parse(JSON.stringify(t)), sheetId: 100 + d.tabs.length, title: 'Copy of ' + t.title }; d.tabs.push(nt); return send(200, { sheetId: nt.sheetId, title: nt.title }); }
      if (bu) { for (const q of JSON.parse(body).requests) {
          if (q.updateSheetProperties) { const p = q.updateSheetProperties.properties, t = s.tabs.find(x => x.sheetId === p.sheetId);
            if (p.title) t.title = p.title; if (p.gridProperties) { if (p.gridProperties.rowCount) { t.rowCount = p.gridProperties.rowCount; t.cells.length = Math.min(t.cells.length, t.rowCount); } if (p.gridProperties.columnCount) t.columnCount = p.gridProperties.columnCount; } }
          if (q.deleteSheet) s.tabs = s.tabs.filter(x => x.sheetId !== q.deleteSheet.sheetId);
          if (q.updateCells) { const g = q.updateCells.range, t = s.tabs.find(x => x.sheetId === g.sheetId);
            if (g.endRowIndex > t.rowCount) return send(400, { error: { message: 'range past the grid' } });
            for (let i = g.startRowIndex; i < g.endRowIndex; i++) { t.cells[i] = []; const src = (q.updateCells.rows || [])[i - g.startRowIndex] || { values: [] }; for (let c = 0; c < 27; c++) t.cells[i][c] = JSON.parse(JSON.stringify((src.values || [])[c] || {})); } } }
        return send(200, { spreadsheetId: id }); }
      if (u.searchParams.get('includeGridData') === 'true') { const rg = u.searchParams.get('ranges').match(/^'(.+)'!A(\d+):AA(\d+)$/), t = s.tabs.find(x => x.title === rg[1].replace(/''/g, "'"));
        const rows = []; for (let i = +rg[2] - 1; i < Math.min(+rg[3], t.rowCount); i++) rows.push({ values: (t.cells[i] || []).map(c => ({ effectiveValue: c.userEnteredValue, userEnteredFormat: c.userEnteredFormat })) });
        return send(200, { sheets: [{ properties: props(t), data: [{ startRow: +rg[2] - 1, rowData: rows }] }] }); }
      return send(200, { spreadsheetId: id, properties: { title: s.title }, sheets: s.tabs.map(t => ({ properties: props(t) })) });
    }); });
    const gbase = await listenLocal(gsrv, 'google');
    const mstate = fs.mkdtempSync(path.join(os.tmpdir(), 'mirror-state-')), mout = fs.mkdtempSync(path.join(os.tmpdir(), 'mirror-out-'));
    const tok = path.join(mstate, 'tok.json'), cli = path.join(mstate, 'client.json');
    fs.writeFileSync(cli, JSON.stringify({ installed: { client_id: 'c', client_secret: 's' } }));
    const mirror = (a, extra = {}) => new Promise(res2 => execFile(process.execPath, [path.join(REPO, 'scripts/sheet-mirror.mjs'), ...a], { env: { ...childEnv(), PATH: process.env.PATH, HOME: home, BOARD_SUPABASE_URL: base, BOARD_SERVICE_KEY: 'test',
      BOARD_STATE_DIR: mstate, BOARD_OUT_DIR: mout, BOARD_SHEETS_TOKEN: tok, BOARD_SHEETS_CLIENT: cli, BOARD_SHEETS_BASE: gbase + '/v4/spreadsheets', BOARD_OAUTH_TOKEN_URL: gbase + '/token', ...extra } },
      (err, stdout, stderr) => res2({ code: err ? err.code : 0, stdout, stderr })));
    const added = [];
    try {
      for (const e of evs) { T('events').set('mt-' + e.id, { ...e, id: undefined }); added.push('mt-' + e.id); }
      for (let i = 0; i < 50; i++) { T('events').set('mt-fill-' + i, { name: 'Filler ' + i, weekend: '2026-03-06', booths: [] }); added.push('mt-fill-' + i); }
      r = await mirror(['setup-copies']);
      ok(r.code === 1 && /no Google key for the mirror/.test(r.stderr) && /authorize-sheets\.mjs/.test(r.stderr), 'no key yet: setup-copies stops and says who runs authorize-sheets.mjs');
      fs.writeFileSync(tok, JSON.stringify({ refresh_token: 'rt' }), { mode: 0o600 });
      r = await mirror(['setup-copies']);
      const copies = JSON.parse(fs.readFileSync(path.join(mstate, 'mirror-copies.json'), 'utf8'));
      const cj = G.get(copies['jan-may'].id);
      ok(r.code === 0 && copies['jan-may'] && copies['sept-feb'] && cj && cj.tabs.length === 1 && cj.tabs[0].title === '2027' && /^Mirror copy · Jan-May Show Shift Schedule · 2027$/.test(cj.title)
        && JSON.stringify(G.get(jm.fileId).tabs[0].cells) === JSON.stringify(book('', '', realRows('2027')).tabs[0].cells), 'setup-copies: one new spreadsheet per book holding only its tab, named as a copy; the team\'s book untouched');
      r = await mirror(['setup-copies']);
      ok(r.code === 0 && /copy already there/.test(r.stdout) && [...G.keys()].filter(k => /^COPY/.test(k)).length === 2, 'a second setup-copies makes nothing new');
      r = await mirror(['write']);
      const t = G.get(copies['jan-may'].id).tabs[0], val = (i, c) => ((t.cells[i] || [])[c] || {}).userEnteredValue;
      ok(r.code === 0 && /wrote \d+ rows .* read back/.test(r.stdout), 'write: renders, writes the copy, reads every cell back');
      ok(val(1, 1).stringValue === 'Weekend 1/1' && val(2, 4).stringValue === 'New Year Show' && val(4, 1).stringValue === 'Weekend 01/15' && !t.cells.some(row => (row || []).some(c => c.userEnteredValue && c.userEnteredValue.stringValue === 'Old Row')),
        'the team\'s rows above the first owned weekend stay; from it down the board\'s rows replace theirs');
      const iM = t.cells.findIndex(row => row && row[4] && row[4].userEnteredValue && row[4].userEnteredValue.stringValue === 'Maricopa County Home & Garden Show');
      ok(iM > 0 && t.cells[iM][13].userEnteredValue.numberValue === 46402 && /DATE/.test(t.cells[iM][13].userEnteredFormat.numberFormat.type) && t.cells[iM][12].userEnteredValue.numberValue === 10000
        && Math.round(t.cells[iM][4].userEnteredFormat.textFormat.foregroundColor.red * 255) === 0x99, 'dates go in as real dates, cost as a number, the title in the tier\'s color');
      ok(JSON.stringify(G.get(jm.fileId).tabs[0].cells) === JSON.stringify(book('', '', realRows('2027')).tabs[0].cells) && !calls.some(c => c.includes(jm.fileId + ':batchUpdate') || c.includes(sf.fileId + ':batchUpdate')), 'the team\'s books are never written');
      // somebody typed in the copy: listed, then written over
      t.cells[iM][2] = { userEnteredValue: { stringValue: 'Typed by hand' } };
      r = await mirror(['write', '--book', 'jan-may']);
      ok(r.code === 0 && /1 cell\(s\) had been changed in the copy since the last write, written over: C\d+: "Booked" -> "Typed by hand"/.test(r.stdout) && t.cells[iM][2].userEnteredValue.stringValue === 'Booked', 'a cell typed in the copy since the last write is named, and the board wins');
      fs.writeFileSync(path.join(REPO, 'MIRROR-PAUSED'), '');
      try { r = await mirror(['write']); } finally { fs.rmSync(path.join(REPO, 'MIRROR-PAUSED')); }
      ok(r.code === 0 && /MIRROR-PAUSED is present: nothing written/.test(r.stdout), 'MIRROR-PAUSED: nothing written');
      // a copy that does not keep what was written: exit 2, said
      const keep = gsrv.listeners('request')[0]; gsrv.removeAllListeners('request');
      gsrv.on('request', (req, res) => { if (/batchUpdate/.test(req.url)) { let b2 = ''; req.on('data', c => b2 += c); req.on('end', () => { res.writeHead(200, { 'Content-Type': 'application/json' }); res.end('{}'); }); return; } keep(req, res); });
      T('events').get('mt-k').booths[0].shifts[0].slots[1] = { rep: 'Kendall', ft: [] };
      r = await mirror(['write', '--book', 'jan-may']);
      gsrv.removeAllListeners('request'); gsrv.on('request', keep);
      ok(r.code === 2 && /did not read back as written/.test(r.stderr), 'a write Google did not keep: exit 2, the cells named (success is the read-back)');
      ok(!fs.existsSync(path.join(mstate, 'sheet-mirror.lock')), 'the lock is let go on every path');
      r = await mirror(['status']);
      ok(r.code === 0 && /copy COPY\d/.test(r.stdout) && /last written/.test(r.stdout), 'status: the key, the copies, when each was last written');
    } finally { for (const id of added) T('events').delete(id); gsrv.close(); }
  });

  await section('index.html: coverage asks (read-only marks from the coverage table)', async () => {
    // The page's one piece of coverage logic, run by itself: the block between the markers may use nothing else from the page.
    const html = fs.readFileSync(path.join(REPO, 'index.html'), 'utf8');
    const m = html.match(/\/\* coverage-map:start[^*]*\*\/([\s\S]*?)\/\* coverage-map:end \*\//);
    ok(!!m, 'index.html: the coverage-map block is marked');
    const { COV_OPEN, covKey, coverageMap, covHolds } = new Function(m[1] + '\nreturn { COV_OPEN, covKey, coverageMap, covHolds };')();
    const row = (status, slots, extra = {}) => ({ id: 'cv-' + status, data: { requester: 'Marcus R.', cover: 'Jordan L.', status, slots, ...extra } });
    const show = { kind: 'show', event: '2026-prescott-fall', booth: 0, shift: 1, day: 2, date: '2026-11-14', label: 'Prescott' };
    const kiosk = { kind: 'kiosk', event: '2026-arrowhead', date: '2026-11-28', label: 'Arrowhead kiosk' };
    const sk = covKey.show('2026-prescott-fall', 0, 1, 2), kk = covKey.kiosk('2026-arrowhead', '2026-11-28');
    ok(JSON.stringify(COV_OPEN) === JSON.stringify(['new', 'waiting-approval', 'asking-requester', 'asking-cover']), 'the open statuses are the contract\'s four');
    let cm = coverageMap([row('asking-cover', [show, kiosk])]);
    ok(cm.size === 2 && cm.get(sk).text === 'Waiting on Jordan L.' && cm.get(kk).text === 'Waiting on Jordan L.' && cm.get(sk).waiting, 'asking-cover: "Waiting on <cover>" on a show slot (event + booth/shift/day) and a kiosk day (mall + date)');
    for (const st of ['new', 'waiting-approval', 'asking-requester']) { cm = coverageMap([row(st, [show])]); ok(cm.size === 1 && cm.get(sk).text === 'Coverage asked: Jordan L.' && !cm.get(sk).waiting, `${st}: "Coverage asked: <cover>"`); }
    for (const st of ['done', 'partial', 'declined', 'cancelled', 'expired', 'refused', 'someday', '', undefined]) ok(coverageMap([row(st, [show, kiosk])]).size === 0, `status ${JSON.stringify(st)}: shows nothing`);
    ok(coverageMap([row('new', [show], { cover: '  ' }), row('new', [show], { requester: '' }), row('new', [show], { cover: 7 })]).size === 0, 'no cover or no requester: nothing (fail closed)');
    cm = coverageMap([row('new', [{ ...show, booth: -1 }, { ...show, shift: 1.5 }, { ...show, day: null }, { ...show, event: '' }, { ...show, kind: 'booth' }, { ...kiosk, date: '11/28' }, { ...kiosk, event: null }, null, 'x'])]);
    ok(cm.size === 0, 'malformed slots are skipped, none of them throws');
    cm = coverageMap([row('new', [{ ...show, booth: '0', shift: '1', day: '2' }])]);
    ok(cm.has(sk), 'indexes written as digit strings still land on the slot');
    ok(coverageMap(null).size === 0 && coverageMap([null, {}, { data: null }, { data: 'x' }]).size === 0, 'no rows, or rows with no data: an empty map');
    cm = coverageMap([row('asking-cover', [show], { cover: 'Jordan L.' }), row('new', [show], { cover: 'Sarah' })]);
    ok(cm.get(sk).text === 'Waiting on Jordan L.', 'two open asks on one slot: the one already asking the cover wins, in either order');
    cm = coverageMap([row('new', [show], { cover: 'Sarah' }), row('asking-cover', [show], { cover: 'Jordan L.' })]);
    ok(cm.get(sk).text === 'Waiting on Jordan L.', 'two open asks on one slot, the other order');
    // an open ask (2026-12-17, SUNNY's Ask everyone): no cover until the first yes; "Asked the team", then who took it
    cm = coverageMap([row('new', [show], { cover: '', open: true, offered: ['Jordan L.', 'Sam T.'] })]);
    ok(cm.size === 1 && cm.get(sk).text === 'Asked the team' && cm.get(sk).open === true && covHolds(cm.get(sk), 'Marcus R.'), 'an open ask with no taker: "Asked the team" under the requester');
    cm = coverageMap([row('asking-cover', [kiosk], { cover: 'Sam T.', open: true })]);
    ok(cm.get(kk).text === 'Taken by Sam T.' && cm.get(kk).waiting, 'an open ask someone took: "Taken by <taker>" until the mini moves it');
    ok(coverageMap([row('new', [show], { cover: '', open: 'true' })]).size === 0 && coverageMap([row('expired', [show], { cover: '', open: true })]).size === 0,
      'only a real open ask (open === true) shows with no cover, and an ended one shows nothing');
    ok(coverageMap([row('new', [show], { cover: '', kind: 'drop', open: true })]).get(sk).text === 'Drop asked', 'a drop stays a drop whatever else the row says');
    {
      const save = html.match(/P\('stGo'\)\.addEventListener\('click',async\(\)=>\{([\s\S]*?)\n\}\);/);
      ok(!!save && /db\.doc\('settings\/division'\)\.update\(s\)/.test(save[1]) && !/db\.doc\('settings\/division'\)\.set\(/.test(save[1]),
        'Save settings merges (merge_doc): settings/division.coverage, written by the mini, survives a save (2026-12-17)');
    }
    // a drop (2026-12-01, SUNNY's Drop shift): no cover; "Drop asked", then who was texted once the other rep is asked
    const dropRow = (status, extra = {}) => row(status, [show], { kind: 'drop', cover: '', partner: '', ...extra });
    for (const st of ['new', 'waiting-approval', 'asking-requester']) { cm = coverageMap([dropRow(st)]); ok(cm.size === 1 && cm.get(sk).text === 'Drop asked' && cm.get(sk).drop && !cm.get(sk).waiting, `a drop, ${st}: "Drop asked"`); }
    cm = coverageMap([dropRow('asking-cover', { partner: 'Jordan L.' })]);
    ok(cm.get(sk).text === 'Drop asked · waiting on Jordan L.' && cm.get(sk).waiting, 'a drop, asking-cover: "Drop asked · waiting on <the other rep>"');
    ok(coverageMap([dropRow('new', { requester: '' })]).size === 0 && coverageMap([dropRow('done'), dropRow('refused')]).size === 0, 'a drop with no requester, or ended: nothing');
    ok(coverageMap([row('new', [show], { cover: '' })]).size === 0, 'a coverage ask with no cover still shows nothing (only a drop has none)');
    const mk = coverageMap([row('new', [show])]).get(sk);
    ok(covHolds(mk, 'Marcus R.') && covHolds(mk, 'marcus r. ') && covHolds(mk, 'Sarah / Marcus R.'), 'the mark shows while the slot holds the requester (any case, either half of a split)');
    ok(!covHolds(mk, 'Jordan L.') && !covHolds(mk, '') && !covHolds(mk, '__X__') && !covHolds(null, 'Marcus R.'), 'and not once the slot holds someone else, nobody, or no shift');
    // read-only: the page reads coverage and never writes it or asks for coverage itself
    ok(/from\('coverage'\)\.select\(/.test(html), 'index.html reads the coverage table');
    ok(!/from\('coverage'\)\.(insert|update|upsert|delete)\b/.test(html) && !/coverage_request/.test(html) && !/['"]coverage\//.test(html), 'index.html never writes coverage, never calls coverage_request');
  });

  await section('index.html: Grid shows every day; the weekend jump (Alan, 2026-10-27)', async () => {
    const html = fs.readFileSync(path.join(REPO, 'index.html'), 'utf8');
    // the page's own scripts parse: a name declared twice (wkShort, 2026-10-27) stops the whole board, and no block test sees it
    const inline = [...html.matchAll(/<script>([\s\S]*?)<\/script>/g)].map(m => m[1]);
    let parsed = inline.length > 1; for (const src of inline) { try { new Function(src); } catch (err) { parsed = false; console.log('  page script: ' + err.message); } }
    ok(parsed, 'index.html: every inline script parses (nothing declared twice)');
    const g = html.match(/function gridCells\([\s\S]*?\n}\n/);
    ok(!!g && !/colspan/.test(g[0]), 'Grid: one cell per day, read-only too (a run of the same name was one cell with the name in its first column)');
    const seg = html.match(/<div class="segrow">([\s\S]*?)<\/header>/);
    ok(!!seg && /id="wkJump"/.test(seg[1]) && /<select id="wkJumpSel" aria-label="Jump to a weekend">/.test(seg[1])
      && /id="wkPrev" aria-label="Previous weekend"/.test(seg[1]) && /id="wkNext" aria-label="Next weekend"/.test(seg[1]),
      'the weekend jump and its arrows sit in the pinned row, beside the season tabs, and say what they do');
    ok(/\.wkpick select\{[^}]*font-size:16px/.test(html), 'the weekend jump\'s select is 16px (iOS zooms the page on a smaller field)');
    // pinch zoom on a phone: only the board scales, so every on-screen position read goes through screenRect, which corrects
    // for WebKit reporting a zoomed box in the board's own px (right in Chrome, off by the zoom on an iPhone)
    ok(/@media \(pointer:coarse\)\{ #board,#board \.gridwrap\{touch-action:pan-x pan-y\} \}/.test(html), 'pinch zoom: on a touch screen a pinch on the board is the board\'s, not the page\'s');
    ok(/const ZMIN=\.55, ZMAX=1\.5,/.test(html), 'pinch zoom: 55% to 150%');
    const sr = html.match(/function screenRect\([\s\S]*?\n}\n/), raw = (html.match(/getBoundingClientRect\(/g) || []).length;
    ok(!!sr && raw === (sr[0].match(/getBoundingClientRect\(/g) || []).length, 'every getBoundingClientRect is inside screenRect (call screenRect instead)');
  });

  await section('index.html: picking through a weekend (Alan, 2026-12-17)', async () => {
    // At a shift-picking meeting the team says how far ahead it is picking ("up to the last week of May"). Each phone picks a
    // weekend in Filters and sees only the shows up to it. The rules are a block the test runs by itself.
    const html = fs.readFileSync(path.join(REPO, 'index.html'), 'utf8');
    const m = html.match(/\/\* pick-through:start[\s\S]*?\*\/([\s\S]*?)\/\* pick-through:end \*\//);
    ok(!!m, 'index.html: the pick-through block is marked');
    if (!m) return;
    const { thruKeeps, thruGone, thruOptions, thruShort } = new Function(m[1] + '\nreturn { thruKeeps, thruGone, thruOptions, thruShort };')();
    ok(thruKeeps('2027-06-04', '') && thruKeeps('2027-06-04', null), 'no weekend picked: every show stays');
    ok(thruKeeps('2027-05-21', '2027-05-28') && thruKeeps('2027-05-28', '2027-05-28'), 'a weekend before the one picked, and the one picked itself, stay');
    ok(!thruKeeps('2027-06-04', '2027-05-28'), 'a weekend after it goes');
    ok(thruKeeps('', '2027-05-28') && thruKeeps(null, '2027-05-28'), 'a show with no date yet stays (nobody can say it is after the window)');
    ok(thruKeeps('2026-11-20', '2027-02-26'), 'the picked weekend can be in next year (the August meeting picks September through February)');
    const fri = new Date(2027, 4, 28), mon = new Date(2027, 4, 31), tue = new Date(2027, 5, 1);
    ok(!thruGone('2027-05-28', fri) && !thruGone('2027-05-28', mon), 'the weekend picked is still on through its Monday (the board\'s own wkPast)');
    ok(thruGone('2027-05-28', tue), 'and is over on the Tuesday after: the filter turns itself off');
    ok(!thruGone('', tue) && !thruGone('nonsense', tue), 'nothing picked, or a value that is not a date: never "over"');
    ok(thruShort('2027-05-28') === 'May 28' && thruShort('2027-01-01') === 'Jan 1', 'the tag says the weekend short: "May 28"');
    const today = new Date(2027, 0, 13);
    const g = thruOptions(['2027-05-28', '2027-01-08', '2027-01-29', '2027-05-28', '2027-04-30', '', 'x'], 2027, today, '');
    const flat = g.flatMap(x => x.opts);
    ok(flat.map(o => o.v).join() === '2027-01-29,2027-04-30,2027-05-28', 'upcoming weekends only, once each, in order (Jan 8 is over by the 13th; blanks and junk dropped)');
    ok(g.map(x => x.group).join('|') === 'January 2027|April 2027|May 2027', 'under month-and-year headings');
    ok(flat[0].label === 'Through Jan 29–31' && flat[1].label === 'Through Apr 30–May 2' && flat[2].label === 'Through May 28–30',
      'each says the weekend it runs through, Friday to Sunday, across a month end too');
    const fall = thruOptions(['2026-11-20', '2027-02-26'], 2026, new Date(2026, 7, 15), '').flatMap(x => x.opts);
    ok(fall[0].label === 'Through Nov 20–22' && fall[1].label === 'Through Feb 26–28, 2027', 'a weekend in another tab\'s year says its year');
    const kept = thruOptions(['2027-05-21'], 2027, today, '2027-05-28').flatMap(x => x.opts);
    ok(kept.map(o => o.v).join() === '2027-05-21,2027-05-28', 'the weekend picked is always offered, even with no show on it any more (the drop-down never reads "any" while the filter is on)');
    ok(thruOptions([], 2027, today, '').length === 0 && thruOptions(null, 2027, today, '').length === 0, 'no weekends: no options, nothing thrown');
    // the page uses them: the shows, the counts, the Filters number, the turn-off, where the drop-down sits
    const mt = html.match(/function matches\(e\)\{[\s\S]*?\n\}/);
    ok(!!mt && /thruKeeps\(/.test(mt[0]), 'matches(): a show after the weekend picked is filtered out like any other filter');
    const rf = html.match(/function refreshFilters\(\)\{[\s\S]*?\n\}/);
    ok(!!rf && /thruKeeps\(/.test(rf[0]) && /thruOptions\(/.test(rf[0]), 'the counts in Filters count only the weekends picked through, and the drop-down is rebuilt with them');
    const bd = html.match(/function build\(\)\{[\s\S]*?\n\}/);
    ok(!!bd && /thruGone\(store\.thru,TODAY\)/.test(bd[0]) && /endLine\(thruN/.test(bd[0]), 'build(): a passed weekend turns the filter off, and the end of the board says what is hidden while it is on');
    ok(/id="quick">\s*<select class="pick" id="thru" aria-label="Show shows through a weekend">/.test(html), 'the drop-down is in the top bar, beside the weekend arrows');
    ok(/data-thru-off/.test(html), 'a line at the end of the board says how many shows it hides, with a way to turn it off');
  });

  await section('index.html: open shifts first (Alan, 2026-12-17)', async () => {
    const html = fs.readFileSync(path.join(REPO, 'index.html'), 'utf8');
    // who can pick what, and Key meaning Key and Elite: the page's own block, run by itself
    const m = html.match(/\/\* levels:start[\s\S]*?\*\/([\s\S]*?)\/\* levels:end \*\//);
    ok(!!m, 'index.html: the levels block is marked');
    if (m) {
      const { lvlKeeps, tierKeeps } = new Function(m[1] + '\nreturn { lvlKeeps, tierKeeps };')();
      const sees = l => ['Elite', 'Varsity', 'JV', 'Freshmen'].filter(a => lvlKeeps(l, a)).join();
      ok(sees('') === 'Elite,Varsity,JV,Freshmen' && lvlKeeps('', 'Unassigned') && lvlKeeps('', 'Trade/Industry'), 'My level off: every show, Elite included');
      ok(sees('Elite') === 'Elite,Varsity,JV,Freshmen', 'an Elite rep can pick anything');
      ok(sees('Varsity') === 'Varsity,JV,Freshmen', 'a Varsity rep: Varsity, JV and Mesa, never Elite');
      ok(sees('JV') === 'JV,Freshmen' && sees('Freshmen') === 'Freshmen', 'a JV rep: JV and Mesa; a freshman: Mesa');
      ok(lvlKeeps('Trade/Industry', 'Trade/Industry') && !lvlKeeps('Trade/Industry', 'JV'), 'a level outside the ladder shows its own shows');
      const t = (...p) => ['Elite', 'Key', 'Traditional'].filter(x => tierKeeps(new Set(p), x)).join();
      ok(t() === 'Elite,Key,Traditional' && t('Key') === 'Elite,Key', 'Key shows the Key and the Elite shows; no tier picked shows them all');
      ok(t('Traditional') === 'Traditional' && t('Elite') === 'Elite' && t('Key', 'Traditional') === 'Elite,Key,Traditional', 'Traditional alone, Elite alone, and two at once');
      const both = (l, p) => [['Elite', 'Elite'], ['Key', 'Varsity'], ['Traditional', 'JV'], ['Traditional', 'Varsity']].filter(([tier, acc]) => lvlKeeps(l, acc) && tierKeeps(new Set(p), tier)).map(x => x.join(':')).join();
      ok(both('Varsity', ['Key']) === 'Key:Varsity', 'Varsity + Key: the Key shows, without the Elite ones');
      ok(both('Varsity', ['Traditional']) === 'Traditional:JV,Traditional:Varsity', 'Varsity + Traditional: every Traditional show a Varsity rep can pick');
    }
    ok(/const F=\{q:'',rep:'',lvlOn:false,/.test(html) && /const lvlNow=\(\)=>F\.lvlOn&&!plan\(\)\?store\.lvl\|\|'':'';/.test(html) && !/store\.lvlOn/.test(html),
      'My level is off whenever the board opens; only which level it was is kept');
    // the sheet-like view first, once, for phones that had Cards saved; a new year opens on its own tab
    const boot = html.match(/let store=\{[\s\S]*?\n(?=const |let |function )/);
    ok(!!boot, 'index.html: the saved settings are read in one place');
    const start = (saved, y) => { const d = class extends Date { getFullYear() { return y; } };
      return new Function('localStorage', 'LS', 'Date', boot[0] + '\nreturn store;')({ getItem: () => saved && JSON.stringify(saved) }, 'x', d); };
    if (boot) {
      ok(start(null, 2026).view === 'grid' && start({ view: 'cards', year: 2027 }, 2026).view === 'grid', 'everyone opens on Grid the first time');
      ok(start({ view: 'cards', sheetFirst: 1 }, 2026).view === 'cards', 'Cards picked after that stays');
      ok(start({ year: 2026 }, 2027).year === undefined && start({ year: 2027 }, 2027).year === 2027 && start({ year: 2027 }, 2026).year === 2027 && start({ year: 'kiosk' }, 2027).year === 'kiosk',
        'a tab saved in a year that is over is let go; this year\'s, next year\'s and Kiosks are kept');
      ok(/const year=\(\)=>\+store\.year\|\|TODAY\.getFullYear\(\);/.test(html), 'with no tab saved the board opens on this year');
    }
    { const y = html.match(/const BASE_YEARS=[^\n]+/)[0] + '\n' + html.match(/const years=\(\)=>\{[\s\S]*?\.sort\(\);\};/)[0];
      const tabs = at => new Function('TODAY', 'D', 'boardEvents', 'yearOf', y + '\nreturn years();')(new Date(at, 0, 5), { events: [] }, [{ year: 2026 }], e => e.year).join();
      ok(tabs(2026) === '2026,2027,2028' && tabs(2027) === '2026,2027,2028' && tabs(2028) === '2026,2027,2028,2029', 'the season tabs always reach next year, with nothing typed in: ' + tabs(2028)); }
    // The opt-in view must never restore editing or offer a date beyond the meeting.
    const seasonSrc = html.match(/\/\* season:start[\s\S]*?\*\/([\s\S]*?)\/\* season:end \*\//) || ['', ''];
    const meeting = html.match(/function inMeeting\(day,slot\)\{[^}]+\}/);
    ok(!!meeting && /const plan=\(\)=>!sunnyMode &&/.test(html), 'SUNNY favorites never enable coordinator editing');
    if (meeting) {
      const openOn = today => new Function('iso','TODAY',seasonSrc[1]+meeting[0]+';return inMeeting;')(x=>x,today), open = openOn('2027-01-01');
      ok(!open('2027-01-12',{}) && open('2027-01-13',{}) && open('2027-05-31',{}) && !open('2027-06-01',{}), 'count only opening dates inside the meeting window, including on shows spanning June');
      ok(!open('2027-04-01',{notWorked:true}) && !open('2027-04-01',null), 'no empty or unavailable slots');
      const june = openOn('2027-06-01');
      ok(june('2027-06-01',{}) && june('2027-08-31',{}) && !june('2027-05-31',{}) && !june('2027-09-01',{}), 'the day after spring ends, the summer\'s open days count: the list never goes empty by itself');
    }
    // Only the embedding SUNNY window can attach its dedicated favorites channel.
    const attach = html.match(/function attachApp\(event\)\{[\s\S]+?\n  \}/);
    ok(!!attach && /if\(inSunny\)\{window.addEventListener\('message',attachApp\);return;\}/.test(html), 'opening from SUNNY never starts another QR pairing');
    if (attach) {
      const parent = {}, host = {parent,removeEventListener(){}};
      const connect = new Function('window','sync','let appPort,paused,timer;'+attach[0]+';return attachApp;');
      const accepts = (origin,source,win=host) => {
        let calls=0;
        const attachOnce=connect(win,()=>calls++);
        const event={source,origin,ports:[{}],data:'sunny-favorites-v1'};
        attachOnce(event); attachOnce(event);
        return calls;
      };
      const live='https://sunny-rsd.vercel.app', custom='https://sunny.risingsunevents.net';
      ok(accepts(live,parent)===1 && accepts(custom,parent)===1, 'each SUNNY domain can attach the board exactly once');
      ok(!accepts(live+'.example.com',parent)&&!accepts('null',parent)&&!accepts(live,{}), 'unrelated origins and windows cannot link a board');
      const solo={removeEventListener(){}}; solo.parent=solo;
      ok(!accepts(live,solo,solo), 'a separate browser visit cannot inherit private favorites');
    }
    // coordinator tools are not a rep's to see
    ok(/const coord=\(\)=>!sunnyMode&&\(!wired\|\|isEditor\);/.test(html) && /body:not\(\.coord\) \.coord-only\{display:none !important\}/.test(html), 'coordinator tools show to a signed-in editor (and in the seed preview) only');
    ok(/<label class="switch coord-only"/.test(html) && /class="tab-never coord-only"/.test(html) && /<select class="pick coord-only" id="bk"/.test(html) && /store\.year==='never'&&coord\(\)/.test(html),
      'Plan mode, Never and booking status are coordinator tools');
    ok(/body:not\(\.coord\) #planBar>\.btn\{display:none !important\}/.test(html), 'the sign-in box carries no coordinator buttons before anyone has signed in');
    ok(/id="coordIn">Coordinator sign in<\/button>/.test(html) && /getElementById\('coordIn'\)\.addEventListener\('click'/.test(html), '"Coordinator sign in" at the foot of the page turns them on');
    // what a rep is told about the booking
    const bw = html.match(/const bookWord=\(e,ps\)=>\{[\s\S]*?\n[^\n]*return t\?[^\n]*\};/);
    ok(!!bw, 'index.html: bookWord found');
    if (bw) {
      const word = (P, e, key = 'open') => new Function('plan', 'SKEY', 'BKSHORT', 'esc', bw[0] + '\nreturn bookWord;')(() => P, {}, { Booked: 'booked' }, x => String(x))(e, { key }).replace(/<[^>]*>/g, '');
      ok(word(false, { status: 'Booked', flag: 'MF' }) === '', 'a rep sees no "Booked" and no "MF"');
      ok(word(false, { status: 'Prospective' }) === 'Prospective' && word(false, { status: 'Booking Request Needed' }) === 'Not booked yet', 'a rep is told when a show is not booked yet');
      ok(word(false, { status: 'Cancelled' }, 'closed') === 'Cancelled' && word(false, { status: 'Show Full' }, 'closed') === 'Show full' && word(false, { status: 'Booked', dead: true }, 'closed') === 'Closed', 'and when it is not happening');
      ok(word(true, { status: 'Booked', flag: 'MF' }) === 'bookedMF', 'Plan mode has the status and MF');
    }
    ok(/dl&&dl\.cls==='est'\?/.test((html.match(/function showHead\(e,ps\)\{[\s\S]*?\n\}/) || [''])[0]), 'Grid says "Date not confirmed" on a show whose days may move, as Cards does');
    ok(/\(plan\(\)\?rollup\(evs\):''\)/.test(html), 'the names row above a weekend is Plan mode\'s');
    // the layout: one or the other is drawn, every booth and shift named on its own line, nothing merged across days
    ok(/OWN\.matches\?evs\.map\(e=>ownTable\(w,e\)\)\.join\(''\):wideTable\(w,evs\)/.test(html) && /OWN\.addEventListener\('change',\(\)=>build\(\)\)/.test(html), 'Grid: one table a weekend when wide, one a show when narrow, redrawn when the width changes');
    ok(/table\.wgrid\.sg td\.gcell\.na\{background:none\}/.test(html), 'a day a show doesn\'t run is blank');
    ok(!/opacity:\.7[^}]*\}[^\n]*is-open|is-open\{[^}]*opacity:\.[0-9]/.test(html) && /\.namecell\.is-open[^{]*\{\s*background:var\(--ok-bg\);border:1\.5px solid/.test(html), 'an open shift is a filled box, never faded');
    // contrast of the word Open on its box, from the page's own colours (4.5:1, the board's rule)
    const lum = h => { const c = [1, 3, 5].map(i => parseInt(h.slice(i, i + 2), 16) / 255).map(x => x <= .03928 ? x / 12.92 : ((x + .055) / 1.055) ** 2.4); return .2126 * c[0] + .7152 * c[1] + .0722 * c[2]; };
    const pairs = [...html.matchAll(/--ok:(#[0-9a-f]{6}); --ok-bg:(#[0-9a-f]{6})/gi)].map(x => { const a = lum(x[1]), b = lum(x[2]); return (Math.max(a, b) + .05) / (Math.min(a, b) + .05); });
    ok(pairs.length >= 2 && pairs.every(r => r >= 4.5), 'the word Open is 4.5:1 or better on its box, light and dark: ' + pairs.map(r => r.toFixed(2)).join(', '));
  });

  await section('index.html: Coordinator mode (Alan, 2026-12-17)', async () => {
    // Plan mode is called Coordinator mode; the Sync button is gone; a line of coordinator facts under every show, and two
    // quick filters (Needs action, Deadlines). The deadline rules are a block the test runs by itself.
    const html = fs.readFileSync(path.join(REPO, 'index.html'), 'utf8');
    const m = html.match(/\/\* coord-facts:start[\s\S]*?\*\/([\s\S]*?)\/\* coord-facts:end \*\//);
    ok(!!m, 'index.html: the coord-facts block is marked');
    if (m) {
      const { needsAction, dueState, dueWarns, dueText } = new Function(m[1] + '\nreturn { needsAction, dueState, dueWarns, dueText };')();
      ok(['Booking Request Needed', 'Booking Request Submitted', 'OK to Book - Need Contract', 'Pending Promoter Acceptance', 'Pending Coordinator'].every(needsAction),
        'Needs action: the five statuses waiting on a booking step (the tally\'s "Need action")');
      ok(!['Booked', 'Prospective', 'Show Full', 'Cancelled', '', undefined].some(needsAction), 'and nothing else');
      const T = '2026-12-17', d = (by, status = 'Prospective', dead = false) => dueState(by, status, dead, T);
      ok(d('') === null && d(null) === null && d('soon') === null && d('2027-1-5') === null, 'no deadline, or one that is not a date: nothing');
      ok(d('2027-03-01').level === 'plain' && d('2027-03-01').days === 74, 'more than 30 days out: plain, with the days left');
      ok(d('2027-01-16').level === 'amber' && d('2027-01-16').days === 30 && d('2026-12-25').level === 'amber', 'inside 30 days: amber (30 counts)');
      ok(d('2026-12-24').level === 'red' && d('2026-12-24').days === 7 && d('2026-12-17').level === 'red' && d('2026-12-17').days === 0, 'inside 7 days, and on the day: red');
      ok(d('2026-12-16').level === 'passed' && d('2026-12-16').days === -1, 'a day after: passed');
      ok(d('2026-12-16', 'Booked') === null && d('2027-01-02', 'Booked') === null, 'a booked show says nothing about its deadline, passed or not');
      ok(d('2026-12-16', 'Cancelled') === null && d('2026-12-16', 'Show Full') === null && d('2026-12-16', 'Prospective', true) === null, 'nor does a cancelled, full or dead one');
      ok(dueState('2027-03-14', 'Prospective', false, '2027-03-01').days === 13, 'days are calendar days across a clock change');
      ok(!dueWarns(null) && !dueWarns(d('2027-03-01')) && dueWarns(d('2027-01-16')) && dueWarns(d('2026-12-20')) && dueWarns(d('2026-12-01')),
        'the Deadlines filter keeps amber, red and passed, never plain or none');
      ok(dueText(d('2027-01-10'), '2027-01-10') === 'Apply by Jan 10 · 24 days', 'it says the date and the days left');
      ok(dueText(d('2026-12-18'), '2026-12-18') === 'Apply by Dec 18 · tomorrow' && dueText(d('2026-12-17'), '2026-12-17') === 'Apply by Dec 17 · today', 'tomorrow, today');
      ok(dueText(d('2026-11-30'), '2026-11-30') === 'Deadline passed Nov 30', 'a passed one says so');
      ok(dueText(null, '2026-11-30') === '', 'nothing to say: empty');
    }
    // the name and the Sync button
    ok(/<span class="sw-l">Coordinator mode<\/span>/.test(html), 'the switch says Coordinator mode');
    ok(!/>Plan mode<|Turn on Plan mode|in plan mode and choose/.test(html), 'nothing a person reads says Plan mode any more');
    ok(!/id="btnSync"|id="syncLine"|id="syncPanel"|sheet_syncs/.test(html), 'the Sync from the Sheet button, its line and its panel are gone (the mini still syncs hourly)');
    ok(/id="sheetTop"/.test(html) && /function lookupInit\(/.test(html) && /lookupInit\(\)/.test(html.replace(/function lookupInit\(/, '')), '"Open the Sheet" stays, and Look it up still starts with the sign-in');
    // the facts and the filters
    ok(/const lvlNow=\(\)=>F\.lvlOn&&!plan\(\)\?store\.lvl\|\|'':'';/.test(html) && /body\.plan \.lvlbox\{display:none\}/.test(html), 'My level is hidden and off in Coordinator mode');
    const mt = html.match(/function matches\(e\)\{[\s\S]*?\n\}/);
    ok(!!mt && /plan\(\)&&F\.act&&!needsAction\(e\.status\)/.test(mt[0]) && /plan\(\)&&F\.due&&!dueWarns\(dueOf\(e\)\)/.test(mt[0]), 'matches(): Needs action and Deadlines filter only in Coordinator mode');
    ok(/id="qAct"/.test(html) && /id="qDue"/.test(html) && /class="qb coord-tool"/.test(html), 'the two buttons are in the top bar');
    ok(/function coordFacts\(e,short\)/.test(html) && /plan\(\)\?coordFacts\(e\)/.test((html.match(/function showHead\(e,ps\)\{[\s\S]*?\n\}/) || [''])[0]), 'Grid: a facts line under each show in Coordinator mode');
    ok(/plan\(\)\?coordFacts\(e,true\)/.test((html.match(/function resultsLine\(e\)\{[\s\S]*?\n\}/) || [''])[0]), 'Cards: the deadline and VC number at the end of its price and record line');
    ok(/data-coord-off/.test(html), 'the end of the board says how many shows the two filters hide, with a way to show them');
  });

  await section('index.html: the cost is in sight on every show in Grid (Alan, 2026-12-18)', async () => {
    // Grid opens first since 2026-12-17 and said nothing about cost to a rep: Cards did, and Coordinator mode's facts line.
    // The rules are a block the test runs by itself.
    const html = fs.readFileSync(path.join(REPO, 'index.html'), 'utf8');
    const m = html.match(/\/\* cost-tag:start[\s\S]*?\*\/([\s\S]*?)\/\* cost-tag:end \*\//);
    ok(!!m, 'index.html: the cost-tag block is marked');
    if (m) {
      const { costNum, costTag, shiftCost, costState, costSaves } = new Function(m[1] + '\nreturn { costNum, costTag, shiftCost, costState, costSaves };')();
      // a show that has run: the plain words, without how sure the price is (those are below)
      const say = (cost, costBasis, closed, sc) => costTag({ cost, costBasis }, closed, sc, true).replace(/<[^>]*>/g, '');
      // cost per shift (Alan, the same day: "total cost and cost/shift"), by the rule the charges use (rsd-shift-picking
      // lib/shift-cost.js countSlots): a filled shift is one share; at Mesa two reps on one row's Friday or Sunday are half each
      const day = (date, reps, { ahead = true, row = 'A' } = {}) => reps.map(rep => ({ row, date, rep, ahead }));
      const six = [...day('2027-03-05', ['', '']), ...day('2027-03-06', ['', '']), ...day('2027-03-07', ['', ''])];
      ok(shiftCost(620, six, false).per === 620 / 6 && shiftCost(620, six, false).left === 6, 'an open show: its cost over every shift it has');
      ok(say('$620', 'date', false, shiftCost(620, six, false)) === 'Cost $620 $103/shift if full', 'and it says that is when every shift fills');
      const two = six.map((s, i) => i < 2 ? { ...s, rep: ['Ann', 'Bo'][i] } : s), full = six.map(s => ({ ...s, rep: 'Ann' }));
      ok(shiftCost(620, two, false).per === 620 / 6 && shiftCost(620, two, false).now === 310 && shiftCost(620, two, false).filled === 2, 'partly filled: the same number, and what it is on the shifts filled now');
      ok(say('$620', 'date', false, shiftCost(620, full, false)) === 'Cost $620 $103/shift', 'every shift filled: no "if full"');
      ok(say('$206', 'date', false, shiftCost(206, day('2027-03-06', ['']), false)) === 'Cost $206 $206/shift', 'a show with one shift: whoever takes it has the whole cost, so no "if full"');
      const ran = two.map(s => ({ ...s, ahead: false }));
      ok(shiftCost(620, ran, false).per === 310 && shiftCost(620, ran, false).left === 0, 'a show that has run: over the shifts people worked, never the empty ones');
      const mid = two.map((s, i) => ({ ...s, ahead: i > 3 }));
      ok(shiftCost(620, mid, false).per === 620 / 4, 'a show part way through: the shifts worked and the ones still ahead');
      ok(shiftCost(620, [], false).per === null && shiftCost(0, six, false).per === null && shiftCost(null, six, false).per === null && say('$620', 'date', false, shiftCost(620, [], false)) === 'Cost $620', 'no shifts, or no cost: no cost per shift');
      const month = []; for (const w of [1, 8, 15, 22]) for (const row of ['A', 'B']) for (const d of [0, 1, 2]) month.push(...day(`2027-10-${String(w + d).padStart(2, '0')}`, ['', ''], { row: row + w }));
      const mesa = shiftCost(2089, month, true);
      ok(mesa.per === 2089 / 32 && mesa.shared === 2089 / 64, 'Mesa, four weekends full: 32 shares, a shared Friday or Sunday half of one');
      ok(say('$2,089', 'month', false, mesa) === 'Cost $2,089/mo $65/shift if full $33 shared Fri/Sun', 'and it says both');
      // prices first, then how sure they are, Mesa's shared price last; each part its own span, so the styles space them and no
      // line starts with a dot (Alan, 2026-12-19: "looks very cramped here")
      const mesaTag = costTag({ cost: '$2,089', costBasis: 'month' }, false, mesa);
      ok(mesaTag.replace(/<[^>]*>/g, '') === '$2,089/mo $65/shift if full Unconfirmed cost $33 shared Fri/Sun' && mesaTag.startsWith('<span class="sg-cost"><span><b>$2,089</b>/mo</span> <span><b>'), 'the price is the first thing on the line: ' + mesaTag.replace(/<[^>]*>/g, ''));
      const solo = shiftCost(100, [...day('2027-10-01', ['Ann'], { ahead: false }), ...day('2027-10-01', ['Bo', 'Cy'], { ahead: false, row: 'B' }), ...day('2027-10-02', ['Ann', 'Bo'], { ahead: false })], true);
      ok(solo.per === 25 && solo.shared === 12.5, 'Mesa: one rep alone on a Friday is a whole share, and a Saturday is one each');
      ok(shiftCost(100, day('2027-10-01', ['Ann', 'Ann'], { ahead: false }), true).per === 100, 'Mesa: the same rep on both shifts of a day is one share');
      ok(say('$850') === 'Cost $850' && say('1200') === 'Cost $1,200' && say('$11,668', 'date') === 'Cost $11,668', 'the booth cost, in dollars');
      ok(say('$437.50') === 'Cost $438', 'in whole dollars, as Cards has it');
      ok(say('$4,800', 'month') === 'Cost $4,800/mo' && say('$9,000', 'season') === 'Cost $9,000/yr', 'a cost for the whole month or year says so');
      ok(say('FREE') === 'Cost Free' && say('free ') === 'Cost Free', 'a show that costs nothing is written Free');
      ok(['', undefined, null, '?', '??', 'TBD', '.', '$0', '0'].every(c => say(c) === 'Cost not listed'), 'no cost is said, never left blank (a blank reads as free)');
      // how sure the price is (Alan, the same day: "label them as to whether they're confirmed ... or if they're estimated from
      // last year, or just unconfirmed. Meaning, if it's zero, it just means that there hasn't been any announcement")
      const tag = (e, sc) => costTag(e, false, sc).replace(/<[^>]*>/g, ''), vc = { cost: '$300', costNum: 300, costSource: 'VC' };
      ok(['$0', '0', '', '?', '??', undefined].every(c => costState({ cost: c }) === 'none' && tag({ cost: c }) === 'Cost not announced yet'), '$0, blank or "?": not announced yet');
      ok(costState({ cost: '$0', costSource: 'VC', vcStatus: 'Booked', lastYear: { cost: '$0' }, costMark: { kind: 'confirmed', cost: 0 } }) === 'none', 'and nothing turns a $0 into a price');
      ok(costState({ ...vc, vcStatus: 'Booked' }) === 'confirmed' && costState({ ...vc, vcStatus: 'Booked - Needs Insurance' }) === 'confirmed' && tag({ ...vc, vcStatus: 'Booked' }) === '$300 Confirmed cost', 'VectorConnect has it Booked at that price: confirmed');
      ok(costState({ ...vc, vcStatus: 'Prospective' }) === 'unconfirmed' && costState({ ...vc, vcStatus: 'OK to Book - Need Contract', lastYear: { cost: '$300' } }) === 'lastYear', 'not Booked there yet: the price may be the one our own request sent, so it is not confirmed');
      ok(costState({ cost: '$620', lastYear: { cost: '$620' } }) === 'lastYear' && costState({ cost: '$1,200', lastYear: { cost: '1200' } }) === 'lastYear' && tag({ cost: '$620', lastYear: { cost: '$620' } }, shiftCost(620, six, false)) === "$620 $103/shift if full Last year's cost", 'the price the show rolled in with: last year\'s');
      ok(costState({ cost: '$700', lastYear: { cost: '$620' } }) === 'unconfirmed' && tag({ cost: '$700' }) === '$700 Unconfirmed cost', 'a price with nothing behind it: unconfirmed');
      const mark = (kind, cost) => ({ costMark: { kind, cost, by: 'JP', at: '2027-01-13' } });
      ok(costState({ cost: '$700', ...mark('confirmed', 700) }) === 'confirmed' && costState({ cost: '$700', ...mark('lastYear', 700) }) === 'lastYear' && costState({ cost: '$620', lastYear: { cost: '$620' }, ...mark('confirmed', 620) }) === 'confirmed', 'a coordinator\'s mark says which it is');
      ok(costState({ cost: '$750', ...mark('confirmed', 700) }) === 'unconfirmed' && costState({ cost: '$700', ...mark('sure', 700) }) === 'unconfirmed', 'a mark is for the price it was put on: a new price starts over, whoever wrote it');
      ok(costState({ ...vc, vcStatus: 'Booked', ...mark('lastYear', 300) }) === 'confirmed', 'Booked in VectorConnect outranks a mark');
      ok(costState({ cost: 'FREE', lastYear: { cost: 'Free' } }) === 'lastYear' && costState({ cost: 'Free', ...mark('confirmed', 0) }) === 'confirmed' && tag({ cost: 'FREE' }) === 'Free Unconfirmed cost', 'a free show is labelled the same way');
      ok(costTag({ cost: '$850', lastYear: { cost: '$850' } }, true).replace(/<[^>]*>/g, '') === 'Cost $850', 'a show that is not happening, or has run, has no label');
      // a price typed on the board: the number everything else reads moves with it, its old backing goes, later years get it as last year's
      const ev = (id, year, x = {}) => ({ id, year, cost: '$620', ...x });
      const w = costSaves('$700', ev('2027-a', 2027, { costSource: 'VC', vcStatus: 'Booked' }), [ev('2027-a', 2027, { costSource: 'VC', vcStatus: 'Booked' }), ev('2027-a2', 2027), ev('2027-a3', 2027, { costNum: 620, costSource: 'VC', vcStatus: 'Booked' })],
        [ev('2028-a', 2028, { lastYear: { cost: '$620', vcNumber: '1' } }), ev('2028-a2', 2028, mark('confirmed', 620))]);
      ok(w.map(x => x.id).join() === '2027-a,2027-a2,2028-a', 'a typed price goes to the show\'s dates and later years, never over another date\'s or year\'s confirmed price: ' + w.map(x => x.id).join());
      ok(w[0].patch.cost === '$700' && w[0].patch.costNum === 700 && w[0].patch.costSource === null && w[0].patch.costMark === null && !('lastYear' in w[0].patch), 'the number SUNNY reads moves with it, and the old backing is dropped');
      ok(w[2].patch.lastYear.cost === '$700' && w[2].patch.lastYear.vcNumber === '1' && costState({ ...ev('2028-a', 2028), ...w[2].patch }) === 'lastYear', 'a later year has it as last year\'s price');
      ok(costSaves('', ev('2027-a', 2027), [ev('2027-a', 2027)], [])[0].patch.costNum === null, 'cleared: no number');
      ok(say('', 'date', true) === '' && say('$850', 'date', true) === 'Cost $850', 'a show that is not happening only says a cost it has');
      ok(!/<img|onerror/.test(costTag({ cost: '<img onerror=x>' })), 'what was typed is never put on the page as it is');
      ok(costNum({ cost: '$7,070' }) === 7070 && costNum({ cost: '' }) === null, 'the number is the one the rest of the page uses');
    }
    const head = (html.match(/function showHead\(e,ps\)\{[\s\S]*?\n\}/) || [''])[0], facts = (html.match(/function coordFacts\(e,short\)\{[\s\S]*?\n\}/) || [''])[0];
    ok(/<\/button>\$\{costTag\(e,ps\.key==='closed',costForDate\(e\),wkPast\(e\.weekend\)\)\}<span class="sg-sub">/.test(head), 'Grid: the cost has its own line right under the name, for a rep and in Coordinator mode alike');
    // the two saves, run from the page with a stand-in for its database
    const fns = ['saveCost', 'markCost'].map(f => (html.match(new RegExp(`async function ${f}\\([\\s\\S]*?\\n\\}`)) || [''])[0]);
    ok(fns.every(Boolean), 'index.html: saveCost and markCost found');
    if (m && fns.every(Boolean)) {
      const run = async (what, rows, e, arg, { fail = [] } = {}) => { const wrote = {}, said = [];
        const f = new Function('db', 'toast', 'toastErr', 'seriesOf', 'forwardTargets', 'setOne', 'editorName', 'iso', 'TODAY', m[1] + '\n' + fns.join('\n') + `\nreturn ${what};`)(
          {}, t => said.push(t), t => said.push('ERR ' + t), () => rows.filter(x => x.year === e.year), () => rows.filter(x => x.year > e.year),
          async (x, k, v, extra) => { if (fail.includes(x.id)) return false; wrote[x.id] = { [k]: v, ...extra }; return true; }, 'JP', () => '2027-01-13', 0);
        await f(e, arg); return { wrote, said }; };
      const R = [{ id: 'a', year: 2027, cost: '$620', lastYear: { cost: '$620' } }, { id: 'b', year: 2027, cost: '$620' }, { id: 'c', year: 2027, cost: '$500' }, { id: 'd', year: 2027, cost: '$620', costSource: 'VC', vcStatus: 'Booked' }, { id: 'z', year: 2028, cost: '$620' }];
      let x = await run('markCost', R, R[0], 'confirmed');
      ok(Object.keys(x.wrote).join() === 'a,b' && JSON.stringify(x.wrote.a) === JSON.stringify({ costMark: { kind: 'confirmed', cost: 620, by: 'JP', at: '2027-01-13' } }) && /Confirmed cost: \$620, on 2 dates/.test(x.said[0]),
        'Confirmed goes on this year\'s dates at the same price, with who and when; never a date at another price, or next year: ' + JSON.stringify(x));
      x = await run('markCost', R, R[0], 'confirmed', { fail: ['b'] }); ok(/^ERR Marked 1 of 2/.test(x.said[0]), 'a mark that half saved says so');
      x = await run('markCost', [{ id: 'n', year: 2027, cost: '$0' }], { id: 'n', year: 2027, cost: '$0' }, 'confirmed'); ok(!Object.keys(x.wrote).length, 'a price not announced yet cannot be confirmed');
      x = await run('saveCost', R, R[0], '$700');
      ok(Object.keys(x.wrote).sort().join() === 'a,b,c,z' && x.wrote.a.costNum === 700 && x.wrote.a.costMark === null && x.wrote.z.lastYear.cost === '$700' && /unconfirmed/.test(x.said[0]), 'a typed price is saved as unconfirmed, and the coordinator is told: ' + JSON.stringify(x.said));
      x = await run('saveCost', R, R[0], '$700', { fail: ['a', 'b', 'c', 'z'] }); ok(/^ERR Couldn't save/.test(x.said[0]), 'a save that fails says so');
    }
    ok(/<span class="resline">\$\{costTag\(e,shut,cd,wkPast\(e\.weekend\)\)\}/.test((html.match(/function resultsLine\(e\)\{[\s\S]*?\n\}/) || [''])[0]), 'Cards starts its line with the same price line as Grid: one function');
    ok(/if\(k==='cost'\)\{ await saveCost\(e,v\); return; \}/.test(html) && /data-cost-mark/.test(html), 'a typed price goes through saveCost, and a coordinator can say how sure it is');
    ok(/costForDate\(e\)/.test((html.match(/function resultsLine\(e\)\{[\s\S]*?\n\}/) || [''])[0]) && /return \{\.\.\.shiftCost\(/.test((html.match(/function costForDate\(e\)\{[\s\S]*?\n\}/) || [''])[0]), 'Cards says the same cost per shift as Grid: one function');
    ok(!!facts && !/costForDate|cost/i.test(facts), 'and not a second time in Coordinator mode\'s facts line');
  });

  await section('index.html: a link that opens the coordinator sign-in (Alan, 2026-12-18)', async () => {
    // Matt was on the editors list and had never signed in: the only way in is "Coordinator sign in" at the foot of a long
    // page. The board's address with #signin on the end does what a tap on that link does, then leaves the address without it.
    const html = fs.readFileSync(path.join(REPO, 'index.html'), 'utf8');
    const m = html.match(/\/\* signin-link:start[\s\S]*?\*\/([\s\S]*?)\/\* signin-link:end \*\//);
    ok(!!m, 'index.html: the signin-link block is marked');
    if (m) {
      const { signinAsked, takeSigninLink } = new Function(m[1] + '\nreturn { signinAsked, takeSigninLink };')();
      ok(['#signin', '#SignIn', '#sign-in', '#SIGNIN'].every(signinAsked), '#signin, any case, with or without the hyphen');
      ok(!['', null, undefined, '#', '#signinx', '#signin2', '#access_token=abc&type=magiclink', '#error=x', '#plan'].some(signinAsked),
        'nothing else: no hash, another word, or a sign-in link\'s own #access_token (the Supabase client reads that one)');
      const calls = [], hist = { replaceState: (...a) => calls.push(a) };
      ok(takeSigninLink({ hash: '#signin', pathname: '/rsd-show-shift-board/', search: '' }, hist) === true
        && calls.length === 1 && calls[0][2] === '/rsd-show-shift-board/', 'taken: the address loses #signin, so a reload or a saved link does not open it again');
      ok(takeSigninLink({ hash: '#sign-in', pathname: '/b/', search: '?x=1' }, hist) === true && calls[1][2] === '/b/?x=1', 'a query string stays');
      ok(takeSigninLink({ hash: '#access_token=abc', pathname: '/b/', search: '' }, hist) === false && calls.length === 2,
        'any other hash is left alone, address and all');
      ok(takeSigninLink({ hash: '#signin', pathname: '/b/', search: '' }, { replaceState() { throw new Error('blocked'); } }) === true,
        'an address that cannot be rewritten still opens the sign-in');
    }
    const start = (html.match(/\(async\(\)=>\{\n  const cfg=window\.BOARD_CONFIG[\s\S]*?\n  db\.collection\('never_work'\)/) || [''])[0];
    ok(/if\(!db\)\{[^\n]*return; \}\n  const signinLink=takeSigninLink\(location,history\);/.test(start),
      'taken once the board has its database (a page still waiting for the Supabase library keeps it for its next load)');
    const gs = start.indexOf('await db.auth.getSession()'), press = start.indexOf("if(signinLink) document.getElementById('coordIn').click();");
    ok(gs > 0 && press > gs, 'pressed after the sign-in already on this device is known (an editor signed in gets Coordinator mode, not the box)');
    ok(/if\(!signinLink&&store\.plan&&!authUser&&!offline&&navigator\.onLine!==false\) openSignin\(\);/.test(start), 'and the box opens once, not twice');
    ok(/addEventListener\('hashchange',\(\)=>\{ if\(db&&takeSigninLink\(location,history\)\) document\.getElementById\('coordIn'\)\.click\(\); \}\);/.test(html),
      'the link opened on a board already open in that tab works too');
  });

  await section('index.html: an opened card\'s links are big enough to tap on a phone (2026-12-17)', async () => {
    // the website, phone, email, vendor application and Sheet row links were 17px tall on a phone (phone-check found it)
    const html = fs.readFileSync(path.join(REPO, 'index.html'), 'utf8');
    const r = html.match(/@media \(pointer:coarse\)\{ \.dl dd a\{([^}]*)\}/);
    ok(!!r && /display:inline-block/.test(r[1]) && /padding:13px 0/.test(r[1]) && /margin:-13px 0/.test(r[1]),
      'on a touch screen a card link reaches 13px above and below its text (43px to tap), and the layout stays put');
    ok(!!r && /border-bottom:0/.test(r[1]) && /text-decoration:underline/.test(r[1]), 'its underline stays under the text, not under the padding');
    const d = html.match(/const d=\(label,v,mono,href\)=>[^\n]*\n[^\n]*/);
    ok(!!d && /<a href="\$\{esc\(href\)\}"/.test(d[0]), 'the card\'s links are the .dl dd a the rule sizes');
  });

  await section('index.html: today moves on when the page is left open overnight (Alan, 2026-12-05)', async () => {
    // a Home Screen app or a tab left open is resumed, not loaded again: TODAY was set once at load, so on Saturday
    // the board still said Friday the 4th was today
    const html = fs.readFileSync(path.join(REPO, 'index.html'), 'utf8');
    const src = html.match(/\/\* ---- the day ----[\s\S]*?\/\* ---- end the day ---- \*\//);
    ok(!!src, 'page: the day block is there');
    if (!src) return;
    const mk = (clock, active) => {
      const TODAY = new Date(clock.now); TODAY.setHours(0, 0, 0, 0); let builds = 0;
      const document = { activeElement: active ? { tagName: active } : null, body: {} };
      const f = new Function('TODAY', 'Date', 'document', 'build', src[0] + '\nreturn rollDay;');
      const D = class extends Date { constructor(...a) { super(...(a.length ? a : [clock.now])); } static now() { return clock.now; } };
      return { TODAY, roll: f(TODAY, D, document, () => builds++), builds: () => builds };
    };
    const fri = new Date(2026, 11, 4, 21, 30).getTime(), sat = new Date(2026, 11, 5, 9, 0).getTime();
    const clock = { now: fri }, p = mk(clock);
    ok(p.roll() === false && p.builds() === 0, 'same day: nothing redrawn');
    clock.now = sat;
    ok(p.roll() === true && p.TODAY.getDate() === 5 && p.TODAY.getHours() === 0 && p.builds() === 1,
      'opened again the next morning: today is Saturday the 5th, midnight, and the board is redrawn');
    ok(p.roll() === false && p.builds() === 1, 'and only once');
    const c2 = { now: fri }, typing = mk(c2, 'TEXTAREA'); c2.now = sat;
    ok(typing.roll() === false && typing.TODAY.getDate() === 4, 'mid-typing: waits (a redraw would lose what is half-typed)');
    ok(/document\.addEventListener\('visibilitychange',\(\)=>\{ if\(!document\.hidden\)\{ rollDay\(\); retryLive\(false\); \} \}\);/.test(html),
      'page: shown again = the day is checked');
    ok(/setInterval\(\(\)=>\{ if\(!document\.hidden\) rollDay\(\); \},60e3\);/.test(html), 'page: and once a minute while open (past midnight)');
  });

  await section('index.html: every day label the board holds finds its day (Alan, 2026-10-27)', async () => {
    const html = fs.readFileSync(path.join(REPO, 'index.html'), 'utf8');
    const a = html.indexOf('/* ---- date helpers ---- */'), z = html.indexOf('/* ---- meetings ---- */');
    ok(a > 0 && z > a, 'index.html: the date helpers block is where the test reads it');
    const H = new Function(html.slice(a, z) + '\nreturn {dayOf,offDay,notShift,isSE,slotDates,dshort};')();
    const D = await import(path.join(REPO, 'scripts/lib/dates.mjs'));
    // the labels on the live board on 2026-10-27 that Grid could not place: each one's dates against its weekend
    const cases = [
      ['2026-11-27', ['Thursday (Thanksgiving Day)', 'Friday', 'Saturday', 'Sunday'], '2026-11-26,2026-11-27,2026-11-28,2026-11-29'],
      ['2027-02-26', ['Friday (set-up)', 'Saturday', 'Sunday', 'Monday'], '2027-02-26,2027-02-27,2027-02-28,2027-03-01'],
      ['2027-05-14', ['Thursday\n (SET UP DAY)', 'Friday', 'Saturday'], '2027-05-13,2027-05-14,2027-05-15'],
      ['2027-02-05', ['Friday (SE)', 'Saturday', 'Sunday', 'Monday (SE)'], '2027-02-05,2027-02-06,2027-02-07,2027-02-08'],
      ['2027-04-16', ['Wed (set-up', 'Thurs', 'Friday', 'Sat', 'Sun'], '2027-04-14,2027-04-15,2027-04-16,2027-04-17,2027-04-18'],
      ['2027-07-02', ['Tuesday', 'Wednesday (SC1)', 'Thursday', 'Friday', 'Saturday', 'Sunday'], '2027-06-29,2027-06-30,2027-07-01,2027-07-02,2027-07-03,2027-07-04'],
      ['2026-10-30', ['1/26/2024', '1/27/2024', '1/28/2024'], '2026-10-30,2026-10-31,2026-11-01'],
      ['2027-06-18', ['Saturday', 'Sunday', 'MUST be set up by 8 am morning of'], '2027-06-19,2027-06-20,'],
      ['2027-02-26', ['Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday', 'Tucson, AZ'], '2027-02-23,2027-02-24,2027-02-25,2027-02-26,2027-02-27,2027-02-28,'],
    ];
    for (const [w, days, want] of cases) {
      const got = H.slotDates({ days, dates: days.map(() => null) }, w).map(x => x || '').join();
      ok(got === want, `Grid: ${JSON.stringify(days)} on the ${w} weekend falls on ${want}: ${got}`);
    }
    const off = ['Friday (set-up)', 'Wed (set-up', 'Thursday\n (SET UP DAY)', 'MUST be set up by 8 am morning of', 'Tucson, AZ', 'Service Events', 'Sunday tear-down'];
    const days = ['Friday', 'Thursday (Thanksgiving Day)', 'Wednesday (SC1)', 'Thurs', '3/5', '1/26/2024', ''];
    const se = ['Friday (SE)', 'Monday (SE)', 'Sunday SE', 'Mon SE', 'SE Surprise'];
    ok(off.every(H.offDay) && ![...days, ...se].some(H.offDay), 'a set-up day and a column that names no day are not shifts; a weekday with a note, a date and an SE day are not that: ' +
      JSON.stringify([...off, ...days, ...se].map(l => [l, H.offDay(l)])));
    ok(se.every(H.isSE) && !off.some(H.isSE), 'SE still means a sharpening day only (a set-up day does not show as "sharpening")');
    ok([...off.slice(0, 4), 'Sunday tear-down', ...days, ...se].every(l => H.notShift(l) === D.isSE(l)),
      'the page and the scripts agree on which days are not shifts, "set-up" with a hyphen included: ' + JSON.stringify([...off.slice(0, 4), ...days, ...se].map(l => [l, H.notShift(l), D.isSE(l)])));
    ok(H.dshort('1/26/2024') === 'Fri' && H.dshort('Wed (set-up') === 'Wed' && H.dshort('Friday (SE)') === 'Fri SE' && H.dshort('Mon SE') === 'Mon SE' && H.dshort('Thurs') === 'Thu',
      'a column\'s short name is its weekday (a date shown as "Friday" on the Sheet was "1/2")');
    ok(H.dayOf('constructor')[0] === 'none' && H.dayOf('Tucson, AZ')[0] === 'none', 'a word that is not a weekday names no day');
    for (const f of ['sellableSlots', 'filledSlots', 'pickState']) ok(new RegExp(`function ${f}\\([^\\n]*\\n?[\\s\\S]{0,400}?notShift\\(`).test(html), `index.html ${f} skips set-up days and columns that name no day`);
  });

  await section('never again leaves the year it was marked in as it was (Salt River Spooktacular 2026, Alan 2026-10-27)', async () => {
    // Kendall worked it; "never again" meant 2027 on. The button and `board never` both marked every 2026 date
    // Cancelled and dead, so the 2026 board showed a show that ran as crossed off.
    const show = { year: 2025, name: 'Spooktacular Balloon Festival', status: 'Booked', vcStatus: 'Booked', dead: false, neverWork: false, days: ['Friday'],
      booths: [{ label: '', days: ['Friday'], shifts: [{ label: 'Shift 1', slots: [{ rep: 'Kendall', ft: [] }] }] }] };
    T('events').set('2025-spook', { ...show, startDate: '2025-10-24', weekend: '2025-10-24' });
    T('events').set('2025-spook-2', { ...show, startDate: '2025-10-31', weekend: '2025-10-31' });
    r = await board(['never', '2025-spook', '--why', 'price for the crowd']);
    ok(r.code === 0, 'never exits 0: ' + r.stderr);
    const nw = [...T('never_work').values()].find(n => n.fromEventId === '2025-spook');
    ok(nw && nw.seriesKey && nw.lastYear === 2025 && nw.reason === 'price for the crowd', 'never: the show is on the Never list: ' + JSON.stringify(nw));
    for (const id of ['2025-spook', '2025-spook-2']) {
      const e = T('events').get(id);
      ok(e.status === 'Booked' && e.dead === false && e.neverWork === false, `never: ${id} keeps its status and stays live in 2025: ` + JSON.stringify({ status: e.status, dead: e.dead, neverWork: e.neverWork }));
    }
    // a name of only month and year words has no series key: the list entry is kept under the show's id, and matched by it
    T('events').set('2025-oct', { ...show, name: 'October 2025', startDate: '2025-10-10', weekend: '2025-10-10' });
    r = await board(['never', '2025-oct']); ok(r.code === 0 && T('events').get('2025-oct').status === 'Booked', 'never: a show with no series key is listed too: ' + r.stderr);
    r = await board(['rollforward', '2026', '--dry-run', '--json']);
    ok(r.code === 0 && !JSON.parse(r.stdout).some(x => /spook|oct/.test(x.from)), 'rollforward: the Never list alone still holds them all back: ' + r.stdout + r.stderr);
    // the page's button: writes the Never list, never the show's rows
    const html = fs.readFileSync(path.join(REPO, 'index.html'), 'utf8');
    const go = html.match(/closest\('\[data-never-go\]'\)\)\{([\s\S]*?)\n    return; \}/);
    ok(!!go && /db\.doc\('never_work\/'/.test(go[1]) && !/events\//.test(go[1]) && !/Cancelled|dead/.test(go[1]), 'index.html: Never work again writes the Never list and leaves the show\'s dates alone');
    ok(/neverKeys\(\)\.has\(seriesKey\(e\)\|\|e\.id\)/.test(html), 'index.html: a show already on the Never list says so on its card instead of offering the button again');
  });

  await section('coverage principal (A3)', async () => {
    // static contract checks: no database here, so the SQL itself is read (the live grants are read back at release)
    const rd = (f) => fs.readFileSync(path.join(REPO, 'supabase', f), 'utf8');
    const step1 = rd('coverage-principal.sql'), step3 = rd('coverage-revoke-anon.sql'), schema = rd('schema.sql');
    const v2 = (step1.match(/create or replace function coverage_request_v2\(p jsonb, caller_secret text\)[\s\S]*?end \$\$;/) || [''])[0];
    ok(!!v2, 'A3: coverage_request_v2(p, caller_secret) is defined in step 1');
    const iCaller = v2.indexOf('from coverage_callers c'), iInsert = v2.indexOf('insert into coverage');
    ok(iCaller > 0 && iInsert > iCaller && v2.indexOf("principal !~ '^link:[0-9a-f]{64}$'") > iCaller && v2.indexOf("principal !~ '^link:[0-9a-f]{64}$'") < iInsert,
      'A3: the caller secret and the link fingerprint are checked before anything is written');
    ok(/secret_hash = encode\(sha256\(convert_to\(caller_secret, 'UTF8'\)\), 'hex'\)/.test(v2) && /length\(coalesce\(caller_secret, ''\)\) >= 32/.test(v2),
      'A3: only a hash of the caller secret is compared, and a secret under 32 characters is never accepted');
    ok(/'principal', caller \|\| ':' \|\| principal/.test(v2) && /'via', caller/.test(v2), 'A3: the row records which caller and which verified link asked');
    for (const keep of ["pg_advisory_xact_lock(hashtext('coverage_request'))", "if n >= 3 then", "if n >= 30 then", "'Pick between 1 and 8 shifts.'",
                        "already has a coverage request waiting", "That person is not on the team roster."]) {
      ok(v2.includes(keep), 'A3: v2 keeps v1\'s rule: ' + keep);
    }
    ok(/grant execute on function coverage_request_v2\(jsonb, text\) to anon;/.test(step1) && !/coverage_request_v2\(jsonb, text\) to [^;]*authenticated/.test(step1)
      && /revoke all on function coverage_request_v2\(jsonb, text\) from public, anon, authenticated, service_role;/.test(step1),
      'A3: v2 is executable by anon only: Supabase\'s default EXECUTE for authenticated and service_role is taken back first');
    ok(/enable row level security/.test(step1) && /revoke all on table coverage_callers from public, anon, authenticated, service_role;/.test(step1), 'A3: the caller table is closed to the API');
    ok(!/insert into coverage_callers[^\n]*values \('sunny', '[0-9a-f]{64}'\)/.test(step1 + schema), 'A3: no real secret hash is committed');
    ok(/revoke execute on function coverage_request\(jsonb\) from anon, authenticated;/.test(step3), 'A3: step 3 takes anon EXECUTE off the old function');
    ok(!/grant execute on function coverage_request\(jsonb\) to anon/.test(schema + step1 + step3), 'A3: nothing grants the old function to anon any more');
    ok(/never re-grant coverage_request\(jsonb\) to anon/.test(step1) && /Rollback: NOT a re-grant/.test(step3), 'A3: rollback keeps the protection');
    ok(schema.includes(v2) && schema.includes('create table if not exists coverage_callers'), 'A3: schema.sql carries the same v2 (whole text) and caller table');
    const rb = rd('coverage-rollback-pause.sql') + rd('coverage-rollback-disable.sql');
    ok(!/grant[^;]*coverage_request\(jsonb\)[^;]*to[^;]*anon/i.test(rb) && /update coverage_callers set active = false/.test(rb) && /revoke execute on function coverage_request_v2/.test(rb),
      'A3: both rollbacks keep the old function closed (pause = caller inactive, disable = v2 revoked)');
    ok(fs.existsSync(path.join(REPO, 'supabase', 'tests', 'run-db-tests.sh')) && fs.existsSync(path.join(REPO, 'supabase', 'tests', 'mirror', 'live-fingerprint.json')),
      'A3: the executed database tests are checked in (supabase/tests/run-db-tests.sh, a live-mirror Postgres; not run here)');
  });

  await section('drop principal (A3 for drops)', async () => {
    // static contract checks (2026-12-02): drops get coverage's A3 footing. The executed checks are the DROP steps of
    // supabase/tests/run-db-tests.sh (a live-mirror Postgres; not run here).
    const rd = (f) => fs.readFileSync(path.join(REPO, 'supabase', f), 'utf8');
    const step = rd('drop-principal.sql'), old = rd('drop-request.sql'), schema = rd('schema.sql');
    const fn = (src, re) => (src.match(re) || [''])[0];
    const v2 = fn(step, /create or replace function drop_request_v2\(p jsonb, caller_secret text\)[\s\S]*?end \$\$;/);
    const v1 = fn(old, /create or replace function drop_request\(p jsonb\)[\s\S]*?end \$\$;/);
    ok(!!v2 && !!v1, 'drops A3: drop_request_v2(p, caller_secret) is defined in drop-principal.sql');
    const iCaller = v2.indexOf('from coverage_callers c'), iPrin = v2.indexOf("principal !~ '^link:[0-9a-f]{64}$'"), iInsert = v2.indexOf('insert into coverage');
    ok(iCaller > 0 && iPrin > iCaller && iInsert > iPrin && v2.indexOf('pg_advisory_xact_lock') > iPrin,
      'drops A3: the caller secret and the link fingerprint are checked before the lock and before anything is written');
    ok(/secret_hash = encode\(sha256\(convert_to\(caller_secret, 'UTF8'\)\), 'hex'\)/.test(v2) && /length\(coalesce\(caller_secret, ''\)\) >= 32/.test(v2) && /c\.active/.test(v2),
      'drops A3: only an active caller\'s hash is compared, and a secret under 32 characters is never accepted');
    ok(/'via', caller, 'principal', caller \|\| ':' \|\| principal/.test(v2) && /caller \|\| ':drop_request_v2'/.test(v2), 'drops A3: the row and the changelog name the caller and the link that asked');
    // every line of drop_request's own rules is in v2, unchanged (v2 = v1 + the caller/principal block)
    const strip = (src) => src.split('\n').filter((l) => !/drop_request|set_config\('board.actor'|'via',/.test(l));
    const v2lines = new Set(strip(v2));
    const missing = strip(v1).filter((l) => !v2lines.has(l));
    ok(missing.length === 0, 'drops A3: v2 keeps every rule of drop_request line for line (switch, requesters, one shift, after today, no open request, 3 open, 30 an hour)', missing.join('\n'));
    ok(/revoke all on function drop_request_v2\(jsonb, text\) from public, anon, authenticated, service_role;\ngrant execute on function drop_request_v2\(jsonb, text\) to anon;/.test(step)
      && !/drop_request_v2\(jsonb, text\) to [^;]*authenticated/.test(step + schema), 'drops A3: v2 is executable by anon only');
    ok(/revoke execute on function drop_request\(jsonb\) from public, anon, authenticated;/.test(step) && /to_regprocedure\('drop_request\(jsonb\)'\)/.test(step),
      'drops A3: drop-principal.sql closes the old drop_request when it exists and works when it was never pasted');
    ok(!/grant execute on function drop_request\(jsonb\) to/.test(old + schema + step), 'drops A3: nothing grants the old drop_request to anyone any more (a re-run of an old copy is the only way back)');
    ok(/to_regclass\('public\.coverage_callers'\) is null/.test(step) && /raise exception 'run coverage-principal\.sql/.test(step), 'drops A3: run before coverage-principal.sql, it stops with a plain error');
    ok(schema.includes(v2) && schema.includes(v1), 'drops A3: schema.sql carries the same v2 and old function text');
    ok(/Never re-grant drop_request\(jsonb\) to anon/.test(step), 'drops A3: the rollback keeps the protection');
    ok(!/values \('sunny', '[0-9a-f]{64}'\)/.test(step), 'drops A3: no real secret hash is committed');
    const runner = fs.readFileSync(path.join(REPO, 'supabase', 'tests', 'run-db-tests.sh'), 'utf8');
    ok(/drop-principal\.sql/.test(runner) && fs.existsSync(path.join(REPO, 'supabase', 'tests', 'coverage', '50-drop.sql')), 'drops A3: the executed DROP steps are in supabase/tests/run-db-tests.sh');
  });

  await section('asking the team: open asks, first yes wins (coverage-open.sql, 2026-12-17)', async () => {
    // static contract checks: the executed ones are the OPEN steps of supabase/tests/run-db-tests.sh (a live-mirror Postgres; not run here)
    const rd = (f) => fs.readFileSync(path.join(REPO, 'supabase', f), 'utf8');
    const step = rd('coverage-open.sql'), schema = rd('schema.sql');
    const fn = (re) => (step.match(re) || [''])[0];
    const open = fn(/create or replace function coverage_open_v1\(p jsonb, caller_secret text\)[\s\S]*?end \$\$;/);
    const take = fn(/create or replace function coverage_take_v1\(p jsonb, caller_secret text\)[\s\S]*?end \$\$;/);
    ok(!!open && !!take, 'open asks: coverage_open_v1 and coverage_take_v1 are defined');
    for (const [name, src, write] of [['coverage_open_v1', open, 'insert into coverage'], ['coverage_take_v1', take, 'update coverage set']]) {
      const iCaller = src.indexOf('from coverage_callers c'), iPrin = src.indexOf("principal !~ '^link:[0-9a-f]{64}$'"), iWrite = src.indexOf(write);
      ok(iCaller > 0 && iPrin > iCaller && iWrite > iPrin, name + ': the caller secret and the link fingerprint are checked before anything is written');
      ok(/secret_hash = encode\(sha256\(convert_to\(caller_secret, 'UTF8'\)\), 'hex'\)/.test(src) && /length\(coalesce\(caller_secret, ''\)\) >= 32/.test(src) && /c\.active/.test(src),
        name + ': only an active caller\'s hash is compared, and a secret under 32 characters is never accepted');
      ok(src.includes("caller || ':" + name + "'"), name + ': the changelog names the function');
      ok(src.includes("coalesce(st->'coverage'->>'open', '') <> 'true'"), name + ': refused unless settings/division.coverage.open is on');
      ok(new RegExp('revoke all on function ' + name + '\\(jsonb, text\\) from public, anon, authenticated, service_role;\\ngrant execute on function ' + name + '\\(jsonb, text\\) to anon;').test(step)
        && !new RegExp(name + '\\(jsonb, text\\) to [^;]*authenticated').test(step + schema), name + ': executable by anon only');
      ok(!/'status'/.test(src.slice(src.indexOf(write))) || name === 'coverage_open_v1', name + ': never sets a status (the mini does)');
    }
    ok(open.includes("pg_advisory_xact_lock(hashtext('coverage_request'))") && open.includes("jsonb_array_length(p->'slots') <> 1") && open.includes('if n >= 8 then') && open.includes('if n >= 30 then'),
      'coverage_open_v1: the shared request lock, one shift per ask, 8 open asks per rep, 30 an hour');
    ok(open.includes("not (st->'coverage'->'covers') ? nm") && open.includes('lower(nm) = lower(req)'), 'coverage_open_v1: only names on the published cover list, never the asker');
    ok(open.includes("'cover', '', 'open', true, 'offered', offered"), 'coverage_open_v1: the row is open, with no cover, and the offered names');
    ok(take.includes("where id = p->>'id' for update"), 'coverage_take_v1: the row is locked before anything is read from it (first yes wins)');
    const iOwn = take.indexOf("'code', 'own'"), iTaken = take.indexOf("'code', 'taken'"), iUpdate = take.indexOf('update coverage set');
    ok(iOwn > 0 && iTaken > iOwn && iUpdate > iTaken && take.includes("'code', 'not_offered'") && take.includes("'code', 'closed'"),
      'coverage_take_v1: own, taken, closed and not offered are all refused before the write');
    ok(/to_regclass\('public\.coverage_callers'\) is null/.test(step), 'open asks: run before coverage-principal.sql, it stops with a plain error');
    ok(schema.includes(open) && schema.includes(take), 'open asks: schema.sql carries the same function text');
    ok(!/values \('sunny', '[0-9a-f]{64}'\)/.test(step), 'open asks: no real secret hash is committed');
    const runner = fs.readFileSync(path.join(REPO, 'supabase', 'tests', 'run-db-tests.sh'), 'utf8');
    ok(/coverage-open\.sql/.test(runner) && fs.existsSync(path.join(REPO, 'supabase', 'tests', 'coverage', '70-open.sql')) && /PHASE=open/.test(runner),
      'open asks: the executed OPEN steps and the take race are in supabase/tests/run-db-tests.sh');
  });

  await section('charge requests: a private table SUNNY files and the mini applies (2026-12-05)', async () => {
    const { chargeRequestTests } = await import(path.join(REPO, 'tests/charge-requests.mjs'));
    await chargeRequestTests({ ok, REPO });
  });

  await section('kiosk day: one Kiosk tab day, written only if it still holds what was read (set_kiosk_day, 2026-12-06)', async () => {
    const { kioskDayTests } = await import(path.join(REPO, 'tests/kiosk-day.mjs'));
    await kioskDayTests({ ok, REPO });
  });

  await section('whole-table reads: more than 1,000 rows (Supabase never hands out more at once; 2026-12-24)', async () => {
    const keep = { url: process.env.BOARD_SUPABASE_URL, key: process.env.BOARD_SERVICE_KEY }, held = {};
    for (const t of ['events', 'event_contacts', 'changelog']) { held[t] = new Map(T(t)); T(t).clear(); }
    process.env.BOARD_SUPABASE_URL = base; process.env.BOARD_SERVICE_KEY = 'test';
    const fillTo = n => { T('events').clear(); T('event_contacts').clear(); for (let i = 1; i <= n; i++) { const id = `2026-p${String(i).padStart(5, '0')}`;
      T('events').set(id, { year: 2026, name: `Show ${i}`, booths: [] }); T('event_contacts').set(id, { contact: `Person ${i}` }); } };
    const reads = t => gets.filter(g => g.table === t).map(g => g.rows).join();
    const fails = async f => { try { await f(); return ''; } catch (e) { return e.message; } };
    try {
      const { boardApi } = await import((await import('url')).pathToFileURL(path.join(REPO, 'scripts', 'lib', 'board-api.mjs')).href);
      const api = boardApi({ actor: 'service:test' });
      fillTo(2345); gets.length = 0;
      let ev = await api.events();
      ok(ev.length === 2345 && new Set(ev.map(e => e.id)).size === 2345 && ev[2344].contact === 'Person 2345', 'board-api: all 2,345 shows, once each, and the last one has its contact: ' + ev.length);
      ok(reads('events') === '1000,1000,345' && reads('event_contacts') === '1000,1000,345', 'board-api: read in pages of 1,000: ' + reads('events'));
      r = await board(['list', '--json', '--full']); const l = JSON.parse(r.stdout || '[]');
      ok(r.code === 0 && l.length === 2345 && l.every(e => e.contact), 'board list --full: every show and every contact: ' + l.length + ' ' + r.stderr);
      const dir = path.join(home, 'export-paging'); r = await board(['export', dir]);
      ok(r.code === 0 && ['events', 'event_contacts'].every(t => JSON.parse(fs.readFileSync(path.join(dir, t + '.json'), 'utf8')).length === 2345), 'board export: the backup holds every row: ' + r.stderr);
      fillTo(1000); gets.length = 0; ev = await api.events();
      ok(ev.length === 1000 && reads('events') === '1000', 'exactly 1,000: one page, and the server\'s count says that is all of it');
      fillTo(2000); gets.length = 0; ev = await api.events();
      ok(ev.length === 2000 && reads('events') === '1000,1000', 'exactly 2,000: two pages');
      fillTo(0); ok((await api.events()).length === 0, 'an empty table is an empty list, not an error');
      // a list cut short is an error in plain words, never a shorter list
      fillTo(1500); faulty = { table: 'events' };
      let m = await fails(() => api.events());
      ok(/events: the board has 1500 rows and only 1000 came back/.test(m), 'board-api: 1,000 of 1,500 is an error that says so: ' + m);
      r = await board(['list', '--json']);
      ok(r.code === 1 && /events: the board has 1500 rows and only 1000 came back/.test(r.stderr) && r.stdout === '', 'board list: the same, exit 1, nothing printed: ' + r.stderr);
      faulty = { table: 'events', denies: true }; m = await fails(() => api.events());
      ok(/events: the board has 1500 rows and only 1000 came back/.test(m), 'and when the next page says nothing is left: held against the first total, still an error: ' + m);
      faulty = { table: 'event_contacts' }; r = await board(['list', '--json', '--full']);
      ok(r.code === 1 && /event_contacts: the board has 1500 rows/.test(r.stderr), 'board list --full: contacts cut short stop it too: ' + r.stderr);
      faulty = { noCount: true }; m = await fails(() => api.events());
      ok(/events: the board did not say how many rows it has/.test(m), 'no count from the server: an error, since a short list could not be told from a whole one: ' + m);
      faulty = null; r = await board(['changelog', '--limit', '4008']);
      ok(r.code === 1 && /1,000/.test(r.stderr), 'board changelog --limit over 1,000: refused, not quietly cut: ' + r.stderr);
    } finally {
      faulty = null; for (const t of Object.keys(held)) db[t] = held[t];
      if (keep.url === undefined) delete process.env.BOARD_SUPABASE_URL; else process.env.BOARD_SUPABASE_URL = keep.url;
      if (keep.key === undefined) delete process.env.BOARD_SERVICE_KEY; else process.env.BOARD_SERVICE_KEY = keep.key;
    }
  });

  await section('index.html: a whole table is read past 1,000 rows (2026-12-24)', async () => {
    const html = fs.readFileSync(path.join(REPO, 'index.html'), 'utf8');
    const m = html.match(/\/\* read-all:start[\s\S]*?\*\/([\s\S]*?)\/\* read-all:end \*\//);
    ok(!!m, 'the read-all block is there');
    if (!m) return;
    const readAll = new Function(m[1] + '\nreturn readAll;')();
    const ids = n => Array.from({ length: n }, (_, i) => 'e' + String(i + 1).padStart(5, '0'));
    // the client as the page uses it: from().select(cols, {count}).order().limit().gt()
    const client = (all, { stop = false, denies = false, noCount = false, error = null } = {}) => { const asked = [];
      return { asked, from: t => { const q = { after: '', lim: 1000 }; const o = { select: (_c, x) => { q.count = !!x && x.count === 'exact'; return o; }, order: c => { q.order = c; return o; }, limit: n => { q.lim = Math.min(n, 1000); return o; },
        gt: (_c, v) => { q.after = v; return o; }, then: (a, b) => { asked.push(q); const left = denies && q.after ? [] : all.filter(i => i > q.after);
          return Promise.resolve(error ? { data: null, error } : { data: (stop && q.after ? [] : left.slice(0, q.lim)).map(id => ({ id, data: { n: id } })), error: null, count: q.count && !noCount ? left.length : null }).then(a, b); } }; return o; } }; };
    const fails = async f => { try { await f(); return ''; } catch (e) { return e.message; } };
    let c = client(ids(2345)), got = await readAll(c, 'events');
    ok(got.length === 2345 && new Set(got.map(r => r.id)).size === 2345 && c.asked.length === 3 && c.asked.every(q => q.order === 'id'), 'all 2,345 rows, once each, in three pages ordered by id: ' + got.length);
    c = client(ids(942)); got = await readAll(c, 'events');
    ok(got.length === 942 && c.asked.length === 1, 'today\'s 942 shows: one request, as before');
    ok((await readAll(client(ids(1000)), 'events')).length === 1000 && (await readAll(client([]), 'events')).length === 0, 'exactly 1,000, and none');
    ok(/events: the board has 1500 rows and only 1000 came back/.test(await fails(() => readAll(client(ids(1500), { stop: true }), 'events'))), 'a list cut short is an error, never a shorter board');
    ok(/events: the board has 1500 rows and only 1000 came back/.test(await fails(() => readAll(client(ids(1500), { denies: true }), 'events'))), 'and when the next page says nothing is left');
    ok(/did not say how many rows/.test(await fails(() => readAll(client(ids(5), { noCount: true }), 'events'))), 'no count: an error');
    ok(/no signal/.test(await fails(() => readAll(client([], { error: { message: 'no signal' } }), 'events'))), 'the database\'s own error comes through as it is');
    ok(/async function fetchAll\(t\)\{ let data; try\{ data=await readAll\(sb,t\); \}catch\(e\)\{ throw mapErr\(e\); \}/.test(html) && /for\(const r of await readAll\(sb,CT\)\) m\[r\.id\]=r\.data\|\|\{\}; contactsOk=true; return m; \}catch\(e\)\{ contactsOk=false;/.test(html),
      'every table the page follows, and the promoter contacts, are read through it');
    ok(!/\.from\((?:t|CT)\)\.select\('id,data'\)/.test(html), 'and nothing reads a whole table the old way');
  });

  await section('index.html: Open shifts follows the picking season by itself (2026-12-24)', async () => {
    // the dates were typed in for spring 2027 and the list would have gone empty on June 1. SUNNY has the same rule and the
    // same table (sunny-bot scripts/my-shows/test-season.js): the two must answer alike
    const html = fs.readFileSync(path.join(REPO, 'index.html'), 'utf8');
    const m = html.match(/\/\* season:start[\s\S]*?\*\/([\s\S]*?)\/\* season:end \*\//);
    ok(!!m, 'the season block is there');
    if (!m) return;
    const pickSeason = new Function(m[1] + '\nreturn pickSeason;')(), at = d => { const s = pickSeason(d); return s.from + ' ' + s.until; };
    const spring = '2027-01-13 2027-05-31', summer = '2027-06-01 2027-08-31', fall = '2027-09-01 2027-12-31', next = '2028-01-01 2028-05-31';
    const table = [['2026-12-24', spring], ['2027-01-01', spring], ['2027-01-13', spring], ['2027-04-28', spring], ['2027-05-31', spring], ['2027-06-01', summer], ['2027-08-31', summer],
      ['2027-09-01', fall], ['2027-12-24', fall], ['2027-12-31', fall], ['2028-01-01', next], ['2028-01-13', next], ['2028-05-31', next], ['2028-06-01', '2028-06-01 2028-08-31'], ['2031-10-05', '2031-09-01 2031-12-31']];
    for (const [d, want] of table) ok(at(d) === want, `on ${d}: ${want.replace(' ', ' to ')} (${at(d)})`);
    const same = [], gone = []; for (let t = Date.UTC(2026, 11, 24); t <= Date.UTC(2030, 0, 1); t += 864e5) { const d = new Date(t).toISOString().slice(0, 10), s = pickSeason(d); if (d <= '2027-05-31' && at(d) !== spring) same.push(d); if (s.until < d || s.from.slice(0, 4) !== s.until.slice(0, 4)) gone.push(d); }
    ok(!same.length, 'every day through May 31, 2027: exactly the dates that were typed in: ' + same.slice(0, 3)); ok(!gone.length, 'no day has a season that is over, and each sits in one season tab: ' + gone.slice(0, 3));
    const page = (today, sunnyMode) => { const store = { year: 2020 }, el = {}; const f = new Function('store', 'sunnyMode', 'TODAY', 'iso', 'fromISO', 'document',
      m[1] + html.match(/let seasonFrom='';\nfunction seasonNow\(\)\{[\s\S]*?\n\}/)[0] + '\nreturn seasonNow;')(store, sunnyMode, today, x => x, s => { const [y, mo, d] = s.split('-').map(Number); return new Date(y, mo - 1, d); }, { getElementById: () => el }); return { store, el, f }; };
    let p = page('2026-12-24', true); p.f(); ok(p.store.year === 2027 && p.el.textContent === 'Open shifts · Jan 13 – May 31, 2027' && html.includes('<span id="sunnyDates">Open shifts · Jan 13 – May 31, 2027</span>'), 'today it says and shows what it did: ' + p.el.textContent);
    p.store.year = 2028; p.f(); ok(p.store.year === 2028, 'a season tab someone presses stays pressed');
    p = page('2028-01-01', true); p.f(); ok(p.store.year === 2028 && p.el.textContent === 'Open shifts · Jan 1 – May 31, 2028', 'on January 1, 2028 it opens the 2028 tab: ' + p.el.textContent);
    p = page('2028-01-01', false); p.f(); ok(p.store.year === 2020, 'the board itself keeps the tab each phone picked');
    ok(/function build\(\)\{\n  seasonNow\(\);/.test(html) && !/store\.year=2027/.test(html) && !/day>='2027/.test(html), 'read again at every draw, so a page left open overnight moves on too; no typed-in dates left');
  });

  await section('board history fill: last year\'s results from the Event Analyzer\'s file (2026-12-24)', async () => {
    const held = {}; for (const t of ['events', 'history']) { held[t] = new Map(T(t)); T(t).clear(); }
    const show = (id, name, vc, dates, extra = {}) => T('events').set(id, { year: +id.slice(0, 4), name, vcNumber: vc, startDate: dates[0], endDate: dates.at(-1), dates, booths: [{ label: '', days: [], dates, shifts: [{ label: 'Shift 1', slots: dates.map(() => ({ rep: 'Eli', ft: [] })) }] }], ...extra });
    const sale = (raw, start, end, total, orders) => ({ eventRaw: raw, startDate: start + 'T00:00:00.000Z', endDate: end + 'T00:00:00.000Z', year: +start.slice(0, 4), total, orders });
    show('2026-corn', 'Corn Fest', '00101573', ['2026-09-12', '2026-09-13']);
    show('2026-pie', 'Pie Days', '101574', ['2026-09-19', '2026-09-20']);
    show('2026-half', 'Half Known', '00101575', ['2026-10-02', '2026-10-04']);
    show('2026-swap-1', 'Swap Meet WK 1', '00101576', ['2026-10-02', '2026-10-04']); show('2026-swap-2', 'Swap Meet WK 2', '00101576', ['2026-10-09', '2026-10-11']);
    show('2026-moved', 'Moved Fair', '00101577', ['2026-09-11', '2026-09-13']);
    show('2026-quiet', 'Quiet Fair', '00101578', ['2026-11-06', '2026-11-08']);
    T('events').set('2026-idle', { year: 2026, name: 'Nobody Went', startDate: '2026-10-09', endDate: '2026-10-09', booths: [{ days: ['Friday'], dates: ['2026-10-09'], shifts: [{ slots: [{ rep: '', ft: [] }] }] }] });
    show('2026-late', 'Late Fair', '00101579', ['2026-12-26', '2026-12-27']);
    show('2026-plain', 'No Number Fair', '', ['2026-11-13', '2026-11-15']);
    show('2027-rodeo', 'Spring Rodeo', '', ['2027-04-16', '2027-04-18']);
    T('history').set('corn', { name: 'Corn Fest', source: 'export', years: { 2025: { cpo: 4100, orders: 12, date: '2025-09-13', vc: '00090001' } } });
    T('history').set('pie', { name: 'Pie Days', years: { 2026: { cpo: 500, orders: 2 } } });
    T('history').set('half', { name: 'Half Known', years: { 2026: { cpo: null, orders: 7 } } });
    T('history').set('gems', { name: 'Gem Show', years: { 2026: { cpo: 2374, orders: 8, vc: '00090355' } } });
    const feed = { lastUpdated: '2026-12-20', events: [
      sale('00101573 - Corn Fest', '2026-09-12', '2026-09-14', 3250.4, 11), sale('00101574 - Pie Days', '2026-09-19', '2026-09-20', 612, 3), sale('00101575 - Half Known', '2026-10-02', '2026-10-04', 900, 4),
      sale('00101576 - Swap Meet Oct', '2026-10-01', '2026-10-31', 8000, 30), sale('00101577 - Moved Fair', '2026-10-16', '2026-10-18', 700, 2), sale('00101578 - Quiet Fair', '2026-11-06', '2026-11-08', 0, 0),
      sale('00101579 - Late Fair', '2026-12-26', '2026-12-27', 100, 1), sale('00102000 - Spring Rodeo', '2026-04-17', '2026-04-19', 5400, 19), sale('00090355 - Gem Show', '2026-01-02', '2026-01-11', 2374, 8),
      sale('No number here', '2026-05-01', '2026-05-02', 50, 1), sale('00080000 - Corn Fest', '2025-09-13', '2025-09-14', 4100, 12)] };
    const f = path.join(home, 'sales.json'); fs.writeFileSync(f, JSON.stringify(feed));
    const fill = (...a) => board(['history', 'fill', '--year', '2026', '--from', f, '--date', '2026-12-24', ...a]);
    try {
      const before = JSON.stringify([...T('history')]);
      r = await fill('--json'); let j = JSON.parse(r.stdout || '{}'); const why = vc => ((j.unmatched || []).find(x => x.vc === vc) || {}).why || '';
      ok(r.code === 0 && JSON.stringify([...T('history')]) === before && j.applied === 0, 'dry by default: nothing written: ' + r.stderr);
      ok(JSON.stringify((j.fill || []).map(x => [x.base, x.cpo, x.orders, x.date, x.vc])) === JSON.stringify([['corn', 3250, 11, '2026-09-12', '00101573'], ['half', 900, 7, '2026-10-02', '00101575']]),
        'matched: the number and the dates agree (a tear-down day apart is fine), whole dollars: ' + JSON.stringify(j.fill));
      ok(JSON.stringify((j.already || []).map(x => [x.base, x.board, x.cpo])) === JSON.stringify([['pie', 500, 612], ['gems', 2374, 2374]]), 'already there: a number with or without its zeros, and a result kept under next year\'s show: ' + JSON.stringify(j.already));
      ok((j.unmatched || []).length === 6 && /2 shows on the board share this number/.test(why('00101576')) && /October 16-18, 2026.*September 11-13, 2026/.test(why('00101577')) && /\$0 on 0 orders/.test(why('00101578')) && /not over/.test(why('00101579')) && /no 2026 show on the board has this number/.test(why('00102000')) && j.unmatched.some(x => !x.vc && /no event number/.test(x.why)),
        'could not match, each with why: ' + JSON.stringify((j.unmatched || []).map(x => x.why)));
      ok(j.unmatched.find(x => x.vc === '00102000').hint === 'history set rodeo 2026 5400 19' && j.unmatched.filter(x => x.hint).length === 1, 'a 2027 show of the same name a year on is offered as a command to run, never filled');
      ok(j.missing === 5, 'and how many finished 2026 shows someone worked would still have no result: ' + j.missing);
      r = await fill();
      ok(/would fill 2 .*dry; --apply writes/.test(r.stdout) && /Corn Fest: \$3,250 on 11 orders/.test(r.stdout) && /already there.*2/i.test(r.stdout) && /the board says \$500, the file \$612: kept/.test(r.stdout) && /could not match.*6/i.test(r.stdout) && /board history set rodeo 2026 5400 19/.test(r.stdout), 'and it reads plainly: ' + r.stdout);
      r = await fill('--apply'); const corn = T('history').get('corn');
      ok(r.code === 0 && JSON.stringify(corn.years) === JSON.stringify({ 2025: { cpo: 4100, orders: 12, date: '2025-09-13', vc: '00090001' }, 2026: { cpo: 3250, orders: 11, date: '2026-09-12', vc: '00101573' } }) && corn.source === 'export' && !('id' in corn), '--apply: 2026 filled, 2025 and the rest as they were: ' + r.stderr);
      ok(T('history').get('pie').years[2026].cpo === 500 && T('history').get('half').years[2026].orders === 7 && T('history').get('half').years[2026].cpo === 900 && T('history').size === 4, 'a result someone entered is never overwritten, nor an order count already there');
      r = await fill('--apply', '--json'); j = JSON.parse(r.stdout); ok(j.fill.length === 0 && j.applied === 0 && j.already.length === 4, 'a second run finds nothing to do');
      r = await board(['history', 'fill', '--year', '2026']); ok(r.code === 1 && /--from/.test(r.stderr), 'no file: says so');
      r = await board(['history', 'fill', '--from', f]); ok(r.code === 1 && /--year/.test(r.stderr), 'no year: says so');
      fs.writeFileSync(f, JSON.stringify({ events: [['Corn Fest', '2026-09-12', '2026-09-14', 3250, 11]] })); r = await fill();
      ok(r.code === 1 && /eventRaw/.test(r.stderr) && /data\.json/.test(r.stderr), 'a file of another shape (rsd-shift-picking\'s sales list has no event numbers) is refused, and it names the right one: ' + r.stderr);
      fs.writeFileSync(f, JSON.stringify({ events: feed.events.filter(e => e.year === 2025) })); r = await fill(); ok(r.code === 1 && /no 2026/.test(r.stderr), 'a file with nothing for that year is an error, not "nothing to fill"');
      r = await board(['--help']); ok(/board history fill --year 2026 --from <data\.json> \[--apply\]/.test(r.stdout) && /eventRaw/.test(r.stdout) && /rsd-event-analyzer\/pages\/data\.json/.test(r.stdout), 'the help gives the shape and the file on the mini');
    } finally { for (const t of Object.keys(held)) db[t] = held[t]; }
  });

  await section('no env', async () => {
    // ---- missing env is a loud failure
    r = await board(['tick'], { BOARD_SUPABASE_URL: '', BOARD_SERVICE_KEY: '' }); ok(r.code !== 0 && /board\.env/.test(r.stderr), 'no env: exits non-zero and says where to put it');
  });

  await section('shared rep bar', async () => {
    // ---- the same three tabs sit on the Stat Audit and Picking pages (rsd-shift-picking deploy.js navHtml); Alan, 2026-12-09
    const html = fs.readFileSync(path.join(REPO, 'index.html'), 'utf8');
    const nav = (html.match(/<nav class="sitebar"[^>]*>(.*?)<\/nav>/) || [])[1] || '';
    const tabs = [...nav.matchAll(/<a href="([^"]+)"( aria-current="page")?>([^<]+)<\/a>/g)].map(m => [m[3], m[1], !!m[2]]);
    ok(JSON.stringify(tabs) === JSON.stringify([['Shifts', './', true], ['My Stats', 'https://allinalan.github.io/rsd-events/', false], ['Picking', 'https://allinalan.github.io/rsd-events/picking.html', false]]), 'the bar: Shifts (lit), My Stats, Picking, to the exact live addresses');
    ok(html.indexOf('class="sitebar"') < html.indexOf('<header class="top">'), 'the bar sits above the masthead, outside .top (Plan bar, name picker and offline bar stay inside it)');
    ok(!/class="sitebar"[^>]*\bposition:/.test(html) && !/\.sitebar\{[^}]*position:(sticky|fixed)/.test(html), 'the bar is not sticky or fixed: it never covers the masthead');
    const sw = fs.readFileSync(path.join(REPO, 'sw.js'), 'utf8');
    ok(!/rsd-events/.test(sw), "the offline worker never touches the Stat Audit / Picking pages (its scope is this board only)");
  });
} finally { server.close(); fs.rmSync(home, { recursive: true, force: true }); }
console.log(`${pass} passed, ${failN} failed`); process.exit(failN ? 1 : 0);
