import React from 'react';
import { Text as RNText, type TextProps as RNTextProps, type TextStyle } from 'react-native';

import { useTheme } from '../../theme/useTheme';

export type TextVariant =
  'display' | 'title' | 'heading' | 'body' | 'bodyMedium' | 'caption' | 'label';

export interface TextProps extends RNTextProps {
  variant?: TextVariant;
  color?: 'primary' | 'secondary' | 'brand' | 'danger' | 'success';
  style?: TextStyle;
}

/** Themed text primitive. All screens use this instead of raw RN Text. */
export function Text({ variant = 'body', color = 'primary', style, ...rest }: TextProps) {
  const theme = useTheme();
  const paletteColor =
    color === 'primary'
      ? theme.colors.textPrimary
      : color === 'secondary'
        ? theme.colors.textSecondary
        : color === 'brand'
          ? theme.colors.brand
          : color === 'danger'
            ? theme.colors.danger
            : theme.colors.success;
  return <RNText {...rest} style={[theme.text[variant], { color: paletteColor }, style]} />;
}
