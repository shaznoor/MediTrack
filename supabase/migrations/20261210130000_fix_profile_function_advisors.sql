-- MediTrack — Phase 2 advisor fixes for 20261210120000_profiles_auth.
-- 1) touch_updated_at: pin search_path (advisor: function_search_path_mutable).
-- 2) handle_new_user / touch_updated_at: revoke direct EXECUTE from API roles
--    (advisors: *_security_definer_function_executable). Trigger execution is
--    unaffected; these functions are only ever invoked by triggers.

create or replace function public.touch_updated_at()
 returns trigger
 language plpgsql
set search_path = ''
as $$
begin
  new.updated_at = now();
  return new;
end;
$$;

revoke execute on function public.handle_new_user() from public, anon, authenticated;
revoke execute on function public.touch_updated_at() from public, anon, authenticated;
