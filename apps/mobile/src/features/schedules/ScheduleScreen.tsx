import * as Crypto from 'expo-crypto';
import { useRouter } from 'expo-router';
import React, { useState } from 'react';
import { View } from 'react-native';

import type { Medication, ScheduleWithSlots, UUID } from '@meditrack/types';
import type { ScheduleInput } from '@meditrack/validation';

import {
  Button,
  ErrorState,
  LoadingIndicator,
  ScreenHeader,
  Text,
} from '../../components/ui';
import { ScheduleError } from '../../data/schedule-repository';
import {
  assignSlots,
  effectiveTimezone,
  emptyScheduleForm,
  toScheduleForm,
} from '../../domain/schedule';
import { localDateOf } from '../../domain/timezone';
import { useAuthStore } from '../../stores/auth-store';
import { useTheme } from '../../theme/useTheme';
import { useMedication } from '../medications/hooks';
import { MedicationLoadState } from '../medications/MedicationLoadState';
import { Notice } from '../medications/Notice';
import { useSavedToast } from '../sync/hooks';
import { scheduleErrorMessage, useSaveSchedule, useSchedule, useZones } from './hooks';
import { ScheduleForm } from './ScheduleForm';

/** Adds a schedule to a medication, or edits the one it has. */
export function ScheduleScreen({ medicationId }: { medicationId: UUID }) {
  const theme = useTheme();
  const router = useRouter();
  const medication = useMedication(medicationId);
  const schedule = useSchedule(medicationId);

  if (!medication.data) return <MedicationLoadState title="Schedule" query={medication} />;
  if (schedule.data === undefined) {
    return (
      <View style={{ flex: 1, backgroundColor: theme.colors.background }}>
        <ScreenHeader title="Schedule" onBack={() => router.back()} />
        {schedule.error ? (
          <ErrorState
            title="Couldn’t load this schedule"
            message={scheduleErrorMessage(schedule.error)}
            onRetry={() => void schedule.refetch()}
          />
        ) : (
          <LoadingIndicator label="Loading schedule…" />
        )}
      </View>
    );
  }
  return <Editor medication={medication.data} initial={schedule.data} />;
}

function Editor({
  medication,
  initial,
}: {
  medication: Medication;
  initial: ScheduleWithSlots | null;
}) {
  const router = useRouter();
  const saved = useSavedToast();
  const zones = useZones();
  const defaultMode = useAuthStore((s) => s.profile?.timezoneMode) ?? 'home';
  const save = useSaveSchedule();
  // One id for the whole visit, so saving again after a lost reply can't add a second schedule.
  const [newId] = useState(() => Crypto.randomUUID());
  // The version being edited. It moves forward only when the user decides what
  // to do about a conflict, never because of a background refresh.
  const [base, setBase] = useState(initial);
  const [title] = useState(initial ? 'Edit schedule' : 'Add schedule');
  const [formKey, setFormKey] = useState(0);
  const [defaults, setDefaults] = useState(() =>
    initial
      ? toScheduleForm(initial)
      : emptyScheduleForm(
          defaultMode,
          localDateOf(Date.now(), effectiveTimezone(defaultMode, zones)),
        ),
  );

  const conflict =
    save.error instanceof ScheduleError && save.error.kind === 'conflict'
      ? save.error.current
      : null;

  const resolve = (latest: ScheduleWithSlots, loadLatest: boolean) => {
    setBase(latest);
    if (loadLatest) {
      setDefaults(toScheduleForm(latest));
      setFormKey((k) => k + 1);
    }
    save.reset();
  };

  const onSave = (input: ScheduleInput) => {
    if (conflict) return;
    save.mutate(
      {
        id: base?.id ?? newId,
        medicationId: medication.id,
        expectedVersion: base?.version ?? null,
        input,
        slots: assignSlots(base?.slots ?? [], input.slots, () => Crypto.randomUUID()),
        timezone: effectiveTimezone(input.timezoneMode, zones),
      },
      {
        onSuccess: () => {
          saved('Schedule saved.');
          router.back();
        },
      },
    );
  };

  return (
    <ScheduleForm
      key={formKey}
      title={title}
      medicationName={medication.name}
      defaultValues={defaults}
      zones={zones}
      saving={save.isPending}
      error={
        conflict
          ? 'Not saved. Choose which version to keep at the top of this page.'
          : save.error && scheduleErrorMessage(save.error)
      }
      banner={
        conflict ? (
          <Notice title="Changed somewhere else">
            <Text variant="caption" color="secondary">
              This medication’s schedule was saved somewhere else after you opened it. Nothing has
              been overwritten.
            </Text>
            <Button title="Load the latest version" onPress={() => resolve(conflict, true)} />
            <Button
              title="Keep what I entered"
              variant="secondary"
              onPress={() => resolve(conflict, false)}
            />
            <Text variant="caption" color="secondary">
              If you keep what you entered, check it and press Save schedule again to replace the
              newer version.
            </Text>
          </Notice>
        ) : null
      }
      onSave={onSave}
      onClose={() => router.back()}
    />
  );
}
