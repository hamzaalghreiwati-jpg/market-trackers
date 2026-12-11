// One stock: price and one-year chart, which tracked investors hold it,
// recent insider trades and congressional trades.

import { h, clear } from '../dom.js';
import * as f from '../format.js';
import { loadAll, loadPrice, site } from '../data.js';
import { href } from '../router.js';
import * as ui from '../ui.js';
import { priceChart } from '../chart.js';
import { expandFeed, insiderColumns, congressColumns, clusterIndex } from './shared.js';

const STATUS_ORDER = { new: 0, added: 1, reduced: 2, sold_out: 3, unchanged: 4 };

/* ---------- price ---------- */

function priceProblem(res) {
  const text = {
    not_configured: ['No price feed is connected.', 'Prices and the one-year chart appear once a market-data key is added to the site settings. The README has the steps.'],
    unknown: ['No price is available for this ticker.', 'The price provider does not list it under this symbol, or the ticker does not appear in the tracked filings.'],
    unavailable: ['The price provider did not answer just now.', res.message ?? 'Try again in a few minutes.'],
    error: ['The price could not be loaded.', 'Try again in a few minutes.'],
  }[res.reason] ?? ['The price could not be loaded.', 'Try again in a few minutes.'];
  return ui.emptyState(text[0], text[1]);
}

function pricePanel(res, ticker) {
  if (!res.ok) return priceProblem(res);
  const { quote, series, source, notes = [], stale } = res.data;
  const currency = quote?.currency ?? series?.currency ?? 'USD';
  const parts = [];

  if (quote && Number.isFinite(quote.price)) {
    const change = Number.isFinite(quote.changePct) ? `${f.pct(quote.changePct / 100, { sign: true })} on the previous close` : null;
    parts.push(h('div', { class: 'price-head' },
      h('span', { class: 'price-now num' }, f.price(quote.price, currency)),
      change ? h('span', { class: 'muted num' }, change) : null),
    ui.asOf([
      ['Price as of', `${f.dateTime(quote.asOf)}${quote.marketOpen ? ', market open' : ', last close'}`],
      ['Source', source?.label ?? 'Price provider'],
      quote.fetchedAt ? ['Retrieved', f.dateTime(quote.fetchedAt)] : null,
    ]));
  } else {
    parts.push(h('p', { class: 'muted' }, 'No current quote is available; the chart below shows the stored daily closes.'));
  }
  if (stale) parts.push(ui.callout('The provider could not be reached, so this is the last price that was saved. Check the time shown before relying on it.'));

  if (series?.points?.length > 1) {
    parts.push(priceChart({ points: series.points, symbol: ticker, currency }),
      h('p', { class: 'muted small' },
        `Daily closing prices${series.adjusted === 'splits' ? ', adjusted for stock splits' : ''}. `,
        `Latest close in the series: ${f.date(series.points[series.points.length - 1][0])}. `,
        series.fetchedAt ? `Series retrieved ${f.dateTime(series.fetchedAt)}. ` : '',
        'Quotes can be delayed; always read a price together with its time.'));
  } else {
    parts.push(h('p', { class: 'muted' }, 'No price history is available for a chart.'));
  }
  for (const n of notes) parts.push(h('p', { class: 'muted small' }, n));
  return h('div', { class: 'panel-pad' }, parts);
}

/* ---------- 13F holders ---------- */

function shareChange(r) {
  if (!r.status) return null;
  if (r.status === 'unchanged') return ui.delta(0, 'No change');
  if (r.status === 'new') return ui.delta(r.dShares, f.compact(r.dShares, { sign: true }));
  return ui.delta(r.dShares, `${f.compact(r.dShares, { sign: true })} (${f.pct(r.dPct, { sign: true })})`);
}

function holdersSection(s, ticker, managers, shardDoc) {
  const title = 'Tracked investors holding it';
  if (!s) {
    return ui.section(title, {}, h('div', { class: 'panel' },
      ui.emptyState(`None of the tracked investors reported ${ticker} in their latest 13F.`, 'It may still appear in the insider or congressional sections below.')));
  }
  const filed = new Map((managers?.managers ?? []).map((m) => [m.cik, m]));
  const filedDates = s.holders.map((x) => filed.get(x.cik)?.filedDate).filter(Boolean).sort();
  const t = s.totals;
  const tracked = managers?.coverage?.filed ?? null;

  const columns = [
    { key: 'investor', label: 'Investor', rowHeader: true, sort: (r) => r.label, render: (r) => h('div', { class: 'cell-main' }, h('a', { class: 't', href: href(`/investor/${r.cik}`) }, r.label)) },
    {
      key: 'change', label: 'Change', first: 'asc', sort: (r) => STATUS_ORDER[r.status],
      render: (r) => (r.status ? h('span', null, ui.badge(r.status), r.split && !r.split.adjusted ? h('span', { class: 's' }, ui.term('split', 'Possible split, not adjusted')) : null) : null),
    },
    { key: 'shares', label: 'Shares', num: true, cls: 'p2', sort: (r) => r.shares, render: (r) => (r.shares > 0 ? ui.exact(r.shares) : null) },
    { key: 'dShares', label: 'Change in shares', num: true, sort: (r) => (r.status === 'new' ? Number.MAX_VALUE : r.dPct), render: shareChange },
    { key: 'value', label: 'Value', num: true, sort: (r) => r.value, render: (r) => (r.value > 0 ? f.money(r.value) : null) },
    { key: 'dValue', label: 'Change in value', num: true, cls: 'p3', sort: (r) => r.dValue, render: (r) => (r.status && Number.isFinite(r.dValue) ? f.money(r.dValue, { sign: true }) : null) },
    { key: 'weight', label: 'Share of their portfolio', num: true, cls: 'p2', help: 'weight', sort: (r) => r.w, render: (r) => (r.w > 0 ? f.pct(r.w) : null) },
    { key: 'rank', label: 'Rank in portfolio', num: true, cls: 'p3', first: 'asc', sort: (r) => r.rank, render: (r) => (r.rank ? `No. ${r.rank}` : null) },
    {
      key: 'report', label: 'Report', cls: 'p3', sort: (r) => r.period,
      render: (r) => h('span', { class: 'nowrap' }, f.quarter(r.period), filed.get(r.cik)?.filedDate ? h('span', { class: 's' }, `filed ${f.date(filed.get(r.cik).filedDate)}`) : null),
    },
  ];

  const adjusted = s.holders.find((x) => x.split?.adjusted)?.split;
  const suspected = s.holders.some((x) => x.split && !x.split.adjusted);
  const notes = [];
  if (adjusted) {
    notes.push(ui.callout(`A ${adjusted.reverse ? `1-for-${adjusted.ratio} reverse` : `${adjusted.ratio}-for-1`} `, ui.term('split', 'stock split'), ' took effect between the two reports. Earlier share counts have been restated, so the changes below reflect trading only.'));
  } else if (suspected) {
    notes.push(ui.callout('At least one share count moved in a way that looks like a ', ui.term('split', 'stock split'), ' that could not be confirmed. Those rows are marked and left out of the buyer and seller counts.'));
  }

  const tiles = ui.tiles([
    { label: 'Held by', value: tracked ? `${t.holders} of ${tracked}` : f.whole(t.holders), sub: 'tracked investors that have filed' },
    { label: h('span', null, ui.term('reported', 'Value held')), value: f.money(t.value), sub: `${f.compact(t.shares)} shares at quarter-end` },
    { label: 'Buyers', value: ui.sideCount(t.buyers, 'up'), sub: `${t.newCount} new, about ${f.money(t.estBought)}` },
    { label: 'Sellers', value: ui.sideCount(t.sellers, 'down'), sub: `${t.soldOut} sold out, about ${f.money(t.estSold)}` },
    s.pctOfShares != null ? { label: h('span', null, ui.term('pctshares', 'Share of the company')), value: f.pct(s.pctOfShares), sub: s.so ? `of ${f.compact(s.so.val)} shares outstanding at ${f.date(s.so.end)}` : null } : null,
  ]);

  const table = ui.dataTable({
    label: `Tracked investors holding ${ticker}`,
    columns, rows: s.holders, sort: { key: 'value', dir: 'desc' }, pageSize: 25,
  });

  const options = s.options ?? [];
  const optionTable = options.length ? ui.dataTable({
    label: `Option positions on ${ticker} reported by tracked investors`,
    pageSize: 25, rows: options,
    columns: [
      { key: 'investor', label: 'Investor', rowHeader: true, render: (r) => ui.investorLink(r.cik, r.label) },
      { key: 'kind', label: 'Type', render: (r) => `${r.putCall} options` },
      { key: 'change', label: 'Change', render: (r) => (r.status ? ui.badge(r.status) : null) },
      { key: 'shares', label: 'Underlying shares', num: true, render: (r) => (r.shares > 0 ? ui.exact(r.shares) : null) },
      { key: 'value', label: 'Value of underlying', num: true, cls: 'p2', render: (r) => (r.value > 0 ? f.money(r.value) : null) },
    ],
  }) : null;

  return ui.section(title, {
    sub: h('span', null, 'From the latest ', ui.term('13f', 'Form 13F'), ' of each tracked investor. Positions are as of quarter-end and may have changed since.'),
    asof: ui.asOf([
      ['Holdings as of', `${f.date(s.period)} (${f.quarter(s.period)})`],
      filedDates.length ? ['Filed', f.dateRange(filedDates[0], filedDates[filedDates.length - 1])] : null,
      ui.updatedPair('13f', shardDoc),
    ]),
  }, ui.staleNote('13f', '13F'), notes.length ? h('div', { class: 'stack' }, notes) : null, tiles,
  h('div', { class: 'panel gap-top' }, table.node),
  optionTable ? h('div', { class: 'gap-top' },
    h('h3', null, ui.term('options', 'Option positions')),
    h('p', { class: 'muted small gap-bottom' }, 'Listed by the shares the options cover, not by what the options cost. These are not counted in the figures above.'),
    h('div', { class: 'panel' }, optionTable.node)) : null);
}

/* ---------- page ---------- */

export async function render(route) {
  const ticker = String(route.parts[1] ?? '').toUpperCase();
  if (!/^[A-Z0-9][A-Z0-9.-]{0,11}$/.test(ticker)) {
    return {
      title: 'Stock',
      node: h('div', null, h('div', { class: 'page-head' }, h('h1', null, 'That is not a ticker symbol')),
        h('p', null, 'Tickers are letters and digits, for example a share class written as BRK.B. ', h('a', { href: href('/stocks') }, 'See the stocks in tracked portfolios'), '.')),
    };
  }
  const shard = /^[A-Z]/.test(ticker) ? ticker[0] : '0';
  const [stocks, f4, cg, managers] = await loadAll([`13f/stocks/${shard}.json`, 'form4/feed.json', 'congress/feed.json', '13f/managers.json']);
  const s = stocks?.stocks?.[ticker] ?? null;
  const insiderRows = f4 ? expandFeed(f4).filter((r) => r.ticker === ticker) : [];
  const congressRows = (cg?.rows ?? []).filter((r) => r.ticker === ticker);
  const name = s?.name ?? insiderRows[0]?.issuer ?? congressRows[0]?.asset ?? null;
  const sector = s?.sector ?? insiderRows[0]?.sector ?? congressRows[0]?.sector ?? null;
  const inCluster = clusterIndex(f4?.clusters);
  const cluster = (f4?.clusters ?? []).find((c) => c.ticker === ticker) ?? null;

  const head = h('div', { class: 'page-head' },
    h('p', { class: 'crumb' }, h('a', { href: href('/stocks') }, 'Stocks')),
    h('h1', null, name ? `${name} (${ticker})` : ticker),
    sector ? h('p', { class: 'lede' }, ui.term('sector', 'Sector'), `: ${sector}`) : null);

  // The price loads on its own so a slow provider never holds up the filings.
  const priceBox = h('div', { class: 'panel' }, h('p', { class: 'panel-pad muted' }, 'Loading the latest price.'));
  loadPrice(ticker).then(
    (res) => clear(priceBox).append(pricePanel(res, ticker)),
    () => clear(priceBox).append(priceProblem({ reason: 'error' })),
  );

  const insiderSection = ui.section('Insider trades, last 30 days', {
    sub: h('span', null, ui.term('openmarket', 'Open-market'), ' purchases and sales reported on ', ui.term('form4', 'Form 4'), '.'),
    asof: f4 ? ui.asOf([
      ['Filed', f.dateRange(f4.stats.firstFiledDate ?? f4.window.from, f4.stats.latestFiledDate ?? f4.window.to)],
      ['Trades dated', 'shown per row'],
      ui.updatedPair('form4', f4),
    ]) : null,
  }, ui.staleNote('form4', 'Form 4'),
  cluster ? h('p', { class: 'count' }, ui.tag('Cluster buying', 'accent'), ` ${cluster.insiders} insiders bought between ${f.dateRange(cluster.from, cluster.to)}, ${f.money(cluster.value)} in total. Those rows are marked with a bar on the left.`) : null,
  h('div', { class: 'panel' }, !f4
    ? ui.emptyState('No Form 4 data has been loaded yet.', 'This section fills in when the first refresh completes.')
    : ui.dataTable({
      label: `Insider trades in ${ticker} filed in the last 30 days`,
      columns: insiderColumns({ withCompany: false, rows: insiderRows }),
      rows: insiderRows, sort: { key: 'filed', dir: 'desc' }, pageSize: 25,
      rowClass: (r) => (inCluster(r) ? 'cluster' : null),
      empty: ui.emptyState(`No open-market insider trades in ${ticker} were filed in this window.`, `The window covers filings from ${f.dateRange(f4.window.from, f4.window.to)}.`),
    }).node));

  const hasTrades = (cg?.stats?.trades ?? 0) > 0;
  const congressSection = ui.section('Congressional trades', {
    sub: h('span', null, 'From ', ui.term('ptr', 'periodic transaction reports'), '. Amounts are disclosed as ranges.'),
    asof: cg && hasTrades ? ui.asOf([
      ['Disclosed', f.dateRange(cg.stats.firstDisclosedDate, cg.stats.latestDisclosedDate)],
      ['Trades dated', 'shown per row'],
      ui.updatedPair('congress', cg),
    ]) : null,
  }, ui.staleNote('congress', 'congressional'), h('div', { class: 'panel' }, !cg || !hasTrades
    ? ui.emptyState('No congressional trades have been read yet.', 'House reports are read a few at a time, newest first. The Congress page lists every House filing on record and how many have been read.')
    : ui.dataTable({
      label: `Congressional trades in ${ticker}`,
      columns: congressColumns({ withAsset: false }),
      rows: congressRows, sort: { key: 'disclosed', dir: 'desc' }, pageSize: 25,
      empty: ui.emptyState(`No congressional trades in ${ticker} were disclosed in this window.`, `The window covers disclosures from ${f.dateRange(cg.window.from, cg.window.to)}.`),
    }).node));

  const nothing = !s && !insiderRows.length && !congressRows.length;
  return {
    title: name ? `${ticker}, ${name}` : ticker,
    node: h('div', null,
      head,
      nothing ? ui.callout(`Nothing is on file for ${ticker}: no tracked investor reported it, and no insider or congressional trade names it in the current windows.`, site.mode === 'sample' ? ' The sample data only covers the invented EX tickers.' : '') : null,
      ui.section('Price', { sub: 'Latest quote and one year of daily closes.' }, priceBox),
      holdersSection(s, ticker, managers, stocks),
      insiderSection,
      congressSection),
  };
}
