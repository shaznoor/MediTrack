/**
 * What counts as "the same" and what still has to be sent. Pure TypeScript.
 * Design: docs/PHASE_6_GATE2_DESIGN.md §5.1 and §7.1.
 */
import type { ISODateTime, Medication, ScheduleSlot, ScheduleWithSlots, UUID } from '@meditrack/types';

import { canonicalLocalTime } from '../occurrence-id';

/** One record on this phone, next to the last server version it is based on. */
export interface Tracked<T> {
  local: T;
  /** The server's copy last seen; its `version` is what the next change expects. Null = never confirmed. */
  base: T | null;
  entry: Entry<T> | null;
}

export type EntryState = 'pending' | 'in_flight' | 'conflict' | 'failed';

/** The part of an outbox row the rules need. */
export interface Entry<T> {
  state: EntryState;
  /** The last request whose result isn't known. `record` is what the server would hold if it arrived. */
  sent: { record: T; revision: number } | null;
  /** Whether the server might know the record at all. */
  everSent: boolean;
}

export type Operation = 'CREATE' | 'UPDATE' | 'ARCHIVE' | 'RESTORE' | 'DELETE';

const isDeleted = (r: { deletedAt: string | null }) => r.deletedAt !== null;

/** The slots in use, in the user's order. */
export const currentSlots = (s: ScheduleWithSlots): ScheduleSlot[] =>
  s.slots
    .filter((x) => x.isActive && !isDeleted(x))
    .sort(
      (a, b) =>
        a.sortOrder - b.sortOrder ||
        a.localTime.localeCompare(b.localTime) ||
        a.id.localeCompare(b.id),
    );

/** Everything the user can set except active and deleted. Times and versions set by the server are left out. */
function medicationDetails(m: Medication): string {
  return JSON.stringify([
    m.name,
    m.genericName,
    m.dosageAmount,
    m.dosageUnit,
    m.form,
    m.route,
    m.instructions,
    m.color,
    m.icon,
    m.notes,
    m.startDate,
    m.endDate,
  ]);
}

function scheduleDetails(s: ScheduleWithSlots): string {
  return JSON.stringify([
    s.frequencyType,
    s.intervalDays,
    s.daysOfWeek && [...s.daysOfWeek].sort((a, b) => a - b),
    s.timezoneMode,
    s.startDate,
    s.endDate,
    // The id decides the occurrence ids, so the same times under other ids are not the same schedule.
    currentSlots(s).map((x) => [x.id, canonicalLocalTime(x.localTime), x.label]),
  ]);
}

/** When timing changed here, as far as the server doesn't know yet. Null = nothing to claim. */
export interface ChangeTimes {
  schedule: ISODateTime | null;
  slots: Record<UUID, ISODateTime>;
}

export function changeTimes(local: ScheduleWithSlots, base: ScheduleWithSlots | null): ChangeTimes {
  const known = new Map(base?.slots.map((x) => [x.id, x.effectiveFrom]));
  return {
    schedule: local.effectiveFrom === base?.effectiveFrom ? null : local.effectiveFrom,
    slots: Object.fromEntries(
      currentSlots(local)
        .filter((x) => known.get(x.id) !== x.effectiveFrom)
        .map((x) => [x.id, x.effectiveFrom]),
    ),
  };
}

/** How one kind of record is compared. */
export interface Rules<T> {
  sameDetails(a: T, b: T): boolean;
  /** Same content: details, active and deleted. Two deleted copies are the same whatever they say. */
  same(a: T, b: T): boolean;
  /** Whether anything still has to be sent. */
  isChanged(local: T, base: T | null): boolean;
}

type Common = { isActive: boolean; deletedAt: string | null };

function rules<T extends Common>(
  details: (r: T) => string,
  alsoChanged: (local: T, base: T) => boolean = () => false,
): Rules<T> {
  const sameDetails = (a: T, b: T) => details(a) === details(b);
  const same = (a: T, b: T) =>
    isDeleted(a) || isDeleted(b)
      ? isDeleted(a) === isDeleted(b)
      : a.isActive === b.isActive && sameDetails(a, b);
  return {
    sameDetails,
    same,
    isChanged: (local, base) =>
      !base || !same(local, base) || (!isDeleted(local) && alsoChanged(local, base)),
  };
}

export const medicationRules: Rules<Medication> = rules(medicationDetails);
export const scheduleRules: Rules<ScheduleWithSlots> = rules(scheduleDetails, (local, base) => {
  // Paused and resumed offline: the details are the same, but the time in between doesn't count.
  const t = changeTimes(local, base);
  return t.schedule !== null || Object.keys(t.slots).length > 0;
});

/** The schedule was only paused. Archiving its medication does exactly this on the server. */
export const isOnlyPaused = (local: ScheduleWithSlots, base: ScheduleWithSlots): boolean =>
  base.isActive &&
  !local.isActive &&
  !isDeleted(local) &&
  !isDeleted(base) &&
  !scheduleRules.isChanged({ ...local, isActive: true }, base);

/**
 * The schedule as it must be next to its medication: paused under an archived
 * one, deleted with a deleted one. The server's triggers do the same.
 */
export function underMedication(s: ScheduleWithSlots, m: Medication): ScheduleWithSlots {
  if (m.deletedAt && !s.deletedAt) return { ...s, deletedAt: m.deletedAt };
  return !m.isActive && s.isActive && !s.deletedAt ? { ...s, isActive: false } : s;
}

/**
 * What the outbox should say after a local change or a server answer.
 *  - 'forget': remove the record and its entry; the server never heard of it.
 *  - 'nothing': remove the entry and any conflict, keep the record; there is nothing to send.
 *    (Deleting one's own side of two added schedules ends that conflict this way.)
 */
export function nextEntry<T extends Common>(
  { local, base, entry }: Tracked<T>,
  r: Rules<T>,
): Operation | 'forget' | 'nothing' {
  if (!base) {
    if (!isDeleted(local)) return 'CREATE';
    if (!entry?.everSent) return 'forget';
    // Unanswered: find out whether it arrived. If it didn't, there is nothing to
    // delete, but the deleted row stays in case the create turns up late.
    return entry.sent ? 'DELETE' : 'nothing';
  }
  // While a result is unknown or a decision is open the entry must stay, even if
  // the user has undone the change: the server has something this phone hasn't taken.
  if (!r.isChanged(local, base)) {
    return entry?.sent || entry?.state === 'conflict' ? 'UPDATE' : 'nothing';
  }
  if (isDeleted(local)) return 'DELETE';
  if (local.isActive !== base.isActive && r.sameDetails(local, base)) {
    return local.isActive ? 'RESTORE' : 'ARCHIVE';
  }
  return 'UPDATE';
}
