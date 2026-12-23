import React, { useEffect, useState } from 'react';
import {
  BackHandler,
  Keyboard,
  KeyboardAvoidingView,
  ScrollView,
  StyleSheet,
  View,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { spacing } from '@meditrack/ui-tokens';

import { useTheme } from '../../theme/useTheme';
import { Button, type ButtonVariant } from './Button';
import { ConfirmDialog } from './ConfirmDialog';
import { ScreenHeader } from './ScreenHeader';
import { Text } from './Text';

/** Frame for a full-screen form: header, scrolling fields, save bar, and leaving without losing changes. */
export function FormScreen({
  title,
  saveLabel,
  saveVariant,
  saving,
  isDirty,
  problem,
  onSave,
  onClose,
  children,
}: {
  title: string;
  saveLabel: string;
  saveVariant?: ButtonVariant;
  saving: boolean;
  isDirty: boolean;
  problem: string | null;
  onSave: () => void;
  onClose: () => void;
  children: React.ReactNode;
}) {
  const theme = useTheme();
  const insets = useSafeAreaInsets();
  const [confirmLeave, setConfirmLeave] = useState(false);
  const [keyboardOpen, setKeyboardOpen] = useState(false);

  useEffect(() => {
    const subs = [
      Keyboard.addListener('keyboardDidShow', () => setKeyboardOpen(true)),
      Keyboard.addListener('keyboardDidHide', () => setKeyboardOpen(false)),
    ];
    return () => subs.forEach((s) => s.remove());
  }, []);

  const leave = () => {
    if (saving) return;
    if (isDirty) setConfirmLeave(true);
    else onClose();
  };

  // Android back button must not silently discard typed details.
  useEffect(() => {
    const sub = BackHandler.addEventListener('hardwareBackPress', () => {
      if (saving) return true;
      if (!isDirty) return false;
      setConfirmLeave(true);
      return true;
    });
    return () => sub.remove();
  }, [isDirty, saving]);

  return (
    <KeyboardAvoidingView
      // Pads by the part the keyboard really covers: nothing where Android has already
      // resized the window, its full height where the app draws edge to edge.
      testID="frame"
      behavior="padding"
      style={[styles.flex, { backgroundColor: theme.colors.background }]}
    >
      <ScreenHeader title={title} onBack={leave} />
      <ScrollView
        style={styles.flex}
        contentContainerStyle={styles.body}
        keyboardShouldPersistTaps="handled"
      >
        {children}
      </ScrollView>
      <View
        testID="form-save-bar"
        style={[
          styles.footer,
          {
            borderTopColor: theme.colors.border,
            // The keyboard covers the phone's own bar, so no room is left for it then.
            paddingBottom: (keyboardOpen ? 0 : insets.bottom) + spacing.md,
          },
        ]}
      >
        {problem ? (
          <View accessibilityLiveRegion="polite">
            <Text variant="caption" color="danger">
              {problem}
            </Text>
          </View>
        ) : null}
        <View style={styles.row}>
          <Button
            title="Cancel"
            variant="secondary"
            disabled={saving}
            onPress={leave}
            style={styles.flex}
          />
          <Button title={saveLabel} variant={saveVariant} loading={saving} onPress={onSave} style={styles.flex} />
        </View>
      </View>
      <ConfirmDialog
        visible={confirmLeave}
        title="Discard changes?"
        message="What you’ve entered hasn’t been saved."
        confirmLabel="Discard"
        cancelLabel="Keep editing"
        destructive
        onConfirm={onClose}
        onCancel={() => setConfirmLeave(false)}
      />
    </KeyboardAvoidingView>
  );
}

const styles = StyleSheet.create({
  flex: { flex: 1 },
  body: { paddingHorizontal: spacing.xl, paddingBottom: spacing['2xl'], gap: spacing.lg },
  row: { flexDirection: 'row', gap: spacing.md },
  footer: {
    borderTopWidth: StyleSheet.hairlineWidth,
    paddingHorizontal: spacing.xl,
    paddingTop: spacing.md,
    gap: spacing.sm,
  },
});
