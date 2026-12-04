// A polite HTTP client for the public websites this project reads.
//
// What every source gets from it:
//   * an honest User-Agent that names the project and nothing about its owner;
//   * request starts spaced out (a few a second at most) and a small concurrency cap;
//   * a hard stop on 403, 429 and "checking your browser" pages. A refusal means
//     the site does not want this traffic, so the job stops and the next scheduled
//     run tries again later. It never retries harder and never tries to get around it.

import { createLimiter, fetchWithTimeout, sleep } from './http.mjs';

export const DEFAULT_USER_AGENT = 'PaperTrail/1.0 (private personal dashboard; low volume)';

export class SourceAccessError extends Error {
  constructor(message, { status = null, source = null } = {}) {
    super(message);
    this.name = 'SourceAccessError';
    this.status = status;
    this.source = source;
  }
}

const CHALLENGE = /just a moment|checking your browser|attention required|verify you are (?:a )?human|vercel security checkpoint|captcha/i;

/** True when a response body is a bot-check page rather than the content that was asked for. */
export function looksLikeChallenge(text) {
  const head = String(text ?? '').slice(0, 4000);
  return head.length < 4000 && CHALLENGE.test(head);
}

export function createSourceClient({
  name,
  userAgent = DEFAULT_USER_AGENT,
  perSecond = 1,
  concurrency = 1,
  timeoutMs = 25_000,
  fetchImpl = fetch,
  log = () => {},
} = {}) {
  if (!name) throw new Error('createSourceClient needs the name of the source (it appears in error messages).');
  const schedule = createLimiter({ perSecond, concurrency });
  const stats = { requests: 0, notFound: 0, retries: 0, bytes: 0 };

  async function request(url, { retries = 2, timeout = timeoutMs, accept = '*/*' } = {}) {
    for (let attempt = 0; ; attempt += 1) {
      let res;
      try {
        res = await schedule(() => {
          stats.requests += 1;
          return fetchWithTimeout(url, { headers: { 'User-Agent': userAgent, Accept: accept }, redirect: 'follow' }, timeout, fetchImpl);
        });
      } catch (err) {
        if (attempt < retries) { stats.retries += 1; await sleep(800 * (attempt + 1)); continue; }
        throw new Error(`${name} request failed (${url}): ${err.message}`);
      }
      if (res.status === 404 || res.status === 410) { stats.notFound += 1; await res.arrayBuffer().catch(() => {}); return null; }
      if (res.status === 401 || res.status === 403) {
        await res.arrayBuffer().catch(() => {});
        throw new SourceAccessError(`${name} refused the request (HTTP ${res.status}). The run stopped; the next scheduled run tries again.`, { status: res.status, source: name });
      }
      if (res.status === 429 || res.status === 503 || res.status >= 500) {
        await res.arrayBuffer().catch(() => {});
        if (attempt < retries && res.status !== 429) {
          stats.retries += 1;
          await sleep(1500 * (attempt + 1) ** 2);
          continue;
        }
        if (res.status === 429 || res.status === 503) throw new SourceAccessError(`${name} asked this client to slow down (HTTP ${res.status}). The run stopped; the next scheduled run resumes where this one left off.`, { status: res.status, source: name });
        throw new Error(`${name} returned HTTP ${res.status} for ${url}`);
      }
      if (!res.ok) { await res.arrayBuffer().catch(() => {}); throw new Error(`${name} returned HTTP ${res.status} for ${url}`); }
      return res;
    }
  }

  function guard(text, url) {
    if (looksLikeChallenge(text)) throw new SourceAccessError(`${name} answered with a bot-check page instead of data (${url}). The run stopped; nothing was bypassed.`, { source: name });
    return text;
  }

  return {
    name,
    stats,
    userAgent,
    /** Resolves to text, or null when the page does not exist (404). */
    async getText(url, opts) {
      const res = await request(url, opts);
      if (!res) return null;
      const text = await res.text();
      stats.bytes += text.length;
      log(`GET ${url} (${text.length} bytes)`);
      return guard(text, url);
    },
    /** Resolves to parsed JSON, or null on 404. */
    async getJson(url, opts) {
      const res = await request(url, { accept: 'application/json, text/plain, */*', ...opts });
      if (!res) return null;
      const text = await res.text();
      stats.bytes += text.length;
      guard(text, url);
      try { return JSON.parse(text); } catch { throw new Error(`${name} response was not JSON: ${url}`); }
    },
    /** Resolves to a Uint8Array, or null on 404. */
    async getBytes(url, opts) {
      const res = await request(url, opts);
      if (!res) return null;
      const buf = new Uint8Array(await res.arrayBuffer());
      stats.bytes += buf.length;
      log(`GET ${url} (${buf.length} bytes)`);
      return buf;
    },
  };
}
