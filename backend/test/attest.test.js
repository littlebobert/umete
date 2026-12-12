import assert from 'node:assert/strict';
import test from 'node:test';
import { base64ToBytes } from '../src/asn1.js';
import { sha256, verifyAttestation } from '../src/attest.js';
import worker, { handleRequest } from '../src/index.js';
import { APPLE_SAMPLE } from './apple-sample.js';
import { APP_ID, ROOT_PEM, attest, utf8 } from './attest-fixture.js';
import { createTestDatabase } from './sqlite-d1.js';

async function verify(made, challenge, overrides = {}) {
  return verifyAttestation({
    attestation: base64ToBytes(made.attestation), keyId: base64ToBytes(made.keyId),
    clientDataHash: await sha256(utf8(challenge)), appId: APP_ID, rootPEM: ROOT_PEM, ...overrides,
  });
}

test("accepts Apple's published sample against Apple's real root", async () => {
  const sample = {
    attestation: base64ToBytes(APPLE_SAMPLE.attestation), keyId: base64ToBytes(APPLE_SAMPLE.keyId),
    clientDataHash: utf8(APPLE_SAMPLE.challenge), appId: APPLE_SAMPLE.appId, categories: [APPLE_SAMPLE.category], now: APPLE_SAMPLE.now,
  };
  await verifyAttestation(sample);
  await assert.rejects(verifyAttestation({ ...sample, now: new Date('2026-05-01T00:00:00Z') }), /expired/);
  await assert.rejects(verifyAttestation({ ...sample, appId: APP_ID }), /app identifier/);
  await assert.rejects(verifyAttestation({ ...sample, clientDataHash: utf8('another_server_challenge') }), /nonce/);
  await assert.rejects(verifyAttestation({ ...sample, categories: undefined }), /distribution/, 'a system executable is not our app');
  // In the leaf, the intermediate, and (from the end) the authenticator data. The receipt
  // between them isn't checked: it is only for asking Apple about fraud later.
  for (const at of [400, 1400, -20]) {
    const attestation = base64ToBytes(APPLE_SAMPLE.attestation);
    attestation[at < 0 ? attestation.length + at : at] ^= 1;
    await assert.rejects(verifyAttestation({ ...sample, attestation }), `a flipped bit at ${at}`);
  }
});

test('accepts TestFlight, App Store, and older systems that say nothing of either', async () => {
  for (const category of [2, 4, null]) await verify(await attest('c', { category }), 'c');
});

test('rejects anything wrong with an attestation', async () => {
  const good = await attest('c');
  const other = await attest('c');
  await assert.rejects(verify(good, 'another challenge'), /nonce/);
  await assert.rejects(verify({ ...good, keyId: other.keyId }, 'c'), /key identifier/);
  await assert.rejects(verify(good, 'c', { rootPEM: undefined }), /chain does not verify/, "not signed by Apple's root");
  await assert.rejects(verify(await attest('c', { appId: 'XDWKSAH7W3.com.example.other' }), 'c'), /app identifier/);
  await assert.rejects(verify(await attest('c', { counter: 1 }), 'c'), /counter/);
  await assert.rejects(verify(await attest('c', { category: 10 }), 'c'), /distribution/);
  await assert.rejects(verify({ ...good, attestation: 'AAAA' }, 'c'));
});

test('a leaf certificate cannot vouch for another one', async () => {
  const real = await attest('c');
  const forged = await attest('c', { signer: real.name, extraChain: [real.name] });
  await assert.rejects(verify(forged, 'c'), /chain missing/);
  await assert.rejects(verify(await attest('c', { signer: real.name }), 'c'), /does not verify/);
});

test('development builds count only when the server allows them', async () => {
  const made = await attest('c', { environment: 'appattestdevelop', category: 3 });
  await assert.rejects(verify(made, 'c'), /environment/);
  await verify(made, 'c', { allowDevelopment: true });
  await assert.rejects(verify(await attest('c', { category: 3 }), 'c'), /distribution/, 'the production environment, but signed for development');
});

// MARK: The endpoints

// A little ahead, so certificates made while the tests run are already valid.
const NOW = new Date(Date.now() + 60_000);
const answering = async () => Response.json({ answers: [] });
const deps = (overrides = {}) => ({ fetch: answering, now: () => NOW, attestRootPEM: ROOT_PEM, ...overrides });

function environment(overrides = {}) {
  const { database, d1 } = createTestDatabase();
  return {
    database,
    env: { DB: d1, HASH_SALT: 'test-salt', OPENAI_API_KEY: 'sk-test', ATTEST_APP_ID: APP_ID, ...overrides },
  };
}

function request(path, body, { ip = '203.0.113.10', token } = {}) {
  return new Request(`https://api.umete.jp${path}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'CF-Connecting-IP': ip, ...(token ? { Authorization: `Bearer ${token}` } : {}) },
    body: JSON.stringify(body),
  });
}

async function challengeFrom(env, options) {
  return (await (await handleRequest(request('/v1/attest/challenge', {}), env, deps(options))).json()).challenge;
}

async function register(env, options = {}) {
  const challenge = await challengeFrom(env);
  const made = await attest(challenge, options);
  return handleRequest(request('/v1/attest/register', { challenge, ...made }), env, deps());
}

let devices = 0;
function decide(env, { token, ip, options } = {}) {
  devices += 1;
  return handleRequest(request('/v1/decisions', {
    device: `00000000-0000-0000-0000-${String(devices).padStart(12, '0')}`,
    input: 'A web form.',
    questions: [{ type: 'choice', name: 'field-0', instructions: 'Which?', choices: [{ value: 'none', description: 'None.' }, { value: 'a', description: 'A.' }] }],
  }, { token, ip }), env, deps(options));
}

test('an iPhone and its Mac share one verified quota', async () => {
  const { env } = environment({ DAILY_VERIFIED_LIMIT: '3' });
  const { token, companionToken, expires } = await (await register(env)).json();
  assert.notEqual(token, companionToken);
  assert.ok(expires > NOW.getTime() / 1000 + 179 * 86_400);

  const first = await decide(env, { token });
  assert.equal(first.status, 200);
  assert.equal(first.headers.get('X-Umete-Tier'), 'verified');
  assert.equal(first.headers.get('X-Umete-Remaining'), '2');
  assert.equal((await decide(env, { token: companionToken, ip: '198.51.100.7' })).headers.get('X-Umete-Remaining'), '1');
  await decide(env, { token });
  const limited = await decide(env, { token: companionToken });
  assert.equal(limited.status, 429, 'new device IDs do not reset a verified quota');
  assert.equal(limited.headers.get('X-Umete-Tier'), 'verified');
});

test('using up the unverified pool leaves verified people alone', async () => {
  const { env, database } = environment({ DAILY_UNVERIFIED_LIMIT: '2', DAILY_IP_LIMIT: '100', DAILY_GLOBAL_LIMIT: '10' });
  const { token } = await (await register(env)).json();
  for (let n = 0; n < 2; n += 1) assert.equal((await decide(env)).status, 200);
  for (let n = 0; n < 20; n += 1) {
    const refused = await decide(env);
    assert.equal(refused.status, 429);
    assert.equal((await refused.json()).error, 'service_busy');
  }
  assert.equal(database.prepare("SELECT count FROM usage WHERE subject = 'global'").get().count, 2, 'refused requests do not use up the global limit');
  assert.equal((await decide(env, { token })).status, 200);
});

test('one network being over its limit does not stop a verified phone on it', async () => {
  const { env } = environment({ DAILY_IP_LIMIT: '1' });
  const { token } = await (await register(env)).json();
  await decide(env);
  assert.equal((await decide(env)).status, 429);
  assert.equal((await decide(env, { token })).status, 200);
});

test('an unknown, revoked or expired token is served as unverified', async () => {
  const { env, database } = environment();
  const { token } = await (await register(env)).json();
  const tier = async (options) => {
    const response = await decide(env, options);
    assert.equal(response.status, 200);
    return response.headers.get('X-Umete-Tier');
  };
  assert.equal(await tier({ token: 'A'.repeat(43) }), 'unverified');
  assert.equal(await tier({ token: 'not a token' }), 'unverified');
  assert.equal(await tier({ token, options: { now: () => new Date(NOW.getTime() + 181 * 86_400_000) } }), 'unverified');
  assert.equal(await tier({ token }), 'verified');
  database.prepare('DELETE FROM tokens').run();
  assert.equal(await tier({ token }), 'unverified');
});

test('a challenge works once, and only for five minutes', async () => {
  const { env } = environment();
  const challenge = await challengeFrom(env);
  const body = { challenge, ...(await attest(challenge)) };
  assert.equal((await handleRequest(request('/v1/attest/register', body), env, deps())).status, 200);
  const replay = await handleRequest(request('/v1/attest/register', body), env, deps());
  assert.equal(replay.status, 401);
  assert.equal((await replay.json()).error, 'invalid_challenge');

  const late = await challengeFrom(env, { now: () => new Date(NOW.getTime() - 301_000) });
  assert.equal((await handleRequest(request('/v1/attest/register', { challenge: late, ...(await attest(late)) }), env, deps())).status, 401);
  assert.equal((await handleRequest(request('/v1/attest/register', { challenge: 'made-up', ...(await attest('made-up')) }), env, deps())).status, 401);
});

test('a rejected attestation issues nothing', async () => {
  const { env, database } = environment();
  const response = await register(env, { appId: 'XDWKSAH7W3.com.example.other' });
  assert.equal(response.status, 401);
  assert.equal((await response.json()).error, 'attestation_rejected');
  assert.equal(database.prepare('SELECT COUNT(*) AS n FROM tokens').get().n, 0);
  for (const body of [{}, null, { challenge: 'x', keyId: 'y' }]) {
    assert.equal((await handleRequest(request('/v1/attest/register', body), env, deps())).status, 400);
  }
});

test('limits how many devices one network can register', async () => {
  const { env } = environment({ DAILY_ATTEST_IP_LIMIT: '1' });
  assert.equal((await register(env)).status, 200);
  assert.equal((await register(env)).status, 429);
});

test('stores only hashes of tokens, and the cron clears what has expired', async () => {
  const { env, database } = environment();
  const { token, companionToken } = await (await register(env)).json();
  const rows = database.prepare('SELECT * FROM tokens ORDER BY kind').all();
  assert.deepEqual(rows.map((row) => row.kind), ['companion', 'phone']);
  assert.equal(rows[0].grant_id, rows[1].grant_id);
  for (const secret of [token, companionToken]) assert.ok(!JSON.stringify(rows).includes(secret));

  database.prepare("INSERT INTO tokens VALUES ('old', 'old', 'phone', 1)").run();
  database.prepare("INSERT INTO challenges VALUES ('old', 1)").run();
  await worker.scheduled({}, env);
  assert.equal(database.prepare('SELECT COUNT(*) AS n FROM tokens').get().n, 2);
  assert.equal(database.prepare('SELECT COUNT(*) AS n FROM challenges').get().n, 0);
});
