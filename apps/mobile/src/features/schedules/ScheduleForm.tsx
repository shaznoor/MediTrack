import { zodResolver } from '@hookform/resolvers/zod';
import React from 'react';
import { Controller, useFieldArray, useForm, useWatch } from 'react-hook-form';
import { StyleSheet, View } from 'react-native';

import { spacing } from '@meditrack/ui-tokens';
import {
  MAX_SLOTS,
  scheduleInputSchema,
  type ScheduleFormValues,
  type ScheduleInput,
} from '@meditrack/validation';

import {
  Button,
  Card,
  ChoiceChips,
  DateField,
  FormScreen,
  Input,
  Text,
  TimeField,
} from '../../components/ui';
import { WEEKDAYS, type TimezoneContext } from '../../domain/schedule';

const REPEAT = [
  { value: 'daily', label: 'Every day' },
  { value: 'weekly', label: 'Chosen days' },
  { value: 'interval_days', label: 'Every few days' },
  { value: 'once', label: 'Once' },
] as const;
const DAYS = WEEKDAYS.map((d) => ({ value: d.value as number, label: d.short, name: d.long }));

/** Add/edit schedule form. The caller owns saving; this owns fields and validation. */
export function ScheduleForm({
  title,
  medicationName,
  defaultValues,
  zones,
  saving,
  error,
  banner,
  onSave,
  onClose,
}: {
  title: string;
  medicationName: string;
  defaultValues: ScheduleFormValues;
  zones: TimezoneContext;
  saving: boolean;
  error: string | null;
  banner?: React.ReactNode;
  onSave: (input: ScheduleInput) => void;
  onClose: () => void;
}) {
  const { control, handleSubmit, formState } = useForm<ScheduleFormValues, unknown, ScheduleInput>({
    resolver: zodResolver(scheduleInputSchema),
    defaultValues,
  });
  const { errors, isDirty } = formState;
  const slots = useFieldArray({ control, name: 'slots' });
  const repeat = useWatch({ control, name: 'repeat' });
  const mode = useWatch({ control, name: 'timezoneMode' });
  const slotsError = errors.slots?.root?.message ?? errors.slots?.message;

  return (
    <FormScreen
      title={title}
      saveLabel="Save schedule"
      saving={saving}
      isDirty={isDirty}
      problem={
        Object.keys(errors).length > 0
          ? 'Some details need attention. Check the highlighted fields.'
          : error
      }
      onSave={() => void handleSubmit(onSave)()}
      onClose={onClose}
    >
      {banner}
      <Text variant="heading">{medicationName}</Text>
      <Controller
        control={control}
        name="repeat"
        render={({ field }) => (
          <ChoiceChips
            label="Repeat"
            options={REPEAT}
            selected={[field.value]}
            onPress={field.onChange}
            disabled={saving}
          />
        )}
      />
      {repeat === 'weekly' ? (
        <Controller
          control={control}
          name="daysOfWeek"
          render={({ field }) => (
            <ChoiceChips
              label="Days"
              multiple
              options={DAYS}
              selected={field.value}
              onPress={(d) =>
                field.onChange(
                  field.value.includes(d)
                    ? field.value.filter((x) => x !== d)
                    : [...field.value, d].sort((a, b) => a - b),
                )
              }
              disabled={saving}
              error={errors.daysOfWeek?.message}
            />
          )}
        />
      ) : null}
      {repeat === 'interval_days' ? (
        <Controller
          control={control}
          name="intervalDays"
          render={({ field }) => (
            <Input
              ref={field.ref}
              label="Repeat every (days)"
              accessibilityLabel="Repeat every, in days"
              hint="2 means every other day, counted from the start date."
              keyboardType="number-pad"
              value={field.value}
              onChangeText={field.onChange}
              onBlur={field.onBlur}
              editable={!saving}
              error={errors.intervalDays?.message}
            />
          )}
        />
      ) : null}

      <Text variant="heading">Times</Text>
      {slots.fields.map((row, i) => (
        <Card key={row.id} style={styles.slot}>
          <Controller
            control={control}
            name={`slots.${i}.localTime`}
            render={({ field }) => (
              <TimeField
                label={`Time ${i + 1}`}
                value={field.value}
                onChange={field.onChange}
                error={errors.slots?.[i]?.localTime?.message}
              />
            )}
          />
          <Controller
            control={control}
            name={`slots.${i}.label`}
            render={({ field }) => (
              <Input
                ref={field.ref}
                label="Label (optional)"
                accessibilityLabel={`Label for time ${i + 1}`}
                placeholder="e.g. with breakfast"
                value={field.value}
                onChangeText={field.onChange}
                onBlur={field.onBlur}
                editable={!saving}
                error={errors.slots?.[i]?.label?.message}
              />
            )}
          />
          {slots.fields.length > 1 ? (
            <Button
              title="Remove this time"
              accessibilityLabel={`Remove time ${i + 1}`}
              variant="ghost"
              disabled={saving}
              onPress={() => slots.remove(i)}
            />
          ) : null}
        </Card>
      ))}
      {slotsError ? (
        <Text variant="caption" color="danger">
          {slotsError}
        </Text>
      ) : null}
      {slots.fields.length < MAX_SLOTS ? (
        <Button
          title="Add another time"
          variant="secondary"
          disabled={saving}
          onPress={() =>
            // Focusing would open the keyboard on the optional label.
            slots.append({ slotId: null, localTime: '', label: '' }, { shouldFocus: false })
          }
        />
      ) : null}

      <Controller
        control={control}
        name="startDate"
        render={({ field }) => (
          <DateField
            label={repeat === 'once' ? 'Date' : 'Start date'}
            value={field.value}
            onChange={field.onChange}
            error={errors.startDate?.message}
          />
        )}
      />
      {repeat === 'once' ? null : (
        <Controller
          control={control}
          name="endDate"
          render={({ field }) => (
            <DateField
              label="End date (optional)"
              value={field.value}
              onChange={field.onChange}
              error={errors.endDate?.message}
            />
          )}
        />
      )}

      <View style={styles.group}>
        <Controller
          control={control}
          name="timezoneMode"
          render={({ field }) => (
            <ChoiceChips
              label="When you travel"
              options={[
                { value: 'home', label: 'Keep home time' },
                { value: 'device', label: 'Use local time' },
              ]}
              selected={[field.value]}
              onPress={field.onChange}
              disabled={saving}
            />
          )}
        />
        <Text variant="caption" color="secondary">
          {mode === 'home'
            ? `Times stay in your home timezone (${zones.home}), wherever you are.`
            : `Times follow the timezone this device is in, now ${zones.device}.`}
        </Text>
      </View>
      <Text variant="caption" color="secondary">
        Enter the times you were given. MediTrack doesn’t check or suggest doses.
      </Text>
    </FormScreen>
  );
}

const styles = StyleSheet.create({
  slot: { gap: spacing.md },
  group: { gap: spacing.sm },
});
