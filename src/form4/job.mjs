// Form 4 refresh job: every Form 4 accepted by EDGAR in the last 30 days.
//
// For each business day in the window the job reads EDGAR's daily index, then
// downloads each Form 4 once and keeps its open-market buys and sells. Work is
// saved per day with a cursor, so a 30-second scheduled run and a long
// command-line run share the same progress.

import { secUrls } from '../lib/sec.mjs';
import { mapLimit } from '../lib/runner.mjs';
import { todayIn, addDays, weekdaysBetween } from '../lib/dates.mjs';
import { parseMasterIndex, parseFormIndex, form4Queue } from './index.mjs';
import { parseForm4Submission } from './parse.mjs';
import { buildForm4Feed } from './feed.mjs';

const STATE_KEY = 'form4/state.json';
export const SIC_KEY = 'ref/issuer-sic.json';
const queueKey = (d) => `form4/queue/${d}.json`;
const dayKey = (d) => `form4/days/${d}.json`;
const FINISHED = new Set(['done', 'empty']);

export async function runForm4(ctx, { sec, force = false }) {
  const { internal, pub, settings, log, note } = ctx;
  const opt = settings.form4;
  const state = (await internal.getJSON(STATE_KEY)) ?? { version: 1, days: {}, lastBuildAt: null, dirty: false };
  state.days ??= {};
  const save = () => internal.setJSON(STATE_KEY, state);

  const today = todayIn('America/New_York');
  const to = addDays(today, -1);
  const from = addDays(today, -opt.windowDays);
  const targetDays = weekdaysBetween(from, to); // newest first

  // Drop days that have left the window.
  for (const d of Object.keys(state.days)) {
    if (d < from) {
      await Promise.all([internal.delete(queueKey(d)), internal.delete(dayKey(d))]).catch(() => {});
      delete state.days[d];
      state.dirty = true;
    }
  }

  let published = false;
  async function publish() {
    const withRows = targetDays.filter((d) => state.days[d]?.rows > 0);
    const docs = await mapLimit(withRows, 8, (d) => internal.getJSON(dayKey(d)));
    const rows = [];
    for (const doc of docs.results) if (doc?.rows) rows.push(...doc.rows);
    const days = targetDays.map((d) => ({ date: d, status: state.days[d]?.status ?? 'pending', filings: state.days[d]?.total ?? null, done: state.days[d]?.done ?? 0, failed: state.days[d]?.failed ?? 0 }));
    const { feed, summary, tickers } = buildForm4Feed({ rows, days, settings, window: { from, to, days: opt.windowDays } });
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

  // Publish what the previous run collected before spending this run's budget on downloads,
  // so the site is never more than one run behind.
  if (state.dirty || force) await publish();

  let sicCache = null;
  let sicChanged = false;
  let filingsRead = 0;

  for (const day of targetDays) {
    if (!ctx.hasTime(7000)) break;
    let info = state.days[day];
    if (info && FINISHED.has(info.status)) continue;

    // ---- index for the day ----
    let queue = info?.total != null ? await internal.getJSON(queueKey(day)) : null;
    if (!queue) {
      let entries = null;
      let source = 'master';
      const master = await sec.getText(secUrls.dailyIndex(day, 'master'), { timeout: 12_000 });
      if (master != null) entries = parseMasterIndex(master);
      if (!entries || entries.length === 0) {
        const form = await sec.getText(secUrls.dailyIndex(day, 'form'), { timeout: 12_000 });
        if (form != null) { entries = parseFormIndex(form); source = 'form'; }
      }
      if (!entries) {
        // No index: a market holiday, or (for the last day or two) the nightly index is not published yet.
        if (day <= addDays(today, -3)) { state.days[day] = { status: 'empty', total: 0, done: 0, rows: 0, failed: 0 }; state.dirty = true; }
        else state.days[day] = { status: 'pending', note: 'Daily index not published yet.' };
        await save();
        continue;
      }
      if (entries.length === 0) throw new Error(`The EDGAR daily index for ${day} could not be parsed (unexpected format).`);
      queue = form4Queue(entries);
      await internal.setJSON(queueKey(day), queue);
      info = { status: queue.length ? 'partial' : 'done', total: queue.length, done: 0, rows: 0, failed: 0, source };
      state.days[day] = info;
      state.dirty = true;
      await save();
      log(`${day}: ${queue.length} Form 4 filings listed (${entries.length} filings of all types)`);
      if (!queue.length) continue;
    }

    // ---- filings ----
    const dayDoc = (await internal.getJSON(dayKey(day))) ?? { rows: [] };
    sicCache ??= (await internal.getJSON(SIC_KEY)) ?? {};
    const todo = queue.slice(info.done);
    let failed = 0;
    const { processed } = await mapLimit(todo, settings.sec.maxConcurrent, async (item) => {
      try {
        const timeout = Math.max(3000, Math.min(15_000, ctx.timeLeft() - 2500));
        const txt = await sec.getText(secUrls.archivePath(item.path), { timeout, retries: 1 });
        if (txt == null) { failed += 1; return; } // listed in the index but since removed from the archive
        const parsed = parseForm4Submission(txt, { accession: item.accession, form: item.form });
        if (!parsed) return;
        for (const r of parsed.rows) dayDoc.rows.push(r);
        const { cik, sic, ticker, name } = parsed.issuer;
        if (cik && sic && sicCache[cik]?.sic !== sic) { sicCache[cik] = { sic, t: ticker ?? sicCache[cik]?.t ?? null, n: name }; sicChanged = true; }
      } catch (err) {
        if (err.name === 'SecAccessError') throw err;
        failed += 1;
      }
    }, () => !ctx.hasTime(4500));

    filingsRead += processed;
    info.done += processed;
    info.failed = (info.failed ?? 0) + failed;
    info.rows = dayDoc.rows.length;
    if (info.done >= info.total) info.status = 'done';
    await internal.setJSON(dayKey(day), dayDoc);
    state.dirty = true;
    await save();
    log(`${day}: ${info.done}/${info.total} filings read, ${info.rows} open-market trades so far`);
  }

  if (sicChanged) await internal.setJSON(SIC_KEY, sicCache);
  if (state.dirty && ctx.hasTime(4000)) await publish();

  const pending = targetDays.filter((d) => !FINISHED.has(state.days[d]?.status));
  const waitingOnIndex = pending.length > 0 && pending.every((d) => state.days[d]?.status === 'pending');
  if (waitingOnIndex && pending[pending.length - 1] < addDays(today, -1)) note(`The EDGAR daily index for ${pending[pending.length - 1]} is still not available.`);
  const failedTotal = targetDays.reduce((s, d) => s + (state.days[d]?.failed ?? 0), 0);
  if (failedTotal > 25) note(`${failedTotal} listed filings could not be read in the current window.`);

  return {
    done: (pending.length === 0 || waitingOnIndex) && !state.dirty,
    changed: published,
    summary: {
      window: { from, to },
      daysDone: targetDays.length - pending.length,
      daysTotal: targetDays.length,
      daysPending: pending,
      filingsReadThisRun: filingsRead,
      generatedAt: state.lastBuildAt,
      secRequests: sec.stats.requests,
    },
  };
}
