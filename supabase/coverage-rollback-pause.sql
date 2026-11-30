-- Coverage requests (finding A3): ROLLBACK 1, "pause". Use at any step after step 2 if SUNNY's requests misbehave.
-- SUNNY's caller row goes inactive: coverage_request_v2 refuses every request ({ok:false, code:'caller'}; SUNNY tells
-- the rep to text a coordinator) and records nothing. Nothing is re-opened: the old anonymous coverage_request is NOT
-- granted back, and requests already on the board keep moving through the mini as before.
-- Why not "switch coverage off in settings": the mini's coverage tick re-publishes settings/division.coverage.on from
-- its own data/coverage-config.json every 15 minutes (07:00-21:00), so a database-only switch-off does not stick.
-- (To hide the button for weeks, set "on": false in rsd-shift-picking data/coverage-config.json as well.)
-- Run as postgres (Supabase SQL editor). Roll forward: update coverage_callers set active = true where name = 'sunny';
update coverage_callers set active = false where name = 'sunny';
do $$ begin
  if has_function_privilege('anon', 'coverage_request(jsonb)', 'EXECUTE') and exists (select 1 from pg_proc where proname = 'coverage_request_v2') then
    raise notice 'NOTE: anon still has EXECUTE on the old coverage_request(jsonb): step 3 (coverage-revoke-anon.sql) has not run yet';
  end if;
  if exists (select 1 from coverage_callers where active) then
    raise exception 'rollback incomplete: an active caller row remains (%)', (select string_agg(name, ', ') from coverage_callers where active);
  end if;
end $$;
-- read back (expected: sunny | f):
select name, active from coverage_callers order by name;
