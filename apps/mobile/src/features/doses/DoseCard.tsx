import React, { useState } from 'react';
import { Pressable, StyleSheet, View } from 'react-native';

import type { ISODate } from '@meditrack/types';
import { spacing } from '@meditrack/ui-tokens';

import { Badge, Button, Card, Icon, Text } from '../../components/ui';
import type { DoseEntry } from '../../data/dose-repository';
import { STATUS_LABELS } from '../../domain/doses';
import { FORM_LABELS, formatStrength } from '../../domain/medication';
import { localDateOf, localTimeOf } from '../../domain/timezone';
import { formatDay } from '../../lib/date';
import { useTheme } from '../../theme/useTheme';
import { MedicationIcon } from '../medications/MedicationIcon';
import { useQuickAnswer } from './hooks';

/** One dose of today: what was planned, what was recorded, and the buttons to say so. */
export function DoseCard({
  dose,
  today,
  deviceZone,
  instructions,
  onPress,
}: {
  dose: DoseEntry;
  today: ISODate;
  deviceZone: string;
  instructions: string | null;
  onPress: () => void;
}) {
  const theme = useTheme();
  const [pressed, setPressed] = useState(false);
  const answer = useQuickAnswer(dose);

  const at = Date.parse(dose.scheduledAt);
  const time = localTimeOf(at, deviceZone);
  const date = localDateOf(at, deviceZone);
  const when = date === today ? time : `${formatDay(date)}, ${time}`;
  const strength = formatStrength(dose);
  const title = strength ? `${dose.medicationName}, ${strength}` : dose.medicationName;
  const overline = dose.slotLabel ?? (dose.form ? FORM_LABELS[dose.form] : null);
  const status = statusText(dose, today, deviceZone);
  const answered = dose.state === 'taken' || dose.state === 'skipped';

  return (
    <Card style={styles.card}>
      <Pressable
        onPress={onPress}
        onPressIn={() => setPressed(true)}
        onPressOut={() => setPressed(false)}
        accessibilityRole="button"
        accessibilityLabel={[title, overline, when, status, instructions]
          .filter(Boolean)
          .join(', ')}
        accessibilityHint="Opens the dose"
        style={[styles.row, { opacity: pressed ? 0.7 : 1 }]}
      >
        <MedicationIcon form={dose.form} />
        <View style={styles.text}>
          {overline ? (
            <Text variant="caption" color="secondary">
              {overline}
            </Text>
          ) : null}
          <Text variant="bodyStrong">{title}</Text>
          <View style={styles.time}>
            <Icon name="time" size={16} color={theme.colors.textPrimary} />
            <Text variant="label">{when}</Text>
            {time === dose.scheduledLocalTime ? null : (
              <Text variant="caption" color="secondary">
                {`set as ${dose.scheduledLocalTime}`}
              </Text>
            )}
          </View>
          {instructions ? (
            <Text variant="caption" color="secondary" numberOfLines={2}>
              {instructions}
            </Text>
          ) : null}
          {answered ? (
            <View style={styles.status}>
              <Badge label={status} tone={dose.state === 'taken' ? 'success' : 'neutral'} />
            </View>
          ) : null}
        </View>
      </Pressable>
      {dose.question ? (
        // Another answer here would only add to the question.
        <Text variant="caption" color="secondary">
          Recorded differently on another device. Both answers are kept.
        </Text>
      ) : answered ? (
        <Button
          title="Undo"
          variant="ghost"
          accessibilityLabel={`Undo, ${title}, ${when}`}
          loading={answer.isPending}
          onPress={() => answer.mutate('pending')}
          style={styles.undo}
        />
      ) : (
        <View style={styles.buttons}>
          <Button
            title="Skip"
            variant="secondary"
            accessibilityLabel={`Skip, ${title}, ${when}`}
            disabled={answer.isPending}
            onPress={() => answer.mutate('skipped')}
            style={styles.button}
          />
          <Button
            title="Taken"
            accessibilityLabel={`Taken, ${title}, ${when}`}
            disabled={answer.isPending}
            onPress={() => answer.mutate('taken')}
            style={styles.button}
          />
        </View>
      )}
    </Card>
  );
}

/** "Taken at 08:05", with the date if that was another day. */
function statusText(dose: DoseEntry, today: ISODate, zone: string): string {
  const takenAt = dose.state === 'taken' ? dose.record?.takenAt : null;
  if (!takenAt) return STATUS_LABELS[dose.state];
  const at = Date.parse(takenAt);
  const date = localDateOf(at, zone);
  return `Taken at ${localTimeOf(at, zone)}${date === today ? '' : `, ${formatDay(date)}`}`;
}

const styles = StyleSheet.create({
  card: { gap: spacing.md, padding: spacing.md },
  row: { flexDirection: 'row', alignItems: 'center', gap: spacing.lg },
  text: { flex: 1, gap: 2 },
  time: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: spacing.xs },
  status: { marginTop: spacing.xs },
  buttons: { flexDirection: 'row', gap: spacing.sm },
  button: { flex: 1, minHeight: 48, paddingVertical: spacing.sm },
  undo: { minHeight: 48, paddingVertical: spacing.sm },
});
