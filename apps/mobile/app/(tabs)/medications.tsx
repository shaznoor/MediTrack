import React from 'react';
import { ScrollView, StyleSheet, View } from 'react-native';

import { spacing } from '@meditrack/ui-tokens';

import { Avatar, Badge, Button, Card, ScreenHeader, Text, useToast } from '../../src/components/ui';
import { useTheme } from '../../src/theme/useTheme';

/** SAMPLE DATA — Phase 1 UI placeholder only. */
const SAMPLE_MEDS = [
  {
    id: '1',
    name: 'Vitamin D',
    detail: '1000 IU · tablet',
    schedule: 'Daily · 08:00',
    stock: '24 left',
    low: false,
  },
  {
    id: '2',
    name: 'Omega-3',
    detail: '1000 mg · capsule',
    schedule: 'Daily · 13:00',
    stock: '6 left',
    low: true,
  },
  {
    id: '3',
    name: 'Magnesium',
    detail: '250 mg · tablet',
    schedule: 'Daily · 21:00',
    stock: '41 left',
    low: false,
  },
];

export default function MedicationsScreen() {
  const theme = useTheme();
  const toast = useToast();
  return (
    <ScrollView style={{ backgroundColor: theme.colors.background }}>
      <ScreenHeader title="Medications" subtitle="Sample list · CRUD arrives in Phase 2" />
      <View style={styles.body}>
        {SAMPLE_MEDS.map((med) => (
          <Card key={med.id} style={styles.card}>
            <View style={styles.row}>
              <Avatar name={med.name} />
              <View style={styles.text}>
                <Text variant="bodyMedium">{med.name}</Text>
                <Text variant="caption" color="secondary">
                  {med.detail} · {med.schedule}
                </Text>
              </View>
              <Badge label={med.stock} tone={med.low ? 'warning' : 'neutral'} />
            </View>
          </Card>
        ))}
        <Button
          title="Add medication"
          onPress={() => toast('Medication CRUD arrives in Phase 2.', 'info')}
        />
        {SAMPLE_MEDS.some((m) => m.low) ? (
          <Text variant="caption" color="secondary" style={styles.note}>
            “6 left” is a sample refill-threshold warning — refill fields ship with medication CRUD.
          </Text>
        ) : null}
      </View>
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  body: { paddingHorizontal: spacing.xl, gap: spacing.md, paddingBottom: spacing['3xl'] },
  card: { gap: spacing.sm },
  row: { flexDirection: 'row', alignItems: 'center', gap: spacing.md },
  text: { flex: 1, gap: 2 },
  note: { textAlign: 'center' },
});
