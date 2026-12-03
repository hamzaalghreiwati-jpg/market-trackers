// The tracked managers and the state of each one's latest 13F.

import { h } from '../dom.js';
import * as f from '../format.js';
import { load } from '../data.js';
import { href, replaceQuery } from '../router.js';
import * as ui from '../ui.js';

export async function render(route) {
  const doc = await load('13f/managers.json');
  const head = h('div', { class: 'page-head' },
    h('h1', null, 'Tracked investors'),
    h('p', { class: 'lede' }, 'Investment managers whose quarterly ', ui.term('13f', 'Form 13F'), ' holdings reports this site follows. Open one to see what it held at quarter-end and what changed since the quarter before.'));

  if (!doc) {
    return { title: 'Investors', node: h('div', null, head, h('div', { class: 'panel' }, ui.emptyState('No 13F data has been loaded yet.', 'The list appears when the first refresh completes.'))) };
  }

  const buys = (m) => (m.counts && m.comparable ? m.counts.new + m.counts.added : null);
  const sells = (m) => (m.counts && m.comparable ? m.counts.reduced + m.counts.sold_out : null);

  const columns = [
    {
      key: 'name', label: 'Investor', rowHeader: true, sort: (m) => m.label,
      render: (m) => h('div', { class: 'cell-main' },
        h('a', { class: 't', href: href(`/investor/${m.cik}`) }, m.label),
        m.status !== 'ok' && m.statusText ? h('span', { class: 's' }, m.statusText) : null),
    },
    {
      key: 'period', label: 'Report', first: 'desc', sort: (m) => (m.period ? `${m.period} ${m.filedDate ?? ''}` : null),
      render: (m) => (m.period ? h('span', { class: 'nowrap' }, m.periodLabel, h('span', { class: 's' }, `filed ${f.date(m.filedDate)}`)) : null),
    },
    {
      key: 'value', label: 'Reported value', num: true, help: 'reported', sort: (m) => m.value,
      render: (m) => (m.value != null ? h('span', null, f.money(m.value),
        m.valueChange != null ? h('span', { class: 's' }, `${f.pct(m.valueChange, { sign: true })} on ${f.quarter(m.prevPeriod)}`) : null) : null),
    },
    { key: 'positions', label: 'Positions', num: true, cls: 'p2', sort: (m) => m.positions, render: (m) => (m.positions != null ? f.whole(m.positions) : null) },
    {
      key: 'buys', label: 'Opened or added', num: true, cls: 'p2', sort: buys,
      render: (m) => (buys(m) == null ? null : h('span', null, ui.sideCount(buys(m), 'up'), h('span', { class: 's' }, `${m.counts.new} new`))),
    },
    {
      key: 'sells', label: 'Reduced or closed', num: true, cls: 'p2', sort: sells,
      render: (m) => (sells(m) == null ? null : h('span', null, ui.sideCount(sells(m), 'down'), h('span', { class: 's' }, `${m.counts.sold_out} sold out`))),
    },
    {
      key: 'top', label: 'Largest holdings', cls: 'p3',
      render: (m) => (m.top?.length ? h('span', null, m.top.map((t, i) => [i ? ', ' : '', h('span', { class: 'nowrap' }, t.t ? ui.stockLink(t.t) : t.name, ` ${f.pct(t.w)}`)])) : null),
    },
    { key: 'top10', label: 'Top 10 share', num: true, cls: 'p3', help: 'concentration', sort: (m) => m.top10, render: (m) => (m.top10 != null ? ui.weight(m.top10) : null) },
  ];

  const start = ui.sortFromQuery(route.query, columns, { key: 'value', dir: 'desc' });
  const table = ui.dataTable({
    label: 'Tracked investors and their latest 13F reports',
    columns, rows: doc.managers, sort: start.sort, page: start.page, pageSize: 50,
    onState: ({ sort, page }) => replaceQuery({ sort: sort?.key, dir: sort?.dir, page: page > 1 ? page : null }),
  });

  const c = doc.coverage;
  return {
    title: 'Investors',
    node: h('div', null,
      head,
      ui.asOf([
        ['Latest quarter', `${doc.periodLabel} (holdings as of ${f.date(doc.period)})`],
        ['Filed', f.dateRange(doc.firstFiledDate, doc.latestFiledDate)],
        ['Reports in', `${c.filed} of ${c.tracked}`],
        ui.updatedPair('13f', doc),
      ]),
      h('div', { class: 'section' }, ui.staleNote('13f', '13F'),
        h('div', { class: 'panel' }, table.node,
          h('p', { class: 'note' }, 'The change in reported value compares two quarter-end snapshots, so it reflects price moves as well as trading. Managers shown with an older quarter have not filed for ', doc.periodLabel, ' yet (filing deadline ', f.date(doc.deadline), ').'))),
      h('p', { class: 'section muted small' }, 'This list is set in the file config/managers.json in the site\'s repository. Adding or removing a manager takes its SEC CIK number; the README explains how.')),
  };
}
