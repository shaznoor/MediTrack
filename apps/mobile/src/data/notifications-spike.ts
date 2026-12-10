import { AndroidImportance } from 'expo-notifications';
import * as Notifications from 'expo-notifications';
import { Platform } from 'react-native';

import { logger } from '../lib/logger';

/**
 * Phase 1 Spike C — expo-notifications capabilities/limitations (SDK 58).
 * Capability probe ONLY: Phase 1 does not schedule reminders (Phase 2).
 * Verifies: handler registration, Android channel creation, permission
 * status read, exact-alarm permission read (Android). Scheduling, triggers,
 * categories, and the bounded-horizon reconciler land in Phase 2.
 * Platform limits (iOS ≤64 pending, Android exact-alarm rules) are
 * documented from SDK 58 docs in docs/PHASE_1_REPORT.md — on-device
 * delivery was NOT verified in this environment (no device/emulator).
 */
export const REMINDER_CHANNEL_ID = 'medication-reminders';

export interface NotificationSpikeResult {
  platform: string;
  ok: boolean;
  message: string;
  permissionStatus?: string;
  exactAlarm?: string;
}

export async function runNotificationSpike(): Promise<NotificationSpikeResult> {
  if (Platform.OS !== 'ios' && Platform.OS !== 'android') {
    return { platform: Platform.OS, ok: false, message: 'Notifications are native-only' };
  }
  Notifications.setNotificationHandler({
    handleNotification: async () => ({
      shouldPlaySound: false,
      shouldSetBadge: false,
      shouldShowBanner: true,
      shouldShowList: true,
    }),
  });

  if (Platform.OS === 'android') {
    await Notifications.setNotificationChannelAsync(REMINDER_CHANNEL_ID, {
      name: 'Medication reminders',
      importance: AndroidImportance.HIGH,
      vibrationPattern: [0, 250, 250, 250],
    });
  }

  const perms = await Notifications.getPermissionsAsync();
  const iosStatus =
    Platform.OS === 'ios' ? String(perms.ios?.status ?? perms.status) : perms.status;
  let exactAlarm: string | undefined;
  if (Platform.OS === 'android') {
    const exact = await Notifications.getExactAlarmPermissionsAsync();
    exactAlarm = `${exact.status} (canAskAgain=${String(exact.canAskAgain)})`;
  }
  logger.info('notification_spike_probe', { platform: Platform.OS });
  return {
    platform: Platform.OS,
    ok: true,
    message: 'Handler + channel + permission reads OK (no scheduling in Phase 1)',
    permissionStatus: iosStatus,
    exactAlarm,
  };
}
