// Positions of one 13F filing: the key that identifies a holding and the step
// that collapses repeated lines into one position.

export const positionKey = (p) => `${p.cusip}|${p.putCall ?? ''}|${p.type}`;

/**
 * A manager can list the same security on several lines (one per co-manager
 * combination or voting split). Collapse them into one position per security,
 * put/call and share type. `ticker` keeps the first one a line carried.
 */
export function aggregatePositions(rows) {
  const map = new Map();
  for (const r of rows) {
    const k = positionKey(r);
    let p = map.get(k);
    if (!p) {
      p = { k, cusip: r.cusip, issuer: r.issuer, cls: r.cls, putCall: r.putCall, type: r.type, ticker: r.ticker ?? null, value: 0, shares: 0, lines: 0 };
      map.set(k, p);
    }
    if (!p.ticker && r.ticker) p.ticker = r.ticker;
    p.value += r.value;
    p.shares += r.shares;
    p.lines += 1;
  }
  return [...map.values()].sort((a, b) => b.value - a.value);
}
