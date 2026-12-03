// Ticker, CUSIP and name normalisation. The canonical ticker form used across
// this project is upper case with '.' as the share-class separator (BRK.B).

const NOT_A_TICKER = new Set(['', 'NONE', 'N/A', 'NA', 'N.A.', 'NULL', 'NIL', 'TBD', 'PRIVATE', 'NOTAPPLICABLE', 'UNLISTED', '0', '-', '--']);

export function canonTicker(raw) {
  if (raw == null) return null;
  let t = String(raw).trim().toUpperCase();
  if (!t) return null;
  t = t.replace(/[\s/\-_]+/g, '.').replace(/\.+/g, '.').replace(/^\.|\.$/g, '');
  if (NOT_A_TICKER.has(t) || NOT_A_TICKER.has(t.replace(/\./g, ''))) return null;
  if (!/^[A-Z][A-Z0-9]{0,5}(\.[A-Z0-9]{1,4})?$/.test(t)) return null;
  return t;
}

/**
 * Form 4 filers type the trading symbol by hand: "NYSE: ABC", "abc", "ABC, ABC.WS",
 * "N/A", "(ABC)". Take the first plausible symbol and normalise it.
 */
export function cleanForm4Symbol(raw) {
  if (raw == null) return null;
  let s = String(raw).trim().toUpperCase();
  if (!s) return null;
  s = s.replace(/[()[\]"']/g, ' ');
  s = s.replace(/^(NYSE\s*AMERICAN|NYSE\s*ARCA|NYSE|NASDAQ(?:\s*G[SM])?|NASDAQCM|NASDAQGS|NASDAQGM|AMEX|OTCQB|OTCQX|OTC\s*PINK|OTC|CBOE|TSX)\s*[:\-–]?\s+/, '');
  s = s.replace(/^[A-Z ]{2,14}:\s*/, '');
  const first = s.split(/[,;|]|\s+AND\s+|\s{1,}/).map((x) => x.trim()).find(Boolean);
  return canonTicker(first);
}

/** SEC ticker files use '-' for share classes (BRK-B). */
export function secTicker(t) {
  return t ? t.replace(/\./g, '-') : t;
}

export function providerSymbol(t, provider) {
  if (!t) return t;
  if (provider === 'fmp') return t.replace(/\./g, '-');
  return t; // Twelve Data uses the dotted form
}

/** CUSIPs are 9 characters; spreadsheets often drop leading zeros. */
export function normCusip(raw) {
  let c = String(raw ?? '').toUpperCase().replace(/[^A-Z0-9]/g, '');
  if (!c) return null;
  if (c.length < 9) c = c.padStart(9, '0');
  return c;
}

const KEEP_UPPER = new Set(['USA', 'US', 'UK', 'ETF', 'ETN', 'REIT', 'ADR', 'ADS', 'LLC', 'LP', 'LLP', 'PLC', 'NV', 'SA', 'AG', 'SE', 'AB', 'II', 'III', 'IV', 'VI', 'VII', 'AI', 'IT', 'TV', 'HD', 'AT&T', 'IBM', 'CVS', 'UPS', 'HP', 'GE', 'GM', 'BP', 'CME', 'KKR', 'NYSE', 'S&P', 'MSCI', 'SPDR', 'DR', 'TR', 'CL', 'A', 'B', 'C']);
const LOWER = new Set(['OF', 'AND', 'THE', 'FOR', 'DE', 'DEL', 'LA', 'IN']);
const EXPAND = { INC: 'Inc', CORP: 'Corp', CO: 'Co', LTD: 'Ltd', HLDGS: 'Holdings', HLDG: 'Holding', GRP: 'Group', FINL: 'Financial', INTL: 'International', TECHNOLOGIES: 'Technologies', COM: 'Com', NEW: 'New', DEL: 'Del' };

/** 13F issuer names arrive as upper-case abbreviations ("ALLY FINL INC"). Make them readable. */
export function prettyName(raw) {
  const s = String(raw ?? '').replace(/\s+/g, ' ').trim();
  if (!s) return '';
  if (s !== s.toUpperCase()) return s; // already mixed case
  return s.split(' ').map((w, i) => {
    const punct = /[.,]+$/.exec(w)?.[0] ?? '';
    const bare = w.replace(/[.,]/g, '');
    if (EXPAND[bare]) return EXPAND[bare] + punct;
    if (KEEP_UPPER.has(bare) && !(i === 0 && bare.length === 1)) return w;
    if (i > 0 && LOWER.has(bare)) return w.toLowerCase();
    return w.charAt(0) + w.slice(1).toLowerCase().replace(/([&\-/'])([a-z])/g, (_, a, b) => a + b.toUpperCase());
  }).join(' ');
}

/** "COOK TIMOTHY D" (EDGAR's surname-first owner names) -> "Timothy D Cook". Leaves entities alone. */
export function prettyPerson(raw) {
  const s = String(raw ?? '').replace(/\s+/g, ' ').trim();
  if (!s) return '';
  if (/\b(LLC|L\.L\.C|LP|L\.P\.|INC|CORP|TRUST|FUND|PARTNERS|CAPITAL|HOLDINGS|MANAGEMENT|LTD|PLC|GROUP|FOUNDATION|ASSOCIATES|ADVISORS|INVESTMENTS?|COMPANY|CO\.|N\.V\.|S\.A\.|AG|GMBH|BANK)\b/i.test(s)) return prettyName(s);
  if (s !== s.toUpperCase()) return s;
  const parts = s.split(' ');
  if (parts.length < 2) return cap(s);
  const suffixes = new Set(['JR', 'JR.', 'SR', 'SR.', 'II', 'III', 'IV', 'MD', 'PHD']);
  const tail = [];
  while (parts.length > 2 && suffixes.has(parts[parts.length - 1])) tail.unshift(parts.pop());
  const [last, ...given] = parts;
  return [...given.map(cap), cap(last), ...tail.map((t) => (/^(II|III|IV|MD)$/.test(t) ? t : cap(t)))].join(' ');
}

function cap(w) {
  if (w.length <= 1) return w;
  return w.toLowerCase()
    .replace(/(^|[-'])([a-z])/g, (_, a, b) => a + b.toUpperCase())
    .replace(/^Mc([a-z])/, (_, b) => `Mc${b.toUpperCase()}`);
}
