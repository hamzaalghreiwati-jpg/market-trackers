// Form 13F holdings, read from 13f.info.
//
// 13f.info republishes the 13F reports that institutional managers file with
// the SEC. Two kinds of page are read, both public and neither listed in the
// site's robots.txt as off limits (it disallows only /search and /form-d):
//
//   /manager/{CIK}          the manager's filing list: one row per filing with
//                           quarter, form, date filed and the filing number
//   /data/13f/{filing}      the holdings of one filing as JSON, the same feed
//                           that fills the table on the filing's own page
//
// Feed row (one per security and option type, already totalled across the
// "other managers" a combined report names):
//   [ticker, issuer, class, cusip, value in $000, % of portfolio, shares, principal, "put" | "call" | null]
//
// 13f.info shows one price-free "value" per row in thousands of dollars for
// every year, so no unit switch is needed for filings before 2023.

import { attr, firstHref, tableRows, textOf, toNumber } from '../../lib/html.mjs';
import { mdyToIso } from '../../lib/dates.mjs';
import { accessionDashes, pad10 } from '../../lib/links.mjs';
import { canonTicker, normCusip } from '../../lib/tickers.mjs';
import { aggregatePositions } from '../positions.mjs';

export const SOURCE_NAME = '13f.info';
export const managerUrl = (cik) => `https://13f.info/manager/${pad10(cik)}`;
export const feedUrl = (accession) => `https://13f.info/data/13f/${String(accession).replace(/\D/g, '')}`;

/**
 * 13f.info labels a filing with its form type, except amendments, which carry
 * what the amendment does: RESTATEMENT (replaces the table) or NEW HOLDINGS
 * (adds positions that were left out before).
 */
export function formFromLabel(label) {
  const t = String(label ?? '').trim().toUpperCase().replace(/\s+/g, ' ');
  if (t === 'RESTATEMENT') return { form: '13F-HR/A', amendmentType: 'RESTATEMENT' };
  if (t === 'NEW HOLDINGS') return { form: '13F-HR/A', amendmentType: 'NEW HOLDINGS' };
  return { form: t, amendmentType: null };
}

function quarterEndFromText(text) {
  const m = /Q([1-4])\s+(\d{4})/i.exec(text ?? '');
  if (!m) return null;
  return `${m[2]}-${['03-31', '06-30', '09-30', '12-31'][Number(m[1]) - 1]}`;
}

/**
 * Read a manager page.
 * @returns {{ name: string|null, cik: string|null, filings: object[] }}
 *   filings: { accession, form, amendmentType, filedDate, period, holdings, value, top, reportedBy }
 *   (value in dollars; reportedBy lists the managers a 13F-NT says hold the positions)
 */
export function parseManagerPage(html) {
  const title = textOf((/<title[^>]*>([\s\S]*?)<\/title>/i.exec(html) ?? [])[1] ?? '');
  const name = title.replace(/\s+13F Filings$/i, '').trim() || null;
  const cik = (/\bCIK\s+(\d{10})\b/.exec(textOf(html)) ?? [])[1] ?? null;
  const rows = tableRows(html, { id: 'managerFilings' });
  if (!rows.length) throw new Error('The 13f.info manager page has no filing table; its layout may have changed.');

  const filings = [];
  for (const row of rows) {
    const c = row.cells;
    if (c.length < 7 || c[0].header) continue;
    const accession = c[6].text.replace(/\D/g, '');
    if (accession.length !== 18) continue;
    const period = attr(c[0].attrs, 'data-order') || quarterEndFromText(c[0].text);
    const filedDate = attr(c[5].attrs, 'data-order') || mdyToIso(c[5].text);
    if (!period || !filedDate) continue;
    const { form, amendmentType } = formFromLabel(c[4].text);
    const valueK = toNumber(attr(c[2].attrs, 'data-order') ?? c[2].text);
    const reportedBy = [...c[3].html.matchAll(/<a\b[^>]*href="\/manager\/(\d{10})[^"]*"[^>]*>([\s\S]*?)<\/a>/gi)]
      .map((m) => ({ name: textOf(m[2]), cik: String(Number(m[1])) }))
      .filter((m) => m.name);
    filings.push({
      accession: accessionDashes(accession),
      form,
      amendmentType,
      filedDate,
      period,
      holdings: toNumber(c[1].text),
      value: valueK == null ? null : Math.round(valueK * 1000),
      top: attr(c[3].attrs, 'title') ?? (reportedBy.length ? '' : c[3].text),
      reportedBy: /^13F-NT/.test(form) ? reportedBy : [],
      linkedAccession: (/\/13f\/(\d{18})/.exec(firstHref(c[0].html) ?? '') ?? [])[1] ?? null,
    });
  }
  return { name, cik, filings };
}

/** Turn the data feed of one filing into normalised, aggregated positions. */
export function positionsFromFeed(json) {
  const data = json?.data;
  if (!Array.isArray(data)) throw new Error('The 13f.info holdings feed had an unexpected shape.');
  const rows = [];
  for (const r of data) {
    if (!Array.isArray(r) || r.length < 7) continue;
    const [ticker, issuer, cls, cusipRaw, valueK, , shares, principal, option] = r;
    const cusip = normCusip(cusipRaw);
    const isPrn = shares == null && principal != null;
    const qty = isPrn ? principal : shares;
    if (!cusip || !Number.isFinite(valueK) || !Number.isFinite(qty)) continue;
    const opt = String(option ?? '').toLowerCase();
    rows.push({
      issuer: String(issuer ?? '').trim(),
      cls: String(cls ?? '').trim(),
      cusip,
      ticker: canonTicker(ticker),
      value: Math.round(valueK * 1000),
      shares: qty,
      type: isPrn ? 'PRN' : 'SH',
      putCall: opt.startsWith('put') ? 'Put' : opt.startsWith('call') ? 'Call' : null,
    });
  }
  return { rows, positions: aggregatePositions(rows) };
}

/**
 * The client side: what the 13F job asks of this source.
 *   listFilings(cik)            -> { name, filings } or null when 13f.info has no such manager
 *   getFiling(filing, manager)  -> the parsed filing the aggregator stores, or null when not found
 */
export function createThirteenFInfo({ client }) {
  return {
    name: SOURCE_NAME,
    stats: client.stats,

    async listFilings(cik, { timeout } = {}) {
      const html = await client.getText(managerUrl(cik), { timeout });
      if (html == null) return null;
      const page = parseManagerPage(html);
      if (page.cik && Number(page.cik) !== Number(cik)) throw new Error(`13f.info answered with a different manager (CIK ${page.cik}) for CIK ${cik}.`);
      return page;
    },

    async getFiling(filing, { timeout } = {}) {
      const json = await client.getJson(feedUrl(filing.accession), { timeout, retries: 1 });
      if (json == null) return null;
      const { rows, positions } = positionsFromFeed(json);
      const warnings = [];
      const value = positions.reduce((s, p) => s + p.value, 0);
      const plain = positions.filter((p) => !p.putCall).reduce((s, p) => s + p.value, 0);
      if (filing.value > 0 && plain > 0 && Math.abs(plain - filing.value) / filing.value > 0.01) {
        warnings.push(`Sum of positions (${plain}) differs from the total 13f.info lists for this filing (${filing.value}).`);
      }
      if (filing.holdings && rows.length && Math.abs(rows.length - filing.holdings) / filing.holdings > 0.02) {
        warnings.push(`13f.info lists ${filing.holdings} holdings for this filing; its feed has ${rows.length} rows.`);
      }
      return {
        cover: {
          isAmendment: /\/A$/.test(filing.form),
          amendmentType: filing.amendmentType ?? null,
          reportType: null,
          managerName: null,
          otherIncludedManagers: 0,
          confidentialOmitted: false,
        },
        acceptedAt: null,
        filedDate: filing.filedDate ?? null,
        positions,
        totals: { value, positions: positions.length, lines: rows.length },
        warnings,
      };
    },
  };
}
