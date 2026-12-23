import { useRouter } from 'expo-router';
import React, { useEffect, useState } from 'react';

import { FormScreen, Input, Text, useToast } from '../../components/ui';
import { accounts } from '../../data/account';
import { useAuthStore } from '../../stores/auth-store';
import { AuthServiceError } from '../auth/auth-service';
import { proofFor } from '../auth/delete-account';

const WORD = 'DELETE';

/** Deletes the account for good, after saying what goes and making sure who asks. */
export function DeleteAccountScreen() {
  const router = useRouter();
  const toast = useToast();
  const user = useAuthStore((s) => s.user);
  const deleteAccount = useAuthStore((s) => s.deleteAccount);
  const [word, setWord] = useState('');
  const [password, setPassword] = useState('');
  const [missing, setMissing] = useState<{ word?: string; password?: string }>({});
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const [unsent, setUnsent] = useState(0);
  useEffect(() => {
    void accounts?.unsent().then(setUnsent, () => undefined);
  }, []);

  if (!user) return null;
  const proof = proofFor(user);

  const submit = async () => {
    const lacks = {
      ...(word.trim().toUpperCase() === WORD ? {} : { word: `Type ${WORD} to confirm.` }),
      ...(proof === 'password' && !password ? { password: 'Enter your password.' } : {}),
    };
    setMissing(lacks);
    setProblem(null);
    if (Object.keys(lacks).length > 0) return;
    setBusy(true);
    try {
      await deleteAccount(password);
      // The sign-in gate opens the welcome screen.
      toast('Your account was deleted.', 'success');
    } catch (e) {
      if (!(e instanceof AuthServiceError && e.kind === 'cancelled')) {
        setProblem(e instanceof AuthServiceError ? e.message : 'Something went wrong. Please try again.');
      }
    } finally {
      setBusy(false);
    }
  };

  return (
    <FormScreen
      title="Delete account"
      saveLabel="Delete account"
      saveVariant="danger"
      saving={busy}
      isDirty={false}
      problem={problem}
      onSave={() => void submit()}
      onClose={() => router.back()}
    >
      <Text variant="body">
        This permanently deletes your account and everything in it: medicines, schedules, reminders
        and dose history. It can’t be undone.
      </Text>
      {unsent > 0 ? (
        <Text variant="body">
          {unsent === 1 ? '1 change that hasn’t' : `${unsent} changes that haven’t`} been synced yet
          will be deleted too.
        </Text>
      ) : null}
      {proof === 'none' ? null : (
        <Text variant="body" color="secondary">
          If you use MediTrack on another phone, it will be signed out there, but the data already on
          that phone stays on it. Remove the app there to delete it.
        </Text>
      )}
      <Input
        label={`Type ${WORD} to confirm`}
        value={word}
        onChangeText={setWord}
        editable={!busy}
        autoCapitalize="characters"
        autoCorrect={false}
        autoComplete="off"
        error={missing.word}
      />
      {proof === 'password' ? (
        <Input
          label="Your password"
          value={password}
          onChangeText={setPassword}
          editable={!busy}
          secureTextEntry
          autoCapitalize="none"
          autoComplete="current-password"
          textContentType="password"
          error={missing.password}
        />
      ) : null}
      {proof === 'google' ? (
        <Text variant="body" color="secondary">
          Next, you’ll sign in with Google once more to show that it’s you.
        </Text>
      ) : null}
    </FormScreen>
  );
}
