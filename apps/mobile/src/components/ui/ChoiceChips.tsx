import React from 'react';
import { Pressable, StyleSheet, View } from 'react-native';

import { radius as radiusToken, spacing } from '@meditrack/ui-tokens';

import { useTheme } from '../../theme/useTheme';
import { Text } from './Text';

/** A visible, wrapping set of choices: one of them, or any number with `multiple`. */
export function ChoiceChips<T extends string | number>({
  label,
  options,
  selected,
  onPress,
  multiple = false,
  disabled = false,
  error,
}: {
  label: string;
  /** `name` is read by screen readers when the visible label is an abbreviation. */
  options: readonly { value: T; label: string; name?: string }[];
  selected: readonly T[];
  onPress: (value: T) => void;
  multiple?: boolean;
  disabled?: boolean;
  error?: string;
}) {
  const theme = useTheme();
  return (
    <View>
      <Text variant="label" style={{ marginBottom: spacing.xs }}>
        {label}
      </Text>
      <View
        style={styles.row}
        accessibilityRole={multiple ? undefined : 'radiogroup'}
        accessibilityLabel={label}
      >
        {options.map((o) => {
          const on = selected.includes(o.value);
          return (
            <Pressable
              key={o.value}
              onPress={() => onPress(o.value)}
              disabled={disabled}
              accessibilityRole={multiple ? 'checkbox' : 'radio'}
              accessibilityLabel={o.name ?? o.label}
              accessibilityState={multiple ? { checked: on, disabled } : { selected: on, disabled }}
              style={[
                styles.chip,
                {
                  backgroundColor: on ? theme.colors.brandSoft : theme.colors.background,
                  borderColor: on
                    ? theme.colors.brand
                    : error
                      ? theme.colors.danger
                      : theme.colors.border,
                },
              ]}
            >
              <Text variant="label" color={on ? 'brand' : 'primary'}>
                {o.label}
              </Text>
            </Pressable>
          );
        })}
      </View>
      {error ? (
        <Text variant="caption" color="danger" style={{ marginTop: spacing.xs }}>
          {error}
        </Text>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  row: { flexDirection: 'row', flexWrap: 'wrap', gap: spacing.sm },
  chip: {
    minHeight: 48,
    minWidth: 48,
    paddingHorizontal: spacing.lg,
    alignItems: 'center',
    justifyContent: 'center',
    borderWidth: 1,
    borderRadius: radiusToken.full,
  },
});
