import { useRouter } from 'expo-router';
import React, { useMemo, useState } from 'react';
import { StyleSheet, View } from 'react-native';

import type { DoseStatusHistory, ISODate, UUID } from '@meditrack/types';
import { spacing } from '@meditrack/ui-tokens';

import {
  Badge,
  Button,
  Card,
  ChoiceChips,
  EmptyState,
  ErrorState,
  FormScreen,
  Input,
  LoadingIndicator,
  ScrollScreen,
  SectionHeader,
  Text,
  TimeField,
  useToast,
} from '../../components/ui';
import {
  DoseError,
  type DoseEntry,
  type DoseQuestion,
  type NewAnswer,
  type ShownAnswer,
} from '../../data/dose-repository';
import { addDays } from '../../domain/day-plan';
import { checkAnswer, MAX_NOTE, STATUS_LABELS } from '../../domain/doses';
import { formatStrength } from '../../domain/medication';
import { localDateOf, localTimeOf, resolveLocalTime } from '../../domain/timezone';
import { formatDateTime, formatDay, getDeviceTimezone } from '../../lib/date';
import { useTheme } from '../../theme/useTheme';
import { useSavedToast } from '../sync/hooks';
import { doseErrorMessage, useDecideDose, useDose, useDoseQuestion, useSaveAnswer } from './hooks';

type Choice = 'taken' | 'skipped' | 'pending';
const DAY = 24 * 3_600_000;

/**
 * One dose: change the answer, the time taken or the note, and see earlier
 * answers. Nothing changes without Save. With an open question, both answers
 * are shown instead and the user chooses.
 */
export function DoseScreen({ occurrenceId }: { occurrenceId: UUID }) {
  const router = useRouter();
  const query = useDose(occurrenceId);
  // Bumped when what was being edited turned out to be out of date: the form starts again from what is stored.
  const [reloads, setReloads] = useState(0);
  const back = () => router.back();
  const data = query.data;
  if (!data) {
    return (
      <ScrollScreen title="Dose" onBack={back}>
        <View style={styles.body}>
          {query.error ? (
            query.error instanceof DoseError && query.error.kind === 'not-found' ? (
              <EmptyState
                icon="info"
                title="Not planned any more"
                message={query.error.message}
                actionLabel="Back"
                onAction={back}
              />
            ) : (
              <ErrorState
                title="Couldn’t load this dose"
                message={doseErrorMessage(query.error)}
                onRetry={() => void query.refetch()}
              />
            )
          ) : (
            <LoadingIndicator label="Loading the dose…" />
          )}
        </View>
      </ScrollScreen>
    );
  }
  return data.dose.question ? (
    <QuestionView occurrenceId={occurrenceId} dose={data.dose} />
  ) : (
    <AnswerForm
      key={reloads}
      dose={data.dose}
      history={data.history}
      notice={reloads > 0 ? STALE : null}
      onStale={() => void query.refetch().then(() => setReloads((n) => n + 1))}
    />
  );
}

const titleOf = (d: DoseEntry) => {
  const strength = formatStrength(d);
  return strength ? `${d.medicationName}, ${strength}` : d.medicationName;
};

/** "Mon 21 Dec, 12:30" on this phone's clock, with the time it was set as if that differs. */
function plannedLine(d: DoseEntry, zone: string) {
  const at = Date.parse(d.scheduledAt);
  const time = localTimeOf(at, zone);
  const base = `${formatDay(localDateOf(at, zone), true)}, ${time}`;
  return time === d.scheduledLocalTime ? base : `${base} (set as ${d.scheduledLocalTime})`;
}

function Planned({ dose, zone }: { dose: DoseEntry; zone: string }) {
  return (
    <Card style={styles.card}>
      {dose.slotLabel ? (
        <Text variant="caption" color="secondary">
          {dose.slotLabel}
        </Text>
      ) : null}
      <Text variant="bodyStrong">{titleOf(dose)}</Text>
      <Text variant="label">{plannedLine(dose, zone)}</Text>
    </Card>
  );
}

const STALE =
  'This dose was recorded somewhere else since you opened it. It now shows what is stored.';

function AnswerForm({
  dose: latest,
  history,
  notice,
  onStale,
}: {
  dose: DoseEntry;
  history: DoseStatusHistory[];
  notice: string | null;
  onStale: () => void;
}) {
  // The dose as it was when the sheet opened. If it changes elsewhere meanwhile, what the user
  // is editing isn't thrown away: saving then says so, and nothing is overwritten.
  const [dose] = useState(latest);
  const router = useRouter();
  const saved = useSavedToast();
  const save = useSaveAnswer(dose.occurrenceId);
  const zone = getDeviceTimezone();
  // When the sheet opened: what it starts with stays put while it is open.
  const [now] = useState(() => Date.now());
  const today = localDateOf(now, zone);
  const record = dose.record && dose.record.status !== 'pending' ? dose.record : null;
  const seen: NewAnswer | null = dose.record && {
    status: dose.record.status,
    takenAt: dose.record.takenAt,
    note: dose.record.note,
  };

  // Days a dose can have been taken on: from a day before it was planned up to today.
  const days = useMemo(() => {
    const first = localDateOf(Date.parse(dose.scheduledAt) - DAY, zone);
    const list: ISODate[] = [];
    for (let d = first; d <= today && list.length < 4; d = addDays(d, 1)) list.push(d);
    return list;
  }, [dose.scheduledAt, zone, today]);
  const takenAt = record?.takenAt ? Date.parse(record.takenAt) : null;
  const start = {
    status: (record?.status ?? null) as Choice | null,
    day:
      takenAt !== null
        ? localDateOf(takenAt, zone)
        : days.includes(localDateOf(Date.parse(dose.scheduledAt), zone))
          ? localDateOf(Date.parse(dose.scheduledAt), zone)
          : today,
    time:
      takenAt !== null
        ? localTimeOf(takenAt, zone)
        : localTimeOf(Math.min(now, Date.parse(dose.scheduledAt)), zone),
    note: dose.record?.note ?? '',
  };
  const [status, setStatus] = useState(start.status);
  const [day, setDay] = useState(start.day);
  const [time, setTime] = useState(start.time);
  const [note, setNote] = useState(start.note);
  const [problem, setProblem] = useState<string | null>(notice);

  const timeChanged = day !== start.day || time !== start.time;
  const isDirty =
    status !== start.status || note.trim() !== start.note || (status === 'taken' && timeChanged);

  const answerFor = (s: Choice): NewAnswer => ({
    status: s,
    // The stored moment stays as it was unless the time was changed, to the second.
    takenAt:
      s !== 'taken'
        ? null
        : !timeChanged && record?.takenAt
          ? record.takenAt
          : new Date(resolveLocalTime(day, time, zone).instant).toISOString(),
    note: note.trim() === '' ? null : note.trim(),
  });

  const onSave = () => {
    if (!isDirty || !status) {
      router.back();
      return;
    }
    const answer = answerFor(status);
    const wrong = checkAnswer(dose, seen, answer, Date.now(), zone);
    if (wrong) {
      setProblem(new DoseError(wrong).message);
      return;
    }
    setProblem(null);
    save.mutate(
      { seen, answer },
      {
        onSuccess: () => {
          saved(status === 'pending' ? 'Taken back.' : 'Saved.');
          router.back();
        },
        onError: (e) => {
          if (e instanceof DoseError && e.kind === 'conflict') onStale();
          else setProblem(doseErrorMessage(e));
        },
      },
    );
  };

  const options: { value: Choice; label: string }[] = [
    { value: 'taken', label: 'Taken' },
    { value: 'skipped', label: 'Skipped' },
    ...(record ? [{ value: 'pending' as const, label: 'Not recorded' }] : []),
  ];

  return (
    <FormScreen
      title="Dose"
      saveLabel="Save"
      saving={save.isPending}
      isDirty={isDirty}
      problem={problem}
      onSave={onSave}
      onClose={() => router.back()}
    >
      <Planned dose={dose} zone={zone} />
      <Text color="secondary">
        {record
          ? `Recorded: ${shownStatus(record, zone, dayOf(dose, zone))}.`
          : `Not recorded yet. ${STATUS_LABELS[dose.state as keyof typeof STATUS_LABELS] ?? ''}`.trim()}
      </Text>
      <ChoiceChips
        label="Answer"
        options={options}
        selected={status ? [status] : []}
        onPress={(v) => {
          setStatus(v);
          setProblem(null);
        }}
      />
      {status === 'pending' ? (
        <Text variant="caption" color="secondary">
          The answer is taken back. It stays in the list of earlier answers.
        </Text>
      ) : null}
      {status === 'taken' ? (
        <>
          {days.length > 1 ? (
            <ChoiceChips
              label="Day taken"
              options={days.map((d) => ({ value: d, label: d === today ? 'Today' : formatDay(d) }))}
              selected={[day]}
              onPress={(v) => {
                setDay(v);
                setProblem(null);
              }}
            />
          ) : null}
          <TimeField
            label="Time taken"
            value={time}
            onChange={(v) => {
              setTime(v);
              setProblem(null);
            }}
          />
        </>
      ) : null}
      {status !== 'pending' ? (
        <Input
          label="Note (optional)"
          accessibilityLabel="Note"
          value={note}
          onChangeText={setNote}
          maxLength={MAX_NOTE}
          multiline
          hint={`${note.length}/${MAX_NOTE}`}
        />
      ) : null}
      <Earlier history={history} zone={zone} day={dayOf(dose, zone)} />
    </FormScreen>
  );
}

/** "Taken at 12:38", with the day if it wasn't the day it was recorded for. */
function shownStatus(
  a: { status: string; takenAt: string | null },
  zone: string,
  day: ISODate,
): string {
  if (a.status === 'pending') return 'not recorded';
  if (a.status === 'skipped') return 'skipped';
  if (!a.takenAt) return 'taken';
  const at = Date.parse(a.takenAt);
  const date = localDateOf(at, zone);
  return `taken at ${localTimeOf(at, zone)}${date === day ? '' : `, ${formatDay(date)}`}`;
}

/** The day a dose was planned for, on this phone's clock. */
const dayOf = (d: DoseEntry, zone: string) => localDateOf(Date.parse(d.scheduledAt), zone);

const capital = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

/** Everything recorded for this dose, oldest first. Nothing is ever removed from it. */
function Earlier({
  history,
  zone,
  day,
}: {
  history: DoseStatusHistory[];
  zone: string;
  day: ISODate;
}) {
  const theme = useTheme();
  if (history.length === 0) return null;
  return (
    <>
      <SectionHeader title="Earlier answers" />
      <Card style={styles.card}>
        {history.map((h, i) => (
          <View
            key={h.answerId}
            style={[
              styles.entry,
              i > 0 && {
                borderTopWidth: StyleSheet.hairlineWidth,
                borderTopColor: theme.colors.border,
              },
            ]}
          >
            <Text variant="bodyMedium">
              {h.reason === 'conflict'
                ? `Chosen: ${shownStatus({ status: h.toStatus, takenAt: h.toTakenAt }, zone, day)}`
                : capital(shownStatus({ status: h.toStatus, takenAt: h.toTakenAt }, zone, day))}
            </Text>
            <Text variant="caption" color="secondary">
              {`Recorded ${formatDateTime(h.answeredAt)}${h.version === null ? ' · not synced yet' : ''}`}
            </Text>
            {h.notKept?.map((n, j) => (
              <Text key={j} variant="caption" color="secondary">
                {`Not kept: ${shownStatus(n, zone, day)} (${n.by === 'server' ? 'another device' : 'this phone'})`}
              </Text>
            ))}
          </View>
        ))}
      </Card>
    </>
  );
}

const CHANGED = 'The other answer has just changed. Please look again.';

function QuestionView({ occurrenceId, dose }: { occurrenceId: UUID; dose: DoseEntry }) {
  const router = useRouter();
  const toast = useToast();
  const zone = getDeviceTimezone();
  const query = useDoseQuestion(occurrenceId, true);
  const decide = useDecideDose(occurrenceId);
  const back = () => router.back();
  const q: DoseQuestion | null | undefined = query.data;

  const choose = (keep: 'mine' | 'theirs') =>
    q &&
    decide.mutate(
      { keep, serverVersion: q.serverVersion },
      {
        onSuccess: (result) => {
          if (result === 'changed') {
            toast(CHANGED, 'error');
            void query.refetch();
            return;
          }
          toast(
            keep === 'mine'
              ? 'Done. This phone’s answer is kept.'
              : 'Done. The other answer is kept.',
            'success',
          );
          back();
        },
        onError: () =>
          toast('That couldn’t be saved, and nothing was changed. Please try again.', 'error'),
      },
    );

  return (
    <ScrollScreen title="Choose an answer" onBack={back}>
      <View style={styles.body}>
        <Planned dose={dose} zone={zone} />
        {q === null ? (
          <EmptyState
            icon="check"
            title="Already settled"
            message="There is nothing to choose here any more."
            actionLabel="Back"
            onAction={back}
          />
        ) : !q ? (
          query.error ? (
            <ErrorState
              title="Couldn’t load both answers"
              message="Please try again."
              onRetry={() => void query.refetch()}
            />
          ) : (
            <LoadingIndicator label="Loading both answers…" />
          )
        ) : (
          <>
            <Text color="secondary">
              This dose was recorded differently on this phone and on another device.
            </Text>
            <Side title="On this phone" answer={q.mine} zone={zone} day={dayOf(dose, zone)} />
            <Side
              title="On the other device"
              answer={q.theirs}
              zone={zone}
              day={dayOf(dose, zone)}
            />
            <Text variant="caption" color="secondary">
              The answer you don’t keep stays in the list of earlier answers.
            </Text>
            {/* Two equal buttons: the app has no favourite. */}
            <Button
              title="Keep this phone’s answer"
              variant="secondary"
              loading={decide.isPending && decide.variables?.keep === 'mine'}
              disabled={decide.isPending}
              onPress={() => choose('mine')}
            />
            <Button
              title="Keep the other answer"
              variant="secondary"
              loading={decide.isPending && decide.variables?.keep === 'theirs'}
              disabled={decide.isPending}
              onPress={() => choose('theirs')}
            />
          </>
        )}
      </View>
    </ScrollScreen>
  );
}

function Side({
  title,
  answer,
  zone,
  day,
}: {
  title: string;
  answer: ShownAnswer;
  zone: string;
  day: ISODate;
}) {
  return (
    <Card
      style={styles.card}
      accessible
      accessibilityLabel={`${title}: ${shownStatus(answer, zone, day)}${answer.note ? `, note: ${answer.note}` : ''}`}
    >
      <Text variant="bodyStrong" accessibilityRole="header">
        {title}
      </Text>
      <View style={styles.badge}>
        <Badge
          label={capital(shownStatus(answer, zone, day))}
          tone={answer.status === 'taken' ? 'success' : 'neutral'}
        />
      </View>
      {answer.note ? <Text>{answer.note}</Text> : null}
      <Text variant="caption" color="secondary">
        {`Recorded ${formatDateTime(answer.answeredAt)}`}
      </Text>
    </Card>
  );
}

const styles = StyleSheet.create({
  body: { paddingHorizontal: spacing.xl, gap: spacing.lg, paddingBottom: spacing['2xl'] },
  card: { gap: spacing.xs },
  badge: { flexDirection: 'row' },
  entry: { gap: 2, paddingVertical: spacing.sm },
});
