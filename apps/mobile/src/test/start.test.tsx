/// <reference types="jest" />
/** What the user sees when the app can't finish starting, and after being signed out. */
import { act, fireEvent, render, screen } from '@testing-library/react-native';
import React from 'react';
import { SafeAreaProvider } from 'react-native-safe-area-context';

import SplashScreen from '../../app/index';
import WelcomeScreen from '../../app/welcome';
import { useAuthStore } from '../stores/auth-store';

const mockRetry = jest.fn();
jest.mock('expo-router', () => ({ useRouter: () => ({ push: jest.fn() }) }));
jest.mock('../features/auth/auth-service', () => ({ authService: {}, AuthServiceError: Error }));
jest.mock('../lib/env', () => ({ getPublicEnv: () => ({ isSupabaseConfigured: true }) }));
jest.mock('../stores/auth-store', () => {
  const { create } = jest.requireActual('zustand');
  return { useAuthStore: create(() => ({ retry: () => mockRetry() })) };
});

const setAuth = (s: object) => useAuthStore.setState(s as never);
const show = (ui: React.ReactElement) =>
  render(
    <SafeAreaProvider
      initialMetrics={{ frame: { x: 0, y: 0, width: 360, height: 800 }, insets: { top: 0, left: 0, right: 0, bottom: 0 } }}
    >
      {ui}
    </SafeAreaProvider>,
  );
const OFFLINE = /Reminders already set on this phone will\s+still arrive/;

beforeEach(() => {
  mockRetry.mockClear();
  setAuth({ status: 'loading', profileLoaded: false, profileFailed: false, sessionEnded: false });
});
afterEach(() => jest.useRealTimers());

test('no connection: says so, offers "Try again" and keeps trying', async () => {
  jest.useFakeTimers();
  setAuth({ status: 'authenticated', profileFailed: true });
  await show(<SplashScreen />);
  expect(screen.getByText(OFFLINE)).toBeTruthy();
  await fireEvent.press(screen.getByRole('button', { name: 'Try again' }));
  expect(mockRetry).toHaveBeenCalledTimes(1);
  await act(async () => jest.advanceTimersByTime(10_000));
  expect(mockRetry).toHaveBeenCalledTimes(2);
});

test('a slow start: nothing at first, the message after five seconds', async () => {
  jest.useFakeTimers();
  setAuth({ status: 'authenticated' });
  await show(<SplashScreen />);
  expect(screen.queryByText(OFFLINE)).toBeNull();
  await act(async () => jest.advanceTimersByTime(5_000));
  expect(screen.getByText(OFFLINE)).toBeTruthy();
});

test('welcome: explains a sign-out the user didn’t ask for, and only that', async () => {
  await show(<WelcomeScreen />);
  expect(screen.queryByText('You’ve been signed out')).toBeNull();
  await act(async () => setAuth({ sessionEnded: true }));
  expect(screen.getByText('You’ve been signed out')).toBeTruthy();
});
