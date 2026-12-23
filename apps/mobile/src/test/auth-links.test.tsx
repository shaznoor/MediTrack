/// <reference types="jest" />
/**
 * Links that complete a sign-in, through the real Supabase sign-in library, real
 * account files, fake secure storage and a fake server that keeps Supabase's
 * rules: a code works once, for five minutes, and only with the secret whose
 * SHA-256 was sent when it was asked for. Deleting the account, which needs the
 * same phone and server, is tested here too. Fictional accounts only.
 */
import type { useAuthStore as Store } from '../stores/auth-store';

const { createHash, randomUUID } = jest.requireActual('node:crypto');
const { Buffer } = jest.requireActual('node:buffer');

const KEY = 'sb-test-auth-token';
const GUEST = '11111111-1111-4111-8111-111111111111';
const ANA = '22222222-2222-4222-8222-222222222222';
const BEN = '33333333-3333-4333-8333-333333333333';
const EMAILS: Record<string, string> = { [ANA]: 'ana@example.com', [BEN]: 'ben@example.com' };

const mockStorage = new Map<string, string>();
let mockStorageBroken = false;
jest.mock('expo-secure-store', () => ({
  AFTER_FIRST_UNLOCK: 0,
  getItemAsync: async (k: string) => {
    if (mockStorageBroken) throw new Error('storage');
    return mockStorage.get(k) ?? null;
  },
  setItemAsync: async (k: string, v: string) => void mockStorage.set(k, v),
  deleteItemAsync: async (k: string) => void mockStorage.delete(k),
}));
const mockFiles = new Map<string, unknown>();
jest.mock('../data/local/expo-driver', () => ({
  openExpoDriver: async (name: string) => {
    const { DatabaseSync } = jest.requireActual('node:sqlite');
    if (!mockFiles.has(name)) mockFiles.set(name, new DatabaseSync(':memory:'));
    const db = mockFiles.get(name) as {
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
// The phone's own random numbers and SHA-256.
jest.mock('expo-crypto', () => {
  const node = jest.requireActual('node:crypto');
  return {
    CryptoDigestAlgorithm: { SHA256: 'SHA-256' },
    randomUUID: () => node.randomUUID(),
    getRandomValues: (a: Uint32Array) => {
      const bytes = node.randomBytes(a.byteLength);
      new Uint8Array(a.buffer, a.byteOffset, a.byteLength).set(bytes);
      return a;
    },
    digest: async (_: string, data: Uint8Array) =>
      new Uint8Array(node.createHash('sha256').update(data).digest()).buffer,
  };
});
let mockInitialUrl: string | null = null;
let mockOpen: ((e: { url: string }) => void)[] = [];
jest.mock('expo-linking', () => ({
  getInitialURL: async () => mockInitialUrl,
  addEventListener: (_: string, f: (e: { url: string }) => void) => void mockOpen.push(f),
}));
jest.mock('expo-apple-authentication', () => ({ isAvailableAsync: async () => false }));
jest.mock('expo-auth-session', () => ({ makeRedirectUri: ({ path }: { path: string }) => `meditrack://${path}` }));
const mockBrowser = jest.fn();
jest.mock('expo-web-browser', () => ({
  maybeCompleteAuthSession: jest.fn(),
  openAuthSessionAsync: (...a: unknown[]) => mockBrowser(...a),
}));
jest.mock('../lib/env', () => ({
  getPublicEnv: () => ({ supabaseUrl: 'https://test.supabase.co', supabaseAnonKey: 'k', isSupabaseConfigured: true }),
}));
const mockLog = jest.fn();
jest.mock('../lib/logger', () => ({ logger: { info: mockLogger, warn: mockLogger, error: mockLogger } }));
function mockLogger(...a: unknown[]) {
  mockLog(...a);
}
jest.mock('../features/auth/profile-service', () => ({
  profileService: {
    ensureProfile: async (u: { id: string }) => ({
      id: u.id, displayName: u.id.slice(0, 2), avatarUrl: null, homeTimezone: 'UTC', timezoneMode: 'home', locale: 'en',
      showMedNameOnNotifications: false, graceWindowMinutes: 120, appRole: 'user', onboardingCompletedAt: '2026-01-01',
      version: 1, deletedAt: null, createdAt: '2026-01-01', updatedAt: '2026-01-01',
    }),
  },
}));

// ---- The server ---------------------------------------------------------------------------------

const part = (o: object) => Buffer.from(JSON.stringify(o)).toString('base64url');
let guests: Set<string>;
const userOf = (id: string) => ({
  id, email: guests.has(id) ? '' : EMAILS[id] ?? 'guest@example.com', is_anonymous: guests.has(id),
  email_confirmed_at: guests.has(id) ? undefined : '2026-01-01', app_metadata: {}, user_metadata: {}, aud: 'authenticated',
});
const sessionOf = (id: string) => {
  const expires_at = Math.floor(Date.now() / 1000) + 3600;
  return {
    access_token: `${part({ alg: 'HS256', typ: 'JWT' })}.${part({ sub: id, exp: expires_at, n: randomUUID() })}.c2ln`,
    refresh_token: `secret-refresh-${id}-${randomUUID()}`,
    expires_at, expires_in: 3600, token_type: 'bearer', user: userOf(id),
  };
};
interface Challenge {
  code_challenge: string;
  code_challenge_method: string;
}
let asked: Challenge[];
let codes: Map<string, { challenge: Challenge; user: string; until: number }>;
let loggedOut: string[];
/** The tokens those sign-outs came with. */
let endedWith: string[];
let offline: boolean;
let deleted: Set<string>;
/** Requests to delete an account: the tokens they came with. */
let deletions: string[];
let duringDeletion: (() => void) | null;
/** What happens to those, one after another; afterwards they simply work. */
let deleteFaults: ('lost before' | 'lost after' | number)[];
const PASSWORD = 'Fictional-1234';
/** A connection that died unnoticed: requests get neither an answer nor an error. */
let dead: boolean;
/** What the server puts in the link once the user has opened the email or finished the sign-in page. */
const issue = (user: string, challenge = asked.at(-1)!) => {
  const code = randomUUID();
  codes.set(code, { challenge, user, until: Date.now() + 5 * 60_000 });
  return code;
};
const reply = (status: number, body: object) => ({ status, ok: status < 400, headers: new Headers(), text: async () => JSON.stringify(body) });
const bearer = (init?: { headers?: HeadersInit }) => new Headers(init?.headers).get('authorization')!.slice(7);
const subject = (init?: { headers?: HeadersInit }) =>
  JSON.parse(Buffer.from(bearer(init).split('.')[1]!, 'base64url').toString()).sub as string;
const mockFetch = jest.fn(async (input: unknown, i: unknown) => {
  if (offline) throw new TypeError('Network request failed');
  const init = i as { method?: string; body?: string; headers?: HeadersInit; signal?: AbortSignal };
  if (dead) await new Promise((_, no) => init.signal?.addEventListener('abort', () => no(new Error('Aborted'))));
  const url = new URL(String(input));
  const body = init?.body ? JSON.parse(init.body) : {};
  if (body.code_challenge) asked.push(body);
  const path = url.pathname.replace('/auth/v1', '');
  if (path === '/token' && url.searchParams.get('grant_type') === 'pkce') {
    const found = codes.get(body.auth_code);
    if (!found) return reply(404, { error_code: 'flow_state_not_found', msg: 'secret-server-text' });
    if (found.until < Date.now()) return reply(403, { error_code: 'flow_state_expired', msg: 'secret-server-text' });
    const hash = createHash('sha256').update(body.code_verifier).digest('base64url');
    if (found.challenge.code_challenge_method !== 's256' || hash !== found.challenge.code_challenge) {
      return reply(400, { error_code: 'bad_code_verifier', msg: 'secret-server-text' });
    }
    codes.delete(body.auth_code);
    return reply(200, sessionOf(found.user));
  }
  if (path === '/logout') {
    loggedOut.push(subject(init));
    endedWith.push(bearer(init));
    return reply(204, {});
  }
  if (path === '/user/identities/authorize') {
    asked.push(Object.fromEntries(url.searchParams) as unknown as Challenge);
    return reply(200, { url: 'https://provider.example/link' });
  }
  if (path === '/functions/v1/delete-account') {
    deletions.push(bearer(init));
    duringDeletion?.();
    const fault = deleteFaults.shift();
    if (fault === 'lost before') throw new TypeError('Network request failed');
    if (typeof fault === 'number') return reply(fault, { error: 'secret' });
    if (body.confirm !== 'DELETE' || Object.keys(body).length !== 1) return reply(400, {});
    deleted.add(subject(init));
    if (fault === 'lost after') throw new TypeError('Network request failed');
    return reply(200, { deleted: true });
  }
  if (path === '/token' && url.searchParams.get('grant_type') === 'password') {
    const id = Object.keys(EMAILS).find((k) => EMAILS[k] === body.email);
    if (!id || deleted.has(id) || body.password !== PASSWORD) {
      return reply(400, { error_code: 'invalid_credentials', msg: 'Invalid login credentials' });
    }
    return reply(200, sessionOf(id));
  }
  if (path === '/user' && deleted.has(subject(init))) {
    return reply(403, { error_code: 'user_not_found', msg: 'secret-server-text' });
  }
  if (path === '/user') return reply(200, userOf(subject(init)));
  if (path === '/signup') return reply(200, { ...userOf(ANA), email_confirmed_at: undefined });
  if (path === '/token') {
    const renewed = /^secret-refresh-([0-9a-f-]{36})-/.exec(body.refresh_token ?? '')?.[1];
    return reply(200, sessionOf(renewed ?? ANA));
  }
  return reply(200, {}); // recover, resend
});

// ---- The phone ----------------------------------------------------------------------------------

/* eslint-disable @typescript-eslint/no-require-imports -- each start needs fresh modules */
let store: typeof Store;
let account: typeof import('../data/account');
let auth: typeof import('../features/auth/auth-service').authService;
const start = async (initialUrl: string | null = null) => {
  await account?.accounts?.close();
  jest.resetModules();
  mockOpen = [];
  mockInitialUrl = initialUrl;
  // As in React Native: no WebCrypto.
  Object.defineProperty(globalThis, 'crypto', { value: undefined, configurable: true, writable: true });
  store = require('../stores/auth-store').useAuthStore;
  account = require('../data/account');
  auth = require('../features/auth/auth-service').authService;
  void store.getState().init();
  await settle();
};
/* eslint-enable @typescript-eslint/no-require-imports */
const settle = async () => {
  for (let n = 0; n < 10; n++) await jest.advanceTimersByTimeAsync(20);
};
const open = async (url: string) => {
  mockOpen.forEach((f) => f({ url }));
  await settle();
};
const signedInAs = async (id: string | null) => {
  if (id) mockStorage.set(KEY, JSON.stringify(sessionOf(id)));
  await start();
  expect(store.getState().user?.id).toBe(id ?? undefined);
};
const addMedicine = async (name: string) => {
  await account.openData()!.medications.create(randomUUID(), {
    name, genericName: null, dosageAmount: null, dosageUnit: null, form: null, route: null,
    instructions: null, notes: null, startDate: null, endDate: null,
  });
};
/** After the first download, so that medicines can be added. */
const loaded = async () => {
  // eslint-disable-next-line @typescript-eslint/no-require-imports -- from the same start
  const { applyDownload } = require('../data/local/apply');
  const user = store.getState().user!.id;
  await applyDownload(
    account.accounts!.current()!.db,
    { user_id: user, server_time: '2026-01-01T00:00:00Z', full: true, profile: null, medications: [], schedules: [] },
    { at: '2026-01-01T00:00:00Z', newId: randomUUID },
  );
};
const names = async () =>
  (await account.accounts!.current()!.db.read((r) => r.all<{ name: string }>('SELECT name FROM medications'))).map((m) => m.name);
const stored = () =>
  JSON.parse(mockStorage.get(KEY) ?? 'null') as { user: { id: string }; access_token: string; refresh_token: string } | null;
const exchanges = () => mockFetch.mock.calls.filter(([u]) => String(u).includes('grant_type=pkce')).length;
const tokensOf = (id: string) => {
  const s = sessionOf(id);
  return `access_token=${s.access_token}&refresh_token=${s.refresh_token}`;
};
const realFetch = globalThis.fetch;
const realCrypto = Object.getOwnPropertyDescriptor(globalThis, 'crypto');

beforeEach(() => {
  jest.useFakeTimers();
  [mockStorage, mockFiles].forEach((m) => m.clear());
  mockStorageBroken = false;
  offline = false;
  dead = false;
  deleted = new Set();
  deletions = [];
  duringDeletion = null;
  deleteFaults = [];
  // Wrapped: Jest forgets the calls of a mock that is itself a global when modules are reset.
  globalThis.fetch = ((u: unknown, i: unknown) => mockFetch(u, i)) as typeof fetch;
  guests = new Set([GUEST]);
  asked = [];
  codes = new Map();
  loggedOut = [];
  endedWith = [];
  mockFetch.mockClear();
  mockLog.mockClear();
  mockBrowser.mockReset();
});
afterEach(() => {
  // Nothing secret, personal or from the server's own text in any log line.
  expect(JSON.stringify(mockLog.mock.calls)).not.toMatch(/secret|eyJ|@example|meditrack:|[0-9a-f]{8}-[0-9a-f]{4}-/);
  jest.clearAllTimers();
  jest.useRealTimers();
  globalThis.fetch = realFetch;
  if (realCrypto) Object.defineProperty(globalThis, 'crypto', realCrypto);
});

describe.each([
  ['a guest', GUEST],
  ['someone with an account', ANA],
  ['nobody', null],
])('signed in: %s', (_, id) => {
  const unchanged = () => {
    expect(store.getState().user?.id).toBe(id ?? undefined);
    expect(store.getState().accountChange).toBeNull();
    expect(stored()?.user.id).toBe(id ?? undefined);
  };

  test.each([
    'meditrack://anything#',
    'meditrack://auth-callback#',
    'meditrack://verify-email?',
    'meditrack://reset-password#type=recovery&',
    'exp://10.0.0.1:8081/--/auth-callback#',
  ])('a link with raw tokens does nothing: %s', async (link) => {
    await signedInAs(id);
    const before = mockStorage.get(KEY);
    await open(link + tokensOf(BEN));
    unchanged();
    expect(mockStorage.get(KEY)).toBe(before);
    expect(store.getState().passwordRecovery).toBe(false);
    expect(exchanges()).toBe(0);
  });

  test('nor does one that starts the app', async () => {
    if (id) mockStorage.set(KEY, JSON.stringify(sessionOf(id)));
    await start(`meditrack://auth-callback#${tokensOf(BEN)}`);
    unchanged();
  });

  test('a code nobody here asked for is never sent to the server', async () => {
    await signedInAs(id);
    const theirs = issue(BEN, { code_challenge: 'x', code_challenge_method: 's256' });
    for (const path of ['auth-callback', 'verify-email', 'reset-password', 'somewhere-else']) {
      await open(`meditrack://${path}?code=${theirs}`);
      unchanged();
    }
    expect(exchanges()).toBe(0);
    expect(store.getState().linkProblem).toMatch(/can’t be used here/);
  });
});

describe('confirming an email address', () => {
  const signUp = () =>
    auth.signUpEmail({ email: EMAILS[ANA]!, password: 'Fictional-1234', homeTimezone: 'UTC', timezoneMode: 'home' });

  test('the link signs in, and the secret was sent as SHA-256', async () => {
    await signedInAs(null);
    await signUp();
    expect(asked).toHaveLength(1);
    expect(asked[0]!.code_challenge_method).toBe('s256');
    expect(asked[0]!.code_challenge).toMatch(/^[A-Za-z0-9_-]{43}$/);
    await open(`meditrack://verify-email?code=${issue(ANA)}`);
    expect(store.getState()).toMatchObject({ status: 'authenticated', user: { id: ANA }, passwordRecovery: false, linkProblem: null });
    expect(stored()?.user.id).toBe(ANA);
  });

  test('also after the app was closed in between', async () => {
    await signedInAs(null);
    await signUp();
    await start(`meditrack://verify-email?code=${issue(ANA)}`);
    expect(store.getState().user?.id).toBe(ANA);
  });

  test('sent again: the newest email counts', async () => {
    await signedInAs(null);
    await signUp();
    const old = issue(ANA);
    await auth.resendVerification(EMAILS[ANA]!);
    await open(`meditrack://verify-email?code=${old}`);
    expect(store.getState().status).toBe('unauthenticated');
    await open(`meditrack://verify-email?code=${issue(ANA)}`);
    expect(store.getState().user?.id).toBe(ANA);
  });

  test('a made-up code first doesn’t spoil the real link', async () => {
    await signedInAs(null);
    await signUp();
    await open('meditrack://verify-email?code=made-up-code-123');
    await open(`meditrack://verify-email?code=${issue(BEN, { code_challenge: 'theirs', code_challenge_method: 's256' })}`);
    expect(store.getState().status).toBe('unauthenticated');
    await open(`meditrack://verify-email?code=${issue(ANA)}`);
    expect(store.getState().user?.id).toBe(ANA);
  });

  test('the answer only counts at the address it was asked for', async () => {
    await signedInAs(null);
    await signUp();
    await open(`meditrack://reset-password?code=${issue(ANA)}`);
    expect(store.getState()).toMatchObject({ status: 'unauthenticated', passwordRecovery: false });
    expect(exchanges()).toBe(0);
  });

  test('expired code, abandoned flow, two codes, no code: signed out and told so', async () => {
    await signedInAs(null);
    await signUp();
    const late = issue(ANA);
    codes.get(late)!.until = 0;
    for (const rest of [`?code=${late}`, `?code=${issue(ANA)}&code=${issue(ANA)}`, '', '?code=', '?code=a%20b', '?error=access_denied&error_code=otp_expired&error_description=secret']) {
      store.setState({ linkProblem: null });
      await open(`meditrack://verify-email${rest}`);
      expect(store.getState()).toMatchObject({ status: 'unauthenticated', linkProblem: expect.stringMatching(/can’t be used here/) });
    }
    jest.setSystemTime(Date.now() + 25 * 3_600_000);
    const before = exchanges();
    await open(`meditrack://verify-email?code=${issue(ANA)}`);
    expect(store.getState().status).toBe('unauthenticated');
    expect(exchanges()).toBe(before);
  });

  test('used once: again does nothing, also after signing out or a restart', async () => {
    await signedInAs(null);
    await signUp();
    const link = `meditrack://verify-email?code=${issue(ANA)}`;
    await open(link);
    const [session, sent] = [mockStorage.get(KEY), exchanges()];
    await open(link);
    expect(mockStorage.get(KEY)).toBe(session);
    await store.getState().signOut('if-synced');
    await start(link);
    expect(store.getState()).toMatchObject({ status: 'unauthenticated', linkProblem: null });
    expect(exchanges()).toBe(sent);
  });

  test('no connection: the same link works later', async () => {
    await signedInAs(null);
    await signUp();
    const link = `meditrack://verify-email?code=${issue(ANA)}`;
    offline = true;
    await open(link);
    expect(store.getState()).toMatchObject({ status: 'unauthenticated', linkProblem: expect.stringMatching(/connection/) });
    offline = false;
    await open(link);
    expect(store.getState().user?.id).toBe(ANA);
  });
});

describe('resetting a password', () => {
  test('the link leads to the new password', async () => {
    await signedInAs(null);
    await auth.sendPasswordReset(EMAILS[ANA]!);
    expect(asked[0]!.code_challenge_method).toBe('s256');
    await open(`meditrack://reset-password?code=${issue(ANA)}`);
    expect(store.getState()).toMatchObject({ user: { id: ANA }, passwordRecovery: true });
    await auth.updatePassword('Fictional-5678');
    expect(mockFetch.mock.calls.some(([u, i]) => String(u).endsWith('/user') && (i as { method: string }).method === 'PUT')).toBe(true);
  });
});

describe('Google and Apple in the browser', () => {
  /** The sign-in page. On Android the app gets the link too, at the same time. */
  const page = (answer: () => string) =>
    mockBrowser.mockImplementation(async (url: string) => {
      const q = new URL(url).searchParams;
      if (q.get('code_challenge')) asked.push(Object.fromEntries(q) as unknown as Challenge);
      const back = answer();
      mockOpen.forEach((f) => f({ url: back }));
      return { type: 'success', url: back };
    });

  test('signs in, exchanging the code once', async () => {
    await signedInAs(null);
    page(() => `meditrack://auth-callback?code=${issue(ANA)}`);
    const done = auth.signInGoogle();
    await settle();
    expect((await done)?.user.id).toBe(ANA);
    expect(asked[0]!.code_challenge_method).toBe('s256');
    expect(store.getState()).toMatchObject({ user: { id: ANA }, linkProblem: null });
    expect(exchanges()).toBe(1);
  });

  test('a guest who links keeps the same account and data', async () => {
    await signedInAs(GUEST);
    await loaded();
    await addMedicine('Testalin');
    page(() => {
      guests.delete(GUEST);
      return `meditrack://auth-callback?code=${issue(GUEST)}`;
    });
    const done = auth.linkGoogle();
    await settle();
    await done;
    expect(store.getState()).toMatchObject({ user: { id: GUEST }, isAnonymous: false, accountChange: null });
    expect(await names()).toEqual(['Testalin']);
    expect(mockFiles.size).toBe(1);
  });

  test.each([
    ['the server says it is taken', () => 'meditrack://auth-callback?error=server_error&error_code=identity_already_exists&error_description=secret'],
    ['the answer is another account', () => `meditrack://auth-callback?code=${issue(BEN)}`],
  ])('linking, but %s: the guest stays, and hears that it belongs to someone', async (_, answer) => {
    await signedInAs(GUEST);
    const before = mockStorage.get(KEY);
    page(answer);
    const done = auth.linkGoogle().catch((e: unknown) => e);
    await settle();
    expect(await done).toMatchObject({ kind: 'conflict' });
    expect(store.getState()).toMatchObject({ user: { id: GUEST }, isAnonymous: true, accountChange: null });
    expect(mockStorage.get(KEY)).toBe(before);
  });

  test('closing the page is no error', async () => {
    await signedInAs(GUEST);
    mockBrowser.mockResolvedValue({ type: 'dismiss' });
    await expect(auth.linkGoogle()).rejects.toMatchObject({ kind: 'cancelled' });
    expect(store.getState()).toMatchObject({ user: { id: GUEST }, linkProblem: null });
  });
});

test('a guest adds an email: confirming it keeps the account', async () => {
  await signedInAs(GUEST);
  await auth.linkEmail('guest@example.com', 'Fictional-1234');
  expect(asked[0]!.code_challenge_method).toBe('s256');
  guests.delete(GUEST);
  await open(`meditrack://verify-email?code=${issue(GUEST)}`);
  expect(store.getState()).toMatchObject({ user: { id: GUEST }, isAnonymous: false, accountChange: null });
});

describe('the session a link replaces, for the same account', () => {
  const link = async (before: () => void = () => undefined) => {
    await signedInAs(GUEST);
    await auth.linkEmail('guest@example.com', 'Fictional-1234');
    const old = stored()!;
    before();
    guests.delete(GUEST);
    await open(`meditrack://verify-email?code=${issue(GUEST)}`);
    expect(store.getState()).toMatchObject({ status: 'authenticated', user: { id: GUEST }, isAnonymous: false, sessionEnded: false });
    expect(stored()!.refresh_token).not.toBe(old.refresh_token);
    return old;
  };

  test('is ended on the server, and the new one is not', async () => {
    const old = await link();
    expect(endedWith).toEqual([old.access_token]);
  });

  test('also if it had expired: it is renewed apart from the phone’s own', async () => {
    const old = await link(() => {
      const s = stored()!;
      mockStorage.set(KEY, JSON.stringify({
        ...s,
        access_token: `${part({ alg: 'HS256', typ: 'JWT' })}.${part({ sub: GUEST, exp: 1 })}.c2ln`,
        expires_at: 1,
      }));
    });
    expect(loggedOut).toEqual([GUEST]);
    expect(endedWith).not.toContain(stored()!.access_token);
    expect(mockFetch.mock.calls.some(([, i]) => String((i as { body?: string }).body).includes(old.refresh_token))).toBe(true);
  });

  test('can’t be ended: the new one works all the same', async () => {
    const answer = mockFetch.getMockImplementation()!;
    mockFetch.mockImplementation(async (u, i) => {
      if (String(u).includes('/logout')) throw new TypeError('Network request failed');
      return answer(u, i);
    });
    await link();
    mockFetch.mockImplementation(answer);
    expect(store.getState()).toMatchObject({ user: { id: GUEST }, linkProblem: null });
  });
});

describe('a connection that died unnoticed', () => {
  test.each([
    ['adding an email', GUEST, () => auth.linkEmail('guest@example.com', 'Fictional-1234')],
    ['asking for a reset', null, () => auth.sendPasswordReset(EMAILS[ANA]!)],
    ['signing in', null, () => auth.signInEmail(EMAILS[ANA]!, 'Fictional-1234')],
  ])('%s gives up after 15 seconds and says so', async (_, id, ask) => {
    await signedInAs(id);
    const before = mockStorage.get(KEY);
    dead = true;
    let answer: unknown;
    void ask().catch((e: unknown) => (answer = e));
    await jest.advanceTimersByTimeAsync(14_000);
    expect(answer).toBeUndefined();
    await jest.advanceTimersByTimeAsync(2_000);
    expect(answer).toMatchObject({ kind: 'network' });
    expect(mockStorage.get(KEY)).toBe(before);
    dead = false;
    await ask();
  });

  test('a link: says so, and works when opened again', async () => {
    await signedInAs(null);
    await auth.sendPasswordReset(EMAILS[ANA]!);
    const link = `meditrack://reset-password?code=${issue(ANA)}`;
    dead = true;
    await open(link);
    await jest.advanceTimersByTimeAsync(16_000);
    expect(store.getState()).toMatchObject({ status: 'unauthenticated', linkProblem: expect.stringMatching(/connection/) });
    dead = false;
    await open(link);
    expect(store.getState()).toMatchObject({ user: { id: ANA }, passwordRecovery: true });
  });
});

/** Ana asked for a link while signed out, then went on as `current`, and now opens it. */
describe.each([
  ['a guest', GUEST],
  ['someone with an account', BEN],
])('a genuine link of another account, while signed in: %s', (_, current) => {
  const arrive = async () => {
    await signedInAs(null);
    await auth.signUpEmail({ email: EMAILS[ANA]!, password: 'Fictional-1234', homeTimezone: 'UTC', timezoneMode: 'home' });
    await signedInAs(current);
    await loaded();
    await addMedicine('Mine');
    await open(`meditrack://verify-email?code=${issue(ANA)}`);
  };
  const still = async () => {
    expect(store.getState()).toMatchObject({ user: { id: current }, status: 'authenticated' });
    expect(stored()?.user.id).toBe(current);
    expect(account.accounts!.current()!.userId).toBe(current);
    expect(await names()).toEqual(['Mine']);
    expect(await account.accounts!.unsent()).toBe(1);
  };

  test('asks, having changed nothing', async () => {
    await arrive();
    expect(store.getState().accountChange).toEqual({ email: EMAILS[ANA] });
    await still();
    // Not even in the state, which screens and tools can read.
    expect(JSON.stringify(store.getState())).not.toContain(`secret-refresh-${ANA}`);
  });

  test('stay: nothing changes, and the other sign-in is ended', async () => {
    await arrive();
    await store.getState().answerAccountChange(false);
    await still();
    expect(store.getState().accountChange).toBeNull();
    expect(loggedOut).toEqual([ANA]);
  });

  test('closing the app instead of choosing changes nothing', async () => {
    await arrive();
    await start();
    expect(store.getState().accountChange).toBeNull();
    await still();
  });

  test('switch: signed out first, and nothing is mixed', async () => {
    await arrive();
    const seen: string[] = [];
    store.subscribe((s) => seen.push(`${s.status} ${s.user?.id ?? '-'} ${s.sessionEnded}`));
    const done = store.getState().answerAccountChange(true);
    await settle();
    await done;
    // Being signed out by choice is what clears reminders and cached screens.
    expect(seen).toContain('unauthenticated - false');
    expect(store.getState()).toMatchObject({ user: { id: ANA }, accountChange: null, linkProblem: null });
    expect(stored()?.user.id).toBe(ANA);
    expect(account.accounts!.current()!.userId).toBe(ANA);
    expect(await names()).toEqual([]);
    expect(await account.accounts!.unsent()).toBe(0);
    const files = [...mockFiles.keys()].filter((f) => f.includes(current));
    // Someone with an account finds their unsent change again; the guest agreed to lose theirs.
    expect(files).toHaveLength(current === GUEST ? 0 : 1);
    if (current === GUEST) return;
    await store.getState().signOut('if-synced');
    await signedInAs(BEN);
    expect(await names()).toEqual(['Mine']);
    expect(await account.accounts!.unsent()).toBe(1);
  });

  test('switch without a connection: refused before anything is lost', async () => {
    await arrive();
    offline = true;
    const done = store.getState().answerAccountChange(true);
    await jest.advanceTimersByTimeAsync(60_000);
    await done;
    offline = false;
    await still();
    expect(store.getState().linkProblem).toBeTruthy();
  });

  test('a second link meanwhile doesn’t replace the question', async () => {
    await arrive();
    await auth.sendPasswordReset(EMAILS[ANA]!);
    await open(`meditrack://reset-password?code=${issue(ANA)}`);
    expect(store.getState()).toMatchObject({ accountChange: { email: EMAILS[ANA] }, passwordRecovery: false });
    await still();
  });
});

test('signing out forgets what was started: its link no longer signs in', async () => {
  await signedInAs(GUEST);
  await auth.linkEmail('guest@example.com', 'Fictional-1234');
  const link = `meditrack://verify-email?code=${issue(GUEST)}`;
  await store.getState().signOut('discard');
  await open(link);
  expect(store.getState().status).toBe('unauthenticated');
  expect([...mockStorage.keys()].filter((k) => /verifier|auth-flow/.test(k))).toEqual([]);
});

test('storage can’t say who is signed in: not treated as nobody', async () => {
  await signedInAs(null);
  await auth.signUpEmail({ email: EMAILS[ANA]!, password: 'Fictional-1234', homeTimezone: 'UTC', timezoneMode: 'home' });
  mockStorage.set(KEY, JSON.stringify(sessionOf(GUEST)));
  /* eslint-disable-next-line @typescript-eslint/no-require-imports -- the module of this start */
  const storage = require('../lib/session-storage');
  jest.spyOn(storage, 'readSavedSession').mockRejectedValue(new Error('storage'));
  await open(`meditrack://verify-email?code=${issue(ANA)}`);
  expect(stored()?.user.id).toBe(GUEST);
  expect(loggedOut).toEqual([ANA]);
});

test('without SHA-256 no link is asked for at all', async () => {
  await signedInAs(null);
  Object.defineProperty(globalThis, 'crypto', { value: {}, configurable: true, writable: true });
  for (const ask of [
    () => auth.sendPasswordReset('ana@example.com'),
    () => auth.resendVerification('ana@example.com'),
    () => auth.signInGoogle(),
    () => auth.signUpEmail({ email: 'ana@example.com', password: 'x', homeTimezone: 'UTC', timezoneMode: 'home' }),
  ]) {
    await expect(ask()).rejects.toThrow('Secure sign-in isn’t available');
  }
  expect(asked).toEqual([]);
});

describe('deleting the account', () => {
  const remove = async (password = '') => {
    const done = store.getState().deleteAccount(password).then(() => 'deleted', (e: { kind: string }) => e.kind);
    await settle();
    return done;
  };
  const withData = async (id: string) => {
    await signedInAs(id);
    await loaded();
    await addMedicine('Testalin');
  };
  /** No session, file or note of this account, or of an unfinished deletion. */
  const nothingLeft = (id: string) => {
    expect(store.getState()).toMatchObject({ status: 'unauthenticated', user: null, sessionEnded: false });
    expect(stored()).toBeNull();
    expect([...mockFiles.keys()].filter((f) => f.includes(id))).toEqual([]);
    expect([...mockStorage].filter((x) => x.join().includes(id) || x[0].includes('deletion'))).toEqual([]);
  };
  const allAsBefore = async (id: string) => {
    expect(store.getState()).toMatchObject({ status: 'authenticated', user: { id } });
    expect(stored()?.user.id).toBe(id);
    expect(await names()).toEqual(['Testalin']);
  };

  test('a guest: gone on the server, then on this phone', async () => {
    await withData(GUEST);
    expect(await remove()).toBe('deleted');
    expect([...deleted]).toEqual([GUEST]);
    nothingLeft(GUEST);
  });

  test('with a password: a new sign-in goes along, not the phone’s own', async () => {
    await withData(ANA);
    const own = stored()!.access_token;
    expect(await remove(PASSWORD)).toBe('deleted');
    expect(deletions).toHaveLength(1);
    expect(deletions[0]).not.toBe(own);
    nothingLeft(ANA);
    await start();
    expect(store.getState().status).toBe('unauthenticated');
  });

  test('a wrong password: nothing is asked for and nothing changes', async () => {
    await withData(ANA);
    expect(await remove('wrong')).toBe('invalid-credentials');
    expect(deletions).toEqual([]);
    await allAsBefore(ANA);
  });

  test.each([['a guest', GUEST, ''], ['with a password', ANA, PASSWORD]])('no connection, %s: nothing starts', async (_, id, password) => {
    await withData(id);
    offline = true;
    expect(await remove(password)).toBe('network');
    offline = false;
    expect(deletions).toEqual([]);
    expect([...mockStorage.keys()].filter((k) => k.includes('deletion'))).toEqual([]);
    await allAsBefore(id);
  });

  test.each([[400], [401], [403], [404]])('the server refuses with %s: all as before', async (status) => {
    await withData(ANA);
    deleteFaults = [status];
    expect(await remove(PASSWORD)).toBe('unknown');
    expect(deletions).toHaveLength(1);
    await allAsBefore(ANA);
    await start();
    await allAsBefore(ANA);
  });

  test('one lost answer is settled by asking again', async () => {
    await withData(ANA);
    deleteFaults = ['lost after'];
    expect(await remove(PASSWORD)).toBe('deleted');
    expect(new Set(deletions).size).toBe(1);
    nothingLeft(ANA);
  });

  test('no answer at all: nothing is removed, and the next try needs no password that no longer works', async () => {
    await withData(ANA);
    deleteFaults = ['lost after', 'lost before'];
    expect(await remove(PASSWORD)).toBe('network');
    await allAsBefore(ANA);
    expect(await remove(PASSWORD)).toBe('deleted');
    nothingLeft(ANA);
  });

  test.each([
    ['it was deleted: the next start removes the rest', ['lost after', 503] as const, true],
    ['it wasn’t: the next start keeps everything', ['lost before', 503] as const, false],
  ])('no answer, and the app is closed; %s', async (_, faults, gone) => {
    await withData(ANA);
    deleteFaults = [...faults];
    expect(await remove(PASSWORD)).toBe('network');
    // Without a connection it can't be told yet, so nothing is decided.
    offline = true;
    await start();
    await allAsBefore(ANA);
    offline = false;
    await start();
    if (gone) nothingLeft(ANA);
    else {
      await allAsBefore(ANA);
      expect([...mockStorage.keys()].filter((k) => k.includes('deletion'))).toEqual([]);
    }
  });

  test('closed right after the server’s answer: the next start finishes, even offline', async () => {
    await withData(GUEST);
    mockStorage.set('meditrack.account-deletion', JSON.stringify({ userId: GUEST, gone: true }));
    offline = true;
    await start();
    nothingLeft(GUEST);
  });

  test('someone else’s waiting changes on this phone stay', async () => {
    await withData(BEN);
    await store.getState().signOut('keep');
    await settle();
    await withData(ANA);
    await remove(PASSWORD);
    nothingLeft(ANA);
    await signedInAs(BEN);
    expect(await names()).toEqual(['Testalin']);
  });

  describe('someone who only uses Google', () => {
    const withGoogle = async () => {
      await withData(ANA);
      store.setState({ user: { ...store.getState().user!, app_metadata: { providers: ['google'] } } });
    };
    const page = (user: string) =>
      mockBrowser.mockImplementation(async (url: string) => {
        asked.push(Object.fromEntries(new URL(url).searchParams) as unknown as Challenge);
        const back = `meditrack://auth-callback?code=${issue(user)}`;
        mockOpen.forEach((f) => f({ url: back }));
        return { type: 'success', url: back };
      });

    test('signs in once more, and that sign-in goes along', async () => {
      await withGoogle();
      const own = stored()!.access_token;
      page(ANA);
      expect(await remove()).toBe('deleted');
      expect(deletions).toHaveLength(1);
      expect(deletions[0]).not.toBe(own);
      nothingLeft(ANA);
    });

    test('with another Google account: refused, and no offer to switch', async () => {
      await withGoogle();
      page(BEN);
      expect(await remove()).toBe('conflict');
      expect(deletions).toEqual([]);
      expect(store.getState().accountChange).toBeNull();
      await allAsBefore(ANA);
    });

    test('closing the page calls it off', async () => {
      await withGoogle();
      mockBrowser.mockResolvedValue({ type: 'dismiss' });
      expect(await remove()).toBe('cancelled');
      expect(deletions).toEqual([]);
      await allAsBefore(ANA);
    });
  });

  test('a new token arriving meanwhile doesn’t bring the data back', async () => {
    await withData(GUEST);
    // eslint-disable-next-line @typescript-eslint/no-require-imports -- from the same start
    const { auth: library } = require('../lib/supabase').getSupabaseClient();
    let renewed = false;
    duringDeletion = () => void library.refreshSession().then(() => (renewed = true));
    expect(await remove()).toBe('deleted');
    expect(renewed).toBe(true);
    nothingLeft(GUEST);
  });
});
