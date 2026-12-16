import { useRouter } from 'expo-router';
import React, { useState } from 'react';
import { RefreshControl, ScrollView, StyleSheet, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { spacing } from '@meditrack/ui-tokens';
import type { UUID } from '@meditrack/types';

import { Button, Card, ConfirmDialog, ScreenHeader, Text, useToast } from '../../components/ui';
import { FORM_LABELS, formatStrength, ROUTE_LABELS } from '../../domain/medication';
import { formatDate, formatDateTime } from '../../lib/date';
import { useTheme } from '../../theme/useTheme';
import { ScheduleSection } from '../schedules/ScheduleSection';
import {
  isMedicationMissing,
  medicationErrorMessage,
  useDeleteMedication,
  useMedication,
  useSetMedicationActive,
} from './hooks';
import { MedicationLoadState } from './MedicationLoadState';
import { MedicationStatusBadge } from './MedicationStatusBadge';
import { Notice } from './Notice';

function Detail({ label, value }: { label: string; value: string | null }) {
  return (
    <View style={styles.detail}>
      <Text variant="caption" color="secondary">
        {label}
      </Text>
      <Text color={value ? 'primary' : 'secondary'}>{value ?? 'Not specified'}</Text>
    </View>
  );
}

export function MedicationDetailScreen({ id }: { id: UUID }) {
  const theme = useTheme();
  const insets = useSafeAreaInsets();
  const router = useRouter();
  const toast = useToast();
  const query = useMedication(id);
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
          toast(active ? 'Medication restored.' : 'Medication archived.', 'success');
        },
        onError,
      },
    );
  const deleteIt = () =>
    remove.mutate(m, {
      onSuccess: () => {
        setConfirm(null);
        toast('Medication deleted.', 'success');
        router.dismissTo('/(tabs)/medications');
      },
      onError,
    });

  return (
    <View style={[styles.flex, { backgroundColor: theme.colors.background }]}>
      <ScreenHeader title="Medication" onBack={() => router.back()} />
      <ScrollView
        contentContainerStyle={[styles.body, { paddingBottom: insets.bottom + spacing['2xl'] }]}
        refreshControl={
          <RefreshControl
            refreshing={refreshing}
            onRefresh={() => {
              setRefreshing(true);
              void query.refetch().finally(() => setRefreshing(false));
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
        <View style={styles.heading}>
          <Text variant="title">{m.name}</Text>
          {m.genericName ? <Text color="secondary">Generic name: {m.genericName}</Text> : null}
          <MedicationStatusBadge medication={m} />
        </View>
        <Card style={styles.card}>
          <Detail label="Strength" value={formatStrength(m)} />
          <Detail label="Dosage form" value={m.form && FORM_LABELS[m.form]} />
          <Detail label="How it’s taken" value={m.route && ROUTE_LABELS[m.route]} />
          <Detail label="Start date" value={m.startDate && formatDate(m.startDate)} />
          <Detail label="End date" value={m.endDate && formatDate(m.endDate)} />
        </Card>
        <Card style={styles.card}>
          <Detail label="Instructions" value={m.instructions} />
          <Detail label="Notes" value={m.notes} />
        </Card>
        <ScheduleSection medication={m} />
        <Text variant="caption" color="secondary">
          Last updated {formatDateTime(m.updatedAt)}
        </Text>
        <Button
          title="Edit medication"
          disabled={busy}
          onPress={() => router.push({ pathname: '/medication/edit/[id]', params: { id: m.id } })}
        />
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
          variant="ghost"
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
  heading: { gap: spacing.xs },
  card: { gap: spacing.md },
  detail: { gap: 2 },
});
