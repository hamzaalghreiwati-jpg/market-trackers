// Form 13F refresh job. Resumable: every run does as much as its time budget
// allows and saves its place, so it works inside a 30-second scheduled function
// as well as in one long run from the command line or GitHub Actions.
//
//   check     read each manager's filing list (the source is 13f.info, see providers/)
//   fetch     download the holdings of filings that are not stored yet
//   map       CUSIP -> ticker (the source's own tickers first, OpenFIGI for the rest)
//   aggregate rebuild the documents the website reads

import { mapLimit } from '../lib/runner.mjs';
import { buildThirteenF, HOLDINGS_FORMS, NOTICE_FORMS } from './aggregate.mjs';
import { mapCusips } from '../enrich/figi.mjs';
import { quarterLabel, filingDeadline, todayIn, addDays } from '../lib/dates.mjs';

const STATE_KEY = '13f/state.json';
const CUSIPS_KEY = '13f/cusips.json';
export const CUSIP_MAP_KEY = 'ref/cusip-map.json';
export const COMPANIES_KEY = 'ref/companies.json';
const filingKey = (cik, accession) => `13f/filings/${cik}/${accession}.json`;
const MISS_RETRY_MS = 30 * 86_400_000;

/**
 * Pick the 13F filings worth keeping from a manager's filing list: every report
 * for the two newest quarters that have holdings, plus the latest notice that
 * says a quarter's holdings are reported by someone else.
 */
export function select13FFilings(filings) {
  const out = (filings ?? []).filter((f) => HOLDINGS_FORMS.has(f.form) || NOTICE_FORMS.has(f.form));
  const holdingPeriods = [...new Set(out.filter((f) => HOLDINGS_FORMS.has(f.form) && f.period).map((f) => f.period))].sort().reverse().slice(0, 2);
  const newestHoldings = holdingPeriods[0] ?? '';
  const keep = out.filter((f) => (HOLDINGS_FORMS.has(f.form) ? holdingPeriods.includes(f.period) : (f.period ?? '') > newestHoldings));
  // Only the most recent notice matters.
  const notices = keep.filter((f) => NOTICE_FORMS.has(f.form)).sort((a, b) => (b.period ?? '').localeCompare(a.period ?? '') || (b.filedDate ?? '').localeCompare(a.filedDate ?? ''));
  return [...keep.filter((f) => HOLDINGS_FORMS.has(f.form)), ...notices.slice(0, 1)].map((f) => ({
    accession: f.accession,
    form: f.form,
    amendmentType: f.amendmentType ?? null,
    filedDate: f.filedDate ?? null,
    period: f.period ?? null,
    acceptedAt: null,
    holdings: f.holdings ?? null,
    value: f.value ?? null,
    reportedBy: f.reportedBy ?? [],
  }));
}

export async function run13F(ctx, { source, managers, force = false, fetchImpl = fetch }) {
  const { internal, pub, settings, log, note } = ctx;
  const opt = settings.thirteenF;
  const state = (await internal.getJSON(STATE_KEY)) ?? { version: 1, managers: {}, parsed: {}, failed: {}, dirty: false, lastAggregateAt: null };
  state.managers ??= {};
  state.parsed ??= {};
  state.failed ??= {};
  const counters = { checked: 0, fetched: 0, mapped: 0, aggregated: false };
  const save = () => internal.setJSON(STATE_KEY, state);

  // Forget managers that were removed from the config.
  const active = new Set(managers.map((m) => m.cik));
  for (const cik of Object.keys(state.managers)) if (!active.has(cik)) { delete state.managers[cik]; state.dirty = true; }
  const listHash = [...active].sort().join(',');
  if (state.managersHash !== listHash) { state.managersHash = listHash; state.dirty = true; }

  // ---- check ----
  const dueMs = opt.checkIntervalHours * 3_600_000;
  const due = managers
    .filter((m) => force || !state.managers[m.cik]?.checkedAt || Date.now() - Date.parse(state.managers[m.cik].checkedAt) > dueMs)
    .sort((a, b) => (state.managers[a.cik]?.checkedAt ?? '').localeCompare(state.managers[b.cik]?.checkedAt ?? ''));

  if (due.length) {
    await mapLimit(due, 2, async (m) => {
      const prev = state.managers[m.cik] ?? {};
      try {
        const page = await source.listFilings(m.cik, { timeout: Math.max(4000, Math.min(20_000, ctx.timeLeft() - 1500)) });
        if (!page) {
          state.managers[m.cik] = { ...prev, error: `${source.name} has no manager with this CIK.`, checkedAt: new Date().toISOString(), filings: prev.filings ?? [] };
        } else {
          const filings = select13FFilings(page.filings);
          const changed = JSON.stringify((prev.filings ?? []).map((f) => f.accession)) !== JSON.stringify(filings.map((f) => f.accession));
          if (changed) state.dirty = true;
          state.managers[m.cik] = { name: page.name ?? prev.name ?? null, checkedAt: new Date().toISOString(), filings, error: null };
        }
        counters.checked += 1;
      } catch (err) {
        if (err.name === 'SourceAccessError') throw err;
        state.managers[m.cik] = { ...prev, filings: prev.filings ?? [], error: `Could not read ${source.name}: ${err.message}` };
      }
    }, () => !ctx.hasTime(6000));
    await save();
    log(`checked ${counters.checked} of ${due.length} managers due`);
  }

  // ---- fetch ----
  // Notices (13F-NT) carry no holdings: the filing list already says who reports them.
  const work = [];
  for (const m of managers) {
    for (const f of state.managers[m.cik]?.filings ?? []) {
      const failures = state.failed[f.accession]?.count ?? 0;
      if (failures >= 3) continue;
      if (HOLDINGS_FORMS.has(f.form) && !state.parsed[f.accession]) work.push({ m, f });
    }
  }
  work.sort((a, b) => (b.f.period ?? '').localeCompare(a.f.period ?? ''));

  const cusipValues = work.length ? ((await internal.getJSON(CUSIPS_KEY)) ?? {}) : null;
  const seeds = {}; // CUSIP -> ticker and name, as the source lists them
  let remaining = work.length;
  for (const item of work) {
    if (!ctx.hasTime(9000)) break;
    const { m, f } = item;
    try {
      const parsed = await source.getFiling(f, { timeout: Math.max(5000, ctx.timeLeft() - 4000) });
      if (parsed == null) throw new Error(`${source.name} has no holdings data for this filing (404).`);
      if (!parsed.positions.length) throw new Error(`${source.name} lists no holdings for this filing yet.`);
      await internal.setJSON(filingKey(m.cik, f.accession), parsed);
      state.parsed[f.accession] = { cik: m.cik, at: new Date().toISOString(), positions: parsed.totals.positions };
      for (const p of parsed.positions) {
        if (!(cusipValues[p.cusip] >= p.value)) cusipValues[p.cusip] = Math.round(p.value);
        if (p.ticker && p.type === 'SH') seeds[p.cusip] = { t: p.ticker, n: p.issuer };
      }
      for (const w of parsed.warnings) note(`${m.label}: ${w}`);
      counters.fetched += 1;
      delete state.failed[f.accession];
      state.dirty = true;
      remaining -= 1;
      log(`${m.label}: ${f.form} for ${f.period} (${parsed.totals.positions} positions)`);
    } catch (err) {
      if (err.name === 'SourceAccessError') { await save(); throw err; }
      const prev = state.failed[f.accession] ?? { count: 0 };
      state.failed[f.accession] = { count: prev.count + 1, error: err.message, at: new Date().toISOString() };
      note(`${m.label}: could not read ${f.form} ${f.accession} (${err.message})`);
    }
    await save();
  }
  if (cusipValues && counters.fetched) await internal.setJSON(CUSIPS_KEY, cusipValues);

  // The source lists a ticker beside most securities. Keep those, and leave
  // anything already mapped (for example by OpenFIGI) as it is.
  if (Object.keys(seeds).length) {
    const map = (await internal.getJSON(CUSIP_MAP_KEY)) ?? {};
    let seeded = 0;
    for (const [cusip, seed] of Object.entries(seeds)) {
      if (map[cusip] && !map[cusip].miss) continue;
      map[cusip] = { t: seed.t, n: seed.n, st: null, at: Date.now(), src: source.name };
      seeded += 1;
    }
    if (seeded) await internal.setJSON(CUSIP_MAP_KEY, map);
  }

  // ---- map CUSIPs to tickers ----
  let unmappedLeft = 0;
  if (ctx.hasTime(6000)) {
    const cusips = cusipValues ?? (await internal.getJSON(CUSIPS_KEY)) ?? {};
    const map = (await internal.getJSON(CUSIP_MAP_KEY)) ?? {};
    const todo = Object.keys(cusips)
      .filter((c) => !map[c] || (map[c].miss && Date.now() - map[c].at > MISS_RETRY_MS))
      .sort((a, b) => cusips[b] - cusips[a]);
    if (todo.length) {
      const { mapped, stopped } = await mapCusips(todo, { apiKey: ctx.env.OPENFIGI_API_KEY, hasTime: (ms) => ctx.hasTime(ms + 5000), fetchImpl });
      const count = Object.keys(mapped).length;
      if (count) {
        Object.assign(map, mapped);
        await internal.setJSON(CUSIP_MAP_KEY, map);
        counters.mapped = count;
        state.dirty = true;
        await save();
      }
      unmappedLeft = todo.length - count;
      if (stopped && stopped.startsWith('error')) note(`Ticker mapping (OpenFIGI) stopped: ${stopped}`);
      if (unmappedLeft > 0 && !ctx.env.OPENFIGI_API_KEY) note(`${unmappedLeft} securities still have no ticker. Without OPENFIGI_API_KEY only about 250 can be mapped per minute.`);
    }
  }

  // ---- aggregate ----
  if ((state.dirty || force) && ctx.hasTime(8000)) {
    const stats = await aggregate13F(ctx, { managers, state });
    state.dirty = false;
    state.lastAggregateAt = new Date().toISOString();
    counters.aggregated = true;
    await save();
    log(`aggregated: ${stats.withData} of ${stats.managers} managers, ${stats.securities} securities, ${stats.unmappedCusips} without ticker`);
  }

  const dash = await pub.getJSON('13f/managers.json');
  const stillDue = managers.some((m) => !state.managers[m.cik]?.checkedAt);
  const done = remaining === 0 && !state.dirty && !stillDue && (unmappedLeft === 0 || !ctx.env.OPENFIGI_API_KEY);
  return {
    done,
    changed: counters.fetched > 0 || counters.aggregated,
    summary: {
      period: dash?.period ?? null,
      periodLabel: dash?.periodLabel ?? null,
      filed: dash?.coverage?.filed ?? 0,
      tracked: managers.length,
      latestFiledDate: dash?.latestFiledDate ?? null,
      generatedAt: dash?.generatedAt ?? null,
      filingsPending: remaining,
      unmappedCusips: unmappedLeft,
      thisRun: counters,
      sourceRequests: source.stats.requests,
    },
  };
}

/** Rebuild the public 13F documents from stored filings. Also used by the enrich job. */
export async function aggregate13F(ctx, { managers, state }) {
  const { internal, pub, settings, note } = ctx;
  state ??= (await internal.getJSON(STATE_KEY)) ?? { managers: {}, parsed: {} };
  const [cusipMap, companies] = await Promise.all([internal.getJSON(CUSIP_MAP_KEY), internal.getJSON(COMPANIES_KEY)]);

  // Load every stored filing in parallel, then hand the builder a synchronous lookup.
  const wanted = [];
  for (const m of managers) for (const f of state.managers[m.cik]?.filings ?? []) if (state.parsed?.[f.accession]) wanted.push([m.cik, f.accession]);
  const cache = new Map();
  await mapLimit(wanted, 8, async ([cik, acc]) => { cache.set(acc, await internal.getJSON(filingKey(cik, acc))); });

  const { files, universe, stats } = await buildThirteenF({
    managers,
    managerState: state.managers,
    loadFiling: async (_cik, acc) => cache.get(acc) ?? null,
    cusipMap: cusipMap ?? {},
    companies: companies?.byTicker ?? {},
    settings,
  });
  await mapLimit([...files.entries()], 8, ([key, value]) => pub.setJSON(key, value));
  await pub.setJSON('ref/universe.json', { generatedAt: new Date().toISOString(), tickers: universe.slice(0, 6000) });

  // Things a person (or the daily agent) should look at.
  const summary = files.get('13f/managers.json');
  const today = todayIn('America/New_York');
  for (const m of summary.managers) {
    if (m.status === 'notice') note(`${m.label} (CIK ${m.cik}): ${m.statusText} Track the reporting manager's CIK instead.`);
    else if (m.status === 'none' || m.status === 'error') note(`${m.label} (CIK ${m.cik}): ${m.statusText}`);
    else if (m.status === 'behind' && summary.deadline && today > addDays(summary.deadline, 5)) note(`${m.label} (CIK ${m.cik}): no 13F holdings report for ${quarterLabel(summary.period)} although the deadline was ${filingDeadline(summary.period)}.`);
  }
  return stats;
}
