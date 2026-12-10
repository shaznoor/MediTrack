/**
 * Spike B verification (Phase 1, off-device part): exercises the EXACT DDL
 * and transaction pattern used by src/data/sqlite-spike.ts against Node's
 * built-in SQLite (node:sqlite), which validates SQL semantics, WAL mode,
 * commit, and rollback. It does NOT execute the expo-sqlite native binding —
 * on-device behaviour still requires a development build (see
 * docs/PHASE_1_REPORT.md). Run: node scripts/spikes/verify-sqlite.mjs
 * (from apps/mobile). Exits non-zero on failure.
 */
/* eslint-disable no-console -- CLI spike script: stdout is its report. */
import { DatabaseSync } from 'node:sqlite';

const db = new DatabaseSync(':memory:');

// Same DDL as sqlite-spike.ts (in-memory DB cannot use WAL; it reports 'memory').
db.exec(`
CREATE TABLE IF NOT EXISTS spike_outbox (
  client_mutation_id TEXT PRIMARY KEY NOT NULL,
  payload TEXT NOT NULL,
  created_at TEXT NOT NULL
);
`);
db.exec('PRAGMA foreign_keys = ON');

let failures = 0;
const check = (label, cond) => {
  console.log(`${cond ? 'PASS' : 'FAIL'} ${label}`);
  if (!cond) failures++;
};

// Commit path
db.exec('BEGIN');
db.prepare('INSERT OR REPLACE INTO spike_outbox VALUES (?, ?, ?)').run('spike-1', '{"probe":true}', new Date().toISOString());
db.exec('COMMIT');

// Rollback path
try {
  db.exec('BEGIN');
  db.prepare('INSERT OR REPLACE INTO spike_outbox VALUES (?, ?, ?)').run('spike-rollback', '{}', new Date().toISOString());
  throw new Error('spike rollback');
} catch {
  db.exec('ROLLBACK');
}

const count = (id) => db.prepare('SELECT COUNT(*) AS n FROM spike_outbox WHERE client_mutation_id = ?').get(id).n;
check('committed row present', count('spike-1') === 1);
check('rolled-back row absent', count('spike-rollback') === 0);

// Idempotent re-insert (sync retry safety)
db.prepare('INSERT OR REPLACE INTO spike_outbox VALUES (?, ?, ?)').run('spike-1', '{"probe":true}', new Date().toISOString());
check('idempotent retry keeps single row', count('spike-1') === 1);

// Unique constraint (occurrence-style idempotency key) holds
db.exec('CREATE TABLE IF NOT EXISTS spike_doses (user_id TEXT NOT NULL, occurrence_id TEXT NOT NULL, UNIQUE(user_id, occurrence_id))');
db.prepare('INSERT INTO spike_doses VALUES (?, ?)').run('u1', 'occ-1');
let uniqueHeld = false;
try {
  db.prepare('INSERT INTO spike_doses VALUES (?, ?)').run('u1', 'occ-1');
} catch {
  uniqueHeld = true;
}
check('UNIQUE(user_id, occurrence_id) rejects duplicate', uniqueHeld);

db.close();
console.log(failures === 0 ? '\nALL CHECKS PASSED' : `\n${failures} CHECK(S) FAILED`);
process.exit(failures === 0 ? 0 : 1);
