import React from 'react';
import { ScrollView, StyleSheet, View } from 'react-native';

import { spacing } from '@meditrack/ui-tokens';

import { Badge, Card, ScreenHeader, Text } from '../../src/components/ui';
import { useTheme } from '../../src/theme/useTheme';

/** SAMPLE DATA — Phase 1 UI placeholder only. */
const AGENDA: { day: string; items: { time: string; name: string; detail: string }[] }[] = [
  {
    day: 'Today',
    items: [
      { time: '08:00', name: 'Vitamin D', detail: '1 tablet' },
      { time: '13:00', name: 'Omega-3', detail: '2 capsules' },
      { time: '21:00', name: 'Magnesium', detail: '1 tablet' },
    ],
  },
  {
    day: 'Tomorrow',
    items: [
      { time: '08:00', name: 'Vitamin D', detail: '1 tablet' },
      { time: '13:00', name: 'Omega-3', detail: '2 capsules' },
    ],
  },
];

export default function ScheduleScreen() {
  const theme = useTheme();
  return (
    <ScrollView style={{ backgroundColor: theme.colors.background }}>
      <ScreenHeader title="Schedule" subtitle="Upcoming doses · sample agenda" />
      <View style={styles.body}>
        {AGENDA.map((section) => (
          <View key={section.day} style={styles.section}>
            <View style={styles.sectionHead}>
              <Text variant="heading">{section.day}</Text>
              <Badge label={`${section.items.length} doses`} tone="brand" />
            </View>
            {section.items.map((item) => (
              <Card key={`${section.day}-${item.time}-${item.name}`} style={styles.rowCard}>
                <View style={styles.row}>
                  <Text variant="bodyMedium" color="brand" style={styles.time}>
                    {item.time}
                  </Text>
                  <View style={styles.text}>
                    <Text variant="bodyMedium">{item.name}</Text>
                    <Text variant="caption" color="secondary">
                      {item.detail}
                    </Text>
                  </View>
                </View>
              </Card>
            ))}
          </View>
        ))}
        <Text variant="caption" color="secondary" style={styles.note}>
          Real occurrence expansion (with home/device timezone modes) arrives in Phase 2.
        </Text>
      </View>
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  body: { paddingHorizontal: spacing.xl, gap: spacing.xl, paddingBottom: spacing['3xl'] },
  section: { gap: spacing.md },
  sectionHead: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' },
  rowCard: {},
  row: { flexDirection: 'row', alignItems: 'center', gap: spacing.md },
  time: { width: 56 },
  text: { flex: 1, gap: 2 },
  note: { textAlign: 'center' },
});
