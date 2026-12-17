# Open shifts first: the board a rep reads at the picking meeting

Alan, 2026-12-17: "as simple as possible when we're in shift picking ... everyone can clearly see which days and shifts are
open behind each booth"; a low learning curve from the Google Sheet; laptop first, phone second.

## Why

Measured on the live 2027 board, through May 28 (172 shows, 444 open shifts): in Grid an open shift was the faintest thing
on the page (3.19:1, under the board's own 4.5:1 rule) while a taken one had a box; 47% of the cells were gray "not a day"
filler; and a phone's first screen of the March 5 weekend (53 open) showed 3 of them.

## Approaches (Alan picked 5)

| | Open on one 1366x768 screen | Laptop page | Why not |
|---|---|---|---|
| Grid as it was | 28, faint | 21,224px | |
| 1 Grid, louder | 30 | -13% | the booth's name is still a row away from its shifts |
| 2 The Sheet's rows | 30 | -7% | Saturdays don't line up from show to show |
| 3 A list of open days | 31 chips | -64% | hides who is working, and full shows |
| 4 One line per booth | 31 boxes | -48% | "2 open" hides which shift |
| **5 One line: show, booth, shift, days** | **38** | **-36%** | a phone's page is 17% longer ("Open only" makes it 24% shorter) |

## What Alan decided

1. The new layout replaces Grid and opens first for everyone. Cards stays one tap away.
2. An open shift is a filled green box that says Open. A taken one is the plain name. A day a show doesn't run is blank.
3. Coordinator tools (Plan mode, Never, an empty year's tab, booking status, MF) are hidden from reps, behind a small
   "Coordinator sign in" at the bottom of the page. A signed-in editor sees everything as before.
4. No green "Booked" for reps. Only a show that isn't booked yet says so, in plain gray.
5. "Open only" is a button, off at first.
6. The names row above each weekend ("Alan x4") shows in Plan mode only.
7. Buttons for **Key** and **Traditional** in the top bar. An Elite show counts as a Key show, so Key shows both. Elite alone
   is in the filters panel.
8. Levels: an Elite rep can pick Elite, Varsity, JV and Mesa; a Varsity rep Varsity, JV and Mesa, never Elite ("only elite
   members can pick those"); a JV rep JV and Mesa; a freshman Mesa.
9. **Everyone sees every event by default, Elite included.** "My level" is a switch for picking: on and off with one tap,
   off whenever the board is opened. The level itself is remembered, so turning it on again is one tap.
10. Filters stack: Varsity + Key is the Key shows without the Elite ones.

## My calls

- Every show says its level in a word (JV, Varsity, Elite, Freshmen; "Key · Varsity" for a Key show), so the "No tag =
  Traditional" legend goes.
- 860px and under, each show is its own small table with only its own days, so nothing is off to the side; a run over 6 days
  is split into rows of days. Wider, one table per weekend with the days lined up. Drawn one at a time, by width.
- While the level switch or Open only hides shows, a line at the end of the board says how many, with a button to show them.
- A board first opened on a new year starts on that year's tab (it was always 2026), and a past year's tab is not kept
  when the page is opened again.
- Kiosk keeps its layout; its open days get the same green box.

## Unchanged

The data, the database, saving, the name picker, one cell per day (never merged), pinch zoom, the offline copy, SUNNY and
every routine.

## Build order

1. Filters: tests for the level ladder, Key = Key + Elite, the switch; then the code.
2. The layout: wide table and per-show tables, styles.
3. The header: one row of controls, coordinator-only parts, the names row.
4. tests/run-all.mjs, tests/phone-check.mjs (rep view and coordinator view; 375, 390, 1000 and 1366px), a read-only look at the live data,
   dark mode. CLAUDE.md. Pull request; merged only on Alan's word.
