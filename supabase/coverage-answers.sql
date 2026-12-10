-- ---------- answering a coverage request in SUNNY (2026-12-08) ----------
-- Alan, 2026-12-08: "in order for the change to go through the approval has to be done by the other rep within Sunny
-- AND then I get a notification on my end in Sunny". Before this, the rep asked to cover answered by text (YES / NO) and
-- the mini read Messages. Now, for a request the mini marks `answerIn: "sunny"` (2026-12-10: nobody is texted at all;
-- "I don't want more texts going out"):
--   - the rep asked to cover answers in SUNNY, on their own private link: coverage_answer_v2 records `answer` on the row;
--   - for a swap on an Elite show (the mini's approveEventTiers; Alan's own never), Alan approves in SUNNY after that
--     yes: coverage_decide_v2 records `decision` on the row.
-- Both functions only RECORD. The mini (rsd-shift-picking coverage.js) reads the row every minute, moves the shifts with
-- set_slot and writes status, why and moved, as it always has. Nothing here touches the schedule or a status.
--
-- Who may call (finding A3, the same footing as coverage_request_v2): SUNNY's caller secret (its sha256 is an active row
-- of coverage_callers) on behalf of a link SUNNY verified (p.principal = 'link:<sha256 of that rep's link>'). The database
-- cannot see the link: SUNNY checks that the link is the cover's (or Alan's) before it calls, and both are recorded, so
-- every answer names the caller and the link that gave it. On top of that the database itself refuses:
--   - an answer from the link that made the request (a rep can't say yes for their own cover),
--   - an answer naming anyone but the row's cover, to a drop, to a row not answered in SUNNY, not waiting on its cover,
--     or already answered (one answer, final);
--   - a decision from anyone not in settings/division.coverage.approvers (the mini publishes Alan's board spelling), on a
--     row that is not waiting for approval after the cover's yes, from the requester's own link, or a second decision.
--
-- Release (each step read back before the next):
--   - AFTER coverage_callers holds SUNNY's active row (coverage-principal.sql or charge-requests.sql made the table; the
--     live project has had the 'sunny' row since 2026-12-06). This file stops with an error otherwise.
--   - BEFORE SUNNY's answer deploy (sunny-bot coverage/answer-in-sunny) and before `"answerIn": "sunny"` in
--     rsd-shift-picking data/coverage-config.json ("alan" = only his own requests, his test swap; "sunny" = all).
--     Until the mini marks a row answerIn sunny, both functions refuse it.
-- Rollback keeps the protection: `"answerIn": "text"` in the mini's config (new requests are answered by text again), or
-- `revoke execute on function coverage_answer_v2(jsonb, text), coverage_decide_v2(jsonb, text) from anon;`, or
-- coverage-rollback-pause.sql (SUNNY's caller row inactive: every v2 function refuses, code caller).
-- Run as postgres. Safe to run again. Executed on the local live mirror: supabase/tests/run-db-tests.sh (ANSWER steps).
-- Also in supabase/schema.sql.
do $$ begin
  if to_regclass('public.coverage_callers') is null then
    raise exception 'run coverage-principal.sql (and add SUNNY''s caller row) first: the answer functions check their caller against coverage_callers';
  end if;
end $$;

create or replace function coverage_answer_v2(p jsonb, caller_secret text) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  caller text; principal text; d jsonb; ans text; days jsonb := '[]'::jsonb; n int; x jsonb; i int; cov text;
  unavailable constant text := 'Answering in SUNNY isn''t available right now. Text a coordinator.';
  bad constant text := 'That answer did not come through right. Try again from SUNNY.';
begin
  -- who is answering (as coverage_request_v2): SUNNY, on behalf of a link it verified
  if length(coalesce(caller_secret, '')) >= 32 then
    select c.name into caller from coverage_callers c
     where c.active and c.secret_hash = encode(sha256(convert_to(caller_secret, 'UTF8')), 'hex');
  end if;
  if caller is null then return jsonb_build_object('ok', false, 'why', unavailable, 'code', 'caller'); end if;
  principal := coalesce(p->>'principal', '');
  if principal !~ '^link:[0-9a-f]{64}$' then return jsonb_build_object('ok', false, 'why', unavailable, 'code', 'principal'); end if;
  if p is null or jsonb_typeof(p) <> 'object' or coalesce(p->>'id', '') !~ '^cv-[0-9a-z-]{8,40}$' then
    return jsonb_build_object('ok', false, 'why', bad, 'code', 'input');
  end if;
  select data into d from coverage where id = p->>'id' for update;      -- one answer at a time per request; the mini's merge waits
  if d is null then return jsonb_build_object('ok', false, 'why', 'That request is not on the board any more.', 'code', 'gone'); end if;
  if coalesce(d->>'kind', 'coverage') = 'drop' then
    return jsonb_build_object('ok', false, 'why', 'That request can''t be answered here.', 'code', 'drop');
  end if;
  cov := btrim(coalesce(p->>'cover', ''));
  if cov = '' or lower(cov) <> lower(coalesce(d->>'cover', '')) then
    return jsonb_build_object('ok', false, 'why', 'That request was not sent to you.', 'code', 'not_yours');
  end if;
  if caller || ':' || principal = coalesce(d->>'principal', '') then     -- the link that asked can't answer for the cover
    return jsonb_build_object('ok', false, 'why', 'That request was not sent to you.', 'code', 'not_yours');
  end if;
  if d ? 'answer' then return jsonb_build_object('ok', false, 'why', 'You already answered this one.', 'code', 'answered'); end if;
  if coalesce(d->>'answerIn', '') <> 'sunny' then
    return jsonb_build_object('ok', false, 'why', 'That request is answered by text, not here.', 'code', 'not_sunny');
  end if;
  if coalesce(d->>'status', '') <> 'asking-cover' then
    return jsonb_build_object('ok', false, 'why', 'That request isn''t waiting on an answer any more.', 'code', 'closed');
  end if;
  n := case when jsonb_typeof(d->'slots') = 'array' then jsonb_array_length(d->'slots') else 0 end;
  if n < 1 then return jsonb_build_object('ok', false, 'why', bad, 'code', 'input'); end if;
  ans := coalesce(p->>'answer', '');
  if ans = 'days' then
    -- some of the shifts: their places in the request's own list, each once
    if jsonb_typeof(p->'days') is distinct from 'array' or jsonb_array_length(p->'days') not between 1 and n then
      return jsonb_build_object('ok', false, 'why', 'Pick the days you can work.', 'code', 'input');
    end if;
    for x in select value from jsonb_array_elements(p->'days') loop
      if jsonb_typeof(x) <> 'number' or x::text !~ '^\d{1,2}$' then return jsonb_build_object('ok', false, 'why', bad, 'code', 'input'); end if;
      i := x::text::int;
      if i >= n or days @> jsonb_build_array(i) then return jsonb_build_object('ok', false, 'why', bad, 'code', 'input'); end if;
      days := days || jsonb_build_array(i);
    end loop;
    select coalesce(jsonb_agg(v order by v::text::int), '[]'::jsonb) into days from jsonb_array_elements(days) v;
    if jsonb_array_length(days) = n then ans := 'yes'; end if;           -- every day picked is a plain yes
  elsif ans = 'yes' then
    select coalesce(jsonb_agg(g), '[]'::jsonb) into days from generate_series(0, n - 1) g;
  elsif ans <> 'no' then
    return jsonb_build_object('ok', false, 'why', bad, 'code', 'input');
  end if;
  perform set_config('board.actor', caller || ':coverage_answer_v2', true);
  update coverage set data = data || jsonb_build_object(
    'answer', jsonb_build_object('kind', ans, 'days', days, 'by', d->>'cover', 'principal', caller || ':' || principal, 'at', to_jsonb(now())),
    'updatedAt', to_jsonb(now()))
   where id = p->>'id';
  return jsonb_build_object('ok', true, 'id', p->>'id', 'answer', ans, 'days', days);
end $$;
-- Supabase's default privileges grant EXECUTE on a new function to anon, authenticated AND service_role: take all of it
-- back, then give it to anon only (SUNNY's key). The caller secret is checked inside; no table access comes with it.
revoke all on function coverage_answer_v2(jsonb, text) from public, anon, authenticated, service_role;
grant execute on function coverage_answer_v2(jsonb, text) to anon;

create or replace function coverage_decide_v2(p jsonb, caller_secret text) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  caller text; principal text; d jsonb; st jsonb; who text; act text;
  unavailable constant text := 'Approving in SUNNY isn''t available right now. Reply approve in the Slack thread.';
  bad constant text := 'That did not come through right. Try again from SUNNY.';
begin
  if length(coalesce(caller_secret, '')) >= 32 then
    select c.name into caller from coverage_callers c
     where c.active and c.secret_hash = encode(sha256(convert_to(caller_secret, 'UTF8')), 'hex');
  end if;
  if caller is null then return jsonb_build_object('ok', false, 'why', unavailable, 'code', 'caller'); end if;
  principal := coalesce(p->>'principal', '');
  if principal !~ '^link:[0-9a-f]{64}$' then return jsonb_build_object('ok', false, 'why', unavailable, 'code', 'principal'); end if;
  if p is null or jsonb_typeof(p) <> 'object' or coalesce(p->>'id', '') !~ '^cv-[0-9a-z-]{8,40}$' then
    return jsonb_build_object('ok', false, 'why', bad, 'code', 'input');
  end if;
  act := coalesce(p->>'action', '');
  if act not in ('approve', 'decline') then return jsonb_build_object('ok', false, 'why', bad, 'code', 'input'); end if;
  -- only the people the mini publishes as approvers (Alan's board spelling)
  who := btrim(coalesce(p->>'approver', ''));
  select data into st from settings where id = 'division';
  if who = '' or st is null or jsonb_typeof(st->'coverage'->'approvers') is distinct from 'array' or not (st->'coverage'->'approvers') ? who then
    return jsonb_build_object('ok', false, 'why', 'Only a coordinator can approve these.', 'code', 'not_approver');
  end if;
  select data into d from coverage where id = p->>'id' for update;
  if d is null then return jsonb_build_object('ok', false, 'why', 'That request is not on the board any more.', 'code', 'gone'); end if;
  if coalesce(d->>'kind', 'coverage') = 'drop' then
    return jsonb_build_object('ok', false, 'why', 'Drops are approved in Slack.', 'code', 'drop');
  end if;
  if caller || ':' || principal = coalesce(d->>'principal', '') then
    return jsonb_build_object('ok', false, 'why', 'Your own request doesn''t need your approve.', 'code', 'own');
  end if;
  if d ? 'decision' then return jsonb_build_object('ok', false, 'why', 'Already decided.', 'code', 'decided'); end if;
  if coalesce(d->>'answerIn', '') <> 'sunny' or coalesce(d->>'status', '') <> 'waiting-approval'
     or coalesce(d->'answer'->>'kind', '') not in ('yes', 'days') then
    return jsonb_build_object('ok', false, 'why', 'That request isn''t waiting on your approve.', 'code', 'closed');
  end if;
  perform set_config('board.actor', caller || ':coverage_decide_v2', true);
  update coverage set data = data || jsonb_build_object(
    'decision', jsonb_build_object('action', act, 'by', who, 'principal', caller || ':' || principal, 'at', to_jsonb(now())),
    'updatedAt', to_jsonb(now()))
   where id = p->>'id';
  return jsonb_build_object('ok', true, 'id', p->>'id', 'action', act);
end $$;
revoke all on function coverage_decide_v2(jsonb, text) from public, anon, authenticated, service_role;
grant execute on function coverage_decide_v2(jsonb, text) to anon;

do $$ begin
  if has_function_privilege('authenticated', 'coverage_answer_v2(jsonb,text)', 'EXECUTE') or has_function_privilege('service_role', 'coverage_answer_v2(jsonb,text)', 'EXECUTE')
     or has_function_privilege('authenticated', 'coverage_decide_v2(jsonb,text)', 'EXECUTE') or has_function_privilege('service_role', 'coverage_decide_v2(jsonb,text)', 'EXECUTE') then
    raise exception 'an answer function is executable by a role other than anon';
  end if;
end $$;
-- read back. Expected exactly: coverage_answer_v2 | anon | EXECUTE, coverage_answer_v2 | postgres | EXECUTE,
-- coverage_decide_v2 | anon | EXECUTE, coverage_decide_v2 | postgres | EXECUTE.
select routine_name, grantee, privilege_type from information_schema.routine_privileges
 where routine_name in ('coverage_answer_v2', 'coverage_decide_v2') order by 1, 2;
