import { zodResolver } from '@hookform/resolvers/zod';
import { useRouter } from 'expo-router';
import React, { useEffect, useState } from 'react';
import { Controller, useForm } from 'react-hook-form';
import { Platform, Pressable, ScrollView, StyleSheet, View } from 'react-native';

import { spacing } from '@meditrack/ui-tokens';
import {
  linkEmailSchema,
  profileUpdateSchema,
  type LinkEmailInput,
  type ProfileUpdateInput,
} from '@meditrack/validation';
import type { ThemePreference, TimezoneMode } from '@meditrack/types';

import {
  Avatar,
  Badge,
  BottomSheet,
  Button,
  Card,
  Icon,
  Input,
  LoadingIndicator,
  Modal,
  ScreenHeader,
  Skeleton,
  Text,
  useToast,
} from '../../src/components/ui';
import { runNotificationSpike } from '../../src/data/notifications-spike';
import { runSqliteSpike } from '../../src/data/sqlite-spike';
import { authService, AuthServiceError } from '../../src/features/auth/auth-service';
import { profileService } from '../../src/features/auth/profile-service';
import { getSupabaseClient } from '../../src/lib/supabase';
import { useAuthStore } from '../../src/stores/auth-store';
import { useThemeStore } from '../../src/stores/theme-store';
import { useTheme } from '../../src/theme/useTheme';

const THEME_OPTIONS: { value: ThemePreference; label: string }[] = [
  { value: 'system', label: 'System' },
  { value: 'light', label: 'Light' },
  { value: 'dark', label: 'Dark' },
];

const PROVIDER_LABELS: Record<string, string> = {
  email: 'Email',
  google: 'Google',
  apple: 'Apple',
  anonymous: 'Guest',
};

export default function SettingsScreen() {
  const theme = useTheme();
  const toast = useToast();
  const router = useRouter();
  const preference = useThemeStore((s) => s.preference);
  const setPreference = useThemeStore((s) => s.setPreference);
  const user = useAuthStore((s) => s.user);
  const profile = useAuthStore((s) => s.profile);
  const setProfile = useAuthStore((s) => s.setProfile);

  const [sheetOpen, setSheetOpen] = useState(false);
  const [modalOpen, setModalOpen] = useState(false);
  const [spikeBusy, setSpikeBusy] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);
  const [conflictOpen, setConflictOpen] = useState(false);
  const [signOutOpen, setSignOutOpen] = useState(false);

  const nameForm = useForm<ProfileUpdateInput>({
    resolver: zodResolver(profileUpdateSchema),
    defaultValues: { displayName: '' },
  });
  const linkForm = useForm<LinkEmailInput>({
    resolver: zodResolver(linkEmailSchema),
    defaultValues: { email: '', password: '' },
  });

  useEffect(() => {
    if (profile?.displayName) nameForm.reset({ displayName: profile.displayName });
  }, [profile?.id, profile?.displayName, nameForm]);

  if (!user || !profile) {
    return <LoadingIndicator label="Loading profile…" />;
  }

  const isAnonymous = Boolean(user.is_anonymous);
  const displayName =
    profile.displayName ??
    (typeof user.user_metadata?.display_name === 'string' ? user.user_metadata.display_name : null) ??
    (isAnonymous ? 'Guest user' : 'MediTrack user');
  const identities = user.identities ?? [];

  const handleError = (e: unknown) => {
    if (e instanceof AuthServiceError && e.kind === 'conflict') {
      setConflictOpen(true);
      return;
    }
    toast(e instanceof AuthServiceError ? e.message : 'Something went wrong. Please try again.', 'error');
  };

  const saveName = async (values: ProfileUpdateInput) => {
    setBusy('name');
    try {
      const updated = await profileService.updateProfile(user.id, profile.version, {
        displayName: values.displayName.trim(),
      });
      setProfile(updated);
      await getSupabaseClient()?.auth.updateUser({
        data: { display_name: values.displayName.trim() },
      });
      toast('Name saved.', 'success');
    } catch (e) {
      handleError(e);
    } finally {
      setBusy(null);
    }
  };

  const setTimezoneMode = async (mode: TimezoneMode) => {
    if (mode === profile.timezoneMode) return;
    setBusy('tz');
    try {
      const updated = await profileService.updateProfile(user.id, profile.version, {
        timezoneMode: mode,
      });
      setProfile(updated);
      toast(
        mode === 'home'
          ? 'New schedules will follow your home timezone.'
          : 'New schedules will follow this device.',
        'success',
      );
    } catch (e) {
      handleError(e);
    } finally {
      setBusy(null);
    }
  };

  const linkEmail = async (values: LinkEmailInput) => {
    setBusy('link-email');
    try {
      await authService.linkEmail(values.email.trim(), values.password, profile.displayName ?? undefined);
      toast('Almost done — confirm the email we sent to finish linking this same account.', 'success');
      linkForm.reset();
    } catch (e) {
      handleError(e);
    } finally {
      setBusy(null);
    }
  };

  const linkSocial = async (provider: 'google' | 'apple') => {
    setBusy(`link-${provider}`);
    try {
      await (provider === 'google' ? authService.linkGoogle() : authService.linkApple());
      toast('Accounts linked — same account, nothing moved.', 'success');
    } catch (e) {
      if (e instanceof AuthServiceError && e.kind === 'cancelled') return;
      handleError(e);
    } finally {
      setBusy(null);
    }
  };

  const signOut = async () => {
    setBusy('signout');
    try {
      await authService.signOut();
      setSignOutOpen(false);
      router.replace('/welcome');
    } catch (e) {
      handleError(e);
    } finally {
      setBusy(null);
    }
  };

  const runSqlite = async () => {
    setSpikeBusy(true);
    try {
      const r = await runSqliteSpike();
      toast(`SQLite spike: ${r.message}`, r.ok ? 'success' : 'info');
    } catch {
      toast('SQLite spike failed on this device/build.', 'error');
    } finally {
      setSpikeBusy(false);
    }
  };

  const runNotifications = async () => {
    setSpikeBusy(true);
    try {
      const r = await runNotificationSpike();
      toast(
        r.exactAlarm ? `Notifications OK · exact alarm: ${r.exactAlarm}` : `Notifications: ${r.message}`,
        r.ok ? 'success' : 'info',
      );
    } catch {
      toast('Notification spike failed on this device/build.', 'error');
    } finally {
      setSpikeBusy(false);
    }
  };

  return (
    <ScrollView style={{ backgroundColor: theme.colors.background }}>
      <ScreenHeader title="Profile & settings" subtitle="Your account and preferences" />
      <View style={styles.body}>
        {/* ---- Profile ---- */}
        <Card style={styles.profile}>
          <Avatar name={displayName} size={52} />
          <View style={styles.profileText}>
            <Text variant="bodyMedium">{displayName}</Text>
            <Text variant="caption" color="secondary">
              {isAnonymous ? 'Guest account — no recovery if this device is lost' : (user.email ?? '')}
            </Text>
          </View>
          <Badge label={isAnonymous ? 'Guest' : 'Account'} tone={isAnonymous ? 'warning' : 'success'} />
        </Card>

        <Text variant="heading">Profile</Text>
        <Card style={styles.section}>
          <Controller
            control={nameForm.control}
            name="displayName"
            render={({ field: { onChange, onBlur, value } }) => (
              <Input
                label="Display name"
                value={value}
                onChangeText={onChange}
                onBlur={onBlur}
                placeholder="Your name"
                error={nameForm.formState.errors.displayName?.message}
              />
            )}
          />
          <Button
            title="Save name"
            loading={busy === 'name'}
            onPress={() => {
              void nameForm.handleSubmit(saveName)();
            }}
          />
          <Text variant="caption" color="secondary">
            Email: {isAnonymous ? 'not linked yet' : (user.email ?? '—')}
            {user.email_confirmed_at ? ' · verified' : isAnonymous ? '' : ' · not verified'}
          </Text>
          <View style={styles.badgeRow}>
            {identities.length > 0 ? (
              identities.map((idn) => (
                <Badge key={idn.id} label={PROVIDER_LABELS[idn.provider] ?? idn.provider} tone="brand" />
              ))
            ) : (
              <Badge label="No identities (device session)" tone="neutral" />
            )}
          </View>
        </Card>

        {/* ---- Guest upgrade / linking ---- */}
        {isAnonymous ? (
          <>
            <Text variant="heading">Secure your account</Text>
            <Card style={[styles.section, { borderColor: theme.colors.warning, borderWidth: 1.5 }]}>
              <Text variant="body" color="secondary">
                Linking keeps this exact account and all its data — nothing is copied or merged.
                If the email/identity already belongs to another account, linking will stop and
                ask you to sign in there instead.
              </Text>
              <Controller
                control={linkForm.control}
                name="email"
                render={({ field: { onChange, onBlur, value } }) => (
                  <Input
                    label="Email"
                    value={value}
                    onChangeText={onChange}
                    onBlur={onBlur}
                    autoCapitalize="none"
                    keyboardType="email-address"
                    placeholder="you@example.com"
                    error={linkForm.formState.errors.email?.message}
                  />
                )}
              />
              <Controller
                control={linkForm.control}
                name="password"
                render={({ field: { onChange, onBlur, value } }) => (
                  <Input
                    label="Create a password"
                    value={value}
                    onChangeText={onChange}
                    onBlur={onBlur}
                    secureTextEntry
                    placeholder="At least 12 characters"
                    error={linkForm.formState.errors.password?.message}
                  />
                )}
              />
              <Button
                title="Link email & password"
                loading={busy === 'link-email'}
                disabled={busy !== null}
                onPress={() => {
                  void linkForm.handleSubmit(linkEmail)();
                }}
              />
              <Button
                title="Link Google account"
                variant="secondary"
                loading={busy === 'link-google'}
                disabled={busy !== null}
                onPress={() => void linkSocial('google')}
              />
              {Platform.OS === 'ios' ? (
                <Button
                  title="Link Apple account"
                  variant="secondary"
                  loading={busy === 'link-apple'}
                  disabled={busy !== null}
                  onPress={() => void linkSocial('apple')}
                />
              ) : null}
            </Card>
          </>
        ) : null}

        {/* ---- Timezone ---- */}
        <Text variant="heading">Timezone</Text>
        <Card style={styles.section}>
          <Text variant="body">
            Home timezone: <Text variant="bodyMedium">{profile.homeTimezone}</Text>
          </Text>
          <View style={styles.themeRow}>
            {(
              [
                { value: 'home' as TimezoneMode, label: 'Home' },
                { value: 'device' as TimezoneMode, label: 'This device' },
              ]
            ).map((o) => {
              const selected = profile.timezoneMode === o.value;
              return (
                <Pressable
                  key={o.value}
                  onPress={() => void setTimezoneMode(o.value)}
                  accessibilityRole="radio"
                  accessibilityState={{ selected }}
                  style={[
                    styles.themeChip,
                    {
                      backgroundColor: selected ? theme.colors.brandSoft : theme.colors.surfaceMuted,
                      borderColor: selected ? theme.colors.brand : theme.colors.border,
                    },
                  ]}
                >
                  <Text variant="label" color={selected ? 'brand' : 'secondary'}>
                    {o.label}
                  </Text>
                </Pressable>
              );
            })}
          </View>
          <Text variant="caption" color="secondary">
            {profile.timezoneMode === 'home'
              ? 'New schedules keep to your home timezone while you travel.'
              : 'New schedules follow this device’s current timezone.'}{' '}
            Schedules you already have keep their own setting.
          </Text>
        </Card>

        {/* ---- Appearance ---- */}
        <Text variant="heading">Appearance</Text>
        <View style={styles.themeRow}>
          {THEME_OPTIONS.map((o) => {
            const selected = preference === o.value;
            return (
              <Pressable
                key={o.value}
                onPress={() => setPreference(o.value)}
                accessibilityRole="radio"
                accessibilityState={{ selected }}
                style={[
                  styles.themeChip,
                  {
                    backgroundColor: selected ? theme.colors.brandSoft : theme.colors.surfaceMuted,
                    borderColor: selected ? theme.colors.brand : theme.colors.border,
                  },
                ]}
              >
                <Icon name="contrast" size={18} color={selected ? theme.colors.brand : theme.colors.textSecondary} />
                <Text variant="label" color={selected ? 'brand' : 'secondary'}>
                  {o.label}
                </Text>
              </Pressable>
            );
          })}
        </View>

        {/* ---- Account actions ---- */}
        <Text variant="heading">Account</Text>
        <Button title="Sign out" variant="secondary" onPress={() => setSignOutOpen(true)} />
        <Text variant="caption" color="secondary">
          Account deletion and data export arrive in Phase 4.
        </Text>

        {/* ---- Spikes & design system (retained from Phase 1) ---- */}
        <Text variant="heading">Technical spikes (Phase 1)</Text>
        <Card style={styles.section}>
          <Button title="Run SQLite spike" variant="secondary" loading={spikeBusy} onPress={() => void runSqlite()} />
          <Button
            title="Run notification capability check"
            variant="secondary"
            loading={spikeBusy}
            onPress={() => void runNotifications()}
          />
        </Card>

        <Text variant="heading">Design system</Text>
        <View style={styles.rowButtons}>
          <Button title="Bottom sheet" variant="secondary" onPress={() => setSheetOpen(true)} style={styles.flex} />
          <Button title="Modal" variant="secondary" onPress={() => setModalOpen(true)} style={styles.flex} />
        </View>
        <View style={{ gap: spacing.sm }}>
          <Skeleton height={18} width="60%" />
          <Skeleton height={18} width="85%" />
          <Skeleton height={18} width="45%" />
        </View>

        <Text variant="caption" color="secondary" style={styles.note}>
          MediTrack 0.1.0 · Medication reminders are not medical advice.
        </Text>
      </View>

      <BottomSheet visible={sheetOpen} title="Design tokens" onClose={() => setSheetOpen(false)}>
        <View style={styles.sheetBody}>
          <Text variant="body" color="secondary">
            Soft teal brand, blue accent, green success — defined once in @meditrack/ui-tokens and
            shared with web.
          </Text>
          <View style={styles.badgeRow}>
            <Badge label="Brand" tone="brand" />
            <Badge label="Taken" tone="success" />
            <Badge label="Refill soon" tone="warning" />
            <Badge label="Error" tone="danger" />
          </View>
          <Button title="Close" onPress={() => setSheetOpen(false)} />
        </View>
      </BottomSheet>

      <Modal visible={modalOpen} title="Modal preview" onClose={() => setModalOpen(false)}>
        <Text variant="body" color="secondary" style={styles.modalText}>
          Dialogs keep actions explicit and never carry clinical detail by default.
        </Text>
        <Button title="Got it" onPress={() => setModalOpen(false)} />
      </Modal>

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

      <Modal visible={signOutOpen} title="Sign out?" onClose={() => setSignOutOpen(false)}>
        <View style={styles.sheetBody}>
          <Text variant="body" color="secondary">
            {isAnonymous
              ? 'You’re signed in as a guest. Signing out discards this guest session — without linking an account first, this guest data can’t be recovered.'
              : 'You’ll need your email/password or sign-in method to come back. Your synced data stays safe in your account.'}
          </Text>
          <Button title="Sign out" variant="danger" loading={busy === 'signout'} onPress={() => void signOut()} />
          <Button title="Stay signed in" variant="ghost" onPress={() => setSignOutOpen(false)} />
        </View>
      </Modal>
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  body: { paddingHorizontal: spacing.xl, gap: spacing.lg, paddingBottom: spacing['3xl'] },
  profile: { flexDirection: 'row', alignItems: 'center', gap: spacing.md },
  profileText: { flex: 1, gap: 2 },
  section: { gap: spacing.md },
  themeRow: { flexDirection: 'row', gap: spacing.md },
  themeChip: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: spacing.sm,
    paddingVertical: spacing.md,
    borderRadius: 12,
    borderWidth: 1.5,
  },
  rowButtons: { flexDirection: 'row', gap: spacing.md },
  flex: { flex: 1 },
  sheetBody: { gap: spacing.lg, paddingBottom: spacing.md },
  badgeRow: { flexDirection: 'row', flexWrap: 'wrap', gap: spacing.sm },
  modalText: { marginBottom: spacing.lg },
  note: { textAlign: 'center' },
});
