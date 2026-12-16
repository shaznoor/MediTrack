/**
 * The doses scheduled on one calendar day. Pure TS. Times come only from the
 * scheduling engine, and say nothing about whether a dose was taken.
 */
import type { ISODate, LocalTime, UUID } from '@meditrack/types';

import type { ReminderSource } from './reminder-plan';
import { generateOccurrences, type TimezoneContext } from './schedule';
import { localDateOf, localTimeOf } from './timezone';

export interface PlannedDose {
  occurrenceId: UUID;
  medicationId: UUID;
  name: string;
  /** The user's own label for this time, such as "with breakfast". */
  label: string | null;
  /** On this phone's clock: the moment the reminder is due. */
  time: LocalTime;
  /** The time as the user set it, when that differs from this phone's clock. */
  plannedTime: LocalTime | null;
}

export interface DayPlan {
  /** Soonest first. */
  doses: PlannedDose[];
  /** Schedules that could not be calculated; the others are unaffected. */
  failed: number;
}

export const addDays = (date: ISODate, days: number): ISODate =>
  new Date(Date.parse(`${date}T00:00:00Z`) + days * 86_400_000).toISOString().slice(0, 10);

/** `date` is a day on this phone's calendar, which is where the user reads the list. */
export function planDay(
  sources: readonly ReminderSource[],
  zones: TimezoneContext,
  date: ISODate,
): DayPlan {
  const found: (PlannedDose & { at: number })[] = [];
  let failed = 0;
  for (const { schedule, medication } of sources) {
    try {
      // A schedule kept in another timezone can fall on the day before or after here.
      const { occurrences } = generateOccurrences({
        schedule,
        medication,
        zones,
        from: addDays(date, -1),
        to: addDays(date, 1),
      });
      for (const o of occurrences) {
        const at = Date.parse(o.scheduledAt);
        if (localDateOf(at, zones.device) !== date) continue;
        const time = localTimeOf(at, zones.device);
        found.push({
          at,
          occurrenceId: o.occurrenceId,
          medicationId: o.medicationId,
          name: medication.name,
          label: schedule.slots.find((s) => s.id === o.scheduleSlotId)?.label ?? null,
          time,
          plannedTime: time === o.scheduledLocalTime ? null : o.scheduledLocalTime,
        });
      }
    } catch {
      failed++;
    }
  }
  found.sort((a, b) => a.at - b.at || a.name.localeCompare(b.name));
  return { doses: found.map(({ at: _, ...dose }) => dose), failed };
}
