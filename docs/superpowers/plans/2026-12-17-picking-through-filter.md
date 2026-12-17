# Picking through a weekend Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A "Through: <weekend>" filter in the board's Filters panel, remembered per phone, that hides shows after the picked weekend.

**Architecture:** Pure rules in a marked `pick-through` block of index.html (run alone by tests/run-all.mjs); the page keeps the
choice in `store.thru` (an ISO Friday) and `matches()` applies it like the other filters.

**Tech Stack:** index.html (no build), node test runner `tests/run-all.mjs`, Playwright `tests/phone-check.mjs`.

**Spec:** docs/superpowers/specs/2026-12-17-picking-through-filter-design.md

## Global Constraints

- Text contrast 4.5:1; type from `--t-*` only, nothing under 11px; a touch-screen field is 16px; phone targets 44px.
- Failures through `toastErr()`; no new tables, no change to SUNNY, routines or the Kiosk/Never tabs.
- Every inline script must still parse; no new `getBoundingClientRect`.

## Review Focus

1. A weekend in the next tab's year (the August meeting picks Feb 26, 2027 from the 2026 tab): kept, labelled with its year.
2. The picked weekend has passed when the phone opens again: the filter is off and the board shows everything.
3. A show with no date: stays on the board.
4. A legacy weekend value ("10/30") on a Sheet show: compared through `wkDate()`, like the bands.
5. A stored weekend that no show sits on any more: still an option, so the select never reads "Any weekend" while the filter is on.

---

### Task 1: the pick-through rules

**Files:** Modify `index.html` (new `/* pick-through:start ... */ ... /* pick-through:end */` block before `function matches`);
Test `tests/run-all.mjs` (new section "index.html: picking through a weekend (Alan, 2026-12-17)").

**Interfaces — Produces:**
- `thruKeeps(wIso: string|'', thru: string|''): boolean` — true when no `thru`, no date, or `wIso <= thru`.
- `thruGone(thru: string, today: Date): boolean` — true once `thru`'s Monday (Friday + 3) is before `today`.
- `thruOptions(weekends: string[], tabYear: number, today: Date, current: string|''): {group: string, opts: {v: string, label: string}[]}[]` —
  upcoming, unique, sorted; group "May 2027"; label "Through May 28–30" (", 2027" added when not `tabYear`); `current`
  always present.
- `thruShort(thru: string): string` — "May 28".

- [ ] Test: keeps (no thru, earlier, same weekend, later = false, no date = true); gone (Fri..Mon not gone, Tue gone);
  options (past dropped, dedupe, month groups, year suffix, cross-month range "Jan 29–31" / "Apr 30–May 2", current kept).
- [ ] Run `node tests/run-all.mjs` — the new section fails (block missing).
- [ ] Implement the block; run again — passes.

### Task 2: the page

**Files:** Modify `index.html`; Test `tests/run-all.mjs` (same section, page wiring).

**Interfaces — Consumes:** Task 1's four functions.

- [ ] Filters: `<select class="pick" id="thru" aria-label="Show shows through a weekend">` after `#bk`, first option
  "Through any weekend"; options from every upcoming weekend on the board (`years().flatMap(eventsIn)`), rebuilt in
  `refreshFilters()`.
- [ ] `matches()`: `thruKeeps(weekend ISO via wkDate, store.thru)`. `refreshFilters()` counts skip shows outside it.
- [ ] `build()`: clears `store.thru` when `thruGone` (save); Filters number counts it; tag `#thruTag` beside the Filters
  button ("Through May 28 ✕", clears on tap, phone only); end-of-board line "N shows after May 28–30 are hidden" + "Show
  everything" (also on the empty state).
- [ ] Tests (source checks): matches uses thruKeeps; build clears a gone filter; badge counts `store.thru`; select is in
  `#ctlMore`.
- [ ] `node tests/run-all.mjs` passes; `node tests/phone-check.mjs` passes at 375/390/1000.

### Task 3: record it

- [ ] CLAUDE.md: a bullet under Shape for the filter (Alan's words, the rules, where it lives).
- [ ] Commit, push, PR.
