import React from 'react';

import type { Medication } from '@meditrack/types';

import { Badge, type BadgeTone } from '../../components/ui';
import { medicationStatus, type MedicationStatus } from '../../domain/medication';
import { todayIso } from '../../lib/date';

const STATUS: Record<MedicationStatus, { label: string; tone: BadgeTone }> = {
  active: { label: 'Active', tone: 'success' },
  upcoming: { label: 'Not started', tone: 'brand' },
  ended: { label: 'End date passed', tone: 'warning' },
  archived: { label: 'Archived', tone: 'neutral' },
};

export function MedicationStatusBadge({ medication }: { medication: Medication }) {
  return <Badge {...STATUS[medicationStatus(medication, todayIso())]} />;
}
