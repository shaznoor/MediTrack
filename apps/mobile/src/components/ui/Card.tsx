import React from 'react';
import { StyleSheet, View, type StyleProp, type ViewProps, type ViewStyle } from 'react-native';

import { radius as radiusToken, spacing } from '@meditrack/ui-tokens';

import { useTheme } from '../../theme/useTheme';

export interface CardProps extends Omit<ViewProps, 'style'> {
  style?: StyleProp<ViewStyle>;
  padded?: boolean;
}

/** A soft grey block. Colour separates it from the page: no outline, no shadow. */
export function Card({ style, padded = true, children, ...rest }: CardProps) {
  const theme = useTheme();
  return (
    <View
      {...rest}
      style={[styles.base, { backgroundColor: theme.colors.surface }, padded && styles.padded, style]}
    >
      {children}
    </View>
  );
}

const styles = StyleSheet.create({
  base: { borderRadius: radiusToken.xl, borderCurve: 'continuous' },
  padded: { padding: spacing.lg },
});
