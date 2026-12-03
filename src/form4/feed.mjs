// Builds the public insider-transaction documents from parsed Form 4 rows.
// Pure: used by the live job and by the sample-data builder.

import { findClusters } from './clusters.mjs';
import { daysBetween } from '../lib/dates.mjs';

// Rows are stored as arrays in this column order to keep the feed small.
export const FEED_COLUMNS = [
  'accession', 'filedDate', 'acceptedAt', 'txDate', 'issuerCik', 'ticker', 'issuer', 'owner', 'ownerCik', 'owners',
  'roleGroup', 'role', 'code', 'shares', 'price', 'value', 'sharesAfter', 'ownership', 'plan', 'amend', 'sector',
];

const MAX_ROWS = 15_000;

function median(nums) {
  if (!nums.length) return null;
  const s = nums.slice().sort((a, b) => a - b);
  const mid = Math.floor(s.length / 2);
  return s.length % 2 ? s[mid] : (s[mid - 1] + s[mid]) / 2;
}

export function buildForm4Feed({ rows, days = [], settings, now = new Date(), sample = false, window }) {
  const opt = settings.form4;
  const generatedAt = now.toISOString();
  const tag = sample ? { sample: true } : {};

  // The same filing can be read twice if a run is interrupted mid-day; keep one copy.
  const seen = new Set();
  const unique = [];
  for (const r of rows) {
    const key = `${r.accession}|${r.code}|${r.txDate}|${r.ownership}`;
    if (seen.has(key)) continue;
    seen.add(key);
    unique.push(r);
  }
  unique.sort((a, b) => (b.txDate ?? '').localeCompare(a.txDate ?? '') || (b.filedDate ?? '').localeCompare(a.filedDate ?? '') || (b.value ?? 0) - (a.value ?? 0));

  const clusters = findClusters(unique, { windowDays: opt.clusterWindowDays, minInsiders: opt.clusterMinInsiders });
  const original = unique.filter((r) => !r.amend);
  const buys = original.filter((r) => r.code === 'P');
  const sells = original.filter((r) => r.code === 'S');
  const lag = median(original.filter((r) => r.filedDate && r.txDate).map((r) => Math.max(0, daysBetween(r.txDate, r.filedDate))));
  const filedDates = unique.map((r) => r.filedDate).filter(Boolean).sort();
  const coverage = {
    daysTotal: days.length,
    daysDone: days.filter((d) => d.status === 'done' || d.status === 'empty').length,
    days,
  };
  const stats = {
    filings: new Set(unique.map((r) => r.accession)).size,
    buys: buys.length,
    sells: sells.length,
    buyValue: Math.round(buys.reduce((s, r) => s + (r.value ?? 0), 0)),
    sellValue: Math.round(sells.reduce((s, r) => s + (r.value ?? 0), 0)),
    medianLagDays: lag,
    firstFiledDate: filedDates[0] ?? null,
    latestFiledDate: filedDates[filedDates.length - 1] ?? null,
  };
  const head = { generatedAt, ...tag, window: { ...window, clusterWindowDays: opt.clusterWindowDays, clusterMinInsiders: opt.clusterMinInsiders }, coverage, stats };

  const shown = unique.slice(0, MAX_ROWS);
  const feed = {
    ...head,
    truncated: unique.length > shown.length ? { shown: shown.length, total: unique.length } : undefined,
    clusters,
    columns: FEED_COLUMNS,
    rows: shown.map((r) => FEED_COLUMNS.map((c) => r[c] ?? null)),
  };

  const byValue = (list) => list.filter((r) => r.value != null).sort((a, b) => b.value - a.value).slice(0, 8);
  const summary = {
    ...head,
    coverage: { daysTotal: coverage.daysTotal, daysDone: coverage.daysDone },
    clusters: clusters.slice(0, 8),
    clusterCount: clusters.length,
    largestBuys: byValue(buys),
    largestSells: byValue(sells),
  };

  const tickers = [...new Set(unique.map((r) => r.ticker).filter(Boolean))].sort();
  return { feed, summary, tickers };
}

/** Turn the compact feed back into row objects (the browser has the same helper). */
export function expandFeedRows(feed) {
  return feed.rows.map((arr) => Object.fromEntries(feed.columns.map((c, i) => [c, arr[i]])));
}
