/**
 * Pure medication logic (no RN/Expo/Supabase imports): labels, status,
 * list search/filter/sort, and edit-conflict comparison.
 * Display only — nothing here computes or recommends a dosage.
 */
import type { ISODate, Medication, MedicationForm, MedicationRoute } from '@meditrack/types';
import type { MedicationFormValues, MedicationInput } from '@meditrack/validation';

export const FORM_LABELS: Record<MedicationForm, string> = {
  tablet: 'Tablet',
  capsule: 'Capsule',
  liquid: 'Liquid',
  injection: 'Injection',
  drops: 'Drops',
  inhaler: 'Inhaler',
  cream: 'Cream',
  patch: 'Patch',
  other: 'Other',
};

export const ROUTE_LABELS: Record<MedicationRoute, string> = {
  oral: 'By mouth',
  sublingual: 'Under the tongue',
  topical: 'On the skin',
  transdermal: 'Through the skin (patch)',
  inhalation: 'Inhaled',
  injection: 'By injection',
  ophthalmic: 'In the eye',
  otic: 'In the ear',
  nasal: 'In the nose',
  rectal: 'Rectal',
  vaginal: 'Vaginal',
  other: 'Other',
};

const FIELD_LABELS: Record<keyof MedicationInput, string> = {
  name: 'Name',
  genericName: 'Generic name',
  dosageAmount: 'Strength',
  dosageUnit: 'Strength unit',
  form: 'Dosage form',
  route: 'Route',
  instructions: 'Instructions',
  notes: 'Notes',
  startDate: 'Start date',
  endDate: 'End date',
};

export function formatStrength(m: Pick<Medication, 'dosageAmount' | 'dosageUnit'>): string | null {
  if (m.dosageAmount === null) return null;
  return m.dosageUnit ? `${m.dosageAmount} ${m.dosageUnit}` : String(m.dosageAmount);
}

/** "500 mg · Tablet"; null when neither is known. */
export function medicationSummary(
  m: Pick<Medication, 'dosageAmount' | 'dosageUnit' | 'form'>,
): string | null {
  return [formatStrength(m), m.form && FORM_LABELS[m.form]].filter(Boolean).join(' · ') || null;
}

/** 'upcoming' and 'ended' come only from dates the user entered. `today` is the local date. */
export type MedicationStatus = 'active' | 'upcoming' | 'ended' | 'archived';
export function medicationStatus(
  m: Pick<Medication, 'isActive' | 'startDate' | 'endDate'>,
  today: ISODate,
): MedicationStatus {
  if (!m.isActive) return 'archived';
  if (m.endDate && m.endDate < today) return 'ended';
  if (m.startDate && m.startDate > today) return 'upcoming';
  return 'active';
}

export type MedicationFilter = 'active' | 'archived';
export type MedicationSort = 'name' | 'updated';

export function selectMedications(
  list: readonly Medication[],
  opts: { filter: MedicationFilter; sort: MedicationSort; search: string },
): Medication[] {
  const needle = opts.search.trim().toLowerCase();
  const byName = (a: Medication, b: Medication) =>
    a.name.localeCompare(b.name, undefined, { sensitivity: 'base' }) || a.id.localeCompare(b.id);
  return list
    .filter((m) => m.isActive === (opts.filter === 'active'))
    .filter(
      (m) =>
        m.name.toLowerCase().includes(needle) ||
        (m.genericName ?? '').toLowerCase().includes(needle),
    )
    .sort((a, b) =>
      opts.sort === 'updated'
        ? Date.parse(b.updatedAt) - Date.parse(a.updatedAt) || byName(a, b)
        : byName(a, b),
    );
}

export const EMPTY_MEDICATION_FORM: MedicationFormValues = {
  name: '',
  genericName: '',
  dosageAmount: '',
  dosageUnit: '',
  form: null,
  route: null,
  instructions: '',
  notes: '',
  startDate: null,
  endDate: null,
};

export function toFormValues(m: Medication): MedicationFormValues {
  return {
    name: m.name,
    genericName: m.genericName ?? '',
    dosageAmount: m.dosageAmount === null ? '' : String(m.dosageAmount),
    dosageUnit: m.dosageUnit ?? '',
    form: m.form,
    route: m.route,
    instructions: m.instructions ?? '',
    notes: m.notes ?? '',
    startDate: m.startDate,
    endDate: m.endDate,
  };
}

/** Labels of the editable fields that differ between two versions of a medication. */
export function changedFieldLabels(a: Medication, b: Medication): string[] {
  return (Object.keys(FIELD_LABELS) as (keyof MedicationInput)[])
    .filter((k) => a[k] !== b[k])
    .map((k) => FIELD_LABELS[k]);
}

/** Exactly the fields of the form, whatever else the object carries. */
export const formFields = (i: MedicationInput): MedicationInput => ({
  name: i.name,
  genericName: i.genericName,
  dosageAmount: i.dosageAmount,
  dosageUnit: i.dosageUnit,
  form: i.form,
  route: i.route,
  instructions: i.instructions,
  notes: i.notes,
  startDate: i.startDate,
  endDate: i.endDate,
});
