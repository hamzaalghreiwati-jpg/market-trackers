// Insider activity feed: open-market purchases and sales from Form 4 filings
// (read from Dataroma, credited on the page), with filters and cluster buying
// highlighted.

import { h, clear, append, external } from '../dom.js';
import * as f from '../format.js';
import { load } from '../data.js';
import { replaceQuery } from '../router.js';
import * as ui from '../ui.js';
import { expandFeed, insiderColumns, clusterIndex, sideOf, sectorOptions, hasSectors, MIN_VALUES, ROLES } from './shared.js';

const SIDES = [['', 'All'], ['buy', 'Buys only'], ['sell', 'Sells only']];

export async function render(route) {
  const feed = await load('form4/feed.json');
  const head = h('div', { class: 'page-head' },
    h('h1', null, 'Insider trades'),
    h('p', { class: 'lede' }, ui.term('openmarket', 'Open-market'), ' purchases and sales of company shares by officers, directors and large holders, as reported on ', ui.term('form4', 'Form 4'), '. Grants, option exercises and gifts are left out.'));

  if (!feed) {
    return { title: 'Insider trades', node: h('div', null, head, h('div', { class: 'panel' }, ui.emptyState('No Form 4 data has been loaded yet.', 'The feed appears when the first refresh completes. A first load covers 30 days of filings and takes several scheduled runs.'))) };
  }

  const rows = expandFeed(feed);
  const w = feed.window;
  const s = feed.stats;
  const inCluster = clusterIndex(feed.clusters);
  const q = route.query;
  const sectors = hasSectors(rows);
  const hasPlans = rows.some((r) => r.plan); // the free source does not say whether a sale was planned in advance
  const src = feed.source ?? null;
  // What the free source leaves out is said on the page, next to the figures it affects.
  const sizeLimit = src && (src.minBuyAmount > 0 || src.minSaleAmount > 0)
    ? `${src.minBuyAmount > 0 ? `Purchases of ${f.money(src.minBuyAmount)} or more` : 'Purchases of any size'} and ${src.minSaleAmount > 0 ? `sales of ${f.money(src.minSaleAmount)} or more on a single line` : 'sales of any size'} are collected. ${src.minSaleAmount > 0 ? 'Smaller sales are not, so the sales figures are a floor, not a full count. ' : ''}`
    : '';
  const filter = {
    side: q.get('side') ?? '', role: q.get('role') ?? '', sector: sectors ? (q.get('sector') ?? '') : '', min: q.get('min') ?? '',
    from: q.get('from') ?? '', to: q.get('to') ?? '', find: q.get('find') ?? '', cluster: q.get('cluster') === '1',
  };

  const columns = insiderColumns({ withCompany: true, inCluster, rows });
  const filtered = () => {
    const needle = filter.find.toLowerCase();
    const min = Number(filter.min) || 0;
    return rows.filter((r) => (!filter.side || sideOf(r) === filter.side)
      && (!filter.role || r.roleGroup === filter.role)
      && (!filter.sector || r.sector === filter.sector)
      && (!min || (r.value ?? 0) >= min)
      && (!filter.from || r.filedDate >= filter.from)
      && (!filter.to || r.filedDate <= filter.to)
      && (!filter.cluster || inCluster(r))
      && (!needle || `${r.ticker ?? ''} ${r.issuer ?? ''} ${r.owner ?? ''}`.toLowerCase().includes(needle)));
  };

  const start = ui.sortFromQuery(q, columns, { key: 'filed', dir: 'desc' });
  const count = h('p', { class: 'count', role: 'status' });
  const saveState = (state) => replaceQuery({
    side: filter.side, role: filter.role, sector: filter.sector, min: filter.min, from: filter.from, to: filter.to, find: filter.find,
    cluster: filter.cluster ? 1 : null, sort: state.sort?.key, dir: state.sort?.dir, page: state.page > 1 ? state.page : null,
  });
  const table = ui.dataTable({
    label: `Insider trades filed from ${f.dateRange(w.from, w.to)}`,
    columns, rows: filtered(), sort: start.sort, page: start.page, pageSize: 50, onState: saveState,
    rowClass: (r) => (inCluster(r) ? 'cluster' : null),
    empty: ui.emptyState('No trade matches these filters.', 'Clear a filter or widen the dates.'),
  });

  const describe = () => {
    const shown = filtered();
    // Amended filings repeat an earlier report, so they are listed but not added up (the same rule as the totals above).
    const buys = shown.filter((r) => r.code === 'P' && !r.amend);
    const sells = shown.filter((r) => r.code === 'S' && !r.amend);
    const amended = shown.filter((r) => r.amend).length;
    const sum = (list) => list.reduce((t, r) => t + (r.value ?? 0), 0);
    clear(count).append(
      shown.length === rows.length ? `${f.plural(rows.length, 'trade')}. ` : `${f.plural(shown.length, 'trade')} of ${f.whole(rows.length)} match. `,
      `${f.plural(buys.length, 'buy')} worth ${f.money(sum(buys))}, ${f.plural(sells.length, 'sell')} worth ${f.money(sum(sells))}`,
      amended ? `, and ${f.plural(amended, 'amended filing')} not counted.` : '.');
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
      ui.selectField({ label: 'Role', value: filter.role, options: [['', 'All roles'], ...ROLES.map((r) => [r, r])], onChange: (v) => { filter.role = v; apply(); } }),
      sectors ? ui.selectField({ label: 'Sector', value: filter.sector, options: sectorOptions(rows), onChange: (v) => { filter.sector = v; apply(); } }) : null,
      ui.selectField({ label: 'Minimum value', value: filter.min, options: MIN_VALUES, onChange: (v) => { filter.min = v; apply(); } }),
      ui.inputField({ label: 'Filed from', type: 'date', value: filter.from, min: w.from, max: w.to, onChange: (v) => { filter.from = v; apply(); } }),
      ui.inputField({ label: 'Filed to', type: 'date', value: filter.to, min: w.from, max: w.to, onChange: (v) => { filter.to = v; apply(); } }),
      ui.inputField({ label: 'Company or insider', value: filter.find, placeholder: 'Ticker or name', onChange: (v) => { filter.find = v; apply(); } }),
      ui.checkField({ label: 'Cluster buying only', checked: filter.cluster, onChange: (v) => { filter.cluster = v; apply(); } }),
      reset]);
  };
  reset.addEventListener('click', () => {
    Object.assign(filter, { side: '', role: '', sector: '', min: '', from: '', to: '', find: '', cluster: false });
    drawFilters();
    apply();
    filtersBox.querySelector('button, select, input')?.focus();
  });
  describe();
  drawFilters();

  /* ---------- clusters ---------- */
  const tableSection = h('div', { class: 'section', id: 'trades' });
  const clusters = feed.clusters ?? [];
  const clusterList = clusters.length
    ? h('ul', { class: 'rank plain panel-pad' }, clusters.map((c) => {
      const show = h('button', { type: 'button', class: 'btn btn-quiet' }, 'Show these trades');
      show.addEventListener('click', () => {
        Object.assign(filter, { side: 'buy', role: '', sector: '', min: '', from: '', to: '', find: c.ticker ?? c.issuer, cluster: true });
        drawFilters();
        apply();
        tableSection.scrollIntoView({ block: 'start' });
      });
      return h('li', null,
        h('div', { class: 'who' },
          c.ticker ? ui.stockLink(c.ticker) : h('span', { class: 't' }, c.issuer),
          h('span', { class: 's' }, c.ticker ? `${c.issuer}. ` : '', (c.owners ?? []).map((o) => `${o.name} (${o.role}) ${f.money(o.value)}`).join('; '), c.insiders > (c.owners ?? []).length ? '; and others.' : '.')),
        h('div', { class: 'val' },
          ui.dirText('up', `${c.insiders} insiders bought`),
          h('span', { class: 's' }, `${f.money(c.value)} in total, ${f.dateRange(c.from, c.to)}`),
          show));
    }))
    : ui.emptyState('No cluster buying in this window.', `No company had ${w.clusterMinInsiders} or more insiders buying within ${w.clusterWindowDays} days.`);

  const partial = feed.coverage.daysDone < feed.coverage.daysTotal
    ? ui.callout(`Filings from ${feed.coverage.daysDone} of the ${feed.coverage.daysTotal} filing days in this window have been loaded so far. The rest follow in the next scheduled runs.`)
    : null;

  const warnings = [ui.staleNote('form4', 'Form 4'), partial].filter(Boolean);

  tableSection.append(
    h('header', null, h('h2', null, 'All trades')),
    count,
    h('div', { class: 'panel' }, filtersBox, table.node,
      h('p', { class: 'note' }, 'Trade price and value come from the filing. Rows with a bar on the left belong to a cluster. ',
        hasPlans ? ['A sale under a ', ui.term('plan', '10b5-1 plan'), ' was scheduled in advance. '] : null,
        feed.truncated ? 'Only the largest trades are kept in this feed because of its size. ' : '',
        'Amended filings are listed but left out of the totals and clusters.'),
      src ? h('p', { class: 'note' }, 'Trades are read from ', external(src.url, src.name), ', which republishes Form 4 filings as they are filed; this site credits it and links to it. ',
        sizeLimit, 'Each trade links to the official filing page, where the original can be checked. Company sector and share of the company held are not available from this source.') : null));

  return {
    title: 'Insider trades',
    node: h('div', null,
      head,
      ui.asOf([
        ['Filed', f.dateRange(s.firstFiledDate ?? w.from, s.latestFiledDate ?? w.to)],
        ['Trades dated', 'shown per row'],
        ['Typical delay', `${f.days(s.medianLagDays ?? 0)} from trade to filing`],
        ['Filing days loaded', `${feed.coverage.daysDone} of ${feed.coverage.daysTotal}`],
        src ? ['Source', external(src.url, src.name)] : null,
        ui.updatedPair('form4', feed),
      ]),
      warnings.length ? h('div', { class: 'section stack' }, warnings) : null,
      h('div', { class: 'section' }, ui.tiles([
        { label: 'Trades filed', value: f.whole(s.filings), sub: `in the last ${w.days} days` },
        { label: 'Buys', value: ui.sideCount(s.buys, 'up'), sub: `${f.money(s.buyValue)} in total` },
        { label: 'Sells', value: ui.sideCount(s.sells, 'down'), sub: `${f.money(s.sellValue)} in total${src?.minSaleAmount > 0 ? `, lines of ${f.money(src.minSaleAmount)}+` : ''}` },
        { label: h('span', null, ui.term('cluster', 'Clusters')), value: f.whole(clusters.length), sub: `${w.clusterMinInsiders}+ insiders buying within ${w.clusterWindowDays} days` },
      ])),
      ui.section('Cluster buying', {
        sub: `Companies where ${w.clusterMinInsiders} or more different insiders bought shares within ${w.clusterWindowDays} days. This describes what was filed; it says nothing about what the share price will do.`,
      }, h('div', { class: 'panel' }, clusterList)),
      tableSection),
  };
}
