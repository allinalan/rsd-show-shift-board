#!/usr/bin/env node
/*
  Phone check: does the board still work on a phone? It opens index.html in a real browser at two iPhone sizes
  (375 x 667, the SE; 390 x 844), at 1000px and on a 1366 x 768 laptop, goes through every view (Cards, Grid, each season, Kiosk Schedule,
  Never), and fails loudly when something a rep would hit on a phone breaks:

    - the page scrolls sideways (something pushed the layout wider than the screen)
    - something runs off the edge of the screen with no way to scroll to it (cut off)
    - a button, tab, link or field is too small to tap on a phone (under 32px tall or 24px wide)
    - text smaller than 11px on a phone
    - the Kiosk Schedule shows the wrong layout (a phone gets one mall at a time, a wide screen the table)
    - the Filters panel doesn't fit the screen, or opening a show card pushes the page sideways
    - Grid draws the wrong layout (a phone gets a table per show with nothing off to the side, a wide screen one per weekend),
      an open shift isn't a filled box, or a rep (not signed in) is shown a coordinator's tool
    - any JavaScript error on the page

  It never touches the real board. config.js is replaced by a blank one, so the page runs its read-only preview from
  seed/*.json (the same thing it shows when config.js is blank); every request off this machine is blocked except the
  Google Fonts files (so text is measured in the real fonts), and a request anywhere else is itself a failure. The
  service worker is off.

      node tests/phone-check.mjs              headless Chromium
      node tests/phone-check.mjs --shots      also saves a screenshot of every view and size to out/phone-check/
      node tests/phone-check.mjs --only=1366  one size (375, 390, 1000 or 1366), so the four can run side by side
      node tests/phone-check.mjs --headed     in a window you can watch

  Exit 0: every check passed · 1: a check failed · 2: it couldn't run (no Playwright, no browser, the page didn't load).

  Playwright isn't a dependency of this repo. It's looked for in this order: $PLAYWRIGHT (the package folder) ·
  a normal import of "playwright" · ~/.local/share/playwright/node_modules/playwright (the mini).
  Not part of tests/run-all.mjs (that suite needs no browser, and install.sh --check reads it).
*/
import http from 'http';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { createRequire } from 'module';
import { fileURLToPath } from 'url';

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const args = new Set(process.argv.slice(2));
const SHOTS = args.has('--shots'), HEADED = args.has('--headed');
const SHOT_DIR = path.join(REPO, 'out', 'phone-check');
const FONT_HOSTS = new Set(['fonts.googleapis.com', 'fonts.gstatic.com']);
const KNOWN_OFF = new Set(['cdn.jsdelivr.net']);          // the Supabase library: not needed by the blank-config preview
const SIZES = [
  { name: 'iPhone SE', w: 375, h: 667, phone: true },
  { name: 'iPhone 390', w: 390, h: 844, phone: true },
  { name: 'desktop 1000', w: 1000, h: 800, phone: false },
  { name: 'laptop 1366', w: 1366, h: 768, phone: false },
];
const ONLY = [...args].filter(a => a.startsWith('--only=')).flatMap(a => a.slice(7).split(',')).map(Number);
if (ONLY.some(w => !SIZES.some(s => s.w === w))) { console.log(`CAN'T RUN: --only takes ${SIZES.map(s => s.w).join(', ')}`); process.exit(2); }
const MIN_TAP_H = 32, MIN_TAP_W = 24, MIN_TEXT_PX = 11;

const cantRun = msg => { console.log(`CAN'T RUN: ${msg}`); process.exit(2); };

function findPlaywright() {
  const req = createRequire(import.meta.url);
  const tries = [process.env.PLAYWRIGHT, 'playwright', path.join(os.homedir(), '.local/share/playwright/node_modules/playwright')].filter(Boolean);
  for (const t of tries) { try { return req(t); } catch {} }
  cantRun(`Playwright not found (tried ${tries.join(', ')}). Set PLAYWRIGHT to the package folder.`);
}

const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.mjs': 'text/javascript', '.json': 'application/json', '.css': 'text/css',
  '.png': 'image/png', '.svg': 'image/svg+xml', '.ico': 'image/x-icon', '.webmanifest': 'application/manifest+json', '.woff2': 'font/woff2' };
function serve() {
  return new Promise(resolve => {
    const srv = http.createServer((q, r) => {
      let p = decodeURIComponent(new URL(q.url, 'http://x').pathname); if (p.endsWith('/')) p += 'index.html';
      if (p === '/config.js') { r.writeHead(200, { 'Content-Type': 'text/javascript' }); return r.end('window.BOARD_CONFIG={supabaseUrl:"",supabaseAnonKey:""};'); }
      if (p.startsWith('/seed/private')) { r.writeHead(404); return r.end(); }          // never serve the promoter contacts
      const f = path.join(REPO, p);
      if (!f.startsWith(REPO + path.sep) || !fs.existsSync(f) || fs.statSync(f).isDirectory()) { r.writeHead(404); return r.end(); }
      r.writeHead(200, { 'Content-Type': TYPES[path.extname(f)] || 'application/octet-stream' }); fs.createReadStream(f).pipe(r);
    });
    srv.listen(0, '127.0.0.1', () => resolve(srv));
  });
}

// ---- what is measured inside the page ----
// Everything visible that ends past either edge of the screen, unless something around it scrolls sideways (a row of
// tabs or name chips that you swipe), or it's a sheet/popover parked off screen on purpose (fixed, or hidden).
function measure({ phone, MIN_TAP_H, MIN_TAP_W, MIN_TEXT_PX }) {
  const W = innerWidth;
  const shown = e => { if (!e.getClientRects().length) return false; for (let a = e; a && a !== document.body; a = a.parentElement) { const s = getComputedStyle(a); if (s.visibility === 'hidden' || s.display === 'none' || +s.opacity === 0 || a.hidden || a.getAttribute('aria-hidden') === 'true') return false; } return true; };
  const scrollsX = e => { for (let a = e.parentElement; a && a !== document.documentElement; a = a.parentElement) { const s = getComputedStyle(a); if (/(auto|scroll)/.test(s.overflowX)) return true; if (s.position === 'fixed') return 'fixed'; } return false; };
  const name = e => (e.getAttribute('aria-label') || e.getAttribute('title') || e.textContent || '').replace(/\s+/g, ' ').trim().slice(0, 40) || ('<' + e.tagName.toLowerCase() + (e.id ? '#' + e.id : '') + (e.className && typeof e.className === 'string' ? '.' + e.className.trim().split(/\s+/)[0] : '') + '>');
  const out = { pageW: document.scrollingElement.scrollWidth, W, cut: [], tiny: [], small: [] };
  for (const e of document.body.querySelectorAll('*')) {
    if (['SCRIPT', 'STYLE', 'TEMPLATE', 'svg', 'path', 'BR'].includes(e.tagName) || !shown(e)) continue;
    const r = e.getBoundingClientRect(); if (r.width < 1 || r.height < 1) continue;
    if ((r.right > W + 1 || r.left < -1) && getComputedStyle(e).position !== 'fixed') {
      const sx = scrollsX(e); if (!sx) out.cut.push(`${name(e)} (${Math.round(r.left)}..${Math.round(r.right)}px)`);
    }
    if (!phone) continue;
    if (e.matches('button:not([disabled]),[role=tab],[role=button],a[href],input:not([type=hidden]),select,textarea') && r.top < innerHeight * 4) {
      // a field inside a <label> is tapped anywhere on the label (the search box: a 24px input in a 40px pill)
      const lab = e.matches('input,select,textarea') && e.closest('label'), t = lab ? lab.getBoundingClientRect() : r;
      if (t.height < MIN_TAP_H || t.width < MIN_TAP_W) out.small.push(`${name(e)} ${Math.round(t.width)}x${Math.round(t.height)}`);
    }
    const own = [...e.childNodes].some(n => n.nodeType === 3 && n.textContent.trim());
    if (own) { const fs = parseFloat(getComputedStyle(e).fontSize); if (fs < MIN_TEXT_PX) out.tiny.push(`"${e.textContent.trim().slice(0, 30)}" ${fs}px`); }
  }
  const vis = sel => { const e = document.querySelector(sel); return !!(e && shown(e)); };
  out.kiosk = { grid: vis('.kiosk .kgrid'), byMall: vis('.kmv-top') };
  for (const k of ['cut', 'tiny', 'small']) out[k] = [...new Set(out[k])];
  return out;
}

const fails = []; let passes = 0;
const check = (ok, label, detail = []) => {
  if (ok) { passes++; console.log(`ok    ${label}`); return; }
  fails.push(label); console.log(`FAIL  ${label}`); for (const d of detail.slice(0, 8)) console.log(`        ${d}`);
  if (detail.length > 8) console.log(`        … and ${detail.length - 8} more`);
};

const { chromium } = findPlaywright();
const srv = await serve();
const BASE = `http://127.0.0.1:${srv.address().port}/`;
let browser;
try { browser = await chromium.launch({ headless: !HEADED }); } catch (e) { srv.close(); cantRun(`no browser: ${e.message.split('\n')[0]}`); }
if (SHOTS) fs.mkdirSync(SHOT_DIR, { recursive: true });

try {
  for (const size of SIZES.filter(s => !ONLY.length || ONLY.includes(s.w))) {
    const ctx = await browser.newContext({ viewport: { width: size.w, height: size.h }, serviceWorkers: 'block',
      isMobile: size.phone, hasTouch: size.phone, deviceScaleFactor: SHOTS ? 2 : 1 });
    const page = await ctx.newPage();
    const errors = [], strays = [];
    page.on('pageerror', e => errors.push(e.message.split('\n')[0]));
    await page.route('**/*', rt => {
      const u = new URL(rt.request().url());
      if (rt.request().url().startsWith(BASE)) return rt.continue();
      if (FONT_HOSTS.has(u.host) && rt.request().method() === 'GET') return rt.continue();
      if (!KNOWN_OFF.has(u.host)) strays.push(`${rt.request().method()} ${u.host}${u.pathname}`);
      return rt.abort();
    });
    try { await page.goto(BASE, { waitUntil: 'load', timeout: 20000 }); await page.waitForSelector('[role=tab][data-year]', { timeout: 15000 }); }
    catch (e) { cantRun(`the page didn't load at ${size.w}px: ${e.message.split('\n')[0]}`); }
    await page.waitForTimeout(800);
    const preview = await page.evaluate(() => /read-only preview/i.test(document.body.innerText));
    check(preview, `${size.name}: the page is running the read-only preview (not a live board)`);
    if (!preview) cantRun('the page is not in preview mode, so this check could be looking at live data; stopped.');

    const years = await page.$$eval('[role=tab][data-year]', es => es.map(e => e.dataset.year).filter(y => /^\d{4}$/.test(y)));
    const views = [
      { label: 'Cards', go: async () => { await page.click(`[role=tab][data-year="${years[0]}"]`); await page.click('[role=tab][data-view=cards]'); } },
      { label: 'Grid', go: async () => { await page.click(`[role=tab][data-year="${years[0]}"]`); await page.click('[role=tab][data-view=grid]'); } },
      ...years.slice(1).map(y => ({ label: `season ${y}`, go: async () => { await page.click('[role=tab][data-view=cards]').catch(() => {}); await page.click(`[role=tab][data-year="${y}"]`); } })),
      { label: 'Kiosk Schedule', kiosk: true, go: () => page.click('[role=tab][data-year=kiosk]') },
      { label: 'Never', go: () => page.click('[role=tab][data-year=never]') },
    ];
    for (const v of views) {
      await v.go(); await page.waitForTimeout(350);
      const m = await page.evaluate(measure, { phone: size.phone, MIN_TAP_H, MIN_TAP_W, MIN_TEXT_PX });
      const at = `${size.name} · ${v.label}`;
      check(m.pageW <= m.W + 1, `${at}: no sideways scroll`, [`page is ${m.pageW}px wide on a ${m.W}px screen`]);
      check(!m.cut.length, `${at}: nothing cut off at the edge`, m.cut);
      if (size.phone) {
        check(!m.small.length, `${at}: everything tappable is at least ${MIN_TAP_W}x${MIN_TAP_H}px`, m.small);
        check(!m.tiny.length, `${at}: no text under ${MIN_TEXT_PX}px`, m.tiny);
      }
      if (v.kiosk) check(size.phone ? (m.kiosk.byMall && !m.kiosk.grid) : (m.kiosk.grid && !m.kiosk.byMall),
        `${at}: ${size.phone ? 'one mall at a time, not the table' : 'the table, not one mall at a time'}`, [JSON.stringify(m.kiosk)]);
      if (SHOTS) await page.screenshot({ path: path.join(SHOT_DIR, `${size.w}-${v.label.replace(/\W+/g, '-').toLowerCase()}.png`) });
    }

    // Filters panel and an opened show card, on the first season's cards
    await page.click(`[role=tab][data-year="${years[0]}"]`); await page.click('[role=tab][data-view=cards]'); await page.waitForTimeout(250);
    // Search & filters opens its panel at every size, and it fits
    {
      await page.click('#ctlToggle'); await page.waitForTimeout(300);
      const fit = await page.evaluate(() => { const p = document.getElementById('ctlMore'), r = p.getBoundingClientRect();
        return { open: r.height > 0 && !!document.getElementById('q').offsetParent, left: Math.round(r.left), right: Math.round(r.right), pageW: document.scrollingElement.scrollWidth }; });
      const m = await page.evaluate(measure, { phone: size.phone, MIN_TAP_H, MIN_TAP_W, MIN_TEXT_PX });
      check(fit.open && fit.left >= -1 && fit.right <= size.w + 1 && fit.pageW <= size.w + 1 && !m.small.length, `${size.name}: the filters panel opens and fits the screen`, [JSON.stringify(fit), ...m.small]);
      if (SHOTS) await page.screenshot({ path: path.join(SHOT_DIR, `${size.w}-filters.png`) });
      await page.click('#ctlToggle'); await page.waitForTimeout(200);
    }

    // Grid, the view a rep opens on (Alan, 2026-12-17): which layout, Open a filled box in sight, the top bar's switches
    {
      await page.click('[role=tab][data-view=grid]'); await page.click(`[role=tab][data-year="${years[1] || years[0]}"]`); await page.waitForTimeout(300);
      const g = await page.evaluate(() => {
        const o = [...document.querySelectorAll('#board .namecell.is-open')], cs = o[0] && getComputedStyle(o[0]);
        return { own: document.querySelectorAll('#board .ownshow').length, wide: document.querySelectorAll('#board .gridwrap-w table.sg').length, open: o.length,
          off: o.filter(x => { const r = x.getBoundingClientRect(); return r.left < 0 || r.right > innerWidth; }).length,
          box: !!cs && cs.backgroundColor !== 'rgba(0, 0, 0, 0)' && parseFloat(cs.borderTopWidth) > 0 && +cs.opacity === 1 && o.every(x => x.textContent.trim() === 'Open'),
          clipped: o.filter(x => x.scrollWidth > x.clientWidth + 1).length, stuck: document.querySelector('.top').offsetHeight + parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--stick')) };
      });
      check(size.phone ? g.own > 0 && !g.wide : g.wide > 0 && !g.own, `${size.name} · Grid: ${size.phone ? 'a table per show' : 'a table per weekend'}, not both`, [JSON.stringify(g)]);
      check(g.open > 0 && g.box && !g.clipped, `${size.name} · Grid: every open shift is a filled box that says Open`, [JSON.stringify(g)]);
      if (size.phone) check(!g.off, `${size.name} · Grid: no open shift is off the side of the screen`, [JSON.stringify(g)]);
      // the booth cost under every show's name (Alan, 2026-12-18), seen without a tap, first on its line at the name's left edge
      // with air between the two (2026-12-19)
      const cost = await page.evaluate(() => {
        const heads = [...document.querySelectorAll('#board .sg-show')].filter(h => !h.closest('.k-closed')), name = h => h.querySelector('.gn').textContent;
        const tag = h => h.querySelector('.sg-cost'), box = x => x.getBoundingClientRect();
        const price = "(\\$[\\d,]+(/mo|/yr)?|Free)", per = "( \\$[\\d,]+/shift( if full)?)?", shared = "( \\$[\\d,]+ shared Fri/Sun)?";
        const words = new RegExp(`^(${price}${per} (Confirmed cost|Last year's cost|Unconfirmed cost)${shared}|Cost ${price}${per}${shared}|Cost not (announced yet|listed))$`);
        const line = h => { const t = tag(h), b = t && t.querySelector('b'); return t && !/^Cost/.test(t.textContent) && b; };
        return { shows: heads.length, labelled: heads.filter(h => tag(h) && tag(h).querySelector('[class^=cs-]')).length, perShift: heads.filter(h => tag(h) && /\/shift/.test(tag(h).textContent)).length,
          none: heads.filter(h => !tag(h) || !tag(h).getClientRects().length).map(name), odd: heads.filter(h => tag(h) && !words.test(tag(h).textContent)).map(h => tag(h).textContent),
          out: heads.filter(h => tag(h) && [...tag(h).children].some(x => box(x).right > Math.min(innerWidth, box(h).right) + 1)).map(name),
          moved: heads.filter(h => tag(h) && Math.abs(box(line(h) || tag(h)).left - box(h.querySelector('.gn')).left) > 2).map(name),
          tight: heads.filter(h => tag(h) && box(tag(h)).top - box(h.querySelector('.gn')).bottom < 3).map(name) };
      });
      check(cost.shows > 0 && cost.perShift > 0 && cost.labelled > 0 && !cost.none.length && !cost.odd.length && !cost.out.length && !cost.moved.length && !cost.tight.length, `${size.name} · Grid: every show says its cost, the cost per shift and how sure it is right under its name, the price at the name's left edge, not touching it, nothing cut off`, [JSON.stringify(cost)]);
      check(g.stuck <= size.h * .2, `${size.name} · Grid: the pinned bar leaves the board at least 80% of the screen`, [`${g.stuck}px of ${size.h}`]);
      const sw = await page.evaluate(async () => {
        const wait = () => new Promise(r => setTimeout(r, 60)), $ = i => document.getElementById(i), names = () => [...document.querySelectorAll('#board .sg-show')];
        const lv = () => [...new Set(names().map(n => n.querySelector('.lw:last-of-type').textContent))].sort().join();
        const all = names().length, r = { all, off: $('lvlOn').getAttribute('aria-pressed'), allLv: lv() };
        $('openOnly').click(); await wait(); r.openOnly = names().length; r.everyOpen = [...document.querySelectorAll('#board .sg-show')].length > 0 && !!document.querySelector('[data-open-off]');
        document.querySelector('[data-open-off]')?.click(); await wait(); r.back = names().length;
        $('lvlOn').click(); await wait(); r.which = !$('lvl').hidden; r.noLevelYet = names().length;
        $('lvl').value = 'Varsity'; $('lvl').dispatchEvent(new Event('change')); await wait(); r.varsity = lv();
        document.querySelector('#quick [data-qtier=Key]').click(); await wait(); r.varKey = [...new Set(names().map(n => n.querySelector('.lw').textContent))].join();
        $('lvlOn').click(); await wait(); r.key = [...new Set(names().map(n => n.querySelector('.lw').textContent))].sort().join();
        document.querySelector('#quick [data-qtier=Key]').click(); await wait(); r.end = names().length; return r;
      });
      check(sw.off === 'false' && sw.openOnly < sw.all && sw.everyOpen && sw.back === sw.all, `${size.name}: Open only hides the full shows, says so, and comes back`, [JSON.stringify(sw)]);
      check(sw.which && sw.noLevelYet === sw.all && !/Elite/.test(sw.varsity) && /Varsity/.test(sw.varsity) && /JV/.test(sw.varsity) && /Elite/.test(sw.allLv) && sw.end === sw.all,
        `${size.name}: My level starts off and hides nothing; on as Varsity it hides Elite; off again shows everything`, [JSON.stringify(sw)]);
      check(sw.varKey === 'Key' && sw.key === 'Elite,Key', `${size.name}: Key shows Key and Elite; Varsity + Key shows Key alone`, [JSON.stringify(sw)]);
      // what a rep sees: the preview shows coordinator tools, so take its mark off and look
      const rep = await page.evaluate(() => { document.body.classList.remove('coord'); const vis = q => { const e = document.querySelector(q); return !!(e && e.getClientRects().length); };
        const r = { plan: vis('.switch'), never: vis('[data-year=never]'), bk: vis('#bk'), names: vis('#board .rollup'), booked: /\bbooked\b/i.test([...document.querySelectorAll('#board .sg-sub')].map(x => x.textContent.replace(/Not booked yet/g, '')).join(' ')) }; document.body.classList.add('coord'); return r; });
      check(!Object.values(rep).some(Boolean), `${size.name}: a rep sees no Coordinator mode, Never, booking status, names row or "booked"`, [JSON.stringify(rep)]);
      // an opened show in Grid
      await page.locator('#board .glink').first().click(); await page.waitForTimeout(300);
      const m = await page.evaluate(measure, { phone: size.phone, MIN_TAP_H, MIN_TAP_W, MIN_TEXT_PX });
      check(m.pageW <= m.W + 1 && !m.cut.length && !m.small.length, `${size.name} · Grid: an opened show fits the screen`, [`page ${m.pageW}px`, ...m.cut, ...m.small]);
      await page.locator('#board .glink').first().click();
      await page.click(`[role=tab][data-year="${years[0]}"]`); await page.click('[role=tab][data-view=cards]'); await page.waitForTimeout(250);
    }
    // picking through a weekend (Alan, 2026-12-17): on the second season, pick its first weekend that leaves later ones out;
    // the drop-down is outlined and the line at the end of the board says so, everything still fits, and the line's button
    // turns it off.
    if (years[1]) {
      await page.click(`[role=tab][data-year="${years[1]}"]`); await page.waitForTimeout(250);
      const picked = await page.evaluate(y => {
        const s = document.getElementById('thru'), vs = [...s.options].map(o => o.value).filter(v => v.startsWith(y));
        if (vs.length < 2) return '';
        s.value = vs[0]; s.dispatchEvent(new Event('change')); return vs[0];
      }, years[1]);
      if (!picked) check(false, `${size.name}: season ${years[1]} has two weekends to pick through`);
      else {
        await page.waitForTimeout(300);
        const st = await page.evaluate(() => {
          const sel = document.getElementById('thru'), end = document.querySelector('#board .thru-end');
          return { on: sel.classList.contains('on') && sel.getClientRects().length > 0, end: end && end.textContent.trim(),
            later: [...document.querySelectorAll('#board .band[data-w]')].map(b => b.dataset.w) };
        });
        check(!!st.end && /are hidden|is hidden/.test(st.end) && st.later.every(w => w <= picked) && st.on,
          `${size.name}: picking through ${picked} hides the later weekends and says so (the drop-down, the line at the end)`, [JSON.stringify(st)]);
        const m = await page.evaluate(measure, { phone: size.phone, MIN_TAP_H, MIN_TAP_W, MIN_TEXT_PX });
        check(m.pageW <= m.W + 1 && !m.cut.length, `${size.name} · through a weekend: no sideways scroll, nothing cut off`, [`page ${m.pageW}px`, ...m.cut]);
        if (size.phone) check(!m.small.length && !m.tiny.length, `${size.name} · through a weekend: big enough to tap and read`, [...m.small, ...m.tiny]);
        if (SHOTS) { await page.evaluate(() => scrollTo(0, 0)); await page.screenshot({ path: path.join(SHOT_DIR, `${size.w}-through.png`) });
          await page.locator('#board .thru-end').scrollIntoViewIfNeeded(); await page.screenshot({ path: path.join(SHOT_DIR, `${size.w}-through-end.png`) }); }
        await page.click('#board [data-thru-off]'); await page.waitForTimeout(250);
        const off = await page.evaluate(() => ({ on: document.getElementById('thru').classList.contains('on'), sel: document.getElementById('thru').value, end: !!document.querySelector('#board .thru-end') }));
        check(!off.on && off.sel === '' && !off.end, `${size.name}: "Show every weekend" turns it off`, [JSON.stringify(off)]);
      }
      await page.click(`[role=tab][data-year="${years[0]}"]`); await page.waitForTimeout(250);
    }

    // open the first show card (tap its title row) and make sure nothing inside it pushes the page sideways
    const card = page.locator('.ev[data-id]').first();
    if (await card.count()) {
      await card.click({ position: { x: 20, y: 14 } }); await page.waitForTimeout(400);
      const r = await page.evaluate(() => ({ open: !!document.querySelector('.ev[data-id].open'), pageW: document.scrollingElement.scrollWidth }));
      const m = await page.evaluate(measure, { phone: size.phone, MIN_TAP_H, MIN_TAP_W, MIN_TEXT_PX });
      check(r.open && r.pageW <= size.w + 1 && !m.cut.length, `${size.name}: an opened show card fits the screen`, [JSON.stringify(r), ...m.cut]);
      if (size.phone) check(!m.small.length, `${size.name}: an opened show card's buttons are big enough to tap`, m.small);
      if (SHOTS) await page.screenshot({ path: path.join(SHOT_DIR, `${size.w}-card-open.png`) });
      // nothing is jammed together (Alan, 2026-12-19): a card's line starts with its price, at the name's left edge; nothing in it
      // is squeezed into a narrow column; and an opened show's shift boxes never touch
      const calm = await page.evaluate(async () => {
        const wait = () => new Promise(r => setTimeout(r, 400)), two = [...document.querySelectorAll('#board .ev[data-id]:not(.open)')].find(c => /\d booths/i.test(c.textContent));
        if (two) { two.querySelector('.ev-h').click(); await wait(); }   // a show with two booths has rows to compare
        const box = x => x.getBoundingClientRect(), cards = [...document.querySelectorAll('#board .ev[data-id]')], nm = c => c.querySelector('.ev-name').textContent;
        const slots = [...document.querySelectorAll('.ev.open table.shift td.slot > *')].map(box), near = [];
        for (const a of slots) for (const b of slots) if (a !== b) {
          const x = b.left - a.right, y = b.top - a.bottom;
          if ((x >= -1 && x < 4 && Math.abs(a.top - b.top) < 2) || (y >= -1 && y < 4 && Math.abs(a.left - b.left) < 2)) near.push([Math.round(x), Math.round(y)].join()); }
        const out = { cards: cards.length, priced: cards.filter(c => c.querySelector('.sg-cost b')).length, slots: slots.length, near: near.length,
          edge: cards.filter(c => c.querySelector('.sg-cost') && Math.abs(box(c.querySelector('.sg-cost > *') || c.querySelector('.sg-cost')).left - box(c.querySelector('.ev-name')).left) > 2).map(nm),
          squeezed: [...document.querySelectorAll('#board .resline > * > *, #board .openchips > *')].filter(x => box(x).height > 26).map(x => x.textContent.trim()) };
        if (two) { document.querySelector(`#board .ev[data-id="${CSS.escape(two.dataset.id)}"] .ev-h`).click(); await wait(); }
        return out;
      });
      check(calm.priced > 0 && calm.slots > 1 && !calm.near && !calm.edge.length && !calm.squeezed.length, `${size.name} · Cards: the price starts each card's line, nothing is squeezed, and an opened show's shift boxes don't touch`, [JSON.stringify(calm)]);
    } else check(false, `${size.name}: there is a show card to open`);

    // the name picker stays under its slot while you type, even when the board redraws meanwhile (2026-12-06: a redraw,
    // from a save or anyone's change over realtime, swapped the slot's button for a new one; the old one measured 0,0,
    // and the next letter typed threw the box into the top-left corner)
    // the page's code is private to it, so this drives it as a person would: Plan mode by its switch, a redraw by the
    // search box's input event (the board redraws on it, and the name box keeps the focus)
    await page.evaluate(() => { const s = document.getElementById('planMode'); if (!s.checked) s.click(); });
    await page.waitForTimeout(150);
    const pk = await page.evaluate(async () => {
      const wait = ms => new Promise(r => setTimeout(r, ms));
      const redraw = () => document.getElementById('q').dispatchEvent(new Event('input'));
      const btn = [...document.querySelectorAll('#board .slotpick[data-b]')].find(b => b.offsetParent !== null);
      if (!btn) return { none: true };
      btn.scrollIntoView({ block: 'center' }); btn.click(); await wait(100);
      const pop = document.getElementById('pickpop'), q = document.getElementById('pickq');
      await Promise.all(pop.getAnimations().map(a => a.finished.catch(() => {})));   // measured once it has finished opening, however busy the machine
      const at = () => { const r = pop.getBoundingClientRect(); return [Math.round(r.left), Math.round(r.top)]; };
      const typed = () => q.dispatchEvent(new Event('input'));   // what a letter typed does: the list is drawn and placed again
      q.value = 'a'; typed(); const before = at();
      redraw(); await wait(50);                        // the board redraws while the picker is open
      typed(); const afterType = at();                 // the same letters, so a shorter list can't move it (it flips above/below)
      dispatchEvent(new Event('scroll')); const afterScroll = at();
      const open = !pop.hidden, marked = !!document.querySelector('#board .slotpick.picking');
      dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' })); q.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
      document.getElementById('planMode').click();
      return { before, afterType, afterScroll, open, marked };
    });
    if (pk.none) check(false, `${size.name}: there is a slot to open the name picker on`);
    else {
      const near = (a, b) => Math.abs(a[0] - b[0]) <= 2 && Math.abs(a[1] - b[1]) <= 2;
      check(pk.open && near(pk.before, pk.afterType) && near(pk.before, pk.afterScroll) && pk.marked,
        `${size.name}: the name picker stays under its slot while typing through a board redraw`, [JSON.stringify(pk)]);
    }

    // one name on every open day of a row (Alan, 2026-12-18): tapping an open shift lights the row's open days in the name box
    // and on the board; "Just Fri" leaves one, "All 3 days" lights them again, the last one can't be turned off, and a redraw
    // keeps them lit
    await page.click(`[role=tab][data-year="${years[1] || years[0]}"]`); await page.click('[role=tab][data-view=grid]');
    await page.evaluate(() => { const s = document.getElementById('planMode'); if (!s.checked) s.click(); });
    await page.waitForTimeout(150);
    const fd = await page.evaluate(async () => {
      const wait = ms => new Promise(r => setTimeout(r, ms)), rows = new Map();
      for (const b of document.querySelectorAll('#board .slotbox.open-slot:not(.se) .slotpick[data-b]')) {
        if (b.offsetParent === null) continue;
        const k = [b.closest('[data-id]').dataset.id, b.dataset.b, b.dataset.s].join('|'); rows.set(k, [...(rows.get(k) || []), b]); }
      const row = [...rows.values()].find(r => r.length >= 3); if (!row) return { none: true };
      const pop = document.getElementById('pickpop'), n = row.length;
      const lit = () => document.querySelectorAll('#board .slotbox.krun').length, on = () => pop.querySelectorAll('.pdchips [aria-pressed="true"]').length;
      const all = () => pop.querySelector('[data-fd="one"],[data-fd="all"]');
      row[1].scrollIntoView({ block: 'center' }); row[1].click(); await wait(100);
      await Promise.all(pop.getAnimations().map(a => a.finished.catch(() => {})));
      const chips = [...pop.querySelectorAll('.pdchips button')], box = pop.getBoundingClientRect();
      const out = { n, chips: chips.length, open: [on(), lit()], just: all().textContent, h: Math.min(...chips.map(c => Math.round(c.getBoundingClientRect().height))),
        cut: chips.some(c => c.scrollWidth > c.clientWidth + 1 || c.getBoundingClientRect().right > box.right) || box.right > innerWidth + 1 || box.left < -1,
        list: Math.round(document.getElementById('picklist').getBoundingClientRect().height), none: false };
      all().click(); out.one = [on(), lit()]; out.only = pop.querySelector('.pdchips [aria-pressed="true"]').dataset.fd === row[1].dataset.d; out.back = all().textContent;
      pop.querySelector('.pdchips [aria-pressed="true"]').click(); out.last = on();
      all().click(); pop.querySelector('.pdchips button').click(); out.minus = [on(), lit()];
      document.getElementById('q').dispatchEvent(new Event('input')); await wait(50); out.redraw = [on(), lit()];
      document.getElementById('pickq').dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })); out.closed = lit();
      document.getElementById('planMode').click();
      return out;
    });
    if (fd.none) check(false, `${size.name}: there is a shift row with three open days to fill`);
    else {
      const is = (a, v) => a[0] === v && a[1] === v;
      check(fd.chips === fd.n && is(fd.open, fd.n) && /^Just /.test(fd.just) && is(fd.one, 1) && fd.only && fd.back === `All ${fd.n} days` && fd.last === 1
        && is(fd.minus, fd.n - 1) && is(fd.redraw, fd.n - 1) && fd.closed === 0, `${size.name}: an open shift lights every open day of its row, and each can be left out`, [JSON.stringify(fd)]);
      check(!fd.cut && fd.h >= (size.phone ? 44 : 32) && fd.list >= 100, `${size.name}: the day buttons fit the name box, are big enough to tap, and leave room for the names`, [JSON.stringify(fd)]);
    }

    // Coordinator mode (Alan, 2026-12-17): the facts line under every show, Needs action and Deadlines in the top bar, the rep
    // and status pickers moved up beside them, My level out of the way; Grid and Cards both fit; and all of it goes away again
    await page.click(`[role=tab][data-year="${years[0]}"]`);
    await page.evaluate(() => { const s = document.getElementById('planMode'); if (!s.checked) s.click(); });
    for (const view of ['grid', 'cards']) {
      await page.click(`[role=tab][data-view=${view}]`); await page.waitForTimeout(350);
      const m = await page.evaluate(measure, { phone: size.phone, MIN_TAP_H, MIN_TAP_W, MIN_TEXT_PX });
      const at = `${size.name} · Coordinator mode ${view === 'grid' ? 'Grid' : 'Cards'}`;
      check(m.pageW <= m.W + 1 && !m.cut.length, `${at}: no sideways scroll, nothing cut off`, [`page ${m.pageW}px on ${m.W}px`, ...m.cut]);
      if (size.phone) {
        check(!m.small.length, `${at}: everything tappable is at least ${MIN_TAP_W}x${MIN_TAP_H}px`, m.small);
        check(!m.tiny.length, `${at}: no text under ${MIN_TEXT_PX}px`, m.tiny);
      }
      if (size.w > 1180) { // its header is two pinned rows on a laptop: the years and the switch, then the filters
        const rows = await page.evaluate(() => new Set(['segrow', 'modes', 'quick'].map(c => Math.round(document.querySelector('.' + c).getBoundingClientRect().top))).size);
        check(rows === 2, `${at}: the pinned header is two rows`, [`${rows} rows`]);
      }
      if (SHOTS) await page.screenshot({ path: path.join(SHOT_DIR, `${size.w}-coordinator-${view}.png`) });
    }
    // how sure a price is: the picker in an opened show (Alan, 2026-12-18), there for a coordinator and gone for a rep
    await page.click('[role=tab][data-view=grid]'); await page.waitForTimeout(250);
    {
      const pick = await page.evaluate(async () => {
        const wait = () => new Promise(r => setTimeout(r, 120)), P = document.getElementById('planMode'), row = [...document.querySelectorAll('#board .sg-show')].find(h => h.querySelector('[class^=cs-]'));
        const id = row.closest('[data-id]').dataset.id, see = () => document.querySelector(`#board [data-id="${CSS.escape(id)}"] select[data-cost-mark]`);
        row.querySelector('.glink').click(); await wait();
        const s = see(), r = { there: !!s, opts: s ? [...s.options].map(o => o.textContent).join() : '', h: s ? Math.round(s.getBoundingClientRect().height) : 0 };
        P.click(); await wait(); r.rep = !!see(); P.click(); await wait();
        document.querySelector(`#board [data-id="${CSS.escape(id)}"] .glink`).click(); await wait(); return r;
      });
      check(pick.there && pick.opts === "Confirmed,Last year's price,Unconfirmed" && pick.h >= MIN_TAP_H && !pick.rep, `${size.name}: a coordinator can say how sure a price is, a rep can't`, [JSON.stringify(pick)]);
    }
    const cm = await page.evaluate(async () => {
      const wait = () => new Promise(r => setTimeout(r, 80)), $ = i => document.getElementById(i), vis = e => !!(e && e.getClientRects().length);
      const shows = () => document.querySelectorAll('#board .sg-show').length;
      const r = { facts: document.querySelectorAll('#board .cfacts').length, all: shows(), act: vis($('qAct')), due: vis($('qDue')), lvl: vis($('lvlOn')),
        rep: $('rep').parentNode.id, bk: $('bk').parentNode.id };
      $('qAct').click(); await wait(); r.actOn = shows(); r.actEnd = !!document.querySelector('[data-coord-off]');
      document.querySelector('[data-coord-off]')?.click(); await wait(); r.back = shows();
      $('planMode').click(); await wait();
      r.offFacts = document.querySelectorAll('#board .cfacts').length; r.offAct = vis($('qAct')); r.offRep = $('rep').parentNode.id; r.offBk = $('bk').parentNode.id;
      return r;
    });
    check(cm.facts > 0 && cm.act && cm.due && !cm.lvl && cm.rep === 'quick' && cm.bk === 'quick',
      `${size.name}: Coordinator mode has the facts line, Needs action and Deadlines, the rep and status pickers up top, and no My level`, [JSON.stringify(cm)]);
    check(cm.actOn < cm.all && cm.actEnd && cm.back === cm.all, `${size.name}: Needs action hides the rest, says so, and comes back`, [JSON.stringify(cm)]);
    check(!cm.offFacts && !cm.offAct && cm.offRep === 'ctlMore' && cm.offBk === 'ctlMore', `${size.name}: switched off, all of it goes back where it was`, [JSON.stringify(cm)]);

    // the #signin link (Alan, 2026-12-18): on a board already open in the tab, and opened fresh, it does what "Coordinator
    // sign in" does (the preview has no sign-in, so Coordinator mode comes straight on) and the address loses #signin
    {
      const st = () => page.evaluate(() => ({ on: document.getElementById('planMode').checked && document.body.classList.contains('plan'), hash: location.hash }));
      await page.evaluate(() => { const s = document.getElementById('planMode'); if (s.checked) s.click(); });
      const before = await st();
      await page.evaluate(() => { location.hash = 'signin'; }); await page.waitForTimeout(250);
      const open = await st();
      await page.evaluate(() => document.getElementById('planMode').click());
      await page.goto('about:blank'); await page.goto(BASE + '#signin', { waitUntil: 'load' });
      await page.waitForSelector('[role=tab][data-year]', { timeout: 15000 }); await page.waitForTimeout(500);
      const fresh = await st();
      check(!before.on && open.on && !open.hash && fresh.on && !fresh.hash, `${size.name}: the #signin link turns Coordinator mode on and leaves the address`,
        [JSON.stringify({ before, open, fresh })]);
      if (SHOTS) await page.screenshot({ path: path.join(SHOT_DIR, `${size.w}-signin-link.png`) });
      await page.evaluate(() => document.getElementById('planMode').click());
    }

    check(!errors.length, `${size.name}: no JavaScript errors`, errors);
    check(!strays.length, `${size.name}: the page asked nothing of any other site`, strays);
    await ctx.close();
  }
} finally { await browser.close(); srv.close(); }

console.log(`\n${passes} passed, ${fails.length} failed${SHOTS ? ` · screenshots in ${path.relative(process.cwd(), SHOT_DIR) || SHOT_DIR}` : ''}`);
process.exit(fails.length ? 1 : 0);
