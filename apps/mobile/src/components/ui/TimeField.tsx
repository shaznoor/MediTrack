import React, { useState } from 'react';
import { Keyboard, Pressable, ScrollView, StyleSheet, View } from 'react-native';

import { radius as radiusToken, spacing } from '@meditrack/ui-tokens';

import { useTheme } from '../../theme/useTheme';
import { Button } from './Button';
import { FieldButton } from './FieldButton';
import { Modal } from './Modal';
import { Text } from './Text';

const ROW = 44;
const two = (n: number) => String(n).padStart(2, '0');
const HOURS = Array.from({ length: 24 }, (_, i) => two(i));
const MINUTES = Array.from({ length: 60 }, (_, i) => two(i));

/** Time of day as "HH:mm" (24-hour, no date or timezone); '' = not chosen yet. */
export function TimeField({
  label,
  value,
  onChange,
  error,
}: {
  label: string;
  value: string;
  onChange: (value: string) => void;
  error?: string;
}) {
  const [draft, setDraft] = useState<[hour: string, minute: string] | null>(null); // null = closed
  return (
    <>
      <FieldButton
        label={label}
        text={value || null}
        placeholder="Choose a time"
        icon="time"
        error={error}
        onPress={() => {
          Keyboard.dismiss();
          const [h = '09', m = '00'] = value ? value.split(':') : [];
          setDraft([h, m]);
        }}
      />
      <Modal visible={draft !== null} title={label} onClose={() => setDraft(null)}>
        {draft ? (
          <View style={styles.body}>
            <View accessibilityLiveRegion="polite">
              <Text variant="title" style={styles.preview}>
                {draft.join(':')}
              </Text>
            </View>
            <View style={styles.columns}>
              <Column name="hour" values={HOURS} value={draft[0]} onPick={(h) => setDraft([h, draft[1]])} />
              <Column name="minute" values={MINUTES} value={draft[1]} onPick={(m) => setDraft([draft[0], m])} />
            </View>
            <Button
              title="Set time"
              onPress={() => {
                onChange(draft.join(':'));
                setDraft(null);
              }}
            />
            <Button title="Cancel" variant="ghost" onPress={() => setDraft(null)} />
          </View>
        ) : null}
      </Modal>
    </>
  );
}

function Column({
  name,
  values,
  value,
  onPick,
}: {
  name: 'hour' | 'minute';
  values: string[];
  value: string;
  onPick: (value: string) => void;
}) {
  const theme = useTheme();
  // Where to open the list; it must not jump while the user is choosing.
  const [offset] = useState(() => ({ x: 0, y: Math.max(0, values.indexOf(value) - 2) * ROW }));
  return (
    <View style={styles.column}>
      <Text variant="caption" color="secondary" style={styles.heading}>
        {name === 'hour' ? 'Hour' : 'Minute'}
      </Text>
      <ScrollView style={styles.list} contentOffset={offset}>
        {values.map((v) => {
          const selected = v === value;
          return (
            <Pressable
              key={v}
              onPress={() => onPick(v)}
              accessibilityRole="radio"
              accessibilityLabel={`${name} ${v}`}
              accessibilityState={{ selected }}
              style={[styles.option, selected && { backgroundColor: theme.colors.brandSoft }]}
            >
              <Text color={selected ? 'brand' : 'primary'}>{v}</Text>
            </Pressable>
          );
        })}
      </ScrollView>
    </View>
  );
}

const styles = StyleSheet.create({
  body: { gap: spacing.md },
  preview: { textAlign: 'center' },
  columns: { flexDirection: 'row', gap: spacing.md },
  column: { flex: 1 },
  heading: { textAlign: 'center', marginBottom: spacing.xs },
  list: { height: ROW * 5 },
  option: {
    height: ROW,
    alignItems: 'center',
    justifyContent: 'center',
    borderRadius: radiusToken.sm,
  },
});
