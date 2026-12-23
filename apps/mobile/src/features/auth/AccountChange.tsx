import React, { useEffect, useState } from 'react';
import { StyleSheet, View } from 'react-native';

import { spacing } from '@meditrack/ui-tokens';

import { Button, Modal, Text, useToast } from '../../components/ui';
import { accounts } from '../../data/account';
import { useAuthStore } from '../../stores/auth-store';

/**
 * Shown when a link belongs to another account than the one in use. Nothing has
 * changed by then, and closing it in any way changes nothing. Also says why a
 * link couldn't be used. Renders nothing otherwise.
 */
export function AccountChange() {
  const toast = useToast();
  const change = useAuthStore((s) => s.accountChange);
  const problem = useAuthStore((s) => s.linkProblem);
  const answer = useAuthStore((s) => s.answerAccountChange);

  useEffect(() => {
    if (!problem) return;
    toast(problem, 'error');
    useAuthStore.setState({ linkProblem: null });
  }, [problem, toast]);

  return (
    <Modal visible={!!change} title="Switch to another account?" onClose={() => void answer(false)}>
      {change ? <Choices email={change.email} answer={answer} /> : null}
    </Modal>
  );
}

function Choices({ email, answer }: { email: string | null; answer: (go: boolean) => Promise<void> }) {
  const isGuest = useAuthStore((s) => s.isAnonymous);
  const mine = useAuthStore((s) => s.user?.email);
  const [unsent, setUnsent] = useState(0);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    void accounts?.unsent().then(setUnsent, () => undefined);
  }, []);
  const changes = unsent === 1 ? '1 change exists' : `${unsent} changes exist`;

  return (
    <View style={styles.body}>
      <Text variant="body" color="secondary">
        The link you opened signs in to {email ? `the account ${email}` : 'a different account'}.{' '}
        {isGuest ? 'You’re using a guest account.' : `You’re signed in as ${mine ?? 'someone else'}.`} If
        you didn’t ask for this link, stay in your account.
      </Text>
      <Text variant="body" color="secondary">
        {isGuest
          ? 'If you switch, the guest account can’t be opened again, and everything in it is lost.'
          : 'If you switch, this phone signs out of your account. Your medicines stay in it.'}
        {unsent > 0
          ? ` ${changes} only on this phone${isGuest ? '.' : ' and will be kept, hidden until you sign in to your account here again.'}`
          : ''}
      </Text>
      <Button title="Stay in my account" disabled={busy} onPress={() => void answer(false)} />
      <Button
        title={isGuest ? 'Delete guest data and switch' : 'Switch accounts'}
        variant={isGuest ? 'danger' : 'secondary'}
        disabled={busy}
        loading={busy}
        onPress={() => {
          setBusy(true);
          void answer(true).finally(() => setBusy(false));
        }}
      />
    </View>
  );
}

const styles = StyleSheet.create({ body: { gap: spacing.md } });
