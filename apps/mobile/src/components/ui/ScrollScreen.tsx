import React from 'react';
import { KeyboardAvoidingView, ScrollView, StyleSheet } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { useTheme } from '../../theme/useTheme';
import { ScreenHeader, type ScreenHeaderProps } from './ScreenHeader';

export interface ScrollScreenProps extends ScreenHeaderProps {
  /** Tab screens end above the tab bar, which already clears the phone's navigation buttons. */
  inTabs?: boolean;
  refreshControl?: React.ComponentProps<typeof ScrollView>['refreshControl'];
  /** To scroll the screen to a part of it. */
  scrollRef?: React.Ref<React.ComponentRef<typeof ScrollView>>;
  children: React.ReactNode;
}

/** A title that stays put, with content scrolling below it: never behind the phone's own bars. */
export function ScrollScreen({ inTabs = false, refreshControl, scrollRef, children, ...header }: ScrollScreenProps) {
  const theme = useTheme();
  const insets = useSafeAreaInsets();
  return (
    // Pads by the part the keyboard really covers, whether or not Android resized the window.
    <KeyboardAvoidingView
      testID="frame"
      behavior="padding"
      style={[styles.screen, { backgroundColor: theme.colors.background }]}
    >
      <ScreenHeader {...header} />
      <ScrollView
        ref={scrollRef}
        testID="screen-scroll"
        keyboardShouldPersistTaps="handled"
        refreshControl={refreshControl}
        contentContainerStyle={{ paddingBottom: inTabs ? 0 : insets.bottom }}
      >
        {children}
      </ScrollView>
    </KeyboardAvoidingView>
  );
}

const styles = StyleSheet.create({ screen: { flex: 1 } });
