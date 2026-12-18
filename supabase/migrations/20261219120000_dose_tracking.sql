-- MediTrack — Phase 7: plan history and dose records.
-- Adds objects only. No existing table, column, policy or function changes.
-- Two triggers are added to existing tables; they only write to a new one.

-- Not reachable through the API: only `public` is exposed.
create schema if not exists private;
revoke all on schema private from public, anon;
grant usage on schema private to authenticated;

-- ---------------------------------------------------------------------------
-- 1. One numbered list of changes per person. Taking a number locks the
--    person's row until the transaction ends, so numbers become visible in
--    order and a reader can never miss a lower one.
-- ---------------------------------------------------------------------------
create table public.dose_sync_state (
  user_id uuid primary key references public.profiles (id) on delete cascade,
  last_change bigint not null default 0,
  -- Nothing counts as missed before this.
  tracking_from timestamptz,
  tracking_zone text
);

create function private.next_change(p_user uuid)
returns bigint
language sql
security definer
set search_path = ''
as $$
  insert into public.dose_sync_state as s (user_id, last_change) values (p_user, 1)
  on conflict (user_id) do update set last_change = s.last_change + 1
  returning last_change;
$$;

-- ---------------------------------------------------------------------------
-- 2. Every plan that was ever in force. Written by triggers for every way a
--    medication or schedule can change, older apps included. Never updated.
-- ---------------------------------------------------------------------------
create table public.plan_revisions (
  user_id uuid not null references public.profiles (id) on delete cascade,
  entity text not null check (entity in ('medication', 'schedule')),
  entity_id uuid not null,
  version integer not null,
  -- Plans that were in force offline before the one that was sent: 1, 2, … The sent one is 0.
  part smallint not null default 0 check (part between 0 and 100),
  medication_id uuid not null,
  valid_from timestamptz not null,
  -- Turns valid_from into a date and time on the clock the plan was read from.
  zone text not null,
  content jsonb not null,
  change_no bigint not null,
  created_at timestamptz not null default now(),
  primary key (user_id, entity, entity_id, version, part)
);
create unique index plan_revisions_change_idx on public.plan_revisions (user_id, change_no);

create function private.is_zone(p text)
returns boolean
language plpgsql
stable
set search_path = ''
as $$
begin
  -- Postgres also takes made-up rules such as "Mars+3", which no phone knows.
  if p is null or p !~ '^[A-Za-z_]+(/[A-Za-z0-9_+-]+)*$' then
    return false;
  end if;
  perform now() at time zone p;
  return true;
exception when invalid_parameter_value then
  return false;
end;
$$;

create function private.medication_plan(m public.medications)
returns jsonb
language sql
immutable
set search_path = ''
as $$
  select jsonb_build_object('name', m.name, 'dosage_amount', m.dosage_amount, 'dosage_unit', m.dosage_unit,
    'form', m.form, 'start_date', m.start_date, 'end_date', m.end_date,
    'is_active', m.is_active, 'deleted', m.deleted_at is not null);
$$;

create function private.schedule_plan(s public.medication_schedules)
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  select jsonb_build_object('frequency_type', s.frequency_type, 'interval_days', s.interval_days,
    'days_of_week', s.days_of_week, 'timezone_mode', s.timezone_mode,
    'start_date', s.start_date, 'end_date', s.end_date,
    'is_active', s.is_active, 'deleted', s.deleted_at is not null,
    'slots', (
      select coalesce(jsonb_agg(jsonb_build_object('id', t.id, 'time', to_char(t.local_time, 'HH24:MI'), 'label', t.label)
                                order by t.local_time, t.id), '[]'::jsonb)
      from public.schedule_slots t
      where t.schedule_id = s.id and t.is_active and t.deleted_at is null));
$$;

-- The time and zone of the change being saved, left by sync_plan_step.
create function private.claim(p_key text)
returns text
language sql
stable
set search_path = ''
as $$ select nullif(current_setting('meditrack.change', true), '')::jsonb ->> p_key $$;

create function private.note_plan_revision()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_entity text := case tg_table_name when 'medications' then 'medication' else 'schedule' end;
  m public.medications;
  s public.medication_schedules;
  v_content jsonb;
  v_last public.plan_revisions;
  v_at timestamptz := coalesce(private.claim('at')::timestamptz, now());
  v_zone text := private.claim('zone');
begin
  if v_entity = 'medication' then
    select * into m from public.medications where id = new.id;
    v_content := private.medication_plan(m);
  else
    select * into s from public.medication_schedules where id = new.id;
    select * into m from public.medications where id = s.medication_id;
    v_content := private.schedule_plan(s);
    -- An app that doesn't send the time of a change may still have sent when its timing counts from.
    if private.claim('at') is null and tg_op = 'UPDATE' and s.effective_from > old.effective_from then
      v_at := s.effective_from;
    end if;
  end if;
  if m.id is null then
    return null; -- Gone with its account.
  end if;
  select * into v_last from public.plan_revisions r
    where r.user_id = m.user_id and r.entity = v_entity and r.entity_id = new.id
    order by r.version desc, (r.part = 0) desc, r.part desc limit 1;
  if v_last.content is not distinct from v_content then
    return null; -- Notes or instructions changed; the plan didn't.
  end if;
  insert into public.plan_revisions
    (user_id, entity, entity_id, version, medication_id, valid_from, zone, content, change_no)
  values
    (m.user_id, v_entity, new.id, case v_entity when 'medication' then m.version else s.version end, m.id,
     -- Never before the plan it replaces, never in the future.
     greatest(least(v_at, now()), coalesce(v_last.valid_from, '-infinity')),
     case when private.is_zone(v_zone) then v_zone
          else coalesce((select p.home_timezone from public.profiles p where p.id = m.user_id), 'UTC') end,
     v_content, private.next_change(m.user_id))
  on conflict do nothing;
  return null;
end;
$$;

-- At the end of the transaction, because a schedule is written before its times.
create constraint trigger medications_note_revision
  after insert or update on public.medications deferrable initially deferred
  for each row execute function private.note_plan_revision();
create constraint trigger medication_schedules_note_revision
  after insert or update on public.medication_schedules deferrable initially deferred
  for each row execute function private.note_plan_revision();

-- The plans in force now are where the history starts. Nothing earlier is known.
insert into public.plan_revisions
  (user_id, entity, entity_id, version, medication_id, valid_from, zone, content, change_no)
select x.user_id, x.entity, x.id, x.version, x.medication_id, now(), p.home_timezone, x.content,
       row_number() over (partition by x.user_id order by x.entity, x.id)
from (
  select m.user_id, 'medication' as entity, m.id, m.version, m.id as medication_id, private.medication_plan(m) as content
  from public.medications m
  union all
  select s.user_id, 'schedule', s.id, s.version, s.medication_id, private.schedule_plan(s)
  from public.medication_schedules s
) x join public.profiles p on p.id = x.user_id;
insert into public.dose_sync_state (user_id, last_change)
  select user_id, max(change_no) from public.plan_revisions group by user_id;

-- ---------------------------------------------------------------------------
-- 3. One change of a medication or schedule, with the time it was made and the
--    plans that were in force offline before it: all of it, or nothing. Rules
--    and rights stay those of Phases 3, 4 and 6.
-- ---------------------------------------------------------------------------
-- The shape every device calculates with. A wrong one would break them all.
create function private.is_plan(p_entity text, c jsonb)
returns boolean
language plpgsql
stable
set search_path = ''
as $$
begin
  if jsonb_typeof(c) is distinct from 'object' or length(c::text) > 20000
     or jsonb_typeof(c -> 'is_active') is distinct from 'boolean'
     or jsonb_typeof(c -> 'deleted') is distinct from 'boolean'
     or coalesce(c ->> 'start_date', '2000-01-01') !~ '^\d{4}-\d\d-\d\d$'
     or coalesce(c ->> 'end_date', '2000-01-01') !~ '^\d{4}-\d\d-\d\d$'
     or (c ->> 'end_date')::date < (c ->> 'start_date')::date then
    return false;
  end if;
  if p_entity = 'medication' then
    return coalesce(char_length(btrim(c ->> 'name')) between 1 and 120, false);
  end if;
  return coalesce(
    c ->> 'start_date' is not null
    and c ->> 'timezone_mode' in ('home', 'device')
    and case c ->> 'frequency_type'
      when 'daily' then true
      when 'interval_days' then (c ->> 'interval_days')::integer between 1 and 90
      when 'weekly' then jsonb_array_length(c -> 'days_of_week') between 1 and 7
        and not exists (select 1 from jsonb_array_elements_text(c -> 'days_of_week') d where d !~ '^[0-6]$')
      else false end
    and jsonb_array_length(c -> 'slots') between 0 and 24
    and not exists (
      select 1 from jsonb_array_elements(c -> 'slots') s
      where coalesce((s ->> 'id') !~ '^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$'
                  or (s ->> 'time') !~ '^([01]\d|2[0-3]):[0-5]\d$', true))
    and (select count(distinct s ->> 'time') = count(*) and count(distinct s ->> 'id') = count(*)
         from jsonb_array_elements(c -> 'slots') s), false);
exception when data_exception then
  return false;
end;
$$;

create function private.add_earlier_plans(
  p_entity text, p_id uuid, p_medication uuid, p_version integer, p_until timestamptz, p_earlier jsonb
)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_user uuid := auth.uid();
  v_from timestamptz;
  e jsonb;
  n smallint := 0;
begin
  if jsonb_typeof(p_earlier) is distinct from 'array' or jsonb_array_length(p_earlier) > 100 then
    raise exception 'at most 100 earlier plans' using errcode = '23514';
  end if;
  -- Only the caller's own, and only next to a change saved in this very transaction.
  if p_entity = 'medication' then
    perform 1 from public.medications m
      where m.id = p_id and m.id = p_medication and m.user_id = v_user and m.version = p_version and m.updated_at = now();
  else
    perform 1 from public.medication_schedules s
      where s.id = p_id and s.medication_id = p_medication and s.user_id = v_user and s.version = p_version and s.updated_at = now();
  end if;
  if not found then
    raise exception 'no such change' using errcode = 'PT409';
  end if;
  select coalesce(max(r.valid_from), '-infinity') into v_from from public.plan_revisions r
    where r.user_id = v_user and r.entity = p_entity and r.entity_id = p_id;
  for e in select x from jsonb_array_elements(p_earlier) with ordinality as t (x, o) order by o loop
    n := n + 1;
    if not private.is_plan(p_entity, e -> 'content') then
      raise exception 'not a plan' using errcode = '23514';
    end if;
    v_from := greatest(v_from, least((e ->> 'at')::timestamptz, p_until, now()));
    insert into public.plan_revisions
      (user_id, entity, entity_id, version, part, medication_id, valid_from, zone, content, change_no)
    values
      (v_user, p_entity, p_id, p_version, n, p_medication, v_from,
       case when private.is_zone(e ->> 'zone') then e ->> 'zone' else 'UTC' end,
       e -> 'content', private.next_change(v_user));
  end loop;
end;
$$;

create function public.sync_plan_step(
  p_entity text,
  p_do text,
  p_expected_version integer,
  p_record jsonb,
  p_changed_at timestamptz,
  p_zone text,
  p_earlier jsonb default '[]'::jsonb
)
returns jsonb
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_id uuid := (p_record ->> 'id')::uuid;
  r public.medications := jsonb_populate_record(null::public.medications, p_record);
  m public.medications;
  v_result jsonb;
begin
  perform set_config('meditrack.change', jsonb_build_object('at', p_changed_at, 'zone', p_zone)::text, true);

  if p_entity = 'medication' then
    if p_expected_version is null then
      insert into public.medications (id, name, generic_name, dosage_amount, dosage_unit, form, route, instructions,
                                      color, icon, notes, start_date, end_date)
        values (r.id, r.name, r.generic_name, r.dosage_amount, r.dosage_unit, r.form, r.route, r.instructions,
                r.color, r.icon, r.notes, r.start_date, r.end_date)
        returning * into m;
    elsif p_do = 'save' then
      update public.medications t
        set name = r.name, generic_name = r.generic_name, dosage_amount = r.dosage_amount, dosage_unit = r.dosage_unit,
            form = r.form, route = r.route, instructions = r.instructions, color = r.color, icon = r.icon, notes = r.notes,
            start_date = r.start_date, end_date = r.end_date, is_active = r.is_active, version = p_expected_version + 1
        where t.id = v_id and t.version = p_expected_version and t.deleted_at is null
        returning * into m;
    elsif p_do = 'archive' then
      update public.medications t set is_active = false, version = p_expected_version + 1
        where t.id = v_id and t.version = p_expected_version and t.deleted_at is null
        returning * into m;
    elsif p_do = 'delete' then
      update public.medications t set deleted_at = now(), version = p_expected_version + 1
        where t.id = v_id and t.version = p_expected_version and t.deleted_at is null
        returning * into m;
    else
      raise exception 'unknown step' using errcode = '22023';
    end if;
    if m.id is null then
      raise exception 'medication changed or no longer exists' using errcode = 'PT409';
    end if;
    v_result := to_jsonb(m);

  elsif p_entity = 'schedule' and p_do = 'save' then
    v_result := public.sync_medication_schedule(
      v_id, (p_record ->> 'medication_id')::uuid, p_expected_version, p_record ->> 'frequency_type',
      (p_record ->> 'interval_days')::integer,
      case when jsonb_typeof(p_record -> 'days_of_week') = 'array'
        then array(select x::smallint from jsonb_array_elements_text(p_record -> 'days_of_week') x) end,
      p_record ->> 'timezone_mode', p_record ->> 'timezone',
      (p_record ->> 'start_date')::date, (p_record ->> 'end_date')::date,
      (p_record ->> 'is_active')::boolean, (p_record ->> 'effective_from')::timestamptz, p_record -> 'slots');

  elsif p_entity = 'schedule' and p_do = 'delete' then
    update public.medication_schedules s set deleted_at = now(), version = p_expected_version + 1
      where s.id = v_id and s.version = p_expected_version and s.deleted_at is null;
    if not found then
      raise exception 'schedule changed or no longer exists' using errcode = 'PT409';
    end if;
    select to_jsonb(s) || jsonb_build_object('slots', (
        select coalesce(jsonb_agg(to_jsonb(t) order by t.local_time, t.id), '[]'::jsonb)
        from public.schedule_slots t where t.schedule_id = s.id))
      into v_result from public.medication_schedules s where s.id = v_id;
  else
    raise exception 'unknown step' using errcode = '22023';
  end if;

  if p_earlier <> '[]'::jsonb then
    perform private.add_earlier_plans(p_entity, v_id, coalesce((v_result ->> 'medication_id')::uuid, v_id),
                                      (v_result ->> 'version')::integer, p_changed_at, p_earlier);
  end if;
  return v_result;
end;
$$;

-- ---------------------------------------------------------------------------
-- 4. What people recorded. "Missed" isn't a value here: the app works it out
--    from the plan history and the lack of an answer, so it can't be sent.
--    'pending' = an answer was taken back.
-- ---------------------------------------------------------------------------
create table public.dose_logs (
  user_id uuid not null references public.profiles (id) on delete cascade,
  occurrence_id uuid not null,
  medication_id uuid not null,
  schedule_slot_id uuid not null,
  -- What was planned, and the medication as it was
  scheduled_local_date date not null,
  scheduled_local_time time(0) not null,
  timezone text not null,
  scheduled_at timestamptz not null,
  medication_name text not null check (char_length(medication_name) <= 120 and btrim(medication_name) <> ''),
  dosage_amount numeric(10, 3) check (dosage_amount > 0),
  dosage_unit text check (char_length(dosage_unit) <= 20),
  form text check (form in ('tablet','capsule','liquid','inhaler','injection','patch','drops','cream','other')),
  slot_label text check (char_length(slot_label) <= 60),
  -- What was recorded
  status text not null check (status in ('taken', 'skipped', 'pending')),
  taken_at timestamptz,
  answered_at timestamptz not null,
  note text check (char_length(note) <= 500),
  version integer not null default 1,
  change_no bigint not null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  primary key (user_id, occurrence_id),
  constraint dose_logs_medication_fkey
    foreign key (medication_id, user_id) references public.medications (id, user_id),
  constraint dose_logs_taken_at_check check ((status = 'taken') = (taken_at is not null))
);
create unique index dose_logs_change_idx on public.dose_logs (user_id, change_no);
create index dose_logs_medication_idx on public.dose_logs (medication_id, user_id);

-- One row for every version of every record, written by the function below from
-- the record itself. Never updated.
create table public.dose_status_history (
  user_id uuid not null,
  occurrence_id uuid not null,
  version integer not null,
  -- Made on the phone with the answer, so a repeated request is recognised.
  answer_id uuid not null,
  from_status text,
  to_status text not null,
  from_taken_at timestamptz,
  to_taken_at timestamptz,
  reason text not null check (reason in ('answer', 'correction', 'note', 'conflict')),
  -- For 'conflict': every answer that doesn't stand, and where it came from.
  not_kept jsonb,
  answered_at timestamptz not null,
  created_at timestamptz not null default now(),
  primary key (user_id, occurrence_id, version),
  unique (user_id, answer_id),
  foreign key (user_id, occurrence_id) references public.dose_logs (user_id, occurrence_id) on delete cascade
);

-- Applies to every write, whatever function makes it.
create function private.check_dose_write()
returns trigger
language plpgsql
set search_path = ''
as $$
declare
  v_planned timestamptz;
begin
  if tg_op = 'INSERT' then
    if new.version <> 1 or new.status = 'pending' then
      raise exception 'a record starts with an answer' using errcode = '23514';
    end if;
    if new.occurrence_id <> extensions.uuid_generate_v5('14166b44-1bc0-5e7e-962b-283b32e1a30d'::uuid, concat_ws('|',
         new.medication_id, new.schedule_slot_id, to_char(new.scheduled_local_date, 'YYYY-MM-DD'),
         to_char(new.scheduled_local_time, 'HH24:MI'))) then
      raise exception 'not the id of this dose' using errcode = '23514';
    end if;
    if exists (
      select 1 from public.schedule_slots t join public.medication_schedules s on s.id = t.schedule_id
      where t.id = new.schedule_slot_id and s.medication_id <> new.medication_id
    ) then
      raise exception 'the time belongs to another medication' using errcode = '23514';
    end if;
    if not private.is_zone(new.timezone) then
      raise exception 'unknown timezone' using errcode = '23514';
    end if;
    v_planned := (new.scheduled_local_date + new.scheduled_local_time) at time zone new.timezone;
    -- Not exact: clock-change days and different timezone data can differ by an hour or two.
    if new.scheduled_at not between v_planned - interval '3 hours' and v_planned + interval '3 hours' then
      raise exception 'the planned moment does not fit' using errcode = '23514';
    end if;
  else
    if new.version is distinct from old.version + 1 then
      raise exception 'version must increase by exactly 1' using errcode = 'PT409';
    end if;
    if (new.user_id, new.occurrence_id, new.medication_id, new.schedule_slot_id, new.scheduled_local_date,
        new.scheduled_local_time, new.timezone, new.scheduled_at, new.medication_name, new.dosage_amount,
        new.dosage_unit, new.form, new.slot_label, new.created_at)
         is distinct from
       (old.user_id, old.occurrence_id, old.medication_id, old.schedule_slot_id, old.scheduled_local_date,
        old.scheduled_local_time, old.timezone, old.scheduled_at, old.medication_name, old.dosage_amount,
        old.dosage_unit, old.form, old.slot_label, old.created_at) then
      raise exception 'what was planned never changes' using errcode = '23514';
    end if;
    new.updated_at := now();
  end if;
  if new.taken_at < new.scheduled_at - interval '1 day' then
    raise exception 'taken too long before its time' using errcode = '23514';
  end if;
  -- MT001 = will be right later, if this phone's clock runs ahead. Five minutes are normal.
  if new.taken_at > now() + interval '5 minutes' or new.answered_at > now() + interval '5 minutes'
     or new.scheduled_at > now() + interval '1 day' then
    raise exception 'in the future' using errcode = 'MT001';
  end if;
  return new;
end;
$$;
create trigger dose_logs_check_write
  before insert or update on public.dose_logs
  for each row execute function private.check_dose_write();

create function private.refuse_change()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  raise exception 'history is never changed' using errcode = '42501';
end;
$$;
create trigger dose_status_history_fixed before update on public.dose_status_history
  for each row execute function private.refuse_change();
create trigger plan_revisions_fixed before update on public.plan_revisions
  for each row execute function private.refuse_change();

-- ---------------------------------------------------------------------------
-- 5. Saves up to 50 doses. Each comes with its answers in the order they were
--    given and is accepted or refused as a whole, without affecting the others:
--      saved    - stored, now or by an earlier copy of this request
--      conflict - the record has moved on; nothing was stored
--      refused  - 'invalid', 'no_medication', or 'later' (may be accepted later)
--    keep = 'mine' or 'theirs' carries out the user's decision about a conflict.
-- ---------------------------------------------------------------------------
create function private.save_dose(p_user uuid, p jsonb)
returns text
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_id uuid := (p ->> 'occurrence_id')::uuid;
  v_keep text := p ->> 'keep';
  d public.dose_logs;
  v_old public.dose_logs;
  n public.dose_logs;
  a jsonb;
  v_based_on integer;
  v_lost jsonb;
  v_checked boolean := false;
begin
  if jsonb_typeof(p -> 'answers') is distinct from 'array' or jsonb_array_length(p -> 'answers') not between 1 and 50
     or (v_keep is not null and (v_keep not in ('mine', 'theirs') or jsonb_array_length(p -> 'answers') <> 1)) then
    raise exception 'not an answer' using errcode = '23514';
  end if;
  select * into d from public.dose_logs x where x.user_id = p_user and x.occurrence_id = v_id for update;

  for a in select x from jsonb_array_elements(p -> 'answers') with ordinality as t (x, o) order by o loop
    if exists (select 1 from public.dose_status_history h
               where h.user_id = p_user and h.occurrence_id = v_id and h.answer_id = (a ->> 'id')::uuid) then
      continue; -- An earlier copy of this request arrived.
    end if;
    if not v_checked then
      v_checked := true;
      -- What the phone built on must still stand: its own last answer that arrived, or the version it names.
      select max(h.version) into v_based_on
        from public.dose_status_history h join jsonb_array_elements(p -> 'answers') y on h.answer_id = (y ->> 'id')::uuid
        where h.user_id = p_user and h.occurrence_id = v_id;
      if d.version is distinct from coalesce(v_based_on, (p ->> 'expected_version')::integer) then
        return 'conflict';
      end if;
    end if;

    if (a ->> 'answered_at')::timestamptz > now() + interval '5 minutes' then
      raise exception 'in the future' using errcode = 'MT001';
    end if;

    v_old := d;
    if v_keep = 'theirs' then
      if d.version is null then
        return 'conflict';
      end if;
      update public.dose_logs x
        set version = x.version + 1, change_no = private.next_change(p_user)
        where x.user_id = p_user and x.occurrence_id = v_id
        returning * into d;
    elsif d.version is null then
      n := jsonb_populate_record(null::public.dose_logs, p);
      insert into public.dose_logs
        (user_id, occurrence_id, medication_id, schedule_slot_id, scheduled_local_date, scheduled_local_time, timezone,
         scheduled_at, medication_name, dosage_amount, dosage_unit, form, slot_label,
         status, taken_at, answered_at, note, change_no)
      values
        (p_user, v_id, n.medication_id, n.schedule_slot_id, n.scheduled_local_date, n.scheduled_local_time, n.timezone,
         n.scheduled_at, n.medication_name, n.dosage_amount, n.dosage_unit, n.form, n.slot_label,
         a ->> 'status', (a ->> 'taken_at')::timestamptz, (a ->> 'answered_at')::timestamptz, a ->> 'note',
         private.next_change(p_user))
      returning * into d;
    else
      if (d.status, d.taken_at, d.note) is not distinct from
         (a ->> 'status', (a ->> 'taken_at')::timestamptz, a ->> 'note') then
        raise exception 'nothing changed' using errcode = '23514';
      end if;
      if d.status = 'pending' and a ->> 'status' = 'pending' then
        raise exception 'nothing to take back' using errcode = '23514';
      end if;
      update public.dose_logs x
        set status = a ->> 'status', taken_at = (a ->> 'taken_at')::timestamptz,
            answered_at = (a ->> 'answered_at')::timestamptz, note = a ->> 'note',
            version = x.version + 1, change_no = private.next_change(p_user)
        where x.user_id = p_user and x.occurrence_id = v_id
        returning * into d;
    end if;

    v_lost := null;
    if v_keep is not null then
      -- Only the phone knows its own lost answers. The server adds its own itself.
      select coalesce(jsonb_agg(jsonb_build_object('by', 'device', 'status', y ->> 'status',
               'taken_at', (y ->> 'taken_at')::timestamptz, 'answered_at', (y ->> 'answered_at')::timestamptz) order by o), '[]'::jsonb)
        into v_lost
        from jsonb_array_elements(coalesce(p -> 'not_kept', '[]'::jsonb)) with ordinality as t (y, o)
        where y ->> 'status' in ('taken', 'skipped', 'pending') and o <= 50;
      if v_keep = 'mine' then
        v_lost := jsonb_build_array(jsonb_build_object('by', 'server', 'status', v_old.status,
                    'taken_at', v_old.taken_at, 'answered_at', v_old.answered_at)) || v_lost;
      elsif v_lost = '[]'::jsonb then
        raise exception 'which answer was not kept?' using errcode = '23514';
      end if;
    end if;
    insert into public.dose_status_history
      (user_id, occurrence_id, version, answer_id, from_status, to_status, from_taken_at, to_taken_at,
       reason, not_kept, answered_at)
    values
      (p_user, v_id, d.version, (a ->> 'id')::uuid, v_old.status, d.status, v_old.taken_at, d.taken_at,
       case when v_keep is not null then 'conflict'
            when coalesce(v_old.status, 'pending') = 'pending' then 'answer'
            when (v_old.status, v_old.taken_at) is not distinct from (d.status, d.taken_at) then 'note'
            else 'correction' end,
       v_lost, (a ->> 'answered_at')::timestamptz);
  end loop;
  return 'saved';
end;
$$;

create function private.dose_json(d public.dose_logs)
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  select to_jsonb(d) || jsonb_build_object('history', (
    select jsonb_agg(to_jsonb(h) order by h.version) from public.dose_status_history h
    where h.user_id = d.user_id and h.user_id = auth.uid() and h.occurrence_id = d.occurrence_id));
$$;

create function private.save_doses(p_doses jsonb)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_user uuid := auth.uid();
  p jsonb;
  v_result text;
  v_why text;
  v_out jsonb := '[]'::jsonb;
begin
  if v_user is null then
    raise exception 'not signed in' using errcode = '42501';
  end if;
  if jsonb_typeof(p_doses) is distinct from 'array' or jsonb_array_length(p_doses) not between 1 and 50 then
    raise exception 'send 1 to 50 doses' using errcode = '23514';
  end if;
  -- One writer per person at a time, so two phones can't lock each other out.
  insert into public.dose_sync_state (user_id) values (v_user) on conflict do nothing;
  perform 1 from public.dose_sync_state s where s.user_id = v_user for update;

  for p in select x from jsonb_array_elements(p_doses) with ordinality as t (x, o) order by o loop
    v_why := null;
    begin
      v_result := private.save_dose(v_user, p);
    exception
      -- Each undoes this one dose with its history, and nothing else.
      when sqlstate 'MT001' then v_result := 'refused'; v_why := 'later';
      when foreign_key_violation then v_result := 'refused'; v_why := 'no_medication';
      when integrity_constraint_violation or data_exception then v_result := 'refused'; v_why := 'invalid';
    end;
    v_out := v_out || jsonb_build_object(
      'occurrence_id', p ->> 'occurrence_id', 'result', v_result, 'why', v_why,
      'dose', (select private.dose_json(d) from public.dose_logs d
               where d.user_id = v_user and d.occurrence_id::text = p ->> 'occurrence_id'));
  end loop;
  return v_out;
end;
$$;

create function public.sync_doses(p_doses jsonb)
returns jsonb
language sql
security invoker
set search_path = ''
as $$ select private.save_doses(p_doses) $$;

-- Tracking starts once, with the phone that started first; at most 30 days back.
create function private.start_tracking(p_at timestamptz, p_zone text)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_at timestamptz := greatest(least(p_at, now()), now() - interval '30 days');
begin
  if auth.uid() is null then
    raise exception 'not signed in' using errcode = '42501';
  end if;
  if not private.is_zone(p_zone) then
    raise exception 'unknown timezone' using errcode = '23514';
  end if;
  insert into public.dose_sync_state as s (user_id, last_change, tracking_from, tracking_zone)
    values (auth.uid(), 0, v_at, p_zone)
    on conflict (user_id) do update
      set tracking_from = v_at, tracking_zone = p_zone
      where s.tracking_from is null or s.tracking_from > v_at;
end;
$$;

create function public.start_dose_tracking(p_at timestamptz, p_zone text)
returns void
language sql
security invoker
set search_path = ''
as $$ select private.start_tracking(p_at, p_zone) $$;

-- ---------------------------------------------------------------------------
-- 6. Everything after change number p_after, in order, a page at a time.
--    `next` is where to go on. `last` below p_after means that the server was
--    restored from a backup: start again from 0.
-- ---------------------------------------------------------------------------
create function public.pull_dose_changes(p_after bigint default 0, p_limit integer default 500)
returns jsonb
language sql
stable
security invoker
set search_path = ''
as $$
  with page as (
    select * from (
      (select r.change_no, 'plan' as kind, to_jsonb(r) as item from public.plan_revisions r
         where r.user_id = auth.uid() and r.change_no > p_after
         order by r.change_no limit least(greatest(p_limit, 1), 500))
      union all
      (select d.change_no, 'dose', private.dose_json(d) from public.dose_logs d
         where d.user_id = auth.uid() and d.change_no > p_after
         order by d.change_no limit least(greatest(p_limit, 1), 500))
    ) x
    order by change_no limit least(greatest(p_limit, 1), 500)
  )
  select jsonb_build_object(
    'user_id', auth.uid(),
    'last', coalesce((select s.last_change from public.dose_sync_state s where s.user_id = auth.uid()), 0),
    'tracking_from', (select s.tracking_from from public.dose_sync_state s where s.user_id = auth.uid()),
    'tracking_zone', (select s.tracking_zone from public.dose_sync_state s where s.user_id = auth.uid()),
    'next', coalesce((select max(change_no) from page), p_after),
    'more', (select count(*) from page) = least(greatest(p_limit, 1), 500),
    'items', (select coalesce(jsonb_agg(jsonb_build_object('kind', kind, 'item', item) order by change_no), '[]'::jsonb)
              from page));
$$;

-- ---------------------------------------------------------------------------
-- Rights: people read their own rows. Nobody writes these tables directly.
-- ---------------------------------------------------------------------------
alter table public.dose_sync_state enable row level security;
alter table public.plan_revisions enable row level security;
alter table public.dose_logs enable row level security;
alter table public.dose_status_history enable row level security;
create policy dose_sync_state_select_own on public.dose_sync_state
  for select to authenticated using (user_id = (select auth.uid()));
create policy plan_revisions_select_own on public.plan_revisions
  for select to authenticated using (user_id = (select auth.uid()));
create policy dose_logs_select_own on public.dose_logs
  for select to authenticated using (user_id = (select auth.uid()));
create policy dose_status_history_select_own on public.dose_status_history
  for select to authenticated using (user_id = (select auth.uid()));

revoke all on public.dose_sync_state, public.plan_revisions, public.dose_logs, public.dose_status_history
  from authenticated, anon, public;
grant select on public.dose_sync_state, public.plan_revisions, public.dose_logs, public.dose_status_history
  to authenticated;

revoke all on all functions in schema private from authenticated, anon, public;
grant execute on function
  private.save_doses(jsonb),
  private.dose_json(public.dose_logs),
  private.start_tracking(timestamptz, text),
  private.add_earlier_plans(text, uuid, uuid, integer, timestamptz, jsonb)
  to authenticated;
revoke all on function
  public.sync_doses(jsonb),
  public.start_dose_tracking(timestamptz, text),
  public.pull_dose_changes(bigint, integer),
  public.sync_plan_step(text, text, integer, jsonb, timestamptz, text, jsonb)
  from authenticated, anon, public;
grant execute on function
  public.sync_doses(jsonb),
  public.start_dose_tracking(timestamptz, text),
  public.pull_dose_changes(bigint, integer),
  public.sync_plan_step(text, text, integer, jsonb, timestamptz, text, jsonb)
  to authenticated;
