import React from 'react';
import { StyleSheet, View } from 'react-native';

import { fonts, radius as radiusToken, spacing } from '@meditrack/ui-tokens';

import { useTheme } from '../../theme/useTheme';
import { Text } from './Text';

export type BadgeTone = 'brand' | 'success' | 'warning' | 'danger' | 'neutral';

export function Badge({ label, tone = 'neutral' }: { label: string; tone?: BadgeTone }) {
  const theme = useTheme();
  const bg =
    tone === 'brand'
      ? theme.colors.brandSoft
      : tone === 'success'
        ? theme.colors.successSoft
        : tone === 'warning'
          ? theme.colors.warningSoft
          : tone === 'danger'
            ? theme.colors.dangerSoft
            : theme.colors.surfaceMuted;
  const fg =
    tone === 'brand'
      ? theme.colors.brandText
      : tone === 'success'
        ? theme.colors.success
        : tone === 'warning'
          ? theme.colors.warning
          : tone === 'danger'
            ? theme.colors.danger
            : theme.colors.textSecondary;
  return (
    <View style={[styles.base, { backgroundColor: bg }]}>
      <Text variant="caption" style={{ color: fg, fontFamily: fonts.medium }}>
        {label}
      </Text>
    </View>
  );
}

const styles = StyleSheet.create({
  base: {
    alignSelf: 'flex-start',
    paddingHorizontal: spacing.md,
    paddingVertical: 2,
    borderRadius: radiusToken.full,
  },
});
