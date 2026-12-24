# Stage 3 on April 28, 2027: the board-to-Sheet mirror

**The switch is the April 28, 2027 meeting (Alan, 2026-12-24).** It was January 13, but the mirror never got its
scheduled run, so there was no parallel run to judge by. January 13 is the dress rehearsal this file always had as its
fallback: Matt and JP pick on the Sheet, Alan enters the same picks on the board, and **the Sheet stays the record**
through April 27. (The file keeps its old name because other files link to it.)

From the morning of April 28 Matt, JP and Alan edit only the board, a script writes the Sheet from the board so
everything that still reads the Sheet keeps working, and the Sheet → board sync stops the same morning. That is the
roadmap's stage 3. Stage 4 (the readers move to the board one at a time, rsd-shift-picking last) and stage 5 (the
Sheet goes read-only after the Fall 2027 meeting) keep their order. This file is the scope: what the board still
needs, what the mirror is, how it is proven before anyone relies on it, and the cutover. What is built so far is under
"The mirror".

## What must be true before April 28

Counted back from the meeting, with the same gaps the January plan had. A date missed moves the switch to the August
meeting; it does not shorten the 14 days.

| by | days before | what must be true | how it is checked |
|---|---|---|---|
| Jan 13 | 105 | The dress rehearsal: the same picks on the Sheet and on the board. The two books hand over their weekends that morning (config `handover`), and the hourly sync keeps running. | after the meeting's sync the board and the Sheet hold the same names; what was slow or missing is written down |
| February 21 | 66 | Matt, JP and Cameron have signed in on the device each would use at the meeting, and made some real edits. The old `event-check` account skill is removed (item 6). | `board editors list`, and their edits in `board changelog` |
| March 14 | 45 | The mirror runs by itself after each hourly sync, onto its copies; the reader diff reads the copies and posts once a day in #rsd-board. The switches in item 5 are built and off, here and in rsd-shift-picking. The May-Sept 2027 book is made and in config `sheets`, and `stage3.mirror` names the books the mirror will own: Jan-May and May-Sept, no longer Sept-Feb. | `sheet-mirror.mjs status` and `compare`; both repos' tests |
| March 16 | 43 | The parallel run starts. | the daily note in #rsd-board |
| April 8 | 20 | The last day the 14 clean days can start. | the daily note: no unexplained difference |
| April 21 | 7 | 14 clean days in a row are done. Alan says go or no-go. | the daily notes, April 8 to 21 |
| April 20-23 | 8-5 | Practice with all three, and a dry run of the morning. | what was slow or missing is fixed |
| April 27, evening | 1 | The last Sheet → board sync of every book, read back. | its report: nothing left to carry |

The date is config `stage3.cutover` (`config/event-check.json`); `mirrorFrom` (April 30) is the first weekend the mirror owns.
Until then the mirror's copies cover the weekends from `copiesFrom` (January 15), so the comparison has shows with names on them.

## Where it stands (checked 2026-10-27)

**People.** Editors on the board: Alan (owner), Matt, JP and Cameron (coordinators). Matt and Cameron have never signed
in (no account). JP signed in once, on 2026-10-14, and made one edit (a kiosk day). Every other edit since go-live on
2026-09-21 is Alan's or a routine's. The roadmap's "end of October: Matt and JP sign in" has not happened for Matt.
People are the critical path: the scripts below are about four weeks of work, and none of it matters unless the
coordinators edit on the board on April 28.

**What the mirror would own** (counted for the January plan). On the board on 2026-10-27, January 15 to May 28, 2027 is 160 shows on 20 weekends; 40 of them
have names (187 shifts). Column C is set on 138 of them, mostly a status word the team typed ("Booked", "Prospective",
"Pending") with some notes ("expensive, maybe 2027, not working", "vendors not allowed"). Column A says "MF" on 17 shows
from 2026 on.

**Who reads the Sheet.** Every reader only reads; people are the only writers.

| reader | how | what it takes | runs |
|---|---|---|---|
| rsd-shift-picking (`lib/schedule.js`, `lib/shift-colors.js`, `lib/roster.js`, `lib/reconcile.js`) and everything built on it: the picking order, debt, reminders, shift cost, `tools/ruling.js`, `tools/date-fill-impact.js`, ALMA Stats (through `picking_owed.js`), the `events-picking-order` skill | the RSD Picking Feed (Apps Script, `appsscript/Code.gs`, read-only): every tab of all three books, values plus one font color and one background color per cell, the spreadsheet title, tab names; cached in `data/live-feed.json` by `fetch-live.js` | B, C (dead and positive words), E title, F-N day labels and the names under them, N/O Start/End (scan of M-R as a fallback), P city, Q venue, "Weekend M/D" banners in A-H (slash only), the title's and each name's font color, the Sheet row (for its Start Date fills), season and newest book from the title and tab name | 07:00 and 19:00 (com.rsd.shiftcost), Wednesday 09:00 and 13:00 (com.rsd.weeklystats), Wednesday 08:00 pages from the cache |
| rsd-event-analyzer (`lib/schedule-colors.js`, `lib/shifts.js`, `lib/upcoming.js`, `lib/categorize.js`) | the Picking Feed, live | the board first for 2026 on when the board has anyone on the show (since 2026-09-30); the Sheet otherwise: the title color as a tier hint, an event row only when F starts with a weekday, C "booked", dates, city, venue | Jan, May, Sep 8-11 at 09:00 |
| this repo's `sheet-sync.mjs` / `parse-sheet.mjs` | the public xlsx export, values only | the columns in `parse-sheet.mjs` `C` | hourly 7am-9pm, and inside every `run-event-check.sh` |
| rsd-shift-picking's coverage agent | this repo's `state/sheet-baseline.json` | whether the Sheet caught up with a moved shift | every minute |
| the board page | links | "Open the Sheet", and a "Sheet row" link per show (always the Sept-Feb tab) | open page |
| account skills, hand-run: `show-shift-calendar-sync` (Drive xlsx, header labels in rows 1-8, banners in column B only, "Shift N" rows), `count-mesa-shifts` (Drive CSV of the Jan-May book, "Weekend NN/NN", Mesa A/B rows), `vectorconnect-booking-request` (venue, promoter, cost) | Drive connector | as listed | by hand |
| the old `event-check` account skill (replaced 2026-09-23, **still installed**) | Drive connector | columns B-W | by hand; the one thing that ever **wrote** the Sheet (Z/AA through Chrome, last on 9/9) |
| people: SUNNY sends reps to "the Show Shift Schedule on the team website" | | | |

**What the colors mean to the readers** (nothing reads notes, bold or color runs inside a cell; the Feed returns
backgrounds and nothing reads them):
- **Title font (column E):** black or dark grey = Traditional; teal (#46bdc6, #4bacc6) = Key; purple (#9900ff) and
  magenta (#ff00ff) = Key to the picking order and Elite to the analyzer.
- **A name's font:** red (#ff0000) = didn't work: the shift is dead, no credit and no charge. Blue (#0000ff, #4a86e8) = the
  show wasn't booked yet: it counts only if the rep filed stats. The darker reds only make the shift-cost check list the
  rep for Alan. On the feed of 2026-10-27: red names 12 (May-Sep 2026), 14 (Sept-Feb 2026), 1 (Jan-May 2027); blue names
  0, 0 and 10 (two shows already marked Booked, likely last year's cells).
- **Field training:** "(ft. Name)" after the lead rep; the lead rep is outside the parentheses everywhere.

## What has to change before April 28

Each item is a must for the first meeting on the board unless it says "later".

1. **A shift saved at a meeting can't erase another one.** *Done for the page 2026-10-27 (`set_slot` / `set_booths`, live in
   the database the same day; the board's CLAUDE.md has the rule). The coverage agent's slot move went onto it the same day
   (`setSlot` in board-api.mjs, rsd-shift-picking `coverage.js`).* Today a slot save (`setSlot` in index.html) copies the show's
   `booths` from the page's own copy, changes one slot and writes all of `booths` back. Two coordinators putting names
   into the same show within a second or two of each other (before realtime reaches the second page) means the later
   save puts the earlier slot back as it was: one pick is gone, with no error. Found in the code, not seen happen (nobody
   but Alan edits today). Fix: a database function that sets one slot only if it still holds what the coordinator saw,
   and otherwise says who just took it; the other whole-`booths` writes (add or remove a booth or a shift row, a date
   move) re-read the row first, the way the kiosk days already do.
2. **What the colors and columns say gets a home on the board** (the mirror writes it back the way the readers expect).
   *Done 2026-10-27: the didn't-work mark (`notWorked` on a slot, through `set_slot`, offered in Plan mode on a past day),
   MF as a tick, and `board sheet-notes` for column C (run at the cutover, below). Board readers that count shifts worked
   skip a didn't-work shift.*
   - a "didn't work" mark on each shift, set in Plan mode; the mirror paints that name red;
   - Key / Traditional / Elite already live on the board as `tier`; the mirror paints the title black, teal or purple
     (purple reads Key to the picking order and Elite to the analyzer, which is what each wants);
   - column C: the board's own status from now on, and the free text in it today moved once into each show's team notes;
   - column A "MF": the board carries it (`flag`) but can't edit it.
3. **Every edit the team makes on the Sheet today can be made on the board.** Already there: add a show, remove one (two
   taps), add or remove a booth or a shift row, a name with field-training helpers, "no shift this day", dates, status,
   cost, notes, Never work again. Not yet tried by anyone but Alan: a meeting's pace, two coordinators at once, adding a
   day (an SE day, a Thursday) to one booth, and the board on a projector. The practice session (below) is how that gets
   checked.
4. **Matt, JP and Cameron sign in** on the device each would use at the meeting (on an iPhone, the Home Screen icon) and
   make some real edits first. The holiday kiosks (Nov 27 - Dec 27) live only on the board already, so
   staffing them there is practice with nothing on the Sheet to fall out of step with.
5. **The jobs that need a Sheet sync stop needing one on April 28.** rsd-shift-picking's booking sweep
   (`run-booking-sweep.sh:104-118`), preflight (`run-preflight.sh`) and shift cost (`run-shift-cost.sh`) each stop with "no
   Sheet sync report for today" when that day's `out/reports/sheet-sync-<date>.json` is missing. With the sync off, the
   booking sweep after that meeting (April 30) and the twice-daily shift cost would stop. From the cutover date each asks
   for the day's mirror report instead (written, read back, not stopped). All of this, and every item below, keys off one
   date in config, so nothing changes early:
   - `sheet-sync.mjs` refuses to run on a book the mirror owns, so the two can never run at once (a two-way sync);
   - the coverage agent stops emailing rsdcoordinator2 to change the Sheet and stops its "did the Sheet catch up" check (the
     baseline it reads stops changing, so every check would end "never caught up"); the board is the record;
   - rsd-shift-picking's Start Date fills (`data/schedule-date-fills*.json`) match on name and Sheet row, and the mirror lays
     out its own rows, so a fill could land on another Mesa row with the same name: none applies to a mirrored weekend, and
     `tools/date-fill-impact.js` skips them (the mirror writes the board's dates, so they are not needed there);
   - SUNNY points reps at the board, not the Sheet, and the board page's "Sheet row" link goes (or points at the row the
     mirror wrote).
6. **The old `event-check` account skill is removed** (Alan's step): it is the one thing that ever wrote the Sheet, and a
   hand-run of it would type into the mirrored rows.
7. **Later (stage 4, not needed on April 28):** stable rep ids instead of nicknames. The mirror writes each name as the
   board stores it (the roster's spelling); whether every reader still places every name that way is one of the things
   the parallel run checks.

## The mirror

**What it owns.** Every weekend from April 30, 2027 on, in every book that carries it: the Jan-May book's `2027` tab through
May 28, and the May-Sept book's 2027 tab. The two get the same rows where they share a weekend (May sits in both), because
rsd-shift-picking keeps each show from the newest book, so a show taken off the board but left in the
older book would still count for the reps on it. (Under the January plan it was January 15 on, in the Sept-Feb and Jan-May
books, which share January and February.) Everything before April 30, every older tab, the header rows, the
titles, the tab names and order, and link sharing stay exactly as they are (the readers find the season, the newest book
and the first year tab from them). That lasts until rsd-shift-picking reads the board (August).

**How it lays the rows out.** The Sheet's own grammar, written the same way every time, in a form every reader above
accepts: a "Weekend 04/30" banner (two-digit month, slash, in column B: the only form count-mesa, calendar-sync, the
picking order and the board's parser all read); then for each show an event row (A flag, B level or "Elite", C status, D
Best CPO, E name, F-L the day labels as weekday text ("Friday", "Saturday SE"; a date there breaks the analyzer), M cost,
N Start Date, O End Date, P city, Q venue, S-W promoter and contact columns as today, Z VC status, AA VC number); a booth
row per named booth; a "Shift N" row per shift row with the names under their days ("Name (ft. Helper)", "X" for no
shift). Fonts: the title by tier, a name red when marked "didn't work", everything else black. Shows keep the order they
last had on the Sheet, new ones after them. It does not copy the team's mistakes (spilled columns, stale date cells,
stray text), which is why a cell-for-cell match with today's Sheet is the wrong test (below).

**How it writes.** One write per run with the Google Sheets API, replacing only the rows it owns, with a key held on the
mini (600, in REGISTRY.yaml) and a code allow-list of the three file ids. In order:
1. Render the board into a grid. Parse that grid in memory with the board's own `parse-sheet.mjs` and with
   rsd-shift-picking's `lib/schedule.js`; both must give back exactly the board's shows, days, names and colors, or nothing
   is written and #rsd-alerts says why (a renderer bug never reaches the Sheet).
2. Read the owned rows as they are and compare them with what the mirror last wrote. Anything typed there since (someone
   forgot and edited the Sheet) is posted in #rsd-board with the cell and what it said, so it can go on the board; the
   board still wins.
3. Write, then read the rows back (values and font colors) and check they are exactly the grid. Success is the read-back,
   never the API's answer. The run's report (`out/reports/sheet-mirror-<date>.json`) is what the gated jobs in item 5 read.
4. The sync's guards: more than 40 shows changed since the last write stops it (exit 3; read the report, then `--force` by
   hand on the mini), a lock so two runs never overlap, a `MIRROR-PAUSED` file in the repo root, every run recorded for the
   page's sync line.

**Built so far (2026-10-27).** The layout (`scripts/lib/mirror-render.mjs`), the comparison (`scripts/sheet-mirror.mjs compare`,
`scripts/lib/mirror-compare.mjs`), the copies and the write with its read-back (`setup-copies`, `write`), and the one-time Google
sign-in (`scripts/authorize-sheets.mjs`). Alan signed in and turned the Google Sheets API on for project 186079605388 on
2026-10-27; the same evening `setup-copies` made "Mirror copy · Sept-Feb Show Shift Schedule · 2026" and "Mirror copy · Jan-May
Show Shift Schedule · 2027" (one tab each, the size of the real one; ids in `state/mirror-copies.json`), and the first `write`
wrote 183 rows (57 shows) from row 461 and 450 rows (160 shows) from row 35, every cell and font color read back. Read from Google
the way the Picking Feed reads a book, the copies give the picking order exactly the shifts the comparison expected (182 and 186,
no difference), and the team's books were not touched. Still to build: running it after each hourly sync from March 16, the comparison read
from the copy itself instead of in memory, the daily note in #rsd-board, and the April 28 switch.

**The first comparison (2026-10-27, the Picking Feed's 14:00Z pull against the live board).** Board -> mirror -> this repo's
parser: no difference in either book. The picking order's own reading, weekends January 15 to February 26 (Sept-Feb book) and
January 15 to May 28 (Jan-May book):
- the same: 166 and 104 shifts;
- the mirror right where the team's rows are not: 27 Mesa shifts in the Jan-May book whose rows carry no usable Start Date, so
  the picking order skips them today; 4 Bluegrass on the Beach shifts the board has on the March 5 weekend (the date research
  moved it); 12 names in March-May that are last year's (the board left them out on the first load);
- column C: 61 shifts on shows whose column C says "Prospective" (the picking order reads that as not worked) where the board's
  status, VectorConnect's, says Booked, Show Full, OK to Book, Pending Promoter Acceptance or Booking Request Needed. From
  the switch they count (default 4: column C is the board's status);
- Alan's settlements of 2026-10-23 (Gold Canyon keeps J. Parker, Foss on the Arabian shows, Foss off Downtown Chandler
  Saturday; one Lake Havasu Winter Fest day goes with them): board and Sheet differ on purpose;
- ~~to settle before January 13~~ **settled 2026-10-27** (below): Buckeye Days (Matt A., Jan 22 and 24) and Southwest AG
  Summit (J. Parker, Feb 16), where the board has no such show on those days, and Lake Havasu Home & Garden Show Spring
  (Adam C., Jan 29), which the board has without him. The Sheet had them, the board did not.

**The three settled (Alan, 2026-10-27).** All three came from the date research of 2026-09-24, which moved six shows to their
real dates (the texts and the email went out that day, Alan's edits approved), kept a rep only on a day that still
happened, and left a new day open; the team's rows kept their old day headers, so the picking order still read the old days.
Alan's rulings: Buckeye Days stays Saturday 1/23 only (VectorConnect 00102783; the online listings disagree, one says Sat-Sun);
Adam C on both days of both Havasu shows (Home & Garden Spring Sat-Sun Jan 30-31, Christmas Craft & Gift Show Sat-Sun Nov
14-15); J. Parker on both days of the Southwest AG Summit (Wed-Thu Feb 17-18) and of the Page-Lake Powell Balloon Festival
(Fri-Sat Nov 6-7); Heber-Overgaard Oktoberfest was Oct 9-10, Adam J on both. The board got the missing days (`set_slot`,
actor `service:alan-ruling-2026-10-27`; Heber's end date 10/10, not the Monday SE), then the team's rows got the board's day
headers and names (Sept-Feb rows 146, 261, 296, 500, 517, 591; Jan-May 74, 91, 163; Buckeye's End Date 1/23, Heber's dates
10/9-10/10), in that order: board first, so the sync reads the two as agreed and moves its baseline on (Sheet first is a
conflict on every run). A dry sync afterwards: 0 changes and the same 4 conflicts as the 20:04 run. The comparison again:
none of the three left; new since the 14:00Z pull, the team moved Scottsdale Arabian Horse Show (WK2) to Feb 17-21 on the
Sept-Feb book, which the Wednesday sync (with a VC pull; VC 00101573 runs Feb 12-21) carries. The date research now moves a
whole-show pick whole (lib/dates.mjs planMove), so this does not recur.

**When it runs.** From the sync listener (`com.allinalan.rsd-board-sync`, every 30 s) once the board's changelog has a
show change newer than the last write and nothing has changed for 2 minutes (a meeting is a burst of edits; it writes
when they pause), and at 06:45 and 18:45, ahead of the picking order's 07:00 and 19:00 pulls, changed or not.

## The parallel run and the exit test

The roadmap's test was "the copy matches the Sheet cell for cell." It can't and shouldn't: the team's Sheet has spilled
columns (`SHEET_REPAIRS`), stale date cells and stray text that the parsers read around. The test is what the readers
see: for every weekend the mirror will own, each reader's own parse of the mirror equals its parse of the real Sheet.

From March 16 the mirror writes **copies** of the two books (spreadsheets of their own that nothing reads) after every
hourly Sheet → board sync. A diff then runs each reader on the real book and on the copy: `parse-sheet.mjs` (the round
trip Sheet → board → copy), rsd-shift-picking's parser and roster match (who works which shift, Key or Traditional,
dead, tentative), the analyzer's tier hint and event rows, and the count-mesa and calendar-sync patterns. A difference
goes to #rsd-board once a day with the show and the field. Fixes go into the renderer or onto the board, never into a
reader. Some differences are the mirror being right (a weekday where the Jan-May book has a date, a stale 2025 Start
Date); each of those is named in the daily note once and then set aside by show.

**Exit test:** 14 days in a row with no unexplained difference, ending no later than **April 21, 2027**, a week
before the meeting. That is the go / no-go. No-go means April 28 runs as a second dress rehearsal (Matt
and JP on the Sheet, Alan entering the same picks on the board) and the flip waits for the August meeting.

## Cutover

- **Apr 20-23, practice:** thirty minutes with Matt, JP and Alan on the board, on a practice show on a far weekend (removed
  after): names in fast, two people on the same show at once, add a day, add a booth, field training, "didn't work", the
  projector view. What's slow or missing is fixed before the 28th. The same week, a dry run of the morning: the last sync
  (`sheet-sync.mjs --date 2027-04-28`) and the mirror's first real write, dry.
- **Apr 27, evening:** the last Sheet → board sync of every book, read back. From then on what is typed on the Sheet does
  not reach the board.
- **Apr 28, before the meeting:**
  1. one more dry sync: nothing left to carry (the books' own handover was January 13);
  2. the cutover date in config switches the Sheet → board sync off for good, the mirror onto the real books, and the
     gated jobs onto the mirror's report (item 5);
  3. the mirror's first real write, read back; the Picking Feed pulled and rsd-shift-picking's parse compared with the
     board;
  4. a line above the owned rows: the board's link, and "written by the board; what is typed here is replaced";
  4b. `node scripts/board.mjs sheet-notes --apply` (column C's words into team notes, once; read back);
  5. the owned rows protected so only Alan's account can type there.
- **The meeting** runs on the board. The mirror writes as picks pause; nobody waits on it.
- **After:** the mirror read back once the meeting ends; the 19:00 pull parsed and compared with the board; the booking
  sweep (Apr 30) on the mirror's report; the Wednesday May 5 event check with no Sheet sync.

## Timeline

| by | who | what |
|---|---|---|
| done Oct 27 | Alan, Claude | The answers below, the Allow click for the mirror's Google key, safe slot saves (item 1), the board fields (item 2), the mirror's first build writing copies by hand. |
| Jan 13 | Matt, JP, Alan | The dress rehearsal; the Sheet is the record. |
| Feb 21 | Matt, JP, Cameron | Signed in on their meeting device; some real edits. |
| Feb 21 | Alan | The old event-check skill removed. |
| Mar 14 | Claude | The mirror running by itself onto its copies, the reader diff and its daily note; the May-Sept 2027 book in config; the April 28 switches in item 5, built and off. |
| Mar 16 - Apr 21 | the mini | The parallel run; 14 clean days by April 21. |
| Apr 21 | Alan | Go / no-go. |
| Apr 20-23 | all three | Practice; the dry run of the morning. |
| Apr 27-28 | Claude, on the mini | The cutover. |
| May - Aug 2027 | | Stage 4 as the roadmap has it, rsd-shift-picking last. |

## Questions (answered 2026-10-27: "All defaults")

Alan took every default on 2026-10-27. What each one decided is below; question 5 still needs what "MF" means, and
until then it is kept as a tick on the board that the mirror writes back. Where an answer names January, read April 28 (April 30
for the weekends, April 21 for the go / no-go): the answers stand, the dates moved on 2026-12-24.

1. **The weekends it owns:** January 15 on, the same rows in both books that carry them, everything earlier left as the
   team left it. Default: yes. Why: the picking order keeps a show from whichever book is newest, so both have to agree.
2. **Red names:** a "didn't work" mark on each shift on the board, painted red. Default: yes.
3. **Blue names:** not carried. Default: not carried. Why: no current book uses them (ten on the Jan-May book look like
   last year's), and the booking status is on the board.
4. **Column C:** the board's status from January 13, and today's free text moved once into team notes. Default: yes.
5. **Column A "MF":** what does it mean? Default: keep it as a tick on the board that the mirror writes back.
6. **Promoter contacts** in the mirrored rows, as the Sheet has them today. Default: keep writing them. Why: nothing changes
   for anyone still opening the Sheet.
7. **Google access for the mirror:** a Sheets key on Alan's account (one Allow click), limited in code to the three files.
   Default: that. The other way is a service account shared on only those files: narrower, more setup.
8. **The lock on January 13:** the owned rows protected so only Alan's account can type there, set by the mirror on his
   go that morning. Default: yes.
9. **Go / no-go on January 6**, with the dress rehearsal as the fallback. Default: yes.
