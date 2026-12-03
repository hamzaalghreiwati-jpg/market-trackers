// Congressional disclosures job.
//
// Two sources, both optional:
//   * the official House Clerk index (who filed a PTR and when; no key needed);
//   * a transaction-level API, set with FMP_API_KEY.
// The Senate's eFD site has no bulk download and asks every visitor to accept
// a use agreement first, so this project does not scrape it.

import { fetchFmpCongress } from './providers/fmp.mjs';
import { fetchHouseFilings } from './providers/house-clerk.mjs';
import { buildCongressFeed } from './feed.mjs';
import { addDays, isoDate } from '../lib/dates.mjs';
import { COMPANIES_KEY } from '../thirteenf/job.mjs';

const STATE_KEY = 'congress/state.json';
const HOUSE_REFRESH_MS = 11 * 3_600_000;

export async function runCongress(ctx, { fetchImpl = fetch, force = false } = {}) {
  const { internal, pub, settings, env, note, log } = ctx;
  const state = (await internal.getJSON(STATE_KEY)) ?? { version: 1, trades: {}, house: { fetchedAt: null, filings: [] } };
  state.trades ??= {};
  state.house ??= { fetchedAt: null, filings: [] };
  const today = isoDate(new Date());
  const cutoff = addDays(today, -(settings.congress.windowDays + 30));
  const notes = [];
  let added = 0;

  // ---- transaction-level trades (API) ----
  const hasApi = Boolean(env.FMP_API_KEY);
  if (hasApi) {
    const { rows, notes: apiNotes } = await fetchFmpCongress({ apiKey: env.FMP_API_KEY, fetchImpl });
    for (const n of apiNotes) { notes.push(n); note(n); }
    for (const r of rows) {
      if (!state.trades[r.id]) { state.trades[r.id] = { ...r, firstSeenAt: new Date().toISOString() }; added += 1; }
    }
    state.apiCheckedAt = new Date().toISOString();
    // The free plan returns 25 rows per chamber. If every row was new, earlier rows may have been missed.
    if (rows.length && added === rows.length && Object.keys(state.trades).length > rows.length) {
      const msg = 'Every row returned by the API was new, so some disclosures between polls may have been missed (the free plan returns only the latest 25 per chamber).';
      notes.push(msg);
      note(msg);
    }
    log(`trades: ${rows.length} returned, ${added} new`);
  }
  for (const [id, r] of Object.entries(state.trades)) if ((r.disclosedDate ?? r.txDate ?? '') < cutoff) delete state.trades[id];

  // ---- official House filing index ----
  const houseOff = String(env.CONGRESS_HOUSE_INDEX ?? '').toLowerCase() === 'off';
  if (!houseOff && ctx.hasTime(9000) && (force || !state.house.fetchedAt || Date.now() - Date.parse(state.house.fetchedAt) > HOUSE_REFRESH_MS)) {
    try {
      const year = Number(today.slice(0, 4));
      const years = today.slice(5, 7) <= '02' ? [year, year - 1] : [year];
      const filings = [];
      for (const y of years) {
        const res = await fetchHouseFilings({ year: y, userAgent: env.SEC_USER_AGENT, fetchImpl });
        if (res.note) { notes.push(res.note); note(res.note); }
        filings.push(...res.filings);
      }
      state.house = { fetchedAt: new Date().toISOString(), filings: filings.filter((f) => f.filedDate >= cutoff) };
      log(`House Clerk index: ${state.house.filings.length} periodic transaction reports in the window`);
    } catch (err) {
      const msg = `House Clerk index could not be read (${err.message}).`;
      notes.push(msg);
      note(msg);
    }
  }

  await internal.setJSON(STATE_KEY, state);

  const companies = (await internal.getJSON(COMPANIES_KEY))?.byTicker ?? {};
  const sectors = Object.fromEntries(Object.entries(companies).filter(([, c]) => c.sector).map(([t, c]) => [t, c.sector]));
  if (!hasApi) notes.push('Transaction-level trades are not connected: set FMP_API_KEY to load them. Official House filings are listed below.');

  const { feed, summary, tickers } = buildCongressFeed({
    trades: Object.values(state.trades),
    filings: state.house.filings,
    sectors,
    sources: {
      trades: hasApi ? { id: 'fmp', label: 'Financial Modeling Prep API', checkedAt: state.apiCheckedAt ?? null } : null,
      filings: houseOff ? null : { id: 'house-clerk', label: 'Clerk of the U.S. House of Representatives', checkedAt: state.house.fetchedAt },
      senate: hasApi ? 'Included through the API.' : 'Not connected. The Senate eFD site offers no bulk download.',
    },
    settings,
    notes: [...new Set(notes)],
  });
  await Promise.all([
    pub.setJSON('congress/feed.json', feed),
    pub.setJSON('congress/summary.json', summary),
    pub.setJSON('ref/universe-congress.json', { generatedAt: feed.generatedAt, tickers }),
  ]);

  return {
    done: true,
    changed: added > 0,
    summary: {
      trades: feed.stats.trades,
      newThisRun: added,
      latestDisclosedDate: feed.stats.latestDisclosedDate,
      houseFilings: feed.stats.houseFilings,
      latestHouseFilingDate: feed.stats.latestHouseFilingDate,
      tradesSource: hasApi ? 'fmp' : null,
      generatedAt: feed.generatedAt,
    },
  };
}
