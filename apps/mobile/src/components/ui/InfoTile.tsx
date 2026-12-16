import React from 'react';
import { StyleSheet, View } from 'react-native';

import { spacing, type Tone } from '@meditrack/ui-tokens';

import { useTheme } from '../../theme/useTheme';
import { Card } from './Card';
import { Icon, type IconName } from './Icon';
import { Text } from './Text';

/** One key fact. Place two side by side in a row. */
export function InfoTile({
  icon,
  tone,
  value,
  label,
}: {
  icon: IconName;
  tone: Tone;
  value: string;
  label: string;
}) {
  const theme = useTheme();
  return (
    <Card style={styles.base}>
      <Icon name={icon} size={22} color={theme.tones[tone].icon} />
      <View style={styles.text}>
        <Text variant="bodyStrong">{value}</Text>
        <Text variant="caption" color="secondary">
          {label}
        </Text>
      </View>
    </Card>
  );
}

const styles = StyleSheet.create({
  base: { flex: 1, flexDirection: 'row', alignItems: 'center', gap: spacing.md },
  text: { flex: 1 },
});
