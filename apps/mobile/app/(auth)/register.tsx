import { zodResolver } from '@hookform/resolvers/zod';
import { useRouter } from 'expo-router';
import React from 'react';
import { Controller, useForm } from 'react-hook-form';
import { ScrollView, StyleSheet, View } from 'react-native';

import { spacing } from '@meditrack/ui-tokens';
import { registrationSchema, type RegistrationInput } from '@meditrack/validation';

import { Button, Input, ScreenHeader, Text, useToast } from '../../src/components/ui';
import { useTheme } from '../../src/theme/useTheme';

/** UI placeholder (Phase 1): validates locally; NO account is created. */
export default function RegisterScreen() {
  const theme = useTheme();
  const router = useRouter();
  const toast = useToast();
  const { control, handleSubmit, formState } = useForm<RegistrationInput>({
    resolver: zodResolver(registrationSchema),
    defaultValues: { displayName: '', email: '', password: '' },
  });

  const onSubmit = () => {
    toast('Accounts arrive in Phase 2 — this is a UI placeholder.', 'info');
  };

  return (
    <ScrollView style={{ backgroundColor: theme.colors.background }}>
      <ScreenHeader
        title="Create account"
        subtitle="Your medication data stays private to you"
        onBack={() => router.back()}
      />
      <View style={styles.body}>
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
              placeholder="At least 8 characters"
              error={formState.errors.password?.message}
            />
          )}
        />
        <Button
          title="Create account"
          onPress={() => {
            void handleSubmit(onSubmit)();
          }}
        />
        <Button
          title="Continue as guest instead"
          variant="ghost"
          onPress={() => router.replace('/onboarding')}
        />
        <Text variant="caption" color="secondary" style={styles.footer}>
          Tip: guest data can be kept when you upgrade later — but guests have no account recovery
          if this device is lost.
        </Text>
        <Text variant="caption" color="secondary" style={styles.footer}>
          Already have an account?{' '}
          <Text
            variant="caption"
            color="brand"
            onPress={() => router.push('/(auth)/login')}
            style={{ fontWeight: '600' }}
          >
            Sign in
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
