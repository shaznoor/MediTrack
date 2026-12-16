import React, { useState } from 'react';
import { Keyboard, Pressable, ScrollView, StyleSheet } from 'react-native';

import { spacing } from '@meditrack/ui-tokens';

import { useTheme } from '../../theme/useTheme';
import { BottomSheet } from './BottomSheet';
import { FieldButton } from './FieldButton';
import { Icon } from './Icon';
import { Text } from './Text';

const NOT_SPECIFIED = 'Not specified';

/** Optional single choice from a fixed list; null = not specified. */
export function SelectField<T extends string>({
  label,
  options,
  value,
  onChange,
  error,
}: {
  label: string;
  options: Record<T, string>;
  value: T | null;
  onChange: (value: T | null) => void;
  error?: string;
}) {
  const theme = useTheme();
  const [open, setOpen] = useState(false);
  const choices: [T | null, string][] = [
    [null, NOT_SPECIFIED],
    ...(Object.entries(options) as [T, string][]),
  ];
  return (
    <>
      <FieldButton
        label={label}
        text={value && options[value]}
        placeholder={NOT_SPECIFIED}
        icon="chevron-down"
        error={error}
        onPress={() => {
          Keyboard.dismiss();
          setOpen(true);
        }}
      />
      <BottomSheet visible={open} title={label} onClose={() => setOpen(false)}>
        <ScrollView style={styles.list}>
          {choices.map(([v, text]) => {
            const selected = v === value;
            return (
              <Pressable
                key={text}
                accessibilityRole="radio"
                accessibilityState={{ selected }}
                onPress={() => {
                  onChange(v);
                  setOpen(false);
                }}
                style={[styles.option, { borderBottomColor: theme.colors.border }]}
              >
                <Text color={selected ? 'brand' : 'primary'} style={styles.text}>
                  {text}
                </Text>
                {selected ? <Icon name="check" size={20} color={theme.colors.brandText} /> : null}
              </Pressable>
            );
          })}
        </ScrollView>
      </BottomSheet>
    </>
  );
}

const styles = StyleSheet.create({
  list: { maxHeight: 440 },
  option: {
    minHeight: 52,
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  text: { flex: 1 },
});
