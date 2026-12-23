/* eslint-disable no-console -- CLI test script: stdout is its report. */
/**
 * Phase 2 auth-utils verification: transpiles src/features/auth/auth-utils.ts
 * with the project TypeScript compiler and checks route-gate decisions,
 * error mapping, and which sign-in links are accepted.
 * Run: node scripts/tests/verify-auth-utils.mjs (from apps/mobile).
 */
import { readFileSync, writeFileSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import ts from 'typescript';

const here = dirname(fileURLToPath(import.meta.url));
const srcPath = join(here, '../../src/features/auth/auth-utils.ts');
const source = readFileSync(srcPath, 'utf8');
const transpiled = ts.transpileModule(source, {
  compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 },
}).outputText;
const tmp = mkdtempSync(join(tmpdir(), 'mt-auth-'));
const outPath = join(tmp, 'auth-utils.mjs');
writeFileSync(outPath, transpiled);
const mod = await import(pathToFileURL(outPath).href);

let failures = 0;
function check(label, actual, expected) {
  const ok = JSON.stringify(actual) === JSON.stringify(expected);
  console.log(
    `${ok ? 'PASS' : 'FAIL'} ${label}: ${JSON.stringify(actual)}${ok ? '' : ` (expected ${JSON.stringify(expected)})`}`,
  );
  if (!ok) failures++;
}

const base = {
  status: 'unauthenticated',
  isAnonymous: false,
  emailConfirmed: false,
  profileLoaded: false,
  onboardingCompleted: false,
  passwordRecovery: false,
  segmentPath: 'index',
};

// Route gate
check('loading stays', mod.resolveAuthRoute({ ...base, status: 'loading' }), null);
check('unauth splash -> welcome', mod.resolveAuthRoute(base), '/welcome');
check(
  'unauth on login stays',
  mod.resolveAuthRoute({ ...base, segmentPath: '(auth)/login' }),
  null,
);
check(
  'unauth on tabs -> welcome',
  mod.resolveAuthRoute({ ...base, segmentPath: '(tabs)/history' }),
  '/welcome',
);
check(
  'unconfigured on tabs -> welcome',
  mod.resolveAuthRoute({ ...base, status: 'unconfigured', segmentPath: '(tabs)' }),
  '/welcome',
);
const authed = {
  ...base,
  status: 'authenticated',
  emailConfirmed: true,
  profileLoaded: true,
  onboardingCompleted: true,
};
check(
  'authed onboarded on welcome -> tabs',
  mod.resolveAuthRoute({ ...authed, segmentPath: 'welcome' }),
  '/(tabs)',
);
check(
  'authed onboarded in tabs stays',
  mod.resolveAuthRoute({ ...authed, segmentPath: '(tabs)/index' }),
  null,
);
for (const screen of ['medication/[id]', 'conflict/[entity]/[id]', 'dose/[id]', 'settings', 'profile/name', 'profile/timezone', 'profile/delete']) {
  check(`authed onboarded on ${screen} stays`, mod.resolveAuthRoute({ ...authed, segmentPath: screen }), null);
}
check('authed onboarded elsewhere -> tabs', mod.resolveAuthRoute({ ...authed, segmentPath: 'unknown' }), '/(tabs)');
check(
  'authed not onboarded -> onboarding',
  mod.resolveAuthRoute({ ...authed, onboardingCompleted: false, segmentPath: 'welcome' }),
  '/onboarding',
);
check(
  'authed not onboarded on onboarding stays',
  mod.resolveAuthRoute({ ...authed, onboardingCompleted: false, segmentPath: 'onboarding' }),
  null,
);
check(
  'unconfirmed email -> verify',
  mod.resolveAuthRoute({ ...authed, emailConfirmed: false, segmentPath: '(tabs)' }),
  '/(auth)/verify-email',
);
check(
  'recovery -> reset',
  mod.resolveAuthRoute({ ...authed, passwordRecovery: true, segmentPath: '(tabs)' }),
  '/(auth)/reset-password',
);
check(
  'anonymous unconfirmed treated onboarded path',
  mod.resolveAuthRoute({
    ...authed,
    isAnonymous: true,
    emailConfirmed: false,
    segmentPath: 'welcome',
  }),
  '/(tabs)',
);

// Error mapping (user-safe, no raw echo)
check(
  'invalid creds kind',
  mod.mapAuthError({ message: 'Invalid login credentials' }).kind,
  'invalid-credentials',
);
check('conflict kind', mod.mapAuthError({ message: 'User already registered' }).kind, 'conflict');
check(
  'unconfirmed kind',
  mod.mapAuthError({ message: 'Email not confirmed' }).kind,
  'email-not-confirmed',
);
check('network kind', mod.mapAuthError({ message: 'Network request failed' }).kind, 'network');
check(
  'unknown does not echo raw',
  mod.mapAuthError({ message: 'weird-secret-detail xyz' }).message.includes('xyz'),
  false,
);

// Links that may complete a sign-in: only our own addresses, only one code, never tokens
const uriOf = (path) => `meditrack://${path}`;
const read = (url) => mod.readAuthCallback(url, uriOf);
const refused = (reason) => ({ is: 'refused', reason });
const CODE = '34e770dd-9ff9-416c-87fa-43b31d7ef225';
for (const path of ['auth-callback', 'verify-email', 'reset-password']) {
  check(`code at ${path}`, read(`meditrack://${path}?code=${CODE}`), { is: 'code', path, code: CODE });
}
check('trailing slash', read(`meditrack://auth-callback/?code=${CODE}#`).is, 'code');
check('Expo Go address', mod.readAuthCallback(`exp://10.0.0.1:8081/--/verify-email?code=${CODE}`, (p) => `exp://10.0.0.1:8081/--/${p}`).is, 'code');
check(
  'tokens (once accepted here) are refused',
  read('meditrack://reset-password#access_token=AT&refresh_token=RT&type=recovery'),
  refused('raw_tokens'),
);
for (const url of [
  'meditrack://verify-email#access_token=AT',
  'meditrack://auth-callback?refresh_token=RT',
  `meditrack://auth-callback?code=${CODE}#ACCESS_TOKEN=AT`,
  'meditrack://auth-callback?a=1#provider_token=PT',
  'meditrack://settings?access%5Ftoken=AT',
]) {
  check(`tokens refused: ${url}`, read(url), refused('raw_tokens'));
}
for (const url of [
  `meditrack://settings?code=${CODE}`,
  `meditrack://auth-callback/extra?code=${CODE}`,
  `meditrack://auth-callback.evil?code=${CODE}`,
  `https://auth-callback?code=${CODE}`,
  `meditrack:///auth-callback?code=${CODE}`,
]) {
  check(`unknown address: ${url}`, read(url), refused('unknown_path'));
}
for (const rest of ['', '?code=', '?code=short', `?code=${CODE}&code=${CODE}`, `?code=${CODE}#code=${CODE}`, '?code=has%20space1', `?code=${'x'.repeat(200)}`]) {
  check(`incomplete: ${rest.slice(0, 30)}`, read(`meditrack://verify-email${rest}`), refused('incomplete'));
}
check('an ordinary link isn’t ours', read('meditrack://medication/1?x=2'), { is: 'other' });
check('garbage url safe', read('::not a url::'), { is: 'other' });
check(
  'error in the link',
  read('meditrack://auth-callback#error=access_denied&error_code=otp_expired&error_description=nope'),
  { is: 'failed', path: 'auth-callback', code: 'otp_expired' },
);
check('identity in use', mod.callbackErrorKind('identity_already_exists'), 'conflict');
check('declined', mod.callbackErrorKind('access_denied'), 'cancelled');
check('expired', mod.callbackErrorKind('otp_expired'), 'link');

check(
  'isEmailUnconfirmed pending',
  mod.isEmailUnconfirmed({ email: 'a@b.c', email_confirmed_at: null }),
  true,
);
check(
  'isEmailUnconfirmed confirmed',
  mod.isEmailUnconfirmed({ email: 'a@b.c', email_confirmed_at: '2026-01-01' }),
  false,
);
check(
  'isEmailUnconfirmed anonymous',
  mod.isEmailUnconfirmed({ email: null, is_anonymous: true }),
  false,
);

// Segment paths as the gate actually builds them (useSegments keeps groups).
check('segments (auth)/login', mod.segmentsToPath(['(auth)', 'login']), '(auth)/login');
check('segments root splash', mod.segmentsToPath([]), '');
check(
  'unauth on real login segments stays',
  mod.resolveAuthRoute({ ...base, segmentPath: mod.segmentsToPath(['(auth)', 'login']) }),
  null,
);
check(
  'unauth on real verify-email segments stays',
  mod.resolveAuthRoute({ ...base, segmentPath: mod.segmentsToPath(['(auth)', 'verify-email']) }),
  null,
);
check(
  'authed on settings stays',
  mod.resolveAuthRoute({ ...authed, segmentPath: mod.segmentsToPath(['settings']) }),
  null,
);
check(
  'authed on a conflict stays',
  mod.resolveAuthRoute({ ...authed, segmentPath: mod.segmentsToPath(['conflict', '[entity]', '[id]']) }),
  null,
);
check(
  'signed out on settings -> welcome',
  mod.resolveAuthRoute({ ...base, segmentPath: mod.segmentsToPath(['settings']) }),
  '/welcome',
);
check(
  'authed on real tabs home stays',
  mod.resolveAuthRoute({ ...authed, segmentPath: mod.segmentsToPath(['(tabs)']) }),
  null,
);
// Phase 3: medication screens sit outside the tabs and must not bounce.
for (const segments of [['medication', 'new'], ['medication', '[id]'], ['medication', 'edit', '[id]']]) {
  const segmentPath = mod.segmentsToPath(segments);
  check(`authed on ${segmentPath} stays`, mod.resolveAuthRoute({ ...authed, segmentPath }), null);
  check(`signed out on ${segmentPath} -> welcome`, mod.resolveAuthRoute({ ...base, segmentPath }), '/welcome');
}
// Regression guard: group-stripped pathname form (the old bug) would bounce.
check(
  'group-stripped "login" is NOT treated as auth group',
  mod.resolveAuthRoute({ ...base, segmentPath: 'login' }),
  '/welcome',
);

console.log(failures === 0 ? '\nALL CHECKS PASSED' : `\n${failures} CHECK(S) FAILED`);
process.exit(failures === 0 ? 0 : 1);
