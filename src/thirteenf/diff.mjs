// Quarter-over-quarter comparison of one manager's 13F positions.

export const STATUS = Object.freeze({
  NEW: 'new',
  ADDED: 'added',
  REDUCED: 'reduced',
  SOLD_OUT: 'sold_out',
  UNCHANGED: 'unchanged',
});

/** Label a position by comparing share counts in the two quarters. */
export function classify(curShares, prevShares) {
  const c = curShares ?? 0;
  const p = prevShares ?? 0;
  if (p <= 0 && c > 0) return STATUS.NEW;
  if (p > 0 && c <= 0) return STATUS.SOLD_OUT;
  if (c > p) return STATUS.ADDED;
  if (c < p) return STATUS.REDUCED;
  return STATUS.UNCHANGED;
}

export const SPLIT_RATIOS = [1.5, 2, 3, 4, 5, 6, 7, 8, 10, 12, 15, 20, 25, 30, 40, 50];

/** How closely a share count must match a split ratio to count as "did not trade". */
export const SHARE_MATCH = 0.005;

/**
 * Does the change in implied price (value / shares) agree with a split of this
 * ratio? The price ratio has to sit closer to the split ratio than to "no
 * split" (half-way in log terms), and never more than about 57% off.
 * `ratio` is signed: 4 for a 4-for-1 split, 0.25 for a 1-for-4 reverse split.
 */
export function priceFits(priceRatio, ratio) {
  if (!(priceRatio > 0) || !(ratio > 0)) return false;
  return Math.abs(Math.log(priceRatio / ratio)) < Math.min(Math.abs(Math.log(ratio)) / 2, 0.45);
}

/**
 * A stock split changes the share count without any trading. 13F filings do
 * not flag splits, so look for the signature: the share count moved by an
 * almost exact split ratio while the implied price moved the opposite way by
 * about the same ratio. Returns { ratio, reverse } or null.
 *
 * One manager's filing alone cannot tell a split from a purchase made after a
 * price fall, so this is only a suspicion; aggregate.mjs decides whether the
 * evidence across holders (and the company's reported share count) confirms it.
 */
export function splitSuspect(cur, prev) {
  if (!cur || !prev) return null;
  if (!(cur.shares > 0 && prev.shares > 0 && cur.value > 0 && prev.value > 0)) return null;
  const shareRatio = cur.shares / prev.shares;
  const priceRatio = (prev.value / prev.shares) / (cur.value / cur.shares);
  for (const r of SPLIT_RATIOS) {
    for (const ratio of [r, 1 / r]) {
      if (Math.abs(shareRatio / ratio - 1) < SHARE_MATCH && priceFits(priceRatio, ratio)) {
        return { ratio: r, reverse: ratio < 1 };
      }
    }
  }
  return null;
}

function toRow(cur, prev, hasPrev) {
  const base = cur ?? prev;
  const shares = cur?.shares ?? 0;
  const prevShares = prev?.shares ?? 0;
  const value = cur?.value ?? 0;
  const prevValue = prev?.value ?? 0;
  return {
    k: base.k,
    cusip: base.cusip,
    issuer: base.issuer,
    cls: base.cls,
    putCall: base.putCall ?? null,
    type: base.type,
    value,
    shares,
    prevValue: hasPrev ? prevValue : null,
    prevShares: hasPrev ? prevShares : null,
    status: hasPrev ? classify(shares, prevShares) : null,
    dShares: hasPrev ? shares - prevShares : null,
    dPct: hasPrev && prevShares > 0 ? (shares - prevShares) / prevShares : null,
    dValue: hasPrev ? value - prevValue : null,
    split: hasPrev && cur && prev && base.type === 'SH' && !base.putCall ? splitSuspect(cur, prev) : null,
  };
}

/**
 * @param cur  positions for the latest quarter
 * @param prev positions for the quarter before, or null when there is nothing to compare with
 */
export function diffPositions(cur, prev) {
  const hasPrev = Array.isArray(prev);
  const prevMap = new Map((prev ?? []).map((p) => [p.k, p]));
  const rows = [];
  for (const c of cur) {
    const p = prevMap.get(c.k) ?? null;
    prevMap.delete(c.k);
    rows.push(toRow(c, p, hasPrev));
  }
  for (const p of prevMap.values()) rows.push(toRow(null, p, hasPrev));
  return rows;
}

/**
 * When a company changes its CUSIP (reincorporation, merger paperwork) the
 * same holding shows up as one "sold out" row and one "new" row. If both rows
 * map to the same ticker, fold them back into a single position.
 */
export function mergeCusipChanges(rows) {
  const byKey = new Map();
  for (const r of rows) {
    if (!r.ticker || (r.status !== STATUS.NEW && r.status !== STATUS.SOLD_OUT)) continue;
    const key = `${r.ticker}|${r.putCall ?? ''}|${r.type}`;
    if (!byKey.has(key)) byKey.set(key, []);
    byKey.get(key).push(r);
  }
  const drop = new Set();
  for (const group of byKey.values()) {
    if (group.length !== 2) continue;
    const opened = group.find((r) => r.status === STATUS.NEW);
    const closed = group.find((r) => r.status === STATUS.SOLD_OUT);
    if (!opened || !closed) continue;
    opened.prevShares = closed.prevShares;
    opened.prevValue = closed.prevValue;
    opened.status = classify(opened.shares, opened.prevShares);
    opened.dShares = opened.shares - opened.prevShares;
    opened.dPct = opened.prevShares > 0 ? opened.dShares / opened.prevShares : null;
    opened.dValue = opened.value - opened.prevValue;
    opened.cusipChanged = closed.cusip;
    opened.split = opened.type === 'SH' && !opened.putCall
      ? splitSuspect({ shares: opened.shares, value: opened.value }, { shares: opened.prevShares, value: opened.prevValue })
      : null;
    drop.add(closed);
  }
  return drop.size ? rows.filter((r) => !drop.has(r)) : rows;
}
