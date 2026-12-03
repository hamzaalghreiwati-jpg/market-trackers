// Private mode.
//
// By default the site's data is open to anyone who can reach the site. When the
// owner connects it to another app of theirs (the "tracker app", which has its
// own logins), live data is served only to people that app lets in, and only
// when the site is opened from inside it.
//
// Switched on with one environment variable on the Netlify project; nothing
// about the tracker app or its people is written in this repository:
//
//   TRACKER_ORIGIN   the address of the tracker app, for example
//                    https://<name>.netlify.app
//
// How it works. The tracker app decides who may see this site: it is the one
// with the logins. For a person it lets in, it makes a short-lived pass (a long
// random string that means nothing by itself) and hands it to this site's page,
// which sends it with every request. This server then asks the tracker app
// whether the pass is real:
//
//   POST <TRACKER_ORIGIN>/api/stock-pass      { "pass": "<the pass>" }
//   -> 200 { "ok": true, "exp": <when it ends, in milliseconds> }   a pass it made that is still valid
//   -> anything else                                                not a valid pass
//
// The person's sign-in to the tracker app never comes here: a pass opens this
// site and nothing else. This server learns nothing about who the person is,
// writes nothing, and asks the tracker app nothing else.

import { createHash } from 'node:crypto';

export const CHECK_PATH = '/api/stock-pass';
const WAIT_MS = 5000;
const OK_TTL_MS = 5 * 60_000; // a confirmed pass is trusted for five minutes, never past its own end
const NO_TTL_MS = 30_000;
const PASS = /^[A-Za-z0-9_-]{32,256}$/;
const cache = new Map(); // pass fingerprint -> { until, result }

/** -> { mode: 'open' } | { mode: 'tracker', origin } | { mode: 'closed', reason } */
export function accessConfig(env = process.env) {
  const origin = String(env.TRACKER_ORIGIN ?? '').trim().replace(/\/+$/, '');
  if (!origin) return { mode: 'open' };
  // A setting that is there but malformed fails closed: better no data than data for everyone.
  // http is accepted for localhost only, so the pairing can be tried on one machine.
  if (!/^(https:\/\/[a-z0-9.-]+|http:\/\/(localhost|127\.0\.0\.1)(:\d+)?)$/.test(origin)) return { mode: 'closed', reason: 'TRACKER_ORIGIN is not a plain https address such as https://example.netlify.app.' };
  return { mode: 'tracker', origin };
}

/** The tracker app itself, or one of its Netlify deploy previews (deploy-preview-12--<site>.netlify.app). */
export function parentAllowed(origin, trackerOrigin) {
  if (!origin || !trackerOrigin) return false;
  if (origin === trackerOrigin) return true;
  const host = trackerOrigin.replace(/^https:\/\//, '');
  if (!host.endsWith('.netlify.app')) return false;
  const escaped = host.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return new RegExp(`^https://deploy-preview-\\d+--${escaped}$`).test(origin);
}

/**
 * What a visitor's page is told before it asks for data: open or private, and (in private mode, for a page shown
 * in a frame) whether the address framing it is the tracker app. The tracker app's address itself is never given out.
 */
export function accessAnswer(from, env = process.env) {
  const cfg = accessConfig(env);
  if (cfg.mode === 'open') return { mode: 'open' };
  if (cfg.mode === 'closed') return { mode: 'private', framed: false, problem: 'Private mode is not set up correctly.' };
  return { mode: 'private', framed: typeof from === 'string' && from.length <= 200 && parentAllowed(from, cfg.origin) };
}

/** The pass a request carries, or '' when there is none or it is not shaped like one. */
export function passOf(req) {
  const h = req.headers.get('authorization') ?? '';
  const value = /^Bearer\s+\S/i.test(h) ? h.replace(/^Bearer\s+/i, '').trim() : '';
  return PASS.test(value) ? value : '';
}

const refuse = (status, error, message) => ({ ok: false, status, error, message });
const unavailable = () => refuse(503, 'unavailable', 'The tracker app could not be asked about this visit just now. Try again in a moment.');

/**
 * May this request read live data?
 * -> { ok: true, mode } | { ok: false, status, error, message }
 */
export async function checkAccess(req, { env = process.env, fetchImpl = fetch, now = Date.now() } = {}) {
  const cfg = accessConfig(env);
  if (cfg.mode === 'open') return { ok: true, mode: 'open' };
  if (cfg.mode === 'closed') return refuse(503, 'misconfigured', 'Private mode is not set up correctly, so no data is served.');

  const pass = passOf(req);
  if (!pass) return refuse(401, 'signed_out', 'This site is private. Open it from the tracker app, signed in.');

  const key = createHash('sha256').update(pass).digest('base64url');
  const hit = cache.get(key);
  if (hit && now < hit.until) return hit.result;

  let res;
  try {
    res = await fetchImpl(`${cfg.origin}${CHECK_PATH}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', accept: 'application/json' },
      body: JSON.stringify({ pass }),
      redirect: 'error', // the answer must come from the tracker app itself
      signal: AbortSignal.timeout(WAIT_MS),
    });
  } catch {
    return unavailable();
  }
  // Busy, broken, or not offering the check at all (404, 405): that is not a "no", and it is never a "yes".
  if (res.status >= 500 || res.status === 429 || res.status === 404 || res.status === 405) return unavailable();

  const answer = res.ok ? await res.json().catch(() => null) : null;
  const good = !!answer && answer.ok === true && Number.isFinite(answer.exp) && answer.exp > now;
  const result = good
    ? { ok: true, mode: 'tracker' }
    : refuse(401, 'signed_out', 'That visit has ended. Open the section again from the tracker app.');
  if (cache.size > 500) cache.clear();
  cache.set(key, { until: good ? Math.min(answer.exp, now + OK_TTL_MS) : now + NO_TTL_MS, result });
  return result;
}

/** For tests. */
export function clearAccessCache() {
  cache.clear();
}
