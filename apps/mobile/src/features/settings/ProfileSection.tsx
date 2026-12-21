import type { User } from '@supabase/supabase-js';
import { useRouter } from 'expo-router';
import React from 'react';
import { StyleSheet, View } from 'react-native';

import { spacing } from '@meditrack/ui-tokens';
import type { UserProfile } from '@meditrack/types';

import { Avatar, Badge, Button, Card, SectionHeader, Text } from '../../components/ui';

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
export function ProfileSection({ user, profile }: { user: User; profile: UserProfile }) {
  const router = useRouter();
  const isAnonymous = Boolean(user.is_anonymous);
  const displayName = shownName(user, profile);
  const identities = user.identities ?? [];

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
        <View style={styles.nameRow}>
          <View style={styles.profileText}>
            <Text variant="caption" color="secondary">
              Display name
            </Text>
            <Text variant="bodyMedium">{profile.displayName ?? 'Not set'}</Text>
          </View>
          <Button
            title="Edit name"
            variant="secondary"
            accessibilityHint="Opens a screen to change your display name"
            onPress={() => router.push('/profile/name')}
          />
        </View>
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
  nameRow: { flexDirection: 'row', alignItems: 'center', gap: spacing.md },
  badgeRow: { flexDirection: 'row', flexWrap: 'wrap', gap: spacing.sm },
});
