import { zodResolver } from '@hookform/resolvers/zod';
import React from 'react';
import { Controller, useForm } from 'react-hook-form';
import { StyleSheet, View } from 'react-native';

import { spacing } from '@meditrack/ui-tokens';
import {
  medicationInputSchema,
  type MedicationFormValues,
  type MedicationInput,
} from '@meditrack/validation';

import { DateField, FormScreen, Input, SelectField, Text } from '../../components/ui';
import { FORM_LABELS, ROUTE_LABELS } from '../../domain/medication';

type TextFieldName = 'name' | 'genericName' | 'dosageAmount' | 'dosageUnit' | 'instructions' | 'notes';

/** Shared add/edit form. The caller owns saving; this owns fields, validation and leaving safely. */
export function MedicationForm({
  title,
  saveLabel,
  defaultValues,
  saving,
  error,
  banner,
  onSave,
  onClose,
}: {
  title: string;
  saveLabel: string;
  defaultValues: MedicationFormValues;
  saving: boolean;
  error: string | null;
  banner?: React.ReactNode;
  onSave: (input: MedicationInput) => void;
  onClose: () => void;
}) {
  const { control, handleSubmit, formState } = useForm<
    MedicationFormValues,
    unknown,
    MedicationInput
  >({ resolver: zodResolver(medicationInputSchema), defaultValues });
  const { errors, isDirty } = formState;

  const text = (
    name: TextFieldName,
    label: string,
    props: Omit<React.ComponentProps<typeof Input>, 'value' | 'label' | 'error' | 'ref'> = {},
  ) => (
    <Controller
      control={control}
      name={name}
      render={({ field }) => (
        <Input
          {...props}
          ref={field.ref}
          label={label}
          accessibilityLabel={label}
          value={field.value}
          onChangeText={field.onChange}
          onBlur={field.onBlur}
          editable={!saving}
          error={errors[name]?.message}
        />
      )}
    />
  );

  const problem =
    Object.keys(errors).length > 0
      ? 'Some details need attention. Check the highlighted fields.'
      : error;

  return (
    <FormScreen
      title={title}
      saveLabel={saveLabel}
      saving={saving}
      isDirty={isDirty}
      problem={problem}
      onSave={() => void handleSubmit(onSave)()}
      onClose={onClose}
    >
      {banner}
      {text('name', 'Medication name (required)', { autoCapitalize: 'words', autoCorrect: false })}
      {text('genericName', 'Generic name', { autoCapitalize: 'words', autoCorrect: false })}
      <View style={styles.row}>
        <View style={styles.flex}>
          {text('dosageAmount', 'Strength', {
            keyboardType: 'decimal-pad',
            placeholder: 'e.g. 500',
          })}
        </View>
        <View style={styles.flex}>
          {text('dosageUnit', 'Unit', { autoCapitalize: 'none', placeholder: 'e.g. mg' })}
        </View>
      </View>
      <Controller
        control={control}
        name="form"
        render={({ field }) => (
          <SelectField
            label="Dosage form"
            options={FORM_LABELS}
            value={field.value}
            onChange={field.onChange}
            error={errors.form?.message}
          />
        )}
      />
      <Controller
        control={control}
        name="route"
        render={({ field }) => (
          <SelectField
            label="How it’s taken"
            options={ROUTE_LABELS}
            value={field.value}
            onChange={field.onChange}
            error={errors.route?.message}
          />
        )}
      />
      {text('instructions', 'Instructions', {
        multiline: true,
        placeholder: 'As given to you, e.g. take with food',
        style: styles.multiline,
      })}
      <Controller
        control={control}
        name="startDate"
        render={({ field }) => (
          <DateField
            label="Start date"
            value={field.value}
            onChange={field.onChange}
            error={errors.startDate?.message}
          />
        )}
      />
      <Controller
        control={control}
        name="endDate"
        render={({ field }) => (
          <DateField
            label="End date"
            value={field.value}
            onChange={field.onChange}
            error={errors.endDate?.message}
          />
        )}
      />
      {text('notes', 'Notes', { multiline: true, style: styles.multiline })}
      <Text variant="caption" color="secondary">
        MediTrack stores what you enter. It doesn’t check prescriptions or give medical advice.
      </Text>
    </FormScreen>
  );
}

const styles = StyleSheet.create({
  flex: { flex: 1 },
  row: { flexDirection: 'row', gap: spacing.md },
  multiline: { minHeight: 96, textAlignVertical: 'top' },
});
