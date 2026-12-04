// Temporary probe, round 4, not part of the product. Looks for the amendment marker in
// Dataroma's insider rows, checks how far back "month" reaches, reads one Dataroma stock
// page, and reads amendment and reporting-manager pages on 13f.info. Honest User-Agent,
// no contact details, about one request a second.
import { mkdirSync, writeFileSync } from 'node:fs';

const UA = 'PaperTrail/1.0 (private personal dashboard; low volume)';
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const textOf = (html) => html.replace(/<script[\s\S]*?<\/script>/gi, ' ').replace(/<style[\s\S]*?<\/style>/gi, ' ').replace(/<[^>]+>/g, ' ').replace(/&nbsp;/g, ' ').replace(/\s+/g, ' ').trim();

async function get(url, accept = '*/*') {
  const res = await fetch(url, { headers: { 'User-Agent': UA, Accept: accept }, redirect: 'follow', signal: AbortSignal.timeout(30_000) });
  const body = await res.text();
  return { status: res.status, finalUrl: res.url, body };
}

const out = { ranAt: new Date().toISOString(), results: [] };
mkdirSync('probe-out', { recursive: true });
const note = (id, rec) => { out.results.push({ id, ...rec }); console.log(id, rec.status ?? rec.error, rec.bytes ?? ''); };

// 1. Dataroma day/week feed, several pages: find rows that carry an amendment marker
const base = 'https://www.dataroma.com/m/ins/ins.php?t=w&am=0&sym=&o=fd&d=d&L=';
const amendRows = [];
const seenClasses = new Set();
let page1 = '';
for (let p = 1; p <= 8; p += 1) {
  try {
    const { status, body } = await get(base + p);
    if (p === 1) page1 = body;
    const rows = body.match(/<tr class="col[12]">[\s\S]*?<\/tr>/g) ?? [];
    for (const r of rows) {
      if (/<span>\s*A\s*<\/span>/.test(r) && amendRows.length < 4) amendRows.push(r);
      for (const m of r.matchAll(/<td class="([^"]+)"/g)) seenClasses.add(m[1]);
    }
    note(`dataroma-week-p${p}`, { status, bytes: body.length, rows: rows.length });
  } catch (e) { note(`dataroma-week-p${p}`, { error: String(e.message) }); }
  await wait(1200);
}
out.amendRows = amendRows;
out.cellClasses = [...seenClasses];
writeFileSync('probe-out/insiders-week-p1.html', page1);

// 2. How far back does "month" reach? Last page of the month's purchases
try {
  const first = await get('https://www.dataroma.com/m/ins/ins.php?t=m&po=1&am=0&sym=&o=fd&d=d&L=1');
  const pages = [...first.body.matchAll(/&L=(\d+)"/g)].map((m) => Number(m[1]));
  const last = Math.max(...pages, 1);
  await wait(1200);
  const lastPage = await get(`https://www.dataroma.com/m/ins/ins.php?t=m&po=1&am=0&sym=&o=fd&d=d&L=${last}`);
  const dates = (b) => [...b.matchAll(/<td class="f_date"><a[^>]*>([^<]*)<span class="f_t">([^<]*)<\/span>/g)].map((m) => `${m[1].trim()} ${m[2].trim()}`);
  const d1 = dates(first.body); const dl = dates(lastPage.body);
  note('dataroma-month-extent', { status: lastPage.status, lastPage: last, firstPageFirst: d1[0], firstPageLast: d1[d1.length - 1], lastPageFirst: dl[0], lastPageLast: dl[dl.length - 1], lastPageRows: dl.length });
} catch (e) { note('dataroma-month-extent', { error: String(e.message) }); }
await wait(1200);

// 3. A Dataroma stock page: is there a sector or industry?
try {
  const { status, body } = await get('https://www.dataroma.com/m/stock.php?sym=AAPL');
  note('dataroma-stock-aapl', { status, bytes: body.length, head: textOf(body).slice(0, 1500) });
} catch (e) { note('dataroma-stock-aapl', { error: String(e.message) }); }
await wait(1200);

// 4. 13f.info: a NEW HOLDINGS amendment feed, the reporting manager page of Pershing Square Inc.
try {
  const { status, body } = await get('https://13f.info/data/13f/000117266125001497', 'application/json');
  note('13finfo-data-new-holdings', { status, bytes: body.length, start: body.slice(0, 1200) });
} catch (e) { note('13finfo-data-new-holdings', { error: String(e.message) }); }
await wait(1200);
try {
  const { status, finalUrl, body } = await get('https://13f.info/manager/0002026053');
  const i = body.search(/<table[^>]*id="managerFilings"/i);
  note('13finfo-manager-pershing-inc', { status, finalUrl, bytes: body.length, title: (body.match(/<title[^>]*>([\s\S]*?)<\/title>/i) || [])[1], head: textOf(body).slice(0, 1400), sample: i >= 0 ? body.slice(i, i + 5200) : null });
} catch (e) { note('13finfo-manager-pershing-inc', { error: String(e.message) }); }
await wait(1200);
// the filing page of a notice's linked holdings filing (Pershing Square Inc. Q3 2026)
try {
  const { status, finalUrl, body } = await get('https://13f.info/data/13f/000117266126005427', 'application/json');
  note('13finfo-data-pershing-inc-q3', { status, bytes: body.length, start: body.slice(0, 1500) });
} catch (e) { note('13finfo-data-pershing-inc-q3', { error: String(e.message) }); }

writeFileSync('probe-out/probe.json', JSON.stringify(out, null, 1));
