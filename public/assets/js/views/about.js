// About the data: where each number comes from, how it is refreshed, what it
// cannot tell you, and a glossary.

import { h } from '../dom.js';
import * as f from '../format.js';
import { init, site, health } from '../data.js';
import { GLOSSARY } from '../glossary.js';
import * as ui from '../ui.js';

const JOBS = [
  ['13f', 'Institutional holdings', 'Form 13F reports of the tracked managers, from SEC EDGAR'],
  ['form4', 'Insider trades', 'Form 4 filings from the last 30 days, from SEC EDGAR'],
  ['congress', 'Congressional trades', 'Periodic transaction reports'],
  ['enrich', 'Company details', 'Tickers, sectors and share counts, from SEC EDGAR and OpenFIGI'],
  ['prices', 'Prices', 'Quotes for the most widely held stocks'],
];

const STATE_TEXT = {
  ok: 'Up to date',
  late: 'Behind schedule',
  failing: 'Failing',
  starting: 'First run in progress',
  never: 'Not run yet',
};

function statusTable() {
  const rows = JOBS.map(([job, label, what]) => ({ job, label, what, state: health(job), raw: site.statuses[job] ?? null }));
  return ui.dataTable({
    label: 'Refresh status of each data set',
    rows, pageSize: 10,
    columns: [
      { key: 'label', label: 'Data set', rowHeader: true, render: (r) => h('div', { class: 'cell-main' }, h('span', { class: 't' }, r.label), h('span', { class: 's' }, r.what)) },
      {
        key: 'state', label: 'Status',
        render: (r) => h('span', null,
          r.raw?.sample ? ui.tag('Sample', 'sample') : ui.tag(STATE_TEXT[r.state.state] ?? r.state.state, { ok: 'accent', late: 'warn', failing: 'warn' }[r.state.state] ?? null),
          r.state.state === 'failing' && r.state.error ? h('span', { class: 's' }, r.state.error) : null,
          ...(r.raw?.notes ?? []).slice(0, 3).map((n) => h('span', { class: 's' }, n))),
      },
      { key: 'complete', label: 'Last complete update', render: (r) => (r.state.at ? f.dateTime(r.state.at) : null) },
      { key: 'run', label: 'Last run', cls: 'p2', render: (r) => (r.raw?.lastRunAt ? h('span', null, f.dateTime(r.raw.lastRunAt), h('span', { class: 's' }, `by ${r.raw.lastRunner ?? 'unknown'}`)) : null) },
    ],
  }).node;
}

export async function render() {
  await init();
  const sample = site.mode === 'sample';

  const glossary = h('dl', { class: 'glossary' }, Object.values(GLOSSARY)
    .slice().sort((a, b) => a.term.localeCompare(b.term))
    .map((g) => h('div', null, h('dt', null, g.term), h('dd', null, g.text))));

  const node = h('div', null,
    h('div', { class: 'page-head' },
      h('h1', null, 'About the data'),
      h('p', { class: 'lede' }, 'Paper Trail shows what large investors, company insiders and members of Congress have disclosed in public filings, and how old each disclosure is. It describes filings. It does not recommend, rank or predict anything.')),

    ui.section('Refresh status', {
      sub: sample
        ? 'This copy of the site is showing sample data, so the times below are the moment the sample was generated.'
        : 'When each data set was last checked against its source. Times are in your time zone.',
    }, h('div', { class: 'panel' }, statusTable())),

    h('div', { class: 'section prose' },
      h('h2', null, 'Institutional holdings'),
      h('p', null, 'Investment managers with at least $100 million in certain US-listed securities report their holdings to the SEC each quarter on Form 13F. This site reads those reports from SEC EDGAR for a configurable list of managers, compares each manager\'s latest quarter with the one before, and labels every position NEW, ADDED, REDUCED, SOLD OUT or UNCHANGED by its share count.'),
      h('ul', null,
        h('li', null, 'A 13F is a snapshot of the last day of the quarter and is due up to 45 days later. Positions may have changed, or been closed, since.'),
        h('li', null, 'It covers long positions in listed US equities and some options and convertibles. Cash, short positions, most foreign holdings, bonds and private investments are not in it, so the reported value is not the size of the fund.'),
        h('li', null, 'The trades behind a change happened at dates and prices the filing does not give. Dollar amounts for buying and selling are estimates: change in shares multiplied by the quarter-end price.'),
        h('li', null, 'Amendments are folded in. A manager can also ask the SEC to keep positions confidential for a time; those appear later.'),
        h('li', null, 'Filings identify securities by CUSIP. Tickers are looked up through OpenFIGI, and a holding without a match is listed by name.'),
        h('li', null, 'Stock splits are detected from the filings and confirmed against the company\'s own reported share count where that is possible. A confirmed split restates the earlier share counts; an unconfirmed one is flagged on the row and left out of the buyer and seller counts.')),

      h('h2', null, 'Insider trades'),
      h('p', null, 'Officers, directors and holders of more than 10% of a company report changes in their own holdings on Form 4, within two business days. This site reads every Form 4 from EDGAR\'s daily index for the last 30 days and keeps open-market purchases and sales (transaction codes P and S).'),
      h('ul', null,
        h('li', null, 'Grants, option exercises, shares withheld for tax, gifts and derivative transactions are left out.'),
        h('li', null, 'Several fills on the same day are combined into one row at the average price.'),
        h('li', null, 'Cluster buying means three or more different insiders of one company bought within 14 days. It is a description of the filings, nothing more.'),
        h('li', null, 'A sale under a Rule 10b5-1 plan was scheduled in advance. Amended filings are shown but not counted in totals or clusters.')),

      h('h2', null, 'Congressional trades'),
      h('p', null, 'Members of Congress disclose trades above $1,000 in periodic transaction reports, due within 45 days of the trade. Amounts are reported as ranges. The official index of House filings comes from the Clerk of the House. Trade-level detail, and Senate reports, come from a data provider when one is connected. The Senate\'s own disclosure site is not read automatically: it asks each visitor to accept a usage agreement and offers no bulk download.'),
      h('p', null, 'Federal law (5 U.S.C. § 13107) makes it unlawful to obtain or use these reports for any unlawful purpose, for any commercial purpose other than by news and communications media for dissemination to the general public, to determine or establish a credit rating, or to solicit money for any purpose. Keep that in mind before reusing anything from that page.'),

      h('h2', null, 'Prices'),
      h('p', null, 'Prices come from the connected market-data provider and are requested by the site\'s server, never by your browser. Every price is shown with the time it refers to, and may be delayed. Free data plans are usually licensed for personal use only, which is one reason this site is meant to be kept private.'),

      h('h2', null, 'Who can see this site'),
      h('p', null, site.access === 'private'
        ? 'This site is private. Live data is served only to people signed in to the owner\'s tracker app who have been given access to this section; the server checks each sign-in before it answers.'
        : 'This copy of the site is open to anyone who has its address. It can be made private by connecting it to an app with logins; the README explains how.'),

      h('h2', null, 'Sectors and share counts'),
      h('p', null, 'Sectors are derived from each company\'s SIC industry code on EDGAR and are coarser than index-provider sectors. The share of a company held by tracked investors uses the share count on the cover of its latest annual or quarterly report, and is left blank where EDGAR has no single company-wide figure (for example, companies with several share classes).'),

      h('h2', null, 'What this site does not do'),
      h('ul', null,
        h('li', null, 'It gives no buy or sell recommendations and no scores or forecasts.'),
        h('li', null, 'It does not suggest that following any investor, insider or official produces returns. Filings are late, partial and say nothing about why a trade was made.'),
        h('li', null, 'It is not a substitute for the original filing. Every investor page and insider row links to the source; check it before relying on a figure.')),

      h('h2', null, 'Sample data'),
      h('p', null, 'Until live feeds are connected the site shows generated sample data, marked by a banner on every page. Sample companies are named "Example" with tickers starting EX, and sample people are numbered. To see the sample view on a live site, add ', h('code', null, '?sample=1'), ' to the address before the # sign.')),

    ui.section('Glossary', {}, glossary));

  return { title: 'About the data', node };
}
