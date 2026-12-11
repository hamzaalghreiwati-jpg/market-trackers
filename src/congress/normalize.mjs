// Normalises congressional periodic transaction report (PTR) rows from any
// provider into one shape.

import { createHash } from 'node:crypto';
import { canonTicker } from '../lib/tickers.mjs';
import { anyToIso, daysBetween } from '../lib/dates.mjs';

/** "$1,001 - $15,000" -> { min: 1001, max: 15000 }; "Over $50,000,000" -> { min: 50000000, max: null } */
export function parseAmount(label) {
  const text = String(label ?? '').trim();
  if (!text) return { min: null, max: null, label: null };
  const nums = [...text.matchAll(/\$?\s*([\d][\d,]*(?:\.\d+)?)/g)].map((m) => Number(m[1].replace(/,/g, ''))).filter((n) => Number.isFinite(n));
  if (nums.length >= 2) return { min: Math.min(nums[0], nums[1]), max: Math.max(nums[0], nums[1]), label: text };
  if (nums.length === 1) return /over|\+|more than|above/i.test(text) ? { min: nums[0], max: null, label: text } : { min: nums[0], max: nums[0], label: text };
  return { min: null, max: null, label: text };
}

export function tradeSide(typeText) {
  const t = String(typeText ?? '').toLowerCase();
  if (/purchase|buy/.test(t)) return { side: 'buy', detail: null };
  if (/sale|sell|sold/.test(t)) return { side: 'sell', detail: /partial/.test(t) ? 'partial' : /full/.test(t) ? 'full' : null };
  if (/exchange/.test(t)) return { side: 'exchange', detail: null };
  return { side: 'other', detail: null };
}

export function ownerLabel(text) {
  const t = String(text ?? '').trim().toLowerCase();
  if (!t || t === '--') return null;
  if (t === 'sp' || t.startsWith('spouse')) return 'Spouse';
  if (t === 'jt' || t.startsWith('joint')) return 'Joint';
  if (t === 'dc' || t.startsWith('dependent') || t.startsWith('child')) return 'Dependent child';
  if (t === 'self') return 'Self';
  return text.trim();
}

/**
 * A stable id for one transaction. `seq` is the position inside a report; it keeps two identical
 * lines of the same report (two purchases of the same stock on the same day) from collapsing into one.
 */
export function tradeId(r) {
  const parts = [r.chamber, r.member, r.ticker ?? r.asset, r.txDate, r.typeText, r.amountLabel, r.owner, r.link].map((x) => x ?? '').join('|');
  return createHash('sha1')
    .update(r.seq == null ? parts : `${parts}|${r.seq}`)
    .digest('hex')
    .slice(0, 16);
}

/**
 * @param raw fields: chamber, member, state, district, symbol, asset, assetType, typeText,
 *            txDate, disclosedDate, amount, owner, link, comment, seq (optional, see tradeId)
 */
export function normalizeTrade(raw, source) {
  const txDate = anyToIso(raw.txDate);
  const disclosedDate = anyToIso(raw.disclosedDate);
  if (!txDate && !disclosedDate) return null;
  const amount = parseAmount(raw.amount);
  const { side, detail } = tradeSide(raw.typeText);
  const row = {
    chamber: raw.chamber,
    member: String(raw.member ?? '').replace(/\s+/g, ' ').trim() || 'Unknown',
    state: raw.state || null,
    district: raw.district || null,
    ticker: canonTicker(raw.symbol),
    asset: String(raw.asset ?? '').replace(/\s+/g, ' ').trim() || null,
    assetType: raw.assetType || null,
    side,
    sideDetail: detail,
    typeText: raw.typeText || null,
    txDate,
    disclosedDate,
    lagDays: txDate && disclosedDate ? Math.max(0, daysBetween(txDate, disclosedDate)) : null,
    amountMin: amount.min,
    amountMax: amount.max,
    amountLabel: amount.label,
    owner: ownerLabel(raw.owner),
    link: /^https:\/\//.test(raw.link ?? '') ? raw.link : null,
    comment: raw.comment ? String(raw.comment).replace(/\s+/g, ' ').trim().slice(0, 200) : null,
    source,
  };
  row.id = tradeId({ ...row, seq: raw.seq ?? null });
  return row;
}
