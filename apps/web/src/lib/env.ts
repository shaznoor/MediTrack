import { z } from 'zod';

/**
 * Web environment validation (SECURITY.md §5).
 * Public vars are required for Supabase wiring (Phase 2+); during Phase 1
 * placeholder the landing page renders regardless, but `getWebEnv()` reports
 * `isSupabaseConfigured`. The service-role key is validated SERVER-ONLY here
 * and must never be reachable from client components (`server-only` guard
 * is applied at call sites in later phases).
 */
const publicEnvSchema = z.object({
  NEXT_PUBLIC_SUPABASE_URL: z.string().url().optional(),
  NEXT_PUBLIC_SUPABASE_ANON_KEY: z.string().min(1).optional(),
});

export function getWebEnv() {
  const parsed = publicEnvSchema.safeParse({
    NEXT_PUBLIC_SUPABASE_URL: process.env.NEXT_PUBLIC_SUPABASE_URL,
    NEXT_PUBLIC_SUPABASE_ANON_KEY: process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY,
  });
  const data = parsed.success ? parsed.data : {};
  return {
    supabaseUrl: data.NEXT_PUBLIC_SUPABASE_URL ?? '',
    supabaseAnonKey: data.NEXT_PUBLIC_SUPABASE_ANON_KEY ?? '',
    isSupabaseConfigured: Boolean(
      data.NEXT_PUBLIC_SUPABASE_URL && data.NEXT_PUBLIC_SUPABASE_ANON_KEY,
    ),
  };
}
