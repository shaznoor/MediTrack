import { useRouter } from 'expo-router';
import React, { useState } from 'react';
import { RefreshControl, ScrollView, StyleSheet, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { spacing } from '@meditrack/ui-tokens';
import type { UUID } from '@meditrack/types';

import {
  Button,
  ConfirmDialog,
  IconButton,
  InfoTile,
  ListGroup,
  ListRow,
  ScreenHeader,
  SectionHeader,
  Text,
  useToast,
} from '../../components/ui';
import { syncNow } from '../../data/repositories';
import { FORM_LABELS, formatStrength, ROUTE_LABELS } from '../../domain/medication';
import { formatDate, formatDateTime } from '../../lib/date';
import { useTheme } from '../../theme/useTheme';
import { useSchedule } from '../schedules/hooks';
import { useSavedToast } from '../sync/hooks';
import { SyncNotices } from '../sync/SyncNotices';
import { ScheduleSection } from '../schedules/ScheduleSection';
import {
  isMedicationMissing,
  medicationErrorMessage,
  useDeleteMedication,
  useMedication,
  useSetMedicationActive,
} from './hooks';
import { MedicationIcon } from './MedicationIcon';
import { MedicationLoadState } from './MedicationLoadState';
import { MedicationStatusBadge } from './MedicationStatusBadge';
import { Notice } from './Notice';

export function MedicationDetailScreen({ id }: { id: UUID }) {
  const theme = useTheme();
  const insets = useSafeAreaInsets();
  const router = useRouter();
  const toast = useToast();
  const saved = useSavedToast();
  const query = useMedication(id);
  const schedule = useSchedule(id).data;
  const setActive = useSetMedicationActive();
  const remove = useDeleteMedication();
  const [confirm, setConfirm] = useState<'archive' | 'delete' | null>(null);
  const [refreshing, setRefreshing] = useState(false);

  const m = query.data;
  // Once it's gone, its saved details must not look current. Other errors keep them, with a warning.
  if (!m || isMedicationMissing(query.error)) return <MedicationLoadState title="Medication" query={query} />;

  const busy = setActive.isPending || remove.isPending;
  const onError = (e: Error) => {
    setConfirm(null);
    toast(medicationErrorMessage(e), 'error');
  };
  const changeActive = (active: boolean) =>
    setActive.mutate(
      { medication: m, active },
      {
        onSuccess: () => {
          setConfirm(null);
          saved(active ? 'Medication restored.' : 'Medication archived.');
        },
        onError,
      },
    );
  const deleteIt = () =>
    remove.mutate(m, {
      onSuccess: () => {
        setConfirm(null);
        saved('Medication deleted.');
        router.dismissTo('/(tabs)/medications');
      },
      onError,
    });

  const strength = formatStrength(m);
  const kind = [m.form && FORM_LABELS[m.form], m.route && ROUTE_LABELS[m.route]]
    .filter(Boolean)
    .join(' · ');

  return (
    <View style={[styles.flex, { backgroundColor: theme.colors.background }]}>
      <ScreenHeader onBack={() => router.back()} />
      <ScrollView
        contentContainerStyle={[styles.body, { paddingBottom: insets.bottom + spacing['2xl'] }]}
        refreshControl={
          <RefreshControl
            refreshing={refreshing}
            onRefresh={() => {
              setRefreshing(true);
              void syncNow()
                .then(() => query.refetch())
                .finally(() => setRefreshing(false));
            }}
          />
        }
      >
        {query.error ? (
          <Notice title="This may be out of date">
            <Text variant="caption" color="secondary">
              {medicationErrorMessage(query.error)}
            </Text>
          </Notice>
        ) : null}
        <SyncNotices medicationId={m.id} />
        <MedicationIcon form={m.form} size="lg" />
        <View style={styles.heading}>
          <View style={styles.flex}>
            <Text variant="display" accessibilityRole="header">
              {m.name}
            </Text>
            {m.genericName ? <Text color="secondary">Generic name: {m.genericName}</Text> : null}
            {kind ? <Text color="secondary">{kind}</Text> : null}
          </View>
          <IconButton
            icon="edit"
            label="Edit medication"
            disabled={busy}
            onPress={() =>
              router.push({ pathname: '/medication/edit/[id]', params: { id: m.id } })
            }
          />
        </View>
        <MedicationStatusBadge medication={m} />
        {strength || schedule ? (
          <View style={styles.tiles}>
            {strength ? (
              <InfoTile icon="pill" tone="rose" value={strength} label="Strength" />
            ) : null}
            {schedule ? (
              <InfoTile
                icon="time"
                tone="blue"
                value={`${schedule.slots.length} ${schedule.slots.length === 1 ? 'time' : 'times'}`}
                label={schedule.frequencyType === 'daily' ? 'A day' : 'On dose days'}
              />
            ) : null}
          </View>
        ) : null}

        <ScheduleSection medication={m} />

        <SectionHeader title="Details" />
        <ListGroup>
          <ListRow label="Start date" value={m.startDate && formatDate(m.startDate)} />
          <ListRow label="End date" value={m.endDate && formatDate(m.endDate)} />
          <ListRow stacked label="Instructions" value={m.instructions} />
          <ListRow stacked label="Notes" value={m.notes} />
        </ListGroup>
        <Text variant="caption" color="secondary">
          Last updated {formatDateTime(m.updatedAt)}
        </Text>

        {m.isActive ? (
          <Button
            title="Archive medication"
            variant="secondary"
            disabled={busy}
            onPress={() => setConfirm('archive')}
          />
        ) : (
          <Button
            title="Restore medication"
            variant="secondary"
            disabled={busy}
            loading={setActive.isPending}
            onPress={() => changeActive(true)}
          />
        )}
        <Button
          title="Delete medication"
          variant="dangerGhost"
          disabled={busy}
          onPress={() => setConfirm('delete')}
        />
      </ScrollView>
      <ConfirmDialog
        visible={confirm === 'archive'}
        title="Archive this medication?"
        message="It moves out of your active list. Its details are kept, any schedule is paused, and you can restore it at any time."
        confirmLabel="Archive"
        busy={setActive.isPending}
        onConfirm={() => changeActive(false)}
        onCancel={() => setConfirm(null)}
      />
      <ConfirmDialog
        visible={confirm === 'delete'}
        title="Delete this medication?"
        message="It disappears from your lists along with its schedule, and you can’t restore it in the app. If you’ve just stopped taking it, archive it instead."
        confirmLabel="Delete"
        destructive
        busy={remove.isPending}
        onConfirm={deleteIt}
        onCancel={() => setConfirm(null)}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  flex: { flex: 1 },
  body: { paddingHorizontal: spacing.xl, gap: spacing.md },
  heading: { flexDirection: 'row', alignItems: 'flex-start', gap: spacing.md },
  tiles: { flexDirection: 'row', gap: spacing.md },
});
