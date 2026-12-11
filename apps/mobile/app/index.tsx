import React from 'react';
import { ActivityIndicator, StyleSheet, View } from 'react-native';

import { spacing } from '@meditrack/ui-tokens';

import { Icon, Text } from '../src/components/ui';
import { useAuthStore } from '../src/stores/auth-store';
import { useTheme } from '../src/theme/useTheme';

/** Splash: shown while the stored session is restored; AuthGate redirects when resolved. */
export default function SplashScreen() {
  const theme = useTheme();
  const status = useAuthStore((s) => s.status);

  return (
    <View
      className="items-center justify-center"
      style={[styles.base, { backgroundColor: theme.colors.background }]}
    >
      <View
        className="items-center justify-center"
        style={[styles.logo, { backgroundColor: theme.colors.brand }]}
      >
        <Icon name="pill" size={44} color={theme.colors.textOnBrand} />
      </View>
      <Text variant="display" style={styles.name}>
        MediTrack
      </Text>
      <Text variant="body" color="secondary" style={styles.tagline}>
        Your medication reminders, gently on time.
      </Text>
      {status === 'loading' ? (
        <ActivityIndicator color={theme.colors.brand} style={styles.spinner} />
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  base: { flex: 1, alignItems: 'center', justifyContent: 'center', padding: spacing.xl },
  logo: {
    width: 88,
    height: 88,
    borderRadius: 28,
    alignItems: 'center',
    justifyContent: 'center',
    marginBottom: spacing.xl,
  },
  name: { marginBottom: spacing.sm },
  tagline: { textAlign: 'center' },
  spinner: { marginTop: spacing.xl },
});
