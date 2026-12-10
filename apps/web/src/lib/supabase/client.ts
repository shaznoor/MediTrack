import { createClient, type SupabaseClient } from '@supabase/supabase-js';

import { getWebEnv } from '../env';

/**
 * Browser Supabase client (anon/publishable key only — RLS enforces access).
 * Returns null until env is configured (Phase 2 wiring).
 */
let browserClient: SupabaseClient | null = null;

export function createBrowserClient(): SupabaseClient | null {
  if (browserClient) return browserClient;
  const env = getWebEnv();
  if (!env.isSupabaseConfigured) return null;
  browserClient = createClient(env.supabaseUrl, env.supabaseAnonKey);
  return browserClient;
}
