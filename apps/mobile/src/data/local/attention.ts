/**
 * What the user has to look at: changes made on two devices, and changes the
 * server refused. Design: docs/PHASE_6_GATE2_DESIGN.md §7 and §13 of Gate 1.
 */
import type { Medication, ScheduleWithSlots, UUID } from '@meditrack/types';

import { kindOfConflict, type ConflictKind } from '../../domain/sync/judge';
import type { LocalDatabase, Reader } from './database';
import {
  clearEntry,
  currentSchedule,
  fitSchedules,
  forget,
  getConflict,
  getMedication,
  getSchedule,
  replace,
  schedulesOf,
  shown,
  type Context,
  type Conflict,
} from './store';
import { dropUnsentPlans } from './unsent-plans';

export type Entity = 'medication' | 'schedule';

export interface AttentionItem {
  entity: Entity;
  id: UUID;
  medicationId: UUID;
  /** The medication's name on this phone. */
  name: string;
  state: 'conflict' | 'failed';
  /** Stopped on another device, while this phone goes on reminding. */
  stoppedThere: 'deleted' | 'archived' | 'paused' | null;
}

/** Both sides of a question, as they are now. `theirs` is what the user is shown. */
export type ConflictView = {
  kind: ConflictKind;
  name: string;
  serverVersion: number;
  stoppedThere: AttentionItem['stoppedThere'];
} & (
  | { entity: 'medication'; mine: Medication; theirs: Medication }
  | { entity: 'schedule'; mine: ScheduleWithSlots; theirs: ScheduleWithSlots }
);

const stoppedThere = (
  entity: Entity,
  running: boolean,
  theirs: { isActive: boolean; deletedAt: string | null },
): AttentionItem['stoppedThere'] => {
  if (!running) return null;
  if (theirs.deletedAt) return 'deleted';
  if (theirs.isActive) return null;
  return entity === 'medication' ? 'archived' : 'paused';
};

const isRunning = async (r: Reader, medicationId: UUID) => {
  const m = await getMedication(r, medicationId);
  const s = await currentSchedule(r, medicationId);
  return !!m && m.local.isActive && !m.local.deletedAt && !!s?.local.isActive;
};

export const listAttention = (db: LocalDatabase): Promise<AttentionItem[]> =>
  db.read(async (r) => {
    const rows = await r.all<{
      entity: Entity;
      id: UUID;
      medicationId: UUID;
      name: string;
      state: 'conflict' | 'failed';
    }>(
      `SELECT o.entity_type AS entity, o.entity_id AS id, o.medication_id AS medicationId, m.name, o.state
       FROM outbox o JOIN medications m ON m.id = o.medication_id
       WHERE o.state IN ('conflict', 'failed') ORDER BY m.name, o.entity_type`,
    );
    const items: AttentionItem[] = [];
    for (const row of rows) {
      const c = row.state === 'conflict' ? await getConflict(r, row.entity, row.id) : null;
      items.push({
        ...row,
        stoppedThere: c
          ? stoppedThere(row.entity, await isRunning(r, row.medicationId), shown(c))
          : null,
      });
    }
    return items;
  });

/** Null if the question has been settled meanwhile. */
export const readConflict = (
  db: LocalDatabase,
  entity: Entity,
  id: UUID,
): Promise<ConflictView | null> =>
  db.read(async (r) => {
    const conflict = await getConflict(r, entity, id);
    if (!conflict) return null;
    const { serverVersion } = conflict;
    if (entity === 'medication') {
      const { local: mine } = (await getMedication(r, id))!;
      const theirs = (conflict as Conflict<Medication>).record!;
      return {
        entity,
        kind: kindOfConflict(mine, theirs),
        name: mine.name,
        serverVersion,
        stoppedThere: stoppedThere(entity, await isRunning(r, id), theirs),
        mine,
        theirs,
      };
    }
    const { local: mine } = (await getSchedule(r, id))!;
    const theirs = shown(conflict) as ScheduleWithSlots;
    return {
      entity,
      kind: conflict.record ? kindOfConflict(mine, theirs) : 'second_schedule',
      name: (await getMedication(r, mine.medicationId))!.local.name,
      serverVersion,
      stoppedThere: stoppedThere(entity, await isRunning(r, mine.medicationId), theirs),
      mine,
      theirs,
    };
  });

/** Sends a refused change once more, for example after an update of the app. */
export const retryRefused = (db: LocalDatabase, entity: Entity, id: UUID, at: string): Promise<unknown> =>
  db.write((w) =>
    w.run(
      `UPDATE outbox SET state = 'pending', attempts = 0, next_attempt_at = NULL, last_error = NULL, updated_at = ?
       WHERE entity_type = ? AND entity_id = ? AND state = 'failed'`,
      at,
      entity,
      id,
    ),
  );

/** Gives up a refused change: back to what the server has, or nothing if it never took it. */
export const discardRefused = (
  db: LocalDatabase,
  entity: Entity,
  id: UUID,
  ctx: Context,
): Promise<void> =>
  db.write(async (w) => {
    const r = entity === 'medication' ? await getMedication(w, id) : await getSchedule(w, id);
    if (r?.entry?.state !== 'failed') return;
    await dropUnsentPlans(w, r.entity, r.local.id);
    if (r.base) {
      const { base } = r;
      await clearEntry(w, r);
      await replace(w, ctx, r, base);
    } else {
      // A schedule can't have reached the server without its medication.
      if (r.entity === 'medication') {
        for (const s of await schedulesOf(w, id)) await forget(w, s);
      }
      await forget(w, r);
    }
    const m = await getMedication(w, r.entity === 'medication' ? id : r.local.medicationId);
    if (m) await fitSchedules(w, ctx, m.local);
  });
