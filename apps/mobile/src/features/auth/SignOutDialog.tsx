import React, { useEffect, useState } from 'react';
import { StyleSheet, View } from 'react-native';

import { spacing } from '@meditrack/ui-tokens';

import { Button, LoadingIndicator, Modal, Text, useToast } from '../../components/ui';
import { accounts, openData } from '../../data/account';
import type { LeaveHow } from '../../data/account/accounts';
import { useAuthStore } from '../../stores/auth-store';
import { AuthServiceError } from './auth-service';

/**
 * Signing out of this phone. If changes exist only here, the user decides what
 * happens to them; they are never dropped without being named.
 */
export function SignOutDialog({
  visible,
  onClose,
  onLink,
}: {
  visible: boolean;
  onClose: () => void;
  /** For guests: shows the ways to secure the account instead. */
  onLink: () => void;
}) {
  return (
    <Modal visible={visible} title="Sign out?" onClose={onClose}>
      {visible ? <Choices onClose={onClose} onLink={onLink} /> : null}
    </Modal>
  );
}

/** If it can't be read, it must not look like "nothing". */
const countUnsent = async () => (accounts ? accounts.unsent().catch(() => 1) : 0);

function Choices({ onClose, onLink }: { onClose: () => void; onLink: () => void }) {
  const toast = useToast();
  const isGuest = useAuthStore((s) => s.isAnonymous);
  const sessionEnded = useAuthStore((s) => s.sessionEnded);
  const signOut = useAuthStore((s) => s.signOut);
  const [unsent, setUnsent] = useState<number | null>(null);
  const [busy, setBusy] = useState<LeaveHow | 'sync' | null>(null);

  const count = async () => {
    const n = await countUnsent();
    setUnsent(n);
    return n;
  };
  useEffect(() => {
    void countUnsent().then(setUnsent);
  }, []);

  const leave = async (how: LeaveHow) => {
    setBusy(how);
    try {
      // 'waiting': something was changed in the meantime, so the question is another one now.
      if ((await signOut(how)) === 'waiting') await count();
      else onClose();
    } catch (e) {
      toast(e instanceof AuthServiceError ? e.message : 'Couldn’t sign out. Please try again.', 'error');
    } finally {
      setBusy(null);
    }
  };
  const syncFirst = async () => {
    setBusy('sync');
    await openData()?.engine.request({ now: true });
    if ((await count()) === 0) return leave('if-synced');
    setBusy(null);
    toast('Not everything could be synced. You’re still signed in.', 'error');
  };

  if (unsent === null) return <LoadingIndicator label="Checking for changes…" />;
  const changes = unsent === 1 ? '1 change' : `${unsent} changes`;
  const stay = <Button title="Stay signed in" variant="ghost" disabled={!!busy} onPress={onClose} />;

  if (isGuest) {
    return (
      <View style={styles.body}>
        <Text variant="body" color="secondary">
          You’re using a guest account. Once you sign out, it can’t be opened again, and everything
          in it is lost.
          {unsent > 0 ? ` ${changes} exist${unsent === 1 ? 's' : ''} only on this phone.` : ''}
        </Text>
        {sessionEnded ? null : (
          <Button title="Link an account instead" disabled={!!busy} onPress={onLink} />
        )}
        <Button
          title="Delete and sign out"
          variant="danger"
          disabled={!!busy}
          loading={busy === 'discard'}
          onPress={() => void leave('discard')}
        />
        {stay}
      </View>
    );
  }
  if (unsent > 0) {
    return (
      <View style={styles.body}>
        <Text variant="body" color="secondary">
          {changes} {unsent === 1 ? 'hasn’t' : 'haven’t'} been synced yet and{' '}
          {unsent === 1 ? 'exists' : 'exist'} only on this phone.
        </Text>
        <Button
          title="Sync, then sign out"
          disabled={!!busy}
          loading={busy === 'sync' || busy === 'if-synced'}
          onPress={() => void syncFirst()}
        />
        <Button
          title="Sign out, keep changes here"
          variant="secondary"
          disabled={!!busy}
          loading={busy === 'keep'}
          onPress={() => void leave('keep')}
        />
        <Text variant="caption" color="secondary">
          Kept changes are hidden until you sign in again on this phone. Then they sync.
        </Text>
        {stay}
      </View>
    );
  }
  return (
    <View style={styles.body}>
      <Text variant="body" color="secondary">
        This signs you out on this phone only. Your medicines stay in your account, and reminders on
        this phone stop.
      </Text>
      <Button
        title="Sign out"
        variant="danger"
        disabled={!!busy}
        loading={busy === 'if-synced'}
        onPress={() => void leave('if-synced')}
      />
      {stay}
    </View>
  );
}

const styles = StyleSheet.create({ body: { gap: spacing.md } });
