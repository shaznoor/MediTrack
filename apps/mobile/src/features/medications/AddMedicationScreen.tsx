import * as Crypto from 'expo-crypto';
import { useRouter } from 'expo-router';
import React, { useState } from 'react';

import { Button, Text } from '../../components/ui';
import { MedicationError } from '../../data/medication-repository';
import { EMPTY_MEDICATION_FORM } from '../../domain/medication';
import { useAuthStore } from '../../stores/auth-store';
import { useSavedToast } from '../sync/hooks';
import { medicationErrorMessage, useCreateMedication, useUpdateMedication } from './hooks';
import { MedicationForm } from './MedicationForm';
import { Notice } from './Notice';

export function AddMedicationScreen() {
  const router = useRouter();
  const saved = useSavedToast();
  const isGuest = useAuthStore((s) => s.isAnonymous);
  const create = useCreateMedication();
  // One id for the whole visit, so saving again after a lost reply can't add a duplicate.
  const [id] = useState(() => Crypto.randomUUID());
  // Set once the user chooses to replace a version that was saved, then changed elsewhere.
  const update = useUpdateMedication();
  const [replaceVersion, setReplaceVersion] = useState<number | null>(null);
  const error = create.error ?? update.error;
  const conflict =
    error instanceof MedicationError && error.kind === 'conflict' ? error.current : null;

  const onSuccess = () => {
    saved('Medication added.');
    router.back();
  };

  return (
    <MedicationForm
      title="Add medication"
      saveLabel="Save"
      defaultValues={EMPTY_MEDICATION_FORM}
      saving={create.isPending || update.isPending}
      error={
        conflict
          ? 'Not saved. Choose which version to keep at the top of this page.'
          : error && medicationErrorMessage(error)
      }
      banner={
        conflict ? (
          <Notice title="Already saved, then changed">
            <Text variant="caption" color="secondary">
              Your first attempt did go through, and the medication has been changed since. Nothing
              has been overwritten.
            </Text>
            <Button
              title="Open the saved version"
              onPress={() =>
                router.replace({ pathname: '/medication/[id]', params: { id: conflict.id } })
              }
            />
            <Button
              title="Keep what I typed"
              variant="secondary"
              onPress={() => {
                setReplaceVersion(conflict.version);
                create.reset();
                update.reset();
              }}
            />
            <Text variant="caption" color="secondary">
              If you keep what you typed, check it and press Save again to replace the saved version.
            </Text>
          </Notice>
        ) : isGuest ? (
          <Notice title="You’re using a guest account">
            <Text variant="caption" color="secondary">
              If you lose this device or clear the app, what you add here can’t be recovered. You
              can link an email in Settings to keep it.
            </Text>
          </Notice>
        ) : null
      }
      onSave={(input) => {
        if (conflict) return;
        if (replaceVersion === null) create.mutate({ id, input }, { onSuccess });
        else update.mutate({ id, version: replaceVersion, input }, { onSuccess });
      }}
      onClose={() => router.back()}
    />
  );
}
