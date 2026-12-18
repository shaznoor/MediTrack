import { useRouter } from 'expo-router';
import React, { useState } from 'react';
import { StyleSheet, View } from 'react-native';

import type { Medication, ScheduleWithSlots } from '@meditrack/types';
import { spacing } from '@meditrack/ui-tokens';

import {
  Badge,
  Button,
  Card,
  ConfirmDialog,
  ListGroup,
  SectionHeader,
  Skeleton,
  Text,
  useToast,
} from '../../components/ui';
import {
  describeRecurrence,
  effectiveTimezone,
  nextOccurrences,
  overlapsMedication,
  type ScheduledOccurrence,
} from '../../domain/schedule';
import { localDateOf, localTimeOf } from '../../domain/timezone';
import { formatDate, formatWeekday } from '../../lib/date';
import { useSavedToast } from '../sync/hooks';
import { ReminderStatus } from '../reminders/ReminderStatus';
import {
  scheduleErrorMessage,
  useDeleteSchedule,
  useNow,
  useSchedule,
  useSetScheduleActive,
  useZones,
} from './hooks';

/** The schedule part of the medication details: what is planned, and changing it. */
export function ScheduleSection({ medication }: { medication: Medication }) {
  const router = useRouter();
  const query = useSchedule(medication.id);
  const open = () =>
    router.push({ pathname: '/medication/schedule/[id]', params: { id: medication.id } });

  return (
    <View style={styles.section}>
      <SectionHeader
        title="Schedule"
        right={
          query.data ? (
            <Badge
              label={query.data.isActive ? 'On' : 'Paused'}
              tone={query.data.isActive ? 'success' : 'neutral'}
            />
          ) : null
        }
      />
      {query.error ? (
        <Card style={styles.card}>
          <Text color="danger">{scheduleErrorMessage(query.error)}</Text>
          <Button title="Try again" variant="secondary" onPress={() => void query.refetch()} />
        </Card>
      ) : null}
      {query.data ? (
        <Plan medication={medication} schedule={query.data} onEdit={open} />
      ) : query.data === null ? (
        <Card style={styles.card}>
          <Text color="secondary">
            {medication.isActive
              ? 'No schedule yet.'
              : 'No schedule. Restore this medication to add one.'}
          </Text>
          {medication.isActive ? <Button title="Add schedule" onPress={open} /> : null}
        </Card>
      ) : query.error ? null : (
        <View accessibilityLabel="Loading schedule">
          <Skeleton height={72} radius={20} />
        </View>
      )}
    </View>
  );
}

function Plan({
  medication,
  schedule,
  onEdit,
}: {
  medication: Medication;
  schedule: ScheduleWithSlots;
  onEdit: () => void;
}) {
  const toast = useToast();
  const saved = useSavedToast();
  const zones = useZones();
  const now = useNow();
  const setActive = useSetScheduleActive();
  const remove = useDeleteSchedule();
  const [confirm, setConfirm] = useState(false);

  const timezone = effectiveTimezone(schedule.timezoneMode, zones);
  const next = nextOccurrences({ schedule, medication, zones }, now, 3);
  const busy = setActive.isPending || remove.isPending;
  const onError = (e: Error) => {
    setConfirm(false);
    toast(scheduleErrorMessage(e), 'error');
  };
  const dates =
    schedule.startDate === schedule.endDate
      ? `On ${formatDate(schedule.startDate)}`
      : `From ${formatDate(schedule.startDate)}${schedule.endDate ? ` to ${formatDate(schedule.endDate)}` : ''}`;

  return (
    <>
      <ListGroup>
        {schedule.slots.map((s) => (
          <View key={s.id} style={styles.slot}>
            <Text variant="bodyStrong" color="brand">
              {s.localTime}
            </Text>
            {s.label ? (
              <Text color="secondary" style={styles.slotLabel}>
                {s.label}
              </Text>
            ) : null}
          </View>
        ))}
        <View>
          <Text variant="bodyMedium">{describeRecurrence(schedule)}</Text>
          <Text variant="caption" color="secondary">
            {`${dates} · ${schedule.timezoneMode === 'home' ? 'Home time' : 'Local time'} (${timezone})`}
          </Text>
        </View>
      </ListGroup>

      <Card style={styles.card}>
        {schedule.isActive ? (
          next.length > 0 ? (
            <View>
              <Text variant="label" color="secondary">
                Next times
              </Text>
              {next.map((o) => (
                <Text key={o.occurrenceId}>{describeOccurrence(o)}</Text>
              ))}
            </View>
          ) : (
            <Text color="secondary">
              {overlapsMedication(schedule, medication)
                ? 'No upcoming times.'
                : 'No upcoming times: the medication’s own start and end dates leave out these days.'}
            </Text>
          )
        ) : (
          <Text color="secondary">
            {medication.isActive
              ? 'Paused: nothing is planned until you resume it.'
              : 'Paused because the medication is archived.'}
          </Text>
        )}
        {schedule.isActive ? <ReminderStatus /> : null}
      </Card>

      <Button title="Edit schedule" variant="secondary" disabled={busy} onPress={onEdit} />
      {medication.isActive ? (
        <Button
          title={schedule.isActive ? 'Pause schedule' : 'Resume schedule'}
          variant="secondary"
          disabled={busy}
          loading={setActive.isPending}
          onPress={() =>
            setActive.mutate(
              { schedule, active: !schedule.isActive },
              {
                onSuccess: (s) =>
                  saved(s.isActive ? 'Schedule resumed.' : 'Schedule paused.'),
                onError,
              },
            )
          }
        />
      ) : null}
      <Button
        title="Delete schedule"
        variant="dangerGhost"
        disabled={busy}
        onPress={() => setConfirm(true)}
      />
      <ConfirmDialog
        visible={confirm}
        title="Delete this schedule?"
        message="The medication stays. You can’t restore the schedule in the app. To stop it for a while, pause it instead."
        confirmLabel="Delete"
        destructive
        busy={remove.isPending}
        onConfirm={() =>
          remove.mutate(schedule, { onSuccess: () => saved('Schedule deleted.'), onError })
        }
        onCancel={() => setConfirm(false)}
      />
    </>
  );
}

/** "Tue 16 Dec 2026, 09:00", plus the real time when a clock change moved it. */
function describeOccurrence(o: ScheduledOccurrence): string {
  const planned = `${formatWeekday(o.scheduledLocalDate)}, ${o.scheduledLocalTime}`;
  if (!o.shiftedByClockChange) return planned;
  const at = Date.parse(o.scheduledAt);
  const date = localDateOf(at, o.timezone);
  const time = localTimeOf(at, o.timezone);
  return `${planned} (clocks change: ${date === o.scheduledLocalDate ? time : `${formatWeekday(date)}, ${time}`})`;
}

const styles = StyleSheet.create({
  section: { gap: spacing.md },
  card: { gap: spacing.md },
  slot: { flexDirection: 'row', alignItems: 'center', gap: spacing.lg },
  slotLabel: { flex: 1, textAlign: 'right' },
});
