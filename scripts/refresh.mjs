#!/usr/bin/env node
// Run refresh jobs from a terminal or from GitHub Actions.
//
//   node scripts/refresh.mjs doctor                 check configuration, change nothing
//   node scripts/refresh.mjs 13f --local            write to ./.data (for `npm run dev`)
//   node scripts/refresh.mjs all                    write to the live site's Netlify Blobs
//   node scripts/refresh.mjs form4 --budget=900     give the job up to 15 minutes
//   node scripts/refresh.mjs 13f enrich             several jobs, in the order given
//
// Options: --local  --dir=<folder>  --budget=<seconds per job>  --force  --runner=<name>

import { readFileSync } from 'node:fs';
import { openStores } from '../src/lib/store.mjs';
import { runNamedJob, JOBS } from '../src/jobs.mjs';
import { activeManagers } from '../src/lib/config.mjs';
import { validateUserAgent } from '../src/lib/sec.mjs';
import { loadDotEnv } from './env.mjs';

loadDotEnv();

const args = process.argv.slice(2);
const flags = Object.fromEntries(args.filter((a) => a.startsWith('--')).map((a) => { const [k, v] = a.slice(2).split('='); return [k, v ?? true]; }));
const names = args.filter((a) => !a.startsWith('--'));
const command = names[0] ?? 'help';
const target = flags.local ? 'local' : 'api';
const env = process.env;

function doctor() {
  const lines = [];
  let fatal = 0;
  const check = (ok, label, detail, required = true) => {
    lines.push(`${ok ? '  ok ' : required ? ' MISSING' : '  -- '} ${label}${detail ? ` — ${detail}` : ''}`);
    if (!ok && required) fatal += 1;
  };
  try { validateUserAgent(env.SEC_USER_AGENT); check(true, 'SEC_USER_AGENT', 'set, includes a contact email'); } catch (err) { check(false, 'SEC_USER_AGENT', err.message); }
  if (target === 'api') {
    check(Boolean(env.NETLIFY_SITE_ID), 'NETLIFY_SITE_ID', env.NETLIFY_SITE_ID ? 'set' : 'needed to write to the live site (or use --local)');
    check(Boolean(env.NETLIFY_AUTH_TOKEN), 'NETLIFY_AUTH_TOKEN', env.NETLIFY_AUTH_TOKEN ? 'set' : 'needed to write to the live site (or use --local)');
  }
  check(Boolean(env.OPENFIGI_API_KEY), 'OPENFIGI_API_KEY', env.OPENFIGI_API_KEY ? 'set' : 'optional; without it ticker mapping is limited to about 250 securities a minute', false);
  check(Boolean(env.TWELVEDATA_API_KEY), 'TWELVEDATA_API_KEY', env.TWELVEDATA_API_KEY ? 'set' : 'optional; prices stay disconnected without it', false);
  check(Boolean(env.FMP_API_KEY), 'FMP_API_KEY', env.FMP_API_KEY ? 'set' : 'optional; congressional trades show official House filings only without it', false);
  try { const m = activeManagers(); check(m.length > 0, 'config/managers.json', `${m.length} managers enabled`); } catch (err) { check(false, 'config/managers.json', err.message); }
  console.log(`Configuration (${target === 'local' ? 'local folder' : 'live site'}):\n${lines.join('\n')}`);
  return fatal;
}

async function main() {
  if (command === 'help' || flags.help) {
    console.log(readFileSync(new URL(import.meta.url), 'utf8').split('\n').slice(1, 11).map((l) => l.replace(/^\/\/ ?/, '')).join('\n'));
    console.log(`\nJobs: ${JOBS.join(', ')}, all`);
    return 0;
  }
  if (command === 'doctor') return doctor() ? 2 : 0;

  const jobs = names.includes('all') ? JOBS : [...new Set(names)];
  for (const j of jobs) if (!JOBS.includes(j)) { console.error(`Unknown job "${j}". Jobs: ${JOBS.join(', ')}, all`); return 2; }
  if (doctor()) { console.error('\nNot started: fix the items marked MISSING above.'); return 2; }

  const stores = await openStores(target, { dir: flags.dir ?? '.data' });
  const budgetMs = (Number(flags.budget) || 600) * 1000;
  const runner = flags.runner ?? (env.GITHUB_ACTIONS ? 'github' : 'cli');
  let failed = 0;
  const results = {};
  for (const name of jobs) {
    console.log(`\n=== ${name} (up to ${Math.round(budgetMs / 1000)} s) ===`);
    const res = await runNamedJob(name, { stores, runner, budgetMs, env, force: Boolean(flags.force) });
    results[name] = { ok: res.ok ?? null, done: res.done ?? null, skipped: res.skipped ?? null, error: res.error ?? null, summary: res.summary ?? null, notes: res.notes ?? [] };
    if (res.ok === false) failed += 1;
    console.log(JSON.stringify(results[name], null, 2));
    // A 403/429 from SEC means "stop": carrying on with the other SEC jobs would only prolong a block.
    if (res.errorType === 'SecAccessError') { console.error('\nStopping: SEC asked this client to back off.'); break; }
  }
  return failed ? 1 : 0;
}

main().then((code) => { process.exitCode = code; }).catch((err) => { console.error(err); process.exitCode = 1; });
