import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { zipSync, strToU8 } from 'fflate';
import { parseAmount, tradeSide, ownerLabel, normalizeTrade } from '../src/congress/normalize.mjs';
import { normalizeFmpRow, fetchFmpCongress } from '../src/congress/providers/fmp.mjs';
import { parseHouseIndexXml, fetchHouseFilings, housePtrUrl } from '../src/congress/providers/house-clerk.mjs';
import { buildCongressFeed } from '../src/congress/feed.mjs';
import { runCongress } from '../src/congress/job.mjs';
import { getPrice, runPrices, marketLikelyOpen, resetUniverseCache } from '../src/prices/service.mjs';
import { createTwelveData } from '../src/prices/providers/twelvedata.mjs';
import { pickFigiMatch, mapCusips } from '../src/lib/figi.mjs';
import { settings } from '../src/lib/config.mjs';
import { openStores } from '../src/lib/store.mjs';
import { createSourceClient, SourceAccessError } from '../src/lib/source-client.mjs';
import { runJob } from '../src/lib/runner.mjs';
import { isoDate, addDays } from '../src/lib/dates.mjs';

const fx = (name) => readFileSync(new URL(`./fixtures/${name}`, import.meta.url), 'utf8');
const today = isoDate(new Date());

test('congress: amount ranges', () => {
  assert.deepEqual(parseAmount('$1,001 - $15,000'), { min: 1001, max: 15_000, label: '$1,001 - $15,000' });
  assert.deepEqual(parseAmount('$1,000,001 - $5,000,000'), { min: 1_000_001, max: 5_000_000, label: '$1,000,001 - $5,000,000' });
  assert.deepEqual(parseAmount('Over $50,000,000'), { min: 50_000_000, max: null, label: 'Over $50,000,000' });
  assert.deepEqual(parseAmount('$1,000,000 +'), { min: 1_000_000, max: null, label: '$1,000,000 +' });
  assert.deepEqual(parseAmount(''), { min: null, max: null, label: null });
});

test('congress: transaction types and owners', () => {
  assert.deepEqual(tradeSide('Purchase'), { side: 'buy', detail: null });
  assert.deepEqual(tradeSide('Sale (Partial)'), { side: 'sell', detail: 'partial' });
  assert.deepEqual(tradeSide('Sale (Full)'), { side: 'sell', detail: 'full' });
  assert.deepEqual(tradeSide('Exchange'), { side: 'exchange', detail: null });
  assert.equal(ownerLabel('SP'), 'Spouse');
  assert.equal(ownerLabel('Joint'), 'Joint');
  assert.equal(ownerLabel('dc'), 'Dependent child');
  assert.equal(ownerLabel('--'), null);
});

test('congress: API rows are normalised and get a stable id', () => {
  const item = { symbol: 'ex01', disclosureDate: '2026-11-20', transactionDate: '2026-10-28', firstName: 'Riley', lastName: 'Sample', office: 'Riley Sample', district: 'CA12', owner: 'Spouse', assetDescription: 'Example  Semiconductor Corp', assetType: 'Stock', type: 'Sale (Partial)', amount: '$15,001 - $50,000', capitalGainsOver200USD: 'False', link: 'https://disclosures-clerk.house.gov/public_disc/ptr-pdfs/2026/20039001.pdf' };
  const row = normalizeFmpRow(item, 'House');
  assert.deepEqual({ ...row, id: undefined }, {
    chamber: 'House', member: 'Riley Sample', state: 'CA', district: '12', ticker: 'EX01', asset: 'Example Semiconductor Corp', assetType: 'Stock',
    side: 'sell', sideDetail: 'partial', typeText: 'Sale (Partial)', txDate: '2026-10-28', disclosedDate: '2026-11-20', lagDays: 23,
    amountMin: 15_001, amountMax: 50_000, amountLabel: '$15,001 - $50,000', owner: 'Spouse', link: item.link, comment: null, source: 'fmp', id: undefined,
  });
  assert.match(row.id, /^[0-9a-f]{16}$/);
  assert.equal(normalizeFmpRow(item, 'House').id, row.id);
  const senate = normalizeFmpRow({ ...item, district: 'RI', link: 'javascript:alert(1)' }, 'Senate');
  assert.equal(senate.state, 'RI');
  assert.equal(senate.district, null);
  assert.equal(senate.link, null, 'only https links are kept');
  assert.equal(normalizeTrade({ chamber: 'House', member: 'X' }, 'fmp'), null, 'a row with no dates is dropped');
});

test('congress: API errors become notes, and the key never appears in them', async () => {
  const fetchImpl = async (url) => (url.includes('senate') ? new Response(JSON.stringify({ 'Error Message': 'Invalid API KEY.' }), { status: 401 }) : Response.json([{ symbol: 'EX02', transactionDate: '2026-11-01', disclosureDate: '2026-11-10', firstName: 'A', lastName: 'B', type: 'Purchase', amount: '$1,001 - $15,000' }]));
  const { rows, notes } = await fetchFmpCongress({ apiKey: 'SECRETKEY', fetchImpl });
  assert.equal(rows.length, 1);
  assert.equal(notes.length, 1);
  assert.match(notes[0], /senate-latest failed \(HTTP 401/);
  assert.ok(!JSON.stringify(notes).includes('SECRETKEY'));
});

test('congress: official House index lists periodic transaction reports only', async () => {
  const filings = parseHouseIndexXml(fx('house-index.xml'));
  assert.equal(filings.length, 3);
  assert.deepEqual(filings[0], { chamber: 'House', member: 'Hon. Riley Sample', state: 'CA', district: '12', filedDate: '2026-11-20', docId: '20039001', url: 'https://disclosures-clerk.house.gov/public_disc/ptr-pdfs/2026/20039001.pdf' });
  assert.equal(filings[1].member, 'Morgan Placeholder Jr.');
  assert.equal(filings[1].filedDate, '2026-11-03');
  assert.equal(housePtrUrl(2026, '20039001'), filings[0].url);

  const zip = zipSync({ '2026FD.txt': strToU8('ignored'), '2026FD.xml': strToU8(fx('house-index.xml')) });
  const clientOf = (fetchImpl) => createSourceClient({ name: 'House Clerk', perSecond: 50, fetchImpl });
  const ok = await fetchHouseFilings({ year: 2026, client: clientOf(async () => new Response(zip)) });
  assert.equal(ok.filings.length, 3);
  assert.equal(ok.note, null);
  const missing = await fetchHouseFilings({ year: 2027, client: clientOf(async () => new Response('', { status: 404 })) });
  assert.deepEqual(missing.filings, []);
  const changed = await fetchHouseFilings({ year: 2026, client: clientOf(async () => new Response(zipSync({ 'x.xml': strToU8('<Other/>') }))) });
  assert.match(changed.note, /format may have changed/);
  await assert.rejects(() => fetchHouseFilings({ year: 2026, client: clientOf(async () => new Response('this is not a zip file at all')) }), /not a ZIP/);
  await assert.rejects(() => fetchHouseFilings({ year: 2026, client: clientOf(async () => new Response('no', { status: 403 })) }), SourceAccessError);
});

test('congress: feed window, ordering and lag', () => {
  const mk = (id, disclosed, tx, side = 'buy') => ({ id, chamber: 'House', member: `M${id}`, ticker: 'EX01', side, txDate: tx, disclosedDate: disclosed, lagDays: 10, amountMin: 1001 });
  const { feed, summary, tickers } = buildCongressFeed({
    trades: [mk('old', addDays(today, -400), addDays(today, -410)), mk('a', addDays(today, -3), addDays(today, -20)), mk('b', addDays(today, -1), addDays(today, -30), 'sell')],
    filings: [{ member: 'X', filedDate: addDays(today, -2) }, { member: 'Y', filedDate: addDays(today, -500) }],
    sectors: { EX01: 'Technology' }, sources: {}, settings,
  });
  assert.deepEqual(feed.rows.map((r) => r.id), ['b', 'a']);
  assert.equal(feed.rows[0].sector, 'Technology');
  assert.equal(feed.filings.length, 1);
  assert.deepEqual({ trades: feed.stats.trades, buys: feed.stats.buys, sells: feed.stats.sells, members: feed.stats.members, lag: feed.stats.medianLagDays }, { trades: 2, buys: 1, sells: 1, members: 2, lag: 10 });
  assert.equal(summary.latest.length, 2);
  assert.deepEqual(tickers, ['EX01']);
});

test('congress job: API rows accumulate across polls and are not duplicated', async () => {
  const stores = await openStores('memory');
  let batch = 1;
  const row = (n) => ({ symbol: `EX0${n}`, transactionDate: addDays(today, -20), disclosureDate: addDays(today, -n), firstName: 'Riley', lastName: 'Sample', district: 'CA12', type: 'Purchase', amount: '$1,001 - $15,000' });
  const fetchImpl = async (url) => {
    if (url.includes('house-latest')) return Response.json(batch === 1 ? [row(1), row(2)] : [row(2), row(3)]);
    if (url.includes('senate-latest')) return Response.json([]);
    return new Response('', { status: 404 });
  };
  const env = { FMP_API_KEY: 'k', CONGRESS_HOUSE_INDEX: 'off' };
  const run = () => runJob({ name: 'congress', stores, budgetMs: 30_000, runner: 'test', env, settings, quiet: true }, (ctx) => runCongress(ctx, { fetchImpl }));
  assert.equal((await run()).summary.newThisRun, 2);
  batch = 2;
  assert.equal((await run()).summary.newThisRun, 1);
  const feed = await stores.pub.getJSON('congress/feed.json');
  assert.deepEqual(feed.rows.map((r) => r.ticker), ['EX01', 'EX02', 'EX03']);
  assert.equal(feed.sources.trades.id, 'fmp');
  assert.equal(feed.sources.filings, null);
});

// ---- prices ----

function fakeProvider(calls) {
  return {
    id: 'twelvedata', label: 'Twelve Data',
    async quote(symbol) { calls.push(`quote:${symbol}`); return { price: 101.5, prevClose: 100, changePct: 1.5, asOf: '2026-12-02T21:00:00.000Z', marketOpen: false, currency: 'USD' }; },
    async series(symbol) { calls.push(`series:${symbol}`); return { points: [['2025-12-03', 80], ['2026-12-02', 101.5]], currency: 'USD', adjusted: 'splits' }; },
  };
}

test('prices: only known tickers, cached answers, and a daily budget', async () => {
  resetUniverseCache();
  const stores = await openStores('memory');
  await stores.pub.setJSON('ref/universe.json', { tickers: ['EX01', 'BRK.B'] });
  const calls = [];
  const provider = fakeProvider(calls);
  const now = new Date('2026-12-02T22:00:00Z'); // market closed
  const base = { stores, provider, settings, now };

  assert.equal((await getPrice({ ...base, symbol: 'drop table' })).status, 400);
  assert.equal((await getPrice({ ...base, symbol: 'NOPE' })).status, 404);
  assert.equal((await getPrice({ ...base, symbol: 'EX01', provider: null })).status, 501);

  const first = await getPrice({ ...base, symbol: 'ex01' });
  assert.equal(first.status, 200);
  assert.equal(first.body.quote.price, 101.5);
  assert.equal(first.body.quote.asOf, '2026-12-02T21:00:00.000Z');
  assert.equal(first.body.quote.fetchedAt, now.toISOString());
  assert.equal(first.body.series.points.length, 2);
  assert.deepEqual(first.body.source, { id: 'twelvedata', label: 'Twelve Data' });
  assert.deepEqual(calls, ['quote:EX01', 'series:EX01']);

  await getPrice({ ...base, symbol: 'EX01', now: new Date(now.getTime() + 5 * 60_000) });
  assert.equal(calls.length, 2, 'a fresh cached answer costs no provider request');

  // Next day during market hours the quote is stale but the series is not.
  await getPrice({ ...base, symbol: 'EX01', now: new Date('2026-12-03T15:00:00Z') });
  assert.deepEqual(calls.slice(2), ['quote:EX01']);

  // Budget exhausted: serve what is stored and say so.
  const tight = { ...settings, prices: { ...settings.prices, dailyRequestBudget: 0 } };
  const later = await getPrice({ ...base, symbol: 'EX01', settings: tight, now: new Date('2026-12-04T15:00:00Z') });
  assert.equal(later.status, 200);
  assert.equal(later.body.stale, true);
  assert.match(later.body.notes[0], /budget is used up/);
  const nothing = await getPrice({ ...base, symbol: 'BRK.B', settings: tight, now: new Date('2026-12-04T15:00:00Z') });
  assert.equal(nothing.status, 503);
  resetUniverseCache();
});

test('prices: provider trouble never throws; it is reported with the stored values', async () => {
  resetUniverseCache();
  const stores = await openStores('memory');
  await stores.pub.setJSON('ref/universe.json', { tickers: ['EX01'] });
  const provider = { id: 'twelvedata', label: 'Twelve Data', async quote() { const e = new Error('limit'); e.status = 429; throw e; }, async series() { return { points: [] }; } };
  const res = await getPrice({ symbol: 'EX01', stores, provider, settings, now: new Date('2026-12-02T15:00:00Z') });
  assert.equal(res.status, 503);
  assert.match(res.body.message, /rate-limiting/);
  resetUniverseCache();
});

test('prices: Twelve Data responses, including errors returned with HTTP 200', async () => {
  const urls = [];
  const fetchImpl = async (url) => {
    urls.push(url);
    if (url.includes('/quote') && url.includes('BAD')) return Response.json({ code: 429, message: 'You have run out of API credits for the current minute.', status: 'error' });
    if (url.includes('/quote')) return Response.json({ symbol: 'EX01', name: 'Example', currency: 'USD', datetime: '2026-12-02', timestamp: 1796222400, last_quote_at: 1796245140, close: '101.50000', previous_close: '100.00000', percent_change: '1.50000', is_market_open: false });
    return Response.json({ meta: { symbol: 'EX01', currency: 'USD', exchange: 'NASDAQ' }, values: [{ datetime: '2026-12-01', close: '100.00000' }, { datetime: '2026-12-02', close: '101.50000' }], status: 'ok' });
  };
  const td = createTwelveData({ apiKey: 'K', fetchImpl });
  const q = await td.quote('EX01');
  assert.equal(q.price, 101.5);
  assert.equal(q.prevClose, 100);
  assert.equal(q.asOf, new Date(1796245140 * 1000).toISOString());
  const s = await td.series('EX01');
  assert.deepEqual(s.points, [['2026-12-01', 100], ['2026-12-02', 101.5]]);
  assert.match(urls[1], /interval=1day&outputsize=260&order=asc/);
  await assert.rejects(() => td.quote('BAD'), (err) => err.status === 429 && !String(err.message).includes('apikey'));
});

test('prices job: fills the snapshot a few tickers at a time, stalest first', async () => {
  const stores = await openStores('memory');
  await stores.pub.setJSON('ref/universe.json', { tickers: Array.from({ length: 60 }, (_, i) => `EX${String(i).padStart(2, '0')}`) });
  const asked = [];
  const fetchImpl = async (url) => {
    asked.push(new URL(url).searchParams.get('symbol'));
    return Response.json({ close: '10', previous_close: '9', percent_change: '11.1', last_quote_at: 1796245140, is_market_open: true });
  };
  const env = { TWELVEDATA_API_KEY: 'k' };
  const run = () => runJob({ name: 'prices', stores, budgetMs: 30_000, runner: 'test', env, settings, quiet: true }, (ctx) => runPrices(ctx, { fetchImpl, force: true }));
  const a = await run();
  assert.equal(a.ok, true, a.error);
  assert.equal(a.summary.updatedThisRun, settings.prices.quotesPerRun);
  const b = await run();
  assert.equal(new Set(asked).size, 2 * settings.prices.quotesPerRun, 'the second run moves on to tickers without a quote');
  assert.equal(b.summary.tickers, settings.prices.snapshotTickers);
  const snap = await stores.pub.getJSON('prices/snapshot.json');
  assert.equal(Object.keys(snap.quotes).length, 2 * settings.prices.quotesPerRun);
  assert.ok(Object.values(snap.quotes).every((q) => q.asOf && q.fetchedAt), 'every stored price carries its timestamps');
  const none = await runJob({ name: 'prices', stores, budgetMs: 30_000, runner: 'test', env: {}, settings, quiet: true }, (ctx) => runPrices(ctx, { fetchImpl }));
  assert.equal(none.summary.configured, false);
});

test('market hours helper', () => {
  assert.equal(marketLikelyOpen(new Date('2026-12-02T15:00:00Z')), true);
  assert.equal(marketLikelyOpen(new Date('2026-12-02T22:00:00Z')), false);
  assert.equal(marketLikelyOpen(new Date('2026-12-05T15:00:00Z')), false); // Saturday
});

// ---- ticker mapping ----

test('OpenFIGI: best match, misses, batching and rate limits', async () => {
  assert.deepEqual(pickFigiMatch([{ ticker: 'BAC PR L', marketSector: 'Equity', securityType2: 'Preference' }]), null, 'a ticker that is not a plain symbol is rejected');
  assert.deepEqual(pickFigiMatch([{ ticker: 'XX', marketSector: 'Corp', securityType2: 'Bond', name: 'B' }, { ticker: 'BRK/B', marketSector: 'Equity', securityType2: 'Common Stock', name: 'Berk' }]), { t: 'BRK.B', n: 'Berk', st: 'Common Stock' });
  assert.equal(pickFigiMatch(undefined), null);

  const bodies = [];
  const fetchImpl = async (_url, opts) => {
    const jobs = JSON.parse(opts.body);
    bodies.push(jobs);
    if (bodies.length === 3) return new Response('Too Many Requests', { status: 429 });
    return Response.json(jobs.map((j, i) => (i === 0 ? { warning: 'No identifier found.' } : { data: [{ ticker: `T${j.idValue}`, marketSector: 'Equity', securityType2: 'Common Stock' }] })));
  };
  const cusips = Array.from({ length: 250 }, (_, i) => `C${String(i).padStart(4, '0')}`);
  const { mapped, stopped } = await mapCusips(cusips, { apiKey: 'k', fetchImpl });
  assert.deepEqual(bodies.map((b) => b.length), [100, 100, 50]);
  assert.deepEqual(bodies[0][0], { idType: 'ID_CUSIP', idValue: 'C0000', exchCode: 'US' });
  assert.equal(Object.keys(mapped).length, 200);
  assert.equal(mapped.C0000.miss, true);
  assert.equal(mapped.C0001.t, 'TC0001');
  assert.equal(stopped, 'rate-limited');
});
