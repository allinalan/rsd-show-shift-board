# RSD Show Shift Board

The Rising Sun Division's event schedule: every show by weekend, who's staffed, what's booked,
what it costs, what it did last year. Reps read it; coordinators (Alan, Matt, JP) edit it; the
routines in `.claude/skills/` keep it true.

## Private favorites

When SUNNY opens the board in its own app, `?sunny=app` uses the existing signed-in session through a private message channel with the embedding SUNNY window. The only data exchanged are display ranks and identifiers for list, star and remove. No QR, new device grant, or saved credential. Returning to My Shows pauses sync and keeps the board in place. Only accept the exact two production SUNNY origins as a parent.

The opt-in `?sunny=1` link keeps the real grid and cards, with open shifts for the picking season in play. `pickSeason` (the `season` block in index.html) works it out from today: Jan 13–May 31, 2027 until that is over, then June–August, September–December, and January–May, each until its last day, so the list never goes empty by itself (2026-12-24). SUNNY's My Shows uses the same rule (sunny-bot `lib/season.js`): change both together. Normal visits never start pairing. SUNNY approval links just this tab for two hours by default. If the rep explicitly checks Remember, verify the 30-day browser cookie with SUNNY before saving only its non-secret matching marker. Both the normal board and the meeting view restore favorites with that marker. Keep ordinary schedule controls intact. Forget this browser revokes the grant and clears the marker across tabs. If storage is blocked, explain the temporary fallback. Only a challenge belongs in a QR or URL. Never persist, print or share a tab credential. On a linked standalone board, My Shows opens a local dialog. Drag or select a number to change the order. A grouped show counts once, using the public schedule for labels even when filtered. Send rank against the revision the user saw. On a conflict refresh and ask the user to retry. The open list checks for phone edits every five seconds. Stars and ranks update the private SUNNY list only, never events, staffing, or notifications. Keep this view free of coordinator actions.

## Shape

- `index.html` — the whole app, one file, no build. Deployed by GitHub Pages from `main`.
- `manifest.webmanifest`, `icons/` — the iPhone Home Screen app ("RSD Board"). An icon keeps its own
  sign-in, apart from Safari's, and Safari's seven-day wipe of site data doesn't touch it.
- **The offline mode** (Alan, 2026-11-14: "an offline mode so if someone doesn't have service or wifi it can still load the
  board"; all his defaults the same day). `sw.js`, a service worker, keeps the page and what it needs to start (config.js, the
  Supabase library, the icons, the title font): the page, config.js and the repo's other files come from the network first
  (after 2.5 s, the phone's), the library and the font from the phone at once and refreshed behind it. It never touches
  supabase.co, other pages on the site, or anything but a GET; it registers after `load`. The board's
  data is the page's own copy (the `offline` block in index.html): every live read keeps one in the Cache API
  (`rsd-board-copy-v1`): every season, history, the Kiosk tab, the coverage asks and the promoter contacts (anyone can read
  those on the live page). With no signal at the tap, no live read of the shows 5 s after it, or that read failing, the board
  opens the copy **view only** (Plan mode off, `dbState` `copy`) under a bar at the top of the header ("Offline · the board as
  of Sat 11/14 9:41 AM, saved on this phone"; red, with its age, past 2 days). It tries again when the network comes back, on
  Try again, when the page is shown again and every 30 s, and goes live by itself. Signal lost mid-visit keeps the live board
  on screen under a "No connection since" bar, Plan mode as it was: a save then fails as it always did. Nothing is ever kept
  to send later. A part that fails to load keeps the last copy's, and a copy is only ever written from the live database,
  never from a read whose promoter contacts failed (`copyOf`, `mayKeep`, `contactsRead`). Couldn't load and no copy yet: the
  bar says so and carries Try again (with the Supabase library missing the page loads itself again every 30 s; a Home Screen
  app has no reload button). Going back live re-checks the editor; since 2026-11-14 a `checkEditor` read that fails keeps
  what was known for the same person (a weak signal took editors out of Plan mode there). Since the same change a wired board never falls back to the September seed (a weak signal that lost
  the Supabase library showed it as a "read-only preview"). Limits: a phone opens the board once with signal first; in a
  Safari tab iOS clears a site's storage after 7 days without a visit (the Home Screen icon's is kept). To retire the worker,
  publish a `sw.js` that deletes the `rsd-board-shell-*` caches and calls `self.registration.unregister()`. Every Pages site
  on allinalan.github.io shares one cache store: a worker on another of them must never "delete every cache but mine", or
  it clears the board's copy. Not yet tried on
  an iPhone (2026-11-14: tested with the suite's fakes; no browser runs in the workroom).
- `supabase/email-templates/magic-link-or-otp.html` — the sign-in email exactly as set in Supabase
  (subject in its header comment). Restore it from here on a rebuild.
- `config.js` — Supabase URL + anon key for this deployment (public by design; RLS guards writes).
- The **Kiosk Schedule** tab (Alan, 2026-10-14): the holiday mall kiosks, one `kiosks` row per mall per season, one
  shift per mall per day. Read the data model below before touching it. `seed/kiosks.json` is the 2025 mall sheet
  (`2025 Mall Schedule - AZ.xlsx` on Alan's Drive) as worked, plus 2026 as set up that day: Chandler Fashion Center
  ($7,000) and Arrowhead ($7,300), Sierra Vista and Cielo Vista Mall rolled from 2025 as Prospective, Kierland new and
  Prospective ("we are not in yet"). Park Place Mall is out, 2025 included (Alan, 2026-10-14). Nov 27 - Dec 27, Christmas
  closed. In plan mode the captain is picked from each mall's column header and the name there opens the mall to rename.
  A wider screen gets the table (`.kgrid`); a phone gets **one mall at a time** (Alan, 2026-10-14: "I need to be able to
  see it by mall not by date"; it replaced a by-day list the same day): mall buttons, the mall's card (status, captain,
  cost, filled/open), then its days down the page (`.kmv-top` / `.kmv-days`, `kMallTop` / `kMallDays`). Both rendered,
  one shown by CSS at 640px. The mall picked is remembered on that device by base (`store.kMall`, carries into next
  season); first visit = the first booked mall. On a phone the kiosk day and captain pickers are a sheet from the bottom
  (`#pickpop.sheet`): the day tapped scrolls to the top, the board's sticky header lets go while it is up, so the run
  shows above it; names in two columns; no keyboard until the name box is tapped; it rides above the keyboard
  (visualViewport). In season the days already gone fold away so it opens on today; names under "Tap your name" are alphabetical; the header tags only what isn't Booked. UI pass the same day: phone
  targets 38-44px, a redraw keeps keyboard focus and half-typed card fields (`kFocusKey`), the season tabs scroll on a
  small phone instead of pushing Never off screen, and the captain is the same picker on the card and header. **Days in a
  row** (Alan, 2026-10-14: fill a name in for several days without picking each one): the day picker's 1-7, or "Pick the
  last day" and a tap on that mall's later day. What lands on the day tapped (a name, a split, Closed) lands on every open
  day after it; a day someone has or a closed day is skipped and named in the toast, never overwritten (decided on a fresh
  read). The run lights up before anything saves (the picker opens beside the column where there's room), saves as one
  write, is read back, and Undo (12 s) restores only the days it changed that nobody has touched since. Taking someone
  off is still one day. `setKioskRun` / `undoKioskRun` in index.html. Removing a
  mall is two taps, armed in the page (rule below). After the delete the page reads the row back, so "Removed" means removed. `board kiosks` lists them; `board kiosks seed` adds the
  seed's malls the board lacks and never touches one it has.
- `seed/*.json` — the data as of the migration off the Google Sheet. Also what the page shows
  when `config.js` is blank (read-only preview). `seed/private/` (gitignored, mode 600) holds the
  promoter contacts; it exists only on the mini.
- `supabase/schema.sql` — tables, row-level security, the `editors` list, `merge_doc`, changelog.
- `scripts/board.mjs` — the CLI every routine uses. `node scripts/board.mjs` prints usage.
- **The roster follows the rep master list** (Alan, 2026-10-21: "update the show shift board roster too (make that
  automatic)"). Every morning the tick pulls `~/automations/rsd-rep-master-list` and runs `board roster sync --apply`
  (`scripts/lib/roster-sync.mjs`): a name tied to a rep who LEFT moves from `settings.roster` to `settings.former`; an
  active rep in a board tier (Elite, Varsity, JV, Freshmen, Coordinator, and Leader since Alan's yes for Luke Mills the same day) with no name gets one (an alias of
  theirs, else the first name, else "First L.", only a name that ties back to them alone); a name the master list cannot
  tie to anyone (Carlton, Nathaniel on 2026-10-21) is left alone and named; a rep who rejoins gets their old spelling
  back. It never renames: every shift is stored as the roster spells it. Ties by letters only (case and punctuation
  ignored): name or alias first, then a first name, "First L" or "F Last" that fits exactly one rep. Refused, nothing
  written (exit 3, an alert): fewer than 10 active reps in the master list, or more than 12 names off at once (`--force`
  by hand). Written through merge_doc and read back. One FYI line in #rsd-board when it changed. `ROSTER-PAUSED` in the
  repo root stops this step alone. By hand: `node scripts/board.mjs roster sync` (dry) / `--apply`. The Sheet sync and
  the parser count `former` as known, so a leaver's old shifts are never "names the roster cannot place"; Division
  settings keeps `former` through a save, and says the roster is kept in step every morning. First run 2026-10-21: the
  nine fall freshmen marked left that day moved to `former` (41 names -> 32).
- `scripts/check-public.mjs` — the pre-commit leak check (this repo is public).
- `scripts/parse-sheet.mjs` — reads the Sheet into board shape while the Sheet is still the truth
  (stage 1). `--verify` lines the parse up against `seed/events.json` field by field and exits
  non-zero if a structural field has drifted; `--diff` is the change report. Needs SheetJS from a
  sibling project, or `--grid` with a pre-dumped grid. Since 2026-10-23 (the Jan-May book): a weekend header
  that lands on another day means that week's Friday (the Jan-May 2027 book kept 2026's headers from March on);
  set-up text in a rep cell ("set-up 11-7", "SET UP DAY") is no shift (`__X__`; Alan: set-up is never a shift);
  the "Service Events" row is not a show; column B "Elite" is kept as `tierTag`; `--season-year` (the Jan-May
  2027 book, tab 2027, is 2026: January-July headers are the year after) and `--date-labels weekday` (that book's
  day cells hold earlier years' dates). Read the Sept-Feb book exactly as before (checked cell for cell). **Every book
  reads date cells as weekdays since 2026-10-27** (config `dateLabels`, Alan's go): seven Sept-Feb rows held a 2024 date
  formatted to show as the weekday, so the team saw "Friday" and the board got "1/26/2024", a day the page cannot place
  (Grid hid it and still counted it open; Casa Grande Gun Show sat on the 10/30 weekend as "Open 3" after it ran Oct
  10-11). Those seven were corrected on the board the same day (actor `service:date-labels-fix`; Bluegrass on the Beach
  also got Zach's Friday and Mon SE back, lost in the 2026-09-24 date move). Parsing that day's book both ways changed
  those seven and nothing else. The parser's default is still `keep`, so `--verify` lines up with the seed. Since
  2026-10-24 (the May-Sept book): `--season-start-month` (5 for a May-Sept book: every header from May on is
  `--season-year`), a header row below row 1 ("Event Description") and a status word typed into a shift row's label
  ("Booked") are not shows. Also since 2026-10-24: a "Booth ..." typed in column B of a shift row, with no booth row
  above it, starts a named booth (Maricopa Summer Home & Landscape writes "Booth #301-303" beside Shift 1; its six rows
  had fallen into one unnamed booth). Under a booth row of its own, column B only repeats it. No other show in the
  three books changed (checked by parsing each before and after). Since 2026-10-28: a booth written as its own show row
  with no day labels ("Maricopa Booth #2 (Ag Building)" and "#3" under the January Home & Garden Show, Sept-Feb book)
  works the show's days. Until then it kept no days and seven slots; the 2026-09-30 sync wrote that onto the board, and
  the page, which lays a booth's slots out over its days, showed none of its four reps (and "+ shift row" on it made an
  empty Shift 3). A booth left with names and no days, or a name past the show's last day, is now a parser warning.
  The only show in the three books it changed.
- **The May-Sept 2026 roll-in** (Alan, 2026-10-24: "upload also events from this link without names to 2027"; config
  `rollIns`). The May-Sept book's newest tab is last summer's (May 1 - Sept 25, 2026), so it was rolled into 2027
  **once** and is **not synced** (the 2027 summer schedule goes on the board at the April 28, 2027 meeting, stage 3):
  `node scripts/sheet-sync.mjs --roll-in may-sept-2026` (dry), then `--apply`, after the Jan-May first load (it refuses
  before). Same rules as the March-May load: Prospective 2027 shows with no names, days a year on marked estimated,
  rows marked out (adds "do not work again") Cancelled, Elite kept, "moved to ..." rows skipped. Left alone: shows the
  board already has in 2027 on that weekend (the Jan-May book's May copies), and from `fallFrom` (2027-08-27) every show
  the board has in fall 2026 on any weekend: those come into 2027 with their history and the fall book's newer dates
  when 2026 is rolled forward (board Roll forward / `board.mjs rollforward 2027`). `state/roll-in-may-sept-2026.json`
  lists what it made; a second run refuses. Rehearsed 2026-10-24 on a copy of the board: 69 new (1 Cancelled), 16
  already there, 41 left to the roll-forward, 1 skipped. Its untouched shows count as rolled for the research cut-off
  (below): the 31 that start after early July 2027 are not looked up for the January meeting.
- **Maricopa booth spots** (Alan, 2026-10-24: "copy over the actual BOOTH names when rolling over ... until it gets
  fixed"). A Maricopa County Home Shows booth name is a spot on that show's floor plan ("Booth #2 (Ag Building)
  (820/822) (8x20 Corner)"). Every roll (the board's Roll forward, `board rollforward`, the Sheet sync's first load and
  roll-in) carries the name and tags the booth `rolledLabel` (the name as rolled) + `rolledLabelYear` (the year that spot
  was for). The page shows "2026's spot" beside the name while the name still says exactly what was rolled, so a rename
  anywhere (the board, the Sheet sync, a lookup) clears it with nothing else to know; in Plan mode "same spot in <year>"
  drops the tag and keeps the name. A name nobody fixed keeps its original year through the next roll. Which shows:
  config `boothSpots` (Maricopa, not the Maricopa County Fair), mirrored in index.html `SPOT_RULE` (the tests hold the
  two together). `scripts/lib/booth-spots.mjs`. Applied by hand the same day (actor `service:maricopa-booths-fix`): the
  July 2027 Summer show rebuilt as its three booths, and the April 2027 Home & Flower show's three names tagged as 2026's.
  **This year's spots come off the promoter's floor plans** (Alan, 2026-10-26): `scripts/maricopa-booths.mjs` reads
  the public plan PDFs (config `maricopaMaps`; no password, the vendor page is not involved), finds every "Cutco" and
  the booth numbers at its box's corners (pdftotext word places, plus the rendered page to see a wall between the
  name and a number), names the area from the venue's number ranges, and with `--apply` renames only booths still
  tagged as last year's spot (a booth already holding the plan's numbers just loses its tag). A name set this season
  is reported, never overwritten; a count that doesn't match, or a Cutco with no number, writes nothing for that
  show. Needs poppler (Homebrew). Hand-run; not scheduled. First run 2026-10-26 (actor `service:maricopa-booths`).
  Details and what the 2027 plans said: `docs/maricopa-booths.md`.
- `scripts/sheet-sync.mjs` — the Sheet -> board sync (stage 2 of the roadmap, live 2026-09-23). **Two books since
  2026-10-23** (Alan: "upload the Jan-May 2027 sheet"): the Sept-Feb and Jan-May schedules are separate Google Sheets
  that both carry January and February (config `sheets`). Each weekend is fed by one book only: until the January
  13 meeting the Sept-Feb book feeds through February and the Jan-May book from March 1; from that morning
  (`handover.on`) the Jan-May book feeds from January 1. Each book has its own baseline
  (`state/sheet-baseline-<key>.json`); the Jan-May book's January-February part stays as it was read on its first
  load (2026-10-23), so on handover morning only what the team changed in that book since then comes over: Alan
  settled the six shows the books disagreed on that day (Gold Canyon keeps J. Parker; Foss stays on the Arabian
  Horse Shows; Foss off Downtown Chandler Saturday; the Boat, RV & Outdoor Expo has no Thursday shift, J. Parker
  Friday-Sunday), and those stay as he set them. `state/sheet-baseline.json` is now every book's current part in one
  file (each entry tagged `book`, plus once each show no book feeds any more), kept for rsd-shift-picking's coverage
  agent. A run reads every book and writes all of them or none; a book with no baseline stops it (exit 5). **One show,
  one book**: a row matching a show another book feeds today is not linked (flagged; it links once that book lets go),
  and two books writing the same show in one run stops it (exit 6). A show a book stops feeding at the handover that no
  other book carries (Casa Grande Home & Backyard and Tri-State Home & Garden were Sept-Feb-only on 2026-10-23) is
  flagged once: nothing syncs it after that. The tick says "preview the Jan-May handover for the board" the day before
  `handover.on` (run `sheet-sync.mjs --date <handover>` dry and fix what it would stop on). On handover morning the
  shows coming in from the set-aside part are not counted by the drift guard. `--book <key>` runs one book alone. The first load
  (`--first-load <key>`, dry, then `--apply`; once) brought the Jan-May book's March-May rows on as 2027 Prospective
  shows **with no reps** (every name there was 2026's), days from the header marked estimated, column B/C "no
  dates / cancelled / declined / not allowed / territory" as Cancelled, column B Elite as Elite, and the
  `firstLoad.skip` rows (last year's copies of shows already on the board) left off; the cells it cleared are in
  `state/sheet-stale-<key>.json`, kept **by board show** (a rename on the Sheet does not set them loose), and read as
  empty while they still say the same thing. Once the Sheet says anything else in that cell (a blank included) the
  entry is used up, so a name the team writes over one, or types back after clearing it, comes over; an untouched one
  never does (a rep who re-picks the exact slot they had in 2026 only shows once the cell is cleared and typed again;
  each report lists the names still held back). A skipped row stays skipped if renamed or moved, and a new row that
  carries the names of a show gone from that weekend is held, not created (likely that show renamed past recognition).
  When a show was added on both the Sheet and the board, what they disagree on stays a conflict every run (before
  2026-10-23 the Sheet's value quietly won on the second run). Expect a stop when Matt and JP rebuild March-May for 2027:
  more than 40 shows changed at once is exit 3 (read the report, then `--force` by hand on the mini); their date and
  cost fixes on rows still carrying last year's dates are not counted as parser drift. Three-way:
  the Sheet now vs the Sheet at the last sync (the book's baseline, gitignored, 600) vs the board
  now. Carries shifts added/removed/re-staffed, shift rows, new events and event details; never status
  (VC's), never promoter contacts (edited on the board: the parser misreads spilled contact cells). VC
  wins: a rep added to a VC-dead show, or a date moved away from a VC booking, is held; an event deleted or
  moved on the Sheet is flagged, never deleted or duplicated. Board edits win ties (both changed = held,
  named in the report; both changed to the same thing, shift rows included, = settled). Two identical rows for one market on one day are one event (the extra row is reported,
  never added); a start date weeks away from the event's own banner-resolved days is a stale cell and is never
  copied, and a blank Start Date cell never blanks the board's; board dates marked `datesEstimated` are a placeholder
  the Sheet's real date replaces (and clears "est."); a row with no Start Date whose weekend and day columns the team left
  alone is never a date conflict with a show moved on the board (2026-12-18: Bluegrass on the Beach 2027 was listed every
  hour as "moved them to .." once the parser could read its old date cell), and its board dates stay protected; column C (`sheetStatus`) always carries, the board never edits
  it. Stops on parser drift (exit 2) or an oversized change set (exit 3). Dry unless `--apply`. `--apply`
  takes `state/sheet-sync.lock` first (a second run waits up to 3 minutes, then exits 4) and records its outcome
  in `sheet_syncs` for the page (best effort). With no VC pull (the button's and the hourly runs) a date moved on a
  show VC has a record for is held for the Wednesday run. `--tag` names the report `sheet-sync-<date>-<tag>`, so
  the Wednesday report the event check reads is never overwritten. `--via button|auto` makes the actor
  `service:sheet-sync:button` / `:auto` in the changelog and the record.
- **The board -> Sheet mirror** (stage 3, Alan 2026-10-27; `docs/stage-3-january.md` "The mirror"). Being built: until the
  April 28, 2027 cutover it writes only its own copies of the two books, never the team's. `scripts/lib/mirror-render.mjs` lays the
  board out in the Sheet's grammar over each book's weekends from `config.stage3.copiesFrom` (`mirrorFrom` is for the real books, from the cutover) to `stage3.mirror[].to` (a banner
  every weekend, "Weekend 01/15" in B; event row, "Booth #N" rows, "Shift N" rows; Mesa back to its A Row / B Row rows; every cell
  of a show in its tier's color, a "didn't work" name red). `scripts/sheet-mirror.mjs`: `compare` (no Google: renders over each
  book's tab from the Picking Feed's last pull and reads both with rsd-shift-picking's own parser and this repo's; every
  difference with its reason, `out/mirror/compare-<date>.md`), `setup-copies` (once: "Mirror copy · <book> · <tab>", ids in
  `state/mirror-copies.json`), `write` (render, self-check through this repo's parser, one batch from the first owned banner down,
  every cell and font color read back = success; cells typed in the copy since the last write are named; over 40 shows changed =
  exit 3; `state/sheet-mirror.lock`; `MIRROR-PAUSED` in the repo root), `status`. Google: `scripts/lib/sheets-api.mjs` (plain
  fetch, a code allow-list: reads the books and its copies, writes only its copies), key `~/.rsd/sheets-mirror.json` (600, the
  refresh token only) made once by Alan with `node scripts/authorize-sheets.mjs` (scope spreadsheets, the shared OAuth client in
  csp-autopilot; the Google Sheets API is on in its project 186079605388 since 2026-10-27). The copies exist and were first
  written 2026-10-27, read back. Not yet: scheduled runs (from March 16, after each hourly sync), the readers' comparison read from the copy,
  the April 28 switch onto the real books.
- `scripts/sync-requests.mjs` — the mini's half of the board's **Sync from the Sheet** button (the button left the page on
  2026-12-17, Coordinator mode above; the hourly sync below still runs; Plan mode, editors
  only; Alan, 2026-09-28: the team re-staffs on the Sheet and wants the board to show it now). launchd
  `com.allinalan.rsd-board-sync`, every 30 s: reads `sheet_syncs` for pending rows (idle = one read, no output),
  claims them all, runs `sheet-sync.mjs --apply --requests <ids>` once, and puts rows back to pending when the
  lock is busy or marks them failed when the sync died. With nothing pressed it is also **the hourly sync**
  (Alan, 2026-09-28): from config `sync.auto.from` (2026-10-15, the day after the third clean Wednesday), inside
  `sync.auto.hours` (7am-9pm Phoenix), when the last finished run of any kind is over `everyMinutes` (60) old. A
  run that stopped pauses it until a sync gets through; `from: null` turns it off. Kill switch: `PAUSED`
  (requests wait, not lost). Log: `logs/sync-requests.log`, one line per sync; an outage is logged once, and
  again when it clears. **What it says to Alan** (2026-11-13; before this a stopped sync told nobody while the
  page said "Alan has the report"): three alerts in `#rsd-alerts` through slackroom's node door
  (`~/ai-system/lib/slackroom/slackroom.js`, route `rsd.alerts`), each once: a sync it ran was stopped by a guard
  (why, in the guard's words, and that the hourly sync is paused; pressing Sync into the same stop is not a second
  alert); no sync has got through for `sync.watch.quietHours` (3) inside the hourly window while the hourly sync
  is on; a sync got through again. They carry no log path on purpose, so the mini's job watcher does not read a guard's
  stop as a broken job. Its memory is `state/sync-requests.watch.json` (600): what was said, and any alert Slack has
  not taken yet (offered again every `alertRetryMinutes`; still unsent after `failuresBeforeExit` tries, the run
  exits 1). **A blip is not an outage:** a board read that fails is tried once more after `retrySeconds`, and a
  run that cannot read the board exits 0 with its one log line until `failuresBeforeExit` (4) runs in a row have
  failed; from then on each exits 1 until it clears. The rules are pure functions (`watch`, `deliver`,
  `readTwice`) the tests drive with their own clock. `PAUSED` silences all of it.
- **Look it up** (Alan, 2026-11-25: "Create a way in plan mode to use AI/Search feature where I can say 'add NHRA to 2027
  Show shift board I believe its in the last week of February' It will then go look it up via AI web search and pull as
  much as info as it can to put onto the show shift schedule"; all his defaults the same day). Plan mode's Add event has a
  Look it up line (editors only): the words and the year (the one typed, else the season tab open) go into `show_lookups`.
  The same 30-second listener (`com.allinalan.rsd-board-sync`), after its own sync work, takes the oldest waiting press,
  one per run, and runs rsd-shift-picking's `lookup-show.js` (Claude with web search: the preflight's lookup, scope
  `find`, which first works out which event the words mean; its model and its money live there: **$10 a week**, apart
  from the $60 per meeting, and `data/.preflight-paused` there stops it). `scripts/lib/show-lookup.mjs` turns the findings
  into the form by the preflight's own rules on a blank show (`decideFields`, `decideAppDates`): a field only from the
  event's, promoter's or host city's page; a venue, address or promoter found only on a listing is named under the form,
  never put in it, and a listing's phone or e-mail is not passed on at all. **Dates**: the show's own page fills them
  (the show then shows "checked"); otherwise the days the words name go in, marked est.; a listing's dates are named
  beside them with a "Use these dates (est.)" button, never used by themselves (the 2026-11-13 rule). The pages it used
  go in Team notes. **A show already on that year's board** (`onBoard`: the found name by `nameScore` 0.5 or better, or a
  distinctive word typed; Alan's own example, NHRA Nationals, is on 2027 already) is offered instead: "Review an update" or "Open it".
  **Review an update** (Alan, 2026-11-26: "ask if we want to move the old event to the new date and update the info ...
  gives the evidence why we should update or shouldn't"; all his defaults; replaced "Fill its blank fields"): one row per
  difference between the card and the lookup (what the card says, what was found, the page, Update or Keep and why), each
  with its own tick, the recommended ones ticked; nothing changes until Update card. Fixed rules, no AI call (`lookPlan`):
  dates move only from the show's own page; estimated dates or an earlier lookup's give way to it; a VectorConnect number,
  dates someone set, and a value the card already has are Keep; the name is never ticked for you; a page that runs other
  weekdays than the booths says so; a show from the Google Sheet says its Sheet row stays put (the sync keeps a board-moved
  date and raises a conflict only if the Sheet then moves it); contacts are skipped when their read failed. A move goes
  through `saveShow` + `recomputeDates` (the names ride along by weekday) with the "checked" tag; with reps on it, a second
  press names how many. Fields through `patchEvent` with their research tags, team notes appended. The card is read back
  (a mismatch is a red toast), then Undo for 12 s puts back only what nobody changed since (`lookWrite` keeps the old
  values). **Leaving the page** no longer loses a lookup: opening the board brings back this person's last one still
  running, or done in the last hour and not used or cleared on that phone (`lookRestore`, `store.lookGone`). **Nothing writes a show by itself**: the
  coordinator checks the form and presses Add event, which saves the lookup's tags only while each field still holds what
  the lookup put there (a field someone typed in is theirs and is never overwritten). The page's half is the
  `show-lookup` block in index.html (its pure parts are tested); a row left running 15 minutes is marked failed, never run
  again by itself (it costs money); the listener's log has one line per lookup, no contacts or addresses; its trouble is
  said once in the log and on the row, never in the sync's alerts or exit code. Config `lookup` (on, timeoutMinutes 7,
  staleMinutes 15, maxDays 7). Tests: `tests/show-lookup.mjs` (in-process, also a run-all section). **Waits for one step
  of Alan's**: paste `supabase/show-lookups.sql` into the Supabase SQL editor once (until then the box tells the owner so,
  hides for the others, and the listener logs it once). Not yet tried against the live API or on an iPhone (2026-11-25:
  built in the workroom with the suites' fakes).
- **Picking through a weekend** (Alan, 2026-12-17: "for the January 13 meeting ... we're going to be picking up until the
  last week of May ... all they're seeing is the events that they're able to pick for that date range"; all his defaults).
  The top bar has a drop-down, "All weekends" or "Through May 28–30": every upcoming weekend on the board, every season
  tab, under month-and-year headings (a weekend in another tab's year says its year). Shows on later weekends leave the
  board, the tally, the counts in Filters, the weekend jump, Grid and Copy; a show with no date stays. Each phone sets its
  own; it is kept on that phone (`store.thru`, the Friday as an ISO date, so the August meeting's September-February
  window works across two tabs) and turns itself off once that weekend is over (`wkPast`'s rule: past its Monday). While it
  is on the drop-down is outlined, and the board ends with "N shows after the May 28–30 weekend are hidden" and Show every weekend.
  Not on Kiosk or Never; no database, SUNNY or routine change. The rules are the `pick-through` block in index.html
  (`thruKeeps`, `thruGone`, `thruOptions`, `thruShort`; tests/run-all.mjs runs it alone); phone-check turns it on and off
  at every size. Design: `docs/superpowers/specs/2026-12-17-picking-through-filter-design.md`. Checked on the live board
  read-only the same day (2027 through May 28: 52 weekends to 22, 1,132 open shifts to 444); not yet on an iPhone.
- **Open shifts first** (Alan, 2026-12-17: reps at the picking meeting must "clearly see which days and shifts are open behind
  each booth", nothing to learn coming from the Sheet, laptop first, phone second; five layouts compared, the rest his picks).
  Design and the options turned down: `docs/superpowers/specs/2026-12-17-open-shifts-first-design.md`.
  - **Grid opens first** (Cards one tap away; `store.sheetFirst` moved everyone over once, a later pick of Cards stays). Wide:
    one table a weekend, Show · Booth · Shift · the days (`wideTable`). 860px and under (`OWN`): one table a show, its own days
    only, a run past six days split in two (`ownTable`). One is drawn, never both. An open shift is a filled green box that says
    Open; a taken one is the plain name; a day the show doesn't run is blank. An opened show in Grid lists its details without
    the shifts again (`bodyHtml(e,true)`), except in Plan mode. "Date not confirmed" is on the show's line in Grid as on its card.
  - **The booth cost and the cost per shift are in sight on every show** (Alan, 2026-12-18: "Reps do look at cost really closely",
    then "total cost and cost/shift"; Grid had said nothing about cost to a rep). Their own line right under the name, for reps and
    in Coordinator mode alike: "$620  $103/shift if full  Last year's cost". The cost is the whole booth's, `/mo` or `/yr` when one cost covers a
    month's or a year's dates.
    **How the show's cell is set** (Alan, 2026-12-19: "looks very cramped here.. lets apply a cleaner visual"): one loud thing a line.
    The name is 15px; on the cost line only the prices are dark and heavy (13px), first and at the name's left edge so they read
    straight down the page; how sure the price is comes after them, quiet, and Mesa's shared price last (the part that may wrap). The
    parts are spaced, never joined with dots, so a wrapped line can't start with one. 4px under the name, 2px under the cost. The show
    column is 340px and the booth column 110px for reps too (they were Coordinator mode's). It cost 9% more page on a laptop and 4% on a
    phone (2027, live data); tighten the padding before the gaps if that has to come back. phone-check holds the order, the edge and the air.
    **The same calm everywhere else** (Alan, the same day: "take a look anywhere else ... where that might happen again"; every screen
    looked at as a rep and as a coordinator, 390 and 1366px). The block of CSS called "The calm pass" at the end of the styles:
    a label is never heavier than its value, groups are told apart by space, no two boxes or lines touch. Cards starts its line
    with Grid's own price line (`costTag`), then the fill so far, the record, and a coordinator's deadline and VC number, each group
    wrapping whole (a phone used to break the price into three narrow columns); open shifts there are spaced, day in bold. An opened
    show's shift boxes have their 6px gaps back (`td.slot`'s padding had been beaten by `table.shift td`), and a three-day show fits a
    phone. The kiosk table's mall names share a line, with the money lined up. Coordinator mode's pinned header is two rows on a
    laptop, not three. "SE" drops under its date when the column is narrow. The Never list reads down the page on a phone.
    **The cost per shift follows the charges** (rsd-shift-picking `lib/shift-cost.js` `countSlots`; change one, change the other):
    every filled shift is one share; at Mesa two different reps on one row's Friday or Sunday are half a share each ("$33 shared
    Fri/Sun"), one alone or anyone on a Saturday a whole one, each shift in the month of its own date. A shift still ahead counts as
    if it will fill, hence "if full" (a share grows with every shift left open); an empty one gone by never counts, so a show that
    has run is split over who worked it. Sharpening, set-up and no-shift days never count. Not in it: the overage, which is charged on its own.
    Cards says the same number, then what it comes to on the shifts filled so far. The rules are the `cost-tag` block (`costNum`,
    `shiftCost`, `costTag`; tests/run-all.mjs runs it alone), fed by `costForDate` / `costSlots`; phone-check looks for the line at
    every size. Checked read-only that day: equal to `countSlots` on all 84 shows of 2026 that had run with a cost and a rep. 
  - **Every price says how sure it is** (Alan, 2026-12-18: "label them as to whether they're confirmed ... or if they're estimated
    from last year, or just unconfirmed. Meaning, if it's zero, it just means that there hasn't been any announcement").
    `costState` in the `cost-tag` block, in Grid, Cards and the opened show; a show that has run or isn't happening has no label.
    - **Cost not announced yet**: blank, "?" or **$0**. A show that really is free is written Free.
    - **Confirmed cost**: VectorConnect has the show **Booked** at that price (`costSource: VC` and a Booked `vcStatus`), or a
      coordinator marked it. `costSource: VC` alone is not enough: our own Booking Request sends VC the board's price, and the
      event check reads it back.
    - **Last year's cost**: the price equals `lastYear.cost` (what it rolled in with), or is marked so.
    - **Unconfirmed cost**: a price with nothing behind it, one research or Look it up found included.
    `costMark` `{kind: confirmed | lastYear | unconfirmed, cost, by, at}` holds a mark. It counts only while the price is still
    `cost`, so a new price from anywhere (the board, the Sheet sync, research) starts over as unconfirmed with nothing else to
    update. Set in Coordinator mode, **This price is** beside Booth cost (`markCost`: this year's dates at the same price); by the
    event check on a Mesa weekend whose month VC has Booked at the board's price (the price itself is still never touched); and once
    on the 2027 shows loaded from last year's Sheets (`supabase/cost-labels.sql`, actor `service:cost-labels`, 129 counted).
    A price typed on the board goes through `saveCost` / `costSaves`: it is saved as unconfirmed, `costNum` moves with it (until
    that day it did not, so SUNNY and the event check kept the old number), `costSource` is cleared, later years get it as last
    year's, and it never lands on another date VC confirmed or a later year's confirmed price.
  - **The top bar**: the weekend drop-down, **Open only**, **Key**, **Traditional**, **My level**, Search & filters. All start
    off but the drop-down. They add up: My level Varsity + Key = the Key shows a Varsity rep can pick. The `levels` block holds the
    rules (tests/run-all.mjs runs it alone): **Key means Key and Elite** (Alan: "Elite events are considered key shows"; Elite
    alone is under Search & filters); Elite reps pick anything, Varsity pick Varsity, JV and Mesa and **never Elite**, JV pick JV
    and Mesa, Freshmen Mesa.
  - **Everyone sees every show.** My level is only for picking (Alan: "They should be able to see all the events"): off every time the
    board opens; which level it was is kept (`store.lvl`), that it was on is not. The end of the board says how many shows each
    filter hides, with a button that turns it off.
  - **Coordinator tools are drawn for coordinators only**: Plan mode, Never, an empty year's tab, booking status, the Open / Full
    chips, the season counts and the names row above a weekend ("Alan ×4", Plan mode only). `coord()` = a signed-in editor (or the seed
    preview); `.coord-only` hides the rest. Not a lock (RLS is). "Coordinator sign in" at the foot of the page is the way in.
    So is the board's address with `#signin` on the end (Alan, 2026-12-18: Matt was on `editors` and had never signed in on
    any device, so he saw the rep's board): it does what a tap on that link does (signed out, the sign-in box; an editor
    already signed in, Coordinator mode on), then drops `#signin` from the address (the `signin-link` block, `takeSigninLink`;
    any other hash is left alone). A texted link opens Safari, never the Home Screen icon, which keeps its own sign-in. A
    coordinator who says Coordinator mode is missing: check `auth.users` for their email first (no row = never signed in).
    A rep never reads "Booked" or "MF": only Prospective, "Not booked yet", Cancelled, Show full or Closed, in grey.
  - A tab saved in a year that is over is let go, and a phone with nothing saved opens on this year (it was always 2026).
- **Coordinator mode** (Alan, 2026-12-17: "Instead of plan mode, let's label it as coordinator mode ... remove the 'Sync from
  Sheet' button ... we need to be able to see ... who's working those events, right away, and filter it out quickly ... application
  deadline ... what the status is of that event, and what the record is"; all his defaults). Design:
  `docs/superpowers/specs/2026-12-17-coordinator-mode-design.md`.
  - **The name.** Plan mode is called Coordinator mode wherever a person reads it. The code still says `plan()`, `store.plan`,
    `#planMode`, `body.plan`, and older notes in this file still say Plan mode: they are the same thing.
  - **Sync from the Sheet is off the page** (the button, its status line, its "what it did" panel, and the page's reads of
    `sheet_syncs`). The mini's hourly sync (`scripts/sync-requests.mjs`) still runs until the April 28, 2027 cutover and still records
    each run in `sheet_syncs`; nothing on the page asks for a sync now. "Open the Sheet" stays. Look it up starts from the sign-in
    on its own (`lookupInit`; it used to ride on the sync's start).
  - **A facts line under every show** (`coordFacts`): Grid has the booking status, the application deadline, the record (best ever
    with its year, last year) and the VC number or "No VC #" (the cost is on the line above it, 2026-12-18); Cards keeps its own record and cost line and adds the
    deadline and VC number. A deadline is amber inside 30 days, red inside 7 and on the day, and red "Deadline passed" while a
    show isn't booked; a booked, full, cancelled or dead show says nothing about its deadline. The `coord-facts` block holds the
    rules (`needsAction`, `dueState`, `dueWarns`, `dueText`; tests/run-all.mjs runs it alone). The amber text is `--due-a`
    (5.1:1 on `--warn-bg`; `--warn` itself is 3.5:1 there). In Grid the show column is wider and the booth column narrower (for reps too since 2026-12-19).
  - **The top bar** in Coordinator mode adds **Needs action** (the five statuses waiting on a booking step, the tally's "Need
    action") and **Deadlines** (every show the line warns about), each with its count, and moves **All reps** and the booking
    status drop-down up from Search & filters (back again when it is switched off). My level is hidden and does not filter.
    Needs action and Deadlines filter only in Coordinator mode; the end of the board says how many shows they hide, with
    Show every show. Not on Kiosk or Never. tests/phone-check.mjs checks it at every size.
- **One name fills the row** (Alan, 2026-12-18: "There should be an ability to just fill in all the shifts versus having to go cell
  by cell"; all his defaults). Design: `docs/superpowers/specs/2026-12-18-fill-the-days-design.md`. In Coordinator mode a tap on an
  open shift opens the name box with every open day of **that row** lit, in the box and on the board; a name goes on all the lit
  days. Tap a day to leave it out, "Just Fri" for one, "All 3 days" to light them again. A row, not the show: a Mesa weekend is four
  rows and nobody works two on one day (on 2026-12-18 no rep was). Never offered: sharpening, set-up and no-shift days, a day
  somebody has, a day already gone (unless the one tapped is). A row with one open day and a cell with a name in it work as they
  did; "No shift" and taking someone off are still one day. It saves through `saveShow` (`set_booths`) as one change, built on a
  fresh read: a day taken meanwhile is skipped and named, never overwritten. Every other choice in the box (one day, no shift, take
  off, didn't work) is refused out loud when another screen has changed the show's rows or that spot since the box opened
  (`c.shape`, `c.rep` in `applyPick`): until that day it landed on whoever was there by then. Read back, then Undo for 12 s (only days nobody changed since). A rep already on another show, row or mall
  that day is filled in and called out ("Heads up: also at ..."), for one day as well; nothing is blocked and no tier is checked. The rules
  are the `fill-days` block (`fillDays`, `fillRow`, `unfillRow`, `clashes`, `fillSays`; `node tests/fill-days.mjs` runs them alone, also a
  run-all section); phone-check opens the box at every size, and
  `tests/picker-check.mjs` taps through all of it in a browser against a stand-in database (run it after any change to the name box). `saveBoothsSafe`'s `make` may answer null: nothing to write. A show
  read back from the database is put on the page with `source:'board'` (a sheet-sync row's own `source` would turn it read-only
  until the next load). Not yet tried on an iPhone.
- `scripts/event-check.mjs` — the Wednesday Event Check against the board, unattended: matches every
  staffed non-Mesa event to a VectorConnect My Events pull (`scripts/lib/match.mjs`: VC number first, then
  name + shared distinctive word + date gate, aliases/rejects in `config/event-check.json`, Queen Creek by
  exact date, placeholder 00092192 never books a date, duplicate-number audit) and writes vcStatus /
  vcNumber / status / dead back (past events: vcStatus and vcNumber only), **and the cost** (Alan, 2026-10-06: "Rule is
  to ALWAYS go off of VC"): a matched show's `cost` / `costNum` become VC's Event Cost in whole dollars, past or upcoming,
  with `costSource: VC` and the old figure in `costWas`. Not when VC has no cost yet, not when several board rows share
  one VC record, never Mesa. **Mesa** (Alan, 2026-10-14: "Mesa should be listed as an event"): VC keeps one Mesa
  record per calendar month, so each Mesa weekend gets that month's `vcNumber` / `vcStatus`, plus `vcMonths` (day
  ranges, each with its month's number) when the weekend runs into the next month; status, cost and reps are left
  alone and Mesa is still never judged or texted about. The report names the months VC does not show as Booked and the
  months with no record yet. SUNNY reads these to give a rep the number to tab a Mesa order under. From then on the Sheet sync leaves that cost alone (the Sheet's cost cell no longer carries
  and is never a conflict). More than `checkWrite.maxCostChanges` (80) differences in one run changes none and says so. Alan's global "not-worked" rulings
  (rsd-shift-picking data/event-rulings.json, `--rulings`) outrank VC: the show is dead on the board, VC's
  status is kept beside it, and the rep text uses the ruling's repReason. Refuses to write when the pull
  is too small (exit 4) or lacks the board's own VC numbers (exit 5). **Booked in VC, not on the board** (Alan,
  2026-10-26: the March 5-7 Maricopa show was Booked in VC, on no Sheet, and nothing noticed): every upcoming VC record
  whose status starts "Booked" that no board show of any year claims (by VC number, or the usual name-and-date match,
  staffed or not) is listed in `flags.bookedNotOnBoard`, and one the board has under the same name within 60 days on
  another weekend carries that show (`board`: a date to fix, not a show to add). Never listed: Mesa, the placeholder, a
  mall kiosk (the kiosks table), a record in config `vcOnlyOk` (by number or name pattern; the reps' own Service & Sales
  events by default), anything outside the division (config `division`, Alan 2026-10-26: Arizona, New Mexico and El
  Paso, by VC's state field; Mecum Kansas City and Laughlin NV are off). Both lists are in the report and in Alan's
  Wednesday text. It writes nothing. Writes `out/event-check/latest.json`
  (read by rsd-shift-picking's texts), the workbook and a summary under `out/reports/`.
- `scripts/fill-dates.mjs` — a show with no Start Date gets one (Alan, 2026-10-06), run by rsd-shift-picking's
  `run-event-check.sh` right after the event check (stage 3b). In order: the show's own day columns (the Sheet's weekend
  header, already on the board as booth dates), then VectorConnect's dates for its record, then a page online
  (`--research`, rsd-shift-picking's research-events.js; at most $3 a week there, each show looked up once). Since
  2026-11-13 only the show's own page fills a blank date (`confidence: "official"`, the rule `decideDates` holds a date
  move to): a date found only on a third-party listing is not written. The show stays blank and is listed in `unfound`
  with a `listing` and the question as its `why` (which listing, what it gives, that only the show's own page fills a
  date), so it is under "Questions" in the report and in the weekly note to Alan, which prints each `why`. Writes
  `startDate` / `endDate` with `startDateSource` (sheet-days | vc | web); a VC or web date also gets the usual `datesNote` /
  `datesSource` ("VC dates" / "checked" on the page). Never searched: golf and builder shows (`--skip-names`), Elite
  (`--skip-tiers`), a junk row name, an untouched rolled show more than 183 days out (below); those stay blank and are
  listed. The day columns are never touched and the Sheet is
  never written. More than `fillDates.maxAtOnce` (60) fills at once writes none (exit 5). Output
  `out/fill-dates/latest.json` and `out/reports/fill-dates-<date>.md`.
- `scripts/booking-sweep.mjs` — the board's half of the post-meeting booking sweep (2026-09-23), run by
  rsd-shift-picking's `run-booking-sweep.sh` (launchd com.rsd.bookingsweep, days 2-8 after a meeting) right after
  a fresh event check and the date research on every VC disagreement (below). Sorts every staffed upcoming show:
  request (VC has no record), email (VC: Prospective), question (a date disagreement still standing: with
  `--research`, whether the show's own page backs the board, so VC is the one to fix, or the lookup failed; board
  selling days inside VC's run are fine), hold, pending, excluded (Alan's direct shows, and any show whose tier is in
  the exclude file's excludeTiers: Elite since 2026-09-24, the team books those itself), and sponsored (a show under a sponsorship named in the
  exclude file, e.g. a market season Alan sponsors: never requested, emailed or asked about until its `until` date).
  Writes nothing since 2026-09-24 (dates are the research's job). Output `out/booking-sweep/latest.json` (600: it carries promoter contacts for VC's form) and a report.
  rsd-shift-picking turns it into Alan's approval batch, submits the requests in VC after his "approved", and marks
  each one `status: Booking Request Submitted` + `vcRequestedAt`. The event check keeps that status 14 days
  (`requestPendingDays`) while Olean works it.
- `scripts/board-research.mjs` + `scripts/lib/dates.mjs` — researching shows on the web (Alan, 2026-09-24), the
  board's half; rsd-shift-picking owns the Claude API calls (web search), the texts and the email. `targets`
  lists what to research (`--mode dates|full|mismatches`: every upcoming live non-Mesa show, or only the ones whose
  board days are not inside VC's run; `--skip-tiers Elite` leaves out, and counts, the tiers the team handles itself; `--skip-names golf,builder` the shows Alan
  spends no search money on, 2026-10-06; a show rolled forward (the board's roll, `rolledFrom`, or the sheet-sync
  roll-in, `createdBy service:sheet-sync:roll-in`) that nobody has touched since (dates still estimated,
  Prospective, no VC number, no reps) and that starts more than `research.rolledLaterDays` (183) out is left out and listed
  as `rolledLater`, Alan 2026-10-24: a roll must not spend the next meeting's research money or trip the 25-move limit;
  `rolledForLater()` in lib/dates.mjs, shared with fill-dates; `--through YYYY-MM-DD`, 2026-12-08, for the first pass
  and final check: only shows whose first selling day is on or before it, rolled-for-later off for that call; each
  target carries `series` = `<year>|<seriesKey(name)>` from `scripts/lib/series.mjs`, the rule board.mjs's Never list
  uses, the show's id when the name is only month and year words, plus `tier` and `start`, the first selling day, and
  `applyBySource` / `applyOpensSource` beside `applyBy` / `applyOpens`, 2026-12-16, Alan: "fix the deadline gap": where
  each application date came from, `sourceForExport` in lib/app-dates.mjs: null for a blank date, else `{ kind:
  'research' | 'manual' | 'rolled' }`, the page's `url` for a research date, `untagged: true` for a date saved before tags
  existed; additive only, so rsd-shift-picking's Show Research email lists every real deadline among the run's shows, the
  sure ones too, and leaves last year's estimate out);
  `apply` takes the findings and writes the board. Alan's date rule: the date
  the show's own page states for this edition wins (quote and URL kept). Since 2026-11-13 a date MOVE needs that page
  (`confidence: "official"`: the event's, the promoter's or the host city's): dates found only on a third-party listing
  never move a show. They are a question in the report and nothing is written, unless VC already disagrees with the
  board and the listing sits inside VC's run, which leaves it to the VC rule (`decideDates`, kind `question`). Nothing
  found online and VC disagrees = VC's dates,
  with `datesNote` on the board saying so; a failed lookup changes nothing; multi-week shows are never moved; more than
  25 moves at once moves none (exit 5), each listed in full in the result's `held`. Since 2026-12-08 (the first pass and
  final check; the booking sweep still only reports cancellations): the show's own page (`official`) saying this year's
  show is cancelled marks it Cancelled on the board when
  nobody is staffed (`cancelledWritten`; same fresh read, write, read-back and put-back as a move), and is a question with
  its reps when someone is (`cancelledAsk`; `apply --cancel-staffed <id,id,...>`, on Alan's word per show, writes only
  those ids and lists the reps' days as gone); "cancelled" from any other page is only a question; cancellations count
  with moves toward the 25 cap, and past it neither is written (both listed in `held`);
  not found with VC's run holding the board's is "Vector date only" (`vcOnlyRows`; a last-year guess becomes
  `datesSource.basis: 'vc'`, "Dates match Vector; no page found"); confirmed rows are in `confirmedRows`; a row deleted
  since the targets were made is listed in `gone`; an `appDatesOnly` result sets only application dates. Only
  `first-pass` and `final-check` leave a done mark. When the page backs the
  board and VC's run does not cover it (VC holds one day of two), the report says VC is the one to fix. Each show is
  looked up once (rsd-shift-picking keeps the findings and reuses them; `counts.reused` says how many). A move
  (`planMove`) keeps reps on days that still happen, carries a rep to the same weekday in the new run, and reports
  the reps whose day is gone (they get a text through Alan). Since 2026-10-27 (Bluegrass on the Beach 2027, moved
  2026-09-24, had Zach's Friday parked on a hidden column and his Mon SE dropped unreported): a day with no date whose
  label names a weekday ("3/1/2024", "Friday (SE)") is read as that day and moved like the rest; an SE day keeps its
  weekday beside the run (a Mon SE after Fri-Sun stays the Monday after), and one with nowhere to go is reported with
  its reps; a column that names no day stays as it was and is listed in the report ("Days a move could not date").
  The preflight (`--mode full`) also fills blanks and
  corrects venue/promoter/website/application from official pages; an existing contact, cost, address or
  indoor/outdoor answer is only reported, never overwritten. Every move writes `datesNote` (shown on the board as
  "checked" or "VC dates"), `datesSource`, `datesMoved`. Output `out/research/<label>-<date>.json` (600) and a
  report without contacts. Runs (2026-12-08): the show research's **first pass** (35 to 21 days before a meeting)
  and **final check** (10 to 1 days before), and the booking sweep's disagreements. They replaced the date research
  (7 days before) and the preflight (2 days before), which are retired. Show Research Manager's research drop starts
  each run (rsd-shift-picking); `board tick` only shows them: it lists `first-pass` from 35 through 21 days before and
  `final-check` from 10 through 1 days before, each until it has finished for that meeting. "Finished" is a file:
  `apply --apply` leaves `out/research/done/<run>-<meeting>-on-<date>.json` (state `writing`) the moment it starts
  writing the board and stamps it `done` at the end; the tick counts only `done`, for that run and meeting, whatever
  day it was written. So a run that never reached the board, or died while writing it, is due again and the next
  research drop in its window runs it. A mark that cannot be read stops the tick (loud). A dry apply leaves no mark;
  the retired labels leave none. To let a finished run go again, delete its file.
- Both run from rsd-shift-picking's Wednesday 08:00 job (`run-event-check.sh` there), which owns the VC
  login (Playwright + Keychain; this repo has no node_modules) and all texting. `scripts/lib/board-api.mjs`
  is their REST layer (same env file and changelog path as board.mjs).
- `deploy/tick.py` — the launchd entry point (`com.allinalan.rsd-board-tick`, 07:00 daily on the
  mini): keeps `settings.roster` in step with the rep master list (above), then decides what is due and notifies Alan.
  It does not run routines. `--dry`, `--status`. Wednesday is
  no longer "due" (the event check runs unattended); the first pass (35-21 days before a meeting, until it has
  finished), the final check (10-1 days before, the same) and the booking sweep (days 2-8 after) are marked `auto`
  (they run themselves from rsd-shift-picking: the research drop starts the two research runs), so they are logged
  ("due, runs itself: first pass (meeting ..., N days before; the research drop starts it)"), never a "go run it"
  notice. It reminds Alan to send the freshmen training sign-in
  sheet two days after a January/August meeting (Jan 20 / Aug 15 when none is set), and wakes Messages with a cheap
  read before texting (a cold Messages after the 2026-09-22 reboot timed out the 2026-09-23 notice). The Dec 28
  "add the Jan-May book" reminder is gone: the sync has followed both books since 2026-10-23.
- `install.sh` — preflight + both plists (the tick and the sync listener), disarmed by default; `--arm`, `--disarm`,
  `--check` act on both. The preflight also checks SheetJS and that `sheet_syncs` exists.
- `scripts/lib/is-main.mjs` — `isMain(import.meta.url)`: "is this file the script node was started with?", by real path.
  Every script that is both run and imported guards its `main()` with it (rule below).
- `tests/run-all.mjs` — CLI, launcher, Sheet-parser, matcher, sync and event-check tests against an in-memory fake database. Run before every commit.
  Each block is a `section()`: one that throws is a single named failure, the blocks after it still run, and the count
  always prints. `./install.sh --arm` refuses while this fails.
  It must also pass contained (the workroom runs every suite with no IP socket, 127.0.0.1 included, and holds a
  "needs network" failure against the change): a stand-in server listens through `listenLocal()` in
  `tests/helpers/local-server.cjs`, which falls back to a socket file and hands child processes `childEnv()`; give every
  child env `...childEnv()` and never `listen(0, '127.0.0.1')` directly (2026-12-02, Drop Shift was held by it).
- `tests/phone-check.mjs` — the page itself in a real browser at 375 and 390px (iPhones), 1000px and a 1366 x 768 laptop, every view (Cards, Grid,
  each season, Kiosk, Never), the filters panel, the top bar's switches, what a rep (not signed in) sees, and an opened card: no sideways scroll, nothing cut off at the edge, every
  button/tab/field at least 24x32px on a phone, no text under 11px, the Kiosk layout right for the width, no JS errors, and the
  name picker staying under its slot through a board redraw (2026-12-06: a redraw swapped the slot's button out, the old
  one measured 0,0, and the next letter typed threw the box into the top-left corner; `pickRelink()` in index.html). Blank
  config.js (the seed preview), every other site blocked but Google Fonts, so it never reads or writes the real board. Needs
  Playwright (found at ~/.local/share/playwright on the mini); exit 2 = couldn't run. `--shots` saves every view to
  out/phone-check/; `--only=1366` runs one size, so the four can run side by side. Run it after any change to the page's look. Not in run-all.mjs (that suite needs no browser). Added
  2026-11-21; its first run found the Grid's show names were 20px tap targets on a phone (now 36px, nothing moved).
- `docs/ROADMAP.md` — the staged plan to replace the Sheet by Fall 2027. `docs/stage-3-january.md` — stage 3, the
  April 28, 2027 meeting (Alan, 2026-12-24; January 13 is the dress rehearsal and the Sheet stays the record): what must be true first, by date, what the board still needs, the board → Sheet mirror, the parallel run, the
  cutover. `docs/HANDOFF.md` — go-live steps.
- `.claude/skills/` — the routines: `board-tick` (daily), `board-preflight` (the hand-run fallback for the show
  research's first pass and final check) and `board-booking-sweep` (hand-run fallback),
  `board-event-check`, `board-rollforward`. They lean on the account skills
  `vectorconnect-booking-request`, `event-check`, `vectorconnect-event-export`, `humanizer`.

## Data model (one table per collection; row = `{ id, data jsonb }`)

`events` — an event in a year. id `YYYY-<base>`; `base` is stable across years so `history/<base>`
follows the show. Fields the routines care about: `name, year, weekend (Friday ISO), startDate,
endDate, datesEstimated, datesNote, datesSource, datesMoved, status, vcNumber, vcStatus, tier, access, cityState, location, address,
setting, promoter, contact, phone, email, website, cost, costBasis, applyUrl, applyOpens, applyBy, applyOpensSource, applyBySource,
submissionNotes, notes,
booths[{label,days,dates,shifts[{label,slots[{rep,ft[],notWorked?}]}],rolledLabel?,rolledLabelYear?}], dead, skipNext, neverWork, flag`.
**Stage 3 fields (Alan 2026-10-27, docs/stage-3-january.md item 2).** `notWorked: true` on a slot is "didn't work" (what a red
name meant on the Sheet; the mirror will paint it red): set in Plan mode from the name picker on a day that has come with a
person on it, never an SE day ("<name> didn't work this day" / "worked it after all"), always through `set_slot`, which
refuses it on an empty or no-shift slot and drops it when a different person goes in. The Sheet sync never writes it and
keeps it on a show it rebuilds where the same person still sits (`keepNotWorked`). Board readers that count shifts worked
skip it (ALMA Stats, rsd-event-analyzer). `flag` ("MF" or empty, column A on the Sheet, meaning not written down yet) is a
tick beside Tier / Access / Booking in Plan mode and a pill on the card. `sheetStatus` (column C) stays what the sync carries
until April 28, 2027; that morning `board sheet-notes --apply` moves what is more than a status word into each show's team
notes, once, appended (`scripts/lib/sheet-notes.mjs`; dry before then, `--apply` refused before `config.stage3.cutover`).
On 2026-10-27 the dry run listed 24 such notes from January 15 on (and 160 plain status words).
`source` says what made the row (`board`, `sheet-sync`); the page treats every database row as a board show whatever it
says (until 2026-10-24 a `sheet-sync` row was read-only there: 166 shows, both 2027 Maricopa home shows among them).
`event_contacts` — promoter `contact, phone, email` per event id. **Public on purpose, not just to
people with the link**: the select policy is open, so anyone with the anon key in `config.js` can read
every row straight from the API, signed in or not, and follow changes over realtime (Alan's call,
2026-09-19: reps call promoters; re-confirmed 2026-10-02 with that scope in view). The Show Shift
Schedule Sheet carries the same columns and exports without sign-in from "Open the Sheet"; also known
and accepted. **Never in git**: the public seed stays stripped. Locking it is one policy line
(`using (is_editor())`, `supabase/schema.sql`; not `authenticated`, sign-ups are open); the page already
handles that (editors get contacts after sign-in, everyone else gets no rows). The
page's data layer and the CLI split those three fields out of every `events` write and merge them
back on read, so everything else treats them as event fields. `history` — results by year per show base (`{ name, years: { "2026": { cpo, orders, date, vc } } }`; the page's "last yr" on a 2027 show is `years["2026"]`). `board history fill --year 2026 --from <data.json>` puts a finished year in from the Event Analyzer's published file (on the mini `~/automations/rsd-event-analyzer/pages/data.json`): same VectorConnect number and dates, blanks only, dry unless `--apply`, everything else listed with why (`scripts/lib/history-fill.mjs`; run it in January, once that file has the year's last campaign). `settings/division` — name, short, code, roster, former (reps who left, kept so their old shifts resolve), rosterSyncedAt,
`meetings` (ISO dates of shift-picking meetings). `never_work` — shows we never work again,
keyed by series key. `kiosks` — the Kiosk Schedule: id `YYYY-<mall>` (base stable across seasons), `name, year,
cityState, status (Booked | Prospective | Cancelled), captain, cost (free text, "$7,038 ($230/day)"), startDate, endDate,
order (column), notes, shifts{ISO date: {rep, note?}}, lastYear{year, status, captain, cost, costNum, days}, rolledFrom`,
`costNum` (the season's cost as a number; the page sets both from what is typed). List rates (Alan, 2026-09-27 and
2026-11-17, the same weights as rsd-shift-picking `lib/mall-charge.js`) are worked out on the page, never stored:
every open day of the run is one shift, staffed or not; weekday 1, Saturday and Sunday 1.25, peak 1.5 (the last 14
days of the run, and Black Friday weekend). Price per point is the season cost over those points; each rate is that
times the weight, in cents. A closed day is left out. No freshman cap and no leftover spread: the page labels them
list rates before freshman caps. A mall with no season cost says "cost not set". `scripts/lib/kiosk-rates.mjs` is the
copy the tests hold to the page. `board kiosks` still also reports the older flat figure (`perDay`: before the season
is over, cost over the days not closed; once it is over, over the days worked, Sierra Vista 2025: $500 / 16 = $31.25). One shift
per day: `rep` is a roster name, two joined by " / " for a split day, or `__X__` for no shift (the mall is closed; `note`
says why, e.g. Christmas). `notWorked: true` marks a day one person was on and didn't work (2026-12-06: ALMA Stats sets it
when the rep says so; the page draws "didn't work" and offers "<name> didn't work this day" / "worked it after all" on a
past day with one person; picking the same person keeps it, another person clears it; never on a split or closed day). Open = a Booked mall's upcoming day with no rep; a Prospective mall has none. The page writes a
day by re-reading the row and sending the whole `shifts` map through `merge_doc` (shallow), so a concurrent edit to
another day survives. Its own table on purpose: nothing that reads `events` may ever see a mall. `coverage` — reps' shift
coverage requests (2026-10-22): `requester` and `cover` (board spellings), `slots[]` (`{kind: show, event, booth, shift, day, date}`
indexes into `booths[].shifts[].slots[]`, or `{kind: kiosk, event, date}`), `status` (new → waiting-approval → asking-requester →
asking-cover → done | partial | declined | cancelled | expired | refused), `why`, `code`, `moved`. Readable by everyone; a rep makes a
`new` row only through `coverage_request()` (schema.sql: on/requesters/roster/1-8 future shifts/no open request on a slot/3 open
per rep/30 an hour), called by SUNNY, or a drop (`kind: "drop"`, no cover, `partner` filled by the mini) through `drop_request_v2()` (2026-12-01, on the A3 footing since 2026-12-02); rsd-shift-picking's coverage agent (`coverage.js`, docs/shift-coverage.md there) moves
it on, texts both reps and moves the shift only after both reply YES. Who may ask is `settings/division.coverage` (`on`, `tiers`,
`requesters`), written only by that agent from the rep master list. `editors` — who may write. `changelog` — every write. `sheet_syncs` — a plain table (not
`{id, data}`): one row per Sync press or `--apply` sync run (`status` pending → running → done | stopped | failed,
`result` = counts and the changed/held/conflict lists, never contacts). Editors read and insert pending rows; only
the service key moves them on. `show_lookups` (2026-11-25, Look it up) — a plain table like it: `ask` (3-300
characters), `year`, `status` pending → running → done | failed | refused, `result` (the form's fields, the dates and
where they came from, what was left out, `onBoard`, the cost; can carry a promoter's contact from their own page, so
editors only). Editors read and ask, at most 3 open each; only the service key moves a row on. Also `supabase/show-lookups.sql`.
`charge_requests` (2026-12-05) — how a rep wants event charges taken, asked from SUNNY and applied by the mini's Shift Cost job (rsd-shift-picking). **Private**, unlike the tables above: row level security on, no policy, and no grant for anon or authenticated, so the published key cannot read it. Columns are the contract: `requester_name`, `principal` (`link:<sha256 hex>` of the rep's private Sunny link, the same fingerprint coverage uses), `scope` (`standing` or `one-off`), `style` (`Default`, `Full`, `Bonus`, `AfterBonus`), `board_event_id` (required for one-off, null for standing), `status` (`new`, `applied`, `refused`, `too-late`), `why`, `applied_at`. SUNNY inserts only through `charge_request_v2` and reads that principal's own rows through `charge_request_status_v2` (anon key plus `SUNNY_COVERAGE_SECRET`, checked the way `coverage_request_v2` checks it: 32 or more characters, sha256 matches an active `coverage_callers` row). The mini reads new rows and writes `status`, `why` and `applied_at` with the service key. No phone, no e-mail, no rep number. Not in realtime, not on the page, not in `board export`. Paste `supabase/charge-requests.sql` (also in schema.sql). The live `coverage_request(jsonb)` does not check a secret, and `coverage_callers` is not on the live database until this paste or the coverage v2 paste creates it; a hash already stored is left as it is.

## Rules that are easy to get wrong

- **A whole table is read page by page** (2026-12-24). Supabase hands out at most 1,000 rows at a time and says nothing about
  the rest; `events` had 942 rows that day and a new year rolls in about 400. Scripts read through `readAll` in
  `scripts/lib/pages.mjs` (board.mjs `rows` / `liveDocs`, board-api `rows`), the page through its own copy (the `read-all`
  block in index.html). Each page starts after the last id of the one before, and the server says how many rows are left; a
  read that stops short is an error ("the board has 1500 rows and only 1000 came back"), never a shorter list. A new read of
  a table goes through one of the two. `board changelog` refuses `--limit` over 1,000.

- **Text contrast is 4.5:1 or better everywhere** (WCAG AA; Alan, 2026-10-14). `--ink-3` (#685d4e light, #a39784 dark) and
  `--mute` were darkened to get there; grey text is never faded further with `opacity` (the old tab counts, stamp and legend
  were, and fell under 3:1). The one exception on purpose: a closed or cancelled show's card recedes. On a phone the season
  tabs, Cards/Grid and the Plan mode switch are 44px tall (Apple's minimum touch target).

- **The HIG pass (Alan, 2026-10-15) is the page's design system; the block of that name near the end of the CSS.**
  Type is the `--t-*` scale only (Apple's Dynamic Type at Large: 11, 12, 13, 15, 17, 22, 28px); nothing under 11px.
  Bricolage (`--f-disp`) is for titles and the big numbers only; everything else is `--f-body` (system-ui: SF Pro on an
  iPhone), numbers use `--f-num` with tabular figures, `--f-code` only for the sign-in code and the import box. Labels
  are sentence case; caps only on the small badges (tier, access, SE). On a touch screen every field is 16px
  (`pointer:coarse`), or iOS zooms the whole page when it is tapped and leaves it zoomed. The header pins only its
  last row (`.segrow`, plus `.modes` beside it on a wide screen): it sticks at a negative top that `syncTopH()`
  measures into `--stick`, and `--topH` is the part left in sight, which the Grid day row and the cards view's weekend
  headers pin under; put nothing below `.segrow`. Failures go through `toastErr()` (red, `role=alert`, 6 s), news
  through `toast()`. Motion uses the `--ease-*` / `--d-*` tokens; under reduced motion no animation runs, so nothing
  may wait on `animationend` without checking `RM` first.
- **Grid is one cell per day, read-only too** (Alan, 2026-10-27: "think of it like an Excel. I want to see Alec on all the
  days he's working"). A run of one name, of open days or of no-shift days is never merged into one spanning cell (it put
  the name in the first column only). The tests hold `gridCells` to it. **The weekend jump** (same day: a month jump still left
  7 phone screens of scrolling to Nov 20) sits in the pinned row beside the season tabs (`#wkJump`; `renderWeekJump`,
  `markWeekend`, `jumpToWeekend`, `stepWeekend`): ‹ › step one weekend, and the button between says the weekend in view and
  opens a native select (16px) of the season's weekends as filtered, under month headers, each with what its header says
  (open shifts, Full, past). A past weekend opens the "Earlier" fold first; jumps are instant. Hidden on Kiosk and Never.
- **Pinch zoom on a phone** (Alan, 2026-10-27: "pinching kinda like the sheets"). On a touch screen a pinch on the board zooms
  the board only: CSS `zoom` on `#board`, 55% to 150%, back to 100% when it ends near it, remembered per device (`store.zoom`;
  `applyZoom`, the pinch block after `stepWeekend`). The pinned row stays full size; not on Kiosk or Never; a computer keeps
  its browser zoom. Text can go under the 11px floor by the reader's choice. Two rules follow from it: every on-screen
  position read goes through `screenRect()` (WebKit, so every iPhone browser, has reported a zoomed box in the board's own
  px where Chrome reports it on screen; a hidden 100px probe says which, and the tests allow no other
  `getBoundingClientRect`), and a length inside the board that must match the screen (a sticky top under the pinned row,
  a margin that bleeds to the screen edge, a `vw` width) divides by `--bz`. Checked in Chrome both ways (its own rects and
  WebKit-style rects patched in); not yet on an iPhone (no Xcode on the MacBook).
- **A two-tap remove is armed in the page, never in the button** (`armed`, `arm()`, `isArmed()` in index.html; 10 s,
  "keep it" backs out). Any save redraws the board half a second later, and a button that kept its own "tap again" was
  reset by it, so the second tap only armed it again and nothing was removed (Park Place 2025, 2026-10-14; the show
  board's Remove, remove booth and shift-row x had the same flaw until the same day). On the show board the key carries
  what the booth or row holds as well as its place (`armKey`), so a row someone else removes meanwhile can't hand the
  "tap again" to the row that slides into its place, and the armed button is redrawn in place (`armRedraw`), not the
  board, which would drop what is half-typed in another field. A removed show is read back like a mall: a delete the
  database refuses comes back without an error.

- **The offline copy is view only, and nothing is queued offline** (2026-11-14). A pick or edit made with no signal is never
  kept to send later: it could land on a slot someone else took meanwhile, and `set_slot` would refuse it after the rep had
  walked away thinking they had it. A new collection the page reads joins `COPY_PARTS` and calls `gotLive('<part>')` where it
  is read (the tests hold the two together), or it is blank offline. A new file the page needs to start goes into `sw.js`'s
  lists (the tests check every outside script and stylesheet in index.html is kept).
- **`TODAY` in index.html is one Date that `rollDay()` moves on in place** (2026-12-05: a Home Screen app opened Friday and
  brought back Saturday still said Friday the 4th was today; iOS resumes the page, it never loads it again). Checked when
  the page is shown again and once a minute, then the board is redrawn, never while a field has focus. Read `TODAY` when
  drawing; never copy it (or `iso(TODAY)`) into a value set once at load.
- **Upcoming or past is the show's last day, `lastDay()` (lib/match.mjs), never the raw End Date cell** (2026-10-14).
  Its own selling days, then the End Date only when the Start Date sits within a week of them. Cells from another
  edition kept Pinetop-Lakeside (ran Sep 25-27, cells Oct 27) on JP's list weeks after it ran, and made Havasu Island
  Balloon 2027 (cells Jan 2026) count as over. The event check, the Sheet sync's VC-dead hold, the research targets
  and `board list --upcoming` use it; the check lists the cells it set aside in `flags.dateCellsOff` (the upcoming
  ones reach Alan's Wednesday report). rsd-shift-picking also never names a show whose dates have passed.
  To correct only the cells, patch them (`patchEvent`, lib/board-api.mjs): `board set <id> startDate=…` moves the
  whole show (re-dates every booth from its day names, resets the weekend and End Date, clears `datesNote`). All 13
  rows with stale cells were corrected that way on 2026-10-14 (changelog actor `service:date-cells-fix`).
- **Application dates and Submission Notes** (Alan, 2026-10-26; `scripts/lib/app-dates.mjs`, the page's `app-dates` block,
  `docs/application-dates.md`). `applyOpens` and `applyBy` (the deadline) each carry a source shown as a small tag under the
  date: Research (page, its words, the day checked), Manual (`by`, `at`: typed on the board or with `board set ... --by`), or
  rolled ("Taken from last year": a roll carries last year's dates a year on as an estimate, Alan's one change to the
  defaults). Research never changes a Manual date: a different finding is stored on its source as `found` and shown under it.
  Research takes a date only from the show's or promoter's own page, with its words, inside this edition (a deadline at most
  330 days, an opening at most 400 days before the show), so last year's date never passes as this year's. `submissionNotes`
  (350 characters) is what Cutco reads first in the Booking Request's Comments; `notes` is now the team's own and never goes
  to Cutco (label "Team notes (never sent to Cutco)"). The page and `board.mjs` load the lib's rules; the tests hold the page's
  copy to it. The Show Research switches (rsd-shift-picking `config/divisions/<id>.json` `showResearch`, The Block's rules)
  reach `board-research.mjs apply` as `--app-dates` and `--manual-wins`.
  **Next year's deadline** (2026-12-15, Alan: Start on The Sun's plan): under a passed deadline, a dashed
  "Next year's likely about <Mon D, YYYY> (estimate)" line (`nextYearLikely` in the lib and the block, `appNext`), in the
  read view and under the Plan-mode date field. Same day a year on (Feb 29 -> Feb 28), more years while still behind today.
  Display only: never saved, never a field's value, never sent or put in a Booking Request (the tests hold it).
  **Where each date came from, in the research runs' list** (2026-12-16, Alan: "fix the deadline gap"): `board-research.mjs
  targets` gives each show `applyBySource` and `applyOpensSource` (`sourceForExport`: the kind, the page for research,
  `untagged: true` for an untagged date; never the quote, who typed it, or a `found` flag). rsd-shift-picking's Show Research
  report reads them from the run's full list, so the final check's email names a deadline the first pass already put on the
  board (Pinal County Fair, Jan 10). `docs/application-dates.md`, "In the research runs' list".
- **A show's shifts and booths are saved so two screens never undo each other** (stage 3, 2026-10-27: two coordinators
  type at the January 13 meeting). The page saves one slot with `set_slot` (written only if the slot still holds what the
  page showed; otherwise nothing changes and the coordinator is told who has it) and any other change to `booths` (add or
  remove a booth or a shift row, a booth's name, the spot tag, a date move) with `set_booths`, built on a fresh read of the
  row and written only if `booths` hasn't moved since (`saveShow` and the `safe-saves` block in index.html,
  `supabase/schema.sql`). Never write a whole `booths` copied from the page through `merge_doc` again: that is how a pick
  made a second earlier on another screen was put back with no error. A routine that moves one person's shift uses
  `setSlot` in `scripts/lib/board-api.mjs` (the same function, with the routine as the changelog actor): rsd-shift-picking's
  coverage agent since 2026-10-27, and ALMA Stats since 2026-11-18 (actor `service:alma-stats`, ALMA's write gate #20: a rep's
  own tapped "What happened?" for a day they didn't work marks their place "didn't work" (set-up, cancelled, no shift; every
  filled place that day only when Vector shows nobody sold there) or moves it to the rep who covered; no approval, Alan gets
  the week's changes on Fridays in #rsd-stats; source allinalan/alma `src/pocket/shiftboard.js`). **A mall day** (2026-12-06,
plan 3 of the mall kiosk stats build, Alan's defaults) goes through `set_kiosk_day` (`supabase/kiosk-day.sql`, also in
schema.sql; `setKioskDay` in board-api): one day of one `kiosks` row, written only if that day is still exactly what was
read (rep, note, notWorked), never the whole `shifts` map. ALMA Stats uses it for a rep's own mall day: alone on it,
marked `notWorked`; on a split, their name taken off with a note saying who didn't work and why; covered, the teammate in
their place. Never `__X__` (a mall closed is Alan's to set). The page's own kiosk saves still send the whole map through
`merge_doc` after a fresh read. The Sheet sync, the research and roll-forward still write whole shows through
  `merge_doc` (they rebuild a show, not one slot; the sync stops on January 13).
- A shift is a slot with a `rep` that isn't empty or `__X__`. **SE days are never shifts.** Nor are set-up / tear-down
  days ("set-up" with a hyphen too) or a day column that names no day ("Tucson, AZ", "Service Events"): the page's
  `offDay()` / `notShift()`, the scripts' `isSE()` (2026-10-27). A day label is read for the weekday it names past
  the notes the Sheet adds ("Friday (SE)", "Wed (set-up", an old year's "1/26/2024"): the page's `dayOf()`. Before that,
  Grid hid those days and still counted them open.
- **Tier rules** (config/event-check.json `tierRules`, Alan 2026-09-24): every show named Maricopa is Elite, except the
  Maricopa County Fair. The Sheet sync creates new shows with the rule's tier, and the research runs and the booking
  sweep use `tierOf()` (lib/match.mjs), so the rule wins even over a wrong tag. Elite shows are never researched and
  never sent to Olean (rsd-shift-picking skipTiers / excludeTiers).
- **A Traditional show's level goes by its price a shift** (Alan, 2026-12-18: "Yes, use $150 rule"; the team policy says JV
  picks "under $150/shift, non-Key"): JV under $150, Varsity from $150, in the whole dollars the show says. Until then every
  Traditional show was JV, 109 of 385 upcoming ones at $150 or more. The price a shift is the whole cost over every shift the
  show has (`levelPer`), so a level moves when a price or the number of shifts does, not as shifts fill. No price yet, or no
  shifts: JV. Elite is Elite and Key is Varsity at any price. Worked out on the page, never stored: the `show-level` block
  (`levelOf`, `pickedLevel`; tests/run-all.mjs runs it alone), read by everything through `accOf`. **SUNNY has the same rule**
  (sunny-bot `lib/board.js showLevelOf`): change one, change the other, and run `npm run show-levels:test` there.
  A level someone picks (Access in Coordinator mode, or `board set ... access=`) wins and carries `accessBy` `{by, at}`;
  Automatic clears it. **A JV with no `accessBy` is not a pick:** rolls used to save the level they worked out (432 rows), and
  nobody had ever picked JV. Rolls now carry only a picked level (and Mesa's Freshmen).
  Not on this rule yet: who SUNNY offers a shift to in Ask the team, and the mini's check of who takes it (`minRankFor` in
  sunny-bot `lib/open-ask.js` and rsd-shift-picking `lib/coverage.js`: tier and the old `level` field; change both together).
- **Freshmen work Mesa Market Place and nothing else** (Alan, 2026-11-12). A show matching `mesaPattern` with no access set
  is Freshmen access on the page (`MESA_RE` / `accOf` in index.html, held to config by the tests), so "Freshmen" is in the
  access-level drop-down; an access someone picked still wins. Tier stays Traditional: rsd-shift-picking counts Mesa shifts
  as Traditional. Roll forward writes Freshmen on a rolled Mesa row.
- Same-year series (Queen Creek, Mesa) share name/promoter/cost/notes; shifts and status are per date.
- `notes` (the team's notes) and `submissionNotes` roll forward; only `submissionNotes` is read into VC booking-request
  Comments (since 2026-10-26). Don't overwrite either; append.
- Roll-forward holds back `skipNext`, `neverWork`, and Never-list series keys. Idempotent. On the board a year's own tab
  rolls it into the next ("Roll 2026 into 2027"); an empty tab offers rolling the year before into itself (Alan,
  2026-10-24: the button used to live only on the target tab, so 2026 looked impossible to roll).
- **Never work again is about the years after** (Alan, 2026-10-27). The card's button and `board never` add the show to
  `never_work` and leave the year it was marked in alone: status, `dead` and reps stay as they are, and the card then says
  it is on the Never list. Until that day both also marked every date of it that year Cancelled and dead, so Salt River
  Fields Spooktacular 2026, which Kendall worked, showed crossed off (put back to Booked the same day, actor
  `service:never-work-fix`). The list is what holds a show back from the roll; a row's `neverWork` is the older mark, and
  the scripts still skip a row that carries it. Not working this year's date either is a status change, made by hand.
- The routines never text the whole roster. Only staffed reps on events whose status changed.
- Set `BOARD_ACTOR=service:<routine>` so the changelog says who did what.
- **A script's "am I the one that was started?" check is `isMain(import.meta.url)`** (`scripts/lib/is-main.mjs`), never
  `import.meta.url === \`file://${process.argv[1]}\``. Node gives a module its real path and argv the path as typed, so
  through a link (a Mac's temp folder: `/var` is a link to `/private/var`) or a folder with a space the hand-made test is
  false and the script exits 0 having done and said nothing. From 2026-09-28 to 2026-10-06 that made the listener's
  tests fail on the mini (they passed on Linux, where the change was written), which is also why `install.sh --arm`
  would have refused. The tests refuse a hand-made comparison in `scripts/`.
- Never commit `~/.rsd/board.env` or a service key. The anon key in `config.js` is fine.
- **Editors sign in with an emailed code** (8 digits, one hour), typed into the board on the device
  being signed in; that device then stays signed in until "sign out", which is this device only. The
  link in the same email still works on the device that opens it. The Supabase "Magic link or OTP"
  template must carry `{{ .Token }}`, or the email is link-only and the code box has nothing to take.
  Why and how: `docs/HANDOFF.md` section 9. Never request a code for someone else's address to test it.
- **This repo is public.** No phone numbers, no promoter or rep e-mails, no contact fields in
  `seed/events.json`, nothing from `seed/private/`, no reports (`out/` is gitignored). The
  pre-commit hook enforces it; do not bypass it with `--no-verify`.
- **Nothing in this repo sends a text except `deploy/tick.py`**, rooted in `/usr/bin/python3`, and only
  to Alan. The event check's texts (JP's list, rep updates) are built and sent by rsd-shift-picking's
  approvals loop, after Alan's reply or the deadline printed in his preview. No Messages MCP tools.
- **E-mail to coordinators goes through the mailroom, never the chat Gmail connector.** The
  connector rewrote the board link into a Google redirect in the go-live e-mail (2026-09-20,
  `docs/HANDOFF.md` section 8). The sanctioned path is hand-run from a session on the mini: write
  the text to a file under `out/` (gitignored), then
  `/usr/bin/python3 ~/ai-system/lib/mailroom/gmail_send.py preview --to '<Name> <address>' --subject '...' --body-file out/<file>`
  (no network; prints recipients, the exact text, every link, a fingerprint). Show Alan every
  recipient and the exact text, wait for his go in a later message, then run the same command with
  `send` and `--confirm <fingerprint>`, and read the result: exit 0 means sent and the text stored
  in Sent is identical. Addresses come from `node scripts/board.mjs editors` or
  `seed/private/go-live.md` at run time; never write one into this repo. `./install.sh --check`
  says whether the mailroom is ready. Routines and the tick still never e-mail. The rule in full:
  `@~/ai-system/claude/shared/email-sending.md`.
- **The Sheet is still the truth (stage 1).** rsd-shift-picking, rsd-event-analyzer and three skills read it. Nothing here may retire, rename or restructure the Sheet. Read
  `docs/ROADMAP.md` before any change that touches another system. From the January 13, 2027 meeting the board is the
  truth and the Sheet a mirror the board writes (`docs/stage-3-january.md`; not built yet as of 2026-10-27).
- **SUNNY reads this board live (since 2026-10-03).** sunny-bot's `lib/board.js` reads `events`, `event_contacts` and
  `settings` with the public anon key on every rep question (10-minute cache). It depends on the event shape
  (`booths[].shifts[].slots[]`, `days`/`dates`, `status`, `vcNumber`, `costNum`, `costBasis`, `dead`, `cityState`). After
  changing any of those, run `node scripts/board-audit/test-board.js` in sunny-bot.
- **Re-syncing from the Sheet goes through `parse-sheet.mjs --verify` first.** A misparse is the
  silent failure here: it writes a wrong seed and everyone then trusts it. `--verify` differing on
  one or two events is the team editing the Sheet; differing on most of them is the parser having
  drifted. Rep names are stored as `settings.roster` spells them, not as the Sheet does.
- Headless `claude -p` on the mini cannot see the account skills the routines need, so roll-forward is
  still hand-run from the desktop app. The event check, the booking sweep and the show research no longer need them:
  they are scripts (above); `board-event-check`, `board-booking-sweep` and `board-preflight` are their hand-run
  fallbacks.
- **Board statuses** (index.html SORDER): Booked, Pending Promoter Acceptance, OK to Book - Need Contract, Pending
  Coordinator, Booking Request Submitted (2026-09-23: the sweep sent it, Olean has it; VC's "Request to Book" reads
  the same), Booking Request Needed, Prospective, Show Full, Cancelled.
- **A coverage request moves a shift on the board, never on the Sheet** (2026-10-22). rsd-shift-picking's coverage agent
  writes the slot (actor `service:coverage`) after both reps reply YES and emails rsdcoordinator2 the confirmed change; the
  coordinators change the Sheet as they always have, and the hourly sync then finds the two agreeing. Until they do, the board
  holding the cover and the Sheet still holding the requester is the sync's "board edited, Sheet unchanged" case: kept, not a
  conflict. The agent reads `state/sheet-baseline.json` a day later to see whether the Sheet caught up (since 2026-10-23
  that file is both books' current part combined, written by every sync, so a show in either book is found there; keep
  it an array of shows with their board `id`). SUNNY is the only caller of `coverage_request()`; nothing in this repo
  texts a rep about it.
- **A drop empties a shift on the board, never on the Sheet** (2026-12-01, SUNNY's Drop shift). `drop_request_v2(p,
  caller_secret)` (`supabase/drop-principal.sql`, also in schema.sql; 2026-12-02, finding A3 for drops) takes a drop only
  from an active `coverage_callers` row (SUNNY's secret) on behalf of a verified link (`p.principal = 'link:<sha256>'`,
  recorded as `principal` on the row, `via` = the caller); otherwise `{ok:false, code:'caller'|'principal'}` and nothing
  written. The old anonymous `drop_request(p)` (`supabase/drop-request.sql`) is closed to anon/authenticated there and
  nothing calls it; never grant it back. Either one makes a `new` coverage row with `kind: "drop"`, no cover, one shift,
  only while `settings/division.coverage.drop` is true (written by the mini, shipped off); the same lock and the same
  "already a request waiting" check as `coverage_request()`, so one shift never has a drop and a coverage ask open at once.
  rsd-shift-picking's coverage agent checks it (the show still Prospective, or the one other rep on that booth that day
  says YES by text), waits for Alan's approve, and writes `rep: ''` through `set_slot`; the row's `partner` is that other
  rep once they are texted. The page shows "Drop asked" (· "waiting on <partner>") under the name. **Not in the live
  database until Alan pastes `supabase/drop-principal.sql` into the SQL editor**, after coverage-principal.sql and its
  caller row (it stops with an error before them); `drop-request.sql` need not be pasted at all. SUNNY shows no Drop shift
  button until the mini publishes `drop: true`, and that config change waits for this and SUNNY's drop-v2 deploy.
- **Nothing here writes the team's Sheet** (Alan, 2026-09-23: VC status lives on the board now; the Sheet's
  Z/AA columns froze "as of 9/9"). The sync only reads it; the team keeps editing it until stage 3. The mirror
  (`scripts/sheet-mirror.mjs`) writes only its own copies until the April 28, 2027 cutover; `scripts/lib/sheets-api.mjs` refuses any
  other spreadsheet.
- `state/` and `out/` hold private data (the baselines can carry promoter contacts; reports and the stale-cell files
  name reps). Both are gitignored. Tests point `BOARD_STATE_DIR` / `BOARD_OUT_DIR` at temp dirs. The sync's files there:
  `sheet-baseline-sept-feb.json`, `sheet-baseline-jan-may.json` (each book's), `sheet-stale-jan-may.json` (last year's
  cells the first load did not carry) and `sheet-baseline.json` (the combined view). Losing a book's baseline stops the
  sync (exit 5). Do not re-run `--first-load` to "fix" it without Alan: it would link to the shows already on the board,
  but it would also treat every name on the tab at that moment as last year's and never carry it.

## Production

Mac mini, `~/automations/rsd-show-shift-board`, registry entry `rsd-show-shift-board`. Two launchd jobs:
`com.allinalan.rsd-board-tick` (07:00 daily, armed 2026-09-20) and `com.allinalan.rsd-board-sync` (every 30 s: the
Sync button, and the hourly sync from 2026-10-15).
The sync listener was armed 2026-10-06 11:34 (Alan's go the same morning) and proven through launchd a minute later:
it ran the press that had waited since 2026-10-03 (`docs/HANDOFF.md` section 10). It was built 2026-09-28 and sat
unarmed for eight days because `./install.sh --arm` was never run again on the mini and the registry had no entry
for the label, so nothing looked for it. `./install.sh --arm` loads both jobs; an armed listener runs every waiting
press at once, as a real Sheet -> board sync. `logs/sync-requests.log` is stamped in UTC (the tick's log is local).
Kill switch for both: a `PAUSED` file in the repo root, or `./install.sh --disarm`. Tick failures post to
`#rsd-alerts` through slackroom (`~/ai-system/lib/slackroom`, route `rsd.alerts`), which itself falls back to the
shared Slack alert webhook (Keychain `csp-slack-webhook`); the sync listener's go to its log and onto the
request, which the page shows, and since 2026-11-13 a stop, three quiet hours and the recovery are each one
alert in `#rsd-alerts` too (`scripts/sync-requests.mjs` above). **A due routine is one message in `#rsd-board` that names Alan** (route
`rsd.board`; Alan, 2026-10-07: channels, not texts to him). Only while that route is not live, or when Slack
refuses the post, it is the old pair: the alert channel and an iMessage to `BOARD_ALAN_IMESSAGE`, so a due routine
is never left unseen. `python3 deploy/tick.py --status` says which it is right now. After changing `deploy/tick.py` or a plist: run
`node tests/run-all.mjs`, `python3 deploy/tick.py --dry`, then `touch PAUSED; launchctl start
com.allinalan.rsd-board-tick; tail logs/tick.log; rm PAUSED`. If how a job starts changes, update
`install.sh`, this file and `~/ai-system/REGISTRY.yaml` in the same change.

`set_slot` took the didn't-work mark the same day (create or replace, its grants kept; 7 cases rolled back before and after).
`set_kiosk_day` went into the live database on 2026-12-06 (Alan's default 6 of plan 3: "once its tests pass") as SQL through the
Supabase connector's execute_sql, the same statements as `supabase/kiosk-day.sql`, after a rehearsal that rolled itself back
(service key: mark, stale read, split with note, gone, a mark on a split refused; the changelog named `service:alma-stats`;
afterwards no function, row or changelog line was left). Read back: the stored body's md5 equals the file's, security definer
with `search_path=public`, anon has no execute (and the anon key over REST gets "permission denied"), authenticated and the
service role do; a service-key call on Arrowhead 2026-11-27 with a stale `p_seen` answered `changed` and left the row and the
changelog as they were.
`set_slot` and `set_booths` went into the live database on 2026-10-27 as SQL (the Supabase connector's execute_sql, the
same statements as `supabase/schema.sql`), after 22 cases ran against them in a transaction that rolled itself back
(editor, service key and anon; nothing stayed), then again on the deployed functions, and a call over the REST API to an
id that does not exist (the service key answered "gone", the anon key "permission denied"). Supabase grants anon execute on
every new function in `public`; the schema takes it back for these two.
Hardening on 2026-11-21 (Alan's go, after a Supabase security-advisor pass): `merge_doc`, `is_editor`, `is_owner`,
`log_change` and `touch_updated_at` got `set search_path = public` (as `set_slot` already had), and `merge_doc` names the
changelog actor only for the service key, as `set_slot`/`set_booths` do (an editor's write is logged as their email whatever
they pass; the page never passes one, the mini's routines use the service key). Live as SQL through the connector, the
same statements as `supabase/schema.sql`, after a rehearsal that rolled itself back (service key + actor kept, editor +
made-up actor logged as their email, signed-in non-editor and anon refused 42501, grants unchanged), then the same calls
on the deployed functions (rolled back). The advisor's other warnings are by design: anon `coverage_request` (SUNNY),
the secret-keyed `relay_*` (ALMA), `rls_auto_enable` (an event trigger, not callable), `alma_relay` tables with no policy.

The `kiosks` table went into the live database on 2026-10-14: the same statements as `supabase/schema.sql`, run as SQL
(Supabase's migration tool hung on them), then the ten malls from `seed/kiosks.json` (the changelog names
`service:kiosk-setup`), and the same day the costs and costNum. The Supabase tool holds a `delete` for a confirmation a
cloud session cannot show, so `2025-park-place-mall` was left for Alan to remove on the board (Plan mode, 2025, the mall's
card, Remove) or in the SQL editor: `delete from kiosks where id = '2025-park-place-mall';`. Checked as anon the same day: reads all rows; an insert and `merge_doc` are refused. No job
reads or writes it; the tab shows once `main` carries it.

The full spec and clarifications log lives in the RSD Events Team Cowork project
(`claude/show-shift-board-spec.md`); a copy belongs in `docs/spec.md` once Alan brings it over.

## Coverage requests: a verified caller for a verified rep (2026-11-30, portfolio hardening finding A3)
`coverage_request(p)` was executable by anon and took the requester as free text. Its replacement,
`coverage_request_v2(p, caller_secret)`, records a request only when the sha256 of `caller_secret` (at least 32
characters) is an active row of `coverage_callers` (closed to every API role) and `p.principal` is
`link:<sha256 of the rep's link>` that SUNNY verified; the row keeps `via` = the caller (`sunny`) and `principal`. The
database cannot see links: it trusts the caller for "this link is this requester" (SUNNY refuses anything else first)
and records both. All of v1's rules are kept (switch, requesters, roster, 1-8 future shifts, no duplicate slot, 3 open
per requester, 30 an hour, the same advisory lock, so v1 and v2 never race each other). EXECUTE on v2 is anon only:
Supabase's default privileges also grant new functions to authenticated and service_role, so the file revokes those
first (found by executing it, 2026-11-30). Release order, each step read back first: 1. `supabase/coverage-principal.sql`;
2. Alan inserts the secret's HASH and sets `SUNNY_COVERAGE_SECRET` in Vercel; 3. SUNNY's v2 caller is deployed;
4. one real request read back; 5. `supabase/coverage-revoke-anon.sql`; 6. its read-back. Rollback keeps the
protection: `supabase/coverage-rollback-pause.sql` (caller row inactive) or `coverage-rollback-disable.sql` (v2 revoked),
never a re-grant of v1 to anon. Switching coverage off in settings alone does not stick: the mini's coverage tick
re-publishes `on` from rsd-shift-picking `data/coverage-config.json` every 15 minutes.
**Executed tests:** `bash supabase/tests/run-db-tests.sh` (Postgres 17; makes a throwaway socket-only cluster) builds a
mirror of the live project (roles, auth stubs, default privileges, event trigger, `schema.sql` as deployed), proves it
matches `supabase/tests/mirror/live-fingerprint.json` (read from the live catalog, read-only), then runs every release
step, SUNNY's exact call, concurrency races, the mini's query shapes and both rollbacks as the real roles. Refresh the
fingerprint from the live project with `supabase/tests/fingerprint.sql` (catalog only) when the live schema changes.
The mini's `coverage.js` reads `requester`, `cover`, `slots`, `via` as before (it ignores `principal`).

## Answering a coverage request in SUNNY (2026-12-08; no texts since 2026-12-10)
Alan, 2026-12-08: the rep asked to cover says yes or no **inside SUNNY**, and he hears about it in SUNNY. 2026-12-10: "I
don't want more texts going out": nobody is texted, and only a swap on an Elite show waits for his Approve. Two functions on
the A3 footing (SUNNY's caller secret + the verified link that acts), in `supabase/coverage-answers.sql` and `schema.sql`:
- `coverage_answer_v2(p {id, cover, principal, answer: yes|no|days, days: [slot indexes]}, caller_secret)` writes
  `answer: {kind, days, by, principal, at}` on the row. Refused: a drop; a cover name that is not the row's `cover`; the
  link that made the request (`principal` equal to the row's); a second answer; a row the mini has not marked
  `answerIn: "sunny"`; a row not in `asking-cover`. Every day picked is stored as a plain `yes`.
- `coverage_decide_v2(p {id, approver, principal, action: approve|decline}, caller_secret)` writes
  `decision: {action, by, principal, at}`. Only a name in `settings/division.coverage.approvers` (the mini publishes
  Alan's board spelling), only on an `answerIn: "sunny"` row in `waiting-approval` whose answer is yes or days, never
  from the requester's own link, never twice. Drops are approved in Slack.
- Neither one sets `status` or touches a shift: the mini reads `answer` / `decision` every minute and does the rest
  (`merge_doc` is a top-level merge, so its patches never overwrite them). EXECUTE is anon only (Supabase's default
  grant to authenticated and service_role is taken back). The mini adds `answerIn`, `approval` (needed | auto | approved
  | self), `approveWhy` (elite), `answerBy`, `approveBy` and `also` (where else the cover works that day) to the rows it
  marks, for SUNNY to show.
Release: after `coverage_callers` holds SUNNY's active row (live since 2026-12-06), paste `supabase/coverage-answers.sql`,
read back its grants (the file ends with the query), then deploy SUNNY, then merge the mini (it ships `"answerIn": "alan"`: only Alan's own requests, for his test swap), then
`"answerIn": "sunny"` in rsd-shift-picking `data/coverage-config.json`. Rollback: `"answerIn": "text"` there, or revoke anon's EXECUTE on both, or
`coverage-rollback-pause.sql`. Tested in `run-db-tests.sh` (ANSWER, DECIDE, ANSWER rollback: 51 checks).


## Asking the team in SUNNY: an open ask, first yes wins (2026-12-17)
Alan, 2026-12-17: a rep sends a shift "to everyone that's available to work the event ... Whoever taps 'Yes' first is the
one that gets it", only to reps whose tier may work that show (Key = Varsity and up). Then "All defaults". Design: sunny-bot
`docs/superpowers/specs/2026-12-17-open-coverage-design.md`. Two functions on the A3 footing, in `supabase/coverage-open.sql`
and `schema.sql`:
- `coverage_open_v1(p {requester, slots: [one], offered: [board spellings], principal}, caller_secret)` records a coverage
  row with `open: true`, `cover: ''` and `offered` (SUNNY works out who: the mini's cover list, the show's tier against each
  rep's, nobody at that show or mall that day). Refused: `settings/division.coverage.open` not on (code off); a requester not
  in `requesters`; an offered name not in `covers`, twice, or the requester (offered); more than one shift (input); an open
  request on the slot (slot); 8 open asks by that rep, or 30 rows an hour (limit). The shared `coverage_request` lock.
- `coverage_take_v1(p {id, taker, principal}, caller_secret)` locks the row (`for update`) and, only while it is an open ask
  in `new` or `asking-cover` with no cover, before its `answerBy` once the mini set one, from a name in `offered` and never
  the asker's own link, writes `cover` (the offered spelling), `answer: {kind: 'yes', days: all, by, principal, at}` (the
  shape `coverage_answer_v2` writes) and `takenAt`. A second yes gets code `taken` and "<first name> already took this one."
- Neither sets `status`: there is no new status. The mini picks an open row up like any request (`new` -> `asking-cover`),
  adopts the taker, checks them again and moves the shift with `set_slot`; Elite still waits for Alan's approve.
- The page's coverage map shows an open row as "Asked the team" (then "Taken by <taker>") instead of hiding a row with no cover.
Release: after SUNNY's caller row (live), paste `supabase/coverage-open.sql`, read back the grants (the file ends with the
query), then the mini (`"open": false`), SUNNY, and `"open": true` on Alan's word. Rollback: `"open": false`, or revoke
anon's EXECUTE on both, or `coverage-rollback-pause.sql`. Tested in `run-db-tests.sh` (OPEN, TAKE, OPEN rollback, and the
take race in `concurrency.sh` PHASE=open: four yeses at once, free and queued on a held row, exactly one taker each time).

**Save settings merges (2026-12-17).** The settings panel's Save used `.set()` on `settings/division`, which replaced the whole
document and wiped `coverage` (written only by the mini): Request coverage was off for everyone from 4:28 to 4:34pm that day,
and a save after 9pm would have left it off until 7am. It is now `.update()` (`merge_doc`, a top-level merge): the panel's
fields are written, everything else stays. Checked in the coverage-asks section of `tests/run-all.mjs`.

**The shared rep bar (Alan, 2026-12-09).** The board stays its own page (no merge with the Stat Audit / Picking pages). A small bar above
the masthead, `<nav class="sitebar">` in `index.html`, links the three rep pages: Shifts (this page, lit), My Stats
(`https://allinalan.github.io/rsd-events/`), Picking (`.../rsd-events/picking.html`). The same bar, order and labels, is injected into
those two pages by `rsd-shift-picking/deploy.js` (`navHtml`); change one, change the other. It is not sticky (the masthead pins its own last row, `--stick`) and
sits outside `.top`, so the Plan bar, name picker and offline bar are untouched. `sw.js` needs nothing: it only handles this board's own files, and the
other two pages are a different repo outside its scope. No address moves. Tests: the `shared rep bar` section of `tests/run-all.mjs`.
