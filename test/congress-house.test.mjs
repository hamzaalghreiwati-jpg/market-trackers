import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { zipSync, strToU8 } from 'fflate';
import { parsePtrPages, extractPdfPages, ptrRows, isElectronicDocId, PTR_PARSER_VERSION } from '../src/congress/providers/house-ptr.mjs';
import { normalizeTrade } from '../src/congress/normalize.mjs';
import { runCongress, houseCoverage, coverageNotes } from '../src/congress/job.mjs';
import { SourceAccessError } from '../src/lib/source-client.mjs';
import { settings } from '../src/lib/config.mjs';
import { openStores } from '../src/lib/store.mjs';
import { runJob } from '../src/lib/runner.mjs';
import { isoDate, addDays } from '../src/lib/dates.mjs';

const fixture = (id) => JSON.parse(readFileSync(new URL(`./fixtures/house-ptr-${id}.json`, import.meta.url), 'utf8')).pages;
const today = isoDate(new Date());
const NUL = '\u0000';
const nuls = (n) => NUL.repeat(n);

// ---- a page in the shape the Clerk's PDFs have: small-capital labels come out as NULs ----
const LABELS = {
  status: `F${nuls(5)} S${nuls(5)}: New`,
  sub: (t) => `S${nuls(9)} O${nuls(1)}: ${t}`,
  desc: (t) => `D${nuls(10)}: ${t}`,
};
const HEADER = ['ID Owner Asset Transaction', 'Type', 'Date Notification', 'Date', 'Amount Cap.', 'Gains >', '$200?'];
const END = '* For the complete list of asset type abbreviations, please visit https://fd.house.gov/reference/asset-type-codes.aspx.';
const page = (rows, { header = true, end = false, vehicles = [], signed = 'Digitally Signed: Hon. Test Person , 12/01/2027' } = {}) => [
  ...(header ? HEADER : []),
  ...rows,
  ...(end ? [END, `I${nuls(9)} V${nuls(6)} D${nuls(6)}`, ...vehicles, signed] : []),
  'Filing ID #20099999',
].join('\n');

test('house PTR: the four sample reports are read completely', () => {
  const counts = {};
  for (const id of ['20035601', '20037919', '20035340', '20035622']) {
    const r = parsePtrPages(fixture(id));
    assert.equal(r.status, 'ok', `${id}: ${r.warnings.join(' ')}`);
    assert.equal(r.transactions.length, r.expected);
    assert.equal(r.filingId, id);
    counts[id] = r.transactions.length;
  }
  assert.deepEqual(counts, { 20035601: 1, 20037919: 3, 20035340: 67, 20035622: 57 });
});

test('house PTR: one transaction, field by field', () => {
  const r = parsePtrPages(fixture('20035601'));
  assert.deepEqual(r.transactions[0], {
    seq: 0, asset: 'Coca-Cola Company', ticker: 'KO', assetCode: 'ST', assetType: 'Stock', owner: null, typeText: 'Sale',
    txDate: '11/23/2026', notifiedDate: '11/30/2026', amount: '$15,001 - $50,000',
    subholding: 'Morgan Stanley Smith Barney LLC Brokerage Account - Spouse Irrevocable Trust', comment: null, filingStatus: 'New',
  });
  assert.equal(r.signedDate, '12/02/2026');
});

test('house PTR: names and amounts that wrap over lines, tickers, partial sales, and bonds without a ticker', () => {
  const wrapped = parsePtrPages(fixture('20037919')).transactions;
  assert.deepEqual(wrapped.map((t) => [t.ticker, t.asset, t.typeText]), [
    ['HD', 'Home Depot, Inc.', 'Sale'],
    ['LRCX', 'Lam Research Corporation - Common Stock', 'Purchase'],
    ['PG', 'Procter & Gamble Company', 'Sale'],
  ]);
  const big = parsePtrPages(fixture('20035622')).transactions;
  assert.equal(big.filter((t) => t.typeText === 'Sale (Partial)').length, 17);
  assert.ok(big.some((t) => t.assetCode === 'GS' && t.ticker === null && t.amount === '$250,001 - $500,000'));
  const bonds = parsePtrPages(fixture('20035340')).transactions;
  const bond = bonds[0];
  assert.deepEqual([bond.asset, bond.ticker, bond.assetType, bond.comment], ['Abbvie Inc Note MAT 3/15/34', null, 'Corporate bond or note', 'Fixed Coupon']);
  const fund = bonds.find((t) => t.ticker === 'APHKX');
  assert.deepEqual([fund.typeText, fund.amount, fund.comment], ['Purchase', '$50,001 - $100,000', 'Soft-closed ended fund']);
});

test('house PTR: the owner comes from the investment vehicle list', () => {
  const spouse = parsePtrPages(fixture('20035340')).transactions;
  assert.ok(spouse.every((t) => t.subholding === 'Focus Partners IRA' && t.owner === 'SP'));
  const trust = parsePtrPages(fixture('20037919')).transactions;
  assert.ok(trust.every((t) => t.owner === null && t.subholding === 'Sample Family Trust > Sample Mix 401(k) - Pat'));
});

test('house PTR: owner codes in the first column, a dash that wraps, "Over" amounts, exchanges', () => {
  const rows = [
    'SP Apple Inc. - Common Stock (AAPL) [ST] P 01/03/2027 01/05/2027 $15,001', '- $50,000', LABELS.status,
    'JT Example Fund (EXFND) [MF] E 01/04/2027 01/05/2027 Over $1,000,000', LABELS.status, LABELS.sub('Joint Brokerage'),
    'DC Plus Sample Corp', '(SMPL) [ST] S (partial) 01/04/2027 01/05/2027 $1,001 -', '$15,000', LABELS.status, LABELS.desc('Sold part of the position'),
    'Tesla, Inc. - Common Stock (TSLA) [ST] S 01/04/2027 01/05/2027 $100,001 - $250,000', LABELS.status,
  ];
  const r = parsePtrPages([page(rows, { end: true, vehicles: ['Joint Brokerage (Owner: JT)'] })]);
  assert.equal(r.status, 'ok', r.warnings.join(' '));
  assert.deepEqual(r.transactions.map((t) => [t.owner, t.ticker, t.asset, t.typeText, t.amount]), [
    ['SP', 'AAPL', 'Apple Inc. - Common Stock', 'Purchase', '$15,001 - $50,000'],
    ['JT', 'EXFND', 'Example Fund', 'Exchange', 'Over $1,000,000'],
    ['DC', 'SMPL', 'Plus Sample Corp', 'Sale (Partial)', '$1,001 - $15,000'],
    [null, 'TSLA', 'Tesla, Inc. - Common Stock', 'Sale', '$100,001 - $250,000'],
  ]);
  assert.equal(r.transactions[2].comment, 'Sold part of the position');
  assert.equal(r.signedDate, '12/01/2027');
});

test('house PTR: a transaction that is split across a page break is still one transaction', () => {
  const p1 = page(['Lam Research Corporation - Common'], {});
  const p2 = page(['Stock (LRCX) [ST]', 'P 11/24/2026 11/25/2026 $1,001 - $15,000', LABELS.status, LABELS.sub('Sample Mix 401(k)')], { end: true });
  const r = parsePtrPages([p1, p2]);
  assert.equal(r.status, 'ok', r.warnings.join(' '));
  assert.deepEqual(r.transactions.map((t) => [t.asset, t.ticker, t.typeText]), [['Lam Research Corporation - Common Stock', 'LRCX', 'Purchase']]);
});

test('house PTR: a row that cannot be read is reported, not hidden, and the rest is kept', () => {
  const rows = [
    'First Corp (FRST) [ST] P 01/03/2027 01/05/2027 $1,001 - $15,000', LABELS.status,
    'Odd Corp (ODDC) [ST] X 01/03/2027 01/05/2027 $1,001 - $15,000', LABELS.status,
    'Third Corp (THRD) [ST] S 01/03/2027 01/05/2027 $1,001 - $15,000', LABELS.status,
  ];
  const r = parsePtrPages([page(rows, { end: true })]);
  assert.equal(r.status, 'partial');
  assert.deepEqual(r.transactions.map((t) => t.ticker), ['FRST', 'THRD']);
  assert.equal(r.transactions[1].asset, 'Third Corp', 'text of the unreadable row does not leak into its neighbour');
  assert.ok(r.warnings.some((w) => /2 transactions but 3 asset type markers/.test(w)), r.warnings.join(' | '));
  assert.ok(r.warnings.some((w) => /3 filing status labels/.test(w)));
});

test('house PTR: pages with no transactions are "empty", and only 8-digit ids starting with 2 are electronic', () => {
  assert.equal(parsePtrPages(['', '  ']).status, 'empty');
  assert.equal(parsePtrPages([page([], { end: true })]).status, 'empty');
  assert.deepEqual(['20035340', '10091234', '8221234', '2003534', '200353400', null].map(isElectronicDocId), [true, false, false, false, false, false]);
});

test('house PTR: rows become normalised trades with ISO dates, an owner label and the filing date as the disclosure date', () => {
  const filing = { chamber: 'House', member: 'Hon. Jordan A. Sample', state: 'MA', district: '09', filedDate: '2026-12-01', docId: '20035340', url: 'https://disclosures-clerk.house.gov/public_disc/ptr-pdfs/2026/20035340.pdf' };
  const rows = ptrRows(filing, parsePtrPages(fixture('20035340')));
  assert.equal(rows.length, 67);
  const t = normalizeTrade(rows[1], 'house-ptr');
  assert.deepEqual(
    { ...t, id: undefined },
    {
      chamber: 'House', member: 'Hon. Jordan A. Sample', state: 'MA', district: '09', ticker: 'ACN', asset: 'Accenture plc Class A Ordinary Shares', assetType: 'Stock',
      side: 'sell', sideDetail: null, typeText: 'Sale', txDate: '2026-11-06', disclosedDate: '2026-12-01', lagDays: 25, amountMin: 1001, amountMax: 15_000,
      amountLabel: '$1,001 - $15,000', owner: 'Spouse', link: filing.url, comment: null, source: 'house-ptr', id: undefined,
    },
  );
  const ids = new Set(rows.map((r) => normalizeTrade(r, 'house-ptr').id));
  assert.equal(ids.size, 67, 'every line of the report has its own id, even identical-looking ones');
  const twin = { ...rows[0] };
  assert.notEqual(normalizeTrade({ ...twin, seq: 1 }, 'x').id, normalizeTrade({ ...twin, seq: 2 }, 'x').id);
});

// ---- a real PDF, made on the spot, through the PDF library ----
function pdfOf(pages) {
  const esc = (s) => s.replace(/\\/g, '\\\\').replace(/\(/g, '\\(').replace(/\)/g, '\\)');
  const offsets = [];
  let out = '%PDF-1.4\n';
  const obj = (n, body) => { offsets[n] = out.length; out += `${n} 0 obj\n${body}\nendobj\n`; };
  obj(1, '<< /Type /Catalog /Pages 2 0 R >>');
  obj(2, `<< /Type /Pages /Kids [${pages.map((_, i) => `${4 + i * 2} 0 R`).join(' ')}] /Count ${pages.length} >>`);
  obj(3, '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>');
  pages.forEach((lines, i) => {
    const content = `BT /F1 9 Tf 12 TL 30 760 Td\n${lines.map((l) => `(${esc(l)}) '`).join('\n')}\nET`;
    obj(5 + i * 2, `<< /Length ${content.length} >>\nstream\n${content}\nendstream`);
    obj(4 + i * 2, `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents ${5 + i * 2} 0 R /Resources << /Font << /F1 3 0 R >> >> >>`);
  });
  const size = 4 + pages.length * 2;
  const xref = out.length;
  out += `xref\n0 ${size}\n0000000000 65535 f \n${Array.from({ length: size - 1 }, (_, k) => `${String(offsets[k + 1]).padStart(10, '0')} 00000 n \n`).join('')}`;
  out += `trailer\n<< /Size ${size} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return new TextEncoder().encode(out);
}

test('house PTR: text is pulled out of a PDF file and read', async () => {
  const bytes = pdfOf([
    [...HEADER, 'Apple Inc. - Common Stock (AAPL) [ST] P 01/03/2027 01/05/2027 $15,001 -', '$50,000', 'Filing ID #20099999'],
    [...HEADER, 'Example Fund (EXFND) [MF] S 01/04/2027 01/05/2027 $1,001 - $15,000', END, 'Filing ID #20099999'],
  ]);
  const before = bytes.slice();
  const pages = await extractPdfPages(bytes);
  assert.equal(pages.length, 2);
  assert.deepEqual(bytes, before, 'the caller\'s bytes are left as they were');
  const r = parsePtrPages(pages);
  assert.equal(r.status, 'ok', r.warnings.join(' '));
  assert.deepEqual(r.transactions.map((t) => [t.ticker, t.typeText, t.amount]), [['AAPL', 'Purchase', '$15,001 - $50,000'], ['EXFND', 'Sale', '$1,001 - $15,000']]);
  await assert.rejects(() => extractPdfPages(new TextEncoder().encode('not a pdf at all')));
});

// ---- the job ----
const mdy = (iso) => `${Number(iso.slice(5, 7))}/${Number(iso.slice(8, 10))}/${iso.slice(0, 4)}`;
const member = ({ id, last, filed, type = 'P', state = 'CA12' }) => `<Member><Prefix>Hon.</Prefix><Last>${last}</Last><First>Test</First><Suffix /><FilingType>${type}</FilingType><StateDst>${state}</StateDst><Year>${filed.slice(0, 4)}</Year><FilingDate>${mdy(filed)}</FilingDate><DocID>${id}</DocID></Member>`;

// Four electronic reports (newest first: 20050001..20050004), one scanned paper filing, and one that is outside the window.
function houseSetup({ failOn = null, empty = false } = {}) {
  const filings = [
    member({ id: '20050001', last: 'Alpha', filed: addDays(today, -1) }),
    member({ id: '20050002', last: 'Bravo', filed: addDays(today, -2) }),
    member({ id: '20050003', last: 'Charlie', filed: addDays(today, -3) }),
    member({ id: '20050004', last: 'Delta', filed: addDays(today, -4) }),
    member({ id: '10099999', last: 'Echo', filed: addDays(today, -5) }),
    member({ id: '20040001', last: 'Foxtrot', filed: addDays(today, -400) }),
  ];
  const zip = zipSync({ [`${today.slice(0, 4)}FD.xml`]: strToU8(`<FinancialDisclosure>${filings.join('')}</FinancialDisclosure>`) });
  const sample = { 20050001: '20037919', 20050002: '20035601', 20050003: '20037919', 20050004: '20035601' };
  const client = {
    name: 'House Clerk',
    calls: [],
    async getBytes(url) {
      this.calls.push(url);
      if (url.endsWith(`${today.slice(0, 4)}FD.zip`)) return zip;
      if (url.endsWith('FD.zip')) return null;
      const docId = url.match(/(\d+)\.pdf$/)?.[1];
      if (failOn && failOn(docId, this.calls)) throw new SourceAccessError('House Clerk refused the request (HTTP 403).', { status: 403 });
      return new TextEncoder().encode(`%PDF-1.4 ${docId}`);
    },
  };
  const readPdf = async (bytes) => {
    const docId = new TextDecoder().decode(bytes).split(' ')[1];
    if (empty) return { status: 'empty', transactions: [], expected: 0, warnings: ['No transactions were found in this report.'] };
    return parsePtrPages(fixture(sample[docId]));
  };
  return { client, readPdf, pdfCalls: () => client.calls.filter((u) => u.endsWith('.pdf')).map((u) => u.match(/(\d+)\.pdf$/)[1]) };
}

const run = (stores, opts, env = {}, cfg = settings) =>
  runJob({ name: 'congress', stores, budgetMs: 40_000, runner: 'test', env, settings: cfg, quiet: true }, (ctx) => runCongress(ctx, opts));
const perRun = (n) => ({ ...settings, congress: { ...settings.congress, reportsPerRun: n } });

test('congress job: reads House reports newest first, a few per run, and says how far it has got', async () => {
  const stores = await openStores('memory');
  const h = houseSetup();
  const first = await run(stores, h, {}, perRun(2));
  assert.equal(first.ok, true, first.error);
  assert.equal(first.done, false);
  assert.deepEqual(h.pdfCalls(), ['20050001', '20050002']);
  let feed = await stores.pub.getJSON('congress/feed.json');
  assert.equal(feed.rows.length, 3 + 1);
  assert.deepEqual(feed.coverage, { filings: 5, electronic: 4, scanned: 1, read: 2, partial: 0, unreadable: 0, pending: 2, completeFrom: addDays(today, -3) });
  assert.ok(feed.notes.some((n) => /2 of 4 electronic reports read/.test(n)), feed.notes.join(' | '));
  assert.ok(feed.notes.some((n) => /1 House filing is a scanned paper copy/.test(n)));
  assert.equal(feed.sources.trades.id, 'house-ptr');
  assert.match(feed.sources.senate, /Not included/);
  const byId = Object.fromEntries(feed.filings.map((f) => [f.docId, f.read]));
  assert.deepEqual(byId, {
    20050001: { status: 'read', count: 3 }, 20050002: { status: 'read', count: 1 },
    20050003: { status: 'pending', count: null }, 20050004: { status: 'pending', count: null }, 10099999: { status: 'scanned', count: null },
  });

  const second = await run(stores, h, {}, perRun(2));
  assert.equal(second.done, true);
  assert.deepEqual(h.pdfCalls(), ['20050001', '20050002', '20050003', '20050004'], 'each report is fetched once');
  feed = await stores.pub.getJSON('congress/feed.json');
  assert.equal(feed.rows.length, 3 + 1 + 3 + 1);
  assert.equal(feed.coverage.pending, 0);
  assert.equal(feed.coverage.completeFrom, addDays(today, -120));
  assert.ok(!feed.notes.some((n) => /electronic reports read so far/.test(n)));

  const calls = h.client.calls.length;
  const third = await run(stores, h, {}, perRun(2));
  assert.equal(third.done, true);
  assert.equal(third.changed, false);
  assert.equal(h.client.calls.length, calls, 'nothing left to read and the index is fresh, so no requests are made');
});

test('congress job: reading the same report again replaces its trades instead of adding to them', async () => {
  const stores = await openStores('memory');
  const h = houseSetup();
  await run(stores, h, {});
  const before = (await stores.pub.getJSON('congress/feed.json')).rows.length;
  const state = await stores.internal.getJSON('congress/state.json');
  state.house.ptr['20050001'].parser = PTR_PARSER_VERSION - 1; // as if the reader had been improved since
  await stores.internal.setJSON('congress/state.json', state);
  await run(stores, h, {});
  assert.equal(h.pdfCalls().filter((id) => id === '20050001').length, 2);
  assert.equal((await stores.pub.getJSON('congress/feed.json')).rows.length, before);
});

test('congress job: a refusal stops the House part, starts a cooldown, and nothing is retried harder', async () => {
  const stores = await openStores('memory');
  const h = houseSetup({ failOn: (docId) => docId === '20050002' });
  const first = await run(stores, h, {});
  assert.equal(first.ok, true, first.error);
  assert.deepEqual(h.pdfCalls(), ['20050001', '20050002']);
  assert.ok(first.notes.some((n) => /refused the request \(HTTP 403\).*paused for 45 minutes/.test(n)), first.notes.join(' | '));
  const calls = h.client.calls.length;
  const again = await run(stores, h, {});
  assert.equal(again.ok, true);
  assert.equal(h.client.calls.length, calls, 'during the cooldown there are no requests at all');
  assert.ok(again.notes.some((n) => /House reading is paused until/.test(n)));
  const feed = await stores.pub.getJSON('congress/feed.json');
  assert.equal(feed.rows.length, 3, 'what was read before the refusal is kept and shown');
});

test('congress job: if none of the latest reports can be read, it stops and says the layout may have changed', async () => {
  const stores = await openStores('memory');
  const h = houseSetup({ empty: true });
  const res = await run(stores, h, {});
  assert.equal(res.ok, true, res.error);
  assert.ok(res.notes.some((n) => /layout may have changed/.test(n)), res.notes.join(' | '));
  const state = await stores.internal.getJSON('congress/state.json');
  assert.deepEqual(Object.values(state.house.ptr).map((p) => [p.status, p.tries]), [['empty', 1], ['empty', 1], ['empty', 1], ['empty', 1]]);
  assert.ok(Date.parse(state.house.blockedUntil) > Date.now() + 5 * 3_600_000, 'reading pauses for hours');
  const calls = h.client.calls.length;
  await run(stores, h, {});
  assert.equal(h.client.calls.length, calls, 'and no more requests are made while it is paused');
});

test('congress job: a report that cannot be read three times is listed with its link and left alone', async () => {
  const stores = await openStores('memory');
  const h = houseSetup();
  const bad = { client: h.client, readPdf: async (bytes) => { if (new TextDecoder().decode(bytes).includes('20050003')) throw new Error('broken PDF'); return h.readPdf(bytes); } };
  for (let i = 0; i < 3; i += 1) await run(stores, bad, {});
  const feed = await stores.pub.getJSON('congress/feed.json');
  assert.equal(feed.filings.find((f) => f.docId === '20050003').read.status, 'unreadable');
  assert.equal(feed.coverage.unreadable, 1);
  assert.ok(feed.notes.some((n) => /1 House report could not be read automatically/.test(n)));
  assert.equal(h.pdfCalls().filter((id) => id === '20050003').length, 3);
  await run(stores, bad, {});
  assert.equal(h.pdfCalls().filter((id) => id === '20050003').length, 3, 'no fourth attempt');
});

test('congress job: with House reading switched off nothing is requested', async () => {
  const stores = await openStores('memory');
  const h = houseSetup();
  const res = await run(stores, h, { CONGRESS_HOUSE_INDEX: 'off' });
  assert.equal(res.ok, true, res.error);
  assert.equal(h.client.calls.length, 0);
  const feed = await stores.pub.getJSON('congress/feed.json');
  assert.equal(feed.sources.trades, null);
  assert.equal(feed.coverage, null);
});

test('house coverage: everything filed after the newest unread report is complete', () => {
  const f = (docId, filedDate) => ({ docId, filedDate });
  const ptr = { 20000001: { status: 'ok', tries: 1, parser: PTR_PARSER_VERSION }, 20000002: { status: 'failed', tries: 3, parser: PTR_PARSER_VERSION } };
  const c = houseCoverage([f('20000001', '2026-12-03'), f('20000002', '2026-12-02'), f('20000003', '2026-12-01'), f('10000004', '2026-12-01'), f('20000005', '2026-01-01')], ptr, '2026-11-01');
  assert.deepEqual(c, { filings: 4, electronic: 3, scanned: 1, read: 1, partial: 0, unreadable: 1, pending: 1, completeFrom: '2026-12-01' });
});

test('coverage notes: say what is waiting, unreadable, partly readable and scanned, in the singular and the plural', () => {
  assert.deepEqual(coverageNotes(null), []);
  assert.deepEqual(coverageNotes({ filings: 4, electronic: 4, scanned: 0, read: 4, partial: 0, unreadable: 0, pending: 0, completeFrom: '2026-08-05' }), []);
  const one = coverageNotes({ filings: 8, electronic: 5, scanned: 1, read: 2, partial: 1, unreadable: 1, pending: 2, completeFrom: '2026-12-01' });
  assert.equal(one.length, 4);
  assert.match(one[0], /^House reports: 2 of 5 electronic reports read so far, newest first\..*filed after 2026-12-01 is included/);
  assert.equal(one[1], '1 House report could not be read automatically. It is listed below with a link to the original.');
  assert.equal(one[2], '1 House report was only partly readable, so some of its trades may be missing. Check the original.');
  assert.equal(one[3], '1 House filing is a scanned paper copy. It is listed with a link to the original but its trades are not read.');
  const many = coverageNotes({ filings: 9, electronic: 9, scanned: 0, read: 6, partial: 3, unreadable: 3, pending: 0, completeFrom: '2026-08-05' });
  assert.equal(many[0], '3 House reports could not be read automatically. They are listed below with a link to the original.');
  assert.equal(many[1], '3 House reports were only partly readable, so some of their trades may be missing. Check the original.');
});
