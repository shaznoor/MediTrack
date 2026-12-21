import { zodResolver } from '@hookform/resolvers/zod';
import type { User } from '@supabase/supabase-js';
import React, { useEffect } from 'react';
import { Controller, useForm } from 'react-hook-form';
import { StyleSheet, View } from 'react-native';

import { spacing } from '@meditrack/ui-tokens';
import type { UserProfile } from '@meditrack/types';
import { profileUpdateSchema, type ProfileUpdateInput } from '@meditrack/validation';

import { Avatar, Badge, Button, Card, Input, SectionHeader, Text } from '../../components/ui';
import type { Run } from './SettingsScreen';
import { useProfileActions } from './hooks';

const PROVIDER_LABELS: Record<string, string> = {
  email: 'Email',
  google: 'Google',
  apple: 'Apple',
  anonymous: 'Guest',
};

/** The name shown for an account, also when no name was given. */
export function shownName(user: User, profile: UserProfile): string {
  return (
    profile.displayName ??
    (typeof user.user_metadata?.display_name === 'string' ? user.user_metadata.display_name : null) ??
    (user.is_anonymous ? 'Guest user' : 'MediTrack user')
  );
}

/** Who is signed in: name, email, account type and sign-in methods. */
export function ProfileSection({
  user,
  profile,
  busy,
  run,
}: {
  user: User;
  profile: UserProfile;
  busy: string | null;
  run: Run;
}) {
  const actions = useProfileActions();
  const isAnonymous = Boolean(user.is_anonymous);
  const displayName = shownName(user, profile);
  const identities = user.identities ?? [];

  const nameForm = useForm<ProfileUpdateInput>({
    resolver: zodResolver(profileUpdateSchema),
    defaultValues: { displayName: '' },
  });
  useEffect(() => {
    if (profile.displayName) nameForm.reset({ displayName: profile.displayName });
  }, [profile.id, profile.displayName, nameForm]);

  const saveName = (values: ProfileUpdateInput) =>
    run('name', () => actions.saveName(values.displayName), 'Name saved.');

  return (
    <>
      <Card style={styles.profile}>
        <Avatar name={displayName} size={52} />
        <View style={styles.profileText}>
          <Text variant="bodyStrong">{displayName}</Text>
          <Text variant="caption" color="secondary">
            {isAnonymous ? 'Guest account — no recovery if this device is lost' : (user.email ?? '')}
          </Text>
        </View>
        <Badge label={isAnonymous ? 'Guest' : 'Account'} tone={isAnonymous ? 'warning' : 'success'} />
      </Card>

      <SectionHeader title="Profile" />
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
        {identities.length > 0 ? (
          <View style={styles.badgeRow}>
            {identities.map((idn) => (
              <Badge key={idn.id} label={PROVIDER_LABELS[idn.provider] ?? idn.provider} tone="brand" />
            ))}
          </View>
        ) : null}
      </Card>
    </>
  );
}

const styles = StyleSheet.create({
  profile: { flexDirection: 'row', alignItems: 'center', gap: spacing.md },
  profileText: { flex: 1, gap: 2 },
  section: { gap: spacing.md },
  badgeRow: { flexDirection: 'row', flexWrap: 'wrap', gap: spacing.sm },
});
