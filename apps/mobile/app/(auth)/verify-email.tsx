import { zodResolver } from '@hookform/resolvers/zod';
import { useLocalSearchParams, useRouter } from 'expo-router';
import React, { useState } from 'react';
import { Controller, useForm } from 'react-hook-form';
import { ScrollView, StyleSheet, View } from 'react-native';

import { spacing } from '@meditrack/ui-tokens';
import { emailOtpSchema, type EmailOtpInput } from '@meditrack/validation';

import { Button, Card, Input, ScreenHeader, Text, useToast } from '../../src/components/ui';
import { authService, AuthServiceError } from '../../src/features/auth/auth-service';
import { useTheme } from '../../src/theme/useTheme';

export default function VerifyEmailScreen() {
  const theme = useTheme();
  const router = useRouter();
  const toast = useToast();
  const params = useLocalSearchParams<{ email?: string }>();
  const email = typeof params.email === 'string' ? params.email : '';
  const [busy, setBusy] = useState<'otp' | 'resend' | null>(null);
  const [error, setError] = useState<string | null>(null);
  const { control, handleSubmit, formState } = useForm<EmailOtpInput>({
    resolver: zodResolver(emailOtpSchema),
    defaultValues: { token: '' },
  });

  const onVerify = async (values: EmailOtpInput) => {
    if (!email) {
      setError('Missing email — go back and try signing up again.');
      return;
    }
    setBusy('otp');
    setError(null);
    try {
      await authService.verifyEmailOtp(email, values.token.trim());
      toast('Email verified.', 'success');
      // Auth gate redirects once the session/profile resolve.
    } catch (e) {
      setError(e instanceof AuthServiceError ? e.message : 'That code is invalid or expired.');
    } finally {
      setBusy(null);
    }
  };

  const onResend = async () => {
    if (!email) return;
    setBusy('resend');
    try {
      await authService.resendVerification(email);
      toast('Confirmation email resent.', 'success');
    } catch (e) {
      setError(e instanceof AuthServiceError ? e.message : 'Could not resend right now.');
    } finally {
      setBusy(null);
    }
  };

  return (
    <ScrollView style={{ backgroundColor: theme.colors.background }}>
      <ScreenHeader title="Verify your email" subtitle="One last step" onBack={() => router.back()} />
      <View style={styles.body}>
        <Card style={styles.intro}>
          <Text variant="bodyMedium">Check your inbox</Text>
          <Text variant="body" color="secondary">
            {email
              ? `We sent a confirmation link${' '}to ${email}. Tap it on this device, or enter the 6-digit code from that email below.`
              : 'We sent you a confirmation link. Tap it on this device, or enter the 6-digit code from that email below.'}
          </Text>
        </Card>

        {error ? (
          <Card style={[styles.errorCard, { borderColor: theme.colors.danger }]}>
            <Text variant="bodyMedium" color="danger">
              {error}
            </Text>
          </Card>
        ) : null}

        <Controller
          control={control}
          name="token"
          render={({ field: { onChange, onBlur, value } }) => (
            <Input
              label="6-digit code"
              value={value}
              onChangeText={onChange}
              onBlur={onBlur}
              keyboardType="number-pad"
              autoComplete="one-time-code"
              textContentType="oneTimeCode"
              placeholder="123456"
              maxLength={6}
              error={formState.errors.token?.message}
            />
          )}
        />
        <Button
          title="Verify email"
          loading={busy === 'otp'}
          disabled={busy !== null}
          onPress={() => {
            void handleSubmit(onVerify)();
          }}
        />
        <Button
          title="Resend confirmation email"
          variant="secondary"
          loading={busy === 'resend'}
          disabled={busy !== null || !email}
          onPress={() => void onResend()}
        />
        <Text variant="caption" color="secondary" style={styles.footer}>
          Wrong email?{' '}
          <Text variant="caption" color="brand" onPress={() => router.replace('/(auth)/register')} style={{ fontWeight: '600' }}>
            Start over
          </Text>
        </Text>
      </View>
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  body: { paddingHorizontal: spacing.xl, gap: spacing.lg, paddingBottom: spacing['3xl'] },
  intro: { gap: spacing.sm },
  errorCard: { borderWidth: 1.5 },
  footer: { textAlign: 'center' },
});
