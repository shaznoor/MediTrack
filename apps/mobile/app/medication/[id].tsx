import { useLocalSearchParams } from 'expo-router';
import React from 'react';

import { MedicationDetailScreen } from '../../src/features/medications/MedicationDetailScreen';

export default function MedicationRoute() {
  const { id } = useLocalSearchParams<{ id: string }>();
  return <MedicationDetailScreen id={id} />;
}
