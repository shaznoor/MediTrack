import React from 'react';
import { StyleSheet } from 'react-native';

import { spacing } from '@meditrack/ui-tokens';

import { Card, Text } from '../../components/ui';
import { useTheme } from '../../theme/useTheme';

/** Inline notice shown above a form, list or details. */
export function Notice({ title, children }: { title: string; children: React.ReactNode }) {
  const theme = useTheme();
  return (
    <Card style={[styles.base, { borderColor: theme.colors.warning }]}>
      <Text variant="bodyMedium">{title}</Text>
      {children}
    </Card>
  );
}

const styles = StyleSheet.create({ base: { gap: spacing.sm } });
