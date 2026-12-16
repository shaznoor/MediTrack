import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useState } from 'react';

import type { ScheduleWithSlots, UUID } from '@meditrack/types';

import {
  createSupabaseScheduleRepository,
  ScheduleError,
  type SaveSchedule,
} from '../../data/schedule-repository';
import type { TimezoneContext } from '../../domain/schedule';
import { getDeviceTimezone } from '../../lib/date';
import { logger } from '../../lib/logger';
import { getSupabaseClient } from '../../lib/supabase';
import { useAuthStore } from '../../stores/auth-store';

export const scheduleRepository = createSupabaseScheduleRepository(getSupabaseClient, (kind, op) =>
  logger.warn('schedule_error', { op, kind }),
);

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
    queryFn: () => scheduleRepository.getForMedication(medicationId),
    enabled: !!userId && !!medicationId,
    retry: false, // supabase-js already retries failed reads
  });
}

/** Every active schedule. The same cached list the reminders are planned from. */
export function useActiveSchedules() {
  const userId = useUserId();
  return useQuery({
    queryKey: activeSchedulesKey(userId),
    queryFn: () => scheduleRepository.listActive(),
    enabled: !!userId,
    retry: false,
  });
}

/** Shares the cache rules: store the server's answer, and re-read after any failure. */
function useScheduleMutation<V, R extends ScheduleWithSlots | void>(
  mutationFn: (v: V) => Promise<R>,
  medicationIdOf: (v: V) => UUID,
) {
  const userId = useUserId();
  const client = useQueryClient();
  const key = (v: V) => [...schedulesKey(userId), medicationIdOf(v)];
  return useMutation({
    mutationFn,
    onSuccess: (result, v) => client.setQueryData(key(v), result ?? null),
    // It may have been saved although the reply was lost, or the cached copy is stale.
    onError: (_, v) => void client.invalidateQueries({ queryKey: key(v) }),
    // Reminders follow every change, and every attempt that may have been saved.
    onSettled: () => void client.invalidateQueries({ queryKey: activeSchedulesKey(userId) }),
  });
}

export const useSaveSchedule = () =>
  useScheduleMutation(
    (v: SaveSchedule) => scheduleRepository.save(v),
    (v) => v.medicationId,
  );
export const useSetScheduleActive = () =>
  useScheduleMutation(
    (v: { schedule: ScheduleWithSlots; active: boolean }) =>
      scheduleRepository.setActive(v.schedule, v.active),
    (v) => v.schedule.medicationId,
  );
export const useDeleteSchedule = () =>
  useScheduleMutation(
    (s: ScheduleWithSlots) => scheduleRepository.remove(s),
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
    const timer = setInterval(() => setNow(Date.now()), 30_000);
    return () => clearInterval(timer);
  }, []);
  return now;
}

export const scheduleErrorMessage = (e: unknown) =>
  e instanceof ScheduleError ? e.message : 'Something went wrong. Please try again.';
