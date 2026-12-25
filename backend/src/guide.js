// "Do it for me" and "Guide me": passes requests the app sealed on to a Tinfoil
// enclave, and the answers back.
//
// Privacy: the app checks the enclave's attestation itself and encrypts each request
// to that enclave's key (EHBP), so this worker sees only sizes, times and the token
// asking. It can't read the page or the answer, and stores neither.
//
// Abuse: it can't check what a sealed request asks for either, so only devices verified
// with App Attest may send one. The size of a request, the time an answer may take and
// the daily counts bound what one of those can cost.

import { HttpError, JSON_HEADERS } from './http.js';

const ROUTER_ATTESTATION_URL = 'https://atc.tinfoil.sh/router-attestation';
const ATTESTATION_TIMEOUT_MS = 10_000;
// An answer takes 1 to 3 seconds. This also bounds how long an answer can be.
const ANSWER_TIMEOUT_MS = 30_000;
// A full page in Japanese, its text and controls with the instructions, is about 90 KB.
export const MAX_SEALED_BYTES = 160 * 1024;
const SEALED_HEADERS = ['content-type', 'accept', 'ehbp-encapsulated-key'];

// Only Tinfoil's own routers: the key must never follow a host a client made up.
export function isTinfoilHost(host) {
  return /^(inference|router-\d+)\.tinfoil\.sh$/.test(host || '');
}

export function enclaveOrigin(value) {
  let url;
  try {
    url = new URL(value);
  } catch {
    return null;
  }
  return url.protocol === 'https:' && isTinfoilHost(url.host) ? url.origin : null;
}

function passBack(upstream, names) {
  const headers = {
    'Cache-Control': 'no-store',
    'Content-Type': upstream.headers.get('Content-Type') || 'application/octet-stream',
    'X-Content-Type-Options': JSON_HEADERS['X-Content-Type-Options'],
  };
  for (const name of names) {
    const value = upstream.headers.get(name);
    if (value) headers[name] = value;
  }
  return new Response(upstream.body, { status: upstream.status, headers });
}

async function ask(deps, url, init, milliseconds) {
  try {
    return await deps.fetch(url, { ...init, signal: AbortSignal.timeout(milliseconds) });
  } catch (error) {
    console.warn(`tinfoil fetch failed: ${error?.name || 'Error'}`);
    throw new HttpError(504, 'upstream_unavailable', 'The AI service could not be reached.');
  }
}

// Which router to use, and what its hardware attests to. The app checks both itself.
export async function relayRouterAttestation(request, env, deps) {
  const { search } = new URL(request.url);
  return passBack(await ask(deps, `${ROUTER_ATTESTATION_URL}${search}`, {}, ATTESTATION_TIMEOUT_MS), ['tinfoil-router-host']);
}

export async function relayEnclaveAttestation(request, env, deps) {
  const { searchParams } = new URL(request.url);
  const enclave = searchParams.get('enclave');
  const nonce = searchParams.get('nonce') || '';
  if (!isTinfoilHost(enclave) || !/^[0-9a-f]{1,128}$/i.test(nonce)) throw new HttpError(400, 'invalid_request', 'Unknown enclave or malformed nonce.');
  return passBack(await ask(deps, `https://${enclave}/.well-known/tinfoil-attestation?nonce=${nonce}`, {}, ATTESTATION_TIMEOUT_MS), []);
}

// `spend` counts the request; it runs only once the request is one worth passing on.
export async function relaySealedRequest(request, env, deps, spend) {
  const origin = enclaveOrigin(request.headers.get('X-Tinfoil-Enclave-Url'));
  if (!origin) throw new HttpError(400, 'invalid_request', 'X-Tinfoil-Enclave-Url must name a Tinfoil router.');
  if (!request.headers.get('Ehbp-Encapsulated-Key')) throw new HttpError(400, 'invalid_request', 'The request must be sealed.');
  const tooLarge = () => new HttpError(413, 'invalid_request', 'Request body is too large.');
  if (Number(request.headers.get('Content-Length') || 0) > MAX_SEALED_BYTES) throw tooLarge();
  const body = await request.arrayBuffer();
  if (body.byteLength === 0) throw new HttpError(400, 'invalid_request', 'The request is empty.');
  if (body.byteLength > MAX_SEALED_BYTES) throw tooLarge();
  if (!env.TINFOIL_API_KEY) throw new Error('TINFOIL_API_KEY is not configured.');
  const headers = await spend();

  const forwarded = { Authorization: `Bearer ${env.TINFOIL_API_KEY}` };
  for (const name of SEALED_HEADERS) {
    const value = request.headers.get(name);
    if (value) forwarded[name] = value;
  }
  const upstream = await ask(deps, `${origin}/v1/chat/completions`, { method: 'POST', headers: forwarded, body }, ANSWER_TIMEOUT_MS);
  // Tinfoil's own refusals are about this server's key or allowance, not the person's.
  if (upstream.status === 401 || upstream.status === 402 || upstream.status === 403 || upstream.status === 429) {
    console.warn(`tinfoil status ${upstream.status}`);
    throw new HttpError(502, 'upstream_error', 'The AI service could not answer right now.');
  }
  const response = passBack(upstream, ['ehbp-response-nonce']);
  for (const [name, value] of Object.entries(headers)) response.headers.set(name, value);
  return response;
}
