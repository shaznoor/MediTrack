import { zodResolver } from '@hookform/resolvers/zod';
import { useRouter } from 'expo-router';
import React, { useState } from 'react';
import { Controller, useForm } from 'react-hook-form';
import { ScrollView, StyleSheet, View } from 'react-native';

import { spacing } from '@meditrack/ui-tokens';
import { resetPasswordSchema, type ResetPasswordInput } from '@meditrack/validation';

import { Button, Card, Input, ScreenHeader, Text, useToast } from '../../src/components/ui';
import { authService, AuthServiceError } from '../../src/features/auth/auth-service';
import { useAuthStore } from '../../src/stores/auth-store';
import { useTheme } from '../../src/theme/useTheme';

export default function ResetPasswordScreen() {
  const theme = useTheme();
  const router = useRouter();
  const toast = useToast();
  const clearRecovery = useAuthStore((s) => s.clearRecovery);
  const hasSession = useAuthStore((s) => s.session != null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const { control, handleSubmit, formState } = useForm<ResetPasswordInput>({
    resolver: zodResolver(resetPasswordSchema),
    defaultValues: { password: '', confirmPassword: '' },
  });

  const onSubmit = async (values: ResetPasswordInput) => {
    setBusy(true);
    setError(null);
    try {
      await authService.updatePassword(values.password);
      clearRecovery();
      toast('Password updated. Welcome back.', 'success');
      // Gate redirects to onboarding/tabs once recovery flag clears.
    } catch (e) {
      setError(e instanceof AuthServiceError ? e.message : 'Something went wrong. Please try again.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <ScrollView style={{ backgroundColor: theme.colors.background }}>
      <ScreenHeader title="Set a new password" subtitle="Choose a strong new password" />
      <View style={styles.body}>
        {!hasSession ? (
          <Card>
            <Text variant="bodyMedium">Waiting for the reset link…</Text>
            <Text variant="body" color="secondary">
              Open the reset link from your email on this device. Once it connects, you can set a
              new password here. Links expire — request a new one from “Forgot password” if needed.
            </Text>
            <Button title="Request a new link" variant="secondary" onPress={() => router.replace('/(auth)/forgot-password')} />
          </Card>
        ) : (
          <>
            {error ? (
              <Card style={[styles.errorCard, { borderColor: theme.colors.danger }]}>
                <Text variant="bodyMedium" color="danger">
                  {error}
                </Text>
              </Card>
            ) : null}
            <Controller
              control={control}
              name="password"
              render={({ field: { onChange, onBlur, value } }) => (
                <Input
                  label="New password"
                  value={value}
                  onChangeText={onChange}
                  onBlur={onBlur}
                  secureTextEntry
                  autoComplete="new-password"
                  textContentType="newPassword"
                  placeholder="At least 12 characters"
                  error={formState.errors.password?.message}
                />
              )}
            />
            <Controller
              control={control}
              name="confirmPassword"
              render={({ field: { onChange, onBlur, value } }) => (
                <Input
                  label="Confirm new password"
                  value={value}
                  onChangeText={onChange}
                  onBlur={onBlur}
                  secureTextEntry
                  autoComplete="new-password"
                  textContentType="newPassword"
                  placeholder="Repeat it"
                  error={formState.errors.confirmPassword?.message}
                />
              )}
            />
            <Button
              title="Update password"
              loading={busy}
              onPress={() => {
                void handleSubmit(onSubmit)();
              }}
            />
          </>
        )}
      </View>
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  body: { paddingHorizontal: spacing.xl, gap: spacing.lg, paddingBottom: spacing['3xl'] },
  errorCard: { borderWidth: 1.5 },
});
