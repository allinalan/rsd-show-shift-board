-- Coverage requests bound to a verified principal: STEP 5 (finding A3). Run as postgres only after SUNNY's v2 caller
-- is deployed and one real request through v2 has been read back in the coverage table (principal 'sunny:link:...').
revoke execute on function coverage_request(jsonb) from anon, authenticated;
-- read back (step 6). Expected, exactly these four rows:
--   coverage_request    | postgres     | EXECUTE
--   coverage_request    | service_role | EXECUTE
--   coverage_request_v2 | anon         | EXECUTE
--   coverage_request_v2 | postgres     | EXECUTE
select routine_name, grantee, privilege_type from information_schema.routine_privileges
 where routine_name like 'coverage_request%' order by 1, 2;
-- and per role (expected: anon f/t, authenticated f/f, service_role t/f):
select r, has_function_privilege(r, 'coverage_request(jsonb)', 'EXECUTE') as v1, has_function_privilege(r, 'coverage_request_v2(jsonb,text)', 'EXECUTE') as v2
  from unnest(array['anon', 'authenticated', 'service_role']) r;
-- Rollback: NOT a re-grant. coverage-rollback-pause.sql or coverage-rollback-disable.sql, then fix forward.
