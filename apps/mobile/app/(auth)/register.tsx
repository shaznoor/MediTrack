import { zodResolver } from '@hookform/resolvers/zod';
import { useRouter } from 'expo-router';
import React, { useState } from 'react';
import { Controller, useForm } from 'react-hook-form';
import { Platform, ScrollView, StyleSheet, View } from 'react-native';

import { spacing } from '@meditrack/ui-tokens';
import { registrationSchema, type RegistrationInput } from '@meditrack/validation';

import { Badge, Button, Card, Input, ScreenHeader, Text } from '../../src/components/ui';
import { GuestConfirmModal } from '../../src/features/auth/GuestConfirmModal';
import { authService, AuthServiceError } from '../../src/features/auth/auth-service';
import { getDeviceTimezone } from '../../src/lib/date';
import { getPublicEnv } from '../../src/lib/env';
import { useTheme } from '../../src/theme/useTheme';

type BusyAction = 'email' | 'google' | 'apple' | 'guest' | null;

export default function RegisterScreen() {
  const theme = useTheme();
  const router = useRouter();
  const [busy, setBusy] = useState<BusyAction>(null);
  const [error, setError] = useState<string | null>(null);
  const [guestOpen, setGuestOpen] = useState(false);
  const { control, handleSubmit, formState } = useForm<RegistrationInput>({
    resolver: zodResolver(registrationSchema),
    defaultValues: { displayName: '', email: '', password: '' },
  });
  const configured = getPublicEnv().isSupabaseConfigured;

  const run = async (action: Exclude<BusyAction, null>, fn: () => Promise<void>) => {
    setBusy(action);
    setError(null);
    try {
      await fn();
    } catch (e) {
      if (e instanceof AuthServiceError && e.kind === 'cancelled') return;
      setError(e instanceof AuthServiceError ? e.message : 'Something went wrong. Please try again.');
    } finally {
      setBusy(null);
    }
  };

  const onSubmit = (values: RegistrationInput) =>
    run('email', async () => {
      const result = await authService.signUpEmail({
        email: values.email.trim(),
        password: values.password,
        displayName: values.displayName?.trim() || undefined,
        homeTimezone: getDeviceTimezone(),
        timezoneMode: 'home',
      });
      if (result.needsVerification) {
        router.replace({
          pathname: '/(auth)/verify-email',
          params: { email: values.email.trim() },
        });
      }
      // If a session was returned immediately, the auth gate redirects.
    });

  const onGuest = () =>
    run('guest', async () => {
      setGuestOpen(false);
      await authService.signInGuest(getDeviceTimezone());
    });

  return (
    <ScrollView style={{ backgroundColor: theme.colors.background }}>
      <ScreenHeader
        title="Create account"
        subtitle="Your medication data stays private to you"
        onBack={() => router.back()}
      />
      <View style={styles.body}>
        {!configured ? (
          <Card style={styles.configCard}>
            <Badge label="Backend not configured" tone="warning" />
            <Text variant="caption" color="secondary">
              Set EXPO_PUBLIC_SUPABASE_URL / EXPO_PUBLIC_SUPABASE_ANON_KEY (see .env.example), then restart.
            </Text>
          </Card>
        ) : null}
        {error ? (
          <Card style={[styles.errorCard, { borderColor: theme.colors.danger }]}>
            <Text variant="bodyMedium" color="danger">
              {error}
            </Text>
          </Card>
        ) : null}

        <Controller
          control={control}
          name="displayName"
          render={({ field: { onChange, onBlur, value } }) => (
            <Input
              label="Name (optional)"
              value={value ?? ''}
              onChangeText={onChange}
              onBlur={onBlur}
              autoComplete="name"
              textContentType="name"
              placeholder="Your name"
              error={formState.errors.displayName?.message}
            />
          )}
        />
        <Controller
          control={control}
          name="email"
          render={({ field: { onChange, onBlur, value } }) => (
            <Input
              label="Email"
              value={value}
              onChangeText={onChange}
              onBlur={onBlur}
              autoCapitalize="none"
              keyboardType="email-address"
              autoComplete="email"
              textContentType="emailAddress"
              placeholder="you@example.com"
              error={formState.errors.email?.message}
            />
          )}
        />
        <Controller
          control={control}
          name="password"
          render={({ field: { onChange, onBlur, value } }) => (
            <Input
              label="Password"
              value={value}
              onChangeText={onChange}
              onBlur={onBlur}
              secureTextEntry
              autoComplete="new-password"
              textContentType="newPassword"
              placeholder="At least 12 characters"
              error={formState.errors.password?.message}
              hint="12+ characters with letters and numbers."
            />
          )}
        />
        <Button
          title="Create account"
          loading={busy === 'email'}
          disabled={busy !== null}
          onPress={() => {
            void handleSubmit(onSubmit)();
          }}
        />

        <View style={styles.dividerRow}>
          <View style={[styles.divider, { backgroundColor: theme.colors.border }]} />
          <Text variant="caption" color="secondary">
            or continue with
          </Text>
          <View style={[styles.divider, { backgroundColor: theme.colors.border }]} />
        </View>
        <Button
          title="Continue with Google"
          variant="secondary"
          loading={busy === 'google'}
          disabled={busy !== null}
          onPress={() => void run('google', async () => void (await authService.signInGoogle()))}
        />
        {Platform.OS === 'ios' ? (
          <Button
            title="Continue with Apple"
            variant="secondary"
            loading={busy === 'apple'}
            disabled={busy !== null}
            onPress={() => void run('apple', async () => void (await authService.signInApple()))}
          />
        ) : null}
        <Button
          title="Continue as guest instead"
          variant="ghost"
          disabled={busy !== null}
          onPress={() => setGuestOpen(true)}
        />
        <Text variant="caption" color="secondary" style={styles.footer}>
          Already have an account?{' '}
          <Text variant="caption" color="brand" onPress={() => router.push('/(auth)/login')} style={{ fontWeight: '600' }}>
            Sign in
          </Text>
        </Text>
      </View>

      <GuestConfirmModal
        visible={guestOpen}
        busy={busy === 'guest'}
        onCancel={() => setGuestOpen(false)}
        onConfirm={() => void onGuest()}
      />
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  body: { paddingHorizontal: spacing.xl, gap: spacing.lg, paddingBottom: spacing['3xl'] },
  configCard: { gap: spacing.sm },
  errorCard: { borderWidth: 1.5 },
  dividerRow: { flexDirection: 'row', alignItems: 'center', gap: spacing.md },
  divider: { flex: 1, height: 1 },
  footer: { textAlign: 'center' },
});
