# Application dates and Submission Notes

Alan, 2026-10-26: "When it submits booking requests from the show shift board it can read submission notes so it can put
it in the comments section. We should also have a section labeled Application Deadline so CUTCO knows when the application
deadline is, the research agent SHOULD look into that as well. We also need a section called Application Opens ... If we
manually override it from the research there should be a small comment on there so we know whether it's from the research
agent or manual input." His answers to the questions were all defaults, except that dates roll forward as an estimate.

## On the board

Each show, in "Promoter, cost & VC details" (edited in Plan mode, read-only for reps), under the vendor application link:

| Shown as | Field | Notes |
|---|---|---|
| Application opens | `applyOpens` (YYYY-MM-DD) + `applyOpensSource` | |
| Application deadline | `applyBy` (YYYY-MM-DD) + `applyBySource` | "— passed" once it is behind us, and next year's guess under it (below) |
| Submission notes for Cutco | `submissionNotes` | 350 characters at most, with a counter |
| Team notes (never sent to Cutco) | `notes` | was "Notes for the booking request" until 2026-10-26 |

All of these are readable by anyone with the board's link and through the public API, like every other show field, and
SUNNY can read them. Nothing private goes in them. Quick add takes all four. Same-year series (Queen Creek, Mesa) share
them; an edit to Submission Notes also flows into later-year copies of the show.

The tag under each date (`scripts/lib/app-dates.mjs`, the page's `app-dates` block):

- `Research · fairtest.org · checked Oct 26`, with the page linked and the words it states the date in, below it;
- `Manual · Matt Foss · Oct 20` (the editors list's name; a `board set` gives it with `--by`);
- `Taken from last year` (dashed, an estimate): a roll carried last year's date a year on. Research replaces it once this
  year's is posted. An estimate nobody confirms keeps the date it really came from, so it never drifts; more than three
  years old, it is dropped;
- under a Manual date, in amber: `Research found Nov 15 on fairtest.org, your date kept`.

A date with no tag (typed before tags existed) counts as Manual: a person's, never overwritten.

**Next year's deadline, a guess** (Alan, 2026-12-15, to The Sun: passed deadlines "give us an indicator on when next
year's deadlines are! In the show shift board make sure that is indicated"; he said Start to the plan). Under a deadline
that has passed, whatever its tag, one more dashed line: `Next year's likely about Nov 1, 2027 (estimate)`. It is the same
day a year on (Feb 29 -> Feb 28), more years while that is still behind today, and a rolled date counts from the date it
really came from. `nextYearLikely` in the lib, the same in the page's block; `appNext` draws it. It shows in the read view
and under the date field in Plan mode (a line under the field; the field still holds the saved date). Display only: never
saved, never a field's value, never in quick add or a roll, never sent, never in a Booking Request (the sweep reads
`applyBy` itself). The tests hold all of that, and the opens date gets no guess.

## Research (the preflight, and the booking sweep's research step)

rsd-shift-picking's research asks for both dates with the page's own words (`docs/research-runs.md` there).
`board-research.mjs apply --mode full` decides (`decideAppDates`): only an official page, a real date, the words, and a
date that fits THIS edition (before the show's last day; a deadline at most 330 days and an opening at most 400 days before
its first). Then: a blank, an estimate or an earlier research date takes the finding (tagged Research); a Manual date is
kept and the finding is flagged on it (`--manual-wins off` would let research replace it); no page states it = left as it
is and listed as not posted yet; a failed lookup changes nothing. The report has a section for each. Elite and golf/builder
shows are not researched, the rolled-later window applies, and the 25-date-move guard is unchanged.

## In the research runs' list (2026-12-16)

Alan, 2026-12-16: "fix the deadline gap". The Show Research email (rsd-shift-picking) listed only the deadlines its own run
found. At the final check a deadline the first pass had already put on the board is not found again, and a show already
sure is not looked up at all, so the most urgent one (Pinal County Fair, Jan 10) would have been left out. The report now
lists every real deadline among all the run's shows, so it has to know where each date on the board came from.

`board-research.mjs targets` (the list each research run starts from) gives every show two more fields, beside `applyBy`
and `applyOpens` (`sourceForExport` in `scripts/lib/app-dates.mjs`):

| `applyBySource` / `applyOpensSource` | Means |
|---|---|
| `null` | the date is blank, or not a date |
| `{ "kind": "research", "url": "https://..." }` | a page states it (`url` only when it is a web address) |
| `{ "kind": "manual" }` | a person typed it |
| `{ "kind": "rolled" }` | last year's date moved a year on: an estimate |
| `{ "kind": "manual", "untagged": true }` | no tag at all: saved before tags existed (2026-10-26) |

Never the page's words, who typed a date or when, or a research finding flagged on a typed date. Additive only: every
field the list had is still there, in the same order and count (the tests hold it). The report lists research and manual
dates, leaves rolled ones out, and leaves an untagged one out too, naming it: before 2026-10-26 a research session's
`board set` could also write a deadline, so an untagged date cannot be told from a typed one. On 2026-12-16 the January 13
meeting's 349 shows had 14 deadlines and 3 opening dates, all tagged Research; none manual, rolled or untagged.

## The Booking Request

rsd-shift-picking's `lib/booking-sweep.js`: Comments = Submission Notes, then "Application opens: ... · Deadline: ...",
then the sweep's caveats, whole; over VC's 500 the request is held, never cut. VC's form has no field of its own for either
date (read 2026-10-26). `docs/booking-sweep.md` there.
