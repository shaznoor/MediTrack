import { useLocalSearchParams } from 'expo-router';
import React from 'react';

import { EditMedicationScreen } from '../../../src/features/medications/EditMedicationScreen';

export default function EditMedicationRoute() {
  const { id } = useLocalSearchParams<{ id: string }>();
  return <EditMedicationScreen id={id} />;
}
