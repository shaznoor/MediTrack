import React, { useState } from 'react';
import { Pressable, ScrollView, StyleSheet, View } from 'react-native';

import { spacing } from '@meditrack/ui-tokens';
import type { ThemePreference } from '@meditrack/types';

import {
  Avatar,
  Badge,
  BottomSheet,
  Button,
  Card,
  Icon,
  Modal,
  ScreenHeader,
  Skeleton,
  Text,
  useToast,
} from '../../src/components/ui';
import { runNotificationSpike } from '../../src/data/notifications-spike';
import { runSqliteSpike } from '../../src/data/sqlite-spike';
import { getDeviceTimezone } from '../../src/lib/date';
import { getPublicEnv } from '../../src/lib/env';
import { useThemeStore } from '../../src/stores/theme-store';
import { useTheme } from '../../src/theme/useTheme';

const THEME_OPTIONS: { value: ThemePreference; label: string }[] = [
  { value: 'system', label: 'System' },
  { value: 'light', label: 'Light' },
  { value: 'dark', label: 'Dark' },
];

export default function SettingsScreen() {
  const theme = useTheme();
  const toast = useToast();
  const preference = useThemeStore((s) => s.preference);
  const setPreference = useThemeStore((s) => s.setPreference);
  const [sheetOpen, setSheetOpen] = useState(false);
  const [modalOpen, setModalOpen] = useState(false);
  const [spikeBusy, setSpikeBusy] = useState(false);
  const env = getPublicEnv();

  const runSqlite = async () => {
    setSpikeBusy(true);
    try {
      const r = await runSqliteSpike();
      toast(
        r.ok ? `SQLite spike: ${r.message}` : `SQLite spike: ${r.message}`,
        r.ok ? 'success' : 'info',
      );
    } catch {
      toast('SQLite spike failed on this device/build.', 'error');
    } finally {
      setSpikeBusy(false);
    }
  };

  const runNotifications = async () => {
    setSpikeBusy(true);
    try {
      const r = await runNotificationSpike();
      toast(
        r.exactAlarm
          ? `Notifications OK · exact alarm: ${r.exactAlarm}`
          : `Notifications: ${r.message}`,
        r.ok ? 'success' : 'info',
      );
    } catch {
      toast('Notification spike failed on this device/build.', 'error');
    } finally {
      setSpikeBusy(false);
    }
  };

  return (
    <ScrollView style={{ backgroundColor: theme.colors.background }}>
      <ScreenHeader title="Settings" subtitle="Preferences & placeholders" />
      <View style={styles.body}>
        <Card style={styles.profile}>
          <Avatar name="Guest User" size={52} />
          <View style={styles.profileText}>
            <Text variant="bodyMedium">Guest preview</Text>
            <Text variant="caption" color="secondary">
              No account yet · {getDeviceTimezone()}
            </Text>
          </View>
          <Badge label="Phase 1" tone="brand" />
        </Card>

        <Text variant="heading">Appearance</Text>
        <View style={styles.themeRow}>
          {THEME_OPTIONS.map((o) => {
            const selected = preference === o.value;
            return (
              <Pressable
                key={o.value}
                onPress={() => setPreference(o.value)}
                accessibilityRole="radio"
                accessibilityState={{ selected }}
                style={[
                  styles.themeChip,
                  {
                    backgroundColor: selected ? theme.colors.brandSoft : theme.colors.surfaceMuted,
                    borderColor: selected ? theme.colors.brand : theme.colors.border,
                  },
                ]}
              >
                <Icon
                  name="contrast"
                  size={18}
                  color={selected ? theme.colors.brand : theme.colors.textSecondary}
                />
                <Text variant="label" color={selected ? 'brand' : 'secondary'}>
                  {o.label}
                </Text>
              </Pressable>
            );
          })}
        </View>

        <Text variant="heading">Technical spikes (Phase 1)</Text>
        <Card style={styles.spikeCard}>
          <Text variant="caption" color="secondary">
            Supabase env:{' '}
            {env.isSupabaseConfigured ? 'configured' : 'not configured (placeholder mode)'}
          </Text>
          <Button
            title="Run SQLite spike"
            variant="secondary"
            loading={spikeBusy}
            onPress={runSqlite}
          />
          <Button
            title="Run notification capability check"
            variant="secondary"
            loading={spikeBusy}
            onPress={runNotifications}
          />
          <Text variant="caption" color="secondary">
            Native spikes need a development build — see docs/PHASE_1_REPORT.md.
          </Text>
        </Card>

        <Text variant="heading">Design system</Text>
        <View style={styles.rowButtons}>
          <Button
            title="Bottom sheet"
            variant="secondary"
            onPress={() => setSheetOpen(true)}
            style={styles.flex}
          />
          <Button
            title="Modal"
            variant="secondary"
            onPress={() => setModalOpen(true)}
            style={styles.flex}
          />
        </View>
        <View style={{ gap: spacing.sm }}>
          <Skeleton height={18} width="60%" />
          <Skeleton height={18} width="85%" />
          <Skeleton height={18} width="45%" />
        </View>

        <Text variant="caption" color="secondary" style={styles.note}>
          MediTrack 0.1.0 · UI preview. Medication reminders are not medical advice.
        </Text>
      </View>

      <BottomSheet visible={sheetOpen} title="Design tokens" onClose={() => setSheetOpen(false)}>
        <View style={styles.sheetBody}>
          <Text variant="body" color="secondary">
            Soft teal brand, blue accent, green success — defined once in @meditrack/ui-tokens and
            shared with web.
          </Text>
          <View style={styles.badgeRow}>
            <Badge label="Brand" tone="brand" />
            <Badge label="Taken" tone="success" />
            <Badge label="Refill soon" tone="warning" />
            <Badge label="Error" tone="danger" />
          </View>
          <Button title="Close" onPress={() => setSheetOpen(false)} />
        </View>
      </BottomSheet>

      <Modal visible={modalOpen} title="Modal preview" onClose={() => setModalOpen(false)}>
        <Text variant="body" color="secondary" style={styles.modalText}>
          Dialogs keep actions explicit and never carry clinical detail by default.
        </Text>
        <Button title="Got it" onPress={() => setModalOpen(false)} />
      </Modal>
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  body: { paddingHorizontal: spacing.xl, gap: spacing.lg, paddingBottom: spacing['3xl'] },
  profile: { flexDirection: 'row', alignItems: 'center', gap: spacing.md },
  profileText: { flex: 1, gap: 2 },
  themeRow: { flexDirection: 'row', gap: spacing.md },
  themeChip: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: spacing.sm,
    paddingVertical: spacing.md,
    borderRadius: 12,
    borderWidth: 1.5,
  },
  spikeCard: { gap: spacing.md },
  rowButtons: { flexDirection: 'row', gap: spacing.md },
  flex: { flex: 1 },
  sheetBody: { gap: spacing.lg, paddingBottom: spacing.md },
  badgeRow: { flexDirection: 'row', flexWrap: 'wrap', gap: spacing.sm },
  modalText: { marginBottom: spacing.lg },
  note: { textAlign: 'center' },
});
