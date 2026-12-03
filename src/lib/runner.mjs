// Runs one refresh job with a time budget, a lease, and a public status record.
//
// Netlify scheduled functions stop after 30 seconds, so every job is written
// as resumable steps: do as much as fits in the budget, save a cursor, and let
// the next run continue. The same job code runs with a long budget from the
// command line and from GitHub Actions.

import { acquireLock } from './store.mjs';
import { redact } from './http.mjs';

export const JOBS = ['13f', 'form4', 'enrich', 'congress', 'prices'];

export async function runJob({ name, stores, budgetMs = 24_000, runner = 'cli', env = process.env, settings, quiet = false }, fn) {
  const startedAt = Date.now();
  const deadline = startedAt + budgetMs;
  const owner = `${runner}-${startedAt}-${Math.random().toString(36).slice(2, 8)}`;
  const notes = [];
  const log = (msg) => { if (!quiet) console.log(`[${name}] ${msg}`); };
  const note = (msg) => { notes.push(String(msg)); log(`note: ${msg}`); };

  const release = await acquireLock(stores.internal, `job-${name}`, { ttlMs: budgetMs + 45_000, owner });
  if (!release) {
    log('another runner holds this job; skipping');
    return { name, skipped: 'locked' };
  }

  const ctx = {
    name, runner, env, settings, startedAt, deadline, log, note,
    pub: stores.pub,
    internal: stores.internal,
    timeLeft: () => deadline - Date.now(),
    /** True while there is at least `ms` left in the budget. */
    hasTime: (ms = 0) => deadline - Date.now() > ms,
  };

  let outcome;
  try {
    const result = (await fn(ctx)) ?? {};
    outcome = { ok: true, done: result.done !== false, summary: result.summary ?? null, changed: Boolean(result.changed) };
  } catch (err) {
    const message = redact(err?.message ?? String(err));
    log(`failed: ${message}`);
    outcome = { ok: false, done: false, error: message, errorType: err?.name ?? 'Error', summary: null, changed: false };
  } finally {
    await release();
  }

  const key = `status/${name}.json`;
  const prev = (await stores.pub.getJSON(key).catch(() => null)) ?? {};
  const nowIso = new Date().toISOString();
  const status = {
    job: name,
    lastRunAt: nowIso,
    lastRunner: runner,
    ok: outcome.ok,
    done: outcome.done,
    durationMs: Date.now() - startedAt,
    summary: outcome.summary ?? prev.summary ?? null,
    error: outcome.ok ? null : outcome.error,
    errorType: outcome.ok ? null : outcome.errorType,
    notes: notes.slice(0, 20),
    lastSuccessAt: outcome.ok ? nowIso : prev.lastSuccessAt ?? null,
    lastCompleteAt: outcome.ok && outcome.done ? nowIso : prev.lastCompleteAt ?? null,
    consecutiveFailures: outcome.ok ? 0 : (prev.consecutiveFailures ?? 0) + 1,
  };
  await stores.pub.setJSON(key, status).catch((err) => log(`could not write status: ${err.message}`));
  return { name, ...outcome, notes };
}

/** Run async work over items with a concurrency cap; stops taking new items when `shouldStop()` is true. */
export async function mapLimit(items, limit, worker, shouldStop = () => false) {
  const results = new Array(items.length);
  let next = 0;
  async function lane() {
    for (;;) {
      if (shouldStop()) return;
      const i = next;
      next += 1;
      if (i >= items.length) return;
      results[i] = await worker(items[i], i);
    }
  }
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, lane));
  return { results, processed: Math.min(next, items.length) };
}
