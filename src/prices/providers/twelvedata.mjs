// Twelve Data price provider (https://twelvedata.com/docs).
//
// Free "Basic" plan at the time of writing: 8 API credits per minute and 800
// per day, one credit per symbol for /quote and /time_series. The Basic plan is
// licensed for personal, internal, non-display use: showing its data to the
// public needs one of their business plans.

import { getJson, HttpError } from '../../lib/http.mjs';

const BASE = 'https://api.twelvedata.com';

function check(data, symbol) {
  if (data && data.status === 'error') {
    throw new HttpError(`Twelve Data: ${data.message ?? 'error'} (${symbol})`, { status: Number(data.code) || 500 });
  }
  return data;
}

const n = (v) => {
  const x = Number(v);
  return Number.isFinite(x) ? x : null;
};

export function createTwelveData({ apiKey, fetchImpl = fetch } = {}) {
  const auth = `apikey=${encodeURIComponent(apiKey)}`;
  return {
    id: 'twelvedata',
    label: 'Twelve Data',
    creditsPerCall: 1,

    /** Latest price with the time it refers to. */
    async quote(symbol) {
      const { data } = await getJson(`${BASE}/quote?symbol=${encodeURIComponent(symbol)}&${auth}`, { fetchImpl });
      check(data, symbol);
      const price = n(data.close);
      if (price == null) throw new HttpError(`Twelve Data returned no price for ${symbol}`, { status: 502 });
      const ts = n(data.last_quote_at) ?? n(data.timestamp);
      return {
        price,
        prevClose: n(data.previous_close),
        changePct: n(data.percent_change),
        asOf: ts ? new Date(ts * 1000).toISOString() : null,
        asOfDate: data.datetime ?? null,
        marketOpen: typeof data.is_market_open === 'boolean' ? data.is_market_open : null,
        currency: data.currency ?? 'USD',
        exchange: data.exchange ?? null,
        name: data.name ?? null,
      };
    },

    /** About one year of daily closes, oldest first, adjusted for splits. */
    async series(symbol) {
      const { data } = await getJson(`${BASE}/time_series?symbol=${encodeURIComponent(symbol)}&interval=1day&outputsize=260&order=asc&${auth}`, { fetchImpl });
      check(data, symbol);
      const points = (data.values ?? [])
        .map((v) => [String(v.datetime).slice(0, 10), n(v.close)])
        .filter(([d, c]) => /^\d{4}-\d{2}-\d{2}$/.test(d) && c != null);
      if (!points.length) throw new HttpError(`Twelve Data returned no history for ${symbol}`, { status: 502 });
      return { points, currency: data.meta?.currency ?? 'USD', exchange: data.meta?.exchange ?? null, adjusted: 'splits' };
    },
  };
}
