import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import { Platform } from 'react-native';

import { getPublicEnv } from './env';
import { limitedFetch } from './limited-fetch';
import { logger } from './logger';
import { sessionKey, sessionStorage } from './session-storage';
import { ensureWebCrypto } from './web-crypto';

/**
 * Supabase client factory (Phase 1: configuration only — no auth/data calls
 * are wired until Phase 2). Refresh tokens live exclusively in SecureStore
 * on native (SECURITY.md §2); the anon/publishable key is safe to ship only
 * because Postgres RLS enforces owner isolation. The service-role key must
 * never be imported here.
 */
let client: SupabaseClient | null = null;

export function getSupabaseClient(): SupabaseClient | null {
  if (client) return client;
  const env = getPublicEnv();
  if (!env.isSupabaseConfigured) {
    logger.warn('supabase_not_configured');
    return null;
  }
  ensureWebCrypto();
  client = createClient(env.supabaseUrl, env.supabaseAnonKey, {
    auth: {
      storage: Platform.OS === 'web' ? undefined : sessionStorage,
      storageKey: sessionKey(env.supabaseUrl),
      // Links bring back a one-time code, never tokens (SECURITY.md §2.1).
      flowType: 'pkce',
      autoRefreshToken: true,
      persistSession: true,
      detectSessionInUrl: false,
    },
    global: { fetch: limitedFetch() },
  });
  return client;
}

/**
 * A client that lives in memory only and can't touch the phone's own session:
 * for finding out whose sign-in a link completes, and for ending a session that
 * was replaced. `verifier` is the stored secret exactly as the library wrote it.
 */
export function createSeparateClient(verifier?: string): SupabaseClient {
  const env = getPublicEnv();
  const storageKey = 'separate';
  const memory = new Map(verifier ? [[`${storageKey}-code-verifier`, verifier]] : []);
  return createClient(env.supabaseUrl, env.supabaseAnonKey, {
    auth: {
      storage: {
        getItem: (k) => memory.get(k) ?? null,
        setItem: (k, v) => void memory.set(k, v),
        removeItem: (k) => void memory.delete(k),
      },
      storageKey,
      flowType: 'pkce',
      autoRefreshToken: false,
      persistSession: true,
      detectSessionInUrl: false,
    },
    global: { fetch: limitedFetch() },
  });
}
