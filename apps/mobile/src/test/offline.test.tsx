/// <reference types="jest" />
/**
 * Using the app without a connection, through the real screens, reminders,
 * account files and sync engine. Only the server and the phone's notification
 * system are stand-ins. Fictional data only.
 */
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react-native';
import React from 'react';
import { AppState } from 'react-native';
import { SafeAreaProvider } from 'react-native-safe-area-context';

import { ToastProvider } from '../components/ui';
import { accounts, openAccount, openData } from '../data/account';
import { medicationsOf } from '../data/repositories';
import { AddMedicationScreen } from '../features/medications/AddMedicationScreen';
import { EditMedicationScreen } from '../features/medications/EditMedicationScreen';
import { MedicationDetailScreen } from '../features/medications/MedicationDetailScreen';
import { MedicationListScreen } from '../features/medications/MedicationListScreen';
import { useReminderHealth } from '../features/reminders/health';
import { ReminderSync } from '../features/reminders/ReminderSync';
import { ScheduleScreen } from '../features/schedules/ScheduleScreen';
import { SyncRunner } from '../features/sync/SyncRunner';
import { TodayScreen } from '../features/today/TodayScreen';
import { useAuthStore } from '../stores/auth-store';
import { createFakeNotifications, type FakeNotifications } from './fake-notifications';

const USER = '11111111-1111-4111-8111-111111111111';
const OTHER = '22222222-2222-4222-8222-222222222222';
const MED = 'aaaaaaaa-0000-4000-8000-000000000001';
const SCHEDULE = 'bbbbbbbb-0000-4000-8000-000000000001';
const SLOT = 'cccccccc-0000-4000-8000-000000000001';
const T0 = '2026-01-01T00:00:00+00:00';

let mockPhone: FakeNotifications;
let mockOnline = true;
/** What each account has on the server, in the server's own format. */
let mockServer: Record<string, { medications: object[]; schedules: object[]; profile: object | null }>;
const mockSent: string[] = [];
/** The schedule as the server has it now, if it differs from what was downloaded. */
const mockOnServer = (userId: string) => {
  const { scheduleFromRow } = jest.requireActual('../data/schedule-repository');
  const [s] = mockServer[userId]!.schedules;
  return s ? scheduleFromRow(s) : null;
};
let mockNetwork: (s: { isConnected: boolean }) => void = () => undefined;
const mockFiles = new Map<string, unknown>();
const mockRouter = { back: jest.fn(), push: jest.fn(), replace: jest.fn(), dismissTo: jest.fn() };

jest.mock('expo-router', () => ({ useRouter: () => mockRouter }));
jest.mock('expo-crypto', () => ({ randomUUID: () => jest.requireActual('node:crypto').randomUUID() }));
jest.mock('expo-network', () => ({
  addNetworkStateListener: (f: typeof mockNetwork) => {
    mockNetwork = f;
    return { remove: () => undefined };
  },
}));
jest.mock('expo-secure-store', () => {
  const kept = new Map<string, string>();
  return {
    getItemAsync: async (k: string) => kept.get(k) ?? null,
    setItemAsync: async (k: string, v: string) => void kept.set(k, v),
    deleteItemAsync: async (k: string) => void kept.delete(k),
  };
});
jest.mock('../lib/logger', () => ({ logger: { info: jest.fn(), warn: jest.fn(), error: jest.fn() } }));
jest.mock('../lib/env', () => ({ getPublicEnv: () => ({ supabaseUrl: 'https://test.supabase.co', supabaseAnonKey: 'k' }) }));
jest.mock('../lib/date', () => ({ ...jest.requireActual('../lib/date'), getDeviceTimezone: () => 'UTC' }));
jest.mock('../features/auth/profile-service', () => ({ profileService: {} }));
jest.mock('../lib/supabase', () => ({
  getSupabaseClient: () => ({
    auth: {
      getSession: async () => {
        const { useAuthStore: store } = jest.requireMock('../stores/auth-store');
        const id = store.getState().user?.id;
        return { data: { session: id ? { user: { id }, access_token: 't' } : null }, error: null };
      },
    },
  }),
}));
jest.mock('../stores/auth-store', () => {
  const { create } = jest.requireActual('zustand');
  return { useAuthStore: create((set: (s: object) => void) => ({ setProfile: (profile: object) => set({ profile }) })) };
});
jest.mock('../data/notification-gateway', () => ({
  notificationGateway: new Proxy({}, { get: (_, k) => (mockPhone.gateway as never)[k] }),
}));
jest.mock('../data/local/expo-driver', () => ({
  openExpoDriver: async (name: string) => {
    const { DatabaseSync } = jest.requireActual('node:sqlite');
    if (!mockFiles.has(name)) mockFiles.set(name, new DatabaseSync(':memory:'));
    const db = mockFiles.get(name) as {
      exec: (s: string) => void;
      prepare: (s: string) => { run: (...v: unknown[]) => { changes: number }; all: (...v: unknown[]) => object[] };
    };
    return {
      exec: async (sql: string) => db.exec(sql),
      run: async (sql: string, v: unknown[]) => ({ changes: Number(db.prepare(sql).run(...v).changes) }),
      all: async (sql: string, v: unknown[]) => db.prepare(sql).all(...v).map((r) => ({ ...r })),
      close: async () => undefined,
    };
  },
  deleteExpoFile: async (name: string) => void mockFiles.delete(name),
}));
/** The real requests are tested against a real server in scripts/sync. */
jest.mock('../data/sync/gateway', () => {
  class ServerError extends Error {
    kind = this.message;
  }
  const online = () => {
    if (!mockOnline) throw new ServerError('offline');
  };
  return {
    ServerError,
    createServerGateway: ({ userId }: { userId: string }) => ({
      send: async (step: { do: string; entity: string; expectedVersion: number | null; record: object }) => {
        online();
        const there = step.entity === 'schedule' ? mockOnServer(userId) : null;
        if (there && there.version !== step.expectedVersion) throw new ServerError('version');
        mockSent.push(`${step.do} ${step.entity}`);
        return { ...step.record, version: (step.expectedVersion ?? 0) + 1 };
      },
      readMedication: async () => (online(), null),
      readSchedule: async () => (online(), mockOnServer(userId)),
      pull: async () => {
        online();
        return { user_id: userId, server_time: '2026-01-01T00:00:00+00:00', full: true, ...mockServer[userId] };
      },
    }),
  };
});

const row = (x: object) => ({ user_id: USER, is_active: true, version: 1, deleted_at: null, created_at: T0, updated_at: T0, ...x });
const medication = (x = {}) =>
  row({ id: MED, name: 'Placebex', generic_name: null, dosage_amount: 20, dosage_unit: 'mg', form: null, route: null, instructions: null, color: null, icon: null, notes: null, start_date: null, end_date: null, ...x });
const schedule = (time = '08:00', x = {}) =>
  row({
    id: SCHEDULE, medication_id: MED, frequency_type: 'daily', interval_days: null, days_of_week: null, timezone_mode: 'home',
    timezone: 'UTC', start_date: '2026-01-01', end_date: null, effective_from: T0,
    slots: [row({ id: SLOT, schedule_id: SCHEDULE, local_time: `${time}:00`, label: null, sort_order: 0, effective_from: T0 })],
    ...x,
  });
const PROFILE = { id: USER, version: 1, homeTimezone: 'UTC', timezoneMode: 'home', showMedNameOnNotifications: false };
const setAuth = (s: object) => useAuthStore.setState(s as never);

let queries: QueryClient;
let onAppState: ((s: string) => void)[] = [];
beforeEach(() => {
  mockOnline = true;
  mockServer = { [USER]: { medications: [medication()], schedules: [schedule()], profile: null }, [OTHER]: { medications: [], schedules: [], profile: null } };
  mockSent.length = 0;
  mockFiles.clear();
  mockPhone = createFakeNotifications();
  Object.values(mockRouter).forEach((f) => f.mockClear());
  queries = new QueryClient({ defaultOptions: { queries: { gcTime: Infinity } } });
  onAppState = [];
  jest.spyOn(AppState, 'addEventListener').mockImplementation((_, f) => {
    onAppState.push(f as never);
    return { remove: () => undefined } as never;
  });
  setAuth({ status: 'authenticated', user: { id: USER }, profile: PROFILE, isAnonymous: false, sessionEnded: false });
});
afterEach(async () => {
  await act(async () => setAuth({ status: 'unauthenticated', user: null, profile: null }));
  await accounts!.close();
  queries.clear();
});

const show = (ui: React.ReactElement | null = null) =>
  render(
    <SafeAreaProvider
      initialMetrics={{ frame: { x: 0, y: 0, width: 360, height: 800 }, insets: { top: 0, left: 0, right: 0, bottom: 0 } }}
    >
      <QueryClientProvider client={queries}>
        <SyncRunner />
        <ReminderSync />
        <ToastProvider>{ui}</ToastProvider>
      </QueryClientProvider>
    </SafeAreaProvider>,
  );
const open = (id = USER) => act(async () => void (await openAccount(id)));
const idle = () => act(async () => void (await openData()?.engine.request({ now: true })));
/** As on a phone that has been used: everything downloaded, then the connection is lost. */
const usedThenOffline = async () => {
  await open();
  await idle();
  mockOnline = false;
};
const press = async (name: string | RegExp) => fireEvent.press(await screen.findByRole('button', { name }));
const times = () =>
  [...new Set([...mockPhone.pending.values()].filter((p) => !p.identifier.endsWith('keep-going')).map((p) => new Date(p.at!).toISOString().slice(11, 16)))].sort();
const reminders = (expected: string[]) => waitFor(() => expect(times()).toEqual(expected));

test('first use: downloads, then shows medicines and sets reminders', async () => {
  await open();
  await show(<MedicationListScreen />);
  expect(await screen.findByText(/^Placebex/)).toBeTruthy();
  await reminders(['08:00']);
});

test('first use without a connection: says what to do, and leaves existing reminders alone', async () => {
  mockOnline = false;
  await mockPhone.gateway.schedule({
    identifier: 'med-reminder:before-the-update', title: 'Medication reminder', body: 'x',
    data: { v: 1, kind: 'dose', medicationId: MED, occurrenceId: SLOT, at: Date.now() + 3_600_000 },
  });
  await open();
  await show(<MedicationListScreen />);
  expect(await screen.findByText(/haven’t been loaded on this phone yet/)).toBeTruthy();
  expect(screen.queryByText(/No active medications/)).toBeNull();
  expect(mockPhone.pending.size).toBe(1);
  expect(mockPhone.count('cancel')).toBe(0);
  expect(useReminderHealth.getState().unread).toBe(false);
  mockOnline = true;
  await act(async () => mockNetwork({ isConnected: true })); // The first the app hears of the network.
  expect(await screen.findByText(/^Placebex/)).toBeTruthy();
  await reminders(['08:00']);
});

test('offline: list, details and Today show what is on the phone', async () => {
  await usedThenOffline();
  await (await show(<MedicationListScreen />)).unmount();
  const details = await show(<MedicationDetailScreen id={MED} />);
  expect(await screen.findByText('08:00')).toBeTruthy();
  await details.unmount();
  await show(<TodayScreen />);
  expect(await screen.findByText('Placebex, 20 mg')).toBeTruthy();
});

test('offline: adding a medicine and a schedule sets reminders at once, and they are sent later', async () => {
  mockServer[USER] = { medications: [], schedules: [], profile: null };
  await usedThenOffline();
  const add = await show(<AddMedicationScreen />);
  await fireEvent.changeText(await screen.findByLabelText(/Medication name/), 'Testalin');
  await press('Save');
  await waitFor(() => expect(mockRouter.back).toHaveBeenCalledTimes(1));
  await add.unmount();
  const [m] = await openData()!.medications.list();
  expect(m!.name).toBe('Testalin');

  await show(<ScheduleScreen medicationId={m!.id} />);
  await press(/Time 1/);
  await fireEvent.press(screen.getByRole('radio', { name: 'hour 09' }));
  await fireEvent.press(screen.getByRole('radio', { name: 'minute 30' }));
  await press('Set time');
  await press('Save schedule');
  await waitFor(() => expect(mockRouter.back).toHaveBeenCalledTimes(2));
  await reminders(['09:30']);
  expect(mockSent).toEqual([]);
  expect(await accounts!.unsent()).toBe(2);

  mockOnline = true;
  await idle();
  expect(mockSent).toEqual(['save medication', 'save schedule']);
  expect(times()).toEqual(['09:30']);
});

test('offline: pause, archive, restore and delete change reminders at once', async () => {
  await usedThenOffline();
  await show(<MedicationDetailScreen id={MED} />);
  await reminders(['08:00']);
  await press('Pause schedule');
  await reminders([]);
  await press('Resume schedule');
  await reminders(['08:00']);
  await press('Archive medication');
  await press('Archive');
  await reminders([]);
  await press('Restore medication');
  await press('Resume schedule');
  await reminders(['08:00']);
  await press('Delete medication');
  await press('Delete');
  await reminders([]);
  expect(mockRouter.dismissTo).toHaveBeenCalled();
});

test('a change from another device reaches screens and reminders when the app is reopened', async () => {
  await open();
  await show(<MedicationDetailScreen id={MED} />);
  await reminders(['08:00']);
  mockServer[USER] = { ...mockServer[USER]!, medications: [medication({ version: 2, name: 'Placebex forte' })], schedules: [schedule('10:00', { version: 2 })] };
  await act(async () => onAppState.forEach((f) => f('active')));
  expect(await screen.findByText('Placebex forte')).toBeTruthy();
  expect(await screen.findByText('10:00')).toBeTruthy();
  await reminders(['10:00']);
});

test('changed elsewhere while a form is open: nothing is overwritten, and the user chooses', async () => {
  await open();
  await show(<EditMedicationScreen id={MED} />);
  await fireEvent.changeText(await screen.findByLabelText(/Notes/), 'mine');
  mockServer[USER] = { ...mockServer[USER]!, medications: [medication({ version: 2, notes: 'theirs' })] };
  await idle();
  await press('Save changes');
  expect(await screen.findByText('Changed somewhere else')).toBeTruthy();
  expect((await openData()!.medications.get(MED)).notes).toBe('theirs');
  await press('Keep what I typed');
  await press('Save changes');
  await waitFor(() => expect(mockRouter.back).toHaveBeenCalled());
  expect((await openData()!.medications.get(MED)).notes).toBe('mine');
});

test('a conflict leaves this phone’s version and its reminders in place', async () => {
  await usedThenOffline();
  await show(<MedicationDetailScreen id={MED} />);
  await reminders(['08:00']);
  const s = (await openData()!.schedules.getForMedication(MED))!;
  await act(async () => {
    await openData()!.schedules.setActive(s, false);
    await queries.invalidateQueries();
  });
  await reminders([]);
  mockOnline = true;
  mockServer[USER] = { ...mockServer[USER]!, schedules: [schedule('10:00', { version: 2 })] };
  await act(async () => onAppState.forEach((f) => f('active')));
  await waitFor(async () => expect((await openData()!.engine.status()).conflicts).toBe(1));
  await idle();
  expect(times()).toEqual([]); // Paused here, whatever the other device says.
  expect((await openData()!.schedules.getForMedication(MED))!.slots[0]!.localTime).toBe('08:00');
});

test('switching accounts: the other person’s medicines never show, and reminders follow', async () => {
  await open();
  await show(<MedicationListScreen />);
  expect(await screen.findByText(/^Placebex/)).toBeTruthy();
  await reminders(['08:00']);
  await act(async () => {
    setAuth({ user: { id: OTHER }, profile: { ...PROFILE, id: OTHER } });
    await openAccount(OTHER);
  });
  expect(await screen.findByText(/No active medications/)).toBeTruthy();
  expect(screen.queryByText(/^Placebex/)).toBeNull();
  await reminders([]);
});

test('a newer profile from the server is used: the time zone moves the reminders', async () => {
  mockServer[USER]!.profile = {
    id: USER, display_name: 'Sam', avatar_url: null, home_timezone: 'Asia/Kolkata', timezone_mode: 'home', locale: 'en',
    show_med_name_on_notifications: false, grace_window_minutes: 120, app_role: 'user', onboarding_completed_at: T0,
    version: 2, deleted_at: null, created_at: T0, updated_at: T0,
  };
  await open();
  await show();
  await reminders(['02:30']);
});

describe('without any screen open', () => {
  test('the first list waits for the first download', async () => {
    await open();
    expect((await medicationsOf(USER).list()).map((m) => m.name)).toEqual(['Placebex']);
  });

  test('opening the app fetches what changed elsewhere', async () => {
    await usedThenOffline();
    await accounts!.close();
    mockOnline = true;
    mockServer[USER]!.medications = [medication({ version: 2, name: 'Placebex forte' })];
    await open();
    await waitFor(async () => expect((await medicationsOf(USER).get(MED)).name).toBe('Placebex forte'));
  });

  test('a change is sent without being asked', async () => {
    await open();
    await idle();
    const m = await medicationsOf(USER).get(MED);
    await medicationsOf(USER).update(MED, m.version, { ...m, notes: 'with food' });
    await waitFor(() => expect(mockSent).toEqual(['save medication']));
  });

  test('a screen of the previous person gets nothing of the next', async () => {
    await open();
    await idle();
    await expect(medicationsOf(OTHER).list()).rejects.toMatchObject({ kind: 'unavailable' });
    await expect(medicationsOf(undefined).list()).rejects.toMatchObject({ kind: 'unavailable' });
  });
});
