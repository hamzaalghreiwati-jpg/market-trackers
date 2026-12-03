// GET /api/price?symbol=AAPL
//
// Latest quote and one year of daily closes for one ticker. The provider's API
// key stays on the server; answers are cached in Netlify Blobs and counted
// against a daily request budget so a free-tier quota is never overrun.

import { openStores } from '../../src/lib/store.mjs';
import { settings } from '../../src/lib/config.mjs';
import { createPriceProvider, getPrice } from '../../src/prices/service.mjs';
import { checkAccess } from '../../src/lib/access.mjs';

export default async (req) => {
  const symbol = new URL(req.url).searchParams.get('symbol') ?? '';
  let status;
  let body;
  let shared = false;
  try {
    const access = await checkAccess(req);
    if (!access.ok) {
      return new Response(JSON.stringify({ error: access.error, message: access.message }), {
        status: access.status,
        headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', 'netlify-cdn-cache-control': 'no-store', 'x-paper-trail': 'api', 'x-content-type-options': 'nosniff' },
      });
    }
    shared = access.mode === 'open';
    const stores = await openStores('netlify');
    ({ status, body } = await getPrice({ symbol, stores, provider: createPriceProvider(process.env, settings), settings }));
  } catch (err) {
    console.error(err);
    status = 500;
    body = { error: 'server_error', message: 'The price lookup failed.' };
  }
  const ok = status === 200;
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      'content-type': 'application/json; charset=utf-8',
      'cache-control': !ok ? 'no-store' : shared ? 'public, max-age=60, must-revalidate' : 'private, max-age=60, must-revalidate',
      'netlify-cdn-cache-control': ok && shared ? 'public, durable, s-maxage=300, stale-while-revalidate=600' : 'no-store',
      'netlify-vary': 'query=symbol',
      'x-paper-trail': 'api',
      'x-content-type-options': 'nosniff',
    },
  });
};

export const config = { path: '/api/price', method: 'GET' };
