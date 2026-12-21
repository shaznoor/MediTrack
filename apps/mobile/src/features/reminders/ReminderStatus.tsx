import React, { useState } from 'react';
import { Platform, StyleSheet, View } from 'react-native';

import { spacing } from '@meditrack/ui-tokens';

import { Button, ChoiceChips, Modal, Text, useToast } from '../../components/ui';
import { notificationGateway } from '../../data/notification-gateway';
import { AuthServiceError } from '../auth/auth-service';
import { useAuthStore } from '../../stores/auth-store';
import { useReminderHealth } from './health';
import { useNotificationAccess, useRequestReminders, useSetShowNames } from './hooks';

/** Where notifications for MediTrack are switched on or off in the phone's own settings. */
const phoneSettings = () =>
  Platform.OS === 'ios'
    ? 'Settings, then MediTrack, then Notifications'
    : 'Settings, then Apps, then MediTrack, then Notifications';

/** Whether reminders work on this phone, and the one step that would fix it. Never prompts by itself. */
export function ReminderStatus() {
  const toast = useToast();
  const access = useNotificationAccess();
  const [asking, setAsking] = useState(false);
  const { incomplete, unread, retry } = useReminderHealth();
  const failed = () =>
    toast(`Couldn’t open your phone’s settings. Open ${phoneSettings()} yourself.`, 'error');

  if (!notificationGateway.supported) {
    return <Caption>Reminders work in the MediTrack phone app.</Caption>;
  }
  if (access.error) {
    return (
      <View style={styles.group}>
        <Caption>Couldn’t check whether reminders are on.</Caption>
        <Button title="Check again" variant="secondary" onPress={() => void access.refetch()} />
      </View>
    );
  }
  if (!access.data) return null;
  const { allowed, fix, exact } = access.data;

  if (!allowed) {
    return (
      <View style={styles.group}>
        <Text>Reminders are off on this phone.</Text>
        {fix === 'ask' ? (
          <Button title="Turn on reminders" onPress={() => setAsking(true)} />
        ) : (
          <>
            <Caption>
              Notifications for MediTrack are turned off in your phone’s settings. To turn them on,
              open {phoneSettings()}.
            </Caption>
            <Button
              title="Open phone settings"
              variant="secondary"
              onPress={() => void notificationGateway.openSettings().catch(failed)}
            />
          </>
        )}
        <AskDialog visible={asking} onClose={() => setAsking(false)} />
      </View>
    );
  }
  return (
    <View style={styles.group}>
      {incomplete || unread ? (
        <>
          <Text>Some reminders may be missing on this phone.</Text>
          <Button title="Try again" variant="secondary" onPress={retry} />
        </>
      ) : (
        <Text>Reminders are on.</Text>
      )}
      {exact ? null : (
        <>
          <Caption>
            They may arrive up to an hour late, because your phone isn’t letting MediTrack use exact
            times. This is usually under Alarms & reminders in your phone’s settings.
          </Caption>
          <Button
            title="Allow exact times"
            variant="secondary"
            onPress={() =>
              void notificationGateway
                .requestExact()
                .then(() => access.refetch())
                .catch(failed)
            }
          />
        </>
      )}
      <Caption>
        Your phone can still delay or hide them. Open MediTrack regularly so new ones can be set.
      </Caption>
      <Caption>To stop reminders, turn off notifications for MediTrack in {phoneSettings()}.</Caption>
      {/* Android starts the app again only after the first unlock; doses due before that are missed. */}
      {Platform.OS === 'android' ? (
        <Caption>After a restart, unlock your phone so reminders can start again.</Caption>
      ) : null}
    </View>
  );
}

/** Explains, then asks. The system prompt appears only after the user chooses to go on. */
function AskDialog({ visible, onClose }: { visible: boolean; onClose: () => void }) {
  const toast = useToast();
  const request = useRequestReminders();
  return (
    <Modal visible={visible} title="Turn on reminders?" onClose={onClose}>
      <View style={styles.dialog}>
        <Text color="secondary">
          MediTrack can notify you on this phone when a dose is scheduled. Your phone will ask for
          permission next.
        </Text>
        <ReminderNames />
        <Button
          title="Continue"
          loading={request.isPending}
          onPress={() =>
            request.mutate(undefined, {
              onError: () => toast('Couldn’t turn on reminders. Please try again.', 'error'),
              onSettled: onClose,
            })
          }
        />
        <Button title="Not now" variant="ghost" disabled={request.isPending} onPress={onClose} />
      </View>
    </Modal>
  );
}

/** Choice of whether reminders name the medication. */
export function ReminderNames() {
  const toast = useToast();
  const saved = useAuthStore((s) => s.profile?.showMedNameOnNotifications) ?? false;
  const set = useSetShowNames();
  const show = set.isPending ? set.variables : saved;
  return (
    <View style={styles.group}>
      <ChoiceChips
        label="Medication names in reminders"
        options={[
          { value: 'hide', label: 'Hide' },
          { value: 'show', label: 'Show' },
        ]}
        selected={[show ? 'show' : 'hide']}
        disabled={set.isPending}
        onPress={(v) => {
          if ((v === 'show') === saved) return;
          set.mutate(v === 'show', {
            onError: (e) =>
              toast(
                // Changed on another device: the latest choice is shown now, so it can be made again.
                e instanceof AuthServiceError && e.kind === 'stale'
                  ? e.message
                  : 'Couldn’t save that. Check your connection and try again.',
                'error',
              ),
          });
        }}
      />
      <Caption>
        {show
          ? 'Anyone who can see your notifications can read the names.'
          : 'Reminders say only that a dose is scheduled.'}
      </Caption>
    </View>
  );
}

const Caption = ({ children }: { children: React.ReactNode }) => (
  <Text variant="caption" color="secondary">
    {children}
  </Text>
);

const styles = StyleSheet.create({
  group: { gap: spacing.sm },
  dialog: { gap: spacing.lg },
});
