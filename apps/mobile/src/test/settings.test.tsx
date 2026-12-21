/// <reference types="jest" />
/** The Settings screen: its sections, and that changes go through the profile hooks. */
import { fireEvent, render, screen, waitFor } from '@testing-library/react-native';
import React from 'react';
import { Text } from 'react-native';
import { SafeAreaProvider } from 'react-native-safe-area-context';

import { ToastProvider } from '../components/ui';
import { AuthServiceError } from '../features/auth/auth-service';
import { SettingsScreen } from '../features/settings/SettingsScreen';
import { useAuthStore } from '../stores/auth-store';

const mockRouter = { back: jest.fn(), push: jest.fn() };
jest.mock('expo-router', () => ({ useRouter: () => mockRouter }));
jest.mock('expo-crypto', () => ({ randomUUID: () => 'x' }));
jest.mock('../features/sync/SyncSection', () => ({ SyncSection: () => mockSection('Sync') }));
jest.mock('../features/reminders/ReminderStatus', () => ({
  ReminderStatus: () => mockSection('Reminder status'),
  ReminderNames: () => null,
}));
jest.mock('../features/auth/SignOutDialog', () => ({ SignOutDialog: () => null }));
jest.mock('../data/local/expo-driver', () => ({}));
jest.mock('../data/local/self-check', () => ({}));
const mockUpdate = jest.fn();
const mockSignInName = jest.fn();
jest.mock('../features/auth/profile-service', () => ({
  profileService: {
    updateProfile: (...a: unknown[]) => mockUpdate(...a),
    setSignInName: (...a: unknown[]) => mockSignInName(...a),
  },
}));
const mockLinkGoogle = jest.fn();
jest.mock('../features/auth/auth-service', () => {
  class AuthServiceError extends Error {
    kind: string;
    constructor(kind: string, message: string) {
      super(message);
      this.kind = kind;
    }
  }
  return {
    AuthServiceError,
    authService: { linkGoogle: () => mockLinkGoogle(), linkApple: jest.fn(), linkEmail: jest.fn() },
  };
});
function mockSection(name: string) {
  return <Text>{`[${name}]`}</Text>;
}

const profile = {
  id: 'u1',
  displayName: 'Test Person',
  homeTimezone: 'Asia/Kolkata',
  timezoneMode: 'home',
  version: 3,
};
const user = (anonymous = false) => ({
  id: 'u1',
  is_anonymous: anonymous,
  email: anonymous ? undefined : 'person@example.test',
  email_confirmed_at: anonymous ? undefined : '2026-01-01T00:00:00Z',
  identities: [{ id: 'i1', provider: anonymous ? 'anonymous' : 'email' }],
  user_metadata: {},
});

const show = async (anonymous = false) => {
  useAuthStore.setState({ user: user(anonymous), profile, sessionEnded: false } as never);
  await render(
    <SafeAreaProvider
      initialMetrics={{ frame: { x: 0, y: 0, width: 360, height: 800 }, insets: { top: 0, left: 0, right: 0, bottom: 0 } }}
    >
      <ToastProvider>
        <SettingsScreen />
      </ToastProvider>
    </SafeAreaProvider>,
  );
};

beforeEach(() => {
  [mockUpdate, mockSignInName, mockLinkGoogle].forEach((f) => f.mockReset());
});

test('sections in order: profile, reminders, timezone, appearance, sync, about, account', async () => {
  await show();
  const order = ['Profile', '[Reminder status]', 'Timezone', 'Appearance', '[Sync]', 'About', 'Account'];
  const all = screen.toJSON();
  const text = JSON.stringify(all);
  const at = order.map((t) => text.lastIndexOf(JSON.stringify(t)));
  expect(at.every((i) => i >= 0)).toBe(true);
  expect([...at].sort((a, b) => a - b)).toEqual(at);
  expect(screen.queryByText('Secure your account')).toBeNull();
  expect(screen.getByText(/person@example.test · verified/)).toBeTruthy();
});

test('guests see the account warning and how to secure it', async () => {
  await show(true);
  expect(screen.getByText(/Guest account — no recovery/)).toBeTruthy();
  expect(screen.getByText('Secure your account')).toBeTruthy();
});

test('saving the name goes through the profile hooks, with the current version', async () => {
  mockUpdate.mockResolvedValue({ ...profile, displayName: 'New Name', version: 4 });
  await show();
  await fireEvent.changeText(screen.getByPlaceholderText('Your name'), '  New Name ');
  await fireEvent.press(screen.getByRole('button', { name: 'Save name' }));
  await screen.findByText('Name saved.');
  expect(mockUpdate).toHaveBeenCalledWith('u1', 3, { displayName: 'New Name' });
  expect(mockSignInName).toHaveBeenCalledWith('New Name');
  expect(useAuthStore.getState().profile).toMatchObject({ displayName: 'New Name', version: 4 });
});

test('an empty name is refused before anything is sent', async () => {
  await show();
  await fireEvent.changeText(screen.getByPlaceholderText('Your name'), '');
  await fireEvent.press(screen.getByRole('button', { name: 'Save name' }));
  await waitFor(() => expect(mockUpdate).not.toHaveBeenCalled());
});

test('choosing the timezone mode saves it; choosing the current one does nothing', async () => {
  mockUpdate.mockResolvedValue({ ...profile, timezoneMode: 'device', version: 4 });
  await show();
  await fireEvent.press(screen.getByText('Home'));
  expect(mockUpdate).not.toHaveBeenCalled();
  await fireEvent.press(screen.getByText('This device'));
  await screen.findByText('New schedules will follow this device.');
  expect(mockUpdate).toHaveBeenCalledWith('u1', 3, { timezoneMode: 'device' });
});

test('a cancelled link says nothing; an identity in use explains itself', async () => {
  await show(true);
  mockLinkGoogle.mockRejectedValueOnce(new AuthServiceError('cancelled', 'x'));
  await fireEvent.press(screen.getByRole('button', { name: 'Link Google account' }));
  expect(screen.queryByText(/Accounts linked/)).toBeNull();
  mockLinkGoogle.mockRejectedValueOnce(new AuthServiceError('conflict', 'x'));
  await fireEvent.press(screen.getByRole('button', { name: 'Link Google account' }));
  expect(await screen.findByText('This identity is already in use')).toBeTruthy();
});
