/**
 * Public environment validation (SECURITY.md §5).
 * Missing values are reported via `isSupabaseConfigured=false`, so that
 * `expo start` works without a backend. A release build can't lack them, or
 * have the wrong server: `build-settings.js` stops it first.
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
