// GET /api/access
//
// Tells the page, before it asks for any data, whether the site is open or
// private, and (when private) which app is allowed to show it in a frame and
// hand over a sign-in. It never returns data and needs no sign-in itself.

import { accessConfig } from '../../src/lib/access.mjs';

export default async () => {
  const cfg = accessConfig();
  const body = cfg.mode === 'tracker'
    ? { mode: 'private', parent: cfg.origin }
    : cfg.mode === 'closed'
      ? { mode: 'private', parent: null, problem: 'Private mode is not set up correctly.' }
      : { mode: 'open', parent: null };
  return new Response(JSON.stringify(body), {
    status: 200,
    headers: {
      'content-type': 'application/json; charset=utf-8',
      'cache-control': 'no-store',
      'netlify-cdn-cache-control': 'no-store',
      'x-paper-trail': 'api',
      'x-content-type-options': 'nosniff',
    },
  });
};

export const config = { path: '/api/access', method: 'GET' };
