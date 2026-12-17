import React, { useEffect, useState } from 'react';
import { ActivityIndicator, AppState, StyleSheet, View } from 'react-native';

import { spacing } from '@meditrack/ui-tokens';

import { Button, Icon, Text } from '../src/components/ui';
import { onReconnect } from '../src/lib/network';
import { useAuthStore } from '../src/stores/auth-store';
import { useTheme } from '../src/theme/useTheme';

/** Longer than a normal start; after this, waiting in silence looks broken. */
const SLOW_MS = 5_000;
const RETRY_MS = 10_000;

/**
 * Splash: shown while the saved session is restored and the profile is read;
 * AuthGate redirects when resolved. Without a connection it says so and keeps trying.
 */
export default function SplashScreen() {
  const theme = useTheme();
  const starting = useAuthStore(
    (s) => s.status === 'loading' || (s.status === 'authenticated' && !s.profileLoaded),
  );
  const failed = useAuthStore((s) => s.profileFailed);
  const retry = useAuthStore((s) => s.retry);
  const [slow, setSlow] = useState(false);

  useEffect(() => {
    const timer = setTimeout(() => setSlow(true), SLOW_MS);
    return () => clearTimeout(timer);
  }, []);
  const stuck = starting && (failed || slow);
  useEffect(() => {
    if (!stuck) return undefined;
    const timer = setInterval(retry, RETRY_MS);
    const sub = AppState.addEventListener('change', (state) => {
      if (state === 'active') retry();
    });
    const stopListening = onReconnect(retry);
    return () => {
      clearInterval(timer);
      sub.remove();
      stopListening();
    };
  }, [stuck, retry]);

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
      {starting ? <ActivityIndicator color={theme.colors.brand} style={styles.spinner} /> : null}
      {stuck ? (
        <View style={styles.offline} accessibilityLiveRegion="polite">
          <Text variant="bodyStrong" style={styles.tagline}>
            Can’t connect right now
          </Text>
          <Text variant="body" color="secondary" style={styles.tagline}>
            Your medicines will open once you’re online. Reminders already set on this phone will
            still arrive.
          </Text>
          <Button title="Try again" variant="secondary" onPress={retry} />
        </View>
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
  offline: { marginTop: spacing.xl, gap: spacing.md, alignSelf: 'stretch' },
});
