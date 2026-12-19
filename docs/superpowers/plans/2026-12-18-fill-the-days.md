# Fill the Days Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** One name picked in the name box goes on every open day of that shift row.

**Architecture:** Pure rules in a marked `fill-days` block of index.html (run alone by tests/run-all.mjs). The name box draws the
day buttons in the existing `#pickdays` box and lights the cells with the kiosk run's `krun` class. Saves go through
`saveBoothsSafe` (set_booths), whose `make` may now answer null for "nothing to write".

**Tech Stack:** index.html (no build), `tests/run-all.mjs`, `tests/phone-check.mjs` (Playwright).

**Spec:** docs/superpowers/specs/2026-12-18-fill-the-days-design.md

## Global Constraints

- Text contrast 4.5:1; type from `--t-*` only, nothing under 11px; phone targets 44px for the new day buttons.
- Failures through `toastErr()`; no new table, function or grant; nothing changes on the Kiosk tab.
- Never write a whole `booths` copied from the page; no new `getBoundingClientRect` (use `screenRect`).

## Review Focus

1. Someone takes Saturday between the box opening and the pick: Saturday keeps their name, Friday and Sunday fill, the message says who has Saturday.
2. Every lit day was taken meanwhile: nothing is written, and a red message says who has them.
3. A show under way (Friday gone, Saturday tapped): Friday is not filled in.
4. The board redraws while the box is open: the cells stay lit, and days that were just taken drop out of the buttons.
5. Undo after someone changed one of the days: their change stays, the rest go back.

---

### Task 1: the rules

**Files:** Modify `index.html` (block `/* fill-days:start ... */ ... /* fill-days:end */` after the safe-saves block; `saveBoothsSafe`);
Test `tests/run-all.mjs` (new section "fill the days: one name on every open day of a row (Alan, 2026-12-18)").

**Interfaces, produces:**
- `fillDays(days: string[], slots: {rep,ft}[], dates: (string|null)[], di: number, today: string, off: (label)=>boolean): number[]`
- `fillRow(booths, bi, si, dis: number[], value: {rep, ft?: string[]}): {booths, on: number[], wrote: {di: slot}, was: {di: slot|null}, skip: {di, rep}[]}`
- `unfillRow(booths, bi, si, was, wrote): {booths, back: number[], kept: number[]}`
- `clashes(shifts: {key, date, rep, where}[], rep: string, dates: string[], mine: Set<key>): {date, where}[]`
- `saveBoothsSafe`: `make(fresh)` returning null gives `{ok:true, none:true, fresh}` with no write.

- [ ] Tests for each function (Review Focus 1, 2, 3, 5), run, see them fail, write the block, see them pass, commit.

### Task 2: the day buttons

**Files:** Modify `index.html` (`openPick`, `renderPickDays`, `kRunMark`, `build`, CSS beside `.pdseg`); Test `tests/phone-check.mjs`.

**Interfaces, consumes** `fillDays`. **Produces** `pickCtx.skip: Set<number>` (days turned off) and
`fillCtx(): {e, b, days: number[], on: number[]} | null` for the open box.

- [ ] phone-check: on a row with two or more open days every open day is lit in the box and on the board, "Just <day>" leaves
  one, "All n days" brings them back, the last one can't be turned off, a redraw keeps the cells lit (Review Focus 4), buttons 44px on a phone.
- [ ] Draw them, run at all four sizes, commit.

### Task 3: save, undo, warn

**Files:** Modify `index.html` (`applyPick`, `savingSlot`, new `setRow` / `undoRow`); Test `tests/run-all.mjs` (wiring) and a
scratch browser run against a stand-in database (save, skip, all taken, undo, clash).

- [ ] Wiring tests, code, both runs, commit.

### Task 4: notes

**Files:** Modify `CLAUDE.md`. - [ ] Add the rule, run everything again, open the pull request. Merging waits for Alan's word.
