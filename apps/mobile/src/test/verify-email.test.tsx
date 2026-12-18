/// <reference types="jest" />
/** After signing up: the link may be opened on a device that can't open the app. */
import { passwordSchema } from '@meditrack/validation';
import { fireEvent, render, screen, waitFor } from '@testing-library/react-native';
import React from 'react';
import { SafeAreaProvider } from 'react-native-safe-area-context';

import LoginScreen from '../../app/(auth)/login';
import VerifyEmailScreen from '../../app/(auth)/verify-email';
import { ToastProvider } from '../components/ui';

const mockResend = jest.fn();
const mockReplace = jest.fn();
let mockParams: { email?: string };
jest.mock('expo-router', () => ({
  useLocalSearchParams: () => mockParams,
  useRouter: () => ({ back: jest.fn(), replace: mockReplace }),
}));
jest.mock('../features/auth/auth-service', () => ({
  AuthServiceError: class extends Error {},
  appleNativeAvailable: async () => false,
  authService: { resendVerification: (...a: unknown[]) => mockResend(...a) },
}));

const show = async (what: React.ReactElement, params: { email?: string }) => {
  mockParams = params;
  await render(
    <SafeAreaProvider
      initialMetrics={{ frame: { x: 0, y: 0, width: 360, height: 800 }, insets: { top: 0, left: 0, right: 0, bottom: 0 } }}
    >
      <ToastProvider>{what}</ToastProvider>
    </SafeAreaProvider>,
  );
};
const email = 'someone@example.com';

beforeEach(() => {
  mockReplace.mockReset();
  mockResend.mockReset().mockResolvedValue(undefined);
});

test('explains the blank page and doesn’t ask for a code that isn’t in the email', async () => {
  await show(<VerifyEmailScreen />, { email });
  expect(screen.getByText(/link to someone@example.com/)).toBeTruthy();
  expect(screen.getByText(/page may stay blank. That’s fine/)).toBeTruthy();
  expect(screen.queryByText(/code/i)).toBeNull();
});

test('after opening the link, sign-in has the address filled in', async () => {
  await show(<VerifyEmailScreen />, { email });
  await fireEvent.press(screen.getByRole('button', { name: 'I’ve opened the link' }));
  const [to] = mockReplace.mock.calls[0];
  expect(to).toEqual({ pathname: '/(auth)/login', params: { email } });
  await show(<LoginScreen />, to.params);
  expect(screen.getByDisplayValue(email)).toBeTruthy();
});

test('sends the email again; a failure is shown', async () => {
  mockResend.mockRejectedValue(new Error('x'));
  await show(<VerifyEmailScreen />, { email });
  await fireEvent.press(screen.getByRole('button', { name: 'Resend confirmation email' }));
  expect(await screen.findByText('Could not resend right now.')).toBeTruthy();
  await waitFor(() => expect(mockResend).toHaveBeenCalledWith(email));
});

test.each([
  ['short1!A', 'Use at least 12 characters'],
  ['UPPERCASE-1234', 'Add a small letter'],
  ['lowercase-1234', 'Add a capital letter'],
  ['Only-Letters-Here', 'Add a number'],
  ['LettersAnd1234', 'Add a symbol, such as ! or ?'],
  ['Letters-And-1234', undefined],
])('password %s: %s', (password, message) => {
  expect(passwordSchema.safeParse(password).error?.issues[0]?.message).toBe(message);
});
