import React from 'react';
import { Modal as RNModal, Pressable, StyleSheet } from 'react-native';

import { radius as radiusToken, spacing } from '@meditrack/ui-tokens';

import { useTheme } from '../../theme/useTheme';
import { Text } from './Text';

export interface ModalProps {
  visible: boolean;
  title?: string;
  onClose: () => void;
  children: React.ReactNode;
}

/** Centred dialog over a dimmed overlay. */
export function Modal({ visible, title, onClose, children }: ModalProps) {
  const theme = useTheme();
  return (
    <RNModal visible={visible} transparent animationType="fade" onRequestClose={onClose}>
      <Pressable
        style={[styles.overlay, { backgroundColor: theme.colors.overlay }]}
        onPress={onClose}
        accessibilityLabel="Close dialog"
      >
        <Pressable
          style={[styles.card, { backgroundColor: theme.colors.elevated }]}
          onPress={(e) => e.stopPropagation()}
        >
          {title ? (
            <Text variant="heading" style={styles.title}>
              {title}
            </Text>
          ) : null}
          {children}
        </Pressable>
      </Pressable>
    </RNModal>
  );
}

const styles = StyleSheet.create({
  overlay: { flex: 1, alignItems: 'center', justifyContent: 'center', padding: spacing.lg },
  card: { width: '100%', maxWidth: 420, borderRadius: radiusToken['2xl'], padding: spacing.xl },
  title: { marginBottom: spacing.md },
});
