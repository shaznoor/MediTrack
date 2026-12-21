/**
 * Doses on the phone's own database: what was due, what people recorded and
 * what still has to be sent. An answer, its history and its outbox entry are
 * saved in one transaction. Nothing here uses the network.
 * Design: docs/PHASE_7_DESIGN.md §2, §4 and §6.
 */
import type { DoseLog, DoseStatus, DoseStatusHistory, ISODate, PlannedOccurrence, UUID } from '@meditrack/types';

import { checkAnswer, dueDoses, isCorrected, reasonFor, sameAnswer, unanswered } from '../../domain/doses';
import { addDays } from '../../domain/day-plan';
import { localDateOf } from '../../domain/timezone';
import { DoseError, type DoseEntry, type DoseRepository, type NewAnswer } from '../dose-repository';
import type { Reader, SqlValue, Writer } from './database';
import { plannedFromRow, plannedToRow, refreshDue, type DueState } from './plans';
import { upsert, type Context, type EntryStateRow } from './store';
import { decideIn, questionIds, readQuestion } from './dose-sync';

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
/** The server takes at most 50 answers of one dose at once. */
const MOST_WAITING = 50;

type DoseRow = Parameters<typeof plannedFromRow>[0] & {
  user_id: UUID;
  status: DoseStatus;
  taken_at: string | null;
  answered_at: string;
  note: string | null;
  version: number | null;
  outbox_state: EntryStateRow | null;
  reasons: string | null;
};

export const doseFromRow = (r: Omit<DoseRow, 'outbox_state' | 'reasons'>): DoseLog => ({
  ...plannedFromRow(r),
  userId: r.user_id,
  status: r.status,
  takenAt: r.taken_at,
  answeredAt: r.answered_at,
  note: r.note,
  version: r.version,
});

interface Found {
  record: DoseLog;
  waiting: boolean;
  question: boolean;
  corrected: boolean;
}
async function findDoses(r: Reader, where: string, ...values: SqlValue[]): Promise<Found[]> {
  const rows = await r.all<DoseRow>(
    `SELECT l.*, o.state AS outbox_state,
       (SELECT group_concat(h.reason) FROM dose_status_history h WHERE h.occurrence_id = l.occurrence_id) AS reasons
     FROM dose_logs l LEFT JOIN outbox o ON o.entity_type = 'dose' AND o.entity_id = l.occurrence_id
     WHERE ${where}`,
    ...values,
  );
  return rows.map((row) => ({
    record: doseFromRow(row),
    waiting: row.outbox_state !== null,
    question: row.outbox_state === 'conflict',
    corrected: isCorrected(
      (row.reasons?.split(',') ?? []).map((reason) => ({ reason: reason as DoseStatusHistory['reason'] })),
    ),
  }));
}

interface HistoryRow {
  answer_id: UUID;
  occurrence_id: UUID;
  version: number | null;
  from_status: DoseStatus | null;
  to_status: DoseStatus;
  from_taken_at: string | null;
  to_taken_at: string | null;
  reason: DoseStatusHistory['reason'];
  not_kept: string | null;
  answered_at: string;
}
/** Oldest first; what wasn't sent yet comes last. */
async function historyOf(r: Reader, occurrenceId: UUID): Promise<DoseStatusHistory[]> {
  const rows = await r.all<HistoryRow>(
    'SELECT * FROM dose_status_history WHERE occurrence_id = ? ORDER BY version IS NULL, version, row_id',
    occurrenceId,
  );
  return rows.map((h) => ({
    occurrenceId: h.occurrence_id,
    version: h.version,
    answerId: h.answer_id,
    fromStatus: h.from_status,
    toStatus: h.to_status,
    fromTakenAt: h.from_taken_at,
    toTakenAt: h.to_taken_at,
    reason: h.reason,
    notKept: h.not_kept === null ? null : (JSON.parse(h.not_kept) as DoseStatusHistory['notKept']),
    answeredAt: h.answered_at,
  }));
}

const bySchedule = (a: PlannedOccurrence, b: PlannedOccurrence) =>
  Date.parse(a.scheduledAt) - Date.parse(b.scheduledAt) ||
  a.medicationName.localeCompare(b.medicationName) ||
  a.occurrenceId.localeCompare(b.occurrenceId);

/**
 * Recorded doses as recorded, the others as the time says. An answer that was
 * taken back counts only while its dose is still planned.
 */
function combine(planned: PlannedOccurrence[], found: Found[], now: number, limitMinutes: number): DoseEntry[] {
  const byId = new Map(found.map((f) => [f.record.occurrenceId, f]));
  const answered = found.flatMap(({ record, ...marks }): DoseEntry[] =>
    record.status === 'pending' ? [] : [{ ...plannedOf(record), ...marks, record, state: record.status }],
  );
  const open = unanswered(planned, found.map((f) => f.record), now, limitMinutes).map((d): DoseEntry => {
    const f = byId.get(d.occurrenceId);
    return {
      ...d,
      record: f?.record ?? null,
      waiting: f?.waiting ?? false,
      question: f?.question ?? false,
      corrected: f?.corrected ?? false,
    };
  });
  return [...answered, ...open].sort(bySchedule);
}

const plannedOf = (d: PlannedOccurrence): PlannedOccurrence => ({
  occurrenceId: d.occurrenceId,
  medicationId: d.medicationId,
  scheduleSlotId: d.scheduleSlotId,
  scheduledLocalDate: d.scheduledLocalDate,
  scheduledLocalTime: d.scheduledLocalTime,
  timezone: d.timezone,
  scheduledAt: d.scheduledAt,
  medicationName: d.medicationName,
  dosageAmount: d.dosageAmount,
  dosageUnit: d.dosageUnit,
  form: d.form,
  slotLabel: d.slotLabel,
});

/** Planned doses from `since` on until this phone's day ends, whether due yet or not. */
async function plannedToday(r: Reader, due: DueState, now: number, since: number): Promise<PlannedOccurrence[]> {
  const today = localDateOf(now, due.zones.device);
  const rows = await r.all<Parameters<typeof plannedFromRow>[0]>(
    'SELECT * FROM due_doses WHERE scheduled_at > ?',
    new Date(since).toISOString(),
  );
  const later = dueDoses({ ...due, after: due.until, until: now + 26 * HOUR });
  return [
    ...rows.map(plannedFromRow),
    ...later.doses.filter((d) => localDateOf(Date.parse(d.scheduledAt), due.zones.device) === today),
  ];
}

/** `read` and `write` are the guarded jobs of the local repositories. */
export function createDoseRepository(
  write: <T>(op: string, job: (w: Writer, ctx: Context) => Promise<T>, o?: { changes?: boolean }) => Promise<T>,
  ownerId: UUID,
): DoseRepository {
  /** Reading may first have to work out what came due since last time, so it is a write that changes nothing of the user's. */
  const read = <T>(op: string, job: (w: Writer, due: DueState, now: number) => Promise<T>) =>
    write(op, async (w, ctx) => job(w, await refreshDue(w, ctx), Date.parse(ctx.at)), { changes: false });

  const entry = async (r: Reader, due: DueState, now: number, occurrenceId: UUID): Promise<DoseEntry> => {
    const [found] = await findDoses(r, 'l.occurrence_id = ?', occurrenceId);
    if (found && found.record.status !== 'pending') return combine([], [found], now, due.limitMinutes)[0]!;
    const row = await r.get<Parameters<typeof plannedFromRow>[0]>(
      'SELECT * FROM due_doses WHERE occurrence_id = ?',
      occurrenceId,
    );
    const planned = row
      ? plannedFromRow(row)
      : (await plannedToday(r, due, now, due.until)).find((d) => d.occurrenceId === occurrenceId);
    if (!planned && !found) throw new DoseError('not-found');
    const dose = planned ?? plannedOf(found!.record);
    // Asked for by itself, a dose is always shown, also if its slot has another answer that day.
    const open = unanswered([dose], [], now, due.limitMinutes)[0]!;
    return {
      ...open,
      record: found?.record ?? null,
      waiting: found?.waiting ?? false,
      question: found?.question ?? false,
      corrected: found?.corrected ?? false,
    };
  };

  return {
    today: () =>
      read('today', async (w, due, now) => {
        const { device } = due.zones;
        const today = localDateOf(now, device);
        const planned = await plannedToday(w, due, now, now - 50 * HOUR);
        // A planned date can be a day off this phone's, for example with home time while travelling.
        const found = await findDoses(
          w,
          'l.scheduled_local_date BETWEEN ? AND ?',
          addDays(today, -3),
          addDays(today, 2),
        );
        return {
          doses: combine(planned, found, now, due.limitMinutes).filter(
            (d) => d.state === 'due' || localDateOf(Date.parse(d.scheduledAt), device) === today,
          ),
          failed: due.failed.length,
          trackedSince: due.tracking.from,
        };
      }),

    answered: () =>
      write(
        'answered',
        async (w, ctx) => {
          const today = localDateOf(Date.parse(ctx.at), 'UTC');
          const rows = await w.all<{ id: UUID; medication: UUID; date: ISODate; time: string }>(
            `SELECT occurrence_id AS id, medication_id AS medication, scheduled_local_date AS date, scheduled_local_time AS time
             FROM dose_logs WHERE status <> 'pending' AND scheduled_local_date BETWEEN ? AND ? ORDER BY occurrence_id`,
            addDays(today, -3),
            addDays(today, 3),
          );
          return rows.map((r) => ({
            occurrenceId: r.id,
            medicationId: r.medication,
            scheduledLocalDate: r.date,
            scheduledLocalTime: r.time,
          }));
        },
        { changes: false },
      ),

    day: (date, medicationId) =>
      read('day', async (w, due, now) => {
        const only = medicationId ? ' AND medication_id = ?' : '';
        const values = medicationId ? [date, medicationId] : [date];
        const rows = await w.all<Parameters<typeof plannedFromRow>[0]>(
          `SELECT * FROM due_doses WHERE scheduled_local_date = ?${only}`,
          ...values,
        );
        const found = await findDoses(
          w,
          `l.scheduled_local_date = ?${medicationId ? ' AND l.medication_id = ?' : ''}`,
          ...values,
        );
        return { doses: combine(rows.map(plannedFromRow), found, now, due.limitMinutes), failed: due.failed.length };
      }),

    counts: (from, to, medicationId) =>
      read('counts', async (w, due, now) => {
        const only = (table: string) => (medicationId ? `AND ${table}.medication_id = ?3` : '');
        const limit = new Date(now - due.limitMinutes * MINUTE).toISOString();
        // The same rules as `unanswered`, for a whole month at once.
        const rows = await w.all<{ date: ISODate; status: 'taken' | 'skipped' | 'missed'; n: number }>(
          `SELECT date, status, count(*) AS n FROM (
             SELECT l.scheduled_local_date AS date, l.status FROM dose_logs l
             WHERE l.scheduled_local_date BETWEEN ?1 AND ?2 AND l.status <> 'pending' ${only('l')}
             UNION ALL
             SELECT d.scheduled_local_date, 'missed' FROM due_doses d
             WHERE d.scheduled_local_date BETWEEN ?1 AND ?2 ${only('d')} AND d.scheduled_at <= ?${medicationId ? 4 : 3}
               AND NOT EXISTS (
                 SELECT 1 FROM dose_logs l
                 WHERE l.medication_id = d.medication_id AND l.scheduled_local_date = d.scheduled_local_date
                   AND l.status <> 'pending'
                   AND (l.scheduled_local_time = d.scheduled_local_time OR l.schedule_slot_id = d.schedule_slot_id))
           ) GROUP BY date, status ORDER BY date`,
          ...(medicationId ? [from, to, medicationId, limit] : [from, to, limit]),
        );
        const days = new Map<ISODate, { taken: number; skipped: number; missed: number }>();
        for (const { date, status, n } of rows) {
          days.set(date, { ...(days.get(date) ?? { taken: 0, skipped: 0, missed: 0 }), [status]: n });
        }
        return [...days].map(([date, c]) => ({ date, ...c }));
      }),

    medications: () =>
      read('medications', async (w) =>
        (
          await w.all<{ id: UUID; name: string; at: string }>(
            // With max(), SQLite takes the other columns from the same row.
            `SELECT medication_id AS id, medication_name AS name, max(scheduled_local_date) AS at FROM (
               SELECT medication_id, medication_name, scheduled_local_date FROM due_doses
               UNION ALL SELECT medication_id, medication_name, scheduled_local_date FROM dose_logs
             ) GROUP BY medication_id ORDER BY name`,
          )
        ).map(({ id, name }) => ({ id, name })),
      ),

    get: (occurrenceId) =>
      read('get', async (w, due, now) => ({
        dose: await entry(w, due, now, occurrenceId),
        history: await historyOf(w, occurrenceId),
      })),

    answer: (occurrenceId, seen, answer) =>
      write('answer', async (w, ctx) => {
        const now = Date.parse(ctx.at);
        const due = await refreshDue(w, ctx);
        const dose = await entry(w, due, now, occurrenceId);
        const before = dose.record;
        // Pressed twice: it is stored, so there is nothing to complain about.
        if (before && sameAnswer(before, answer) && !(seen && sameAnswer(before, seen))) return dose;
        if (before ? !seen || !sameAnswer(before, seen) : seen) throw new DoseError('conflict');
        // The same dose under another id, after its schedule was deleted and made again.
        const twin = await w.get(
          `SELECT 1 FROM dose_logs WHERE medication_id = ? AND scheduled_local_date = ? AND scheduled_local_time = ?
             AND occurrence_id <> ? AND status <> 'pending'`,
          dose.medicationId,
          dose.scheduledLocalDate,
          dose.scheduledLocalTime,
          occurrenceId,
        );
        if (twin && !before) throw new DoseError('conflict');
        const problem = checkAnswer(dose, before, answer, now, due.zones.device);
        if (problem) throw new DoseError(problem);
        await store(w, ctx, ownerId, dose, before, answer);
        return entry(w, due, now, occurrenceId);
      }),

    questions: () =>
      read('questions', async (w, due, now) => {
        const doses: DoseEntry[] = [];
        for (const { id } of await questionIds(w)) doses.push(await entry(w, due, now, id));
        return doses;
      }),

    question: (occurrenceId) =>
      read('question', async (w, due, now) => {
        const sides = await readQuestion(w, occurrenceId);
        return sides && { dose: await entry(w, due, now, occurrenceId), ...sides };
      }),

    decide: (occurrenceId, keep, serverVersion) =>
      write('decide', (w, ctx) => decideIn(w, { id: occurrenceId, keep, serverVersion }, ctx)),
  };
}

async function store(
  w: Writer,
  ctx: Context,
  ownerId: UUID,
  dose: PlannedOccurrence,
  before: DoseLog | null,
  answer: NewAnswer,
): Promise<void> {
  const { n } = (await w.get<{ n: number }>(
    'SELECT count(*) AS n FROM dose_status_history WHERE occurrence_id = ? AND version IS NULL',
    dose.occurrenceId,
  ))!;
  if (n >= MOST_WAITING) throw new DoseError('invalid');

  const said = { status: answer.status, taken_at: answer.takenAt, answered_at: ctx.at, note: answer.note };
  if (before) {
    // What was planned stays as it was first recorded.
    await w.run(
      'UPDATE dose_logs SET status = ?, taken_at = ?, answered_at = ?, note = ? WHERE occurrence_id = ?',
      ...Object.values(said),
      dose.occurrenceId,
    );
  } else {
    await upsert(w, 'dose_logs', 'occurrence_id', { ...plannedToRow(plannedOf(dose)), user_id: ownerId, ...said, version: null });
  }
  await w.run(
    `INSERT INTO dose_status_history
       (answer_id, occurrence_id, version, from_status, to_status, from_taken_at, to_taken_at, reason, note, answered_at, made_here)
     VALUES (?, ?, NULL, ?, ?, ?, ?, ?, ?, ?, 1)`,
    ctx.newId(),
    dose.occurrenceId,
    before?.status ?? null,
    answer.status,
    before?.takenAt ?? null,
    answer.takenAt,
    reasonFor(before, answer),
    answer.note,
    ctx.at,
  );
  // One entry per dose. A question stays open; a refused dose is worth sending again once it has been changed.
  await w.run(
    `INSERT INTO outbox (op_id, owner_id, entity_type, entity_id, medication_id, operation, expected_version, created_at, updated_at)
     VALUES (?, ?, 'dose', ?, NULL, ?, ?, ?, ?)
     ON CONFLICT (entity_type, entity_id) DO UPDATE SET
       state = CASE WHEN state = 'failed' THEN 'pending' ELSE state END,
       attempts = 0, next_attempt_at = NULL,
       last_error = CASE WHEN state = 'conflict' THEN last_error END,
       updated_at = excluded.updated_at`,
    ctx.newId(),
    ownerId,
    dose.occurrenceId,
    before?.version ? 'UPDATE' : 'CREATE',
    before?.version ?? null,
    ctx.at,
    ctx.at,
  );
}
