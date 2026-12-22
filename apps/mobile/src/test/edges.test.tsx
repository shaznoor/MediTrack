/// <reference types="jest" />
/** Content must never sit behind the phone's status bar or navigation buttons. */
import { act, fireEvent, render, screen, within } from '@testing-library/react-native';
import React from 'react';
import { DeviceEventEmitter, Platform, StyleSheet, type ViewStyle } from 'react-native';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { SafeAreaProvider } from 'react-native-safe-area-context';

import HistoryScreen from '../../app/(tabs)/history';
import WelcomeScreen from '../../app/welcome';
import { FormScreen, ScrollScreen, Text } from '../components/ui';

jest.mock('expo-router', () => ({ useRouter: () => ({ push: jest.fn() }) }));
jest.mock('../features/auth/auth-service', () => ({ authService: {}, AuthServiceError: Error }));
jest.mock('../lib/env', () => ({ getPublicEnv: () => ({ isSupabaseConfigured: true }) }));
jest.mock('../stores/auth-store', () => {
  const state = { sessionEnded: false };
  return { useAuthStore: (pick: (s: typeof state) => unknown) => pick(state) };
});

/** History reads doses; nothing is signed in here, so it stays empty. */
const queries = new QueryClient();
afterEach(() => queries.clear());

const TOP = 36;
const BOTTOM = 48;
const show = (ui: React.ReactElement) =>
  render(
    <SafeAreaProvider
      initialMetrics={{
        frame: { x: 0, y: 0, width: 360, height: 800 },
        insets: { top: TOP, left: 0, right: 0, bottom: BOTTOM },
      }}
    >
      <QueryClientProvider client={queries}>{ui}</QueryClientProvider>
    </SafeAreaProvider>,
  );
const content = (id: string) =>
  StyleSheet.flatten<ViewStyle>(screen.getByTestId(id).props.contentContainerStyle);

test('welcome: scrolls clear of both bars', async () => {
  await show(<WelcomeScreen />);
  expect(screen.getByText(/does not provide medical advice/)).toBeTruthy();
  const scroll = screen.getByTestId('welcome-scroll');
  expect(StyleSheet.flatten<ViewStyle>(scroll.props.style)?.marginTop).toBe(TOP);
  expect(content('welcome-scroll')?.paddingBottom).toBeGreaterThan(BOTTOM);
});

test('other screens: the title stays put and the end clears the navigation buttons', async () => {
  await show(
    <ScrollScreen title="Title">
      <Text>Body</Text>
    </ScrollScreen>,
  );
  const scroll = within(screen.getByTestId('screen-scroll'));
  expect(scroll.getByText('Body')).toBeTruthy();
  expect(scroll.queryByText('Title')).toBeNull();
  expect(screen.getByText('Title')).toBeTruthy();
  expect(content('screen-scroll')?.paddingBottom).toBe(BOTTOM);
});

test('tab screens: no extra gap above the tab bar', async () => {
  await show(<HistoryScreen />);
  expect(within(screen.getByTestId('screen-scroll')).queryByText('History')).toBeNull();
  expect(content('screen-scroll')?.paddingBottom).toBe(0);
});

describe('the keyboard on Android', () => {
  beforeEach(() => void jest.replaceProperty(Platform, 'OS', 'android'));
  afterEach(() => jest.restoreAllMocks());

  const form = (
    <FormScreen title="Form" saveLabel="Save" saving={false} isDirty={false} problem={null} onSave={jest.fn()} onClose={jest.fn()}>
      <Text>Field</Text>
    </FormScreen>
  );
  const scroll = (
    <ScrollScreen title="Page">
      <Text>Field</Text>
    </ScrollScreen>
  );
  /** The outermost view of the screen: the one that makes room. */
  const frame = () => screen.getByTestId('frame');
  const room = () => StyleSheet.flatten<ViewStyle>(frame().props.style)?.paddingBottom;
  const layout = (height: number) =>
    fireEvent(frame(), 'layout', { persist: () => undefined, nativeEvent: { layout: { x: 0, y: 0, width: 360, height } } });
  const keyboard = (name: 'keyboardDidShow' | 'keyboardDidHide', screenY: number) =>
    act(async () => {
      DeviceEventEmitter.emit(name, { duration: 0, easing: 'keyboard', endCoordinates: { screenX: 0, screenY, width: 360, height: 800 - screenY } });
    });

  test.each([['a form', form], ['a scrolling screen', scroll]])('%s makes room when the window keeps its size', async (_, ui) => {
    await show(ui);
    await layout(800);
    await keyboard('keyboardDidShow', 500);
    expect(room()).toBe(300);
    await keyboard('keyboardDidHide', 800);
    expect(room()).toBe(0);
  });

  test.each([['a form', form], ['a scrolling screen', scroll]])('%s adds nothing when Android resized the window', async (_, ui) => {
    await show(ui);
    await layout(800);
    await keyboard('keyboardDidShow', 500);
    await layout(500);
    expect(room()).toBe(0);
  });

  test('the save bar drops the room for the phone’s own bar while the keyboard is open', async () => {
    await show(form);
    const bar = () => StyleSheet.flatten<ViewStyle>(screen.getByTestId('form-save-bar').props.style)?.paddingBottom as number;
    const closed = bar();
    await keyboard('keyboardDidShow', 500);
    expect(bar()).toBe(closed - BOTTOM);
    await keyboard('keyboardDidHide', 800);
    expect(bar()).toBe(closed);
  });
});
