// Congressional disclosures job.
//
// Where the trades come from:
//   * The Clerk of the House publishes an index of every filing (one ZIP a year, no key)
//     and each periodic transaction report (PTR) as a PDF. This job reads the index, then
//     the PDFs of the electronic filings, newest first, a few per run, until every report in
//     the window has been read. House trades need no key and no account.
//   * Optionally a transaction-level API (FMP_API_KEY, set by the owner) that also covers the Senate.
// The Senate's own eFD site has no bulk download and asks every visitor to accept a use
// agreement first, so this project does not scrape it.
//
// A report that is refused, or a site that asks this client to slow down, stops the House part
// of the run and starts a cooldown. Nothing is retried harder and no bot check is bypassed.

import { SourceAccessError } from '../lib/source-client.mjs';
import { fetchFmpCongress } from './providers/fmp.mjs';
import { fetchHouseFilings } from './providers/house-clerk.mjs';
import { PTR_PARSER_VERSION, extractPdfPages, isElectronicDocId, parsePtrPages, ptrRows } from './providers/house-ptr.mjs';
import { normalizeTrade } from './normalize.mjs';
import { buildCongressFeed } from './feed.mjs';
import { addDays, isoDate } from '../lib/dates.mjs';
import { COMPANIES_KEY } from '../thirteenf/job.mjs';

export const STATE_KEY = 'congress/state.json';
const PUBLISHED_KEY = 'congress/published.json';
const HOUSE_REFRESH_MS = 11 * 3_600_000;
const COOLDOWN_MS = 45 * 60_000;
const MAX_TRIES = 3;
const STEP_MS = 6000; // what one report can take: request spacing, download, parse
const RESERVE_MS = 5000; // kept for saving the state and publishing
const ALARM_AFTER = 4; // this many unreadable reports in a row, with none read in the run, means the reader or the PDF layout is the problem
const ALARM_PAUSE_MS = 6 * 3_600_000;

const defaultRead = async (bytes) => parsePtrPages(await extractPdfPages(bytes));
const isPdf = (bytes) => bytes?.length > 8 && String.fromCharCode(...bytes.subarray(0, 5)) === '%PDF-';

/** A report is done when the current reader has read it, or has used up its tries on it. A newer reader starts over. */
function isFinished(p) {
  if (!p || p.parser !== PTR_PARSER_VERSION) return false;
  if (p.status === 'ok' || p.status === 'partial') return true;
  return (p.tries ?? 0) >= MAX_TRIES;
}
const triesSoFar = (p) => (p?.parser === PTR_PARSER_VERSION ? p.tries ?? 0 : 0);

/** How much of the window has been read. `completeFrom`: every report filed after that day has been read. */
export function houseCoverage(filings, ptr, from) {
  const inWindow = filings.filter((f) => f.filedDate >= from);
  const electronic = inWindow.filter((f) => isElectronicDocId(f.docId));
  const out = { filings: inWindow.length, electronic: electronic.length, scanned: inWindow.length - electronic.length, read: 0, partial: 0, unreadable: 0, pending: 0, completeFrom: from };
  let newestPending = null;
  for (const f of electronic) {
    const p = ptr[f.docId];
    if (p && p.parser === PTR_PARSER_VERSION && (p.status === 'ok' || p.status === 'partial')) {
      out.read += 1;
      if (p.status === 'partial') out.partial += 1;
    } else if (isFinished(p)) {
      out.unreadable += 1;
    } else {
      out.pending += 1;
      if (!newestPending || f.filedDate > newestPending) newestPending = f.filedDate;
    }
  }
  if (newestPending) out.completeFrom = newestPending;
  return out;
}

/** The plain-language notes that go with a coverage summary (shown on the Congress page). */
export function coverageNotes(coverage) {
  const notes = [];
  if (!coverage) return notes;
  if (coverage.pending) notes.push(`House reports: ${coverage.read} of ${coverage.electronic} electronic reports read so far, newest first. The rest are read a few at a time; every report filed after ${coverage.completeFrom} is included.`);
  if (coverage.unreadable) notes.push(coverage.unreadable === 1
    ? '1 House report could not be read automatically. It is listed below with a link to the original.'
    : `${coverage.unreadable} House reports could not be read automatically. They are listed below with a link to the original.`);
  if (coverage.partial) notes.push(coverage.partial === 1
    ? '1 House report was only partly readable, so some of its trades may be missing. Check the original.'
    : `${coverage.partial} House reports were only partly readable, so some of their trades may be missing. Check the original.`);
  if (coverage.scanned) notes.push(coverage.scanned === 1
    ? '1 House filing is a scanned paper copy. It is listed with a link to the original but its trades are not read.'
    : `${coverage.scanned} House filings are scanned paper copies. They are listed with a link to the original but their trades are not read.`);
  return notes;
}

export async function runCongress(ctx, { fetchImpl = fetch, force = false, client = null, readPdf = defaultRead } = {}) {
  const { internal, pub, settings, env, note, log } = ctx;
  const state = (await internal.getJSON(STATE_KEY)) ?? {};
  state.version = 2;
  state.trades ??= {};
  state.house ??= {};
  state.house.filings ??= [];
  state.house.ptr ??= {};
  const today = isoDate(new Date());
  const from = addDays(today, -settings.congress.windowDays);
  const cutoff = addDays(today, -(settings.congress.windowDays + 30));
  const notes = [];
  const say = (msg) => { notes.push(msg); note(msg); };
  let added = 0;
  let readNow = 0;
  let dirty = false;

  // ---- transaction-level trades (API, optional) ----
  const hasApi = Boolean(env.FMP_API_KEY);
  if (hasApi) {
    const { rows, notes: apiNotes } = await fetchFmpCongress({ apiKey: env.FMP_API_KEY, fetchImpl });
    for (const n of apiNotes) say(n);
    for (const r of rows) {
      if (!state.trades[r.id]) { state.trades[r.id] = { ...r, firstSeenAt: new Date().toISOString() }; added += 1; }
    }
    state.apiCheckedAt = new Date().toISOString();
    // The free plan returns 25 rows per chamber. If every row was new, earlier rows may have been missed.
    if (rows.length && added === rows.length && Object.keys(state.trades).length > rows.length) {
      say('Every row returned by the API was new, so some disclosures between polls may have been missed (the free plan returns only the latest 25 per chamber).');
    }
    log(`trades: ${rows.length} returned, ${added} new`);
    dirty = true;
  }
  for (const [id, r] of Object.entries(state.trades)) {
    if ((r.disclosedDate ?? r.txDate ?? '') < cutoff) { delete state.trades[id]; dirty = true; }
  }

  // ---- official House filings: the index, then the reports themselves ----
  const houseOn = Boolean(client) && String(env.CONGRESS_HOUSE_INDEX ?? '').toLowerCase() !== 'off';
  const house = state.house;
  let blocked = Boolean(house.blockedUntil) && Date.parse(house.blockedUntil) > Date.now();
  if (house.blockedUntil && !blocked) { delete house.blockedUntil; dirty = true; }
  if (houseOn && blocked) say(`The House Clerk site refused or slowed this tracker's last request, so House reading is paused until ${house.blockedUntil.slice(11, 16)} UTC.`);
  const refuse = (err) => {
    blocked = true;
    house.blockedUntil = new Date(Date.now() + COOLDOWN_MS).toISOString();
    say(`${err.message} House reading is paused for ${Math.round(COOLDOWN_MS / 60_000)} minutes.`);
    dirty = true;
  };

  if (houseOn && !blocked && ctx.hasTime(9000) && (force || !house.fetchedAt || Date.now() - Date.parse(house.fetchedAt) > HOUSE_REFRESH_MS)) {
    try {
      const years = [...new Set([from.slice(0, 4), today.slice(0, 4)])];
      const filings = [];
      for (const y of years) {
        const res = await fetchHouseFilings({ year: Number(y), client });
        if (res.note) say(res.note);
        filings.push(...res.filings);
      }
      house.fetchedAt = new Date().toISOString();
      house.filings = filings.filter((f) => f.filedDate >= cutoff);
      delete house.blockedUntil;
      dirty = true;
      log(`House Clerk index: ${house.filings.length} periodic transaction reports in the window`);
    } catch (err) {
      if (err instanceof SourceAccessError) refuse(err);
      else say(`House Clerk index could not be read (${err.message}).`);
    }
  }

  if (houseOn && !blocked) {
    const todo = house.filings
      .filter((f) => isElectronicDocId(f.docId) && f.filedDate >= from && !isFinished(house.ptr[f.docId]))
      .sort((a, b) => b.filedDate.localeCompare(a.filedDate) || b.docId.localeCompare(a.docId));
    const cap = settings.congress.reportsPerRun ?? 40;
    let unreadableInARow = 0;
    for (const f of todo) {
      if (readNow >= cap || !ctx.hasTime(STEP_MS + RESERVE_MS)) break;
      const prev = house.ptr[f.docId];
      const entry = { status: 'failed', tries: triesSoFar(prev) + 1, readAt: new Date().toISOString(), count: 0, expected: 0, warnings: [], parser: PTR_PARSER_VERSION };
      try {
        const bytes = await client.getBytes(f.url, { accept: 'application/pdf, */*', timeout: Math.max(5000, Math.min(15_000, ctx.timeLeft() - RESERVE_MS)) });
        if (!bytes) {
          entry.status = 'missing';
          entry.warnings.push('The Clerk site returned "not found" for this report.');
        } else if (!isPdf(bytes)) {
          entry.warnings.push('The response was not a PDF.');
        } else {
          const parsed = await readPdf(bytes);
          entry.status = parsed.status;
          entry.expected = parsed.expected;
          entry.warnings = parsed.warnings.slice(0, 3);
          for (const [id, r] of Object.entries(state.trades)) if (r.docId === f.docId) delete state.trades[id];
          for (const raw of ptrRows(f, parsed)) {
            const row = normalizeTrade(raw, 'house-ptr');
            if (!row) continue;
            state.trades[row.id] = { ...row, docId: f.docId, firstSeenAt: new Date().toISOString() };
            entry.count += 1;
            added += 1;
          }
        }
      } catch (err) {
        if (err instanceof SourceAccessError) { refuse(err); break; }
        entry.warnings.push(String(err.message ?? err).slice(0, 160));
      }
      house.ptr[f.docId] = entry;
      readNow += 1;
      dirty = true;
      unreadableInARow = entry.status === 'ok' || entry.status === 'partial' ? 0 : unreadableInARow + 1;
      if (unreadableInARow >= ALARM_AFTER && readNow === unreadableInARow) {
        // Nothing in this run could be read. Stop asking the site for more, and try again later.
        house.blockedUntil = new Date(Date.now() + ALARM_PAUSE_MS).toISOString();
        say(`None of the latest House reports could be read, so the reader or the PDF layout may have changed. House reading is paused for ${ALARM_PAUSE_MS / 3_600_000} hours.`);
        break;
      }
    }
    if (readNow) log(`House reports: ${readNow} read this run, ${added} trades added`);
  }

  if (readNow) house.readAt = new Date().toISOString();

  // Forget bookkeeping for reports that left the window.
  const inIndex = new Set(house.filings.map((f) => f.docId));
  for (const id of Object.keys(house.ptr)) if (!inIndex.has(id)) { delete house.ptr[id]; dirty = true; }

  const coverage = houseOn || house.filings.length ? houseCoverage(house.filings, house.ptr, from) : null;
  if (coverage && houseOn) for (const n of coverageNotes(coverage)) say(n);

  if (dirty || readNow) await internal.setJSON(STATE_KEY, state);

  // Publish when something changed, and at least once a day so the window moves on.
  const published = await internal.getJSON(PUBLISHED_KEY);
  const done = !coverage || coverage.pending === 0;
  if (!(dirty || readNow || published?.day !== today || force)) return { done, changed: false };

  const companies = (await internal.getJSON(COMPANIES_KEY))?.byTicker ?? {};
  const sectors = Object.fromEntries(Object.entries(companies).filter(([, c]) => c.sector).map(([t, c]) => [t, c.sector]));

  const filings = house.filings.map((f) => {
    const p = house.ptr[f.docId];
    const read = !isElectronicDocId(f.docId) ? { status: 'scanned', count: null }
      : p && (p.status === 'ok' || p.status === 'partial') && p.parser === PTR_PARSER_VERSION ? { status: p.status === 'ok' ? 'read' : 'partial', count: p.count }
        : isFinished(p) ? { status: 'unreadable', count: null }
          : { status: 'pending', count: null };
    return { ...f, read };
  });
  const tradeSources = [];
  if (houseOn) tradeSources.push({ id: 'house-ptr', label: 'House periodic transaction reports (PDF)' });
  if (hasApi) tradeSources.push({ id: 'fmp', label: 'Financial Modeling Prep API' });
  const checkedAt = [house.readAt, state.apiCheckedAt].filter(Boolean).sort().pop() ?? house.fetchedAt ?? null;

  const { feed, summary, tickers } = buildCongressFeed({
    trades: Object.values(state.trades),
    filings,
    sectors,
    sources: {
      trades: tradeSources.length ? { id: tradeSources.map((s) => s.id).join('+'), label: tradeSources.map((s) => s.label).join(' and '), checkedAt } : null,
      filings: houseOn || house.filings.length ? { id: 'house-clerk', label: 'Clerk of the U.S. House of Representatives', checkedAt: house.fetchedAt ?? null } : null,
      senate: hasApi ? 'Included through the API.' : 'Not included. The Senate eFD site offers no bulk download, so a Senate source needs an API key.',
    },
    settings,
    notes: [...new Set(notes)],
    coverage,
  });
  await Promise.all([
    pub.setJSON('congress/feed.json', feed),
    pub.setJSON('congress/summary.json', summary),
    pub.setJSON('ref/universe-congress.json', { generatedAt: feed.generatedAt, tickers }),
  ]);
  await internal.setJSON(PUBLISHED_KEY, { day: today, at: feed.generatedAt });

  return {
    done,
    changed: added > 0,
    summary: {
      trades: feed.stats.trades,
      newThisRun: added,
      reportsReadThisRun: readNow,
      reportsPending: coverage?.pending ?? null,
      latestDisclosedDate: feed.stats.latestDisclosedDate,
      houseFilings: feed.stats.houseFilings,
      latestHouseFilingDate: feed.stats.latestHouseFilingDate,
      tradesSource: tradeSources.map((s) => s.id).join('+') || null,
      generatedAt: feed.generatedAt,
    },
  };
}
