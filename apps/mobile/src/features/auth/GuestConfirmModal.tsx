import React from 'react';
import { StyleSheet, View } from 'react-native';

import { spacing } from '@meditrack/ui-tokens';

import { Button, Modal, Text } from '../../components/ui';

/**
 * Guest-mode interstitial (SECURITY.md §4): anonymous accounts have NO
 * recovery if the device/session is lost. Shown before guest sign-in.
 */
export function GuestConfirmModal({
  visible,
  busy,
  onCancel,
  onConfirm,
}: {
  visible: boolean;
  busy: boolean;
  onCancel: () => void;
  onConfirm: () => void;
}) {
  return (
    <Modal visible={visible} title="Continue as guest?" onClose={onCancel}>
      <View style={styles.body}>
        <Text variant="body" color="secondary">
          You can use MediTrack right away without an account. But a guest account has{' '}
          <Text variant="bodyMedium">no recovery</Text>: if you lose this device or clear the app,
          your guest data can’t be restored.
        </Text>
        <Text variant="body" color="secondary">
          You can upgrade to a permanent account later — your data stays attached to the same
          account when you link an email or sign-in method.
        </Text>
        <Button title="I understand — continue as guest" loading={busy} onPress={onConfirm} />
        <Button title="Create a secure account instead" variant="ghost" onPress={onCancel} />
      </View>
    </Modal>
  );
}

const styles = StyleSheet.create({ body: { gap: spacing.md } });
