import React, { forwardRef } from 'react';
import { StyleSheet, TextInput as RNTextInput, View, type TextInputProps } from 'react-native';

import { fonts, radius as radiusToken, spacing } from '@meditrack/ui-tokens';

import { useTheme } from '../../theme/useTheme';
import { Text } from './Text';

export interface InputProps extends TextInputProps {
  label?: string;
  error?: string;
  hint?: string;
}

/** Labelled text input with error/hint states. RHF-bound via Controller in screens. */
export const Input = forwardRef<React.ElementRef<typeof RNTextInput>, InputProps>(function Input(
  { label, error, hint, style, ...rest },
  ref,
) {
  const theme = useTheme();
  return (
    <View style={styles.wrap}>
      {label ? (
        <Text variant="label" style={{ marginBottom: spacing.xs }}>
          {label}
        </Text>
      ) : null}
      <RNTextInput
        // Screen readers name the field by its visible label, and read the error or hint after it.
        accessibilityLabel={label}
        accessibilityHint={error ?? hint}
        {...rest}
        ref={ref}
        placeholderTextColor={theme.colors.textSecondary}
        style={[
          styles.field,
          {
            backgroundColor: theme.colors.background,
            borderColor: error ? theme.colors.danger : theme.colors.border,
            color: theme.colors.textPrimary,
          },
          style,
        ]}
      />
      {error ? (
        <Text variant="caption" color="danger" style={{ marginTop: spacing.xs }}>
          {error}
        </Text>
      ) : hint ? (
        <Text variant="caption" color="secondary" style={{ marginTop: spacing.xs }}>
          {hint}
        </Text>
      ) : null}
    </View>
  );
});

const styles = StyleSheet.create({
  wrap: { width: '100%' },
  field: {
    minHeight: 52,
    borderWidth: 1,
    borderRadius: radiusToken.lg,
    paddingHorizontal: spacing.lg,
    paddingVertical: spacing.md,
    fontSize: 16,
    fontFamily: fonts.regular,
  },
});
