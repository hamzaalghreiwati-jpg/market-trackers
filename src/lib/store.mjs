// Storage. Jobs read and write JSON documents through one small interface so
// the same code runs in three places:
//
//   netlify  inside Netlify Functions (Netlify Blobs, configured automatically)
//   api      from a laptop or GitHub Actions (Netlify Blobs over the API; needs
//            NETLIFY_SITE_ID and NETLIFY_AUTH_TOKEN)
//   local    a folder on disk (.data/), for development and tests
//   memory   in-process, for tests and for building sample data
//
// Two stores are opened: `pub` holds only what the website may read, `internal`
// holds job state, raw parsed filings, caches and locks. The public API function
// reads `pub` exclusively, so internal state can never be served by accident.

import { mkdir, readFile, writeFile, rename, rm, readdir, stat, open } from 'node:fs/promises';
import { dirname, join, resolve, sep } from 'node:path';

export const PUBLIC_STORE = 'paper-trail-public';
export const INTERNAL_STORE = 'paper-trail-internal';

function memoryBackend(seed) {
  const map = seed ?? new Map();
  return {
    kind: 'memory',
    map,
    async getJSON(key) { return map.has(key) ? structuredClone(map.get(key)) : null; },
    async setJSON(key, value) { map.set(key, structuredClone(value)); },
    async delete(key) { map.delete(key); },
    async list(prefix = '') { return [...map.keys()].filter((k) => k.startsWith(prefix)).sort(); },
    async setIfAbsent(key, value) { if (map.has(key)) return false; map.set(key, structuredClone(value)); return true; },
  };
}

function fsBackend(root) {
  const base = resolve(root);
  const pathFor = (key) => {
    const p = resolve(base, key);
    if (p !== base && !p.startsWith(base + sep)) throw new Error(`Refusing to touch a path outside the data folder: ${key}`);
    return p;
  };
  async function walk(dir, out) {
    let entries;
    try { entries = await readdir(dir, { withFileTypes: true }); } catch { return; }
    for (const e of entries) {
      const p = join(dir, e.name);
      if (e.isDirectory()) await walk(p, out);
      else if (!e.name.endsWith('.tmp')) out.push(p.slice(base.length + 1).split(sep).join('/'));
    }
  }
  return {
    kind: 'local',
    root: base,
    async getJSON(key) {
      try { return JSON.parse(await readFile(pathFor(key), 'utf8')); } catch (err) { if (err.code === 'ENOENT') return null; throw err; }
    },
    async setJSON(key, value) {
      const p = pathFor(key);
      await mkdir(dirname(p), { recursive: true });
      const tmp = `${p}.${process.pid}.tmp`;
      await writeFile(tmp, JSON.stringify(value));
      await rename(tmp, p);
    },
    async delete(key) { await rm(pathFor(key), { force: true }); },
    async list(prefix = '') { const out = []; await walk(base, out); return out.filter((k) => k.startsWith(prefix)).sort(); },
    async setIfAbsent(key, value) {
      const p = pathFor(key);
      await mkdir(dirname(p), { recursive: true });
      let fh;
      try { fh = await open(p, 'wx'); } catch (err) { if (err.code === 'EEXIST') return false; throw err; }
      try { await fh.writeFile(JSON.stringify(value)); } finally { await fh.close(); }
      return true;
    },
    async age(key) { try { return Date.now() - (await stat(pathFor(key))).mtimeMs; } catch { return null; } },
  };
}

async function blobsBackend(name, { siteID, token, strong = false } = {}) {
  const { getStore } = await import('@netlify/blobs');
  const options = { name };
  if (siteID && token) { options.siteID = siteID; options.token = token; }
  let store = getStore(strong && !token ? { ...options, consistency: 'strong' } : options);
  let strongRead = strong && !token;

  async function read(key) {
    try {
      return await store.get(key, { type: 'json' });
    } catch (err) {
      // Strong consistency needs platform support that some contexts (for
      // example `netlify dev`) lack. Fall back to the default read path once.
      if (strongRead && /consistency/i.test(`${err?.name} ${err?.message}`)) {
        strongRead = false;
        store = getStore(options);
        return store.get(key, { type: 'json' });
      }
      throw err;
    }
  }

  return {
    kind: token ? 'api' : 'netlify',
    async getJSON(key) { return (await read(key)) ?? null; },
    async setJSON(key, value) { await store.setJSON(key, value); },
    async delete(key) { await store.delete(key); },
    async list(prefix = '') { const { blobs } = await store.list({ prefix }); return blobs.map((b) => b.key).sort(); },
    async setIfAbsent(key, value) {
      const res = await store.setJSON(key, value, { onlyIfNew: true });
      return res?.modified !== false;
    },
  };
}

/**
 * Open the public and internal stores.
 * @param {'netlify'|'api'|'local'|'memory'} target
 */
export async function openStores(target, { dir = '.data', siteID = process.env.NETLIFY_SITE_ID, token = process.env.NETLIFY_AUTH_TOKEN } = {}) {
  if (target === 'memory') return { target, pub: memoryBackend(), internal: memoryBackend() };
  if (target === 'local') return { target, pub: fsBackend(join(dir, 'public')), internal: fsBackend(join(dir, 'internal')) };
  if (target === 'api') {
    if (!siteID || !token) throw new Error('Writing to the live site needs NETLIFY_SITE_ID and NETLIFY_AUTH_TOKEN. Use --local to write to the .data folder instead.');
    return { target, pub: await blobsBackend(PUBLIC_STORE, { siteID, token }), internal: await blobsBackend(INTERNAL_STORE, { siteID, token }) };
  }
  if (target === 'netlify') return { target, pub: await blobsBackend(PUBLIC_STORE), internal: await blobsBackend(INTERNAL_STORE, { strong: true }) };
  throw new Error(`Unknown store target: ${target}`);
}

/**
 * A lease so the Netlify schedule and the GitHub Actions tracker never run the
 * same job at once. Returns a release function, or null when another runner
 * holds a lease that has not expired.
 */
export async function acquireLock(internal, name, { ttlMs, owner }) {
  const key = `locks/${name}.json`;
  const lease = { owner, expiresAt: Date.now() + ttlMs };
  const release = async () => {
    const cur = await internal.getJSON(key).catch(() => null);
    if (cur?.owner === owner) await internal.delete(key).catch(() => {});
  };
  if (await internal.setIfAbsent(key, lease)) return release;
  const current = await internal.getJSON(key);
  if (current && current.expiresAt > Date.now()) return null;
  // Expired lease left behind by a run that was cut off: take it over.
  await internal.delete(key).catch(() => {});
  if (await internal.setIfAbsent(key, lease)) return release;
  return null;
}
