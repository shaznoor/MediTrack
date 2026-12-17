import { useRouter } from 'expo-router';
import React, { useState } from 'react';
import { ScrollView, StyleSheet, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { spacing } from '@meditrack/ui-tokens';

import { Badge, Button, Card, Icon, Text, useToast } from '../src/components/ui';
import { GuestConfirmModal } from '../src/features/auth/GuestConfirmModal';
import { authService, AuthServiceError } from '../src/features/auth/auth-service';
import { getDeviceTimezone } from '../src/lib/date';
import { getPublicEnv } from '../src/lib/env';
import { Notice } from '../src/features/medications/Notice';
import { useAuthStore } from '../src/stores/auth-store';
import { useTheme } from '../src/theme/useTheme';

const BENEFITS = [
  { icon: 'bell' as const, title: 'Reminders that work offline', text: 'Dose reminders fire on-device — no connection needed.' },
  { icon: 'calendar' as const, title: 'Clear daily schedule', text: 'See today’s doses at a glance, across time zones.' },
  { icon: 'pill' as const, title: 'Your medicines in one place', text: 'Keep names, strengths and instructions together.' },
];

export default function WelcomeScreen() {
  const theme = useTheme();
  const insets = useSafeAreaInsets();
  const router = useRouter();
  const toast = useToast();
  const [guestOpen, setGuestOpen] = useState(false);
  const [guestBusy, setGuestBusy] = useState(false);
  const sessionEnded = useAuthStore((s) => s.sessionEnded);
  const hasKeptChanges = useAuthStore((s) => s.hasKeptChanges);
  const configured = getPublicEnv().isSupabaseConfigured;

  const onGuest = async () => {
    setGuestBusy(true);
    try {
      await authService.signInGuest(getDeviceTimezone());
      setGuestOpen(false);
      // Auth gate routes to onboarding.
    } catch (e) {
      setGuestOpen(false);
      toast(e instanceof AuthServiceError ? e.message : 'Could not continue as guest.', 'error');
    } finally {
      setGuestBusy(false);
    }
  };

  return (
    <View style={[styles.screen, { backgroundColor: theme.colors.background }]}>
      <ScrollView
        testID="welcome-scroll"
        style={{ marginTop: insets.top }}
        contentContainerStyle={[styles.content, { paddingBottom: insets.bottom + spacing.xl }]}
      >
        {sessionEnded ? (
          <Notice title="You’ve been signed out">
            <Text variant="caption" color="secondary">
              Sign in again to see your medicines. Reminders already set on this phone will still
              arrive.
            </Text>
          </Notice>
        ) : null}
        {hasKeptChanges ? (
          <Notice title="Unsynced changes are kept here">
            <Text variant="caption" color="secondary">
              Someone signed out with changes that weren’t synced yet. They stay hidden on this phone
              and sync when that person signs in again.
            </Text>
          </Notice>
        ) : null}
        <View style={styles.hero}>
          <View style={[styles.logo, { backgroundColor: theme.colors.brandSoft }]}>
            <Icon name="pill" size={40} color={theme.colors.brandText} />
          </View>
          <Text variant="display" style={styles.title}>
            Never miss a dose{'\n'}that matters.
          </Text>
          <Text variant="body" color="secondary" style={styles.subtitle}>
            MediTrack keeps your medication schedule organised, private, and on time — at home and
            while travelling.
          </Text>
          {!configured ? <Badge label="Backend not configured in this build" tone="warning" /> : null}
        </View>

        <View style={styles.benefits}>
          {BENEFITS.map((b) => (
            <Card key={b.title} style={styles.benefit}>
              <View style={[styles.benefitIcon, { backgroundColor: theme.colors.background }]}>
                <Icon name={b.icon} size={22} color={theme.colors.brandText} />
              </View>
              <View style={styles.benefitText}>
                <Text variant="bodyStrong">{b.title}</Text>
                <Text variant="caption" color="secondary">
                  {b.text}
                </Text>
              </View>
            </Card>
          ))}
        </View>

        <View style={styles.actions}>
          <Button title="Create account" onPress={() => router.push('/(auth)/register')} />
          <Button title="Sign in" variant="secondary" onPress={() => router.push('/(auth)/login')} />
          <Button title="Continue as guest" variant="ghost" onPress={() => setGuestOpen(true)} />
          <Text variant="caption" color="secondary" style={styles.disclaimer}>
            MediTrack reminds you of schedules you enter. It does not provide medical advice.
          </Text>
        </View>

        <GuestConfirmModal
          visible={guestOpen}
          busy={guestBusy}
          onCancel={() => setGuestOpen(false)}
          onConfirm={() => void onGuest()}
        />
      </ScrollView>
    </View>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1 },
  content: { padding: spacing.xl, paddingTop: spacing.sm, gap: spacing.xl },
  hero: { alignItems: 'center', gap: spacing.md },
  logo: {
    width: 80,
    height: 80,
    borderRadius: 26,
    alignItems: 'center',
    justifyContent: 'center',
    marginBottom: spacing.sm,
  },
  title: { textAlign: 'center' },
  subtitle: { textAlign: 'center', paddingHorizontal: spacing.md },
  benefits: { gap: spacing.md },
  benefit: { flexDirection: 'row', alignItems: 'center', gap: spacing.md },
  benefitIcon: { width: 44, height: 44, borderRadius: 14, alignItems: 'center', justifyContent: 'center' },
  benefitText: { flex: 1, gap: spacing.xs },
  actions: { gap: spacing.md },
  disclaimer: { textAlign: 'center', marginTop: spacing.sm },
});
