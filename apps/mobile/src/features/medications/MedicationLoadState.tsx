import type { UseQueryResult } from '@tanstack/react-query';
import { useRouter } from 'expo-router';
import React from 'react';
import { View } from 'react-native';

import type { Medication } from '@meditrack/types';

import { EmptyState, ErrorState, LoadingIndicator, ScreenHeader } from '../../components/ui';
import { MedicationError } from '../../data/medication-repository';
import { useTheme } from '../../theme/useTheme';
import { medicationErrorMessage } from './hooks';

/** Loading, missing and error states shared by the details and edit screens. */
export function MedicationLoadState({
  title,
  query,
}: {
  title: string;
  query: UseQueryResult<Medication>;
}) {
  const theme = useTheme();
  const router = useRouter();
  const missing = query.error instanceof MedicationError && query.error.kind === 'not-found';
  return (
    <View style={{ flex: 1, backgroundColor: theme.colors.background }}>
      <ScreenHeader title={title} onBack={() => router.back()} />
      {missing ? (
        <EmptyState
          icon="pill"
          title="Medication not found"
          message="It may have been deleted."
          actionLabel="Back to medications"
          onAction={() => router.dismissTo('/(tabs)/medications')}
        />
      ) : query.error ? (
        <ErrorState
          title="Couldn’t load this medication"
          message={medicationErrorMessage(query.error)}
          onRetry={() => void query.refetch()}
        />
      ) : (
        <LoadingIndicator label="Loading medication…" />
      )}
    </View>
  );
}
