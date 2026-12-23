import { useRouter } from 'expo-router';
import React, { useRef, useState } from 'react';
import { ScrollView, StyleSheet, View } from 'react-native';

import { spacing } from '@meditrack/ui-tokens';

import { Button, LoadingIndicator, Modal, ScrollScreen, SectionHeader, Text, useToast } from '../../components/ui';
import { AuthServiceError } from '../auth/auth-service';
import { SignOutDialog } from '../auth/SignOutDialog';
import { SyncSection } from '../sync/SyncSection';
import { useAuthStore } from '../../stores/auth-store';
import { DeveloperSection } from './DeveloperSection';
import { LinkAccountSection } from './LinkAccountSection';
import { AppearanceSection, RemindersSection, TimezoneSection } from './PreferenceSections';
import { ProfileSection } from './ProfileSection';

/**
 * Runs one change at a time under `key`. A job that returns false changed
 * nothing and shows no message; otherwise `success` is shown.
 */
export type Run = (
  key: string,
  job: () => Promise<unknown>,
  success: string | (() => string),
) => Promise<void>;

/** Account, reminders, timezone, appearance, sync, about and sign-out, in that order. */
export function SettingsScreen() {
  const toast = useToast();
  const router = useRouter();
  const user = useAuthStore((s) => s.user);
  const profile = useAuthStore((s) => s.profile);
  const sessionEnded = useAuthStore((s) => s.sessionEnded);

  const [busy, setBusy] = useState<string | null>(null);
  const [conflictOpen, setConflictOpen] = useState(false);
  const [signOutOpen, setSignOutOpen] = useState(false);
  const scroll = useRef<React.ComponentRef<typeof ScrollView>>(null);
  const linkAt = useRef(0);

  if (!user || !profile) {
    return <LoadingIndicator label="Loading profile…" />;
  }

  const run: Run = async (key, job, success) => {
    setBusy(key);
    try {
      if ((await job()) !== false) toast(typeof success === 'string' ? success : success(), 'success');
    } catch (e) {
      if (e instanceof AuthServiceError && e.kind === 'conflict') {
        setConflictOpen(true);
        return;
      }
      toast(e instanceof AuthServiceError ? e.message : 'Something went wrong. Please try again.', 'error');
    } finally {
      setBusy(null);
    }
  };

  return (
    <ScrollScreen title="Settings" onBack={() => router.back()} scrollRef={scroll}>
      <View style={styles.body}>
        <ProfileSection user={user} profile={profile} />
        {user.is_anonymous && !sessionEnded ? (
          <View style={styles.part} onLayout={(e) => (linkAt.current = e.nativeEvent.layout.y)}>
            <LinkAccountSection busy={busy} run={run} />
          </View>
        ) : null}
        <RemindersSection />
        <TimezoneSection profile={profile} busy={busy} run={run} />
        <AppearanceSection />
        <SyncSection />

        <SectionHeader title="About" />
        <Text variant="caption" color="secondary">
          MediTrack 0.1.0 · Medication reminders are not medical advice.
        </Text>

        <SectionHeader title="Account" />
        <Button title="Sign out" variant="secondary" onPress={() => setSignOutOpen(true)} />
        {sessionEnded ? null : (
          <Button title="Delete account" variant="dangerGhost" onPress={() => router.push('/profile/delete')} />
        )}
        <Text variant="caption" color="secondary">
          {sessionEnded
            ? 'The server no longer accepts this guest account’s sign-in, so it can’t be deleted from here. Signing out removes its data from this phone.'
            : 'Deleting removes your account and everything in it. Data export isn’t available yet.'}
        </Text>

        {__DEV__ ? <DeveloperSection /> : null}
      </View>

      <Modal visible={conflictOpen} title="This identity is already in use" onClose={() => setConflictOpen(false)}>
        <View style={styles.sheetBody}>
          <Text variant="body" color="secondary">
            That email or sign-in method belongs to a different MediTrack account, so it can’t be
            linked here. Your current account and data are untouched.
          </Text>
          <Text variant="body" color="secondary">
            To use that identity, sign out and sign in to the other account — but note this
            account’s data won’t move with you, and guest data can’t be recovered after sign-out.
          </Text>
          <Button title="Keep this account" onPress={() => setConflictOpen(false)} />
          <Button
            title="Sign out anyway"
            variant="ghost"
            onPress={() => {
              setConflictOpen(false);
              setSignOutOpen(true);
            }}
          />
        </View>
      </Modal>

      <SignOutDialog
        visible={signOutOpen}
        onClose={() => setSignOutOpen(false)}
        onLink={() => {
          setSignOutOpen(false);
          scroll.current?.scrollTo({ y: linkAt.current, animated: true });
        }}
      />
    </ScrollScreen>
  );
}

const styles = StyleSheet.create({
  body: { paddingHorizontal: spacing.xl, gap: spacing.lg, paddingBottom: spacing['3xl'] },
  sheetBody: { gap: spacing.lg, paddingBottom: spacing.md },
  part: { gap: spacing.lg },
});
