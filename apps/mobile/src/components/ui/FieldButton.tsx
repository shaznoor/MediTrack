import React from 'react';
import { Pressable, StyleSheet, View } from 'react-native';

import { radius as radiusToken, spacing } from '@meditrack/ui-tokens';

import { useTheme } from '../../theme/useTheme';
import { Icon, type IconName } from './Icon';
import { Text } from './Text';

/** Input-shaped button for values chosen from a picker rather than typed. */
export function FieldButton({
  label,
  text,
  placeholder,
  icon,
  error,
  onPress,
}: {
  label: string;
  text: string | null;
  placeholder: string;
  icon: IconName;
  error?: string;
  onPress: () => void;
}) {
  const theme = useTheme();
  return (
    <View>
      <Text variant="label" style={{ marginBottom: spacing.xs }}>
        {label}
      </Text>
      <Pressable
        onPress={onPress}
        accessibilityRole="button"
        accessibilityLabel={`${label}: ${text ?? placeholder}${error ? `. ${error}` : ''}`}
        style={[
          styles.field,
          {
            backgroundColor: theme.colors.background,
            borderColor: error ? theme.colors.danger : theme.colors.border,
          },
        ]}
      >
        <Text color={text ? 'primary' : 'secondary'} style={styles.text}>
          {text ?? placeholder}
        </Text>
        <Icon name={icon} size={20} color={theme.colors.textSecondary} />
      </Pressable>
      {error ? (
        <Text variant="caption" color="danger" style={{ marginTop: spacing.xs }}>
          {error}
        </Text>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  field: {
    minHeight: 52,
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm,
    borderWidth: 1,
    borderRadius: radiusToken.lg,
    paddingHorizontal: spacing.lg,
  },
  text: { flex: 1 },
});
