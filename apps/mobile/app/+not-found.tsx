import { useRouter } from 'expo-router';
import React from 'react';
import { View } from 'react-native';

import { EmptyState } from '../src/components/ui';
import { useTheme } from '../src/theme/useTheme';

export default function NotFoundScreen() {
  const theme = useTheme();
  const router = useRouter();
  return (
    <View style={{ flex: 1, backgroundColor: theme.colors.background }}>
      <EmptyState
        icon="info"
        title="Page not found"
        message="This screen doesn’t exist yet in the Phase 1 preview."
        actionLabel="Go to Today"
        onAction={() => router.replace('/(tabs)')}
      />
    </View>
  );
}
