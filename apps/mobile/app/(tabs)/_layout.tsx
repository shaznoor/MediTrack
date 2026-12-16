import { Tabs } from 'expo-router';
import React from 'react';

import { Icon, type IconName } from '../../src/components/ui';
import { useTheme } from '../../src/theme/useTheme';

function tabIcon(name: IconName) {
  return function TabIcon({ color, size }: { focused: boolean; color: unknown; size: number }) {
    return <Icon name={name} size={size} color={typeof color === 'string' ? color : '#227a70'} />;
  };
}

export default function TabsLayout() {
  const theme = useTheme();
  return (
    <Tabs
      screenOptions={{
        headerShown: false,
        tabBarActiveTintColor: theme.colors.brand,
        tabBarInactiveTintColor: theme.colors.textSecondary,
        tabBarStyle: { backgroundColor: theme.colors.surface, borderTopColor: theme.colors.border },
        // Cancels the tab's own 5pt side padding, so "Medications" fits on a 360pt-wide phone.
        tabBarLabelStyle: { fontSize: 12, fontWeight: '600', marginHorizontal: -5 },
      }}
    >
      <Tabs.Screen name="index" options={{ title: 'Today', tabBarIcon: tabIcon('home') }} />
      <Tabs.Screen
        name="medications"
        options={{ title: 'Medications', tabBarIcon: tabIcon('pill') }}
      />
      <Tabs.Screen
        name="schedule"
        options={{ title: 'Schedule', tabBarIcon: tabIcon('calendar') }}
      />
      <Tabs.Screen name="history" options={{ title: 'History', tabBarIcon: tabIcon('history') }} />
      <Tabs.Screen
        name="settings"
        options={{ title: 'Settings', tabBarIcon: tabIcon('settings') }}
      />
    </Tabs>
  );
}
