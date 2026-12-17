/// <reference types="jest" />
/** What the user sees when the app can't finish starting, and after being signed out. */
import { act, fireEvent, render, screen } from '@testing-library/react-native';
import React from 'react';
import { SafeAreaProvider } from 'react-native-safe-area-context';

import SplashScreen from '../../app/index';
import WelcomeScreen from '../../app/welcome';
import { useAuthStore } from '../stores/auth-store';

const mockRetry = jest.fn();
/** Tells the app what the phone knows about its connection. */
let mockNetwork: (s: { isConnected: boolean; isInternetReachable?: boolean }) => void = () => undefined;
jest.mock('expo-network', () => ({
  addNetworkStateListener: (f: typeof mockNetwork) => {
    mockNetwork = f;
    return { remove: () => (mockNetwork = () => undefined) };
  },
}));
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

test('the connection returns: tries at once, also when the app was started offline', async () => {
  setAuth({ status: 'authenticated', profileFailed: true });
  await show(<SplashScreen />);
  // Started offline: the first thing the phone reports is the connection coming back.
  mockNetwork({ isConnected: true, isInternetReachable: true });
  expect(mockRetry).toHaveBeenCalledTimes(1);
  mockNetwork({ isConnected: true, isInternetReachable: true }); // Nothing new.
  mockNetwork({ isConnected: false });
  mockNetwork({ isConnected: true, isInternetReachable: false }); // Connected, but to nothing.
  expect(mockRetry).toHaveBeenCalledTimes(1);
  mockNetwork({ isConnected: true, isInternetReachable: true });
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
  expect(screen.queryByText('Unsynced changes are kept here')).toBeNull();
  await act(async () => setAuth({ hasKeptChanges: true }));
  expect(screen.getByText('Unsynced changes are kept here')).toBeTruthy();
});
