import React from 'react';
import { StyleSheet, View, type StyleProp, type ViewProps, type ViewStyle } from 'react-native';

import { radius as radiusToken, shadows as shadowToken, spacing } from '@meditrack/ui-tokens';

import { useTheme } from '../../theme/useTheme';

export interface CardProps extends Omit<ViewProps, 'style'> {
  style?: StyleProp<ViewStyle>;
  padded?: boolean;
}

export function Card({ style, padded = true, children, ...rest }: CardProps) {
  const theme = useTheme();
  const s = shadowToken.md;
  return (
    <View
      {...rest}
      style={[
        styles.base,
        {
          backgroundColor: theme.colors.surface,
          borderColor: theme.colors.border,
          shadowColor: s.shadowColor,
          shadowOffset: s.shadowOffset,
          shadowOpacity: s.shadowOpacity,
          shadowRadius: s.shadowRadius,
          elevation: s.elevation,
        },
        padded && styles.padded,
        style,
      ]}
    >
      {children}
    </View>
  );
}

const styles = StyleSheet.create({
  base: { borderWidth: 1, borderRadius: radiusToken.lg },
  padded: { padding: spacing.lg },
});
