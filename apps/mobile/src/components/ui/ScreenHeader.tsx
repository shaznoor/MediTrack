import React from 'react';
import { StyleSheet, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { spacing } from '@meditrack/ui-tokens';

import { IconButton } from './IconButton';
import { Text } from './Text';

export interface ScreenHeaderProps {
  /** Left out where the content below starts with its own large title. */
  title?: string;
  subtitle?: string;
  onBack?: () => void;
  /** Shown before the title, such as a profile picture. */
  leading?: React.ReactNode;
  right?: React.ReactNode;
}

/** Standard screen title bar (below safe-area inset). Back affordance optional. */
export function ScreenHeader({ title, subtitle, onBack, leading, right }: ScreenHeaderProps) {
  const insets = useSafeAreaInsets();
  return (
    <View style={[styles.base, { paddingTop: insets.top + spacing.md }]}>
      {onBack ? <IconButton icon="back" label="Go back" onPress={onBack} /> : null}
      {leading}
      <View style={styles.titles}>
        {title ? (
          <Text variant="title" accessibilityRole="header">
            {title}
          </Text>
        ) : null}
        {subtitle ? (
          <Text variant="caption" color="secondary">
            {subtitle}
          </Text>
        ) : null}
      </View>
      {right}
    </View>
  );
}

const styles = StyleSheet.create({
  base: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.md,
    minHeight: 44,
    paddingHorizontal: spacing.xl,
    paddingBottom: spacing.lg,
  },
  titles: { flex: 1 },
});
