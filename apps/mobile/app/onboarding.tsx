import { useRouter } from 'expo-router';
import React, { useState } from 'react';
import { Pressable, ScrollView, StyleSheet, View } from 'react-native';

import { radius as radiusToken, spacing } from '@meditrack/ui-tokens';
import type { TimezoneMode } from '@meditrack/types';

import { Button, Card, ScreenHeader, Text } from '../src/components/ui';
import { getDeviceTimezone } from '../src/lib/date';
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

/** Placeholder onboarding (Phase 1): local selection only; nothing is persisted/sent. */
export default function OnboardingScreen() {
  const theme = useTheme();
  const router = useRouter();
  const [mode, setMode] = useState<TimezoneMode>('home');
  const deviceTz = getDeviceTimezone();

  return (
    <ScrollView style={{ backgroundColor: theme.colors.background }}>
      <ScreenHeader
        title="Set up MediTrack"
        subtitle="Placeholder — preferences arrive in Phase 2"
      />
      <View style={styles.body}>
        <Text variant="bodyMedium">Home timezone</Text>
        <Card>
          <Text variant="body">{deviceTz}</Text>
          <Text variant="caption" color="secondary">
            Detected from this device. You’ll be able to change it in Settings.
          </Text>
        </Card>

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

        <Card style={styles.rounded}>
          <Text variant="caption" color="secondary">
            This choice only affects future doses. Past records keep the timezone they were created
            in, and reminders are scheduled on-device so they work offline.
          </Text>
        </Card>

        <Button
          title={`Continue with “${mode === 'home' ? 'Home' : 'Device'}”`}
          onPress={() => router.replace('/(tabs)')}
        />
      </View>
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  body: { paddingHorizontal: spacing.xl, gap: spacing.lg, paddingBottom: spacing['3xl'] },
  modeCard: { gap: spacing.xs },
  rounded: { borderRadius: radiusToken.lg },
});
