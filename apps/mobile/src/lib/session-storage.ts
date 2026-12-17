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

/** Set while the server, not the user, has ended the session. Holds nothing about the account. */
const ENDED_KEY = 'meditrack.session-ended';

export const wasSessionEnded = async () => (await storage().getItem(ENDED_KEY)) !== null;
export async function rememberSessionEnded(ended: boolean): Promise<void> {
  if (ended) await storage().setItem(ENDED_KEY, '1');
  else await storage().removeItem(ENDED_KEY);
}
