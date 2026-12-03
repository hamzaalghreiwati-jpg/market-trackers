#!/usr/bin/env node
// Local preview of the site, without the Netlify CLI.
//
//   npm run dev                  http://localhost:8888, sample data until ./.data has real data
//   npm run dev -- --no-api      behave like a plain static host (sample data only)
//   npm run dev -- --port=3000
//
// /api/data/* is answered from ./.data/public, the folder that
// `npm run refresh -- <job> --local` writes to, and /api/price uses the same
// code as the Netlify function. Response headers mirror netlify.toml.

import { createServer } from 'node:http';
import { readFile, stat } from 'node:fs/promises';
import { extname, join, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { openStores } from '../src/lib/store.mjs';
import { settings } from '../src/lib/config.mjs';
import { createPriceProvider, getPrice } from '../src/prices/service.mjs';
import { accessConfig, checkAccess } from '../src/lib/access.mjs';
import { loadDotEnv } from './env.mjs';

loadDotEnv();

const flags = Object.fromEntries(process.argv.slice(2).filter((a) => a.startsWith('--')).map((a) => { const [k, v] = a.slice(2).split('='); return [k, v ?? true]; }));
const port = Number(flags.port) || Number(process.env.PORT) || 8888;
const apiOn = !flags['no-api'];
const root = resolve(fileURLToPath(new URL('../public', import.meta.url)));
const dataDir = resolve(flags.dir ?? '.data');

const TYPES = {
  '.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8', '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8', '.json': 'application/json; charset=utf-8', '.svg': 'image/svg+xml',
  '.woff2': 'font/woff2', '.txt': 'text/plain; charset=utf-8', '.ico': 'image/x-icon', '.png': 'image/png',
};
// Private mode can be tried locally: set TRACKER_ROLES_URL and TRACKER_ORIGIN, and pass
// --tracker-stub=<file.json> ({ "<user id>": { "role": "owner" } }) to stand in for the tracker's access records.
const accessOptions = flags['tracker-stub'] ? {
  fetchImpl: async (url) => {
    const uid = decodeURIComponent(new URL(url).pathname.split('/').pop().replace(/\.json$/, ''));
    const roles = JSON.parse(await readFile(flags['tracker-stub'], 'utf8'));
    return new Response(JSON.stringify(roles[uid] ?? null), { status: 200, headers: { 'content-type': 'application/json' } });
  },
} : {};

const KEY_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]*(?:\/[A-Za-z0-9][A-Za-z0-9._-]*)*\.json$/;
const SECURITY = {
  'content-security-policy': "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data:; font-src 'self'; connect-src 'self'; base-uri 'self'; form-action 'none'; frame-ancestors 'self' https://*.netlify.app http://localhost:* http://127.0.0.1:*",
  'x-content-type-options': 'nosniff',
  'referrer-policy': 'no-referrer',
};

function send(res, status, body, headers = {}) {
  res.writeHead(status, { 'cache-control': 'no-store', ...SECURITY, ...headers });
  res.end(body);
}
const sendJson = (res, status, obj) => send(res, status, JSON.stringify(obj), { 'content-type': TYPES['.json'], 'x-paper-trail': 'api' });

async function serveStatic(res, pathname) {
  let rel;
  try { rel = decodeURIComponent(pathname); } catch { return send(res, 400, 'Bad request'); }
  let file = resolve(join(root, rel));
  if (file !== root && !file.startsWith(root + sep)) return send(res, 403, 'Forbidden');
  try {
    if ((await stat(file)).isDirectory()) file = join(file, 'index.html');
    const body = await readFile(file);
    return send(res, 200, body, { 'content-type': TYPES[extname(file)] ?? 'application/octet-stream' });
  } catch {
    // Netlify serves 404.html for unknown paths; do the same here.
    const page = await readFile(join(root, '404.html')).catch(() => null);
    return page ? send(res, 404, page, { 'content-type': TYPES['.html'] }) : send(res, 404, 'Not found', { 'content-type': TYPES['.txt'] });
  }
}

const server = createServer(async (req, res) => {
  const url = new URL(req.url, `http://${req.headers.host ?? 'localhost'}`);
  try {
    if (req.method !== 'GET' && req.method !== 'HEAD') return send(res, 405, 'Method not allowed');

    if (url.pathname.startsWith('/api/')) {
      if (!apiOn) return send(res, 404, 'Not found', { 'content-type': TYPES['.txt'] });

      if (url.pathname === '/api/access') {
        const cfg = accessConfig();
        return sendJson(res, 200, cfg.mode === 'tracker' ? { mode: 'private', parent: cfg.origin } : cfg.mode === 'closed' ? { mode: 'private', parent: null, problem: 'Private mode is not set up correctly.' } : { mode: 'open', parent: null });
      }
      const access = await checkAccess(new Request(url, { headers: { authorization: req.headers.authorization ?? '' } }), accessOptions);
      if (!access.ok) return sendJson(res, access.status, { error: access.error, message: access.message });

      if (url.pathname.startsWith('/api/data/')) {
        const key = decodeURIComponent(url.pathname.slice('/api/data/'.length));
        if (!KEY_PATTERN.test(key) || key.length > 200) return sendJson(res, 400, { error: 'bad_request' });
        try {
          return send(res, 200, await readFile(join(dataDir, 'public', key)), { 'content-type': TYPES['.json'], 'x-paper-trail': 'api' });
        } catch {
          return sendJson(res, 404, { error: 'not_found', key });
        }
      }

      if (url.pathname === '/api/price') {
        const stores = await openStores('local', { dir: dataDir });
        const { status, body } = await getPrice({ symbol: url.searchParams.get('symbol') ?? '', stores, provider: createPriceProvider(process.env, settings), settings });
        return sendJson(res, status, body);
      }
      return sendJson(res, 404, { error: 'not_found' });
    }

    return await serveStatic(res, url.pathname);
  } catch (err) {
    console.error(err);
    return send(res, 500, 'Server error');
  }
});

server.listen(port, () => {
  console.log(`Paper Trail preview: http://localhost:${port}`);
  console.log(apiOn
    ? `  /api/data reads ${join(dataDir, 'public')} (the site shows sample data until a refresh has written there)`
    : '  API switched off: the site shows the bundled sample data');
});
