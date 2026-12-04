// Temporary probe, not part of the product. It asks each candidate free source how
// it answers from GitHub's servers, so the site is only built on what really works.
// Honest User-Agent, no contact details, about one request a second.
import { mkdirSync, writeFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';

const UA = 'PaperTrail/1.0 (private personal dashboard; low volume)';
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const KEEP = ['server', 'content-type', 'cf-ray', 'cf-mitigated', 'x-ratelimit-limit', 'x-ratelimit-remaining', 'retry-after', 'cache-control', 'last-modified', 'date'];

const textOf = (html) => html
  .replace(/<script[\s\S]*?<\/script>/gi, ' ')
  .replace(/<style[\s\S]*?<\/style>/gi, ' ')
  .replace(/<[^>]+>/g, ' ')
  .replace(/&nbsp;/g, ' ')
  .replace(/\s+/g, ' ')
  .trim();

function shape(v, depth = 0) {
  if (Array.isArray(v)) return { array: v.length, first: v.length && depth < 3 ? shape(v[0], depth + 1) : null };
  if (v && typeof v === 'object') {
    const out = {};
    for (const k of Object.keys(v).slice(0, 25)) out[k] = depth < 3 ? shape(v[k], depth + 1) : typeof v[k];
    return out;
  }
  return typeof v;
}

// [id, url, kind]  kind: text | html | json | zip
const TARGETS = [
  // 13F "whales"
  ['dataroma-robots', 'https://www.dataroma.com/robots.txt', 'text'],
  ['dataroma-tos', 'https://www.dataroma.com/m/inc/tos.php', 'text'],
  ['dataroma-managers', 'https://www.dataroma.com/m/managers.php', 'html'],
  ['dataroma-holdings', 'https://www.dataroma.com/m/holdings.php?m=BRK', 'html'],
  ['dataroma-activity-all', 'https://www.dataroma.com/m/allact.php?typ=a', 'html'],
  ['dataroma-insiders', 'https://www.dataroma.com/m/ins/ins.php', 'html'],
  ['13finfo-robots', 'https://13f.info/robots.txt', 'text'],
  ['13finfo-manager', 'https://13f.info/manager/0001067983-berkshire-hathaway-inc', 'html'],
  ['alphasmo-robots', 'https://alphasmo.com/robots.txt', 'text'],
  ['alphasmo-institutions', 'https://alphasmo.com/api/v1/institutions?limit=3', 'json'],
  ['alphasmo-api-host', 'https://api.alphasmo.com/v1/institutions?limit=3', 'json'],
  // insiders (Form 4)
  ['openinsider-robots', 'https://openinsider.com/robots.txt', 'text'],
  ['openinsider-screener', 'https://openinsider.com/screener?s=&o=&pl=&ph=&ll=&lh=&fd=7&fdr=&td=0&tdr=&fdlyl=&fdlyh=&daysago=&xp=1&xs=1&vl=&vh=&ocl=&och=&sic1=-1&sicl=100&sich=9999&grp=0&nfl=&nfh=&nil=&nih=&nol=&noh=&v2l=&v2h=&oc2l=&oc2h=&sortcol=0&cnt=100&page=1', 'html'],
  ['nasdaq-insider-aapl', 'https://api.nasdaq.com/api/company/AAPL/insider-trades?limit=15&type=ALL&sortColumn=lastDate&sortOrder=DESC', 'json'],
  // Congress
  ['house-index-zip', 'https://disclosures-clerk.house.gov/public_disc/financial-pdfs/2026FD.zip', 'zip'],
  ['capitol-robots', 'https://www.capitoltrades.com/robots.txt', 'text'],
  ['capitol-trades-page', 'https://www.capitoltrades.com/trades?pageSize=12', 'html'],
  ['capitol-bff', 'https://bff.capitoltrades.com/trades?page=1&pageSize=5', 'json'],
  ['senate-stock-watcher', 'https://senatestockwatcher.com/api/trades.json', 'json'],
  // Prices
  ['cboe-quote-aapl', 'https://cdn.cboe.com/api/global/delayed_quotes/quotes/AAPL.json', 'json'],
  ['cboe-history-aapl', 'https://cdn.cboe.com/api/global/delayed_quotes/charts/historical/AAPL.json', 'json'],
  ['yahoo-chart-aapl', 'https://query1.finance.yahoo.com/v8/finance/chart/AAPL?range=1mo&interval=1d', 'json'],
  ['nasdaq-quote-aapl', 'https://api.nasdaq.com/api/quote/AAPL/info?assetclass=stocks', 'json'],
  ['stooq-quote', 'https://stooq.com/q/l/?s=aapl.us&f=sd2t2ohlcv&h&e=csv', 'text'],
];

// Terms pages, robots files and extra API paths. The README must record each source's terms before the site relies on it.
const EXTRA = [
  ['alphasmo-home', 'https://alphasmo.com/', 'html'],
  ['alphasmo-docs', 'https://alphasmo.com/developer/docs', 'text'],
  ['alphasmo-docs-en', 'https://alphasmo.com/en/developer/docs', 'text'],
  ['alphasmo-terms', 'https://alphasmo.com/terms', 'text'],
  ['alphasmo-terms-en', 'https://alphasmo.com/en/terms', 'text'],
  ['alphasmo-stock-aapl', 'https://alphasmo.com/api/v1/market/stock/AAPL', 'json'],
  ['openinsider-about', 'https://openinsider.com/about', 'text'],
  ['openinsider-terms', 'https://openinsider.com/terms', 'text'],
  ['capitol-terms', 'https://www.capitoltrades.com/terms-of-service', 'text'],
  ['capitol-terms-2', 'https://www.capitoltrades.com/terms', 'text'],
  ['cboe-robots', 'https://www.cboe.com/robots.txt', 'text'],
  ['cboe-cdn-robots', 'https://cdn.cboe.com/robots.txt', 'text'],
  ['nasdaq-robots', 'https://api.nasdaq.com/robots.txt', 'text'],
];

async function fetchOne(url, kind) {
  const res = await fetch(url, {
    headers: { 'User-Agent': UA, Accept: kind === 'json' ? 'application/json, */*' : '*/*' },
    redirect: 'follow',
    signal: AbortSignal.timeout(25_000),
  });
  const buf = Buffer.from(await res.arrayBuffer());
  return { res, buf };
}

// The House Clerk's yearly ZIP, plus one e-filed periodic transaction report PDF to see what text can be read from it.
async function houseIndex(buf) {
  writeFileSync('/tmp/house.zip', buf);
  const xml = execFileSync('unzip', ['-p', '/tmp/house.zip', '*.xml'], { maxBuffer: 200_000_000 }).toString('utf8');
  const members = xml.match(/<Member>[\s\S]*?<\/Member>/g) || [];
  const tag = (m, t) => (m.match(new RegExp(`<${t}>([^<]*)</${t}>`)) || [])[1]?.trim();
  const ptr = members
    .filter((m) => tag(m, 'FilingType') === 'P')
    .map((m) => ({ docId: tag(m, 'DocID'), date: tag(m, 'FilingDate'), year: tag(m, 'Year') }))
    .sort((a, b) => new Date(b.date) - new Date(a.date));
  const out = { members: members.length, ptrCount: ptr.length, latestPtr: ptr.slice(0, 5), sample: (members[0] || xml).slice(0, 500) };
  const pick = ptr.find((p) => /^2\d{7}$/.test(p.docId || ''));
  if (pick) {
    await wait(1200);
    const url = `https://disclosures-clerk.house.gov/public_disc/ptr-pdfs/${pick.year}/${pick.docId}.pdf`;
    const { res, buf: pdf } = await fetchOne(url, 'pdf');
    out.pdf = { url, status: res.status, bytes: pdf.length, type: res.headers.get('content-type') };
    if (res.ok) {
      writeFileSync('/tmp/ptr.pdf', pdf);
      try {
        out.pdf.text = execFileSync('pdftotext', ['-layout', '/tmp/ptr.pdf', '-'], { maxBuffer: 20_000_000 }).toString('utf8').slice(0, 3500);
      } catch (e) {
        out.pdf.textError = String(e.message).slice(0, 200);
      }
    }
  }
  return out;
}

const results = [];
for (const [id, url, kind] of [...TARGETS, ...EXTRA]) {
  const rec = { id, url };
  const t0 = Date.now();
  try {
    const { res, buf } = await fetchOne(url, kind);
    rec.status = res.status;
    if (res.url && res.url !== url) rec.finalUrl = res.url;
    rec.headers = Object.fromEntries(KEEP.map((k) => [k, res.headers.get(k)]).filter(([, v]) => v));
    rec.bytes = buf.length;
    if (kind === 'zip') {
      if (res.ok) Object.assign(rec, await houseIndex(buf));
    } else {
      const body = buf.toString('utf8');
      if (/just a moment|cf-chl|attention required|enable javascript and cookies|captcha/i.test(body.slice(0, 30000))) rec.challenge = true;
      if (kind === 'text') {
        rec.sample = (/<html|<body|<!doctype/i.test(body.slice(0, 2000)) ? textOf(body) : body).slice(0, 12000);
      } else if (kind === 'html') {
        rec.title = (body.match(/<title[^>]*>([\s\S]*?)<\/title>/i) || [])[1]?.replace(/\s+/g, ' ').trim().slice(0, 200);
        rec.rows = (body.match(/<tr[\s>]/gi) || []).length;
        const i = body.search(/<table/i);
        rec.sample = i >= 0 ? body.slice(Math.max(0, i - 300), Math.max(0, i - 300) + 7500) : `${body.slice(0, 2500)} ... TEXT: ${textOf(body).slice(0, 2000)}`;
      } else if (kind === 'json') {
        rec.sample = body.slice(0, 3500);
        try { rec.shape = shape(JSON.parse(body)); } catch { rec.notJson = true; }
      }
    }
  } catch (e) {
    rec.error = String(e?.cause?.code || e?.message || e).slice(0, 200);
  }
  rec.ms = Date.now() - t0;
  results.push(rec);
  console.log(`${id}: ${rec.status ?? rec.error}${rec.bytes != null ? ` ${rec.bytes}B` : ''}${rec.challenge ? ' (challenge page)' : ''}`);
  await wait(1200);
}

mkdirSync('probe-out', { recursive: true });
writeFileSync('probe-out/probe.json', JSON.stringify({ ranAt: new Date().toISOString(), userAgent: UA, results }, null, 1));
