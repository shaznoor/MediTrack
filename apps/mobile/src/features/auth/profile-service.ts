import type { User } from '@supabase/supabase-js';

import type { UserProfile } from '@meditrack/types';

import { getSupabaseClient } from '../../lib/supabase';
import { AuthServiceError } from './auth-service';

interface ProfileRow {
  id: string;
  display_name: string | null;
  avatar_url: string | null;
  home_timezone: string;
  timezone_mode: 'home' | 'device';
  locale: string;
  show_med_name_on_notifications: boolean;
  grace_window_minutes: number;
  app_role: 'user' | 'admin';
  onboarding_completed_at: string | null;
  version: number;
  deleted_at: string | null;
  created_at: string;
  updated_at: string;
}

function rowToProfile(row: ProfileRow): UserProfile {
  return {
    id: row.id,
    displayName: row.display_name,
    avatarUrl: row.avatar_url,
    homeTimezone: row.home_timezone,
    timezoneMode: row.timezone_mode,
    locale: row.locale,
    showMedNameOnNotifications: row.show_med_name_on_notifications,
    graceWindowMinutes: row.grace_window_minutes,
    appRole: row.app_role,
    onboardingCompletedAt: row.onboarding_completed_at,
    version: row.version,
    deletedAt: row.deleted_at,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function requireClient() {
  const client = getSupabaseClient();
  if (!client) throw new AuthServiceError('not-configured', 'Backend is not configured for this build.');
  return client;
}

/**
 * Profile access (Phase 2). The `handle_new_user` DB trigger normally creates
 * the row at signup; `ensureProfile` is the race-safe fallback (insert, then
 * re-read on conflict) so first-launch gating never deadlocks.
 */
export const profileService = {
  async fetchProfile(userId: string): Promise<UserProfile | null> {
    const client = requireClient();
    const { data, error } = await client
      .from('profiles')
      .select('*')
      .eq('id', userId)
      .maybeSingle<ProfileRow>();
    if (error) throw error;
    return data ? rowToProfile(data) : null;
  },

  async ensureProfile(user: User, homeTimezone: string): Promise<UserProfile> {
    const existing = await this.fetchProfile(user.id);
    if (existing) return existing;
    const client = requireClient();
    const meta = (user.user_metadata ?? {}) as Record<string, unknown>;
    const str = (v: unknown) => (typeof v === 'string' && v.length > 0 ? v : null);
    const { data, error } = await client
      .from('profiles')
      .upsert(
        {
          id: user.id,
          display_name: str(meta.display_name) ?? str(meta.full_name) ?? str(meta.name),
          home_timezone: str(meta.home_timezone) ?? homeTimezone,
          timezone_mode: meta.timezone_mode === 'device' ? 'device' : 'home',
          locale: 'en',
        },
        { onConflict: 'id', ignoreDuplicates: true },
      )
      .select('*')
      .maybeSingle<ProfileRow>();
    if (error) throw error;
    if (data) return rowToProfile(data);
    const retry = await this.fetchProfile(user.id);
    if (!retry) throw new Error('profile_missing');
    return retry;
  },

  /** Version-checked update (optimistic concurrency, ARCHITECTURE §5.2). */
  async updateProfile(
    userId: string,
    expectedVersion: number,
    patch: Partial<{
      displayName: string | null;
      homeTimezone: string;
      timezoneMode: 'home' | 'device';
      locale: string;
      showMedNameOnNotifications: boolean;
      markOnboarded: boolean;
    }>,
  ): Promise<UserProfile> {
    const client = requireClient();
    const dbPatch: Record<string, unknown> = { version: expectedVersion + 1 };
    if (patch.displayName !== undefined) dbPatch.display_name = patch.displayName;
    if (patch.homeTimezone !== undefined) dbPatch.home_timezone = patch.homeTimezone;
    if (patch.timezoneMode !== undefined) dbPatch.timezone_mode = patch.timezoneMode;
    if (patch.locale !== undefined) dbPatch.locale = patch.locale;
    if (patch.showMedNameOnNotifications !== undefined) {
      dbPatch.show_med_name_on_notifications = patch.showMedNameOnNotifications;
    }
    if (patch.markOnboarded) dbPatch.onboarding_completed_at = new Date().toISOString();
    const { data, error } = await client
      .from('profiles')
      .update(dbPatch)
      .eq('id', userId)
      .eq('version', expectedVersion)
      .is('deleted_at', null)
      .select('*')
      .maybeSingle<ProfileRow>();
    if (error) throw error;
    if (!data) {
      throw new AuthServiceError('conflict', 'Your profile was changed elsewhere. Pull to refresh and try again.');
    }
    return rowToProfile(data);
  },
};
