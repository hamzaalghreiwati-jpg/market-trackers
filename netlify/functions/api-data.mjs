// GET /api/data/<key>.json
//
// Serves documents from the public Netlify Blobs store. The website never
// calls SEC or any other source directly: scheduled jobs write the documents,
// this function hands them out, and Netlify's CDN caches the responses.

import { getStore } from '@netlify/blobs';
import { PUBLIC_STORE } from '../../src/lib/store.mjs';

const KEY_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]*(?:\/[A-Za-z0-9][A-Za-z0-9._-]*)*\.json$/;

function reply(body, status, cache) {
  return new Response(body, {
    status,
    headers: {
      'content-type': 'application/json; charset=utf-8',
      'cache-control': cache.browser,
      'netlify-cdn-cache-control': cache.cdn,
      'x-paper-trail': 'api',
      'x-content-type-options': 'nosniff',
    },
  });
}

export default async (req) => {
  const key = decodeURIComponent(new URL(req.url).pathname.replace(/^\/api\/data\//, ''));
  if (!KEY_PATTERN.test(key) || key.length > 200) {
    return reply(JSON.stringify({ error: 'bad_request' }), 400, { browser: 'no-store', cdn: 'no-store' });
  }
  const text = await getStore(PUBLIC_STORE).get(key, { type: 'text' });
  if (text == null) {
    // Not refreshed yet: the page falls back to the bundled sample file for this document.
    return reply(JSON.stringify({ error: 'not_found', key }), 404, { browser: 'public, max-age=30', cdn: 'public, s-maxage=30' });
  }
  return reply(text, 200, {
    browser: 'public, max-age=60, must-revalidate',
    cdn: 'public, durable, s-maxage=120, stale-while-revalidate=600',
  });
};

export const config = { path: '/api/data/*', method: 'GET' };
