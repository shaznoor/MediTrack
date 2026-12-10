/**
 * Public environment validation (SECURITY.md §5).
 * Phase 1 note: placeholder screens run without a backend, so missing values
 * are reported via `isSupabaseConfigured=false` instead of crashing. When
 * Supabase auth/data wiring lands (Phase 2), startup must fail fast in
 * production builds if these are absent — see docs/PHASE_1_REPORT.md.
 */
export interface PublicEnv {
  supabaseUrl: string;
  supabaseAnonKey: string;
  isSupabaseConfigured: boolean;
}

export function getPublicEnv(): PublicEnv {
  const supabaseUrl = process.env.EXPO_PUBLIC_SUPABASE_URL ?? '';
  const supabaseAnonKey = process.env.EXPO_PUBLIC_SUPABASE_ANON_KEY ?? '';
  return {
    supabaseUrl,
    supabaseAnonKey,
    isSupabaseConfigured: supabaseUrl.length > 0 && supabaseAnonKey.length > 0,
  };
}
