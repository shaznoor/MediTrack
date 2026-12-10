import React from 'react';
import { StyleSheet, View } from 'react-native';

import { radius as radiusToken } from '@meditrack/ui-tokens';

import { useTheme } from '../../theme/useTheme';
import { Text } from './Text';

function initials(name: string): string {
  return name
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((p) => p[0]?.toUpperCase() ?? '')
    .join('');
}

export function Avatar({ name, size = 44 }: { name: string; size?: number }) {
  const theme = useTheme();
  return (
    <View
      accessibilityLabel={name}
      style={[
        styles.base,
        {
          width: size,
          height: size,
          borderRadius: radiusToken.full,
          backgroundColor: theme.colors.brandSoft,
        },
      ]}
    >
      <Text variant="bodyMedium" style={{ color: theme.colors.brand }}>
        {initials(name) || '?'}
      </Text>
    </View>
  );
}

const styles = StyleSheet.create({ base: { alignItems: 'center', justifyContent: 'center' } });
