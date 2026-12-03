// Pieces shared by the insider, congress and stock pages.

import { h, external } from '../dom.js';
import * as f from '../format.js';
import * as ui from '../ui.js';

const ACCESSION = /^\d{10}-\d{2}-\d{6}$/;

/** Turn the feed's rows-as-arrays back into objects. */
export function expandFeed(feed) {
  const cols = feed?.columns ?? [];
  return (feed?.rows ?? []).map((row) => Object.fromEntries(cols.map((c, i) => [c, row[i]])));
}

/** Link to the filing's index page on EDGAR. Only real accession numbers get a link. */
export function form4Url(row) {
  if (!ACCESSION.test(String(row.accession ?? '')) || !/^\d+$/.test(String(row.issuerCik ?? ''))) return null;
  return `https://www.sec.gov/Archives/edgar/data/${Number(row.issuerCik)}/${row.accession.replace(/-/g, '')}/${row.accession}-index.html`;
}

export const sideOf = (row) => (row.code === 'P' ? 'buy' : 'sell');

export const ROLES = ['CEO', 'CFO', 'Chair', 'Officer', 'Director', '10% owner', 'Other'];
const ROLE_ORDER = Object.fromEntries(ROLES.map((r, i) => [r, i]));

/** Is this purchase part of one of the feed's clusters? */
export function clusterIndex(clusters) {
  const byIssuer = new Map();
  for (const c of clusters ?? []) {
    if (!byIssuer.has(c.issuerCik)) byIssuer.set(c.issuerCik, []);
    byIssuer.get(c.issuerCik).push(c);
  }
  return (row) => row.code === 'P' && !row.amend
    && (byIssuer.get(row.issuerCik) ?? []).some((c) => row.txDate >= c.from && row.txDate <= c.to);
}

export function insiderColumns({ withCompany = true, inCluster = () => false } = {}) {
  return [
    {
      key: 'filed', label: 'Filed', first: 'desc', sort: (r) => r.acceptedAt ?? r.filedDate,
      render: (r) => h('span', { class: 'nowrap' }, f.date(r.filedDate), h('span', { class: 's' }, `traded ${f.dateShort(r.txDate)}`)),
    },
    withCompany ? {
      key: 'company', label: 'Company', rowHeader: true, sort: (r) => r.ticker ?? r.issuer,
      render: (r) => ui.stockCell(r.ticker, r.issuer, inCluster(r) ? h('span', { class: 's' }, ui.tag('Cluster buying', 'accent')) : null),
    } : null,
    {
      key: 'insider', label: 'Insider', rowHeader: !withCompany, sort: (r) => r.owner,
      render: (r) => h('div', { class: 'cell-main' },
        h('span', { class: 't' }, r.owner, r.owners > 1 ? ` and ${r.owners - 1} more` : ''),
        h('span', { class: 's' }, r.role || r.roleGroup)),
    },
    { key: 'role', label: 'Role', cls: 'p3', first: 'asc', sort: (r) => ROLE_ORDER[r.roleGroup] ?? 9, render: (r) => h('span', { class: 'nowrap' }, r.roleGroup) },
    {
      key: 'side', label: 'Trade', sort: (r) => r.code, first: 'asc',
      render: (r) => {
        const notes = [r.plan ? ui.term('plan', '10b5-1 plan') : null, r.amend ? ui.term('amendment', 'Amended') : null].filter(Boolean);
        return h('span', null, ui.badge(sideOf(r)), notes.length ? h('span', { class: 's nowrap' }, notes.map((n, i) => [i ? ', ' : '', n])) : null);
      },
    },
    { key: 'shares', label: 'Shares', num: true, cls: 'p2', sort: (r) => r.shares, render: (r) => ui.exact(r.shares) },
    { key: 'price', label: 'Trade price', num: true, cls: 'p2', sort: (r) => r.price, render: (r) => (Number.isFinite(r.price) && r.price > 0 ? f.price(r.price) : null) },
    { key: 'value', label: 'Value', num: true, sort: (r) => r.value, render: (r) => (Number.isFinite(r.value) ? h('span', { title: f.moneyFull(r.value) }, f.money(r.value)) : null) },
    {
      key: 'after', label: 'Held after', num: true, cls: 'p3', sort: (r) => r.sharesAfter,
      render: (r) => (Number.isFinite(r.sharesAfter) ? h('span', null, ui.exact(r.sharesAfter), h('span', { class: 's' }, r.ownership === 'I' ? 'indirectly' : 'directly')) : null),
    },
    {
      key: 'link', label: 'Filing', cls: 'p3',
      render: (r) => { const url = form4Url(r); return url ? external(url, 'Form 4') : h('span', { class: 'muted' }, 'Sample'); },
    },
  ].filter(Boolean);
}

export const memberPlace = (r) => [r.chamber, [r.state, r.district].filter(Boolean).join('-')].filter(Boolean).join(', ');

export function congressColumns({ withAsset = true } = {}) {
  return [
    {
      key: 'disclosed', label: 'Disclosed', first: 'desc', sort: (r) => r.disclosedDate,
      render: (r) => h('span', { class: 'nowrap' }, f.date(r.disclosedDate), h('span', { class: 's' }, `traded ${f.dateShort(r.txDate)}`)),
    },
    {
      key: 'lag', label: 'Delay', num: true, cls: 'p3', help: 'lag', sort: (r) => r.lagDays,
      render: (r) => (Number.isFinite(r.lagDays) ? f.days(r.lagDays) : null),
    },
    {
      key: 'member', label: 'Member', rowHeader: true, sort: (r) => r.member,
      render: (r) => h('div', { class: 'cell-main' }, h('span', { class: 't' }, r.member), h('span', { class: 's' }, memberPlace(r))),
    },
    withAsset ? {
      key: 'asset', label: 'Asset', sort: (r) => r.ticker ?? r.asset,
      render: (r) => h('div', { class: 'cell-main' },
        r.ticker ? ui.stockLink(r.ticker) : h('span', { class: 't' }, r.asset ?? f.DASH),
        r.ticker && r.asset ? h('span', { class: 's' }, r.asset) : null),
    } : null,
    {
      key: 'side', label: 'Trade', sort: (r) => r.side, first: 'asc',
      render: (r) => h('span', null, ui.badge(r.side), r.sideDetail ? h('span', { class: 's' }, r.sideDetail) : null),
    },
    {
      key: 'amount', label: 'Amount', num: true, sort: (r) => r.amountMin,
      render: (r) => h('span', { title: r.amountLabel ?? '' }, f.range(r.amountMin, r.amountMax, r.amountLabel)),
    },
    { key: 'owner', label: 'Held by', cls: 'p3', sort: (r) => r.owner, render: (r) => r.owner },
    {
      key: 'link', label: 'Source', cls: 'p3',
      render: (r) => (r.link ? external(r.link, 'Report') : h('span', { class: 'muted' }, r.source === 'sample' ? 'Sample' : f.DASH)),
    },
  ].filter(Boolean);
}

/** Minimum-size choices for trade filters. */
export const MIN_VALUES = [['', 'Any size'], ['10000', '$10K or more'], ['100000', '$100K or more'], ['1000000', '$1M or more'], ['10000000', '$10M or more']];

export function sectorOptions(rows) {
  const set = new Set(rows.map((r) => r.sector).filter(Boolean));
  return [['', 'All sectors'], ...[...set].sort().map((s) => [s, s])];
}
