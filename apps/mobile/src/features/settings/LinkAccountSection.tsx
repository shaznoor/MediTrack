import { zodResolver } from '@hookform/resolvers/zod';
import React from 'react';
import { Controller, useForm } from 'react-hook-form';
import { Platform, StyleSheet } from 'react-native';

import { spacing } from '@meditrack/ui-tokens';
import { linkEmailSchema, PASSWORD_HINT, type LinkEmailInput } from '@meditrack/validation';

import { Button, Card, Input, SectionHeader, Text } from '../../components/ui';
import { AuthServiceError } from '../auth/auth-service';
import type { Run } from './SettingsScreen';
import { useProfileActions } from './hooks';

/** For guests: link an email or a sign-in provider to this same account. */
export function LinkAccountSection({ busy, run }: { busy: string | null; run: Run }) {
  const actions = useProfileActions();
  const linkForm = useForm<LinkEmailInput>({
    resolver: zodResolver(linkEmailSchema),
    defaultValues: { email: '', password: '' },
  });

  const linkEmail = (values: LinkEmailInput) =>
    run(
      'link-email',
      async () => {
        await actions.linkEmail(values.email, values.password);
        linkForm.reset();
      },
      'Almost done — confirm the email we sent to finish linking this same account.',
    );

  const linkSocial = (provider: 'google' | 'apple') =>
    run(
      `link-${provider}`,
      async () => {
        try {
          await actions.linkSocial(provider);
        } catch (e) {
          if (e instanceof AuthServiceError && e.kind === 'cancelled') return false;
          throw e;
        }
        return true;
      },
      'Accounts linked — same account, nothing moved.',
    );

  return (
    <>
      <SectionHeader title="Secure your account" />
      <Card style={styles.section}>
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
              hint={PASSWORD_HINT}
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
  );
}

const styles = StyleSheet.create({ section: { gap: spacing.md } });
