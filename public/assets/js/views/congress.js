// Congressional trading disclosures: trade-level rows read from the House
// Clerk's own report PDFs (plus Senate trades when an optional key is set),
// and the official index of House filings with what has been read from each.

import { h, clear, append, external } from '../dom.js';
import * as f from '../format.js';
import { load } from '../data.js';
import { replaceQuery } from '../router.js';
import * as ui from '../ui.js';
import { congressColumns, sectorOptions, hasSectors, memberPlace } from './shared.js';

const SIDES = [['', 'All'], ['buy', 'Buys only'], ['sell', 'Sells only']];
const CHAMBERS = [['', 'Both'], ['House', 'House'], ['Senate', 'Senate']];
const MIN_AMOUNTS = [['', 'Any size'], ['15001', 'Over $15K'], ['50001', 'Over $50K'], ['100001', 'Over $100K'], ['250001', 'Over $250K'], ['1000001', 'Over $1M']];

function tradesSection(feed, route) {
  const rows = feed.rows ?? [];
  const w = feed.window;
  const q = route.query;
  const sectors = hasSectors(rows); // the House reports carry no sector, so the filter appears only when rows have one
  const filter = {
    side: q.get('side') ?? '', chamber: q.get('chamber') ?? '', sector: sectors ? (q.get('sector') ?? '') : '', min: q.get('min') ?? '',
    from: q.get('from') ?? '', to: q.get('to') ?? '', find: q.get('find') ?? '',
  };
  const columns = congressColumns({ withAsset: true });
  const filtered = () => {
    const needle = filter.find.toLowerCase();
    const min = Number(filter.min) || 0;
    return rows.filter((r) => (!filter.side || r.side === filter.side)
      && (!filter.chamber || r.chamber === filter.chamber)
      && (!filter.sector || r.sector === filter.sector)
      && (!min || (r.amountMin ?? 0) >= min)
      && (!filter.from || (r.disclosedDate ?? '') >= filter.from)
      && (!filter.to || (r.disclosedDate ?? '') <= filter.to)
      && (!needle || `${r.member ?? ''} ${r.ticker ?? ''} ${r.asset ?? ''}`.toLowerCase().includes(needle)));
  };

  const start = ui.sortFromQuery(q, columns, { key: 'disclosed', dir: 'desc' });
  const count = h('p', { class: 'count', role: 'status' });
  const saveState = (state) => replaceQuery({ ...filter, sort: state.sort?.key, dir: state.sort?.dir, page: state.page > 1 ? state.page : null });
  const table = ui.dataTable({
    label: `Congressional trades disclosed from ${f.dateRange(w.from, w.to)}`,
    columns, rows: filtered(), sort: start.sort, page: start.page, pageSize: 50, onState: saveState,
    empty: ui.emptyState('No trade matches these filters.', 'Clear a filter or widen the dates.'),
  });
  const describe = () => {
    const shown = filtered();
    clear(count).append(shown.length === rows.length ? `${f.plural(rows.length, 'trade')}.` : `${f.plural(shown.length, 'trade')} of ${f.whole(rows.length)} match.`);
    return shown;
  };
  const filtersBox = h('div', { class: 'filters' });
  const reset = h('button', { type: 'button', class: 'btn btn-quiet' }, 'Clear filters');
  const apply = () => {
    reset.hidden = !Object.values(filter).some(Boolean);
    table.setRows(describe());
    saveState(table.state);
  };
  const drawFilters = () => {
    reset.hidden = !Object.values(filter).some(Boolean);
    append(clear(filtersBox), [
      ui.segmented({ label: 'Trade', value: filter.side, options: SIDES, onChange: (v) => { filter.side = v; apply(); } }),
      ui.segmented({ label: 'Chamber', value: filter.chamber, options: CHAMBERS, onChange: (v) => { filter.chamber = v; apply(); } }),
      sectors ? ui.selectField({ label: 'Sector', value: filter.sector, options: sectorOptions(rows), onChange: (v) => { filter.sector = v; apply(); } }) : null,
      ui.selectField({ label: 'Minimum amount', value: filter.min, options: MIN_AMOUNTS, onChange: (v) => { filter.min = v; apply(); } }),
      ui.inputField({ label: 'Disclosed from', type: 'date', value: filter.from, min: w.from, max: w.to, onChange: (v) => { filter.from = v; apply(); } }),
      ui.inputField({ label: 'Disclosed to', type: 'date', value: filter.to, min: w.from, max: w.to, onChange: (v) => { filter.to = v; apply(); } }),
      ui.inputField({ label: 'Member or asset', value: filter.find, placeholder: 'Name or ticker', onChange: (v) => { filter.find = v; apply(); } }),
      reset]);
  };
  reset.addEventListener('click', () => {
    Object.assign(filter, { side: '', chamber: '', sector: '', min: '', from: '', to: '', find: '' });
    drawFilters();
    apply();
    filtersBox.querySelector('button, select, input')?.focus();
  });
  describe();
  drawFilters();

  return h('div', { class: 'section' },
    h('header', null, h('h2', null, 'Disclosed trades')),
    count,
    h('div', { class: 'panel' }, filtersBox, table.node,
      h('p', { class: 'note' }, 'Amounts are the ranges members must report, not exact figures. "Held by" says whether the member, a spouse or a dependent child owns the asset. The delay is the time from the trade to its disclosure. ',
        'House trades are read by software from the PDF of each report, so a line that could not be read is flagged rather than guessed; the report link opens the original for checking.')));
}

/** What the tracker could read from one House report, in words. */
function readText(read) {
  switch (read?.status) {
    case 'read': return read.count === 1 ? '1 trade read' : `${f.whole(read.count ?? 0)} trades read`;
    case 'partial': return `${f.whole(read.count ?? 0)} read, report only partly readable`;
    case 'scanned': return 'Scanned paper copy, not read';
    case 'unreadable': return 'Could not be read, see the original';
    case 'pending': return 'Not read yet';
    default: return null;
  }
}

function filingsSection(feed) {
  const filings = feed.filings ?? [];
  if (!filings.length) return null;
  const table = ui.dataTable({
    label: 'Periodic transaction reports filed with the Clerk of the House',
    rows: filings, sort: { key: 'filed', dir: 'desc' }, pageSize: 25,
    columns: [
      { key: 'filed', label: 'Filed', first: 'desc', sort: (r) => r.filedDate, render: (r) => h('span', { class: 'nowrap' }, f.date(r.filedDate)) },
      { key: 'member', label: 'Member', rowHeader: true, sort: (r) => r.member, render: (r) => h('div', { class: 'cell-main' }, h('span', { class: 't' }, r.member), h('span', { class: 's' }, memberPlace(r))) },
      filings.some((r) => r.read) ? { key: 'read', label: 'Trades read', cls: 'p2', sort: (r) => r.read?.count ?? -1, render: (r) => readText(r.read) } : null,
      { key: 'doc', label: 'Report', render: (r) => (r.url ? external(r.url, 'Open the filed report (PDF)') : h('span', { class: 'muted' }, feed.sample ? 'Sample' : f.DASH)) },
    ].filter(Boolean),
  });
  return ui.section('House filings on record', {
    sub: 'The official index of periodic transaction reports published by the Clerk of the House. Each link opens the report as filed.',
    asof: ui.asOf([
      ['Newest filing', f.date(feed.stats.latestHouseFilingDate)],
      feed.sources?.filings?.checkedAt ? ['Index checked', f.dateTime(feed.sources.filings.checkedAt)] : null,
    ]),
  }, h('div', { class: 'panel' }, table.node));
}

export async function render(route) {
  const feed = await load('congress/feed.json');
  const head = h('div', { class: 'page-head' },
    h('h1', null, 'Congressional trades'),
    h('p', { class: 'lede' }, 'Trades in stocks and other securities disclosed by members of Congress in ', ui.term('ptr', 'periodic transaction reports'), '. A report can arrive up to 45 days after the trade, and amounts are given as ranges.'));

  if (!feed) {
    return { title: 'Congressional trades', node: h('div', null, head, h('div', { class: 'panel' }, ui.emptyState('No congressional disclosures have been loaded yet.', 'This page fills in when the first refresh completes.'))) };
  }

  const s = feed.stats;
  const hasTrades = (feed.rows ?? []).length > 0;
  const src = feed.sources ?? {};
  const sources = [
    src.trades ? `Trades: ${src.trades.label}.` : 'Trades: not connected.',
    src.filings ? `House filings: ${src.filings.label}.` : null,
    src.senate ? `Senate: ${src.senate}` : null,
  ].filter(Boolean).join(' ');

  const warnings = [
    ui.staleNote('congress', 'congressional'),
    ...(feed.notes ?? []).map((n) => ui.callout(n)),
  ].filter(Boolean);

  return {
    title: 'Congressional trades',
    node: h('div', null,
      head,
      ui.asOf(hasTrades
        ? [
          ['Disclosed', f.dateRange(s.firstDisclosedDate, s.latestDisclosedDate)],
          ['Trades dated', 'shown per row'],
          ['Typical delay', `${f.days(s.medianLagDays ?? 0)} from trade to disclosure`],
          ui.updatedPair('congress', feed),
        ]
        : [['Newest House filing', f.date(s.latestHouseFilingDate)], ui.updatedPair('congress', feed)]),
      h('p', { class: 'muted small gap-top' }, sources),
      warnings.length ? h('div', { class: 'section stack' }, warnings) : null,
      hasTrades ? h('div', { class: 'section' }, ui.tiles([
        { label: 'Trades disclosed', value: f.whole(s.trades), sub: `in the last ${feed.window.days} days` },
        { label: 'Buys', value: ui.sideCount(s.buys, 'up'), sub: 'purchases' },
        { label: 'Sells', value: ui.sideCount(s.sells, 'down'), sub: 'full and partial sales' },
        { label: 'Members', value: f.whole(s.members), sub: 'with at least one trade' },
      ])) : null,
      hasTrades ? tradesSection(feed, route) : h('div', { class: 'section panel' },
        ui.emptyState('No trades have been read yet.', 'The tracker reads the House Clerk\'s reports a few at a time, newest first, and each trade appears here as its report is read. The list of filings below is already complete.')),
      filingsSection(feed),
      h('p', { class: 'section muted small' }, 'Federal law limits how these reports may be used: not for any unlawful purpose, not for commercial purposes other than news reporting, not to set credit ratings and not to solicit money. See the notes under "About the data".')),
  };
}
