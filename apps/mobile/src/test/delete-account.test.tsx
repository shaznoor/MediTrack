/// <reference types="jest" />
/** The Delete account screen. What happens behind it: auth-links.test.tsx. */
import { fireEvent, render, screen, waitFor } from '@testing-library/react-native';
import React from 'react';
import { SafeAreaProvider } from 'react-native-safe-area-context';

import { ToastProvider } from '../components/ui';
import { AuthServiceError } from '../features/auth/auth-error';
import { DeleteAccountScreen } from '../features/settings/DeleteAccountScreen';
import { useAuthStore } from '../stores/auth-store';

const mockRouter = { back: jest.fn() };
let mockUnsent = 0;
jest.mock('expo-router', () => ({ useRouter: () => mockRouter }));
jest.mock('../data/account', () => ({ accounts: { unsent: async () => mockUnsent } }));
jest.mock('../features/auth/auth-service', () => jest.requireActual('../features/auth/auth-error'));
jest.mock('../lib/supabase', () => ({}));

const remove = jest.fn();
const show = async (user: object) => {
  useAuthStore.setState({ user, deleteAccount: remove } as never);
  await render(
    <SafeAreaProvider
      initialMetrics={{ frame: { x: 0, y: 0, width: 360, height: 800 }, insets: { top: 0, left: 0, right: 0, bottom: 0 } }}
    >
      <ToastProvider>
        <DeleteAccountScreen />
      </ToastProvider>
    </SafeAreaProvider>,
  );
};
const GUEST = { id: 'u1', is_anonymous: true, app_metadata: {} };
const ANA = { id: 'u2', email: 'ana@example.com', identities: [{ provider: 'email' }], app_metadata: { providers: ['email', 'google'] } };
const GOOGLE = { id: 'u3', email: 'g@example.com', identities: [{ provider: 'google' }], app_metadata: { providers: ['google'] } };
const WORD = 'Type DELETE to confirm';
const press = () => fireEvent.press(screen.getByRole('button', { name: 'Delete account' }));
const type = (label: string, text: string) => fireEvent.changeText(screen.getByLabelText(label), text);

beforeEach(() => {
  mockUnsent = 0;
  remove.mockReset().mockResolvedValue(undefined);
  mockRouter.back.mockReset();
});

test('says what goes, and that it can’t be undone', async () => {
  mockUnsent = 2;
  await show(ANA);
  expect(screen.getByText(/medicines, schedules, reminders and dose history. It can’t be undone/)).toBeTruthy();
  expect(await screen.findByText(/2 changes that haven’t been synced yet will be deleted too/)).toBeTruthy();
  expect(screen.getByText(/another phone/)).toBeTruthy();
});

test('needs the word and the password', async () => {
  await show(ANA);
  await press();
  expect(screen.getByText('Type DELETE to confirm.')).toBeTruthy();
  expect(screen.getByText('Enter your password.')).toBeTruthy();
  await type(WORD, 'yes');
  await type('Your password', 'Fictional-1234');
  await press();
  expect(remove).not.toHaveBeenCalled();
  await type(WORD, ' delete ');
  await press();
  await waitFor(() => expect(remove).toHaveBeenCalledWith('Fictional-1234'));
  expect(await screen.findByText('Your account was deleted.')).toBeTruthy();
});

test('a guest only types the word', async () => {
  await show(GUEST);
  expect(screen.queryByLabelText('Your password')).toBeNull();
  await type(WORD, 'DELETE');
  await press();
  await waitFor(() => expect(remove).toHaveBeenCalledTimes(1));
});

test('with only Google, says that it comes next', async () => {
  await show(GOOGLE);
  expect(screen.queryByLabelText('Your password')).toBeNull();
  expect(screen.getByText(/sign in with Google once more/)).toBeTruthy();
});

test('a failure stays on the screen; closing the Google page says nothing', async () => {
  await show(GUEST);
  await type(WORD, 'DELETE');
  remove.mockRejectedValueOnce(new AuthServiceError('network', 'Not confirmed. Try again.'));
  await press();
  expect(await screen.findByText('Not confirmed. Try again.')).toBeTruthy();
  remove.mockRejectedValueOnce(new AuthServiceError('cancelled', 'Sign-in was cancelled.'));
  await press();
  await waitFor(() => expect(screen.queryByText('Not confirmed. Try again.')).toBeNull());
  expect(screen.queryByText('Sign-in was cancelled.')).toBeNull();
  expect(screen.queryByText('Your account was deleted.')).toBeNull();
});

test('nothing can be pressed twice, or left, while it runs', async () => {
  let finish = () => undefined as void;
  remove.mockReturnValue(new Promise<void>((done) => (finish = done)));
  await show(GUEST);
  await type(WORD, 'DELETE');
  const button = screen.getByRole('button', { name: 'Delete account' });
  await fireEvent.press(button);
  await waitFor(() => expect(screen.getByRole('button', { name: 'Cancel' }).props.accessibilityState.disabled).toBe(true));
  await fireEvent.press(screen.getByRole('button', { name: 'Cancel' }));
  await fireEvent.press(button);
  expect(remove).toHaveBeenCalledTimes(1);
  expect(mockRouter.back).not.toHaveBeenCalled();
  finish();
  expect(await screen.findByText('Your account was deleted.')).toBeTruthy();
});
