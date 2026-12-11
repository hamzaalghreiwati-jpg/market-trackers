// One manager: latest 13F holdings, quarter-over-quarter changes, concentration.

import { h, external, clear } from '../dom.js';
import * as f from '../format.js';
import { load } from '../data.js';
import { href, replaceQuery } from '../router.js';
import * as ui from '../ui.js';
import { dropEmptySector, hasSectors } from './shared.js';

const STATUS_ORDER = { new: 0, added: 1, reduced: 2, sold_out: 3, unchanged: 4 };
const STATUS_CHOICES = [['', 'All changes'], ['new', 'New'], ['added', 'Added'], ['reduced', 'Reduced'], ['sold_out', 'Sold out'], ['unchanged', 'Unchanged']];

function crumb() {
  return h('p', { class: 'crumb' }, h('a', { href: href('/investors') }, 'Investors'));
}

function missing(cik, known) {
  return {
    title: known?.label ?? 'Investor',
    node: h('div', null,
      h('div', { class: 'page-head' }, crumb(), h('h1', null, known?.label ?? 'No such investor on the tracked list')),
      h('div', { class: 'panel' }, known
        ? ui.emptyState('No holdings report is on file for this manager.', known.statusText ?? 'Its filings may not have been loaded yet.')
        : ui.emptyState(`CIK ${cik} is not on the tracked list.`, 'The list is set in config/managers.json; the README explains how to add a manager.'))),
  };
}

function shareChange(r) {
  if (!r.status) return null;
  if (r.status === 'unchanged') return ui.delta(0, 'No change');
  if (r.status === 'new') return ui.delta(r.dShares, `${f.compact(r.dShares, { sign: true })}`);
  return ui.delta(r.dShares, `${f.compact(r.dShares, { sign: true })} (${f.pct(r.dPct, { sign: true })})`);
}

function holdingTags(r) {
  const tags = [];
  if (r.pc) tags.push(ui.term('options', `${r.pc} options`));
  if (r.type === 'PRN') tags.push('Debt, principal amount');
  if (r.split?.adjusted) tags.push(ui.term('split', `Adjusted for a ${r.split.reverse ? `1-for-${r.split.ratio} reverse` : `${r.split.ratio}-for-1`} split`));
  else if (r.split) tags.push(ui.term('split', 'Possible stock split, not adjusted'));
  if (r.cusipChanged) tags.push('Security code changed');
  if (!r.t) tags.push(h('span', null, ui.term('cusip', 'CUSIP'), ` ${r.cusip}`));
  return tags.length ? h('span', { class: 's' }, tags.map((t, i) => [i ? '; ' : '', t])) : null;
}

export async function render(route) {
  const cik = String(route.parts[1] ?? '');
  if (!/^\d{1,10}$/.test(cik)) return missing(cik, null);
  const doc = await load(`13f/investor/${cik}.json`);
  if (!doc || !doc.cur) {
    const all = await load('13f/managers.json');
    return missing(cik, doc ?? all?.managers.find((m) => m.cik === cik) ?? null);
  }

  const { cur, prev } = doc;
  const filings = cur.filings ?? [];

  // Holdings are read from 13f.info, which republishes the filings; the official page is a plain link for checking.
  const links = [
    cur.filingUrl ? external(cur.filingUrl, 'This filing on 13f.info') : null,
    doc.managerUrl ? external(doc.managerUrl, 'All filings by this manager on 13f.info') : null,
    cur.officialUrl ? external(cur.officialUrl, 'Official filing page (sec.gov)') : null,
  ].filter(Boolean);

  const head = h('div', { class: 'page-head' },
    crumb(),
    h('h1', null, doc.label),
    h('p', { class: 'lede' }, `Files with the SEC as ${doc.name ?? doc.label}, CIK ${doc.cik}.`),
    ui.asOf([
      ['Holdings as of', `${f.date(cur.period)} (${cur.periodLabel})`],
      ['Filed', f.date(cur.filedDate)],
      prev ? ['Compared with', `${prev.periodLabel}, filed ${f.date(prev.filedDate)}`] : null,
      doc.managerUrl ? ['Source', external(doc.managerUrl, '13f.info')] : null,
      ui.updatedPair('13f', doc),
    ]),
    h('p', { class: 'links' }, links.map((l) => h('span', null, l)),
      !cur.filingUrl && doc.sample ? h('span', { class: 'muted' }, 'Sample data has no filing to link to.') : null));

  // Things the reader should know before trusting the table.
  const notes = [];
  if (doc.status === 'behind' && doc.statusText) notes.push(doc.statusText);
  if (doc.notice) {
    const by = (doc.notice.reportedBy ?? []).map((m) => m.name).filter(Boolean);
    notes.push(h('span', null, `For ${doc.notice.periodLabel} this manager filed a `, ui.term('13f-nt', '13F notice'), by.length ? `: its holdings are reported by ${by.join(', ')}.` : ': its holdings are reported by another manager.'));
  }
  if (cur.confidentialOmitted) notes.push(h('span', null, 'This report says some positions were left out under a request for ', ui.term('confidential', 'confidential treatment'), '. They can appear later in an amendment.'));
  if (filings.length > 1) {
    notes.push(h('span', null, `This quarter combines ${filings.length} filings (`,
      filings.map((x, i) => [i ? ', ' : '', x.url ? external(x.url, `${x.form}, ${f.date(x.filedDate)}`) : `${x.form}, ${f.date(x.filedDate)}`]),
      '). ', ui.term('amendment', 'Amendments'), ' restate or add to the original table.'));
  }
  if (doc.gap) notes.push(`The earlier report on file is ${prev?.periodLabel ?? 'older'}, not the quarter immediately before, so the changes span more than one quarter.`);
  if (!prev) notes.push('There is no earlier report to compare with, so positions are shown without a change label.');
  for (const n of cur.notes ?? []) notes.push(n);
  if (doc.note) notes.push(doc.note);

  const counts = doc.counts ?? {};
  const tiles = ui.tiles([
    {
      label: h('span', null, ui.term('reported', 'Reported value')), value: f.money(doc.value),
      sub: doc.valueChange != null ? `${f.pct(doc.valueChange, { sign: true })} on ${f.quarter(doc.prevPeriod)}, price moves included` : null,
    },
    { label: 'Positions', value: f.whole(doc.positions), sub: prev ? `${f.whole(prev.positions)} in ${prev.periodLabel}` : null },
    prev ? { label: 'Opened or added', value: ui.sideCount((counts.new ?? 0) + (counts.added ?? 0), 'up'), sub: `${counts.new ?? 0} new, ${counts.added ?? 0} added` } : null,
    prev ? { label: 'Reduced or closed', value: ui.sideCount((counts.reduced ?? 0) + (counts.sold_out ?? 0), 'down'), sub: `${counts.reduced ?? 0} reduced, ${counts.sold_out ?? 0} sold out` } : null,
    { label: 'Unchanged', value: prev ? f.whole(counts.unchanged ?? 0) : f.DASH, sub: 'same share count as before' },
  ]);

  const conc = doc.concentration ?? {};
  const concentration = h('section', { class: 'panel panel-pad' },
    h('h2', { class: 'h3' }, ui.term('concentration', 'Concentration')),
    h('p', { class: 'muted small' }, 'Share of the reported value held in the largest positions.'),
    ui.bars([
      { label: 'Largest position', w: conc.top1 ?? 0, text: f.pct(conc.top1) },
      { label: 'Five largest', w: conc.top5 ?? 0, text: f.pct(conc.top5) },
      { label: 'Ten largest', w: conc.top10 ?? 0, text: f.pct(conc.top10) },
    ], 1));

  // The free sources do not give a company's sector, so this panel appears only when the document has them (the sample data does).
  const sectors = (doc.sectors ?? []).slice(0, 8);
  const sectorPanel = sectors.length
    ? h('section', { class: 'panel panel-pad' },
      h('h2', { class: 'h3' }, ui.term('sector', 'Sectors')),
      h('p', { class: 'muted small' }, 'Share of the reported value by sector.'),
      ui.bars(sectors.map((s) => ({ label: s.sector, w: s.w, text: f.pct(s.w) })), Math.max(sectors[0].w, 0.0001)))
    : null;

  /* ---------- holdings table ---------- */
  const rows = doc.rows ?? [];
  const maxWeight = Math.max(...rows.map((r) => r.w ?? 0), 0.0001);
  const q = route.query;
  const sectorsKnown = hasSectors(rows);
  const filter = { change: q.get('change') ?? '', sector: sectorsKnown ? (q.get('sector') ?? '') : '', find: q.get('find') ?? '' };

  const columns = dropEmptySector([
    { key: 'holding', label: 'Holding', rowHeader: true, sort: (r) => r.t ?? r.name, render: (r) => ui.stockCell(r.t, r.name, holdingTags(r)) },
    { key: 'sector', label: 'Sector', cls: 'p3', sort: (r) => r.sector, render: (r) => r.sector },
    { key: 'change', label: 'Change', first: 'asc', sort: (r) => STATUS_ORDER[r.status], render: (r) => (r.status ? ui.badge(r.status) : null) },
    { key: 'shares', label: 'Shares', num: true, cls: 'p2', sort: (r) => r.shares, render: (r) => (r.shares > 0 ? ui.exact(r.shares) : null) },
    { key: 'dShares', label: 'Change in shares', num: true, sort: (r) => (r.status === 'new' ? Number.MAX_VALUE : r.dPct), render: shareChange },
    {
      key: 'value', label: 'Value', num: true, sort: (r) => r.value,
      render: (r) => (r.status === 'sold_out' ? h('span', { class: 'muted' }, `was ${f.money(r.pValue)}`) : f.money(r.value)),
    },
    // Value moves with the share price as well as with trading, so this column is not coloured.
    prev ? { key: 'dValue', label: 'Change in value', num: true, cls: 'p3', sort: (r) => r.dValue, render: (r) => (r.status && Number.isFinite(r.dValue) ? f.money(r.dValue, { sign: true }) : null) } : null,
    { key: 'weight', label: 'Share of portfolio', num: true, cls: 'p2', help: 'weight', sort: (r) => r.w, render: (r) => (r.w > 0 ? ui.weight(r.w, maxWeight) : null) },
  ].filter(Boolean), rows);

  const start = ui.sortFromQuery(q, columns, { key: 'value', dir: 'desc' });
  const count = h('p', { class: 'count', role: 'status' });
  const filtered = () => {
    const needle = filter.find.toLowerCase();
    return rows.filter((r) => (!filter.change || r.status === filter.change)
      && (!filter.sector || r.sector === filter.sector)
      && (!needle || `${r.t ?? ''} ${r.name ?? ''} ${r.cusip ?? ''}`.toLowerCase().includes(needle)));
  };
  const saveState = (state) => replaceQuery({
    change: filter.change, sector: filter.sector, find: filter.find,
    sort: state.sort?.key, dir: state.sort?.dir, page: state.page > 1 ? state.page : null,
  });
  const table = ui.dataTable({
    label: `Holdings reported by ${doc.label} for ${cur.periodLabel}`,
    columns, rows: filtered(), sort: start.sort, page: start.page, pageSize: 50,
    onState: saveState,
    empty: ui.emptyState('No holding matches these filters.', 'Clear a filter to see the full list.'),
  });
  const describe = () => {
    const shown = filtered();
    clear(count).append(shown.length === rows.length
      ? `${f.plural(rows.length, 'line')}: ${f.whole(doc.positions)} held at quarter-end${counts.sold_out ? `, ${counts.sold_out} sold out since ${prev?.periodLabel ?? 'the earlier report'}` : ''}.`
      : `${f.plural(shown.length, 'line')} of ${f.whole(rows.length)} match.`);
    return shown;
  };
  const apply = () => {
    table.setRows(describe());
    saveState(table.state);
  };
  describe();

  const sectorChoices = [['', 'All sectors'], ...[...new Set(rows.map((r) => r.sector).filter(Boolean))].sort().map((s) => [s, s])];
  const filters = h('div', { class: 'filters' },
    prev ? ui.selectField({ label: 'Change', value: filter.change, options: STATUS_CHOICES, onChange: (v) => { filter.change = v; apply(); } }) : null,
    sectorsKnown ? ui.selectField({ label: 'Sector', value: filter.sector, options: sectorChoices, onChange: (v) => { filter.sector = v; apply(); } }) : null,
    ui.inputField({ label: 'Find a holding', value: filter.find, placeholder: 'Ticker or name', onChange: (v) => { filter.find = v; apply(); } }));

  const more = doc.rowsShown < doc.rowsTotal
    ? ` The ${f.whole(doc.rowsShown)} largest of ${f.whole(doc.rowsTotal)} lines are shown; the original filing has the full table.`
    : '';

  return {
    title: doc.label,
    node: h('div', null,
      head,
      notes.length ? h('div', { class: 'stack' }, notes.map((n) => ui.callout(n))) : null,
      ui.staleNote('13f', '13F'),
      h('div', { class: 'section' }, tiles),
      h('div', { class: sectorPanel ? 'grid-2 section' : 'section' }, concentration, sectorPanel),
      ui.section('Holdings and changes', {
        sub: prev
          ? `Each position at ${f.date(cur.period)}, labelled by how its share count compares with ${f.date(prev.period)}.`
          : `Each position at ${f.date(cur.period)}.`,
      }, count, h('div', { class: 'panel' }, filters, table.node,
        h('p', { class: 'note' }, 'Shares and values are as reported for quarter-end. The change in value includes price moves as well as trading. The trades behind a change happened at dates and prices the filing does not give.', more)))),
  };
}
