// Form 4 refresh job: open-market insider purchases, and larger sales, over the
// last 30 days, read from Dataroma's real-time insider pages.
//
// Dataroma lists transactions newest filing first, 100 to a page. One *cycle*
// pages through the purchases and then the sales until it has everything filed
// on or after a start day, and saves its place after every run (a Netlify run
// lasts 30 seconds). When a cycle completes, each filing day it covered is
// replaced as a whole, so a day never mixes two reads and a correction at the
// source flows through. Most cycles only look back a few days; one a day goes
// back to the start of the window.
//
// The source is asked politely (see src/lib/source-client.mjs): about a page a
// second, and a refusal or a bot-check page stops the job for half an hour.

import { mapLimit } from '../lib/runner.mjs';
import { todayIn, addDays, weekdaysBetween, isWeekday } from '../lib/dates.mjs';
import { SourceAccessError } from '../lib/source-client.mjs';
import { FEED_PAGE, SOURCE_NAME, lineKey, summarizeInsiderLines, trimOverlap } from './providers/dataroma.mjs';
import { buildForm4Feed } from './feed.mjs';

const ET = 'America/New_York';
const STATE_VERSION = 2;
const STATE_KEY = 'form4/state.json';
const STREAMS = ['buys', 'sells'];
const PAGE_SIZE = 100;
const PAGE_RESERVE_MS = 6000; // left over for saving (and publishing) after the last page
const STALE_CYCLE_MS = 3 * 3_600_000; // an unfinished read older than this is dropped, because the list has moved on
const COOLDOWN_MS = 30 * 60_000;
const FINISHED = new Set(['done', 'empty']);

export const FORM4_DEFAULTS = {
  windowDays: 30,
  minBuyAmount: 0,
  minSaleAmount: 100_000,
  recentDays: 3,
  cycleGapMinutes: 20,
  quietGapMinutes: 240,
  fullEveryHours: 24,
};

const dayKey = (d) => `form4/days/${d}.json`;
const cycleKey = (name) => `form4/cycle-${name}.json`;

class RestartCycle extends Error {}

function freshState() {
  return { version: STATE_VERSION, days: {}, cycle: null, coverageFrom: null, lastAttemptAt: null, lastCompleted: null, lastFullAt: null, blockedUntil: null, dirty: false, lastBuildAt: null };
}

async function loadState(internal) {
  const raw = await internal.getJSON(STATE_KEY);
  if (raw?.version === STATE_VERSION) { raw.days ??= {}; return raw; }
  // An earlier version of this job read other data; its day files are not comparable, so clear them.
  if (raw?.days) {
    await Promise.all(Object.keys(raw.days).flatMap((d) => [internal.delete(dayKey(d)), internal.delete(`form4/queue/${d}.json`)].map((p) => p.catch(() => {}))));
  }
  return freshState();
}

function hourIn(zone, now) {
  return Number(new Intl.DateTimeFormat('en-US', { timeZone: zone, hour: 'numeric', hourCycle: 'h23' }).format(now));
}

/** Minutes between the starts of two cycles. Filings are accepted on weekdays, 6 am to 10 pm Eastern. */
export function cycleGapMinutes(opt, now = new Date()) {
  const quiet = !isWeekday(todayIn(ET, now)) || hourIn(ET, now) < 6 || hourIn(ET, now) >= 23;
  return quiet ? opt.quietGapMinutes : opt.cycleGapMinutes;
}

/**
 * What the next cycle covers: a full cycle goes back to the start of the window
 * (the first one, once a day after that, and after a long gap); the others only
 * go back to a day before the last completed cycle began, or `recentDays`.
 */
export function planCycle({ state, today, from, now = new Date(), opt, force = false }) {
  const lastDay = state.lastCompleted ? todayIn(ET, new Date(state.lastCompleted.startedAt)) : null;
  const fullAgeHours = state.lastFullAt ? (now.getTime() - Date.parse(state.lastFullAt)) / 3_600_000 : Infinity;
  if (force || !lastDay || lastDay < from || fullAgeHours >= opt.fullEveryHours) return { mode: 'full', stopBefore: from };
  const back = [addDays(today, -opt.recentDays), addDays(lastDay, -1)].sort()[0];
  return { mode: 'recent', stopBefore: back < from ? from : back };
}

// ---- reading one stream (purchases or sales) of a cycle ----

function newStream(startedAt) {
  return { startedAt, page: 1, pages: null, sig: null, finished: false, reason: null, oldest: null, lines: [] };
}

async function loadStream(internal, name, cycle) {
  const blob = await internal.getJSON(cycleKey(name));
  return blob && blob.startedAt === cycle.startedAt ? blob : newStream(cycle.startedAt);
}

/** The page header's totals change whenever the list gains or loses a row; a repeat of the last value means nothing moved. */
function totalsSignature(total) {
  return total ? [total.buys, total.buysAmount, total.sells, total.sellsAmount].join('|') : '';
}

async function readStream(ctx, { source, opt, cycle, name, stream, allowance }) {
  const minAmount = name === 'buys' ? opt.minBuyAmount : opt.minSaleAmount;
  let pagesRead = 0;
  while (!stream.finished) {
    if (pagesRead >= allowance || !ctx.hasTime(PAGE_RESERVE_MS)) break;
    const timeout = Math.max(4000, Math.min(15_000, ctx.timeLeft() - 5000));
    const res = await source.fetchPage({ stream: name, page: stream.page, minAmount, window: 'm' }, { timeout });
    pagesRead += 1;
    if (res.pages) stream.pages = Math.max(stream.pages ?? 0, res.pages);

    let lines = res.lines;
    const sig = totalsSignature(res.total);
    if (stream.page > 1 && stream.sig != null && sig !== stream.sig) {
      // Rows were added at the top between two reads, so this page starts with rows the last one ended with.
      lines = trimOverlap(stream.lines.slice(-PAGE_SIZE), lines);
      // More than a page of new rows pushes this page past the end of the last one: it then holds rows already read.
      const moved = (!lines.length && res.lines.length) || (lines.length && new Set(stream.lines.map(lineKey)).has(lineKey(lines[0])));
      if (moved) throw new RestartCycle('the list moved by a whole page while it was being read');
    }
    stream.sig = sig;

    const cut = lines.findIndex((l) => l.filedDate < cycle.stopBefore);
    const kept = cut === -1 ? lines : lines.slice(0, cut);
    for (const l of kept) stream.lines.push(l);
    if (kept.length) stream.oldest = kept[kept.length - 1].filedDate;

    const last = res.rowsSeen === 0 || (res.pagerFound ? stream.page >= stream.pages : res.rowsSeen < PAGE_SIZE);
    if (cut !== -1) { stream.finished = true; stream.reason = 'reached'; }
    else if (last) { stream.finished = true; stream.reason = 'exhausted'; }
    else stream.page += 1;
  }
  return pagesRead;
}

// ---- the job ----

/**
 * @param maxPages  pages to read in this run at most. Production relies on the time budget; tests use it to stop a run early.
 */
export async function runForm4(ctx, { source, force = false, now = new Date(), maxPages = Infinity }) {
  const { internal, pub, settings, log, note } = ctx;
  const opt = { ...FORM4_DEFAULTS, ...settings.form4 };
  const state = await loadState(internal);
  const save = () => internal.setJSON(STATE_KEY, state);

  const today = todayIn(ET, now);
  const from = addDays(today, -opt.windowDays);
  const sourceInfo = { name: SOURCE_NAME, url: FEED_PAGE, minBuyAmount: opt.minBuyAmount, minSaleAmount: opt.minSaleAmount };

  // Forget days that have left the window.
  for (const d of Object.keys(state.days)) {
    if (d < from) {
      await internal.delete(dayKey(d)).catch(() => {});
      delete state.days[d];
      state.dirty = true;
    }
  }

  /** The first day this site can vouch for: the window start, or later if the first read began later. */
  const firstDay = () => (state.coverageFrom && state.coverageFrom > from ? state.coverageFrom : from);
  const targetDays = () => {
    const withRows = Object.keys(state.days).filter((d) => state.days[d].rows > 0);
    return [...new Set([...weekdaysBetween(firstDay(), today), ...withRows])].sort().reverse();
  };

  let published = false;
  async function publish() {
    const days = targetDays();
    const docs = await mapLimit(days.filter((d) => state.days[d]?.rows > 0), 8, (d) => internal.getJSON(dayKey(d)));
    const rows = [];
    for (const doc of docs.results) if (doc?.rows) for (const r of doc.rows) rows.push(r);
    const coverage = days.map((d) => ({ date: d, status: state.days[d]?.status ?? 'pending', filings: state.days[d]?.filings ?? null }));
    const { feed, summary, tickers } = buildForm4Feed({ rows, days: coverage, settings, source: sourceInfo, window: { from: firstDay(), to: today, days: opt.windowDays } });
    await Promise.all([
      pub.setJSON('form4/feed.json', feed),
      pub.setJSON('form4/summary.json', summary),
      pub.setJSON('ref/universe-insiders.json', { generatedAt: feed.generatedAt, tickers }),
    ]);
    state.dirty = false;
    state.lastBuildAt = feed.generatedAt;
    await save();
    published = true;
  }

  const report = (extra = {}) => {
    const days = targetDays();
    const pending = days.filter((d) => !FINISHED.has(state.days[d]?.status));
    return {
      done: !state.cycle && !state.dirty,
      changed: published,
      summary: {
        source: SOURCE_NAME,
        window: { from: firstDay(), to: today },
        daysDone: days.length - pending.length,
        daysTotal: days.length,
        daysPending: pending,
        cycle: state.cycle ? { mode: state.cycle.mode, stopBefore: state.cycle.stopBefore, startedAt: state.cycle.startedAt } : null,
        lastCycle: state.lastCompleted,
        generatedAt: state.lastBuildAt,
        sourceRequests: source.stats.requests,
        ...extra,
      },
    };
  };

  // A refusal from the source stops everything for a while.
  if (state.blockedUntil) {
    if (Date.parse(state.blockedUntil) > now.getTime() && !force) {
      note(`${SOURCE_NAME} asked this client to stop; waiting until ${state.blockedUntil} before asking again.`);
      return report();
    }
    state.blockedUntil = null;
  }

  // Publish what an earlier run collected before spending this run's time on pages.
  if (state.dirty) await publish();

  // ---- start a cycle, or carry on with the one in progress ----
  let cycle = state.cycle;
  if (cycle && (force || now.getTime() - Date.parse(cycle.startedAt) > STALE_CYCLE_MS)) {
    note(force ? 'Dropped the unfinished read because a full refresh was asked for.' : 'Dropped an unfinished read that was more than three hours old; the list has moved on since.');
    cycle = null;
    state.cycle = null;
  }
  if (!cycle) {
    const sinceAttempt = state.lastAttemptAt ? (now.getTime() - Date.parse(state.lastAttemptAt)) / 60_000 : Infinity;
    if (force || sinceAttempt >= cycleGapMinutes(opt, now)) {
      cycle = { ...planCycle({ state, today, from, now, opt, force }), startedAt: now.toISOString() };
      state.cycle = cycle;
      state.lastAttemptAt = cycle.startedAt;
      log(`Starting a ${cycle.mode} read of filings since ${cycle.stopBefore}.`);
    }
  }
  if (!cycle) {
    await save();
    return report({ pagesReadThisRun: 0 });
  }

  // ---- read pages ----
  const streams = {};
  const touched = [];
  let pagesRead = 0;
  let failure = null;
  try {
    for (const name of STREAMS) streams[name] = await loadStream(internal, name, cycle);
    for (const name of STREAMS) {
      if (streams[name].finished) continue;
      touched.push(name);
      pagesRead += await readStream(ctx, { source, opt, cycle, name, stream: streams[name], allowance: maxPages - pagesRead });
      if (!streams[name].finished) break; // out of time
    }
  } catch (err) {
    failure = err;
  }

  if (failure instanceof RestartCycle) {
    note(`Starting the read over: ${failure.message}.`);
    state.cycle = null;
    await save();
    return report({ pagesReadThisRun: pagesRead });
  }
  // Keep the pages already read, even when the next one failed.
  await Promise.all(touched.map((n) => internal.setJSON(cycleKey(n), streams[n]))).catch(() => {});
  if (failure) {
    if (failure instanceof SourceAccessError) state.blockedUntil = new Date(now.getTime() + COOLDOWN_MS).toISOString();
    await save();
    throw failure;
  }

  log(`${pagesRead} pages read (${STREAMS.map((n) => `${n}: ${streams[n].lines.length} lines, page ${streams[n].page}${streams[n].finished ? ' done' : ''}`).join('; ')})`);

  // ---- a finished cycle replaces the days it covered ----
  if (STREAMS.every((n) => streams[n].finished)) {
    try {
      await finishCycle({ internal, state, cycle, streams, today, now });
    } catch (err) {
      state.cycle = null;
      await save();
      throw err;
    }
    await save();
    await Promise.all(STREAMS.map((n) => internal.delete(cycleKey(n)).catch(() => {})));
    const c = state.lastCompleted;
    log(`Read complete: ${c.lines} lines became ${c.rows} insider transactions.`);
  } else {
    await save();
  }

  if (state.dirty && ctx.hasTime(4000)) await publish();

  const days = targetDays();
  const failedDays = days.filter((d) => !FINISHED.has(state.days[d]?.status));
  if (!state.cycle && failedDays.length && state.lastCompleted) note(`${failedDays.length} filing day(s) in the window have not been read yet: ${failedDays.slice(0, 5).join(', ')}.`);
  return report({ pagesReadThisRun: pagesRead });
}

async function finishCycle({ internal, state, cycle, streams, today, now }) {
  if (!streams.buys.lines.length) {
    throw new Error(`${SOURCE_NAME} listed no insider purchases for this period, which is not plausible. The days already saved were left as they are.`);
  }
  const lines = STREAMS.flatMap((n) => streams[n].lines);
  const rows = summarizeInsiderLines(lines);
  const byDay = new Map();
  for (const r of rows) {
    if (!byDay.has(r.filedDate)) byDay.set(r.filedDate, []);
    byDay.get(r.filedDate).push(r);
  }

  // If the purchases list ran out inside the window, the source's month starts later than ours and its oldest day is cut off.
  let settledFrom = cycle.stopBefore;
  const buys = streams.buys;
  if (buys.reason === 'exhausted' && buys.oldest && buys.oldest >= settledFrom) settledFrom = addDays(buys.oldest, 1);

  const readAt = now.toISOString();
  const dates = [];
  for (let d = settledFrom; d <= today; d = addDays(d, 1)) dates.push(d);
  await mapLimit(dates, 6, async (d) => {
    const dayRows = byDay.get(d) ?? [];
    const prev = state.days[d];
    if (dayRows.length) {
      await internal.setJSON(dayKey(d), { date: d, readAt, rows: dayRows });
      state.days[d] = { status: 'done', rows: dayRows.length, filings: new Set(dayRows.map((r) => r.accession)).size, readAt };
    } else {
      if (prev?.rows) await internal.delete(dayKey(d)).catch(() => {});
      if (isWeekday(d)) state.days[d] = { status: 'empty', rows: 0, filings: 0, readAt };
      else delete state.days[d];
    }
  });

  state.coverageFrom = state.coverageFrom && state.coverageFrom < settledFrom ? state.coverageFrom : settledFrom;
  state.lastCompleted = { startedAt: cycle.startedAt, finishedAt: readAt, mode: cycle.mode, stopBefore: cycle.stopBefore, lines: lines.length, rows: rows.length };
  if (cycle.mode === 'full') state.lastFullAt = cycle.startedAt;
  state.cycle = null;
  state.dirty = true;
}
