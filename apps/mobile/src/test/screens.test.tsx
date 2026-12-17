/// <reference types="jest" />
/**
 * Screen tests: real screens, hooks and repositories against an in-memory API.
 * Fictional data only.
 */
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react-native';
import React from 'react';
import { SafeAreaProvider } from 'react-native-safe-area-context';

import { ToastProvider } from '../components/ui';
import { AddMedicationScreen } from '../features/medications/AddMedicationScreen';
import { EditMedicationScreen } from '../features/medications/EditMedicationScreen';
import { MedicationDetailScreen } from '../features/medications/MedicationDetailScreen';
import { ScheduleScreen } from '../features/schedules/ScheduleScreen';
import { createFakeServer, MED_ID, type FakeServer } from './fake-server';

let mockServer: FakeServer;
const mockRouter = { back: jest.fn(), push: jest.fn(), replace: jest.fn(), dismissTo: jest.fn() };

// As in the web preview: straight to the server. With the phone's own data: offline.test.tsx.
jest.mock('../data/account', () => ({ accounts: null, openData: () => null }));
jest.mock('../lib/supabase', () => ({ getSupabaseClient: () => mockServer.client }));
jest.mock('../lib/logger', () => ({ logger: { info: jest.fn(), warn: jest.fn(), error: jest.fn() } }));
jest.mock('expo-router', () => ({ useRouter: () => mockRouter }));
jest.mock('expo-crypto', () => ({ randomUUID: () => jest.requireActual('crypto').randomUUID() }));
jest.mock('../data/notification-gateway', () => ({
  notificationGateway: jest.requireActual('./fake-notifications').createFakeNotifications().gateway,
}));
jest.mock('../features/auth/profile-service', () => ({ profileService: {} }));
jest.mock('../stores/auth-store', () => {
  const state = {
    user: { id: 'user-1' },
    isAnonymous: false,
    profile: { homeTimezone: 'Asia/Kolkata', timezoneMode: 'home' },
  };
  return { useAuthStore: (pick: (s: typeof state) => unknown) => pick(state) };
});

let queries: QueryClient;
beforeEach(() => {
  mockServer = createFakeServer();
  Object.values(mockRouter).forEach((f) => f.mockClear());
  queries = new QueryClient({ defaultOptions: { queries: { gcTime: Infinity } } });
});
afterEach(() => queries.clear());

const show = (ui: React.ReactElement) =>
  render(
    <SafeAreaProvider
      initialMetrics={{ frame: { x: 0, y: 0, width: 360, height: 800 }, insets: { top: 0, left: 0, right: 0, bottom: 0 } }}
    >
      <QueryClientProvider client={queries}>
        <ToastProvider>{ui}</ToastProvider>
      </QueryClientProvider>
    </SafeAreaProvider>,
  );
const details = () => show(<MedicationDetailScreen id={MED_ID} />);
const schedule = () => show(<ScheduleScreen medicationId={MED_ID} />);
const button = (name: string | RegExp) => screen.getByRole('button', { name });
const press = async (name: string | RegExp) => fireEvent.press(button(name));
const pickTime = async (field: RegExp, hour: string, minute: string) => {
  await press(field);
  await fireEvent.press(screen.getByRole('radio', { name: `hour ${hour}` }));
  await fireEvent.press(screen.getByRole('radio', { name: `minute ${minute}` }));
  await press('Set time');
};
const saved = () => waitFor(() => expect(mockRouter.back).toHaveBeenCalled());
const times = () => mockServer.schedules.at(-1)!.slots.map((s) => [s.id, s.local_time]);

describe('schedule on the medication details', () => {
  test('loading, then no schedule', async () => {
    mockServer.addMedication();
    await details();
    expect(await screen.findByText('No schedule yet.')).toBeTruthy();
    await press('Add schedule');
    expect(mockRouter.push).toHaveBeenCalledWith({
      pathname: '/medication/schedule/[id]',
      params: { id: MED_ID },
    });
  });

  test('shows a placeholder while the schedule loads', async () => {
    mockServer.addMedication();
    await details();
    await screen.findByText('No schedule yet.');
    mockServer.setFault('hang');
    await act(async () => queries.removeQueries({ queryKey: ['schedules'] }));
    await screen.unmount();
    await details();
    expect(await screen.findByLabelText('Loading schedule')).toBeTruthy();
    expect(screen.queryByText('No schedule yet.')).toBeNull();
  });

  test('an error is shown, never mistaken for "no schedule", and can be retried', async () => {
    mockServer.addMedication();
    await details();
    await screen.findByText('No schedule yet.');
    await screen.unmount();
    queries.removeQueries({ queryKey: ['schedules'] });
    mockServer.setFault('offline');
    await details();
    expect((await screen.findAllByText(/needs an internet connection/)).length).toBeGreaterThan(0);
    expect(screen.queryByText('No schedule yet.')).toBeNull();
    mockServer.setFault(null);
    await press('Try again');
    expect(await screen.findByText('No schedule yet.')).toBeTruthy();
  });

  test('shows the plan and calculated times, without promising delivery', async () => {
    mockServer.addMedication();
    mockServer.addSchedule();
    await details();
    expect(await screen.findByText('Every day')).toBeTruthy();
    expect(screen.getByText('08:00')).toBeTruthy();
    expect(screen.getByText(/Home time \(Asia\/Kolkata\)/)).toBeTruthy();
    expect(screen.getAllByText(/^\w{3} \d{1,2} \w{3} \d{4}, (08|20):00$/)).toHaveLength(3);
    expect(await screen.findByText('Reminders are on.')).toBeTruthy();
    expect(screen.getByText(/can still delay or hide them/)).toBeTruthy();
  });

  test('pause and resume', async () => {
    mockServer.addMedication();
    mockServer.addSchedule();
    await details();
    await screen.findByText('Every day');
    await press('Pause schedule');
    expect(await screen.findByText(/nothing is planned until you resume/)).toBeTruthy();
    expect(screen.queryByText('Next times')).toBeNull();
    await press('Resume schedule');
    expect(await screen.findByText('Next times')).toBeTruthy();
    expect(mockServer.schedules[0]).toMatchObject({ is_active: true, version: 3 });
  });

  test('pausing a schedule changed elsewhere does not overwrite it', async () => {
    mockServer.addMedication();
    mockServer.addSchedule();
    await details();
    await screen.findByText('Every day');
    Object.assign(mockServer.schedules[0]!, { version: 2, frequency_type: 'weekly', days_of_week: [1] });
    await press('Pause schedule');
    expect(await screen.findByText(/changed somewhere else/)).toBeTruthy();
    expect(await screen.findByText('Mon')).toBeTruthy();
    expect(mockServer.schedules[0]).toMatchObject({ is_active: true, version: 2 });
  });

  test('delete asks first', async () => {
    mockServer.addMedication();
    mockServer.addSchedule();
    await details();
    await screen.findByText('Every day');
    await press('Delete schedule');
    expect(mockServer.writes()).toHaveLength(0);
    await press('Delete');
    expect(await screen.findByText('No schedule yet.')).toBeTruthy();
    expect(mockServer.schedules[0]!.deleted_at).not.toBeNull();
  });

  test('archiving the medication shows its schedule as paused', async () => {
    mockServer.addMedication();
    mockServer.addSchedule();
    await details();
    await screen.findByText('Every day');
    await press('Archive medication');
    await press('Archive');
    expect(await screen.findByText('Paused because the medication is archived.')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Resume schedule' })).toBeNull();
  });
});

describe('medication details', () => {
  test('a medication deleted after it was opened is "not found", not its saved details', async () => {
    mockServer.addMedication();
    await details();
    await screen.findByText('No schedule yet.');
    await screen.unmount();
    mockServer.medications.length = 0;
    await queries.invalidateQueries();
    await details();
    expect(await screen.findByText('Medication not found')).toBeTruthy();
    expect(screen.queryByText('Active')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Edit medication' })).toBeNull();
    await press('Back to medications');
    expect(mockRouter.dismissTo).toHaveBeenCalledWith('/(tabs)/medications');
  });

  test('saved details stay visible, with a warning, when they only cannot be refreshed', async () => {
    mockServer.addMedication();
    await details();
    await screen.findByText('No schedule yet.');
    await screen.unmount();
    mockServer.setFault('offline');
    await queries.invalidateQueries();
    await details();
    expect(await screen.findByText('This may be out of date')).toBeTruthy();
    expect(button('Edit medication')).toBeTruthy();
    expect(screen.queryByText('Medication not found')).toBeNull();
  });
});

describe('schedule form', () => {
  test('create on chosen days with two times', async () => {
    mockServer.addMedication();
    await schedule();
    await screen.findByText('Add schedule');
    await fireEvent.press(screen.getByRole('radio', { name: 'Chosen days' }));
    await fireEvent.press(screen.getByRole('checkbox', { name: 'Friday' }));
    await fireEvent.press(screen.getByRole('checkbox', { name: 'Monday' }));
    await pickTime(/^Time 1/, '20', '30');
    await press('Add another time');
    await pickTime(/^Time 2/, '08', '05');
    await fireEvent.changeText(screen.getByLabelText('Label for time 2'), ' with breakfast ');
    await press('Save schedule');
    await saved();
    expect(mockServer.writes()[0]!.body).toMatchObject({
      p_medication_id: MED_ID,
      p_expected_version: null,
      p_frequency_type: 'weekly',
      p_days_of_week: [1, 5],
      p_interval_days: null,
      p_timezone_mode: 'home',
      p_timezone: 'Asia/Kolkata',
      p_end_date: null,
      p_slots: [
        { local_time: '08:05', label: 'with breakfast' },
        { local_time: '20:30', label: null },
      ],
    });
    expect(JSON.stringify(mockServer.writes()[0]!.body)).not.toContain('user');
  });

  test('missing details are explained and nothing is sent', async () => {
    mockServer.addMedication();
    await schedule();
    await screen.findByText('Add schedule');
    await fireEvent.press(screen.getByRole('radio', { name: 'Chosen days' }));
    await press('Save schedule');
    expect(await screen.findByText('Choose at least one day')).toBeTruthy();
    await fireEvent.press(screen.getByRole('checkbox', { name: 'Monday' }));
    await press('Save schedule');
    expect(await screen.findByRole('button', { name: /Time 1: Choose a time\. Choose a time/ })).toBeTruthy();
    await fireEvent.press(screen.getByRole('radio', { name: 'Every few days' }));
    await fireEvent.changeText(screen.getByLabelText('Repeat every, in days'), '0');
    await press('Save schedule');
    expect(await screen.findByText(/whole number from 1 to 90/)).toBeTruthy();
    expect(mockServer.writes()).toHaveLength(0);
  });

  test('duplicate times are refused', async () => {
    mockServer.addMedication();
    mockServer.addSchedule();
    await schedule();
    await screen.findByText('Edit schedule');
    await pickTime(/^Time 2/, '08', '00');
    await press('Save schedule');
    expect(await screen.findByText('This time is already in the list')).toBeTruthy();
    expect(mockServer.writes()).toHaveLength(0);
  });

  test('editing, adding and removing times leaves the other slot alone', async () => {
    mockServer.addMedication();
    mockServer.addSchedule({}, [['slot-1', '08:00'], ['slot-2', '14:00'], ['slot-3', '20:00']]);
    await schedule();
    await screen.findByText('Edit schedule');
    await press('Remove time 3');
    await pickTime(/^Time 1/, '09', '15');
    await press('Add another time');
    await pickTime(/^Time 3/, '22', '00');
    await press('Save schedule');
    await saved();
    const [a, b, c] = times();
    expect([a, b]).toEqual([['slot-1', '09:15:00'], ['slot-2', '14:00:00']]);
    expect(c![1]).toBe('22:00:00');
    expect(['slot-1', 'slot-2', 'slot-3']).not.toContain(c![0]);
    expect(mockServer.schedules[0]!.version).toBe(2);
  });

  test('saving again after a lost reply does not add a second schedule', async () => {
    mockServer.addMedication();
    await schedule();
    await screen.findByText('Add schedule');
    await pickTime(/^Time 1/, '08', '00');
    mockServer.setFault('lost-reply');
    await press('Save schedule');
    expect(await screen.findByText(/needs an internet connection/)).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Time 1: 08:00' })).toBeTruthy();
    mockServer.setFault(null);
    await press('Save schedule');
    await saved();
    expect(mockServer.schedules).toHaveLength(1);
    expect(mockServer.schedules[0]!.version).toBe(1);
  });

  const conflict = async () => {
    mockServer.addMedication();
    mockServer.addSchedule();
    await schedule();
    await screen.findByText('Edit schedule');
    await pickTime(/^Time 1/, '09', '00');
    Object.assign(mockServer.schedules[0]!, { version: 2 });
    mockServer.schedules[0]!.slots[0]!.local_time = '07:00:00';
    await press('Save schedule');
    await screen.findByText('Changed somewhere else');
    expect(times()[0]).toEqual(['slot-1', '07:00:00']);
  };

  test('conflict: load the latest version', async () => {
    await conflict();
    await press('Load the latest version');
    expect(await screen.findByRole('button', { name: 'Time 1: 07:00' })).toBeTruthy();
    expect(screen.queryByText('Changed somewhere else')).toBeNull();
    expect(mockRouter.back).not.toHaveBeenCalled();
  });

  test('conflict: keep what was entered, then save over the newer version', async () => {
    await conflict();
    await press('Keep what I entered');
    expect(screen.getByRole('button', { name: 'Time 1: 09:00' })).toBeTruthy();
    expect(times()[0]).toEqual(['slot-1', '07:00:00']);
    await press('Save schedule');
    await saved();
    expect(times()[0]).toEqual(['slot-1', '09:00:00']);
    expect(mockServer.schedules[0]!.version).toBe(3);
  });

  test('a schedule added elsewhere meanwhile is a conflict, not overwritten', async () => {
    mockServer.addMedication();
    await schedule();
    await screen.findByText('Add schedule');
    await pickTime(/^Time 1/, '10', '00');
    mockServer.addSchedule();
    await press('Save schedule');
    expect(await screen.findByText('Changed somewhere else')).toBeTruthy();
    expect(mockServer.schedules).toHaveLength(1);
    expect(times()).toHaveLength(2);
  });

  test('leaving with unsaved changes asks first', async () => {
    mockServer.addMedication();
    await schedule();
    await screen.findByText('Add schedule');
    await fireEvent.press(screen.getByRole('radio', { name: 'Once' }));
    await press('Cancel');
    expect(screen.getByText('Discard changes?')).toBeTruthy();
    expect(mockRouter.back).not.toHaveBeenCalled();
    await press('Discard');
    expect(mockRouter.back).toHaveBeenCalledTimes(1);
  });
});

describe('medication forms (Phase 3 regression)', () => {
  test('add a medication', async () => {
    await show(<AddMedicationScreen />);
    await press('Save');
    expect(await screen.findByText('Enter the medication name')).toBeTruthy();
    await fireEvent.changeText(screen.getByLabelText('Medication name (required)'), 'Testacillin');
    await press('Save');
    await saved();
    expect(mockServer.medications).toHaveLength(1);
  });

  test('retrying an add never overwrites a newer change', async () => {
    await show(<AddMedicationScreen />);
    await fireEvent.changeText(screen.getByLabelText('Medication name (required)'), 'Testacillin');
    mockServer.setFault('lost-reply');
    await press('Save');
    await screen.findByText(/needs an internet connection/);
    mockServer.setFault(null);
    Object.assign(mockServer.medications[0]!, { notes: 'theirs', version: 2 });
    await press('Save');
    expect(await screen.findByText('Already saved, then changed')).toBeTruthy();
    expect(mockServer.medications[0]).toMatchObject({ notes: 'theirs', version: 2 });
  });

  test('edit conflict, and leaving with unsaved changes', async () => {
    mockServer.addMedication();
    await show(<EditMedicationScreen id={MED_ID} />);
    await fireEvent.changeText(await screen.findByLabelText('Notes'), 'mine');
    await press('Cancel');
    await press('Keep editing');
    Object.assign(mockServer.medications[0]!, { notes: 'theirs', version: 2 });
    await press('Save changes');
    expect(await screen.findByText('Changed somewhere else')).toBeTruthy();
    await press('Load the latest version');
    expect((await screen.findByLabelText('Notes')).props.value).toBe('theirs');
  });
});
