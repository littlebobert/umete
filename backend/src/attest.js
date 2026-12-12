// Verifies App Attest attestations, as Apple describes it in "Validating apps that
// connect to your server": proof that a key was made in the Secure Enclave of a real
// device by our app. Nothing here talks to Apple; the proof is the certificate chain
// up to Apple's root. Shared ancestry with Kaketa's Worker/src/attest.js.
import { concat, decodeCBOR, decodeCBORPrefix } from "./cbor.js";
import { OID, bytesEqual, derSignatureToRaw, parseCertificate, pemToDER } from "./asn1.js";

// https://www.apple.com/certificateauthority/Apple_App_Attestation_Root_CA.pem
export const APPLE_APP_ATTEST_ROOT_PEM = `-----BEGIN CERTIFICATE-----
MIICITCCAaegAwIBAgIQC/O+DvHN0uD7jG5yH2IXmDAKBggqhkjOPQQDAzBSMSYw
JAYDVQQDDB1BcHBsZSBBcHAgQXR0ZXN0YXRpb24gUm9vdCBDQTETMBEGA1UECgwK
QXBwbGUgSW5jLjETMBEGA1UECAwKQ2FsaWZvcm5pYTAeFw0yMDAzMTgxODMyNTNa
Fw00NTAzMTUwMDAwMDBaMFIxJjAkBgNVBAMMHUFwcGxlIEFwcCBBdHRlc3RhdGlv
biBSb290IENBMRMwEQYDVQQKDApBcHBsZSBJbmMuMRMwEQYDVQQIDApDYWxpZm9y
bmlhMHYwEAYHKoZIzj0CAQYFK4EEACIDYgAERTHhmLW07ATaFQIEVwTtT4dyctdh
NbJhFs/Ii2FdCgAHGbpphY3+d8qjuDngIN3WVhQUBHAoMeQ/cLiP1sOUtgjqK9au
Yen1mMEvRq9Sk3Jm5X8U62H+xTD3FE9TgS41o0IwQDAPBgNVHRMBAf8EBTADAQH/
MB0GA1UdDgQWBBSskRBTM72+aEH/pwyp5frq5eWKoTAOBgNVHQ8BAf8EBAMCAQYw
CgYIKoZIzj0EAwMDaAAwZQIwQgFGnByvsiVbpTKwSga0kP0e8EeDS4+sQmTvb7vn
53O5+FRXgeLhpJ06ysC5PrOyAjEAp5U4xDgEgllF7En3VcE3iexZZtKeYnpqtijV
oyFraWVIyd/dganmrduC1bmTBGwD
-----END CERTIFICATE-----`;

const ENVIRONMENT_AAGUIDS = {
  production: aaguid("appattest"),
  development: aaguid("appattestdevelop"),
};

function aaguid(label) {
  const bytes = new Uint8Array(16);
  bytes.set(new TextEncoder().encode(label));
  return bytes;
}

export async function sha256(bytes) {
  return new Uint8Array(await crypto.subtle.digest("SHA-256", bytes));
}

const CURVES = {
  [OID.p256]: { name: "P-256", componentLength: 32 },
  [OID.p384]: { name: "P-384", componentLength: 48 },
  [OID.p521]: { name: "P-521", componentLength: 66 },
};

const HASHES = {
  [OID.ecdsaWithSHA256]: "SHA-256",
  [OID.ecdsaWithSHA384]: "SHA-384",
  [OID.ecdsaWithSHA512]: "SHA-512",
};

async function importPublicKey(certificate) {
  const curve = CURVES[certificate.curve];
  if (certificate.keyAlgorithm !== OID.ecPublicKey || !curve) throw new Error("attestation: certificate key is not an EC key");
  const key = await crypto.subtle.importKey("spki", certificate.spki, { name: "ECDSA", namedCurve: curve.name }, false, ["verify"]);
  return { key, componentLength: curve.componentLength };
}

/** Whether `certificate` was signed by `issuer`. */
async function verifySignedBy(certificate, issuer) {
  const hash = HASHES[certificate.signatureAlgorithm];
  if (!hash) throw new Error("attestation: unsupported signature algorithm");
  const { key, componentLength } = await importPublicKey(issuer);
  const raw = derSignatureToRaw(certificate.signature, componentLength);
  return crypto.subtle.verify({ name: "ECDSA", hash }, key, raw, certificate.tbs);
}

function parseAuthenticatorData(authData) {
  if (authData.length < 55) throw new Error("attestation: authenticator data too short");
  const view = new DataView(authData.buffer, authData.byteOffset, authData.byteLength);
  const credentialEnd = 55 + view.getUint16(53);
  const parsed = {
    rpIdHash: authData.slice(0, 32),
    counter: view.getUint32(33),
    aaguid: authData.slice(37, 53),
    credentialId: authData.slice(55, credentialEnd),
    extensions: null,
  };
  // The encoded public key follows, then (on newer systems) a map of extensions.
  if (authData.length > credentialEnd) {
    const { end } = decodeCBORPrefix(authData, credentialEnd);
    if (end < authData.length) parsed.extensions = decodeCBOR(authData.slice(end));
  }
  return parsed;
}

/** How the app was distributed, when the device says: a little-endian UInt32. */
function validationCategory(extensions) {
  const value = extensions?.apple_validation_category_01;
  if (value === undefined) return null;
  if (!(value instanceof Uint8Array) || value.length !== 4) throw new Error("attestation: malformed validation category");
  return new DataView(value.buffer, value.byteOffset, 4).getUint32(0, true);
}

export const TESTFLIGHT = 2;
export const DEVELOPMENT_SIGNED = 3;
export const APP_STORE = 4;

/**
 * Verifies an attestation object from `DCAppAttestService.attestKey`, and throws
 * unless it is Apple's word that `keyId` was made by `appId` for `clientDataHash`.
 * `keyId` is the raw 32 bytes.
 */
export async function verifyAttestation({
  attestation,
  clientDataHash,
  keyId,
  appId,
  allowDevelopment = false,
  categories = allowDevelopment ? [TESTFLIGHT, APP_STORE, DEVELOPMENT_SIGNED] : [TESTFLIGHT, APP_STORE],
  rootPEM = APPLE_APP_ATTEST_ROOT_PEM,
  now = new Date(),
}) {
  const object = decodeCBOR(attestation);
  if (object?.fmt !== "apple-appattest") throw new Error("attestation: unexpected format");
  const { authData } = object;
  if (!(authData instanceof Uint8Array)) throw new Error("attestation: authData missing");

  // 1. The chain: exactly the leaf and the intermediate, then Apple's root. Accepting
  // longer chains would let a leaf stand in as an issuer.
  const x5c = object.attStmt?.x5c;
  if (!Array.isArray(x5c) || x5c.length !== 2 || !x5c.every((der) => der instanceof Uint8Array)) {
    throw new Error("attestation: certificate chain missing");
  }
  const [leaf, intermediate] = x5c.map((der) => parseCertificate(der));
  for (const [certificate, issuer] of [[leaf, intermediate], [intermediate, parseCertificate(pemToDER(rootPEM))]]) {
    if (now < certificate.notBefore || now > certificate.notAfter) throw new Error("attestation: certificate expired or not yet valid");
    if (!(await verifySignedBy(certificate, issuer))) throw new Error("attestation: certificate chain does not verify");
  }

  // 2-4. The nonce in the leaf's extension is SHA-256(authData || clientDataHash).
  const expectedNonce = await sha256(concat([authData, clientDataHash]));
  const extension = leaf.extensions.find((item) => item.oid === OID.appAttestNonce);
  if (!extension) throw new Error("attestation: nonce extension missing");
  if (!bytesEqual(extractNonce(extension.value), expectedNonce)) throw new Error("attestation: nonce mismatch");

  // 5. The key identifier is the hash of the public key.
  if (!bytesEqual(await sha256(leaf.publicKey), keyId)) throw new Error("attestation: key identifier mismatch");

  // 6-9. The authenticator data names this app, a fresh key, and the environment.
  const parsed = parseAuthenticatorData(authData);
  if (!bytesEqual(parsed.rpIdHash, await sha256(new TextEncoder().encode(appId)))) throw new Error("attestation: app identifier mismatch");
  if (parsed.counter !== 0) throw new Error("attestation: counter is not zero");
  const accepted = allowDevelopment ? ["production", "development"] : ["production"];
  if (!accepted.some((name) => bytesEqual(parsed.aaguid, ENVIRONMENT_AAGUIDS[name]))) throw new Error("attestation: environment not accepted");
  if (!bytesEqual(parsed.credentialId, keyId)) throw new Error("attestation: credential identifier mismatch");

  // 10. How the app was distributed. Older systems don't say.
  const category = validationCategory(parsed.extensions);
  if (category !== null && !categories.includes(category)) throw new Error("attestation: distribution not accepted");
}

/** The extension's OCTET STRING holds SEQUENCE { [1] EXPLICIT OCTET STRING nonce }. */
function extractNonce(value) {
  // value: 30 len A1 len 04 20 <32 bytes>
  if (value[0] !== 0x30) throw new Error("attestation: malformed nonce extension");
  const sequenceStart = value[1] & 0x80 ? 2 + (value[1] & 0x7f) : 2;
  if (value[sequenceStart] !== 0xa1) throw new Error("attestation: malformed nonce extension");
  const contextStart = sequenceStart + 2;
  if (value[contextStart] !== 0x04) throw new Error("attestation: malformed nonce extension");
  const length = value[contextStart + 1];
  return value.slice(contextStart + 2, contextStart + 2 + length);
}
