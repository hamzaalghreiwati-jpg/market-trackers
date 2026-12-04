import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mdyToIso, compactToIso, anyToIso, quarterLabel, prevQuarterEnd, filingDeadline, edgarAcceptanceToIso, weekdaysBetween, daysBetween, addDays } from '../src/lib/dates.mjs';
import { canonTicker, cleanForm4Symbol, normCusip, prettyName, prettyPerson, secTicker } from '../src/lib/tickers.mjs';
import { createLimiter, redact } from '../src/lib/http.mjs';
import { createSourceClient, looksLikeChallenge, SourceAccessError, DEFAULT_USER_AGENT } from '../src/lib/source-client.mjs';
import { links, pad10, accessionNoDashes, accessionDashes } from '../src/lib/links.mjs';
import { decodeEntities, textOf, tableRows, toNumber } from '../src/lib/html.mjs';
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

test('source client: the User-Agent names the project and nothing about its owner', () => {
  assert.match(DEFAULT_USER_AGENT, /^PaperTrail\/\d/);
  assert.ok(!/@|mailto|https?:/i.test(DEFAULT_USER_AGENT), 'no email address, link or name');
  assert.equal(createSourceClient({ name: 'X' }).userAgent, DEFAULT_USER_AGENT);
});

test('source client: 404 is "not there", a refusal stops, a busy site is retried once and then stops', async () => {
  const seen = [];
  let busy = 0;
  const fetchImpl = async (url, opts) => {
    seen.push({ url, ua: opts.headers['User-Agent'] });
    if (url.endsWith('/missing')) return new Response('nope', { status: 404 });
    if (url.endsWith('/gone')) return new Response('gone', { status: 410 });
    if (url.endsWith('/blocked')) return new Response('denied', { status: 403 });
    if (url.endsWith('/slow')) return new Response('slow down', { status: 429 });
    if (url.endsWith('/flaky')) { busy += 1; return busy < 2 ? new Response('oops', { status: 502 }) : new Response('{"ok":true}', { status: 200 }); }
    if (url.endsWith('/bytes')) return new Response(new Uint8Array([37, 80, 68, 70]), { status: 200 });
    return new Response('{"name":"X"}', { status: 200 });
  };
  const client = createSourceClient({ name: 'Example', perSecond: 50, fetchImpl });
  assert.deepEqual(await client.getJson('https://source.test/ok'), { name: 'X' });
  assert.equal(await client.getJson('https://source.test/missing'), null);
  assert.equal(await client.getText('https://source.test/gone'), null);
  assert.deepEqual(await client.getBytes('https://source.test/bytes'), new Uint8Array([37, 80, 68, 70]));
  await assert.rejects(() => client.getText('https://source.test/blocked'), (e) => e instanceof SourceAccessError && e.status === 403 && /Example refused/.test(e.message));
  await assert.rejects(() => client.getText('https://source.test/slow'), (e) => e instanceof SourceAccessError && e.status === 429);
  assert.equal(seen.filter((s) => s.url.endsWith('/blocked')).length, 1, 'a refusal is not retried');
  assert.equal(seen.filter((s) => s.url.endsWith('/slow')).length, 1, 'a request to slow down is not retried harder');
  assert.deepEqual(await client.getJson('https://source.test/flaky'), { ok: true });
  assert.ok(seen.every((s) => s.ua === DEFAULT_USER_AGENT));
  assert.equal(client.stats.notFound, 2);
  assert.ok(client.stats.retries >= 1);
});

test('source client: a bot-check page is a refusal, never something to get around', async () => {
  const page = '<html><head><title>Just a moment...</title></head><body>Checking your browser before accessing the site.</body></html>';
  assert.equal(looksLikeChallenge(page), true);
  assert.equal(looksLikeChallenge('<html><body>' + 'x'.repeat(5000) + ' just a moment </body></html>'), false, 'a long real page that happens to contain the words is not a bot check');
  const client = createSourceClient({ name: 'Example', perSecond: 50, fetchImpl: async () => new Response(page, { status: 200 }) });
  await assert.rejects(() => client.getText('https://source.test/x'), SourceAccessError);
});

test('links: public pages the site points to, and the official filing page for checking', () => {
  assert.equal(pad10(1067983), '0001067983');
  assert.equal(accessionNoDashes('0001193125-26-463399'), '000119312526463399');
  assert.equal(accessionDashes('000119312526463399'), '0001193125-26-463399');
  assert.match(links.official.filingIndex('1067983', '0001193125-26-463399'), /^https:\/\/www\.sec\.gov\/Archives\/edgar\/data\/1067983\/000119312526463399\//);
});

test('html helpers: entities, tables and numbers', () => {
  assert.equal(decodeEntities('AT&amp;T &#8211; Q&#x26;A &nbsp;ok'), 'AT&T \u2013 Q&A  ok');
  assert.equal(textOf('<b>Hello</b>  <i>wor&amp;ld</i>'), 'Hello wor&ld');
  const rows = tableRows('<table id="t"><tr><th>A</th><th>B</th></tr><tr><td>1</td><td><a href="/x">two</a></td></tr></table>', { id: 't' });
  assert.equal(rows.length, 2);
  assert.equal(toNumber('$1,234.5'), 1234.5);
  assert.equal(toNumber('n/a'), null);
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
