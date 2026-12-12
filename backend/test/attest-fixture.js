// Builds an App Attest-shaped certificate chain and attestation with openssl, so the
// verifier runs end to end without a device. Root and intermediate are P-384 like
// Apple's; the leaf is P-256 with the nonce extension. Adapted from Kaketa.
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { concat, encodeCBOR } from '../src/cbor.js';
import { bytesToBase64, pemToDER } from '../src/asn1.js';
import { sha256 } from '../src/attest.js';

export const APP_ID = 'XDWKSAH7W3.com.justin.henry.ume.ios';
export const utf8 = (text) => new TextEncoder().encode(text);

const directory = mkdtempSync(path.join(tmpdir(), 'umete-attest-'));
process.on('exit', () => rmSync(directory, { recursive: true, force: true }));
const file = (name) => path.join(directory, name);
const openssl = (...args) => execFileSync('openssl', args, { cwd: directory, stdio: ['ignore', 'pipe', 'pipe'] });
const der = (name) => pemToDER(readFileSync(file(name), 'utf8'));

function makeKey(name, curve) {
  openssl('ecparam', '-name', curve, '-genkey', '-noout', '-out', `${name}.key`);
}

function sign(name, issuer, extensions, hash) {
  writeFileSync(file(`${name}.cnf`), `[ext]\n${extensions}\n`);
  openssl('req', '-new', '-key', `${name}.key`, '-subj', `/CN=${name}`, '-out', `${name}.csr`);
  openssl('x509', '-req', '-in', `${name}.csr`, '-CA', `${issuer}.pem`, '-CAkey', `${issuer}.key`, '-CAcreateserial', '-days', '365', hash, '-extfile', `${name}.cnf`, '-extensions', 'ext', '-out', `${name}.pem`);
}

makeKey('root', 'secp384r1');
openssl('req', '-x509', '-new', '-key', 'root.key', '-sha384', '-days', '3650', '-subj', '/CN=Test Root', '-out', 'root.pem');
makeKey('intermediate', 'secp384r1');
sign('intermediate', 'root', 'basicConstraints=critical,CA:TRUE', '-sha384');
export const ROOT_PEM = readFileSync(file('root.pem'), 'utf8');

let serial = 0;

/** What an iPhone would send for `challenge`, with each part open to being wrong. */
export async function attest(challenge, { appId = APP_ID, environment = 'appattest', counter = 0, category = 2, signer = 'intermediate', extraChain = [] } = {}) {
  const name = `leaf${serial += 1}`;
  makeKey(name, 'prime256v1');
  const publicKey = new Uint8Array(openssl('ec', '-in', `${name}.key`, '-pubout', '-outform', 'DER')).slice(-65);
  const keyId = await sha256(publicKey);

  const head = new Uint8Array(55);
  head.set(await sha256(utf8(appId)), 0);
  head[32] = 0x40;
  new DataView(head.buffer).setUint32(33, counter);
  head.set(utf8(environment), 37);
  new DataView(head.buffer).setUint16(53, 32);
  const coseKey = encodeCBOR({ key: publicKey });
  const extensions = category === null ? new Uint8Array() : encodeCBOR({ apple_validation_category_01: Uint8Array.of(category, 0, 0, 0) });
  const authData = concat([head, keyId, coseKey, extensions]);

  const nonce = await sha256(concat([authData, await sha256(utf8(challenge))]));
  const hex = [...nonce].map((byte) => byte.toString(16).padStart(2, '0')).join(':');
  sign(name, signer, `1.2.840.113635.100.8.2=DER:30:24:A1:22:04:20:${hex}`, '-sha256');
  const x5c = [der(`${name}.pem`), ...extraChain.map((link) => der(`${link}.pem`)), der('intermediate.pem')];
  return {
    name,
    keyId: bytesToBase64(keyId),
    attestation: bytesToBase64(encodeCBOR({ fmt: 'apple-appattest', attStmt: { x5c, receipt: new Uint8Array() }, authData })),
  };
}
