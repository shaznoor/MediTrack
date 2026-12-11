import { useRouter } from 'expo-router';
import React, { useState } from 'react';
import { Pressable, ScrollView, StyleSheet, View } from 'react-native';

import { spacing } from '@meditrack/ui-tokens';
import { onboardingSchema } from '@meditrack/validation';
import type { TimezoneMode } from '@meditrack/types';

import { Button, Card, Input, LoadingIndicator, ScreenHeader, Text } from '../src/components/ui';
import { profileService } from '../src/features/auth/profile-service';
import { AuthServiceError } from '../src/features/auth/auth-service';
import { getDeviceTimezone } from '../src/lib/date';
import { useAuthStore } from '../src/stores/auth-store';
import { useTheme } from '../src/theme/useTheme';

const MODES: { value: TimezoneMode; title: string; example: string }[] = [
  {
    value: 'home',
    title: 'Follow my home timezone',
    example:
      'An 8:00 dose stays at 8:00 home time while you travel — even if that’s 1:00 AM locally.',
  },
  {
    value: 'device',
    title: 'Follow this device’s timezone',
    example:
      'An 8:00 dose stays at 8:00 local time wherever you are — the reminder moves with you.',
  },
];

/** Onboarding (Phase 2): saves home timezone + mode to `profiles`; gate then admits to tabs. */
export default function OnboardingScreen() {
  const profile = useAuthStore((s) => s.profile);
  const user = useAuthStore((s) => s.user);
  if (!user || !profile) {
    return <LoadingIndicator label="Preparing your account…" />;
  }
  // Keyed by profile id so form state initializes from the loaded profile.
  return <OnboardingForm key={profile.id} />;
}

function OnboardingForm() {
  const theme = useTheme();
  const router = useRouter();
  const profile = useAuthStore((s) => s.profile)!;
  const user = useAuthStore((s) => s.user)!;
  const setProfile = useAuthStore((s) => s.setProfile);
  const [mode, setMode] = useState<TimezoneMode>(profile.timezoneMode);
  const [homeTimezone, setHomeTimezone] = useState(profile.homeTimezone);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const onSave = async () => {
    const parsed = onboardingSchema.safeParse({
      homeTimezone: homeTimezone.trim(),
      timezoneMode: mode,
    });
    if (!parsed.success) {
      setError(parsed.error.issues[0]?.message ?? 'Check the timezone and try again.');
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const updated = await profileService.updateProfile(user.id, profile.version, {
        homeTimezone: parsed.data.homeTimezone,
        timezoneMode: parsed.data.timezoneMode,
        markOnboarded: true,
      });
      setProfile(updated);
      router.replace('/(tabs)');
    } catch (e) {
      const fresh = await profileService.fetchProfile(user.id).catch(() => null);
      if (fresh) setProfile(fresh);
      setError(
        e instanceof AuthServiceError ? e.message : 'Could not save right now. Please try again.',
      );
    } finally {
      setBusy(false);
    }
  };

  return (
    <ScrollView style={{ backgroundColor: theme.colors.background }}>
      <ScreenHeader title="Set up MediTrack" subtitle="Timezone preferences" />
      <View style={styles.body}>
        {error ? (
          <Card style={[styles.errorCard, { borderColor: theme.colors.danger }]}>
            <Text variant="bodyMedium" color="danger">
              {error}
            </Text>
          </Card>
        ) : null}

        <Input
          label="Home timezone (IANA)"
          value={homeTimezone}
          onChangeText={setHomeTimezone}
          autoCapitalize="none"
          autoCorrect={false}
          placeholder="Asia/Karachi"
          hint={`Device timezone detected: ${getDeviceTimezone()}`}
        />

        <Text variant="bodyMedium">How should dose times behave when you travel?</Text>
        {MODES.map((m) => {
          const selected = mode === m.value;
          return (
            <Pressable
              key={m.value}
              onPress={() => setMode(m.value)}
              accessibilityRole="radio"
              accessibilityState={{ selected }}
            >
              <Card
                style={[
                  styles.modeCard,
                  selected && { borderColor: theme.colors.brand, borderWidth: 2 },
                ]}
              >
                <Text variant="bodyMedium" color={selected ? 'brand' : 'primary'}>
                  {m.title}
                </Text>
                <Text variant="caption" color="secondary">
                  {m.example}
                </Text>
              </Card>
            </Pressable>
          );
        })}

        <Card>
          <Text variant="caption" color="secondary">
            This choice only affects future doses. Past records keep the timezone they were created
            in, and reminders are scheduled on-device so they work offline.
          </Text>
        </Card>

        <Button
          title={`Save & continue with “${mode === 'home' ? 'Home' : 'Device'}”`}
          loading={busy}
          onPress={() => void onSave()}
        />
      </View>
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  body: { paddingHorizontal: spacing.xl, gap: spacing.lg, paddingBottom: spacing['3xl'] },
  modeCard: { gap: spacing.xs },
  errorCard: { borderWidth: 1.5 },
});
