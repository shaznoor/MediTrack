import React from 'react';
import { Pressable, StyleSheet, View } from 'react-native';

import { radius as radiusToken, spacing } from '@meditrack/ui-tokens';

import { useTheme } from '../../theme/useTheme';
import { Text } from './Text';

export function SegmentedControl<T extends string>({
  label,
  options,
  value,
  onChange,
}: {
  /** Read by screen readers; not displayed. */
  label: string;
  options: readonly { value: T; label: string }[];
  value: T;
  onChange: (value: T) => void;
}) {
  const theme = useTheme();
  return (
    <View
      accessibilityRole="radiogroup"
      accessibilityLabel={label}
      style={[styles.track, { backgroundColor: theme.colors.surface }]}
    >
      {options.map((o) => {
        const selected = o.value === value;
        return (
          <Pressable
            key={o.value}
            onPress={() => onChange(o.value)}
            accessibilityRole="radio"
            accessibilityState={{ selected }}
            style={[styles.segment, selected && { backgroundColor: theme.colors.brand }]}
          >
            <Text
              variant="label"
              color="secondary"
              style={selected ? { color: theme.colors.textOnBrand } : undefined}
            >
              {o.label}
            </Text>
          </Pressable>
        );
      })}
    </View>
  );
}

const styles = StyleSheet.create({
  track: { flexDirection: 'row', borderRadius: radiusToken.full, padding: spacing.xs },
  segment: {
    flex: 1,
    minHeight: 44,
    alignItems: 'center',
    justifyContent: 'center',
    borderRadius: radiusToken.full,
  },
});
