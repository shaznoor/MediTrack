import type { Session } from '@supabase/supabase-js';
import * as SecureStore from 'expo-secure-store';
import { Platform } from 'react-native';

import { getPublicEnv } from './env';

/** Where the sign-in library keeps its tokens: SecureStore only on phones (SECURITY.md §2). */
export const sessionStorage = {
  getItem: (key: string) => SecureStore.getItemAsync(key),
  setItem: (key: string, value: string) =>
    SecureStore.setItemAsync(key, value, {
      keychainAccessible: SecureStore.AFTER_FIRST_UNLOCK,
    }),
  removeItem: (key: string) => SecureStore.deleteItemAsync(key),
};

const storage = () => (Platform.OS === 'web' ? globalThis.localStorage : sessionStorage);

/** The library's own default name, spelled out so the saved session can be read without the network. */
export const sessionKey = (supabaseUrl: string) =>
  `sb-${new URL(supabaseUrl).hostname.split('.')[0]}-auth-token`;

/**
 * The session saved on this phone, or null if there is none. Its token may have
 * expired. Throws if storage can't be read: that is not the same as none.
 */
export async function readSavedSession(): Promise<Session | null> {
  const raw = await storage().getItem(sessionKey(getPublicEnv().supabaseUrl));
  if (!raw) return null;
  try {
    const s = JSON.parse(raw) as Partial<Session> | null;
    return s?.access_token && s.refresh_token && s.user?.id ? (s as Session) : null;
  } catch {
    return null;
  }
}

/** Only for when the library can't do it: the account no longer exists. */
export const forgetSavedSession = async () =>
  storage().removeItem(sessionKey(getPublicEnv().supabaseUrl));

/**
 * Small notes that outlive the app, in the same secure storage. Never tokens,
 * emails or anything medical. The one secret is a sign-in's PKCE verifier.
 */
export const notes = {
  get: async (key: string) => storage().getItem(key),
  set: async (key: string, value: string | null) =>
    value === null ? storage().removeItem(key) : storage().setItem(key, value),
};

/**
 * Set while the server, not the user, has ended the session. For a guest it
 * holds the account's id, because a guest can't sign in again: this is the only
 * way back to the data on this phone.
 */
const ENDED_KEY = 'meditrack.session-ended';

export const endedSession = () => notes.get(ENDED_KEY);
export const rememberSessionEnded = (ended: { guestId: string | null } | null) =>
  notes.set(ENDED_KEY, ended && (ended.guestId ?? '1'));
