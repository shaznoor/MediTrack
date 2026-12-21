import { useRouter } from 'expo-router';
import React from 'react';
import { Pressable, StyleSheet, View } from 'react-native';

import { spacing } from '@meditrack/ui-tokens';
import type { UUID } from '@meditrack/types';

import { Button, Icon, Text } from '../../components/ui';
import type { AttentionItem } from '../../data/local/attention';
import { useTheme } from '../../theme/useTheme';
import { Notice } from '../medications/Notice';
import type { DoseEntry } from '../../data/dose-repository';
import { localDateOf, localTimeOf } from '../../domain/timezone';
import { formatDay, getDeviceTimezone } from '../../lib/date';
import { useDoseQuestions } from '../doses/hooks';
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
  const doses = (useDoseQuestions().data ?? []).filter(
    (d) => !medicationId || d.medicationId === medicationId,
  );
  const all = conflicts.length + doses.length;
  return (
    <>
      {medicationId ? null : <RepairNotice />}
      {conflicts.slice(0, MOST).map((item) => (
        <ConflictNotice key={`${item.entity}-${item.id}`} item={item} />
      ))}
      {doses.slice(0, Math.max(0, MOST - conflicts.length)).map((dose) => (
        <DoseQuestionNotice key={dose.occurrenceId} dose={dose} />
      ))}
      {all > MOST ? (
        <Button
          title={`Show all ${all} in Settings`}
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

export function DoseQuestionNotice({ dose }: { dose: DoseEntry }) {
  const router = useRouter();
  const zone = getDeviceTimezone();
  const at = Date.parse(dose.scheduledAt);
  return (
    <Notice title={`A dose of ${dose.medicationName} was recorded differently on two devices`}>
      <Text variant="caption" color="secondary">
        {`Planned for ${formatDay(localDateOf(at, zone))}, ${localTimeOf(at, zone)}. Both answers are kept until you choose.`}
      </Text>
      <Button
        title="Choose an answer"
        onPress={() => router.push({ pathname: '/dose/[id]', params: { id: dose.occurrenceId } })}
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
          Recent changes that weren’t synced may be lost. Please check your medicines and their
          times.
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
