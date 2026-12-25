// Umete API: a small proxy that lets the app use OpenAI's Decisions API for
// field mapping without each user bringing an API key.
//
// Privacy: requests carry only sanitized field descriptions (labels, names,
// autocomplete hints), never saved answers or values typed into a form. The
// worker never logs or stores request content. The state it keeps is a per-day
// request count keyed by a salted hash of the device ID or IP address, and salted
// hashes of the tokens it has issued. "Do it for me" requests are sealed: see guide.js.
//
// Abuse: the device ID is whatever the client says, so on its own it stops nobody.
// An iPhone can prove with App Attest that it is a real device running Umete, and
// gets tokens for itself and for the Mac it shares with. Requests with a token have
// their own quota; everyone else shares a capped pool, so a script making up device
// IDs can use up that pool but not the matching verified people rely on.

import { verifyAttestation } from './attest.js';
import { base64ToBytes, bytesToBase64URL } from './asn1.js';
import { relayEnclaveAttestation, relayRouterAttestation, relaySealedRequest } from './guide.js';
import { HttpError, JSON_HEADERS } from './http.js';

const DECISIONS_URL = 'https://api.openai.com/v1/decisions';
const MAX_BODY_BYTES = 128 * 1024;
const MAX_INPUT_CHARS = 8_000;
const MAX_QUESTIONS = 10;
const MIN_CHOICES = 2;
const MAX_CHOICES = 31;
const MAX_INSTRUCTIONS_CHARS = 600;
const MAX_DESCRIPTION_CHARS = 300;
const IDENTIFIER = /^[A-Za-z0-9_-]{1,64}$/;
const DEVICE_ID = /^[A-Za-z0-9-]{16,64}$/;
const UPSTREAM_TIMEOUT_MS = 20_000;
const TOKEN = /^[A-Za-z0-9_-]{43}$/;
const CHALLENGE_LIFETIME_S = 5 * 60;
const TOKEN_LIFETIME_S = 180 * 86_400;
const MAX_ATTESTATION_CHARS = 32 * 1024;

function json(data, status = 200, headers = {}) {
  return new Response(JSON.stringify(data), { status, headers: { ...JSON_HEADERS, ...headers } });
}

function limit(env, name, fallback) {
  const value = Number(env[name]);
  return Number.isFinite(value) && value > 0 ? value : fallback;
}

function utcDay(now) {
  return now.toISOString().slice(0, 10);
}

function secondsUntilNextUtcDay(now) {
  const next = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() + 1);
  return Math.max(1, Math.ceil((next - now.getTime()) / 1000));
}

function unixSeconds(date) {
  return Math.floor(date.getTime() / 1000);
}

function randomToken() {
  return bytesToBase64URL(crypto.getRandomValues(new Uint8Array(32)));
}

async function hash(salt, value) {
  if (!salt) throw new Error('HASH_SALT is not configured.');
  const bytes = new TextEncoder().encode(`${salt}|${value}`);
  const digest = await crypto.subtle.digest('SHA-256', bytes);
  return [...new Uint8Array(digest)].slice(0, 16).map((byte) => byte.toString(16).padStart(2, '0')).join('');
}

function text(value, field, maximum) {
  if (typeof value !== 'string' || !value.trim()) throw new HttpError(400, 'invalid_request', `${field} must be a non-empty string.`);
  if (value.length > maximum) throw new HttpError(400, 'invalid_request', `${field} is too long.`);
  return value;
}

// Accept only the shape the app sends: choice questions over saved-answer IDs.
// This keeps the endpoint from being useful as a general-purpose model proxy.
export function validateDecisionRequest(body) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) throw new HttpError(400, 'invalid_request', 'Expected a JSON object.');
  const device = typeof body.device === 'string' ? body.device : '';
  if (!DEVICE_ID.test(device)) throw new HttpError(400, 'invalid_request', 'device is missing or malformed.');
  const input = text(body.input, 'input', MAX_INPUT_CHARS);
  if (!Array.isArray(body.questions) || body.questions.length === 0 || body.questions.length > MAX_QUESTIONS) {
    throw new HttpError(400, 'invalid_request', `questions must contain 1 to ${MAX_QUESTIONS} entries.`);
  }
  const names = new Set();
  const questions = body.questions.map((question, index) => {
    if (!question || question.type !== 'choice') throw new HttpError(400, 'invalid_request', `questions[${index}] must be a choice question.`);
    if (!IDENTIFIER.test(String(question.name || ''))) throw new HttpError(400, 'invalid_request', `questions[${index}].name is malformed.`);
    if (names.has(question.name)) throw new HttpError(400, 'invalid_request', 'Question names must be unique.');
    names.add(question.name);
    const instructions = text(question.instructions, `questions[${index}].instructions`, MAX_INSTRUCTIONS_CHARS);
    if (!Array.isArray(question.choices) || question.choices.length < MIN_CHOICES || question.choices.length > MAX_CHOICES) {
      throw new HttpError(400, 'invalid_request', `questions[${index}].choices must contain ${MIN_CHOICES} to ${MAX_CHOICES} entries.`);
    }
    const values = new Set();
    const choices = question.choices.map((choice, choiceIndex) => {
      const value = String(choice?.value || '');
      if (!IDENTIFIER.test(value) || values.has(value)) {
        throw new HttpError(400, 'invalid_request', `questions[${index}].choices[${choiceIndex}].value is malformed or repeated.`);
      }
      values.add(value);
      return { value, description: text(choice.description, `questions[${index}].choices[${choiceIndex}].description`, MAX_DESCRIPTION_CHARS) };
    });
    return { type: 'choice', name: question.name, instructions, choices };
  });
  return { device, input, questions };
}

async function increment(db, day, subject) {
  const row = await db.prepare(`
    INSERT INTO usage (day, subject, count) VALUES (?, ?, 1)
    ON CONFLICT (day, subject) DO UPDATE SET count = count + 1
    RETURNING count
  `).bind(day, subject).first();
  return Number(row?.count || 0);
}

function clientIP(request) {
  return request.headers.get('CF-Connecting-IP') || 'unknown';
}

async function enforceBurstLimit(env, key, limiter = env.BURST_LIMITER) {
  if (!limiter) return;
  const result = await limiter.limit({ key });
  if (!result.success) throw new HttpError(429, 'rate_limited', 'Too many requests. Try again in a minute.', { 'Retry-After': '60' });
}

// The grant behind a request's token, or null when it has none the server knows.
// An unknown token is not an error: the request is served as an unverified one.
async function verifiedGrant(env, request, now) {
  const token = /^Bearer (.+)$/.exec(request.headers.get('Authorization') || '')?.[1] || '';
  if (!TOKEN.test(token)) return null;
  const row = await env.DB.prepare('SELECT grant_id FROM tokens WHERE token_hash = ? AND expires_at > ?')
    .bind(await hash(env.HASH_SALT, `token:${token}`), unixSeconds(now)).first();
  return row?.grant_id || null;
}

async function enforceQuotas(env, request, device, grant, now) {
  const ip = clientIP(request);
  await enforceBurstLimit(env, grant ? `grant:${grant}` : ip);
  const day = utcDay(now);
  const headers = { 'Retry-After': String(secondsUntilNextUtcDay(now)), ...tierHeader(grant) };
  const atCapacity = () => new HttpError(429, 'service_busy', 'Free AI matching is at capacity for today. Local matching still works.', headers);

  const ownLimit = grant ? limit(env, 'DAILY_VERIFIED_LIMIT', 120) : limit(env, 'DAILY_DEVICE_LIMIT', 60);
  const ownCount = await increment(env.DB, day, grant ? `grant:${grant}` : `device:${await hash(env.HASH_SALT, device)}`);
  if (ownCount > ownLimit) {
    throw new HttpError(429, 'daily_limit_reached', "You've used today's free AI matching. It resets at midnight UTC.", headers);
  }
  if (!grant) {
    const ipCount = await increment(env.DB, day, `ip:${await hash(env.HASH_SALT, ip)}`);
    if (ipCount > limit(env, 'DAILY_IP_LIMIT', 300)) {
      throw new HttpError(429, 'daily_limit_reached', "This network has used today's free AI matching. It resets at midnight UTC.", headers);
    }
    // Checked before the global count, so requests turned away here don't use that up.
    if (await increment(env.DB, day, 'unverified') > limit(env, 'DAILY_UNVERIFIED_LIMIT', 10_000)) throw atCapacity();
  }
  if (await increment(env.DB, day, 'global') > limit(env, 'DAILY_GLOBAL_LIMIT', 20_000)) throw atCapacity();
  return { remaining: Math.max(0, ownLimit - ownCount) };
}

// "Do it for me" is only for iPhones that passed App Attest and the Macs they share
// with: what it asks is sealed, so the server couldn't tell a page from anything else
// someone might want a free model for. It reads one page per request and takes many for
// one errand, so it has counts of its own: using it up leaves field matching alone.
async function enforceGuideQuotas(env, request, now) {
  const grant = await verifiedGrant(env, request, now);
  if (!grant) throw new HttpError(401, 'verification_required', 'Open Umete on your iPhone or iPad once to use this.', tierHeader(null));
  await enforceBurstLimit(env, `guide:${grant}`, env.GUIDE_LIMITER);
  const day = utcDay(now);
  const headers = { 'Retry-After': String(secondsUntilNextUtcDay(now)), ...tierHeader(grant) };
  const ownLimit = limit(env, 'DAILY_GUIDE_LIMIT', 150);
  const ownCount = await increment(env.DB, day, `guide:${grant}`);
  if (ownCount > ownLimit) {
    throw new HttpError(429, 'daily_limit_reached', "You've used today's free page reading. It resets at midnight UTC.", headers);
  }
  if (await increment(env.DB, day, 'guide-global') > limit(env, 'DAILY_GUIDE_GLOBAL_LIMIT', 5_000)) {
    throw new HttpError(429, 'service_busy', 'Umete has reached its limit for today. Try again tomorrow.', headers);
  }
  return { 'X-Umete-Remaining': String(ownLimit - ownCount), ...tierHeader(grant) };
}

async function handleGuide(request, env, deps) {
  return relaySealedRequest(request, env, deps, () => enforceGuideQuotas(env, request, deps.now()));
}

// The app fetches these about once per launch, before it has anything to ask.
function attestationRoute(relay) {
  return async (request, env, deps) => {
    await enforceBurstLimit(env, `guide-attestation:${clientIP(request)}`, env.GUIDE_LIMITER);
    return relay(request, env, deps);
  };
}

// Tells the app whether its token counted, so it can replace one that no longer does.
function tierHeader(grant) {
  return { 'X-Umete-Tier': grant ? 'verified' : 'unverified' };
}

// Return only the fields the app reads, so upstream additions never leak through.
function sanitizeAnswers(upstream, questionNames) {
  const answers = Array.isArray(upstream?.answers) ? upstream.answers : [];
  return answers
    .filter((answer) => questionNames.has(answer?.name))
    .map((answer) => {
      if (answer.type !== 'choice') return { type: String(answer.type || 'unknown'), name: answer.name };
      return {
        type: 'choice',
        name: answer.name,
        choice: String(answer.choice || ''),
        confidence: typeof answer.confidence === 'number' ? answer.confidence : null,
        probabilities: (Array.isArray(answer.probabilities) ? answer.probabilities : [])
          .filter((entry) => typeof entry?.value === 'string' && typeof entry?.probability === 'number')
          .map((entry) => ({ value: entry.value, probability: entry.probability })),
      };
    });
}

async function readJSON(request) {
  if (!(request.headers.get('Content-Type') || '').toLowerCase().startsWith('application/json')) {
    throw new HttpError(415, 'invalid_request', 'Content-Type must be application/json.');
  }
  if (Number(request.headers.get('Content-Length') || 0) > MAX_BODY_BYTES) {
    throw new HttpError(413, 'invalid_request', 'Request body is too large.');
  }
  const raw = await request.text();
  if (raw.length > MAX_BODY_BYTES) throw new HttpError(413, 'invalid_request', 'Request body is too large.');
  try {
    return JSON.parse(raw);
  } catch {
    throw new HttpError(400, 'invalid_request', 'The request body must be valid JSON.');
  }
}

async function handleChallenge(request, env, deps) {
  await enforceBurstLimit(env, clientIP(request));
  const challenge = randomToken();
  await env.DB.prepare('INSERT INTO challenges (challenge, expires_at) VALUES (?, ?)')
    .bind(challenge, unixSeconds(deps.now()) + CHALLENGE_LIFETIME_S).run();
  return json({ challenge });
}

// Exchanges an App Attest attestation for two tokens: one the iPhone keeps, and one
// it shares with the person's Mac through iCloud Keychain.
async function handleRegister(request, env, deps) {
  await enforceBurstLimit(env, clientIP(request));
  const body = await readJSON(request);
  const challenge = text(body?.challenge, 'challenge', 64);
  const attestationText = text(body?.attestation, 'attestation', MAX_ATTESTATION_CHARS);
  const keyIdText = text(body?.keyId, 'keyId', 64);
  const now = deps.now();

  // Each registration is a fresh quota, so limit how many one network can make.
  const attempts = await increment(env.DB, utcDay(now), `attest-ip:${await hash(env.HASH_SALT, clientIP(request))}`);
  if (attempts > limit(env, 'DAILY_ATTEST_IP_LIMIT', 50)) {
    throw new HttpError(429, 'daily_limit_reached', 'Too many devices were verified from this network today.', { 'Retry-After': String(secondsUntilNextUtcDay(now)) });
  }

  // Deleting the challenge is what makes it, and so the attestation, good only once.
  const known = await env.DB.prepare('DELETE FROM challenges WHERE challenge = ? RETURNING expires_at').bind(challenge).first();
  if (!known || known.expires_at <= unixSeconds(now)) throw new HttpError(401, 'invalid_challenge', 'The challenge is unknown or expired.');

  try {
    await verifyAttestation({
      attestation: base64ToBytes(attestationText),
      clientDataHash: new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(challenge))),
      keyId: base64ToBytes(keyIdText),
      appId: env.ATTEST_APP_ID,
      allowDevelopment: env.ATTEST_ALLOW_DEVELOPMENT === 'true',
      now,
      ...(deps.attestRootPEM ? { rootPEM: deps.attestRootPEM } : {}),
    });
  } catch (error) {
    console.warn(`attestation rejected: ${error?.message || 'unreadable'}`.slice(0, 200));
    throw new HttpError(401, 'attestation_rejected', 'This device could not be verified.');
  }

  const grant = await hash(env.HASH_SALT, `grant:${keyIdText}`);
  const expires = unixSeconds(now) + TOKEN_LIFETIME_S;
  const [token, companionToken] = [randomToken(), randomToken()];
  await env.DB.prepare('INSERT INTO tokens (token_hash, grant_id, kind, expires_at) VALUES (?, ?, ?, ?), (?, ?, ?, ?)').bind(
    await hash(env.HASH_SALT, `token:${token}`), grant, 'phone', expires,
    await hash(env.HASH_SALT, `token:${companionToken}`), grant, 'companion', expires,
  ).run();
  return json({ token, companionToken, expires });
}

async function handleDecisions(request, env, deps) {
  const { device, input, questions } = validateDecisionRequest(await readJSON(request));
  const now = deps.now();
  const grant = await verifiedGrant(env, request, now);
  const { remaining } = await enforceQuotas(env, request, device, grant, now);

  if (!env.OPENAI_API_KEY) throw new Error('OPENAI_API_KEY is not configured.');
  let upstream;
  try {
    upstream = await deps.fetch(DECISIONS_URL, {
      method: 'POST',
      headers: { Authorization: `Bearer ${env.OPENAI_API_KEY}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ model: env.DECISIONS_MODEL || 'gpt-6-luna', input, questions }),
      signal: AbortSignal.timeout(UPSTREAM_TIMEOUT_MS),
    });
  } catch (error) {
    // Log the error type only, never request content.
    console.warn(`decisions upstream fetch failed: ${error?.name || 'Error'}: ${error?.message || ''}`.slice(0, 200));
    const timedOut = error?.name === 'TimeoutError' || error?.name === 'AbortError';
    throw new HttpError(504, 'upstream_unavailable', timedOut ? 'The AI service did not respond in time.' : 'The AI service could not be reached.');
  }
  if (!upstream.ok) {
    // Log the status only; upstream error bodies can echo request content.
    console.warn(`decisions upstream status ${upstream.status}`);
    throw new HttpError(502, 'upstream_error', 'The AI service could not answer right now.');
  }
  const answers = sanitizeAnswers(await upstream.json(), new Set(questions.map((question) => question.name)));
  return json({ answers }, 200, { 'X-Umete-Remaining': String(remaining), ...tierHeader(grant) });
}

const POST_ROUTES = {
  '/v1/decisions': handleDecisions,
  '/v1/attest/challenge': handleChallenge,
  '/v1/attest/register': handleRegister,
  '/v1/guide/proxy/v1/chat/completions': handleGuide,
};

const GET_ROUTES = {
  '/v1/health': async () => json({ ok: true }),
  '/v1/guide/router-attestation': attestationRoute(relayRouterAttestation),
  '/v1/guide/.well-known/tinfoil-attestation': attestationRoute(relayEnclaveAttestation),
};

export async function handleRequest(request, env, deps = {}) {
  // Workers reject the global fetch when it is called as a method of another
  // object ("Illegal invocation"), so wrap it instead of storing it directly.
  const resolved = { ...deps, fetch: deps.fetch || ((url, init) => fetch(url, init)), now: deps.now || (() => new Date()) };
  const url = new URL(request.url);
  try {
    if (request.method === 'GET' && Object.hasOwn(GET_ROUTES, url.pathname)) return await GET_ROUTES[url.pathname](request, env, resolved);
    const handler = POST_ROUTES[url.pathname];
    if (handler) {
      if (request.method !== 'POST') throw new HttpError(405, 'method_not_allowed', 'Use POST.', { Allow: 'POST' });
      return await handler(request, env, resolved);
    }
    throw new HttpError(404, 'not_found', 'Not found.');
  } catch (error) {
    if (error instanceof HttpError) {
      // The code is a header too, for a client that reads only sealed bodies.
      return json({ error: error.code, message: error.message }, error.status, { 'X-Umete-Error': error.code, ...error.headers });
    }
    console.error(`umete-api error: ${error?.message || error}`);
    return json({ error: 'internal_error', message: 'Something went wrong.' }, 500);
  }
}

export default {
  fetch(request, env) {
    return handleRequest(request, env);
  },
  async scheduled(_controller, env) {
    const cutoff = utcDay(new Date(Date.now() - 3 * 86_400_000));
    await env.DB.prepare('DELETE FROM usage WHERE day < ?').bind(cutoff).run();
    const now = unixSeconds(new Date());
    await env.DB.prepare('DELETE FROM challenges WHERE expires_at <= ?').bind(now).run();
    await env.DB.prepare('DELETE FROM tokens WHERE expires_at <= ?').bind(now).run();
  },
};
