import { format, parseISO } from 'date-fns';
import React from 'react';
import { Pressable, ScrollView, StyleSheet } from 'react-native';

import type { ISODate } from '@meditrack/types';
import { radius as radiusToken, spacing } from '@meditrack/ui-tokens';

import { Text } from '../../components/ui';
import { useTheme } from '../../theme/useTheme';

/** A sideways-scrolling row of days, one of them chosen. */
export function DayStrip({
  days,
  selected,
  onSelect,
}: {
  days: readonly ISODate[];
  selected: ISODate;
  onSelect: (day: ISODate) => void;
}) {
  const theme = useTheme();
  return (
    <ScrollView
      horizontal
      showsHorizontalScrollIndicator={false}
      accessibilityRole="radiogroup"
      accessibilityLabel="Day"
      contentContainerStyle={styles.row}
    >
      {days.map((day) => {
        const on = day === selected;
        const date = parseISO(day);
        const onBrand = on ? { color: theme.colors.textOnBrand } : undefined;
        return (
          <Pressable
            key={day}
            onPress={() => onSelect(day)}
            accessibilityRole="radio"
            accessibilityLabel={format(date, 'EEEE d MMMM')}
            accessibilityState={{ selected: on }}
            style={[
              styles.day,
              { backgroundColor: on ? theme.colors.brand : theme.colors.surface },
            ]}
          >
            <Text variant="heading" style={onBrand}>
              {format(date, 'd')}
            </Text>
            <Text variant="caption" color="secondary" style={onBrand}>
              {format(date, 'EEE')}
            </Text>
          </Pressable>
        );
      })}
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  row: { gap: spacing.sm, paddingHorizontal: spacing.xl },
  day: {
    minWidth: 54,
    paddingHorizontal: spacing.sm,
    paddingVertical: spacing.lg,
    alignItems: 'center',
    borderRadius: radiusToken.full,
  },
});
