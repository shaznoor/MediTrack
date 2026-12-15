-- MediTrack — Phase 3: medications (medicine management).
-- Design: docs/DATABASE_SCHEMA.md §2.2 + §4, including the Phase 3 amendments:
--   * `route` added, `form` gains 'cream';
--   * `form` and `start_date` are nullable (never assume them);
--   * refill columns (quantity_remaining, refill_threshold, last_refilled_at)
--     are NOT created here — inventory is a later phase and is additive.
-- Schedules, reminder times and recurrence never belong in this table.

create table public.medications (
  id uuid primary key default gen_random_uuid(),
  -- Owner comes from the session, never from the client: clients hold no
  -- INSERT or UPDATE privilege on this column (see grants below).
  user_id uuid not null default auth.uid()
    references public.profiles (id) on delete cascade,
  name text not null
    constraint medications_name_check
    check (char_length(name) <= 120 and btrim(name) <> ''),
  generic_name text
    constraint medications_generic_name_check check (char_length(generic_name) <= 120),
  dosage_amount numeric(10, 3)
    constraint medications_dosage_amount_check check (dosage_amount > 0),
  dosage_unit text
    constraint medications_dosage_unit_check check (char_length(dosage_unit) <= 20),
  form text
    constraint medications_form_check check (
      form in ('tablet', 'capsule', 'liquid', 'inhaler', 'injection', 'patch', 'drops', 'cream', 'other')
    ),
  route text
    constraint medications_route_check check (
      route in (
        'oral', 'sublingual', 'topical', 'transdermal', 'inhalation', 'injection',
        'ophthalmic', 'otic', 'nasal', 'rectal', 'vaginal', 'other'
      )
    ),
  instructions text
    constraint medications_instructions_check check (char_length(instructions) <= 500),
  color text
    constraint medications_color_check check (color ~ '^#[0-9a-fA-F]{6}$'),
  icon text
    constraint medications_icon_check check (char_length(icon) <= 40),
  notes text
    constraint medications_notes_check check (char_length(notes) <= 1000),
  start_date date,
  end_date date,
  is_active boolean not null default true,
  version integer not null default 1,
  deleted_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint medications_date_range_check check (end_date >= start_date)
);

comment on table public.medications is
  'User-entered medicines. Owner-private (RLS). Contains no schedule, reminder or dose data.';
comment on column public.medications.user_id is
  'Owner. Defaults to auth.uid(); not writable by client roles, so ownership cannot be chosen or changed.';
comment on column public.medications.dosage_amount is
  'Strength as entered by the user (e.g. 500 with dosage_unit mg). Never calculated or recommended.';
comment on column public.medications.form is 'Dosage form; null = not specified.';
comment on column public.medications.route is 'Route of administration; null = not specified.';
comment on column public.medications.is_active is
  'false = archived (reversible; row and history retained). Distinct from deleted_at.';
comment on column public.medications.version is
  'Optimistic concurrency: updates match the expected version and write version + 1.';
comment on column public.medications.deleted_at is
  'Soft-delete tombstone; hard delete is not granted to clients.';

create index medications_user_active_idx on public.medications (user_id, is_active);
create index medications_user_name_idx on public.medications (user_id, lower(name));

create trigger medications_touch_updated_at
  before update on public.medications
  for each row execute function public.touch_updated_at();

-- ---------------------------------------------------------------------------
-- Row Level Security: owner-only. No DELETE policy (soft delete only).
-- ---------------------------------------------------------------------------
alter table public.medications enable row level security;

create policy medications_select_own
  on public.medications for select
  to authenticated
  using (user_id = (select auth.uid()));
comment on policy medications_select_own on public.medications is
  'Owners read their own rows, tombstones included (needed for later sync); the app filters deleted_at.';

create policy medications_insert_own
  on public.medications for insert
  to authenticated
  with check (user_id = (select auth.uid()));

create policy medications_update_own
  on public.medications for update
  to authenticated
  using (user_id = (select auth.uid()))
  with check (user_id = (select auth.uid()));

-- ---------------------------------------------------------------------------
-- Privileges: Supabase default privileges grant table-level ALL on new public
-- tables, which would defeat the column lists below. Revoke, then re-grant
-- the minimum (same hardening as 20261210140000_harden_profiles_grants).
-- ---------------------------------------------------------------------------
revoke all on public.medications from authenticated, anon, public;

grant select on public.medications to authenticated;
-- Not granted: user_id, created_at, updated_at.
-- `id` is insertable so a retried create reuses the same key (idempotent).
grant insert (
  id, name, generic_name, dosage_amount, dosage_unit, form, route,
  instructions, color, icon, notes, start_date, end_date
) on public.medications to authenticated;
-- Not granted: id, user_id, created_at, updated_at.
grant update (
  name, generic_name, dosage_amount, dosage_unit, form, route,
  instructions, color, icon, notes, start_date, end_date,
  is_active, version, deleted_at
) on public.medications to authenticated;
