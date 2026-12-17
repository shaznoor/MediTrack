-- MediTrack — Phase 6: server rules and functions for offline sync.
-- Adds objects only. No existing table, column, policy, function or trigger is
-- changed, and no row is rewritten. `save_medication_schedule` stays for
-- installed apps that don't sync yet.

-- ---------------------------------------------------------------------------
-- 1. Medications: the version rule and final deletion that schedules already
--    have. Runs before medications_touch_updated_at (triggers fire in name order).
-- ---------------------------------------------------------------------------
create function public.check_medication_write()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if old.deleted_at is not null then
    raise exception 'medication is deleted' using errcode = 'PT409';
  end if;
  if new.version is distinct from old.version + 1 then
    raise exception 'version must increase by exactly 1' using errcode = 'PT409';
  end if;
  if new.deleted_at is not null then
    new.deleted_at := now();
  end if;
  return new;
end;
$$;

create trigger medications_check_write
  before update on public.medications
  for each row execute function public.check_medication_write();

-- ---------------------------------------------------------------------------
-- 2. Schedules: one current schedule per medication, paused ones included.
-- ---------------------------------------------------------------------------
create unique index medication_schedules_one_current_idx
  on public.medication_schedules (medication_id) where deleted_at is null;

-- A current schedule has at least one time. Checked at commit, because a
-- schedule is written before its slots. Slots can't change without their
-- schedule (Phase 4), so checking on the schedule is enough.
create function public.check_schedule_has_slot()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if exists (select 1 from public.medication_schedules s where s.id = new.id and s.deleted_at is null)
     and not exists (
       select 1 from public.schedule_slots t
       where t.schedule_id = new.id and t.is_active and t.deleted_at is null
     ) then
    raise exception 'a schedule needs at least one time' using errcode = '23514';
  end if;
  return null;
end;
$$;

create constraint trigger medication_schedules_has_slot
  after insert or update on public.medication_schedules
  deferrable initially deferred
  for each row execute function public.check_schedule_has_slot();

-- ---------------------------------------------------------------------------
-- 3. When a change counts from. sync_medication_schedule leaves the allowed
--    times in a setting that lasts for its transaction: {"<row id>": "<time>"}.
--    Without it (installed apps, direct updates) Phase 4's now() stands.
--    Runs after …_check_write and before …_touch_updated_at (name order).
-- ---------------------------------------------------------------------------
create function public.apply_schedule_change_time()
returns trigger
language plpgsql
set search_path = ''
as $$
declare
  v_at timestamptz := (nullif(current_setting('meditrack.effective_from', true), '')::jsonb
                       ->> new.id::text)::timestamptz;
begin
  if v_at is not null then
    new.effective_from := least(v_at, now());
  end if;
  if tg_op = 'UPDATE' and new.deleted_at is not null then
    new.deleted_at := now();
  end if;
  return new;
end;
$$;

create trigger medication_schedules_client_time
  before insert or update on public.medication_schedules
  for each row execute function public.apply_schedule_change_time();
create trigger schedule_slots_client_time
  before insert or update on public.schedule_slots
  for each row execute function public.apply_schedule_change_time();

-- ---------------------------------------------------------------------------
-- 4. Saves a schedule, its paused state and all its times, or nothing.
--    p_expected_version null = create; otherwise the version the edit was based on.
--    p_slots = [{"id", "local_time", "label", "effective_from"}] in display order.
--    effective_from (here and in p_slots) is optional: sent only when the timing
--    changed on the phone. Accepted from the schedule's last server change
--    (90 days back for a new one) up to now; anything else moves to the nearer limit.
-- ---------------------------------------------------------------------------
create function public.sync_medication_schedule(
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
  p_is_active boolean,
  p_effective_from timestamptz,
  p_slots jsonb
)
returns jsonb
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_floor timestamptz := now() - interval '90 days';
  v_result jsonb;
begin
  if jsonb_typeof(p_slots) is distinct from 'array' or jsonb_array_length(p_slots) not between 1 and 24 then
    raise exception 'a schedule needs 1 to 24 times' using errcode = '23514';
  end if;
  if (select count(distinct (e ->> 'id')::uuid) from jsonb_array_elements(p_slots) e)
     <> jsonb_array_length(p_slots) then
    raise exception 'each time needs its own id' using errcode = '23514';
  end if;

  if p_expected_version is not null then
    select s.updated_at into v_floor
      from public.medication_schedules s
      where s.id = p_id and s.medication_id = p_medication_id
        and s.version = p_expected_version and s.deleted_at is null
      for update;
    if not found then
      raise exception 'schedule changed or no longer exists' using errcode = 'PT409';
    end if;
  else
    -- Phase 4 checks the medication only for active schedules. The lock makes a
    -- simultaneous delete wait, so it can't miss a schedule added here.
    perform 1 from public.medications m
      where m.id = p_medication_id and m.deleted_at is null
      for share;
    if not found then
      raise exception 'medication does not exist' using errcode = '23514';
    end if;
    if exists (
      select 1 from public.medication_schedules s
      where s.medication_id = p_medication_id and s.deleted_at is null
    ) then
      raise exception 'medication already has a schedule' using errcode = 'PT409';
    end if;
  end if;

  perform set_config('meditrack.effective_from', (
    select coalesce(jsonb_object_agg(x.id::text, greatest(x.at, v_floor)), '{}'::jsonb)::text
    from (
      select p_id as id, p_effective_from as at
      union all
      select (e ->> 'id')::uuid, (e ->> 'effective_from')::timestamptz from jsonb_array_elements(p_slots) e
    ) x
    where x.at is not null
  ), true);

  if p_expected_version is null then
    insert into public.medication_schedules
      (id, medication_id, frequency_type, interval_days, days_of_week, timezone_mode, timezone,
       start_date, end_date, is_active)
    values
      (p_id, p_medication_id, p_frequency_type, p_interval_days, p_days_of_week, p_timezone_mode, p_timezone,
       p_start_date, p_end_date, p_is_active);
  else
    update public.medication_schedules s
      set frequency_type = p_frequency_type,
          interval_days = p_interval_days,
          days_of_week = p_days_of_week,
          timezone_mode = p_timezone_mode,
          start_date = p_start_date,
          end_date = p_end_date,
          is_active = p_is_active,
          version = p_expected_version + 1
      where s.id = p_id;
  end if;

  update public.schedule_slots t
    set deleted_at = now(), version = t.version + 1
    where t.schedule_id = p_id and t.deleted_at is null
      and t.id not in (select (e ->> 'id')::uuid from jsonb_array_elements(p_slots) e);

  -- Several offline edits can add up to "08:00 and 09:00 swapped". Free a time
  -- first when another slot is moving onto it.
  update public.schedule_slots t
    set is_active = false, version = t.version + 1
    from jsonb_array_elements(p_slots) mine
    where t.schedule_id = p_id and t.deleted_at is null and t.is_active
      and (mine ->> 'id')::uuid = t.id and (mine ->> 'local_time')::time <> t.local_time
      and exists (
        select 1 from jsonb_array_elements(p_slots) other
        where (other ->> 'id')::uuid <> t.id and (other ->> 'local_time')::time = t.local_time
      );

  update public.schedule_slots t
    set local_time = n.local_time, label = n.label, sort_order = n.sort_order, is_active = true,
        version = t.version + 1
    from (
      select (e ->> 'id')::uuid as id, (e ->> 'local_time')::time as local_time,
             e ->> 'label' as label, (o - 1)::integer as sort_order,
             (e ->> 'effective_from') is not null as retimed
      from jsonb_array_elements(p_slots) with ordinality as x (e, o)
    ) n
    where t.id = n.id and t.schedule_id = p_id and t.deleted_at is null
      and (n.retimed or (t.local_time, t.label, t.sort_order, t.is_active)
             is distinct from (n.local_time, n.label, n.sort_order, true));

  insert into public.schedule_slots (id, schedule_id, local_time, label, sort_order)
    select (e ->> 'id')::uuid, p_id, (e ->> 'local_time')::time, e ->> 'label', (o - 1)::integer
    from jsonb_array_elements(p_slots) with ordinality as x (e, o)
    where not exists (
      select 1 from public.schedule_slots t
      where t.id = (e ->> 'id')::uuid and t.schedule_id = p_id and t.deleted_at is null
    );

  perform set_config('meditrack.effective_from', '', true);

  select to_jsonb(s) || jsonb_build_object('slots', (
      select coalesce(jsonb_agg(to_jsonb(t) order by t.local_time, t.id), '[]'::jsonb)
      from public.schedule_slots t where t.schedule_id = s.id
    ))
    into v_result
    from public.medication_schedules s where s.id = p_id;
  return v_result;
end;
$$;

-- ---------------------------------------------------------------------------
-- 5. Everything the caller owns that changed since p_since (null = everything),
--    deleted rows included. One statement reads it all, so the parts always
--    belong together and the API's row limit doesn't apply.
--    p_since is the `server_time` received last time.
-- ---------------------------------------------------------------------------
create function public.pull_changes(p_since timestamptz default null)
returns jsonb
language plpgsql
stable
security invoker
set search_path = ''
as $$
declare
  -- Re-reads 5 minutes: a change is stamped when its transaction starts but
  -- seen only when it ends. API transactions last seconds (8 s per statement).
  v_since timestamptz := p_since - interval '5 minutes';
  v_result jsonb;
begin
  if auth.uid() is null then
    raise exception 'not signed in' using errcode = '42501';
  end if;
  select jsonb_build_object(
    'user_id', auth.uid(),
    'server_time', now(),
    'full', p_since is null,
    'profile', (select to_jsonb(p) from public.profiles p where p.id = auth.uid()),
    'medications', (
      select coalesce(jsonb_agg(to_jsonb(m) order by m.id), '[]'::jsonb)
      from public.medications m
      where m.user_id = auth.uid() and (v_since is null or m.updated_at >= v_since)
    ),
    'schedules', (
      select coalesce(jsonb_agg(to_jsonb(s) || jsonb_build_object('slots', (
          select coalesce(jsonb_agg(to_jsonb(t) order by t.local_time, t.id), '[]'::jsonb)
          from public.schedule_slots t where t.schedule_id = s.id
        )) order by s.id), '[]'::jsonb)
      from public.medication_schedules s
      where s.user_id = auth.uid() and (v_since is null or s.updated_at >= v_since)
    )
  ) into v_result;
  return v_result;
end;
$$;

-- ---------------------------------------------------------------------------
-- Privileges: nothing by default, then the minimum.
-- ---------------------------------------------------------------------------
revoke all on function public.check_medication_write() from authenticated, anon, public;
revoke all on function public.check_schedule_has_slot() from authenticated, anon, public;
revoke all on function public.apply_schedule_change_time() from authenticated, anon, public;
revoke all on function public.sync_medication_schedule(
  uuid, uuid, integer, text, integer, smallint[], text, text, date, date, boolean, timestamptz, jsonb
) from authenticated, anon, public;
revoke all on function public.pull_changes(timestamptz) from authenticated, anon, public;

grant execute on function public.sync_medication_schedule(
  uuid, uuid, integer, text, integer, smallint[], text, text, date, date, boolean, timestamptz, jsonb
) to authenticated;
grant execute on function public.pull_changes(timestamptz) to authenticated;
-- A schedule added and paused offline is created paused.
grant insert (is_active) on public.medication_schedules to authenticated;
