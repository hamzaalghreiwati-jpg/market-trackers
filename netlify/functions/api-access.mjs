// GET /api/access[?from=<origin>]
//
// Tells the page, before it asks for any data, whether the site is open or
// private. In private mode a page shown in a frame also sends the address of
// whatever is framing it (`from`), and is told whether that is the tracker
// app. The tracker app's own address is never sent out: a visitor learns only
// that the site is private. It never returns data and needs no pass itself.

import { accessAnswer } from '../../src/lib/access.mjs';

export default async (req) => new Response(JSON.stringify(accessAnswer(new URL(req.url).searchParams.get('from'))), {
  status: 200,
  headers: {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
    'netlify-cdn-cache-control': 'no-store',
    'x-paper-trail': 'api',
    'x-content-type-options': 'nosniff',
  },
});

export const config = { path: '/api/access', method: 'GET' };
