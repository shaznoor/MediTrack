/**
 * Which account's data is open on this phone. Opens, switches, closes and
 * repairs the files, and never deletes changes that weren't sent unless the
 * user said so. No Expo import: the phone's parts are passed in.
 * Design: docs/PHASE_6_GATE2_DESIGN.md §9 and §12.
 */
import type { UUID } from '@meditrack/types';

import {
  databaseFileName,
  isDamage,
  LocalDatabaseError,
  openLocalDatabase,
  type LocalDatabase,
  type OpenDriver,
} from '../local/database';
import { readFacts } from '../local/outbox';
import { rescueWaitingChanges } from '../local/rescue';

/** Small notes that outlive a file. Never tokens or anything medical. */
export interface Notes {
  get(key: string): Promise<string | null>;
  set(key: string, value: string | null): Promise<void>;
}

interface FileNote {
  /** Which file is in use; a repair starts the next one. */
  generation: number;
  /** When it was last checked as a whole; null = check at the next start. */
  checkedAt: string | null;
  /** The damaged file before it, kept until the user has been told. */
  damaged: { generation: number; rescued: number; lost: boolean } | null;
}

export interface Account {
  userId: UUID;
  db: LocalDatabase;
  /** Aborted when the account is closed, so no request outlives it. */
  signal: AbortSignal;
  /** Set if its file had to be replaced and the user hasn't confirmed that yet. */
  repaired: { rescued: number; lost: boolean } | null;
}

/** Something running on the open account, such as the sync engine. */
export interface Attached {
  stop(): Promise<void>;
}

export type LeaveHow =
  /** Only if everything has been sent. */
  | 'if-synced'
  /** Leave the file for when the same person signs in again. */
  | 'keep'
  /** The user agreed to lose what wasn't sent. */
  | 'discard';

const CHECK_EVERY = 7 * 86_400_000;
const KEPT = 'meditrack.kept-accounts';
const noteKey = (userId: UUID) => `meditrack.file.${userId}`;

export function createAccounts({
  openDriver,
  remove,
  notes,
  now = () => new Date(),
  attach = () => null,
  report = () => undefined,
}: {
  openDriver: OpenDriver;
  remove: (fileName: string) => Promise<void>;
  notes: Notes;
  now?: () => Date;
  /** Called with each account that is opened. */
  attach?: (account: Account) => Attached | null;
  report?: (event: string, details?: Record<string, number | string>) => void;
}) {
  let current: { account: Account; abort: AbortController; attached: Attached | null } | null = null;
  /** Opening and closing one at a time, in the order asked for. */
  let tail: Promise<unknown> = Promise.resolve();
  const inTurn = <T>(job: () => Promise<T>): Promise<T> => {
    const run = tail.then(job);
    tail = run.catch(() => undefined);
    return run;
  };

  const readNote = async (userId: UUID): Promise<FileNote> => ({
    generation: 1,
    checkedAt: null,
    damaged: null,
    ...(JSON.parse((await notes.get(noteKey(userId))) ?? '{}') as Partial<FileNote>),
  });
  const writeNote = (userId: UUID, n: FileNote) => notes.set(noteKey(userId), JSON.stringify(n));

  const keptIds = async () => JSON.parse((await notes.get(KEPT)) ?? '[]') as UUID[];
  const setKept = async (userId: UUID, kept: boolean) => {
    const others = (await keptIds()).filter((id) => id !== userId);
    const next = kept ? [...others, userId] : others;
    await notes.set(KEPT, next.length > 0 ? JSON.stringify(next) : null);
  };

  const openFile = async (userId: UUID, note: FileNote) => {
    const db = await openLocalDatabase({
      userId,
      open: openDriver,
      now,
      generation: note.generation,
      // Found while in use: the next start looks at the whole file before trusting it.
      onDamage: () => {
        report('local_db_damaged');
        void readNote(userId)
          .then((n) => writeNote(userId, { ...n, checkedAt: null }))
          .catch(() => undefined);
      },
    });
    const due =
      note.checkedAt === null ||
      Math.abs(now().getTime() - Date.parse(note.checkedAt)) > CHECK_EVERY;
    if (!due) return db;
    try {
      const rows = await db.read((r) => r.all<{ quick_check: string }>('PRAGMA quick_check(1)'));
      if (rows[0]?.quick_check !== 'ok') throw new LocalDatabaseError('damaged');
      await writeNote(userId, { ...note, checkedAt: now().toISOString() });
      return db;
    } catch (e) {
      await db.close().catch(() => undefined);
      throw isDamage(e) ? new LocalDatabaseError('damaged') : e;
    }
  };

  /**
   * Starts a new file, saves what it can of the waiting changes, and keeps the
   * damaged one. Everything else is downloaded again.
   */
  const repair = async (userId: UUID, note: FileNote): Promise<[LocalDatabase, FileNote]> => {
    // A repair that was interrupted starts over with a clean file.
    const generation = note.generation + 1;
    await remove(databaseFileName(userId, generation)).catch(() => undefined);
    const db = await openLocalDatabase({ userId, open: openDriver, now, generation });
    const result = await rescueWaitingChanges(
      openDriver,
      databaseFileName(userId, note.generation),
      db,
      now().toISOString(),
    );
    const next: FileNote = {
      generation,
      checkedAt: now().toISOString(),
      damaged: { generation: note.generation, ...result },
    };
    await writeNote(userId, next); // From here on the new file counts.
    report('local_db_repaired', { rescued: result.rescued, lost: String(result.lost) });
    return [db, next];
  };

  const close = async () => {
    const closing = current;
    current = null;
    if (!closing) return;
    closing.abort.abort();
    await closing.attached?.stop();
    await closing.account.db.close().catch(() => undefined);
  };

  const openAccount = async (userId: UUID): Promise<Account> => {
    if (current?.account.userId === userId) return current.account;
    await close();
    let note = await readNote(userId);
    let db: LocalDatabase;
    try {
      db = await openFile(userId, note);
    } catch (e) {
      if (!(e instanceof LocalDatabaseError) || e.kind !== 'damaged') throw e;
      [db, note] = await repair(userId, note);
    }
    await setKept(userId, false);
    const abort = new AbortController();
    const account: Account = {
      userId,
      db,
      signal: abort.signal,
      repaired: note.damaged && { rescued: note.damaged.rescued, lost: note.damaged.lost },
    };
    current = { account, abort, attached: attach(account) };
    return account;
  };

  const removeFiles = async (userId: UUID) => {
    const note = await readNote(userId);
    for (let g = 1; g <= note.generation; g++) {
      await remove(databaseFileName(userId, g)).catch(() => undefined);
    }
    await notes.set(noteKey(userId), null);
  };

  return {
    current: (): Account | null => current?.account ?? null,

    /** When everything asked for so far has been done. */
    settled: (): Promise<void> => inTurn(async () => undefined),

    /** Opens this account's data, after closing any other. Rejects with LocalDatabaseError. */
    open: (userId: UUID): Promise<Account> => inTurn(() => openAccount(userId)),

    /** Closes the data and keeps it, for example because the server ended the session. */
    close: (): Promise<void> => inTurn(close),

    /** How many changes exist only on this phone. 0 if no data is open. */
    unsent: async (): Promise<number> =>
      current ? (await readFacts(current.account.db)).waiting : 0,

    /**
     * Signs out. Data goes last: if anything stops on the way, changes are left
     * over, never lost. Returns 'waiting' without doing anything if there is
     * something to send after all. If signing out fails, the account is open again.
     */
    leave: (how: LeaveHow, signOut: () => Promise<void>): Promise<'left' | 'waiting'> =>
      inTurn(async () => {
        const userId = current?.account.userId;
        // Asked of the file itself at this moment, not of what a screen showed earlier.
        const unsent = current ? (await readFacts(current.account.db)).waiting : 0;
        if (how === 'if-synced' && unsent > 0) return 'waiting';
        if (userId && how === 'keep' && unsent > 0) await setKept(userId, true);
        await close();
        try {
          await signOut();
        } catch (e) {
          if (userId) await openAccount(userId);
          throw e;
        }
        if (userId && !(how === 'keep' && unsent > 0)) await removeFiles(userId);
        return 'left';
      }),

    /** Removes everything this phone has of an account that no longer exists. */
    forget: (userId: UUID): Promise<void> =>
      inTurn(async () => {
        if (current?.account.userId === userId) await close();
        await removeFiles(userId);
        await setKept(userId, false);
      }),

    /** Whether changes of someone who signed out are waiting for them. */
    hasKept: async (): Promise<boolean> => (await keptIds()).length > 0,

    /** The user has read what happened to their data: the damaged file can go. */
    confirmRepair: (): Promise<void> =>
      inTurn(async () => {
        if (!current) return;
        const { account } = current;
        const note = await readNote(account.userId);
        if (note.damaged) {
          await remove(databaseFileName(account.userId, note.damaged.generation)).catch(() => undefined);
          await writeNote(account.userId, { ...note, damaged: null });
        }
        account.repaired = null;
      }),
  };
}
export type Accounts = ReturnType<typeof createAccounts>;
