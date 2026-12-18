import { useLocalSearchParams } from 'expo-router';
import React from 'react';

import { ConflictScreen } from '../../../src/features/sync/ConflictScreen';

/** `id` is the medication's or the schedule's own id, as `entity` says. */
export default function ConflictRoute() {
  const { entity, id } = useLocalSearchParams<{ entity: string; id: string }>();
  return <ConflictScreen entity={entity === 'schedule' ? 'schedule' : 'medication'} id={id} />;
}
