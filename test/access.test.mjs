import { test } from 'node:test';
import assert from 'node:assert/strict';
import { accessConfig, mayOpenStockMarket, parentAllowed, tokenSubject, checkAccess, clearAccessCache } from '../src/lib/access.mjs';

const b64 = (o) => Buffer.from(JSON.stringify(o)).toString('base64url');
const NOW = Date.parse('2026-12-03T08:00:00Z');
// Shaped like a Firebase ID token. The signature is junk: in these tests the "database" below stands in for Google.
const token = (uid, { exp = NOW / 1000 + 3000 } = {}) => `${b64({ alg: 'RS256', kid: 'k' })}.${b64({ user_id: uid, sub: uid, exp, aud: 'demo' })}.${'s'.repeat(120)}`;
const ENV = { TRACKER_ROLES_URL: 'https://db.example.firebasedatabase.app/roles', TRACKER_ORIGIN: 'https://tracker.netlify.app' };
const req = (t) => new Request('https://site.example/api/data/x.json', { headers: t ? { authorization: `Bearer ${t}` } : {} });

function database(records, { status = 200 } = {}) {
  const calls = [];
  const fetchImpl = async (url) => {
    calls.push(String(url));
    if (status !== 200) return new Response('{"error":"Permission denied"}', { status });
    const uid = new URL(url).pathname.split('/').pop().replace('.json', '');
    return new Response(JSON.stringify(records[uid] ?? null), { status: 200 });
  };
  return { fetchImpl, calls };
}

test('access: open unless both settings are present and well formed', () => {
  assert.deepEqual(accessConfig({}), { mode: 'open' });
  assert.equal(accessConfig(ENV).mode, 'tracker');
  assert.equal(accessConfig({ TRACKER_ROLES_URL: ENV.TRACKER_ROLES_URL }).mode, 'closed', 'half configured fails closed');
  assert.equal(accessConfig({ ...ENV, TRACKER_ROLES_URL: 'http://db.example/roles' }).mode, 'closed', 'plain http is refused');
  assert.equal(accessConfig({ ...ENV, TRACKER_ORIGIN: 'https://tracker.netlify.app/path' }).mode, 'closed');
  assert.equal(accessConfig({ ...ENV, TRACKER_ORIGIN: 'http://localhost:8900' }).mode, 'tracker', 'localhost is allowed for trying it out');
  assert.equal(accessConfig({ ...ENV, TRACKER_ROLES_URL: `${ENV.TRACKER_ROLES_URL}/` }).rolesUrl, ENV.TRACKER_ROLES_URL);
});

test('access: who may open the section', () => {
  assert.equal(mayOpenStockMarket({ role: 'owner' }), true);
  assert.equal(mayOpenStockMarket({ role: 'owner', stockMarket: false }), true, 'the owner cannot be locked out');
  assert.equal(mayOpenStockMarket({ role: 'admin' }), true);
  assert.equal(mayOpenStockMarket({ role: 'admin', stockMarket: false }), false);
  assert.equal(mayOpenStockMarket({ role: 'manager' }), false);
  assert.equal(mayOpenStockMarket({ role: 'viewer', stockMarket: true }), true);
  assert.equal(mayOpenStockMarket({ role: 'viewer', stockMarket: 'yes' }), false, 'only a real true counts');
  assert.equal(mayOpenStockMarket(null), false);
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

test('access: reading the user id out of a token', () => {
  assert.equal(tokenSubject(token('abc123'), NOW), 'abc123');
  assert.equal(tokenSubject(token('abc123', { exp: NOW / 1000 - 3600 }), NOW), null, 'expired');
  assert.equal(tokenSubject('not-a-token', NOW), null);
  assert.equal(tokenSubject(token('../roles'), NOW), null, 'an id that could change the path is refused');
  assert.equal(tokenSubject(`${'a'.repeat(60)}.${'b'.repeat(60)}.${'c'.repeat(60)}`, NOW), null, 'three parts that are not JSON');
});

test('access: open mode needs no sign-in and asks nobody', async () => {
  const db = database({});
  assert.deepEqual(await checkAccess(req(), { env: {}, fetchImpl: db.fetchImpl, now: NOW }), { ok: true, mode: 'open' });
  assert.equal(db.calls.length, 0);
});

test('access: private mode checks the sign-in against the person\'s own access record', async () => {
  clearAccessCache();
  const db = database({ owner1: { role: 'owner' }, clerk1: { role: 'viewer' }, friend1: { role: 'viewer', stockMarket: true } });
  const opts = { env: ENV, fetchImpl: db.fetchImpl, now: NOW };

  const none = await checkAccess(req(), opts);
  assert.deepEqual([none.ok, none.status, none.error], [false, 401, 'signed_out']);
  assert.equal(db.calls.length, 0, 'no token, nothing to check');

  const t = token('owner1');
  assert.deepEqual(await checkAccess(req(t), opts), { ok: true, mode: 'tracker', uid: 'owner1' });
  assert.equal(db.calls.length, 1);
  assert.ok(db.calls[0].startsWith(`${ENV.TRACKER_ROLES_URL}/owner1.json?auth=`), 'the record is read as that person');
  await checkAccess(req(t), opts);
  assert.equal(db.calls.length, 1, 'a confirmed sign-in is remembered for a few minutes');

  const clerk = await checkAccess(req(token('clerk1')), opts);
  assert.deepEqual([clerk.ok, clerk.status, clerk.error], [false, 403, 'forbidden']);
  assert.equal((await checkAccess(req(token('friend1')), opts)).ok, true);
  const stranger = await checkAccess(req(token('nobody9')), opts);
  assert.equal(stranger.status, 403, 'a valid sign-in with no access record gets nothing');
});

test('access: a token the database refuses, a database that is down, and broken settings', async () => {
  clearAccessCache();
  const refused = await checkAccess(req(token('owner1')), { env: ENV, fetchImpl: database({}, { status: 401 }).fetchImpl, now: NOW });
  assert.deepEqual([refused.status, refused.error], [401, 'signed_out']);
  clearAccessCache();
  const down = await checkAccess(req(token('owner1')), { env: ENV, fetchImpl: database({}, { status: 503 }).fetchImpl, now: NOW });
  assert.deepEqual([down.status, down.error], [503, 'unavailable']);
  const thrown = await checkAccess(req(token('owner2')), { env: ENV, fetchImpl: async () => { throw new Error('network'); }, now: NOW });
  assert.equal(thrown.status, 503);
  const broken = await checkAccess(req(token('owner1')), { env: { TRACKER_ORIGIN: ENV.TRACKER_ORIGIN }, fetchImpl: database({ owner1: { role: 'owner' } }).fetchImpl, now: NOW });
  assert.deepEqual([broken.ok, broken.status, broken.error], [false, 503, 'misconfigured'], 'half-configured settings never fall back to open');
});
