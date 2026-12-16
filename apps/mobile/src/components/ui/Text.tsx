import React from 'react';
import { Text as RNText, type TextProps as RNTextProps, type TextStyle } from 'react-native';

import type { textStyles } from '@meditrack/ui-tokens';

import { useTheme } from '../../theme/useTheme';

export type TextVariant = keyof typeof textStyles;

export interface TextProps extends RNTextProps {
  variant?: TextVariant;
  color?: 'primary' | 'secondary' | 'brand' | 'danger' | 'success';
  style?: TextStyle;
}

/** Themed text primitive. All screens use this instead of raw RN Text. */
export function Text({ variant = 'body', color = 'primary', style, ...rest }: TextProps) {
  const { colors, text } = useTheme();
  const tint = {
    primary: colors.textPrimary,
    secondary: colors.textSecondary,
    brand: colors.brandText,
    danger: colors.danger,
    success: colors.success,
  }[color];
  return <RNText {...rest} style={[text[variant], { color: tint }, style]} />;
}
