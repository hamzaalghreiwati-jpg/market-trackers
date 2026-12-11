#!/usr/bin/env node
// Builds the sample data set in public/sample-data/.
//
// The site shows these files until the live feeds have run. Everything here is
// randomly generated from a fixed seed: the securities, insiders and members
// of Congress are fictional ("Example ...", "Sample ..."), and the figures
// attached to the tracked managers are invented. Each document carries
// "sample": true and the site labels it as sample data wherever it is shown.
//
// The documents are produced by the same builder functions as the live
// pipeline, so their shape always matches what the pages expect.

import { mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { settings, activeManagers } from '../src/lib/config.mjs';
import { buildThirteenF } from '../src/thirteenf/aggregate.mjs';
import { buildForm4Feed } from '../src/form4/feed.mjs';
import { buildCongressFeed } from '../src/congress/feed.mjs';
import { parseAmount } from '../src/congress/normalize.mjs';
import { addDays, isoDate, isWeekday, weekdaysBetween, daysBetween } from '../src/lib/dates.mjs';
import { coverageNotes } from '../src/congress/job.mjs';

const OUT = join(dirname(fileURLToPath(import.meta.url)), '..', 'public', 'sample-data');
const nowArg = process.argv.find((a) => a.startsWith('--now='));
const NOW = new Date(nowArg ? nowArg.slice(6) : '2026-12-03T05:10:00Z');
const TODAY = isoDate(NOW);
const CUR = '2026-09-30';
const PREV = '2026-06-30';
const PREV2 = '2026-03-31';

// ---- seeded random numbers (same output on every run) ----
function mulberry32(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const rnd = mulberry32(20261203);
const between = (lo, hi) => lo + (hi - lo) * rnd();
const int = (lo, hi) => Math.floor(between(lo, hi + 1));
const pick = (list) => list[Math.floor(rnd() * list.length)];
const chance = (p) => rnd() < p;
const gauss = () => Math.sqrt(-2 * Math.log(1 - rnd())) * Math.cos(2 * Math.PI * rnd());
function shuffle(list) {
  const a = list.slice();
  for (let i = a.length - 1; i > 0; i -= 1) { const j = Math.floor(rnd() * (i + 1)); [a[i], a[j]] = [a[j], a[i]]; }
  return a;
}

// ---- fictional securities ----
const NAMES = {
  Technology: ['Semiconductor Corp', 'Cloud Software Inc', 'Devices Inc', 'Data Systems', 'Networks Corp', 'Payments Technology', 'AI Platforms', 'Cyber Security'],
  Communication: ['Media Holdings', 'Telecom Corp', 'Streaming Co', 'Interactive Inc'],
  'Health care': ['Pharma Inc', 'Biotech Corp', 'Medical Devices', 'Health Plans', 'Diagnostics', 'Therapeutics'],
  Financials: ['Bancorp', 'Financial Group', 'Insurance Holdings', 'Capital Markets', 'Card Services', 'Asset Management'],
  'Real estate': ['Realty Trust', 'Towers REIT', 'Logistics Properties'],
  'Consumer discretionary': ['Retail Group', 'Motors Inc', 'Home Improvement', 'Restaurants', 'Travel & Leisure', 'Apparel Co', 'E-Commerce'],
  'Consumer staples': ['Foods Co', 'Beverages', 'Household Products', 'Grocers'],
  Industrials: ['Aerospace', 'Machinery', 'Railroads', 'Logistics', 'Building Products', 'Defense Systems', 'Airlines'],
  Energy: ['Energy Co', 'Oil & Gas', 'Pipelines', 'Oilfield Services'],
  Materials: ['Chemicals', 'Mining Corp', 'Packaging', 'Steel'],
  Utilities: ['Electric Power', 'Gas Utilities', 'Water Works'],
};
const securities = [];
for (const [sector, names] of Object.entries(NAMES)) {
  for (const n of names) {
    const i = securities.length + 1;
    securities.push({ t: `EX${String(i).padStart(2, '0')}`, name: `Example ${n}`, sector, cusip: `SMPL${String(i).padStart(5, '0')}`, cik: String(9_000_000 + i) });
  }
}
securities.push({ t: 'EXA.B', name: 'Example Holdings Class B', sector: 'Financials', cusip: 'SMPL00901', cik: '9000901' });
securities.push({ t: 'EXIX', name: 'Example Index Fund ETF', sector: null, cusip: 'SMPL00902', cik: null });
const SPLIT_TICKER = 'EX29'; // Example Motors: 4-for-1 split between the two quarters
const SPLIT_DATE = '2026-08-17';

// ---- one year of daily prices per security (random walk) ----
const tradingDays = weekdaysBetween(addDays(TODAY, -366), addDays(TODAY, -1)).reverse();
for (const s of securities) {
  const drift = between(-0.0004, 0.0011);
  const vol = between(0.011, 0.027);
  let p = Math.exp(between(Math.log(18), Math.log(520)));
  s.series = tradingDays.map((d) => {
    p *= Math.exp(drift + vol * gauss());
    return [d, Math.round(p * 100) / 100];
  });
  s.priceOn = (iso) => {
    let last = s.series[0][1];
    for (const [d, c] of s.series) { if (d > iso) break; last = c; }
    return last;
  };
  s.last = s.series[s.series.length - 1][1];
  s.sharesOutstanding = Math.round(between(0.2, 9) * 1e9 / (s.last / 50)) || 1e9;
}
const bySymbol = Object.fromEntries(securities.map((s) => [s.t, s]));
// What a filing made at the time would have shown: before the split, 4x the price and a quarter of the shares.
const unadjustedPrice = (s, iso) => s.priceOn(iso) * (s.t === SPLIT_TICKER && iso < SPLIT_DATE ? 4 : 1);

// ---- 13F: invented portfolios for the tracked managers ----
const managers = activeManagers();
const SIZES_BN = [287, 14.8, 6.1, 4.9, 7.2, 2.4, 3.9, 6.6, 26, 31, 13.5, 34, 9.8, 18.2, 4.4, 5.3, 3.6, 21.5, 71, 44];
const COUNTS = [41, 12, 30, 22, 36, 26, 38, 48, 24, 44, 28, 52, 13, 34, 10, 15, 9, 55, 60, 21];
const BEHIND = new Set([14, 16]); // two managers have not filed for the latest quarter in the sample
const WITH_AMENDMENT = 3;
const WITH_OPTIONS = new Set([2, 4, 7, 11, 18]);

function position(sec, shares, periodIso, extra = {}) {
  const price = unadjustedPrice(sec, periodIso);
  return { k: `${sec.cusip}|${extra.putCall ?? ''}|SH`, cusip: sec.cusip, issuer: sec.name, cls: extra.cls ?? 'COM', putCall: extra.putCall ?? null, type: 'SH', value: Math.round(shares * price), shares: Math.round(shares), lines: 1 };
}

const managerState = {};
const filingStore = {};
managers.forEach((m, idx) => {
  const total = (SIZES_BN[idx % SIZES_BN.length] ?? 5) * 1e9;
  const n = Math.min(COUNTS[idx % COUNTS.length] ?? 20, securities.length - 4);
  const held = shuffle(securities).slice(0, n);
  const alpha = between(0.55, 1.35);
  const raw = held.map((_, i) => 1 / (i + 1) ** alpha);
  const sumRaw = raw.reduce((a, b) => a + b, 0);
  const latest = BEHIND.has(idx) ? PREV : CUR;
  const earlier = BEHIND.has(idx) ? PREV2 : PREV;

  const cur = [];
  const prev = [];
  held.forEach((sec, i) => {
    const curShares = (total * raw[i] / sumRaw) / unadjustedPrice(sec, latest);
    cur.push(position(sec, curShares, latest));
    const r = rnd();
    let prevShares;
    if (r < 0.12) prevShares = 0; // new position
    else if (r < 0.42) prevShares = curShares / (1 + between(0.03, 0.9)); // added
    else if (r < 0.68) prevShares = curShares / (1 - between(0.03, 0.6)); // reduced
    else prevShares = curShares; // unchanged
    // A split multiplies the share count without any trading.
    if (sec.t === SPLIT_TICKER && earlier < SPLIT_DATE && latest >= SPLIT_DATE) prevShares /= 4;
    if (prevShares > 0) prev.push(position(sec, prevShares, earlier));
  });
  const others = shuffle(securities.filter((s) => !held.includes(s))).slice(0, int(1, 5));
  for (const sec of others) prev.push(position(sec, (total * between(0.002, 0.03)) / unadjustedPrice(sec, earlier), earlier)); // sold out since
  if (WITH_OPTIONS.has(idx)) {
    for (const sec of shuffle(held).slice(0, int(1, 3))) {
      const pc = chance(0.5) ? 'Put' : 'Call';
      const shares = Math.round(between(50_000, 900_000) / 100) * 100;
      cur.push(position(sec, shares, latest, { putCall: pc }));
      if (chance(0.5)) prev.push(position(sec, shares * between(0.5, 1.5), earlier, { putCall: pc }));
    }
  }

  const filedCur = latest === CUR ? pick(['2026-11-12', '2026-11-13', '2026-11-16', '2026-11-16', '2026-11-16']) : pick(['2026-08-13', '2026-08-14']);
  const filedPrev = earlier === PREV ? pick(['2026-08-13', '2026-08-14', '2026-08-14']) : '2026-05-15';
  const acc = (suffix) => `SAMPLE-${m.cik}-${suffix}`;
  const filings = [{ accession: acc('B'), form: '13F-HR', filedDate: filedCur, period: latest }, { accession: acc('A'), form: '13F-HR', filedDate: filedPrev, period: earlier }];
  const cover = (extra = {}) => ({ isAmendment: false, reportType: '13F HOLDINGS REPORT', managerName: m.label.toUpperCase(), confidentialOmitted: idx === 8, otherIncludedManagers: idx === 0 ? 14 : 0, ...extra });
  filingStore[acc('B')] = { cover: cover(), positions: cur, warnings: [], acceptedAt: `${filedCur}T21:0${idx % 10}:04.000Z` };
  filingStore[acc('A')] = { cover: cover(), positions: prev, warnings: [], acceptedAt: `${filedPrev}T20:1${idx % 10}:31.000Z` };
  if (idx === WITH_AMENDMENT) {
    // An amendment that restates the table two weeks after the original.
    filings.unshift({ accession: acc('C'), form: '13F-HR/A', filedDate: addDays(filedCur, 14), period: latest });
    filingStore[acc('C')] = { cover: cover({ isAmendment: true, amendmentType: 'RESTATEMENT' }), positions: cur, warnings: [], acceptedAt: `${addDays(filedCur, 14)}T15:22:10.000Z` };
    filingStore[acc('B')] = { ...filingStore[acc('B')], positions: cur.slice(0, -2) };
  }
  managerState[m.cik] = { name: null, checkedAt: NOW.toISOString(), filings };
});

const cusipMap = Object.fromEntries(securities.map((s) => [s.cusip, { t: s.t, n: s.name }]));
const companies = Object.fromEntries(securities.map((s) => [s.t, {
  cik: s.cik, sector: s.sector, name: s.name,
  so: s.cik ? { val: s.sharesOutstanding, end: '2026-10-23', filed: '2026-10-30', form: '10-Q' } : null,
}]));

const { files: f13, universe } = await buildThirteenF({
  managers, managerState, loadFiling: async (_cik, acc) => filingStore[acc] ?? null, cusipMap, companies, settings, now: NOW, sample: true,
});

// Sample accession numbers are not real, so links to "the original filing" would be dead, and a
// sample page must not look as if it were read from a real source: drop every link.
for (const [key, doc] of f13) {
  if (key === '13f/managers.json') for (const m of doc.managers) { m.filingUrl = null; m.managerUrl = null; m.accession = null; }
  if (key.startsWith('13f/investor/')) {
    doc.filingUrl = null;
    doc.managerUrl = null;
    doc.accession = null;
    for (const slot of [doc.cur, doc.prev]) if (slot) { slot.filingUrl = null; slot.officialUrl = null; slot.accession = null; for (const f of slot.filings) { f.url = null; f.officialUrl = null; f.accession = null; } }
  }
}

// ---- Form 4: fictional insiders trading the fictional companies ----
const ROLES = [['CEO', 'Chief Executive Officer, Director'], ['CFO', 'Chief Financial Officer'], ['Chair', 'Executive Chairman, Director'], ['Officer', 'EVP, General Counsel'], ['Officer', 'Chief Operating Officer'], ['Officer', 'SVP, Sales'], ['Director', 'Director'], ['Director', 'Director'], ['Director', 'Director'], ['10% owner', '10% owner'], ['Other', 'Former officer']];
const stocks = securities.filter((s) => s.cik);
const f4From = addDays(TODAY, -settings.form4.windowDays);
const f4To = addDays(TODAY, -1);
const f4Days = weekdaysBetween(f4From, f4To);
let insiderSeq = 0;
const insiders = new Map(); // issuer -> [{name, cik, role}]
function insiderFor(sec, forceNew = false) {
  const list = insiders.get(sec.t) ?? [];
  insiders.set(sec.t, list);
  if (!forceNew && list.length && chance(0.45)) return pick(list);
  insiderSeq += 1;
  const [group, text] = pick(ROLES);
  const who = { name: `Sample Insider ${String(insiderSeq).padStart(3, '0')}`, cik: String(8_000_000 + insiderSeq), group, text };
  list.push(who);
  return who;
}
function businessDaysAfter(iso, n) {
  let d = iso;
  let left = n;
  while (left > 0) { d = addDays(d, 1); if (isWeekday(d)) left -= 1; }
  return d;
}
let f4seq = 0;
function insiderRow(sec, who, txDate, code, value, extra = {}) {
  f4seq += 1;
  const price = Math.round(sec.priceOn(txDate) * between(0.985, 1.015) * 100) / 100;
  const shares = Math.max(100, Math.round(value / price / 10) * 10);
  let filedDate = businessDaysAfter(txDate, extra.lag ?? pick([1, 2, 2, 2, 2, 3]));
  if (filedDate > f4To) filedDate = f4To;
  return {
    accession: `SAMPLE-F4-${String(f4seq).padStart(5, '0')}`, filedDate, acceptedAt: `${filedDate}T${String(int(13, 22)).padStart(2, '0')}:${String(int(0, 59)).padStart(2, '0')}:00.000Z`,
    txDate, issuerCik: sec.cik, ticker: sec.t, issuer: sec.name, owner: who.name, ownerCik: who.cik, owners: 1,
    roleGroup: who.group, role: who.text, code, shares, price, value: Math.round(shares * price),
    sharesAfter: Math.round(shares * between(1.2, 40)), ownership: chance(0.8) ? 'D' : 'I',
    plan: code === 'S' ? (chance(0.55) ? 1 : 0) : 0, amend: extra.amend ?? 0, sector: sec.sector,
  };
}
const f4rows = [];
const tradeDays = f4Days.filter((d) => d <= addDays(f4To, -1));
for (let i = 0; i < 230; i += 1) {
  const sec = pick(stocks);
  const code = chance(0.3) ? 'P' : 'S';
  const value = Math.exp(code === 'P' ? between(Math.log(12_000), Math.log(2_500_000)) : between(Math.log(40_000), Math.log(38_000_000)));
  f4rows.push(insiderRow(sec, insiderFor(sec), pick(tradeDays), code, value, { amend: chance(0.03) ? 1 : 0 }));
}
// Three companies where several different insiders bought within days of each other.
for (const [ticker, count, startBack] of [['EX14', 5, 16], ['EX46', 4, 9], ['EX33', 3, 22]]) {
  const sec = bySymbol[ticker];
  const start = addDays(TODAY, -startBack);
  for (let i = 0; i < count; i += 1) {
    let d = addDays(start, int(0, 8));
    while (!isWeekday(d)) d = addDays(d, 1);
    f4rows.push(insiderRow(sec, insiderFor(sec, true), d, 'P', Math.exp(between(Math.log(60_000), Math.log(1_800_000)))));
  }
}
const f4daysDoc = f4Days.map((d) => ({ date: d, status: 'done', filings: int(640, 1480), done: 0, failed: int(0, 2) })).map((d) => ({ ...d, done: d.filings }));
const { feed: f4feed, summary: f4summary, tickers: f4tickers } = buildForm4Feed({ rows: f4rows, days: f4daysDoc, settings, now: NOW, sample: true, window: { from: f4From, to: f4To, days: settings.form4.windowDays } });

// ---- Congress: fictional members ----
const STATES = ['CA', 'TX', 'NY', 'FL', 'OH', 'WA', 'GA', 'IL', 'PA', 'NC', 'AZ', 'MA', 'VA', 'CO', 'TN'];
const AMOUNTS = ['$1,001 - $15,000', '$1,001 - $15,000', '$1,001 - $15,000', '$15,001 - $50,000', '$15,001 - $50,000', '$50,001 - $100,000', '$100,001 - $250,000', '$250,001 - $500,000', '$1,000,001 - $5,000,000'];
const members = Array.from({ length: 22 }, (_, i) => {
  const chamber = i % 4 === 0 ? 'Senate' : 'House';
  return { chamber, member: `Sample Member ${String(i + 1).padStart(2, '0')}`, state: pick(STATES), district: chamber === 'House' ? String(int(1, 30)) : null };
});
const congressTrades = [];
for (let i = 0; i < 96; i += 1) {
  const m = pick(members);
  const sec = pick(stocks);
  const lag = int(4, 44);
  const disclosedDate = addDays(TODAY, -int(1, 110));
  const txDate = addDays(disclosedDate, -lag);
  const typeText = pick(['Purchase', 'Purchase', 'Sale (Full)', 'Sale (Partial)', 'Sale (Partial)', 'Exchange']);
  const amount = parseAmount(pick(AMOUNTS));
  congressTrades.push({
    id: `sample-${i}`, ...m, ticker: sec.t, asset: sec.name, assetType: 'Stock',
    side: /Purchase/.test(typeText) ? 'buy' : /Sale/.test(typeText) ? 'sell' : 'exchange',
    sideDetail: /Partial/.test(typeText) ? 'partial' : /Full/.test(typeText) ? 'full' : null,
    typeText, txDate, disclosedDate, lagDays: daysBetween(txDate, disclosedDate),
    amountMin: amount.min, amountMax: amount.max, amountLabel: amount.label,
    owner: pick(['Self', 'Self', 'Spouse', 'Joint', 'Dependent child']), link: null, source: 'sample',
  });
}
// What was read from each report follows a fixed pattern (no random numbers), so the sample shows every state.
const houseFilings = Array.from({ length: 40 }, (_, i) => {
  const m = pick(members.filter((x) => x.chamber === 'House'));
  const status = i % 11 === 5 ? 'scanned' : i % 17 === 3 ? 'partial' : i % 19 === 8 ? 'unreadable' : 'read';
  const read = { status, count: status === 'scanned' || status === 'unreadable' ? null : 1 + ((i * 7) % 6) };
  return { chamber: 'House', member: m.member, state: m.state, district: m.district, filedDate: addDays(TODAY, -int(1, 100)), docId: `SAMPLE${String(i).padStart(4, '0')}`, url: null, read };
});
const houseCoverage = {
  filings: houseFilings.length,
  electronic: houseFilings.filter((f) => f.read.status !== 'scanned').length,
  scanned: houseFilings.filter((f) => f.read.status === 'scanned').length,
  read: houseFilings.filter((f) => f.read.status === 'read' || f.read.status === 'partial').length,
  partial: houseFilings.filter((f) => f.read.status === 'partial').length,
  unreadable: houseFilings.filter((f) => f.read.status === 'unreadable').length,
  pending: 0,
  completeFrom: addDays(TODAY, -settings.congress.windowDays),
};
const sectors = Object.fromEntries(securities.filter((s) => s.sector).map((s) => [s.t, s.sector]));
const { feed: cFeed, summary: cSummary, tickers: cTickers } = buildCongressFeed({
  trades: congressTrades, filings: houseFilings, sectors, settings, now: NOW, sample: true,
  sources: { trades: { id: 'sample', label: 'Sample data', checkedAt: NOW.toISOString() }, filings: { id: 'sample', label: 'Sample data', checkedAt: NOW.toISOString() }, senate: 'Sample data.' },
  notes: coverageNotes(houseCoverage), coverage: houseCoverage,
});

// ---- prices ----
const asOf = `${f4To}T21:00:00.000Z`;
const priceDoc = (s) => ({
  sample: true, symbol: s.t, source: { id: 'sample', label: 'Sample data' }, generatedAt: NOW.toISOString(), notes: [],
  quote: { price: s.last, prevClose: s.series[s.series.length - 2][1], changePct: Math.round((s.last / s.series[s.series.length - 2][1] - 1) * 10_000) / 100, asOf, marketOpen: false, currency: 'USD', fetchedAt: NOW.toISOString() },
  series: { points: s.series, currency: 'USD', adjusted: 'splits', fetchedAt: NOW.toISOString() },
});
const snapshotTickers = universe.slice(0, settings.prices.snapshotTickers);
const snapshot = {
  sample: true, generatedAt: NOW.toISOString(), source: { id: 'sample', label: 'Sample data' }, tickers: snapshotTickers.length,
  quotes: Object.fromEntries(snapshotTickers.map((t) => { const d = priceDoc(bySymbol[t]); return [t, { p: d.quote.price, pc: d.quote.prevClose, chg: d.quote.changePct, asOf, open: false, fetchedAt: NOW.toISOString() }]; })),
};

// ---- write ----
rmSync(OUT, { recursive: true, force: true });
const written = [];
function write(key, value) {
  const path = join(OUT, key);
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, JSON.stringify(value));
  written.push(key);
}
for (const [key, value] of f13) write(key, value);
write('ref/universe.json', { sample: true, generatedAt: NOW.toISOString(), tickers: universe });
write('form4/feed.json', f4feed);
write('form4/summary.json', f4summary);
write('ref/universe-insiders.json', { sample: true, generatedAt: NOW.toISOString(), tickers: f4tickers });
write('congress/feed.json', cFeed);
write('congress/summary.json', cSummary);
write('ref/universe-congress.json', { sample: true, generatedAt: NOW.toISOString(), tickers: cTickers });
write('prices/snapshot.json', snapshot);
for (const s of securities) write(`prices/${s.t}.json`, priceDoc(s));
const stamp = { lastRunAt: NOW.toISOString(), lastSuccessAt: NOW.toISOString(), lastCompleteAt: NOW.toISOString(), lastRunner: 'sample', ok: true, done: true, error: null, notes: [], consecutiveFailures: 0, sample: true };
write('status/13f.json', { job: '13f', ...stamp, summary: { periodLabel: 'Q3 2026', filed: 18, tracked: managers.length } });
write('status/form4.json', { job: 'form4', ...stamp, summary: { daysDone: f4Days.length, daysTotal: f4Days.length } });
write('status/congress.json', { job: 'congress', ...stamp, summary: { trades: cFeed.stats.trades, houseFilings: cFeed.stats.houseFilings } });
write('status/prices.json', { job: 'prices', ...stamp, summary: { configured: true, tickers: snapshotTickers.length, withQuote: snapshotTickers.length } });
write('manifest.json', { sample: true, generatedAt: NOW.toISOString(), note: 'Randomly generated sample data for layout review. Not real filings, holdings, trades or prices.', files: written.slice().sort() });

console.log(`Wrote ${written.length} sample files to public/sample-data (dashboard quarter ${f13.get('13f/dashboard.json').periodLabel}, ${f4feed.rows.length} insider trades, ${f4feed.clusters.length} clusters, ${cFeed.rows.length} congressional trades).`);
