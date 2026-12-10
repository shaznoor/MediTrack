import { zodResolver } from '@hookform/resolvers/zod';
import { useRouter } from 'expo-router';
import React from 'react';
import { Controller, useForm } from 'react-hook-form';
import { Platform, ScrollView, StyleSheet, View } from 'react-native';

import { spacing } from '@meditrack/ui-tokens';
import { signInSchema, type SignInInput } from '@meditrack/validation';

import { Button, Input, ScreenHeader, Text, useToast } from '../../src/components/ui';
import { useTheme } from '../../src/theme/useTheme';

/** UI placeholder (Phase 1): validates locally; NO authentication call is made. */
export default function LoginScreen() {
  const theme = useTheme();
  const router = useRouter();
  const toast = useToast();
  const { control, handleSubmit, formState } = useForm<SignInInput>({
    resolver: zodResolver(signInSchema),
    defaultValues: { email: '', password: '' },
  });

  const onSubmit = () => {
    toast('Authentication arrives in Phase 2 — this is a UI placeholder.', 'info');
  };
  const social = () => toast('Social sign-in arrives in Phase 2.', 'info');

  return (
    <ScrollView style={{ backgroundColor: theme.colors.background }}>
      <ScreenHeader
        title="Welcome back"
        subtitle="Sign in to MediTrack"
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
              autoComplete="password"
              textContentType="password"
              placeholder="Your password"
              error={formState.errors.password?.message}
            />
          )}
        />
        <Button
          title="Sign in"
          onPress={() => {
            void handleSubmit(onSubmit)();
          }}
        />
        <Button
          title="Forgot password?"
          variant="ghost"
          onPress={() => router.push('/(auth)/forgot-password')}
        />
        <View style={styles.dividerRow}>
          <View style={[styles.divider, { backgroundColor: theme.colors.border }]} />
          <Text variant="caption" color="secondary">
            or continue with
          </Text>
          <View style={[styles.divider, { backgroundColor: theme.colors.border }]} />
        </View>
        <Button title="Continue with Google" variant="secondary" onPress={social} />
        {Platform.OS === 'ios' ? (
          <Button title="Continue with Apple" variant="secondary" onPress={social} />
        ) : null}
        <Button
          title="Continue as guest"
          variant="ghost"
          onPress={() => router.replace('/onboarding')}
        />
        <Text variant="caption" color="secondary" style={styles.footer}>
          New to MediTrack?{' '}
          <Text
            variant="caption"
            color="brand"
            onPress={() => router.push('/(auth)/register')}
            style={{ fontWeight: '600' }}
          >
            Create an account
          </Text>
        </Text>
      </View>
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  body: { paddingHorizontal: spacing.xl, gap: spacing.lg, paddingBottom: spacing['3xl'] },
  dividerRow: { flexDirection: 'row', alignItems: 'center', gap: spacing.md },
  divider: { flex: 1, height: 1 },
  footer: { textAlign: 'center' },
});
