/**
 * Scheduling engine: recurrence, occurrence generation, slot identity across
 * edits, and display text. Pure TS (no React, Expo, Supabase or notifications),
 * so the later notification engine uses the same calculation as the screens.
 * Design: ARCHITECTURE §5.1 and §7.
 */
import type {
  ISODate,
  ISODateTime,
  LocalTime,
  Medication,
  MedicationSchedule,
  ScheduleSlot,
  ScheduleWithSlots,
  TimezoneMode,
  UUID,
} from '@meditrack/types';
import {
  hasMatchingDate,
  MAX_SLOTS,
  type ScheduleFormValues,
  type ScheduleInput,
} from '@meditrack/validation';

import { canonicalLocalTime, scheduledOccurrenceId } from './occurrence-id';
import { localDateOf, resolveLocalTime } from './timezone';

export const MAX_RANGE_DAYS = 366;

const DAY = 86_400_000;
const dayNumber = (d: ISODate): number => {
  const t = Date.parse(`${d}T00:00:00Z`);
  if (Number.isNaN(t)) throw new RangeError('Invalid date');
  return t / DAY;
};
const isoDate = (n: number): ISODate => new Date(n * DAY).toISOString().slice(0, 10);
const later = <T extends string>(a: T, b: T | null): T => (b && b > a ? b : a);
const earlier = <T extends string>(a: T, b: T | null): T => (b && b < a ? b : a);

/** The zones known to the caller. The device zone is never guessed or read from the server. */
export interface TimezoneContext {
  home: string;
  device: string;
}

export const effectiveTimezone = (mode: TimezoneMode, zones: TimezoneContext): string =>
  mode === 'home' ? zones.home : zones.device;

export type RecurrenceRule = Pick<
  MedicationSchedule,
  'frequencyType' | 'intervalDays' | 'daysOfWeek' | 'startDate' | 'endDate'
>;

/** Which version of a plan produced an occurrence. Metadata only: never part of its identity. */
export interface ScheduleRevision {
  scheduleVersion: number;
  slotVersion: number;
  /** Nothing is generated before this moment (later of the schedule's and the slot's). */
  effectiveFrom: ISODateTime;
}

export interface ScheduledOccurrence {
  occurrenceId: UUID;
  medicationId: UUID;
  scheduleId: UUID;
  scheduleSlotId: UUID;
  /** Intended wall-clock date and time, kept even when a clock change shifts the instant. */
  scheduledLocalDate: ISODate;
  scheduledLocalTime: LocalTime;
  timezone: string;
  scheduledAt: ISODateTime;
  shiftedByClockChange: boolean;
  revision: ScheduleRevision;
}

export interface OccurrenceGenerationResult {
  /** Ordered by instant, then slot id. */
  occurrences: ScheduledOccurrence[];
  timezone: string;
  /** Matched the rule but fell before the current revision, so they are not scheduled doses. */
  omittedBeforeRevision: number;
}

export interface OccurrenceRequest {
  schedule: ScheduleWithSlots;
  medication: Pick<Medication, 'id' | 'startDate' | 'endDate' | 'isActive' | 'deletedAt'>;
  zones: TimezoneContext;
  /** Local dates, both inclusive; at most MAX_RANGE_DAYS days. */
  from: ISODate;
  to: ISODate;
}

/** Every date the rule matches within [from, to]. Calendar days only, so clock changes can't shift it. */
export function recurrenceDates(rule: RecurrenceRule, from: ISODate, to: ISODate): ISODate[] {
  const start = dayNumber(rule.startDate);
  const first = Math.max(start, dayNumber(from));
  const last = rule.endDate ? Math.min(dayNumber(rule.endDate), dayNumber(to)) : dayNumber(to);
  const matches = (n: number): boolean => {
    switch (rule.frequencyType) {
      case 'daily':
        return true;
      case 'weekly':
        return (rule.daysOfWeek ?? []).includes(new Date(n * DAY).getUTCDay());
      case 'interval_days':
        if (!rule.intervalDays || rule.intervalDays < 1) throw new RangeError('Invalid interval');
        return (n - start) % rule.intervalDays === 0;
      default:
        throw new RangeError('Unsupported recurrence');
    }
  };
  const out: ISODate[] = [];
  for (let n = first; n <= last; n++) if (matches(n)) out.push(isoDate(n));
  return out;
}

/** Refuses oversized requests rather than returning a silently shortened list. */
export function generateOccurrences(r: OccurrenceRequest): OccurrenceGenerationResult {
  const { schedule, medication } = r;
  const days = dayNumber(r.to) - dayNumber(r.from) + 1;
  if (days < 1 || days > MAX_RANGE_DAYS) {
    throw new RangeError(`Date range must cover 1 to ${MAX_RANGE_DAYS} days`);
  }
  if (schedule.medicationId !== medication.id) throw new RangeError('Schedule is for another medication');
  const timezone = effectiveTimezone(schedule.timezoneMode, r.zones);
  const result: OccurrenceGenerationResult = { occurrences: [], timezone, omittedBeforeRevision: 0 };
  if (!schedule.isActive || schedule.deletedAt || !medication.isActive || medication.deletedAt) {
    return result;
  }

  const slots = new Map<LocalTime, ScheduleSlot>();
  for (const s of schedule.slots) {
    if (!s.isActive || s.deletedAt) continue;
    if (s.scheduleId !== schedule.id) throw new RangeError('Slot belongs to another schedule');
    const time = canonicalLocalTime(s.localTime);
    if (slots.has(time)) throw new RangeError('Duplicate slot time');
    slots.set(time, s);
  }
  if (slots.size > MAX_SLOTS) throw new RangeError(`At most ${MAX_SLOTS} times per schedule`);

  const from = later(r.from, medication.startDate);
  const to = earlier(r.to, medication.endDate);
  for (const date of recurrenceDates(schedule, from, to)) {
    for (const [time, slot] of slots) {
      const { instant, shifted } = resolveLocalTime(date, time, timezone);
      const effective = Math.max(Date.parse(schedule.effectiveFrom), Date.parse(slot.effectiveFrom));
      if (instant < effective) {
        result.omittedBeforeRevision++;
        continue;
      }
      result.occurrences.push({
        occurrenceId: scheduledOccurrenceId({
          medicationId: medication.id,
          scheduleSlotId: slot.id,
          scheduledLocalDate: date,
          scheduledLocalTime: time,
        }),
        medicationId: medication.id,
        scheduleId: schedule.id,
        scheduleSlotId: slot.id,
        scheduledLocalDate: date,
        scheduledLocalTime: time,
        timezone,
        scheduledAt: new Date(instant).toISOString(),
        shiftedByClockChange: shifted,
        revision: {
          scheduleVersion: schedule.version,
          slotVersion: slot.version,
          effectiveFrom: new Date(effective).toISOString(),
        },
      });
    }
  }
  result.occurrences.sort(
    (a, b) =>
      Date.parse(a.scheduledAt) - Date.parse(b.scheduledAt) ||
      a.scheduledLocalTime.localeCompare(b.scheduledLocalTime) ||
      a.scheduleSlotId.localeCompare(b.scheduleSlotId),
  );
  return result;
}

/** The next few occurrences after `now`, looking at most a year past the first possible date. */
export function nextOccurrences(
  r: Omit<OccurrenceRequest, 'from' | 'to'>,
  now: number,
  count: number,
): ScheduledOccurrence[] {
  const CHUNK = 14;
  const today = localDateOf(now, effectiveTimezone(r.schedule.timezoneMode, r.zones));
  // One day back: a skipped calendar day can move an occurrence into the next date.
  const first = dayNumber(
    later(later(isoDate(dayNumber(today) - 1), r.schedule.startDate), r.medication.startDate),
  );
  const found: ScheduledOccurrence[] = [];
  for (let n = first; n < first + MAX_RANGE_DAYS && found.length < count; n += CHUNK) {
    const chunk = generateOccurrences({ ...r, from: isoDate(n), to: isoDate(n + CHUNK - 1) });
    found.push(...chunk.occurrences.filter((o) => Date.parse(o.scheduledAt) > now));
  }
  return found.slice(0, count);
}

// ---- Editing ----------------------------------------------------------------

export interface SlotInput {
  id: UUID;
  localTime: LocalTime;
  label: string | null;
}

/**
 * Decides which slot each saved time belongs to.
 *  1. A time that already exists keeps its slot, so its occurrence ids never change.
 *  2. A row whose time was edited keeps its slot id (the new time gives new occurrence ids).
 *  3. Anything else is a new slot.
 */
export function assignSlots(
  existing: readonly ScheduleSlot[],
  rows: ScheduleInput['slots'],
  newId: () => UUID,
): SlotInput[] {
  const byTime = new Map(existing.map((s) => [canonicalLocalTime(s.localTime), s.id]));
  const used = new Set(rows.flatMap((r) => byTime.get(r.localTime) ?? []));
  const known = new Set(existing.map((s) => s.id));
  return rows.map(({ slotId, localTime, label }) => {
    let id = byTime.get(localTime);
    if (!id && slotId && known.has(slotId) && !used.has(slotId)) {
      id = slotId;
      used.add(id);
    }
    return { id: id ?? newId(), localTime, label };
  });
}

export function emptyScheduleForm(mode: TimezoneMode, today: ISODate): ScheduleFormValues {
  return {
    repeat: 'daily',
    intervalDays: '2',
    daysOfWeek: [],
    slots: [{ slotId: null, localTime: '', label: '' }],
    timezoneMode: mode,
    startDate: today,
    endDate: null,
  };
}

const isOnce = (r: RecurrenceRule) => r.frequencyType === 'daily' && r.endDate === r.startDate;

export function toScheduleForm(s: ScheduleWithSlots): ScheduleFormValues {
  return {
    repeat: isOnce(s) ? 'once' : s.frequencyType,
    intervalDays: String(s.intervalDays ?? 2),
    daysOfWeek: s.daysOfWeek ?? [],
    slots: s.slots.map((x) => ({ slotId: x.id, localTime: x.localTime, label: x.label ?? '' })),
    timezoneMode: s.timezoneMode,
    startDate: s.startDate,
    endDate: isOnce(s) ? null : s.endDate,
  };
}

/** True when a stored schedule already says what the user typed. */
export function matchesInput(s: ScheduleWithSlots, i: ScheduleInput): boolean {
  const key = (x: Omit<ScheduleInput, 'slots'>, slots: { localTime: string; label: string | null }[]) =>
    JSON.stringify([
      x.frequencyType,
      x.intervalDays,
      x.daysOfWeek,
      x.timezoneMode,
      x.startDate,
      x.endDate,
      slots.map((y) => [y.localTime, y.label]),
    ]);
  return key(s, s.slots) === key(i, i.slots);
}

// ---- Display ------------------------------------------------------------------

export const WEEKDAYS = [
  { value: 1, short: 'Mon', long: 'Monday' },
  { value: 2, short: 'Tue', long: 'Tuesday' },
  { value: 3, short: 'Wed', long: 'Wednesday' },
  { value: 4, short: 'Thu', long: 'Thursday' },
  { value: 5, short: 'Fri', long: 'Friday' },
  { value: 6, short: 'Sat', long: 'Saturday' },
  { value: 0, short: 'Sun', long: 'Sunday' },
] as const;

export function describeRecurrence(r: RecurrenceRule): string {
  if (isOnce(r)) return 'Once';
  if (r.frequencyType === 'weekly') {
    return WEEKDAYS.filter((d) => r.daysOfWeek?.includes(d.value))
      .map((d) => d.short)
      .join(', ');
  }
  if (r.frequencyType === 'interval_days' && r.intervalDays !== 1) {
    return `Every ${r.intervalDays} days`;
  }
  return 'Every day';
}

/** False when the medication's own dates leave nothing for this schedule to produce. */
export function overlapsMedication(
  r: RecurrenceRule,
  m: Pick<Medication, 'startDate' | 'endDate'>,
): boolean {
  const startDate = later(r.startDate, m.startDate);
  const endDate = m.endDate ? earlier(m.endDate, r.endDate) : r.endDate;
  if (endDate && endDate < startDate) return false;
  return r.frequencyType !== 'weekly' || hasMatchingDate(startDate, endDate, r.daysOfWeek ?? []);
}
