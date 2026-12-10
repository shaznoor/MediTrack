import { createClient, type SupabaseClient } from '@supabase/supabase-js';

import { getWebEnv } from '../env';

/**
 * Server Supabase client factory (Server Components / Route Handlers).
 * Phase 1: anon-key client only, created per-request when env is present.
 * A service-role client is intentionally NOT provided in Phase 1 — it may
 * only be added server-side with the Phase 4 admin/deletion routes and
 * must never be imported by client components (SECURITY.md §3).
 */
export function createServerClient(): SupabaseClient | null {
  const env = getWebEnv();
  if (!env.isSupabaseConfigured) return null;
  return createClient(env.supabaseUrl, env.supabaseAnonKey, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
}
