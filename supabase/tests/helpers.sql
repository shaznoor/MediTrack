-- Assertions shared by the database tests. TEST ONLY.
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
