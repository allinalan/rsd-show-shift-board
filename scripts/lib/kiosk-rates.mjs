/*
  Public list rates for a holiday-mall kiosk (Alan, 2026-09-27 and 2026-11-17, the same arithmetic as
  rsd-shift-picking lib/mall-charge.js weightOf / priceMall). Worked out on the page from the season
  cost, the run, and which days are closed. Nothing is stored, and nothing here is per person.

  Every open day of the run is one shift, staffed or not. "__X__" is closed and is not a shift.
  Weights: weekday 1, Saturday and Sunday 1.25, peak 1.5. Peak is the last 14 days of the run and
  Black Friday weekend (Friday through Sunday after US Thanksgiving). Price per point is the season
  cost over the points of every open day. A rate is that price times the weight, in cents.

  The per-person ceiling and the leftover spread are not applied. These are the list rates before that.
  index.html keeps its own copy (the kiosk-rates block); the tests hold the two together.
*/
const ISO = /^\d{4}-\d{2}-\d{2}$/;
export const WEIGHTS = { weekday: 1, weekend: 1.25, peak: 1.5 };
export const PEAK_DAYS = 14;
export const CLOSED = '__X__';

const t = v => String(v == null ? '' : v).replace(/\s+/g, ' ').trim();
export const addDays = (iso, n) => new Date(Date.parse(`${iso}T12:00:00Z`) + n * 864e5).toISOString().slice(0, 10);
const weekday = iso => new Date(`${iso}T12:00:00Z`).getUTCDay();

/** Thanksgiving (4th Thursday of November) plus 1..3: Black Friday, Saturday, Sunday. */
export function blackFridayWeekend(year) {
  const d = new Date(Date.UTC(year, 10, 1, 12));
  while (d.getUTCDay() !== 4) d.setUTCDate(d.getUTCDate() + 1);
  d.setUTCDate(d.getUTCDate() + 21);
  const thu = d.toISOString().slice(0, 10);
  return [addDays(thu, 1), addDays(thu, 2), addDays(thu, 3)];
}

export function days(from, to) {
  const out = [];
  for (let d = from; d && d <= to && out.length < 400;) {
    out.push(d);
    const n = addDays(d, 1);
    if (!n || n <= d) break;
    d = n;
  }
  return out;
}

/** A day's weight and why: 'peak' (final days or Black Friday weekend), 'weekend', or 'weekday'. */
export function weightOf(date, run) {
  const bf = blackFridayWeekend(Number(String(run.start).slice(0, 4)));
  if (date >= addDays(run.end, -(PEAK_DAYS - 1)) || bf.includes(date)) return { w: WEIGHTS.peak, kind: 'peak' };
  if (weekday(date) === 0 || weekday(date) === 6) return { w: WEIGHTS.weekend, kind: 'weekend' };
  return { w: WEIGHTS.weekday, kind: 'weekday' };
}

/** The season cost in dollars, or null when the mall has no season total (a "/day" note is not one). */
export function seasonCost(k) {
  if (k && k.costNum != null && k.costNum !== '' && !isNaN(+k.costNum)) return +k.costNum;
  const s = t(k && k.cost);
  if (/^\$?\s*[\d,]+(?:\.\d+)?$/.test(s)) return parseFloat(s.replace(/[$,]/g, ''));
  return null;
}

/**
 * List rates for one mall.
 * @returns {{ cost, costCents, points, pointCents, days, open, closed, counts, rates: { weekday, weekend, peak } }}
 *   rates are integer cents. Or { problem: 'cost not set' | 'dates not set' | 'no open day', cost? }.
 */
export function listRates(k) {
  const cost = seasonCost(k);
  if (cost == null) return { problem: 'cost not set' };
  const start = t(k && k.startDate), end = t(k && k.endDate);
  if (!ISO.test(start) || !ISO.test(end) || start > end) return { problem: 'dates not set', cost };
  const run = { start, end }, shifts = (k && k.shifts) || {};
  let open = 0, closed = 0, points = 0;
  const counts = { weekday: 0, weekend: 0, peak: 0 };
  for (const date of days(start, end)) {
    if (t((shifts[date] || {}).rep) === CLOSED) { closed++; continue; }
    const w = weightOf(date, run);
    open++; points += w.w; counts[w.kind]++;
  }
  if (!points) return { problem: 'no open day', cost, days: open + closed, open, closed };
  const costCents = Math.round(cost * 100), pointCents = costCents / points;
  const rates = {
    weekday: Math.round(WEIGHTS.weekday * pointCents),
    weekend: Math.round(WEIGHTS.weekend * pointCents),
    peak: Math.round(WEIGHTS.peak * pointCents),
  };
  return { cost, costCents, points, pointCents, days: open + closed, open, closed, counts, rates };
}

/** Cents as $1,234.56. */
export function rateMoney(cents) {
  const n = Math.round(cents), sign = n < 0 ? '-' : '', a = Math.abs(n);
  const d = String(Math.floor(a / 100)), c = String(a % 100).padStart(2, '0');
  return sign + '$' + d.replace(/\B(?=(\d{3})+(?!\d))/g, ',') + '.' + c;
}
