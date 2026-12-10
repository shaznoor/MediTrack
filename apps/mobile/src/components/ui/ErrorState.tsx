import React from 'react';
import { StyleSheet, View } from 'react-native';

import { spacing } from '@meditrack/ui-tokens';

import { useTheme } from '../../theme/useTheme';
import { Button } from './Button';
import { Icon } from './Icon';
import { Text } from './Text';

export function ErrorState({
  title = 'Something went wrong',
  message = 'Please try again. Your medication data is safe.',
  onRetry,
}: {
  title?: string;
  message?: string;
  onRetry?: () => void;
}) {
  const theme = useTheme();
  return (
    <View style={styles.base}>
      <View style={[styles.iconWrap, { backgroundColor: theme.colors.dangerSoft }]}>
        <Icon name="warning" size={28} color={theme.colors.danger} />
      </View>
      <Text variant="heading" style={styles.title}>
        {title}
      </Text>
      <Text variant="body" color="secondary" style={styles.message}>
        {message}
      </Text>
      {onRetry ? <Button title="Try again" variant="secondary" onPress={onRetry} /> : null}
    </View>
  );
}

const styles = StyleSheet.create({
  base: { alignItems: 'center', justifyContent: 'center', padding: spacing['2xl'] },
  iconWrap: {
    width: 64,
    height: 64,
    borderRadius: 32,
    alignItems: 'center',
    justifyContent: 'center',
    marginBottom: spacing.lg,
  },
  title: { textAlign: 'center', marginBottom: spacing.sm },
  message: { textAlign: 'center', marginBottom: spacing.lg },
});
