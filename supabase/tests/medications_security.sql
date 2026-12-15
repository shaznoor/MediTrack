-- Two-user isolation, grants, constraints and concurrency for public.medications.
-- Fictional data only. Run via: node supabase/tests/run-local.mjs
\set ON_ERROR_STOP on
\set A '11111111-1111-4111-8111-111111111111'
\set B '22222222-2222-4222-8222-222222222222'

insert into auth.users (id, is_anonymous) values (:'A', false), (:'B', true);

-- Asserts that a statement fails with the given SQLSTATE.
create function public.t_fails(label text, stmt text, state text) returns void
language plpgsql as $$
begin
  begin
    execute stmt;
  exception when others then
    if sqlstate = state then raise notice 'PASS %', label; return; end if;
    raise exception 'FAIL %: expected %, got % (%)', label, state, sqlstate, sqlerrm;
  end;
  raise exception 'FAIL %: statement succeeded', label;
end $$;
-- Asserts how many rows a statement touches.
create function public.t_rows(label text, stmt text, expected int) returns void
language plpgsql as $$
declare n int;
begin
  execute stmt; get diagnostics n = row_count;
  if n <> expected then raise exception 'FAIL %: expected % rows, got %', label, expected, n; end if;
  raise notice 'PASS %', label;
end $$;
grant execute on all functions in schema public to anon, authenticated;

-- ---- User A ----------------------------------------------------------------
set role authenticated;
select set_config('request.jwt.claims', json_build_object('sub', :'A', 'role', 'authenticated')::text, false) \g /dev/null

select t_rows('A creates with only a name', $$insert into medications (id, name) values ('aaaaaaaa-0000-4000-8000-000000000001', 'Testacillin')$$, 1);
select t_rows('owner is taken from the session', $$select 1 from medications where user_id = auth.uid() and form is null and start_date is null and is_active and version = 1$$, 1);
select t_fails('retry with same id is rejected, not duplicated', $$insert into medications (id, name) values ('aaaaaaaa-0000-4000-8000-000000000001', 'Testacillin')$$, '23505');
select t_fails('cannot choose an owner on insert', $$insert into medications (name, user_id) values ('X', '22222222-2222-4222-8222-222222222222')$$, '42501');
select t_fails('cannot change the owner', $$update medications set user_id = '22222222-2222-4222-8222-222222222222'$$, '42501');
select t_fails('cannot change the id', $$update medications set id = gen_random_uuid()$$, '42501');
select t_fails('cannot change created_at', $$update medications set created_at = now()$$, '42501');
select t_fails('cannot change updated_at', $$update medications set updated_at = now()$$, '42501');
select t_fails('cannot hard delete', $$delete from medications$$, '42501');
select t_fails('cannot truncate', $$truncate medications$$, '42501');

select t_fails('blank name', $$insert into medications (name) values ('   ')$$, '23514');
select t_fails('121-char name', $$insert into medications (name) values (repeat('a', 121))$$, '23514');
select t_fails('null name', $$insert into medications (name) values (null)$$, '23502');
select t_fails('unsupported form', $$insert into medications (name, form) values ('X', 'potion')$$, '23514');
select t_fails('unsupported route', $$insert into medications (name, route) values ('X', 'telepathy')$$, '23514');
select t_fails('zero strength', $$insert into medications (name, dosage_amount) values ('X', 0)$$, '23514');
select t_fails('end before start', $$insert into medications (name, start_date, end_date) values ('X', '2026-02-02', '2026-02-01')$$, '23514');
select t_fails('501-char instructions', $$insert into medications (name, instructions) values ('X', repeat('a', 501))$$, '23514');
select t_fails('1001-char notes', $$insert into medications (name, notes) values ('X', repeat('a', 1001))$$, '23514');

select t_rows('update at the expected version', $$update medications set notes = 'n', version = 2 where id = 'aaaaaaaa-0000-4000-8000-000000000001' and version = 1$$, 1);
select t_rows('stale version updates nothing', $$update medications set notes = 'stale', version = 2 where id = 'aaaaaaaa-0000-4000-8000-000000000001' and version = 1$$, 0);
select t_rows('archive', $$update medications set is_active = false, version = 3 where id = 'aaaaaaaa-0000-4000-8000-000000000001' and version = 2$$, 1);
select t_rows('restore', $$update medications set is_active = true, version = 4 where id = 'aaaaaaaa-0000-4000-8000-000000000001' and version = 3$$, 1);

-- ---- User B (a guest) -------------------------------------------------------
select set_config('request.jwt.claims', json_build_object('sub', :'B', 'role', 'authenticated', 'is_anonymous', true)::text, false) \g /dev/null
select t_rows('B cannot read A', $$select 1 from medications$$, 0);
select t_rows('B cannot update A', $$update medications set name = 'hacked' where id = 'aaaaaaaa-0000-4000-8000-000000000001'$$, 0);
select t_rows('B cannot archive A', $$update medications set is_active = false where id = 'aaaaaaaa-0000-4000-8000-000000000001'$$, 0);
select t_rows('B cannot soft delete A', $$update medications set deleted_at = now() where id = 'aaaaaaaa-0000-4000-8000-000000000001'$$, 0);
select t_rows('guest B can create own', $$insert into medications (name) values ('Placebozol')$$, 1);
select t_rows('B sees only own', $$select 1 from medications$$, 1);

-- ---- Signed out -------------------------------------------------------------
select set_config('request.jwt.claims', '', false) \g /dev/null
select t_fails('authenticated role without a user cannot insert', $$insert into medications (name) values ('X')$$, '42501');
select t_rows('authenticated role without a user sees nothing', $$select 1 from medications$$, 0);
reset role;
set role anon;
select t_fails('anon cannot read', $$select 1 from medications$$, '42501');
select t_fails('anon cannot insert', $$insert into medications (name) values ('X')$$, '42501');
select t_fails('anon cannot update', $$update medications set name = 'X'$$, '42501');
reset role;

-- ---- A again: untouched by B, then soft delete ------------------------------
set role authenticated;
select set_config('request.jwt.claims', json_build_object('sub', :'A', 'role', 'authenticated')::text, false) \g /dev/null
select t_rows('A row unchanged by B', $$select 1 from medications where name = 'Testacillin' and version = 4 and is_active and deleted_at is null$$, 1);
select t_rows('A soft deletes', $$update medications set deleted_at = now(), version = 5 where version = 4$$, 1);
select t_rows('tombstone is retained', $$select 1 from medications where deleted_at is not null$$, 1);
reset role;

select t_rows('updated_at trigger fires', $$select 1 from medications where name = 'Testacillin' and updated_at > created_at$$, 1);
select t_rows('deleting the account removes its rows', $$delete from auth.users where id = '11111111-1111-4111-8111-111111111111'$$, 1);
select t_rows('only B remains', $$select 1 from medications$$, 1);
