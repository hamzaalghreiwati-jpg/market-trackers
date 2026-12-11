// Cluster buying: several different insiders of the same company buying on
// the open market within a short window. This is a description of what was
// filed, not a signal or a prediction.

import { daysBetween } from '../lib/dates.mjs';

/**
 * One key for "the same company" across rows: its CIK when the source gives
 * one, otherwise its ticker, otherwise its name.
 */
export function issuerKey(row) {
  if (row.issuerCik) return `cik:${Number(row.issuerCik)}`;
  if (row.ticker) return `sym:${String(row.ticker).toUpperCase()}`;
  const name = String(row.issuer ?? '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
  return name ? `name:${name}` : null;
}

/**
 * @param rows   feed rows (objects)
 * @returns one cluster per issuer: the window with the most distinct buyers
 */
export function findClusters(rows, { windowDays = 14, minInsiders = 3 } = {}) {
  const byIssuer = new Map();
  for (const r of rows) {
    const key = r.issuerKey ?? issuerKey(r);
    if (r.code !== 'P' || r.amend || !key || !r.txDate) continue;
    if (!byIssuer.has(key)) byIssuer.set(key, []);
    byIssuer.get(key).push(r);
  }

  const clusters = [];
  for (const [key, list] of byIssuer) {
    list.sort((a, b) => a.txDate.localeCompare(b.txDate));
    let best = null;
    let start = 0;
    for (let end = 0; end < list.length; end += 1) {
      while (daysBetween(list[start].txDate, list[end].txDate) > windowDays) start += 1;
      const windowRows = list.slice(start, end + 1);
      // A person is identified by their own CIK; co-filers on a joint filing count once.
      const insiders = new Set(windowRows.map((r) => r.ownerCik ?? r.owner));
      const value = windowRows.reduce((s, r) => s + (r.value ?? 0), 0);
      if (!best || insiders.size > best.insiders || (insiders.size === best.insiders && value >= best.value)) {
        best = { insiders: insiders.size, value, rows: windowRows };
      }
    }
    if (!best || best.insiders < minInsiders) continue;

    const perOwner = new Map();
    for (const r of best.rows) {
      const k = r.ownerCik ?? r.owner;
      const o = perOwner.get(k) ?? { name: r.owner, role: r.roleGroup, value: 0, shares: 0 };
      o.value += r.value ?? 0;
      o.shares += r.shares ?? 0;
      perOwner.set(k, o);
    }
    const first = best.rows[0];
    clusters.push({
      issuerKey: key,
      issuerCik: first.issuerCik ?? null,
      ticker: first.ticker ?? null,
      issuer: first.issuer,
      sector: first.sector ?? null,
      insiders: best.insiders,
      trades: best.rows.length,
      from: best.rows[0].txDate,
      to: best.rows[best.rows.length - 1].txDate,
      value: Math.round(best.value),
      shares: Math.round(best.rows.reduce((s, r) => s + (r.shares ?? 0), 0)),
      latestFiledDate: best.rows.map((r) => r.filedDate ?? '').sort().pop() || null,
      owners: [...perOwner.values()].sort((a, b) => b.value - a.value).slice(0, 6).map((o) => ({ ...o, value: Math.round(o.value), shares: Math.round(o.shares) })),
    });
  }
  return clusters.sort((a, b) => b.insiders - a.insiders || b.value - a.value);
}

export function inCluster(row, cluster) {
  return row.code === 'P' && !row.amend && (row.issuerKey ?? issuerKey(row)) === cluster.issuerKey && row.txDate >= cluster.from && row.txDate <= cluster.to;
}
