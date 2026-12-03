// Private mode.
//
// By default the site's data is open to anyone who can reach the site. When the
// owner connects it to another app of theirs (the "tracker app": a Firebase
// project with one access record per person), live data is served only to
// people signed in to that app whose access record allows it.
//
// Switched on with two environment variables on the Netlify project; nothing
// about the tracker app is written in this repository:
//
//   TRACKER_ROLES_URL  where a person's access record is read, for example
//                      https://<database>.firebasedatabase.app/roles
//   TRACKER_ORIGIN     the address of the tracker app, which shows this site
//                      in a frame and hands over the visitor's sign-in
//
// How a sign-in is checked: the visitor's Firebase ID token arrives in the
// Authorization header. The person's own access record is then read from the
// tracker's database *as that person*, with the token. Google's database
// refuses a token that is forged, expired or issued for another project, so a
// record that comes back proves who is asking, and the record itself says
// whether they may see this section. Nothing is ever written, and nothing else
// is read.

import { createHash } from 'node:crypto';

const WAIT_MS = 4000;
const OK_TTL_MS = 5 * 60_000; // a confirmed sign-in is trusted for five minutes
const NO_TTL_MS = 30_000;
const cache = new Map(); // token fingerprint -> { at, result }

/** -> { mode: 'open' } | { mode: 'tracker', rolesUrl, origin } | { mode: 'closed', reason } */
export function accessConfig(env = process.env) {
  const rolesUrl = String(env.TRACKER_ROLES_URL ?? '').trim().replace(/\/+$/, '');
  const origin = String(env.TRACKER_ORIGIN ?? '').trim().replace(/\/+$/, '');
  if (!rolesUrl && !origin) return { mode: 'open' };
  // Half-configured or malformed settings fail closed: better no data than data for everyone.
  if (!/^https:\/\/[a-z0-9.-]+(\/[A-Za-z0-9_-]+)+$/.test(rolesUrl)) return { mode: 'closed', reason: 'TRACKER_ROLES_URL is missing or is not an https address ending in the path of the access records.' };
  // http is accepted for localhost only, so the pairing can be tried on one machine.
  if (!/^(https:\/\/[a-z0-9.-]+|http:\/\/(localhost|127\.0\.0\.1)(:\d+)?)$/.test(origin)) return { mode: 'closed', reason: 'TRACKER_ORIGIN is missing or is not a plain https address such as https://example.netlify.app.' };
  return { mode: 'tracker', rolesUrl, origin };
}

/**
 * Who may open this section, from a person's access record in the tracker app.
 * The owner always; anyone it was switched on for; an admin unless it was
 * switched off for them. The tracker app applies the same rule before it shows
 * the section: keep the two alike.
 */
export function mayOpenStockMarket(role) {
  if (!role || typeof role !== 'object') return false;
  if (role.role === 'owner') return true;
  if (role.stockMarket === true) return true;
  if (role.stockMarket === false) return false;
  return role.role === 'admin';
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

const bearer = (req) => {
  const h = req.headers.get('authorization') ?? '';
  return /^Bearer\s+\S/i.test(h) ? h.replace(/^Bearer\s+/i, '').trim() : '';
};

/** The user id inside a Firebase ID token, without trusting it yet. null when it is not such a token or has expired. */
export function tokenSubject(token, now = Date.now()) {
  if (typeof token !== 'string' || token.length < 100 || token.length > 8192) return null;
  if (!/^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/.test(token)) return null;
  try {
    const payload = JSON.parse(Buffer.from(token.split('.')[1], 'base64url').toString('utf8'));
    const uid = payload.user_id ?? payload.sub;
    if (typeof uid !== 'string' || !/^[A-Za-z0-9_-]{1,128}$/.test(uid)) return null;
    if (Number.isFinite(payload.exp) && payload.exp * 1000 < now - 60_000) return null;
    return uid;
  } catch {
    return null;
  }
}

const refuse = (status, error, message) => ({ ok: false, status, error, message });

/**
 * May this request read live data?
 * -> { ok: true, mode, uid? } | { ok: false, status, error, message }
 */
export async function checkAccess(req, { env = process.env, fetchImpl = fetch, now = Date.now() } = {}) {
  const cfg = accessConfig(env);
  if (cfg.mode === 'open') return { ok: true, mode: 'open' };
  if (cfg.mode === 'closed') return refuse(503, 'misconfigured', 'Private mode is not set up correctly, so no data is served.');

  const token = bearer(req);
  const uid = tokenSubject(token, now);
  if (!uid) return refuse(401, 'signed_out', 'This site is private. Open it from the tracker app, signed in.');

  const key = createHash('sha256').update(token).digest('base64url');
  const hit = cache.get(key);
  if (hit && now - hit.at < (hit.result.ok ? OK_TTL_MS : NO_TTL_MS)) return hit.result;

  let res;
  try {
    res = await fetchImpl(`${cfg.rolesUrl}/${uid}.json?auth=${encodeURIComponent(token)}`, { signal: AbortSignal.timeout(WAIT_MS) });
  } catch {
    return refuse(503, 'unavailable', 'The sign-in could not be checked just now. Try again in a moment.');
  }
  if (res.status >= 500 || res.status === 429) return refuse(503, 'unavailable', 'The sign-in could not be checked just now. Try again in a moment.');

  let result;
  if (!res.ok) {
    result = refuse(401, 'signed_out', 'That sign-in has ended. Sign in to the tracker app again.');
  } else {
    const role = await res.json().catch(() => null);
    result = mayOpenStockMarket(role)
      ? { ok: true, mode: 'tracker', uid }
      : refuse(403, 'forbidden', 'Your login does not include the Stock market section. An admin can switch it on under Team.');
  }
  if (cache.size > 500) cache.clear();
  cache.set(key, { at: now, result });
  return result;
}

/** For tests. */
export function clearAccessCache() {
  cache.clear();
}
