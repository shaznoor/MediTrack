/**
 * The only module that talks to expo-notifications (SDK 58). Local
 * notifications only: no push token is ever requested.
 */
import * as Notifications from 'expo-notifications';
import {
  AndroidImportance,
  AndroidNotificationVisibility,
  IosAuthorizationStatus,
} from 'expo-notifications';
import { Linking, Platform } from 'react-native';

import { logger } from '../lib/logger';
import {
  parseReminderPayload,
  REMINDER_LIMIT,
  REMINDER_MAX,
  REMINDER_PREFIX,
} from '../domain/reminder-plan';
import type { NotificationAccess, NotificationGateway } from './reminder-reconciler';

const CHANNEL_ID = 'medication-reminders';
const android = Platform.OS === 'android';
const supported = android || Platform.OS === 'ios';

/** Without a handler, reminders that arrive while the app is open are not shown. Call once at startup. */
export function showRemindersWhileOpen(): void {
  if (!supported) return;
  Notifications.setNotificationHandler({
    handleNotification: async () => ({
      shouldShowBanner: true,
      shouldShowList: true,
      shouldPlaySound: true,
      shouldSetBadge: false,
    }),
  });
}

async function getAccess(): Promise<NotificationAccess> {
  if (!supported) return { allowed: false, fix: 'none', exact: true };
  const p = await Notifications.getPermissionsAsync();
  const ios = p.ios?.status;
  const granted =
    p.granted ||
    ios === IosAuthorizationStatus.PROVISIONAL ||
    ios === IosAuthorizationStatus.EPHEMERAL;
  if (!granted) return { allowed: false, fix: p.canAskAgain ? 'ask' : 'settings', exact: true };
  if (!android) return { allowed: true, fix: 'none', exact: true };
  // The user can also switch off just this kind of notification.
  // If that can't be read, the permission itself is still good.
  const channel = await Notifications.getNotificationChannelAsync(CHANNEL_ID).catch(() => null);
  if (channel?.importance === AndroidImportance.NONE) {
    return { allowed: false, fix: 'settings', exact: true };
  }
  const { granted: exact } = await Notifications.getExactAlarmPermissionsAsync();
  return { allowed: true, fix: 'none', exact };
}

async function prepare(): Promise<void> {
  if (!android) return;
  try {
    // After the first call only the name can change: Android leaves the rest to the user.
    await Notifications.setNotificationChannelAsync(CHANNEL_ID, {
      name: 'Medication reminders',
      importance: AndroidImportance.HIGH,
      vibrationPattern: [0, 250, 250, 250],
      // Hides the text on a locked screen when the phone is set to hide private content.
      lockscreenVisibility: AndroidNotificationVisibility.PRIVATE,
    });
  } catch {
    // Not worth losing reminders over: without our channel the library uses its own default one.
    logger.warn('reminder_channel_failed');
  }
}

export const notificationGateway: NotificationGateway = {
  supported,
  limit: android ? REMINDER_LIMIT.android : REMINDER_LIMIT.ios,
  max: android ? REMINDER_MAX.android : REMINDER_MAX.ios,
  getAccess,
  async requestAccess() {
    await prepare(); // Android 13+ shows the prompt only once a channel exists.
    await Notifications.requestPermissionsAsync({
      ios: { allowAlert: true, allowSound: true, allowBadge: false },
    });
    return getAccess();
  },
  async requestExact() {
    await Notifications.requestExactAlarmPermissionsAsync();
  },
  openSettings: () => Linking.openSettings(),
  prepare,
  async list() {
    const all = await Notifications.getAllScheduledNotificationsAsync();
    return all.map(({ identifier, content }) => {
      const payload = parseReminderPayload(content.data);
      return {
        identifier,
        title: content.title,
        body: content.body,
        at: payload?.at ?? null,
        medicationId: payload?.kind === 'dose' ? payload.medicationId : null,
      };
    });
  },
  async schedule({ identifier, title, body, data }) {
    await Notifications.scheduleNotificationAsync({
      identifier,
      content: { title, body, data: { ...data }, sound: true },
      trigger: {
        type: Notifications.SchedulableTriggerInputTypes.DATE,
        date: data.at,
        channelId: CHANNEL_ID,
        // Not deferred by battery saving; used only if exact alarms are allowed.
        delivery: 'alarmClock',
      },
    });
  },
  cancel: (identifier) => Notifications.cancelScheduledNotificationAsync(identifier),
  async dismissShown(only) {
    const shown = await Notifications.getPresentedNotificationsAsync();
    await Promise.all(
      shown
        .filter(
          ({ request: { identifier } }) =>
            identifier.startsWith(REMINDER_PREFIX) && (!only || only.has(identifier)),
        )
        .map((n) => Notifications.dismissNotificationAsync(n.request.identifier)),
    );
  },
};

/** What the user last tapped, also when that started the app. Unvalidated. */
export function useTappedNotification(): { data?: unknown } | null {
  const response = Notifications.useLastNotificationResponse();
  return response ? response.notification.request.content : null;
}

export function forgetTappedNotification(): void {
  if (supported) Notifications.clearLastNotificationResponse();
}
