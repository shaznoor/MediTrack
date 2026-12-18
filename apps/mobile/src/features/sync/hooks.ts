import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import * as Crypto from 'expo-crypto';
import { useCallback } from 'react';

import type { UUID } from '@meditrack/types';
import type { MedicationInput } from '@meditrack/validation';

import { useToast } from '../../components/ui';
import { accounts, openData } from '../../data/account';
import { resolveConflict } from '../../data/local/apply';
import {
  discardRefused,
  listAttention,
  readConflict,
  retryRefused,
  type Entity,
} from '../../data/local/attention';
import { useSyncState } from '../../data/sync/state';
import type { Choice } from '../../domain/sync/resolve';
import { syncMessage } from '../../domain/sync/status';
import { useAuthStore } from '../../stores/auth-store';

const context = () => ({ at: new Date().toISOString(), newId: Crypto.randomUUID });
const openFile = (userId: UUID | undefined) => {
  const account = accounts?.current();
  if (!account || account.userId !== userId) throw new Error('account_not_open');
  return account.db;
};

const attentionKey = (userId: UUID | undefined) => ['attention', userId] as const;

/** Conflicts and refused changes. Read again whenever a sync ends or finds something. */
export function useAttention() {
  const userId = useAuthStore((s) => s.user?.id);
  const changes = useSyncState((s) => s.changes);
  const conflicts = useSyncState((s) => s.settled?.conflicts ?? 0);
  const failed = useSyncState((s) => s.settled?.failed ?? 0);
  return useQuery({
    queryKey: [...attentionKey(userId), changes, conflicts, failed],
    queryFn: () => listAttention(openFile(userId)),
    enabled: !!accounts && !!userId && conflicts + failed > 0,
    placeholderData: (old) => (conflicts + failed > 0 ? old : undefined),
    retry: false,
  });
}

export function useConflict(entity: Entity, id: UUID) {
  const userId = useAuthStore((s) => s.user?.id);
  const changes = useSyncState((s) => s.changes);
  return useQuery({
    queryKey: [...attentionKey(userId), entity, id, changes],
    queryFn: () => readConflict(openFile(userId), entity, id),
    enabled: !!userId && !!id,
    placeholderData: (old) => old,
    retry: false,
  });
}

/** Everything on screen may have changed, and there is something to send. */
function useAfterDecision() {
  const client = useQueryClient();
  const userId = useAuthStore((s) => s.user?.id);
  return () => {
    for (const key of ['attention', 'medications', 'schedules']) {
      void client.invalidateQueries({ queryKey: [key, userId] });
    }
    void openData()?.engine.request({ now: true });
  };
}

/** Resolves to 'changed' if the other version isn't the one that was shown any more. */
export function useDecide() {
  const userId = useAuthStore((s) => s.user?.id);
  const onSettled = useAfterDecision();
  return useMutation({
    // `edit`: combined by hand, saved in one step with the decision to keep mine.
    mutationFn: (v: {
      entity: Entity;
      id: UUID;
      choice: Choice;
      serverVersion: number;
      edit?: MedicationInput;
    }) => resolveConflict(openFile(userId), v, context()),
    onSettled,
  });
}

export function useRefused() {
  const userId = useAuthStore((s) => s.user?.id);
  const onSettled = useAfterDecision();
  const retry = useMutation({
    mutationFn: async (v: { entity: Entity; id: UUID }) => {
      await retryRefused(openFile(userId), v.entity, v.id, context().at);
    },
    onSettled,
  });
  const discard = useMutation({
    mutationFn: (v: { entity: Entity; id: UUID }) =>
      discardRefused(openFile(userId), v.entity, v.id, context()),
    onSettled,
  });
  return { retry, discard };
}

export function useSyncMessage() {
  const settled = useSyncState((s) => s.settled);
  const guestEnded = useAuthStore((s) => s.sessionEnded && s.isAnonymous);
  return settled && syncMessage(settled, guestEnded);
}

/** Says that something is saved, and where, if it hasn't left this phone. */
export function useSavedToast() {
  const toast = useToast();
  return useCallback(
    (text: string) => {
      const away = useSyncState.getState().settled?.stopped;
      toast(away ? `${text} Saved on this phone; not synced yet.` : text, 'success');
    },
    [toast],
  );
}

export function useRepairNotice() {
  const repaired = useSyncState((s) => s.repaired);
  const confirm = () => {
    useSyncState.setState({ repaired: null });
    void accounts?.confirmRepair();
  };
  return { repaired, confirm };
}
