// Date helpers. All "iso" values are calendar dates as 'YYYY-MM-DD' strings.

export const DAY_MS = 86_400_000;

export function isoDate(d) {
  return new Date(d).toISOString().slice(0, 10);
}

export function parseIso(iso) {
  const [y, m, d] = iso.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d));
}

export function addDays(iso, n) {
  return isoDate(parseIso(iso).getTime() + n * DAY_MS);
}

export function daysBetween(fromIso, toIso) {
  return Math.round((parseIso(toIso) - parseIso(fromIso)) / DAY_MS);
}

/** '09-30-2026' (13F cover pages) -> '2026-09-30'. Returns null when not parseable. */
export function mdyToIso(s) {
  const m = /^(\d{1,2})[-/](\d{1,2})[-/](\d{4})$/.exec(String(s ?? '').trim());
  if (!m) return null;
  return `${m[3]}-${m[1].padStart(2, '0')}-${m[2].padStart(2, '0')}`;
}

/** '20261105' (EDGAR headers and daily indexes) -> '2026-11-05'. */
export function compactToIso(s) {
  const m = /^(\d{4})(\d{2})(\d{2})$/.exec(String(s ?? '').trim());
  return m ? `${m[1]}-${m[2]}-${m[3]}` : null;
}

/** Accepts 'YYYY-MM-DD', 'YYYYMMDD' or 'MM/DD/YYYY'. */
export function anyToIso(s) {
  const v = String(s ?? '').trim();
  if (/^\d{4}-\d{2}-\d{2}/.test(v)) return v.slice(0, 10);
  return compactToIso(v) ?? mdyToIso(v);
}

export function quarterOf(iso) {
  const [y, m] = iso.split('-').map(Number);
  return { year: y, q: Math.ceil(m / 3) };
}

export function quarterLabel(iso) {
  if (!iso) return '';
  const { year, q } = quarterOf(iso);
  return `Q${q} ${year}`;
}

const QUARTER_ENDS = ['03-31', '06-30', '09-30', '12-31'];

export function isQuarterEnd(iso) {
  return QUARTER_ENDS.includes(iso.slice(5));
}

export function prevQuarterEnd(iso) {
  const { year, q } = quarterOf(iso);
  return q === 1 ? `${year - 1}-12-31` : `${year}-${QUARTER_ENDS[q - 2]}`;
}

/**
 * Form 13F is due within 45 days after the quarter ends. When day 45 falls on a
 * weekend the deadline moves to the next business day. Federal holidays are
 * not modelled, so this can be one day early around a holiday.
 */
export function filingDeadline(periodIso) {
  let d = addDays(periodIso, 45);
  const dow = parseIso(d).getUTCDay();
  if (dow === 6) d = addDays(d, 2);
  if (dow === 0) d = addDays(d, 1);
  return d;
}

function tzOffsetMinutes(utcDate, timeZone) {
  const dtf = new Intl.DateTimeFormat('en-US', {
    timeZone, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', second: '2-digit',
  });
  const p = Object.fromEntries(dtf.formatToParts(utcDate).map((x) => [x.type, x.value]));
  const asUtc = Date.UTC(+p.year, +p.month - 1, +p.day, +p.hour, +p.minute, +p.second);
  return (asUtc - utcDate.getTime()) / 60_000;
}

/** Wall-clock time in a time zone -> Date (UTC instant). Handles daylight saving. */
export function zonedToUtc(y, mo, d, h, mi, s, timeZone) {
  const guess = Date.UTC(y, mo - 1, d, h, mi, s);
  const off1 = tzOffsetMinutes(new Date(guess), timeZone);
  let t = guess - off1 * 60_000;
  const off2 = tzOffsetMinutes(new Date(t), timeZone);
  if (off2 !== off1) t = guess - off2 * 60_000;
  return new Date(t);
}

/** EDGAR acceptance stamps ('20261105170832') are US Eastern time. Returns an ISO instant. */
export function edgarAcceptanceToIso(stamp) {
  const m = /^(\d{4})(\d{2})(\d{2})(\d{2})(\d{2})(\d{2})$/.exec(String(stamp ?? '').trim());
  if (!m) return null;
  const [, y, mo, d, h, mi, s] = m.map(Number);
  return zonedToUtc(y, mo, d, h, mi, s, 'America/New_York').toISOString();
}

/** Today's calendar date in a time zone. */
export function todayIn(timeZone, now = new Date()) {
  const dtf = new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' });
  return dtf.format(now);
}

export function isWeekday(iso) {
  const dow = parseIso(iso).getUTCDay();
  return dow !== 0 && dow !== 6;
}

/** Weekdays in [fromIso, toIso], newest first. */
export function weekdaysBetween(fromIso, toIso) {
  const out = [];
  for (let d = toIso; d >= fromIso; d = addDays(d, -1)) if (isWeekday(d)) out.push(d);
  return out;
}
