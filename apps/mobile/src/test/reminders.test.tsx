/// <reference types="jest" />
/**
 * Reminders through the real screens, hooks and repositories, with an
 * in-memory API and a fake phone notification system. Fictional data only.
 */
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react-native';
import React from 'react';
import { AppState, Platform } from 'react-native';
import { SafeAreaProvider } from 'react-native-safe-area-context';

import { ToastProvider } from '../components/ui';
import { EditMedicationScreen } from '../features/medications/EditMedicationScreen';
import { MedicationDetailScreen } from '../features/medications/MedicationDetailScreen';
import { ReminderNames } from '../features/reminders/ReminderStatus';
import { ReminderSync } from '../features/reminders/ReminderSync';
import { ReminderTaps } from '../features/reminders/ReminderTaps';
import { useAuthStore } from '../stores/auth-store';
import { createFakeNotifications, type FakeNotifications } from './fake-notifications';
import { createFakeServer, MED_ID, type FakeServer } from './fake-server';

let mockServer: FakeServer;
let mockPhone: FakeNotifications;
let mockTapped: { data?: unknown } | null = null;
const mockForget = jest.fn();
const mockRouter = { back: jest.fn(), push: jest.fn(), replace: jest.fn(), dismissTo: jest.fn() };
let mockSegments = ['(tabs)'];
let mockPathname = '/';
let mockDevice = 'Asia/Kolkata';
const mockUpdateProfile = jest.fn();
const mockFetchProfile = jest.fn();

// As in the web preview: straight to the server. With the phone's own data: offline.test.tsx.
jest.mock('../data/account', () => ({ accounts: null, openData: () => null }));
jest.mock('../lib/supabase', () => ({ getSupabaseClient: () => mockServer.client }));
jest.mock('../lib/logger', () => ({ logger: { info: jest.fn(), warn: jest.fn(), error: jest.fn() } }));
jest.mock('../lib/date', () => ({ ...jest.requireActual('../lib/date'), getDeviceTimezone: () => mockDevice }));
jest.mock('expo-router', () => ({
  useRouter: () => mockRouter,
  useSegments: () => mockSegments,
  usePathname: () => mockPathname,
}));
jest.mock('../features/auth/profile-service', () => ({
  profileService: {
    updateProfile: (...a: unknown[]) => mockUpdateProfile(...a),
    fetchProfile: (...a: unknown[]) => mockFetchProfile(...a),
  },
}));
jest.mock('../stores/auth-store', () => {
  const { create } = jest.requireActual('zustand');
  const useAuthStore = create((set: (s: object) => void) => ({
    setProfile: (profile: object) => set({ profile }),
  }));
  return { useAuthStore };
});
jest.mock('../data/notification-gateway', () => ({
  // Delegates on every call, so each test gets its own phone.
  notificationGateway: new Proxy({}, { get: (_, k) => (mockPhone.gateway as never)[k] }),
  useTappedNotification: () => mockTapped,
  forgetTappedNotification: () => mockForget(),
}));

const PROFILE = {
  id: 'user-1',
  version: 1,
  homeTimezone: 'Asia/Kolkata',
  timezoneMode: 'home',
  showMedNameOnNotifications: false,
};
const signedIn = { status: 'authenticated', user: { id: 'user-1' }, profile: PROFILE, isAnonymous: false };
const setAuth = (s: object) => useAuthStore.setState(s as never);

let queries: QueryClient;
let onAppState: ((s: 'active' | 'background') => void)[] = [];
beforeEach(() => {
  mockServer = createFakeServer();
  mockPhone = createFakeNotifications();
  mockTapped = null;
  mockSegments = ['(tabs)'];
  mockPathname = '/';
  mockDevice = 'Asia/Kolkata';
  mockForget.mockReset();
  mockUpdateProfile.mockReset();
  mockFetchProfile.mockReset();
  Object.values(mockRouter).forEach((f) => f.mockClear());
  queries = new QueryClient({ defaultOptions: { queries: { gcTime: Infinity } } });
  setAuth(signedIn);
  onAppState = [];
  jest.spyOn(AppState, 'addEventListener').mockImplementation((_, f) => {
    onAppState.push(f as never);
    return { remove: () => undefined } as never;
  });
});
afterEach(async () => {
  // The reconciler outlives a screen, as in the app: end each test signed out.
  await act(async () => setAuth({ status: 'unauthenticated', user: null, profile: null }));
  queries.clear();
});

const show = (ui: React.ReactElement | null = null) =>
  render(
    <SafeAreaProvider
      initialMetrics={{ frame: { x: 0, y: 0, width: 360, height: 800 }, insets: { top: 0, left: 0, right: 0, bottom: 0 } }}
    >
      <QueryClientProvider client={queries}>
        <ReminderSync />
        <ReminderTaps />
        <ToastProvider>{ui}</ToastProvider>
      </QueryClientProvider>
    </SafeAreaProvider>,
  );
const details = () => show(<MedicationDetailScreen id={MED_ID} />);
const press = async (name: string | RegExp) =>
  fireEvent.press(await screen.findByRole('button', { name }));
const reopen = () => act(async () => onAppState.forEach((f) => f('active')));
const times = () =>
  [...new Set([...mockPhone.pending.values()].filter((p) => !p.identifier.endsWith('keep-going')).map((p) => new Date(p.at!).toISOString().slice(11, 16)))].sort();
const pending = (n: number) => waitFor(() => expect(mockPhone.pending.size).toBe(n));
const FULL = 50; // two doses a day reach the limit before the window ends

describe('keeping reminders in step', () => {
  beforeEach(() => {
    mockServer.addMedication();
    mockServer.addSchedule(); // 08:00 and 20:00 in Kolkata = 02:30 and 14:30 UTC
  });

  test('at launch', async () => {
    await show();
    await pending(FULL);
    expect(times()).toEqual(['02:30', '14:30']);
  });

  test('pause, resume and delete', async () => {
    await details();
    await pending(FULL);
    await press('Pause schedule');
    await pending(0);
    await press('Resume schedule');
    await pending(FULL);
    await press('Delete schedule');
    await press('Delete');
    await pending(0);
  });

  test('archive removes them; restore does not bring them back while the schedule is paused', async () => {
    await details();
    await pending(FULL);
    await press('Archive medication');
    await press('Archive');
    await pending(0);
    await press('Restore medication');
    expect(await screen.findByText(/nothing is planned until you resume/)).toBeTruthy();
    expect(mockPhone.pending.size).toBe(0);
  });

  test('deleting the medication', async () => {
    await details();
    await pending(FULL);
    await press('Delete medication');
    await press('Delete');
    await pending(0);
  });

  test('renaming the medication rewrites reminders that show names', async () => {
    setAuth({ profile: { ...PROFILE, showMedNameOnNotifications: true } });
    await show(<EditMedicationScreen id={MED_ID} />);
    await pending(FULL);
    await fireEvent.changeText(await screen.findByLabelText('Medication name (required)'), 'Renamol');
    await press('Save changes');
    await waitFor(() =>
      expect([...mockPhone.pending.values()].filter((p) => p.body!.startsWith('Renamol'))).toHaveLength(FULL - 1),
    );
  });

  test('a change made elsewhere is picked up when the app is reopened', async () => {
    await show();
    await pending(FULL);
    mockServer.schedules[0]!.slots[0]!.local_time = '09:00:00';
    await reopen();
    await waitFor(() => expect(times()).toEqual(['03:30', '14:30']));
  });

  /**
   * Fixes the time but lets timers run. Within two hours after 20:00 in Tokyo
   * that dose counts as "due just now" and keeps its old reminder for today.
   */
  const atNoon = () =>
    jest.useFakeTimers({
      now: new Date('2026-06-01T06:30:00Z'),
      doNotFake: [
        'hrtime', 'nextTick', 'performance', 'queueMicrotask', 'requestAnimationFrame', 'cancelAnimationFrame',
        'requestIdleCallback', 'cancelIdleCallback', 'setImmediate', 'clearImmediate', 'setInterval', 'clearInterval',
        'setTimeout', 'clearTimeout',
      ],
    });
  afterEach(() => jest.useRealTimers());

  test('home timezone change', async () => {
    atNoon();
    await show();
    await pending(FULL);
    await act(async () => setAuth({ profile: { ...PROFILE, homeTimezone: 'Asia/Tokyo' } }));
    await waitFor(() => expect(times()).toEqual(['11:00', '23:00']));
    expect(mockPhone.pending.size).toBe(FULL);
  });

  test('device timezone change, for a schedule that follows the device', async () => {
    atNoon();
    mockServer.schedules[0]!.timezone_mode = 'device';
    await show();
    await pending(FULL);
    mockDevice = 'Asia/Tokyo';
    await reopen();
    await waitFor(() => expect(times()).toEqual(['11:00', '23:00']));
  });

  test('permission withdrawn and given back in system settings', async () => {
    await details();
    await pending(FULL);
    mockPhone.setAccess({ allowed: false, fix: 'settings' });
    await reopen();
    await pending(0);
    expect(await screen.findByText(/turned off in your phone’s settings/)).toBeTruthy();
    expect(screen.getByText(/MediTrack, then Notifications/)).toBeTruthy();
    mockPhone.setAccess({ allowed: true, fix: 'none' });
    await reopen();
    await pending(FULL);
  });

  test('offline: reminders already set are left alone', async () => {
    await show();
    await pending(FULL);
    mockServer.setFault('offline');
    await reopen();
    await act(async () => queries.removeQueries({ queryKey: ['schedules'] }));
    await reopen();
    expect(mockPhone.count('cancel')).toBe(0);
    expect(mockPhone.pending.size).toBe(FULL);
  });

  test('loading does not clear; signing out does', async () => {
    await show();
    await pending(FULL);
    await act(async () => setAuth({ status: 'loading', user: null, profile: null }));
    expect(mockPhone.pending.size).toBe(FULL);
    await act(async () => setAuth({ status: 'unauthenticated' }));
    await pending(0);
    expect(mockPhone.calls).toContain('dismissShown');
  });

  test('switching to another account takes the first one’s reminders with it', async () => {
    await show();
    await pending(FULL);
    // As the auth store does it: signed out by choice, then the other account, which has no schedules.
    await act(async () => setAuth({ status: 'unauthenticated', user: null, profile: null }));
    await pending(0);
    mockServer.medications.length = 0;
    mockServer.schedules.length = 0;
    await act(async () => setAuth({ ...signedIn, user: { id: 'user-2' }, profile: { ...PROFILE, id: 'user-2' } }));
    await reopen();
    await pending(0);
  });

  test('a session ended by the server leaves them alone; signing out later clears them', async () => {
    await show();
    await pending(FULL);
    await act(async () =>
      setAuth({ status: 'unauthenticated', sessionEnded: true, user: null, profile: null }),
    );
    await reopen();
    expect(mockPhone.pending.size).toBe(FULL);
    expect(mockPhone.calls).not.toContain('dismissShown');
    await act(async () => setAuth({ sessionEnded: false }));
    await pending(0);
  });
});

describe('after a restart', () => {
  const RESTART = /After a restart, unlock your phone/;
  afterEach(() => jest.restoreAllMocks());

  test.each([
    ['android', true],
    ['ios', false],
  ] as const)('%s: the need to unlock is explained: %s', async (os, shown) => {
    jest.replaceProperty(Platform, 'OS', os);
    mockServer.addMedication();
    mockServer.addSchedule();
    await details();
    expect(await screen.findByText('Reminders are on.')).toBeTruthy();
    expect(screen.queryByText(RESTART) !== null).toBe(shown);
    // How to stop them is in the phone's settings, named for this phone.
    expect(
      screen.getByText(
        os === 'ios'
          ? /To stop reminders, .* Settings, then MediTrack, then Notifications/
          : /To stop reminders, .* Settings, then Apps, then MediTrack, then Notifications/,
      ),
    ).toBeTruthy();
  });
});

describe('when reminders may be missing', () => {
  const WARNING = 'Some reminders may be missing on this phone.';
  beforeEach(() => {
    mockServer.addMedication();
    mockServer.addSchedule();
  });

  test('a reminder that can’t be set is shown, and trying again fixes it', async () => {
    mockPhone.failOn((id) => id.endsWith('keep-going'));
    await details();
    expect(await screen.findByText(WARNING)).toBeTruthy();
    expect(screen.queryByText('Reminders are on.')).toBeNull();
    mockPhone.failOn(() => false);
    await press('Try again');
    await pending(FULL);
    expect(await screen.findByText('Reminders are on.')).toBeTruthy();
    expect(screen.queryByText(WARNING)).toBeNull();
  });

  test('schedules that can’t be read: shown, and reminders already set stay', async () => {
    await details();
    await pending(FULL);
    mockServer.setReadFails(true);
    await reopen();
    expect(await screen.findByText(WARNING)).toBeTruthy();
    expect(mockPhone.pending.size).toBe(FULL);
    mockServer.setReadFails(false);
    await press('Try again');
    expect(await screen.findByText('Reminders are on.')).toBeTruthy();
  });

  test('a slow sync that ends after a failed read doesn’t hide it', async () => {
    let finish = () => undefined as void;
    const prepare = mockPhone.gateway.prepare;
    mockPhone.gateway.prepare = () => new Promise<void>((r) => (finish = r)).then(prepare);
    await details();
    mockServer.setReadFails(true);
    await act(async () => queries.invalidateQueries({ queryKey: ['schedules'] }));
    expect(await screen.findByText(WARNING)).toBeTruthy();
    mockPhone.gateway.prepare = prepare;
    await act(async () => finish());
    await pending(FULL);
    expect(screen.getByText(WARNING)).toBeTruthy();
  });

  test('a schedule that can’t be calculated is shown', async () => {
    mockServer.addMedication({ id: 'aaaaaaaa-0000-4000-8000-000000000002', name: 'Placebozol' });
    mockServer.schedules.push({
      ...mockServer.schedules[0]!,
      id: 'schedule-2',
      medication_id: 'aaaaaaaa-0000-4000-8000-000000000002',
      frequency_type: 'interval_days',
      interval_days: 0,
    });
    await details();
    expect(await screen.findByText(WARNING)).toBeTruthy();
    expect(mockPhone.pending.size).toBe(FULL);
  });

  test('being offline is not a warning', async () => {
    await details();
    await pending(FULL);
    mockServer.setFault('offline');
    await reopen();
    expect(screen.queryByText(WARNING)).toBeNull();
    expect(screen.getByText('Reminders are on.')).toBeTruthy();
  });
});

describe('permission', () => {
  beforeEach(() => {
    mockServer.addMedication();
    mockServer.addSchedule();
    mockPhone.setAccess({ allowed: false, fix: 'ask' });
  });

  test('is asked for only after the user chooses to', async () => {
    mockPhone.answerRequestWith({ allowed: true, fix: 'none', exact: true });
    await details();
    await screen.findByText('Reminders are off on this phone.');
    expect(mockPhone.calls).toEqual([]);
    await press('Turn on reminders');
    expect(mockPhone.calls).toEqual([]);
    await press('Continue');
    expect(await screen.findByText('Reminders are on.')).toBeTruthy();
    expect(mockPhone.count('requestAccess')).toBe(1);
    await pending(FULL);
  });

  test('denied: explained, not asked again, and schedules still work', async () => {
    mockPhone.answerRequestWith({ allowed: false, fix: 'settings', exact: true });
    await details();
    await screen.findByText('Reminders are off on this phone.');
    await press('Turn on reminders');
    await press('Continue');
    await screen.findByText(/turned off in your phone’s settings/);
    await reopen();
    expect(mockPhone.count('requestAccess')).toBe(1);
    expect(screen.queryByRole('button', { name: 'Turn on reminders' })).toBeNull();
    await press('Open phone settings');
    expect(mockPhone.calls).toContain('openSettings');
    await press('Pause schedule');
    await waitFor(() => expect(mockServer.schedules[0]!.is_active).toBe(false));
    expect(mockPhone.pending.size).toBe(0);
  });

  test('a request that fails is explained and can be tried again', async () => {
    mockPhone.gateway.requestAccess = async () => {
      throw new Error('native failure');
    };
    await details();
    await press('Turn on reminders');
    await press('Continue');
    expect(await screen.findByText(/Couldn’t turn on reminders/)).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Turn on reminders' })).toBeTruthy();
  });

  test('exact times not allowed: still scheduled, and says they may be late', async () => {
    mockPhone.setAccess({ allowed: true, fix: 'none', exact: false });
    await details();
    expect(await screen.findByText(/up to an hour late/)).toBeTruthy();
    await pending(FULL);
    const before = mockPhone.count('schedule');
    await press('Allow exact times');
    await waitFor(() => expect(screen.queryByText(/up to an hour late/)).toBeNull());
    await waitFor(() => expect(mockPhone.count('schedule')).toBe(before + FULL));
  });
});

describe('medication names', () => {
  test('changed on another device: told so, the latest choice is shown and applied', async () => {
    const { AuthServiceError } = jest.requireActual('../features/auth/auth-service');
    mockServer.addMedication();
    mockServer.addSchedule();
    mockUpdateProfile.mockRejectedValue(
      new AuthServiceError('stale', 'Your profile was changed on another device. It now shows the latest version.'),
    );
    mockFetchProfile.mockResolvedValue({ ...PROFILE, version: 5, showMedNameOnNotifications: true });
    await show(<ReminderNames />);
    await pending(FULL);
    await fireEvent.press(screen.getByRole('radio', { name: 'Show' }));
    expect(await screen.findByText(/changed on another device/)).toBeTruthy();
    expect(screen.queryByText(/Check your connection/)).toBeNull();
    expect(screen.getByRole('radio', { name: 'Show' })).toBeSelected();
    await waitFor(() =>
      expect([...mockPhone.pending.values()].filter((p) => p.body!.includes('Testacillin'))).toHaveLength(FULL - 1),
    );
  });


  test('hidden by default; showing them is saved and applied', async () => {
    mockServer.addMedication();
    mockServer.addSchedule();
    mockUpdateProfile.mockResolvedValue({ ...PROFILE, version: 2, showMedNameOnNotifications: true });
    await show(<ReminderNames />);
    await pending(FULL);
    expect([...mockPhone.pending.values()].some((p) => p.body!.includes('Testacillin'))).toBe(false);
    await fireEvent.press(screen.getByRole('radio', { name: 'Show' }));
    expect(mockUpdateProfile).toHaveBeenCalledWith('user-1', 1, { showMedNameOnNotifications: true });
    await waitFor(() =>
      expect([...mockPhone.pending.values()].filter((p) => p.body!.includes('Testacillin'))).toHaveLength(FULL - 1),
    );
  });
});

describe('tapping a reminder', () => {
  const dose = { v: 1, kind: 'dose', medicationId: MED_ID, occurrenceId: MED_ID, at: 1 };
  const target = { pathname: '/medication/[id]', params: { id: MED_ID } };

  test('opens the medication once', async () => {
    mockTapped = { data: dose };
    await show();
    expect(mockRouter.push).toHaveBeenCalledTimes(1);
    expect(mockRouter.push).toHaveBeenCalledWith(target);
    expect(mockForget).toHaveBeenCalledTimes(1);
  });

  test('after a cold start, waits for sign-in and the app to be ready', async () => {
    mockTapped = { data: dose };
    mockSegments = [];
    setAuth({ status: 'loading' });
    const view = await show();
    await act(async () => setAuth(signedIn));
    expect(mockRouter.push).not.toHaveBeenCalled();
    expect(mockForget).not.toHaveBeenCalled();
    mockSegments = ['(tabs)'];
    await act(async () => setAuth({ isAnonymous: true }));
    await view.unmount();
    await show();
    expect(mockRouter.push).toHaveBeenCalledWith(target);
  });

  test('opens from settings, which is outside the tabs', async () => {
    mockTapped = { data: dose };
    mockSegments = ['settings'];
    mockPathname = '/settings';
    await show();
    expect(mockRouter.push).toHaveBeenCalledWith(target);
  });

  // Read from the app folder, so that a new screen can't be forgotten.
  const { readdirSync } = jest.requireActual('node:fs');
  const screens = (readdirSync('app', { recursive: true }) as string[])
    .map((f) => f.replace(/\\/g, '/'))
    .filter((f) => f.endsWith('.tsx') && !/_layout|\+not-found/.test(f))
    .map((f) => f.replace(/\.tsx$/, ''));
  const before = (s: string) => s.startsWith('(auth)/') || ['index', 'welcome', 'onboarding'].includes(s);

  test.each(screens.filter((s) => !before(s)))('opens at once from %s', async (screenPath) => {
    mockTapped = { data: dose };
    mockSegments = screenPath.split('/');
    mockPathname = '/another-screen';
    await show();
    expect(mockRouter.push).toHaveBeenCalledTimes(1);
    expect(mockRouter.push).toHaveBeenCalledWith(target);
    expect(mockForget).toHaveBeenCalledTimes(1);
  });

  test.each(screens.filter(before))('waits on %s, before the app itself', async (screenPath) => {
    mockTapped = { data: dose };
    mockSegments = screenPath === 'index' ? [] : screenPath.split('/');
    await show();
    expect(mockRouter.push).not.toHaveBeenCalled();
    expect(mockForget).not.toHaveBeenCalled();
  });

  test('already on that medication: nothing to open', async () => {
    mockTapped = { data: dose };
    mockSegments = ['medication', '[id]'];
    mockPathname = `/medication/${MED_ID}`;
    await show();
    expect(mockRouter.push).not.toHaveBeenCalled();
    expect(mockForget).toHaveBeenCalledTimes(1);
  });

  test('damaged payloads, "keep going" and signed-out taps open nothing', async () => {
    for (const data of [undefined, {}, { ...dose, medicationId: '../settings' }, { v: 1, kind: 'keep-going', at: 1 }]) {
      mockTapped = { data };
      await (await show()).unmount();
    }
    setAuth({ status: 'unauthenticated' });
    mockTapped = { data: dose };
    await show();
    expect(mockRouter.push).not.toHaveBeenCalled();
    expect(mockForget).toHaveBeenCalledTimes(5);
  });

  test('a deleted medication shows "not found"', async () => {
    await details();
    expect(await screen.findByText('Medication not found')).toBeTruthy();
  });
});
