// Number and date formatting. Compact money ($1.2B), signed percentages (+14%),
// unambiguous dates (30 Sep 2026) and times with their time zone.

const MINUS = '−';
export const DASH = '–';

function trim(x) {
  const s = x >= 100 ? x.toFixed(0) : x.toFixed(1);
  return s.replace(/\.0$/, '');
}

function scaled(a) {
  // 0.9995 so that 999,999,310 reads "1B", not "1000M".
  for (const [size, suffix] of [[1e12, 'T'], [1e9, 'B'], [1e6, 'M']]) {
    if (a >= size * 0.9995) return `${trim(a / size)}${suffix}`;
  }
  if (a >= 9999.5) return `${trim(a / 1e3)}K`;
  return Math.round(a).toLocaleString('en-US');
}

const ok = (n) => n != null && Number.isFinite(n);

/** 1234567890 -> "$1.2B" */
export function money(n, { sign = false } = {}) {
  if (!ok(n)) return DASH;
  const prefix = n < 0 ? MINUS : sign && n > 0 ? '+' : '';
  return `${prefix}$${scaled(Math.abs(n))}`;
}

export function moneyFull(n) {
  if (!ok(n)) return DASH;
  return `${n < 0 ? MINUS : ''}$${Math.round(Math.abs(n)).toLocaleString('en-US')}`;
}

/** 1234567 -> "1.2M" (share counts) */
export function compact(n, { sign = false } = {}) {
  if (!ok(n)) return DASH;
  const prefix = n < 0 ? MINUS : sign && n > 0 ? '+' : '';
  return `${prefix}${scaled(Math.abs(n))}`;
}

/** A disclosed range, e.g. "$15K to $50K"; "Over $50M" when only a lower bound is given. */
export function range(min, max, fallback) {
  if (ok(min) && ok(max) && max > min) return `${money(min)} to ${money(max)}`;
  if (ok(min) && min > 0) return `Over ${money(min)}`;
  return fallback || DASH;
}

export function whole(n) {
  return ok(n) ? Math.round(n).toLocaleString('en-US').replace('-', MINUS) : DASH;
}

/** Fractions: 0.14 -> "14%"; with sign: "+14%". One decimal below 10%. */
export function pct(x, { sign = false } = {}) {
  if (!ok(x)) return DASH;
  const v = x * 100;
  const a = Math.abs(v);
  if (a > 0 && a < 0.05) return `${sign ? (v > 0 ? '+' : MINUS) : ''}<0.1%`;
  const digits = a >= 10 ? 0 : 1;
  const body = a >= 1000 ? Math.round(a).toLocaleString('en-US') : a.toFixed(digits).replace(/\.0$/, '');
  const prefix = v < 0 && Number(body.replace(/,/g, '')) !== 0 ? MINUS : sign && v > 0 ? '+' : '';
  return `${prefix}${body}%`;
}

export function price(n, currency = 'USD') {
  if (!ok(n)) return DASH;
  const digits = Math.abs(n) >= 1000 ? 0 : 2;
  const s = Math.abs(n).toLocaleString('en-US', { minimumFractionDigits: digits, maximumFractionDigits: digits });
  return `${n < 0 ? MINUS : ''}${currency === 'USD' ? '$' : `${currency} `}${s}`;
}

// Month names are spelled out here so every browser prints "30 Sep 2026" the same way.
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const dLong = new Intl.DateTimeFormat('en-GB', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' });
const clock = new Intl.DateTimeFormat('en-GB', { year: 'numeric', month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit', hourCycle: 'h23', timeZoneName: 'short' });

const asUtcDate = (iso) => new Date(`${String(iso).slice(0, 10)}T00:00:00Z`);

function ymd(iso) {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(iso ?? ''));
  if (!m) return null;
  const month = Number(m[2]);
  return month >= 1 && month <= 12 ? { y: m[1], mon: MONTHS[month - 1], d: Number(m[3]) } : null;
}

/** Calendar date 'YYYY-MM-DD' -> "30 Sep 2026" */
export function date(iso) {
  const p = ymd(iso);
  return p ? `${p.d} ${p.mon} ${p.y}` : DASH;
}

export function dateShort(iso) {
  const p = ymd(iso);
  return p ? `${p.d} ${p.mon}` : DASH;
}

/** "12 Nov to 30 Nov 2026", or a single date when both ends match. */
export function dateRange(from, to) {
  if (!from || !to || from === to) return date(to ?? from);
  return String(from).slice(0, 4) === String(to).slice(0, 4) ? `${dateShort(from)} to ${date(to)}` : `${date(from)} to ${date(to)}`;
}

function localParts(instant) {
  if (!instant) return null;
  const d = new Date(instant);
  if (Number.isNaN(d.getTime())) return null;
  const p = Object.fromEntries(clock.formatToParts(d).map((x) => [x.type, x.value]));
  return { day: Number(p.day), mon: MONTHS[Number(p.month) - 1], year: p.year, time: `${p.hour}:${p.minute}`, zone: p.timeZoneName ?? '' };
}

/** An instant -> "3 Dec 2026, 09:10 GMT+4", in the reader's own time zone. */
export function dateTime(instant) {
  const p = localParts(instant);
  return p ? `${p.day} ${p.mon} ${p.year}, ${p.time} ${p.zone}`.trim() : DASH;
}

/** Short form for table cells: "3 Dec, 01:00 GMT+4". */
export function stamp(instant) {
  const p = localParts(instant);
  return p ? `${p.day} ${p.mon}, ${p.time} ${p.zone}`.trim() : DASH;
}

export function today() {
  return dLong.format(new Date());
}

export function todayIso() {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

export function addDaysIso(iso, n) {
  return new Date(asUtcDate(iso).getTime() + n * 86_400_000).toISOString().slice(0, 10);
}

/** Whole days from a calendar date (or instant) until now. */
export function daysSince(isoOrInstant, now = new Date()) {
  if (!isoOrInstant) return null;
  const s = String(isoOrInstant);
  const then = s.length <= 10 ? asUtcDate(s) : new Date(s);
  if (Number.isNaN(then.getTime())) return null;
  const todayUtc = Date.UTC(now.getFullYear(), now.getMonth(), now.getDate());
  const thenUtc = s.length <= 10 ? then.getTime() : Date.UTC(then.getFullYear(), then.getMonth(), then.getDate());
  return Math.max(0, Math.round((todayUtc - thenUtc) / 86_400_000));
}

export function daysBetween(fromIso, toIso) {
  if (!fromIso || !toIso) return null;
  return Math.round((asUtcDate(toIso) - asUtcDate(fromIso)) / 86_400_000);
}

export function days(n) {
  if (!ok(n)) return DASH;
  const r = Math.round(n);
  return r === 0 ? 'today' : `${r} day${r === 1 ? '' : 's'}`;
}

export function plural(n, one, many = `${one}s`) {
  return `${whole(n)} ${n === 1 ? one : many}`;
}

/** "3 hours ago", "2 days ago" for instants. */
export function ago(instant, now = new Date()) {
  const d = new Date(instant);
  if (Number.isNaN(d.getTime())) return '';
  const mins = Math.max(0, Math.round((now - d) / 60_000));
  if (mins < 1) return 'just now';
  if (mins < 60) return `${mins} min ago`;
  const hrs = Math.round(mins / 60);
  if (hrs < 36) return `${hrs} hour${hrs === 1 ? '' : 's'} ago`;
  const ds = Math.round(hrs / 24);
  return `${ds} days ago`;
}

export function quarter(iso) {
  if (!iso) return DASH;
  const [y, m] = iso.split('-').map(Number);
  return `Q${Math.ceil(m / 3)} ${y}`;
}
