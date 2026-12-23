/// <reference types="jest" />
/** The question before a link may switch accounts, and what a switch leaves behind. Fictional accounts only. */
import { useQuery } from '@tanstack/react-query';
import { act, fireEvent, render, screen } from '@testing-library/react-native';
import React from 'react';
import { Text } from 'react-native';

import { AccountChange } from '../features/auth/AccountChange';
import { AppProviders } from '../providers/AppProviders';
import { useAuthStore } from '../stores/auth-store';

let mockUnsent = 0;
const mockAnswer = jest.fn();
jest.mock('../data/account', () => ({ accounts: { unsent: async () => mockUnsent } }));
jest.mock('../stores/auth-store', () => {
  const { create } = jest.requireActual('zustand');
  return { useAuthStore: create(() => ({ answerAccountChange: (go: boolean) => mockAnswer(go) })) };
});
jest.mock('react-native-safe-area-context', () => jest.requireActual('react-native-safe-area-context/jest/mock').default);

const setAuth = (s: object) => useAuthStore.setState(s as never);
const show = async (auth: object, unsent = 0) => {
  mockUnsent = unsent;
  setAuth({ accountChange: { email: 'ana@example.com' }, linkProblem: null, isAnonymous: false, user: { id: 'ben', email: 'ben@example.com' }, ...auth });
  await render(<AppProviders><AccountChange /></AppProviders>);
};
const press = (name: string) => fireEvent.press(screen.getByRole('button', { name }));
beforeEach(() => mockAnswer.mockReset().mockResolvedValue(undefined));

test('nothing to ask: nothing shown', async () => {
  await show({ accountChange: null });
  expect(screen.queryByText(/Switch/)).toBeNull();
});

test('names both accounts and what happens to unsent changes', async () => {
  await show({}, 2);
  expect(screen.getByText(/signs in to the account ana@example.com.*signed in as ben@example.com.*didn’t ask for this link/s)).toBeTruthy();
  expect(await screen.findByText(/2 changes exist only on this phone and will be kept/)).toBeTruthy();
  await press('Stay in my account');
  await press('Switch accounts');
  expect(mockAnswer.mock.calls).toEqual([[false], [true]]);
});

test('a guest is told that switching deletes everything', async () => {
  await show({ isAnonymous: true, user: { id: 'guest' } }, 1);
  expect(await screen.findByText(/can’t be opened again, and everything in it is lost. 1 change exists only on this phone\.$/)).toBeTruthy();
  expect(screen.queryByRole('button', { name: 'Switch accounts' })).toBeNull();
  await press('Delete guest data and switch');
  expect(mockAnswer).toHaveBeenCalledWith(true);
});

test('why a link can’t be used is said once', async () => {
  await show({ accountChange: null, linkProblem: 'That link can’t be used here.' });
  expect(await screen.findByText('That link can’t be used here.')).toBeTruthy();
  expect(useAuthStore.getState().linkProblem).toBeNull();
});

test('after a switch no screen shows the other person’s cached data', async () => {
  let server = 'Ben’s medicine';
  function Screen() {
    const { data } = useQuery({ queryKey: ['medicines'], queryFn: async () => server, staleTime: Infinity });
    return <Text>{data ?? 'loading'}</Text>;
  }
  setAuth({ user: { id: 'ben' } });
  const ui = (key: string) => <AppProviders><Screen key={key} /></AppProviders>;
  const view = await render(ui('ben'));
  expect(await screen.findByText('Ben’s medicine')).toBeTruthy();
  server = 'Ana’s medicine';
  await act(async () => setAuth({ user: { id: 'ana' } }));
  await view.rerender(ui('ana'));
  expect(await screen.findByText('Ana’s medicine')).toBeTruthy();
  expect(screen.queryByText('Ben’s medicine')).toBeNull();
});
