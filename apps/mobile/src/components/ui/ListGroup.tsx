import React from 'react';
import { StyleSheet, View } from 'react-native';

import { spacing } from '@meditrack/ui-tokens';

import { useTheme } from '../../theme/useTheme';
import { Card } from './Card';
import { Text } from './Text';

/** One card of rows separated by hairlines. Empty children are skipped. */
export function ListGroup({ children }: { children: React.ReactNode }) {
  const theme = useTheme();
  return (
    <Card padded={false} style={styles.group}>
      {React.Children.toArray(children).map((row, i) => (
        <View
          key={i}
          style={[styles.row, i > 0 && { borderTopColor: theme.colors.border, borderTopWidth: 1 }]}
        >
          {row}
        </View>
      ))}
    </Card>
  );
}

/** A label and its value, side by side; `stacked` for text that may run long. */
export function ListRow({
  label,
  value,
  stacked = false,
}: {
  label: string;
  value: string | null;
  stacked?: boolean;
}) {
  return (
    <View style={stacked ? styles.stacked : styles.inline}>
      <Text color="secondary">{label}</Text>
      <Text
        variant={stacked || !value ? 'body' : 'bodyMedium'}
        color={value ? 'primary' : 'secondary'}
        style={stacked ? undefined : styles.value}
      >
        {value ?? 'Not specified'}
      </Text>
    </View>
  );
}

const styles = StyleSheet.create({
  group: { paddingHorizontal: spacing.lg },
  row: { minHeight: 48, justifyContent: 'center', paddingVertical: spacing.md },
  inline: { flexDirection: 'row', gap: spacing.lg },
  stacked: { gap: 2 },
  value: { flex: 1, textAlign: 'right' },
});
