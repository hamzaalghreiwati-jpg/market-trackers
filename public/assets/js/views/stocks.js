// Stocks held by two or more tracked investors, with filters.

import { h, clear } from '../dom.js';
import * as f from '../format.js';
import { loadAll } from '../data.js';
import { replaceQuery } from '../router.js';
import * as ui from '../ui.js';
import { sectorOptions, hasSectors, dropEmptySector } from './shared.js';

const HOLDER_CHOICES = [['', 'Two or more'], ['3', '3 or more'], ['5', '5 or more'], ['8', '8 or more'], ['10', '10 or more']];
const ACTIVITY = [['', 'All'], ['buy', 'More buyers'], ['sell', 'More sellers']];

export async function render(route) {
  const [doc, px] = await loadAll(['13f/consensus.json', 'prices/snapshot.json']);
  const head = h('div', { class: 'page-head' },
    h('h1', null, 'Stocks in tracked portfolios'),
    h('p', { class: 'lede' }, 'Every stock that two or more tracked investors reported holding, from their ', ui.term('13f', 'Form 13F'), ' filings. Use the search box at the top of the page for any other ticker.'));

  if (!doc) {
    return { title: 'Stocks', node: h('div', null, head, h('div', { class: 'panel' }, ui.emptyState('No 13F data has been loaded yet.', 'The list appears when the first refresh completes.'))) };
  }

  const rows = doc.rows ?? [];
  const quotes = px?.quotes ?? null;
  const q = route.query;
  // Sector and share of the company come from company records the free sources do not carry, so they show only when present.
  const sectors = hasSectors(rows);
  const hasShare = rows.some((r) => r.pctOfShares != null);
  const filter = { sector: sectors ? (q.get('sector') ?? '') : '', holders: q.get('holders') ?? '', activity: q.get('activity') ?? '', find: q.get('find') ?? '' };

  const columns = dropEmptySector([
    { key: 'stock', label: 'Stock', rowHeader: true, sort: (r) => r.t, render: (r) => ui.stockCell(r.t, r.name, r.split ? h('span', { class: 's' }, ui.term('split', 'Possible stock split')) : null) },
    { key: 'sector', label: 'Sector', cls: 'p3', sort: (r) => r.sector, render: (r) => r.sector },
    { key: 'holders', label: 'Held by', num: true, sort: (r) => r.holders, render: (r) => `${r.holders} of ${doc.coverage.filed}` },
    { key: 'buyers', label: 'Buyers', num: true, cls: 'p2', sort: (r) => r.buyers, render: (r) => h('span', null, ui.sideCount(r.buyers, 'up'), r.newCount ? h('span', { class: 's' }, `${r.newCount} new`) : null) },
    { key: 'sellers', label: 'Sellers', num: true, cls: 'p2', sort: (r) => r.sellers, render: (r) => h('span', null, ui.sideCount(r.sellers, 'down'), r.soldOut ? h('span', { class: 's' }, `${r.soldOut} sold out`) : null) },
    { key: 'value', label: 'Value held', num: true, help: 'reported', sort: (r) => r.value, render: (r) => f.money(r.value) },
    { key: 'net', label: 'Net change, est.', num: true, cls: 'p3', help: 'estflow', sort: (r) => r.net, render: (r) => ui.delta(r.net, f.money(r.net, { sign: true })) },
    hasShare ? { key: 'pct', label: 'Share of company', num: true, cls: 'p3', help: 'pctshares', sort: (r) => r.pctOfShares, render: (r) => (r.pctOfShares != null ? f.pct(r.pctOfShares) : null) } : null,
    quotes ? {
      key: 'price', label: 'Latest price', num: true, cls: 'p2', sort: (r) => quotes[r.t]?.p,
      render: (r) => { const x = quotes[r.t]; return x && Number.isFinite(x.p) ? h('span', null, f.price(x.p), h('span', { class: 's' }, f.stamp(x.asOf))) : null; },
    } : null,
  ].filter(Boolean), rows);

  const filtered = () => {
    const needle = filter.find.toLowerCase();
    const min = Number(filter.holders) || 0;
    return rows.filter((r) => (!filter.sector || r.sector === filter.sector)
      && r.holders >= min
      && (!filter.activity || (filter.activity === 'buy' ? r.buyers > r.sellers : r.sellers > r.buyers))
      && (!needle || `${r.t} ${r.name ?? ''}`.toLowerCase().includes(needle)));
  };

  const start = ui.sortFromQuery(q, columns, null);
  const count = h('p', { class: 'count', role: 'status' });
  const saveState = (state) => replaceQuery({ ...filter, sort: state.sort?.key, dir: state.sort?.dir, page: state.page > 1 ? state.page : null });
  const table = ui.dataTable({
    label: `Stocks held by two or more tracked investors, ${doc.periodLabel}`,
    columns, rows: filtered(), sort: start.sort, page: start.page, pageSize: 50, onState: saveState,
    empty: ui.emptyState('No stock matches these filters.', 'Clear a filter to see the full list.'),
  });
  const describe = () => {
    const shown = filtered();
    clear(count).append(shown.length === rows.length ? `${f.plural(rows.length, 'stock')}, ranked by number of holders and then by value held.` : `${f.plural(shown.length, 'stock')} of ${f.whole(rows.length)} match.`);
    return shown;
  };
  const apply = () => { table.setRows(describe()); saveState(table.state); };
  describe();

  const filters = h('div', { class: 'filters' },
    ui.segmented({ label: 'Activity this quarter', value: filter.activity, options: ACTIVITY, onChange: (v) => { filter.activity = v; apply(); } }),
    sectors ? ui.selectField({ label: 'Sector', value: filter.sector, options: sectorOptions(rows), onChange: (v) => { filter.sector = v; apply(); } }) : null,
    ui.selectField({ label: 'Held by', value: filter.holders, options: HOLDER_CHOICES, onChange: (v) => { filter.holders = v; apply(); } }),
    ui.inputField({ label: 'Find a stock', value: filter.find, placeholder: 'Ticker or name', onChange: (v) => { filter.find = v; apply(); } }));

  return {
    title: 'Stocks',
    node: h('div', null,
      head,
      ui.asOf([
        ['Holdings as of', `${f.date(doc.period)} (${doc.periodLabel})`],
        ['Filed', f.dateRange(doc.firstFiledDate, doc.latestFiledDate)],
        ['Investors filed', `${doc.coverage.filed} of ${doc.coverage.tracked}`],
        quotes ? ['Prices', 'time shown under each price'] : null,
        ui.updatedPair('13f', doc),
      ]),
      h('div', { class: 'section' }, ui.staleNote('13f', '13F'), count,
        h('div', { class: 'panel' }, filters, table.node,
          h('p', { class: 'note' }, 'Buyers opened or added to the position during the quarter; sellers reduced or closed it. Value held is the sum of the positions at quarter-end prices. ',
            quotes ? 'Prices are shown for the most widely held stocks only; open a stock for its own quote and chart.' : '')))),
  };
}
