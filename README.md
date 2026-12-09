# RSD Show Shift Board

Every Rising Sun Division show by weekend — open shifts, who's on, booking status, cost per
shift, best-ever and last-year results — with a plan mode for coordinators and a set of Claude Code
routines that keep it accurate. Reps read it on the web; only listed editors can change it.

**Live:** https://allinalan.github.io/rsd-show-shift-board/ *(after Pages is enabled)*

## Setup (about 20 minutes, once)

### 1. Supabase — the database
1. Create a free project at supabase.com. Region: US West.
2. SQL Editor → New query → paste all of `supabase/schema.sql` → Run.
   (The last statement makes `ahernandez@allinknifeguy.com` the first owner; change it if needed.)
3. Authentication → Providers → Email: keep **Email** on, turn **Confirm email** off (magic links
   still work; this just skips a second confirmation for new editors).
4. Authentication → URL Configuration → Site URL: `https://allinalan.github.io/rsd-show-shift-board/`
   and add the same to Redirect URLs.
   Then Authentication → Emails → Templates → "Magic link or OTP": paste
   `supabase/email-templates/magic-link-or-otp.html` as the body (subject in its header comment), so
   the email carries the sign-in code.
5. Project Settings → API: copy the **URL** and the **anon public** key into `config.js`.
   The **service_role** key goes into `~/.rsd/board.env` (mode 600) on the Mac mini only — never
   into the repo, a chat or a log.

### 2. Load the data
```
node scripts/board.mjs seed
node scripts/board.mjs editors add matt@example.com --name Matt
node scripts/board.mjs editors add jp@example.com --name JP
node scripts/board.mjs settings set 'meetings:=["2027-01-15","2027-05-01","2027-08-14"]'
```

### 3. GitHub Pages
Settings → Pages → Deploy from branch `main`, folder `/ (root)`. The page is live a minute later.

### 4. The Mac mini
The production checkout is `~/automations/rsd-show-shift-board`. `./install.sh` runs the preflight
and writes the two launchd jobs disarmed; `./install.sh --arm` loads them. Full go-live steps:
`docs/HANDOFF.md`. Every morning at 7:00 `deploy/tick.py` asks the board what's due and, if
something is, tells Alan on Slack and iMessage what to say to Claude. It does not run routines by
itself yet (`docs/ROADMAP.md`, stage 2). Every 30 seconds `scripts/sync-requests.mjs` checks whether
an editor pressed **Sync from the Sheet** on the board and, if so, runs the Sheet -> board sync; from
October 15, 2026 it also runs that sync by itself every hour, 7am-9pm (`docs/HANDOFF.md` section 10).
The same job answers **Look it up** in plan mode's Add event (2026-11-25): type a show the way you'd
say it ("NHRA 2027, last week of February"), and a minute or two later the form is filled from the
show's own web pages for you to check and add (rsd-shift-picking's `lookup-show.js`, $10 a week).

## How it runs

| when | routine | what |
|---|---|---|
| 7 days before a shift-picking meeting (tried again each morning through 3 days before, until it has reached the board) | runs itself (rsd-shift-picking `run-preflight.sh`) | the date research: every upcoming show's dates checked on the web, the board corrected, reps whose days moved texted after Alan approves |
| 2 days before a shift-picking meeting (tried again each morning through the meeting day, until it has reached the board) | runs itself (rsd-shift-picking `run-preflight.sh`); `board-preflight` is the hand-run fallback | the preflight: dates, venue, address, promoter, indoor/outdoor, cost, application link; the report to Alan and the coordinators |
| the meeting | you | coordinators enter picks in plan mode; the page updates live for everyone |
| 2-8 days after | runs itself (rsd-shift-picking `run-booking-sweep.sh`); `board-booking-sweep` is the hand-run fallback | VC booking requests for staffed shows VC does not have, the Prospective list to Olean, board dates that disagree with VC researched first; Alan approves by text |
| every Wednesday | runs itself (rsd-shift-picking's Wednesday job); `board-event-check` is the hand-run fallback | refresh every VC status onto the board; texts to staffed reps whose show changed, after Alan approves |
| year end | `board-rollforward` | next year's board from this year's, minus the Never list and skip-next-year |

Meeting dates live in plan mode → Division settings.

## Kiosk Schedule

The **Kiosk Schedule** tab (next to the years) is the holiday mall kiosks: dates down the side, one
column per mall, **one shift per mall per day**. On a phone it is a list of days instead, each with
the malls and who is on them, so nothing scrolls sideways. During the season it opens on today (the
days already gone fold into one line), and a rep taps their name to see their own days. Two names on a day is a split day (the mall sheet's
Rep #2). A Prospective mall isn't signed yet, so its empty days are not open shifts; switch it to
Booked in plan mode once the lease is signed. Under each mall: its captain, its season cost, and the list rates before freshman caps (weekday, weekend, and peak price per shift, from the season cost, the run, and which days are closed). In plan mode, click a day to put
a rep on it, split it or mark the mall closed (Christmas is closed already; a closed day raises the
rates); **+ Assign a captain** in a mall's header picks its captain; click a mall's name to
rename it or set its cost, dates and notes; **+ Add a mall** adds one, and an empty season offers to
roll last season's malls forward. 2025 is last year's mall sheet as it was worked. The malls live in their own
`kiosks` table, so nothing that reads the show board (the event check, the booking sweep, SUNNY)
ever sees them. `node scripts/board.mjs kiosks` lists them.

## Editing

Plan mode → your email → type in the code from the email (no password). That device stays signed
in until you sign out. The link in the same email works too, on the device that opens it. On an
iPhone, add the board to the Home Screen first (Share → Add to Home Screen) and sign in inside the
icon: Safari forgets a sign-in after a week away, the icon doesn't. If your email isn't on the
editor list you'll be told. Owners add editors in the SQL editor or with
`node scripts/board.mjs editors add`.

## What is private
The repo is public, so promoter contact names, phones and e-mails are never committed: they live
in the `event_contacts` table and in `seed/private/` on the mini. They are not secret, though: anyone
can read them, through the page or straight from the database API with the public key in `config.js`,
because reps need to call promoters (Alan's call, re-confirmed 2026-10-02 with that in view). Only
editors can change them. `scripts/check-public.mjs` (the pre-commit hook) refuses a commit that would
publish one.

**Charge changes are private.** A rep can tell SUNNY how event charges should be taken (a standing
choice, or one show). That lives in `charge_requests`, which has row level security and no policy,
and the published key cannot read it. SUNNY files a row through `charge_request_v2` with
`SUNNY_COVERAGE_SECRET` and the rep's link fingerprint (`link:` plus its sha256); the Mac mini's
Shift Cost job reads the new rows with the service key and writes the result back. The page does
not show them. Paste `supabase/charge-requests.sql` into the SQL editor once. If `coverage_callers`
does not already have the sunny row from coverage requests, add the sha256 of that same secret
there (the statement is commented at the top of the file). Do not put the secret itself in the repo.

## Backups
`node scripts/board.mjs export` dumps every table to `backups/<date>/`. Do it before a roll-forward.

## Development
`node tests/run-all.mjs` before every commit. Nothing to build. `python3 -m http.server` (or any static server) in the repo root, open
`index.html`. With `config.js` blank it shows `seed/` read-only, which is enough to work on layout.
After a change to how the page looks, `node tests/phone-check.mjs` (a real browser at iPhone sizes; needs Playwright).
