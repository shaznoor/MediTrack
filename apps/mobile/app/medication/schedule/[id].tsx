import { useLocalSearchParams } from 'expo-router';
import React from 'react';

import { ScheduleScreen } from '../../../src/features/schedules/ScheduleScreen';

/** `id` is the medication's id. */
export default function ScheduleRoute() {
  const { id } = useLocalSearchParams<{ id: string }>();
  return <ScheduleScreen medicationId={id} />;
}
