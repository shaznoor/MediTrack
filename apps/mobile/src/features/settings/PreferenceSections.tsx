import React from 'react';
import { StyleSheet } from 'react-native';

import { spacing } from '@meditrack/ui-tokens';
import type { ThemePreference, TimezoneMode, UserProfile } from '@meditrack/types';

import { Card, ChoiceChips, SectionHeader, SegmentedControl, Text } from '../../components/ui';
import { ReminderNames, ReminderStatus } from '../reminders/ReminderStatus';
import { useThemeStore } from '../../stores/theme-store';
import type { Run } from './SettingsScreen';
import { useProfileActions } from './hooks';

const THEME_OPTIONS: { value: ThemePreference; label: string }[] = [
  { value: 'system', label: 'System' },
  { value: 'light', label: 'Light' },
  { value: 'dark', label: 'Dark' },
];

const TIMEZONE_OPTIONS: { value: TimezoneMode; label: string }[] = [
  { value: 'home', label: 'Home' },
  { value: 'device', label: 'This device' },
];

/** Permission, exact times and names in reminders (Phase 5). */
export function RemindersSection() {
  return (
    <>
      <SectionHeader title="Reminders" />
      <Card style={styles.section}>
        <ReminderStatus />
        <ReminderNames />
      </Card>
    </>
  );
}

/** Home timezone and which zone new schedules follow. */
export function TimezoneSection({ profile, busy, run }: { profile: UserProfile; busy: string | null; run: Run }) {
  const actions = useProfileActions();
  const choose = (mode: TimezoneMode) => {
    if (mode === profile.timezoneMode) return;
    void run('tz', () => actions.setTimezoneMode(mode), () =>
      mode === 'home'
        ? 'New schedules will follow your home timezone.'
        : 'New schedules will follow this device.',
    );
  };
  return (
    <>
      <SectionHeader title="Timezone" />
      <Card style={styles.section}>
        <Text variant="body">
          Home timezone: <Text variant="bodyMedium">{profile.homeTimezone}</Text>
        </Text>
        <ChoiceChips
          label="New schedules follow"
          options={TIMEZONE_OPTIONS}
          selected={[profile.timezoneMode]}
          disabled={busy === 'tz'}
          onPress={choose}
        />
        <Text variant="caption" color="secondary">
          {profile.timezoneMode === 'home'
            ? 'New schedules keep to your home timezone while you travel.'
            : 'New schedules follow this device’s current timezone.'}{' '}
          Schedules you already have keep their own setting.
        </Text>
      </Card>
    </>
  );
}

/** System, light or dark. */
export function AppearanceSection() {
  const preference = useThemeStore((s) => s.preference);
  const setPreference = useThemeStore((s) => s.setPreference);
  return (
    <>
      <SectionHeader title="Appearance" />
      <SegmentedControl label="Appearance" options={THEME_OPTIONS} value={preference} onChange={setPreference} />
    </>
  );
}

const styles = StyleSheet.create({ section: { gap: spacing.md } });
