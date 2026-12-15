-- Schedules and slots: ownership, recurrence rules, versioning, effective dates
-- and the archive/delete rules. Fictional data only. Runs after helpers.sql,
-- via: node supabase/tests/run-local.mjs
\set ON_ERROR_STOP on
\set A '33333333-3333-4333-8333-333333333333'
\set B '44444444-4444-4444-8444-444444444444'
insert into auth.users (id, is_anonymous) values (:'A', false), (:'B', true);

-- m/s/t build fixed test ids for a medication, schedule and slot (time).
create function public.m(n int) returns uuid language sql immutable as $$ select ('aaaaaaaa-0000-4000-8000-00000000000' || n)::uuid $$;
create function public.s(n int) returns uuid language sql immutable as $$ select ('bbbbbbbb-0000-4000-8000-00000000000' || n)::uuid $$;
create function public.t(n int) returns uuid language sql immutable as $$ select ('cccccccc-0000-4000-8000-00000000000' || n)::uuid $$;
-- slots('1@08:00') = [{"id": t(1), "local_time": "08:00"}]
create function public.slots(variadic a text[]) returns jsonb language sql immutable as $$
  select jsonb_agg(jsonb_build_object('id', public.t(split_part(x, '@', 1)::int), 'local_time', split_part(x, '@', 2))) from unnest(a) x $$;
-- Saves a daily schedule unless told otherwise; v = expected version, null to create.
create function public.save(p_s uuid, p_m uuid, v int, p_slots jsonb, freq text default 'daily', n int default null, d smallint[] default null, e date default null)
returns jsonb language sql as $$
  select public.save_medication_schedule(p_s, p_m, v, freq, n, d, 'home', 'Asia/Kolkata', '2026-01-01', e, p_slots) $$;

-- ---- User A: create -----------------------------------------------------------
set role authenticated;
select set_config('request.jwt.claims', json_build_object('sub', :'A', 'role', 'authenticated')::text, false) \g /dev/null
insert into medications (id, name) values (m(1), 'Testacillin'), (m(2), 'Placebozol'), (m(3), 'Fictionol');

select t_rows('A creates a schedule with three times', $$select save(s(1), m(1), null, slots('1@08:00', '2@14:00', '3@20:00'))$$, 1);
select t_rows('owner comes from the session on both tables', $$select 1 from medication_schedules s join schedule_slots t on t.schedule_id = s.id where s.user_id = auth.uid() and t.user_id = auth.uid() and s.version = 1$$, 3);
select t_fails('retry of a create is refused, not duplicated', $$select save(s(1), m(1), null, slots('1@08:00'))$$, 'PT409');
select t_fails('second schedule for a medication is refused', $$select save(s(2), m(1), null, slots('4@08:00'))$$, 'PT409');
select t_fails('database allows only one active schedule', $$insert into medication_schedules (medication_id, frequency_type, timezone_mode, timezone, start_date) values (m(1), 'daily', 'home', 'UTC', '2026-01-01')$$, '23505');

-- ---- Invalid schedules ----------------------------------------------------------
select t_fails('unknown pattern', $$select save(s(3), m(2), null, slots('4@08:00'), 'monthly')$$, '23514');
select t_fails('every N hours is not supported', $$select save(s(3), m(2), null, slots('4@08:00'), 'every_n_hours')$$, '23514');
select t_fails('weekly without days', $$select save(s(3), m(2), null, slots('4@08:00'), 'weekly')$$, '23514');
select t_fails('weekly with no days chosen', $$select save(s(3), m(2), null, slots('4@08:00'), 'weekly', null, '{}')$$, '23514');
select t_fails('weekday out of range', $$select save(s(3), m(2), null, slots('4@08:00'), 'weekly', null, '{1,7}')$$, '23514');
select t_fails('repeated weekday', $$select save(s(3), m(2), null, slots('4@08:00'), 'weekly', null, '{1,1}')$$, '23514');
select t_fails('null weekday', $$select save(s(3), m(2), null, slots('4@08:00'), 'weekly', null, '{1,null}')$$, '23514');
select t_fails('daily with weekdays', $$select save(s(3), m(2), null, slots('4@08:00'), 'daily', null, '{1}')$$, '23514');
select t_fails('daily with an interval', $$select save(s(3), m(2), null, slots('4@08:00'), 'daily', 2)$$, '23514');
select t_fails('interval missing', $$select save(s(3), m(2), null, slots('4@08:00'), 'interval_days')$$, '23514');
select t_fails('interval 0', $$select save(s(3), m(2), null, slots('4@08:00'), 'interval_days', 0)$$, '23514');
select t_fails('interval 91', $$select save(s(3), m(2), null, slots('4@08:00'), 'interval_days', 91)$$, '23514');
select t_fails('end before start', $$select save(s(3), m(2), null, slots('4@08:00'), 'daily', null, null, '2025-12-31')$$, '23514');
select t_fails('unknown timezone mode', $$select save_medication_schedule(s(3), m(2), null, 'daily', null, null, 'mars', 'UTC', '2026-01-01', null, slots('4@08:00'))$$, '23514');
select t_fails('no times', $$select save(s(3), m(2), null, '[]')$$, '23514');
select t_fails('times not given', $$select save(s(3), m(2), null, null)$$, '23514');
select t_fails('25 times', $$select save(s(3), m(2), null, (select jsonb_agg(jsonb_build_object('id', gen_random_uuid(), 'local_time', time '00:00' + i * interval '5 min')) from generate_series(1, 25) i))$$, '23514');
select t_fails('duplicate time', $$select save(s(3), m(2), null, slots('4@08:00', '5@08:00'))$$, '23505');
select t_fails('time with seconds', $$select save(s(3), m(2), null, slots('4@08:00:30'))$$, '23514');
select t_fails('24:00', $$select save(s(3), m(2), null, slots('4@24:00'))$$, '23514');
select t_fails('not a time', $$select save(s(3), m(2), null, slots('4@25:00'))$$, '22008');
select t_fails('missing time', $$select save(s(3), m(2), null, jsonb_build_array(jsonb_build_object('id', t(4))))$$, '23502');
select t_fails('61-char label', $$select save(s(3), m(2), null, jsonb_build_array(jsonb_build_object('id', t(4), 'local_time', '08:00', 'label', repeat('a', 61))))$$, '23514');
select t_fails('medication that does not exist', $$select save(s(3), m(9), null, slots('4@08:00'))$$, '23514');
select t_rows('a refused save leaves nothing behind', $$select 1 from medication_schedules where id = s(3)$$, 0);
select t_rows('weekly is accepted', $$select save(s(3), m(2), null, slots('4@08:00'), 'weekly', null, '{1,3,5}')$$, 1);

-- ---- Privileges --------------------------------------------------------------------
select t_fails('cannot choose an owner', $$insert into medication_schedules (medication_id, user_id, frequency_type, timezone_mode, timezone, start_date) values (m(3), auth.uid(), 'daily', 'home', 'UTC', '2026-01-01')$$, '42501');
select t_fails('cannot choose a starting version', $$insert into medication_schedules (medication_id, version, frequency_type, timezone_mode, timezone, start_date) values (m(3), 9, 'daily', 'home', 'UTC', '2026-01-01')$$, '42501');
select t_fails('cannot change the owner', $$update medication_schedules set user_id = auth.uid(), version = version + 1$$, '42501');
select t_fails('cannot move a schedule to another medication', $$update medication_schedules set medication_id = m(3), version = version + 1$$, '42501');
select t_fails('cannot change a schedule id', $$update medication_schedules set id = gen_random_uuid(), version = version + 1$$, '42501');
select t_fails('cannot change the creation timezone', $$update medication_schedules set timezone = 'UTC', version = version + 1$$, '42501');
select t_fails('cannot backdate a schedule', $$update medication_schedules set effective_from = '2000-01-01', version = version + 1$$, '42501');
select t_fails('cannot backdate a slot', $$update schedule_slots set effective_from = '2000-01-01', version = version + 1$$, '42501');
select t_fails('cannot change a slot owner', $$update schedule_slots set user_id = auth.uid(), version = version + 1$$, '42501');
select t_fails('cannot move a slot', $$update schedule_slots set schedule_id = s(3), version = version + 1$$, '42501');
select t_fails('cannot hard delete a schedule', $$delete from medication_schedules$$, '42501');
select t_fails('cannot hard delete a slot', $$delete from schedule_slots$$, '42501');

-- ---- Versions ------------------------------------------------------------------------
select t_fails('update without a version bump', $$update medication_schedules set end_date = '2026-12-31' where id = s(1)$$, 'PT409');
select t_fails('version skipped ahead', $$update medication_schedules set version = version + 2 where id = s(1)$$, 'PT409');
select t_fails('version lowered', $$update medication_schedules set version = 0 where id = s(1)$$, 'PT409');
select t_fails('version null', $$update medication_schedules set version = null where id = s(1)$$, 'PT409');
select t_fails('slot changed without its schedule', $$update schedule_slots set local_time = '09:00', version = version + 1 where id = t(1)$$, 'PT409');
select t_fails('slot added without its schedule', $$insert into schedule_slots (schedule_id, local_time) values (s(1), '09:00')$$, 'PT409');
select t_fails('stale save', $$select save(s(1), m(1), 7, slots('1@09:00'))$$, 'PT409');
select t_fails('save under the wrong medication', $$select save(s(1), m(2), 1, slots('1@09:00'))$$, 'PT409');

-- ---- Editing ----------------------------------------------------------------------------
create temp table old_rows as select id, effective_from from schedule_slots union all select id, effective_from from medication_schedules;
select pg_sleep(0.01) \g /dev/null
select t_rows('edit one time, remove one, add one', $$select save(s(1), m(1), 1, slots('1@08:30', '2@14:00', '5@22:00'))$$, 1);
select t_rows('schedule is at version 2', $$select 1 from medication_schedules where id = s(1) and version = 2$$, 1);
select t_rows('edited slot keeps its id and gets a new effective date', $$select 1 from schedule_slots t join old_rows o using (id) where id = t(1) and t.local_time = '08:30' and t.version = 2 and t.effective_from > o.effective_from$$, 1);
select t_rows('unrelated slot is untouched', $$select 1 from schedule_slots t join old_rows o using (id) where id = t(2) and t.version = 1 and t.effective_from = o.effective_from$$, 1);
select t_rows('removed slot is kept as deleted', $$select 1 from schedule_slots where id = t(3) and deleted_at is not null$$, 1);
select t_rows('slot edits do not move the schedule effective date', $$select 1 from medication_schedules s join old_rows o using (id) where id = s(1) and s.effective_from = o.effective_from$$, 1);
select t_fails('a deleted slot id cannot come back', $$select save(s(1), m(1), 2, slots('3@20:00'))$$, '23505');
select t_fails('a slot of another schedule cannot be taken', $$select save(s(1), m(1), 2, slots('4@20:00'))$$, '23505');
select t_rows('a refused edit changes nothing', $$select 1 from schedule_slots where schedule_id = s(1) and deleted_at is null$$, 3);
select t_rows('changing the pattern', $$select save(s(1), m(1), 2, slots('1@08:30', '2@14:00', '5@22:00'), 'interval_days', 2)$$, 1);
select t_rows('pattern change moves the effective date', $$select 1 from medication_schedules s join old_rows o using (id) where id = s(1) and s.effective_from > o.effective_from$$, 1);

-- ---- User B, a guest --------------------------------------------------------------------
select set_config('request.jwt.claims', json_build_object('sub', :'B', 'role', 'authenticated', 'is_anonymous', true)::text, false) \g /dev/null
insert into medications (id, name) values (m(5), 'Guestacillin');
select t_rows('B cannot read A schedules', $$select 1 from medication_schedules$$, 0);
select t_rows('B cannot read A slots', $$select 1 from schedule_slots$$, 0);
select t_rows('B cannot pause A', $$update medication_schedules set is_active = false, version = version + 1$$, 0);
select t_rows('B cannot delete A', $$update medication_schedules set deleted_at = now(), version = version + 1$$, 0);
select t_rows('B cannot change A slots', $$update schedule_slots set local_time = '01:00', version = version + 1$$, 0);
select t_fails('B cannot save over A', $$select save(s(1), m(1), 3, slots('1@01:00'))$$, 'PT409');
select t_fails('B cannot schedule A medication', $$select save(s(6), m(1), null, slots('6@08:00'))$$, '23514');
select t_fails('B cannot add a slot to A schedule', $$insert into schedule_slots (schedule_id, local_time) values (s(1), '01:00')$$, 'PT409');
select t_rows('guest B can create own', $$select save(s(5), m(5), null, slots('7@08:00'))$$, 1);
select t_fails('B cannot take over A slot', $$select save(s(5), m(5), 1, slots('1@09:00'))$$, '23505');
select t_rows('B sees only own', $$select 1 from medication_schedules$$, 1);

-- ---- Signed out ---------------------------------------------------------------------------
select set_config('request.jwt.claims', '', false) \g /dev/null
select t_rows('no user: sees nothing', $$select 1 from medication_schedules$$, 0);
select t_fails('no user: cannot save', $$select save(s(6), m(1), null, slots('6@08:00'))$$, '23514');
reset role;
set role anon;
select t_fails('anon cannot read schedules', $$select 1 from medication_schedules$$, '42501');
select t_fails('anon cannot read slots', $$select 1 from schedule_slots$$, '42501');
select t_fails('anon cannot call the save function', $$select save_medication_schedule(null, null, null, null, null, null, null, null, null, null, null)$$, '42501');
reset role;

-- The ownership foreign keys hold even for a role that bypasses RLS.
select t_fails('foreign key refuses another owner for a schedule', $$insert into medication_schedules (medication_id, user_id, frequency_type, timezone_mode, timezone, start_date) values (m(3), '44444444-4444-4444-8444-444444444444', 'daily', 'home', 'UTC', '2026-01-01')$$, '23503');
begin;
update medication_schedules set version = version + 1 where id = s(1);
select t_fails('foreign key refuses another owner for a slot', $$insert into schedule_slots (schedule_id, user_id, local_time) values (s(1), '44444444-4444-4444-8444-444444444444', '01:00')$$, '23503');
rollback;

-- ---- Pause, archive, delete ------------------------------------------------------------------
set role authenticated;
select set_config('request.jwt.claims', json_build_object('sub', :'A', 'role', 'authenticated')::text, false) \g /dev/null
select t_rows('A untouched by B', $$select 1 from medication_schedules where id = s(1) and version = 3 and is_active$$, 1);
select t_rows('pause', $$update medication_schedules set is_active = false, version = 4 where id = s(1) and version = 3$$, 1);
create temp table paused as select effective_from from medication_schedules where id = s(1);
select pg_sleep(0.01) \g /dev/null
select t_rows('resume', $$update medication_schedules set is_active = true, version = 5 where id = s(1) and version = 4$$, 1);
select t_rows('resuming moves the effective date, so the pause is not filled in', $$select 1 from medication_schedules s, paused p where id = s(1) and s.effective_from > p.effective_from$$, 1);

select t_rows('archive the medication', $$update medications set is_active = false, version = 2 where id = m(1)$$, 1);
select t_rows('its schedule is paused and versioned', $$select 1 from medication_schedules where id = s(1) and not is_active and version = 6 and deleted_at is null$$, 1);
select t_fails('cannot resume while archived', $$update medication_schedules set is_active = true, version = 7 where id = s(1)$$, '23514');
select t_rows('restore the medication', $$update medications set is_active = true, version = 3 where id = m(1)$$, 1);
select t_rows('its schedule stays paused', $$select 1 from medication_schedules where id = s(1) and not is_active and version = 6$$, 1);
select t_rows('editing a paused schedule', $$select save(s(1), m(1), 6, slots('1@08:30'))$$, 1);
select t_rows('keeps it paused', $$select 1 from medication_schedules where id = s(1) and not is_active and version = 7$$, 1);

select t_rows('delete a schedule', $$update medication_schedules set deleted_at = now(), version = 8 where id = s(1) and version = 7$$, 1);
select t_rows('its slots are deleted too', $$select 1 from schedule_slots where schedule_id = s(1) and deleted_at is null$$, 0);
select t_rows('slot rows are kept', $$select 1 from schedule_slots where schedule_id = s(1)$$, 4);
select t_fails('a deleted schedule is final', $$update medication_schedules set deleted_at = null, version = 9 where id = s(1)$$, 'PT409');
select t_rows('a new schedule can follow a deleted one', $$select save(s(7), m(1), null, slots('8@08:00'))$$, 1);
select t_rows('delete the medication', $$update medications set deleted_at = now(), version = 4 where id = m(1)$$, 1);
select t_rows('no current schedule is left', $$select 1 from medication_schedules where medication_id = m(1) and deleted_at is null$$, 0);
select t_rows('no current slot is left', $$select 1 from schedule_slots where id = t(8) and deleted_at is null$$, 0);
select t_fails('cannot schedule a deleted medication', $$select save(s(8), m(1), null, slots('9@08:00'))$$, '23514');
select t_rows('other medications keep their schedule', $$select 1 from medication_schedules where id = s(3) and is_active and version = 1$$, 1);
reset role;

select t_rows('deleting the account removes its rows', $$delete from auth.users where id = '33333333-3333-4333-8333-333333333333'$$, 1);
select t_rows('only B schedule remains', $$select 1 from medication_schedules$$, 1);
select t_rows('only B slot remains', $$select 1 from schedule_slots$$, 1);
