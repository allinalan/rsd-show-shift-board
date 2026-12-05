-- Coverage requests (finding A3): ROLLBACK 2, "disable the write". Use if rollback 1 is not enough (for example the
-- secret leaked and a new one is not ready). Nobody can call coverage_request_v2 any more (PostgREST answers 401/403);
-- the old anonymous coverage_request is NOT granted back. Requests already on the board keep moving through the mini.
-- Run as postgres. Roll forward: grant execute on function coverage_request_v2(jsonb, text) to anon;
revoke execute on function coverage_request_v2(jsonb, text) from public, anon, authenticated, service_role;
do $$ begin
  if has_function_privilege('anon', 'coverage_request_v2(jsonb,text)', 'EXECUTE') or has_function_privilege('authenticated', 'coverage_request_v2(jsonb,text)', 'EXECUTE') then
    raise exception 'rollback incomplete: an API role can still execute coverage_request_v2';
  end if;
end $$;
-- read back (expected: no anon / authenticated row for either function):
select routine_name, grantee, privilege_type from information_schema.routine_privileges
 where routine_name like 'coverage_request%' order by 1, 2;
