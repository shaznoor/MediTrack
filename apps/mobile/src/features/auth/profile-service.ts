import type { User } from '@supabase/supabase-js';

import type { UserProfile } from '@meditrack/types';

import { profileFromRow, type ProfileRow } from '../../data/local/profile';
import { getSupabaseClient } from '../../lib/supabase';
import { AuthServiceError } from './auth-service';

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
    return data ? profileFromRow(data) : null;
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
    if (data) return profileFromRow(data);
    const retry = await this.fetchProfile(user.id);
    if (!retry) throw new Error('profile_missing');
    return retry;
  },

  /**
   * Keeps the sign-in account's display name in step with the profile. Like
   * before, an error the server returns is not raised.
   */
  async setSignInName(displayName: string): Promise<void> {
    await getSupabaseClient()?.auth.updateUser({ data: { display_name: displayName } });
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
      throw new AuthServiceError(
        'stale',
        'Your profile was changed on another device. It now shows the latest version.',
      );
    }
    return profileFromRow(data);
  },
};
