import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mdyToIso, compactToIso, anyToIso, quarterLabel, prevQuarterEnd, filingDeadline, edgarAcceptanceToIso, weekdaysBetween, daysBetween, addDays } from '../src/lib/dates.mjs';
import { canonTicker, cleanForm4Symbol, normCusip, prettyName, prettyPerson, secTicker } from '../src/lib/tickers.mjs';
import { sicToSector } from '../src/lib/sectors.mjs';
import { createLimiter, redact } from '../src/lib/http.mjs';
import { validateUserAgent, createSecClient, secUrls, ConfigError } from '../src/lib/sec.mjs';
import { openStores, acquireLock } from '../src/lib/store.mjs';
import { activeManagers } from '../src/lib/config.mjs';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

test('dates: formats used by EDGAR', () => {
  assert.equal(mdyToIso('09-30-2026'), '2026-09-30');
  assert.equal(compactToIso('20261105'), '2026-11-05');
  assert.equal(anyToIso('11/3/2026'), '2026-11-03');
  assert.equal(anyToIso('2026-11-03T10:00:00Z'), '2026-11-03');
  assert.equal(anyToIso('not a date'), null);
});

test('dates: quarters and the 45-day 13F deadline', () => {
  assert.equal(quarterLabel('2026-09-30'), 'Q3 2026');
  assert.equal(prevQuarterEnd('2026-09-30'), '2026-06-30');
  assert.equal(prevQuarterEnd('2026-03-31'), '2025-12-31');
  // 30 Sep + 45 days = Sat 14 Nov 2026 -> moves to Mon 16 Nov
  assert.equal(filingDeadline('2026-09-30'), '2026-11-16');
  // 30 Jun + 45 days = Fri 14 Aug 2026 -> unchanged
  assert.equal(filingDeadline('2026-06-30'), '2026-08-14');
});

test('dates: EDGAR acceptance stamps are US Eastern, including daylight saving', () => {
  assert.equal(edgarAcceptanceToIso('20261105170832'), '2026-11-05T22:08:32.000Z'); // EST, UTC-5
  assert.equal(edgarAcceptanceToIso('20260702091500'), '2026-07-02T13:15:00.000Z'); // EDT, UTC-4
  assert.equal(edgarAcceptanceToIso('garbage'), null);
});

test('dates: weekday window', () => {
  assert.deepEqual(weekdaysBetween('2026-11-27', '2026-12-02'), ['2026-12-02', '2026-12-01', '2026-11-30', '2026-11-27']);
  assert.equal(daysBetween('2026-11-27', '2026-12-02'), 5);
  assert.equal(addDays('2026-12-31', 1), '2027-01-01');
});

test('tickers: canonical form and hand-typed Form 4 symbols', () => {
  assert.equal(canonTicker('brk-b'), 'BRK.B');
  assert.equal(canonTicker('BRK/B'), 'BRK.B');
  assert.equal(canonTicker('N/A'), null);
  assert.equal(canonTicker('NONE'), null);
  assert.equal(canonTicker('toolongticker'), null);
  assert.equal(secTicker('BRK.B'), 'BRK-B');
  assert.equal(cleanForm4Symbol('NYSE: EXB'), 'EXB');
  assert.equal(cleanForm4Symbol('exs'), 'EXS');
  assert.equal(cleanForm4Symbol('ABC, ABC.WS'), 'ABC');
  assert.equal(cleanForm4Symbol('(NASDAQ: ABCD)'), 'ABCD');
  assert.equal(cleanForm4Symbol('N/A'), null);
  assert.equal(cleanForm4Symbol(null), null);
});

test('tickers: CUSIP padding and readable names', () => {
  assert.equal(normCusip('66666606'), '066666606');
  assert.equal(normCusip(' 44444a404 '), '44444A404');
  assert.equal(normCusip(''), null);
  assert.equal(prettyName('ALLY FINL INC'), 'Ally Financial Inc');
  assert.equal(prettyName('EXAMPLE MEDIA HLDGS'), 'Example Media Holdings');
  assert.equal(prettyName('Apple Inc.'), 'Apple Inc.');
  assert.equal(prettyPerson('SAMPLE JORDAN A'), 'Jordan A Sample');
  assert.equal(prettyPerson('EXAMPLE PARTNERS FUND LP'), 'Example Partners Fund LP');
  assert.equal(prettyPerson('MCEXAMPLE PAT JR'), 'Pat McExample Jr');
});

test('sectors: SIC codes map to the expected groups', () => {
  const cases = { 3571: 'Technology', 7372: 'Technology', 3674: 'Technology', 6021: 'Financials', 6331: 'Financials', 6324: 'Health care', 2834: 'Health care', 2911: 'Energy', 1311: 'Energy', 4911: 'Utilities', 6798: 'Real estate', 5961: 'Consumer discretionary', 3711: 'Consumer discretionary', 5331: 'Consumer staples', 2080: 'Consumer staples', 3721: 'Industrials', 2810: 'Materials', 4813: 'Communication', 4841: 'Communication', 3021: 'Consumer discretionary', 9995: 'Other' };
  for (const [sic, sector] of Object.entries(cases)) assert.equal(sicToSector(sic), sector, `SIC ${sic}`);
  assert.equal(sicToSector(null), null);
  assert.equal(sicToSector('abc'), null);
});

test('http: limiter spaces request starts and caps concurrency', async () => {
  const schedule = createLimiter({ perSecond: 50, concurrency: 2 });
  const starts = [];
  let active = 0;
  let maxActive = 0;
  await Promise.all(Array.from({ length: 6 }, () => schedule(async () => {
    starts.push(Date.now());
    active += 1;
    maxActive = Math.max(maxActive, active);
    await new Promise((r) => setTimeout(r, 30));
    active -= 1;
  })));
  assert.ok(maxActive <= 2, `max concurrency was ${maxActive}`);
  for (let i = 1; i < starts.length; i += 1) assert.ok(starts[i] - starts[i - 1] >= 15, 'starts are spaced by about 20 ms');
});

test('http: API keys are redacted from anything that is logged', () => {
  assert.equal(redact('https://x.test/quote?symbol=A&apikey=SECRET123'), 'https://x.test/quote?symbol=A&apikey=***');
  assert.equal(redact('https://x.test/a?token=abc&b=1'), 'https://x.test/a?token=***&b=1');
});

test('sec: a User-Agent with a real contact email is required', () => {
  assert.throws(() => validateUserAgent(''), ConfigError);
  assert.throws(() => validateUserAgent('My Tracker'), ConfigError);
  assert.throws(() => validateUserAgent('Jane Doe jane@example.com'), ConfigError);
  assert.equal(validateUserAgent(' Research Desk desk@realfirm.io '), 'Research Desk desk@realfirm.io');
});

test('sec: URLs follow the documented EDGAR patterns', () => {
  assert.equal(secUrls.submissions(1067983), 'https://data.sec.gov/submissions/CIK0001067983.json');
  assert.equal(secUrls.filingText('1067983', '0001193125-26-463399'), 'https://www.sec.gov/Archives/edgar/data/1067983/000119312526463399/0001193125-26-463399.txt');
  assert.equal(secUrls.dailyIndex('2026-12-01'), 'https://www.sec.gov/Archives/edgar/daily-index/2026/QTR4/master.20261201.idx');
  assert.equal(secUrls.dailyIndex('2026-03-31', 'form'), 'https://www.sec.gov/Archives/edgar/daily-index/2026/QTR1/form.20260331.idx');
  assert.equal(secUrls.companyConcept(320193, 'dei', 'EntityCommonStockSharesOutstanding'), 'https://data.sec.gov/api/xbrl/companyconcept/CIK0000320193/dei/EntityCommonStockSharesOutstanding.json');
});

test('sec: client sends the User-Agent, returns null on 404, stops on 403, retries on 429', async () => {
  const seen = [];
  let calls429 = 0;
  const fetchImpl = async (url, opts) => {
    seen.push({ url, ua: opts.headers['User-Agent'] });
    if (url.endsWith('/missing')) return new Response('nope', { status: 404 });
    if (url.endsWith('/blocked')) return new Response('denied', { status: 403 });
    if (url.endsWith('/busy')) { calls429 += 1; return calls429 < 2 ? new Response('slow down', { status: 429, headers: { 'retry-after': '0' } }) : new Response('{"ok":true}', { status: 200 }); }
    return new Response('{"name":"X"}', { status: 200 });
  };
  const sec = createSecClient({ userAgent: 'Desk desk@realfirm.io', perSecond: 9, fetchImpl });
  assert.deepEqual(await sec.getJson('https://sec.test/ok'), { name: 'X' });
  assert.equal(await sec.getJson('https://sec.test/missing'), null);
  await assert.rejects(() => sec.getText('https://sec.test/blocked'), { name: 'SecAccessError' });
  assert.deepEqual(await sec.getJson('https://sec.test/busy'), { ok: true });
  assert.ok(seen.every((s) => s.ua === 'Desk desk@realfirm.io'));
  assert.equal(sec.stats.notFound, 1);
  assert.ok(sec.stats.retries >= 1);
});

test('store: memory and folder backends behave the same', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'pt-store-'));
  try {
    for (const stores of [await openStores('memory'), await openStores('local', { dir })]) {
      const s = stores.internal;
      assert.equal(await s.getJSON('a/b.json'), null);
      await s.setJSON('a/b.json', { n: 1 });
      await s.setJSON('a/c.json', { n: 2 });
      await s.setJSON('z.json', { n: 3 });
      assert.deepEqual(await s.getJSON('a/b.json'), { n: 1 });
      assert.deepEqual(await s.list('a/'), ['a/b.json', 'a/c.json']);
      assert.equal(await s.setIfAbsent('a/b.json', { n: 9 }), false);
      assert.equal(await s.setIfAbsent('a/new.json', { n: 9 }), true);
      await s.delete('a/b.json');
      assert.equal(await s.getJSON('a/b.json'), null);
    }
    const local = await openStores('local', { dir });
    await assert.rejects(() => local.pub.setJSON('../escape.json', {}), /outside the data folder/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('store: a lease blocks a second runner until it is released or expires', async () => {
  const { internal } = await openStores('memory');
  const release = await acquireLock(internal, 'job-x', { ttlMs: 5000, owner: 'a' });
  assert.equal(typeof release, 'function');
  assert.equal(await acquireLock(internal, 'job-x', { ttlMs: 5000, owner: 'b' }), null);
  await release();
  const again = await acquireLock(internal, 'job-x', { ttlMs: -1, owner: 'c' }); // already expired
  assert.equal(typeof again, 'function');
  assert.equal(typeof (await acquireLock(internal, 'job-x', { ttlMs: 5000, owner: 'd' })), 'function');
});

test('config: the default manager list is valid and has about 20 enabled managers', () => {
  const managers = activeManagers();
  assert.ok(managers.length >= 18 && managers.length <= 24, `enabled managers: ${managers.length}`);
  assert.ok(managers.every((m) => /^\d+$/.test(m.cik) && m.label));
  assert.ok(managers.some((m) => m.cik === '1067983'));
  assert.throws(() => activeManagers({ managers: [{ cik: 'abc', label: 'Bad' }] }), /invalid CIK/);
  assert.throws(() => activeManagers({ managers: [{ cik: 5, label: 'A' }, { cik: '0005', label: 'B' }] }), /listed twice/);
  assert.deepEqual(activeManagers({ managers: [{ cik: 7, label: 'On' }, { cik: 8, label: 'Off', enabled: false }] }).map((m) => m.cik), ['7']);
});
