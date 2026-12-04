import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createSourceClient, SourceAccessError } from '../src/lib/source-client.mjs';
import {
  createDataroma, dmyToIso, easternToIso, pageUrl, parseInsiderPage, roleFromRelationship, summarizeInsiderLines, trimOverlap,
} from '../src/form4/providers/dataroma.mjs';
import { findClusters, inCluster, issuerKey } from '../src/form4/clusters.mjs';
import { buildForm4Feed, expandFeedRows, FEED_COLUMNS } from '../src/form4/feed.mjs';
import { cycleGapMinutes, planCycle, runForm4 } from '../src/form4/job.mjs';
import { settings } from '../src/lib/config.mjs';
import { openStores } from '../src/lib/store.mjs';
import { runJob } from '../src/lib/runner.mjs';
import { addDays, weekdaysBetween } from '../src/lib/dates.mjs';

const fx = (name) => readFileSync(new URL(`./fixtures/${name}`, import.meta.url), 'utf8');

// ---------- the Dataroma page ----------

test('Dataroma dates and times: day-month-year text, New York wall-clock stamps', () => {
  assert.equal(dmyToIso('03 Dec 2026'), '2026-12-03');
  assert.equal(dmyToIso('4 Nov 2026'), '2026-11-04');
  assert.equal(dmyToIso('soon'), null);
  assert.equal(easternToIso('2026-12-03', '21:19'), '2026-12-04T02:19:00.000Z', 'winter: UTC-5');
  assert.equal(easternToIso('2026-07-01', '09:30'), '2026-07-01T13:30:00.000Z', 'summer: UTC-4');
  assert.equal(easternToIso('2026-12-03', 'late'), null);
});

test('Dataroma URLs carry the filters the page itself uses', () => {
  assert.equal(pageUrl({ stream: 'buys', page: 2 }), 'https://www.dataroma.com/m/ins/ins.php?t=m&po=1&am=0&sym=&o=fd&d=d&L=2');
  assert.equal(pageUrl({ stream: 'sells', page: 1, minAmount: 100000 }), 'https://www.dataroma.com/m/ins/ins.php?t=m&so=1&am=100000&sym=&o=fd&d=d&L=1');
});

test('Dataroma page: transaction lines, totals, pager, amendments and a row with no ticker', () => {
  const page = parseInsiderPage(fx('dataroma-insiders-week.html'));
  assert.deepEqual(page.total, { buys: 664, buysAmount: 4_161_909_289, sells: 2023, sellsAmount: 3_377_159_943 });
  assert.equal(page.pages, 27);
  assert.equal(page.pagerFound, true);
  assert.equal(page.rowsSeen, 25);
  assert.equal(page.lines.length, 25);
  assert.deepEqual(page.lines[0], {
    accession: '0001493152-26-055316', filedDate: '2026-12-03', acceptedAt: '2026-12-04T02:50:00.000Z', txDate: '2026-11-29',
    ticker: 'STEX', issuer: 'Streamex Corp', owner: 'WILLIAMS MITCHELL YOUNG', ownerCik: '2071989', relationship: 'Chief Investment Officer',
    code: 'S', shares: 76048, price: 0.2311, amount: 17575, ownership: 'D', amend: 0,
  });
  const amended = page.lines.filter((l) => l.amend === 1);
  assert.deepEqual(amended.map((l) => l.accession), ['0001193125-26-487536', '0001193125-26-487524', '0001649404-26-000006']);
  assert.equal(amended[0].ticker, null, 'an empty symbol link is a missing ticker, not an error');
  assert.equal(amended[0].relationship, 'Director , 10%');
  assert.equal(page.lines.filter((l) => l.code === 'P').length, 0, 'this page lists sales only');
});

test('Dataroma page: an empty or unfamiliar page reads as no rows, not as an error', () => {
  const empty = parseInsiderPage('<html><body><p>Nothing here</p></body></html>');
  assert.deepEqual({ lines: empty.lines.length, rowsSeen: empty.rowsSeen, pages: empty.pages, pagerFound: empty.pagerFound, total: empty.total }, { lines: 0, rowsSeen: 0, pages: 1, pagerFound: false, total: null });
});

test('roles: the relationship text becomes one group and a readable label', () => {
  assert.deepEqual(roleFromRelationship('CEO, 10%'), { group: 'CEO', text: 'CEO, 10% owner' });
  assert.deepEqual(roleFromRelationship('Director , 10%'), { group: 'Director', text: 'Director, 10% owner' });
  assert.deepEqual(roleFromRelationship('10%'), { group: '10% owner', text: '10% owner' });
  assert.deepEqual(roleFromRelationship('Director'), { group: 'Director', text: 'Director' });
  assert.deepEqual(roleFromRelationship('EVP, Chief Financial Officer'), { group: 'CFO', text: 'EVP, Chief Financial Officer' });
  assert.deepEqual(roleFromRelationship('Chairman and CEO'), { group: 'CEO', text: 'Chairman and CEO' });
  assert.deepEqual(roleFromRelationship('Executive Chairman'), { group: 'Chair', text: 'Executive Chairman' });
  assert.deepEqual(roleFromRelationship('President Beauty Systems Group'), { group: 'Officer', text: 'President Beauty Systems Group' });
  assert.deepEqual(roleFromRelationship(''), { group: 'Other', text: 'Other' });
});

test('lines become transactions: partial fills are combined with a share-weighted price', () => {
  const lines = parseInsiderPage(fx('dataroma-insiders-week.html')).lines;
  const rows = summarizeInsiderLines(lines);
  assert.equal(rows.length, 14);
  const turtle = rows.find((r) => r.accession === '0001636282-26-000135');
  assert.equal(turtle.shares, 30_000, 'five fills of one sale are one row');
  assert.equal(turtle.price, 104.2634);
  assert.equal(turtle.value, 3_127_902);
  assert.equal(turtle.owner, 'Cameron Turtle', 'LAST FIRST names are turned around');
  assert.equal(turtle.roleGroup, 'CEO');
  assert.equal(turtle.sector, null);
  assert.deepEqual(rows.map((r) => r.accession).filter((a) => a.startsWith('0002108300')).length, 3, 'one filing, three transactions (two dates, direct and indirect)');
  const amended = rows.filter((r) => r.amend === 1);
  assert.equal(amended.length, 3);
  assert.equal(amended.find((r) => r.accession === '0001193125-26-487536').ticker, null);
});

test('a filing signed by several people is one transaction, credited to the most senior role', () => {
  const base = { accession: '0000000001-26-000001', filedDate: '2026-12-03', acceptedAt: null, txDate: '2026-12-01', ticker: 'ABC', issuer: 'ABC CORP', code: 'P', shares: 1000, price: 10, amount: 10_000, ownership: 'D', amend: 0 };
  const rows = summarizeInsiderLines([
    { ...base, owner: 'DOE JANE', ownerCik: '1', relationship: 'Director' },
    { ...base, owner: 'ROE RICHARD', ownerCik: '2', relationship: 'CEO' },
    { ...base, owner: 'POE PAT', ownerCik: '3', relationship: 'Director', shares: 500, amount: 5000 }, // a different amount: a different transaction
  ]);
  assert.equal(rows.length, 2);
  const joint = rows.find((r) => r.shares === 1000);
  assert.equal(joint.owners, 2);
  assert.equal(joint.roleGroup, 'CEO');
  assert.equal(joint.owner, 'Richard Roe');
});

test('overlap between two pages: rows the previous page ended with are dropped, and only those', () => {
  const l = (n) => ({ accession: `A${n}`, ownerCik: '1', code: 'P', txDate: '2026-12-01', shares: 1, price: 1, amount: 1, ownership: 'D', acceptedAt: 't' });
  const prev = [l(1), l(2), l(3), l(4)];
  assert.deepEqual(trimOverlap(prev, [l(3), l(4), l(5), l(6)]).map((x) => x.accession), ['A5', 'A6']);
  assert.deepEqual(trimOverlap(prev, [l(5), l(6)]).map((x) => x.accession), ['A5', 'A6']);
  assert.deepEqual(trimOverlap(prev, [l(1), l(2), l(3), l(4)]), [], 'a page that is entirely a repeat leaves nothing');
});

test('Dataroma reader: asks for the page, reads it, and stops when the layout stops making sense', async () => {
  const urls = [];
  const serve = (html) => async (url) => { urls.push(url); return new Response(html); };
  const reader = (html) => createDataroma({ client: createSourceClient({ name: 'Dataroma', perSecond: 50, fetchImpl: serve(html) }) });

  const page = await reader(fx('dataroma-insiders-week.html')).fetchPage({ stream: 'sells', page: 3, minAmount: 100000 });
  assert.equal(page.lines.length, 25);
  assert.equal(urls[0], 'https://www.dataroma.com/m/ins/ins.php?t=m&so=1&am=100000&sym=&o=fd&d=d&L=3');

  // A renamed cell: rows are there but cannot be read.
  const broken = fx('dataroma-insiders-week.html').replaceAll('class="tran_code', 'class="kind');
  await assert.rejects(reader(broken).fetchPage({ stream: 'buys', page: 1 }), /layout may have changed/);
  // Not the insider page at all.
  await assert.rejects(reader('<html><body>Hello</body></html>').fetchPage({ stream: 'buys', page: 1 }), /did not look like the insider feed/);
  // A page that does not exist.
  const gone = createDataroma({ client: createSourceClient({ name: 'Dataroma', perSecond: 50, fetchImpl: async () => new Response('', { status: 404 }) }) });
  assert.deepEqual(await gone.fetchPage({ stream: 'buys', page: 99 }), { total: null, pages: 0, pagerFound: false, rowsSeen: 0, lines: [] });
  // A refusal stops the run.
  const refused = createDataroma({ client: createSourceClient({ name: 'Dataroma', perSecond: 50, fetchImpl: async () => new Response('no', { status: 403 }) }) });
  await assert.rejects(refused.fetchPage({ stream: 'buys', page: 1 }), SourceAccessError);
});

// ---------- clusters and the feed ----------

function buy(issuerCik, ownerCik, txDate, value, extra = {}) {
  return { accession: `${issuerCik}-${ownerCik}-${txDate}`, filedDate: addDays(txDate, 2), txDate, issuerCik, ticker: `EX${issuerCik}`, issuer: `Issuer ${issuerCik}`, owner: `Owner ${ownerCik}`, ownerCik, owners: 1, roleGroup: 'Director', role: 'Director', code: 'P', shares: value / 10, price: 10, value, ownership: 'D', plan: null, amend: 0, sector: 'Technology', ...extra };
}

test('clusters: three or more different insiders buying within the window', () => {
  const rows = [
    buy('1', 'a', '2026-11-02', 1000), buy('1', 'b', '2026-11-10', 2000), buy('1', 'c', '2026-11-15', 3000), buy('1', 'a', '2026-11-16', 500),
    buy('2', 'a', '2026-11-01', 1000), buy('2', 'b', '2026-11-08', 1000), buy('2', 'c', '2026-11-29', 1000), // third buy is outside the window
    buy('3', 'a', '2026-11-03', 9000), buy('3', 'a', '2026-11-04', 9000), buy('3', 'a', '2026-11-05', 9000), // one person buying three times
    buy('4', 'a', '2026-11-03', 100), buy('4', 'b', '2026-11-04', 100), buy('4', 'c', '2026-11-05', 100, { amend: 1 }), // amendment is not counted
    buy('5', 'a', '2026-11-03', 100, { code: 'S' }), buy('5', 'b', '2026-11-04', 100, { code: 'S' }), buy('5', 'c', '2026-11-05', 100, { code: 'S' }), // sales
  ];
  const clusters = findClusters(rows, { windowDays: 14, minInsiders: 3 });
  assert.equal(clusters.length, 1);
  const c = clusters[0];
  assert.equal(c.issuerKey, 'cik:1');
  assert.equal(c.issuerCik, '1');
  assert.equal(c.insiders, 3);
  assert.equal(c.trades, 4);
  assert.equal(c.from, '2026-11-02');
  assert.equal(c.to, '2026-11-16');
  assert.equal(c.value, 6500);
  assert.deepEqual(c.owners.map((o) => [o.name, o.value]), [['Owner c', 3000], ['Owner b', 2000], ['Owner a', 1500]]);
  assert.equal(inCluster(rows[0], c), true);
  assert.equal(inCluster(rows[4], c), false);
  assert.equal(findClusters(rows, { windowDays: 30, minInsiders: 3 }).length, 2);
});

test('clusters: companies without a CIK are matched by ticker, then by name', () => {
  const noCik = (ownerCik, txDate, extra) => buy(null, ownerCik, txDate, 1000, { issuerCik: null, ticker: 'ZZZ', issuer: 'Zed Corp', accession: `z-${ownerCik}-${txDate}`, ...extra });
  const rows = [noCik('a', '2026-11-02'), noCik('b', '2026-11-03'), noCik('c', '2026-11-04'), noCik('d', '2026-11-04', { ticker: null })];
  const found = findClusters(rows, { windowDays: 14, minInsiders: 3 });
  assert.equal(found.length, 1);
  assert.equal(found[0].issuerKey, 'sym:ZZZ');
  assert.equal(found[0].issuerCik, null);
  assert.equal(found[0].insiders, 3, 'the row without a ticker belongs to another key');
  assert.equal(issuerKey({ issuer: 'Zed Corp, Inc.' }), 'name:zed corp inc');
  assert.equal(issuerKey({}), null);
});

test('feed: compact rows round-trip, duplicates are dropped, amendments stay out of the totals', () => {
  const rows = [buy('1', 'a', '2026-11-02', 1000), buy('1', 'a', '2026-11-02', 1000), buy('1', 'b', '2026-11-10', 2000, { amend: 1 }), buy('2', 'c', '2026-11-12', 500, { code: 'S' })];
  const source = { name: 'Dataroma', url: 'https://www.dataroma.com/m/ins/ins.php', minBuyAmount: 0, minSaleAmount: 100000 };
  const { feed, summary, tickers } = buildForm4Feed({ rows, days: [{ date: '2026-11-12', status: 'done' }, { date: '2026-11-13', status: 'pending' }], settings, source, now: new Date('2026-12-03T00:00:00Z'), window: { from: '2026-11-03', to: '2026-12-02', days: 30 } });
  assert.deepEqual(feed.columns, FEED_COLUMNS);
  assert.equal(feed.rows.length, 3);
  const back = expandFeedRows(feed);
  assert.equal(back[0].txDate, '2026-11-12', 'newest trade first');
  assert.equal(back[0].code, 'S');
  assert.equal(back[0].issuerKey, 'cik:2');
  assert.deepEqual(feed.stats, { filings: 3, buys: 1, sells: 1, buyValue: 1000, sellValue: 500, medianLagDays: 2, firstFiledDate: '2026-11-04', latestFiledDate: '2026-11-14' });
  assert.deepEqual(feed.coverage.daysDone, 1);
  assert.deepEqual(feed.source, source);
  assert.deepEqual(summary.source, source);
  assert.equal(summary.largestBuys.length, 1);
  assert.equal(summary.rows, undefined);
  assert.deepEqual(tickers, ['EX1', 'EX2']);
  assert.equal(feed.sample, undefined);
  const sample = buildForm4Feed({ rows: [], settings, sample: true, window: {} });
  assert.equal(sample.feed.sample, true);
  assert.equal(sample.feed.source, undefined);
});

// ---------- the job ----------

const NOW = new Date('2026-12-04T15:00:00Z'); // Friday, 10:00 in New York
const TODAY = '2026-12-04';
const minutesAfter = (m, from = NOW) => new Date(from.getTime() + m * 60_000);

/** Newest-first transaction lines like the ones Dataroma lists: `perDay` for each weekday since `since`. */
function makeLines({ code, perDay, since, until = TODAY, prefix }) {
  const out = [];
  let n = 0;
  for (const day of weekdaysBetween(since, until)) {
    for (let i = perDay - 1; i >= 0; i -= 1) {
      n += 1;
      const hhmm = `${String(9 + Math.floor(i / 6)).padStart(2, '0')}:${String((i % 6) * 10).padStart(2, '0')}`;
      const shares = code === 'S' ? 10_000 : 100 + i;
      out.push({
        accession: `${prefix}-${day.replaceAll('-', '')}-${String(n).padStart(4, '0')}`, filedDate: day, acceptedAt: `${day}T${hhmm}:00.000Z`, txDate: addDays(day, -1),
        ticker: `T${i % 7}`, issuer: `Issuer ${i % 7}`, owner: `DOE PERSON${n}`, ownerCik: String(900_000 + n), relationship: i % 3 ? 'Director' : 'CEO',
        code, shares, price: 12.5, amount: shares * 12.5, ownership: 'D', amend: 0,
      });
    }
  }
  return out;
}

const makeData = (since = '2026-11-04') => ({
  buys: makeLines({ code: 'P', perDay: 25, since, prefix: 'B' }),
  sells: makeLines({ code: 'S', perDay: 12, since, prefix: 'S' }),
});

/** A stand-in for Dataroma that can change between page reads. */
function fakeSource(data, { onCall = null } = {}) {
  const sum = (list) => list.reduce((s, l) => s + l.amount, 0);
  const api = {
    name: 'Fake Dataroma',
    stats: { requests: 0 },
    calls: [],
    data,
    async fetchPage({ stream, page }) {
      api.stats.requests += 1;
      api.calls.push(`${stream}:${page}`);
      await onCall?.(api, api.calls.length, { stream, page });
      const list = data[stream];
      const slice = list.slice((page - 1) * 100, page * 100);
      return {
        total: { buys: data.buys.length, buysAmount: sum(data.buys), sells: data.sells.length, sellsAmount: sum(data.sells) },
        pages: Math.max(1, Math.ceil(list.length / 100)), pagerFound: true, rowsSeen: slice.length, lines: structuredClone(slice),
      };
    },
  };
  return api;
}

const runIn = (stores, source, o = {}) => runJob({ name: 'form4', stores, budgetMs: 60_000, runner: 'test', env: {}, settings, quiet: true }, (ctx) => runForm4(ctx, { source, now: NOW, ...o }));

test('job: the first run reads the whole window, then publishes it', async () => {
  const stores = await openStores('memory');
  const source = fakeSource(makeData());
  const res = await runIn(stores, source);
  assert.equal(res.ok, true, res.error);
  assert.equal(res.done, true);
  assert.deepEqual(source.calls, ['buys:1', 'buys:2', 'buys:3', 'buys:4', 'buys:5', 'buys:6', 'sells:1', 'sells:2', 'sells:3']);

  const feed = await stores.pub.getJSON('form4/feed.json');
  const rows = expandFeedRows(feed);
  // The list ran out on 4 November, which may be cut off, so the first day shown is the 5th.
  assert.equal(feed.window.from, '2026-11-05');
  assert.equal(feed.window.to, TODAY);
  assert.equal(rows.length, 22 * (25 + 12));
  assert.equal(feed.stats.buys, 22 * 25);
  assert.equal(feed.stats.sells, 22 * 12);
  assert.deepEqual(feed.source, { name: 'Dataroma', url: 'https://www.dataroma.com/m/ins/ins.php', minBuyAmount: 0, minSaleAmount: 100000 });
  assert.equal(feed.coverage.daysTotal, 22);
  assert.equal(feed.coverage.daysDone, 22);
  assert.ok(feed.coverage.days.every((d) => d.status === 'done' && d.filings === 37));
  assert.equal(new Set(rows.map((r) => r.accession)).size, rows.length, 'no transaction twice');
  assert.equal(res.summary.lastCycle.mode, 'full');
  assert.equal(res.summary.daysPending.length, 0);
  assert.equal(res.summary.sourceRequests, 9);
  assert.ok((await stores.pub.getJSON('ref/universe-insiders.json')).tickers.length > 0);
  assert.equal(await stores.internal.getJSON('form4/cycle-buys.json'), null, 'the working copy is cleared once the days are saved');
  assert.equal((await stores.internal.getJSON('form4/days/2026-11-04.json')), null, 'the cut-off day is not saved');
  assert.equal((await stores.internal.getJSON(`form4/days/${TODAY}.json`)).rows.length, 37);
});

test('job: a read that does not fit in one run carries on where it stopped', async () => {
  const stores = await openStores('memory');
  const source = fakeSource(makeData());
  const first = await runIn(stores, source, { maxPages: 4 });
  assert.equal(first.ok, true, first.error);
  assert.equal(first.done, false);
  assert.equal(await stores.pub.getJSON('form4/feed.json'), null, 'nothing is published from half a read');
  assert.deepEqual(source.calls, ['buys:1', 'buys:2', 'buys:3', 'buys:4']);

  const second = await runIn(stores, source, { maxPages: 4, now: minutesAfter(2) });
  assert.deepEqual(source.calls.slice(4), ['buys:5', 'buys:6', 'sells:1', 'sells:2']);
  assert.equal(second.done, false);
  const third = await runIn(stores, source, { maxPages: 4, now: minutesAfter(4) });
  assert.deepEqual(source.calls.slice(8), ['sells:3']);
  assert.equal(third.done, true);

  const whole = await openStores('memory');
  await runIn(whole, fakeSource(makeData()));
  assert.deepEqual(await stores.pub.getJSON('form4/feed.json').then((f) => f.rows), await whole.pub.getJSON('form4/feed.json').then((f) => f.rows), 'the same result as reading it in one go');
});

test('job: rows added at the top while a read is under way are neither repeated nor skipped', async () => {
  const stores = await openStores('memory');
  const data = makeData();
  const before = data.buys.length;
  // Seven filings arrive after page 2 of the purchases has been read.
  const source = fakeSource(data, {
    onCall: (api, n) => {
      if (n === 3) api.data.buys.unshift(...makeLines({ code: 'P', perDay: 7, since: TODAY, prefix: 'NEW' }));
    },
  });
  await runIn(stores, source, { maxPages: 2 });
  await runIn(stores, source, { maxPages: 50, now: minutesAfter(2) });
  const feed = await stores.pub.getJSON('form4/feed.json');
  const rows = expandFeedRows(feed);
  const ids = rows.map((r) => r.accession);
  assert.equal(new Set(ids).size, ids.length, 'no row twice');
  assert.equal(rows.filter((r) => r.code === 'P').length, 22 * 25, 'every purchase that was listed when the read began is there');
  assert.ok(!ids.some((id) => id.startsWith('NEW')), 'the seven new ones wait for the next read');
  assert.equal(data.buys.length, before + 7);

  // The next read, a little later, finds them.
  const next = await runIn(stores, source, { now: minutesAfter(25) });
  assert.equal(next.summary.lastCycle.mode, 'recent');
  const after = expandFeedRows(await stores.pub.getJSON('form4/feed.json'));
  assert.equal(after.filter((r) => r.accession.startsWith('NEW')).length, 7);
  assert.equal(after.filter((r) => r.code === 'P').length, 22 * 25 + 7);
});

test('job: when the list moves on by a whole page, the read starts over', async () => {
  const stores = await openStores('memory');
  const data = makeData();
  const source = fakeSource(data, {
    onCall: (api, n) => {
      if (n === 3) api.data.buys.unshift(...makeLines({ code: 'P', perDay: 120, since: TODAY, prefix: 'WAVE' }));
    },
  });
  await runIn(stores, source, { maxPages: 2 });
  const res = await runIn(stores, source, { maxPages: 50, now: minutesAfter(2) });
  assert.equal(res.ok, true, res.error);
  assert.ok(res.notes.some((n) => /Starting the read over/.test(n)), res.notes.join('|'));
  assert.equal(await stores.pub.getJSON('form4/feed.json'), null);
  const retry = await runIn(stores, source, { now: minutesAfter(25) });
  assert.equal(retry.ok, true, retry.error);
  const rows = expandFeedRows(await stores.pub.getJSON('form4/feed.json'));
  assert.equal(new Set(rows.map((r) => r.accession)).size, rows.length);
  assert.ok(rows.some((r) => r.accession.startsWith('WAVE')));
});

test('job: later reads only go back a few days and leave older days as they were', async () => {
  const stores = await openStores('memory');
  const data = makeData();
  await runIn(stores, fakeSource(data));
  const oldDay = await stores.internal.getJSON('form4/days/2026-11-20.json');

  data.buys.unshift(...makeLines({ code: 'P', perDay: 5, since: TODAY, prefix: 'LATE' }));
  const source = fakeSource(data);
  const res = await runIn(stores, source, { now: minutesAfter(25) });
  assert.equal(res.ok, true, res.error);
  assert.equal(res.summary.lastCycle.mode, 'recent');
  assert.equal(res.summary.lastCycle.stopBefore, '2026-12-01');
  assert.deepEqual(source.calls, ['buys:1', 'buys:2', 'sells:1'], 'a few pages, not the whole month');
  assert.deepEqual(await stores.internal.getJSON('form4/days/2026-11-20.json'), oldDay);
  const today = await stores.internal.getJSON(`form4/days/${TODAY}.json`);
  assert.equal(today.rows.length, 37 + 5);
  assert.equal(today.readAt, minutesAfter(25).toISOString());
  const feed = await stores.pub.getJSON('form4/feed.json');
  assert.equal(expandFeedRows(feed).length, 22 * 37 + 5);
});

test('job: it does not ask again before the gap is over, and asks less at night and on weekends', async () => {
  const stores = await openStores('memory');
  const source = fakeSource(makeData());
  await runIn(stores, source);
  const calls = source.calls.length;
  const soon = await runIn(stores, source, { now: minutesAfter(5) });
  assert.equal(soon.ok, true);
  assert.equal(source.calls.length, calls, 'five minutes later: nothing to do');
  await runIn(stores, source, { now: minutesAfter(21) });
  assert.ok(source.calls.length > calls, 'twenty-one minutes later: a new read');

  assert.equal(cycleGapMinutes({ cycleGapMinutes: 20, quietGapMinutes: 240 }, NOW), 20);
  assert.equal(cycleGapMinutes({ cycleGapMinutes: 20, quietGapMinutes: 240 }, new Date('2026-12-05T15:00:00Z')), 240, 'Saturday');
  assert.equal(cycleGapMinutes({ cycleGapMinutes: 20, quietGapMinutes: 240 }, new Date('2026-12-04T08:00:00Z')), 240, 'three in the morning in New York');
});

test('plan: the first read and a daily one go back to the start of the window, the rest do not', () => {
  const opt = { fullEveryHours: 24, recentDays: 3 };
  const base = { today: TODAY, from: '2026-11-04', now: NOW, opt };
  assert.deepEqual(planCycle({ ...base, state: { lastCompleted: null, lastFullAt: null } }), { mode: 'full', stopBefore: '2026-11-04' });
  const started = (iso) => ({ lastCompleted: { startedAt: iso }, lastFullAt: '2026-12-04T12:00:00.000Z' });
  assert.deepEqual(planCycle({ ...base, state: started('2026-12-04T14:00:00.000Z') }), { mode: 'recent', stopBefore: '2026-12-01' });
  assert.deepEqual(planCycle({ ...base, state: started('2026-11-27T14:00:00.000Z') }), { mode: 'recent', stopBefore: '2026-11-26' }, 'after a gap, back to the day before the last read');
  assert.deepEqual(planCycle({ ...base, state: { lastCompleted: { startedAt: '2026-12-04T14:00:00.000Z' }, lastFullAt: '2026-12-03T10:00:00.000Z' } }), { mode: 'full', stopBefore: '2026-11-04' });
  assert.deepEqual(planCycle({ ...base, state: started('2026-12-04T14:00:00.000Z'), force: true }), { mode: 'full', stopBefore: '2026-11-04' });
  assert.deepEqual(planCycle({ ...base, state: started('2026-10-01T14:00:00.000Z') }), { mode: 'full', stopBefore: '2026-11-04' }, 'a gap longer than the window');
});

test('job: a refusal stops the run, keeps what was read, and waits half an hour before asking again', async () => {
  const stores = await openStores('memory');
  const data = makeData();
  const refusing = fakeSource(data, { onCall: (api, n) => { if (n === 3) throw new SourceAccessError('Dataroma refused the request (HTTP 429).', { status: 429, source: 'Dataroma' }); } });
  const first = await runIn(stores, refusing);
  assert.equal(first.ok, false);
  assert.equal(first.errorType, 'SourceAccessError');
  assert.equal(await stores.pub.getJSON('form4/feed.json'), null);
  assert.equal((await stores.internal.getJSON('form4/cycle-buys.json')).lines.length, 200, 'the two pages that were read are kept');

  const quiet = fakeSource(data);
  const waiting = await runIn(stores, quiet, { now: minutesAfter(10) });
  assert.equal(waiting.ok, true);
  assert.equal(quiet.calls.length, 0, 'no request during the pause');
  assert.ok(waiting.notes.some((n) => /asked this client to stop/.test(n)));

  const resumed = await runIn(stores, quiet, { now: minutesAfter(31) });
  assert.equal(resumed.ok, true, resumed.error);
  assert.equal(quiet.calls[0], 'buys:3', 'carries on from the third page');
  assert.equal(resumed.done, true);
  assert.equal(expandFeedRows(await stores.pub.getJSON('form4/feed.json')).length, 22 * 37);
});

test('job: a list with no purchases at all is a fault, and the days already saved stay', async () => {
  const stores = await openStores('memory');
  await runIn(stores, fakeSource(makeData()));
  const before = await stores.pub.getJSON('form4/feed.json');
  const res = await runIn(stores, fakeSource({ buys: [], sells: [] }), { now: minutesAfter(25) });
  assert.equal(res.ok, false);
  assert.match(res.error, /no insider purchases/);
  assert.deepEqual((await stores.pub.getJSON('form4/feed.json')).rows, before.rows);
  assert.equal((await stores.internal.getJSON(`form4/days/${TODAY}.json`)).rows.length, 37);
});

test('job: days that leave the window are dropped from the feed', async () => {
  const stores = await openStores('memory');
  await runIn(stores, fakeSource(makeData()));
  const later = new Date('2026-12-14T15:00:00Z'); // ten days on
  const res = await runIn(stores, fakeSource(makeData()), { now: later });
  assert.equal(res.ok, true, res.error);
  assert.equal(await stores.internal.getJSON('form4/days/2026-11-05.json'), null);
  const feed = await stores.pub.getJSON('form4/feed.json');
  assert.equal(feed.window.from, '2026-11-14');
  assert.ok(expandFeedRows(feed).every((r) => r.filedDate >= '2026-11-14'));
});
