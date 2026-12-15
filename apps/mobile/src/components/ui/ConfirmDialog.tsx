import React from 'react';
import { StyleSheet, View } from 'react-native';

import { spacing } from '@meditrack/ui-tokens';

import { Button } from './Button';
import { Modal } from './Modal';
import { Text } from './Text';

export interface ConfirmDialogProps {
  visible: boolean;
  title: string;
  message: string;
  confirmLabel: string;
  cancelLabel?: string;
  destructive?: boolean;
  busy?: boolean;
  onConfirm: () => void;
  onCancel: () => void;
}

/** Explicit yes/no step before an action. Cannot be dismissed while the action runs. */
export function ConfirmDialog({
  visible,
  title,
  message,
  confirmLabel,
  cancelLabel = 'Cancel',
  destructive = false,
  busy = false,
  onConfirm,
  onCancel,
}: ConfirmDialogProps) {
  return (
    <Modal visible={visible} title={title} onClose={busy ? () => undefined : onCancel}>
      <View style={styles.body}>
        <Text color="secondary">{message}</Text>
        <Button
          title={confirmLabel}
          variant={destructive ? 'danger' : 'primary'}
          loading={busy}
          onPress={onConfirm}
        />
        <Button title={cancelLabel} variant="ghost" disabled={busy} onPress={onCancel} />
      </View>
    </Modal>
  );
}

const styles = StyleSheet.create({ body: { gap: spacing.md } });
