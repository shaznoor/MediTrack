import {
  addMonths,
  eachDayOfInterval,
  endOfMonth,
  format,
  getDay,
  parseISO,
  startOfMonth,
} from 'date-fns';
import React, { useState } from 'react';
import { Keyboard, Pressable, StyleSheet, View } from 'react-native';

import { radius as radiusToken, spacing } from '@meditrack/ui-tokens';

import { formatDate, todayIso } from '../../lib/date';
import { useTheme } from '../../theme/useTheme';
import { Button } from './Button';
import { FieldButton } from './FieldButton';
import { Icon, type IconName } from './Icon';
import { Modal } from './Modal';
import { Text } from './Text';

const WEEKDAYS = ['Su', 'Mo', 'Tu', 'We', 'Th', 'Fr', 'Sa'];

/** Optional calendar date (YYYY-MM-DD, no time or timezone); null = not specified. */
export function DateField({
  label,
  value,
  onChange,
  error,
}: {
  label: string;
  value: string | null;
  onChange: (value: string | null) => void;
  error?: string;
}) {
  const theme = useTheme();
  const [month, setMonth] = useState<Date | null>(null); // null = closed
  const close = () => setMonth(null);
  const pick = (v: string | null) => {
    onChange(v);
    close();
  };
  const today = todayIso();

  const step = (months: number, icon: IconName, name: string) => (
    <Pressable
      onPress={() => setMonth((m) => m && addMonths(m, months))}
      accessibilityRole="button"
      accessibilityLabel={name}
      style={styles.step}
    >
      <Icon name={icon} size={22} color={theme.colors.textPrimary} />
    </Pressable>
  );

  return (
    <>
      <FieldButton
        label={label}
        text={value && formatDate(value)}
        placeholder="Not specified"
        icon="calendar"
        error={error}
        onPress={() => {
          Keyboard.dismiss();
          setMonth(startOfMonth(value ? parseISO(value) : new Date()));
        }}
      />
      <Modal visible={month !== null} title={label} onClose={close}>
        {month ? (
          <>
            <View style={styles.header}>
              {step(-12, 'chevrons-back', 'Previous year')}
              {step(-1, 'chevron-back', 'Previous month')}
              <Text variant="bodyMedium" style={styles.month}>
                {format(month, 'MMM yyyy')}
              </Text>
              {step(1, 'chevron-forward', 'Next month')}
              {step(12, 'chevrons-forward', 'Next year')}
            </View>
            <View style={styles.grid}>
              {WEEKDAYS.map((d) => (
                <View key={d} style={styles.cell}>
                  <Text variant="caption" color="secondary">
                    {d}
                  </Text>
                </View>
              ))}
              {Array.from({ length: getDay(month) }, (_, i) => (
                <View key={`blank-${i}`} style={styles.cell} />
              ))}
              {eachDayOfInterval({ start: month, end: endOfMonth(month) }).map((d) => {
                const iso = format(d, 'yyyy-MM-dd');
                const selected = iso === value;
                return (
                  <Pressable
                    key={iso}
                    onPress={() => pick(iso)}
                    accessibilityRole="button"
                    accessibilityLabel={format(d, 'd MMMM yyyy')}
                    accessibilityState={{ selected }}
                    style={[
                      styles.cell,
                      styles.day,
                      iso === today && { borderColor: theme.colors.brand },
                      selected && { backgroundColor: theme.colors.brand },
                    ]}
                  >
                    <Text style={selected ? { color: theme.colors.textOnBrand } : undefined}>{format(d, 'd')}</Text>
                  </Pressable>
                );
              })}
            </View>
            <View style={styles.actions}>
              <Button title="Clear" variant="ghost" style={styles.flex} onPress={() => pick(null)} />
              <Button title="Cancel" variant="secondary" style={styles.flex} onPress={close} />
            </View>
          </>
        ) : null}
      </Modal>
    </>
  );
}

const styles = StyleSheet.create({
  header: { flexDirection: 'row', alignItems: 'center', marginBottom: spacing.sm },
  step: { width: 44, height: 44, alignItems: 'center', justifyContent: 'center' },
  month: { flex: 1, textAlign: 'center' },
  grid: { flexDirection: 'row', flexWrap: 'wrap', minHeight: 44 * 7 },
  cell: { width: `${100 / 7}%`, height: 44, alignItems: 'center', justifyContent: 'center' },
  day: { borderWidth: 1, borderColor: 'transparent', borderRadius: radiusToken.full },
  actions: { flexDirection: 'row', gap: spacing.md, marginTop: spacing.md },
  flex: { flex: 1 },
});
