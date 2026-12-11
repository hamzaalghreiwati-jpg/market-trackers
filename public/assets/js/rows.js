// Small helpers over feed rows. They touch no page code, so the unit tests can
// load them in Node.

const ACCESSION = /^\d{10}-\d{2}-\d{6}$/;

/** Turn the feed's rows-as-arrays back into objects. */
export function expandFeed(feed) {
  const cols = feed?.columns ?? [];
  return (feed?.rows ?? []).map((row) => Object.fromEntries(cols.map((c, i) => [c, row[i]])));
}

/**
 * Link to the filing's index page on the official register, for checking a
 * trade against the original. It is a plain hyperlink: this site never fetches
 * from it. A filing is listed under the company and under each insider, so
 * either number opens it. Only real accession numbers get a link.
 */
export function form4Url(row) {
  const cik = row.issuerCik ?? row.ownerCik;
  if (!ACCESSION.test(String(row.accession ?? '')) || !/^\d+$/.test(String(cik ?? ''))) return null;
  return `https://www.sec.gov/Archives/edgar/data/${Number(cik)}/${row.accession.replace(/-/g, '')}/${row.accession}-index.html`;
}

export const sideOf = (row) => (row.code === 'P' ? 'buy' : 'sell');

/** Is this purchase part of one of the feed's clusters? Companies are matched on the feed's own company key. */
export function clusterIndex(clusters) {
  const byIssuer = new Map();
  for (const c of clusters ?? []) {
    if (!byIssuer.has(c.issuerKey)) byIssuer.set(c.issuerKey, []);
    byIssuer.get(c.issuerKey).push(c);
  }
  return (row) => row.code === 'P' && !row.amend
    && (byIssuer.get(row.issuerKey) ?? []).some((c) => row.txDate >= c.from && row.txDate <= c.to);
}

/**
 * The free sources used for live data do not carry a company's sector, so the
 * sector column, filter and panel appear only when some row actually has one
 * (the sample data does). Nothing is guessed or filled in.
 */
export const hasSectors = (rows) => (rows ?? []).some((r) => r.sector);

/** Remove the sector column from a column list when no row has a sector. */
export const dropEmptySector = (columns, rows) => (hasSectors(rows) ? columns : columns.filter((c) => c.key !== 'sector'));
