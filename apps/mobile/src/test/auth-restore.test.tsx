/// <reference types="jest" />
/**
 * Starting the app with a saved session, through the real Supabase sign-in
 * library with a fake network and fake secure storage. Fictional accounts only.
 */
import type { useAuthStore as Store } from '../stores/auth-store';

const KEY = 'sb-test-auth-token';
const ENDED = 'meditrack.session-ended';
const PROFILE = { id: 'user-1', homeTimezone: 'UTC', onboardingCompletedAt: '2026-01-01' };

const mockStorage = new Map<string, string>();
const mockEnsureProfile = jest.fn();

jest.mock('expo-secure-store', () => ({
  AFTER_FIRST_UNLOCK: 0,
  getItemAsync: async (k: string) => mockStorage.get(k) ?? null,
  setItemAsync: async (k: string, v: string) => void mockStorage.set(k, v),
  deleteItemAsync: async (k: string) => void mockStorage.delete(k),
}));
// The real library on a fake network. Replacing the global fetch doesn't last: React Native puts its own back.
jest.mock('@supabase/supabase-js', () => {
  const real = jest.requireActual('@supabase/supabase-js');
  return {
    ...real,
    createClient: (url: string, key: string, options: object) =>
      real.createClient(url, key, { ...options, global: { fetch: (u: unknown) => mockFetch(u) } }),
  };
});
jest.mock('expo-linking', () => ({ getInitialURL: async () => null, addEventListener: jest.fn() }));
jest.mock('expo-apple-authentication', () => ({}));
jest.mock('expo-auth-session', () => ({}));
jest.mock('expo-web-browser', () => ({ maybeCompleteAuthSession: jest.fn() }));
jest.mock('../lib/env', () => ({
  getPublicEnv: () => ({ supabaseUrl: 'https://test.supabase.co', supabaseAnonKey: 'k', isSupabaseConfigured: true }),
}));
jest.mock('../lib/logger', () => ({ logger: { info: jest.fn(), warn: jest.fn(), error: jest.fn() } }));
jest.mock('../features/auth/profile-service', () => ({
  profileService: { ensureProfile: (...a: unknown[]) => mockEnsureProfile(...a) },
}));

type Network = 'offline' | 'online' | 'refused';
let network: Network;
const part = (o: object) =>
  btoa(JSON.stringify(o)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const session = (seconds: number) => {
  const expires_at = Math.floor(Date.now() / 1000) + seconds;
  return {
    access_token: `${part({ alg: 'HS256', typ: 'JWT' })}.${part({ sub: 'user-1', exp: expires_at })}.c2ln`,
    refresh_token: 'refresh',
    expires_at,
    expires_in: 3600,
    token_type: 'bearer',
    user: { id: 'user-1', is_anonymous: true, app_metadata: {}, user_metadata: {} },
  };
};
/** The parts of a response the library uses. */
const reply = (status: number, body: object) => ({
  status,
  ok: status < 400,
  headers: new Headers(),
  json: async () => body,
});
const mockFetch = jest.fn(async (url: unknown) => {
  if (network === 'offline') throw new TypeError('Network request failed');
  if (String(url).includes('/logout')) return reply(204, {});
  if (network === 'refused') return reply(400, { error_code: 'refresh_token_not_found', msg: 'x' });
  return reply(200, session(3600));
});

/* eslint-disable @typescript-eslint/no-require-imports -- each start needs fresh modules */
let store: typeof Store;
let signOut: () => Promise<void>;
/** A fresh process: module state is gone, secure storage stays. */
const start = (readable = true) => {
  jest.resetModules();
  if (!readable) {
    jest
      .spyOn(require('../lib/session-storage'), 'readSavedSession')
      .mockRejectedValueOnce(new Error('storage'));
  }
  store = require('../stores/auth-store').useAuthStore;
  signOut = require('../features/auth/auth-service').authService.signOut;
  void store.getState().init();
};
/* eslint-enable @typescript-eslint/no-require-imports */
const wait = (ms: number) => jest.advanceTimersByTimeAsync(ms);
const save = (seconds: number) => mockStorage.set(KEY, JSON.stringify(session(seconds)));

beforeEach(() => {
  jest.useFakeTimers();
  mockStorage.clear();
  network = 'offline';
  mockEnsureProfile.mockReset().mockImplementation(async () => {
    if (network === 'offline') throw new TypeError('Network request failed');
    return PROFILE;
  });
  jest.spyOn(console, 'error').mockImplementation(() => undefined);
  mockFetch.mockClear();
});
afterEach(() => {
  jest.clearAllTimers();
  jest.useRealTimers();
  jest.restoreAllMocks();
});

test('expired token, offline: opens at once and is never treated as signed out', async () => {
  save(-60);
  start();
  await wait(50);
  expect(store.getState().status).toBe('authenticated');
  const seen: string[] = [];
  store.subscribe((s) => seen.push(s.status));
  await wait(120_000);
  expect(store.getState()).toMatchObject({ status: 'authenticated', user: { id: 'user-1' }, isAnonymous: true });
  expect(seen).not.toContain('unauthenticated');
  expect(mockStorage.has(KEY)).toBe(true);
  expect(mockFetch.mock.calls.length).toBeGreaterThan(3); // the library really did try
});

test('valid token, offline: signed in, and the missing profile is reported', async () => {
  save(3600);
  start();
  await wait(50);
  expect(store.getState()).toMatchObject({ status: 'authenticated', profileLoaded: false, profileFailed: true });
});

test('the connection returns: "Try again" loads the profile', async () => {
  save(3600);
  start();
  await wait(50);
  network = 'online';
  store.getState().retry();
  await wait(50);
  expect(store.getState()).toMatchObject({ profile: PROFILE, profileLoaded: true, profileFailed: false });
});

test('the connection returns after the token expired: recovers without any action', async () => {
  save(-60);
  start();
  await wait(60_000);
  network = 'online';
  await wait(120_000);
  expect(store.getState()).toMatchObject({ status: 'authenticated', profileLoaded: true });
});

test('a later profile failure keeps the profile already loaded', async () => {
  network = 'online';
  save(3600);
  start();
  await wait(50);
  network = 'offline';
  store.getState().retry();
  await wait(50);
  expect(store.getState()).toMatchObject({ profile: PROFILE, profileLoaded: true });
});

test('the server refuses the session: signed out, but marked as not the user’s choice', async () => {
  network = 'refused';
  save(-60);
  start();
  await wait(1000);
  expect(store.getState()).toMatchObject({ status: 'unauthenticated', user: null, sessionEnded: true });
  // Still known after a restart, so reminders aren't cleared then either.
  start();
  await wait(1000);
  expect(store.getState()).toMatchObject({ status: 'unauthenticated', sessionEnded: true });
});

test('the user signs out: not marked, also after a restart', async () => {
  network = 'online';
  save(3600);
  mockStorage.set(ENDED, '1');
  start();
  await wait(50);
  await signOut();
  await wait(50);
  expect(store.getState()).toMatchObject({ status: 'unauthenticated', sessionEnded: false });
  start();
  await wait(50);
  expect(store.getState()).toMatchObject({ status: 'unauthenticated', sessionEnded: false });
});

test('first use: signed out', async () => {
  start();
  await wait(50);
  expect(store.getState()).toMatchObject({ status: 'unauthenticated', sessionEnded: false });
});

test('secure storage can’t be read: unknown, not signed out', async () => {
  save(-60);
  start(false);
  await wait(1000);
  expect(store.getState().status).toBe('loading');
  store.getState().retry();
  await wait(50);
  expect(store.getState().status).toBe('authenticated');
});
