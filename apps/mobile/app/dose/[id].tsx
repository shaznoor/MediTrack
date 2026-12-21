import { useLocalSearchParams } from 'expo-router';
import React from 'react';

import { DoseScreen } from '../../src/features/doses/DoseScreen';

/** `id` is the dose's occurrence id. */
export default function DoseRoute() {
  const { id } = useLocalSearchParams<{ id: string }>();
  return <DoseScreen occurrenceId={id} />;
}
