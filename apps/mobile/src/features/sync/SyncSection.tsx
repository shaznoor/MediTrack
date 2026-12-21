import { useRouter } from 'expo-router';
import React, { useState } from 'react';
import { StyleSheet, View } from 'react-native';

import { spacing } from '@meditrack/ui-tokens';

import {
  Button,
  Card,
  ConfirmDialog,
  ListGroup,
  ListRow,
  SectionHeader,
  Text,
  useToast,
} from '../../components/ui';
import { accounts } from '../../data/account';
import type { AttentionItem } from '../../data/local/attention';
import { syncNow } from '../../data/repositories';
import type { SyncStatus } from '../../data/sync/engine';
import { useSyncState } from '../../data/sync/state';
import { formatDateTime } from '../../lib/date';
import { useAuthStore } from '../../stores/auth-store';
import { useAttention, useRefused } from './hooks';
import { useDoseQuestions } from '../doses/hooks';
import { ConflictNotice, DoseQuestionNotice, RepairNotice } from './SyncNotices';

const describe = (s: SyncStatus, guestEnded: boolean): string => {
  if (guestEnded) return 'Stopped';
  if (s.state === 'SYNCING') return 'Syncing…';
  if (s.failed > 0) return 'Some changes refused';
  if (s.conflicts > 0) return 'Needs your decision';
  if (s.stopped === 'offline') return 'Offline';
  if (s.stopped) return 'Not reachable';
  return s.state === 'SUCCESS' ? 'Synced' : 'Waiting';
};
/** Where the user's changes are, in one sentence. */
const explain = (s: SyncStatus): string => {
  const n = s.waiting === 1 ? '1 change is' : `${s.waiting} changes are`;
  if (s.failed > 0 || s.conflicts > 0) return 'Some changes need you before they can be synced. They’re listed above.';
  if (s.waiting === 0) return s.lastSyncAt ? 'Everything on this phone is also saved in your account.' : 'Nothing has been synced yet.';
  if (s.stopped === 'offline') return `${n} saved on this phone and will be sent when you’re back online.`;
  if (s.stopped) return `${n} saved on this phone. MediTrack will keep trying to send them.`;
  return `${n} saved on this phone and will be sent at the next sync.`;
};
const count = (n: number) => (n === 0 ? 'Nothing' : n === 1 ? '1 change' : `${n} changes`);

/** Settings: how syncing stands, and everything that needs the user. */
export function SyncSection() {
  const status = useSyncState((s) => s.status);
  const guestEnded = useAuthStore((s) => s.sessionEnded && s.isAnonymous);
  const items = useAttention().data ?? [];
  const doses = useDoseQuestions().data ?? [];
  const [busy, setBusy] = useState(false);
  // The web preview has nothing to sync.
  if (!accounts) return null;
  return (
    <>
      <SectionHeader title="Sync" />
      <RepairNotice />
      {items.map((item) =>
        item.state === 'conflict' ? (
          <ConflictNotice key={`${item.entity}-${item.id}`} item={item} />
        ) : (
          <RefusedChange key={`${item.entity}-${item.id}`} item={item} />
        ),
      )}
      {doses.map((dose) => (
        <DoseQuestionNotice key={dose.occurrenceId} dose={dose} />
      ))}
      <ListGroup>
        <ListRow label="Status" value={status ? describe(status, guestEnded) : 'Not started'} />
        <ListRow
          label="Last synced"
          value={status?.lastSyncAt ? formatDateTime(status.lastSyncAt) : 'Not yet'}
        />
        <ListRow label="Only on this phone" value={count(status?.waiting ?? 0)} />
      </ListGroup>
      {status && !guestEnded ? (
        <Text variant="caption" color="secondary">
          {explain(status)}
        </Text>
      ) : null}
      {guestEnded ? (
        <Text variant="caption" color="secondary">
          The server has closed this guest account, so it can’t sync any more. You can keep using
          the data on this phone.
        </Text>
      ) : (
        <>
          <Button
            title="Sync now"
            variant="secondary"
            loading={busy}
            onPress={() => {
              setBusy(true);
              void syncNow().finally(() => setBusy(false));
            }}
          />
          <Text variant="caption" color="secondary">
            MediTrack syncs while it is open. Changes from your other devices arrive the next time
            you open it here.
          </Text>
        </>
      )}
    </>
  );
}

function RefusedChange({ item }: { item: AttentionItem }) {
  const router = useRouter();
  const toast = useToast();
  const { retry, discard } = useRefused();
  const [confirm, setConfirm] = useState(false);
  const what = item.entity === 'schedule' ? `The schedule of ${item.name}` : item.name;
  const busy = retry.isPending || discard.isPending;
  const onError = () => toast('That didn’t work. Please try again.', 'error');
  return (
    <Card style={styles.card}>
      <Text variant="bodyMedium">{`${what} couldn’t be synced`}</Text>
      <Text variant="caption" color="secondary">
        Your account didn’t accept this change. It’s kept on this phone and used for reminders here.
      </Text>
      <Button
        title="Open it"
        disabled={busy}
        onPress={() =>
          router.push({ pathname: '/medication/[id]', params: { id: item.medicationId } })
        }
      />
      <View style={styles.row}>
        <Button
          title="Try again"
          variant="secondary"
          style={styles.flex}
          loading={retry.isPending}
          disabled={busy}
          onPress={() => retry.mutate(item, { onError })}
        />
        <Button
          title="Discard"
          variant="dangerGhost"
          style={styles.flex}
          disabled={busy}
          onPress={() => setConfirm(true)}
        />
      </View>
      <ConfirmDialog
        visible={confirm}
        title="Discard this change?"
        message={`${what} goes back to how it is in your account. If it was never saved there, it is removed from this phone.`}
        confirmLabel="Discard"
        destructive
        busy={discard.isPending}
        onConfirm={() => discard.mutate(item, { onError, onSettled: () => setConfirm(false) })}
        onCancel={() => setConfirm(false)}
      />
    </Card>
  );
}

const styles = StyleSheet.create({
  card: { gap: spacing.md },
  row: { flexDirection: 'row', gap: spacing.md },
  flex: { flex: 1 },
});
