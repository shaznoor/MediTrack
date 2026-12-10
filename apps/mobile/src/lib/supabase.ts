import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import * as SecureStore from 'expo-secure-store';
import { Platform } from 'react-native';

import { getPublicEnv } from './env';
import { logger } from './logger';

/**
 * Supabase client factory (Phase 1: configuration only — no auth/data calls
 * are wired until Phase 2). Refresh tokens live exclusively in SecureStore
 * on native (SECURITY.md §2); the anon/publishable key is safe to ship only
 * because Postgres RLS enforces owner isolation. The service-role key must
 * never be imported here.
 */
const secureStoreAdapter = {
  getItem: (key: string) => SecureStore.getItemAsync(key),
  setItem: (key: string, value: string) =>
    SecureStore.setItemAsync(key, value, {
      keychainAccessible: SecureStore.AFTER_FIRST_UNLOCK,
    }),
  removeItem: (key: string) => SecureStore.deleteItemAsync(key),
};

let client: SupabaseClient | null = null;

export function getSupabaseClient(): SupabaseClient | null {
  if (client) return client;
  const env = getPublicEnv();
  if (!env.isSupabaseConfigured) {
    logger.warn('supabase_not_configured');
    return null;
  }
  client = createClient(env.supabaseUrl, env.supabaseAnonKey, {
    auth: {
      storage: Platform.OS === 'web' ? undefined : secureStoreAdapter,
      autoRefreshToken: true,
      persistSession: true,
      detectSessionInUrl: false,
    },
  });
  return client;
}
