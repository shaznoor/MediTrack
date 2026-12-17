/** The signed-in person's profile as last seen, so the app can start without a connection. Read-only offline. */
import type { UserProfile, UUID } from '@meditrack/types';

import type { LocalDatabase, Writer } from './database';

/** A row as the API returns it. */
export interface ProfileRow {
  id: UUID;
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

export const profileFromRow = (row: ProfileRow): UserProfile => ({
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
});

export const readProfile = (db: LocalDatabase): Promise<UserProfile | null> =>
  db.read(async (r) => {
    const row = await r.get<
      Omit<ProfileRow, 'id' | 'show_med_name_on_notifications'> & {
        show_med_name_on_notifications: 0 | 1;
      }
    >('SELECT * FROM profile');
    return (
      row &&
      profileFromRow({
        ...row,
        id: db.ownerId,
        show_med_name_on_notifications: row.show_med_name_on_notifications === 1,
      })
    );
  });

/** An older copy, from an answer that was overtaken, never replaces a newer one. */
export async function writeProfile(w: Writer, p: UserProfile): Promise<void> {
  const values = {
    owner_id: p.id,
    display_name: p.displayName,
    avatar_url: p.avatarUrl,
    home_timezone: p.homeTimezone,
    timezone_mode: p.timezoneMode,
    locale: p.locale,
    show_med_name_on_notifications: p.showMedNameOnNotifications ? 1 : 0,
    grace_window_minutes: p.graceWindowMinutes,
    app_role: p.appRole,
    onboarding_completed_at: p.onboardingCompletedAt,
    version: p.version,
    deleted_at: p.deletedAt,
    created_at: p.createdAt,
    updated_at: p.updatedAt,
  };
  const names = Object.keys(values);
  await w.run(
    `INSERT INTO profile (${names.join(', ')}) VALUES (${names.map(() => '?').join(', ')})
     ON CONFLICT (owner_id) DO UPDATE SET ${names.map((n) => `${n} = excluded.${n}`).join(', ')}
     WHERE excluded.version >= profile.version`,
    ...Object.values(values),
  );
}
