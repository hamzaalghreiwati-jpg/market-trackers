import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { aggregatePositions } from '../src/thirteenf/positions.mjs';
import { parseManagerPage, positionsFromFeed, formFromLabel, createThirteenFInfo, managerUrl, feedUrl } from '../src/thirteenf/providers/thirteenfinfo.mjs';
import { classify, diffPositions, splitSuspect, priceFits, mergeCusipChanges, STATUS } from '../src/thirteenf/diff.mjs';
import { combineFilings, buildThirteenF, chooseDashboardPeriod, confirmSplits, outstandingRatio } from '../src/thirteenf/aggregate.mjs';
import { select13FFilings, run13F } from '../src/thirteenf/job.mjs';
import { createSourceClient, SourceAccessError, DEFAULT_USER_AGENT } from '../src/lib/source-client.mjs';
import { settings } from '../src/lib/config.mjs';
import { openStores } from '../src/lib/store.mjs';
import { runJob } from '../src/lib/runner.mjs';

const fx = (name) => readFileSync(new URL(`./fixtures/${name}`, import.meta.url), 'utf8');
const fxJson = (name) => JSON.parse(fx(name));

// Two quarters of one fictional manager, already combined per security.
const sh = (cusip, issuer, cls, value, shares, extra = {}) => ({ k: `${cusip}|${extra.putCall ?? ''}|${extra.type ?? 'SH'}`, cusip, issuer, cls, putCall: extra.putCall ?? null, type: extra.type ?? 'SH', value, shares, lines: extra.lines ?? 1 });
const q3 = {
  positions: [
    sh('111111101', 'EXAMPLE SEMICONDUCTOR CORP', 'COM', 450_000_000, 3_000_000, { lines: 2 }),
    sh('222222202', 'EXAMPLE BANCORP INC', 'COM', 400_000_000, 8_000_000),
    sh('44444A404', 'EXAMPLE ENERGY CO', 'COM', 200_000_000, 10_000_000),
    sh('333333303', 'EXAMPLE RETAIL GROUP', 'CL A', 100_000_000, 500_000),
    sh('111111101', 'EXAMPLE SEMICONDUCTOR CORP', 'COM', 75_000_000, 500_000, { putCall: 'Put' }),
    sh('55555B5A5', 'EXAMPLE HEALTH INC', 'NOTE 1.250% 5/1', 70_000_000, 65_000_000, { type: 'PRN' }),
  ],
};
const q2 = {
  positions: [
    sh('222222202', 'EXAMPLE BANCORP INC', 'COM', 450_000_000, 10_000_000),
    sh('111111101', 'EXAMPLE SEMICONDUCTOR CORP', 'COM', 240_000_000, 2_000_000),
    sh('44444A404', 'EXAMPLE ENERGY CO', 'COM', 210_000_000, 1_000_000),
    sh('066666606', 'EXAMPLE MEDIA HLDGS', 'COM', 120_000_000, 3_000_000),
  ],
};

// ---- 13f.info: manager pages and holdings feeds ----

test('13f.info: a manager page lists every filing with quarter, form, date filed, holdings and value', () => {
  const page = parseManagerPage(fx('13finfo-manager-pershing.html'));
  assert.equal(page.name, 'Pershing Square Capital Management, L.P.');
  assert.equal(page.cik, '0001336528');
  assert.equal(page.filings.length, 6);
  const hr = page.filings.find((f) => f.accession === '0001172661-26-002336');
  assert.deepEqual(
    { form: hr.form, period: hr.period, filedDate: hr.filedDate, holdings: hr.holdings, value: hr.value, amendmentType: hr.amendmentType },
    { form: '13F-HR', period: '2026-03-31', filedDate: '2026-05-15', holdings: 11, value: 13_714_299_861, amendmentType: null },
  );
  assert.deepEqual(page.filings.map((f) => f.form), ['13F-NT', '13F-NT', '13F-HR', '13F-HR', '13F-HR', '13F-HR']);
});

test('13f.info: a notice names the manager that reports the holdings', () => {
  const notice = parseManagerPage(fx('13finfo-manager-pershing.html')).filings[0];
  assert.equal(notice.form, '13F-NT');
  assert.equal(notice.period, '2026-09-30');
  assert.deepEqual(notice.reportedBy, [{ name: 'Pershing Square Inc.', cik: '2026053' }]);
});

test('13f.info: amendments carry what they do, and the form label maps to the filing form', () => {
  const page = parseManagerPage(fx('13finfo-manager-citadel.html'));
  const amendment = page.filings.find((f) => f.form === '13F-HR/A');
  assert.equal(amendment.amendmentType, 'RESTATEMENT');
  assert.equal(amendment.period, '2026-06-30');
  assert.deepEqual(formFromLabel('New Holdings'), { form: '13F-HR/A', amendmentType: 'NEW HOLDINGS' });
  assert.deepEqual(formFromLabel('13F-HR'), { form: '13F-HR', amendmentType: null });
  assert.deepEqual(formFromLabel(' restatement '), { form: '13F-HR/A', amendmentType: 'RESTATEMENT' });
});

test('13f.info: a page without the filing table is an error, not an empty list', () => {
  assert.throws(() => parseManagerPage('<html><head><title>Something else</title></head><body>Hi</body></html>'), /layout may have changed/);
});

test('13f.info: a holdings feed becomes positions with tickers, dollars and option types', () => {
  const brk = positionsFromFeed(fxJson('13finfo-feed-brk-q3.json'));
  assert.equal(brk.positions.length, 30);
  assert.deepEqual(brk.positions[0], { k: '037833100||SH', cusip: '037833100', issuer: 'APPLE INC', cls: 'COM', putCall: null, type: 'SH', ticker: 'AAPL', value: 75_901_188_000, shares: 227_917_808, lines: 1 });
  const citadel = positionsFromFeed(fxJson('13finfo-feed-citadel-excerpt.json'));
  const spy = citadel.positions.filter((p) => p.cusip === '78462F103');
  assert.deepEqual(spy.map((p) => p.k).sort(), ['78462F103|Call|SH', '78462F103|Put|SH', '78462F103||SH'], 'shares, puts and calls of one security stay separate');
});

test('13f.info: principal amounts, repeated lines and unusable rows', () => {
  const feed = { data: [
    ['EXNT', 'EXAMPLE HEALTH INC', 'NOTE 1.250% 5/1', '55555B5A5', 70_000, 1.2, null, 65_000_000, null],
    ['EXSM', 'EXAMPLE SEMICONDUCTOR CORP', 'COM', '111111101', 100, 5, 1000, null, null],
    ['EXSM', 'EXAMPLE SEMICONDUCTOR CORP', 'COM', '111111101', 50, 2, 500, null, null],
    ['', 'NO CUSIP INC', 'COM', '', 10, 1, 10, null, null],
    ['BAD', 'NO VALUE INC', 'COM', '222222202', null, 1, 10, null, null],
  ] };
  const { rows, positions } = positionsFromFeed(feed);
  assert.equal(rows.length, 3);
  const note = positions.find((p) => p.cusip === '55555B5A5');
  assert.deepEqual([note.type, note.shares, note.value], ['PRN', 65_000_000, 70_000_000]);
  const semi = positions.find((p) => p.cusip === '111111101');
  assert.deepEqual([semi.value, semi.shares, semi.lines], [150_000, 1500, 2]);
  assert.throws(() => positionsFromFeed({ nope: [] }), /unexpected shape/);
});

test('13f.info: the client asks for the manager page and the filing feed, and checks what it gets back', async () => {
  const seen = [];
  const fetchImpl = async (url, opts) => {
    seen.push({ url, ua: opts.headers['User-Agent'] });
    if (url === managerUrl('1336528')) return new Response(fx('13finfo-manager-pershing.html'));
    if (url === feedUrl('0001172661-26-002336')) return Response.json(fxJson('13finfo-feed-pershing.json'));
    return new Response('', { status: 404 });
  };
  const source = createThirteenFInfo({ client: createSourceClient({ name: '13f.info', perSecond: 50, fetchImpl }) });
  assert.equal(managerUrl('1336528'), 'https://13f.info/manager/0001336528');
  assert.equal(feedUrl('0001172661-26-002336'), 'https://13f.info/data/13f/000117266126002336');

  const page = await source.listFilings('1336528');
  const filing = page.filings.find((f) => f.accession === '0001172661-26-002336');
  const parsed = await source.getFiling(filing);
  assert.equal(parsed.positions.length, 11);
  assert.equal(parsed.totals.positions, 11);
  assert.equal(parsed.filedDate, '2026-05-15');
  assert.deepEqual(parsed.warnings, []);
  const wrongTotal = await source.getFiling({ ...filing, value: 20_000_000_000 });
  assert.match(wrongTotal.warnings[0], /Sum of positions/);
  assert.equal(await source.listFilings('9999999'), null, 'an unknown manager is null, not an error');
  assert.equal(await source.getFiling({ accession: '0009999999-26-000001' }), null);
  assert.ok(seen.every((s) => s.ua === DEFAULT_USER_AGENT));

  const other = createThirteenFInfo({ client: createSourceClient({ name: '13f.info', perSecond: 50, fetchImpl: async () => new Response(fx('13finfo-manager-citadel.html')) }) });
  await assert.rejects(() => other.listFilings('1336528'), /different manager/);
});

test('13F: lines for the same security are combined; options and notes stay separate', () => {
  const rows = [
    { cusip: '111111101', issuer: 'EXAMPLE SEMICONDUCTOR CORP', cls: 'COM', putCall: null, type: 'SH', value: 300, shares: 20 },
    { cusip: '111111101', issuer: 'EXAMPLE SEMICONDUCTOR CORP', cls: 'COM', putCall: null, type: 'SH', value: 150, shares: 10, ticker: 'EXSM' },
    { cusip: '111111101', issuer: 'EXAMPLE SEMICONDUCTOR CORP', cls: 'COM', putCall: 'Put', type: 'SH', value: 75, shares: 5 },
    { cusip: '55555B5A5', issuer: 'EXAMPLE HEALTH INC', cls: 'NOTE', putCall: null, type: 'PRN', value: 70, shares: 65 },
  ];
  const out = aggregatePositions(rows);
  assert.deepEqual(out.map((p) => [p.k, p.value, p.shares, p.lines]), [['111111101||SH', 450, 30, 2], ['111111101|Put|SH', 75, 5, 1], ['55555B5A5||PRN', 70, 65, 1]].sort((a, b) => b[1] - a[1]));
  assert.equal(out[0].ticker, 'EXSM', 'a ticker carried by any of the lines is kept');
});

test('diff: the five labels', () => {
  assert.equal(classify(100, 0), STATUS.NEW);
  assert.equal(classify(100, undefined), STATUS.NEW);
  assert.equal(classify(150, 100), STATUS.ADDED);
  assert.equal(classify(50, 100), STATUS.REDUCED);
  assert.equal(classify(0, 100), STATUS.SOLD_OUT);
  assert.equal(classify(undefined, 100), STATUS.SOLD_OUT);
  assert.equal(classify(100, 100), STATUS.UNCHANGED);
});

test('diff: quarter over quarter on the fixtures', () => {
  const rows = diffPositions(q3.positions, q2.positions);
  const by = Object.fromEntries(rows.map((r) => [r.k, r]));
  const semi = by['111111101||SH'];
  assert.equal(semi.status, STATUS.ADDED);
  assert.equal(semi.dShares, 1_000_000);
  assert.equal(semi.dPct, 0.5);
  assert.equal(semi.dValue, 210_000_000);
  assert.equal(semi.split, null, 'a genuine 50% increase is not mistaken for a 3-for-2 split');
  const bank = by['222222202||SH'];
  assert.equal(bank.status, STATUS.REDUCED);
  assert.equal(bank.dShares, -2_000_000);
  assert.equal(bank.dPct, -0.2);
  assert.equal(by['333333303||SH'].status, STATUS.NEW);
  assert.equal(by['333333303||SH'].dPct, null);
  assert.equal(by['111111101|Put|SH'].status, STATUS.NEW);
  const media = by['066666606||SH'];
  assert.equal(media.status, STATUS.SOLD_OUT);
  assert.equal(media.shares, 0);
  assert.equal(media.prevValue, 120_000_000);
  assert.equal(media.dValue, -120_000_000);
  const energy = by['44444A404||SH'];
  assert.deepEqual(energy.split, { ratio: 10, reverse: false }, 'ten times the shares at a tenth of the price looks like a 10-for-1 split');
  assert.equal(rows.length, 7);
});

test('diff: with no earlier filing nothing is labelled', () => {
  const rows = diffPositions(q3.positions, null);
  assert.ok(rows.every((r) => r.status === null && r.dShares === null && r.prevShares === null));
});

test('diff: reverse splits and ordinary trades', () => {
  assert.deepEqual(splitSuspect({ shares: 100, value: 5000 }, { shares: 1000, value: 5200 }), { ratio: 10, reverse: true });
  assert.equal(splitSuspect({ shares: 2000, value: 400 }, { shares: 1000, value: 200 }), null, 'doubling at an unchanged price is a purchase');
  assert.equal(splitSuspect({ shares: 0, value: 0 }, { shares: 10, value: 10 }), null);
});

test('diff: a CUSIP change for the same ticker is folded into one position', () => {
  const rows = [
    { k: 'OLD||SH', cusip: 'OLD', ticker: 'EX01', putCall: null, type: 'SH', status: STATUS.SOLD_OUT, shares: 0, value: 0, prevShares: 100, prevValue: 1000 },
    { k: 'NEW||SH', cusip: 'NEW', ticker: 'EX01', putCall: null, type: 'SH', status: STATUS.NEW, shares: 150, value: 1650, prevShares: 0, prevValue: 0 },
    { k: 'ZZZ||SH', cusip: 'ZZZ', ticker: 'EX02', putCall: null, type: 'SH', status: STATUS.NEW, shares: 5, value: 50, prevShares: 0, prevValue: 0 },
  ];
  const merged = mergeCusipChanges(rows);
  assert.equal(merged.length, 2);
  const m = merged.find((r) => r.ticker === 'EX01');
  assert.equal(m.status, STATUS.ADDED);
  assert.equal(m.dShares, 50);
  assert.equal(m.cusipChanged, 'OLD');
});

test('amendments: a restatement replaces the table, "new holdings" adds to it', () => {
  const base = { form: '13F-HR', accession: 'A-1', filedDate: '2026-11-16', cover: { isAmendment: false }, positions: [{ k: 'X||SH', value: 100, shares: 10, lines: 1 }, { k: 'Y||SH', value: 50, shares: 5, lines: 1 }], warnings: [] };
  const restate = { form: '13F-HR/A', accession: 'A-2', filedDate: '2026-11-20', cover: { isAmendment: true, amendmentType: 'RESTATEMENT' }, positions: [{ k: 'X||SH', value: 120, shares: 12, lines: 1 }], warnings: [] };
  const add = { form: '13F-HR/A', accession: 'A-3', filedDate: '2026-12-01', cover: { isAmendment: true, amendmentType: 'NEW HOLDINGS' }, positions: [{ k: 'Z||SH', value: 70, shares: 7, lines: 1 }, { k: 'X||SH', value: 10, shares: 1, lines: 1 }], warnings: [] };
  const a = combineFilings([restate, base]);
  assert.deepEqual(a.positions.map((p) => [p.k, p.value]), [['X||SH', 120]]);
  const b = combineFilings([base, add]);
  assert.deepEqual(b.positions.map((p) => [p.k, p.value]), [['X||SH', 110], ['Z||SH', 70], ['Y||SH', 50]]);
  assert.equal(b.filings.length, 2);
  assert.match(b.filings[1].role, /adding holdings/);
  const c = combineFilings([base, restate, add]);
  assert.deepEqual(c.positions.map((p) => [p.k, p.value, p.shares]), [['X||SH', 130, 13], ['Z||SH', 70, 7]]);
});

test('dashboard quarter: the latest quarter that at least half the managers have filed for', () => {
  assert.equal(chooseDashboardPeriod(new Map([['2026-09-30', 12], ['2026-06-30', 8]]), 20, 0.5), '2026-09-30');
  assert.equal(chooseDashboardPeriod(new Map([['2026-09-30', 3], ['2026-06-30', 17]]), 20, 0.5), '2026-06-30');
  assert.equal(chooseDashboardPeriod(new Map([['2026-09-30', 2], ['2026-06-30', 3]]), 20, 0.5), '2026-06-30');
  assert.equal(chooseDashboardPeriod(new Map(), 20, 0.5), null);
});

test('filing list: only the two latest holdings quarters and a newer notice are kept', () => {
  const f = (accession, form, period, filedDate, extra = {}) => ({ accession, form, period, filedDate, holdings: 10, value: 1000, ...extra });
  const list = [
    f('N-9', '13F-NT', '2026-12-31', '2027-02-12', { holdings: null, value: null, reportedBy: [{ name: 'EXAMPLE PARENT INC', cik: '9999990' }] }),
    f('A-4', '13F-HR', '2026-09-30', '2026-11-16'),
    f('A-3x', '13F-HR/A', '2026-09-30', '2026-11-20', { amendmentType: 'NEW HOLDINGS' }),
    f('F-1', '13F-CTR', '2026-09-30', '2026-11-05'),
    f('A-3', '13F-HR', '2026-06-30', '2026-08-14'),
    f('A-2', '13F-HR', '2026-03-31', '2026-05-15'),
    f('A-1', '13F-HR', '2025-12-31', '2026-02-17'),
  ];
  const kept = select13FFilings(list);
  assert.deepEqual(kept.map((x) => x.accession), ['A-4', 'A-3x', 'A-3', 'N-9']);
  assert.deepEqual(kept.find((x) => x.accession === 'A-3x').amendmentType, 'NEW HOLDINGS');
  assert.deepEqual(kept.find((x) => x.accession === 'N-9').reportedBy, [{ name: 'EXAMPLE PARENT INC', cik: '9999990' }]);
  assert.deepEqual(select13FFilings([f('N-1', '13F-NT', '2026-09-30', '2026-11-16')]).map((x) => x.accession), ['N-1']);
  assert.deepEqual(select13FFilings(undefined), []);
});

// ---- aggregation across managers ----

function position(cusip, shares, value, extra = {}) {
  return { k: `${cusip}|${extra.putCall ?? ''}|${extra.type ?? 'SH'}`, cusip, issuer: `ISSUER ${cusip}`, cls: 'COM', putCall: extra.putCall ?? null, type: extra.type ?? 'SH', value, shares, lines: 1 };
}
function filing(positions) {
  return { cover: { isAmendment: false, reportType: '13F HOLDINGS REPORT', managerName: 'X' }, positions, warnings: [], acceptedAt: null };
}

test('aggregate: dashboard, consensus, stock pages and manager status', async () => {
  const managers = [{ cik: '1', label: 'Alpha' }, { cik: '2', label: 'Beta' }, { cik: '3', label: 'Gamma' }, { cik: '4', label: 'Delta (notice)' }, { cik: '5', label: 'Epsilon (behind)' }];
  const cur = '2026-09-30';
  const prev = '2026-06-30';
  const f = (acc, period, form = '13F-HR') => ({ accession: acc, form, filedDate: period === cur ? '2026-11-16' : '2026-08-14', period });
  const managerState = {
    1: { name: 'ALPHA LP', checkedAt: 'x', filings: [f('a1', cur), f('a0', prev)] },
    2: { name: 'BETA LP', checkedAt: 'x', filings: [f('b1', cur), f('b0', prev)] },
    3: { name: 'GAMMA LP', checkedAt: 'x', filings: [f('c1', cur)] },
    4: { name: 'DELTA LP', checkedAt: 'x', filings: [{ ...f('d1', cur, '13F-NT'), reportedBy: [{ name: 'DELTA PARENT INC', cik: '44' }] }, f('d0', prev)] },
    5: { name: 'EPSILON LP', checkedAt: 'x', filings: [f('e0', prev)] },
  };
  const store = {
    a1: filing([position('AAA', 300, 30_000), position('BBB', 100, 10_000), position('CCC', 50, 5_000), position('AAA', 10, 1_000, { putCall: 'Call' })]),
    a0: filing([position('AAA', 200, 18_000), position('BBB', 100, 9_000), position('DDD', 400, 4_000)]),
    b1: filing([position('AAA', 100, 10_000), position('BBB', 50, 5_000)]),
    b0: filing([position('AAA', 150, 13_500), position('BBB', 20, 1_800)]),
    c1: filing([position('AAA', 10, 1_000), position('ZZZ', 5, 500)]),
    d0: filing([position('AAA', 1, 100)]),
    e0: filing([position('BBB', 7, 700)]),
  };
  const cusipMap = { AAA: { t: 'EX01' }, BBB: { t: 'EX02' }, CCC: { t: 'EX03' }, DDD: { t: 'EX04' }, ZZZ: { miss: true } };
  const companies = { EX01: { sector: 'Technology', so: { val: 10_000, end: '2026-10-20', form: '10-Q' } }, EX02: { sector: 'Financials', so: { val: 100, end: '2026-10-20' } } };

  const { files, universe, stats } = await buildThirteenF({
    managers, managerState, loadFiling: async (_cik, acc) => store[acc] ?? null, cusipMap, companies, settings, now: new Date('2026-12-03T05:00:00Z'),
  });

  const dash = files.get('13f/dashboard.json');
  assert.equal(dash.period, cur);
  assert.equal(dash.periodLabel, 'Q3 2026');
  assert.equal(dash.prevPeriodLabel, 'Q2 2026');
  assert.equal(dash.deadline, '2026-11-16');
  assert.deepEqual(dash.coverage.tracked, 5);
  assert.equal(dash.coverage.filed, 3);
  assert.equal(dash.coverage.comparable, 2);
  assert.deepEqual(dash.coverage.missing.map((m) => [m.label, m.status]).sort(), [['Delta (notice)', 'notice'], ['Epsilon (behind)', 'behind']]);
  assert.equal(dash.sample, undefined);

  // EX01: Alpha added (200 -> 300), Beta reduced (150 -> 100), Gamma holds with nothing to compare against.
  const ex01 = dash.consensus.find((r) => r.t === 'EX01');
  assert.equal(ex01.holders, 3);
  assert.equal(ex01.value, 41_000);
  assert.equal(ex01.buyers, 1);
  assert.equal(ex01.sellers, 1);
  assert.equal(ex01.estBought, 10_000); // +100 shares at $100
  assert.equal(ex01.estSold, 5_000); // -50 shares at $100
  assert.equal(ex01.net, 5_000);
  assert.equal(ex01.pctOfShares, 0.041);
  assert.equal(ex01.sector, 'Technology');
  assert.deepEqual(ex01.top, ['Alpha', 'Beta', 'Gamma']);

  // EX02: Beta added, Alpha unchanged. Share count on file (100) is below the 150 held, so no percentage is shown.
  const ex02 = dash.consensus.find((r) => r.t === 'EX02');
  assert.equal(ex02.holders, 2);
  assert.equal(ex02.buyers, 1);
  assert.equal(ex02.pctOfShares, null);

  // One buyer each, so the tie is broken by the estimated dollar amount bought: 10,000 / 5,000 / 3,000.
  assert.deepEqual(dash.mostBought.map((r) => r.t), ['EX01', 'EX03', 'EX02']);
  assert.deepEqual(dash.mostSold.map((r) => r.t), ['EX01', 'EX04']);
  assert.deepEqual(dash.largestNew.map((r) => [r.t, r.label, r.value]), [['EX03', 'Alpha', 5_000]]);
  assert.equal(dash.totals.value, 46_000 + 15_000 + 1_500);

  const list = files.get('13f/managers.json').managers;
  const alpha = list.find((m) => m.cik === '1');
  assert.equal(alpha.status, 'ok');
  assert.equal(alpha.value, 46_000);
  assert.equal(alpha.prevValue, 31_000);
  assert.deepEqual(alpha.counts, { new: 2, added: 1, reduced: 0, sold_out: 1, unchanged: 1 });
  assert.match(list.find((m) => m.cik === '4').statusText, /reported by DELTA PARENT INC/);
  assert.match(list.find((m) => m.cik === '5').statusText, /No holdings report for Q3 2026 yet/);
  assert.equal(list.find((m) => m.cik === '3').comparable, false);

  const inv = files.get('13f/investor/1.json');
  assert.equal(inv.cur.periodLabel, 'Q3 2026');
  assert.equal(inv.prev.periodLabel, 'Q2 2026');
  assert.equal(inv.rows.length, 5);
  assert.equal(inv.rows[0].t, 'EX01');
  assert.equal(inv.rows[0].status, 'added');
  assert.equal(inv.rows[0].w, 0.6522);
  assert.equal(inv.concentration.positions, 4);
  assert.equal(inv.concentration.top1, 0.6522);
  assert.equal(inv.cur.filingUrl, 'https://13f.info/13f/a1');
  assert.equal(inv.cur.officialUrl, 'https://www.sec.gov/Archives/edgar/data/1/a1/a1-index.html', 'a plain link to the official filing page, for checking');
  const sold = inv.rows.find((r) => r.t === 'EX04');
  assert.equal(sold.status, 'sold_out');
  assert.equal(sold.value, 0);
  assert.equal(sold.pValue, 4_000);
  assert.equal(files.get('13f/investor/3.json').rows[0].status, null, 'no earlier quarter, so no label');

  const shard = files.get('13f/stocks/E.json');
  const stock = shard.stocks.EX01;
  assert.equal(stock.totals.holders, 3);
  assert.equal(stock.holders.length, 4, 'three current holders plus a manager whose latest filing is older');
  assert.equal(stock.holders.find((h) => h.label === 'Delta (notice)').period, prev);
  assert.equal(stock.options.length, 1);
  assert.equal(stock.options[0].putCall, 'Call');
  assert.equal(files.get('13f/stocks/A.json').stocks.EX01, undefined);
  assert.equal(files.size, 5 + 4 + 27, 'five investor files, four summaries, 27 stock shards');

  assert.deepEqual(universe.slice(0, 2), ['EX01', 'EX02']);
  assert.equal(stats.unmappedCusips, 1);
  assert.deepEqual(files.get('13f/search.json').investors.length, 5);
});

test('aggregate: a stock split is confirmed across holders and every holder is restated', async () => {
  const cur = '2026-09-30';
  const prev = '2026-06-30';
  const managers = [{ cik: '1', label: 'Held' }, { cik: '2', label: 'Bought more' }, { cik: '3', label: 'Sold some' }];
  const f = (acc, period) => ({ accession: acc, form: '13F-HR', filedDate: period === cur ? '2026-11-16' : '2026-08-14', period });
  const managerState = Object.fromEntries(managers.map((m) => [m.cik, { checkedAt: 'x', filings: [f(`${m.cik}b`, cur), f(`${m.cik}a`, prev)] }]));
  // 4-for-1 split: $400 before, $105 after. "Held" did nothing, "Bought more" added 50%, "Sold some" halved.
  const store = {
    '1a': filing([position('SPL', 1000, 400_000), position('OTH', 10, 1000)]), '1b': filing([position('SPL', 4000, 420_000), position('OTH', 10, 1000)]),
    '2a': filing([position('SPL', 1000, 400_000)]), '2b': filing([position('SPL', 6000, 630_000)]),
    '3a': filing([position('SPL', 1000, 400_000)]), '3b': filing([position('SPL', 2000, 210_000)]),
  };
  const { files } = await buildThirteenF({ managers, managerState, loadFiling: async (_c, acc) => store[acc], cusipMap: { SPL: { t: 'EX29' }, OTH: { t: 'EX30' } }, companies: {}, settings });
  const row = (cik) => files.get(`13f/investor/${cik}.json`).rows.find((r) => r.t === 'EX29');
  assert.deepEqual([row('1').status, row('1').dShares, row('1').pShares], ['unchanged', 0, 4000]);
  assert.deepEqual([row('2').status, row('2').dShares, row('2').dPct], ['added', 2000, 0.5]);
  assert.deepEqual([row('3').status, row('3').dShares, row('3').dPct], ['reduced', -2000, -0.5]);
  assert.deepEqual(row('2').split, { ratio: 4, reverse: false, adjusted: true });
  const dash = files.get('13f/dashboard.json');
  const c = dash.consensus.find((r) => r.t === 'EX29');
  assert.deepEqual([c.buyers, c.sellers], [1, 1], 'after restating, one buyer and one seller remain');
  assert.equal(c.estBought, 210_000);
  assert.equal(files.get('13f/investor/1.json').rows.find((r) => r.t === 'EX30').split, undefined);
});

// ---- telling a split from buying after a price fall ----

// One security, several holders: [sharesBefore, sharesAfter]. Price before/after in dollars.
async function splitCase(holders, priceBefore, priceAfter, soHist) {
  const cur = '2026-09-30';
  const prev = '2026-06-30';
  const managers = holders.map((_, i) => ({ cik: String(i + 1), label: `M${i + 1}` }));
  const f = (acc, period) => ({ accession: acc, form: '13F-HR', filedDate: period === cur ? '2026-11-16' : '2026-08-14', period });
  const managerState = Object.fromEntries(managers.map((m) => [m.cik, { checkedAt: 'x', filings: [f(`${m.cik}b`, cur), f(`${m.cik}a`, prev)] }]));
  const store = {};
  holders.forEach(([before, after], i) => {
    store[`${i + 1}a`] = filing([position('SPL', before, before * priceBefore)]);
    store[`${i + 1}b`] = filing([position('SPL', after, after * priceAfter)]);
  });
  const companies = soHist ? { EX29: { soHist } } : {};
  const { files } = await buildThirteenF({ managers, managerState, loadFiling: async (_c, acc) => store[acc], cusipMap: { SPL: { t: 'EX29' } }, companies, settings });
  return {
    row: (n) => files.get(`13f/investor/${n}.json`).rows.find((r) => r.t === 'EX29'),
    stock: files.get('13f/stocks/E.json').stocks.EX29,
  };
}

test('splits: the price test is tight for small ratios and loose for large ones', () => {
  assert.equal(priceFits(2, 2), true);
  assert.equal(priceFits(1.45, 2), true, 'a 2-for-1 split in a quarter when the stock also rose 38%');
  assert.equal(priceFits(1.3, 2), false, 'a 23% price fall is not a 2-for-1 split');
  assert.equal(priceFits(1.0, 1.5), false, 'an unchanged price is not a 3-for-2 split');
  assert.equal(priceFits(1.5, 1.5), true);
  assert.equal(priceFits(0.5, 0.5), true, 'reverse split');
  assert.equal(priceFits(7, 10), true);
  assert.equal(priceFits(0, 2), false);
});

test('splits: doubling a position after the price halved is a purchase when another holder did not move', async () => {
  const { row, stock } = await splitCase([[1000, 2000], [5000, 5000]], 100, 50);
  assert.equal(row(1).status, 'added');
  assert.equal(row(1).dPct, 1);
  assert.deepEqual(row(1).split, { ratio: 2, reverse: false }, 'flagged as a possible split, not restated');
  assert.equal(row(2).status, 'unchanged');
  assert.equal(row(2).split, undefined);
  assert.equal(stock.totals.buyers, 0, 'the unconfirmed row is left out of the buyer count');
});

test('splits: a lone exact match at a small ratio is not enough on its own', async () => {
  const { row } = await splitCase([[1000, 2000], [1000, 2600]], 100, 50);
  assert.equal(row(1).status, 'added');
  assert.deepEqual(row(1).split, { ratio: 2, reverse: false });
  assert.equal(row(2).status, 'added');
  assert.equal(row(2).dPct, 1.6);
});

test('splits: the company\'s own share count confirms a 2-for-1 split when holders alone cannot', async () => {
  const hist = [['2026-04-24', 1_000_000], ['2026-07-24', 1_004_000], ['2026-10-23', 2_010_000]];
  const { row, stock } = await splitCase([[1000, 2000], [1000, 2600]], 100, 50, hist);
  assert.equal(row(1).status, 'unchanged');
  assert.deepEqual(row(1).split, { ratio: 2, reverse: false, adjusted: true });
  assert.equal(row(2).status, 'added');
  assert.equal(row(2).dPct, 0.3);
  assert.equal(row(2).pShares, 2000);
  assert.deepEqual([stock.totals.buyers, stock.totals.sellers], [1, 0]);
});

test('splits: new shares issued at a low price are not a split while one holder\'s count is unchanged', async () => {
  const hist = [['2026-04-24', 1_000_000], ['2026-10-23', 2_000_000]];
  const { row } = await splitCase([[1000, 2000], [3000, 3000], [1000, 800]], 100, 50, hist);
  assert.equal(row(1).status, 'added');
  assert.equal(row(2).status, 'unchanged');
  assert.equal(row(3).status, 'reduced');
  assert.equal(row(3).split, undefined);
});

test('splits: two holders with the same exact ratio confirm it without outside data', async () => {
  const { row } = await splitCase([[1000, 2000], [400, 800], [1000, 2500]], 100, 52);
  assert.equal(row(1).status, 'unchanged');
  assert.equal(row(2).status, 'unchanged');
  assert.equal(row(3).status, 'added');
  assert.equal(row(3).dPct, 0.25);
});

test('splits: a 10-for-1 split where every holder traded is flagged, then restated once the share count confirms it', async () => {
  const flagged = await splitCase([[1000, 11_300], [2000, 15_500]], 1000, 104);
  assert.equal(flagged.row(1).status, 'added');
  assert.deepEqual(flagged.row(1).split, { ratio: 10, reverse: false }, 'suspected, so not restated');
  assert.equal(flagged.stock.totals.buyers, 0, 'and not counted as buying');

  const hist = [['2026-04-24', 5_000_000], ['2026-10-23', 50_400_000]];
  const { row, stock } = await splitCase([[1000, 11_300], [2000, 15_500]], 1000, 104, hist);
  assert.equal(row(1).status, 'added');
  assert.equal(row(1).dPct, 0.13);
  assert.equal(row(2).status, 'reduced');
  assert.equal(row(2).dPct, -0.225);
  assert.deepEqual(row(2).split, { ratio: 10, reverse: false, adjusted: true });
  assert.deepEqual([stock.totals.buyers, stock.totals.sellers], [1, 1]);
});

test('splits: one holder that did not trade pins a large split even when the price has moved since', async () => {
  // 10-for-1, and the stock is also up 25% over the quarter, so the price alone would suggest 8-for-1.
  const { row } = await splitCase([[1000, 10_000], [2000, 26_000]], 1000, 125);
  assert.equal(row(1).status, 'unchanged');
  assert.equal(row(2).status, 'added');
  assert.equal(row(2).dPct, 0.3);
  assert.deepEqual(row(2).split, { ratio: 10, reverse: false, adjusted: true });
});

test('splits: a 1-for-10 reverse split restates the earlier count downwards', async () => {
  const { row } = await splitCase([[10_000, 1000], [50_000, 5000], [20_000, 1000]], 2, 21);
  assert.equal(row(1).status, 'unchanged');
  assert.equal(row(3).status, 'reduced');
  assert.equal(row(3).dPct, -0.5);
  assert.deepEqual(row(3).split, { ratio: 10, reverse: true, adjusted: true });
});

test('splits: share-count history is read only around the two quarter-ends', () => {
  const hist = [['2025-10-24', 900], ['2026-04-24', 1000], ['2026-07-24', 1000], ['2026-10-23', 4000]];
  assert.equal(outstandingRatio(hist, '2026-06-30', '2026-09-30'), 4);
  assert.equal(outstandingRatio(hist, '2026-09-30', '2026-12-31'), null, 'no figure yet after the later quarter-end');
  assert.equal(outstandingRatio([['2025-01-24', 1000], ['2026-10-23', 4000]], '2026-06-30', '2026-09-30'), null, 'the earlier figure is too old to bracket the quarter');
  assert.equal(outstandingRatio(null, '2026-06-30', '2026-09-30'), null);
  assert.equal(confirmSplits([]).confirmed.size, 0);
});

// ---- the job end to end against a fake EDGAR ----

// ---- the job, through a stand-in for 13f.info ----

function fakeThirteenFInfo({ refuseOn = null } = {}) {
  const lists = {
    9999991: { name: 'EXAMPLE CAPITAL MANAGEMENT LP', filings: [
      { accession: '0009999991-26-000004', form: '13F-HR', period: '2026-09-30', filedDate: '2026-11-16', holdings: 7, value: 1_295_000_000 },
      { accession: '0009999991-26-000003', form: '13F-HR', period: '2026-06-30', filedDate: '2026-08-14', holdings: 4, value: 1_020_000_000 },
    ] },
    9999992: { name: 'EXAMPLE ADVISERS LP', filings: [
      { accession: '0009999992-26-000009', form: '13F-NT', period: '2026-09-30', filedDate: '2026-11-16', holdings: null, value: null, reportedBy: [{ name: 'EXAMPLE PARENT INC', cik: '9999990' }] },
    ] },
  };
  const holdings = {
    '0009999991-26-000004': q3.positions.map((p) => (p.cusip === '111111101' && !p.putCall ? { ...p, ticker: 'EXSM' } : p)),
    '0009999991-26-000003': q2.positions,
  };
  return {
    name: '13f.info',
    stats: { requests: 0 },
    calls: [],
    async listFilings(cik) { this.calls.push(`list:${cik}`); this.stats.requests += 1; return lists[cik] ?? null; },
    async getFiling(f) {
      this.calls.push(`get:${f.accession}`);
      this.stats.requests += 1;
      if (refuseOn?.(f.accession)) throw new SourceAccessError('13f.info refused the request (HTTP 403).', { status: 403, source: '13f.info' });
      const positions = holdings[f.accession];
      if (!positions) return null;
      const value = positions.reduce((t, p) => t + p.value, 0);
      return { cover: { isAmendment: false, amendmentType: null }, acceptedAt: null, filedDate: f.filedDate, positions, totals: { value, positions: positions.length, lines: positions.length }, warnings: [] };
    },
  };
}

const MANAGERS = [{ cik: '9999991', label: 'Example Capital' }, { cik: '9999992', label: 'Example Advisers' }, { cik: '9999999', label: 'Typo' }];
const run13 = (stores, source, opts = {}, env = {}) => runJob({ name: '13f', stores, budgetMs: 60_000, runner: 'test', env, settings, quiet: true }, (ctx) => run13F(ctx, { source, managers: MANAGERS, ...opts }));

test('job: check, download, map and publish through a stand-in for 13f.info', async () => {
  const asked = [];
  const figi = async (_url, opts) => {
    const jobs = JSON.parse(opts.body);
    assert.equal(opts.headers['X-OPENFIGI-APIKEY'], 'k');
    asked.push(...jobs.map((j) => j.idValue));
    return Response.json(jobs.map((j) => (j.idValue === '55555B5A5' ? { warning: 'No identifier found.' } : { data: [{ ticker: `T${j.idValue.slice(0, 3)}`, name: 'N', marketSector: 'Equity', securityType2: 'Common Stock' }] })));
  };
  const stores = await openStores('memory');
  const source = fakeThirteenFInfo();
  const env = { OPENFIGI_API_KEY: 'k' };

  const first = await run13(stores, source, { fetchImpl: figi }, env);
  assert.equal(first.ok, true, first.error);
  assert.equal(first.done, true);
  assert.equal(first.summary.thisRun.checked, 3);
  assert.equal(first.summary.thisRun.fetched, 2);
  assert.equal(first.summary.filed, 1);
  assert.equal(first.summary.periodLabel, 'Q3 2026');
  assert.ok(first.notes.some((n) => /Example Advisers.*EXAMPLE PARENT INC/.test(n)), 'a manager that only files notices is called out');
  assert.ok(first.notes.some((n) => /Typo.*no manager with this CIK/.test(n)), 'a wrong CIK is called out');

  const inv = await stores.pub.getJSON('13f/investor/9999991.json');
  assert.equal(inv.cur.value, 1_295_000_000);
  assert.equal(inv.rows.find((r) => r.cusip === '222222202').t, 'T222');
  assert.equal(inv.rows.find((r) => r.cusip === '55555B5A5').t, null);
  assert.equal(inv.rows.find((r) => r.cusip === '44444A404').split.ratio, 10);
  assert.equal(inv.rows.find((r) => r.cusip === '111111101' && !r.putCall).t, 'EXSM', 'a ticker the source lists is used as it is');
  assert.ok(!asked.includes('111111101'), 'and OpenFIGI is not asked about it');
  const status = await stores.pub.getJSON('status/13f.json');
  assert.equal(status.ok, true);
  assert.equal(status.lastRunner, 'test');
  assert.deepEqual((await stores.pub.getJSON('ref/universe.json')).tickers.includes('EXSM'), true);
  assert.equal(await stores.pub.getJSON('13f/state.json'), null, 'job state is never written to the public store');

  // A second run inside the check interval makes no requests at all.
  const before = source.calls.length;
  const second = await run13(stores, source, { fetchImpl: figi }, env);
  assert.equal(second.ok, true);
  assert.equal(source.calls.length, before);
  assert.equal(second.summary.thisRun.fetched, 0);
});

test('job: a refusal from the source stops the run, keeps what was saved, and the next run carries on', async () => {
  const stores = await openStores('memory');
  let refuse = true;
  const source = fakeThirteenFInfo({ refuseOn: (accession) => refuse && accession.endsWith('000003') });
  const first = await run13(stores, source, { fetchImpl: async () => Response.json([]) });
  assert.equal(first.ok, false);
  assert.equal(first.errorType, 'SourceAccessError');
  assert.match(first.error, /refused the request/);
  const getsBefore = source.calls.filter((c) => c.startsWith('get:')).length;
  assert.equal(getsBefore, 2, 'the newest quarter was read, then the refused one stopped the run');

  refuse = false;
  source.calls.length = 0;
  const second = await run13(stores, source, { fetchImpl: async () => Response.json([]) });
  assert.equal(second.ok, true, second.error);
  assert.deepEqual(source.calls, ['get:0009999991-26-000003'], 'only the missing filing is requested; nothing is read twice');
  assert.equal(second.summary.thisRun.fetched, 1);
});

test('job: a filing the source has no data for is retried a few times and then left alone', async () => {
  const stores = await openStores('memory');
  const source = fakeThirteenFInfo();
  const original = source.getFiling.bind(source);
  source.getFiling = async (f) => (f.accession.endsWith('000003') ? (source.calls.push(`get:${f.accession}`), null) : original(f));
  for (let i = 0; i < 4; i += 1) await run13(stores, source, { force: true, fetchImpl: async () => Response.json([]) });
  assert.equal(source.calls.filter((c) => c === 'get:0009999991-26-000003').length, 3, 'three attempts, no more');
});

test('job: a run with almost no time left saves its place and reports that it is not finished', async () => {
  const stores = await openStores('memory');
  const source = { name: '13f.info', stats: { requests: 0 }, async listFilings() { throw new Error('should not be called'); }, async getFiling() { throw new Error('should not be called'); } };
  const res = await runJob({ name: '13f', stores, budgetMs: 1000, runner: 'test', env: {}, settings, quiet: true }, (ctx) => run13F(ctx, { source, managers: [{ cik: '1', label: 'A' }] }));
  assert.equal(res.ok, true);
  assert.equal(res.done, false);
});

test('job: a second runner is locked out while one is working', async () => {
  const stores = await openStores('memory');
  let release;
  const gate = new Promise((r) => { release = r; });
  const slow = runJob({ name: 'x', stores, budgetMs: 5000, quiet: true }, async () => { await gate; return { done: true }; });
  await new Promise((r) => setTimeout(r, 20));
  const blocked = await runJob({ name: 'x', stores, budgetMs: 5000, quiet: true }, async () => ({ done: true }));
  assert.equal(blocked.skipped, 'locked');
  release();
  assert.equal((await slow).ok, true);
  const failing = await runJob({ name: 'x', stores, budgetMs: 5000, quiet: true }, async () => { throw new Error('boom https://a.test/?apikey=SECRET'); });
  assert.equal(failing.ok, false);
  const status = await stores.pub.getJSON('status/x.json');
  assert.equal(status.consecutiveFailures, 1);
  assert.ok(!status.error.includes('SECRET'));
  assert.ok(status.lastSuccessAt, 'the last success is kept when a later run fails');
});
