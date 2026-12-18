import { useLocalSearchParams, useRouter } from 'expo-router';
import React, { useState } from 'react';
import { StyleSheet, View } from 'react-native';

import { spacing } from '@meditrack/ui-tokens';

import { Button, Card, ScrollScreen, Text, useToast } from '../../src/components/ui';
import { authService, AuthServiceError } from '../../src/features/auth/auth-service';
import { useTheme } from '../../src/theme/useTheme';

/**
 * The email has only a link for now; a 6-digit code needs our own email sender
 * (docs/MANUAL_VERIFICATION.md §1.1). On this phone the link opens the app and
 * signs in. Anywhere else it confirms the address but shows a blank page.
 */
export default function VerifyEmailScreen() {
  const theme = useTheme();
  const router = useRouter();
  const toast = useToast();
  const params = useLocalSearchParams<{ email?: string }>();
  const email = typeof params.email === 'string' ? params.email : '';
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const onResend = async () => {
    setBusy(true);
    setError(null);
    try {
      await authService.resendVerification(email);
      toast('Confirmation email sent again.', 'success');
    } catch (e) {
      setError(e instanceof AuthServiceError ? e.message : 'Could not resend right now.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <ScrollScreen title="Verify your email" subtitle="One last step" onBack={() => router.back()}>
      <View style={styles.body}>
        <Card style={styles.intro}>
          <Text variant="bodyMedium">Check your inbox</Text>
          <Text variant="body" color="secondary">
            {email ? `We sent a confirmation link to ${email}.` : 'We sent you a confirmation link.'}{' '}
            Open it on this phone if you can.
          </Text>
          <Text variant="body" color="secondary">
            On another device the page may stay blank. That’s fine: your email is confirmed, so come
            back here and sign in.
          </Text>
        </Card>

        {error ? (
          <Card style={{ backgroundColor: theme.colors.dangerSoft }}>
            <Text variant="bodyMedium" color="danger">
              {error}
            </Text>
          </Card>
        ) : null}

        <Button
          title="I’ve opened the link"
          onPress={() => router.replace({ pathname: '/(auth)/login', params: { email } })}
        />
        <Button
          title="Resend confirmation email"
          variant="secondary"
          loading={busy}
          disabled={busy || !email}
          onPress={() => void onResend()}
        />
        <Text variant="caption" color="secondary" style={styles.footer}>
          Wrong email?{' '}
          <Text variant="label" color="brand" onPress={() => router.replace('/(auth)/register')}>
            Start over
          </Text>
        </Text>
      </View>
    </ScrollScreen>
  );
}

const styles = StyleSheet.create({
  body: { paddingHorizontal: spacing.xl, gap: spacing.lg, paddingBottom: spacing['3xl'] },
  intro: { gap: spacing.sm },
  footer: { textAlign: 'center' },
});
