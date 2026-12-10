/**
 * Spike E verification (Phase 1): transpiles src/domain/occurrence-id.ts with
 * the project's TypeScript compiler and checks it against (1) the RFC 4122
 * known-answer vector and (2) an independent Node `crypto` SHA-1 UUIDv5
 * computation. Run: node scripts/spikes/verify-occurrence-id.mjs
 * (from apps/mobile). Exits non-zero on any mismatch.
 */
/* eslint-disable no-console -- CLI spike script: stdout is its report. */
import { Buffer } from 'node:buffer';
import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import ts from 'typescript';

const here = dirname(fileURLToPath(import.meta.url));
const srcPath = join(here, '../../src/domain/occurrence-id.ts');
const source = readFileSync(srcPath, 'utf8');
const transpiled = ts.transpileModule(source, {
  compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 },
}).outputText;
const tmp = mkdtempSync(join(tmpdir(), 'mt-uuid-'));
const outPath = join(tmp, 'occurrence-id.mjs');
writeFileSync(outPath, transpiled);
const mod = await import(pathToFileURL(outPath).href);

// Independent UUIDv5 via Node crypto (does not share our SHA-1 code).
function independentV5(namespaceUuid, name) {
  const ns = Buffer.from(namespaceUuid.replace(/-/g, ''), 'hex');
  const digest = createHash('sha1').update(ns).update(name, 'utf8').digest();
  digest[6] = (digest[6] & 0x0f) | 0x50;
  digest[8] = (digest[8] & 0x3f) | 0x80;
  const h = digest.toString('hex', 0, 16);
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
}

let failures = 0;
function check(label, actual, expected) {
  const ok = actual === expected;
  console.log(`${ok ? 'PASS' : 'FAIL'} ${label}: ${actual}${ok ? '' : ` (expected ${expected})`}`);
  if (!ok) failures++;
}

// RFC 4122 / python uuid5 known-answer: uuid5(NAMESPACE_DNS, 'python.org')
const DNS = '6ba7b810-9dad-11d1-80b4-00c04fd430c8';
check('RFC4122 uuid5(python.org)', mod.uuidv5(DNS, 'python.org'), '886313e1-3b8a-5372-9b90-0c9aee199e5d');

// SHA-1 sanity ('abc' FIPS vector)
check('sha1Hex(abc)', mod.sha1Hex('abc'), 'a9993e364706816aba3e25717850c26c9cd0d89d');

// Namespace derivation (Spike E decision record)
check(
  'namespace derivation',
  mod.uuidv5(DNS, 'meditrack.app/occurrence/v1'),
  mod.OCCURRENCE_NAMESPACE_UUID,
);

// Occurrence identity vs independent implementation
const input = {
  medicationId: '3F7A2B9C-1111-4A2B-8C3D-0123456789AB',
  scheduleSlotId: '9E8D7C6B-2222-4B3C-9D4E-FEDCBA987654',
  scheduledLocalDate: '2026-12-10',
  scheduledLocalTime: '08:00',
};
const tuple = mod.canonicalOccurrenceTuple(input);
check('canonical tuple lowercases ids', tuple.startsWith('3f7a2b9c-'), true);
check(
  'scheduledOccurrenceId matches independent v5',
  mod.scheduledOccurrenceId(input),
  independentV5(mod.OCCURRENCE_NAMESPACE_UUID, tuple),
);
check(
  'deterministic (repeat call)',
  mod.scheduledOccurrenceId(input),
  mod.scheduledOccurrenceId(input),
);
const otherTime = mod.scheduledOccurrenceId({ ...input, scheduledLocalTime: '21:00' });
check('different time -> different id', otherTime !== mod.scheduledOccurrenceId(input), true);

console.log(failures === 0 ? '\nALL CHECKS PASSED' : `\n${failures} CHECK(S) FAILED`);
process.exit(failures === 0 ? 0 : 1);
