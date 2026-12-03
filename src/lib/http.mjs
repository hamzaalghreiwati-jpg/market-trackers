// Small HTTP helpers shared by every data source: a rate limiter that spaces
// out request starts and caps concurrency, and fetch with a timeout.

export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/**
 * Returns schedule(fn): runs fn no more often than `perSecond` starts per second
 * and with at most `concurrency` in flight. Request starts are spaced evenly
 * rather than bursting, which is what rate-limited hosts expect.
 */
export function createLimiter({ perSecond = 5, concurrency = 4 } = {}) {
  const interval = 1000 / perSecond;
  let nextStart = 0;
  let active = 0;
  const waiting = [];

  const release = () => {
    active -= 1;
    const next = waiting.shift();
    if (next) next();
  };

  return async function schedule(fn) {
    if (active >= concurrency) await new Promise((r) => waiting.push(r));
    active += 1;
    try {
      const now = Date.now();
      const startAt = Math.max(now, nextStart);
      nextStart = startAt + interval;
      if (startAt > now) await sleep(startAt - now);
      return await fn();
    } finally {
      release();
    }
  };
}

export class HttpError extends Error {
  constructor(message, { status, url, body } = {}) {
    super(message);
    this.name = 'HttpError';
    this.status = status;
    this.url = url;
    this.body = body;
  }
}

export async function fetchWithTimeout(url, options = {}, timeoutMs = 20_000, fetchImpl = fetch) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(new Error(`Timed out after ${timeoutMs} ms`)), timeoutMs);
  try {
    return await fetchImpl(url, { ...options, signal: ctrl.signal });
  } finally {
    clearTimeout(timer);
  }
}

/** GET JSON from a third-party API. Throws HttpError on non-2xx. */
export async function getJson(url, { headers = {}, timeoutMs = 15_000, fetchImpl = fetch, method = 'GET', body } = {}) {
  const res = await fetchWithTimeout(url, { method, headers: { accept: 'application/json', ...headers }, body }, timeoutMs, fetchImpl);
  const text = await res.text();
  if (!res.ok) throw new HttpError(`HTTP ${res.status} from ${redact(url)}`, { status: res.status, url: redact(url), body: text.slice(0, 300) });
  try {
    return { data: JSON.parse(text), headers: res.headers, status: res.status };
  } catch {
    throw new HttpError(`Response from ${redact(url)} was not JSON`, { status: res.status, url: redact(url), body: text.slice(0, 300) });
  }
}

/** Never let an API key reach a log line or a status file. */
export function redact(url) {
  return String(url).replace(/([?&](?:apikey|api_key|token|key)=)[^&]+/gi, '$1***');
}
