// A small CBOR codec: enough for App Attest's attestation and assertion objects
// (maps with text keys, byte strings, text, arrays, integers), plus an encoder the
// tests use to build them.

export function decodeCBOR(bytes) {
  const reader = { bytes, offset: 0 };
  const value = readItem(reader);
  if (reader.offset !== bytes.length) throw new Error("CBOR: trailing bytes");
  return value;
}

/** Decodes the item at `offset`, which other bytes may follow, and says where it ends. */
export function decodeCBORPrefix(bytes, offset = 0) {
  const reader = { bytes, offset };
  const value = readItem(reader);
  return { value, end: reader.offset };
}

function readItem(reader) {
  const { bytes } = reader;
  if (reader.offset >= bytes.length) throw new Error("CBOR: unexpected end");
  const initial = bytes[reader.offset++];
  const major = initial >> 5;
  const info = initial & 0x1f;
  const argument = readArgument(reader, info);
  switch (major) {
    case 0:
      return argument;
    case 1:
      return -1 - argument;
    case 2:
      return readBytes(reader, argument);
    case 3:
      return new TextDecoder().decode(readBytes(reader, argument));
    case 4: {
      const items = [];
      for (let index = 0; index < argument; index += 1) items.push(readItem(reader));
      return items;
    }
    case 5: {
      const object = {};
      for (let index = 0; index < argument; index += 1) {
        const key = readItem(reader);
        if (typeof key !== "string" && typeof key !== "number") throw new Error("CBOR: unsupported map key");
        object[key] = readItem(reader);
      }
      return object;
    }
    case 6:
      // A tag: ignore it and return the tagged item.
      return readItem(reader);
    case 7:
      switch (info) {
        case 20: return false;
        case 21: return true;
        case 22: return null;
        case 23: return undefined;
        case 26: {
          const view = new DataView(bytes.buffer, bytes.byteOffset + reader.offset - 4, 4);
          return view.getFloat32(0);
        }
        case 27: {
          const view = new DataView(bytes.buffer, bytes.byteOffset + reader.offset - 8, 8);
          return view.getFloat64(0);
        }
        default:
          throw new Error(`CBOR: unsupported simple value ${info}`);
      }
    default:
      throw new Error(`CBOR: unsupported major type ${major}`);
  }
}

function readArgument(reader, info) {
  if (info < 24) return info;
  const { bytes } = reader;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let value;
  switch (info) {
    case 24: value = bytes[reader.offset]; reader.offset += 1; return value;
    case 25: value = view.getUint16(reader.offset); reader.offset += 2; return value;
    case 26: value = view.getUint32(reader.offset); reader.offset += 4; return value;
    case 27: {
      const big = view.getBigUint64(reader.offset);
      reader.offset += 8;
      if (big > BigInt(Number.MAX_SAFE_INTEGER)) throw new Error("CBOR: integer too large");
      return Number(big);
    }
    case 31:
      throw new Error("CBOR: indefinite lengths are not supported");
    default:
      throw new Error(`CBOR: reserved additional information ${info}`);
  }
}

function readBytes(reader, length) {
  const end = reader.offset + length;
  if (end > reader.bytes.length) throw new Error("CBOR: length past end");
  const slice = reader.bytes.slice(reader.offset, end);
  reader.offset = end;
  return slice;
}

export function encodeCBOR(value) {
  const chunks = [];
  writeItem(chunks, value);
  return concat(chunks);
}

function writeItem(chunks, value) {
  if (value === false) return chunks.push(Uint8Array.of(0xf4));
  if (value === true) return chunks.push(Uint8Array.of(0xf5));
  if (value === null) return chunks.push(Uint8Array.of(0xf6));
  if (value === undefined) return chunks.push(Uint8Array.of(0xf7));
  if (typeof value === "number") {
    if (!Number.isInteger(value)) throw new Error("CBOR: floats are not supported by the encoder");
    return value >= 0 ? writeHead(chunks, 0, value) : writeHead(chunks, 1, -1 - value);
  }
  if (value instanceof Uint8Array) {
    writeHead(chunks, 2, value.length);
    return chunks.push(value);
  }
  if (typeof value === "string") {
    const bytes = new TextEncoder().encode(value);
    writeHead(chunks, 3, bytes.length);
    return chunks.push(bytes);
  }
  if (Array.isArray(value)) {
    writeHead(chunks, 4, value.length);
    for (const item of value) writeItem(chunks, item);
    return;
  }
  if (typeof value === "object") {
    const keys = Object.keys(value);
    writeHead(chunks, 5, keys.length);
    for (const key of keys) {
      writeItem(chunks, key);
      writeItem(chunks, value[key]);
    }
    return;
  }
  throw new Error(`CBOR: cannot encode ${typeof value}`);
}

function writeHead(chunks, major, argument) {
  const base = major << 5;
  if (argument < 24) return chunks.push(Uint8Array.of(base | argument));
  if (argument < 0x100) return chunks.push(Uint8Array.of(base | 24, argument));
  if (argument < 0x10000) return chunks.push(Uint8Array.of(base | 25, argument >> 8, argument & 0xff));
  if (argument < 0x100000000) {
    const bytes = new Uint8Array(5);
    bytes[0] = base | 26;
    new DataView(bytes.buffer).setUint32(1, argument);
    return chunks.push(bytes);
  }
  const bytes = new Uint8Array(9);
  bytes[0] = base | 27;
  new DataView(bytes.buffer).setBigUint64(1, BigInt(argument));
  chunks.push(bytes);
}

export function concat(chunks) {
  const length = chunks.reduce((sum, chunk) => sum + chunk.length, 0);
  const out = new Uint8Array(length);
  let offset = 0;
  for (const chunk of chunks) {
    out.set(chunk, offset);
    offset += chunk.length;
  }
  return out;
}
