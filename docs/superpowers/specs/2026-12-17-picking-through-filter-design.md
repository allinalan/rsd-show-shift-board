# Picking through a weekend: a date filter for shift-picking meetings

Alan, 2026-12-17 (all his defaults the same day).

## Why

At a shift-picking meeting the team says how far ahead it is picking ("up to the last week of May" at the January 13
meeting). Today the board shows the whole season, so reps scroll past shows they cannot pick yet. Each person should be able
to say "through the May 28 weekend" and see only the shows they can pick now.

## Goals

- One drop-down in Filters: "Through: any weekend" or a weekend ("Through May 28–30").
- The board, the open-shift tally, the Open/Full/Closed and other counts in Filters, the weekend jump, Grid and the copied
  staffing summary all follow it.
- Each phone sets its own. Remembered on that phone (survives the Home Screen app reloading mid-meeting) and turned off by
  itself once the picked weekend has passed.
- Hard to miss while on: the Filters button's number counts it, a "Through May 28 ✕" tag shows beside the Filters button
  (a phone folds the Filters panel), and the board ends with a line naming how many shows are hidden and a "Show everything"
  button.

## Non-goals

- No coordinator-set window for everybody, no database field, no change to SUNNY, the Picking page or any routine.
- No "from" date: weekends already over stay folded under "Earlier in <year>" as now.
- Not on the Kiosk or Never tabs.

## Anti-goals

- A filter that hides shows without saying so (Alan: silent failures are bugs).
- A stale filter left on for weeks, hiding shows long after the meeting.

## Approaches considered

1. **A drop-down of weekends (picked).** The board is laid out by weekend and "last week of May" is a weekend; one tap, no
   wrong day.
2. A calendar date box. Any day can be typed, so a Wednesday has to be turned into "which weekend is that"; more taps.
3. A coordinator sets the window once in Division settings for everybody. Needs a settings field, and changes who controls
   it; not what Alan described.

## Rules

- A show is in when the weekend it is filed under (the Friday the board groups it by) is on or before the weekend picked.
- A show with no date yet stays on the board (under "No date yet"): nobody can say it is after the window.
- The choice is an absolute date, not tied to a season tab: the August meeting picks September through February across the
  2026 and 2027 tabs. The list offers every upcoming weekend on the board, every tab, under month-and-year headings.
- "Passed" is the board's own rule for a weekend (`wkPast`: past once its Monday is over).

## Left to the builder

Placement and styling inside the existing Filters panel and controls row; the pure functions live in a marked block of
index.html (`pick-through`) so tests/run-all.mjs can run them alone. The tag was first sketched in the pinned row beside the
weekend arrows; a 375px phone has no room there, so it sits beside the Filters button instead.
