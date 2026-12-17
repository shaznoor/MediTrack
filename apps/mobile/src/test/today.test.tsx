/// <reference types="jest" />
/** Today and the tab bar, through the real hooks against an in-memory API. Fictional data only. */
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, fireEvent, render, screen } from '@testing-library/react-native';
import React from 'react';
import { SafeAreaProvider } from 'react-native-safe-area-context';

import { TabBar } from '../components/navigation/TabBar';
import { TodayScreen } from '../features/today/TodayScreen';
import { createFakeServer, MED_ID, type FakeServer } from './fake-server';

let mockServer: FakeServer;
const mockRouter = { push: jest.fn() };
// As in the web preview: straight to the server. With the phone's own data: offline.test.tsx.
jest.mock('../data/account', () => ({ accounts: null, openData: () => null }));
jest.mock('../lib/supabase', () => ({ getSupabaseClient: () => mockServer.client }));
jest.mock('../lib/logger', () => ({ logger: { info: jest.fn(), warn: jest.fn(), error: jest.fn() } }));
jest.mock('../lib/date', () => ({
  ...jest.requireActual('../lib/date'),
  getDeviceTimezone: () => 'Asia/Kolkata',
}));
jest.mock('expo-router', () => ({ useRouter: () => mockRouter }));
jest.mock('../stores/auth-store', () => {
  const state = {
    user: { id: 'user-1' },
    profile: { homeTimezone: 'Asia/Kolkata', displayName: 'Sam' },
  };
  return { useAuthStore: (pick: (s: typeof state) => unknown) => pick(state) };
});

let queries: QueryClient;
beforeEach(() => {
  jest.spyOn(Date, 'now').mockReturnValue(Date.parse('2026-01-05T06:00:00Z')); // Monday in Kolkata
  mockServer = createFakeServer();
  mockRouter.push.mockClear();
  queries = new QueryClient({ defaultOptions: { queries: { gcTime: Infinity, retry: false } } });
});
afterEach(() => {
  queries.clear();
  jest.restoreAllMocks();
});

const wrap = (ui: React.ReactElement) =>
  render(
    <SafeAreaProvider
      initialMetrics={{
        frame: { x: 0, y: 0, width: 360, height: 800 },
        insets: { top: 0, left: 0, right: 0, bottom: 0 },
      }}
    >
      <QueryClientProvider client={queries}>{ui}</QueryClientProvider>
    </SafeAreaProvider>,
  );

test('shows the real schedule, and nothing that claims to record a dose', async () => {
  mockServer.addMedication({ dosage_amount: 20, dosage_unit: 'mg', form: 'tablet' });
  mockServer.addSchedule();
  await wrap(<TodayScreen />);
  expect(await screen.findAllByText('Testacillin, 20 mg')).toHaveLength(2);
  expect(screen.getByText('Hey, Sam')).toBeTruthy();
  expect(screen.getByText('Today, 5 January')).toBeTruthy();
  expect(screen.getByText('08:00')).toBeTruthy();
  expect(screen.getByText('20:00')).toBeTruthy();
  expect(screen.queryByText(/Taken|Skip|Vitamin/)).toBeNull();
  await fireEvent.press(screen.getAllByRole('button', { name: /Testacillin/ })[0]!);
  expect(mockRouter.push).toHaveBeenCalledWith({
    pathname: '/medication/[id]',
    params: { id: MED_ID },
  });
});

test('another day follows the schedule', async () => {
  mockServer.addMedication();
  mockServer.addSchedule({ frequency_type: 'weekly', days_of_week: [1] });
  await wrap(<TodayScreen />);
  await screen.findByText('08:00');
  await fireEvent.press(screen.getByRole('radio', { name: 'Tuesday 6 January' }));
  expect(screen.getByText('Tuesday, 6 January')).toBeTruthy();
  expect(screen.getByText('No times are planned for this day.')).toBeTruthy();
  await fireEvent.press(screen.getByRole('radio', { name: 'Monday 12 January' }));
  expect(screen.getByText('08:00')).toBeTruthy();
});

test('a first-time user is invited to add a medication', async () => {
  await wrap(<TodayScreen />);
  await fireEvent.press(await screen.findByRole('button', { name: 'Add medication' }));
  expect(mockRouter.push).toHaveBeenCalledWith('/medication/new');
});

test('a failed read is an error, never an empty day, and can be retried', async () => {
  mockServer.addMedication();
  mockServer.addSchedule();
  mockServer.setFault('offline');
  await wrap(<TodayScreen />);
  expect(await screen.findByText('Couldn’t load your schedule')).toBeTruthy();
  expect(screen.queryByText('Nothing scheduled')).toBeNull();
  mockServer.setFault(null);
  await fireEvent.press(screen.getByRole('button', { name: 'Try again' }));
  expect(await screen.findByText('08:00')).toBeTruthy();
});

test('when a refresh fails, the saved times stay with a warning', async () => {
  mockServer.addMedication();
  mockServer.addSchedule();
  await wrap(<TodayScreen />);
  await screen.findByText('08:00');
  mockServer.setFault('offline');
  await act(async () => void (await queries.refetchQueries()));
  expect(await screen.findByText('This may be out of date')).toBeTruthy();
  expect(screen.getByText('08:00')).toBeTruthy();
});

test('tab bar: three places and an add button', async () => {
  const emitter = { emit: jest.fn(() => ({ defaultPrevented: false })) };
  const navigateToTab = jest.fn();
  const routes = ['index', 'medications', 'history'].map((name) => ({ key: `${name}-key`, name }));
  await wrap(<TabBar {...({ state: { index: 0, routes }, emitter, navigateToTab } as never as React.ComponentProps<typeof TabBar>)} />);
  expect(screen.getAllByRole('tab')).toHaveLength(3);
  await fireEvent.press(screen.getByRole('tab', { name: 'Medications' }));
  expect(navigateToTab).toHaveBeenCalledWith('medications-key');
  await fireEvent.press(screen.getByRole('tab', { name: 'Today' }));
  expect(navigateToTab).toHaveBeenCalledTimes(1);
  await fireEvent.press(screen.getByRole('button', { name: 'Add medication' }));
  expect(mockRouter.push).toHaveBeenCalledWith('/medication/new');
});
