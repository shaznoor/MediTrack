import React from 'react';
import { ScrollView, StyleSheet, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { useTheme } from '../../theme/useTheme';
import { ScreenHeader, type ScreenHeaderProps } from './ScreenHeader';

export interface ScrollScreenProps extends ScreenHeaderProps {
  /** Tab screens end above the tab bar, which already clears the phone's navigation buttons. */
  inTabs?: boolean;
  refreshControl?: React.ComponentProps<typeof ScrollView>['refreshControl'];
  children: React.ReactNode;
}

/** A title that stays put, with content scrolling below it: never behind the phone's own bars. */
export function ScrollScreen({ inTabs = false, refreshControl, children, ...header }: ScrollScreenProps) {
  const theme = useTheme();
  const insets = useSafeAreaInsets();
  return (
    <View style={[styles.screen, { backgroundColor: theme.colors.background }]}>
      <ScreenHeader {...header} />
      <ScrollView
        testID="screen-scroll"
        keyboardShouldPersistTaps="handled"
        refreshControl={refreshControl}
        contentContainerStyle={{ paddingBottom: inTabs ? 0 : insets.bottom }}
      >
        {children}
      </ScrollView>
    </View>
  );
}

const styles = StyleSheet.create({ screen: { flex: 1 } });
