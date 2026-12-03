// Loads the JSON documents the pages are built from.
//
// On Netlify the documents come from /api/data/* (a function that reads
// Netlify Blobs, cached by the CDN). The browser never calls SEC or a data
// provider directly. Where that API is missing, or no refresh has run yet, the
// bundled sample files are used instead and the whole site is marked as sample.

import { embed, connectParent, framingOrigin, requestToken } from './embed.js';

const API = '/api/data/';
const SAMPLE = 'sample-data/';
const JOBS = ['13f', 'form4', 'congress', 'prices', 'enrich'];

// How long each job may go without a complete run before the site says so.
const MAX_AGE_HOURS = { '13f': 9 * 24, form4: 4 * 24, congress: 2 * 24, prices: 4 * 24, enrich: 4 * 24 };

export const site = {
  mode: 'sample', // 'live' | 'sample' | 'locked'
  reason: 'static', // why sample data is shown: 'static' | 'empty' | 'forced'
  statuses: {},
  sampleAt: null,
  access: 'open', // 'open' | 'private'
  locked: null, // when mode is 'locked': { error, message }
};

export class LoadError extends Error {
  constructor(key) {
    super(`Could not load ${key}`);
    this.name = 'LoadError';
    this.key = key;
  }
}

const cache = new Map();
let ready = null;

async function fetchJson(url, { timeoutMs = 15_000, api = false, retried = false } = {}) {
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), timeoutMs);
  try {
    const headers = { accept: 'application/json' };
    // In private mode the pass handed over by the tracker app goes with every API request.
    if (api && embed.token) headers.authorization = `Bearer ${embed.token}`;
    const res = await fetch(url, { signal: ctl.signal, headers });
    const alive = res.headers.get('x-paper-trail') === 'api';
    if (api && alive && res.status === 401 && embed.parent && !retried) {
      // A pass lasts a few minutes: ask for a fresh one and try once more.
      clearTimeout(timer);
      if (await requestToken({ again: true })) return fetchJson(url, { timeoutMs, api, retried: true });
    }
    // A static host answers /api/... with its own 404 page (or the app shell): not our API.
    if (api && !alive) return { alive: false, status: res.status, data: null };
    const data = await res.json().catch(() => null);
    return { alive, status: res.status, data };
  } catch {
    return { alive: false, failed: true, status: 0, data: null };
  } finally {
    clearTimeout(timer);
  }
}

/** Decide once per visit whether live data is available. */
export function init() {
  ready ??= (async () => {
    const forced = new URLSearchParams(location.search).get('sample') === '1';
    // A static copy with no API behind it can say so up front and skip the probe:
    // <meta name="pt-data" content="sample">
    const staticCopy = document.querySelector('meta[name="pt-data"]')?.content === 'sample';
    if (forced) {
      site.reason = 'forced';
    } else if (staticCopy) {
      site.reason = 'static';
    } else {
      // Is there an API at all, and is the site open or private?
      // A page shown in a frame says which address is framing it; the server answers whether that is the tracker app.
      const from = embed.framed ? framingOrigin() : '';
      const access = await fetchJson(`/api/access${from ? `?from=${encodeURIComponent(from)}` : ''}`, { api: true, timeoutMs: 6000 });
      if (access.alive && access.data?.mode === 'private') {
        site.access = 'private';
        if (access.data.framed === true && connectParent(from)) await requestToken();
        if (!embed.token) {
          site.mode = 'locked';
          site.locked = { error: access.data.problem ? 'misconfigured' : 'signed_out', message: access.data.problem ?? null };
          return site;
        }
      }
      const first = access.alive ? await fetchJson(`${API}status/13f.json`, { api: true, timeoutMs: 6000 }) : { alive: false };
      if (first.alive && (first.status === 401 || first.status === 403 || first.status === 503) && site.access === 'private') {
        site.mode = 'locked';
        site.locked = { error: first.data?.error ?? 'signed_out', message: first.data?.message ?? null };
        return site;
      }
      if (first.alive) {
        const rest = await Promise.all(JOBS.slice(1).map((j) => fetchJson(`${API}status/${j}.json`, { api: true, timeoutMs: 6000 })));
        [first, ...rest].forEach((r, i) => { if (r.status === 200 && r.data) site.statuses[JOBS[i]] = r.data; });
        if (Object.keys(site.statuses).length) {
          site.mode = 'live';
          site.reason = null;
          return site;
        }
        site.reason = 'empty'; // the API is there but no refresh job has run yet
      }
    }
    const [manifest, ...statuses] = await Promise.all([
      fetchJson(`${SAMPLE}manifest.json`),
      ...JOBS.map((j) => fetchJson(`${SAMPLE}status/${j}.json`)),
    ]);
    site.sampleAt = manifest.data?.generatedAt ?? null;
    statuses.forEach((r, i) => { if (r.status === 200 && r.data) site.statuses[JOBS[i]] = r.data; });
    return site;
  })();
  return ready;
}

/**
 * One document, e.g. load('13f/dashboard.json').
 * Returns null when the document does not exist yet; throws LoadError when the request itself failed.
 */
export async function load(key) {
  await init();
  if (site.mode === 'locked') return null;
  if (!cache.has(key)) {
    cache.set(key, (async () => {
      const live = site.mode === 'live';
      const r = await fetchJson((live ? API : SAMPLE) + key, { api: live });
      if (r.status === 200 && r.data && typeof r.data === 'object') return r.data;
      if (r.status === 404 && (!live || r.alive)) return null;
      cache.delete(key);
      throw new LoadError(key);
    })());
  }
  return cache.get(key);
}

/** Several documents at once; each entry is the document or null. */
export function loadAll(keys) {
  return Promise.all(keys.map((k) => load(k)));
}

/**
 * Quote and one year of daily closes for a ticker.
 * -> { ok: true, data } or { ok: false, reason: 'not_configured' | 'unknown' | 'unavailable' | 'error', message }
 */
export async function loadPrice(ticker) {
  await init();
  if (site.mode === 'locked') return { ok: false, reason: 'error', message: null };
  const t = String(ticker).toUpperCase();
  const key = `price:${t}`;
  if (!cache.has(key)) {
    cache.set(key, (async () => {
      if (site.mode === 'sample') {
        const r = await fetchJson(`${SAMPLE}prices/${encodeURIComponent(t)}.json`);
        return r.status === 200 && r.data ? { ok: true, data: r.data } : { ok: false, reason: 'unknown', message: null };
      }
      const r = await fetchJson(`/api/price?symbol=${encodeURIComponent(t)}`, { api: true, timeoutMs: 25_000 });
      if (r.status === 200 && r.data) return { ok: true, data: r.data };
      const reason = { 501: 'not_configured', 404: 'unknown', 400: 'unknown', 503: 'unavailable' }[r.status] ?? 'error';
      if (reason === 'unavailable' || reason === 'error') cache.delete(key);
      return { ok: false, reason, message: r.data?.message ?? null };
    })());
  }
  return cache.get(key);
}

/**
 * "Now" for age calculations. Sample data is frozen at the moment it was
 * generated, so ages on the sample site are measured from that moment.
 */
export function now() {
  return site.mode === 'sample' && site.sampleAt ? new Date(site.sampleAt) : new Date();
}

export function status(job) {
  return site.statuses[job] ?? null;
}

/** When a section was last brought up to date: the job's last complete run, or the document's own timestamp. */
export function updatedAt(job, doc) {
  const s = site.statuses[job];
  const a = s?.lastCompleteAt ?? null;
  const b = doc?.generatedAt ?? null;
  if (a && b) return a > b ? a : b;
  return a ?? b;
}

/** -> { state: 'ok' | 'late' | 'failing' | 'starting' | 'never', at, error } */
export function health(job) {
  const s = site.statuses[job];
  if (!s) return { state: 'never', at: null };
  const at = s.lastCompleteAt ?? null;
  if (s.sample) return { state: 'ok', at };
  if (!s.ok && (s.consecutiveFailures ?? 0) >= 2) return { state: 'failing', at, error: s.error ?? null };
  if (!at) return { state: 'starting', at: null };
  const ageHours = (Date.now() - new Date(at).getTime()) / 3_600_000;
  return { state: ageHours > (MAX_AGE_HOURS[job] ?? 96) ? 'late' : 'ok', at };
}
