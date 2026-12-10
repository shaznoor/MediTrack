import React from 'react';
import { ScrollView, StyleSheet, View } from 'react-native';

import { spacing } from '@meditrack/ui-tokens';

import { Avatar, Badge, Card, ScreenHeader, Text } from '../../src/components/ui';
import { useTheme } from '../../src/theme/useTheme';

/** SAMPLE DATA — Phase 1 UI placeholder only. Adherence math arrives in Phase 3. */
const SAMPLE_HISTORY = [
  { id: '1', name: 'Vitamin D', when: 'Today · 08:00', status: 'Taken' as const },
  { id: '2', name: 'Omega-3', when: 'Yesterday · 13:00', status: 'Taken' as const },
  { id: '3', name: 'Magnesium', when: 'Yesterday · 21:00', status: 'Skipped' as const },
];

export default function HistoryScreen() {
  const theme = useTheme();
  return (
    <ScrollView style={{ backgroundColor: theme.colors.background }}>
      <ScreenHeader title="History" subtitle="Past doses & adherence · sample" />
      <View style={styles.body}>
        <Card
          style={[
            styles.summary,
            { backgroundColor: theme.colors.successSoft, borderColor: theme.colors.successSoft },
          ]}
        >
          <Text variant="caption" color="success" style={{ fontWeight: '700' }}>
            ADHERENCE · LAST 7 DAYS (SAMPLE)
          </Text>
          <Text variant="display">86%</Text>
          <Text variant="body" color="secondary">
            18 taken · 2 skipped · 1 missed — counts shown with percentages.
          </Text>
        </Card>

        {SAMPLE_HISTORY.map((h) => (
          <Card key={h.id} style={styles.rowCard}>
            <View style={styles.row}>
              <Avatar name={h.name} size={40} />
              <View style={styles.text}>
                <Text variant="bodyMedium">{h.name}</Text>
                <Text variant="caption" color="secondary">
                  {h.when}
                </Text>
              </View>
              <Badge label={h.status} tone={h.status === 'Taken' ? 'success' : 'warning'} />
            </View>
          </Card>
        ))}
      </View>
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  body: { paddingHorizontal: spacing.xl, gap: spacing.md, paddingBottom: spacing['3xl'] },
  summary: { gap: spacing.xs },
  rowCard: {},
  row: { flexDirection: 'row', alignItems: 'center', gap: spacing.md },
  text: { flex: 1, gap: 2 },
});
