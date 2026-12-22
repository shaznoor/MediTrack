import { useRouter } from 'expo-router';
import React, { useMemo, useState } from 'react';
import { Pressable, StyleSheet, View } from 'react-native';

import type { ISODate, UUID } from '@meditrack/types';
import { radius, spacing } from '@meditrack/ui-tokens';

import {
  Badge,
  Card,
  ChoiceChips,
  EmptyState,
  ErrorState,
  IconButton,
  LoadingIndicator,
  ScrollScreen,
  SectionHeader,
  Text,
} from '../../components/ui';
import type { DayCounts, DoseEntry } from '../../data/dose-repository';
import { recordsDoses } from '../../data/repositories';
import { useSyncState } from '../../data/sync/state';
import { addDays } from '../../domain/day-plan';
import { STATUS_LABELS } from '../../domain/doses';
import { formatStrength } from '../../domain/medication';
import { localDateOf, localTimeOf } from '../../domain/timezone';
import { formatDay, getDeviceTimezone } from '../../lib/date';
import { useTheme } from '../../theme/useTheme';
import { useNow } from '../schedules/hooks';
import { SyncNotices } from '../sync/SyncNotices';
import { doseErrorMessage, useDoseCounts, useDoseMedications, useDosesOn } from '../doses/hooks';

const MONTHS = [
  'January',
  'February',
  'March',
  'April',
  'May',
  'June',
  'July',
  'August',
  'September',
  'October',
  'November',
  'December',
];
const WEEKDAYS = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
const WEEKDAY_NAMES = [
  'Monday',
  'Tuesday',
  'Wednesday',
  'Thursday',
  'Friday',
  'Saturday',
  'Sunday',
];
const ALL = 'all';

/** "2026-12" → its first and last day. */
function monthRange(month: string): { first: ISODate; last: ISODate } {
  const [y, m] = month.split('-').map(Number) as [number, number];
  const days = new Date(Date.UTC(y, m, 0)).getUTCDate();
  return { first: `${month}-01`, last: `${month}-${String(days).padStart(2, '0')}` };
}
const shiftMonth = (month: string, by: number) => {
  const [y, m] = month.split('-').map(Number) as [number, number];
  const d = new Date(Date.UTC(y, m - 1 + by, 1));
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}`;
};
/** 0 = Monday. */
const weekdayOf = (date: ISODate) => (new Date(`${date}T00:00:00Z`).getUTCDay() + 6) % 7;
const plural = (n: number, word: string) => `${n} ${word}`;

/**
 * Recorded doses by planned date: a month calendar, the counts, and one day's
 * doses. Days are planned dates, so travelling never moves a dose to another day.
 */
export function HistoryScreen() {
  const router = useRouter();
  const zone = getDeviceTimezone();
  const today = localDateOf(useNow(), zone);
  const [month, setMonth] = useState(today.slice(0, 7));
  const [selected, setSelected] = useState<ISODate>(today);
  const [medication, setMedication] = useState<UUID | typeof ALL>(ALL);
  const only = medication === ALL ? undefined : medication;

  const settings = (
    <IconButton icon="settings" label="Settings" onPress={() => router.push('/settings')} />
  );
  if (!recordsDoses) {
    return (
      <ScrollScreen inTabs title="History" right={settings}>
        <View style={styles.body}>
          <EmptyState
            icon="info"
            title="History is in the phone app"
            message="Doses are recorded in the phone app."
          />
        </View>
      </ScrollScreen>
    );
  }

  const thisMonth = month === today.slice(0, 7);
  // The listed day always belongs to the month shown: moving months picks today
  // in the current month, otherwise that month's first day.
  const goTo = (step: number) => {
    const next = shiftMonth(month, step);
    setMonth(next);
    setSelected(next === today.slice(0, 7) ? today : (`${next}-01` as ISODate));
  };
  return (
    <ScrollScreen inTabs title="History" right={settings}>
      <View style={styles.body}>
        <SyncNotices />
        <FirstDownload />
        <MedicationFilter value={medication} onChange={setMedication} />
        <View style={styles.monthRow}>
          <IconButton
            icon="chevron-back"
            label="Previous month"
            onPress={() => goTo(-1)}
          />
          <Text variant="bodyStrong" accessibilityRole="header" style={styles.monthTitle}>
            {`${MONTHS[Number(month.slice(5)) - 1]} ${month.slice(0, 4)}`}
          </Text>
          <IconButton
            icon="chevron-forward"
            label="Next month"
            disabled={thisMonth}
            onPress={() => goTo(1)}
          />
        </View>
        <Month
          month={month}
          today={today}
          selected={selected}
          medicationId={only}
          onSelect={setSelected}
        />
        <Day date={selected} today={today} zone={zone} medicationId={only} />
      </View>
    </ScrollScreen>
  );
}

/** While the first download runs, older answers may still be missing. */
function FirstDownload() {
  const status = useSyncState((s) => s.status);
  if (!status || status.lastSyncAt || status.state !== 'SYNCING') return null;
  return (
    <Text variant="caption" color="secondary">
      Loading older history…
    </Text>
  );
}

function MedicationFilter({ value, onChange }: { value: string; onChange: (v: string) => void }) {
  const list = useDoseMedications().data ?? [];
  if (list.length < 2) return null;
  return (
    <ChoiceChips
      label="Medicine"
      options={[{ value: ALL, label: 'All' }, ...list.map((m) => ({ value: m.id, label: m.name }))]}
      selected={[value]}
      onPress={onChange}
    />
  );
}

function Month({
  month,
  today,
  selected,
  medicationId,
  onSelect,
}: {
  month: string;
  today: ISODate;
  selected: ISODate;
  medicationId: UUID | undefined;
  onSelect: (d: ISODate) => void;
}) {
  const theme = useTheme();
  const { first, last } = monthRange(month);
  const counts = useDoseCounts(first, last, medicationId);
  const byDay = useMemo(() => new Map((counts.data ?? []).map((c) => [c.date, c])), [counts.data]);
  const total = (counts.data ?? []).reduce(
    (t, c) => ({
      taken: t.taken + c.taken,
      skipped: t.skipped + c.skipped,
      missed: t.missed + c.missed,
    }),
    { taken: 0, skipped: 0, missed: 0 },
  );

  const days: (ISODate | null)[] = Array.from({ length: weekdayOf(first) }, () => null);
  for (let d = first; d <= last; d = addDays(d, 1)) days.push(d);
  while (days.length % 7) days.push(null);
  const weeks = Array.from({ length: days.length / 7 }, (_, i) => days.slice(i * 7, i * 7 + 7));

  return (
    <Card style={styles.month}>
      {counts.error ? (
        <Text variant="caption" color="danger">
          {doseErrorMessage(counts.error)}
        </Text>
      ) : (
        <Text variant="caption" color="secondary" accessibilityLiveRegion="polite">
          {`This month: ${plural(total.taken, 'taken')}, ${plural(total.skipped, 'skipped')}, ${plural(total.missed, 'missed')}`}
        </Text>
      )}
      <View style={styles.week}>
        {WEEKDAYS.map((w) => (
          <Text
            key={w}
            variant="caption"
            color="secondary"
            style={styles.cell}
            importantForAccessibility="no"
          >
            {w}
          </Text>
        ))}
      </View>
      {weeks.map((week, i) => (
        <View key={i} style={styles.week}>
          {week.map((d, j) =>
            d === null ? (
              <View key={j} style={styles.cell} />
            ) : (
              <DayCell
                key={d}
                date={d}
                counts={byDay.get(d)}
                future={d > today}
                selected={d === selected}
                today={d === today}
                onPress={() => onSelect(d)}
                theme={theme}
              />
            ),
          )}
        </View>
      ))}
      <View style={styles.legend} importantForAccessibility="no-hide-descendants">
        <Dot kind="taken" label="Taken" />
        <Dot kind="skipped" label="Skipped" />
        <Dot kind="missed" label="Missed" />
      </View>
    </Card>
  );
}

function DayCell({
  date,
  counts,
  future,
  selected,
  today,
  onPress,
  theme,
}: {
  date: ISODate;
  counts: DayCounts | undefined;
  future: boolean;
  selected: boolean;
  today: boolean;
  onPress: () => void;
  theme: ReturnType<typeof useTheme>;
}) {
  const said = counts
    ? [
        counts.taken && plural(counts.taken, 'taken'),
        counts.skipped && plural(counts.skipped, 'skipped'),
        counts.missed && plural(counts.missed, 'missed'),
      ].filter(Boolean)
    : [];
  return (
    <Pressable
      onPress={onPress}
      disabled={future}
      accessibilityRole="button"
      accessibilityState={{ selected, disabled: future }}
      accessibilityLabel={`${WEEKDAY_NAMES[weekdayOf(date)]} ${formatDay(date)}${today ? ', today' : ''}${said.length ? `: ${said.join(', ')}` : ''}`}
      style={[
        styles.cell,
        styles.day,
        selected && { backgroundColor: theme.colors.brand },
        !selected && today && { borderWidth: 1, borderColor: theme.colors.brand },
        { opacity: future ? 0.4 : 1 },
      ]}
    >
      <Text variant="label" style={selected ? { color: theme.colors.textOnBrand } : undefined}>
        {String(Number(date.slice(8)))}
      </Text>
      <View style={styles.dots}>
        {counts?.taken ? <Mark kind="taken" onBrand={selected} /> : null}
        {counts?.skipped ? <Mark kind="skipped" onBrand={selected} /> : null}
        {counts?.missed ? <Mark kind="missed" onBrand={selected} /> : null}
      </View>
    </Pressable>
  );
}

type MarkKind = 'taken' | 'skipped' | 'missed';

/** Told apart by shape as well as colour: a dot, a ring and a square. On the selected day, by shape alone. */
function Mark({ kind, onBrand = false }: { kind: MarkKind; onBrand?: boolean }) {
  const theme = useTheme();
  const color = onBrand
    ? theme.colors.textOnBrand
    : { taken: theme.colors.success, skipped: theme.colors.textSecondary, missed: theme.colors.danger }[kind];
  return (
    <View
      testID={`mark-${kind}`}
      style={[
        styles.dot,
        kind === 'skipped'
          ? { borderWidth: 1.5, borderColor: color }
          : { backgroundColor: color, borderRadius: kind === 'missed' ? 1 : 3 },
      ]}
    />
  );
}

function Dot({ kind, label }: { kind: MarkKind; label: string }) {
  return (
    <View style={styles.legendItem}>
      <Mark kind={kind} />
      <Text variant="caption" color="secondary">
        {label}
      </Text>
    </View>
  );
}

function Day({
  date,
  today,
  zone,
  medicationId,
}: {
  date: ISODate;
  today: ISODate;
  zone: string;
  medicationId: UUID | undefined;
}) {
  const router = useRouter();
  const day = useDosesOn(date, medicationId);
  const title = date === today ? 'Today' : formatDay(date, true);
  // Only doses that were answered or whose time has come; the rest of today is on Today.
  const doses = (day.data?.doses ?? []).filter((d) => d.state !== 'upcoming');
  return (
    <>
      <SectionHeader title={title} />
      {day.error ? (
        <ErrorState
          title="Couldn’t load this day"
          message={doseErrorMessage(day.error)}
          onRetry={() => void day.refetch()}
        />
      ) : !day.data ? (
        <LoadingIndicator label="Loading…" />
      ) : doses.length === 0 ? (
        <Text color="secondary">Nothing recorded or missed on this day.</Text>
      ) : (
        doses.map((d) => (
          <HistoryRow
            key={d.occurrenceId}
            dose={d}
            zone={zone}
            onPress={() => router.push({ pathname: '/dose/[id]', params: { id: d.occurrenceId } })}
          />
        ))
      )}
    </>
  );
}

function HistoryRow({
  dose,
  zone,
  onPress,
}: {
  dose: DoseEntry;
  zone: string;
  onPress: () => void;
}) {
  const strength = formatStrength(dose);
  const name = strength ? `${dose.medicationName}, ${strength}` : dose.medicationName;
  const time = dose.scheduledLocalTime;
  const status =
    dose.state === 'taken' && dose.record?.takenAt
      ? `Taken at ${localTimeOf(Date.parse(dose.record.takenAt), zone)}`
      : STATUS_LABELS[dose.state];
  const tone =
    dose.state === 'taken'
      ? 'success'
      : dose.state === 'missed'
        ? 'danger'
        : dose.state === 'due'
          ? 'brand'
          : 'neutral';
  return (
    <Pressable
      onPress={onPress}
      accessibilityRole="button"
      accessibilityLabel={[
        name,
        time,
        status,
        dose.corrected ? 'corrected' : null,
        dose.question ? 'recorded differently on another device' : null,
      ]
        .filter(Boolean)
        .join(', ')}
      accessibilityHint="Opens the dose"
    >
      <Card style={styles.row}>
        <View style={styles.text}>
          <Text variant="bodyStrong">{name}</Text>
          <Text variant="caption" color="secondary">
            {time}
          </Text>
        </View>
        <View style={styles.badges}>
          <Badge label={status} tone={tone} />
          {dose.corrected ? <Badge label="Corrected" /> : null}
          {dose.question ? <Badge label="Two answers" tone="warning" /> : null}
        </View>
      </Card>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  body: { paddingHorizontal: spacing.xl, gap: spacing.md, paddingBottom: spacing['3xl'] },
  monthRow: { flexDirection: 'row', alignItems: 'center' },
  monthTitle: { flex: 1, textAlign: 'center' },
  month: { gap: spacing.xs },
  week: { flexDirection: 'row' },
  cell: { flex: 1, textAlign: 'center' },
  day: {
    alignItems: 'center',
    paddingVertical: spacing.xs,
    borderRadius: radius.md,
    minHeight: 48,
  },
  dots: { flexDirection: 'row', gap: 2, height: 6, marginTop: 2 },
  dot: { width: 6, height: 6, borderRadius: 3 },
  legend: {
    flexDirection: 'row',
    justifyContent: 'center',
    gap: spacing.lg,
    marginTop: spacing.xs,
  },
  legendItem: { flexDirection: 'row', alignItems: 'center', gap: spacing.xs },
  row: { flexDirection: 'row', alignItems: 'center', gap: spacing.md },
  text: { flex: 1 },
  badges: { alignItems: 'flex-end', gap: spacing.xs },
});
