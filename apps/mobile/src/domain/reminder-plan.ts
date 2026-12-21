/**
 * Decides which reminders should exist on this phone. Pure TS: no Expo, React
 * or Supabase. Times come only from the scheduling engine; nothing here
 * calculates recurrence, timezones or clock changes.
 */
import type { Medication, PlannedOccurrence, ScheduleWithSlots, UUID } from '@meditrack/types';

import {
  effectiveTimezone,
  generateOccurrences,
  nextOccurrences,
  type ScheduledOccurrence,
  type TimezoneContext,
} from './schedule';
import { localDateOf, localTimeOf } from './timezone';

/** Everything this app schedules starts with this, so nothing else is ever cancelled. */
export const REMINDER_PREFIX = 'med-reminder:';
export const KEEP_GOING_ID = `${REMINDER_PREFIX}keep-going`;

export const REMINDER_WINDOW_DAYS = 30;
/** iOS keeps at most 64 pending notifications per app; the rest are left free. */
export const REMINDER_LIMIT = { ios: 50, android: 200 } as const;
/** The most the phone can hold: Apple's limit, and well inside Android's 500 alarms. */
export const REMINDER_MAX = { ios: 64, android: 400 } as const;

const MINUTE = 60_000;
const DAY = 86_400_000;
/** Too close to schedule reliably; iOS refuses a time that has just passed. */
const MIN_LEAD = 5_000;
/** Without exact alarms Android may deliver an hour late, so a reminder still pending then is left alone. */
const LATE = 2 * 60 * MINUTE;

export type ReminderMedication = Pick<
  Medication,
  'id' | 'name' | 'startDate' | 'endDate' | 'isActive' | 'deletedAt'
>;
export interface ReminderSource {
  schedule: ScheduleWithSlots;
  medication: ReminderMedication;
}

/** Opaque ids only. `at` lets a pending reminder be checked: iOS reports a countdown, not a time. */
export type ReminderPayload =
  | { v: 1; kind: 'dose'; medicationId: UUID; occurrenceId: UUID; at: number }
  | { v: 1; kind: 'keep-going'; at: number };

export interface Reminder {
  identifier: string;
  title: string;
  body: string;
  data: ReminderPayload;
}

export interface ReminderPlan {
  /** Soonest first. */
  reminders: Reminder[];
  /** Due just now: neither scheduled again nor cancelled. */
  keep: string[];
  /** Medications whose schedule could not be calculated; the others are unaffected. */
  failed: UUID[];
  /** Already taken or skipped: not to be shown any more, either. */
  answered?: string[];
}

export const reminderId = (occurrenceId: UUID) => `${REMINDER_PREFIX}${occurrenceId}`;

export function planReminders({
  sources,
  zones,
  now,
  showNames,
  limit,
  windowDays = REMINDER_WINDOW_DAYS,
  answered = [],
}: {
  sources: readonly ReminderSource[];
  zones: TimezoneContext;
  now: number;
  showNames: boolean;
  /** Most notifications to hold at once, including the "keep going" one. */
  limit: number;
  windowDays?: number;
  /** Doses that were taken or skipped. */
  answered?: readonly Pick<
    PlannedOccurrence,
    'occurrenceId' | 'medicationId' | 'scheduledLocalDate' | 'scheduledLocalTime'
  >[];
}): ReminderPlan {
  // The same medicine, date and time is the same dose, even if its schedule was deleted and made again.
  const keyOf = (d: (typeof answered)[number]) =>
    `${d.medicationId} ${d.scheduledLocalDate} ${d.scheduledLocalTime}`;
  const done = new Set(answered.map(keyOf));
  const finished = new Set(answered.map((d) => reminderId(d.occurrenceId)));
  const end = now + windowDays * DAY;
  const due: { at: number; name: string; occurrence: ScheduledOccurrence }[] = [];
  const keep: string[] = [];
  const failed: UUID[] = [];
  let moreLater = false;

  for (const { schedule, medication } of sources) {
    try {
      const zone = effectiveTimezone(schedule.timezoneMode, zones);
      const { occurrences } = generateOccurrences({
        schedule,
        medication,
        zones,
        // A day either side: a clock change can move an occurrence across midnight.
        from: localDateOf(now - DAY, zone),
        to: localDateOf(end + DAY, zone),
      });
      for (const occurrence of occurrences) {
        const at = Date.parse(occurrence.scheduledAt);
        if (done.has(keyOf(occurrence))) {
          finished.add(reminderId(occurrence.occurrenceId));
          continue;
        }
        if (at > end) moreLater = true;
        else if (at > now + MIN_LEAD) due.push({ at, name: medication.name, occurrence });
        else if (at > now - LATE) keep.push(reminderId(occurrence.occurrenceId));
      }
      moreLater ||= nextOccurrences({ schedule, medication, zones }, end, 1).length > 0;
    } catch {
      failed.push(medication.id);
    }
  }

  due.sort(
    (a, b) => a.at - b.at || a.occurrence.occurrenceId.localeCompare(b.occurrence.occurrenceId),
  );
  // One place is always free for the "keep going" notice.
  const chosen = due.slice(0, Math.max(0, limit - 1));
  moreLater ||= chosen.length < due.length;

  const reminders = chosen.map(({ at, name, occurrence }): Reminder => {
    const time = describeTime(at, occurrence.timezone, zones.device);
    return {
      identifier: reminderId(occurrence.occurrenceId),
      title: 'Medication reminder',
      body: showNames ? `${name} is scheduled for ${time}.` : `You have a dose scheduled for ${time}.`,
      data: {
        v: 1,
        kind: 'dose',
        medicationId: occurrence.medicationId,
        occurrenceId: occurrence.occurrenceId,
        at,
      },
    };
  });
  if (moreLater) {
    const last = chosen[chosen.length - 1];
    reminders.push({
      identifier: KEEP_GOING_ID,
      title: 'Keep your reminders going',
      body: 'Open MediTrack to plan your next reminders.',
      data: { v: 1, kind: 'keep-going', at: last ? last.at + MINUTE : end },
    });
  }
  return { reminders, keep, failed, answered: [...finished] };
}

/** "08:00", or "08:00 home time" when the clock on this phone will show something else. */
function describeTime(at: number, zone: string, deviceZone: string): string {
  const time = localTimeOf(at, zone);
  return time === localTimeOf(at, deviceZone) ? time : `${time} home time`;
}

const UUID_PATTERN = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

/** Validates what a tapped notification carries. Anything unexpected is null, never trusted. */
export function parseReminderPayload(data: unknown): ReminderPayload | null {
  if (!data || typeof data !== 'object') return null;
  const d = data as Record<string, unknown>;
  if (d.v !== 1 || typeof d.at !== 'number' || !Number.isFinite(d.at)) return null;
  if (d.kind === 'keep-going') return { v: 1, kind: 'keep-going', at: d.at };
  const isId = (x: unknown): x is string => typeof x === 'string' && UUID_PATTERN.test(x);
  if (d.kind !== 'dose' || !isId(d.medicationId) || !isId(d.occurrenceId)) return null;
  return { v: 1, kind: 'dose', medicationId: d.medicationId, occurrenceId: d.occurrenceId, at: d.at };
}
