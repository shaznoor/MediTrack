import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useState } from 'react';
import { AppState } from 'react-native';

import type { ScheduleWithSlots, UUID } from '@meditrack/types';

import { schedulesOf } from '../../data/repositories';
import { ScheduleError, type SaveSchedule, type ScheduleRepository } from '../../data/schedule-repository';
import type { TimezoneContext } from '../../domain/schedule';
import { getDeviceTimezone } from '../../lib/date';
import { useAuthStore } from '../../stores/auth-store';

/** Includes the user, so one account's cache can never be read by another. */
export const schedulesKey = (userId: string | undefined) => ['schedules', userId] as const;
/** Every active schedule, read for reminders. Inside `schedulesKey`, so refreshing that refreshes both. */
export const activeSchedulesKey = (userId: string | undefined) =>
  [...schedulesKey(userId), 'active'] as const;
const useUserId = () => useAuthStore((s) => s.user?.id);

export function useSchedule(medicationId: UUID) {
  const userId = useUserId();
  return useQuery({
    queryKey: [...schedulesKey(userId), medicationId],
    queryFn: () => schedulesOf(userId).getForMedication(medicationId),
    enabled: !!userId && !!medicationId,
    retry: false,
  });
}

/** Every active schedule. The same cached list the reminders are planned from. */
export function useActiveSchedules() {
  const userId = useUserId();
  return useQuery({
    queryKey: activeSchedulesKey(userId),
    queryFn: () => schedulesOf(userId).listActive(),
    enabled: !!userId,
    retry: false,
  });
}

/** Shares the cache rules: store the server's answer, and re-read after any failure. */
function useScheduleMutation<V, R extends ScheduleWithSlots | void>(
  run: (repository: ScheduleRepository, v: V) => Promise<R>,
  medicationIdOf: (v: V) => UUID,
) {
  const userId = useUserId();
  const client = useQueryClient();
  const key = (v: V) => [...schedulesKey(userId), medicationIdOf(v)];
  return useMutation({
    mutationFn: (v: V) => run(schedulesOf(userId), v),
    onSuccess: (result, v) => client.setQueryData(key(v), result ?? null),
    // It may have been saved although the reply was lost, or the cached copy is stale.
    onError: (_, v) => void client.invalidateQueries({ queryKey: key(v) }),
    // Reminders follow every change, and every attempt that may have been saved.
    onSettled: () => void client.invalidateQueries({ queryKey: activeSchedulesKey(userId) }),
  });
}

export const useSaveSchedule = () =>
  useScheduleMutation(
    (r, v: SaveSchedule) => r.save(v),
    (v) => v.medicationId,
  );
export const useSetScheduleActive = () =>
  useScheduleMutation(
    (r, v: { schedule: ScheduleWithSlots; active: boolean }) => r.setActive(v.schedule, v.active),
    (v) => v.schedule.medicationId,
  );
export const useDeleteSchedule = () =>
  useScheduleMutation(
    (r, s: ScheduleWithSlots) => r.remove(s),
    (s) => s.medicationId,
  );

/** The zones schedules are calculated in: home from the profile, device from this phone, now. */
export function useZones(): TimezoneContext {
  const home = useAuthStore((s) => s.profile?.homeTimezone);
  const device = getDeviceTimezone();
  return { home: home ?? device, device };
}

/** Current time, refreshed every half minute so passed times drop off the list. */
export function useNow(): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const tick = () => setNow(Date.now());
    const timer = setInterval(tick, 30_000);
    // Timers stand still in the background: on return it may be another day.
    const sub = AppState.addEventListener('change', (state) => {
      if (state === 'active') tick();
    });
    return () => {
      clearInterval(timer);
      sub.remove();
    };
  }, []);
  return now;
}

export const scheduleErrorMessage = (e: unknown) =>
  e instanceof ScheduleError ? e.message : 'Something went wrong. Please try again.';
