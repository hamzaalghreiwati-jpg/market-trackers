import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { parse13FSubmission, parse13FInfoTable, aggregatePositions } from '../src/thirteenf/parse.mjs';
import { classify, diffPositions, splitSuspect, priceFits, mergeCusipChanges, STATUS } from '../src/thirteenf/diff.mjs';
import { combineFilings, buildThirteenF, chooseDashboardPeriod, confirmSplits, outstandingRatio } from '../src/thirteenf/aggregate.mjs';
import { select13FFilings, run13F } from '../src/thirteenf/job.mjs';
import { settings } from '../src/lib/config.mjs';
import { openStores } from '../src/lib/store.mjs';
import { createSecClient } from '../src/lib/sec.mjs';
import { runJob } from '../src/lib/runner.mjs';

const fx = (name) => readFileSync(new URL(`./fixtures/${name}`, import.meta.url), 'utf8');
const q3 = parse13FSubmission(fx('13f-q3.txt'));
const q2 = parse13FSubmission(fx('13f-q2.txt'));

test('13F: cover page fields', () => {
  assert.equal(q3.cover.submissionType, '13F-HR');
  assert.equal(q3.cover.period, '2026-09-30');
  assert.equal(q3.cover.isAmendment, false);
  assert.equal(q3.cover.reportType, '13F HOLDINGS REPORT');
  assert.equal(q3.cover.managerName, 'EXAMPLE CAPITAL MANAGEMENT LP');
  assert.equal(q3.cover.tableEntryTotal, 7);
  assert.equal(q3.cover.tableValueTotal, 1_295_000_000);
  assert.equal(q3.cover.otherIncludedManagers, 1);
  assert.equal(q3.cover.confidentialOmitted, false);
  assert.equal(q2.cover.confidentialOmitted, true);
  assert.equal(q3.acceptedAt, '2026-11-16T21:00:04.000Z');
  assert.equal(q3.filedDate, '2026-11-16');
});

test('13F: lines for the same security are combined; options and notes stay separate', () => {
  assert.equal(q3.totals.lines, 7);
  assert.equal(q3.totals.positions, 6);
  assert.equal(q3.totals.value, 1_295_000_000);
  assert.deepEqual(q3.warnings, []);
  const semi = q3.positions.find((p) => p.k === '111111101||SH');
  assert.equal(semi.shares, 3_000_000);
  assert.equal(semi.value, 450_000_000);
  assert.equal(semi.lines, 2);
  const put = q3.positions.find((p) => p.putCall === 'Put');
  assert.equal(put.k, '111111101|Put|SH');
  assert.equal(put.shares, 500_000);
  const note = q3.positions.find((p) => p.type === 'PRN');
  assert.equal(note.cusip, '55555B5A5');
});

test('13F: namespace-prefixed tables, thousands separators and short CUSIPs parse', () => {
  assert.equal(q2.totals.positions, 4);
  assert.equal(q2.positions.find((p) => p.cusip === '111111101').value, 240_000_000);
  assert.ok(q2.positions.some((p) => p.cusip === '066666606'), 'eight-character CUSIP is padded to nine');
});

test('13F: values filed before 3 Jan 2023 were in thousands of dollars', () => {
  const old = parse13FSubmission(fx('13f-q3.txt'), { filedDate: '2022-11-14' });
  assert.equal(old.totals.value, 1_295_000_000_000);
  assert.deepEqual(old.warnings, []);
});

test('13F: a table that disagrees with its cover page is flagged, not hidden', () => {
  const txt = fx('13f-q3.txt').replace('<tableValueTotal>1295000000</tableValueTotal>', '<tableValueTotal>999</tableValueTotal>');
  const parsed = parse13FSubmission(txt);
  assert.equal(parsed.warnings.length, 1);
  assert.match(parsed.warnings[0], /differs from the cover page total/);
});

test('13F: notices name the manager that reports the holdings', () => {
  const nt = parse13FSubmission(fx('13f-nt.txt'));
  assert.equal(nt.cover.reportType, '13F NOTICE');
  assert.equal(nt.positions.length, 0);
  assert.deepEqual(nt.cover.otherManagers, [{ name: 'EXAMPLE PARENT INC.', cik: '9999993', fileNumber: '028-66666' }]);
  assert.deepEqual(nt.warnings, []);
});

test('13F: rows missing a CUSIP, share count or value are skipped', () => {
  const rows = parse13FInfoTable('<informationTable><infoTable><nameOfIssuer>X</nameOfIssuer><cusip></cusip><value>5</value><shrsOrPrnAmt><sshPrnamt>1</sshPrnamt></shrsOrPrnAmt></infoTable><infoTable><nameOfIssuer>Y</nameOfIssuer><cusip>123456789</cusip><value>5</value><shrsOrPrnAmt><sshPrnamt>2</sshPrnamt><sshPrnamtType>SH</sshPrnamtType></shrsOrPrnAmt></infoTable></informationTable>');
  assert.equal(rows.length, 1);
  assert.equal(aggregatePositions(rows)[0].k, '123456789||SH');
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

test('submissions: only the two latest holdings quarters and a newer notice are kept', () => {
  const recent = {
    accessionNumber: ['N-9', 'A-4', 'A-3x', 'X-1', 'A-3', 'A-2', 'A-1'],
    form: ['13F-NT', '13F-HR', '13F-HR/A', '4', '13F-HR', '13F-HR', '13F-HR'],
    filingDate: ['2027-02-12', '2026-11-16', '2026-11-16', '2026-11-05', '2026-08-14', '2026-05-15', '2026-02-17'],
    reportDate: ['2026-12-31', '2026-09-30', '2026-06-30', '2026-11-03', '2026-06-30', '2026-03-31', '2025-12-31'],
    acceptanceDateTime: ['2027-02-12T21:00:00.000Z', '2026-11-16T21:00:04.000Z', '2026-11-16T21:00:00.000Z', '', '2026-08-14T20:05:04.000Z', '', ''],
  };
  const kept = select13FFilings(recent);
  assert.deepEqual(kept.map((f) => f.accession), ['A-4', 'A-3x', 'A-3', 'N-9']);
  assert.deepEqual(select13FFilings({ accessionNumber: ['N-1'], form: ['13F-NT'], filingDate: ['2026-11-16'], reportDate: ['2026-09-30'] }).map((f) => f.accession), ['N-1']);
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
  assert.ok(inv.cur.filingUrl.endsWith('/a1-index.html'));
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

test('job: check, download, map and publish through a fake EDGAR', async () => {
  const submissions = {
    name: 'EXAMPLE CAPITAL MANAGEMENT LP',
    filings: { recent: {
      accessionNumber: ['0009999991-26-000004', '0009999991-26-000003'],
      form: ['13F-HR', '13F-HR'],
      filingDate: ['2026-11-16', '2026-08-14'],
      reportDate: ['2026-09-30', '2026-06-30'],
      acceptanceDateTime: ['2026-11-16T21:00:04.000Z', '2026-08-14T21:05:12.000Z'],
    } },
  };
  const noticeSubs = { name: 'EXAMPLE ADVISERS LP', filings: { recent: { accessionNumber: ['0009999992-26-000009'], form: ['13F-NT'], filingDate: ['2026-11-16'], reportDate: ['2026-09-30'], acceptanceDateTime: [''] } } };
  const urls = [];
  const edgar = async (url, opts) => {
    urls.push(url);
    assert.match(opts.headers['User-Agent'], /desk@realfirm\.io/);
    if (url.endsWith('CIK0009999991.json')) return Response.json(submissions);
    if (url.endsWith('CIK0009999992.json')) return Response.json(noticeSubs);
    if (url.endsWith('CIK0009999999.json')) return new Response('', { status: 404 });
    if (url.endsWith('0009999991-26-000004.txt')) return new Response(fx('13f-q3.txt'));
    if (url.endsWith('0009999991-26-000003.txt')) return new Response(fx('13f-q2.txt'));
    if (url.endsWith('0009999992-26-000009.txt')) return new Response(fx('13f-nt.txt'));
    return new Response('unexpected', { status: 500 });
  };
  const figi = async (_url, opts) => {
    const jobs = JSON.parse(opts.body);
    assert.equal(opts.headers['X-OPENFIGI-APIKEY'], 'k');
    return Response.json(jobs.map((j) => (j.idValue === '55555B5A5' ? { warning: 'No identifier found.' } : { data: [{ ticker: `T${j.idValue.slice(0, 3)}`, name: 'N', marketSector: 'Equity', securityType2: 'Common Stock' }] })));
  };
  const stores = await openStores('memory');
  const managers = [{ cik: '9999991', label: 'Example Capital' }, { cik: '9999992', label: 'Example Advisers' }, { cik: '9999999', label: 'Typo' }];
  const sec = createSecClient({ userAgent: 'Desk desk@realfirm.io', perSecond: 9, fetchImpl: edgar });
  const env = { OPENFIGI_API_KEY: 'k' };

  const first = await runJob({ name: '13f', stores, budgetMs: 60_000, runner: 'test', env, settings, quiet: true }, (ctx) => run13F(ctx, { sec, managers, fetchImpl: figi }));
  assert.equal(first.ok, true, first.error);
  assert.equal(first.done, true);
  assert.equal(first.summary.thisRun.checked, 3);
  assert.equal(first.summary.thisRun.fetched, 2);
  assert.equal(first.summary.filed, 1);
  assert.equal(first.summary.periodLabel, 'Q3 2026');
  assert.ok(first.notes.some((n) => /Example Advisers.*EXAMPLE PARENT INC/.test(n)), 'a manager that only files notices is called out');
  assert.ok(first.notes.some((n) => /Typo.*not found on EDGAR/.test(n)), 'a wrong CIK is called out');

  const inv = await stores.pub.getJSON('13f/investor/9999991.json');
  assert.equal(inv.name, 'EXAMPLE CAPITAL MANAGEMENT LP');
  assert.equal(inv.cur.value, 1_295_000_000);
  assert.equal(inv.rows.find((r) => r.cusip === '222222202').t, 'T222');
  assert.equal(inv.rows.find((r) => r.cusip === '55555B5A5').t, null);
  assert.equal(inv.rows.find((r) => r.cusip === '44444A404').split.ratio, 10);
  const status = await stores.pub.getJSON('status/13f.json');
  assert.equal(status.ok, true);
  assert.equal(status.lastRunner, 'test');
  assert.deepEqual((await stores.pub.getJSON('ref/universe.json')).tickers.includes('T111'), true);
  assert.equal(await stores.pub.getJSON('13f/state.json'), null, 'job state is never written to the public store');

  // A second run inside the check interval makes no SEC requests at all.
  const before = urls.length;
  const second = await runJob({ name: '13f', stores, budgetMs: 60_000, runner: 'test', env, settings, quiet: true }, (ctx) => run13F(ctx, { sec, managers, fetchImpl: figi }));
  assert.equal(second.ok, true);
  assert.equal(urls.length, before);
  assert.equal(second.summary.thisRun.fetched, 0);
});

test('job: a run with almost no time left saves its place and reports that it is not finished', async () => {
  const stores = await openStores('memory');
  const sec = createSecClient({ userAgent: 'Desk desk@realfirm.io', perSecond: 9, fetchImpl: async () => { throw new Error('should not be called'); } });
  const res = await runJob({ name: '13f', stores, budgetMs: 1000, runner: 'test', env: {}, settings, quiet: true }, (ctx) => run13F(ctx, { sec, managers: [{ cik: '1', label: 'A' }] }));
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
