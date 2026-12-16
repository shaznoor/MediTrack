import React, { useState } from 'react';
import { Pressable, StyleSheet, View } from 'react-native';

import type { MedicationForm } from '@meditrack/types';
import { spacing } from '@meditrack/ui-tokens';

import { Card, Text } from '../../components/ui';
import { useTheme } from '../../theme/useTheme';
import { MedicationIcon } from './MedicationIcon';

/** One medicine in a list: picture, an optional line above the name, and anything below it. */
export function MedicationCard({
  form,
  overline,
  title,
  onPress,
  children,
}: {
  form: MedicationForm | null;
  overline?: string | null;
  title: string;
  onPress: () => void;
  children?: React.ReactNode;
}) {
  const theme = useTheme();
  const [pressed, setPressed] = useState(false);
  return (
    <Pressable
      onPress={onPress}
      onPressIn={() => setPressed(true)}
      onPressOut={() => setPressed(false)}
      accessibilityRole="button"
      accessibilityHint="Opens details"
    >
      <Card
        style={[styles.card, pressed && { backgroundColor: theme.colors.surfaceMuted }]}
      >
        <MedicationIcon form={form} />
        <View style={styles.text}>
          {overline ? (
            <Text variant="caption" color="secondary">
              {overline}
            </Text>
          ) : null}
          <Text variant="bodyStrong">{title}</Text>
          {children}
        </View>
      </Card>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  card: { flexDirection: 'row', alignItems: 'center', gap: spacing.lg, padding: spacing.md },
  text: { flex: 1, gap: 2 },
});
