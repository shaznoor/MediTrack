import { useQueryClient } from '@tanstack/react-query';
import { useRouter } from 'expo-router';
import React, { useState } from 'react';
import { StyleSheet, View } from 'react-native';

import { spacing } from '@meditrack/ui-tokens';
import { ianaTimezoneSchema } from '@meditrack/validation';

import { Button, ConfirmDialog, FormScreen, Input, Text, useToast } from '../../components/ui';
import { AuthServiceError } from '../auth/auth-service';
import { saveProfile } from '../auth/save-profile';
import { activeSchedulesKey, useActiveSchedules } from '../schedules/hooks';
import { getDeviceTimezone } from '../../lib/date';
import { useAuthStore } from '../../stores/auth-store';

/** "A", "A and B", "A, B and C". */
const listOf = (names: string[]) =>
  names.length < 2 ? (names[0] ?? '') : `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`;

/**
 * Changing the home time zone. Schedules that follow it move their future
 * reminders, so the change is confirmed first, naming them. The reminders
 * themselves are re-planned by the existing reconciliation; nothing already
 * recorded changes.
 */
export function EditHomeTimezoneScreen() {
  const router = useRouter();
  const toast = useToast();
  const queryClient = useQueryClient();
  const userId = useAuthStore((s) => s.user?.id);
  const saved = useAuthStore((s) => s.profile?.homeTimezone) ?? '';
  const device = getDeviceTimezone();
  const schedules = useActiveSchedules();

  const [zone, setZone] = useState(saved);
  const [error, setError] = useState<string | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [confirming, setConfirming] = useState(false);
  const [saving, setSaving] = useState(false);

  const moving = [
    ...new Set(
      (schedules.data ?? []).filter((s) => s.schedule.isActive && s.schedule.timezoneMode === 'home').map((s) => s.medication.name),
    ),
  ];
  const next = zone.trim();

  const check = () => {
    const parsed = ianaTimezoneSchema.safeParse(next);
    if (!parsed.success) {
      setError(parsed.error.issues[0]?.message ?? 'Enter a valid time zone.');
      return;
    }
    setError(null);
    if (next === saved) {
      router.back();
      return;
    }
    setConfirming(true);
  };

  const save = async () => {
    setSaving(true);
    setProblem(null);
    try {
      await saveProfile({ homeTimezone: next });
      // Today, History and reminders work their times out again from the new zone.
      await queryClient.invalidateQueries({ queryKey: activeSchedulesKey(userId) });
      toast('Home time zone saved.', 'success');
      router.back();
    } catch (e) {
      setConfirming(false);
      setProblem(e instanceof AuthServiceError ? e.message : 'Something went wrong. Please try again.');
      if (e instanceof AuthServiceError && e.kind === 'stale') {
        setZone(useAuthStore.getState().profile?.homeTimezone ?? next);
      }
    } finally {
      setSaving(false);
    }
  };

  return (
    <FormScreen
      title="Home time zone"
      saveLabel="Save"
      saving={saving}
      isDirty={next !== saved}
      problem={problem}
      onSave={check}
      onClose={() => router.back()}
    >
      <Input
        label="Home time zone"
        accessibilityLabel="Home time zone"
        value={zone}
        onChangeText={(v) => {
          setZone(v);
          setError(null);
        }}
        editable={!saving}
        autoCapitalize="none"
        autoCorrect={false}
        placeholder="Asia/Kolkata"
        hint="A time zone name such as Asia/Kolkata or Europe/London."
        error={error ?? undefined}
      />
      {device !== next ? (
        <Button
          title={`Use this phone’s time zone (${device})`}
          variant="secondary"
          disabled={saving}
          onPress={() => {
            setZone(device);
            setError(null);
          }}
        />
      ) : null}
      <View style={styles.note}>
        <Text variant="caption" color="secondary">
          Schedules set to follow your home time zone keep their times in this zone, wherever you
          are. Doses already recorded keep their date and time.
        </Text>
      </View>

      <ConfirmDialog
        visible={confirming}
        title="Change your home time zone?"
        message={
          moving.length > 0
            ? `Reminders for ${listOf(moving)} follow your home time zone. They will move to match ${next}. Doses already recorded don’t change.`
            : `None of your current schedules follow your home time zone, so no reminders move. Doses already recorded don’t change.`
        }
        confirmLabel="Change"
        cancelLabel="Keep the current one"
        busy={saving}
        onConfirm={() => void save()}
        onCancel={() => setConfirming(false)}
      />
    </FormScreen>
  );
}

const styles = StyleSheet.create({ note: { gap: spacing.sm } });
