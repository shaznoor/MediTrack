-- MediTrack — Phase 4: medication schedules and their times.
-- Design: docs/DATABASE_SCHEMA.md §2.3, §2.4 and §4 (Phase 4 amendments).
-- Stores plans only. Occurrences are calculated by the app, never stored here;
-- there is no reminder, notification or dose data.
--
-- Changes to the Phase 3 table `medications` (owner-approved, additive):
--   * unique (id, user_id), the target of the ownership foreign key;
--   * a trigger that pauses/deletes schedules with their medication.
-- No column, row, policy or grant of `medications` changes.

-- ---------------------------------------------------------------------------
-- Tables
-- ---------------------------------------------------------------------------
alter table public.medications
  add constraint medications_id_user_id_key unique (id, user_id);

create table public.medication_schedules (
  id uuid primary key default gen_random_uuid(),
  medication_id uuid not null,
  -- Owner comes from the session, never from the client (see grants below).
  user_id uuid not null default auth.uid()
    references public.profiles (id) on delete cascade,
  frequency_type text not null
    constraint medication_schedules_frequency_check
    check (frequency_type in ('daily', 'weekly', 'interval_days')),
  interval_days integer
    constraint medication_schedules_interval_check check (interval_days between 1 and 90),
  days_of_week smallint[]
    constraint medication_schedules_days_check check (
      cardinality(days_of_week) between 1 and 7
      and days_of_week <@ array[0, 1, 2, 3, 4, 5, 6]::smallint[]
      -- No repeats: as many elements as distinct days present.
      and cardinality(days_of_week) =
        (0 = any (days_of_week))::int + (1 = any (days_of_week))::int
        + (2 = any (days_of_week))::int + (3 = any (days_of_week))::int
        + (4 = any (days_of_week))::int + (5 = any (days_of_week))::int
        + (6 = any (days_of_week))::int
    ),
  timezone_mode text not null
    constraint medication_schedules_timezone_mode_check check (timezone_mode in ('home', 'device')),
  timezone text not null
    constraint medication_schedules_timezone_check check (char_length(timezone) between 1 and 64),
  start_date date not null,
  end_date date,
  is_active boolean not null default true,
  effective_from timestamptz not null default now(),
  version integer not null default 1,
  deleted_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint medication_schedules_id_user_id_key unique (id, user_id),
  -- Same owner on both sides: a schedule can't point at someone else's medication.
  constraint medication_schedules_medication_fkey
    foreign key (medication_id, user_id)
    references public.medications (id, user_id) on delete cascade,
  constraint medication_schedules_date_range_check check (end_date >= start_date),
  -- Each pattern has exactly its own settings.
  constraint medication_schedules_recurrence_check check (
    (interval_days is not null) = (frequency_type = 'interval_days')
    and (days_of_week is not null) = (frequency_type = 'weekly')
  )
);

create table public.schedule_slots (
  id uuid primary key default gen_random_uuid(),
  schedule_id uuid not null,
  user_id uuid not null default auth.uid()
    references public.profiles (id) on delete cascade,
  local_time time not null
    constraint schedule_slots_local_time_check
    check (local_time < time '24:00' and extract(second from local_time) = 0),
  label text
    constraint schedule_slots_label_check check (char_length(label) <= 60),
  sort_order integer not null default 0,
  is_active boolean not null default true,
  effective_from timestamptz not null default now(),
  version integer not null default 1,
  deleted_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint schedule_slots_schedule_fkey
    foreign key (schedule_id, user_id)
    references public.medication_schedules (id, user_id) on delete cascade
);

comment on table public.medication_schedules is
  'When a medication is planned to be taken. Owner-private (RLS). Its version covers its slots.';
comment on column public.medication_schedules.days_of_week is '0 = Sunday … 6 = Saturday; weekly only.';
comment on column public.medication_schedules.timezone_mode is
  'home = profiles.home_timezone; device = the current zone of the device doing the calculation.';
comment on column public.medication_schedules.timezone is
  'IANA zone in effect at creation. Provenance only; never used to calculate.';
comment on column public.medication_schedules.is_active is 'false = paused (reversible).';
comment on column public.medication_schedules.effective_from is
  'Set by trigger when timing changes or the schedule resumes. Nothing is scheduled before it.';
comment on table public.schedule_slots is 'One time of day within a schedule. The id is permanent.';
comment on column public.schedule_slots.local_time is 'Wall-clock time, whole minutes; never a UTC instant.';

create unique index medication_schedules_one_active_idx
  on public.medication_schedules (medication_id) where is_active and deleted_at is null;
create index medication_schedules_user_medication_idx
  on public.medication_schedules (user_id, medication_id);
create unique index schedule_slots_time_idx
  on public.schedule_slots (schedule_id, local_time) where is_active and deleted_at is null;
create index schedule_slots_schedule_idx on public.schedule_slots (schedule_id, user_id);
create index schedule_slots_user_idx on public.schedule_slots (user_id);

-- ---------------------------------------------------------------------------
-- Integrity triggers. SQLSTATE PT409 reaches API clients as HTTP 409.
-- ---------------------------------------------------------------------------
create function public.check_schedule_write()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if tg_op = 'UPDATE' then
    if old.deleted_at is not null then
      raise exception 'schedule is deleted' using errcode = 'PT409';
    end if;
    if new.version is distinct from old.version + 1 then
      raise exception 'version must increase by exactly 1' using errcode = 'PT409';
    end if;
    if (new.frequency_type, new.interval_days, new.days_of_week, new.timezone_mode, new.start_date, new.end_date)
         is distinct from
       (old.frequency_type, old.interval_days, old.days_of_week, old.timezone_mode, old.start_date, old.end_date)
       or (new.is_active and not old.is_active) then
      new.effective_from := now();
    end if;
  end if;
  -- Starting or resuming needs a current medication. The lock makes a
  -- simultaneous archive wait, so it can't miss this schedule.
  if new.is_active and new.deleted_at is null and (tg_op = 'INSERT' or not old.is_active) then
    perform 1 from public.medications m
      where m.id = new.medication_id and m.is_active and m.deleted_at is null
      for share;
    if not found then
      raise exception 'medication is not active' using errcode = '23514';
    end if;
  end if;
  return new;
end;
$$;

create trigger medication_schedules_check_write
  before insert or update on public.medication_schedules
  for each row execute function public.check_schedule_write();
create trigger medication_schedules_touch_updated_at
  before update on public.medication_schedules
  for each row execute function public.touch_updated_at();

create function public.check_schedule_slot_write()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if tg_op = 'UPDATE' then
    if old.deleted_at is not null then
      raise exception 'slot is deleted' using errcode = 'PT409';
    end if;
    if new.version is distinct from old.version + 1 then
      raise exception 'version must increase by exactly 1' using errcode = 'PT409';
    end if;
    if new.local_time is distinct from old.local_time or (new.is_active and not old.is_active) then
      new.effective_from := now();
    end if;
  end if;
  -- A schedule and its slots change together: the schedule must have been
  -- written in this same transaction (updated_at = now()), so its version
  -- always reflects slot changes and stale edits can't slip in through a slot.
  perform 1 from public.medication_schedules s
    where s.id = new.schedule_id and s.updated_at = now()
      and (s.deleted_at is null or new.deleted_at is not null);
  if not found then
    raise exception 'slots change only together with their schedule' using errcode = 'PT409';
  end if;
  return new;
end;
$$;

create trigger schedule_slots_check_write
  before insert or update on public.schedule_slots
  for each row execute function public.check_schedule_slot_write();
create trigger schedule_slots_touch_updated_at
  before update on public.schedule_slots
  for each row execute function public.touch_updated_at();

-- Deleting a schedule deletes its slots.
create function public.delete_slots_with_schedule()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  update public.schedule_slots
    set deleted_at = new.deleted_at, version = version + 1
    where schedule_id = new.id and deleted_at is null;
  return null;
end;
$$;

create trigger medication_schedules_delete_slots
  after update of deleted_at on public.medication_schedules
  for each row when (old.deleted_at is null and new.deleted_at is not null)
  execute function public.delete_slots_with_schedule();

-- Archiving a medication pauses its schedule (restoring does not resume it);
-- deleting a medication deletes its schedules.
create function public.stop_schedules_with_medication()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if new.deleted_at is not null then
    update public.medication_schedules
      set deleted_at = new.deleted_at, version = version + 1
      where medication_id = new.id and deleted_at is null;
  else
    update public.medication_schedules
      set is_active = false, version = version + 1
      where medication_id = new.id and is_active and deleted_at is null;
  end if;
  return null;
end;
$$;

create trigger medications_stop_schedules
  after update of is_active, deleted_at on public.medications
  for each row when (
    (old.is_active and not new.is_active) or (old.deleted_at is null and new.deleted_at is not null)
  )
  execute function public.stop_schedules_with_medication();

-- ---------------------------------------------------------------------------
-- Saves a schedule and all its slots, or nothing. SECURITY INVOKER: runs with
-- the caller's own rights, so RLS and the grants below still apply.
--   p_expected_version null = create; otherwise the version the user edited.
--   p_slots = [{"id", "local_time", "label"}] in display order; current slots
--   that are missing from it are deleted.
-- ---------------------------------------------------------------------------
create function public.save_medication_schedule(
  p_id uuid,
  p_medication_id uuid,
  p_expected_version integer,
  p_frequency_type text,
  p_interval_days integer,
  p_days_of_week smallint[],
  p_timezone_mode text,
  p_timezone text,
  p_start_date date,
  p_end_date date,
  p_slots jsonb
)
returns jsonb
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_result jsonb;
begin
  if jsonb_typeof(p_slots) is distinct from 'array' or jsonb_array_length(p_slots) not between 1 and 24 then
    raise exception 'a schedule needs 1 to 24 times' using errcode = '23514';
  end if;

  if p_expected_version is null then
    -- One current schedule per medication, paused ones included.
    if exists (
      select 1 from public.medication_schedules s
      where s.medication_id = p_medication_id and s.deleted_at is null
    ) then
      raise exception 'medication already has a schedule' using errcode = 'PT409';
    end if;
    insert into public.medication_schedules
      (id, medication_id, frequency_type, interval_days, days_of_week, timezone_mode, timezone, start_date, end_date)
    values
      (p_id, p_medication_id, p_frequency_type, p_interval_days, p_days_of_week, p_timezone_mode, p_timezone, p_start_date, p_end_date);
  else
    update public.medication_schedules s
      set frequency_type = p_frequency_type,
          interval_days = p_interval_days,
          days_of_week = p_days_of_week,
          timezone_mode = p_timezone_mode,
          start_date = p_start_date,
          end_date = p_end_date,
          version = p_expected_version + 1
      where s.id = p_id and s.medication_id = p_medication_id
        and s.version = p_expected_version and s.deleted_at is null;
    if not found then
      raise exception 'schedule changed or no longer exists' using errcode = 'PT409';
    end if;
  end if;

  update public.schedule_slots t
    set deleted_at = now(), version = t.version + 1
    where t.schedule_id = p_id and t.deleted_at is null
      and t.id not in (select (e ->> 'id')::uuid from jsonb_array_elements(p_slots) e);

  update public.schedule_slots t
    set local_time = n.local_time, label = n.label, sort_order = n.sort_order, version = t.version + 1
    from (
      select (e ->> 'id')::uuid as id, (e ->> 'local_time')::time as local_time,
             e ->> 'label' as label, (o - 1)::integer as sort_order
      from jsonb_array_elements(p_slots) with ordinality as x (e, o)
    ) n
    where t.id = n.id and t.schedule_id = p_id and t.deleted_at is null
      and (t.local_time, t.label, t.sort_order) is distinct from (n.local_time, n.label, n.sort_order);

  insert into public.schedule_slots (id, schedule_id, local_time, label, sort_order)
    select (e ->> 'id')::uuid, p_id, (e ->> 'local_time')::time, e ->> 'label', (o - 1)::integer
    from jsonb_array_elements(p_slots) with ordinality as x (e, o)
    where not exists (
      select 1 from public.schedule_slots t
      where t.id = (e ->> 'id')::uuid and t.schedule_id = p_id and t.deleted_at is null
    );

  select to_jsonb(s) || jsonb_build_object('slots', (
      select jsonb_agg(to_jsonb(t) order by t.local_time)
      from public.schedule_slots t
      where t.schedule_id = s.id and t.deleted_at is null
    ))
    into v_result
    from public.medication_schedules s
    where s.id = p_id;
  return v_result;
end;
$$;

-- ---------------------------------------------------------------------------
-- Row Level Security: owner-only. No DELETE policy (soft delete only).
-- ---------------------------------------------------------------------------
alter table public.medication_schedules enable row level security;
alter table public.schedule_slots enable row level security;

create policy medication_schedules_select_own
  on public.medication_schedules for select to authenticated
  using (user_id = (select auth.uid()));
create policy medication_schedules_insert_own
  on public.medication_schedules for insert to authenticated
  with check (user_id = (select auth.uid()));
create policy medication_schedules_update_own
  on public.medication_schedules for update to authenticated
  using (user_id = (select auth.uid()))
  with check (user_id = (select auth.uid()));

create policy schedule_slots_select_own
  on public.schedule_slots for select to authenticated
  using (user_id = (select auth.uid()));
create policy schedule_slots_insert_own
  on public.schedule_slots for insert to authenticated
  with check (user_id = (select auth.uid()));
create policy schedule_slots_update_own
  on public.schedule_slots for update to authenticated
  using (user_id = (select auth.uid()))
  with check (user_id = (select auth.uid()));

-- ---------------------------------------------------------------------------
-- Privileges: revoke Supabase's broad defaults, then grant the minimum.
-- ---------------------------------------------------------------------------
revoke all on public.medication_schedules, public.schedule_slots from authenticated, anon, public;
revoke all on function public.check_schedule_write() from authenticated, anon, public;
revoke all on function public.check_schedule_slot_write() from authenticated, anon, public;
revoke all on function public.delete_slots_with_schedule() from authenticated, anon, public;
revoke all on function public.stop_schedules_with_medication() from authenticated, anon, public;
revoke all on function public.save_medication_schedule(
  uuid, uuid, integer, text, integer, smallint[], text, text, date, date, jsonb
) from authenticated, anon, public;

grant select on public.medication_schedules, public.schedule_slots to authenticated;
grant execute on function public.save_medication_schedule(
  uuid, uuid, integer, text, integer, smallint[], text, text, date, date, jsonb
) to authenticated;

-- Not insertable: user_id, is_active, effective_from, version, deleted_at, timestamps.
grant insert (
  id, medication_id, frequency_type, interval_days, days_of_week,
  timezone_mode, timezone, start_date, end_date
) on public.medication_schedules to authenticated;
-- Not updatable: id, medication_id, user_id, timezone, effective_from, timestamps.
grant update (
  frequency_type, interval_days, days_of_week, timezone_mode, start_date, end_date,
  is_active, version, deleted_at
) on public.medication_schedules to authenticated;

grant insert (id, schedule_id, local_time, label, sort_order)
  on public.schedule_slots to authenticated;
-- Not updatable: id, schedule_id, user_id, effective_from, timestamps.
grant update (local_time, label, sort_order, is_active, version, deleted_at)
  on public.schedule_slots to authenticated;
