// Job registry: wires each refresh job to its dependencies. Netlify functions,
// the command line and GitHub Actions all start jobs through runNamedJob().

import { settings, activeManagers } from './lib/config.mjs';
import { createSourceClient } from './lib/source-client.mjs';
import { runJob, JOBS } from './lib/runner.mjs';
import { run13F } from './thirteenf/job.mjs';
import { createThirteenFInfo } from './thirteenf/providers/thirteenfinfo.mjs';
import { runForm4 } from './form4/job.mjs';
import { createDataroma } from './form4/providers/dataroma.mjs';
import { runCongress } from './congress/job.mjs';
import { runPrices } from './prices/service.mjs';

export { JOBS, settings };

/** One polite client per website: its own pace, and an honest User-Agent that carries no personal details. */
function clientFor(name) {
  return createSourceClient({ name, perSecond: settings.sources.requestsPerSecond, concurrency: settings.sources.maxConcurrent });
}

const RUNNERS = {
  '13f': (ctx, o) => run13F(ctx, { source: createThirteenFInfo({ client: clientFor('13f.info') }), managers: activeManagers(), force: o.force }),
  form4: (ctx, o) => runForm4(ctx, { source: createDataroma({ client: clientFor('Dataroma') }), force: o.force }),
  congress: (ctx, o) => runCongress(ctx, { force: o.force, client: clientFor('House Clerk') }),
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
