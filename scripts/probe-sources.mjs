// Temporary probe, round 2, not part of the product. Asks the sources that answered in
// round 1 for the exact pages the site would read, so parsers are written against real
// markup. Honest User-Agent, no contact details, about one request a second.
import { mkdirSync, writeFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';

const UA = 'PaperTrail/1.0 (private personal dashboard; low volume)';
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const KEEP = ['server', 'content-type', 'cf-ray', 'retry-after', 'cache-control', 'last-modified', 'date', 'location'];

const textOf = (html) => html
  .replace(/<script[\s\S]*?<\/script>/gi, ' ')
  .replace(/<style[\s\S]*?<\/style>/gi, ' ')
  .replace(/<[^>]+>/g, ' ')
  .replace(/&nbsp;/g, ' ')
  .replace(/\s+/g, ' ')
  .trim();

// [id, url, kind]  kind: html | zip
const TARGETS = [
  ['13finfo-filing-q3', 'https://13f.info/13f/000119312526463399-berkshire-hathaway-inc-q3-2026', 'html'],
  ['13finfo-compare', 'https://13f.info/13f/000119312526463399/compare/000119312526352200', 'html'],
  ['13finfo-manager-bare-cik', 'https://13f.info/manager/0001067983', 'html'],
  ['13finfo-manager-bare-cik-short', 'https://13f.info/manager/1067983', 'html'],
  ['13finfo-newest', 'https://13f.info/newest', 'html'],
  ['dataroma-holdings-psc', 'https://www.dataroma.com/m/holdings.php?m=psc', 'html'],
  ['dataroma-activity-brk-buys', 'https://www.dataroma.com/m/m_activity.php?m=BRK&typ=b', 'html'],
  ['dataroma-insiders-day', 'https://www.dataroma.com/m/ins/ins.php?t=d&am=0&sym=&o=fd&d=d', 'html'],
  ['dataroma-insiders-week-buys', 'https://www.dataroma.com/m/ins/ins.php?t=w&po=1&am=0&sym=&o=fd&d=d', 'html'],
  ['house-index-zip', 'https://disclosures-clerk.house.gov/public_disc/financial-pdfs/2026FD.zip', 'zip'],
];

async function fetchOne(url) {
  const res = await fetch(url, {
    headers: { 'User-Agent': UA, Accept: '*/*' },
    redirect: 'follow',
    signal: AbortSignal.timeout(25_000),
  });
  const buf = Buffer.from(await res.arrayBuffer());
  return { res, buf };
}

// The House Clerk's yearly ZIP, plus a few e-filed periodic transaction report PDFs saved for parser work.
async function houseIndex(buf) {
  writeFileSync('/tmp/house.zip', buf);
  const xml = execFileSync('unzip', ['-p', '/tmp/house.zip', '*.xml'], { maxBuffer: 200_000_000 }).toString('utf8');
  const members = xml.match(/<Member>[\s\S]*?<\/Member>/g) || [];
  const tag = (m, t) => (m.match(new RegExp(`<${t}>([^<]*)</${t}>`)) || [])[1]?.trim();
  const ptr = members
    .filter((m) => tag(m, 'FilingType') === 'P')
    .map((m) => ({ docId: tag(m, 'DocID'), date: tag(m, 'FilingDate'), year: tag(m, 'Year') }))
    .sort((a, b) => new Date(b.date) - new Date(a.date));
  const efiled = ptr.filter((p) => /^2\d{7}$/.test(p.docId || ''));
  const out = { ptrCount: ptr.length, efiled: efiled.length, scanned: ptr.length - efiled.length, pdfs: [] };
  mkdirSync('probe-out/pdf', { recursive: true });
  for (const p of [efiled[0], efiled[1], efiled[2], efiled[60]].filter(Boolean)) {
    await wait(1200);
    const url = `https://disclosures-clerk.house.gov/public_disc/ptr-pdfs/${p.year}/${p.docId}.pdf`;
    const { res, buf: pdf } = await fetchOne(url);
    if (res.ok) writeFileSync(`probe-out/pdf/${p.docId}.pdf`, pdf);
    out.pdfs.push({ docId: p.docId, filed: p.date, status: res.status, bytes: pdf.length });
  }
  return out;
}

const results = [];
for (const [id, url, kind] of TARGETS) {
  const rec = { id, url };
  const t0 = Date.now();
  try {
    const { res, buf } = await fetchOne(url);
    rec.status = res.status;
    if (res.url && res.url !== url) rec.finalUrl = res.url;
    rec.headers = Object.fromEntries(KEEP.map((k) => [k, res.headers.get(k)]).filter(([, v]) => v));
    rec.bytes = buf.length;
    if (kind === 'zip') {
      if (res.ok) Object.assign(rec, await houseIndex(buf));
    } else {
      const body = buf.toString('utf8');
      rec.title = (body.match(/<title[^>]*>([\s\S]*?)<\/title>/i) || [])[1]?.replace(/\s+/g, ' ').trim().slice(0, 200);
      rec.rows = (body.match(/<tr[\s>]/gi) || []).length;
      rec.head = textOf(body).slice(0, 1500);
      rec.tail = body.slice(-3000);
      const g = body.search(/<table[^>]*id="grid"/i);
      const i = g >= 0 ? g : body.search(/<table/i);
      rec.sample = i >= 0 ? body.slice(Math.max(0, i - 200), Math.max(0, i - 200) + 9000) : body.slice(0, 3000);
    }
  } catch (e) {
    rec.error = String(e?.cause?.code || e?.message || e).slice(0, 200);
  }
  rec.ms = Date.now() - t0;
  results.push(rec);
  console.log(`${id}: ${rec.status ?? rec.error}${rec.bytes != null ? ` ${rec.bytes}B` : ''}`);
  await wait(1200);
}

mkdirSync('probe-out', { recursive: true });
writeFileSync('probe-out/probe.json', JSON.stringify({ ranAt: new Date().toISOString(), userAgent: UA, results }, null, 1));
