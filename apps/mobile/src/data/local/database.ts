/**
 * Opens one account's database and runs all work on it, one job at a time.
 * No Expo import: the phone passes its driver in, tests pass Node's.
 * Design: docs/PHASE_6_GATE2_DESIGN.md §4.
 */
import type { UUID } from '@meditrack/types';

import { MIGRATIONS } from './schema';

export type SqlValue = string | number | null;

/** The few calls used from a SQLite library. Each must act on the same, unshared connection. */
export interface SqlDriver {
  /** Any number of statements, without values. */
  exec(sql: string): Promise<void>;
  run(sql: string, values: SqlValue[]): Promise<{ changes: number }>;
  all<T>(sql: string, values: SqlValue[]): Promise<T[]>;
  close(): Promise<void>;
}
export type OpenDriver = (fileName: string) => Promise<SqlDriver>;

export type LocalDatabaseErrorKind =
  /** The user id can't name a file. */
  | 'invalid-user'
  /** The file belongs to another account. It was not read further. */
  | 'wrong-owner'
  /** Written by a newer version of the app. */
  | 'newer'
  /** SQLite can't read it, or it isn't ours. Never deleted here. */
  | 'damaged'
  /** Couldn't be opened or upgraded. Unchanged; worth trying again. */
  | 'failed'
  | 'closed';

/** Carries no SQL, values or ids, so it is safe to log. */
export class LocalDatabaseError extends Error {
  readonly kind: LocalDatabaseErrorKind;
  constructor(kind: LocalDatabaseErrorKind) {
    super(`local database: ${kind}`);
    this.name = 'LocalDatabaseError';
    this.kind = kind;
  }
}

export interface Reader {
  all<T>(sql: string, ...values: SqlValue[]): Promise<T[]>;
  get<T>(sql: string, ...values: SqlValue[]): Promise<T | null>;
}
export interface Writer extends Reader {
  /** Returns how many rows changed. */
  run(sql: string, ...values: SqlValue[]): Promise<number>;
}

/**
 * Jobs run strictly one after another, so nothing can slip into an open
 * transaction. Inside a job: no network, no timers, and never wait for another
 * job of the same database, as that would wait forever.
 */
export interface LocalDatabase {
  readonly ownerId: UUID;
  /** Sees one unchanging state, as no write can run meanwhile. */
  read<T>(job: (db: Reader) => Promise<T>): Promise<T>;
  /** One transaction: everything in the job is saved, or nothing. */
  write<T>(job: (db: Writer) => Promise<T>): Promise<T>;
  /** Lets jobs already asked for finish; later ones are refused. */
  close(): Promise<void>;
}

const UUID_PATTERN = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;

/**
 * The id is checked because it becomes part of a file name. `generation` counts
 * the files an account has had: a repair starts a new one and keeps the damaged one.
 */
export function databaseFileName(userId: UUID, generation = 1): string {
  if (!UUID_PATTERN.test(userId)) throw new LocalDatabaseError('invalid-user');
  return `meditrack-${userId}${generation > 1 ? `-${generation}` : ''}.db`;
}

/** SQLite's own words for a file it can't make sense of. */
export const isDamage = (e: unknown) =>
  (e instanceof LocalDatabaseError && e.kind === 'damaged') ||
  /malformed|not a database|SQLITE_CORRUPT|SQLITE_NOTADB/i.test(String((e as Error)?.message));

async function transaction<T>(driver: SqlDriver, job: () => Promise<T>): Promise<T> {
  // Takes the write lock now, so a job can't fail halfway for lack of it.
  await driver.exec('BEGIN IMMEDIATE');
  try {
    const result = await job();
    await driver.exec('COMMIT');
    return result;
  } catch (e) {
    // SQLite may have undone it already (a full disk, for example); the first error is the one to report.
    await driver.exec('ROLLBACK').catch(() => undefined);
    throw e;
  }
}

async function pragma(driver: SqlDriver, name: string): Promise<SqlValue | undefined> {
  const [row] = await driver.all<Record<string, SqlValue>>(`PRAGMA ${name}`, []);
  return row && Object.values(row)[0];
}

async function prepare(
  driver: SqlDriver,
  ownerId: UUID,
  now: string,
  migrations: readonly string[],
): Promise<void> {
  // Per connection, and foreign keys can't be turned on inside a transaction.
  // FULL: a save the user was told about survives the battery running out.
  await driver.exec(
    'PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 5000; PRAGMA journal_mode = WAL; ' +
      'PRAGMA synchronous = FULL; PRAGMA secure_delete = ON;',
  );
  if ((await pragma(driver, 'foreign_keys')) !== 1) throw new LocalDatabaseError('failed');

  const version = Number(await pragma(driver, 'user_version'));
  if (version > migrations.length) throw new LocalDatabaseError('newer');
  if (version === 0) {
    // Creating a file is all or nothing, so tables without a version aren't ours.
    const tables = await driver.all("SELECT 1 FROM sqlite_schema WHERE type = 'table' LIMIT 1", []);
    if (tables.length > 0) throw new LocalDatabaseError('damaged');
  } else {
    await checkOwner(driver, ownerId); // Before anything in it is changed.
  }

  for (let v = version; v < migrations.length; v++) {
    await transaction(driver, async () => {
      await driver.exec(migrations[v]!);
      if (v === 0) {
        await driver.run('INSERT INTO meta (id, owner_id, created_at) VALUES (1, ?, ?)', [ownerId, now]);
      }
      const broken = await driver.all('PRAGMA foreign_key_check', []);
      if (broken.length > 0) throw new LocalDatabaseError('failed');
      await driver.exec(`PRAGMA user_version = ${v + 1}`);
    });
  }
  // Anything being sent when the app stopped: its result is unknown, so it is
  // looked into again. The frozen copy of what was sent stays.
  await driver.run("UPDATE outbox SET state = 'pending' WHERE state = 'in_flight'", []);
}

async function checkOwner(driver: SqlDriver, ownerId: UUID): Promise<void> {
  const rows = await driver.all<{ owner_id: string }>('SELECT owner_id FROM meta', []);
  if (rows.length !== 1) throw new LocalDatabaseError('damaged');
  if (rows[0]!.owner_id !== ownerId) throw new LocalDatabaseError('wrong-owner');
}

/** Opens, creates or upgrades the account's file. On any failure the file is closed and kept as it was. */
export async function openLocalDatabase({
  userId,
  open,
  now = () => new Date(),
  migrations = MIGRATIONS,
  generation,
  onDamage = () => undefined,
}: {
  userId: UUID;
  open: OpenDriver;
  now?: () => Date;
  migrations?: readonly string[];
  generation?: number;
  /** A job found the file damaged. The job fails as usual. */
  onDamage?: () => void;
}): Promise<LocalDatabase> {
  const fileName = databaseFileName(userId, generation);
  let driver: SqlDriver | null = null;
  try {
    driver = await open(fileName);
    await prepare(driver, userId, now().toISOString(), migrations);
  } catch (e) {
    await driver?.close().catch(() => undefined);
    if (e instanceof LocalDatabaseError) throw e;
    throw new LocalDatabaseError(isDamage(e) ? 'damaged' : 'failed');
  }
  return createQueue(driver, userId, onDamage);
}

function createQueue(driver: SqlDriver, ownerId: UUID, onDamage: () => void): LocalDatabase {
  let tail: Promise<unknown> = Promise.resolve();
  let closing: Promise<void> | null = null;

  const enqueue = <T>(job: () => Promise<T>): Promise<T> => {
    const run = tail.then(job);
    tail = run.catch((e: unknown) => {
      if (isDamage(e)) onDamage();
    });
    return run;
  };
  /** Access that ends with its job: a forgotten `await` fails instead of running later, elsewhere. */
  const lend = async <T>(job: (db: Writer) => Promise<T>): Promise<T> => {
    let active = true;
    const checkActive = () => {
      if (!active) throw new Error('local database: used after its job ended');
    };
    const db: Writer = {
      async all<R>(sql: string, ...values: SqlValue[]) {
        checkActive();
        return driver.all<R>(sql, values);
      },
      async get<R>(sql: string, ...values: SqlValue[]) {
        checkActive();
        return (await driver.all<R>(sql, values))[0] ?? null;
      },
      async run(sql, ...values) {
        checkActive();
        return (await driver.run(sql, values)).changes;
      },
    };
    try {
      return await job(db);
    } finally {
      active = false;
    }
  };
  const refuse = () => Promise.reject(new LocalDatabaseError('closed'));

  return {
    ownerId,
    read: (job) => (closing ? refuse() : enqueue(() => lend(job))),
    write: (job) => (closing ? refuse() : enqueue(() => transaction(driver, () => lend(job)))),
    close: () => (closing ??= enqueue(() => driver.close())),
  };
}
