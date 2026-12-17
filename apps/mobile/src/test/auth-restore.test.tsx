/// <reference types="jest" />
/**
 * Starting the app and signing out, through the real Supabase sign-in library
 * and real account files on this computer's SQLite, with a fake network and fake
 * secure storage. Fictional accounts only.
 */
import type { LocalRepositories } from '../data/local/repositories';
import type { useAuthStore as Store } from '../stores/auth-store';

const KEY = 'sb-test-auth-token';
const ENDED = 'meditrack.session-ended';
const USER = '11111111-1111-4111-8111-111111111111';
const PROFILE = {
  id: USER, displayName: 'Sam', avatarUrl: null, homeTimezone: 'UTC', timezoneMode: 'home', locale: 'en',
  showMedNameOnNotifications: false, graceWindowMinutes: 120, appRole: 'user', onboardingCompletedAt: '2026-01-01',
  version: 1, deletedAt: null, createdAt: '2026-01-01', updatedAt: '2026-01-01',
};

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
/** The files on the phone: they outlive a restart of the app. */
const mockFiles = new Map<string, { exec: (s: string) => void; prepare: (s: string) => never }>();
jest.mock('../data/local/expo-driver', () => ({
  openExpoDriver: async (name: string) => {
    const { DatabaseSync } = jest.requireActual('node:sqlite');
    if (!mockFiles.has(name)) mockFiles.set(name, new DatabaseSync(':memory:'));
    const db = mockFiles.get(name) as unknown as {
      exec: (s: string) => void;
      prepare: (s: string) => { run: (...v: unknown[]) => { changes: number }; all: (...v: unknown[]) => unknown[] };
    };
    return {
      exec: async (sql: string) => db.exec(sql),
      run: async (sql: string, v: unknown[]) => ({ changes: Number(db.prepare(sql).run(...v).changes) }),
      all: async (sql: string, v: unknown[]) => db.prepare(sql).all(...v).map((r) => ({ ...(r as object) })),
      close: async () => undefined,
    };
  },
  deleteExpoFile: async (name: string) => void mockFiles.delete(name),
}));
jest.mock('expo-crypto', () => ({ randomUUID: () => jest.requireActual('node:crypto').randomUUID() }));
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
const session = (seconds: number, guest = true) => {
  const expires_at = Math.floor(Date.now() / 1000) + seconds;
  return {
    access_token: `${part({ alg: 'HS256', typ: 'JWT' })}.${part({ sub: USER, exp: expires_at })}.c2ln`,
    refresh_token: 'refresh',
    expires_at,
    expires_in: 3600,
    token_type: 'bearer',
    user: { id: USER, is_anonymous: guest, email_confirmed_at: guest ? undefined : '2026-01-01', app_metadata: {}, user_metadata: {} },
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
let account: typeof import('../data/account');
let apply: typeof import('../data/local/apply');
/** A fresh process: module state is gone, secure storage stays. */
const start = (readable = true) => {
  jest.resetModules();
  if (!readable) {
    jest
      .spyOn(require('../lib/session-storage'), 'readSavedSession')
      .mockRejectedValueOnce(new Error('storage'));
  }
  store = require('../stores/auth-store').useAuthStore;
  account = require('../data/account');
  apply = require('../data/local/apply');
  void store.getState().init();
};
/* eslint-enable @typescript-eslint/no-require-imports */
const wait = (ms: number) => jest.advanceTimersByTimeAsync(ms);
const save = (seconds: number, guest = true) =>
  mockStorage.set(KEY, JSON.stringify(session(seconds, guest)));

beforeEach(() => {
  jest.useFakeTimers();
  mockStorage.clear();
  mockFiles.clear();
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
  expect(store.getState()).toMatchObject({ status: 'authenticated', user: { id: USER }, isAnonymous: true });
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
  await store.getState().signOut('if-synced');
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

/** As after the first download. `unsent` medicines are added afterwards. */
const load = async (unsent = 0) => {
  const db = account.accounts!.current()!.db;
  const ctx = { at: '2026-01-01T00:00:00Z', newId: () => jest.requireActual('node:crypto').randomUUID() };
  await apply.applyDownload(
    db,
    { user_id: USER, server_time: ctx.at, full: true, profile: null, medications: [], schedules: [] },
    ctx,
  );
  const { medications } = account.openData() as LocalRepositories;
  for (let i = 0; i < unsent; i++) {
    await medications.create(ctx.newId(), {
      name: 'Testalin', genericName: null, dosageAmount: null, dosageUnit: null, form: null, route: null,
      instructions: null, notes: null, startDate: null, endDate: null,
    });
  }
};
/** Signed in and online, then the app is closed and the phone goes offline with an expired token. */
const usedBefore = async (unsent?: number, guest = true) => {
  network = 'online';
  save(3600, guest);
  start();
  await wait(50);
  if (unsent !== undefined) await load(unsent);
  await account.accounts!.close();
  network = 'offline';
  save(-60, guest);
};

describe('with the profile stored on the phone', () => {
  test('offline start: opens with it at once', async () => {
    await usedBefore();
    start();
    await wait(50);
    expect(store.getState()).toMatchObject({ status: 'authenticated', profile: PROFILE, profileLoaded: true, profileFailed: false });
    await wait(120_000);
    expect(store.getState()).toMatchObject({ status: 'authenticated', profileLoaded: true, profileFailed: false });
  });

  test('online again: the newer one replaces it, also for the next start', async () => {
    await usedBefore();
    start();
    await wait(50);
    network = 'online';
    mockEnsureProfile.mockResolvedValue({ ...PROFILE, version: 2, displayName: 'Samira' });
    await wait(120_000);
    expect(store.getState().profile?.displayName).toBe('Samira');
    await account.accounts!.close();
    network = 'offline';
    mockEnsureProfile.mockRejectedValue(new TypeError('Network request failed'));
    start();
    await wait(50);
    expect(store.getState().profile?.displayName).toBe('Samira');
  });
});

describe('the server ends the session', () => {
  test('a guest keeps using what is on the phone, also after a restart', async () => {
    await usedBefore(1);
    network = 'refused';
    start();
    await wait(1000);
    const state = { status: 'authenticated', session: null, sessionEnded: true, isAnonymous: true, profileLoaded: true };
    expect(store.getState()).toMatchObject(state);
    await account.accounts!.close();
    start();
    await wait(1000);
    expect(store.getState()).toMatchObject({ ...state, user: { id: USER } });
    expect(await account.accounts!.unsent()).toBe(1);
  });

  test('a guest with nothing loaded yet goes to the welcome screen', async () => {
    await usedBefore();
    network = 'refused';
    start();
    await wait(1000);
    expect(store.getState()).toMatchObject({ status: 'unauthenticated', sessionEnded: true });
  });

  test('someone with an account has to sign in again; their data waits, closed', async () => {
    await usedBefore(1, false);
    network = 'refused';
    start();
    await wait(1000);
    expect(store.getState()).toMatchObject({ status: 'unauthenticated', user: null, sessionEnded: true });
    expect(account.accounts!.current()).toBeNull();
    network = 'online';
    save(3600, false);
    start();
    await wait(50);
    expect(store.getState()).toMatchObject({ status: 'authenticated', sessionEnded: false });
    expect(await account.accounts!.unsent()).toBe(1);
  });
});

describe('signing out', () => {
  const signedIn = async (unsent?: number) => {
    network = 'online';
    save(3600, false);
    start();
    await wait(50);
    if (unsent !== undefined) await load(unsent);
  };

  test('works without a connection, on this phone only', async () => {
    for (const seconds of [3600, -60]) {
      await signedIn();
      network = 'offline';
      save(seconds, false);
      const done = store.getState().signOut('if-synced');
      await wait(60_000);
      expect(await done).toBe('left');
      expect(store.getState()).toMatchObject({ status: 'unauthenticated', sessionEnded: false });
      expect(mockStorage.size).toBe(0);
      expect(mockFiles.size).toBe(0);
    }
    expect(mockFetch.mock.calls.map(([u]) => String(u)).filter((u) => u.includes('scope=global'))).toEqual([]);
  });

  test('with something unsent: not without a decision; kept changes are announced', async () => {
    await signedIn(2);
    expect(await store.getState().signOut('if-synced')).toBe('waiting');
    expect(store.getState().status).toBe('authenticated');
    expect(await store.getState().signOut('keep')).toBe('left');
    expect(store.getState()).toMatchObject({ status: 'unauthenticated', hasKeptChanges: true });
    expect(mockFiles.size).toBe(1);
    start();
    await wait(50);
    expect(store.getState().hasKeptChanges).toBe(true);
  });

  test('a profile that arrives after signing out doesn’t bring the file back', async () => {
    await signedIn();
    let arrive: (p: object) => void = () => undefined;
    mockEnsureProfile.mockImplementation(() => new Promise((done) => (arrive = done)));
    store.getState().retry();
    await store.getState().signOut('if-synced');
    arrive({ ...PROFILE, version: 9 });
    await wait(50);
    expect(mockFiles.size).toBe(0);
    expect(store.getState().status).toBe('unauthenticated');
  });
});
