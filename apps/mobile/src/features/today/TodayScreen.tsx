import { useRouter } from 'expo-router';
import React, { useMemo, useState } from 'react';
import { RefreshControl, StyleSheet, View } from 'react-native';

import type { ISODate } from '@meditrack/types';
import { spacing } from '@meditrack/ui-tokens';

import {
  Avatar,
  EmptyState,
  ErrorState,
  Icon,
  IconButton,
  ScrollScreen,
  SectionHeader,
  Skeleton,
  Text,
} from '../../components/ui';
import { syncNow } from '../../data/repositories';
import { addDays, planDay, type PlannedDose } from '../../domain/day-plan';
import { FORM_LABELS, formatStrength } from '../../domain/medication';
import { localDateOf } from '../../domain/timezone';
import { formatDay } from '../../lib/date';
import { useAuthStore } from '../../stores/auth-store';
import { useTheme } from '../../theme/useTheme';
import { useMedications } from '../medications/hooks';
import { MedicationCard } from '../medications/MedicationCard';
import { Notice } from '../medications/Notice';
import { scheduleErrorMessage, useActiveSchedules, useNow, useZones } from '../schedules/hooks';
import { SyncNotices } from '../sync/SyncNotices';
import { DayStrip } from './DayStrip';

const DAYS_AHEAD = 14;

/** What is scheduled on a chosen day. Read-only: nothing here records a dose. */
export function TodayScreen() {
  const router = useRouter();
  const zones = useZones();
  const today = localDateOf(useNow(), zones.device);
  const [picked, setPicked] = useState<ISODate | null>(null);
  const [refreshing, setRefreshing] = useState(false);
  const name = useAuthStore((s) => s.profile?.displayName)?.trim();

  const schedules = useActiveSchedules();
  const medications = useMedications();

  // Left open past midnight, the list moves on to the new day.
  const day = picked && picked >= today ? picked : today;
  const days = useMemo(
    () => Array.from({ length: DAYS_AHEAD }, (_, i) => addDays(today, i)),
    [today],
  );
  const { home, device } = zones;
  const plan = useMemo(
    () => schedules.data && planDay(schedules.data, { home, device }, day),
    [schedules.data, home, device, day],
  );
  const details = useMemo(
    () => new Map(medications.data?.map((m) => [m.id, m])),
    [medications.data],
  );

  const refresh = () => {
    setRefreshing(true);
    void syncNow()
      .then(() => Promise.all([schedules.refetch(), medications.refetch()]))
      .finally(() => setRefreshing(false));
  };
  const dayName = day === today ? `Today, ${formatDay(day)}` : formatDay(day, true);

  return (
    <ScrollScreen
      inTabs
      title={name ? `Hey, ${name}` : 'Hello'}
      leading={name ? <Avatar name={name} /> : undefined}
      right={<IconButton icon="settings" label="Settings" onPress={() => router.push('/settings')} />}
      refreshControl={<RefreshControl refreshing={refreshing} onRefresh={refresh} />}
    >
      <View style={styles.page}>
        <View style={[styles.inset, styles.list]}>
          <SyncNotices />
          <SectionHeader title={dayName} />
        </View>
        <DayStrip days={days} selected={day} onSelect={setPicked} />

        <View style={[styles.inset, styles.list]}>
          <SectionHeader title="Scheduled" />
          {plan && schedules.error ? (
            <Notice title="This may be out of date">
              <Text variant="caption" color="secondary">
                {scheduleErrorMessage(schedules.error)}
              </Text>
            </Notice>
          ) : null}
          {plan && plan.failed > 0 ? (
            <Notice title="Some times may be missing">
              <Text variant="caption" color="secondary">
                A schedule couldn’t be worked out. Open your medications to check it.
              </Text>
            </Notice>
          ) : null}
          {plan ? (
            plan.doses.length > 0 ? (
              plan.doses.map((dose) => {
                const m = details.get(dose.medicationId);
                const strength = m && formatStrength(m);
                return (
                  <MedicationCard
                    key={dose.occurrenceId}
                    form={m?.form ?? null}
                    overline={dose.label ?? (m?.form ? FORM_LABELS[m.form] : null)}
                    title={strength ? `${dose.name}, ${strength}` : dose.name}
                    onPress={() =>
                      router.push({
                        pathname: '/medication/[id]',
                        params: { id: dose.medicationId },
                      })
                    }
                  >
                    <DoseTime dose={dose} />
                  </MedicationCard>
                );
              })
            ) : plan.failed > 0 ? null : medications.data?.length === 0 ? (
              <EmptyState
                icon="pill"
                title="Add your first medication"
                message="Give it a schedule, and its times appear here."
                actionLabel="Add medication"
                onAction={() => router.push('/medication/new')}
              />
            ) : (
              <EmptyState
                icon="calendar"
                title="Nothing scheduled"
                message={
                  schedules.data?.length === 0
                    ? 'Open a medication to give it a schedule.'
                    : 'No times are planned for this day.'
                }
              />
            )
          ) : schedules.error ? (
            <ErrorState
              title="Couldn’t load your schedule"
              message={scheduleErrorMessage(schedules.error)}
              onRetry={() => void schedules.refetch()}
            />
          ) : (
            <View style={styles.list} accessibilityLabel="Loading schedule">
              {[0, 1, 2].map((i) => (
                <Skeleton key={i} height={84} radius={20} />
              ))}
            </View>
          )}
        </View>
      </View>
    </ScrollScreen>
  );
}

function DoseTime({ dose }: { dose: PlannedDose }) {
  const theme = useTheme();
  return (
    <View style={styles.time}>
      <Icon name="time" size={16} color={theme.colors.textPrimary} />
      <Text variant="label">{dose.time}</Text>
      {dose.plannedTime ? (
        <Text variant="caption" color="secondary">
          {`set as ${dose.plannedTime}`}
        </Text>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  page: { gap: spacing.md, paddingBottom: spacing['3xl'] },
  inset: { paddingHorizontal: spacing.xl },
  list: { gap: spacing.md },
  time: { flexDirection: 'row', alignItems: 'center', gap: spacing.xs },
});
