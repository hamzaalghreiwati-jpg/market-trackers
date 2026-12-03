// Shared wrapper for the Netlify scheduled functions.
//
// Netlify stops a scheduled function after 30 seconds, so each invocation gets
// a 23-second budget: it does a slice of the job, saves its place and returns.
// The schedules in netlify.toml fire often enough for the slices to add up.

import { openStores } from './lib/store.mjs';
import { runNamedJob } from './jobs.mjs';

const BUDGET_MS = 23_000;

export function scheduledHandler(name) {
  return async () => {
    const stores = await openStores('netlify');
    const result = await runNamedJob(name, { stores, runner: 'netlify', budgetMs: BUDGET_MS });
    console.log(JSON.stringify({ job: name, ok: result.ok ?? null, done: result.done ?? null, skipped: result.skipped ?? null, error: result.error ?? null, summary: result.summary ?? null }));
    return new Response(null, { status: 204 });
  };
}
