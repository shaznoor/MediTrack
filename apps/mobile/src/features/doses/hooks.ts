import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';

import type { ISODate } from '@meditrack/types';

import { useToast } from '../../components/ui';
import { DoseError, type DoseEntry } from '../../data/dose-repository';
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

const SAVED = { taken: 'Recorded as taken.', skipped: 'Recorded as skipped.', pending: 'Taken back.' };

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

export const doseErrorMessage = (e: unknown) =>
  e instanceof DoseError ? e.message : 'Something went wrong. Please try again.';
