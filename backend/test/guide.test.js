import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import test from 'node:test';
import { handleRequest } from '../src/index.js';
import { MAX_SEALED_BYTES } from '../src/guide.js';
import { createTestDatabase } from './sqlite-d1.js';

const ROUTER = 'https://router-0.tinfoil.sh';
const NOW = () => new Date('2026-12-25T15:00:00Z');
const TOKEN = 't'.repeat(43);
// Nothing this server could parse.
const SEALED = Uint8Array.from([0, 1, 2, 250, 251, 252, 13, 10, 0, 255]);

function createEnvironment(overrides = {}) {
  const { database, d1 } = createTestDatabase();
  const env = { DB: d1, HASH_SALT: 'test-salt', TINFOIL_API_KEY: 'tinfoil-key', ...overrides };
  const tokenHash = createHash('sha256').update(`test-salt|token:${TOKEN}`).digest('hex').slice(0, 32);
  database.prepare('INSERT INTO tokens (token_hash, grant_id, kind, expires_at) VALUES (?, ?, ?, ?)').run(tokenHash, 'grant-1', 'phone', 4_000_000_000);
  return { env, database, counts: () => Object.fromEntries(database.prepare('SELECT subject, count FROM usage').all().map((row) => [row.subject.replace(/:[0-9a-f]{32}$/, ''), row.count])) };
}

function sealed({ headers = {}, body = SEALED, ip = '203.0.113.10' } = {}) {
  const all = { 'Content-Type': 'application/octet-stream', 'Ehbp-Encapsulated-Key': 'abc123', 'X-Tinfoil-Enclave-Url': ROUTER, Authorization: `Bearer ${TOKEN}`, 'CF-Connecting-IP': ip, ...headers };
  return new Request('https://api.umete.jp/v1/guide/proxy/v1/chat/completions', {
    method: 'POST', headers: Object.fromEntries(Object.entries(all).filter(([, value]) => value !== null)), body,
  });
}

function tinfoil(status = 200, headers = { 'Content-Type': 'application/octet-stream', 'Ehbp-Response-Nonce': 'nonce-1' }) {
  const calls = [];
  return { calls, fetch: async (url, init) => { calls.push({ url: String(url), init }); return new Response(Uint8Array.from([9, 8, 200]), { status, headers }); } };
}

test('passes sealed bytes on untouched, with the Tinfoil key in place of the token', async () => {
  const { env } = createEnvironment();
  const { calls, fetch } = tinfoil();
  const response = await handleRequest(sealed(), env, { fetch, now: NOW });
  assert.equal(response.status, 200);
  assert.deepEqual(new Uint8Array(await response.arrayBuffer()), Uint8Array.from([9, 8, 200]));
  assert.equal(response.headers.get('Ehbp-Response-Nonce'), 'nonce-1');
  assert.equal(response.headers.get('X-Umete-Tier'), 'verified');
  assert.equal(response.headers.get('X-Umete-Remaining'), '149');
  assert.equal(calls[0].url, `${ROUTER}/v1/chat/completions`);
  assert.deepEqual(new Uint8Array(calls[0].init.body), SEALED);
  assert.deepEqual(calls[0].init.headers, { Authorization: 'Bearer tinfoil-key', 'content-type': 'application/octet-stream', 'ehbp-encapsulated-key': 'abc123' });
});

test('sends the key only to Tinfoil’s routers', async () => {
  const { env, counts } = createEnvironment();
  const { calls, fetch } = tinfoil();
  for (const enclave of [null, 'not a url', 'https://example.com', 'http://router-0.tinfoil.sh', 'https://router-0.tinfoil.sh.example.com', 'https://evil.tinfoil.sh', 'https://router-0.tinfoil.sh:8443', 'https://router-0.tinfoil.sh@example.com']) {
    const response = await handleRequest(sealed({ headers: { 'X-Tinfoil-Enclave-Url': enclave } }), env, { fetch, now: NOW });
    assert.equal(response.status, 400, String(enclave));
    assert.equal(response.headers.get('X-Umete-Error'), 'invalid_request');
  }
  assert.equal(calls.length, 0);
  assert.deepEqual(counts(), {});
  await handleRequest(sealed({ headers: { 'X-Tinfoil-Enclave-Url': 'https://inference.tinfoil.sh/v1/embeddings?x=1' } }), env, { fetch, now: NOW });
  assert.equal(calls[0].url, 'https://inference.tinfoil.sh/v1/chat/completions');
});

test('refuses what isn’t sealed, is empty or too large, before counting it', async () => {
  const { env, counts } = createEnvironment();
  const { calls, fetch } = tinfoil();
  const cases = [
    [sealed({ headers: { 'Ehbp-Encapsulated-Key': null } }), 400],
    [sealed({ body: new Uint8Array(0) }), 400],
    [sealed({ body: new Uint8Array(MAX_SEALED_BYTES + 1) }), 413],
  ];
  for (const [request, status] of cases) assert.equal((await handleRequest(request, env, { fetch, now: NOW })).status, status);
  assert.equal(calls.length, 0);
  assert.deepEqual(counts(), {});
});

test('is only for verified devices', async () => {
  const { env, counts } = createEnvironment();
  const { calls, fetch } = tinfoil();
  for (const Authorization of [null, 'Bearer short', `Bearer ${'x'.repeat(43)}`]) {
    const response = await handleRequest(sealed({ headers: { Authorization } }), env, { fetch, now: NOW });
    assert.equal(response.status, 401);
    assert.equal(response.headers.get('X-Umete-Error'), 'verification_required');
    assert.equal(response.headers.get('X-Umete-Tier'), 'unverified');
  }
  const expired = await handleRequest(sealed(), env, { fetch, now: () => new Date('2100-01-01T00:00:00Z') });
  assert.equal(expired.status, 401);
  assert.equal(calls.length, 0);
  assert.deepEqual(counts(), {});
});

test('has daily limits of its own, for one person and for everyone', async () => {
  const { env, counts } = createEnvironment({ DAILY_GUIDE_LIMIT: '2' });
  const { calls, fetch } = tinfoil();
  const send = (environment = env) => handleRequest(sealed(), environment, { fetch, now: NOW });
  assert.equal((await send()).status, 200);
  assert.equal((await send()).headers.get('X-Umete-Remaining'), '0');
  const over = await send();
  assert.equal(over.status, 429);
  assert.equal(over.headers.get('X-Umete-Error'), 'daily_limit_reached');
  assert.equal(over.headers.get('Retry-After'), String(9 * 3600));
  assert.equal(calls.length, 2);
  assert.deepEqual(counts(), { 'guide:grant-1': 3, 'guide-global': 2 });
  const busy = createEnvironment({ DAILY_GUIDE_GLOBAL_LIMIT: '1' }).env;
  assert.equal((await send(busy)).status, 200);
  assert.equal((await send(busy)).headers.get('X-Umete-Error'), 'service_busy');
});

test('passes on attestations, from Tinfoil only', async () => {
  const { env } = createEnvironment();
  const { calls, fetch } = tinfoil(200, { 'Content-Type': 'application/json', 'Tinfoil-Router-Host': 'router-0.tinfoil.sh' });
  const get = (path) => handleRequest(new Request(`https://api.umete.jp/v1/guide/${path}`), env, { fetch, now: NOW });
  const router = await get('router-attestation?nonce=ab12');
  assert.equal(router.headers.get('Tinfoil-Router-Host'), 'router-0.tinfoil.sh');
  assert.equal((await get('.well-known/tinfoil-attestation?nonce=ab12&enclave=router-0.tinfoil.sh')).status, 200);
  assert.deepEqual(calls.map((call) => call.url), ['https://atc.tinfoil.sh/router-attestation?nonce=ab12', 'https://router-0.tinfoil.sh/.well-known/tinfoil-attestation?nonce=ab12']);
  assert.equal((await get('.well-known/tinfoil-attestation?nonce=ab12&enclave=example.com')).status, 400);
  assert.equal((await get('.well-known/tinfoil-attestation?nonce=../x&enclave=router-0.tinfoil.sh')).status, 400);
  assert.equal(calls.length, 2);
});

test('says when Tinfoil can’t be reached or refuses the server, and hides why', async () => {
  const { env } = createEnvironment();
  const down = await handleRequest(sealed(), env, { fetch: async () => { throw new Error('no'); }, now: NOW });
  assert.equal(down.status, 504);
  for (const status of [401, 402, 429]) {
    const refused = await handleRequest(sealed(), env, { fetch: tinfoil(status).fetch, now: NOW });
    assert.equal(refused.status, 502);
    assert.equal(refused.headers.get('X-Umete-Error'), 'upstream_error');
  }
  const { TINFOIL_API_KEY, ...unset } = env;
  assert.equal((await handleRequest(sealed(), unset, { fetch: tinfoil().fetch, now: NOW })).status, 500);
  const flood = await handleRequest(sealed(), { ...env, GUIDE_LIMITER: { limit: async () => ({ success: false }) } }, { fetch: tinfoil().fetch, now: NOW });
  assert.equal(flood.headers.get('X-Umete-Error'), 'rate_limited');
});
