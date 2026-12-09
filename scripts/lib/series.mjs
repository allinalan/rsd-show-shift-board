/*
  series — one key for the rows of one show (2026-12-08, moved here unchanged from scripts/board.mjs).

  A multi-week show is one row per week ("Tyson Wells Show WK 1", "WK 2"), and a monthly market one row per month
  ("Scottsdale Market January 2027"): month words, week markers and four-digit years are stripped, so every row of the
  show has the same key. The Never list (board.mjs never / rollforward) and the Show Research targets
  (board-research.mjs targets: series = "<year>|<key>") use it. index.html keeps its own copy of the rule, and
  lib/match.mjs has a different, narrower seriesKey for matching VC records: neither is this one.
*/
const normName = s => String(s || '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
const SERIES_STRIP = /\b(january|february|march|april|may|june|july|august|september|october|november|december|jan|feb|mar|apr|jun|jul|aug|sep|sept|oct|nov|dec|week\s*\d+|wk\s*\d+|w\s*\d+|weekend\s*\d+|\d{4})\b/g;

/** The series key of a show's name: '' when the name is only month, week and year words. */
export const seriesKey = name => normName(name).replace(SERIES_STRIP, ' ').replace(/\s+/g, ' ').trim();
