import { test } from 'node:test';
import assert from 'node:assert/strict';
import { expandFeed, form4Url, sideOf, clusterIndex, hasSectors, dropEmptySector } from '../public/assets/js/rows.js';

test('feed rows: expandFeed turns column arrays back into objects', () => {
  assert.deepEqual(expandFeed({ columns: ['a', 'b'], rows: [[1, 'x'], [2, null]] }), [{ a: 1, b: 'x' }, { a: 2, b: null }]);
  assert.deepEqual(expandFeed(null), []);
});

test('filing links: a hyperlink to the official filing page, from the company or the insider number', () => {
  const acc = '0001234567-26-000123';
  assert.equal(form4Url({ accession: acc, issuerCik: '320193', ownerCik: '1214128' }),
    'https://www.sec.gov/Archives/edgar/data/320193/000123456726000123/0001234567-26-000123-index.html');
  // The free source gives no company number, so the insider's number opens the same filing.
  assert.equal(form4Url({ accession: acc, issuerCik: null, ownerCik: '1214128' }),
    'https://www.sec.gov/Archives/edgar/data/1214128/000123456726000123/0001234567-26-000123-index.html');
  assert.equal(form4Url({ accession: 'SAMPLE-F4-00001', issuerCik: '9000021', ownerCik: '8000018' }), null, 'sample filings have nothing to link to');
  assert.equal(form4Url({ accession: acc, issuerCik: null, ownerCik: null }), null);
  assert.equal(form4Url({ accession: acc, issuerCik: 'abc', ownerCik: '1' }), null, 'a number that is not digits is never put in a link');
});

test('clusters: purchases are matched to a cluster on the feed\'s company key, so rows without a company number still match', () => {
  const inCluster = clusterIndex([{ issuerKey: 'sym:ABC', from: '2026-11-10', to: '2026-11-20' }]);
  const buy = { code: 'P', amend: 0, issuerKey: 'sym:ABC', issuerCik: null, txDate: '2026-11-12' };
  assert.equal(inCluster(buy), true);
  assert.equal(inCluster({ ...buy, txDate: '2026-11-21' }), false, 'outside the window');
  assert.equal(inCluster({ ...buy, code: 'S' }), false, 'sales are never part of a cluster');
  assert.equal(inCluster({ ...buy, amend: 1 }), false, 'amended filings are left out');
  assert.equal(inCluster({ ...buy, issuerKey: 'sym:XYZ' }), false);
  assert.equal(clusterIndex(undefined)(buy), false);
});

test('sides: a purchase is a buy and everything else listed is a sell', () => {
  assert.equal(sideOf({ code: 'P' }), 'buy');
  assert.equal(sideOf({ code: 'S' }), 'sell');
});

test('sectors: the column, filter and panel appear only when a row has a sector', () => {
  const columns = [{ key: 'stock' }, { key: 'sector' }, { key: 'value' }];
  assert.equal(hasSectors([{ sector: null }, { sector: undefined }, {}]), false);
  assert.equal(hasSectors([{ sector: null }, { sector: 'Financials' }]), true);
  assert.equal(hasSectors(undefined), false);
  assert.deepEqual(dropEmptySector(columns, [{ sector: null }]).map((c) => c.key), ['stock', 'value']);
  assert.deepEqual(dropEmptySector(columns, [{ sector: 'Financials' }]).map((c) => c.key), ['stock', 'sector', 'value']);
});
