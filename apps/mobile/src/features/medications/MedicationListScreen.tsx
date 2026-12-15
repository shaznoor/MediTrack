import { useRouter } from 'expo-router';
import React, { useMemo, useState } from 'react';
import { FlatList, Pressable, RefreshControl, StyleSheet, View } from 'react-native';

import { spacing } from '@meditrack/ui-tokens';
import type { Medication } from '@meditrack/types';

import {
  Avatar,
  Button,
  Card,
  EmptyState,
  ErrorState,
  Icon,
  Input,
  ScreenHeader,
  SegmentedControl,
  Skeleton,
  Text,
} from '../../components/ui';
import {
  medicationSummary,
  selectMedications,
  type MedicationFilter,
  type MedicationSort,
} from '../../domain/medication';
import { useTheme } from '../../theme/useTheme';
import { medicationErrorMessage, useMedications } from './hooks';
import { MedicationStatusBadge } from './MedicationStatusBadge';
import { Notice } from './Notice';

const FILTERS = [
  { value: 'active', label: 'Active' },
  { value: 'archived', label: 'Archived' },
] as const;

function MedicationCard({ medication, onPress }: { medication: Medication; onPress: () => void }) {
  const theme = useTheme();
  const summary = medicationSummary(medication);
  return (
    <Pressable onPress={onPress} accessibilityRole="button" accessibilityHint="Opens details">
      <Card style={styles.card}>
        <Avatar name={medication.name} />
        <View style={styles.text}>
          <Text variant="bodyMedium">{medication.name}</Text>
          {summary ? (
            <Text variant="caption" color="secondary">
              {summary}
            </Text>
          ) : null}
          <MedicationStatusBadge medication={medication} />
        </View>
        <Icon name="chevron-forward" size={20} color={theme.colors.textSecondary} />
      </Card>
    </Pressable>
  );
}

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
          <Skeleton key={i} height={92} />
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
    />
  );

  return (
    <View style={[styles.flex, { backgroundColor: theme.colors.background }]}>
      <ScreenHeader title="Medications" />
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
              void query.refetch().finally(() => setRefreshing(false));
            }}
          />
        }
        ListHeaderComponent={
          <View style={styles.controls}>
            <Button title="Add medication" onPress={() => router.push('/medication/new')} />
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
        renderItem={({ item }) => (
          <MedicationCard
            medication={item}
            onPress={() => router.push({ pathname: '/medication/[id]', params: { id: item.id } })}
          />
        )}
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
  card: { flexDirection: 'row', alignItems: 'center', gap: spacing.md },
  text: { flex: 1, gap: spacing.xs },
});
