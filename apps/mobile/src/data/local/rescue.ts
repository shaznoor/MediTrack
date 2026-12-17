/**
 * Saves changes that were never sent from a damaged file into a new one.
 * Everything else is on the server and is downloaded again.
 * Design: docs/PHASE_6_GATE2_DESIGN.md §12.
 */
import type { UUID } from '@meditrack/types';

import { nextEntry, medicationRules, scheduleRules } from '../../domain/sync/records';
import type { LocalDatabase, OpenDriver, SqlDriver } from './database';
import {
  save,
  toMedication,
  toSchedule,
  type Kept,
  type KeptMedication,
  type KeptSchedule,
  type LocalMedicationRow,
  type LocalScheduleRow,
  type LocalSlotRow,
} from './store';

export interface RescueResult {
  /** Records with waiting changes that are safe in the new file. */
  rescued: number;
  /** Some changes may be gone, because part of the file couldn't be read. */
  lost: boolean;
}

/** No phone has nearly as many rows; used when the real number can't be read. */
const MOST_ROWS = 1 << 14;
/** Gives up on a table that can't be read at all, instead of trying every row. */
const MOST_QUERIES = 3_000;

/**
 * Reads a table around its damage: a range that fails is halved until only the
 * rows that really can't be read are left out.
 */
async function readAround<T>(
  driver: SqlDriver,
  table: string,
): Promise<{ rows: T[]; complete: boolean }> {
  const rows: T[] = [];
  let complete = true;
  let queries = 0;
  const read = async (from: number, to: number): Promise<void> => {
    if (++queries > MOST_QUERIES) {
      complete = false;
      return;
    }
    try {
      rows.push(...(await driver.all<T>(`SELECT * FROM ${table} WHERE rowid BETWEEN ? AND ?`, [from, to])));
    } catch {
      if (from === to) {
        complete = false;
        return;
      }
      const middle = Math.floor((from + to) / 2);
      await read(from, middle);
      await read(middle + 1, to);
    }
  };
  const last = await driver
    .all<{ n: number | null }>(`SELECT max(rowid) AS n FROM ${table}`, [])
    .then(([r]) => r?.n ?? 0)
    .catch(() => MOST_ROWS);
  if (last > 0) await read(1, last);
  return { rows, complete };
}

interface OutboxRow {
  entity_id: UUID;
  ever_sent: 0 | 1;
}

export async function rescueWaitingChanges(
  open: OpenDriver,
  damagedFile: string,
  db: LocalDatabase,
  at: string,
): Promise<RescueResult> {
  let driver: SqlDriver | null = null;
  try {
    driver = await open(damagedFile);
    const owner = await driver
      .all<{ owner_id: UUID }>('SELECT owner_id FROM meta', [])
      .then(([r]) => r?.owner_id)
      // Unreadable: the file's name says whose it is, and the new file refuses rows of anyone else.
      .catch(() => db.ownerId);
    if (owner !== db.ownerId) return { rescued: 0, lost: true };

    const medicationRows = await readAround<LocalMedicationRow>(driver, 'medications');
    const scheduleRows = await readAround<LocalScheduleRow>(driver, 'medication_schedules');
    const slotRows = await readAround<LocalSlotRow>(driver, 'schedule_slots');
    const outbox = await readAround<OutboxRow>(driver, 'outbox');
    const sent = new Map(outbox.rows.map((o) => [o.entity_id, o.ever_sent === 1]));

    /**
     * Open questions and unanswered requests are found again by the next sync,
     * which compares what is here with what the server has.
     */
    const pending = { state: 'pending', ever_sent: 1, sent_revision: null, sent_payload: null } as const;
    const prepare = <K extends Kept>(kept: K): K => {
      const entry = { state: 'pending', sent: null, everSent: sent.get(kept.local.id) ?? true } as const;
      return { ...kept, entry };
    };
    /** What waits is worked out from the records, so a damaged outbox loses nothing. */
    const isWaiting = (r: Kept) =>
      (r.entity === 'medication' ? nextEntry(r, medicationRules) : nextEntry(r, scheduleRules)) !== 'nothing';

    const medications: KeptMedication[] = [];
    const schedules = new Map<UUID, KeptSchedule[]>();
    let unreadable = !medicationRows.complete || !scheduleRows.complete;
    for (const row of medicationRows.rows) {
      try {
        medications.push(prepare(toMedication({ ...row, ...pending })));
      } catch {
        unreadable = true;
      }
    }
    for (const row of scheduleRows.rows) {
      try {
        const slots = slotRows.rows.filter((s) => s.schedule_id === row.id);
        const s = prepare(toSchedule({ ...row, ...pending }, slots));
        if (!isWaiting(s)) continue;
        // A schedule that silently lost a time is worse than one the user is told about.
        if (!slotRows.complete && !s.local.deletedAt) {
          unreadable = true;
          continue;
        }
        schedules.set(row.medication_id, [...(schedules.get(row.medication_id) ?? []), s]);
      } catch {
        unreadable = true;
      }
    }

    const result: RescueResult = { rescued: 0, lost: unreadable };
    for (const m of medications) {
      const group: Kept[] = [
        m,
        // Deleted ones first: only one may be current.
        ...(schedules.get(m.local.id) ?? []).sort(
          (a, b) => Number(!a.local.deletedAt) - Number(!b.local.deletedAt),
        ),
      ];
      schedules.delete(m.local.id);
      const waiting = group.filter(isWaiting).length;
      if (waiting === 0) continue;
      try {
        await db.write(async (w) => {
          for (const r of group) {
            // One entry per record, so the record's own id does as the name of the work.
            await save(w, { at, newId: () => r.local.id }, r);
          }
        });
        result.rescued += waiting;
      } catch {
        // Readable, but not valid any more. The others may still be.
        result.lost = true;
      }
    }
    // Schedules whose medication couldn't be read.
    if (schedules.size > 0) result.lost = true;
    return result;
  } catch {
    return { rescued: 0, lost: true };
  } finally {
    await driver?.close().catch(() => undefined);
  }
}
