import type { Medication, ScheduleWithSlots } from '@meditrack/types';

import { FORM_LABELS, formatStrength, ROUTE_LABELS } from '../../domain/medication';
import { describeRecurrence } from '../../domain/schedule';
import { currentSlots } from '../../domain/sync/records';
import { formatDate } from '../../lib/date';

export interface Field {
  label: string;
  /** Null = not specified. */
  value: string | null;
}

/** A medication as the user knows it. Strength and unit are one thing: half of each would be a third strength. */
export const medicationFields = (m: Medication): Field[] => [
  { label: 'Name', value: m.name },
  { label: 'Generic name', value: m.genericName },
  { label: 'Strength', value: formatStrength(m) },
  { label: 'Dosage form', value: m.form && FORM_LABELS[m.form] },
  { label: 'How it’s taken', value: m.route && ROUTE_LABELS[m.route] },
  { label: 'Instructions', value: m.instructions },
  { label: 'Notes', value: m.notes },
  { label: 'Start date', value: m.startDate && formatDate(m.startDate) },
  { label: 'End date', value: m.endDate && formatDate(m.endDate) },
  { label: 'State', value: m.isActive ? 'Active' : 'Archived' },
];

/** A schedule is always shown whole: single times say nothing without the others. */
export const scheduleFields = (s: ScheduleWithSlots): Field[] => [
  {
    label: 'Times',
    // A deleted schedule's last times went with it; they still say which one it was.
    value: (s.deletedAt
      ? s.slots.filter((x) => !x.deletedAt || x.deletedAt === s.deletedAt)
      : currentSlots(s)
    )
      .map((x) => (x.label ? `${x.localTime} (${x.label})` : x.localTime))
      .sort()
      .join(', '),
  },
  { label: 'Repeats', value: describeRecurrence(s) },
  {
    label: 'Dates',
    value: `From ${formatDate(s.startDate)}${s.endDate ? ` to ${formatDate(s.endDate)}` : ''}`,
  },
  { label: 'Time zone', value: s.timezoneMode === 'home' ? 'Home time' : 'Local time' },
  { label: 'State', value: s.isActive ? 'On' : 'Paused' },
];

/** The labels under which two versions differ. */
export const differingLabels = (a: Field[], b: Field[]): Set<string> =>
  new Set(a.filter((x, i) => x.value !== b[i]!.value).map((x) => x.label));
