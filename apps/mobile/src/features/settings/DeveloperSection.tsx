import * as Crypto from 'expo-crypto';
import React, { useState } from 'react';
import { StyleSheet, View } from 'react-native';

import { spacing } from '@meditrack/ui-tokens';

import { Badge, BottomSheet, Button, Card, Modal, SectionHeader, Skeleton, Text } from '../../components/ui';
import { deleteExpoFile, openExpoDriver } from '../../data/local/expo-driver';
import { checkLocalDatabase } from '../../data/local/self-check';

/** Spikes and design-system previews. Rendered in development builds only. */
export function DeveloperSection() {
  const [sheetOpen, setSheetOpen] = useState(false);
  const [modalOpen, setModalOpen] = useState(false);
  const [checking, setChecking] = useState(false);
  const [dbCheck, setDbCheck] = useState<{ name: string; ok: boolean }[]>([]);

  const runDatabaseCheck = async () => {
    setChecking(true);
    setDbCheck([]);
    try {
      setDbCheck(await checkLocalDatabase(openExpoDriver, deleteExpoFile, Crypto.randomUUID(), Crypto.randomUUID()));
    } catch (e) {
      setDbCheck([{ name: e instanceof Error ? e.message : 'Stopped', ok: false }]);
    } finally {
      setChecking(false);
    }
  };

  return (
    <>
      <SectionHeader title="Developer checks" />
      <Card style={styles.section}>
        <Button
          title="Check local database"
          variant="secondary"
          loading={checking}
          onPress={() => void runDatabaseCheck()}
        />
        {dbCheck.map((c) => (
          <Text key={c.name} variant="caption" color={c.ok ? 'secondary' : 'danger'}>
            {c.ok ? 'Passed' : 'Failed'}: {c.name}
          </Text>
        ))}
      </Card>

      <SectionHeader title="Design system" />
      <View style={styles.rowButtons}>
        <Button title="Bottom sheet" variant="secondary" onPress={() => setSheetOpen(true)} style={styles.flex} />
        <Button title="Modal" variant="secondary" onPress={() => setModalOpen(true)} style={styles.flex} />
      </View>
      <View style={{ gap: spacing.sm }}>
        <Skeleton height={18} width="60%" />
        <Skeleton height={18} width="85%" />
        <Skeleton height={18} width="45%" />
      </View>

      <BottomSheet visible={sheetOpen} title="Design tokens" onClose={() => setSheetOpen(false)}>
        <View style={styles.sheetBody}>
          <Text variant="body" color="secondary">
            Rose accent on white and soft grey, set in Poppins — defined once in @meditrack/ui-tokens.
          </Text>
          <View style={styles.badgeRow}>
            <Badge label="Brand" tone="brand" />
            <Badge label="Taken" tone="success" />
            <Badge label="Refill soon" tone="warning" />
            <Badge label="Error" tone="danger" />
          </View>
          <Button title="Close" onPress={() => setSheetOpen(false)} />
        </View>
      </BottomSheet>

      <Modal visible={modalOpen} title="Modal preview" onClose={() => setModalOpen(false)}>
        <Text variant="body" color="secondary" style={styles.modalText}>
          Dialogs keep actions explicit and never carry clinical detail by default.
        </Text>
        <Button title="Got it" onPress={() => setModalOpen(false)} />
      </Modal>
    </>
  );
}

const styles = StyleSheet.create({
  section: { gap: spacing.md },
  rowButtons: { flexDirection: 'row', gap: spacing.md },
  flex: { flex: 1 },
  sheetBody: { gap: spacing.lg, paddingBottom: spacing.md },
  badgeRow: { flexDirection: 'row', flexWrap: 'wrap', gap: spacing.sm },
  modalText: { marginBottom: spacing.lg },
});
