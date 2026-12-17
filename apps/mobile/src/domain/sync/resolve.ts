/**
 * Carries out the user's decision about a conflict. Pure TypeScript.
 * Design: docs/PHASE_6_GATE2_DESIGN.md §7.2.
 *
 * Returns the records to store. Whatever then differs from its base is sent
 * like any other change, with a version check: nothing is forced.
 */
import type { Medication, ScheduleWithSlots, UUID } from '@meditrack/types';

import { currentSlots, isOnlyPaused } from './records';

export type Choice = 'theirs' | 'mine';

export interface Stored<T> {
  local: T;
  base: T | null;
}
export interface Resolution {
  medications: Stored<Medication>[];
  schedules: Stored<ScheduleWithSlots>[];
  /** Schedules the server never had, to remove from this phone. */
  forget: UUID[];
}

const nothing = (): Resolution => ({ medications: [], schedules: [], forget: [] });
const taken = <T>(server: T): Stored<T> => ({ local: server, base: server });

/** The same schedule as a new record: the old ids are finished on the server. */
function copySchedule(
  s: ScheduleWithSlots,
  medicationId: UUID,
  newId: () => UUID,
): ScheduleWithSlots {
  const id = newId();
  return {
    ...s,
    id,
    medicationId,
    slots: currentSlots(s).map((x) => ({ ...x, id: newId(), scheduleId: id })),
  };
}

/**
 * Mine, against the server's newer copy. A time removed there can't come back
 * under its old id, so if mine still has it, it becomes a new one.
 */
function keepMine(
  mine: ScheduleWithSlots,
  server: ScheduleWithSlots,
  newId: () => UUID,
): ScheduleWithSlots {
  const finished = new Set(server.slots.filter((x) => x.deletedAt).map((x) => x.id));
  if (!currentSlots(mine).some((x) => finished.has(x.id))) return mine;
  return {
    ...mine,
    slots: mine.slots.map((x) => (finished.has(x.id) && !x.deletedAt ? { ...x, id: newId() } : x)),
  };
}

/**
 * `schedule` is the medication's current schedule here, or the one deleted with it, if any.
 */
export function resolveMedication(
  choice: Choice,
  mine: Medication,
  server: Medication,
  schedule: Stored<ScheduleWithSlots> | null,
  newId: () => UUID,
): Resolution {
  const out = nothing();
  if (choice === 'mine' && !server.deletedAt) {
    out.medications.push({ local: mine, base: server });
    return out;
  }

  out.medications.push(taken(server));
  if (server.deletedAt) {
    if (choice === 'mine') {
      const copy = { ...mine, id: newId() };
      out.medications.push({ local: copy, base: null });
      if (schedule) {
        out.schedules.push({ local: copySchedule(schedule.local, copy.id, newId), base: null });
      }
    }
    // The server deleted the schedule with its medication; the next full download brings its own copy.
    if (schedule?.base) {
      out.schedules.unshift({
        local: { ...schedule.local, deletedAt: server.deletedAt },
        base: { ...schedule.base, deletedAt: server.deletedAt },
      });
    } else if (schedule) {
      out.forget.push(schedule.local.id);
    }
  } else if (schedule?.base && (mine.deletedAt || isOnlyPaused(schedule.local, schedule.base))) {
    // Undo what deleting or archiving it here did to its schedule.
    out.schedules.push(taken(schedule.base));
  }
  return out;
}

/**
 * `server` is the server's copy of this schedule, null if it never had one.
 * `other` is a different current schedule the medication has there. `added` is
 * the one the user put in its place here, if they had deleted this one.
 */
export function resolveSchedule(
  choice: Choice,
  mine: Stored<ScheduleWithSlots>,
  server: ScheduleWithSlots | null,
  other: ScheduleWithSlots | null,
  added: ScheduleWithSlots | null,
  now: string,
  newId: () => UUID,
): Resolution {
  const out = nothing();
  const { local } = mine;
  // Theirs comes back, so what replaced ours goes. It was never sent: deletions go first.
  if (choice === 'theirs' && local.deletedAt && added) out.forget.push(added.id);
  if (server && !server.deletedAt) {
    out.schedules.push(
      choice === 'mine' ? { local: keepMine(local, server, newId), base: server } : taken(server),
    );
    return out;
  }

  // Ours is gone there, or was never there.
  if (server) out.schedules.push(taken(server));
  else if (choice === 'theirs') out.forget.push(local.id);

  if (choice === 'theirs') {
    if (other) out.schedules.push(taken(other));
    return out;
  }
  if (other) out.schedules.push({ local: { ...other, deletedAt: now }, base: other });
  out.schedules.push({
    local: server ? copySchedule(local, local.medicationId, newId) : local,
    base: null,
  });
  return out;
}
