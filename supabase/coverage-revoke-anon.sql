-- Coverage requests bound to a verified principal: STEP 3 of 3 (finding A3). Run only after SUNNY's v2 caller is
-- deployed and one real request through v2 has been read back in the coverage table (principal 'sunny:link:...').
revoke execute on function coverage_request(jsonb) from anon, authenticated;
-- read back (expected: coverage_request has no anon/authenticated row; coverage_request_v2 has anon EXECUTE only):
--   select routine_name, grantee, privilege_type from information_schema.routine_privileges
--    where routine_name like 'coverage_request%' order by 1, 2;
-- Rollback: NOT a re-grant. Switch coverage off (settings division.coverage.on = false) and fix forward.
