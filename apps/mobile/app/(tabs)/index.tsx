import React, { useState } from 'react';
import { ScrollView, StyleSheet, View } from 'react-native';

import { spacing } from '@meditrack/ui-tokens';
import type { DoseStatus } from '@meditrack/types';

import { Badge, Button, Card, ScreenHeader, Text } from '../../src/components/ui';
import { useTheme } from '../../src/theme/useTheme';

/** SAMPLE DATA — Phase 1 UI placeholder only. No real doses/reminders yet. */
interface SampleDose {
  id: string;
  medication: string;
  detail: string;
  time: string;
}

const SAMPLE_DOSES: SampleDose[] = [
  { id: '1', medication: 'Vitamin D', detail: '1 tablet · 1000 IU', time: '08:00' },
  { id: '2', medication: 'Omega-3', detail: '2 capsules · with food', time: '13:00' },
  { id: '3', medication: 'Magnesium', detail: '1 tablet · evening', time: '21:00' },
];

export default function TodayScreen() {
  const theme = useTheme();
  const [statusById, setStatusById] = useState<Record<string, DoseStatus>>({});
  const setStatus = (id: string, status: DoseStatus) =>
    setStatusById((prev) => ({ ...prev, [id]: status }));

  return (
    <ScrollView style={{ backgroundColor: theme.colors.background }}>
      <ScreenHeader
        title="Today"
        subtitle="Thursday, 10 December"
        right={<Badge label="UI preview" tone="brand" />}
      />
      <View style={styles.body}>
        <Card
          style={[
            styles.nextCard,
            { backgroundColor: theme.colors.brandSoft, borderColor: theme.colors.brandSoft },
          ]}
        >
          <Text variant="caption" color="brand" style={{ fontWeight: '700' }}>
            NEXT DOSE · SAMPLE
          </Text>
          <Text variant="title">Vitamin D — 08:00</Text>
          <Text variant="body" color="secondary">
            1 tablet · 1000 IU
          </Text>
        </Card>

        {SAMPLE_DOSES.map((dose) => {
          const status = statusById[dose.id];
          return (
            <Card key={dose.id} style={styles.dose}>
              <View style={styles.doseRow}>
                <View style={[styles.timeChip, { backgroundColor: theme.colors.brandSoft }]}>
                  <Text variant="bodyMedium" color="brand">
                    {dose.time}
                  </Text>
                </View>
                <View style={styles.doseText}>
                  <Text variant="bodyMedium">{dose.medication}</Text>
                  <Text variant="caption" color="secondary">
                    {dose.detail}
                  </Text>
                </View>
                {status ? (
                  <Badge
                    label={status === 'taken' ? 'Taken' : 'Skipped'}
                    tone={status === 'taken' ? 'success' : 'warning'}
                  />
                ) : null}
              </View>
              {!status ? (
                <View style={styles.doseActions}>
                  <Button
                    title="Taken"
                    onPress={() => setStatus(dose.id, 'taken')}
                    style={styles.flex}
                  />
                  <Button
                    title="Skip"
                    variant="secondary"
                    onPress={() => setStatus(dose.id, 'skipped')}
                    style={styles.flex}
                  />
                </View>
              ) : null}
            </Card>
          );
        })}
        <Text variant="caption" color="secondary" style={styles.note}>
          Sample data for design review. Real schedules and reminders arrive in Phase 2.
        </Text>
      </View>
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  body: { paddingHorizontal: spacing.xl, gap: spacing.md, paddingBottom: spacing['3xl'] },
  nextCard: { gap: spacing.xs },
  dose: { gap: spacing.md },
  doseRow: { flexDirection: 'row', alignItems: 'center', gap: spacing.md },
  timeChip: {
    width: 64,
    alignItems: 'center',
    paddingVertical: spacing.sm,
    borderRadius: 12,
  },
  doseText: { flex: 1, gap: 2 },
  doseActions: { flexDirection: 'row', gap: spacing.md },
  flex: { flex: 1 },
  note: { textAlign: 'center' },
});
