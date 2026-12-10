import { useRouter } from 'expo-router';
import React, { useEffect } from 'react';
import { StyleSheet, View } from 'react-native';

import { spacing } from '@meditrack/ui-tokens';

import { Icon, Text } from '../src/components/ui';
import { useTheme } from '../src/theme/useTheme';

/** Splash placeholder (Phase 1): brand moment, then welcome. Real session gating arrives with auth (Phase 2). */
export default function SplashScreen() {
  const theme = useTheme();
  const router = useRouter();

  useEffect(() => {
    const t = setTimeout(() => router.replace('/welcome'), 1300);
    return () => clearTimeout(t);
  }, [router]);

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
      <Text variant="body" color="secondary">
        Your medication reminders, gently on time.
      </Text>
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
});
