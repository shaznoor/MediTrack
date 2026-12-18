import { useRouter } from 'expo-router';
import React, { useState } from 'react';
import { StyleSheet, View } from 'react-native';

import { spacing } from '@meditrack/ui-tokens';
import type { UUID } from '@meditrack/types';

import {
  Badge,
  Button,
  Card,
  ConfirmDialog,
  EmptyState,
  ErrorState,
  LoadingIndicator,
  ScrollScreen,
  Text,
  useToast,
} from '../../components/ui';
import type { ConflictView, Entity } from '../../data/local/attention';
import { toFormValues } from '../../domain/medication';
import type { Choice } from '../../domain/sync/resolve';
import { formatDateTime } from '../../lib/date';
import { MedicationForm } from '../medications/MedicationForm';
import { Notice } from '../medications/Notice';
import { differingLabels, medicationFields, scheduleFields, type Field } from './differences';
import { useConflict, useDecide } from './hooks';

const TITLE = 'Choose a version';
const CHANGED = 'The other version has just changed. Please look again.';
const FAILED = 'That couldn’t be saved, and nothing was changed. Please try again.';

/** Shows both versions and carries out what the user chooses. Nothing is chosen for them. */
export function ConflictScreen({ entity, id }: { entity: Entity; id: UUID }) {
  const router = useRouter();
  const query = useConflict(entity, id);
  const [combining, setCombining] = useState(false);
  const back = () => router.back();

  if (query.data === undefined || query.data === null) {
    return (
      <ScrollScreen title={TITLE} onBack={back}>
        {query.data === null ? (
          <EmptyState
            icon="check"
            title="Already settled"
            message="There is nothing to choose here any more."
            actionLabel="Back"
            onAction={back}
          />
        ) : query.error ? (
          <ErrorState
            title="Couldn’t load both versions"
            message="Please try again."
            onRetry={() => void query.refetch()}
          />
        ) : (
          <LoadingIndicator label="Loading both versions…" />
        )}
      </ScrollScreen>
    );
  }
  return combining && query.data.entity === 'medication' ? (
    <Combine view={query.data} id={id} onClose={() => setCombining(false)} />
  ) : (
    <Choose view={query.data} id={id} onCombine={() => setCombining(true)} />
  );
}

interface Words {
  /** What happened. */
  text: string;
  mine: string;
  theirs: string;
  /** Choosing this one deletes something, so it is asked about once more. */
  deletes: Choice | null;
  note: string | null;
}

function wordsFor(view: ConflictView): Words {
  const schedule = view.entity === 'schedule';
  const what = schedule ? `the schedule of ${view.name}` : view.name;
  switch (view.kind) {
    case 'edited_here_deleted_there':
      return {
        text: `You changed ${what} on this phone, but it was deleted on another device.`,
        mine: schedule ? 'Keep mine' : 'Keep mine as a new medication',
        theirs: 'Delete it here too',
        deletes: 'theirs',
        note: 'A deleted one can’t come back, so yours is saved as a new one with the same details and times.',
      };
    case 'deleted_here_edited_there':
      return {
        text: `You deleted ${what} on this phone, but it was changed on another device.`,
        mine: 'Delete it everywhere',
        theirs: 'Bring it back',
        deletes: 'mine',
        note: null,
      };
    case 'second_schedule':
      return {
        text: `A schedule for ${view.name} was added on this phone and on another device. A medication has only one.`,
        mine: 'Keep this phone’s schedule',
        theirs: 'Use the other schedule',
        deletes: null,
        note: 'The one you don’t choose is removed on all your devices.',
      };
    case 'both_edited':
      return {
        text: `You changed ${what} on this phone, and it was also changed on another device.`,
        mine: 'Keep this phone’s version',
        theirs: 'Use the other version',
        deletes: null,
        note: 'Your choice replaces the other version on all your devices.',
      };
  }
}

function Choose({
  view,
  id,
  onCombine,
}: {
  view: ConflictView;
  id: UUID;
  onCombine: () => void;
}) {
  const router = useRouter();
  const toast = useToast();
  const decide = useDecide();
  const [confirm, setConfirm] = useState<Choice | null>(null);
  const words = wordsFor(view);
  const [mine, theirs] =
    view.entity === 'medication'
      ? [medicationFields(view.mine), medicationFields(view.theirs)]
      : [scheduleFields(view.mine), scheduleFields(view.theirs)];
  const different = differingLabels(mine, theirs);
  // Two edits of a medication: only what differs. Otherwise the user has to see all of it.
  const onlyDifferent = view.entity === 'medication' && view.kind === 'both_edited';

  const choose = (choice: Choice) =>
    decide.mutate(
      { entity: view.entity, id, choice, serverVersion: view.serverVersion },
      {
        onSuccess: (result) => {
          setConfirm(null);
          if (result === 'changed') {
            toast(CHANGED, 'error');
            return;
          }
          toast(
            choice === 'mine' ? 'Done. Your version is used.' : 'Done. The other version is used.',
            'success',
          );
          router.back();
        },
        onError: () => {
          setConfirm(null);
          toast(FAILED, 'error');
        },
      },
    );
  const press = (choice: Choice) =>
    words.deletes === choice ? setConfirm(choice) : choose(choice);
  const pending = decide.isPending ? decide.variables.choice : null;

  return (
    <ScrollScreen title={TITLE} onBack={() => router.back()}>
      <View style={styles.body}>
        <Text color="secondary">{words.text}</Text>
        {view.stoppedThere ? (
          <Notice title="This phone is still reminding you">
            <Text variant="caption" color="secondary">
              {`It was ${view.stoppedThere} on the other device. Reminders here go on until you choose.`}
            </Text>
          </Notice>
        ) : null}
        <Version
          title="On this phone"
          when={view.mine.updatedAt}
          deleted={!!view.mine.deletedAt}
          fields={mine}
          different={different}
          onlyDifferent={onlyDifferent}
        />
        <Version
          title="On the other device"
          when={view.theirs.updatedAt}
          deleted={!!view.theirs.deletedAt}
          fields={theirs}
          different={different}
          onlyDifferent={onlyDifferent}
        />
        {words.note ? (
          <Text variant="caption" color="secondary">
            {words.note}
          </Text>
        ) : null}
        {/* Two equal buttons: the app has no favourite. */}
        <Button
          title={words.mine}
          variant="secondary"
          loading={pending === 'mine'}
          disabled={decide.isPending}
          onPress={() => press('mine')}
        />
        <Button
          title={words.theirs}
          variant="secondary"
          loading={pending === 'theirs'}
          disabled={decide.isPending}
          onPress={() => press('theirs')}
        />
        {onlyDifferent ? (
          <Button
            title="Combine them myself"
            variant="ghost"
            disabled={decide.isPending}
            onPress={onCombine}
          />
        ) : null}
      </View>
      <ConfirmDialog
        visible={confirm !== null}
        title={view.entity === 'schedule' ? 'Delete this schedule?' : `Delete ${view.name}?`}
        message="It is deleted on all your devices and its reminders stop. You can’t restore it in the app."
        confirmLabel="Delete"
        destructive
        busy={decide.isPending}
        onConfirm={() => choose(confirm!)}
        onCancel={() => setConfirm(null)}
      />
    </ScrollScreen>
  );
}

/** One version. What differs is marked in words, not only by weight. */
function Version({
  title,
  when,
  deleted,
  fields,
  different,
  onlyDifferent,
}: {
  title: string;
  when: string;
  deleted: boolean;
  fields: Field[];
  different: Set<string>;
  onlyDifferent: boolean;
}) {
  return (
    <Card style={styles.card}>
      <View style={styles.heading}>
        <Text variant="bodyStrong" accessibilityRole="header" style={styles.flex}>
          {title}
        </Text>
        {deleted ? <Badge label="Deleted" tone="danger" /> : null}
      </View>
      <Text variant="caption" color="secondary">
        {`${deleted ? 'Deleted' : 'Changed'} ${formatDateTime(when)}`}
      </Text>
      {fields
        .filter((f) => (onlyDifferent ? different.has(f.label) : f.value !== null))
        .map((f) => (
          <View key={f.label}>
            <Text variant="caption" color="secondary">
              {!onlyDifferent && different.has(f.label) ? `${f.label} (different)` : f.label}
            </Text>
            <Text variant={different.has(f.label) ? 'bodyMedium' : 'body'}>
              {f.value ?? 'Not specified'}
            </Text>
          </View>
        ))}
    </Card>
  );
}

/** The edit form with this phone's version, and what the other one says above it. */
function Combine({
  view,
  id,
  onClose,
}: {
  view: Extract<ConflictView, { entity: 'medication' }>;
  id: UUID;
  onClose: () => void;
}) {
  const router = useRouter();
  const toast = useToast();
  const decide = useDecide();
  // Fixed while the form is open: the decision is about what the user sees here.
  const [{ mine, theirs, serverVersion }] = useState(view);
  const different = differingLabels(medicationFields(mine), medicationFields(theirs));

  return (
    <MedicationForm
      title="Combine versions"
      saveLabel="Save"
      defaultValues={toFormValues(mine)}
      saving={decide.isPending}
      error={decide.error ? FAILED : null}
      banner={
        <Notice title="The other version says">
          {medicationFields(theirs)
            .filter((f) => different.has(f.label))
            .map((f) => (
              <Text key={f.label} variant="caption" color="secondary">
                {`${f.label}: ${f.value ?? 'Not specified'}`}
              </Text>
            ))}
          <Text variant="caption" color="secondary">
            The form starts with this phone’s version. Change what you need, then save.
          </Text>
        </Notice>
      }
      onSave={(edit) =>
        decide.mutate(
          { entity: 'medication', id, choice: 'mine', serverVersion, edit },
          {
            onSuccess: (result) => {
              if (result === 'changed') {
                toast(CHANGED, 'error');
                onClose();
                return;
              }
              toast('Combined version saved.', 'success');
              router.back();
            },
          },
        )
      }
      onClose={onClose}
    />
  );
}

const styles = StyleSheet.create({
  body: { paddingHorizontal: spacing.xl, gap: spacing.lg, paddingBottom: spacing['2xl'] },
  card: { gap: spacing.md },
  heading: { flexDirection: 'row', alignItems: 'center', gap: spacing.md },
  flex: { flex: 1 },
});
