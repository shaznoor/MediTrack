-- MediTrack — Phase 2: harden profiles privileges.
-- Supabase default privileges grant `authenticated` table-level ALL on new
-- public tables, which would bypass the column-level grants from
-- 20261210120000_profiles_auth (an owner could insert/update app_role).
-- Revoke table-level privileges and re-grant the minimum explicitly.

revoke all on public.profiles from authenticated, anon, public;

grant select on public.profiles to authenticated;
grant insert (
  id, display_name, avatar_url, home_timezone, timezone_mode, locale,
  show_med_name_on_notifications, grace_window_minutes,
  onboarding_completed_at, version
) on public.profiles to authenticated;
grant update (
  display_name, avatar_url, home_timezone, timezone_mode, locale,
  show_med_name_on_notifications, grace_window_minutes,
  onboarding_completed_at, version
) on public.profiles to authenticated;
-- No DELETE grant (account deletion is server-side only, Phase 4).
