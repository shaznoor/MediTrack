import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';

import type { Medication, UUID } from '@meditrack/types';
import type { MedicationInput } from '@meditrack/validation';

import {
  createSupabaseMedicationRepository,
  MedicationError,
} from '../../data/medication-repository';
import { logger } from '../../lib/logger';
import { getSupabaseClient } from '../../lib/supabase';
import { useAuthStore } from '../../stores/auth-store';
import { activeSchedulesKey, schedulesKey } from '../schedules/hooks';

const repository = createSupabaseMedicationRepository(getSupabaseClient, (kind, op) =>
  logger.warn('medication_error', { op, kind }),
);

/** Keys include the user so one account's cache can never be read by another. */
const listKey = (userId: string | undefined) => ['medications', userId, 'list'] as const;
const detailKey = (userId: string | undefined, id: UUID) =>
  ['medications', userId, 'detail', id] as const;
const useUserId = () => useAuthStore((s) => s.user?.id);

/** supabase-js already retries failed reads; retrying again here only delays the message. */
const retry = false;

export function useMedications() {
  const userId = useUserId();
  return useQuery({
    queryKey: listKey(userId),
    queryFn: () => repository.list(),
    enabled: !!userId,
    retry,
  });
}

export function useMedication(id: UUID) {
  const userId = useUserId();
  const client = useQueryClient();
  return useQuery({
    queryKey: detailKey(userId, id),
    queryFn: () => repository.get(id),
    enabled: !!userId && !!id,
    retry,
    placeholderData: () =>
      client.getQueryData<Medication[]>(listKey(userId))?.find((m) => m.id === id),
  });
}

/** Puts the server's answer in the cache, then refreshes the list. */
function useStoreResult() {
  const userId = useUserId();
  const client = useQueryClient();
  return (m: Medication) => {
    client.setQueryData(detailKey(userId, m.id), m);
    client.setQueryData<Medication[]>(listKey(userId), (old) =>
      old ? [...old.filter((x) => x.id !== m.id), m] : old,
    );
    void client.invalidateQueries({ queryKey: listKey(userId) });
  };
}

/** A conflict or missing row means the cached copy is stale: refresh it. */
function useRefreshOnStale() {
  const userId = useUserId();
  const client = useQueryClient();
  return (error: Error) => {
    if (error instanceof MedicationError && ['conflict', 'not-found'].includes(error.kind)) {
      void client.invalidateQueries({ queryKey: ['medications', userId] });
    }
  };
}

export function useCreateMedication() {
  const userId = useUserId();
  const client = useQueryClient();
  const onSuccess = useStoreResult();
  return useMutation({
    mutationFn: (v: { id: UUID; input: MedicationInput }) => repository.create(v.id, v.input),
    onSuccess,
    // It may have been saved even though the reply was lost, so the list must be re-read.
    onError: () => void client.invalidateQueries({ queryKey: listKey(userId) }),
  });
}

/** Reminders depend on the medication's name, dates and state; a failed attempt may still have been saved. */
function useRefreshReminders() {
  const userId = useUserId();
  const client = useQueryClient();
  return () => void client.invalidateQueries({ queryKey: activeSchedulesKey(userId) });
}

export function useUpdateMedication() {
  const onSettled = useRefreshReminders();
  const onSuccess = useStoreResult();
  const onError = useRefreshOnStale();
  return useMutation({
    mutationFn: (v: { id: UUID; version: number; input: MedicationInput }) =>
      repository.update(v.id, v.version, v.input),
    onSuccess,
    onError,
    onSettled,
  });
}

export function useSetMedicationActive() {
  const onSettled = useRefreshReminders();
  const userId = useUserId();
  const client = useQueryClient();
  const store = useStoreResult();
  const onError = useRefreshOnStale();
  return useMutation({
    mutationFn: (v: { medication: Medication; active: boolean }) =>
      repository.setActive(v.medication.id, v.medication.version, v.active),
    onSuccess: (m) => {
      store(m);
      // The database pauses the schedule together with its medication.
      void client.invalidateQueries({ queryKey: schedulesKey(userId) });
    },
    onError,
    onSettled,
  });
}

export function useDeleteMedication() {
  const onSettled = useRefreshReminders();
  const userId = useUserId();
  const client = useQueryClient();
  const onError = useRefreshOnStale();
  return useMutation({
    mutationFn: (m: Medication) => repository.remove(m.id, m.version),
    onSuccess: (_, m) => {
      client.setQueryData<Medication[]>(listKey(userId), (old) => old?.filter((x) => x.id !== m.id));
      void client.invalidateQueries({ queryKey: listKey(userId) });
    },
    onError,
    onSettled,
  });
}

export const isMedicationMissing = (e: unknown) =>
  e instanceof MedicationError && e.kind === 'not-found';

export const medicationErrorMessage = (e: unknown) =>
  e instanceof MedicationError ? e.message : 'Something went wrong. Please try again.';
