-- The approval flow and the mini's coverage agent (rsd-shift-picking coverage.js via board-api.mjs, service key,
-- actor service:coverage), on the migrated database (after step 5). Query shapes copied from board-api.mjs:
--   coverage.byStatus  GET coverage?select=id,data&data->>status=in.(...)&order=id
--   coverage.patch     POST rpc/merge_doc {tbl:'coverage', doc_id, patch, actor}
--   setSlot            POST rpc/set_slot {p_event, p_booth, p_shift, p_day, p_seen, p_value, p_actor}
--   mergeSettings      POST rpc/merge_doc {tbl:'settings', doc_id:'division', patch:{coverage:{...}}, actor}
--   patchKiosk         POST rpc/merge_doc {tbl:'kiosks', ...}
\set S 'sunny'
select t.api('anon', t.v2(t.req('Skyler West', 'Morgan Diaz', jsonb_build_array(t.slot('test-expo', 1, 0, 1, 15)), t.link('Skyler West')), t.secret(:'S'))) as res \gset
select (:'res'::jsonb)->'r'->>'id' as fid \gset
select t.check('M flow', 'SUNNY records Skyler''s request (Skyler''s own slot: booth B, 10-2, day 2)', t.okv(:'res'::jsonb), :'res');
select t.check('M flow', 'byStatus(new) as the mini sees it includes it', (t.api('service_role', format($q$select coalesce(jsonb_agg(id order by id), '[]'::jsonb) from coverage where data->>'status' in ('new') and id = %L$q$, :'fid'))->'r') = jsonb_build_array(:'fid'));
select t.api('service_role', format($q$select merge_doc('coverage', %L, '{"status":"waiting-approval","code":"CV-T1","updatedAt":"x"}'::jsonb, 'service:coverage')$q$, :'fid')) as m1 \gset
select t.check('M flow', 'the mini moves it to waiting-approval through merge_doc; principal and via survive the merge',
  ((:'m1'::jsonb)->>'ok')::boolean and (:'m1'::jsonb)->'r'->>'status' = 'waiting-approval' and (:'m1'::jsonb)->'r'->>'principal' = 'sunny:' || t.link('Skyler West') and (:'m1'::jsonb)->'r'->>'via' = 'sunny', :'m1');
select t.check('M flow', 'changelog names the mini (service:coverage)', t.last_actor(:'fid') = 'service:coverage');
select t.check('M flow', 'while it waits for approval the slot stays blocked for a new request',
  t.why(t.api('anon', t.v2(t.req('Jordan Reyes', 'Quinn Hale', jsonb_build_array(t.slot('test-expo', 1, 0, 1, 15)), t.link('Jordan Reyes')), t.secret(:'S')))) like 'One of those shifts already has a coverage request waiting%');
select t.check('M flow', 'approve -> asking-requester -> asking-cover (merge_doc, service key)',
  t.api('service_role', format($q$select merge_doc('coverage', %L, '{"status":"asking-requester"}'::jsonb, 'service:coverage')$q$, :'fid'))->'r'->>'status' = 'asking-requester'
  and t.api('service_role', format($q$select merge_doc('coverage', %L, '{"status":"asking-cover"}'::jsonb, 'service:coverage')$q$, :'fid'))->'r'->>'status' = 'asking-cover');
select t.api('service_role', $q$select set_slot('test-expo', 1, 0, 1, '{"rep":"Skyler West","ft":[]}'::jsonb, '{"rep":"Morgan Diaz","ft":[]}'::jsonb, 'service:coverage')$q$) as mv \gset
select t.check('M flow', 'both said YES: the mini moves the slot with set_slot (seen Skyler -> Morgan)', ((:'mv'::jsonb)->>'ok')::boolean and (:'mv'::jsonb)->'r'->>'ok' = 'true', :'mv');
select t.check('M flow', 'the board now shows Morgan in that slot', (t.api('anon', $q$select data->'booths'->1->'shifts'->0->'slots'->1 from events where id = 'test-expo'$q$)->'r'->>'rep') = 'Morgan Diaz');
select t.check('M flow', 'done, with moved recorded', t.api('service_role', format($q$select merge_doc('coverage', %L, '{"status":"done","moved":[{"day":1}]}'::jsonb, 'service:coverage')$q$, :'fid'))->'r'->>'status' = 'done');
select t.check('M flow', 'after done the slot is free to ask about again (Jordan, through v2)',
  t.okv(t.api('anon', t.v2(t.req('Jordan Reyes', 'Quinn Hale', jsonb_build_array(t.slot('test-expo', 1, 0, 1, 15)), t.link('Jordan Reyes')), t.secret(:'S')))));
select t.check('M flow', 'a stale move is refused, not forced (set_slot seen Skyler, slot now Morgan): changed',
  t.api('service_role', $q$select set_slot('test-expo', 1, 0, 1, '{"rep":"Skyler West","ft":[]}'::jsonb, '{"rep":"Quinn Hale","ft":[]}'::jsonb, 'service:coverage')$q$)->'r'->>'why' = 'changed');
select t.check('M flow', 'the mini refuses a request it cannot match (status refused + why) and the slot frees',
  t.api('service_role', $q$select merge_doc('coverage', (select id from coverage where data->>'requester' = 'Jordan Reyes' and data->'slots' @> '[{"booth":1,"shift":0,"day":1}]' and data->>'status' = 'new'), '{"status":"refused","why":"test"}'::jsonb, 'service:coverage')$q$)->'r'->>'status' = 'refused');
select t.check('M flow', 'publish who may ask (mergeSettings, service key) still works',
  t.api('service_role', $q$select merge_doc('settings', 'division', jsonb_build_object('coverage', (select data->'coverage' from settings where id = 'division') || '{"updatedAt":"2026-11-30T01:00:00Z"}'), 'service:coverage')$q$)->'r'->'coverage'->>'updatedAt' = '2026-11-30T01:00:00Z');
select t.check('M flow', 'patchKiosk (merge_doc kiosks, service key) still works',
  t.api('service_role', $q$select merge_doc('kiosks', '2026-test-mall', '{"note":"t"}'::jsonb, 'service:coverage')$q$)->'r'->>'note' = 't');
select t.check('M flow', 'anon still cannot patch a request (merge_doc: not an editor)',
  t.denied(t.api('anon', format($q$select merge_doc('coverage', %L, '{"status":"done"}'::jsonb)$q$, :'fid'))));
select t.check('M flow', 'an editor (coordinator on the board page) can still cancel a request (coverage_write policy)',
  t.api('authenticated', format($q$select merge_doc('coverage', %L, '{"status":"cancelled"}'::jsonb)$q$, :'fid'), '{"email":"coord@example.test"}')->'r'->>'status' = 'cancelled');
-- left open on purpose: the rollback checks need one request still on the board
select t.check('M flow', 'one more request left open for the rollback checks', t.okv(t.api('anon', t.v2(t.req('Drew Ellis', 'Quinn Hale', jsonb_build_array(t.kslot('2026-test-mall', 21)), t.link('Drew Ellis')), t.secret(:'S')))));
