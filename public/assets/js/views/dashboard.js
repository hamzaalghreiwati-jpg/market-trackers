// Dashboard: how current each data set is, then what the latest filings show.

import { h } from '../dom.js';
import * as f from '../format.js';
import { loadAll, now, site, health } from '../data.js';
import { href } from '../router.js';
import * as ui from '../ui.js';

const ageText = (n) => (n <= 0 ? 'Under a day' : f.days(n));

/* ---------- how current the data is ---------- */

function freshnessRows(d, f4, cg, clock) {
  const rows = [];

  if (d) {
    const lag = Math.max(0, f.daysBetween(d.period, d.latestFiledDate) ?? 0);
    const since = f.daysSince(d.latestFiledDate, clock) ?? 0;
    rows.push({
      name: 'Institutional holdings', to: href('/investors'), form: ui.term('13f', 'Form 13F'), lag, since,
      big: ageText(lag + since), bigSub: 'since the quarter ended',
      label: `Holdings are ${f.days(lag + since)} old: ${f.days(lag)} from quarter-end to the latest filing, and ${f.days(since)} since that filing.`,
      facts: [
        ['Holdings as of', `${f.date(d.period)} (${d.periodLabel})`],
        ['Filed', f.dateRange(d.firstFiledDate, d.latestFiledDate)],
        ['Investors filed', `${d.coverage.filed} of ${d.coverage.tracked}`],
        ui.updatedPair('13f', d),
      ],
    });
  } else {
    rows.push({ name: 'Institutional holdings', to: href('/investors'), form: ui.term('13f', 'Form 13F'), missing: 'No 13F data has been loaded yet.' });
  }

  if (f4) {
    const lag = Math.max(0, f4.stats.medianLagDays ?? 0);
    const since = f.daysSince(f4.stats.latestFiledDate, clock) ?? 0;
    rows.push({
      name: 'Insider trades', to: href('/insiders'), form: ui.term('form4', 'Form 4'), lag, since,
      big: ageText(lag + since), bigSub: 'typical age of the newest trades',
      label: `The newest insider trades are typically ${f.days(lag + since)} old: a median of ${f.days(lag)} from trade to filing, and ${f.days(since)} since the latest filing.`,
      facts: [
        ['Filed', f.dateRange(f4.stats.firstFiledDate, f4.stats.latestFiledDate)],
        ['Typical delay', `${f.days(lag)} from trade to filing`],
        ['Filing days loaded', `${f4.coverage.daysDone} of ${f4.coverage.daysTotal}`],
        ui.updatedPair('form4', f4),
      ],
    });
  } else {
    rows.push({ name: 'Insider trades', to: href('/insiders'), form: ui.term('form4', 'Form 4'), missing: 'No Form 4 data has been loaded yet.' });
  }

  if (cg && cg.stats.trades > 0) {
    const lag = Math.max(0, cg.stats.medianLagDays ?? 0);
    const since = f.daysSince(cg.stats.latestDisclosedDate, clock) ?? 0;
    rows.push({
      name: 'Congressional trades', to: href('/congress'), form: ui.term('ptr', 'Periodic transaction reports'), lag, since,
      big: ageText(lag + since), bigSub: 'typical age of the newest trades',
      label: `The newest congressional trades are typically ${f.days(lag + since)} old: a median of ${f.days(lag)} from trade to disclosure, and ${f.days(since)} since the latest disclosure.`,
      facts: [
        ['Disclosed', f.dateRange(cg.stats.firstDisclosedDate, cg.stats.latestDisclosedDate)],
        ['Typical delay', `${f.days(lag)} from trade to disclosure`],
        ui.updatedPair('congress', cg),
      ],
    });
  } else if (cg && cg.stats.houseFilings > 0) {
    const since = f.daysSince(cg.stats.latestHouseFilingDate, clock) ?? 0;
    rows.push({
      name: 'Congressional trades', to: href('/congress'), form: ui.term('ptr', 'Periodic transaction reports'), lag: 0, since,
      big: ageText(since), bigSub: 'since the newest House filing',
      label: `The newest House filing on record is ${f.days(since)} old. Trade details are not connected.`,
      facts: [['Newest House filing', f.date(cg.stats.latestHouseFilingDate)], ['Trade details', 'not connected'], ui.updatedPair('congress', cg)],
    });
  } else {
    rows.push({ name: 'Congressional trades', to: href('/congress'), form: ui.term('ptr', 'Periodic transaction reports'), missing: 'No congressional disclosures have been loaded yet.' });
  }
  return rows;
}

function priceLine(px) {
  if (px) {
    const newest = Object.values(px.quotes ?? {}).map((q) => q.asOf).filter(Boolean).sort().pop();
    return `Prices come from ${px.source?.label ?? 'the connected provider'}; the newest quote is from ${f.dateTime(newest)}. Every price on this site shows its own time.`;
  }
  return health('prices').state === 'never'
    ? 'No price feed is connected, so no prices are shown.'
    : 'No price snapshot is available right now. Stock pages still request a quote when opened.';
}

function freshness(d, f4, cg, px, clock) {
  const rows = freshnessRows(d, f4, cg, clock);
  const longest = Math.max(0, ...rows.map((r) => (r.missing ? 0 : r.lag + r.since)));
  const scale = Math.max(90, Math.ceil(longest / 30) * 30);
  const ticks = [0, 1, 2, 3].map((i) => Math.round((scale / 3) * i));

  const panel = h('div', { class: 'panel fresh' },
    rows.map((r) => h('div', { class: 'fresh-row' },
      h('div', { class: 'fresh-name' }, h('a', { href: r.to }, r.name), h('span', null, r.form)),
      r.missing
        ? h('p', { class: 'muted small' }, r.missing, site.mode === 'live' ? ' The first refresh takes several scheduled runs.' : '')
        : ui.ageBar({ lag: r.lag, since: r.since, scale, label: r.label }),
      r.missing ? h('div') : h('div', { class: 'fresh-age' }, h('strong', null, r.big), h('span', null, r.bigSub)),
      r.missing ? null : h('div', { class: 'fresh-facts' }, ui.asOf(r.facts)))),
    h('div', { class: 'fresh-axis', 'aria-hidden': 'true' }, h('div', { class: 'ticks' },
      ticks.map((t, i) => h('span', { style: { left: `${(i / 3) * 100}%` } }, t === 0 ? '0' : `${t} days`)))),
    h('div', { class: 'fresh-foot' },
      h('span', { class: 'key' }, h('i', { class: 'k-lag' }), 'Delay between the event and its filing'),
      h('span', { class: 'key' }, h('i', { class: 'k-since' }), 'Time since the newest filing'),
      h('span', null, priceLine(px))));

  return ui.section('How current the data is', {
    sub: 'Filings arrive after the fact. Each bar adds the reporting delay to the time since the newest filing, on one scale of days.',
  }, panel);
}

/* ---------- institutional activity ---------- */

function rankList(title, how, rows, renderRow, emptyText) {
  return h('section', null,
    h('h3', null, title),
    h('p', { class: 'how' }, how),
    rows.length
      ? h('ol', { class: 'rank' }, rows.map((r, i) => {
        const { who, value } = renderRow(r);
        return h('li', null, h('span', { class: 'n', 'aria-hidden': 'true' }, i + 1), h('div', { class: 'who' }, who), h('div', { class: 'val' }, value));
      }))
      : h('p', { class: 'muted small' }, emptyText));
}

const who = (r) => [ui.stockLink(r.t), h('span', { class: 's' }, r.name)];

function institutions(d) {
  if (!d) {
    return ui.section('Institutional activity', {}, h('div', { class: 'panel' },
      ui.emptyState('No 13F data has been loaded yet.', 'This section fills in when the first refresh completes.')));
  }
  const c = d.coverage;
  const missing = c.missing ?? [];
  const sub = h('span', null,
    `Changes between the ${d.prevPeriodLabel} and ${d.periodLabel} reports of ${c.comparable} tracked investors. `,
    missing.length ? [`Not included yet: `, missing.map((m, i) => [i ? ', ' : '', ui.investorLink(m.cik, m.label)]), '.'] : null);

  const trio = h('div', { class: 'panel trio' },
    rankList('Most bought', h('span', null, 'Ranked by how many tracked investors opened or added to the position. Dollar amounts are ', ui.term('estflow', 'estimates'), '.'),
      d.mostBought.slice(0, 5),
      (r) => ({ who: who(r), value: [ui.dirText('up', `${r.buyers} ${r.buyers === 1 ? 'investor' : 'investors'}`), h('span', { class: 's' }, `about ${f.money(r.estBought)}`)] }),
      'No tracked investor opened or added to a position.'),
    rankList('Most sold', h('span', null, 'Ranked by how many tracked investors reduced or closed the position. Dollar amounts are ', ui.term('estflow', 'estimates'), '.'),
      d.mostSold.slice(0, 5),
      (r) => ({ who: who(r), value: [ui.dirText('down', `${r.sellers} ${r.sellers === 1 ? 'investor' : 'investors'}`), h('span', { class: 's' }, `about ${f.money(r.estSold)}`)] }),
      'No tracked investor reduced or closed a position.'),
    rankList('Largest new positions', `Positions that were not in the investor's ${d.prevPeriodLabel} report, by value at quarter-end.`,
      d.largestNew.slice(0, 5),
      (r) => ({ who: who(r), value: [f.money(r.value), h('span', { class: 's' }, ui.investorLink(r.cik, r.label))] }),
      'No new positions were reported.'));

  return ui.section(`Institutional activity, ${d.periodLabel}`, {
    sub,
    asof: ui.asOf([
      ['Holdings as of', f.date(d.period)],
      ['Filed', f.dateRange(d.firstFiledDate, d.latestFiledDate)],
      ['Compared with', `${d.prevPeriodLabel} (${f.date(d.prevPeriod)})`],
      ui.updatedPair('13f', d),
    ]),
  }, ui.staleNote('13f', '13F'), trio);
}

/* ---------- consensus holdings ---------- */

function priceCell(q) {
  if (!q || !Number.isFinite(q.p)) return null;
  return h('span', null, f.price(q.p), h('span', { class: 's' }, f.stamp(q.asOf)));
}

function consensus(d, px) {
  if (!d || !d.consensus?.length) return null;
  const quotes = px?.quotes ?? null;
  const columns = [
    { key: 'stock', label: 'Stock', rowHeader: true, sort: (r) => r.t, render: (r) => ui.stockCell(r.t, r.name) },
    d.consensus.some((r) => r.sector) ? { key: 'sector', label: 'Sector', cls: 'p3', sort: (r) => r.sector, render: (r) => r.sector } : null,
    { key: 'holders', label: 'Held by', num: true, sort: (r) => r.holders, render: (r) => `${r.holders} of ${d.coverage.filed}` },
    { key: 'buyers', label: 'Buyers', num: true, cls: 'p2', sort: (r) => r.buyers, render: (r) => ui.sideCount(r.buyers, 'up') },
    { key: 'sellers', label: 'Sellers', num: true, cls: 'p2', sort: (r) => r.sellers, render: (r) => ui.sideCount(r.sellers, 'down') },
    { key: 'value', label: 'Value held', num: true, help: 'reported', sort: (r) => r.value, render: (r) => f.money(r.value) },
    { key: 'net', label: 'Net change, est.', num: true, cls: 'p3', help: 'estflow', sort: (r) => r.net, render: (r) => ui.delta(r.net, f.money(r.net, { sign: true })) },
    quotes ? { key: 'price', label: 'Latest price', num: true, cls: 'p2', sort: (r) => quotes[r.t]?.p, render: (r) => priceCell(quotes[r.t]) } : null,
  ].filter(Boolean);

  const table = ui.dataTable({
    label: `Stocks held by the most tracked investors, ${d.periodLabel}`,
    columns, rows: d.consensus, pageSize: 15,
  });

  return ui.section('Held by the most investors', {
    sub: h('span', null, 'Stocks that appear in the most ', ui.term('consensus', 'tracked portfolios'), ', ranked by number of holders and then by value held. Buyers opened or added to the position during the quarter; sellers reduced or closed it.'),
    asof: ui.asOf([
      ['Holdings as of', f.date(d.period)],
      ['Filed', f.dateRange(d.firstFiledDate, d.latestFiledDate)],
      quotes ? ['Prices', 'time shown under each price'] : null,
      ui.updatedPair('13f', d),
    ]),
  }, h('div', { class: 'panel' }, table.node, h('p', { class: 'more' }, h('a', { href: href('/stocks') }, 'See every stock held by two or more tracked investors'))));
}

/* ---------- insider clusters and congressional trades ---------- */

function clusters(f4) {
  const title = 'Insider cluster buying';
  if (!f4) {
    return ui.section(title, {}, h('div', { class: 'panel' }, ui.emptyState('No Form 4 data has been loaded yet.', 'This section fills in when the first refresh completes.')));
  }
  const w = f4.window;
  const list = f4.clusters ?? [];
  const body = list.length
    ? h('ul', { class: 'rank plain panel-pad' }, list.slice(0, 5).map((c) => h('li', null,
      h('div', { class: 'who' }, c.ticker ? ui.stockLink(c.ticker) : h('span', { class: 't' }, c.issuer), h('span', { class: 's' }, c.ticker ? c.issuer : '')),
      h('div', { class: 'val' },
        ui.dirText('up', `${c.insiders} insiders bought`),
        h('span', { class: 's' }, `${f.money(c.value)} in total, ${f.dateRange(c.from, c.to)}`)))))
    : ui.emptyState('No cluster buying in this window.', `No company had ${w.clusterMinInsiders} or more insiders buying within ${w.clusterWindowDays} days.`);

  return ui.section(title, {
    sub: h('span', null, `Companies where ${w.clusterMinInsiders} or more insiders made `, ui.term('openmarket', 'open-market'), ` purchases within ${w.clusterWindowDays} days.`),
    asof: ui.asOf([
      ['Filed', f.dateRange(f4.stats.firstFiledDate, f4.stats.latestFiledDate)],
      ['Trades dated', 'shown per cluster'],
      ui.updatedPair('form4', f4),
    ]),
  }, ui.staleNote('form4', 'Form 4'),
  h('div', { class: 'panel' }, body, h('p', { class: 'more' }, h('a', { href: href('/insiders') }, `See all ${f.whole(f4.stats.filings)} insider trades from the last ${w.days} days`))));
}

function congress(cg) {
  const title = 'Latest congressional trades';
  if (!cg || (!cg.stats.trades && !cg.stats.houseFilings)) {
    return ui.section(title, {}, h('div', { class: 'panel' }, ui.emptyState('No congressional disclosures have been loaded yet.', 'This section fills in when the first refresh completes.')));
  }

  const place = (x) => [x.chamber, x.state].filter(Boolean).join(', ');
  const body = cg.latest?.length
    ? h('ul', { class: 'rank plain panel-pad' }, cg.latest.map((r) => h('li', null,
      h('div', { class: 'who' },
        h('span', { class: 't' }, r.member),
        h('span', { class: 's' }, `${place(r)}. Traded ${f.dateShort(r.txDate)}, disclosed ${f.dateShort(r.disclosedDate)}.`)),
      h('div', { class: 'val' },
        h('span', null, ui.badge(r.side), ' ', r.ticker ? ui.stockLink(r.ticker) : h('span', null, r.asset)),
        h('span', { class: 's' }, f.range(r.amountMin, r.amountMax, r.amountLabel))))))
    : h('ul', { class: 'rank plain panel-pad' }, (cg.latestFilings ?? []).map((x) => h('li', null,
      h('div', { class: 'who' }, h('span', { class: 't' }, x.member), h('span', { class: 's' }, place(x))),
      h('div', { class: 'val' }, f.date(x.filedDate)))));

  const s = cg.stats;
  return ui.section(title, {
    sub: h('span', null, 'From ', ui.term('ptr', 'periodic transaction reports'), '. Amounts are disclosed as ranges, and a report can arrive up to 45 days after the trade.'),
    asof: ui.asOf(s.trades
      ? [['Disclosed', f.dateRange(s.firstDisclosedDate, s.latestDisclosedDate)], ['Trades dated', 'shown per row'], ui.updatedPair('congress', cg)]
      : [['Newest House filing', f.date(s.latestHouseFilingDate)], ui.updatedPair('congress', cg)]),
  }, ui.staleNote('congress', 'congressional'),
  h('div', { class: 'panel' }, body, h('p', { class: 'more' }, h('a', { href: href('/congress') }, s.trades ? `See all ${f.whole(s.trades)} disclosed trades` : 'See the House filings on record'))));
}

export async function render() {
  const [d, f4, cg, px] = await loadAll(['13f/dashboard.json', 'form4/summary.json', 'congress/summary.json', 'prices/snapshot.json']);
  const node = h('div', null,
    h('div', { class: 'page-head' },
      h('h1', null, 'What the filings show'),
      h('p', { class: 'lede' }, 'Positions and trades as disclosed by large investors, company insiders and members of Congress. Every section states the dates its data describes and when it was filed.')),
    freshness(d, f4, cg, px, now()),
    institutions(d),
    consensus(d, px),
    h('div', { class: 'grid-2' }, clusters(f4), congress(cg)));
  return { title: 'Dashboard', node };
}
