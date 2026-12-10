import React from 'react';
import { ActivityIndicator, StyleSheet, View } from 'react-native';

import { useTheme } from '../../theme/useTheme';
import { Text } from './Text';

export function LoadingIndicator({ label }: { label?: string }) {
  const theme = useTheme();
  return (
    <View style={styles.base} accessibilityLiveRegion="polite">
      <ActivityIndicator size="large" color={theme.colors.brand} />
      {label ? (
        <Text variant="caption" color="secondary" style={{ marginTop: 12 }}>
          {label}
        </Text>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  base: { flex: 1, alignItems: 'center', justifyContent: 'center', padding: 24 },
});
