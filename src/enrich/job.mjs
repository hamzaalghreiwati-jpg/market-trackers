// Enrichment job: adds a sector and a share count to the most widely held
// tickers, using EDGAR's JSON APIs on data.sec.gov.
//
//   submissions API           SIC industry code (mapped to a sector group)
//   XBRL company-concept API  dei:EntityCommonStockSharesOutstanding, the share
//                             count on the cover of the latest 10-K or 10-Q
//
// The XBRL API only carries facts reported for the whole entity. Companies
// with several share classes often report the count per class, in which case
// no figure is available and the site simply omits "% of shares outstanding".

import { secUrls } from '../lib/sec.mjs';
import { mapLimit } from '../lib/runner.mjs';
import { secTicker, canonTicker } from '../lib/tickers.mjs';
import { sicToSector } from '../lib/sectors.mjs';
import { aggregate13F, COMPANIES_KEY } from '../thirteenf/job.mjs';
import { SIC_KEY } from '../form4/job.mjs';

const TICKERS_KEY = 'ref/sec-tickers.json';
const WEEK_MS = 7 * 86_400_000;
const DAY_MS = 86_400_000;

/** Latest share count from a company-concept response. */
export function latestSharesOutstanding(concept) {
  const list = concept?.units?.shares;
  if (!Array.isArray(list) || !list.length) return null;
  const best = list
    .filter((x) => Number.isFinite(x?.val) && x.val > 0 && x.end)
    .sort((a, b) => String(b.end).localeCompare(String(a.end)) || String(b.filed ?? '').localeCompare(String(a.filed ?? '')))[0];
  return best ? { val: best.val, end: best.end, filed: best.filed ?? null, form: best.form ?? null } : null;
}

/**
 * Cover-page share counts over time, oldest first: [[date, shares], ...].
 * Used to confirm stock splits: a split multiplies this figure by the split ratio.
 */
export function sharesHistory(concept) {
  const list = concept?.units?.shares;
  if (!Array.isArray(list)) return [];
  const byDate = new Map();
  for (const x of list) {
    if (!Number.isFinite(x?.val) || !(x.val > 0) || !x.end) continue;
    const seen = byDate.get(x.end);
    if (!seen || String(x.filed ?? '') > String(seen.filed ?? '')) byDate.set(x.end, x);
  }
  return [...byDate.values()].sort((p, q) => String(p.end).localeCompare(String(q.end))).slice(-12).map((x) => [x.end, x.val]);
}

export async function runEnrich(ctx, { sec, managers, force = false }) {
  const { internal, pub, settings, log } = ctx;
  const opt = settings.enrich;
  const companies = (await internal.getJSON(COMPANIES_KEY)) ?? { byTicker: {}, pendingAggregate: false };
  companies.byTicker ??= {};
  const by = companies.byTicker;
  let changed = 0;

  // Finish a rebuild that an earlier run had no time for.
  if (companies.pendingAggregate && ctx.hasTime(10_000)) {
    await aggregate13F(ctx, { managers });
    companies.pendingAggregate = false;
    await internal.setJSON(COMPANIES_KEY, companies);
  }

  // ---- ticker -> CIK table (refreshed weekly) ----
  let tickers = await internal.getJSON(TICKERS_KEY);
  if (force || !tickers || Date.now() - Date.parse(tickers.fetchedAt) > WEEK_MS) {
    const raw = await sec.getJson(secUrls.companyTickers(), { timeout: 15_000 });
    if (raw) {
      const map = {};
      for (const row of Object.values(raw)) {
        const t = canonTicker(row?.ticker);
        if (t && row.cik_str) map[t] = { cik: String(row.cik_str), name: row.title ?? null };
      }
      if (Object.keys(map).length < 1000) throw new Error('SEC company_tickers.json returned fewer than 1,000 companies; its format may have changed.');
      tickers = { fetchedAt: new Date().toISOString(), map };
      await internal.setJSON(TICKERS_KEY, tickers);
      log(`ticker table: ${Object.keys(map).length} companies`);
    }
  }
  const tickerMap = tickers?.map ?? {};

  const universe = ((await pub.getJSON('ref/universe.json'))?.tickers ?? []).slice(0, opt.universe);
  if (!universe.length) return { done: true, summary: { message: 'No tracked tickers yet; run the 13F refresh first.' } };

  // ---- free pass: SIC codes already seen in Form 4 headers ----
  const issuerSic = (await internal.getJSON(SIC_KEY)) ?? {};
  for (const t of universe) {
    const ref = tickerMap[t] ?? tickerMap[canonTicker(secTicker(t))];
    const co = (by[t] ??= {});
    if (ref && !co.cik) { co.cik = ref.cik; co.name ??= ref.name; }
    if (co.cik && !co.sic && issuerSic[co.cik]?.sic) {
      co.sic = issuerSic[co.cik].sic;
      co.sector = sicToSector(co.sic);
      changed += 1;
    }
  }

  // ---- lookups on data.sec.gov ----
  const maxAge = opt.sharesMaxAgeDays * DAY_MS;
  // `lookupsPerRun` is sized for a 23-second Netlify slice. A run with a long
  // budget (command line, GitHub Actions) takes as many as its time allows.
  const perSecond = Number(ctx.env?.SEC_MAX_RPS) || settings.sec.maxRequestsPerSecond;
  const cap = Math.max(opt.lookupsPerRun, Math.floor((ctx.timeLeft() / 1000) * perSecond * 0.4));
  const todo = [];
  for (const t of universe) {
    const co = by[t];
    if (!co.cik) continue; // ETFs and some foreign issuers have no entry in the SEC ticker table
    const needSic = !co.sic && !(co.sicCheckedAt && Date.now() - Date.parse(co.sicCheckedAt) < 30 * DAY_MS);
    const needShares = !(co.soCheckedAt && Date.now() - Date.parse(co.soCheckedAt) < maxAge);
    if (needSic || needShares) todo.push({ t, co, needSic, needShares });
    if (todo.length >= cap) break;
  }

  let lookups = 0;
  await mapLimit(todo, settings.sec.maxConcurrent, async ({ t, co, needSic, needShares }) => {
    const timeout = Math.max(3000, Math.min(12_000, ctx.timeLeft() - 9000));
    try {
      if (needSic) {
        const sub = await sec.getJson(secUrls.submissions(co.cik), { timeout, retries: 1 });
        co.sicCheckedAt = new Date().toISOString();
        if (sub?.sic) {
          co.sic = Number(sub.sic);
          co.sicDescription = sub.sicDescription ?? null;
          co.sector = sicToSector(co.sic);
          co.name = sub.name ?? co.name;
        }
        lookups += 1;
      }
      if (needShares) {
        const concept = await sec.getJson(secUrls.companyConcept(co.cik, 'dei', 'EntityCommonStockSharesOutstanding'), { timeout, retries: 1 });
        co.soCheckedAt = new Date().toISOString();
        co.so = latestSharesOutstanding(concept);
        co.soHist = sharesHistory(concept);
        lookups += 1;
      }
      changed += 1;
    } catch (err) {
      if (err.name === 'SecAccessError') throw err;
      log(`${t}: lookup failed (${err.message})`);
    }
  }, () => !ctx.hasTime(12_000));

  if (changed) {
    companies.updatedAt = new Date().toISOString();
    companies.pendingAggregate = true;
    await internal.setJSON(COMPANIES_KEY, companies);
    if (ctx.hasTime(9000)) {
      await aggregate13F(ctx, { managers });
      companies.pendingAggregate = false;
      await internal.setJSON(COMPANIES_KEY, companies);
    }
  }

  const withSector = universe.filter((t) => by[t]?.sector).length;
  const withShares = universe.filter((t) => by[t]?.so?.val).length;
  const noCik = universe.filter((t) => !by[t]?.cik).length;
  const remaining = universe.filter((t) => by[t]?.cik && (!by[t].soCheckedAt || (!by[t].sic && !by[t].sicCheckedAt))).length;
  return {
    done: remaining === 0 && !companies.pendingAggregate,
    changed: changed > 0,
    summary: { universe: universe.length, withSector, withShares, withoutSecListing: noCik, remaining, lookupsThisRun: lookups, secRequests: sec.stats.requests, generatedAt: companies.updatedAt ?? null },
  };
}
