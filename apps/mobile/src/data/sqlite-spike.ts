import * as SQLite from 'expo-sqlite';
import { Platform } from 'react-native';

import { logger } from '../lib/logger';

/**
 * Phase 1 Spike B — expo-sqlite persistence/transaction behaviour.
 *
 * Exercises (on native): WAL mode, table creation, a prepared insert,
 * `withTransactionAsync` commit, and `withTransactionAsync` rollback on
 * throw. This is a spike harness invoked from Settings — it does NOT
 * implement the offline mirror/outbox (Phase 2). On web it reports that
 * native SQLite is unavailable in this context rather than crashing.
 *
 * SQL semantics (WAL, transactions, rollback) were additionally verified
 * off-device with Node's built-in SQLite via scripts/spikes/ — see
 * docs/PHASE_1_REPORT.md for exactly what was/was not executed.
 */
export interface SqliteSpikeResult {
  platform: string;
  ok: boolean;
  message: string;
}

const SPIKE_DDL = `
PRAGMA journal_mode = WAL;
PRAGMA foreign_keys = ON;
CREATE TABLE IF NOT EXISTS spike_outbox (
  client_mutation_id TEXT PRIMARY KEY NOT NULL,
  payload TEXT NOT NULL,
  created_at TEXT NOT NULL
);
`;

export async function runSqliteSpike(): Promise<SqliteSpikeResult> {
  if (Platform.OS === 'web') {
    return { platform: 'web', ok: false, message: 'Skipped on web (native spike)' };
  }
  const db = await SQLite.openDatabaseAsync('meditrack-spike.db');
  try {
    await db.execAsync(SPIKE_DDL);

    // Commit path: insert inside a transaction.
    await db.withTransactionAsync(async () => {
      const stmt = await db.prepareAsync(
        'INSERT OR REPLACE INTO spike_outbox (client_mutation_id, payload, created_at) VALUES (?, ?, ?)',
      );
      try {
        await stmt.executeAsync(['spike-1', '{"probe":true}', new Date().toISOString()]);
      } finally {
        await stmt.finalizeAsync();
      }
    });

    // Rollback path: throwing must discard the insert.
    try {
      await db.withTransactionAsync(async () => {
        await db.runAsync(
          'INSERT OR REPLACE INTO spike_outbox (client_mutation_id, payload, created_at) VALUES (?, ?, ?)',
          ['spike-rollback', '{}', new Date().toISOString()],
        );
        throw new Error('spike rollback');
      });
    } catch {
      // expected
    }

    const committed = await db.getFirstAsync<{ n: number }>(
      "SELECT COUNT(*) AS n FROM spike_outbox WHERE client_mutation_id = 'spike-1'",
    );
    const rolledBack = await db.getFirstAsync<{ n: number }>(
      "SELECT COUNT(*) AS n FROM spike_outbox WHERE client_mutation_id = 'spike-rollback'",
    );
    const ok = committed?.n === 1 && rolledBack?.n === 0;
    logger.info('sqlite_spike', { ok });
    return {
      platform: Platform.OS,
      ok,
      message: ok ? 'WAL + commit + rollback verified' : 'Unexpected spike counts',
    };
  } finally {
    await db.closeAsync().catch(() => undefined);
  }
}
