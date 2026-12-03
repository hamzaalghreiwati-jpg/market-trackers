// SEC EDGAR client.
//
// EDGAR's fair-access rules (https://www.sec.gov/os/accessing-edgar-data):
//   * declare a User-Agent that names you and gives a contact email;
//   * stay at or below 10 requests per second in total.
// Every SEC request in this project goes through one limiter, set to 5/second
// by default so two jobs that overlap still stay inside the limit.

import { createLimiter, fetchWithTimeout, sleep } from './http.mjs';

export class ConfigError extends Error {
  constructor(message) { super(message); this.name = 'ConfigError'; }
}

export class SecAccessError extends Error {
  constructor(message, status) { super(message); this.name = 'SecAccessError'; this.status = status; }
}

export function validateUserAgent(ua) {
  const v = String(ua ?? '').trim();
  if (!v) throw new ConfigError('SEC_USER_AGENT is not set. Set it to your name or company and a contact email, for example "Jane Doe jane@yourdomain.com".');
  if (!/[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+/.test(v)) throw new ConfigError('SEC_USER_AGENT must include a contact email address (SEC fair-access policy).');
  if (/example\.(com|org)|yourdomain|your-email|you@/i.test(v)) throw new ConfigError('SEC_USER_AGENT still contains a placeholder address. Use a real contact email.');
  return v;
}

export const pad10 = (cik) => String(Number(cik)).padStart(10, '0');
export const accessionNoDashes = (acc) => String(acc).replace(/-/g, '');

export const secUrls = {
  submissions: (cik) => `https://data.sec.gov/submissions/CIK${pad10(cik)}.json`,
  companyConcept: (cik, taxonomy, tag) => `https://data.sec.gov/api/xbrl/companyconcept/CIK${pad10(cik)}/${taxonomy}/${tag}.json`,
  companyTickers: () => 'https://www.sec.gov/files/company_tickers.json',
  filingText: (cik, accession) => `https://www.sec.gov/Archives/edgar/data/${Number(cik)}/${accessionNoDashes(accession)}/${accession}.txt`,
  filingIndex: (cik, accession) => `https://www.sec.gov/Archives/edgar/data/${Number(cik)}/${accessionNoDashes(accession)}/${accession}-index.html`,
  archivePath: (path) => `https://www.sec.gov/Archives/${String(path).replace(/^\/+/, '')}`,
  dailyIndex: (iso, kind = 'master') => {
    const [y, m] = iso.split('-').map(Number);
    return `https://www.sec.gov/Archives/edgar/daily-index/${y}/QTR${Math.ceil(m / 3)}/${kind}.${iso.replace(/-/g, '')}.idx`;
  },
  // Human-facing pages, used for "view on SEC.gov" links only (never fetched).
  browse13F: (cik) => `https://www.sec.gov/cgi-bin/browse-edgar?action=getcompany&CIK=${pad10(cik)}&type=13F&dateb=&owner=include&count=40`,
  browseCompany: (cik) => `https://www.sec.gov/cgi-bin/browse-edgar?action=getcompany&CIK=${pad10(cik)}&owner=include&count=40`,
};

export function createSecClient({
  userAgent,
  perSecond = 5,
  concurrency = 4,
  timeoutMs = 25_000,
  fetchImpl = fetch,
  log = () => {},
} = {}) {
  const ua = validateUserAgent(userAgent);
  const schedule = createLimiter({ perSecond: Math.min(perSecond, 9), concurrency });
  const stats = { requests: 0, notFound: 0, retries: 0, bytes: 0 };

  async function request(url, { retries = 2, timeout = timeoutMs } = {}) {
    for (let attempt = 0; ; attempt += 1) {
      let res;
      try {
        res = await schedule(() => {
          stats.requests += 1;
          return fetchWithTimeout(url, { headers: { 'User-Agent': ua, Accept: '*/*' } }, timeout, fetchImpl);
        });
      } catch (err) {
        if (attempt < retries) { stats.retries += 1; await sleep(800 * (attempt + 1)); continue; }
        throw new Error(`SEC request failed (${url}): ${err.message}`);
      }
      if (res.status === 404) { stats.notFound += 1; await res.arrayBuffer().catch(() => {}); return null; }
      if (res.status === 403) {
        await res.arrayBuffer().catch(() => {});
        // SEC answers 403 when the User-Agent is not declared or the client was
        // rate-limited. Retrying immediately makes a block last longer, so stop.
        throw new SecAccessError('SEC returned 403 (access denied). Check SEC_USER_AGENT, then wait at least 10 minutes before the next run.', 403);
      }
      if (res.status === 429 || res.status >= 500) {
        await res.arrayBuffer().catch(() => {});
        if (attempt < retries) {
          stats.retries += 1;
          const retryAfter = Number(res.headers.get('retry-after'));
          await sleep(Number.isFinite(retryAfter) && retryAfter > 0 ? Math.min(retryAfter, 30) * 1000 : 1500 * (attempt + 1) ** 2);
          continue;
        }
        if (res.status === 429) throw new SecAccessError('SEC returned 429 (too many requests). The run stopped; the next run resumes where this one left off.', 429);
        throw new Error(`SEC returned HTTP ${res.status} for ${url}`);
      }
      if (!res.ok) { await res.arrayBuffer().catch(() => {}); throw new Error(`SEC returned HTTP ${res.status} for ${url}`); }
      return res;
    }
  }

  return {
    stats,
    userAgent: ua,
    /** Resolves to parsed JSON, or null when the resource does not exist (404). */
    async getJson(url, opts) {
      const res = await request(url, opts);
      if (!res) return null;
      const text = await res.text();
      stats.bytes += text.length;
      try { return JSON.parse(text); } catch { throw new Error(`SEC response was not JSON: ${url}`); }
    },
    /** Resolves to text, or null on 404. Pass { timeout, retries } to bound a slow download. */
    async getText(url, opts) {
      const res = await request(url, opts);
      if (!res) return null;
      const text = await res.text();
      stats.bytes += text.length;
      log(`GET ${url} (${text.length} bytes)`);
      return text;
    },
  };
}
