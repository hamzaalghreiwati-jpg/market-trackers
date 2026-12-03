import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { parseSubmissionText } from '../src/lib/sgml.mjs';
import { parseForm4Submission, roleOf } from '../src/form4/parse.mjs';
import { parseMasterIndex, parseFormIndex, form4Queue, accessionFromPath } from '../src/form4/index.mjs';
import { findClusters, inCluster } from '../src/form4/clusters.mjs';
import { buildForm4Feed, expandFeedRows, FEED_COLUMNS } from '../src/form4/feed.mjs';
import { runForm4 } from '../src/form4/job.mjs';
import { settings } from '../src/lib/config.mjs';
import { openStores } from '../src/lib/store.mjs';
import { createSecClient, secUrls } from '../src/lib/sec.mjs';
import { runJob } from '../src/lib/runner.mjs';
import { todayIn, addDays, weekdaysBetween } from '../src/lib/dates.mjs';

const fx = (name) => readFileSync(new URL(`./fixtures/${name}`, import.meta.url), 'utf8');

test('submission header: acceptance time, issuer SIC and owners', () => {
  const { header, documents } = parseSubmissionText(fx('form4-ceo.txt'));
  assert.equal(header.acceptedAt, '2026-12-01T21:30:45.000Z');
  assert.equal(header.accession, '0001000045-26-000101');
  assert.equal(header.formType, '4');
  assert.equal(header.filedDate, '2026-12-01');
  assert.equal(header.period, '2026-11-27');
  assert.deepEqual(header.issuer, { name: 'EXAMPLE SOFTWARE INC', cik: '1000045', sic: 7372, sicDescription: 'SERVICES-PREPACKAGED SOFTWARE' });
  assert.deepEqual(header.owners.map((o) => [o.name, o.cik]), [['SAMPLE JORDAN A', '1999001']]);
  assert.equal(documents.length, 1);
  assert.equal(documents[0].filename, 'form4.xml');
  assert.match(documents[0].xml, /^<\?xml/);

  const joint = parseSubmissionText(fx('form4-joint.txt')).header;
  assert.equal(joint.issuer.sic, 6022, 'issuer block is found whether it comes before or after the owners');
  assert.equal(joint.owners.length, 2);
});

test('Form 4: fills on one day are combined; grants and derivatives are left out', () => {
  const { rows, issuer } = parseForm4Submission(fx('form4-ceo.txt'));
  assert.deepEqual(issuer, { cik: '1000045', ticker: 'EXS', name: 'Example Software Inc', sic: 7372, sicDescription: 'SERVICES-PREPACKAGED SOFTWARE' });
  assert.equal(rows.length, 3);
  const [buy, sell, unpriced] = rows;
  assert.equal(buy.code, 'P');
  assert.equal(buy.txDate, '2026-11-27');
  assert.equal(buy.shares, 3000);
  assert.equal(buy.price, 10.6667);
  assert.equal(buy.value, 32_000);
  assert.equal(buy.sharesAfter, 53_000);
  assert.equal(buy.owner, 'Jordan A Sample');
  assert.equal(buy.roleGroup, 'CEO');
  assert.equal(buy.role, 'Chief Executive Officer, Director');
  assert.equal(buy.plan, 1);
  assert.equal(buy.amend, 0);
  assert.equal(buy.sector, 'Technology');
  assert.equal(buy.ticker, 'EXS');
  assert.equal(buy.filedDate, '2026-12-01');
  assert.equal(buy.accession, '0001000045-26-000101');
  assert.equal(sell.code, 'S');
  assert.equal(sell.value, 6000);
  assert.equal(unpriced.code, 'P');
  assert.equal(unpriced.ownership, 'I');
  assert.equal(unpriced.price, null, 'a price given only in a footnote stays unknown');
  assert.equal(unpriced.value, null);
});

test('Form 4: joint filers, true/false flags, exchange-prefixed symbols and amendments', () => {
  const { rows } = parseForm4Submission(fx('form4-joint.txt'), { form: '4/A' });
  assert.equal(rows.length, 1);
  const r = rows[0];
  assert.equal(r.ticker, 'EXB');
  assert.equal(r.owners, 2);
  assert.equal(r.owner, 'Example Partners Fund LP');
  assert.equal(r.roleGroup, 'Director', 'the most senior role among joint filers is shown');
  assert.equal(r.value, 12_031_250);
  assert.equal(r.plan, 0);
  assert.equal(r.amend, 1);
  assert.equal(r.sector, 'Financials');
  assert.equal(parseForm4Submission('<SEC-DOCUMENT><DOCUMENT><TYPE>4<TEXT>no xml here</TEXT></DOCUMENT>'), null);
});

test('roles are grouped for filtering', () => {
  assert.deepEqual(roleOf({ isOfficer: true, officerTitle: 'EVP & Chief Financial Officer' }), { group: 'CFO', text: 'EVP & Chief Financial Officer' });
  assert.deepEqual(roleOf({ isOfficer: true, isDirector: true, officerTitle: 'Executive Chairman' }), { group: 'Chair', text: 'Executive Chairman, Director' });
  assert.deepEqual(roleOf({ isOfficer: true }), { group: 'Officer', text: 'Officer' });
  assert.deepEqual(roleOf({ isDirector: true }), { group: 'Director', text: 'Director' });
  assert.deepEqual(roleOf({ isTenPercentOwner: true }), { group: '10% owner', text: '10% owner' });
  assert.deepEqual(roleOf({ isOther: true, otherText: 'Former director' }), { group: 'Other', text: 'Former director' });
});

test('daily index: both formats give the same unique Form 4 list', () => {
  const master = parseMasterIndex(fx('master.20261201.idx'));
  const form = parseFormIndex(fx('form.20261201.idx'));
  assert.equal(master.length, 9);
  assert.equal(form.length, 7);
  assert.equal(master.find((e) => e.cik === '1000047').company, 'EXAMPLE | PIPE CO');
  assert.equal(master[0].filedDate, '2026-12-01');
  assert.equal(form.find((e) => e.form === 'SC 13G/A').company, 'EXAMPLE RETAIL GROUP');
  const want = ['0001000045-26-000101', '0001000046-26-000007', '0001000051-26-000019'];
  assert.deepEqual(form4Queue(master).map((q) => q.accession), want);
  assert.deepEqual(form4Queue(form).map((q) => q.accession), want);
  assert.deepEqual(form4Queue(master, ['4']).map((q) => q.form), ['4', '4']);
  assert.equal(accessionFromPath('edgar/data/1/0001000045-26-000101.txt'), '0001000045-26-000101');
  assert.deepEqual(parseMasterIndex('garbage\nmore garbage'), []);
});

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

test('feed: compact rows round-trip, duplicates are dropped, amendments stay out of the totals', () => {
  const rows = [buy('1', 'a', '2026-11-02', 1000), buy('1', 'a', '2026-11-02', 1000), buy('1', 'b', '2026-11-10', 2000, { amend: 1 }), buy('2', 'c', '2026-11-12', 500, { code: 'S' })];
  const { feed, summary, tickers } = buildForm4Feed({ rows, days: [{ date: '2026-11-12', status: 'done' }, { date: '2026-11-13', status: 'partial' }], settings, now: new Date('2026-12-03T00:00:00Z'), window: { from: '2026-11-03', to: '2026-12-02', days: 30 } });
  assert.deepEqual(feed.columns, FEED_COLUMNS);
  assert.equal(feed.rows.length, 3);
  const back = expandFeedRows(feed);
  assert.equal(back[0].txDate, '2026-11-12', 'newest trade first');
  assert.equal(back[0].code, 'S');
  assert.deepEqual(feed.stats, { filings: 3, buys: 1, sells: 1, buyValue: 1000, sellValue: 500, medianLagDays: 2, firstFiledDate: '2026-11-04', latestFiledDate: '2026-11-14' });
  assert.deepEqual(feed.coverage.daysDone, 1);
  assert.equal(summary.largestBuys.length, 1);
  assert.equal(summary.rows, undefined);
  assert.deepEqual(tickers, ['EX1', 'EX2']);
  assert.equal(feed.sample, undefined);
  assert.equal(buildForm4Feed({ rows: [], settings, sample: true, window: {} }).feed.sample, true);
});

test('job: reads the daily index, downloads each filing once, skips removed filings and resumes', async () => {
  const today = todayIn('America/New_York');
  const days = weekdaysBetween(addDays(today, -settings.form4.windowDays), addDays(today, -1));
  const newest = days[0];
  const calls = [];
  const edgar = async (url) => {
    calls.push(url);
    if (url === secUrls.dailyIndex(newest, 'master')) return new Response(fx('master.20261201.idx'));
    if (url.includes('/daily-index/')) return new Response('', { status: 404 });
    if (url.endsWith('0001000045-26-000101.txt')) return new Response(fx('form4-ceo.txt'));
    if (url.endsWith('0001000046-26-000007.txt')) return new Response(fx('form4-joint.txt'));
    if (url.endsWith('0001000051-26-000019.txt')) return new Response('', { status: 404 }); // listed, later removed
    return new Response('unexpected', { status: 500 });
  };
  const stores = await openStores('memory');
  const sec = createSecClient({ userAgent: 'Desk desk@realfirm.io', perSecond: 9, fetchImpl: edgar });
  const run = () => runJob({ name: 'form4', stores, budgetMs: 60_000, runner: 'test', env: {}, settings, quiet: true }, (ctx) => runForm4(ctx, { sec }));

  const first = await run();
  assert.equal(first.ok, true, first.error);
  assert.equal(first.summary.filingsReadThisRun, 3);
  const feed = await stores.pub.getJSON('form4/feed.json');
  const rows = expandFeedRows(feed);
  assert.equal(rows.length, 4);
  assert.equal(feed.stats.buys, 2);
  assert.equal(feed.stats.sells, 1, 'the sale on the amended filing is listed but not counted');
  assert.ok(rows.some((r) => r.amend === 1 && r.ticker === 'EXB'));
  const dayInfo = feed.coverage.days.find((d) => d.date === newest);
  assert.deepEqual({ status: dayInfo.status, filings: dayInfo.filings, done: dayInfo.done, failed: dayInfo.failed }, { status: 'done', filings: 3, done: 3, failed: 1 });
  assert.deepEqual((await stores.pub.getJSON('ref/universe-insiders.json')).tickers, ['EXB', 'EXS']);
  assert.deepEqual((await stores.internal.getJSON('ref/issuer-sic.json'))['1000045'], { sic: 7372, t: 'EXS', n: 'Example Software Inc' });
  // Days with no index: recent ones wait, older ones are treated as market holidays.
  assert.ok(feed.coverage.days.some((d) => d.status === 'empty'));

  const filingCalls = calls.filter((u) => u.endsWith('.txt')).length;
  const second = await run();
  assert.equal(second.ok, true);
  assert.equal(calls.filter((u) => u.endsWith('.txt')).length, filingCalls, 'finished days are not downloaded again');
  assert.equal(second.summary.filingsReadThisRun, 0);
});

test('job: a daily index in an unknown format fails loudly instead of publishing nothing', async () => {
  const stores = await openStores('memory');
  const sec = createSecClient({ userAgent: 'Desk desk@realfirm.io', perSecond: 9, fetchImpl: async () => new Response('<html>maintenance page</html>') });
  const res = await runJob({ name: 'form4', stores, budgetMs: 30_000, runner: 'test', env: {}, settings, quiet: true }, (ctx) => runForm4(ctx, { sec }));
  assert.equal(res.ok, false);
  assert.match(res.error, /could not be parsed/);
  assert.equal(await stores.pub.getJSON('form4/feed.json'), null);
});
