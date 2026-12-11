import { zodResolver } from '@hookform/resolvers/zod';
import { useRouter } from 'expo-router';
import React, { useState } from 'react';
import { Controller, useForm } from 'react-hook-form';
import { ScrollView, StyleSheet, View } from 'react-native';

import { spacing } from '@meditrack/ui-tokens';
import { forgotPasswordSchema, type ForgotPasswordInput } from '@meditrack/validation';

import { Button, Card, Input, ScreenHeader, Text } from '../../src/components/ui';
import { authService, AuthServiceError } from '../../src/features/auth/auth-service';
import { useTheme } from '../../src/theme/useTheme';

export default function ForgotPasswordScreen() {
  const theme = useTheme();
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [sent, setSent] = useState(false);
  const { control, handleSubmit, formState } = useForm<ForgotPasswordInput>({
    resolver: zodResolver(forgotPasswordSchema),
    defaultValues: { email: '' },
  });

  const onSubmit = async (values: ForgotPasswordInput) => {
    setBusy(true);
    setError(null);
    try {
      await authService.sendPasswordReset(values.email.trim());
      setSent(true);
    } catch (e) {
      setError(e instanceof AuthServiceError ? e.message : 'Something went wrong. Please try again.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <ScrollView style={{ backgroundColor: theme.colors.background }}>
      <ScreenHeader
        title="Reset password"
        subtitle="We’ll email you a reset link"
        onBack={() => router.back()}
      />
      <View style={styles.body}>
        {error ? (
          <Card style={[styles.errorCard, { borderColor: theme.colors.danger }]}>
            <Text variant="bodyMedium" color="danger">
              {error}
            </Text>
          </Card>
        ) : null}
        {sent ? (
          <Card style={{ borderColor: theme.colors.success, borderWidth: 1.5 }}>
            <Text variant="bodyMedium" color="success">
              Check your inbox
            </Text>
            <Text variant="body" color="secondary">
              If an account exists for that email, a reset link is on its way. Open it on this
              device to set a new password.
            </Text>
          </Card>
        ) : (
          <>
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
                  placeholder="you@example.com"
                  error={formState.errors.email?.message}
                />
              )}
            />
            <Button
              title="Send reset link"
              loading={busy}
              onPress={() => {
                void handleSubmit(onSubmit)();
              }}
            />
          </>
        )}
        <Text variant="caption" color="secondary" style={styles.footer}>
          Remembered it?{' '}
          <Text variant="caption" color="brand" onPress={() => router.replace('/(auth)/login')} style={{ fontWeight: '600' }}>
            Back to sign in
          </Text>
        </Text>
      </View>
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  body: { paddingHorizontal: spacing.xl, gap: spacing.lg, paddingBottom: spacing['3xl'] },
  errorCard: { borderWidth: 1.5 },
  footer: { textAlign: 'center' },
});
