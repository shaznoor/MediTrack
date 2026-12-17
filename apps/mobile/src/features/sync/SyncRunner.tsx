import { useQueryClient } from '@tanstack/react-query';
import { useEffect } from 'react';
import { AppState } from 'react-native';

import { accounts, openData } from '../../data/account';
import { readProfile } from '../../data/local/profile';
import { useSyncState } from '../../data/sync/state';
import { onReconnect } from '../../lib/network';
import { useAuthStore } from '../../stores/auth-store';

/**
 * Syncs when the app is reopened and when a connection returns, and shows what
 * a sync changed. Opening an account and saving a change start one by
 * themselves. Only while the app is open: nothing runs in the background.
 * Renders nothing.
 */
export function SyncRunner() {
  const client = useQueryClient();
  const userId = useAuthStore((s) => s.user?.id);
  const changes = useSyncState((s) => s.changes);

  useEffect(() => {
    if (!accounts) return undefined;
    const sync = () => void openData()?.engine.request({ now: true });
    const sub = AppState.addEventListener('change', (state) => {
      if (state === 'active') sync();
    });
    const stopListening = onReconnect(sync);
    return () => {
      sub.remove();
      stopListening();
    };
  }, []);

  useEffect(() => {
    if (changes === 0 || !userId) return;
    // Reminders follow the same queries.
    void client.invalidateQueries({ queryKey: ['medications', userId] });
    void client.invalidateQueries({ queryKey: ['schedules', userId] });
    const account = accounts?.current();
    if (account?.userId !== userId) return;
    void readProfile(account.db)
      .then((profile) => {
        const { user, profile: shown, setProfile } = useAuthStore.getState();
        if (profile && user?.id === profile.id && profile.version > (shown?.version ?? 0)) {
          setProfile(profile);
        }
      })
      .catch(() => undefined); // The next sync or start reads it again.
  }, [changes, userId, client]);

  return null;
}
