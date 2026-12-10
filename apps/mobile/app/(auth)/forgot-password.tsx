import { zodResolver } from '@hookform/resolvers/zod';
import { useRouter } from 'expo-router';
import React from 'react';
import { Controller, useForm } from 'react-hook-form';
import { ScrollView, StyleSheet, View } from 'react-native';

import { spacing } from '@meditrack/ui-tokens';
import { forgotPasswordSchema, type ForgotPasswordInput } from '@meditrack/validation';

import { Button, Input, ScreenHeader, Text, useToast } from '../../src/components/ui';
import { useTheme } from '../../src/theme/useTheme';

/** UI placeholder (Phase 1): no reset email is sent. */
export default function ForgotPasswordScreen() {
  const theme = useTheme();
  const router = useRouter();
  const toast = useToast();
  const { control, handleSubmit, formState } = useForm<ForgotPasswordInput>({
    resolver: zodResolver(forgotPasswordSchema),
    defaultValues: { email: '' },
  });

  return (
    <ScrollView style={{ backgroundColor: theme.colors.background }}>
      <ScreenHeader
        title="Reset password"
        subtitle="We’ll email you a reset link"
        onBack={() => router.back()}
      />
      <View style={styles.body}>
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
          onPress={() => {
            void handleSubmit(() =>
              toast('Password reset arrives in Phase 2 — UI placeholder only.', 'info'),
            )();
          }}
        />
        <Text variant="caption" color="secondary" style={styles.footer}>
          Remembered it?{' '}
          <Text
            variant="caption"
            color="brand"
            onPress={() => router.replace('/(auth)/login')}
            style={{ fontWeight: '600' }}
          >
            Back to sign in
          </Text>
        </Text>
      </View>
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  body: { paddingHorizontal: spacing.xl, gap: spacing.lg, paddingBottom: spacing['3xl'] },
  footer: { textAlign: 'center' },
});
