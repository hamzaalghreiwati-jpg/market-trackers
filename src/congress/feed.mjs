// Builds the public congressional-trading documents. Pure.

import { addDays, isoDate } from '../lib/dates.mjs';

function median(nums) {
  if (!nums.length) return null;
  const s = nums.slice().sort((a, b) => a - b);
  const mid = Math.floor(s.length / 2);
  return s.length % 2 ? s[mid] : (s[mid - 1] + s[mid]) / 2;
}

export function buildCongressFeed({ trades, filings = [], sectors = {}, sources, settings, now = new Date(), sample = false, notes = [], coverage = null }) {
  const windowDays = settings.congress.windowDays;
  const today = isoDate(now);
  const from = addDays(today, -windowDays);
  const generatedAt = now.toISOString();
  const tag = sample ? { sample: true } : {};

  const rows = trades
    .filter((r) => (r.disclosedDate ?? r.txDate ?? '') >= from)
    .map((r) => ({ ...r, sector: r.ticker ? sectors[r.ticker] ?? null : null }))
    .sort((a, b) => (b.disclosedDate ?? '').localeCompare(a.disclosedDate ?? '') || (b.txDate ?? '').localeCompare(a.txDate ?? '') || (b.amountMin ?? 0) - (a.amountMin ?? 0));

  const recentFilings = filings
    .filter((f) => f.filedDate >= from)
    .sort((a, b) => b.filedDate.localeCompare(a.filedDate) || a.member.localeCompare(b.member));

  const disclosed = rows.map((r) => r.disclosedDate).filter(Boolean).sort();
  const stats = {
    trades: rows.length,
    buys: rows.filter((r) => r.side === 'buy').length,
    sells: rows.filter((r) => r.side === 'sell').length,
    members: new Set(rows.map((r) => `${r.chamber}|${r.member}`)).size,
    medianLagDays: median(rows.map((r) => r.lagDays).filter((n) => n != null)),
    firstDisclosedDate: disclosed[0] ?? null,
    latestDisclosedDate: disclosed[disclosed.length - 1] ?? null,
    latestTradeDate: rows.map((r) => r.txDate).filter(Boolean).sort().pop() ?? null,
    houseFilings: recentFilings.length,
    latestHouseFilingDate: recentFilings[0]?.filedDate ?? null,
  };
  const head = { generatedAt, ...tag, window: { from, to: today, days: windowDays }, sources, stats, coverage, notes };
  return {
    feed: { ...head, rows, filings: recentFilings.slice(0, 1500) },
    summary: { ...head, latest: rows.slice(0, 8), latestFilings: recentFilings.slice(0, 6) },
    tickers: [...new Set(rows.map((r) => r.ticker).filter(Boolean))].sort(),
  };
}
