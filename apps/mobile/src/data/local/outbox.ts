/**
 * The sync engine's side of the outbox: what to send next, and what an answer
 * or a failure means for it. Design: docs/PHASE_6_GATE2_DESIGN.md §5 and §6.
 */
import type { Medication, ScheduleWithSlots, UUID } from '@meditrack/types';

import { judge, judgeAfterArchive, wasArchived } from '../../domain/sync/judge';
import { nextStep, type Step } from '../../domain/sync/plan';
import { medicationRules, scheduleRules } from '../../domain/sync/records';
import type { SyncFacts } from '../../domain/sync/status';
import type { LocalDatabase, Writer } from './database';
import { claimFor, notePlansSent, type PlanClaim } from './plans';
import { dropPlans } from './unsent-plans';
import {
  follow,
  getMedication,
  getSchedule,
  hasUnsentAnswers,
  save,
  schedulesOf,
  type Context,
  type Kept,
} from './store';

/** Medications with something to send, longest waiting first. `at` null = don't wait for retry times. */
export const waitingMedications = (db: LocalDatabase, at: string | null): Promise<UUID[]> =>
  db.read(async (r) =>
    (
      await r.all<{ id: UUID }>(
        `SELECT medication_id AS id FROM outbox WHERE state IN ('pending', 'in_flight') AND medication_id IS NOT NULL
         GROUP BY medication_id
         HAVING ? IS NULL OR max(coalesce(next_attempt_at, '')) <= ?
         ORDER BY min(created_at), medication_id`,
        at,
        at,
      )
    ).map((x) => x.id),
  );

/** Identifies one request. An answer counts only while this is still what the outbox says was sent. */
export interface Ticket {
  entity: Kept['entity'];
  id: UUID;
  opId: string;
  revision: number;
}

/**
 * The next step for a medication. If it is a request, it is written down as
 * sent before it leaves, in the same transaction that decided it: whatever
 * happens then, the app knows that the server may have it.
 */
export function takeStep(
  db: LocalDatabase,
  medicationId: UUID,
  ctx: Context,
): Promise<{ step: Step; claim: PlanClaim | null; ticket: Ticket } | null> {
  return db.write(async (w) => {
    const medication = await getMedication(w, medicationId);
    if (!medication) return null;
    const schedules = await schedulesOf(w, medicationId);
    const step = nextStep({ medication, schedules, hasAnswers: await hasUnsentAnswers(w, medicationId) });
    if (!step) return null;
    const id = step.do === 'settle' ? step.id : step.record.id;
    const r: Kept =
      step.entity === 'medication' ? medication : schedules.find((s) => s.local.id === id)!;
    if (!r.entry) await save(w, ctx, r);
    let claim: PlanClaim | null = null;
    if (step.do !== 'settle') {
      const plans = await claimFor(w, ctx, r, step.record);
      claim = plans.claim;
      await w.run(
        `UPDATE outbox SET state = 'in_flight', expected_version = ?, sent_step = ?, sent_revision = ?,
           sent_payload = ?, sent_plans = ?, sent_at = ?, ever_sent = 1, updated_at = ?
         WHERE entity_type = ? AND entity_id = ?`,
        step.expectedVersion,
        step.do,
        r.revision,
        JSON.stringify(step.record),
        JSON.stringify(plans.rows),
        ctx.at,
        ctx.at,
        step.entity,
        id,
      );
    }
    const row = await w.get<{ op_id: string; sent_revision: number }>(
      'SELECT op_id, sent_revision FROM outbox WHERE entity_type = ? AND entity_id = ?',
      step.entity,
      id,
    );
    return { step, claim, ticket: { entity: step.entity, id, opId: row!.op_id, revision: row!.sent_revision } };
  });
}

export interface ServerView {
  /** The answer to the request itself, not something read afterwards. */
  own?: boolean;
  record: Medication | ScheduleWithSlots | null;
  /** For a medication whose archive this confirms: its schedule, read afterwards. */
  schedule?: ScheduleWithSlots | null;
}

/** Schedules to read again if `server` confirms an archive of ours. */
export const schedulesToReread = (
  db: LocalDatabase,
  t: Ticket,
  server: Medication | null,
): Promise<UUID[]> =>
  db.read(async (r) => {
    const m = server && (await getMedication(r, t.id));
    if (!m || m.local.deletedAt || !wasArchived(m.base, server)) return [];
    return (await schedulesOf(r, t.id))
      .filter((s) => s.base && !s.base.deletedAt && s.entry?.state !== 'conflict')
      .map((s) => s.local.id);
  });

/**
 * Stores what the server has. Returns 'settled' when the record moved on,
 * 'same' when the server hasn't changed and the work is still waiting, and
 * 'late' when the answer no longer belongs to anything.
 */
export function takeAnswer(
  db: LocalDatabase,
  t: Ticket,
  server: ServerView,
  ctx: Context,
): Promise<'settled' | 'same' | 'late'> {
  return db.write(async (w) => {
    const row = await w.get<SentRow>(
      'SELECT op_id, sent_revision, sent_plans FROM outbox WHERE entity_type = ? AND entity_id = ?',
      t.entity,
      t.id,
    );
    if (row?.op_id !== t.opId || row.sent_revision !== t.revision) return 'late';

    if (t.entity === 'medication') {
      const m = (await getMedication(w, t.id))!;
      const record = server.record as Medication | null;
      const verdict = judge(m, m.revision, record, medicationRules);
      const archived = verdict.is === 'confirmed' && wasArchived(m.base, record!);
      if (verdict.is === 'confirmed') await noteArrived(w, t, row, server.own ? record!.version : null);
      await follow(w, ctx, m, record, verdict);
      if (archived && server.schedule) {
        const s = await getSchedule(w, server.schedule.id);
        // Stored together with the archive: a crash in between would leave a false conflict.
        if (s && !m.local.deletedAt && s.entry?.state !== 'conflict') {
          await follow(w, ctx, s, server.schedule, judgeAfterArchive(s, s.revision, server.schedule, record!));
        }
      }
      return verdict.is === 'unchanged' ? 'same' : 'settled';
    }

    const s = (await getSchedule(w, t.id))!;
    const record = server.record as ScheduleWithSlots | null;
    const verdict = judge(s, s.revision, record, scheduleRules);
    if (verdict.is === 'confirmed') await noteArrived(w, t, row, server.own ? record!.version : null);
    await follow(w, ctx, s, record, verdict);
    return verdict.is === 'unchanged' ? 'same' : 'settled';
  });
}

interface SentRow {
  op_id: string;
  sent_revision: number | null;
  sent_plans: string | null;
}
/** `version` null = read back: it may be the same change by another device, with other plans before it. */
async function noteArrived(w: Writer, t: Ticket, row: SentRow, version: number | null): Promise<void> {
  if (row.sent_plans === null) return;
  const rows = JSON.parse(row.sent_plans) as number[];
  if (version !== null) return notePlansSent(w, t.entity, t.id, rows, version);
  // What is in force now is right either way, and the next download brings the rest.
  await dropPlans(w, t.entity, t.id, rows.slice(0, -1));
}

export type Failure = 'network' | 'auth' | 'unavailable' | 'unknown' | 'invalid' | 'permission';

/**
 * Puts a request back. `arrived` false = the server certainly didn't carry it
 * out, so there is nothing to look up. `final` = it waits for the user.
 * `counts` = the server did answer, so this was a real try.
 */
export function giveBack(
  db: LocalDatabase,
  t: Ticket,
  failure: Failure,
  o: { arrived: 'unknown' | false; final: boolean; retryAt: string | null; counts: boolean },
  ctx: Context,
): Promise<void> {
  return db.write(async (w) => {
    await w.run(
      `UPDATE outbox SET state = ?, last_error = ?, updated_at = ?,
         attempts = attempts + ?, next_attempt_at = ?
         ${o.arrived ? '' : ', sent_step = NULL, sent_revision = NULL, sent_payload = NULL, sent_plans = NULL, sent_at = NULL'}
       WHERE entity_type = ? AND entity_id = ? AND op_id = ? AND state IN ('pending', 'in_flight')`,
      o.final ? 'failed' : 'pending',
      failure,
      ctx.at,
      o.counts ? 1 : 0,
      o.retryAt,
      t.entity,
      t.id,
      t.opId,
    );
  });
}

export const attemptsOf = (db: LocalDatabase, t: Ticket): Promise<number> =>
  db.read(
    async (r) =>
      (
        await r.get<{ attempts: number }>(
          'SELECT attempts FROM outbox WHERE entity_type = ? AND entity_id = ?',
          t.entity,
          t.id,
        )
      )?.attempts ?? 0,
  );

/** For the status shown to the user, and for planning the next run. */
export const readFacts = (
  db: LocalDatabase,
): Promise<Omit<SyncFacts, 'running' | 'stopped'> & { lastSyncAt: string | null; retryAt: string | null }> =>
  db.read(async (r) => {
    const row = (await r.get<{
      waiting: number;
      conflicts: number;
      failed: number;
      last: string | null;
      retry: string | null;
    }>(`SELECT (SELECT count(*) FROM outbox) AS waiting,
          (SELECT count(*) FROM outbox WHERE state = 'conflict') AS conflicts,
          (SELECT count(*) FROM outbox WHERE state = 'failed') AS failed,
          (SELECT last_sync_at FROM meta) AS last,
          (SELECT min(next_attempt_at) FROM outbox WHERE state = 'pending') AS retry`))!;
    return {
      waiting: row.waiting,
      conflicts: row.conflicts,
      failed: row.failed,
      everSynced: row.last !== null,
      lastSyncAt: row.last,
      retryAt: row.retry,
    };
  });

const FULL_PULL_EVERY = 24 * 3_600_000;

/** Where to download from; null = everything. */
export const pullPosition = (db: LocalDatabase, at: string): Promise<string | null> =>
  db.read(async (r) => {
    const meta = (await r.get<{ pull_cursor: string | null; last_full_pull_at: string | null }>(
      'SELECT pull_cursor, last_full_pull_at FROM meta',
    ))!;
    const age = Date.parse(at) - Date.parse(meta.last_full_pull_at ?? '');
    // Also when the phone's clock went back: an age that makes no sense isn't trusted.
    return age >= 0 && age < FULL_PULL_EVERY ? meta.pull_cursor : null;
  });

/** Notes a run that left nothing to send. */
export const noteSynced = (db: LocalDatabase, at: string): Promise<unknown> =>
  db.write((w) =>
    w.run('UPDATE meta SET last_sync_at = ? WHERE NOT EXISTS (SELECT 1 FROM outbox)', at),
  );
