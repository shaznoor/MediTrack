import { useRouter } from 'expo-router';
import React from 'react';
import { StyleSheet, View } from 'react-native';

import { spacing } from '@meditrack/ui-tokens';

import { Badge, Card, IconButton, ScrollScreen, SectionHeader, Text } from '../../src/components/ui';
import { useTheme } from '../../src/theme/useTheme';

/** SAMPLE DATA — placeholder until doses are recorded (Phase 7). */
const SAMPLE_HISTORY = [
  { id: '1', name: 'Sample medicine A', when: 'Today, 08:00', status: 'Taken' as const },
  { id: '2', name: 'Sample medicine B', when: 'Yesterday, 13:00', status: 'Taken' as const },
  { id: '3', name: 'Sample medicine C', when: 'Yesterday, 21:00', status: 'Skipped' as const },
];

export default function HistoryScreen() {
  const theme = useTheme();
  const router = useRouter();
  return (
    <ScrollScreen
      inTabs
      title="History"
      right={<IconButton icon="settings" label="Settings" onPress={() => router.push('/settings')} />}
    >
      <View style={styles.body}>
        <Card style={{ backgroundColor: theme.colors.warningSoft }}>
          <Text variant="bodyMedium">This is example data</Text>
          <Text variant="caption" color="secondary">
            MediTrack doesn’t record doses yet. Nothing below is about you.
          </Text>
        </Card>
        <Card>
          <Text variant="caption" color="secondary">
            Doses taken, last 7 days
          </Text>
          <Text variant="display">86%</Text>
          <Text variant="caption" color="secondary">
            18 taken, 2 skipped, 1 missed
          </Text>
        </Card>
        <SectionHeader title="Recent doses" />
        {SAMPLE_HISTORY.map((h) => (
          <Card key={h.id} style={styles.row}>
            <View style={styles.text}>
              <Text variant="bodyStrong">{h.name}</Text>
              <Text variant="caption" color="secondary">
                {h.when}
              </Text>
            </View>
            <Badge label={h.status} tone={h.status === 'Taken' ? 'success' : 'warning'} />
          </Card>
        ))}
      </View>
    </ScrollScreen>
  );
}

const styles = StyleSheet.create({
  body: { paddingHorizontal: spacing.xl, gap: spacing.md, paddingBottom: spacing['3xl'] },
  row: { flexDirection: 'row', alignItems: 'center', gap: spacing.md },
  text: { flex: 1 },
});
