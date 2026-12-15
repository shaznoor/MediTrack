import React, { useEffect, useState } from 'react';
import {
  BackHandler,
  KeyboardAvoidingView,
  Platform,
  ScrollView,
  StyleSheet,
  View,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { spacing } from '@meditrack/ui-tokens';

import { useTheme } from '../../theme/useTheme';
import { Button } from './Button';
import { ConfirmDialog } from './ConfirmDialog';
import { ScreenHeader } from './ScreenHeader';
import { Text } from './Text';

/** Frame for a full-screen form: header, scrolling fields, save bar, and leaving without losing changes. */
export function FormScreen({
  title,
  saveLabel,
  saving,
  isDirty,
  problem,
  onSave,
  onClose,
  children,
}: {
  title: string;
  saveLabel: string;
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
      // Android resizes the window for the keyboard itself; padding there counts it twice.
      behavior={Platform.OS === 'ios' ? 'padding' : undefined}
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
        style={[
          styles.footer,
          {
            borderTopColor: theme.colors.border,
            paddingBottom: Math.max(insets.bottom, spacing.md),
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
          <Button title={saveLabel} loading={saving} onPress={onSave} style={styles.flex} />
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
