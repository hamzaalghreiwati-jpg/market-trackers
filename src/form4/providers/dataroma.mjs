// Insider transactions (SEC Form 4), read from Dataroma's "Real Time Insider
// Data" pages (https://www.dataroma.com/m/ins/ins.php).
//
// Dataroma lists every open-market transaction reported on a Form 4, newest
// filing first, 100 rows to a page. The pages used here are the ones its own
// filters produce:
//
//   t   how far back: d (day), w (week), m (month)
//   po  1 = purchases only        so  1 = sales only
//   am  smallest transaction amount in dollars
//   L   page number
//
// Dataroma's terms of service allow small portions of its content to be used
// with attribution and a link to the page the data came from, and forbid
// republishing or reselling it. This project is a private dashboard for one
// owner and links back to Dataroma wherever its data appears (README, "Data
// sources and their terms").

import { attr, decodeEntities, tableRows, textOf, toNumber } from '../../lib/html.mjs';
import { zonedToUtc } from '../../lib/dates.mjs';
import { accessionDashes } from '../../lib/links.mjs';
import { cleanForm4Symbol, prettyName, prettyPerson } from '../../lib/tickers.mjs';

export const SOURCE_NAME = 'Dataroma';
export const FEED_PAGE = 'https://www.dataroma.com/m/ins/ins.php';

const MONTHS = { jan: 1, feb: 2, mar: 3, apr: 4, may: 5, jun: 6, jul: 7, aug: 8, sep: 9, oct: 10, nov: 11, dec: 12 };

/** '03 Dec 2026' -> '2026-12-03' */
export function dmyToIso(text) {
  const m = /^(\d{1,2})\s+([A-Za-z]{3})[a-z]*\.?\s+(\d{4})$/.exec(String(text ?? '').trim());
  const mo = m ? MONTHS[m[2].toLowerCase()] : null;
  return m && mo ? `${m[3]}-${String(mo).padStart(2, '0')}-${m[1].padStart(2, '0')}` : null;
}

/** Filing stamps on the page are US Eastern wall-clock times. Returns an ISO instant. */
export function easternToIso(isoDay, hhmm) {
  const t = /^(\d{1,2}):(\d{2})$/.exec(String(hhmm ?? '').trim());
  const d = /^(\d{4})-(\d{2})-(\d{2})$/.exec(isoDay ?? '');
  if (!t || !d) return null;
  return zonedToUtc(+d[1], +d[2], +d[3], +t[1], +t[2], 0, 'America/New_York').toISOString();
}

export function pageUrl({ stream, page = 1, minAmount = 0, window = 'm' }) {
  const flags = stream === 'buys' ? 'po=1&' : stream === 'sells' ? 'so=1&' : '';
  return `${FEED_PAGE}?t=${window}&${flags}am=${Math.max(0, Math.round(minAmount))}&sym=&o=fd&d=d&L=${page}`;
}

/**
 * Role of the reporting person, from the relationship text Dataroma prints
 * ("CEO, 10%", "Director", "EVP, Chief Financial Officer", "10%").
 */
export function roleFromRelationship(text) {
  const raw = String(text ?? '').replace(/\s+/g, ' ').trim();
  const parts = raw.split(/\s*,\s*/).filter(Boolean);
  const isTen = (p) => /^10\s*%(\s*owner)?$/i.test(p);
  const isDirector = (p) => /^director$/i.test(p);
  const titles = parts.filter((p) => !isTen(p) && !isDirector(p));
  const ten = parts.some(isTen);
  const director = parts.some(isDirector);
  const t = titles.join(' ').toLowerCase();

  let group = 'Other';
  if (titles.length) {
    if (/chief executive|\bceo\b/.test(t)) group = 'CEO';
    else if (/chief financial|\bcfo\b/.test(t)) group = 'CFO';
    else if (/chair/.test(t)) group = 'Chair';
    else group = 'Officer';
  } else if (director) group = 'Director';
  else if (ten) group = '10% owner';

  const text2 = [...titles, ...(director ? ['Director'] : []), ...(ten ? ['10% owner'] : [])].join(', ');
  return { group, text: text2 || raw || 'Other' };
}

const ROLE_ORDER = ['CEO', 'CFO', 'Chair', 'Officer', 'Director', '10% owner', 'Other'];

/**
 * Read one page of the feed.
 * @returns {{ total: ?{buys:number, buysAmount:number, sells:number, sellsAmount:number}, pages: number,
 *   pagerFound: boolean, rowsSeen: number, lines: object[] }}
 *   Each line is one transaction line of a Form 4, exactly as listed. `rowsSeen` counts the rows on the
 *   page, so a caller can tell a page it could not read from a page with nothing on it.
 */
export function parseInsiderPage(html) {
  const text = textOf(html);
  const tot = /Buys\s+([\d,]+)\s+\$([\d,]+)\s+Sells\s+([\d,]+)\s+\$([\d,]+)/.exec(text);
  const total = tot ? { buys: toNumber(tot[1]), buysAmount: toNumber(tot[2]), sells: toNumber(tot[3]), sellsAmount: toNumber(tot[4]) } : null;
  const pagerBlock = (/<div id="pages">([\s\S]*?)<\/div>/i.exec(html) ?? [])[1] ?? '';
  const pageNumbers = [...pagerBlock.matchAll(/[?&]L=(\d+)/g)].map((m) => Number(m[1]));
  const pagerFound = pageNumbers.length > 0;
  const pages = pagerFound ? Math.max(...pageNumbers) : 1;

  // Counted from the row markup alone, so a renamed cell is noticed instead of reading as an empty page.
  const rowsSeen = (html.match(/<tr\b[^>]*\bclass\s*=\s*"col[12]"/gi) ?? []).length;
  const lines = [];
  for (const row of tableRows(html, { all: true })) {
    const by = {};
    for (const c of row.cells) {
      const cls = (attr(c.attrs, 'class') ?? '').split(/\s+/)[0];
      if (cls) by[cls] = c;
    }
    if (!by.f_date || !by.t_date || !by.tran_code) continue;

    const filedDay = dmyToIso(textOf(by.f_date.html.replace(/<span class="f_t">[\s\S]*?<\/span>/i, '')));
    const filedTime = (/<span class="f_t">\s*([\d:]+)\s*<\/span>/i.exec(by.f_date.html) ?? [])[1] ?? null;
    const href = (/href\s*=\s*"([^"]+)"/i.exec(by.f_date.html) ?? [])[1] ?? '';
    const path = /\/edgar\/data\/(\d+)\/(\d{18})\//.exec(decodeEntities(href));
    const txDate = dmyToIso(by.t_date.text);
    const tran = by.tran_code.text;
    const side = /^purchase/i.test(tran) ? 'P' : /^sale/i.test(tran) ? 'S' : null;
    const shares = toNumber(by.sh?.text);
    if (!filedDay || !txDate || !side || !(shares > 0) || !path) continue;

    const ownerHref = (/href\s*=\s*"([^"]+)"/i.exec(by.rep_name?.html ?? '') ?? [])[1] ?? '';
    const ownerCik = (/[?&]rid=(\d+)/.exec(decodeEntities(ownerHref)) ?? [])[1] ?? null;
    const price = toNumber(by.pr?.text);
    const amount = toNumber(by.amt?.text);
    lines.push({
      accession: accessionDashes(path[2]),
      filedDate: filedDay,
      acceptedAt: filedTime ? easternToIso(filedDay, filedTime) : null,
      txDate,
      ticker: cleanForm4Symbol(by.iss_sym?.text),
      issuer: by.iss_name?.text ?? '',
      owner: by.rep_name?.text ?? '',
      ownerCik: ownerCik ? String(Number(ownerCik)) : path[1],
      relationship: by.rel?.text ?? '',
      code: side,
      shares,
      price: price > 0 ? price : null,
      amount: Number.isFinite(amount) ? amount : null,
      ownership: /^i/i.test(by.dir_ind?.text ?? '') ? 'I' : 'D',
      amend: /<span>\s*A\s*<\/span>/i.test(row.html) ? 1 : 0,
    });
  }
  return { total, pages, pagerFound, rowsSeen, lines };
}

/**
 * Rows the website shows: one per (filing, person, buy or sell, date, direct or
 * indirect). A sale is usually reported as several partial fills at slightly
 * different prices; the row carries the total and the share-weighted price. A
 * filing signed by several people is listed once per person on the source, so
 * identical transactions of one filing are folded into the person with the most
 * senior role and counted in `owners`.
 */
export function summarizeInsiderLines(lines) {
  const groups = new Map();
  for (const l of lines) {
    const key = [l.accession, l.ownerCik, l.code, l.txDate, l.ownership].join('|');
    let g = groups.get(key);
    if (!g) { g = { ...l, shares: 0, cost: 0, pricedShares: 0, amountSum: 0, amountLines: 0 }; groups.set(key, g); }
    g.shares += l.shares;
    if (l.price > 0) { g.pricedShares += l.shares; g.cost += l.shares * l.price; }
    if (l.amount != null) { g.amountSum += l.amount; g.amountLines += 1; }
  }

  const people = new Map(); // same transaction, several signers
  for (const g of groups.values()) {
    const k = [g.accession, g.code, g.txDate, g.ownership, Math.round(g.shares * 1000), g.pricedShares > 0 ? Math.round((g.cost / g.pricedShares) * 10_000) : ''].join('|');
    const role = roleFromRelationship(g.relationship);
    const entry = { g, role };
    if (!people.has(k)) people.set(k, []);
    people.get(k).push(entry);
  }

  const rows = [];
  for (const list of people.values()) {
    list.sort((a, b) => ROLE_ORDER.indexOf(a.role.group) - ROLE_ORDER.indexOf(b.role.group));
    const { g, role } = list[0];
    const price = g.pricedShares > 0 ? g.cost / g.pricedShares : null;
    // Dataroma prints the dollar amount per line; when a line has no price, the amount is still the better value.
    const value = price != null ? Math.round(g.shares * price) : g.amountLines ? Math.round(g.amountSum) : null;
    rows.push({
      accession: g.accession,
      filedDate: g.filedDate,
      acceptedAt: g.acceptedAt,
      txDate: g.txDate,
      issuerCik: null,
      ticker: g.ticker,
      issuer: prettyName(g.issuer),
      owner: prettyPerson(g.owner),
      ownerCik: g.ownerCik,
      owners: list.length,
      roleGroup: role.group,
      role: role.text,
      code: g.code,
      shares: Math.round(g.shares * 1000) / 1000,
      price: price == null ? null : Math.round(price * 10_000) / 10_000,
      value,
      sharesAfter: null,
      ownership: g.ownership,
      plan: null,
      amend: g.amend,
      sector: null,
    });
  }
  return rows;
}

/** What makes two lines the same line when a list is read twice. */
export function lineKey(l) {
  return [l.accession, l.ownerCik, l.code, l.txDate, l.shares, l.price, l.amount, l.ownership, l.acceptedAt].join('|');
}

/** Drop the rows at the start of a page that repeat the end of the page before it (the feed grew in between). */
export function trimOverlap(previousTail, lines) {
  const key = lineKey;
  const tail = previousTail.map(key);
  const head = lines.map(key);
  for (let n = Math.min(tail.length, head.length); n > 0; n -= 1) {
    let same = true;
    for (let i = 0; i < n; i += 1) if (tail[tail.length - n + i] !== head[i]) { same = false; break; }
    if (same) return lines.slice(n);
  }
  return lines;
}

/** The client side: what the Form 4 job asks of this source. */
export function createDataroma({ client }) {
  return {
    name: SOURCE_NAME,
    stats: client.stats,
    async fetchPage({ stream, page, minAmount = 0, window = 'm' }, { timeout } = {}) {
      const html = await client.getText(pageUrl({ stream, page, minAmount, window }), { timeout, retries: 1 });
      if (html == null) return { total: null, pages: 0, pagerFound: false, rowsSeen: 0, lines: [] };
      if (!/<table[^>]*id="grid"/i.test(html) && !/Real Time Insider/i.test(html)) throw new Error('The Dataroma insider page did not look like the insider feed; its layout may have changed.');
      const parsed = parseInsiderPage(html);
      // Rows that are on the page but could not be read mean the layout changed. Stop rather than save a partial list.
      if (parsed.rowsSeen > 0 && parsed.lines.length < parsed.rowsSeen * 0.8) {
        throw new Error(`Only ${parsed.lines.length} of the ${parsed.rowsSeen} rows on a Dataroma insider page could be read; its layout may have changed.`);
      }
      if (parsed.rowsSeen >= 100 && !parsed.pagerFound) throw new Error('A Dataroma insider page showed no page links; its layout may have changed.');
      if (page === 1 && parsed.pagerFound && parsed.pages > 1 && parsed.lines.length === 0) throw new Error('The first Dataroma insider page listed no rows although it links to more pages; its layout may have changed.');
      return parsed;
    },
  };
}
