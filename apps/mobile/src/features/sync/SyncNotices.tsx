import { useRouter } from 'expo-router';
import React from 'react';
import { Pressable, StyleSheet, View } from 'react-native';

import { spacing } from '@meditrack/ui-tokens';
import type { UUID } from '@meditrack/types';

import { Button, Icon, Text } from '../../components/ui';
import type { AttentionItem } from '../../data/local/attention';
import { useTheme } from '../../theme/useTheme';
import { Notice } from '../medications/Notice';
import { useAttention, useRepairNotice, useSyncMessage } from './hooks';

/** More than this on one list would push the medicines away; Settings shows all. */
const MOST = 2;

/**
 * What a list or a medication has to say about syncing: nothing at all when
 * everything is in order. With `medicationId`, only what concerns that one.
 */
export function SyncNotices({ medicationId }: { medicationId?: UUID }) {
  const router = useRouter();
  const items = useAttention().data ?? [];
  const conflicts = items.filter(
    (i) => i.state === 'conflict' && (!medicationId || i.medicationId === medicationId),
  );
  return (
    <>
      {medicationId ? null : <RepairNotice />}
      {conflicts.slice(0, MOST).map((item) => (
        <ConflictNotice key={`${item.entity}-${item.id}`} item={item} />
      ))}
      {conflicts.length > MOST ? (
        <Button
          title={`Show all ${conflicts.length} in Settings`}
          variant="ghost"
          onPress={() => router.push('/settings')}
        />
      ) : null}
      {medicationId ? null : <SyncLine />}
    </>
  );
}

export function ConflictNotice({ item }: { item: AttentionItem }) {
  const router = useRouter();
  const what = item.entity === 'schedule' ? `The schedule of ${item.name}` : item.name;
  return (
    <Notice title={`${what} was changed on two devices`}>
      <Text variant="caption" color="secondary">
        {item.stoppedThere
          ? `It was ${item.stoppedThere} on another device. This phone is still reminding you.`
          : 'Both versions are kept. Until you choose, this phone uses its own.'}
      </Text>
      <Button
        title="Choose a version"
        onPress={() =>
          router.push({
            pathname: '/conflict/[entity]/[id]',
            params: { entity: item.entity, id: item.id },
          })
        }
      />
    </Notice>
  );
}

/** One quiet line; tappable only if the user can do something about it. */
function SyncLine() {
  const theme = useTheme();
  const router = useRouter();
  const message = useSyncMessage();
  if (!message) return null;
  const { needsUser, text } = message;
  const line = (
    <>
      <Icon
        name={needsUser ? 'warning' : 'offline'}
        size={18}
        color={needsUser ? theme.colors.danger : theme.colors.textSecondary}
      />
      <Text variant="caption" color={needsUser ? 'danger' : 'secondary'} style={styles.text}>
        {text}
      </Text>
    </>
  );
  return needsUser ? (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={text}
      accessibilityHint="Opens Settings"
      onPress={() => router.push('/settings')}
      style={[styles.line, styles.touch]}
    >
      {line}
      <Icon name="chevron-forward" size={16} color={theme.colors.danger} />
    </Pressable>
  ) : (
    <View accessibilityLiveRegion="polite" style={styles.line}>
      {line}
    </View>
  );
}

/** After a damaged file was replaced. Stays until the user has read it. */
export function RepairNotice() {
  const { repaired, confirm } = useRepairNotice();
  if (!repaired) return null;
  const { rescued, lost } = repaired;
  const saved =
    rescued === 0
      ? ''
      : rescued === 1
        ? ' 1 change that wasn’t synced yet was saved.'
        : ` ${rescued} changes that weren’t synced yet were saved.`;
  return (
    <Notice title="Your data on this phone was repaired">
      <Text variant="caption" color="secondary">
        {`The file with your medicines was damaged. Everything in your account is downloaded again.${saved}`}
      </Text>
      {lost ? (
        <Text variant="caption" color="danger">
          Recent changes that weren’t synced may be lost. Please check your medicines and their times.
        </Text>
      ) : null}
      <Button title="OK, I’ve read this" variant="secondary" onPress={confirm} />
    </Notice>
  );
}

const styles = StyleSheet.create({
  line: { flexDirection: 'row', alignItems: 'center', gap: spacing.sm },
  touch: { minHeight: 48 },
  text: { flex: 1 },
});
