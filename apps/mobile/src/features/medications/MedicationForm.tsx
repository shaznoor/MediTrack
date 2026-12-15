import { zodResolver } from '@hookform/resolvers/zod';
import React, { useEffect, useState } from 'react';
import { Controller, useForm } from 'react-hook-form';
import {
  BackHandler,
  KeyboardAvoidingView,
  Platform,
  ScrollView,
  StyleSheet,
  View,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { spacing } from '@meditrack/ui-tokens';
import {
  medicationInputSchema,
  type MedicationFormValues,
  type MedicationInput,
} from '@meditrack/validation';

import {
  Button,
  ConfirmDialog,
  DateField,
  Input,
  ScreenHeader,
  SelectField,
  Text,
} from '../../components/ui';
import { FORM_LABELS, ROUTE_LABELS } from '../../domain/medication';
import { useTheme } from '../../theme/useTheme';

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
  const theme = useTheme();
  const insets = useSafeAreaInsets();
  const [confirmLeave, setConfirmLeave] = useState(false);
  const { control, handleSubmit, formState } = useForm<
    MedicationFormValues,
    unknown,
    MedicationInput
  >({ resolver: zodResolver(medicationInputSchema), defaultValues });
  const { errors, isDirty } = formState;

  const leave = () => {
    if (saving) return;
    if (isDirty) setConfirmLeave(true);
    else onClose();
  };

  // Android back button must not silently discard typed details.
  useEffect(() => {
    const sub = BackHandler.addEventListener('hardwareBackPress', () => {
      if (saving) return true;
      if (!isDirty) return false;
      setConfirmLeave(true);
      return true;
    });
    return () => sub.remove();
  }, [isDirty, saving]);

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
    <KeyboardAvoidingView
      // Android resizes the window for the keyboard itself; padding there counts it twice.
      behavior={Platform.OS === 'ios' ? 'padding' : undefined}
      style={[styles.flex, { backgroundColor: theme.colors.background }]}
    >
      <ScreenHeader title={title} onBack={leave} />
      <ScrollView
        style={styles.flex}
        contentContainerStyle={styles.body}
        keyboardShouldPersistTaps="handled"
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
      </ScrollView>
      <View
        style={[
          styles.footer,
          {
            borderTopColor: theme.colors.border,
            paddingBottom: Math.max(insets.bottom, spacing.md),
          },
        ]}
      >
        {problem ? (
          <View accessibilityLiveRegion="polite">
            <Text variant="caption" color="danger">
              {problem}
            </Text>
          </View>
        ) : null}
        <View style={styles.row}>
          <Button
            title="Cancel"
            variant="secondary"
            disabled={saving}
            onPress={leave}
            style={styles.flex}
          />
          <Button
            title={saveLabel}
            loading={saving}
            onPress={() => void handleSubmit(onSave)()}
            style={styles.flex}
          />
        </View>
      </View>
      <ConfirmDialog
        visible={confirmLeave}
        title="Discard changes?"
        message="What you’ve entered hasn’t been saved."
        confirmLabel="Discard"
        cancelLabel="Keep editing"
        destructive
        onConfirm={onClose}
        onCancel={() => setConfirmLeave(false)}
      />
    </KeyboardAvoidingView>
  );
}

const styles = StyleSheet.create({
  flex: { flex: 1 },
  body: { paddingHorizontal: spacing.xl, paddingBottom: spacing['2xl'], gap: spacing.lg },
  row: { flexDirection: 'row', gap: spacing.md },
  multiline: { minHeight: 96, textAlignVertical: 'top' },
  footer: {
    borderTopWidth: StyleSheet.hairlineWidth,
    paddingHorizontal: spacing.xl,
    paddingTop: spacing.md,
    gap: spacing.sm,
  },
});
