// Price lookups with caching and a daily request budget.
//
// Two callers share this module: the scheduled snapshot job (a handful of
// quotes per run for the most widely held stocks) and the on-demand endpoint
// behind stock pages (/api/price). Every price that leaves here carries the
// time it refers to (`asOf`) and the time it was fetched.

import { createTwelveData } from './providers/twelvedata.mjs';
import { canonTicker, providerSymbol } from '../lib/tickers.mjs';
import { isoDate } from '../lib/dates.mjs';

export function createPriceProvider(env, settings, fetchImpl = fetch) {
  const id = (env.PRICE_PROVIDER ?? settings.prices.provider ?? 'twelvedata').toLowerCase();
  if (id === 'twelvedata') return env.TWELVEDATA_API_KEY ? createTwelveData({ apiKey: env.TWELVEDATA_API_KEY, fetchImpl }) : null;
  throw new Error(`Unknown PRICE_PROVIDER "${id}". Supported: twelvedata.`);
}

const cacheKey = (t) => `prices/cache/${t}.json`;
const usageKey = (day) => `prices/usage/${day}.json`;

/** US regular trading hours with a margin, in UTC, Monday to Friday. */
export function marketLikelyOpen(now = new Date()) {
  const dow = now.getUTCDay();
  if (dow === 0 || dow === 6) return false;
  const minutes = now.getUTCHours() * 60 + now.getUTCMinutes();
  return minutes >= 13 * 60 + 20 && minutes <= 21 * 60 + 15;
}

export async function readUsage(internal, now = new Date()) {
  return (await internal.getJSON(usageKey(isoDate(now))))?.count ?? 0;
}

async function addUsage(internal, n, now = new Date()) {
  const key = usageKey(isoDate(now));
  const cur = (await internal.getJSON(key))?.count ?? 0;
  await internal.setJSON(key, { count: cur + n, updatedAt: now.toISOString() });
}

let universeCache = { at: 0, set: null };

/** Tickers the site knows about. The price endpoint refuses anything else so it cannot be used as an open proxy. */
export async function loadUniverse(pub, now = Date.now()) {
  if (universeCache.set && now - universeCache.at < 10 * 60_000) return universeCache.set;
  const docs = await Promise.all(['ref/universe.json', 'ref/universe-insiders.json', 'ref/universe-congress.json'].map((k) => pub.getJSON(k).catch(() => null)));
  const set = new Set();
  for (const d of docs) for (const t of d?.tickers ?? []) set.add(t);
  universeCache = { at: now, set };
  return set;
}

export function resetUniverseCache() {
  universeCache = { at: 0, set: null };
}

/**
 * Quote and one-year history for a ticker, served from cache while fresh.
 * @returns {{ status: number, body: object }}
 */
export async function getPrice({ symbol, stores, provider, settings, now = new Date(), want = { quote: true, series: true } }) {
  const t = canonTicker(symbol);
  if (!t) return { status: 400, body: { error: 'bad_symbol', message: 'That is not a valid ticker symbol.' } };
  if (!provider) return { status: 501, body: { error: 'not_configured', message: 'No price provider is connected. Set TWELVEDATA_API_KEY.' } };

  const universe = await loadUniverse(stores.pub, now.getTime());
  if (universe.size && !universe.has(t)) return { status: 404, body: { error: 'unknown_symbol', message: 'This ticker does not appear in the tracked filings.' } };

  const opt = settings.prices;
  const cached = (await stores.internal.getJSON(cacheKey(t))) ?? {};
  const age = (iso) => (iso ? now.getTime() - Date.parse(iso) : Infinity);
  const quoteTtl = (marketLikelyOpen(now) ? opt.quoteTtlMinutes : 12 * 60) * 60_000;
  const needQuote = want.quote && age(cached.quote?.fetchedAt) > quoteTtl;
  const needSeries = want.series && age(cached.series?.fetchedAt) > opt.seriesTtlHours * 3_600_000;
  const notes = [];

  if (needQuote || needSeries) {
    const needed = (needQuote ? 1 : 0) + (needSeries ? 1 : 0);
    const used = await readUsage(stores.internal, now);
    if (used + needed > opt.dailyRequestBudget) {
      notes.push("Today's price request budget is used up; showing the last stored values.");
    } else {
      let spent = 0;
      const sym = providerSymbol(t, provider.id);
      try {
        if (needQuote) { spent += 1; cached.quote = { ...(await provider.quote(sym)), fetchedAt: now.toISOString() }; }
        if (needSeries) { spent += 1; cached.series = { ...(await provider.series(sym)), fetchedAt: now.toISOString() }; }
      } catch (err) {
        notes.push(err.status === 429 ? 'The price provider is rate-limiting requests; showing the last stored values.' : `The price provider returned an error (${err.status ?? 'network'}).`);
      }
      if (spent) {
        await Promise.all([stores.internal.setJSON(cacheKey(t), cached), addUsage(stores.internal, spent, now)]);
      }
    }
  }

  if (!cached.quote && !cached.series) {
    return { status: 503, body: { error: 'unavailable', message: notes[0] ?? 'No price is available for this ticker yet.' } };
  }
  const stale = (needQuote && age(cached.quote?.fetchedAt) > quoteTtl) || (needSeries && age(cached.series?.fetchedAt) > opt.seriesTtlHours * 3_600_000);
  return {
    status: 200,
    body: {
      symbol: t,
      source: { id: provider.id, label: provider.label },
      quote: cached.quote ?? null,
      series: cached.series ?? null,
      stale: stale || undefined,
      notes,
      generatedAt: now.toISOString(),
    },
  };
}

/** Scheduled job: keep a snapshot of quotes for the most widely held tickers. */
export async function runPrices(ctx, { fetchImpl = fetch, force = false } = {}) {
  const { pub, internal, settings, env, note } = ctx;
  const opt = settings.prices;
  const provider = createPriceProvider(env, settings, fetchImpl);
  if (!provider) return { done: true, summary: { configured: false, message: 'TWELVEDATA_API_KEY is not set; prices are not connected.' } };

  const now = new Date();
  const universe = (await pub.getJSON('ref/universe.json'))?.tickers ?? [];
  const tickers = universe.slice(0, opt.snapshotTickers);
  const snapshot = (await pub.getJSON('prices/snapshot.json')) ?? { quotes: {} };
  if (snapshot.sample) snapshot.quotes = {}; // never mix sample quotes into live data
  const quotes = snapshot.quotes ?? {};
  for (const t of Object.keys(quotes)) if (!tickers.includes(t)) delete quotes[t];

  if (!tickers.length) return { done: true, summary: { configured: true, tickers: 0, message: 'No tracked tickers yet; run the 13F refresh first.' } };
  if (!force && !marketLikelyOpen(now) && tickers.every((t) => quotes[t])) {
    return { done: true, summary: { configured: true, tickers: tickers.length, updatedThisRun: 0, generatedAt: snapshot.generatedAt ?? null, message: 'Market closed; snapshot left as is.' } };
  }

  const used = await readUsage(internal, now);
  const snapshotBudget = Math.floor(opt.dailyRequestBudget * 0.6);
  const room = Math.max(0, Math.min(opt.quotesPerRun, snapshotBudget - used));
  const stalest = tickers.slice().sort((a, b) => (quotes[a]?.fetchedAt ?? '').localeCompare(quotes[b]?.fetchedAt ?? '')).slice(0, room);

  let updated = 0;
  for (const t of stalest) {
    if (!ctx.hasTime(4000)) break;
    try {
      const q = await provider.quote(providerSymbol(t, provider.id));
      quotes[t] = { p: q.price, pc: q.prevClose, chg: q.changePct, asOf: q.asOf, open: q.marketOpen, fetchedAt: new Date().toISOString() };
      updated += 1;
    } catch (err) {
      if (err.status === 429) { note('Price provider rate limit reached; the rest of this batch will be picked up next run.'); break; }
      if (err.status === 401 || err.status === 403) { note('The price provider rejected the API key.'); break; }
      quotes[t] = { ...(quotes[t] ?? {}), error: String(err.message).slice(0, 120), fetchedAt: new Date().toISOString() };
    }
  }
  if (updated) await addUsage(internal, updated, now);

  const generatedAt = new Date().toISOString();
  await pub.setJSON('prices/snapshot.json', { generatedAt, source: { id: provider.id, label: provider.label }, tickers: tickers.length, quotes });
  const asOfs = Object.values(quotes).map((q) => q.asOf).filter(Boolean).sort();
  return {
    done: true,
    changed: updated > 0,
    summary: { configured: true, provider: provider.id, tickers: tickers.length, withQuote: Object.values(quotes).filter((q) => q.p != null).length, updatedThisRun: updated, requestsToday: used + updated, oldestAsOf: asOfs[0] ?? null, newestAsOf: asOfs[asOfs.length - 1] ?? null, generatedAt },
  };
}
