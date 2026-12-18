import { useRouter } from 'expo-router';
import React, { useMemo, useState } from 'react';
import { FlatList, Pressable, RefreshControl, StyleSheet, View } from 'react-native';

import { spacing } from '@meditrack/ui-tokens';

import {
  IconButton,
  EmptyState,
  ErrorState,
  Input,
  ScreenHeader,
  SegmentedControl,
  Skeleton,
  Text,
} from '../../components/ui';
import { syncNow } from '../../data/repositories';
import {
  FORM_LABELS,
  formatStrength,
  medicationStatus,
  selectMedications,
  type MedicationFilter,
  type MedicationSort,
} from '../../domain/medication';
import { todayIso } from '../../lib/date';
import { useTheme } from '../../theme/useTheme';
import { medicationErrorMessage, useMedications } from './hooks';
import { SyncNotices } from '../sync/SyncNotices';
import { MedicationCard } from './MedicationCard';
import { MedicationStatusBadge } from './MedicationStatusBadge';
import { Notice } from './Notice';

const FILTERS = [
  { value: 'active', label: 'Active' },
  { value: 'archived', label: 'Archived' },
] as const;

export function MedicationListScreen() {
  const theme = useTheme();
  const router = useRouter();
  const query = useMedications();
  const [filter, setFilter] = useState<MedicationFilter>('active');
  const [sort, setSort] = useState<MedicationSort>('name');
  const [search, setSearch] = useState('');
  const [refreshing, setRefreshing] = useState(false);

  const all = query.data;
  const visible = useMemo(
    () => selectMedications(all ?? [], { filter, sort, search }),
    [all, filter, sort, search],
  );

  const empty = !all ? (
    query.error ? (
      <ErrorState
        title="Couldn’t load your medications"
        message={medicationErrorMessage(query.error)}
        onRetry={() => void query.refetch()}
      />
    ) : (
      <View style={styles.skeletons} accessibilityLabel="Loading medications">
        {[0, 1, 2].map((i) => (
          <Skeleton key={i} height={84} radius={20} />
        ))}
      </View>
    )
  ) : search.trim() ? (
    <EmptyState
      icon="pill"
      title="No matches"
      message={`Nothing in your ${filter} medications matches that search.`}
      actionLabel="Clear search"
      onAction={() => setSearch('')}
    />
  ) : filter === 'archived' ? (
    <EmptyState
      icon="pill"
      title="Nothing archived"
      message="Medications you archive are kept here, and you can restore them."
    />
  ) : (
    <EmptyState
      icon="pill"
      title="No active medications"
      message="Add a medication to keep its details in one place."
      actionLabel="Add medication"
      onAction={() => router.push('/medication/new')}
    />
  );

  return (
    <View style={[styles.flex, { backgroundColor: theme.colors.background }]}>
      <ScreenHeader
        title="Medications"
        right={
          <IconButton icon="settings" label="Settings" onPress={() => router.push('/settings')} />
        }
      />
      <FlatList
        data={visible}
        keyExtractor={(m) => m.id}
        contentContainerStyle={styles.body}
        keyboardShouldPersistTaps="handled"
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
        ListHeaderComponent={
          <View style={styles.controls}>
            <SyncNotices />
            {all && query.error ? (
              <Notice title="This list may be out of date">
                <Text variant="caption" color="secondary">
                  {medicationErrorMessage(query.error)}
                </Text>
              </Notice>
            ) : null}
            {all && all.length > 0 ? (
              <>
                <Input
                  accessibilityLabel="Search medications by name"
                  placeholder="Search by name"
                  value={search}
                  onChangeText={setSearch}
                  autoCorrect={false}
                  returnKeyType="search"
                />
                <SegmentedControl
                  label="Show"
                  options={FILTERS}
                  value={filter}
                  onChange={setFilter}
                />
                <Pressable
                  onPress={() => setSort(sort === 'name' ? 'updated' : 'name')}
                  accessibilityRole="button"
                  accessibilityHint="Changes the sort order"
                  style={styles.sort}
                >
                  <Text variant="label" color="brand">
                    Sorted by: {sort === 'name' ? 'Name (A–Z)' : 'Recently updated'}
                  </Text>
                </Pressable>
              </>
            ) : null}
          </View>
        }
        ListEmptyComponent={empty}
        renderItem={({ item }) => {
          const strength = formatStrength(item);
          return (
            <MedicationCard
              form={item.form}
              overline={item.form && FORM_LABELS[item.form]}
              title={strength ? `${item.name}, ${strength}` : item.name}
              onPress={() => router.push({ pathname: '/medication/[id]', params: { id: item.id } })}
            >
              {/* The Active and Archived lists already say the ordinary case. */}
              {['upcoming', 'ended'].includes(medicationStatus(item, todayIso())) ? (
                <MedicationStatusBadge medication={item} />
              ) : null}
            </MedicationCard>
          );
        }}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  flex: { flex: 1 },
  body: { paddingHorizontal: spacing.xl, paddingBottom: spacing['3xl'], gap: spacing.md },
  controls: { gap: spacing.md },
  sort: { minHeight: 44, justifyContent: 'center', alignSelf: 'flex-start' },
  skeletons: { gap: spacing.md },
});
