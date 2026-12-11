#!/usr/bin/env node
// Writes a plain summary of the tracker's state, for people and for the daily
// agent:  <out>/status.json  and  <out>/STATUS.md
//
//   node scripts/publish-status.mjs                 read the live site's storage
//   node scripts/publish-status.mjs --local         read ./.data instead
//   node scripts/publish-status.mjs --out=folder    where to write (default: tracker-status)
//
// The GitHub Actions workflow pushes the two files to the `tracker-status`
// branch, never to main, so publishing a status does not redeploy the site.

import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { openStores } from '../src/lib/store.mjs';
import { JOBS } from '../src/lib/runner.mjs';
import { allConfiguredManagers } from '../src/lib/config.mjs';
import { loadDotEnv } from './env.mjs';

loadDotEnv();

const flags = Object.fromEntries(process.argv.slice(2).filter((a) => a.startsWith('--')).map((a) => { const [k, v] = a.slice(2).split('='); return [k, v ?? true]; }));
const out = flags.out ?? 'tracker-status';

// Hours a job may go without a complete run before it counts as late.
// Keep in step with MAX_AGE_HOURS in public/assets/js/data.js.
const MAX_AGE_HOURS = { '13f': 9 * 24, form4: 4 * 24, congress: 2 * 24, prices: 4 * 24 };
const LABELS = { '13f': 'Institutional holdings (13F)', form4: 'Insider trades (Form 4)', congress: 'Congressional trades', prices: 'Prices' };

export function jobState(status, job, now = Date.now()) {
  if (!status) return 'never';
  if (!status.ok && (status.consecutiveFailures ?? 0) >= 2) return 'failing';
  if (!status.lastCompleteAt) return 'starting';
  return (now - Date.parse(status.lastCompleteAt)) / 3_600_000 > (MAX_AGE_HOURS[job] ?? 96) ? 'late' : 'ok';
}

export function buildStatus({ statuses, managersDoc, form4, congress, prices, configured, now = new Date() }) {
  const attention = [];
  const jobs = {};
  for (const job of JOBS) {
    const s = statuses[job] ?? null;
    const state = jobState(s, job, now.getTime());
    jobs[job] = {
      label: LABELS[job], state,
      lastRunAt: s?.lastRunAt ?? null, lastCompleteAt: s?.lastCompleteAt ?? null, lastRunner: s?.lastRunner ?? null,
      consecutiveFailures: s?.consecutiveFailures ?? 0, error: s?.error ?? null, errorType: s?.errorType ?? null,
      notes: s?.notes ?? [], summary: s?.summary ?? null,
    };
    if (state === 'failing') attention.push(`${LABELS[job]}: failing ${jobs[job].consecutiveFailures} runs in a row. Last error: ${s.error ?? 'unknown'}`);
    else if (state === 'late') attention.push(`${LABELS[job]}: no complete run since ${s.lastCompleteAt}.`);
    else if (state === 'never' && (job !== 'prices' && job !== 'congress')) attention.push(`${LABELS[job]}: has never run.`);
    if (s?.errorType === 'SourceAccessError') attention.push(`${LABELS[job]}: the source refused or throttled the request. Do not raise the request rate or try to get around it; the run log says which source.`);
  }

  const data = {};
  if (managersDoc) {
    const missing = managersDoc.coverage?.missing ?? [];
    data.thirteenF = {
      period: managersDoc.period, periodLabel: managersDoc.periodLabel, deadline: managersDoc.deadline,
      filed: managersDoc.coverage?.filed ?? null, tracked: managersDoc.coverage?.tracked ?? null,
      latestFiledDate: managersDoc.latestFiledDate ?? null,
      notOnLatestQuarter: missing.map((m) => ({ cik: m.cik, label: m.label, status: m.status, statusText: m.statusText })),
    };
    for (const m of missing) {
      // A manager that only files notices, or has nothing on file, needs a person to pick the right filer.
      if (m.status === 'notice' || m.status === 'none' || m.status === 'error') attention.push(`13F manager "${m.label}" (CIK ${m.cik}): ${m.statusText ?? m.status}`);
    }
    const afterDeadline = managersDoc.deadline && now.toISOString().slice(0, 10) > managersDoc.deadline;
    const behind = missing.filter((m) => m.status === 'behind');
    if (afterDeadline && behind.length) attention.push(`13F: ${behind.length} manager(s) have nothing for ${managersDoc.periodLabel} after the ${managersDoc.deadline} deadline: ${behind.map((m) => m.label).join(', ')}.`);
  }
  if (form4) {
    data.form4 = { window: form4.window, daysDone: form4.coverage?.daysDone ?? null, daysTotal: form4.coverage?.daysTotal ?? null, latestFiledDate: form4.stats?.latestFiledDate ?? null, trades: form4.stats?.filings ?? null, clusters: form4.clusterCount ?? null };
  }
  if (congress) {
    data.congress = { trades: congress.stats?.trades ?? 0, houseFilings: congress.stats?.houseFilings ?? 0, latestDisclosedDate: congress.stats?.latestDisclosedDate ?? null, houseReports: congress.coverage ?? null, sources: congress.sources ?? null, notes: congress.notes ?? [] };
  }
  if (prices) data.prices = { source: prices.source ?? null, tickers: Object.keys(prices.quotes ?? {}).length, generatedAt: prices.generatedAt ?? null };

  const enabled = configured.filter((m) => m.enabled);
  return {
    generatedAt: now.toISOString(),
    overall: attention.length ? 'attention' : 'ok',
    attention: [...new Set(attention)],
    jobs, data,
    config: { managersEnabled: enabled.length, managersDisabled: configured.length - enabled.length },
  };
}

export function toMarkdown(st) {
  const lines = [
    '# Tracker status',
    '',
    `Written ${st.generatedAt} (UTC). Overall: **${st.overall === 'ok' ? 'OK' : 'needs attention'}**.`,
    '',
  ];
  if (st.attention.length) {
    lines.push('## Needs attention', '', ...st.attention.map((a) => `- ${a}`), '');
  }
  lines.push('## Jobs', '', '| Job | State | Last complete run (UTC) | Last run by | Notes |', '| --- | --- | --- | --- | --- |');
  for (const j of Object.values(st.jobs)) {
    const notes = [j.error ? `Error: ${j.error}` : null, ...j.notes].filter(Boolean).join(' / ').replace(/\|/g, '\\|');
    lines.push(`| ${j.label} | ${j.state} | ${j.lastCompleteAt ?? 'never'} | ${j.lastRunner ?? '-'} | ${notes || '-'} |`);
  }
  lines.push('');
  const d = st.data;
  lines.push('## Data on the site', '');
  if (d.thirteenF) {
    lines.push(`- 13F: ${d.thirteenF.periodLabel}, ${d.thirteenF.filed} of ${d.thirteenF.tracked} tracked managers filed; newest filing ${d.thirteenF.latestFiledDate ?? 'unknown'}.`);
    for (const m of d.thirteenF.notOnLatestQuarter) lines.push(`  - ${m.label} (CIK ${m.cik}): ${m.statusText ?? m.status}`);
  } else lines.push('- 13F: nothing published yet.');
  lines.push(d.form4 ? `- Form 4: ${d.form4.trades} trades, ${d.form4.daysDone} of ${d.form4.daysTotal} filing days loaded; newest filing ${d.form4.latestFiledDate ?? 'unknown'}.` : '- Form 4: nothing published yet.');
  lines.push(d.congress ? `- Congress: ${d.congress.trades} trades, ${d.congress.houseFilings} House filings; newest disclosure ${d.congress.latestDisclosedDate ?? 'unknown'}.` : '- Congress: nothing published yet.');
  const hr = d.congress?.houseReports;
  if (hr) lines.push(`  - House reports: ${hr.read} of ${hr.electronic} electronic reports read (${hr.pending} waiting, ${hr.unreadable} unreadable, ${hr.partial} partly readable); ${hr.scanned} scanned paper filings are listed only.`);
  lines.push(d.prices ? `- Prices: ${d.prices.tickers} quotes from ${d.prices.source?.label ?? 'the provider'}, snapshot ${d.prices.generatedAt}.` : '- Prices: no snapshot (no price key, or not run yet).');
  lines.push('', `Managers in config/managers.json: ${st.config.managersEnabled} enabled, ${st.config.managersDisabled} switched off.`, '');
  return lines.join('\n');
}

async function main() {
  const stores = await openStores(flags.local ? 'local' : 'api', { dir: flags.dir ?? '.data' });
  const get = (key) => stores.pub.getJSON(key).catch(() => null);
  const statuses = Object.fromEntries(await Promise.all(JOBS.map(async (j) => [j, await get(`status/${j}.json`)])));
  const [managersDoc, form4, congress, prices] = await Promise.all([get('13f/managers.json'), get('form4/summary.json'), get('congress/summary.json'), get('prices/snapshot.json')]);
  const status = buildStatus({ statuses, managersDoc, form4, congress, prices, configured: allConfiguredManagers() });
  await mkdir(out, { recursive: true });
  await writeFile(join(out, 'status.json'), `${JSON.stringify(status, null, 2)}\n`);
  await writeFile(join(out, 'STATUS.md'), toMarkdown(status));
  console.log(`Overall: ${status.overall}. ${status.attention.length} item(s) need attention.`);
  for (const a of status.attention) console.log(`  - ${a}`);
  console.log(`Wrote ${join(out, 'status.json')} and ${join(out, 'STATUS.md')}`);
}

if (import.meta.url === `file://${process.argv[1]}`) {
  main().catch((err) => { console.error(err.message); process.exitCode = 1; });
}
