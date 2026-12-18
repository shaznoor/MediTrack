/**
 * Reads and writes records with their sync details. Every function works inside
 * a job of the local database, so a change and its outbox entry are saved
 * together. The decisions come from `domain/sync`.
 * Design: docs/PHASE_6_GATE2_DESIGN.md §4.4 and §5.
 */
import type { Medication, ScheduleSlot, ScheduleWithSlots, UUID } from '@meditrack/types';

import type { ConflictKind, Verdict } from '../../domain/sync/judge';
import {
  medicationRules,
  nextEntry,
  scheduleRules,
  underMedication,
  type Entry,
  type EntryState,
  type Rules,
  type Tracked,
} from '../../domain/sync/records';
import { medicationFromRow, type MedicationRow } from '../medication-repository';
import { scheduleFromRow, type ScheduleRow, type SlotRow } from '../schedule-repository';
import type { Reader, SqlValue, Writer } from './database';
import { dropUnsentPlans } from './unsent-plans';

export interface Context {
  /** This phone's time, as ISO text. One value for a whole change. */
  at: string;
  newId: () => UUID;
  /** The timezone this phone is in, if it isn't to be asked for. */
  zone?: string;
}

export type EntryStateRow = EntryState;

/** A record as stored. `revision` rises with every change; screens see it as `version`. */
export type Kept = KeptMedication | KeptSchedule;
export interface KeptMedication extends Tracked<Medication> {
  entity: 'medication';
  revision: number;
}
export interface KeptSchedule extends Tracked<ScheduleWithSlots> {
  entity: 'schedule';
  revision: number;
}

/** What `conflicts.server_json` holds. */
export interface ServerSide<T = Medication | ScheduleWithSlots> {
  /** The server's copy of the same record; null if it never had it. */
  record: T | null;
  /** Another current schedule the medication has on the server. */
  other: ScheduleWithSlots | null;
}
export interface Conflict<T = Medication | ScheduleWithSlots> extends ServerSide<T> {
  kind: ConflictKind;
  /** Of the copy to show: `record`, or `other` if that replaced it. */
  serverVersion: number;
}

// ---- Rows ---------------------------------------------------------------------

type Stored<T> = { [K in keyof T]: T[K] extends boolean ? 0 | 1 : T[K] };
interface SyncColumns {
  base_json: string | null;
  local_revision: number;
  state: EntryState | null;
  ever_sent: 0 | 1 | null;
  sent_revision: number | null;
  sent_payload: string | null;
}

const JOIN = (entity: Kept['entity']) =>
  `LEFT JOIN outbox o ON o.entity_type = '${entity}' AND o.entity_id = r.id`;
const ENTRY = 'o.state, o.ever_sent, o.sent_revision, o.sent_payload';

function syncPart<T>(r: SyncColumns): { base: T | null; entry: Entry<T> | null; revision: number } {
  return {
    base: r.base_json === null ? null : (JSON.parse(r.base_json) as T),
    revision: r.local_revision,
    entry: r.state && {
      state: r.state,
      everSent: r.ever_sent === 1,
      sent:
        r.sent_payload === null
          ? null
          : { record: JSON.parse(r.sent_payload) as T, revision: r.sent_revision! },
    },
  };
}

export type LocalMedicationRow = Stored<Omit<MedicationRow, 'version'>> & SyncColumns;

export const toMedication = (r: LocalMedicationRow): KeptMedication => ({
  entity: 'medication',
  local: medicationFromRow({ ...r, is_active: r.is_active === 1, version: r.local_revision }),
  ...syncPart<Medication>(r),
});

export type LocalScheduleRow = Stored<Omit<ScheduleRow, 'version' | 'slots' | 'days_of_week'>> &
  SyncColumns & { days_of_week: string | null };

export type LocalSlotRow = Stored<SlotRow>;

export const toSchedule = (r: LocalScheduleRow, slots: LocalSlotRow[]): KeptSchedule => ({
  entity: 'schedule',
  local: scheduleFromRow({
    ...r,
    days_of_week: r.days_of_week === null ? null : (JSON.parse(r.days_of_week) as number[]),
    is_active: r.is_active === 1,
    version: r.local_revision,
    slots: slots.map((s) => ({ ...s, is_active: s.is_active === 1 })),
  }),
  ...syncPart<ScheduleWithSlots>(r),
});

// ---- Reading ------------------------------------------------------------------

export async function findMedications(
  db: Reader,
  where: string,
  ...values: SqlValue[]
): Promise<KeptMedication[]> {
  const rows = await db.all<LocalMedicationRow>(
    `SELECT r.*, ${ENTRY} FROM medications r ${JOIN('medication')} WHERE ${where}`,
    ...values,
  );
  return rows.map(toMedication);
}
export const getMedication = async (db: Reader, id: UUID) =>
  (await findMedications(db, 'r.id = ?', id))[0] ?? null;

/** Schedules with all their slots, deleted ones included. */
export async function findSchedules(
  db: Reader,
  where: string,
  ...values: SqlValue[]
): Promise<KeptSchedule[]> {
  const rows = await db.all<LocalScheduleRow>(
    `SELECT r.*, ${ENTRY} FROM medication_schedules r ${JOIN('schedule')} WHERE ${where}`,
    ...values,
  );
  if (rows.length === 0) return [];
  const slots = await db.all<LocalSlotRow>(
    `SELECT * FROM schedule_slots WHERE schedule_id IN (SELECT r.id FROM medication_schedules r WHERE ${where})`,
    ...values,
  );
  const bySchedule = new Map<UUID, LocalSlotRow[]>();
  for (const s of slots) bySchedule.set(s.schedule_id, [...(bySchedule.get(s.schedule_id) ?? []), s]);
  return rows.map((r) => toSchedule(r, bySchedule.get(r.id) ?? []));
}
export const getSchedule = async (db: Reader, id: UUID) =>
  (await findSchedules(db, 'r.id = ?', id))[0] ?? null;
export const schedulesOf = (db: Reader, medicationId: UUID) =>
  findSchedules(db, 'r.medication_id = ?', medicationId);
export const currentSchedule = async (db: Reader, medicationId: UUID) =>
  (await findSchedules(db, 'r.medication_id = ? AND r.deleted_at IS NULL', medicationId))[0] ?? null;

export async function getConflict<T = Medication | ScheduleWithSlots>(
  db: Reader,
  entity: Kept['entity'],
  id: UUID,
): Promise<Conflict<T> | null> {
  const r = await db.get<{ kind: ConflictKind; server_json: string; server_version: number }>(
    'SELECT kind, server_json, server_version FROM conflicts WHERE entity_type = ? AND entity_id = ?',
    entity,
    id,
  );
  return (
    r && { kind: r.kind, serverVersion: r.server_version, ...(JSON.parse(r.server_json) as ServerSide<T>) }
  );
}

// ---- Writing ------------------------------------------------------------------

export const upsert = (db: Writer, table: string, key: string, row: Record<string, SqlValue>) => {
  const names = Object.keys(row);
  return db.run(
    `INSERT INTO ${table} (${names.join(', ')}) VALUES (${names.map(() => '?').join(', ')})
     ON CONFLICT (${key}) DO UPDATE SET ${names.map((n) => `${n} = excluded.${n}`).join(', ')}`,
    ...Object.values(row),
  );
};
const flag = (b: boolean) => (b ? 1 : 0);

async function writeSlots(db: Writer, s: ScheduleWithSlots, at: string): Promise<void> {
  // Times may be swapped between slots, so every one is freed first.
  await db.run('UPDATE schedule_slots SET is_active = 0 WHERE schedule_id = ?', s.id);
  const write = (x: ScheduleSlot) =>
    upsert(db, 'schedule_slots', 'id', {
      id: x.id,
      schedule_id: s.id,
      user_id: s.userId,
      local_time: x.localTime,
      label: x.label,
      sort_order: x.sortOrder,
      is_active: flag(x.isActive),
      effective_from: x.effectiveFrom,
      version: x.version,
      deleted_at: x.deletedAt,
      created_at: x.createdAt,
      updated_at: x.updatedAt,
    });
  for (const x of s.slots) await write(x);
  // Slots the new copy doesn't mention stay as deleted rows; their ids are never used again.
  await db.run(
    `UPDATE schedule_slots SET deleted_at = ?, is_active = 1 WHERE schedule_id = ? AND deleted_at IS NULL
       AND id NOT IN (SELECT value FROM json_each(?))`,
    at,
    s.id,
    JSON.stringify(s.slots.map((x) => x.id)),
  );
}

async function write(db: Writer, ctx: Context, r: Kept): Promise<void> {
  const common = {
    id: r.local.id,
    user_id: r.local.userId,
    start_date: r.local.startDate,
    end_date: r.local.endDate,
    is_active: flag(r.local.isActive),
    deleted_at: r.local.deletedAt,
    created_at: r.local.createdAt,
    updated_at: r.local.updatedAt,
    base_version: r.base?.version ?? null,
    base_json: r.base && JSON.stringify(r.base),
    local_revision: r.revision,
    changed_at: ctx.at,
  };
  if (r.entity === 'medication') {
    const m = r.local;
    await upsert(db, 'medications', 'id', {
      ...common,
      name: m.name,
      generic_name: m.genericName,
      dosage_amount: m.dosageAmount,
      dosage_unit: m.dosageUnit,
      form: m.form,
      route: m.route,
      instructions: m.instructions,
      color: m.color,
      icon: m.icon,
      notes: m.notes,
    });
  } else {
    const s = r.local;
    await upsert(db, 'medication_schedules', 'id', {
      ...common,
      medication_id: s.medicationId,
      frequency_type: s.frequencyType,
      interval_days: s.intervalDays,
      days_of_week: s.daysOfWeek && JSON.stringify(s.daysOfWeek),
      timezone_mode: s.timezoneMode,
      timezone: s.timezone,
      effective_from: s.effectiveFrom,
    });
    await writeSlots(db, s, ctx.at);
  }
}

const medicationIdOf = (r: Kept) =>
  r.entity === 'medication' ? r.local.id : r.local.medicationId;

/** Drops what was waiting, and the open decision with it. */
export async function clearEntry(db: Writer, r: Kept): Promise<void> {
  r.entry = null;
  await db.run('DELETE FROM outbox WHERE entity_type = ? AND entity_id = ?', r.entity, r.local.id);
  const ended = await db.run(
    'DELETE FROM conflicts WHERE entity_type = ? AND entity_id = ?',
    r.entity,
    r.local.id,
  );
  // Server copies held back by the conflict may be older than the saved position: download all again.
  if (ended > 0) await db.run('UPDATE meta SET last_full_pull_at = NULL');
}

/** Removes a record the server never heard of. */
export async function forget(db: Writer, r: Kept): Promise<void> {
  await clearEntry(db, r);
  await dropUnsentPlans(db, r.entity, r.local.id);
  if (r.entity === 'schedule') {
    await db.run('DELETE FROM schedule_slots WHERE schedule_id = ?', r.local.id);
    await db.run('DELETE FROM medication_schedules WHERE id = ?', r.local.id);
  } else {
    await db.run('DELETE FROM medications WHERE id = ?', r.local.id);
  }
}

/** Doses of this medication were recorded, and the server has none of it yet. */
export const hasUnsentAnswers = async (r: Reader, medicationId: UUID): Promise<boolean> =>
  (await r.get('SELECT 1 FROM dose_logs WHERE medication_id = ? AND version IS NULL LIMIT 1', medicationId)) !== null;

/** `nextEntry` with the rules that belong to the record. */
const next = (r: Kept) =>
  r.entity === 'medication' ? nextEntry(r, medicationRules) : nextEntry(r, scheduleRules);

/** Saves the record and works out its outbox entry. Returns false if nothing was left to keep. */
export async function save(db: Writer, ctx: Context, r: Kept): Promise<boolean> {
  let operation = next(r);
  // Deleted before the server ever had it. Its recorded doses need it there, so it is sent first and deleted then.
  if (
    (operation === 'forget' || operation === 'nothing') &&
    r.entity === 'medication' &&
    !r.base &&
    (await hasUnsentAnswers(db, r.local.id))
  ) {
    operation = 'CREATE';
  }
  if (operation === 'forget') {
    await forget(db, r);
    return false;
  }
  await write(db, ctx, r);
  if (operation === 'nothing') {
    await clearEntry(db, r);
    return true;
  }
  r.entry ??= { state: 'pending', sent: null, everSent: false };
  const old = await db.get<{
    op_id: string;
    created_at: string;
    sent_step: string;
    sent_at: string;
    sent_plans: string | null;
    attempts: number;
    next_attempt_at: string | null;
  }>(
    'SELECT op_id, created_at, sent_step, sent_at, sent_plans, attempts, next_attempt_at FROM outbox WHERE entity_type = ? AND entity_id = ?',
    r.entity,
    r.local.id,
  );
  const { sent } = r.entry;
  await upsert(db, 'outbox', 'entity_type, entity_id', {
    op_id: old?.op_id ?? ctx.newId(),
    owner_id: r.local.userId,
    entity_type: r.entity,
    entity_id: r.local.id,
    medication_id: medicationIdOf(r),
    // Pausing and resuming are changes of a schedule; only medications are archived.
    operation:
      r.entity === 'schedule' && (operation === 'ARCHIVE' || operation === 'RESTORE')
        ? 'UPDATE'
        : operation,
    state: r.entry.state,
    expected_version: r.base?.version ?? null,
    sent_step: sent && old ? old.sent_step : null,
    sent_revision: sent && old ? sent.revision : null,
    sent_payload: sent && old ? JSON.stringify(sent.record) : null,
    sent_at: sent && old ? old.sent_at : null,
    sent_plans: sent && old ? old.sent_plans : null,
    ever_sent: flag(r.entry.everSent),
    attempts: old?.attempts ?? 0,
    next_attempt_at: old?.next_attempt_at ?? null,
    last_error: null,
    created_at: old?.created_at ?? ctx.at,
    updated_at: ctx.at,
  });
  return true;
}

/** The user changed something. A refused change is worth sending again once it has been edited. */
export async function change<R extends Kept>(
  db: Writer,
  ctx: Context,
  r: R,
  local: Partial<R['local']>,
): Promise<boolean> {
  r.local = { ...r.local, ...local, updatedAt: ctx.at };
  r.revision++;
  if (r.entry?.state === 'failed') r.entry.state = 'pending';
  const left = await save(db, ctx, r);
  await db.run(
    'UPDATE outbox SET attempts = 0, next_attempt_at = NULL WHERE entity_type = ? AND entity_id = ?',
    r.entity,
    r.local.id,
  );
  return left;
}

/** Takes the server's copy. The number screens check moves only if something they show has changed. */
export async function replace<T extends Medication | ScheduleWithSlots>(
  db: Writer,
  ctx: Context,
  r: Kept,
  server: T,
): Promise<void> {
  const kept = r as Kept & Tracked<T>;
  const rules = (r.entity === 'medication' ? medicationRules : scheduleRules) as unknown as Rules<T>;
  if (rules.isChanged(server, kept.local)) r.revision++;
  kept.local = server;
  kept.base = server;
  await clearEntry(db, r);
  await save(db, ctx, r);
}

/**
 * Carries out what `domain/sync/judge` decided about a server copy. `other` is
 * another current schedule on the server, if that is part of the conflict.
 */
export async function follow<T extends Medication | ScheduleWithSlots>(
  db: Writer,
  ctx: Context,
  r: Kept,
  server: T | null,
  verdict: Verdict,
  other: ScheduleWithSlots | null = null,
): Promise<void> {
  const kept = r as Kept & Tracked<T>;
  switch (verdict.is) {
    case 'unchanged':
      if (r.entry) {
        r.entry.sent = null;
        if (r.entry.state === 'in_flight') r.entry.state = 'pending';
      }
      await save(db, ctx, r);
      return;
    case 'confirmed':
      if (verdict.adopt) {
        await replace(db, ctx, r, server!);
        return;
      }
      // Confirmed work is done; what is still different becomes new work with a new id.
      await clearEntry(db, r);
      kept.base = server;
      await save(db, ctx, r);
      return;
    case 'conflict':
      await openConflict(db, ctx, r, verdict.kind, { record: server, other });
      return;
    case 'missing':
      r.entry = { state: 'failed', sent: null, everSent: true };
      await save(db, ctx, r);
      await db.run(
        "UPDATE outbox SET last_error = 'unknown' WHERE entity_type = ? AND entity_id = ?",
        r.entity,
        r.local.id,
      );
  }
}

/** Keeps both versions until the user decides. The record itself stays as it is. */
export async function openConflict(
  db: Writer,
  ctx: Context,
  r: Kept,
  kind: ConflictKind,
  server: ServerSide,
): Promise<void> {
  r.entry = { state: 'conflict', sent: null, everSent: true };
  // Written directly: with nothing of its own waiting, the record has no entry to update.
  const old = await db.get<{ op_id: string; created_at: string }>(
    'SELECT op_id, created_at FROM outbox WHERE entity_type = ? AND entity_id = ?',
    r.entity,
    r.local.id,
  );
  await upsert(db, 'outbox', 'entity_type, entity_id', {
    op_id: old?.op_id ?? ctx.newId(),
    owner_id: r.local.userId,
    entity_type: r.entity,
    entity_id: r.local.id,
    medication_id: medicationIdOf(r),
    operation: r.local.deletedAt ? 'DELETE' : 'UPDATE',
    state: 'conflict',
    expected_version: r.base?.version ?? null,
    sent_step: null,
    sent_revision: null,
    sent_payload: null,
    sent_at: null,
    sent_plans: null,
    ever_sent: 1,
    last_error: 'conflict',
    created_at: old?.created_at ?? ctx.at,
    updated_at: ctx.at,
  });
  // Our side as it was when the question first came up.
  const first = await db.get<{ base_json: string | null; local_json: string; detected_at: string }>(
    'SELECT base_json, local_json, detected_at FROM conflicts WHERE entity_type = ? AND entity_id = ?',
    r.entity,
    r.local.id,
  );
  await upsert(db, 'conflicts', 'entity_type, entity_id', {
    entity_type: r.entity,
    entity_id: r.local.id,
    owner_id: r.local.userId,
    medication_id: medicationIdOf(r),
    kind,
    server_json: JSON.stringify(server),
    server_version: shown(server).version,
    base_json: first ? first.base_json : r.base && JSON.stringify(r.base),
    local_json: first?.local_json ?? JSON.stringify(r.local),
    detected_at: first?.detected_at ?? ctx.at,
    updated_at: ctx.at,
  });
}

/** What the user is shown as the other version. */
export const shown = (s: ServerSide) =>
  s.other && (!s.record || s.record.deletedAt) ? s.other : s.record!;

// ---- A medication with its schedules --------------------------------------------

/** Deleted together with its medication or by itself; its slots go with it, as on the server. */
export const deletedSchedule = (s: ScheduleWithSlots, at: string): ScheduleWithSlots => ({
  ...s,
  deletedAt: s.deletedAt ?? at,
  slots: s.slots.map((x) => ({ ...x, deletedAt: x.deletedAt ?? at })),
});

/** Archiving pauses the schedule; restoring doesn't resume it. */
export async function pauseSchedule(db: Writer, ctx: Context, medicationId: UUID): Promise<void> {
  const s = await currentSchedule(db, medicationId);
  if (s?.local.isActive) await change(db, ctx, s, { isActive: false });
}

/**
 * Makes the schedules fit their medication after either changed: paused under
 * an archived one, deleted with a deleted one. Nothing is ever sent for the
 * schedule of a deleted medication, because the server deletes it too.
 */
export async function fitSchedules(db: Writer, ctx: Context, m: Medication): Promise<void> {
  for (const s of await schedulesOf(db, m.id)) {
    if (m.deletedAt) {
      if (!s.base && !s.entry?.everSent) {
        await forget(db, s);
        continue;
      }
      await clearEntry(db, s);
      if (!s.local.deletedAt) {
        s.local = deletedSchedule(s.local, m.deletedAt);
        s.revision++;
        await write(db, ctx, s);
      }
    } else {
      const fitted = underMedication(s.local, m);
      if (fitted !== s.local) await change(db, ctx, s, fitted);
    }
  }
}
