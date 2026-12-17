/// <reference types="jest" />
/** What the sign-out dialog offers, and that nothing unsent is dropped unnamed. */
import { fireEvent, render, screen, waitFor } from '@testing-library/react-native';
import React from 'react';
import { SafeAreaProvider } from 'react-native-safe-area-context';

import { ToastProvider } from '../components/ui';
import { SignOutDialog } from '../features/auth/SignOutDialog';
import { useAuthStore } from '../stores/auth-store';

let mockUnsent: () => Promise<number>;
const mockSync = jest.fn();
const mockSignOut = jest.fn();
jest.mock('../data/account', () => ({
  accounts: { unsent: () => mockUnsent() },
  openData: () => ({ engine: { request: (o: object) => mockSync(o) } }),
}));
jest.mock('../features/auth/auth-service', () => ({ AuthServiceError: class extends Error {} }));
jest.mock('../stores/auth-store', () => {
  const { create } = jest.requireActual('zustand');
  return { useAuthStore: create(() => ({ signOut: (how: string) => mockSignOut(how) })) };
});

const onClose = jest.fn();
const onLink = jest.fn();
const show = async (unsent: number | Error, auth: object = {}) => {
  mockUnsent = async () => {
    if (unsent instanceof Error) throw unsent;
    return unsent;
  };
  useAuthStore.setState({ isAnonymous: false, sessionEnded: false, ...auth } as never);
  await render(
    <SafeAreaProvider
      initialMetrics={{ frame: { x: 0, y: 0, width: 360, height: 800 }, insets: { top: 0, left: 0, right: 0, bottom: 0 } }}
    >
      <ToastProvider>
        <SignOutDialog visible onClose={onClose} onLink={onLink} />
      </ToastProvider>
    </SafeAreaProvider>,
  );
  await screen.findByRole('button', { name: 'Stay signed in' });
};
const press = (name: string) => fireEvent.press(screen.getByRole('button', { name }));

beforeEach(() => {
  [onClose, onLink, mockSync].forEach((f) => f.mockReset());
  mockSignOut.mockReset().mockResolvedValue('left');
});

test('nothing unsent: a plain question', async () => {
  await show(0);
  expect(screen.getByText(/on this phone only/)).toBeTruthy();
  await press('Sign out');
  expect(mockSignOut.mock.calls).toEqual([['if-synced']]);
  expect(onClose).toHaveBeenCalled();
});

test('unsent changes: named, with three ways on', async () => {
  await show(3);
  expect(screen.getByText(/3 changes haven’t been synced/)).toBeTruthy();
  expect(screen.queryByRole('button', { name: 'Sign out' })).toBeNull();
  await press('Sign out, keep changes here');
  expect(mockSignOut.mock.calls).toEqual([['keep']]);
});

test('sync first: signs out once everything is sent', async () => {
  await show(1);
  expect(screen.getByText(/1 change hasn’t been synced/)).toBeTruthy();
  mockSync.mockImplementation(async () => void (mockUnsent = async () => 0));
  await press('Sync, then sign out');
  await waitFor(() => expect(onClose).toHaveBeenCalled());
  expect(mockSync).toHaveBeenCalledWith({ now: true });
  expect(mockSignOut.mock.calls).toEqual([['if-synced']]);
});

test('sync first, but it can’t finish: still signed in, and says so', async () => {
  await show(2);
  await press('Sync, then sign out');
  expect(await screen.findByText(/You’re still signed in/)).toBeTruthy();
  expect(mockSignOut).not.toHaveBeenCalled();
  expect(onClose).not.toHaveBeenCalled();
});

test('something was changed while the dialog was open: asks anew', async () => {
  await show(0);
  mockSignOut.mockResolvedValue('waiting');
  mockUnsent = async () => 1;
  await press('Sign out');
  expect(await screen.findByRole('button', { name: 'Sync, then sign out' })).toBeTruthy();
  expect(onClose).not.toHaveBeenCalled();
});

test('it can’t be read whether something is unsent: never treated as nothing', async () => {
  await show(new Error('x'));
  expect(await screen.findByRole('button', { name: 'Sync, then sign out' })).toBeTruthy();
});

test('guest: told that it is final; linking is offered while that is possible', async () => {
  await show(2, { isAnonymous: true });
  expect(screen.getByText(/can’t be opened again.*2 changes exist only on this phone/s)).toBeTruthy();
  expect(screen.queryByRole('button', { name: /keep changes/ })).toBeNull();
  await press('Link an account instead');
  expect(onLink).toHaveBeenCalled();
  await press('Delete and sign out');
  expect(mockSignOut.mock.calls).toEqual([['discard']]);
});

test('guest whose session ended: linking is no longer possible', async () => {
  await show(0, { isAnonymous: true, sessionEnded: true });
  expect(screen.queryByRole('button', { name: 'Link an account instead' })).toBeNull();
});

test('signing out fails: says so and stays open', async () => {
  await show(0);
  mockSignOut.mockRejectedValue(new Error('x'));
  await press('Sign out');
  expect(await screen.findByText(/Couldn’t sign out/)).toBeTruthy();
  expect(onClose).not.toHaveBeenCalled();
});
