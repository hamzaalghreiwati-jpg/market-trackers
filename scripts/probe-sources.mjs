// Temporary probe, round 3, not part of the product. Reads the data feed behind 13f.info's filing
// pages, a few more manager pages and Dataroma's insider pagination, so the parsers are written
// against real responses. Honest User-Agent, no contact details, about one request a second.
import { mkdirSync, writeFileSync } from 'node:fs';

const UA = 'PaperTrail/1.0 (private personal dashboard; low volume)';
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const KEEP = ['server', 'content-type', 'content-length', 'cf-ray', 'retry-after', 'cache-control', 'last-modified', 'date', 'location', 'etag'];

const textOf = (html) => html
  .replace(/<script[\s\S]*?<\/script>/gi, ' ')
  .replace(/<style[\s\S]*?<\/style>/gi, ' ')
  .replace(/<[^>]+>/g, ' ')
  .replace(/&nbsp;/g, ' ')
  .replace(/\s+/g, ' ')
  .trim();

async function fetchOne(url, accept = '*/*') {
  const res = await fetch(url, {
    headers: { 'User-Agent': UA, Accept: accept },
    redirect: 'follow',
    signal: AbortSignal.timeout(30_000),
  });
  const buf = Buffer.from(await res.arrayBuffer());
  return { res, buf };
}

const results = [];
mkdirSync('probe-out/json', { recursive: true });

async function probe(id, url, { kind = 'html', save } = {}) {
  const rec = { id, url };
  const t0 = Date.now();
  try {
    const { res, buf } = await fetchOne(url, kind === 'json' ? 'application/json, text/plain, */*' : '*/*');
    rec.status = res.status;
    if (res.url && res.url !== url) rec.finalUrl = res.url;
    rec.headers = Object.fromEntries(KEEP.map((k) => [k, res.headers.get(k)]).filter(([, v]) => v));
    rec.bytes = buf.length;
    const body = buf.toString('utf8');
    if (save && res.ok) writeFileSync(`probe-out/json/${save}`, body);
    if (kind === 'json') {
      rec.start = body.slice(0, 3500);
      rec.end = body.slice(-700);
      try {
        const j = JSON.parse(body);
        rec.jsonType = Array.isArray(j) ? `array(${j.length})` : typeof j;
        if (j && !Array.isArray(j) && typeof j === 'object') {
          rec.keys = Object.fromEntries(Object.entries(j).map(([k, v]) => [k, Array.isArray(v) ? `array(${v.length})` : typeof v]));
        }
      } catch (e) { rec.jsonError = String(e.message).slice(0, 120); }
    } else {
      rec.title = (body.match(/<title[^>]*>([\s\S]*?)<\/title>/i) || [])[1]?.replace(/\s+/g, ' ').trim().slice(0, 200);
      rec.rows = (body.match(/<tr[\s>]/gi) || []).length;
      rec.head = textOf(body).slice(0, 1800);
      const g = body.search(/<table[^>]*id="(grid|managerFilings)"/i);
      const i = g >= 0 ? g : body.search(/<table/i);
      rec.sample = i >= 0 ? body.slice(Math.max(0, i - 200), Math.max(0, i - 200) + 7000) : body.slice(0, 3000);
      rec.dataUrls = [...body.matchAll(/data-url="([^"]+)"/g)].map((m) => m[1]).slice(0, 10);
      rec.accessions = [...new Set([...body.matchAll(/\/13f\/(\d{18})/g)].map((m) => m[1]))].slice(0, 12);
    }
    rec.ms = Date.now() - t0;
    results.push(rec);
    console.log(`${id}: ${rec.status} ${rec.bytes}B`);
    await wait(1200);
    return { rec, body };
  } catch (e) {
    rec.error = String(e?.cause?.code || e?.message || e).slice(0, 200);
    rec.ms = Date.now() - t0;
    results.push(rec);
    console.log(`${id}: ERROR ${rec.error}`);
    await wait(1200);
    return { rec, body: '' };
  }
}

// 1. The data feed behind a 13f.info filing page, and the comparison feed
await probe('13finfo-data-brk-q3', 'https://13f.info/data/13f/000119312526463399', { kind: 'json', save: 'brk-q3-2026.json' });
await probe('13finfo-data-compare', 'https://13f.info/data/13f/000119312526463399/compare/000119312526352200', { kind: 'json', save: 'brk-q3-vs-q2.json' });
// 2. Does a bare accession (no slug) resolve?
await probe('13finfo-filing-bare', 'https://13f.info/13f/000119312526463399');
// 3. More managers: manager page, then the data feed of the newest filing, so option rows and big books are covered
const managers = [
  ['pershing', '0001336528'],
  ['citadel', '0001423053'],
  ['renaissance', '0001037389'],
  ['bridgewater', '0001350694'],
];
for (const [name, cik] of managers) {
  const { rec, body } = await probe(`13finfo-manager-${name}`, `https://13f.info/manager/${cik}`);
  // newest first on the page; take the first accession that is not an amendment link duplicate
  const acc = rec.accessions?.[0];
  if (acc) await probe(`13finfo-data-${name}`, `https://13f.info/data/13f/${acc}`, { kind: 'json', save: `${name}-latest.json` });
}
// 4. Dataroma insiders: second page, a month of purchases, a minimum amount filter
await probe('dataroma-insiders-week-buys-p2', 'https://www.dataroma.com/m/ins/ins.php?t=w&po=1&am=0&sym=&o=fd&d=d&L=2');
await probe('dataroma-insiders-month-buys', 'https://www.dataroma.com/m/ins/ins.php?t=m&po=1&am=0&sym=&o=fd&d=d');
await probe('dataroma-insiders-week-sells-100k', 'https://www.dataroma.com/m/ins/ins.php?t=w&so=1&am=100000&sym=&o=fd&d=d');
// 5. Dataroma holdings of a second manager, for the row markup of a larger book
await probe('dataroma-holdings-brk', 'https://www.dataroma.com/m/holdings.php?m=BRK');

writeFileSync('probe-out/probe.json', JSON.stringify({ ranAt: new Date().toISOString(), userAgent: UA, results }, null, 1));
