// Just enough DER to read an X.509 certificate: its to-be-signed bytes, signature
// algorithm and value, EC public key, validity, and extensions. WebCrypto verifies
// the signatures; it only needs these pieces handed to it.

export const OID = {
  ecPublicKey: "1.2.840.10045.2.1",
  p256: "1.2.840.10045.3.1.7",
  p384: "1.3.132.0.34",
  p521: "1.3.132.0.35",
  ecdsaWithSHA256: "1.2.840.10045.4.3.2",
  ecdsaWithSHA384: "1.2.840.10045.4.3.3",
  ecdsaWithSHA512: "1.2.840.10045.4.3.4",
  appAttestNonce: "1.2.840.113635.100.8.2",
};

/** Reads one TLV at `offset`: its tag, the content's start and end, and the end of
 * the whole element. */
export function readTLV(bytes, offset = 0) {
  if (offset >= bytes.length) throw new Error("DER: unexpected end");
  const tag = bytes[offset];
  if ((tag & 0x1f) === 0x1f) throw new Error("DER: multi-byte tags are not supported");
  let cursor = offset + 1;
  let length = bytes[cursor++];
  if (length & 0x80) {
    const count = length & 0x7f;
    if (count === 0 || count > 4) throw new Error("DER: unsupported length");
    length = 0;
    for (let index = 0; index < count; index += 1) length = (length << 8) | bytes[cursor++];
  }
  const start = cursor;
  const end = start + length;
  if (end > bytes.length) throw new Error("DER: length past end");
  return { tag, start, end, headerStart: offset };
}

/** The TLVs inside a constructed element. */
export function children(bytes, element) {
  const items = [];
  let cursor = element.start;
  while (cursor < element.end) {
    const child = readTLV(bytes, cursor);
    items.push(child);
    cursor = child.end;
  }
  return items;
}

export function content(bytes, element) {
  return bytes.slice(element.start, element.end);
}

export function whole(bytes, element) {
  return bytes.slice(element.headerStart, element.end);
}

export function decodeOID(bytes) {
  const parts = [];
  let value = 0;
  for (let index = 0; index < bytes.length; index += 1) {
    value = value * 128 + (bytes[index] & 0x7f);
    if ((bytes[index] & 0x80) === 0) {
      if (parts.length === 0) {
        parts.push(Math.floor(value / 40), value % 40);
      } else {
        parts.push(value);
      }
      value = 0;
    }
  }
  return parts.join(".");
}

function decodeTime(bytes, element) {
  const text = new TextDecoder().decode(content(bytes, element));
  const full = element.tag === 0x17 ? `${Number(text.slice(0, 2)) >= 50 ? "19" : "20"}${text}` : text;
  const match = /^(\d{4})(\d{2})(\d{2})(\d{2})(\d{2})(\d{2})Z$/.exec(full);
  if (!match) throw new Error(`DER: unsupported time ${text}`);
  const [, year, month, day, hour, minute, second] = match.map(Number);
  return new Date(Date.UTC(year, month - 1, day, hour, minute, second));
}

/** Parses a DER X.509 certificate. */
export function parseCertificate(der) {
  const certificate = readTLV(der);
  if (certificate.tag !== 0x30) throw new Error("DER: certificate is not a SEQUENCE");
  const [tbs, signatureAlgorithm, signatureValue] = children(der, certificate);
  const tbsChildren = children(der, tbs);
  let index = 0;
  if (tbsChildren[0].tag === 0xa0) index = 1; // version
  index += 1; // serialNumber
  index += 1; // signature algorithm (repeated)
  index += 1; // issuer
  const validity = children(der, tbsChildren[index++]);
  index += 1; // subject
  const spki = tbsChildren[index++];
  const [spkiAlgorithm, subjectPublicKey] = children(der, spki);
  const algorithmChildren = children(der, spkiAlgorithm);
  const keyAlgorithm = decodeOID(content(der, algorithmChildren[0]));
  const curve = algorithmChildren[1] ? decodeOID(content(der, algorithmChildren[1])) : null;
  const keyBytes = content(der, subjectPublicKey).slice(1); // drop the unused-bits byte

  const extensions = [];
  for (const remaining of tbsChildren.slice(index)) {
    if (remaining.tag !== 0xa3) continue;
    const [sequence] = children(der, remaining);
    for (const extension of children(der, sequence)) {
      const parts = children(der, extension);
      const oid = decodeOID(content(der, parts[0]));
      let critical = false;
      let valueElement = parts[1];
      if (parts[1].tag === 0x01) {
        critical = der[parts[1].start] !== 0;
        valueElement = parts[2];
      }
      extensions.push({ oid, critical, value: content(der, valueElement) });
    }
  }

  const [algorithmOID] = children(der, signatureAlgorithm);
  return {
    tbs: whole(der, tbs),
    signatureAlgorithm: decodeOID(content(der, algorithmOID)),
    signature: content(der, signatureValue).slice(1),
    spki: whole(der, spki),
    keyAlgorithm,
    curve,
    publicKey: keyBytes,
    notBefore: decodeTime(der, validity[0]),
    notAfter: decodeTime(der, validity[1]),
    extensions,
  };
}

/** An ECDSA signature as DER SEQUENCE { r, s } to the fixed-size r || s WebCrypto wants. */
export function derSignatureToRaw(der, componentLength) {
  const sequence = readTLV(der);
  const [r, s] = children(der, sequence);
  const raw = new Uint8Array(componentLength * 2);
  for (const [element, position] of [[r, 0], [s, componentLength]]) {
    let value = content(der, element);
    while (value.length > componentLength && value[0] === 0) value = value.slice(1);
    if (value.length > componentLength) throw new Error("DER: signature component too long");
    raw.set(value, position + componentLength - value.length);
  }
  return raw;
}

export function pemToDER(pem) {
  const base64 = pem.replace(/-----[A-Z ]+-----/g, "").replace(/\s+/g, "");
  return base64ToBytes(base64);
}

export function base64ToBytes(base64) {
  const normalized = base64.replace(/-/g, "+").replace(/_/g, "/");
  const padded = normalized + "=".repeat((4 - (normalized.length % 4)) % 4);
  const binary = atob(padded);
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index += 1) bytes[index] = binary.charCodeAt(index);
  return bytes;
}

export function bytesToBase64(bytes) {
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary);
}

export function bytesToBase64URL(bytes) {
  return bytesToBase64(bytes).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

export function bytesEqual(a, b) {
  if (a.length !== b.length) return false;
  let difference = 0;
  for (let index = 0; index < a.length; index += 1) difference |= a[index] ^ b[index];
  return difference === 0;
}
