import React, { createContext, useCallback, useContext, useEffect, useRef, useState } from 'react';
import { Animated, StyleSheet } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { radius as radiusToken, spacing } from '@meditrack/ui-tokens';

import { useTheme } from '../../theme/useTheme';
import { Icon } from './Icon';
import { Text } from './Text';

type ToastTone = 'info' | 'success' | 'error';
interface ToastState {
  message: string;
  tone: ToastTone;
  key: number;
}

const ToastContext = createContext<(message: string, tone?: ToastTone) => void>(() => undefined);
export const useToast = () => useContext(ToastContext);

export function ToastProvider({ children }: { children: React.ReactNode }) {
  const theme = useTheme();
  const insets = useSafeAreaInsets();
  const [toast, setToast] = useState<ToastState | null>(null);
  const [opacity] = useState(() => new Animated.Value(0));
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(
    () => () => {
      if (timer.current) clearTimeout(timer.current);
    },
    [],
  );

  const show = useCallback(
    (message: string, tone: ToastTone = 'info') => {
      if (timer.current) clearTimeout(timer.current);
      setToast({ message, tone, key: Date.now() });
      Animated.timing(opacity, { toValue: 1, duration: 180, useNativeDriver: true }).start();
      timer.current = setTimeout(() => {
        Animated.timing(opacity, { toValue: 0, duration: 200, useNativeDriver: true }).start(() =>
          setToast(null),
        );
      }, 3200);
    },
    [opacity],
  );

  const iconColor =
    toast?.tone === 'success'
      ? theme.colors.success
      : toast?.tone === 'error'
        ? theme.colors.danger
        : theme.colors.brandText;
  const iconName =
    toast?.tone === 'success' ? 'check' : toast?.tone === 'error' ? 'warning' : 'info';

  return (
    <ToastContext.Provider value={show}>
      {children}
      {toast ? (
        <Animated.View
          key={toast.key}
          pointerEvents="none"
          style={[
            styles.base,
            {
              bottom: Math.max(insets.bottom, spacing.md) + spacing.md,
              backgroundColor: theme.colors.elevated,
              borderColor: theme.colors.border,
              opacity,
            },
          ]}
        >
          <Icon name={iconName} size={20} color={iconColor} />
          <Text variant="bodyMedium" style={styles.message}>
            {toast.message}
          </Text>
        </Animated.View>
      ) : null}
    </ToastContext.Provider>
  );
}

const styles = StyleSheet.create({
  base: {
    position: 'absolute',
    left: spacing.lg,
    right: spacing.lg,
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm,
    borderWidth: 1,
    borderRadius: radiusToken.lg,
    paddingHorizontal: spacing.lg,
    paddingVertical: spacing.md,
  },
  message: { flex: 1 },
});
