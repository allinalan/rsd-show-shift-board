# Coordinator mode: what a coordinator sees on the board

Alan, 2026-12-17: "Instead of plan mode, let's label it as coordinator mode. Let's remove the 'Sync from Sheet' button
because ... we're just going to be operating out of this new event schedule ... we don't want to do a drastic change where
... our brain is trying to figure out two different views. But ... we need to be able to see the important things, like who's
working those events, right away, and filter it out quickly too, just like what the reps do. Any relevant information, like
application deadline ... what the status is of that event, and what the record is." He took all the defaults the same day.

## Why

Measured on the live board the same day (397 upcoming 2027 shows): 14 carry a deadline, 4 still ahead (2 before January
31), 10 passed and 6 of those still not booked; 331 are Prospective, 40 Booked, 6 waiting on a booking step. In Plan mode
the line under a show said its level, city, best and status; the deadline, last year, cost and VC number only showed once
the show was opened, the status filter was two taps away inside Search & filters, and there was no deadline filter at all.

## Approaches

| | What | Why not |
|---|---|---|
| **1 A facts line under each show** (picked) | The same Grid and Cards, plus one line of coordinator facts and two quick filters | |
| 2 Extra columns | Status, deadline, record as columns in Grid | squeezes the day columns on a laptop; nothing for Cards or a phone |
| 3 A separate coordinator list | One row per show, sortable | the "two different views" Alan said no to |

## What Alan decided (all defaults)

1. **Plan mode is called Coordinator mode** everywhere a person reads it. (The code keeps `plan()` and `store.plan`, so a
   phone that had it on keeps it on.)
2. **Sync from the Sheet is gone from the page**: the button, its status line and its "what it did" panel. The mini's hourly
   sync keeps running until the January 13 cutover as planned, and the `sheet_syncs` table stays (the mini writes its runs
   there). "Open the Sheet" stays.
3. **A facts line under every show** in Coordinator mode, Grid and Cards: the booking status, the application deadline, the
   record (best ever and last year), the cost, and the VC number or "No VC #".
4. **Deadlines warn**: amber inside 30 days, red inside 7 (and on the day). A passed deadline on a show that isn't booked is
   red, "Deadline passed". A booked or cancelled show says nothing about its deadline.
5. **Quick filters in the top bar** in Coordinator mode: Needs action (the five statuses waiting on a booking step, the
   tally's "Need action"), Deadlines (every show the line warns about), All reps and Any status (the two drop-downs that
   were inside Search & filters). They stack with Open only, Key, Traditional and the weekend drop-down.
6. **My level is hidden in Coordinator mode** (a rep's picking tool), and does not filter while it is on.
7. Reps see no change. The names row above each weekend stays as it was.

## My calls

- "The record" is the sales record: best ever (with its year) and last year, the numbers the card already had.
- Needs action and Deadlines do nothing outside Coordinator mode, and while either hides shows the end of the board says how
  many, with a button to show them (the board's rule for every top-bar filter).
- On a phone the facts line wraps under the show's name like the line above it; the quick bar wraps as it already does.
- The deadline rules are one block the tests run by themselves (`coord-facts`), like `levels` and `pick-through`.

## Unchanged

The data, the database, saving, the mini's jobs and the sync itself, SUNNY, the rep view, Kiosk and Never.
