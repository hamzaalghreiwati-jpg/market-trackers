import { test } from 'node:test';
import assert from 'node:assert/strict';
import { accessConfig, accessAnswer, parentAllowed, passOf, checkAccess, clearAccessCache, CHECK_PATH } from '../src/lib/access.mjs';

const NOW = Date.parse('2026-12-03T08:00:00Z');
const ENV = { TRACKER_ORIGIN: 'https://tracker.netlify.app' };
const GOOD = 'p'.repeat(43); // shaped like a pass: 32 random bytes in base64url
const OTHER = 'q'.repeat(43);
const req = (pass) => new Request('https://site.example/api/data/x.json', { headers: pass ? { authorization: `Bearer ${pass}` } : {} });

/** Stands in for the tracker app: it knows which passes it made and when they end. */
function tracker(passes, { status = null, body = null } = {}) {
  const calls = [];
  const fetchImpl = async (url, init = {}) => {
    calls.push({ url: String(url), init });
    if (status) return new Response(body ?? '{"ok":false}', { status, headers: { 'content-type': 'application/json' } });
    const { pass } = JSON.parse(init.body);
    const exp = passes[pass];
    return exp
      ? new Response(JSON.stringify({ ok: true, exp }), { status: 200 })
      : new Response('{"ok":false}', { status: 401 });
  };
  return { fetchImpl, calls };
}

test('access: open unless the tracker app is named, and closed when the name is malformed', () => {
  assert.deepEqual(accessConfig({}), { mode: 'open' });
  assert.deepEqual(accessConfig({ TRACKER_ORIGIN: '  ' }), { mode: 'open' });
  assert.deepEqual(accessConfig(ENV), { mode: 'tracker', origin: 'https://tracker.netlify.app' });
  assert.equal(accessConfig({ TRACKER_ORIGIN: 'https://tracker.netlify.app/' }).origin, 'https://tracker.netlify.app');
  assert.equal(accessConfig({ TRACKER_ORIGIN: 'https://tracker.netlify.app/path' }).mode, 'closed', 'an address with a path is not an origin');
  assert.equal(accessConfig({ TRACKER_ORIGIN: 'http://tracker.netlify.app' }).mode, 'closed', 'plain http is refused');
  assert.equal(accessConfig({ TRACKER_ORIGIN: 'tracker.netlify.app' }).mode, 'closed');
  assert.equal(accessConfig({ TRACKER_ORIGIN: 'https://user:pw@tracker.netlify.app' }).mode, 'closed');
  assert.equal(accessConfig({ TRACKER_ORIGIN: 'http://localhost:8900' }).mode, 'tracker', 'localhost is allowed for trying it out');
});

test('access: only the tracker app or its deploy previews may frame the site', () => {
  const t = 'https://tracker.netlify.app';
  assert.equal(parentAllowed(t, t), true);
  assert.equal(parentAllowed('https://deploy-preview-42--tracker.netlify.app', t), true);
  assert.equal(parentAllowed('https://deploy-preview-42--tracker.netlify.app.evil.com', t), false);
  assert.equal(parentAllowed('https://evil--tracker.netlify.app', t), false);
  assert.equal(parentAllowed('https://trackerXnetlify.app', t), false);
  assert.equal(parentAllowed('', t), false);
  assert.equal(parentAllowed('http://localhost:8900', 'http://localhost:8900'), true);
});

test('access: what a visitor is told before any data, which never includes where the tracker app is', () => {
  assert.deepEqual(accessAnswer(null, {}), { mode: 'open' });
  assert.deepEqual(accessAnswer('https://tracker.netlify.app', {}), { mode: 'open' });
  assert.deepEqual(accessAnswer(null, ENV), { mode: 'private', framed: false }, 'opened on its own');
  assert.deepEqual(accessAnswer('', ENV), { mode: 'private', framed: false });
  assert.deepEqual(accessAnswer('https://tracker.netlify.app', ENV), { mode: 'private', framed: true }, 'framed by the tracker app');
  assert.deepEqual(accessAnswer('https://deploy-preview-7--tracker.netlify.app', ENV), { mode: 'private', framed: true }, 'or by one of its deploy previews');
  assert.deepEqual(accessAnswer('https://elsewhere.netlify.app', ENV), { mode: 'private', framed: false }, 'framed by anything else');
  assert.deepEqual(accessAnswer(`https://tracker.netlify.app${'/'.repeat(300)}`, ENV), { mode: 'private', framed: false });
  for (const from of [null, '', 'https://tracker.netlify.app', 'https://elsewhere.netlify.app']) {
    assert.ok(!JSON.stringify(accessAnswer(from === 'https://tracker.netlify.app' ? 'https://x.example' : from, ENV)).includes('tracker'), 'the answer does not name the tracker app');
  }
  const broken = accessAnswer('https://tracker.netlify.app', { TRACKER_ORIGIN: 'tracker.netlify.app' });
  assert.equal(broken.mode, 'private');
  assert.equal(broken.framed, false, 'a malformed setting frames nobody');
  assert.ok(broken.problem && !broken.problem.includes('tracker.netlify.app'));
});

test('access: reading the pass out of a request', () => {
  assert.equal(passOf(req(GOOD)), GOOD);
  assert.equal(passOf(req()), '');
  assert.equal(passOf(req('short')), '', 'too short to be a pass');
  assert.equal(passOf(req(`${GOOD}/../x`)), '', 'only letters, digits, - and _');
  assert.equal(passOf(req('x'.repeat(300))), '', 'too long');
  assert.equal(passOf(new Request('https://site.example/', { headers: { authorization: `Basic ${GOOD}` } })), '');
});

test('access: open mode needs no pass and asks nobody', async () => {
  const app = tracker({});
  assert.deepEqual(await checkAccess(req(), { env: {}, fetchImpl: app.fetchImpl, now: NOW }), { ok: true, mode: 'open' });
  assert.equal(app.calls.length, 0);
});

test('access: private mode serves a pass only once the tracker app has confirmed it', async () => {
  clearAccessCache();
  const app = tracker({ [GOOD]: NOW + 10 * 60_000 });
  const opts = { env: ENV, fetchImpl: app.fetchImpl, now: NOW };

  const none = await checkAccess(req(), opts);
  assert.deepEqual([none.ok, none.status, none.error], [false, 401, 'signed_out']);
  const junk = await checkAccess(req('not a pass'), opts);
  assert.deepEqual([junk.ok, junk.status], [false, 401]);
  assert.equal(app.calls.length, 0, 'nothing shaped like a pass, nothing to ask');

  assert.deepEqual(await checkAccess(req(GOOD), opts), { ok: true, mode: 'tracker' });
  assert.equal(app.calls.length, 1);
  const { url, init } = app.calls[0];
  assert.equal(url, `${ENV.TRACKER_ORIGIN}${CHECK_PATH}`, 'the question goes to the tracker app named in the settings, nowhere else');
  assert.equal(init.method, 'POST');
  assert.deepEqual(JSON.parse(init.body), { pass: GOOD });
  assert.equal(init.redirect, 'error', 'a redirect is not an answer');
  assert.ok(!url.includes(GOOD), 'the pass is not put in the address');

  await checkAccess(req(GOOD), opts);
  assert.equal(app.calls.length, 1, 'a confirmed pass is remembered for a few minutes');

  const other = await checkAccess(req(OTHER), opts);
  assert.deepEqual([other.ok, other.status, other.error], [false, 401, 'signed_out'], 'a pass the tracker app did not make');
  assert.equal(app.calls.length, 2);
  await checkAccess(req(OTHER), opts);
  assert.equal(app.calls.length, 2, 'a refusal is remembered briefly too');
});

test('access: a pass is never trusted past its own end', async () => {
  clearAccessCache();
  const ends = NOW + 2 * 60_000;
  const app = tracker({ [GOOD]: ends });
  assert.equal((await checkAccess(req(GOOD), { env: ENV, fetchImpl: app.fetchImpl, now: NOW })).ok, true);
  assert.equal((await checkAccess(req(GOOD), { env: ENV, fetchImpl: app.fetchImpl, now: ends - 1 })).ok, true);
  assert.equal(app.calls.length, 1, 'still remembered just before the end');
  // After its end the pass is asked about again, and the tracker app (whose clock decides) says no.
  const late = await checkAccess(req(GOOD), { env: ENV, fetchImpl: tracker({}).fetchImpl, now: ends + 1 });
  assert.deepEqual([late.ok, late.status], [false, 401]);

  // An answer that says yes but gives no end, or an end already past, is not a yes.
  for (const body of ['{"ok":true}', `{"ok":true,"exp":${NOW - 1}}`, '{"ok":"true","exp":9999999999999}', 'true', '<html>ok</html>']) {
    clearAccessCache();
    const odd = await checkAccess(req(GOOD), { env: ENV, fetchImpl: tracker({}, { status: 200, body }).fetchImpl, now: NOW });
    assert.deepEqual([odd.ok, odd.status], [false, 401], `answer ${body}`);
  }
});

test('access: a tracker app that is down, missing the check, or misnamed is never read as a yes', async () => {
  for (const status of [500, 502, 503, 429, 404, 405]) {
    clearAccessCache();
    const app = tracker({ [GOOD]: NOW + 60_000 }, { status });
    const r = await checkAccess(req(GOOD), { env: ENV, fetchImpl: app.fetchImpl, now: NOW });
    assert.deepEqual([r.ok, r.status, r.error], [false, 503, 'unavailable'], `status ${status}`);
    const again = await checkAccess(req(GOOD), { env: ENV, fetchImpl: tracker({ [GOOD]: NOW + 60_000 }).fetchImpl, now: NOW });
    assert.equal(again.ok, true, 'and it is not remembered: the next request asks again');
  }
  clearAccessCache();
  const thrown = await checkAccess(req(GOOD), { env: ENV, fetchImpl: async () => { throw new Error('network'); }, now: NOW });
  assert.deepEqual([thrown.status, thrown.error], [503, 'unavailable']);
  const broken = await checkAccess(req(GOOD), { env: { TRACKER_ORIGIN: 'tracker.netlify.app' }, fetchImpl: tracker({ [GOOD]: NOW + 60_000 }).fetchImpl, now: NOW });
  assert.deepEqual([broken.ok, broken.status, broken.error], [false, 503, 'misconfigured'], 'a malformed setting never falls back to open');
});
