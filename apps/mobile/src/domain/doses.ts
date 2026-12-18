/**
 * Which doses were due, which nobody answered, and what may be recorded. Pure
 * TypeScript. Doses come only from the scheduling engine, run on every plan that
 * was in force. "Due" and "missed" are worked out each time and never stored.
 * Design: docs/PHASE_7_DESIGN.md §2 to §5.
 */
import type {
  DoseAnswer,
  DoseLog,
  DoseStatus,
  DoseStatusHistory,
  ISODate,
  ISODateTime,
  Medication,
  MedicationPlan,
  PlannedOccurrence,
  PlanRevision,
  SchedulePlan,
  ScheduleWithSlots,
  UUID,
} from '@meditrack/types';

import { addDays } from './day-plan';
import { canonicalLocalTime } from './occurrence-id';
import { generateOccurrences, MAX_RANGE_DAYS, type TimezoneContext } from './schedule';
import { localDateOf, localTimeOf } from './timezone';

const MINUTE = 60_000;
const DAY = 86_400_000;
export const MAX_NOTE = 500;

// ---- Plans --------------------------------------------------------------------

export const medicationPlan = (m: Medication): MedicationPlan => ({
  name: m.name,
  dosage_amount: m.dosageAmount,
  dosage_unit: m.dosageUnit,
  form: m.form,
  start_date: m.startDate,
  end_date: m.endDate,
  is_active: m.isActive,
  deleted: m.deletedAt !== null,
});

/** Slots in time order, as the server writes them, so that equal plans are equal. */
export const schedulePlan = (s: ScheduleWithSlots): SchedulePlan => ({
  frequency_type: s.frequencyType,
  interval_days: s.intervalDays,
  days_of_week: s.daysOfWeek,
  timezone_mode: s.timezoneMode,
  start_date: s.startDate,
  end_date: s.endDate,
  is_active: s.isActive,
  deleted: s.deletedAt !== null,
  slots: s.slots
    .filter((x) => x.isActive && !x.deletedAt)
    .map((x) => ({ id: x.id, time: canonicalLocalTime(x.localTime), label: x.label }))
    .sort((a, b) => a.time.localeCompare(b.time) || a.id.localeCompare(b.id)),
});

const sorted = (x: unknown): unknown =>
  Array.isArray(x)
    ? x.map(sorted)
    : x && typeof x === 'object'
      ? Object.fromEntries(Object.entries(x).sort(([a], [b]) => (a < b ? -1 : 1)).map(([k, v]) => [k, sorted(v)]))
      : x;
/** Whether a change of a record changed its plan. The order of the fields means nothing. */
export const samePlan = (a: MedicationPlan | SchedulePlan, b: MedicationPlan | SchedulePlan): boolean =>
  JSON.stringify(sorted(a)) === JSON.stringify(sorted(b));

/** "2026-01-10 08:00:00" as a clock in `zone` shows it. Such texts compare like times. */
export function wallClock(instant: ISODateTime, zone: string): string {
  const t = Date.parse(instant);
  const seconds = String(Math.floor(t / 1000) % 60).padStart(2, '0');
  return `${localDateOf(t, zone)} ${localTimeOf(t, zone)}:${seconds}`;
}

type InForce<P> = P & { from: string };

/**
 * One record's plans in the order they followed each other. Unsent ones come last, in the order given.
 * `clock` reads all of them on one clock instead of the one each was made with.
 */
function inOrder<P extends PlanRevision>(plans: P[], clock?: string): InForce<P>[] {
  const step = (p: PlanRevision) => (p.part === 0 ? Number.MAX_SAFE_INTEGER : p.part);
  return plans
    .map((p, i) => ({ p, i }))
    .sort(
      (a, b) =>
        (a.p.version ?? Number.MAX_SAFE_INTEGER) - (b.p.version ?? Number.MAX_SAFE_INTEGER) ||
        (a.p.version === null ? 0 : step(a.p) - step(b.p)) ||
        a.i - b.i,
    )
    .map(({ p }) => ({ ...p, from: wallClock(p.validFrom, clock ?? p.zone) }));
}

/** The last plan that had begun by then. Clock times are compared, so today's timezone can't change the past. */
function planAt<P>(plans: InForce<P>[], moment: string): InForce<P> | null {
  for (let i = plans.length - 1; i >= 0; i--) if (plans[i]!.from <= moment) return plans[i]!;
  return null;
}

// ---- Due doses ------------------------------------------------------------------

export interface TrackingStart {
  from: ISODateTime;
  zone: string;
}

const LONG_AGO = '1970-01-01T00:00:00.000Z';
/** The plan as the engine takes it. Its own start is applied here instead, as the engine knows only the last one. */
function asSchedule(id: UUID, medicationId: UUID, c: SchedulePlan): ScheduleWithSlots {
  const common = {
    userId: '',
    version: 1,
    deletedAt: null,
    createdAt: LONG_AGO,
    updatedAt: LONG_AGO,
    effectiveFrom: LONG_AGO,
    isActive: true,
  };
  return {
    ...common,
    id,
    medicationId,
    frequencyType: c.frequency_type,
    intervalDays: c.interval_days,
    daysOfWeek: c.days_of_week,
    timezoneMode: c.timezone_mode,
    timezone: 'UTC',
    startDate: c.start_date,
    endDate: c.end_date,
    slots: c.slots.map((x, i) => ({
      ...common,
      id: x.id,
      scheduleId: id,
      localTime: x.time,
      label: x.label,
      sortOrder: i,
    })),
  };
}

const laterDate = (a: ISODate, b: ISODate) => (a > b ? a : b);
const earlierDate = (a: ISODate, b: ISODate) => (a < b ? a : b);

/**
 * Every dose that came due after `after` and up to `until`, answered or not,
 * soonest first. `failed` = medications whose plans can't be calculated; the
 * others are unaffected.
 */
export function dueDoses({
  plans,
  tracking,
  zones,
  after = -Infinity,
  until,
}: {
  plans: readonly PlanRevision[];
  /** Nothing is due before this. Null = not tracked yet. */
  tracking: TrackingStart | null;
  zones: TimezoneContext;
  after?: number;
  until: number;
}): { doses: PlannedOccurrence[]; failed: UUID[] } {
  if (!tracking || after >= until) return { doses: [], failed: [] };
  const medications = new Map<UUID, Extract<PlanRevision, { entity: 'medication' }>[]>();
  const schedules = new Map<UUID, Extract<PlanRevision, { entity: 'schedule' }>[]>();
  for (const p of plans) {
    if (p.entity === 'medication') medications.set(p.entityId, [...(medications.get(p.entityId) ?? []), p]);
    else schedules.set(p.entityId, [...(schedules.get(p.entityId) ?? []), p]);
  }
  // A day or two either side: a clock change or another timezone can move a dose across midnight.
  const firstDay = localDateOf(Math.max(after - 2 * DAY, Date.parse(tracking.from) - DAY), 'UTC');
  const lastDay = localDateOf(until + DAY, 'UTC');

  const doses: PlannedOccurrence[] = [];
  const failed = new Set<UUID>();
  for (const [scheduleId, revisions] of schedules) {
    const { medicationId } = revisions[0]!;
    try {
      const own = inOrder(revisions);
      own.forEach((plan, i) => {
        const c = plan.content;
        if (!c.is_active || c.deleted || c.slots.length === 0) return;
        // Doses are on the schedule's clock, so the medication's plans and the start are read on it too.
        const names = inOrder(medications.get(medicationId) ?? [], plan.zone);
        const begin = wallClock(tracking.from, plan.zone);
        // A later plan covers everything after its own start.
        const replaced = own.slice(i + 1).map((x) => x.from.slice(0, 10));
        const from = laterDate(firstDay, plan.from.slice(0, 10));
        const to = replaced.reduce(earlierDate, lastDay);
        const schedule = asSchedule(scheduleId, medicationId, c);
        for (let start = from; start <= to; start = addDays(start, MAX_RANGE_DAYS)) {
          const { occurrences } = generateOccurrences({
            schedule,
            // The medication's own plan is applied below, for each day as it was.
            medication: { id: medicationId, startDate: null, endDate: null, isActive: true, deletedAt: null },
            zones,
            from: start,
            to: earlierDate(to, addDays(start, MAX_RANGE_DAYS - 1)),
          });
          for (const o of occurrences) {
            const at = Date.parse(o.scheduledAt);
            const moment = `${o.scheduledLocalDate} ${o.scheduledLocalTime}:00`;
            if (at <= after || at > until || moment < begin || planAt(own, moment) !== plan) continue;
            const m = planAt(names, moment)?.content;
            if (!m || !m.is_active || m.deleted) continue;
            if (m.start_date && o.scheduledLocalDate < m.start_date) continue;
            if (m.end_date && o.scheduledLocalDate > m.end_date) continue;
            doses.push({
              occurrenceId: o.occurrenceId,
              medicationId,
              scheduleSlotId: o.scheduleSlotId,
              scheduledLocalDate: o.scheduledLocalDate,
              scheduledLocalTime: o.scheduledLocalTime,
              timezone: o.timezone,
              scheduledAt: o.scheduledAt,
              medicationName: m.name,
              dosageAmount: m.dosage_amount,
              dosageUnit: m.dosage_unit,
              form: m.form,
              slotLabel: c.slots.find((x) => x.id === o.scheduleSlotId)?.label ?? null,
            });
          }
        }
      });
    } catch {
      failed.add(medicationId);
    }
  }
  doses.sort(
    (a, b) => Date.parse(a.scheduledAt) - Date.parse(b.scheduledAt) || a.occurrenceId.localeCompare(b.occurrenceId),
  );
  return { doses: doses.filter((d) => !failed.has(d.medicationId)), failed: [...failed] };
}

// ---- Without an answer ---------------------------------------------------------------

export type OpenState = 'upcoming' | 'due' | 'missed';

/** Depends on the time alone, never on whether the app was open. */
export function openState(scheduledAt: ISODateTime, now: number, limitMinutes: number): OpenState {
  const at = Date.parse(scheduledAt);
  if (at > now) return 'upcoming';
  return now < at + limitMinutes * MINUTE ? 'due' : 'missed';
}

/**
 * The doses nobody answered, with their state.
 *  - The same medication, date and time is the same dose, even if the schedule was deleted and made again.
 *  - A slot that was answered and then moved the same day is still shown as due, but isn't called missed.
 */
export function unanswered<P extends PlannedOccurrence>(
  doses: readonly P[],
  records: readonly Pick<
    DoseLog,
    'medicationId' | 'scheduleSlotId' | 'scheduledLocalDate' | 'scheduledLocalTime' | 'status'
  >[],
  now: number,
  limitMinutes: number,
): (P & { state: OpenState })[] {
  const answered = records.filter((r) => r.status !== 'pending');
  const times = new Set(answered.map((r) => `${r.medicationId} ${r.scheduledLocalDate} ${r.scheduledLocalTime}`));
  const slots = new Set(answered.map((r) => `${r.scheduleSlotId} ${r.scheduledLocalDate}`));
  return doses.flatMap((d) => {
    if (times.has(`${d.medicationId} ${d.scheduledLocalDate} ${d.scheduledLocalTime}`)) return [];
    const state = openState(d.scheduledAt, now, limitMinutes);
    if (state === 'missed' && slots.has(`${d.scheduleSlotId} ${d.scheduledLocalDate}`)) return [];
    return [{ ...d, state }];
  });
}

// ---- Answers ------------------------------------------------------------------------

/** What an answer says, apart from when it was given. */
export type Answered = Pick<DoseAnswer, 'status' | 'takenAt' | 'note'>;

const sameMoment = (a: ISODateTime | null, b: ISODateTime | null) =>
  a === null || b === null ? a === b : Date.parse(a) === Date.parse(b);
export const sameAnswer = (a: Answered, b: Answered): boolean =>
  a.status === b.status && sameMoment(a.takenAt, b.takenAt) && a.note === b.note;

export type AnswerProblem =
  /** Planned for a later day. */
  | 'not-today'
  | 'future'
  /** More than a day before its planned time. */
  | 'too-early'
  | 'nothing-to-take-back'
  | 'same'
  | 'invalid';

/** The server's rules, so that it never refuses what was accepted here. Null = fine. */
export function checkAnswer(
  planned: Pick<PlannedOccurrence, 'scheduledAt'>,
  before: Answered | null,
  answer: Answered,
  now: number,
  deviceZone: string,
): AnswerProblem | null {
  const at = Date.parse(planned.scheduledAt);
  if (at > now && localDateOf(at, deviceZone) !== localDateOf(now, deviceZone)) return 'not-today';
  if ((answer.status === 'taken') !== (answer.takenAt !== null)) return 'invalid';
  if ((answer.note?.length ?? 0) > MAX_NOTE) return 'invalid';
  if (answer.takenAt !== null) {
    const takenAt = Date.parse(answer.takenAt);
    if (Number.isNaN(takenAt)) return 'invalid';
    if (takenAt > now) return 'future';
    if (takenAt < at - DAY) return 'too-early';
  }
  if (answer.status === 'pending' && (!before || before.status === 'pending')) return 'nothing-to-take-back';
  return before && sameAnswer(before, answer) ? 'same' : null;
}

/** Why a history row exists. The server works it out the same way. */
export function reasonFor(
  before: Pick<Answered, 'status' | 'takenAt'> | null,
  after: Pick<Answered, 'status' | 'takenAt'>,
): Exclude<DoseStatusHistory['reason'], 'conflict'> {
  if (!before || before.status === 'pending') return 'answer';
  return before.status === after.status && sameMoment(before.takenAt, after.takenAt) ? 'note' : 'correction';
}

/** True if a person changed an answer, which History shows as "Corrected". Two devices disagreeing counts too. */
export const isCorrected = (history: readonly Pick<DoseStatusHistory, 'reason'>[]): boolean =>
  history.some((h) => h.reason === 'correction' || h.reason === 'conflict');

// ---- Answers on more than one device -----------------------------------------------------

/** A dose with answers given here that the server hasn't confirmed, oldest first. */
export interface WaitingDose {
  /** The server's version they were given on; null = it had no record. */
  basedOn: number | null;
  answers: readonly DoseAnswer[];
}
/** The server's copy, as far as the rules need it. */
export type ServerDose = Answered & {
  version: number;
  history: readonly Pick<DoseStatusHistory, 'answerId' | 'version'>[];
};

export type DoseVerdict =
  /** Everything has arrived, or the server says the same: nothing is left to send. */
  | { is: 'confirmed' }
  /** Still right: send these. `expectedVersion` null = create. */
  | { is: 'send'; expectedVersion: number | null; answers: DoseAnswer[] }
  /** Both ended on the same answer, but earlier ones given here aren't in the history yet. No question. */
  | { is: 'agree'; notKept: DoseAnswer[] }
  /** Different answers: a person decides. */
  | { is: 'conflict'; answers: DoseAnswer[] };

/** What the server's copy means for answers that wait here. Never merges and never prefers one. */
export function judgeDose({ basedOn, answers }: WaitingDose, server: ServerDose | null): DoseVerdict {
  const arrived = new Map(server?.history.map((h) => [h.answerId, h.version]));
  const left = answers.filter((a) => !arrived.has(a.id));
  if (left.length === 0) return { is: 'confirmed' };
  const known = answers.flatMap((a) => arrived.get(a.id) ?? []);
  const expected = known.length > 0 ? Math.max(...known) : basedOn;
  if ((server?.version ?? null) === expected) {
    return { is: 'send', expectedVersion: expected, answers: left };
  }
  // A record the server once had is gone only if it was set back: then it is sent as new.
  if (!server) return { is: 'send', expectedVersion: null, answers: left };
  if (sameAnswer(left[left.length - 1]!, server)) {
    return left.length === 1 ? { is: 'confirmed' } : { is: 'agree', notKept: left.slice(0, -1) };
  }
  return { is: 'conflict', answers: left };
}

/** A decision as `sync_doses` takes it. It is an answer itself, with its own id and time. */
export interface DoseDecision {
  keep: 'mine' | 'theirs';
  expectedVersion: number;
  answer: DoseAnswer;
  notKept: DoseAnswer[];
}

/**
 * Carries out the choice. Either way the answer that doesn't stand is kept in
 * the history: ours are named here, the server adds its own.
 */
export function decideDose(
  keep: 'mine' | 'theirs',
  answers: readonly DoseAnswer[],
  server: ServerDose,
  id: UUID,
  at: ISODateTime,
): DoseDecision {
  const last = answers[answers.length - 1]!;
  return {
    keep,
    expectedVersion: server.version,
    answer:
      keep === 'mine'
        ? { ...last, id, answeredAt: at }
        : { id, status: server.status, takenAt: server.takenAt, note: server.note, answeredAt: at },
    notKept: keep === 'mine' ? answers.slice(0, -1) : [...answers],
  };
}

/** For screens: what a status is called. */
export const STATUS_LABELS: Record<Exclude<DoseStatus, 'pending'> | OpenState, string> = {
  taken: 'Taken',
  skipped: 'Skipped',
  upcoming: 'Upcoming',
  due: 'Due',
  missed: 'Missed',
};
