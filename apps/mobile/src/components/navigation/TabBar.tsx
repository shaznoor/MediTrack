import type { Tabs } from 'expo-router';
import { useRouter } from 'expo-router';
import React from 'react';
import { Pressable, StyleSheet, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { radius as radiusToken, spacing } from '@meditrack/ui-tokens';

import { useTheme } from '../../theme/useTheme';
import { Icon, Text, type IconName } from '../ui';

type TabBarProps = Parameters<NonNullable<React.ComponentProps<typeof Tabs>['tabBar']>>[0];

const TABS: Record<string, { label: string; icon: IconName; active: IconName }> = {
  index: { label: 'Today', icon: 'home', active: 'home-active' },
  medications: { label: 'Medications', icon: 'pill', active: 'pill' },
  history: { label: 'History', icon: 'history', active: 'history-active' },
};

/** The bottom bar: the app's three places, and adding a medication from any of them. */
export function TabBar({ state, emitter, navigateToTab }: TabBarProps) {
  const theme = useTheme();
  const insets = useSafeAreaInsets();
  const router = useRouter();

  const tabs = state.routes.map((route, i) => {
    const tab = TABS[route.name];
    if (!tab) return null;
    const focused = state.index === i;
    return (
      <Pressable
        key={route.key}
        accessibilityRole="tab"
        accessibilityLabel={tab.label}
        accessibilityState={{ selected: focused }}
        onPress={() => {
          const event = emitter.emit({
            type: 'tabPress',
            target: route.key,
            canPreventDefault: true,
          });
          if (!focused && !event.defaultPrevented) navigateToTab(route.key);
        }}
        style={styles.item}
      >
        <Icon
          name={focused ? tab.active : tab.icon}
          size={24}
          color={focused ? theme.colors.brandText : theme.colors.textSecondary}
        />
        <Text
          variant="caption"
          color={focused ? 'brand' : 'secondary'}
          numberOfLines={1}
          // The bar can't grow; its icons and screen-reader names carry the meaning at larger sizes.
          maxFontSizeMultiplier={1.2}
          style={styles.label}
        >
          {tab.label}
        </Text>
      </Pressable>
    );
  });
  // After the first two tabs, so the button sits among them as in the design.
  tabs.splice(
    2,
    0,
    <View key="add" style={styles.item}>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel="Add medication"
        onPress={() => router.push('/medication/new')}
        style={[styles.add, { backgroundColor: theme.colors.brand }]}
      >
        <Icon name="add" size={30} color={theme.colors.textOnBrand} />
      </Pressable>
    </View>,
  );

  return (
    <View
      accessibilityRole="tablist"
      style={[
        styles.bar,
        {
          backgroundColor: theme.colors.background,
          borderTopColor: theme.colors.border,
          paddingBottom: insets.bottom,
        },
      ]}
    >
      {tabs}
    </View>
  );
}

const styles = StyleSheet.create({
  bar: { flexDirection: 'row', borderTopWidth: StyleSheet.hairlineWidth },
  item: { flex: 1, minHeight: 68, alignItems: 'center', justifyContent: 'center', gap: 2 },
  label: { fontSize: 12, marginHorizontal: -spacing.xs },
  add: {
    width: 52,
    height: 52,
    borderRadius: radiusToken.full,
    alignItems: 'center',
    justifyContent: 'center',
  },
});
