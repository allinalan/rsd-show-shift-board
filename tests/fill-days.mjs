/* Fill the days: one name on every open day of a shift row (Alan, 2026-12-18). The page's `fill-days` block, run by itself,
   plus how the page uses it. Part of tests/run-all.mjs; `node tests/fill-days.mjs` runs it alone. */
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { isMain } from '../scripts/lib/is-main.mjs';

export async function fillDaysTests({ ok, REPO }) {
  const html = fs.readFileSync(path.join(REPO, 'index.html'), 'utf8');
  const block = n => (html.match(new RegExp(`/\\* ${n}:start[\\s\\S]*?\\*/([\\s\\S]*?)/\\* ${n}:end \\*/`)) || [])[1];
  ok(!!block('fill-days'), 'index.html: the fill-days block is marked');
  const F = new Function(block('fill-days') + '\nreturn { fillDays, fillRow, unfillRow, clashes, fillSays };')();
  const S = new Function(block('safe-saves') + '\nreturn { saveBoothsSafe };')();
  const clone = x => JSON.parse(JSON.stringify(x)), same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
  const s = (rep = '', ft = []) => ({ rep, ft });
  const off = d => /SE\b|set-?up/i.test(d);
  const FSS = ['Friday', 'Saturday', 'Sunday'], APR = ['2027-04-23', '2027-04-24', '2027-04-25'], NOW = '2026-12-18';

  // ---- which days the box offers
  ok(same(F.fillDays(FSS, [s(), s(), s()], APR, 1, NOW, off), [0, 1, 2]), 'an open Mesa row: Friday, Saturday and Sunday, whichever one was tapped');
  ok(same(F.fillDays(FSS, [s(), s('Matt A.'), s()], APR, 0, NOW, off), [0, 2]), 'a day somebody has is not offered');
  ok(same(F.fillDays(FSS, [s('__X__'), s(), s()], APR, 1, NOW, off), [1, 2]), 'a no-shift day is not offered');
  ok(same(F.fillDays(['Thursday (set-up)', 'Friday', 'Saturday', 'Mon SE'], [s(), s(), s(), s()], [], 1, NOW, off), [1, 2]), 'set-up and sharpening days are not offered');
  ok(same(F.fillDays(FSS, [s(), s(), s()], APR, 1, '2027-04-24', off), [1, 2]), 'a show under way, Saturday tapped on Saturday: Friday is gone and stays as it is');
  ok(same(F.fillDays(FSS, [s(), s(), s()], APR, 0, '2027-05-01', off), [0, 1, 2]), 'a past day tapped (writing down who worked): the whole row');
  ok(same(F.fillDays(FSS, [s()], [null, null, null], 0, NOW, off), [0, 1, 2]), 'a row saved with missing slots and no dates: every day is open');
  ok(same(F.fillDays(FSS, [s('Craig'), s(), s()], APR, 0, NOW, off), []), 'a day with a name in it was tapped: no days offered, it is a one-day change');
  ok(same(F.fillDays(['Mon SE', 'Friday', 'Saturday'], [s(), s(), s()], [], 0, NOW, off), []), 'a sharpening day was tapped: no days offered');

  // ---- putting the name on, against a fresh copy
  const row = (...slots) => [{ label: 'A Row', days: FSS, shifts: [{ label: 'Shift 1', slots }, { label: 'Shift 2', slots: [s('Zach'), s(), s()] }] }];
  const fresh = row(s(), s(), s()), keep = clone(fresh);
  let r = F.fillRow(fresh, 0, 0, [0, 1, 2], { rep: 'Craig' });
  ok(same(r.booths[0].shifts[0].slots, [s('Craig'), s('Craig'), s('Craig')]) && same(r.on, [0, 1, 2]) && !r.skip.length, 'Craig on all three days');
  ok(same(r.booths[0].shifts[1], keep[0].shifts[1]) && same(fresh, keep), 'the other row is untouched, and so is the copy it was given');
  r = F.fillRow(row(s(), s('Matt A.'), s('__X__')), 0, 0, [0, 1, 2], { rep: 'Craig' });
  ok(same(r.booths[0].shifts[0].slots, [s('Craig'), s('Matt A.'), s('__X__')]) && same(r.on, [0]) && same(r.skip, [{ di: 1, rep: 'Matt A.' }, { di: 2, rep: '__X__' }]),
    'a day taken or closed a moment ago is skipped and named, never overwritten');
  r = F.fillRow(row(s('Craig'), s(), s()), 0, 0, [0, 1], { rep: 'Craig' });
  ok(same(r.on, [0, 1]) && same(Object.keys(r.wrote), ['1']), 'a day already theirs counts as on, and is not written again');
  r = F.fillRow(row(s(), s('Matt A.'), s('Matt A.')), 0, 0, [1, 2], { rep: 'Craig' });
  ok(!r.on.length && !Object.keys(r.wrote).length && r.skip.length === 2, 'every lit day taken meanwhile: nothing to write');
  r = F.fillRow([{ label: '', days: FSS, shifts: [{ label: 'Shift 1', slots: [{ rep: '', ft: ['Dee'], notWorked: true }] }] }], 0, 0, [0, 2], { rep: 'Craig' });
  ok(same(r.booths[0].shifts[0].slots, [s('Craig', ['Dee']), s(), s('Craig')]), 'missing slots are filled in as open, a helper already on the day stays, and no old "didn\'t work" mark carries over');
  r = F.fillRow(row(s(), s(), s()), 0, 0, [0, 1], { rep: 'Craig', ft: ['Bo'] });
  ok(same(r.booths[0].shifts[0].slots[1], s('Craig', ['Bo'])), 'a typed "Craig ft. Bo" puts the helper on each day');

  // ---- undo
  r = F.fillRow(row(s(), s('Matt A.'), s()), 0, 0, [0, 1, 2], { rep: 'Craig' });
  let u = F.unfillRow(r.booths, 0, 0, r.was, r.wrote);
  ok(same(u.booths, row(s(), s('Matt A.'), s())) && same(u.back, [0, 2]) && !u.kept.length, 'undo: the days it filled are open again, Matt stays');
  const moved = clone(r.booths); moved[0].shifts[0].slots[2] = s('Sarah');
  u = F.unfillRow(moved, 0, 0, r.was, r.wrote);
  ok(same(u.booths[0].shifts[0].slots, [s(), s('Matt A.'), s('Sarah')]) && same(u.back, [0]) && same(u.kept, [2]), 'undo: a day someone changed since is left alone');
  const marked = clone(r.booths); marked[0].shifts[0].slots[0].notWorked = true;
  ok(same(F.unfillRow(marked, 0, 0, r.was, r.wrote).kept, [0]), 'undo: a day marked "didn\'t work" since counts as changed');

  // ---- already somewhere else that day
  const list = [{ key: 'm|0|0|1', date: APR[1], rep: 'Craig', where: 'Mesa' }, { key: 'c|0|0|0', date: APR[1], rep: 'Craig', where: 'Casa Grande' },
    { key: 'c|0|0|1', date: APR[2], rep: 'Matt A.', where: 'Casa Grande' }, { key: 'x|0|0|0', date: '', rep: 'Craig', where: 'No date' }];
  ok(same(F.clashes(list, 'Craig', APR, new Set(['m|0|0|1'])), [{ date: APR[1], where: 'Casa Grande' }]), 'another show the same day is found; the shift just filled, another rep and a show with no date are not');
  ok(!F.clashes(list, 'Craig', ['', null], new Set()).length, 'a shift with no date clashes with nothing');

  // ---- what the coordinator is told
  const lbl = di => ['Fri', 'Sat', 'Sun'][di];
  ok(F.fillSays({ rep: 'Craig', on: [0, 1, 2], skip: [] }, lbl, 'Mesa, A Row, Shift 1', []) === 'Craig is on Fri, Sat, Sun at Mesa, A Row, Shift 1.', 'the message: who, which days, where');
  ok(F.fillSays({ rep: 'Craig', on: [0], skip: [{ di: 1, rep: 'Matt A.' }, { di: 2, rep: '__X__' }] }, lbl, 'Mesa', [])
    === 'Craig is on Fri at Mesa. Skipped Sat (Matt A. has it), Sun (marked no shift).', 'the message names each day it skipped and why');
  ok(F.fillSays({ rep: 'Craig', on: [], skip: [{ di: 1, rep: 'Matt A.' }] }, lbl, 'Mesa', []) === 'Nothing was saved: Sat (Matt A. has it).', 'nothing filled: it says nothing was saved');
  ok(F.fillSays({ rep: 'Craig', on: [0, 1], skip: [] }, lbl, 'Mesa', [{ day: 'Sat 4/24', where: 'Casa Grande' }]) === 'Craig is on Fri, Sat at Mesa. Heads up: also at Casa Grande on Sat 4/24.', 'the message warns about another show that day');

  // ---- saving: nothing to write writes nothing; a name saved between the read and the write is kept
  const store = { row: { id: 'e1', booths: row(s(), s(), s()) } }; let writes = 0, between = null;
  const rpc = async (n, a) => { if (between) { between(); between = null; } if (!same(store.row.booths, a.p_seen)) return { ok: false, why: 'changed' }; writes++; store.row.booths = a.p_booths; return { ok: true }; };
  const read = async () => clone(store.row), e = clone(store.row); let last;
  const make = f => { last = F.fillRow(f.booths, 0, 0, [0, 1, 2], { rep: 'Craig' }); return Object.keys(last.wrote).length ? { booths: last.booths } : null; };
  between = () => { store.row.booths[0].shifts[0].slots[1] = s('Matt A.'); };
  let x = await S.saveBoothsSafe(rpc, read, e, make);
  ok(x.ok && writes === 1 && same(store.row.booths[0].shifts[0].slots.map(q => q.rep), ['Craig', 'Matt A.', 'Craig']) && same(last.skip, [{ di: 1, rep: 'Matt A.' }]),
    'two coordinators at once: Matt lands on Saturday a moment before the write, and keeps it');
  store.row.booths[0].shifts[0].slots = [s('Matt A.'), s('Matt A.'), s('Matt A.')]; writes = 0;
  x = await S.saveBoothsSafe(rpc, read, e, make);
  ok(x.ok && x.none && writes === 0 && same(x.fresh.booths, store.row.booths), 'every day taken: nothing is written, and the page gets the show as it is now');

  // ---- how the page uses them (the saves themselves: the safe-saves section of run-all; the box: tests/phone-check.mjs)
  const fn = n => (html.match(new RegExp(`(?:async )?function ${n}\\([\\s\\S]*?\\n}`)) || [''])[0];
  ok(/if\(!await saveShow\(e,f=>\{ r=fillRow\(f\.booths,bi,si,dis,value\); return Object\.keys\(r\.wrote\)\.length\?\{booths:r\.booths\}:null; \}\)\) return false;/.test(fn('setRow')) && !/patchEvent|\.update\(/.test(fn('setRow') + fn('undoRow')),
    'the fill and its Undo go through saveShow, built on the fresh copy, never a whole show copied from the page');
  ok(/await showNow\(id\)/.test(fn('setRow')) && /didn't save\. Check/.test(fn('setRow')) && /Couldn\\'t read it back/.test(fn('setRow')), 'the fill is read back, and a day that is not there, or a read that failed, is said');
  ok((html.match(/Object\.assign\((?:e|live),(?:r\.patch\|\|r\.fresh|r\.fresh|after),\{source:'board'\}\)/g) || []).length === 3 && !/Object\.assign\(e,r\.fresh\);/.test(html),
    'a show read back from the database stays a board show on the page (a sheet-sync row would turn read-only until the next load)');
  const ap = fn('applyPick');
  ok(/if\(named&&!c\.rep\)\{/.test(ap) && /if\(now&&now\.rep&&now\.rep!==val\.rep\)\{ toastErr\(slotTaken\(now\)\); return; \}/.test(ap),
    'a pick from an open shift never lands on someone who took it while the box was open, one day or many');
  ok(/boothShape\(e\.booths\)!==c\.shape/.test(ap) && /boothShape\(e\.booths\)!==shape/.test(fn('undoRow')), 'a booth or row added or removed meanwhile stops the fill and its Undo (the row may be another one now)');
  ok(/const named=B&&!!val\.rep&&val\.rep!=='__X__'&&typeof val\.notWorked!=='boolean'/.test(ap), 'only a name is filled: "no shift", "didn\'t work" and taking someone off stay one day');
}

if (isMain(import.meta.url)) {
  let pass = 0, fail = 0;
  const ok = (c, m) => { if (c) pass++; else { fail++; console.log('FAIL', m); } };
  await fillDaysTests({ ok, REPO: path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..') });
  console.log(`${pass} passed, ${fail} failed`); process.exit(fail ? 1 : 0);
}
