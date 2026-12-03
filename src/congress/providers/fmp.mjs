// Congressional trades from Financial Modeling Prep (FMP).
//
// Endpoints (https://site.financialmodelingprep.com/developer/docs):
//   /stable/senate-latest   /stable/house-latest
// On FMP's free plan each call returns only the first page, at most 25 rows, so
// this tracker polls several times a day and keeps what it has already seen.
// FMP's terms require a licence to display or redistribute its data publicly.

import { getJson, HttpError } from '../../lib/http.mjs';
import { normalizeTrade } from '../normalize.mjs';

const BASE = 'https://financialmodelingprep.com/stable';

function pick(obj, ...keys) {
  for (const k of keys) if (obj[k] != null && obj[k] !== '') return obj[k];
  return null;
}

export function normalizeFmpRow(item, chamber) {
  const district = String(pick(item, 'district') ?? '').trim().toUpperCase();
  let state = null;
  let districtNo = null;
  if (/^[A-Z]{2}\d{0,2}$/.test(district)) { state = district.slice(0, 2); districtNo = district.slice(2) || null; }
  const first = pick(item, 'firstName') ?? '';
  const last = pick(item, 'lastName') ?? '';
  return normalizeTrade({
    chamber,
    member: `${first} ${last}`.trim() || pick(item, 'office', 'representative', 'senator'),
    state,
    district: chamber === 'House' ? districtNo : null,
    symbol: pick(item, 'symbol', 'ticker'),
    asset: pick(item, 'assetDescription', 'asset'),
    assetType: pick(item, 'assetType'),
    typeText: pick(item, 'type', 'transactionType'),
    txDate: pick(item, 'transactionDate'),
    disclosedDate: pick(item, 'disclosureDate', 'dateRecieved', 'dateReceived'),
    amount: pick(item, 'amount'),
    owner: pick(item, 'owner'),
    link: pick(item, 'link'),
  }, 'fmp');
}

export async function fetchFmpCongress({ apiKey, fetchImpl = fetch, limit = 100 } = {}) {
  const rows = [];
  const notes = [];
  for (const [chamber, path] of [['Senate', 'senate-latest'], ['House', 'house-latest']]) {
    try {
      const { data } = await getJson(`${BASE}/${path}?page=0&limit=${limit}&apikey=${encodeURIComponent(apiKey)}`, { fetchImpl });
      if (!Array.isArray(data)) {
        notes.push(`FMP ${path}: unexpected response (${String(data?.['Error Message'] ?? data?.message ?? 'not a list').slice(0, 140)})`);
        continue;
      }
      let kept = 0;
      for (const item of data) {
        const row = normalizeFmpRow(item, chamber);
        if (row) { rows.push(row); kept += 1; }
      }
      if (data.length && !kept) notes.push(`FMP ${path}: ${data.length} rows returned but none could be read; the response format may have changed.`);
    } catch (err) {
      const detail = err instanceof HttpError ? `HTTP ${err.status}${err.body ? `: ${err.body.slice(0, 140)}` : ''}` : err.message;
      notes.push(`FMP ${path} failed (${detail})`);
    }
  }
  return { rows, notes };
}
