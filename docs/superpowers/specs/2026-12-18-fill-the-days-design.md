# Fill the days: one name, every open day

Approved by Alan 2026-12-18 ("All defaults"). A small change to one page.

**Why.** At a picking meeting a rep says "I'll take Mesa that weekend" and the coordinator had to put the name in one cell at
a time (Alan: "There should be an ability to just fill in all the shifts versus having to go cell by cell"). The next meeting
is January 13, 2027.

**What the board says about picks** (read 2026-12-18): outside Mesa a rep on a row of two or more days had every day of it 106
of 132 times; Mesa 2027, 17 of 27. Nobody is on two rows of one show on the same day. So "all the shifts" is every day of one
row: a Mesa weekend is four rows (A and B Row, two shifts each), and one person works one of them.

**What it does (Coordinator mode, the name box on a show's open shift)**
- The box lists the row's open days, all lit, and the cells light up on the board. Tap a day to leave it out. "Just Fri" keeps
  only the day tapped; "All 3 days" lights them again. The last lit day can't be turned off.
- A name picked or typed goes on every lit day in one save. A day someone has by then is skipped and named, never overwritten.
- Never offered: sharpening, set-up and tear-down days, no-shift days, a day somebody has, and a day already gone (unless the
  cell tapped is itself in the past). A row with one open day, and a cell with a name in it, work as before.
- "No shift this day" and taking someone off stay one day at a time, as on the kiosks.
- After the save: "Craig is on Fri, Sat, Sun at Mesa Market Place Swapmeet, A Row, Shift 1." with Undo for 12 seconds. Undo
  puts back only the days nobody changed since.
- A rep already on another show, another row or a mall one of those days: it fills and says so. Same for a single day.

**Not in it.** More than one row or more than one weekend at a time; blocking a double booking; tier checks; the Kiosk tab.

**Approaches.** (1) Day buttons in the name box: no new buttons on the board, the day tap is the same as today. Picked.
(2) A Fill button on every row: easy to see, hundreds more buttons on a crowded screen. (3) Pick a rep, then tap shows: fast
for one rep, easy to leave the wrong name on when reps take turns.

**How it saves (builder's calls).** Through `set_booths`, like every other booths change: built on a fresh read, refused if the
show moved between the read and the write, tried three times. No database change. Read back before the message says it worked.
