-- MediTrack — Phase 2: profiles table, signup trigger, RLS.
-- Design: docs/DATABASE_SCHEMA.md §2.1 + §4 (with Phase 2 amendment:
-- onboarding_completed_at gate column; own-row INSERT policy added so the
-- client-side ensureProfile fallback can insert only its own profile if
-- the trigger row is missing).

create extension if not exists pgcrypto;

-- ---------------------------------------------------------------------------
-- profiles
-- ---------------------------------------------------------------------------
create table if not exists public.profiles (
  id uuid primary key references auth.users (id) on delete cascade,
  display_name text check (display_name is null or char_length(display_name) between 1 and 80),
  avatar_url text,
  home_timezone text not null default 'UTC',
  timezone_mode text not null default 'home'
    check (timezone_mode in ('home', 'device')),
  locale text not null default 'en',
  show_med_name_on_notifications boolean not null default false,
  grace_window_minutes integer not null default 120
    check (grace_window_minutes between 1 and 1440),
  app_role text not null default 'user'
    check (app_role in ('user', 'admin')),
  onboarding_completed_at timestamptz,
  version integer not null default 1,
  deleted_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

comment on column public.profiles.onboarding_completed_at is
  'Phase 2 route gate: null until onboarding preferences are saved.';

create or replace function public.touch_updated_at()
 returns trigger
 language plpgsql
as $$
begin
  new.updated_at = now();
  return new;
end;
$$;

drop trigger if exists profiles_touch_updated_at on public.profiles;
create trigger profiles_touch_updated_at
  before update on public.profiles
  for each row execute function public.touch_updated_at();

-- ---------------------------------------------------------------------------
-- Signup trigger: one profile per auth.users row (email, OAuth, anonymous).
-- Metadata keys written by the app: display_name, home_timezone, timezone_mode.
-- ---------------------------------------------------------------------------
create or replace function public.handle_new_user()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_display_name text := null;
  v_home_timezone text := 'UTC';
  v_timezone_mode text := 'home';
begin
  v_display_name := coalesce(
    nullif(new.raw_user_meta_data ->> 'display_name', ''),
    nullif(new.raw_user_meta_data ->> 'full_name', ''),
    nullif(new.raw_user_meta_data ->> 'name', '')
  );
  if nullif(new.raw_user_meta_data ->> 'home_timezone', '') is not null then
    v_home_timezone := new.raw_user_meta_data ->> 'home_timezone';
  end if;
  if new.raw_user_meta_data ->> 'timezone_mode' = 'device' then
    v_timezone_mode := 'device';
  end if;

  insert into public.profiles (id, display_name, home_timezone, timezone_mode)
  values (new.id, v_display_name, v_home_timezone, v_timezone_mode)
  on conflict (id) do nothing;

  return new;
end;
$$;

drop trigger if exists on_auth_user_created on auth.users;
create trigger on_auth_user_created
  after insert on auth.users
  for each row execute function public.handle_new_user();

-- ---------------------------------------------------------------------------
-- Row Level Security: owner-only access (docs/DATABASE_SCHEMA.md §4).
-- ---------------------------------------------------------------------------
alter table public.profiles enable row level security;

drop policy if exists profiles_select_own on public.profiles;
create policy profiles_select_own
  on public.profiles for select
  to authenticated
  using (id = (select auth.uid()));

drop policy if exists profiles_insert_own on public.profiles;
create policy profiles_insert_own
  on public.profiles for insert
  to authenticated
  with check (id = (select auth.uid()));

drop policy if exists profiles_update_own on public.profiles;
create policy profiles_update_own
  on public.profiles for update
  to authenticated
  using (id = (select auth.uid()))
  with check (id = (select auth.uid()));

-- No DELETE policy: account deletion runs server-side only (Phase 4).

revoke all on public.profiles from anon;
grant select on public.profiles to authenticated;
-- Column-level grants: clients can never write app_role (admin is granted
-- server-side only, SECURITY.md §3) or the audit timestamps.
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
