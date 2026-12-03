// CUSIP -> ticker mapping through OpenFIGI (https://www.openfigi.com/api).
//
// Form 13F identifies securities by CUSIP and issuer name only; it carries no
// ticker. OpenFIGI is a free public mapping service. Published limits at the
// time of writing: 25 requests/minute with 10 jobs each without a key, 250
// requests/minute with 100 jobs each with a (free) key.

import { createLimiter, getJson, HttpError } from '../lib/http.mjs';
import { canonTicker } from '../lib/tickers.mjs';

const ENDPOINT = 'https://api.openfigi.com/v3/mapping';
const PREFERRED = ['Common Stock', 'Depositary Receipt', 'REIT', 'ETP', 'Partnership Shares', 'Unit', 'Closed-End Fund', 'Preference', 'Mutual Fund'];

export function pickFigiMatch(data) {
  const list = (data ?? []).filter((d) => d && d.ticker);
  if (!list.length) return null;
  const score = (d) => {
    const i = PREFERRED.indexOf(d.securityType2);
    return (d.marketSector === 'Equity' ? 0 : 100) + (i < 0 ? 50 : i);
  };
  const best = list.slice().sort((a, b) => score(a) - score(b))[0];
  const t = canonTicker(best.ticker);
  return t ? { t, n: best.name ?? null, st: best.securityType2 ?? best.securityType ?? null } : null;
}

/**
 * Map as many CUSIPs as the time budget allows.
 * @returns {{ mapped: Record<string, object>, stopped: string|null }}
 */
export async function mapCusips(cusips, { apiKey, hasTime = () => true, fetchImpl = fetch, now = Date.now() } = {}) {
  const batchSize = apiKey ? 100 : 10;
  const schedule = createLimiter({ perSecond: apiKey ? 3.5 : 0.38, concurrency: apiKey ? 3 : 1 });
  const mapped = {};
  let stopped = null;

  const batches = [];
  for (let i = 0; i < cusips.length; i += batchSize) batches.push(cusips.slice(i, i + batchSize));

  for (const batch of batches) {
    if (!hasTime(apiKey ? 2500 : 4000)) { stopped = 'time'; break; }
    try {
      const { data } = await schedule(() => getJson(ENDPOINT, {
        method: 'POST',
        headers: { 'content-type': 'application/json', ...(apiKey ? { 'X-OPENFIGI-APIKEY': apiKey } : {}) },
        body: JSON.stringify(batch.map((c) => ({ idType: 'ID_CUSIP', idValue: c, exchCode: 'US' }))),
        fetchImpl,
      }));
      if (!Array.isArray(data) || data.length !== batch.length) throw new Error('Unexpected OpenFIGI response shape');
      batch.forEach((cusip, i) => {
        const hit = pickFigiMatch(data[i]?.data);
        mapped[cusip] = hit ? { ...hit, at: now } : { miss: true, at: now };
      });
    } catch (err) {
      stopped = err instanceof HttpError && err.status === 429 ? 'rate-limited' : `error: ${err.message}`;
      break;
    }
  }
  return { mapped, stopped };
}
