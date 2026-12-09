---
name: board-rollforward
description: "Roll the RSD Show Shift Board's events forward into the next calendar year: every live event moves ahead 364 days as Prospective with shifts cleared, promoter info, cost, tier, access, booths and booking notes carried over, dates marked estimated; anything on the Never list or marked skip-next-year is held back. Use when Alan says 'roll forward', 'build out 2028', 'set up next year's board', or at year end."
---

# board-rollforward

```
node scripts/board.mjs rollforward <year> --dry-run      # shows what would roll and what's held
node scripts/board.mjs rollforward <year>                # does it
```

Only some months: `--through YYYY-MM` rolls just the shows whose rolled first day (last start + 364 days)
is on or before that month's last day; the rest wait for a later run. The show research's final check uses
`node scripts/board.mjs rollforward <year> --through YYYY-MM --json` to copy forward only the months it is
about to research. With `--json` the one document on stdout is `{rolled:[{from,to,name}], held:[{from,to,name,why}],
skipped:[{from,to,name,why}]}` (skipped = already in the year, dead, no start date, or past the month); the
count line goes to stderr. A roll in parts adds up the season's `count` and keeps the furthest `through`.
Without `--through` nothing changes.

Idempotent — an event already in the target year is skipped, so it's safe to run twice. Held back:
`skipNext` events (one-year skip; they roll the following year), `neverWork` events, and any event
whose series key is on the Never list. Dead (cancelled / no-date) events are held unless
`--include-dead`.

Run `node scripts/board.mjs export` first (the backup). Report: `rolled <n> into <year>, held <n>` and
the held names, to Alan in the conversation and as `out/reports/board-rollforward-<year>.md`. Never
send a message from this routine; promoter contacts roll with the event automatically. The next preflight will replace the estimated dates.

Alan can also do this from the board itself (plan mode, on the year's own tab → "Roll 2026 into 2027"); the CLI
exists so a routine can. Rolled shows nobody touches (the sheet-sync roll-in's too) are not researched on the web
until they are within 183 days (config `research.rolledLaterDays`), so rolling early costs nothing. Use `BOARD_ACTOR=service:board-rollforward`.
