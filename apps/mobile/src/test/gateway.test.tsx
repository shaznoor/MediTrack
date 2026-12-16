/// <reference types="jest" />
/** The real notification gateway against a mocked expo-notifications (Android). */
import * as Notifications from 'expo-notifications';

import { notificationGateway as gateway } from '../data/notification-gateway';
import { logger } from '../lib/logger';

jest.mock('react-native', () => ({ Platform: { OS: 'android' }, Linking: { openSettings: jest.fn() } }));
jest.mock('../lib/logger', () => ({ logger: { warn: jest.fn() } }));
jest.mock('expo-notifications', () => ({
  AndroidImportance: { NONE: 2, HIGH: 6 },
  AndroidNotificationVisibility: { PRIVATE: 2 },
  IosAuthorizationStatus: { PROVISIONAL: 3, EPHEMERAL: 4 },
  SchedulableTriggerInputTypes: { DATE: 'date' },
  getPermissionsAsync: jest.fn(),
  requestPermissionsAsync: jest.fn(),
  getNotificationChannelAsync: jest.fn(),
  setNotificationChannelAsync: jest.fn(),
  getExactAlarmPermissionsAsync: jest.fn(),
  getAllScheduledNotificationsAsync: jest.fn(),
  scheduleNotificationAsync: jest.fn(),
}));

const ID = 'aaaaaaaa-0000-4000-8000-000000000001';
const native = jest.mocked(Notifications);
const permission = (p: object) => native.getPermissionsAsync.mockResolvedValue(p as never);
beforeEach(() => {
  jest.clearAllMocks();
  permission({ granted: true, canAskAgain: true });
  native.getNotificationChannelAsync.mockResolvedValue(null);
  native.setNotificationChannelAsync.mockResolvedValue(null);
  native.getExactAlarmPermissionsAsync.mockResolvedValue({ granted: true } as never);
});

test('permission states', async () => {
  expect(await gateway.getAccess()).toEqual({ allowed: true, fix: 'none', exact: true });
  native.getExactAlarmPermissionsAsync.mockResolvedValue({ granted: false } as never);
  expect(await gateway.getAccess()).toEqual({ allowed: true, fix: 'none', exact: false });
  permission({ granted: false, canAskAgain: true });
  expect(await gateway.getAccess()).toMatchObject({ allowed: false, fix: 'ask' });
  permission({ granted: false, canAskAgain: false });
  expect(await gateway.getAccess()).toMatchObject({ allowed: false, fix: 'settings' });
  permission({ granted: false, canAskAgain: false, ios: { status: 3 } });
  expect(await gateway.getAccess()).toMatchObject({ allowed: true });
});

test('the reminder channel switched off in system settings counts as off', async () => {
  native.getNotificationChannelAsync.mockResolvedValue({ importance: 2 } as never);
  expect(await gateway.getAccess()).toMatchObject({ allowed: false, fix: 'settings' });
});

test('a failing channel never blocks permission or reminders (seen in Expo Go)', async () => {
  native.getNotificationChannelAsync.mockRejectedValue(new Error('native'));
  native.setNotificationChannelAsync.mockRejectedValue(new Error('native'));
  expect(await gateway.getAccess()).toMatchObject({ allowed: true });
  await gateway.prepare();
  expect(logger.warn).toHaveBeenCalledWith('reminder_channel_failed');
  await gateway.requestAccess();
  expect(native.requestPermissionsAsync).toHaveBeenCalledTimes(1);
});

test('schedules at the exact time given, on the reminder channel, with opaque data', async () => {
  const data = { v: 1, kind: 'dose', medicationId: 'm', occurrenceId: 'o', at: 1_800_000_000_000 } as const;
  await gateway.schedule({ identifier: 'med-reminder:o', title: 'T', body: 'B', data });
  expect(native.scheduleNotificationAsync).toHaveBeenCalledWith({
    identifier: 'med-reminder:o',
    content: { title: 'T', body: 'B', data, sound: true },
    trigger: { type: 'date', date: data.at, channelId: 'medication-reminders', delivery: 'alarmClock' },
  });
});

test('reads back the intended time from our own data, and tolerates damaged entries', async () => {
  const entry = (data: unknown) => ({ identifier: 'x', content: { title: 'T', body: 'B', data }, trigger: { seconds: 5 } });
  native.getAllScheduledNotificationsAsync.mockResolvedValue([
    entry({ v: 1, kind: 'keep-going', at: 7 }),
    entry({ v: 1, kind: 'dose', at: 8, medicationId: ID, occurrenceId: ID }),
    entry(undefined),
  ] as never);
  const list = await gateway.list();
  expect(list.map((p) => p.at)).toEqual([7, 8, null]);
  expect(list.map((p) => p.medicationId)).toEqual([null, ID, null]);
});
