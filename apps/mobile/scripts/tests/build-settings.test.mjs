/** Which server a build may use. Made-up addresses and keys only. */
import assert from 'node:assert/strict';
import { Buffer } from 'node:buffer';
import { readFileSync } from 'node:fs';
import test from 'node:test';

import settings from '../../build-settings.js';

const { checkBuildSettings, problemsWith } = settings;
const PROD = 'prodprodprod.supabase.co';
const DEV = 'https://devdevdev.supabase.co';
const jwt = (role) => `x.${Buffer.from(JSON.stringify({ role })).toString('base64url')}.y`;
const env = (o) => ({
  NODE_ENV: 'production',
  EXPO_PUBLIC_SUPABASE_URL: DEV,
  EXPO_PUBLIC_SUPABASE_ANON_KEY: 'sb_publishable_fictional',
  ...o,
});
const check = (o, productionHost = PROD) => problemsWith(env(o), { productionHost }).join(' ');
const production = { APP_ENV: 'production', EXPO_PUBLIC_SUPABASE_URL: `https://${PROD}` };

test('right settings pass', () => {
  assert.equal(check(production), '');
  assert.equal(check({ ...production, EXPO_PUBLIC_SUPABASE_ANON_KEY: jwt('anon') }), '');
  for (const APP_ENV of ['development', 'preview', undefined]) assert.equal(check({ APP_ENV }), '');
});

test('a production build only takes the production server', () => {
  for (const url of [DEV, `https://${PROD}.example.com`, `https://x.${PROD}`, `https://${PROD}:8443`, `https://${PROD}@evil.example`]) {
    assert.match(check({ ...production, EXPO_PUBLIC_SUPABASE_URL: url }), /must use the production server/, url);
  }
  assert.match(check({ ...production, EXPO_PUBLIC_SUPABASE_URL: `http://${PROD}` }), /https/);
  assert.match(check({ ...production, EXPO_PUBLIC_SUPABASE_URL: 'http://localhost:54321' }), /https/);
});

test('no other build takes the production server', () => {
  for (const APP_ENV of ['development', 'preview', undefined]) {
    assert.match(check({ ...production, APP_ENV }), /Only a production build/);
  }
});

test('while there is no production server, every production build is refused', () => {
  for (const url of [DEV, `https://${PROD}`]) {
    assert.match(check({ ...production, EXPO_PUBLIC_SUPABASE_URL: url }, null), /no production server yet/);
  }
  assert.equal(check({}, null), '');
});

test('missing or placeholder settings stop every release build', () => {
  const example = Object.fromEntries(
    readFileSync(new URL('../../.env.example', import.meta.url), 'utf8').matchAll(/^(EXPO_PUBLIC_\w+)=(.*?)\r?$/gm).map((m) => [m[1], m[2]]),
  );
  for (const APP_ENV of ['development', 'preview', 'production', undefined]) {
    for (const o of [example, { EXPO_PUBLIC_SUPABASE_URL: undefined, EXPO_PUBLIC_SUPABASE_ANON_KEY: undefined }]) {
      const found = check({ APP_ENV, ...o });
      assert.match(found, /ANON_KEY is missing/);
      assert.match(found, /URL is missing/);
    }
  }
  assert.match(check({ EXPO_PUBLIC_SUPABASE_URL: 'devdevdev' }), /URL is missing/);
});

test('an unknown target, or none on EAS, is refused', () => {
  assert.match(check({ APP_ENV: 'prod' }), /APP_ENV must be/);
  assert.match(check({ EAS_BUILD: 'true' }), /APP_ENV must be/);
});

test('http is for a server on this network only', () => {
  assert.equal(check({ EXPO_PUBLIC_SUPABASE_URL: 'http://192.168.1.20:54321' }), '');
  assert.match(check({ EXPO_PUBLIC_SUPABASE_URL: 'http://devdevdev.supabase.co' }), /https/);
});

test('a secret key is refused, also with `expo start`', () => {
  for (const NODE_ENV of ['production', 'development']) {
    for (const key of ['sb_secret_fictional', jwt('service_role')]) {
      assert.match(check({ NODE_ENV, EXPO_PUBLIC_SUPABASE_ANON_KEY: key }), /secret key/);
    }
  }
});

test('`expo start` works without a server', () => {
  assert.deepEqual(problemsWith({ NODE_ENV: 'development' }), []);
});

test('the message names the settings, not their values', () => {
  const bad = env({ APP_ENV: 'production', EXPO_PUBLIC_SUPABASE_ANON_KEY: 'sb_secret_fictional' });
  assert.throws(() => checkBuildSettings(bad), (e) => /Build stopped \(production\)/.test(e.message) && !/fictional|devdevdev/.test(e.message));
  assert.throws(() => checkBuildSettings({ ...bad, EXPO_PUBLIC_SUPABASE_ANON_KEY: 'k' }), (e) => !/devdevdev/.test(e.message));
});

test('every profile in eas.json names its target and its settings', () => {
  const { build } = JSON.parse(readFileSync(new URL('../../eas.json', import.meta.url), 'utf8'));
  for (const [name, profile] of Object.entries(build)) {
    assert.equal(profile.env?.APP_ENV, name);
    assert.equal(profile.environment, name);
    assert.equal(profile.channel, name);
  }
});
