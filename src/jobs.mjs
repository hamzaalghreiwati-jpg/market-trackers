// Job registry: wires each refresh job to its dependencies. Netlify functions,
// the command line and GitHub Actions all start jobs through runNamedJob().

import { settings, activeManagers } from './lib/config.mjs';
import { createSecClient } from './lib/sec.mjs';
import { runJob, JOBS } from './lib/runner.mjs';
import { run13F } from './thirteenf/job.mjs';
import { runForm4 } from './form4/job.mjs';
import { runEnrich } from './enrich/job.mjs';
import { runCongress } from './congress/job.mjs';
import { runPrices } from './prices/service.mjs';

export { JOBS, settings };

function secClient(env) {
  return createSecClient({
    userAgent: env.SEC_USER_AGENT,
    perSecond: Number(env.SEC_MAX_RPS) || settings.sec.maxRequestsPerSecond,
    concurrency: settings.sec.maxConcurrent,
  });
}

const RUNNERS = {
  '13f': (ctx, o) => run13F(ctx, { sec: secClient(ctx.env), managers: activeManagers(), force: o.force }),
  form4: (ctx, o) => runForm4(ctx, { sec: secClient(ctx.env), force: o.force }),
  enrich: (ctx, o) => runEnrich(ctx, { sec: secClient(ctx.env), managers: activeManagers(), force: o.force }),
  congress: (ctx, o) => runCongress(ctx, { force: o.force }),
  prices: (ctx, o) => runPrices(ctx, { force: o.force }),
};

/**
 * @param name     one of JOBS
 * @param stores   from openStores()
 * @param runner   'netlify' | 'github' | 'cli' (recorded in the status file)
 * @param budgetMs time the job may use before it must save its place and return
 */
export async function runNamedJob(name, { stores, runner = 'cli', budgetMs = 23_000, env = process.env, force = false, quiet = false } = {}) {
  const fn = RUNNERS[name];
  if (!fn) throw new Error(`Unknown job "${name}". Jobs: ${JOBS.join(', ')}`);
  return runJob({ name, stores, budgetMs, runner, env, settings, quiet }, (ctx) => fn(ctx, { force }));
}
