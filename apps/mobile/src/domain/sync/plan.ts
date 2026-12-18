/**
 * Decides the next request for one medication and its schedules. Pure
 * TypeScript. Design: docs/PHASE_6_GATE2_DESIGN.md §5.4.
 *
 * Only one step is given at a time. Its result changes the records, so the
 * next one is worked out from them again: nothing old is ever replayed.
 */
import type { Medication, ScheduleWithSlots, UUID } from '@meditrack/types';

import {
  changeTimes,
  isOnlyPaused,
  medicationRules,
  scheduleRules,
  type ChangeTimes,
  type Tracked,
} from './records';

export interface MedicationGroup {
  medication: Tracked<Medication>;
  /** The current schedule and any deleted ones still waiting. */
  schedules: Tracked<ScheduleWithSlots>[];
  /** Doses of it were recorded that the server doesn't have. */
  hasAnswers?: boolean;
}

export type Step =
  /** Read the server's copy first: an earlier request may or may not have arrived. */
  | { do: 'settle'; entity: 'medication' | 'schedule'; id: UUID }
  /** `record` is what the server will hold if this succeeds. `expectedVersion` null = create. */
  | {
      do: 'save' | 'archive' | 'delete';
      entity: 'medication';
      expectedVersion: number | null;
      record: Medication;
    }
  | {
      do: 'save';
      entity: 'schedule';
      expectedVersion: number | null;
      record: ScheduleWithSlots;
      changed: ChangeTimes;
    }
  | { do: 'delete'; entity: 'schedule'; expectedVersion: number; record: ScheduleWithSlots };

type Any = Tracked<Medication> | Tracked<ScheduleWithSlots>;
/** Waits for the user: a decision, or a correction of something the server refused. */
const isBlocked = ({ entry }: Any) => entry?.state === 'conflict' || entry?.state === 'failed';

/** Null = nothing to send now, because all is sent or the rest waits for the user. */
export function nextStep({ medication, schedules, hasAnswers = false }: MedicationGroup): Step | null {
  const { local, base } = medication;
  if (isBlocked(medication)) return null;
  if (medication.entry?.sent) return { do: 'settle', entity: 'medication', id: local.id };

  if (local.deletedAt) {
    // Its recorded doses can only be kept if the server has had it.
    if (!base && hasAnswers) {
      return { do: 'save', entity: 'medication', expectedVersion: null, record: { ...local, deletedAt: null, isActive: true } };
    }
    // The server deletes the schedules with it, so nothing else is sent.
    if (!base || base.deletedAt) return null;
    return { do: 'delete', entity: 'medication', expectedVersion: base.version, record: local };
  }

  // 1. The medication itself. Archiving waits until its schedules are sent.
  const active = local.isActive || (base?.isActive ?? true);
  const record = { ...local, isActive: active };
  if (medicationRules.isChanged(record, base)) {
    return { do: 'save', entity: 'medication', expectedVersion: base?.version ?? null, record };
  }
  const willArchive = !local.isActive && base!.isActive;

  // 2. Deleted schedules go first: the server allows one current schedule per medication.
  const ordered = [
    ...schedules.filter((s) => s.local.deletedAt),
    ...schedules.filter((s) => !s.local.deletedAt),
  ];
  for (const s of ordered) {
    if (isBlocked(s)) return null;
    if (s.entry?.sent) return { do: 'settle', entity: 'schedule', id: s.local.id };
    if (s.local.deletedAt) {
      if (s.base && !s.base.deletedAt) {
        return { do: 'delete', entity: 'schedule', expectedVersion: s.base.version, record: s.local };
      }
      continue;
    }
    // 3. The current one. If archiving will pause it anyway, pausing it first adds nothing
    //    and could meet a conflict that doesn't matter.
    if (willArchive && s.base && isOnlyPaused(s.local, s.base)) continue;
    if (scheduleRules.isChanged(s.local, s.base)) {
      return {
        do: 'save',
        entity: 'schedule',
        expectedVersion: s.base?.version ?? null,
        record: s.local,
        changed: changeTimes(s.local, s.base),
      };
    }
  }

  // 4. Archive. A schedule with its own change was sent paused, so this moves nothing on the server.
  return willArchive
    ? { do: 'archive', entity: 'medication', expectedVersion: base!.version, record: local }
    : null;
}
