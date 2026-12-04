// Turns parsed 13F filings into the JSON documents the website reads.
// Pure computation: no network, no clock other than `now`. The same function
// builds live data and the sample data set.

import { diffPositions, mergeCusipChanges, classify, priceFits, STATUS, SPLIT_RATIOS, SHARE_MATCH } from './diff.mjs';
import { prevQuarterEnd, quarterLabel, filingDeadline, daysBetween } from '../lib/dates.mjs';
import { prettyName } from '../lib/tickers.mjs';
import { links } from '../lib/links.mjs';

export const HOLDINGS_FORMS = new Set(['13F-HR', '13F-HR/A']);
export const NOTICE_FORMS = new Set(['13F-NT', '13F-NT/A']);

const byFiledAsc = (a, b) => (a.filedDate ?? '').localeCompare(b.filedDate ?? '') || String(a.accession).localeCompare(String(b.accession));

/**
 * Combine the filings a manager made for one quarter. An amendment either
 * restates the whole table or adds holdings that were left out (for example
 * after confidential treatment ends); the cover page says which.
 */
export function combineFilings(parsedList) {
  let positions = new Map();
  const filings = [];
  const notes = [];
  let flags = { confidentialOmitted: false, combinationReport: false, otherIncludedManagers: 0 };
  let last = null;

  for (const f of parsedList.slice().sort(byFiledAsc)) {
    const cover = f.cover ?? {};
    const isAmendment = /\/A$/.test(f.form ?? '') || cover.isAmendment;
    const type = String(cover.amendmentType ?? '').toUpperCase();
    let role = 'original';
    if (!isAmendment || positions.size === 0) {
      positions = new Map(f.positions.map((p) => [p.k, { ...p }]));
      role = isAmendment ? 'amendment (used as the base: the original is not on file here)' : 'original';
    } else if (type.includes('NEW')) {
      for (const p of f.positions) {
        const cur = positions.get(p.k);
        if (cur) { cur.value += p.value; cur.shares += p.shares; cur.lines += p.lines ?? 1; } else positions.set(p.k, { ...p });
      }
      role = 'amendment adding holdings';
    } else if (f.positions.length === 0) {
      role = 'amendment without a table (ignored)';
    } else {
      positions = new Map(f.positions.map((p) => [p.k, { ...p }]));
      role = 'amendment restating the table';
      if (!type) notes.push('An amendment did not state its type and was treated as a full restatement.');
    }
    flags = {
      confidentialOmitted: flags.confidentialOmitted || Boolean(cover.confidentialOmitted),
      combinationReport: flags.combinationReport || /COMBINATION/i.test(cover.reportType ?? ''),
      otherIncludedManagers: Math.max(flags.otherIncludedManagers, cover.otherIncludedManagers ?? 0),
    };
    for (const w of f.warnings ?? []) notes.push(w);
    filings.push({ accession: f.accession, form: f.form, filedDate: f.filedDate ?? null, acceptedAt: f.acceptedAt ?? null, role });
    last = f;
  }

  const list = [...positions.values()].filter((p) => p.shares > 0 || p.value > 0).sort((a, b) => b.value - a.value);
  return { positions: list, filings, notes, flags, managerName: last?.cover?.managerName ?? null };
}

function groupBy(list, keyFn) {
  const map = new Map();
  for (const item of list) {
    const k = keyFn(item);
    if (!map.has(k)) map.set(k, []);
    map.get(k).push(item);
  }
  return map;
}

function latestNotice(filings, latestHoldingsPeriod) {
  const notices = filings.filter((f) => NOTICE_FORMS.has(f.form) && f.period).sort((a, b) => b.period.localeCompare(a.period) || byFiledAsc(b, a));
  const n = notices[0];
  if (!n) return null;
  if (latestHoldingsPeriod && n.period <= latestHoldingsPeriod) return null;
  return { period: n.period, periodLabel: quarterLabel(n.period), filedDate: n.filedDate ?? null, accession: n.accession, reportedBy: n.reportedBy ?? [] };
}

const isCommon = (r) => r.type === 'SH' && !r.putCall;
const sum = (list, fn) => list.reduce((s, x) => s + (fn(x) || 0), 0);
const round = (n, dp = 4) => (n == null || !Number.isFinite(n) ? null : Number(n.toFixed(dp)));

/** Pick the quarter the dashboard reports on: the latest one that enough managers have filed for. */
export function chooseDashboardPeriod(periodCounts, total, minCoverage) {
  const periods = [...periodCounts.keys()].sort().reverse();
  if (!periods.length) return null;
  for (const p of periods) if (periodCounts.get(p) / Math.max(total, 1) >= minCoverage) return p;
  return periods.slice().sort((a, b) => periodCounts.get(b) - periodCounts.get(a) || b.localeCompare(a))[0];
}

export async function buildThirteenF({ managers, managerState = {}, loadFiling, cusipMap = {}, companies = {}, settings, now = new Date(), sample = false }) {
  const opt = settings.thirteenF;
  const generatedAt = now.toISOString();
  const tag = sample ? { sample: true } : {};
  const files = new Map();

  // ---- 1. Per manager: latest and previous quarter, combined and compared ----
  const entries = [];
  for (const m of managers) {
    const st = managerState[m.cik] ?? {};
    const all = st.filings ?? [];
    const byPeriod = groupBy(all.filter((f) => HOLDINGS_FORMS.has(f.form) && f.period), (f) => f.period);
    const periods = [...byPeriod.keys()].sort().reverse();
    const e = {
      cik: m.cik, label: m.label, name: st.name ?? null, note: m.note ?? null, error: st.error ?? null,
      checkedAt: st.checkedAt ?? null, notice: latestNotice(all, periods[0]), cur: null, prev: null, rows: [], pendingFilings: 0,
    };
    for (const [slot, period] of [['cur', periods[0]], ['prev', periods[1]]]) {
      if (!period) continue;
      const parsed = [];
      for (const f of byPeriod.get(period)) {
        const p = await loadFiling(m.cik, f.accession);
        if (p) parsed.push({ ...p, accession: f.accession, form: f.form, filedDate: f.filedDate ?? p.filedDate ?? null, acceptedAt: p.acceptedAt ?? f.acceptedAt ?? null });
        else e.pendingFilings += 1;
      }
      if (!parsed.length) continue;
      const combined = combineFilings(parsed);
      const latest = combined.filings[combined.filings.length - 1];
      e[slot] = { period, ...combined, value: sum(combined.positions, (p) => p.value), filedDate: latest.filedDate, acceptedAt: latest.acceptedAt, accession: latest.accession, form: latest.form };
    }
    // If the latest quarter could not be loaded, do not present the older one as current.
    if (!e.cur && e.prev) { e.cur = e.prev; e.prev = null; }
    entries.push(e);
  }

  // ---- 2. Dashboard quarter ----
  const withData = entries.filter((e) => e.cur);
  const periodCounts = new Map();
  for (const e of withData) periodCounts.set(e.cur.period, (periodCounts.get(e.cur.period) ?? 0) + 1);
  const period = chooseDashboardPeriod(periodCounts, entries.length, opt.minCoverage);
  const prevPeriod = period ? prevQuarterEnd(period) : null;

  // ---- 3. Rows per manager ----
  const lookup = (cusip) => {
    const hit = cusipMap[cusip];
    const ticker = hit && hit.t ? hit.t : null;
    const co = ticker ? companies[ticker] : null;
    return { ticker, mappedName: hit?.n ?? null, sector: co?.sector ?? null };
  };

  for (const e of entries) {
    if (!e.cur) continue;
    e.comparable = Boolean(e.prev && e.prev.period === prevQuarterEnd(e.cur.period));
    e.gap = Boolean(e.prev && !e.comparable);
    let rows = diffPositions(e.cur.positions, e.prev ? e.prev.positions : null);
    for (const r of rows) {
      const info = lookup(r.cusip);
      r.ticker = info.ticker;
      r.name = prettyName(r.issuer) || info.mappedName || r.cusip;
      r.sector = info.sector;
    }
    e.rows = mergeCusipChanges(rows);
  }

  // ---- 3b. Stock splits ----
  // A split multiplies every holder's share count without any trading. Where the
  // evidence confirms one (see confirmSplits), restate everyone's earlier share
  // count so "added" and "reduced" describe trading, not the split.
  const splits = confirmSplits(entries, (ticker) => (ticker ? companies[ticker]?.soHist : null));
  for (const e of entries) {
    for (const r of e.rows ?? []) {
      if (!isCommon(r) || !(r.prevShares > 0)) continue;
      const key = `${pairKey(e)}|${r.cusip}`;
      const sp = splits.confirmed.get(key);
      if (sp) {
        r.prevShares = sp.reverse ? r.prevShares / sp.ratio : r.prevShares * sp.ratio;
        const unchanged = r.shares > 0 && Math.abs(r.shares - r.prevShares) / r.prevShares < SHARE_MATCH; // fractional shares are cashed out
        r.status = unchanged ? STATUS.UNCHANGED : classify(r.shares, r.prevShares);
        r.dShares = unchanged ? 0 : Math.round(r.shares - r.prevShares);
        r.dPct = unchanged ? 0 : (r.shares - r.prevShares) / r.prevShares;
        r.prevShares = Math.round(r.prevShares);
        r.split = { ratio: sp.ratio, reverse: sp.reverse, adjusted: true };
        continue;
      }
      // Looks like a split but the ratio cannot be pinned down: flag it, change nothing.
      const maybe = splits.suspected.get(key);
      if (maybe && r.shares > 0 && !r.split) r.split = { ratio: maybe.ratio, reverse: maybe.reverse };
    }
  }

  for (const e of entries) {
    if (!e.cur) continue;
    const rows = e.rows;
    const total = e.cur.value || 0;
    for (const r of rows) r.w = total > 0 ? r.value / total : 0;
    rows.sort((a, b) => b.value - a.value || (b.prevValue ?? 0) - (a.prevValue ?? 0));
    e.counts = { new: 0, added: 0, reduced: 0, sold_out: 0, unchanged: 0 };
    if (e.prev) for (const r of rows) e.counts[r.status] += 1;
    const held = rows.filter((r) => r.value > 0);
    const weights = held.map((r) => r.w).sort((a, b) => b - a);
    e.concentration = {
      positions: held.length,
      top1: round(weights[0] ?? 0),
      top5: round(sum(weights.slice(0, 5), (w) => w)),
      top10: round(sum(weights.slice(0, 10), (w) => w)),
      hhi: Math.round(sum(weights, (w) => w * w) * 10_000),
    };
    const sectorMap = new Map();
    for (const r of held) sectorMap.set(r.sector ?? 'Not classified', (sectorMap.get(r.sector ?? 'Not classified') ?? 0) + r.w);
    e.sectors = [...sectorMap.entries()].map(([sector, w]) => ({ sector, w: round(w) })).sort((a, b) => b.w - a.w);
  }

  // ---- 4. Securities across managers ----
  const securities = new Map(); // ticker -> aggregate
  const largestNew = [];
  for (const e of entries) {
    if (!e.cur) continue;
    const onPeriod = e.cur.period === period;
    e.rows.forEach((r, i) => {
      if (!r.ticker) return;
      let s = securities.get(r.ticker);
      if (!s) {
        s = { t: r.ticker, name: r.name, sector: r.sector, cusips: new Set(), holders: [], options: [], value: 0, shares: 0, holderCount: 0, buyers: 0, sellers: 0, newCount: 0, soldOut: 0, estBought: 0, estSold: 0, splitFlag: false };
        securities.set(r.ticker, s);
      }
      s.cusips.add(r.cusip);
      const base = {
        cik: e.cik, label: e.label, period: e.cur.period, shares: r.shares, value: Math.round(r.value), w: round(r.w),
        status: r.status, dShares: r.dShares, dPct: round(r.dPct), dValue: r.dValue == null ? null : Math.round(r.dValue),
        rank: r.value > 0 ? i + 1 : null, split: r.split ?? null,
      };
      if (!isCommon(r)) { s.options.push({ ...base, putCall: r.putCall, type: r.type }); return; }
      s.holders.push(base);
      if (!onPeriod) return; // counted in totals only when the manager has filed for the dashboard quarter
      if (r.shares > 0) { s.holderCount += 1; s.value += r.value; s.shares += r.shares; }
      if (!e.comparable) return;
      if (r.split && !r.split.adjusted) { s.splitFlag = true; return; } // unconfirmed: leave out of the buy/sell counts
      const px = r.shares > 0 ? r.value / r.shares : null;
      const prevPx = r.prevShares > 0 ? r.prevValue / r.prevShares : null;
      if (r.status === STATUS.NEW || r.status === STATUS.ADDED) {
        s.buyers += 1;
        if (r.status === STATUS.NEW) { s.newCount += 1; largestNew.push({ t: r.ticker, name: r.name, sector: r.sector, cik: e.cik, label: e.label, value: Math.round(r.value), shares: r.shares, w: round(r.w) }); }
        if (px != null) s.estBought += r.dShares * px;
      } else if (r.status === STATUS.REDUCED || r.status === STATUS.SOLD_OUT) {
        s.sellers += 1;
        if (r.status === STATUS.SOLD_OUT) s.soldOut += 1;
        const p = r.status === STATUS.SOLD_OUT ? prevPx : px ?? prevPx;
        if (p != null) s.estSold += -r.dShares * p;
      }
    });
  }

  const secList = [...securities.values()];
  for (const s of secList) {
    const co = companies[s.t];
    s.so = co?.so ?? null;
    s.pctOfShares = s.so?.val > 0 && s.shares > 0 && s.shares <= s.so.val ? round(s.shares / s.so.val) : null;
    if (!s.sector && co?.sector) s.sector = co.sector;
    if (co?.name && s.name === s.name.toUpperCase()) s.name = prettyName(co.name);
    s.holders.sort((a, b) => b.value - a.value);
  }

  const summaryRow = (s) => ({
    t: s.t, name: s.name, sector: s.sector ?? null, holders: s.holderCount, value: Math.round(s.value), shares: s.shares,
    buyers: s.buyers, sellers: s.sellers, newCount: s.newCount, soldOut: s.soldOut,
    estBought: Math.round(s.estBought), estSold: Math.round(s.estSold), net: Math.round(s.estBought - s.estSold),
    pctOfShares: s.pctOfShares, top: s.holders.filter((h) => h.period === period && h.shares > 0).slice(0, 3).map((h) => h.label),
    split: s.splitFlag || undefined,
  });

  const n = opt.rankingSize;
  const mostBought = secList.filter((s) => s.buyers > 0).sort((a, b) => b.buyers - a.buyers || b.estBought - a.estBought).slice(0, n).map(summaryRow);
  const mostSold = secList.filter((s) => s.sellers > 0).sort((a, b) => b.sellers - a.sellers || b.estSold - a.estSold).slice(0, n).map(summaryRow);
  largestNew.sort((a, b) => b.value - a.value);
  const consensus = secList.filter((s) => s.holderCount >= 2).sort((a, b) => b.holderCount - a.holderCount || b.value - a.value).slice(0, opt.consensusMax).map(summaryRow);

  // ---- 5. Manager summaries and per-investor documents ----
  const managerRows = [];
  for (const e of entries) {
    const managerUrl = links.thirteenF.manager(e.cik);
    let status = 'ok';
    let statusText = null;
    if (!e.cur) {
      if (e.notice) { status = 'notice'; statusText = noticeText(e.notice); }
      else if (e.error) { status = 'error'; statusText = e.error; }
      else if (e.pendingFilings > 0) { status = 'pending'; statusText = 'Filings found; holdings are still being downloaded.'; }
      else if (e.checkedAt) { status = 'none'; statusText = 'No Form 13F holdings report found for this CIK.'; }
      else { status = 'pending'; statusText = 'Not checked yet.'; }
    } else if (e.notice) { status = 'notice'; statusText = noticeText(e.notice); }
    else if (period && e.cur.period < period) { status = 'behind'; statusText = `No holdings report for ${quarterLabel(period)} yet. Latest on file: ${quarterLabel(e.cur.period)}.`; }

    const summary = {
      cik: e.cik, label: e.label, name: e.name ?? e.cur?.managerName ?? null, status, statusText, managerUrl,
      period: e.cur?.period ?? null, periodLabel: e.cur ? quarterLabel(e.cur.period) : null,
      filedDate: e.cur?.filedDate ?? null, accession: e.cur?.accession ?? null,
      filingUrl: e.cur ? links.thirteenF.filing(e.cur.accession) : null,
      value: e.cur ? Math.round(e.cur.value) : null, prevValue: e.prev ? Math.round(e.prev.value) : null,
      valueChange: e.cur && e.prev && e.prev.value > 0 ? round(e.cur.value / e.prev.value - 1) : null,
      positions: e.concentration?.positions ?? null, comparable: Boolean(e.comparable),
      prevPeriod: e.prev?.period ?? null, counts: e.prev ? e.counts : null,
      top: e.rows.filter((r) => r.value > 0).slice(0, 3).map((r) => ({ t: r.ticker, name: r.name, w: round(r.w) })),
      top10: e.concentration?.top10 ?? null,
    };
    managerRows.push(summary);

    const maxRows = opt.maxRowsPerInvestor;
    const ranked = e.rows.slice().sort((a, b) => Math.max(b.value, b.prevValue ?? 0) - Math.max(a.value, a.prevValue ?? 0));
    const shown = new Set(ranked.slice(0, maxRows));
    const doc = {
      generatedAt, ...tag, ...summary, note: e.note,
      notice: e.notice,
      cur: e.cur ? filingMeta(e.cik, e.cur) : null,
      prev: e.prev ? filingMeta(e.cik, e.prev) : null,
      gap: Boolean(e.gap),
      concentration: e.concentration ?? null,
      sectors: e.sectors ?? [],
      rowsTotal: e.rows.length,
      rowsShown: Math.min(e.rows.length, maxRows),
      rows: e.rows.filter((r) => shown.has(r)).map((r) => ({
        t: r.ticker, name: r.name, cls: r.cls, cusip: r.cusip, pc: r.putCall, type: r.type, sector: r.sector,
        value: Math.round(r.value), w: round(r.w), shares: r.shares,
        pValue: r.prevValue == null ? null : Math.round(r.prevValue), pShares: r.prevShares,
        status: r.status, dShares: r.dShares, dPct: round(r.dPct), dValue: r.dValue == null ? null : Math.round(r.dValue),
        split: r.split ?? undefined, cusipChanged: r.cusipChanged ?? undefined,
      })),
    };
    files.set(`13f/investor/${e.cik}.json`, doc);
  }

  const onPeriod = entries.filter((e) => e.cur && e.cur.period === period);
  const comparableCount = onPeriod.filter((e) => e.comparable).length;
  const filedDates = onPeriod.map((e) => e.cur.filedDate).filter(Boolean).sort();
  const head = {
    generatedAt, ...tag,
    period, periodLabel: period ? quarterLabel(period) : null,
    prevPeriod, prevPeriodLabel: prevPeriod ? quarterLabel(prevPeriod) : null,
    deadline: period ? filingDeadline(period) : null,
    firstFiledDate: filedDates[0] ?? null,
    latestFiledDate: filedDates[filedDates.length - 1] ?? null,
    coverage: {
      tracked: entries.length, filed: onPeriod.length, comparable: comparableCount,
      missing: managerRows.filter((m) => m.period !== period).map((m) => ({ cik: m.cik, label: m.label, status: m.status, statusText: m.statusText, period: m.period })),
    },
  };

  managerRows.sort((a, b) => (b.value ?? -1) - (a.value ?? -1));
  files.set('13f/managers.json', { ...head, managers: managerRows });
  files.set('13f/dashboard.json', {
    ...head,
    totals: { value: Math.round(sum(onPeriod, (e) => e.cur.value)), securities: secList.filter((s) => s.holderCount > 0).length },
    mostBought, mostSold, largestNew: largestNew.slice(0, n), consensus: consensus.slice(0, 15),
  });
  files.set('13f/consensus.json', { ...head, rows: consensus });

  // Stock pages are stored in 27 shards keyed by the ticker's first character,
  // so a refresh writes 27 documents instead of thousands.
  const shards = new Map();
  for (const s of secList) {
    const letter = /^[A-Z]/.test(s.t) ? s.t[0] : '0';
    if (!shards.has(letter)) shards.set(letter, {});
    shards.get(letter)[s.t] = {
      t: s.t, name: s.name, sector: s.sector ?? null, cusips: [...s.cusips].sort(), period,
      totals: { holders: s.holderCount, value: Math.round(s.value), shares: s.shares, buyers: s.buyers, sellers: s.sellers, newCount: s.newCount, soldOut: s.soldOut, estBought: Math.round(s.estBought), estSold: Math.round(s.estSold) },
      so: s.so, pctOfShares: s.pctOfShares, holders: s.holders, options: s.options.sort((a, b) => b.value - a.value),
    };
  }
  for (const letter of '0ABCDEFGHIJKLMNOPQRSTUVWXYZ') {
    files.set(`13f/stocks/${letter}.json`, { generatedAt, ...tag, period, periodLabel: head.periodLabel, stocks: shards.get(letter) ?? {} });
  }

  const ranked = secList.slice().sort((a, b) => b.value - a.value || b.holders.length - a.holders.length);
  files.set('13f/search.json', {
    generatedAt, ...tag,
    stocks: ranked.slice(0, 4000).map((s) => [s.t, s.name]),
    investors: managerRows.map((m) => [m.cik, m.label]),
  });

  return {
    files,
    universe: ranked.map((s) => s.t),
    stats: { managers: entries.length, withData: withData.length, period, securities: secList.length, unmappedCusips: countUnmapped(entries) },
  };
}

/**
 * Share count after / before, from the company's own cover-page figures: the
 * last one dated on or before the earlier quarter-end against the first one
 * dated on or after the later quarter-end. null when either is missing or too
 * far from the quarter to say anything about it.
 * @param hist [[isoDate, shares], ...] oldest first
 */
export function outstandingRatio(hist, prevPeriod, curPeriod) {
  if (!Array.isArray(hist) || hist.length < 2) return null;
  let before = null;
  let after = null;
  for (const [end, val] of hist) {
    if (!(val > 0) || !end) continue;
    if (end <= prevPeriod) before = [end, val];
    else if (end >= curPeriod && !after) after = [end, val];
  }
  if (!before || !after) return null;
  if (daysBetween(before[0], prevPeriod) > 140 || daysBetween(curPeriod, after[0]) > 140) return null;
  return after[1] / before[1];
}

/**
 * Decide which securities had a stock split between the two quarters.
 *
 * A fall in implied price by a split ratio is necessary but proves little on
 * its own: prices do halve, and a manager can double a position after a fall.
 * A split is confirmed, and every holder restated, only when the price fits
 * AND one of these holds:
 *
 *   a. two or more holders' share counts moved by exactly the ratio, and they
 *      outnumber holders whose count did not move at all;
 *   b. no holder's count stayed the same, and the company's own reported share
 *      count grew by the same ratio (within 6%) across the quarter;
 *   c. the ratio is 4 or more, no holder's count stayed the same, and one
 *      holder matches the ratio exactly.
 *
 * Where a large split is likely but its ratio cannot be pinned down (ratio 4
 * or more by price, nobody unchanged, every holder's count jumped), the
 * security is only "suspected": rows are flagged, nothing is restated, and
 * they are left out of the buyer and seller counts. The same goes for a lone
 * exact match at a small ratio (flagged per row by diff.mjs).
 *
 * @param historyFor (ticker) -> [[isoDate, sharesOutstanding], ...] | null
 * @returns {{ confirmed: Map, suspected: Map }} keyed "<quarter pair>|<cusip>"
 */
export function confirmSplits(entries, historyFor = () => null) {
  // Managers comparing different quarter pairs are never mixed.
  const groups = new Map();
  for (const e of entries) {
    if (!e.cur || !e.prev) continue;
    for (const r of e.rows ?? []) {
      if (!isCommon(r) || !(r.shares > 0 && r.prevShares > 0 && r.value > 0 && r.prevValue > 0)) continue;
      const key = `${pairKey(e)}|${r.cusip}`;
      let g = groups.get(key);
      if (!g) {
        g = { cur: e.cur.period, prev: e.prev.period, ticker: r.ticker ?? null, shares: [], prices: [] };
        groups.set(key, g);
      }
      g.shares.push(r.shares / r.prevShares);
      g.prices.push((r.prevValue / r.prevShares) / (r.value / r.shares));
    }
  }

  const confirmed = new Map();
  const suspected = new Map();
  for (const [key, g] of groups) {
    const prices = g.prices.slice().sort((a, b) => a - b);
    const price = prices[Math.floor(prices.length / 2)];
    const candidates = [];
    for (const r of SPLIT_RATIOS) {
      for (const signed of [r, 1 / r]) {
        if (!priceFits(price, signed)) continue;
        candidates.push({
          ratio: r, reverse: signed < 1, signed,
          fit: Math.abs(Math.log(price / signed)),
          votes: g.shares.filter((x) => Math.abs(x / signed - 1) < SHARE_MATCH).length,
        });
      }
    }
    if (!candidates.length) continue;
    const stay = g.shares.filter((x) => Math.abs(x - 1) < SHARE_MATCH).length;
    const top = candidates.slice().sort((a, b) => b.votes - a.votes || a.fit - b.fit)[0]; // an exact holder match says more about the ratio than the price does
    const reported = stay === 0 ? outstandingRatio(historyFor(g.ticker), g.prev, g.cur) : null;
    const byShareCount = reported == null ? null : candidates.find((c) => Math.abs(reported / c.signed - 1) < 0.06);

    let hit = null;
    if (top.votes >= 2 && top.votes > stay) hit = { ...top, evidence: 'holders' };
    else if (byShareCount) hit = { ...byShareCount, evidence: 'share-count' };
    else if (stay === 0 && top.votes >= 1 && top.ratio >= 4) hit = { ...top, evidence: 'holder-and-ratio' };
    if (hit) {
      confirmed.set(key, { ratio: hit.ratio, reverse: hit.reverse, evidence: hit.evidence });
      continue;
    }

    const best = candidates.slice().sort((a, b) => a.fit - b.fit)[0];
    const everyoneJumped = g.shares.every((x) => (best.reverse ? x < 1 / 1.5 : x > 1.5));
    if (stay === 0 && best.ratio >= 4 && everyoneJumped) suspected.set(key, { ratio: best.ratio, reverse: best.reverse });
  }
  return { confirmed, suspected };
}

const pairKey = (e) => `${e.cur?.period ?? ''}>${e.prev?.period ?? ''}`;

function noticeText(n) {
  const who = (n.reportedBy ?? []).map((m) => m.name).filter(Boolean);
  return who.length
    ? `Filed a 13F notice for ${n.periodLabel}: its holdings are reported by ${who.join(', ')}.`
    : `Filed a 13F notice for ${n.periodLabel}: its holdings are reported by another manager.`;
}

function filingMeta(cik, slot) {
  return {
    period: slot.period, periodLabel: quarterLabel(slot.period), filedDate: slot.filedDate, acceptedAt: slot.acceptedAt,
    accession: slot.accession, form: slot.form, filingUrl: links.thirteenF.filing(slot.accession), officialUrl: links.official.filingIndex(cik, slot.accession),
    value: Math.round(slot.value), positions: slot.positions.length,
    confidentialOmitted: slot.flags.confidentialOmitted, combinationReport: slot.flags.combinationReport,
    otherIncludedManagers: slot.flags.otherIncludedManagers,
    filings: slot.filings.map((f) => ({ ...f, url: links.thirteenF.filing(f.accession), officialUrl: links.official.filingIndex(cik, f.accession) })),
    notes: [...new Set(slot.notes)].slice(0, 6),
  };
}

function countUnmapped(entries) {
  const set = new Set();
  for (const e of entries) for (const r of e.rows) if (!r.ticker) set.add(r.cusip);
  return set.size;
}
