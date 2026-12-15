/**
 * Deterministic scheduled-dose occurrence IDs (ARCHITECTURE §5.1, ADR-003).
 *
 * `occurrence_id` = UUIDv5(namespace, canonicalTuple) where the tuple is
 * `(medication_id, schedule_slot_id, scheduled_local_date, scheduled_local_time)`
 * — deliberately excluding timezone and `scheduled_at`, so the same intended
 * wall-clock dose is identical under either timezone mode, on any device,
 * online or offline. `scheduled_at` is NEVER identity.
 *
 * Namespace (Spike E, Phase 1): UUIDv5 of the RFC 4122 DNS namespace with
 * name "meditrack.app/occurrence/v1" =
 *   14166b44-1bc0-5e7e-962b-283b32e1a30d
 * Verified against RFC 4122 test vectors / Node `crypto` SHA-1 in the
 * Phase 1 spike script (scripts/spikes/verify-occurrence-id.mjs).
 *
 * Pure TS only: no React Native / Expo imports (domain layering rule).
 */

export const OCCURRENCE_NAMESPACE_UUID = '14166b44-1bc0-5e7e-962b-283b32e1a30d';

function rotl(x: number, n: number): number {
  return ((x << n) | (x >>> (32 - n))) >>> 0;
}

/** Minimal SHA-1 (FIPS 180-1) over raw bytes — enough for UUIDv5 inputs. */
export function sha1Bytes(bytes: Uint8Array): Uint8Array {
  const bitLenHi = Math.floor(bytes.length / 0x20000000);
  const bitLenLo = (bytes.length << 3) >>> 0;
  const paddedLen = ((bytes.length + 9 + 63) >> 6) << 6 || 64;
  const buf = new Uint8Array(paddedLen);
  buf.set(bytes);
  buf[bytes.length] = 0x80;
  const dv = new DataView(buf.buffer);
  dv.setUint32(paddedLen - 4, bitLenLo);
  dv.setUint32(paddedLen - 8, bitLenHi);

  let h0 = 0x67452301;
  let h1 = 0xefcdab89;
  let h2 = 0x98badcfe;
  let h3 = 0x10325476;
  let h4 = 0xc3d2e1f0;
  const w = new Uint32Array(80);

  for (let offset = 0; offset < paddedLen; offset += 64) {
    for (let i = 0; i < 16; i++) w[i] = dv.getUint32(offset + i * 4);
    for (let i = 16; i < 80; i++) {
      w[i] = rotl((w[i - 3] ?? 0) ^ (w[i - 8] ?? 0) ^ (w[i - 14] ?? 0) ^ (w[i - 16] ?? 0), 1);
    }
    let a = h0;
    let b = h1;
    let c = h2;
    let d = h3;
    let e = h4;
    for (let i = 0; i < 80; i++) {
      let f: number;
      let k: number;
      if (i < 20) {
        f = (b & c) | (~b & d);
        k = 0x5a827999;
      } else if (i < 40) {
        f = b ^ c ^ d;
        k = 0x6ed9eba1;
      } else if (i < 60) {
        f = (b & c) | (b & d) | (c & d);
        k = 0x8f1bbcdc;
      } else {
        f = b ^ c ^ d;
        k = 0xca62c1d6;
      }
      const temp = (rotl(a, 5) + (f >>> 0) + (e >>> 0) + (k >>> 0) + (w[i] ?? 0)) >>> 0;
      e = d;
      d = c;
      c = rotl(b, 30);
      b = a;
      a = temp;
    }
    h0 = (h0 + a) >>> 0;
    h1 = (h1 + b) >>> 0;
    h2 = (h2 + c) >>> 0;
    h3 = (h3 + d) >>> 0;
    h4 = (h4 + e) >>> 0;
  }
  const out = new Uint8Array(20);
  const odv = new DataView(out.buffer);
  odv.setUint32(0, h0);
  odv.setUint32(4, h1);
  odv.setUint32(8, h2);
  odv.setUint32(12, h3);
  odv.setUint32(16, h4);
  return out;
}

export function sha1Hex(input: string): string {
  return Array.from(sha1Bytes(new TextEncoder().encode(input)), (b) =>
    b.toString(16).padStart(2, '0'),
  ).join('');
}

function uuidToBytes(uuid: string): Uint8Array {
  const hex = uuid.replace(/-/g, '');
  const bytes = new Uint8Array(16);
  for (let i = 0; i < 16; i++) bytes[i] = parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  return bytes;
}

function bytesToUuid(bytes: Uint8Array): string {
  const hex = Array.from(bytes.slice(0, 16), (b) => b.toString(16).padStart(2, '0')).join('');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20, 32)}`;
}

/** RFC 4122 UUIDv5 (SHA-1). `name` is UTF-8 encoded. */
export function uuidv5(namespaceUuid: string, name: string): string {
  const ns = uuidToBytes(namespaceUuid);
  const nameBytes = new TextEncoder().encode(name);
  const combined = new Uint8Array(ns.length + nameBytes.length);
  combined.set(ns);
  combined.set(nameBytes, ns.length);
  // Hash the raw bytes (SHA-1), then apply v5 version/variant bits.
  const digest = sha1Bytes(combined).slice(0, 16);
  digest[6] = ((digest[6] ?? 0) & 0x0f) | 0x50;
  digest[8] = ((digest[8] ?? 0) & 0x3f) | 0x80;
  return bytesToUuid(digest);
}

export interface OccurrenceIdentityInput {
  medicationId: string;
  scheduleSlotId: string;
  scheduledLocalDate: string; // YYYY-MM-DD
  scheduledLocalTime: string; // HH:mm[:ss] wall-clock
}

/**
 * "HH:mm". Postgres returns `time` as "08:00:00" while forms produce "08:00";
 * hashing either as-is would give one dose two identities.
 */
export function canonicalLocalTime(time: string): string {
  const m = /^((?:[01]\d|2[0-3]):[0-5]\d)(?::00(?:\.0+)?)?$/.exec(time);
  if (!m?.[1]) throw new RangeError('Invalid local time');
  return m[1];
}

/** Canonical tuple per DATABASE_SCHEMA §2.5 — pipe-joined, lowercase IDs. */
export function canonicalOccurrenceTuple(input: OccurrenceIdentityInput): string {
  return [
    input.medicationId.toLowerCase(),
    input.scheduleSlotId.toLowerCase(),
    input.scheduledLocalDate,
    canonicalLocalTime(input.scheduledLocalTime),
  ].join('|');
}

export function scheduledOccurrenceId(input: OccurrenceIdentityInput): string {
  return uuidv5(OCCURRENCE_NAMESPACE_UUID, canonicalOccurrenceTuple(input));
}
