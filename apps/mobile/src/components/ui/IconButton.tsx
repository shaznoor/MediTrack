import React, { useState } from 'react';
import { Pressable, StyleSheet } from 'react-native';

import { radius as radiusToken } from '@meditrack/ui-tokens';

import { useTheme } from '../../theme/useTheme';
import { Icon, type IconName } from './Icon';

/** Round icon-only button. `label` is what screen readers say. */
export function IconButton({
  icon,
  label,
  onPress,
  disabled = false,
}: {
  icon: IconName;
  label: string;
  onPress: () => void;
  disabled?: boolean;
}) {
  const theme = useTheme();
  const [pressed, setPressed] = useState(false);
  return (
    <Pressable
      onPress={onPress}
      onPressIn={() => setPressed(true)}
      onPressOut={() => setPressed(false)}
      disabled={disabled}
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={{ disabled }}
      hitSlop={4}
      style={[
        styles.base,
        {
          backgroundColor: pressed ? theme.colors.surfaceMuted : theme.colors.surface,
          opacity: disabled ? 0.5 : 1,
        },
      ]}
    >
      <Icon name={icon} size={22} color={theme.colors.textPrimary} />
    </Pressable>
  );
}

const styles = StyleSheet.create({
  base: {
    width: 44,
    height: 44,
    borderRadius: radiusToken.full,
    alignItems: 'center',
    justifyContent: 'center',
  },
});
