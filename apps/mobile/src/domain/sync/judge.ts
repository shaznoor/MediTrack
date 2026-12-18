/**
 * Decides what a server copy means for a record on this phone. Pure
 * TypeScript. Design: docs/PHASE_6_GATE2_DESIGN.md §5.2, §5.4, §6.6 and §7.1.
 *
 * The answer never contains merged content: a record is taken whole from one
 * side, or both sides are kept and the user decides.
 */
import type { Medication, ScheduleWithSlots } from '@meditrack/types';

import { isOnlyPaused, scheduleRules, type Rules, type Tracked } from './records';

export type Verdict =
  /** The server hasn't moved. What was sent didn't arrive, and what is waiting is still right. */
  | { is: 'unchanged' }
  /** Confirmed. The server's copy is the new base; `adopt` = it also replaces the local record. */
  | { is: 'confirmed'; adopt: boolean }
  | { is: 'conflict'; kind: ConflictKind }
  /** The server doesn't have a record it once confirmed. Never taken as a deletion. */
  | { is: 'missing' };

export type ConflictKind =
  | 'both_edited'
  | 'edited_here_deleted_there'
  | 'deleted_here_edited_there'
  | 'second_schedule';

type Versioned = { version: number; isActive: boolean; deletedAt: string | null };

/** The question a difference poses. It can change while it is open, as both sides can. */
export const kindOfConflict = (local: Versioned, server: Versioned): ConflictKind => {
  if (server.deletedAt) return 'edited_here_deleted_there';
  return local.deletedAt ? 'deleted_here_edited_there' : 'both_edited';
};

/**
 * For a record with something waiting. `server` is the server's copy of the
 * same record, null if it has none; `localRevision` is the record's now.
 */
export function judge<T extends Versioned>(
  { local, base, entry }: Tracked<T>,
  localRevision: number,
  server: T | null,
  r: Rules<T>,
): Verdict {
  if (!server) return base ? { is: 'missing' } : { is: 'unchanged' };
  if (base && server.version <= base.version) return { is: 'unchanged' };
  const sent = entry?.sent;
  // Compared with what was sent, not with what the user has typed since.
  if (sent && r.same(server, sent.record)) {
    // Not edited since, and nothing left for a later step (an archive waits until the edit is saved).
    return { is: 'confirmed', adopt: sent.revision === localRevision && r.same(server, local) };
  }
  if (r.same(server, local)) return { is: 'confirmed', adopt: true };
  return { is: 'conflict', kind: kindOfConflict(local, server) };
}

/**
 * The medication has another current schedule on the server than the one here.
 * Null if that is fine, because ours is deleted.
 */
export function judgeOtherSchedule(
  { local, base }: Tracked<ScheduleWithSlots>,
  other: ScheduleWithSlots,
): ConflictKind | null {
  if (local.deletedAt || other.deletedAt || other.id === local.id) return null;
  return base ? 'both_edited' : 'second_schedule';
}

/**
 * True when confirming `server` means an archive of ours went through, however
 * that became known: from its answer, or later when a lost answer is settled.
 * The schedule must then be read and judged with `judgeAfterArchive`, and both
 * stored together. Otherwise the next schedule change meets its own archive.
 */
export const wasArchived = (base: Medication | null, server: Medication): boolean =>
  (base?.isActive ?? true) && !server.isActive && !server.deletedAt;

/**
 * For the schedule, after the server confirmed that its medication was
 * archived. Archiving pauses the schedule in the same transaction, so a change
 * it caused carries the medication's own timestamp.
 */
export function judgeAfterArchive(
  tracked: Tracked<ScheduleWithSlots>,
  localRevision: number,
  server: ScheduleWithSlots | null,
  archived: Medication,
): Verdict {
  const { local, base } = tracked;
  if (base && server && !server.deletedAt && !server.isActive && !local.isActive) {
    // Nothing of the user's is waiting except the pause itself, and that is done,
    // whatever else another device changed.
    if (!scheduleRules.isChanged(local, base) || isOnlyPaused(local, base)) {
      return { is: 'confirmed', adopt: true };
    }
  }
  if (
    base &&
    server &&
    server.version === base.version + 1 &&
    server.updatedAt === archived.updatedAt &&
    isOnlyPaused(server, base)
  ) {
    return { is: 'confirmed', adopt: false };
  }
  return judge(tracked, localRevision, server, scheduleRules);
}

/**
 * A download says the medication was deleted, and nothing about the medication
 * itself is waiting here, but its schedule was changed. The user is asked then
 * too: taking the deletion would drop that change unseen.
 */
export const isWorkLost = (
  server: Medication,
  schedules: readonly Tracked<ScheduleWithSlots>[],
): boolean => server.deletedAt !== null && schedules.some((s) => s.entry && !s.local.deletedAt);

export type PullAction =
  | { do: 'ignore' }
  | { do: 'insert' }
  /** Take the server's copy as record and base. */
  | { do: 'replace' }
  /** Something is waiting here: follow the verdict. */
  | { do: 'judge'; verdict: Verdict }
  /** Already in conflict: keep both, with the newer server copy. */
  | { do: 'refresh-conflict' }
  /** Our own create, arriving after we deleted the record: take it as base and send the delete. */
  | { do: 'delete-late-create' };

/** For each record in a download. `tracked` null = not on this phone. */
export function decidePull<T extends Versioned>(
  tracked: Tracked<T> | null,
  localRevision: number,
  server: T,
  r: Rules<T>,
): PullAction {
  if (!tracked) return { do: server.deletedAt ? 'ignore' : 'insert' };
  const { local, base, entry } = tracked;
  if (entry?.state === 'conflict') {
    return r.same(server, local)
      ? { do: 'judge', verdict: { is: 'confirmed', adopt: true } }
      : { do: 'refresh-conflict' };
  }
  if (!base && local.deletedAt && !entry) {
    if (server.deletedAt) return { do: 'replace' };
    // Only this phone knew the id, so version 1 can only be our create.
    return server.version === 1
      ? { do: 'delete-late-create' }
      : { do: 'judge', verdict: { is: 'conflict', kind: 'deleted_here_edited_there' } };
  }
  if (!entry) return { do: !base || server.version > base.version ? 'replace' : 'ignore' };
  const verdict = judge(tracked, localRevision, server, r);
  return verdict.is === 'unchanged' ? { do: 'ignore' } : { do: 'judge', verdict };
}
