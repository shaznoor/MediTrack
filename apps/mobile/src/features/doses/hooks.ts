import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';

import type { ISODate, UUID } from '@meditrack/types';

import { useToast } from '../../components/ui';
import { DoseError, type DoseEntry, type NewAnswer } from '../../data/dose-repository';
import { useSyncState } from '../../data/sync/state';
import { dosesOf, recordsDoses } from '../../data/repositories';
import { useAuthStore } from '../../stores/auth-store';
import { activeSchedulesKey } from '../schedules/hooks';
import { useSavedToast } from '../sync/hooks';

/**
 * Inside the key of the schedules, because which doses there are follows from
 * them: whatever refreshes those, such as an edit or a sync, refreshes these.
 */
const dosesKey = (userId: string | undefined) => [...activeSchedulesKey(userId), 'doses'] as const;
const useUserId = () => useAuthStore((s) => s.user?.id);

/** A dose becomes due, and later missed, by the clock alone. */
const TICK = 30_000;

/** `today` is this phone's date; a new day is a new list. */
export function useTodaysDoses(today: ISODate) {
  const userId = useUserId();
  return useQuery({
    queryKey: [...dosesKey(userId), 'today', today],
    queryFn: () => dosesOf(userId).today(),
    enabled: recordsDoses && !!userId,
    refetchInterval: TICK,
    staleTime: 0,
    retry: false,
  });
}

/** Doses that need no reminder any more. */
export function useAnsweredDoses(enabled: boolean) {
  const userId = useUserId();
  return useQuery({
    queryKey: [...dosesKey(userId), 'answered'],
    queryFn: () => dosesOf(userId).answered(),
    enabled: enabled && recordsDoses && !!userId,
    staleTime: 0,
    retry: false,
  });
}

const SAVED = {
  taken: 'Recorded as taken.',
  skipped: 'Recorded as skipped.',
  pending: 'Taken back.',
};

/** One tap on Today: taken now, skipped, or the answer taken back. */
export function useQuickAnswer(dose: DoseEntry) {
  const userId = useUserId();
  const client = useQueryClient();
  const toast = useToast();
  const saved = useSavedToast();
  return useMutation({
    // Nothing is sent from here, so being offline doesn't matter.
    networkMode: 'always',
    mutationFn: (status: keyof typeof SAVED) => {
      const r = dose.record;
      const seen = r && { status: r.status, takenAt: r.takenAt, note: r.note };
      const takenAt = status === 'taken' ? new Date().toISOString() : null;
      return dosesOf(userId).answer(dose.occurrenceId, seen, {
        status,
        takenAt,
        note: r?.note ?? null,
      });
    },
    onSuccess: (_, status) => saved(SAVED[status]),
    onError: (e) => toast(doseErrorMessage(e), 'error'),
    // Also after a refusal: what is shown was out of date then. Waited for, so that nothing is pressed twice.
    onSettled: () => client.invalidateQueries({ queryKey: dosesKey(userId) }),
  });
}

/** One dose with everything recorded for it, for the dose sheet. */
export function useDose(occurrenceId: UUID) {
  const userId = useUserId();
  return useQuery({
    queryKey: [...dosesKey(userId), 'one', occurrenceId],
    queryFn: () => dosesOf(userId).get(occurrenceId),
    enabled: recordsDoses && !!userId && !!occurrenceId,
    refetchInterval: TICK,
    retry: false,
  });
}

/** Saves what the dose sheet says. `seen` is the answer that was on screen when it opened. */
export function useSaveAnswer(occurrenceId: UUID) {
  const userId = useUserId();
  const client = useQueryClient();
  return useMutation({
    networkMode: 'always',
    mutationFn: (v: { seen: NewAnswer | null; answer: NewAnswer }) =>
      dosesOf(userId).answer(occurrenceId, v.seen, v.answer),
    onSettled: () => client.invalidateQueries({ queryKey: dosesKey(userId) }),
  });
}

/** Doses recorded differently on another device. Read only while the sync says there are questions. */
export function useDoseQuestions() {
  const userId = useUserId();
  const changes = useSyncState((s) => s.changes);
  const conflicts = useSyncState((s) => s.settled?.conflicts ?? 0);
  return useQuery({
    queryKey: [...dosesKey(userId), 'questions', changes, conflicts],
    queryFn: () => dosesOf(userId).questions(),
    enabled: recordsDoses && !!userId && conflicts > 0,
    placeholderData: (old) => (conflicts > 0 ? old : undefined),
    retry: false,
  });
}

export function useDoseQuestion(occurrenceId: UUID, enabled: boolean) {
  const userId = useUserId();
  const changes = useSyncState((s) => s.changes);
  return useQuery({
    queryKey: [...dosesKey(userId), 'question', occurrenceId, changes],
    queryFn: () => dosesOf(userId).question(occurrenceId),
    enabled: enabled && recordsDoses && !!userId,
    placeholderData: (old) => old,
    retry: false,
  });
}

export function useDecideDose(occurrenceId: UUID) {
  const userId = useUserId();
  const client = useQueryClient();
  return useMutation({
    networkMode: 'always',
    mutationFn: (v: { keep: 'mine' | 'theirs'; serverVersion: number }) =>
      dosesOf(userId).decide(occurrenceId, v.keep, v.serverVersion),
    onSettled: () => client.invalidateQueries({ queryKey: dosesKey(userId) }),
  });
}

export const doseErrorMessage = (e: unknown) =>
  e instanceof DoseError ? e.message : 'Something went wrong. Please try again.';

/** History: counts for each day of a range, for one medicine or all (undefined). */
export function useDoseCounts(from: ISODate, to: ISODate, medicationId: UUID | undefined) {
  const userId = useUserId();
  return useQuery({
    queryKey: [...dosesKey(userId), 'counts', from, to, medicationId ?? null],
    queryFn: () => dosesOf(userId).counts(from, to, medicationId),
    enabled: recordsDoses && !!userId,
    refetchInterval: TICK,
    placeholderData: (old) => old,
    retry: false,
  });
}

/** History: every planned or recorded dose of one day. */
export function useDosesOn(date: ISODate, medicationId: UUID | undefined) {
  const userId = useUserId();
  return useQuery({
    queryKey: [...dosesKey(userId), 'day', date, medicationId ?? null],
    queryFn: () => dosesOf(userId).day(date, medicationId),
    enabled: recordsDoses && !!userId,
    refetchInterval: TICK,
    retry: false,
  });
}

/** Every medicine that has doses, deleted ones included. */
export function useDoseMedications() {
  const userId = useUserId();
  return useQuery({
    queryKey: [...dosesKey(userId), 'medications'],
    queryFn: () => dosesOf(userId).medications(),
    enabled: recordsDoses && !!userId,
    retry: false,
  });
}
