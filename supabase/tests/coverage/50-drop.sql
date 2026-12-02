-- DROPS on the A3 footing (2026-12-02): supabase/drop-principal.sql. Phase given by psql variable :phase:
--   v2only  drop-principal.sql on a board that never had the old drop_request (the release Alan can do: skip drop-request.sql)
--   v1open  the old drop_request as Drop Shift (#53) shipped it: anon/authenticated may call it (the hole this closes)
--   closed  drop-principal.sql run again: the old one closed, v2 unchanged
\set S 'sunny'
select :'phase' = 'v2only' as is_v2only, :'phase' = 'v1open' as is_v1open, :'phase' = 'closed' as is_closed \gset
\if :is_v2only
select t.reset_window();
select t.check('D v2', 'the old drop_request was never created here', to_regprocedure('public.drop_request(jsonb)') is null);
select t.n_cov() as n0 \gset
select t.set_drop_on(false);
select t.check('D v2', 'drops switched off (the shipped state): SUNNY''s valid drop is refused, in words',
  t.why(t.api('anon', t.dv2(t.dreq('Avery Stone', jsonb_build_array(t.slot('test-expo', 0, 0, 0, 14)), t.link('Avery Stone')), t.secret(:'S')))) like 'Drop shift is switched off%');
select t.check('D v2', '... and wrote nothing', t.n_cov() = :n0);
select t.set_drop_on(true);
-- ---------- the valid drop ----------
select t.api('anon', t.dv2(t.dreq('Avery Stone', jsonb_build_array(t.slot('test-expo', 0, 0, 0, 14)), t.link('Avery Stone')), t.secret(:'S'))) as res \gset
select t.check('D v2', 'valid drop from SUNNY (anon key + caller secret + verified link): ok with an id', t.okv(:'res'::jsonb), :'res');
select (:'res'::jsonb)->'r'->>'id' as did \gset
select t.check('D v2', 'row: kind drop, requester, no cover, status new', t.cov(:'did')->>'kind' = 'drop' and t.cov(:'did')->>'requester' = 'Avery Stone' and t.cov(:'did')->>'cover' = '' and t.cov(:'did')->>'status' = 'new');
select t.check('D v2', 'row: via = sunny (the caller''s name, as before)', t.cov(:'did')->>'via' = 'sunny');
select t.check('D v2', 'row: principal = sunny:link:<the verified link''s sha256>', t.cov(:'did')->>'principal' = 'sunny:' || t.link('Avery Stone'));
select t.check('D v2', 'row: the slot normalised as drop_request does',
  t.cov(:'did')->'slots' = jsonb_build_array(jsonb_build_object('kind','show','event','test-expo','booth',0,'shift',0,'day',0,'date',t.day(14),'label','Test Expo')));
select t.check('D v2', 'changelog actor = sunny:drop_request_v2', t.last_actor(:'did') = 'sunny:drop_request_v2');
select t.check('D v2', 'a kiosk day drop also goes through', t.okv(t.api('anon', t.dv2(t.dreq('Drew Ellis', jsonb_build_array(t.kslot('2026-test-mall', 20)), t.link('Drew Ellis')), t.secret(:'S')))));
-- ---------- caller credential ----------
select t.n_cov() as n1 \gset
select t.check('D caller', 'no caller_secret (null): refused, code caller', t.api('anon', t.dv2(t.dreq('Casey Lin', jsonb_build_array(t.slot('test-expo', 0, 1, 0, 14)), t.link('Casey Lin')), null))->'r'->>'code' = 'caller');
select t.check('D caller', 'a wrong 64-hex secret: refused', t.api('anon', t.dv2(t.dreq('Casey Lin', jsonb_build_array(t.slot('test-expo', 0, 1, 0, 14)), t.link('Casey Lin')), encode(sha256('guess'::bytea), 'hex')))->'r'->>'code' = 'caller');
select t.check('D caller', 'the stored HASH sent as the secret: refused', t.api('anon', t.dv2(t.dreq('Casey Lin', jsonb_build_array(t.slot('test-expo', 0, 1, 0, 14)), t.link('Casey Lin')), t.callers()->0->>'secret_hash'))->'r'->>'code' = 'caller');
select t.add_caller('shorty', 'short-secret', true);
select t.check('D caller', 'a secret under 32 characters: refused even though its hash is an active row', t.api('anon', t.dv2(t.dreq('Casey Lin', jsonb_build_array(t.slot('test-expo', 0, 1, 0, 14)), t.link('Casey Lin')), 'short-secret'))->'r'->>'code' = 'caller');
select t.del_caller('shorty');
select t.set_caller(:'S', false);
select t.check('D caller', 'SUNNY''s caller paused (coverage-rollback-pause.sql): drops refuse SUNNY''s own secret too', t.api('anon', t.dv2(t.dreq('Casey Lin', jsonb_build_array(t.slot('test-expo', 0, 1, 0, 14)), t.link('Casey Lin')), t.secret(:'S')))->'r'->>'code' = 'caller');
select t.set_caller(:'S', true);
select t.check('D caller', 'every caller refusal wrote nothing', t.n_cov() = :n1);
-- ---------- the rep's verified link ----------
select t.check('D principal', 'no principal: refused, code principal', t.api('anon', t.dv2(t.dreq('Casey Lin', jsonb_build_array(t.slot('test-expo', 0, 1, 0, 14))), t.secret(:'S')))->'r'->>'code' = 'principal');
select t.check('D principal', 'link: + 63 hex: refused', t.api('anon', t.dv2(t.dreq('Casey Lin', jsonb_build_array(t.slot('test-expo', 0, 1, 0, 14)), left(t.link('Casey Lin'), 68)), t.secret(:'S')))->'r'->>'code' = 'principal');
select t.check('D principal', 'upper-case hex: refused', t.api('anon', t.dv2(t.dreq('Casey Lin', jsonb_build_array(t.slot('test-expo', 0, 1, 0, 14)), 'link:' || upper(substr(t.link('Casey Lin'), 6))), t.secret(:'S')))->'r'->>'code' = 'principal');
select t.check('D principal', 'already prefixed (sunny:link:...): refused', t.api('anon', t.dv2(t.dreq('Casey Lin', jsonb_build_array(t.slot('test-expo', 0, 1, 0, 14)), 'sunny:' || t.link('Casey Lin')), t.secret(:'S')))->'r'->>'code' = 'principal');
select t.check('D principal', 'every principal refusal wrote nothing', t.n_cov() = :n1);
-- ---------- who may call it at all ----------
select t.check('D grants', 'authenticated (any signed-in user) with the right secret: permission denied',
  t.denied(t.api('authenticated', t.dv2(t.dreq('Casey Lin', jsonb_build_array(t.slot('test-expo', 0, 1, 0, 14)), t.link('Casey Lin')), t.secret(:'S')), '{"email":"signed-in@example.com"}')));
select t.check('D grants', 'only anon may execute drop_request_v2 (Supabase''s default grants to authenticated and service_role taken back)',
  has_function_privilege('anon', 'drop_request_v2(jsonb,text)', 'EXECUTE') and not has_function_privilege('authenticated', 'drop_request_v2(jsonb,text)', 'EXECUTE')
  and not has_function_privilege('service_role', 'drop_request_v2(jsonb,text)', 'EXECUTE'));
-- ---------- every drop_request rule still holds on v2 ----------
select t.check('D rules', 'requester not allowed to ask: refused', t.why(t.api('anon', t.dv2(t.dreq('Morgan Diaz', jsonb_build_array(t.slot('test-expo', 0, 1, 0, 14)), t.link('Morgan Diaz')), t.secret(:'S')))) like 'Drop shift is not open to you yet%');
select t.check('D rules', 'two shifts at once: refused', t.why(t.api('anon', t.dv2(t.dreq('Casey Lin', jsonb_build_array(t.slot('test-expo', 0, 1, 0, 14), t.slot('test-expo', 0, 1, 1, 15)), t.link('Casey Lin')), t.secret(:'S')))) = 'Drop one shift at a time.');
select t.check('D rules', 'a shift today: refused', t.why(t.api('anon', t.dv2(t.dreq('Casey Lin', jsonb_build_array(t.slot('test-expo', 0, 1, 0, 0)), t.link('Casey Lin')), t.secret(:'S')))) like 'That shift is today%');
select t.check('D rules', 'a second drop on the same shift: refused', t.why(t.api('anon', t.dv2(t.dreq('Avery Stone', jsonb_build_array(t.slot('test-expo', 0, 0, 0, 14)), t.link('Avery Stone')), t.secret(:'S')))) like 'That shift already has a request waiting%');
select t.check('D rules', 'a coverage ask on a shift with a drop waiting: refused (one table, one lock)',
  t.why(t.api('anon', t.v2(t.req('Avery Stone', 'Morgan Diaz', jsonb_build_array(t.slot('test-expo', 0, 0, 0, 14)), t.link('Avery Stone')), t.secret(:'S')))) like 'One of those shifts already has a coverage request waiting%');
select t.check('D rules', 'a malformed slot: refused in words', t.why(t.api('anon', t.dv2(t.dreq('Casey Lin', jsonb_build_array(jsonb_build_object('kind','show','event','test-expo','booth','x','shift',1,'day',0,'date',t.day(14))), t.link('Casey Lin')), t.secret(:'S')))) like 'That request did not come through right%');
select t.check('D rules', 'the mini moves a drop on (merge_doc, service key); principal and via survive',
  t.api('service_role', format($q$select merge_doc('coverage', %L, '{"status":"waiting-approval"}'::jsonb, 'service:coverage')$q$, :'did'))->'r'->>'principal' = 'sunny:' || t.link('Avery Stone'));
\endif
\if :is_v1open
select t.check('D before', 'the old drop_request is there, callable by anon (as #53 shipped it)', has_function_privilege('anon', 'drop_request(jsonb)', 'EXECUTE'));
select t.check('D before', 'THE HOLE: with drops on, anon records a drop in any rep''s name with no secret and no link',
  t.okv(t.api('anon', t.dv1(t.dreq('Riley Park', jsonb_build_array(t.slot('test-expo', 0, 1, 1, 15)))))));
select t.close_all();
\endif
\if :is_closed
select t.n_cov() as n2 \gset
select t.check('D closed', 'anon calling the old drop_request(p): permission denied (PostgREST 401)', t.denied(t.api('anon', t.dv1(t.dreq('Riley Park', jsonb_build_array(t.slot('test-expo', 0, 1, 1, 15)))))));
select t.check('D closed', 'authenticated calling the old drop_request(p): permission denied',
  t.denied(t.api('authenticated', t.dv1(t.dreq('Riley Park', jsonb_build_array(t.slot('test-expo', 0, 1, 1, 15)))), '{"email":"signed-in@example.com"}')));
select t.check('D closed', 'neither wrote anything', t.n_cov() = :n2);
select t.check('D closed', 'SUNNY on drop_request_v2 still works', t.okv(t.api('anon', t.dv2(t.dreq('Riley Park', jsonb_build_array(t.slot('test-expo', 0, 1, 1, 15)), t.link('Riley Park')), t.secret(:'S')))));
select t.check('D closed', 'grants: anon v2 only; no API role on the old one',
  has_function_privilege('anon', 'drop_request_v2(jsonb,text)', 'EXECUTE')
  and not exists (select 1 from unnest(array['anon','authenticated']) r where has_function_privilege(r, 'drop_request(jsonb)', 'EXECUTE'))
  and not has_function_privilege('authenticated', 'drop_request_v2(jsonb,text)', 'EXECUTE'));
select t.set_drop_on(false);
select t.check('D closed', 'the mini switches drops off again: v2 refuses, in words', t.why(t.api('anon', t.dv2(t.dreq('Casey Lin', jsonb_build_array(t.slot('test-expo', 0, 1, 0, 14)), t.link('Casey Lin')), t.secret(:'S')))) like 'Drop shift is switched off%');
\endif
