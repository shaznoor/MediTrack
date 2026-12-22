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

import { lightColors } from '@meditrack/ui-tokens';

import { ToastProvider } from '../components/ui';
import { accounts, openAccount, openData } from '../data/account';
import { useSyncState } from '../data/sync/state';
import { medicationsOf } from '../data/repositories';
import { AddMedicationScreen } from '../features/medications/AddMedicationScreen';
import { EditMedicationScreen } from '../features/medications/EditMedicationScreen';
import { MedicationDetailScreen } from '../features/medications/MedicationDetailScreen';
import { MedicationListScreen } from '../features/medications/MedicationListScreen';
import { useReminderHealth } from '../features/reminders/health';
import { ReminderSync } from '../features/reminders/ReminderSync';
import { ScheduleScreen } from '../features/schedules/ScheduleScreen';
import { DoseScreen } from '../features/doses/DoseScreen';
import { HistoryScreen } from '../features/history/HistoryScreen';
import { ConflictScreen } from '../features/sync/ConflictScreen';
import { SyncRunner } from '../features/sync/SyncRunner';
import { SyncSection } from '../features/sync/SyncSection';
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
/** The record as the server has it now. */
const mockOnServer = (
  userId: string,
  entity: string,
  id: string,
): { id: string; version: number } | null => {
  const { scheduleFromRow } = jest.requireActual('../data/schedule-repository');
  const { medicationFromRow } = jest.requireActual('../data/medication-repository');
  const { medications, schedules } = mockServer[userId]!;
  const list = entity === 'schedule' ? schedules.map(scheduleFromRow) : medications.map(medicationFromRow);
  return (list as { id: string; version: number }[]).find((x) => x.id === id) ?? null;
};
/** Makes the server refuse every change as invalid. */
let mockRefuse = false;
/** What the server says about sent doses; by default it isn't ready for them. */
let mockDoseAnswer: ((d: Record<string, unknown>) => object) | null = null;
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
      send: async (step: { do: string; entity: string; expectedVersion: number | null; record: { id: string } }) => {
        online();
        if (mockRefuse) throw new ServerError('invalid');
        const there = mockOnServer(userId, step.entity, step.record.id);
        // Nothing is stored here, so only a newer version than the phone has counts.
        if (there && there.version > (step.expectedVersion ?? 0)) throw new ServerError('version');
        mockSent.push(`${step.do} ${step.entity}`);
        return { ...step.record, version: (step.expectedVersion ?? 0) + 1 };
      },
      readMedication: async (id: string) => (online(), mockOnServer(userId, 'medication', id)),
      readSchedule: async (id: string) => (online(), mockOnServer(userId, 'schedule', id)),
      pull: async () => {
        online();
        return { user_id: userId, server_time: '2026-01-01T00:00:00+00:00', full: true, ...mockServer[userId] };
      },
      // Nothing is stored here, so every answer goes on waiting.
      sendDoses: async (doses: { occurrence_id: string }[]) => {
        online();
        return doses.map((d) =>
          mockDoseAnswer?.(d) ?? { occurrence_id: d.occurrence_id, result: 'refused', why: 'later', dose: null },
        );
      },
      // As the server does by itself: the plan of everything it has.
      pullDoses: async (after: number) => {
        online();
        const { medicationPlan, schedulePlan } = jest.requireActual('../domain/doses');
        const { scheduleFromRow } = jest.requireActual('../data/schedule-repository');
        const { medicationFromRow } = jest.requireActual('../data/medication-repository');
        const { medications, schedules } = mockServer[userId]!;
        const plan = (entity: string, x: { id: string; version: number; medicationId?: string }, content: object) => ({
          kind: 'plan',
          item: {
            user_id: userId, entity, entity_id: x.id, medication_id: x.medicationId ?? x.id, version: x.version, part: 0,
            valid_from: x.version === 1 ? '2026-01-01T00:00:00+00:00' : new Date().toISOString(), zone: 'UTC', content,
          },
        });
        const items = [
          ...medications.map((x) => medicationFromRow(x)).map((m) => plan('medication', m, medicationPlan(m))),
          ...schedules.map((x) => scheduleFromRow(x)).map((s) => plan('schedule', s, schedulePlan(s))),
        ];
        const last = items.reduce((n, x) => n + x.item.version, 0);
        return {
          user_id: userId, last, next: last, more: false, tracking_from: null, tracking_zone: null,
          items: after < last ? items : [],
        };
      },
      startTracking: async () => online(),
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
  mockRefuse = false;
  mockDoseAnswer = null;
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
  jest.useRealTimers();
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

describe('what the user is told', () => {
  const edit = async (x: object) => {
    const m = await medicationsOf(USER).get(MED);
    await act(async () => void (await medicationsOf(USER).update(MED, m.version, { ...m, ...x })));
  };
  /** Edited here while offline, and on another device; then online again. */
  const conflict = async (mine: object, theirs: object) => {
    await usedThenOffline();
    await edit(mine);
    mockOnline = true;
    mockServer[USER]!.medications = [medication({ version: 2, ...theirs })];
    await idle();
  };
  const choose = () => show(<ConflictScreen entity="medication" id={MED} />);

  test('in order: nothing at all', async () => {
    await open();
    await idle();
    await show(<TodayScreen />);
    expect(await screen.findByText('Placebex, 20 mg')).toBeTruthy();
    expect(screen.queryByText(/sync|Offline|two devices/i)).toBeNull();
  });

  test('a running sync doesn’t make messages flicker', async () => {
    const seen: (string | undefined)[] = [];
    const stop = useSyncState.subscribe((s) => seen.push(s.settled?.state, s.status?.state));
    await usedThenOffline();
    await idle();
    stop();
    expect(seen).toContain('SYNCING'); // As status, for Settings…
    expect(seen.filter((_, i) => i % 2 === 0)).not.toContain('SYNCING'); // …never for the lists.
  });

  test('offline: how much is waiting; saving never claims to be synced', async () => {
    await usedThenOffline();
    await idle();
    await show(<MedicationListScreen />);
    expect(await screen.findByText('Offline')).toBeTruthy();
    await edit({ notes: 'x' });
    expect(await screen.findByText('Offline · 1 change waiting to sync')).toBeTruthy();
    await screen.unmount();
    await show(<EditMedicationScreen id={MED} />);
    await fireEvent.changeText(await screen.findByLabelText(/Notes/), 'y');
    await press('Save changes');
    expect(await screen.findByText(/Changes saved. Saved on this phone; not synced yet./)).toBeTruthy();
    mockOnline = true;
    await idle();
    expect(await accounts!.unsent()).toBe(0);
  });

  test('Settings: status, last sync and what is only here', async () => {
    await open();
    await idle();
    await show(<SyncSection />);
    expect(screen.getByText('Synced')).toBeTruthy();
    expect(screen.getByText('Nothing')).toBeTruthy();
    expect(screen.queryByText('Not yet')).toBeNull();
    expect(screen.getByText('Everything on this phone is also saved in your account.')).toBeTruthy();
    mockOnline = false;
    await edit({ notes: 'x' });
    await press('Sync now');
    expect(await screen.findByText('Offline')).toBeTruthy();
    expect(screen.getByText('1 change')).toBeTruthy();
    expect(screen.getByText('1 change is saved on this phone and will be sent when you’re back online.')).toBeTruthy();
    expect(screen.queryByText(/also saved in your account/)).toBeNull();
    mockOnline = true;
    await press('Sync now');
    expect(await screen.findByText('Everything on this phone is also saved in your account.')).toBeTruthy();
  });

  test('a conflict is announced on Today and leads to the choice', async () => {
    await conflict({ notes: 'mine' }, { notes: 'theirs' });
    await show(<TodayScreen />);
    expect(await screen.findByText('Placebex was changed on two devices')).toBeTruthy();
    expect(screen.queryByText(/waiting to sync/)).toBeNull();
    await press('Choose a version');
    expect(mockRouter.push).toHaveBeenCalledWith({ pathname: '/conflict/[entity]/[id]', params: { entity: 'medication', id: MED } });
  });

  test('stopped on the other device: says that this phone goes on reminding', async () => {
    await conflict({ notes: 'mine' }, { is_active: false });
    await show(<MedicationDetailScreen id={MED} />);
    expect(await screen.findByText('It was archived on another device. This phone is still reminding you.')).toBeTruthy();
    await reminders(['08:00']);
  });

  test('only what differs is shown, and the other version can be used', async () => {
    await conflict({ notes: 'mine' }, { notes: 'theirs' });
    await choose();
    expect(await screen.findByText('mine')).toBeTruthy();
    expect(screen.getByText('theirs')).toBeTruthy();
    expect(screen.queryByText('20 mg')).toBeNull(); // The same on both.
    await press('Use the other version');
    await waitFor(() => expect(mockRouter.back).toHaveBeenCalled());
    expect((await medicationsOf(USER).get(MED)).notes).toBe('theirs');
    expect(mockSent).toEqual([]);
  });

  test('mine can be kept, and is sent', async () => {
    await conflict({ notes: 'mine' }, { notes: 'theirs' });
    await choose();
    await press('Keep this phone’s version');
    await waitFor(() => expect(mockSent).toEqual(['save medication']));
    expect((await medicationsOf(USER).get(MED)).notes).toBe('mine');
  });

  test('or both combined by hand', async () => {
    await conflict({ notes: 'mine' }, { notes: 'theirs' });
    await choose();
    await press('Combine them myself');
    expect(await screen.findByText('Notes: theirs')).toBeTruthy();
    await fireEvent.changeText(screen.getByLabelText(/Notes/), 'mine and theirs');
    await press('Save');
    await waitFor(() => expect(mockRouter.back).toHaveBeenCalled());
    expect((await medicationsOf(USER).get(MED)).notes).toBe('mine and theirs');
  });

  test('the other version changes while the question is open: nothing is done, and the new one is shown', async () => {
    await conflict({ notes: 'mine' }, { notes: 'theirs' });
    await choose();
    expect(await screen.findByText('theirs')).toBeTruthy();
    mockServer[USER]!.medications = [medication({ version: 3, notes: 'newer' })];
    await idle();
    expect(await screen.findByText('newer')).toBeTruthy();
    expect((await medicationsOf(USER).get(MED)).notes).toBe('mine');
  });

  test('a deletion is asked about once more, whichever side it is on', async () => {
    await conflict({ notes: 'mine' }, { deleted_at: T0 });
    await choose();
    expect(await screen.findByText(/it was deleted on another device/)).toBeTruthy();
    await press('Delete it here too');
    expect(await screen.findByText('Delete Placebex?')).toBeTruthy();
    expect((await medicationsOf(USER).get(MED)).notes).toBe('mine');
    await press('Delete');
    await waitFor(() => expect(mockRouter.back).toHaveBeenCalled());
    await expect(medicationsOf(USER).get(MED)).rejects.toMatchObject({ kind: 'not-found' });
  });

  test('a schedule is shown whole on both sides', async () => {
    await usedThenOffline();
    const r = openData()!.schedules;
    await r.setActive((await r.getForMedication(MED))!, false);
    mockOnline = true;
    mockServer[USER]!.schedules = [schedule('10:00', { version: 2 })];
    await idle();
    await show(<ConflictScreen entity="schedule" id={SCHEDULE} />);
    expect(await screen.findByText('08:00')).toBeTruthy();
    expect(screen.getByText('10:00')).toBeTruthy();
    expect(screen.getAllByText('Every day')).toHaveLength(2);
    expect(screen.getAllByText('Times (different)')).toHaveLength(2);
    expect(screen.queryByRole('button', { name: 'Combine them myself' })).toBeNull();
    await press('Use the other version');
    await reminders(['10:00']);
  });

  test('already settled', async () => {
    await open();
    await idle();
    await choose();
    expect(await screen.findByText('Already settled')).toBeTruthy();
  });

  test('a refused change: shown, and can be given up', async () => {
    await open();
    await idle();
    mockRefuse = true;
    await edit({ notes: 'refused' });
    await idle();
    const list = await show(<MedicationListScreen />);
    await press('1 change couldn’t be synced');
    expect(mockRouter.push).toHaveBeenCalledWith('/settings');
    await list.unmount();
    await show(<SyncSection />);
    expect(await screen.findByText('Placebex couldn’t be synced')).toBeTruthy();
    await press('Discard');
    expect(await screen.findByText('Discard this change?')).toBeTruthy();
    await fireEvent.press(screen.getAllByRole('button', { name: 'Discard' }).at(-1)!);
    await waitFor(() => expect(screen.queryByText('Placebex couldn’t be synced')).toBeNull());
    expect((await medicationsOf(USER).get(MED)).notes).toBeNull();
  });

  test('a repaired file: told until confirmed, with what may be lost', async () => {
    await open();
    await idle();
    await act(async () => useSyncState.setState({ repaired: { rescued: 2, lost: true } }));
    await show(<TodayScreen />);
    expect(screen.getByText(/2 changes that weren’t synced yet were saved/)).toBeTruthy();
    expect(screen.getByText(/may be lost/)).toBeTruthy();
    await press('OK, I’ve read this');
    expect(screen.queryByText(/was repaired/)).toBeNull();
  });

  test('a guest whose session ended', async () => {
    await usedThenOffline();
    await idle();
    await act(async () => setAuth({ isAnonymous: true, sessionEnded: true }));
    const list = await show(<MedicationListScreen />);
    expect(await screen.findByText(/This guest account can’t sync any more/)).toBeTruthy();
    await list.unmount();
    await show(<SyncSection />);
    expect(screen.getByText('Stopped')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Sync now' })).toBeNull();
  });
});

describe('doses on Today', () => {
  /** Only the clock stands still; timers run as usual. */
  const clock = (text: string) =>
    jest.useFakeTimers({
      now: new Date(`2026-01-05T${text}:00Z`),
      doNotFake: [
        'setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'setImmediate', 'clearImmediate',
        'nextTick', 'queueMicrotask', 'performance', 'hrtime', 'requestAnimationFrame', 'cancelAnimationFrame',
        'requestIdleCallback', 'cancelIdleCallback',
      ],
    });
  const reopen = () => act(async () => onAppState.forEach((f) => f('active')));
  const firstReminder = () =>
    [...mockPhone.pending.values()].filter((p) => !p.identifier.endsWith('keep-going')).map((p) => new Date(p.at!).toISOString().slice(0, 16)).sort()[0];
  const today = async (time: string) => {
    clock(time);
    await open();
    await idle();
    return show(<TodayScreen />);
  };

  test('a dose goes from upcoming to due to missed by the clock alone', async () => {
    await today('07:00');
    expect(await screen.findByText('Upcoming')).toBeTruthy();
    expect(screen.queryByText('Due')).toBeNull();
    clock('08:30');
    await reopen();
    expect(await screen.findByText('Due')).toBeTruthy();
    clock('10:01');
    await reopen();
    expect(await screen.findByText('Missed')).toBeTruthy();
    expect(screen.queryByText('Due')).toBeNull();
  });

  test('offline: taken with one tap, kept on the phone, and taken back', async () => {
    const view = await today('08:05');
    mockOnline = false;
    await press('Taken, Placebex, 20 mg, 08:00');
    expect(await screen.findByText('Taken at 08:05')).toBeTruthy();
    expect(screen.queryByText('Due')).toBeNull();
    expect(screen.queryByRole('button', { name: /^Skip/ })).toBeNull();
    expect(await accounts!.unsent()).toBe(1);

    // Still there after leaving and coming back.
    await view.unmount();
    await show(<TodayScreen />);
    expect(await screen.findByText('Taken at 08:05')).toBeTruthy();

    await press(/^Undo/);
    expect(await screen.findByText('Due')).toBeTruthy();
    await press(/^Skip/);
    expect(await screen.findByRole('button', { name: /Placebex.*Skipped/ })).toBeTruthy();
    const [dose] = (await openData()!.doses.today()).doses;
    const { history } = await openData()!.doses.get(dose!.occurrenceId);
    expect(history.map((h) => h.toStatus)).toEqual(['taken', 'pending', 'skipped']);
  });

  test('pressing a dose opens the dose and records nothing', async () => {
    await today('08:05');
    await press(/^Placebex/);
    const [dose] = (await openData()!.doses.today()).doses;
    expect(mockRouter.push).toHaveBeenCalledWith({ pathname: '/dose/[id]', params: { id: dose!.occurrenceId } });
    expect(await accounts!.unsent()).toBe(0);
  });

  test('first use in the afternoon: the morning is shown as planned, not as missed', async () => {
    await today('14:00');
    expect(await screen.findByText('Earlier today')).toBeTruthy();
    expect(screen.getByText('08:00')).toBeTruthy();
    expect(screen.queryByText('Missed')).toBeNull();
    expect(screen.queryByRole('button', { name: /^(Taken|Skip)/ })).toBeNull();
    // The next day is a normal one.
    clock('14:00');
    jest.setSystemTime(new Date('2026-01-06T14:00:00Z'));
    await reopen();
    expect(await screen.findByText('Missed')).toBeTruthy();
    expect(screen.queryByText('Earlier today')).toBeNull();
  });

  test('two quick taps record one answer', async () => {
    await today('08:05');
    const button = await screen.findByRole('button', { name: /^Taken/ });
    await act(async () => {
      void fireEvent.press(button);
      void fireEvent.press(button);
    });
    expect(await screen.findByText(/Taken at/)).toBeTruthy();
    const [dose] = (await openData()!.doses.today()).doses;
    expect((await openData()!.doses.get(dose!.occurrenceId)).history).toHaveLength(1);
    expect(screen.queryByText(/recorded somewhere else/)).toBeNull();
  });

  test('taken early: no reminder for it, the others stay; taken back, it returns', async () => {
    await today('07:30');
    await waitFor(() => expect(firstReminder()).toBe('2026-01-05T08:00'));
    const before = mockPhone.pending.size;
    await press(/^Taken/);
    await waitFor(() => expect(firstReminder()).toBe('2026-01-06T08:00'));
    expect(mockPhone.pending.size).toBe(before - 1);
    await press(/^Undo/);
    await waitFor(() => expect(firstReminder()).toBe('2026-01-05T08:00'));
  });

  test('recording a dose removes its reminder from the screen, and no other', async () => {
    await today('08:05');
    const [dose] = (await openData()!.doses.today()).doses;
    const own = `med-reminder:${dose!.occurrenceId}`;
    mockPhone.shown.add(own).add('med-reminder:another');
    await press(/^Skip/);
    await waitFor(() => expect([...mockPhone.shown]).toEqual(['med-reminder:another']));
  });

  test('a new time for the medicine shows on Today at once', async () => {
    await today('07:00');
    await screen.findByText('08:00');
    const s = (await openData()!.schedules.getForMedication(MED))!;
    await act(async () => {
      await openData()!.schedules.setActive(s, false);
      await queries.invalidateQueries({ queryKey: ['schedules', USER, 'active'] });
    });
    expect(await screen.findByText('Nothing scheduled')).toBeTruthy();
  });

  test('other days are a plan: nothing can be recorded there', async () => {
    await today('08:05');
    await screen.findByText('Due');
    await fireEvent.press(screen.getByRole('radio', { name: 'Tuesday 6 January' }));
    expect(await screen.findByText('Placebex, 20 mg')).toBeTruthy();
    expect(screen.queryByRole('button', { name: /^(Taken|Skip|Undo)/ })).toBeNull();
  });

  test('if doses can’t be read, the plan is still shown and every reminder stays', async () => {
    clock('07:00');
    await open();
    await idle();
    const { doses } = openData()!;
    const broken = jest.spyOn(doses, 'today').mockRejectedValue(new Error('x'));
    const answered = jest.spyOn(doses, 'answered').mockRejectedValue(new Error('x'));
    await show(<TodayScreen />);
    expect(await screen.findByText('Doses can’t be recorded right now')).toBeTruthy();
    expect(screen.getByText('08:00')).toBeTruthy();
    expect(screen.queryByRole('button', { name: /^Taken/ })).toBeNull();
    await waitFor(() => expect(firstReminder()).toBe('2026-01-05T08:00'));
    broken.mockRestore();
    answered.mockRestore();
  });

  test('answered differently on two devices: said on the dose, without buttons', async () => {
    await today('08:05');
    const [dose] = (await openData()!.doses.today()).doses;
    const spy = jest.spyOn(openData()!.doses, 'today').mockResolvedValue({ doses: [{ ...dose!, question: true }], failed: 0, trackedSince: T0 });
    await reopen();
    expect(await screen.findByText(/Recorded differently on another device/)).toBeTruthy();
    expect(screen.queryByRole('button', { name: /^(Taken|Skip|Undo)/ })).toBeNull();
    spy.mockRestore();
  });
});

describe('the dose sheet', () => {
  const clock = (text: string) =>
    jest.useFakeTimers({
      now: new Date(`2026-01-05T${text}:00Z`),
      doNotFake: [
        'setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'setImmediate', 'clearImmediate',
        'nextTick', 'queueMicrotask', 'performance', 'hrtime', 'requestAnimationFrame', 'cancelAnimationFrame',
        'requestIdleCallback', 'cancelIdleCallback',
      ],
    });
  /** The phone at 08:05 with today's 08:00 dose, optionally answered already. */
  const ready = async (answer?: 'taken' | 'skipped') => {
    clock('08:05');
    await open();
    await idle();
    const [dose] = (await openData()!.doses.today()).doses;
    if (answer) {
      await act(async () => {
        await openData()!.doses.answer(dose!.occurrenceId, null, {
          status: answer,
          takenAt: answer === 'taken' ? '2026-01-05T08:05:00.000Z' : null,
          note: null,
        });
      });
    }
    return dose!.occurrenceId;
  };
  const sheet = async (id: string) => {
    const view = await show(<DoseScreen occurrenceId={id} />);
    await screen.findByText('Placebex, 20 mg');
    return view;
  };
  const pick = async (hour: string, minute: string) => {
    await press(/^Time taken/);
    await fireEvent.press(screen.getByRole('radio', { name: `hour ${hour}` }));
    await fireEvent.press(screen.getByRole('radio', { name: `minute ${minute}` }));
    await press('Set time');
  };
  const stored = async (id: string) => openData()!.doses.get(id);

  test('corrects the time taken and adds a note; the earlier answer stays', async () => {
    const id = await ready('taken');
    await sheet(id);
    expect(screen.getByText('Recorded: taken at 08:05.')).toBeTruthy();
    await pick('07', '50');
    await fireEvent.changeText(screen.getByLabelText('Note'), '  with breakfast ');
    await press('Save');
    await waitFor(() => expect(mockRouter.back).toHaveBeenCalled());
    const { dose, history } = await stored(id);
    expect(dose.record).toMatchObject({ status: 'taken', takenAt: '2026-01-05T07:50:00.000Z', note: 'with breakfast' });
    expect(history.map((h) => [h.toStatus, h.reason])).toEqual([
      ['taken', 'answer'],
      ['taken', 'correction'],
    ]);
    expect(dose.corrected).toBe(true);
  });

  test('a note alone keeps the time taken to the second', async () => {
    const id = await ready();
    await act(async () => {
      await openData()!.doses.answer(id, null, { status: 'taken', takenAt: '2026-01-05T08:04:31.250Z', note: null });
    });
    await sheet(id);
    await fireEvent.changeText(screen.getByLabelText('Note'), 'late');
    await press('Save');
    await waitFor(() => expect(mockRouter.back).toHaveBeenCalled());
    const { dose, history } = await stored(id);
    expect(dose.record).toMatchObject({ takenAt: '2026-01-05T08:04:31.250Z', note: 'late' });
    expect(history.map((h) => h.reason)).toEqual(['answer', 'note']);
  });

  test('nothing changes without Save', async () => {
    const id = await ready('taken');
    await sheet(id);
    await fireEvent.press(screen.getByRole('radio', { name: /Skipped/ }));
    await press('Cancel');
    expect(await screen.findByText('Discard changes?')).toBeTruthy();
    await press('Discard');
    expect(mockRouter.back).toHaveBeenCalled();
    const { dose, history } = await stored(id);
    expect(dose.record!.status).toBe('taken');
    expect(history).toHaveLength(1);
  });

  test('a time in the future is refused on the phone, and nothing is saved', async () => {
    const id = await ready();
    await sheet(id);
    expect(screen.queryByRole('radio', { name: /Not recorded/ })).toBeNull();
    await fireEvent.press(screen.getByRole('radio', { name: /Taken/ }));
    await pick('09', '00');
    await press('Save');
    expect(await screen.findByText('The time taken can’t be in the future.')).toBeTruthy();
    expect(mockRouter.back).not.toHaveBeenCalled();
    expect((await stored(id)).dose.record).toBeNull();
  });

  test('taken back from the sheet: no answer, and every earlier one listed', async () => {
    const id = await ready('skipped');
    await sheet(id);
    expect(screen.getByText('Earlier answers')).toBeTruthy();
    await fireEvent.press(screen.getByRole('radio', { name: /Not recorded/ }));
    await press('Save');
    await waitFor(() => expect(mockRouter.back).toHaveBeenCalled());
    const { dose, history } = await stored(id);
    expect(dose.record!.status).toBe('pending');
    expect(dose.state).toBe('due');
    expect(history.map((h) => h.toStatus)).toEqual(['skipped', 'pending']);
  });

  test('answered elsewhere while the sheet was open: nothing is overwritten', async () => {
    const id = await ready('taken');
    await sheet(id);
    await fireEvent.press(screen.getByRole('radio', { name: /Skipped/ }));
    await act(async () => {
      await openData()!.doses.answer(id, { status: 'taken', takenAt: '2026-01-05T08:05:00.000Z', note: null }, {
        status: 'taken',
        takenAt: '2026-01-05T08:01:00.000Z',
        note: null,
      });
    });
    await press('Save');
    expect(await screen.findByText(/recorded somewhere else since you opened it/)).toBeTruthy();
    expect((await stored(id)).dose.record).toMatchObject({ status: 'taken', takenAt: '2026-01-05T08:01:00.000Z' });
    // The sheet now shows what is stored, and can be saved from there.
    expect(await screen.findByText('Recorded: taken at 08:01.')).toBeTruthy();
    expect(mockRouter.back).not.toHaveBeenCalled();
    await fireEvent.press(screen.getByRole('radio', { name: /Skipped/ }));
    await press('Save');
    await waitFor(() => expect(mockRouter.back).toHaveBeenCalled());
    expect((await stored(id)).dose.record!.status).toBe('skipped');
  });

  /** The server has "skipped, felt unwell" from another device for the dose this phone sends. */
  const answeredElsewhere = () => {
    mockDoseAnswer = (d) => {
      mockDoseAnswer = null;
      const { answers: _a, expected_version: _e, keep: _k, not_kept: _n, ...planned } = d;
      const at = '2026-01-05T08:02:00.000Z';
      return {
        occurrence_id: d.occurrence_id,
        result: 'conflict',
        why: null,
        dose: {
          ...planned,
          user_id: USER,
          status: 'skipped',
          taken_at: null,
          answered_at: at,
          note: 'felt unwell',
          version: 1,
          history: [
            { version: 1, answer_id: '6f1d1b9e-1111-4c2b-9a51-000000000001', from_status: null, to_status: 'skipped',
              from_taken_at: null, to_taken_at: null, reason: 'answer', not_kept: null, answered_at: at },
          ],
        },
      };
    };
  };

  test('two answers: Today asks, the sheet shows both, and the other one is kept', async () => {
    const id = await ready();
    answeredElsewhere();
    const today = await show(<TodayScreen />);
    await press('Taken, Placebex, 20 mg, 08:00');
    await idle();
    expect(await screen.findByText('A dose of Placebex was recorded differently on two devices')).toBeTruthy();
    await press('Choose an answer');
    expect(mockRouter.push).toHaveBeenCalledWith({ pathname: '/dose/[id]', params: { id } });
    await today.unmount();

    await show(<DoseScreen occurrenceId={id} />);
    expect(await screen.findByText('On this phone')).toBeTruthy();
    expect(screen.getByText('Taken at 08:05')).toBeTruthy();
    expect(screen.getByText('Skipped')).toBeTruthy();
    expect(screen.getByText('felt unwell')).toBeTruthy();
    expect(screen.queryByRole('radio', { name: /Taken/ })).toBeNull();
    await press('Keep the other answer');
    await waitFor(() => expect(mockRouter.back).toHaveBeenCalled());
    const { dose, history } = await stored(id);
    expect(dose.question).toBe(false);
    expect(dose.record).toMatchObject({ status: 'skipped', note: 'felt unwell' });
    const decision = history[history.length - 1]!;
    expect(decision.reason).toBe('conflict');
    expect(decision.notKept).toEqual([expect.objectContaining({ by: 'device', status: 'taken' })]);
  });

  test('two answers, this phone’s kept: the other answer is still in the history', async () => {
    const id = await ready();
    answeredElsewhere();
    await act(async () => {
      await openData()!.doses.answer(id, null, { status: 'taken', takenAt: '2026-01-05T08:05:00.000Z', note: null });
    });
    await idle();
    await show(<DoseScreen occurrenceId={id} />);
    await press('Keep this phone’s answer');
    await waitFor(() => expect(mockRouter.back).toHaveBeenCalled());
    const { dose, history } = await stored(id);
    expect(dose.record!.status).toBe('taken');
    expect(history[history.length - 1]!.notKept).toEqual([expect.objectContaining({ by: 'server', status: 'skipped' })]);
  });

  test('the other answer changed meanwhile: nothing is decided, it is asked again', async () => {
    const id = await ready();
    answeredElsewhere();
    await act(async () => {
      await openData()!.doses.answer(id, null, { status: 'taken', takenAt: '2026-01-05T08:05:00.000Z', note: null });
    });
    await idle();
    const q = (await openData()!.doses.question(id))!;
    expect(await act(() => openData()!.doses.decide(id, 'mine', q.serverVersion + 1))).toBe('changed');
    expect((await stored(id)).dose.question).toBe(true);
  });
});

describe('History', () => {
  const clock = (at: string) =>
    jest.useFakeTimers({
      now: new Date(at),
      doNotFake: [
        'setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'setImmediate', 'clearImmediate',
        'nextTick', 'queueMicrotask', 'performance', 'hrtime', 'requestAnimationFrame', 'cancelAnimationFrame',
        'requestIdleCallback', 'cancelIdleCallback',
      ],
    });
  /** Used since 4 January 07:00, so the 4th and 5th are tracked. */
  const used = async (now: string) => {
    clock('2026-01-04T07:00:00Z');
    await open();
    await idle();
    // Tracking starts when doses are first read.
    await act(async () => void (await openData()!.doses.today()));
    jest.setSystemTime(new Date(now));
  };
  const dosesOfDay = async (date: string) => (await openData()!.doses.day(date)).doses;

  test('a month with what was taken, skipped and missed; no percentage', async () => {
    await used('2026-01-05T12:00:00Z');
    const [sunday] = await dosesOfDay('2026-01-04');
    await act(async () => {
      await openData()!.doses.answer(sunday!.occurrenceId, null, { status: 'taken', takenAt: '2026-01-04T08:10:00.000Z', note: null });
    });
    await show(<HistoryScreen />);
    expect(await screen.findByText('This month: 1 taken, 0 skipped, 1 missed')).toBeTruthy();
    expect(screen.getByText('January 2026')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Sunday 4 January: 1 taken' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Monday 5 January, today: 1 missed' })).toBeTruthy();
    // A taken dot and a missed square on the days (the legend is hidden from screen readers).
    expect(screen.getAllByTestId('mark-taken')).toHaveLength(1);
    expect(screen.getAllByTestId('mark-missed')).toHaveLength(1);
    expect(screen.queryByTestId('mark-skipped')).toBeNull();
    expect(screen.getAllByTestId('mark-skipped', { includeHiddenElements: true })).toHaveLength(1);
    // The selected day (today) is filled with the brand colour: its mark takes the text colour on it.
    expect(screen.getByTestId('mark-missed')).toHaveStyle({ backgroundColor: lightColors.textOnBrand });
    expect(screen.getByTestId('mark-taken')).toHaveStyle({ backgroundColor: lightColors.success });
    // Today is shown first: its dose was missed.
    expect(await screen.findByRole('button', { name: /^Placebex, 20 mg, 08:00, Missed/ })).toBeTruthy();
    expect(screen.queryByText(/%/)).toBeNull();

    await fireEvent.press(screen.getByRole('button', { name: /^Sunday 4 January/ }));
    expect(await screen.findByRole('button', { name: /^Placebex, 20 mg, 08:00, Taken at 08:10/ })).toBeTruthy();
  });

  test('a dose opens its sheet; a corrected one says so', async () => {
    await used('2026-01-05T12:00:00Z');
    const [dose] = await dosesOfDay('2026-01-05');
    await act(async () => {
      await openData()!.doses.answer(dose!.occurrenceId, null, { status: 'skipped', takenAt: null, note: null });
      await openData()!.doses.answer(dose!.occurrenceId, { status: 'skipped', takenAt: null, note: null }, {
        status: 'taken',
        takenAt: '2026-01-05T08:30:00.000Z',
        note: null,
      });
    });
    await show(<HistoryScreen />);
    const row = await screen.findByRole('button', { name: /Taken at 08:30, corrected/ });
    expect(screen.getByText('Corrected')).toBeTruthy();
    await fireEvent.press(row);
    expect(mockRouter.push).toHaveBeenCalledWith({ pathname: '/dose/[id]', params: { id: dose!.occurrenceId } });
  });

  test('days not yet come can’t be chosen, nor later months', async () => {
    await used('2026-01-05T12:00:00Z');
    await show(<HistoryScreen />);
    await screen.findByText('January 2026');
    expect(screen.getByRole('button', { name: /^Tuesday 6 January/ })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Next month' })).toBeDisabled();
    await press('Previous month');
    expect(await screen.findByText('December 2025')).toBeTruthy();
    expect(await screen.findByText('This month: 0 taken, 0 skipped, 0 missed')).toBeTruthy();
  });

  test('the day listed always belongs to the month shown', async () => {
    await used('2026-01-05T12:00:00Z');
    await show(<HistoryScreen />);
    await screen.findByText('January 2026');
    expect(screen.getByRole('button', { name: /^Monday 5 January/ })).toBeSelected();
    await press('Previous month');
    await screen.findByText('December 2025');
    expect(screen.getByRole('button', { name: /^Monday 1 December/ })).toBeSelected();
    await press('Next month');
    await screen.findByText('January 2026');
    expect(screen.getByRole('button', { name: /^Monday 5 January/ })).toBeSelected();
  });

  test('a planned time later today isn’t listed: it is on Today', async () => {
    await used('2026-01-05T07:30:00Z');
    await show(<HistoryScreen />);
    expect(await screen.findByText('Nothing recorded or missed on this day.')).toBeTruthy();
  });

  test('counts are kept by planned date', async () => {
    await used('2026-01-05T12:00:00Z');
    const [dose] = await dosesOfDay('2026-01-05');
    await act(async () => {
      await openData()!.doses.answer(dose!.occurrenceId, null, { status: 'taken', takenAt: '2026-01-05T08:00:00.000Z', note: null });
    });
    const counts = await openData()!.doses.counts('2026-01-01', '2026-01-31');
    expect(counts).toEqual([
      { date: '2026-01-04', taken: 0, skipped: 0, missed: 1 },
      { date: '2026-01-05', taken: 1, skipped: 0, missed: 0 },
    ]);
  });

  test('with more than one medicine, one can be chosen, deleted ones included', async () => {
    await used('2026-01-05T12:00:00Z');
    const list = jest.spyOn(openData()!.doses, 'medications').mockResolvedValue([
      { id: MED, name: 'Placebex' },
      { id: 'aaaaaaaa-0000-4000-8000-000000000009', name: 'Gone' },
    ]);
    const counts = jest.spyOn(openData()!.doses, 'counts');
    await show(<HistoryScreen />);
    await fireEvent.press(await screen.findByRole('radio', { name: /Gone/ }));
    await waitFor(() =>
      expect(counts).toHaveBeenLastCalledWith('2026-01-01', '2026-01-31', 'aaaaaaaa-0000-4000-8000-000000000009'),
    );
    expect(await screen.findByText('This month: 0 taken, 0 skipped, 0 missed')).toBeTruthy();
    list.mockRestore();
    counts.mockRestore();
  });
});
