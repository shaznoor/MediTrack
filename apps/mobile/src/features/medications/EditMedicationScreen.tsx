import { useRouter } from 'expo-router';
import React, { useState } from 'react';

import type { Medication, UUID } from '@meditrack/types';

import { Button, Text } from '../../components/ui';
import { MedicationError } from '../../data/medication-repository';
import { changedFieldLabels, toFormValues } from '../../domain/medication';
import { useSavedToast } from '../sync/hooks';
import { medicationErrorMessage, useMedication, useUpdateMedication } from './hooks';
import { MedicationForm } from './MedicationForm';
import { MedicationLoadState } from './MedicationLoadState';
import { Notice } from './Notice';

export function EditMedicationScreen({ id }: { id: UUID }) {
  const query = useMedication(id);
  if (!query.data || query.isPlaceholderData) {
    return <MedicationLoadState title="Edit medication" query={query} />;
  }
  return <EditForm initial={query.data} />;
}

function EditForm({ initial }: { initial: Medication }) {
  const router = useRouter();
  const saved = useSavedToast();
  const update = useUpdateMedication();
  // `base` is the version being edited. It only moves forward when the user
  // decides what to do about a conflict, never because of a background refresh.
  const [base, setBase] = useState(initial);
  const [formKey, setFormKey] = useState(0);

  const conflict =
    update.error instanceof MedicationError && update.error.kind === 'conflict'
      ? update.error.current
      : null;
  const changed = conflict ? changedFieldLabels(base, conflict) : [];

  const resolve = (latest: Medication, loadLatest: boolean) => {
    setBase(latest);
    if (loadLatest) setFormKey((k) => k + 1);
    update.reset();
  };

  return (
    <MedicationForm
      key={formKey}
      title="Edit medication"
      saveLabel="Save changes"
      defaultValues={toFormValues(base)}
      saving={update.isPending}
      error={
        conflict
          ? 'Not saved. Choose which version to keep at the top of this page.'
          : update.error && medicationErrorMessage(update.error)
      }
      banner={
        conflict ? (
          <Notice title="Changed somewhere else">
            <Text variant="caption" color="secondary">
              This medication was updated after you opened it
              {changed.length > 0 ? ` (${changed.join(', ')})` : ''}. Nothing has been overwritten.
            </Text>
            <Button title="Load the latest version" onPress={() => resolve(conflict, true)} />
            <Button
              title="Keep what I typed"
              variant="secondary"
              onPress={() => resolve(conflict, false)}
            />
            <Text variant="caption" color="secondary">
              If you keep what you typed, check it and press Save changes again to replace the newer
              version.
            </Text>
          </Notice>
        ) : null
      }
      onSave={(input) => {
        if (conflict) return;
        update.mutate(
          { id: base.id, version: base.version, input },
          {
            onSuccess: () => {
              saved('Changes saved.');
              router.back();
            },
          },
        );
      }}
      onClose={() => router.back()}
    />
  );
}
