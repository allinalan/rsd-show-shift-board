-- Asking the team in SUNNY (coverage-open.sql, 2026-12-17): an open ask goes to the names SUNNY offered; the first yes
-- takes it. Runs AS the API (authenticator) after the ANSWER steps; phase 'open' right after the paste, 'paused' with
-- SUNNY's caller row inactive, 'revoked' after anon loses EXECUTE.
\set S 'sunny'
\if :{?phase}
\else
\set phase open
\endif
select :'phase' = 'open' as is_open \gset
select :'phase' = 'paused' as is_paused \gset
select :'phase' = 'revoked' as is_revoked \gset

\if :is_open
select t.reset_window();
select t.check('OPEN grants', 'coverage_open_v1 and coverage_take_v1: anon may execute',
  has_function_privilege('anon', 'coverage_open_v1(jsonb,text)', 'EXECUTE') and has_function_privilege('anon', 'coverage_take_v1(jsonb,text)', 'EXECUTE'));
select t.check('OPEN grants', 'authenticated and service_role may not (Supabase''s default grant taken back)',
  not has_function_privilege('authenticated', 'coverage_open_v1(jsonb,text)', 'EXECUTE') and not has_function_privilege('authenticated', 'coverage_take_v1(jsonb,text)', 'EXECUTE')
  and not has_function_privilege('service_role', 'coverage_open_v1(jsonb,text)', 'EXECUTE') and not has_function_privilege('service_role', 'coverage_take_v1(jsonb,text)', 'EXECUTE'));

-- the switch: settings/division.coverage.open is not set yet (the mini ships it false)
select t.check('OPEN', 'open not switched on: an ask is refused (code off)',
  t.code(t.api('anon', t.ov1(t.oreq('Casey Lin', jsonb_build_array(t.slot('test-expo', 0, 1, 0, 14)), '["Morgan Diaz"]', t.link('Casey Lin')), t.secret(:'S')))) = 'off');
select t.set_open_on(true);
select t.check('OPEN', 'wrong caller secret: code caller',
  t.code(t.api('anon', t.ov1(t.oreq('Casey Lin', jsonb_build_array(t.slot('test-expo', 0, 1, 0, 14)), '["Morgan Diaz"]', t.link('Casey Lin')), repeat('0', 64)))) = 'caller');
select t.check('OPEN', 'no verified link: code principal',
  t.code(t.api('anon', t.ov1(t.oreq('Casey Lin', jsonb_build_array(t.slot('test-expo', 0, 1, 0, 14)), '["Morgan Diaz"]', 'Casey'), t.secret(:'S')))) = 'principal');
select t.check('OPEN', 'someone not on the requesters list: code requester',
  t.code(t.api('anon', t.ov1(t.oreq('Morgan Diaz', jsonb_build_array(t.slot('test-expo', 0, 1, 0, 14)), '["Quinn Hale"]', t.link('Morgan Diaz')), t.secret(:'S')))) = 'requester');
select t.check('OPEN', 'an offered name not on the cover list: code offered',
  t.code(t.api('anon', t.ov1(t.oreq('Casey Lin', jsonb_build_array(t.slot('test-expo', 0, 1, 0, 14)), '["Morgan Diaz","Riley Park"]', t.link('Casey Lin')), t.secret(:'S')))) = 'offered');
select t.check('OPEN', 'the asker among the offered: code offered',
  t.code(t.api('anon', t.ov1(t.oreq('Avery Stone', jsonb_build_array(t.slot('test-expo', 0, 0, 0, 14)), '["Morgan Diaz","avery stone"]', t.link('Avery Stone')), t.secret(:'S')))) = 'offered');
select t.check('OPEN', 'the same name twice: code offered',
  t.code(t.api('anon', t.ov1(t.oreq('Casey Lin', jsonb_build_array(t.slot('test-expo', 0, 1, 0, 14)), '["Morgan Diaz","morgan diaz"]', t.link('Casey Lin')), t.secret(:'S')))) = 'offered');
select t.check('OPEN', 'nobody offered: code offered',
  t.code(t.api('anon', t.ov1(t.oreq('Casey Lin', jsonb_build_array(t.slot('test-expo', 0, 1, 0, 14)), '[]', t.link('Casey Lin')), t.secret(:'S')))) = 'offered');
select t.check('OPEN', 'two shifts in one ask: code input (each shift goes out on its own)',
  t.code(t.api('anon', t.ov1(t.oreq('Casey Lin', jsonb_build_array(t.slot('test-expo', 0, 1, 0, 14), t.slot('test-expo', 0, 1, 1, 15)), '["Morgan Diaz"]', t.link('Casey Lin')), t.secret(:'S')))) = 'input');
select t.check('OPEN', 'a shift today or past: code date',
  t.code(t.api('anon', t.ov1(t.oreq('Casey Lin', jsonb_build_array(t.slot('test-expo', 0, 1, 0, 0)), '["Morgan Diaz"]', t.link('Casey Lin')), t.secret(:'S')))) = 'date');

-- O1: Casey asks the team for one shift; Morgan and Quinn are offered
select t.api('anon', t.ov1(t.oreq('Casey Lin', jsonb_build_array(t.slot('test-expo', 0, 1, 0, 14)), '["Morgan Diaz","Quinn Hale"]', t.link('Casey Lin')), t.secret(:'S'))) as o1 \gset
select (:'o1'::jsonb)->'r'->>'id' as oid1 \gset
select t.check('OPEN', 'O1 recorded', t.okv(:'o1'::jsonb), :'o1');
select t.check('OPEN', 'the row: open, no cover, the offered names, status new, SUNNY + Casey''s link',
  t.cov(:'oid1')->>'open' = 'true' and t.cov(:'oid1')->>'cover' = '' and t.cov(:'oid1')->'offered' = '["Morgan Diaz","Quinn Hale"]'::jsonb
  and t.cov(:'oid1')->>'status' = 'new' and t.cov(:'oid1')->>'via' = 'sunny' and t.cov(:'oid1')->>'principal' = 'sunny:' || t.link('Casey Lin')
  and jsonb_array_length(t.cov(:'oid1')->'slots') = 1 and not (t.cov(:'oid1') ? 'kind'));
select t.check('OPEN', 'changelog names SUNNY''s open function', t.last_actor(:'oid1') = 'sunny:coverage_open_v1');
select t.check('OPEN', 'the same shift again: code slot',
  t.code(t.api('anon', t.ov1(t.oreq('Casey Lin', jsonb_build_array(t.slot('test-expo', 0, 1, 0, 14)), '["Morgan Diaz"]', t.link('Casey Lin')), t.secret(:'S')))) = 'slot');
select t.check('OPEN', 'a one-person request on that shift is refused too (the open ask holds the slot)',
  not t.okv(t.api('anon', t.v2(t.req('Casey Lin', 'Quinn Hale', jsonb_build_array(t.slot('test-expo', 0, 1, 0, 14)), t.link('Casey Lin')), t.secret(:'S'))))
  and t.n_open_slot('test-expo', 0, 1, 0) = 1);

-- taking it
select t.check('TAKE', 'wrong caller secret: code caller', t.code(t.api('anon', t.tk1(t.take(:'oid1', 'Morgan Diaz', t.link('Morgan Diaz')), repeat('1', 64)))) = 'caller');
select t.check('TAKE', 'no verified link: code principal', t.code(t.api('anon', t.tk1(t.take(:'oid1', 'Morgan Diaz', 'Morgan'), t.secret(:'S')))) = 'principal');
select t.check('TAKE', 'an id that is not a request id: code input', t.code(t.api('anon', t.tk1(t.take('x; drop table coverage', 'Morgan Diaz', t.link('Morgan Diaz')), t.secret(:'S')))) = 'input');
select t.check('TAKE', 'the asker''s own link: code own', t.code(t.api('anon', t.tk1(t.take(:'oid1', 'Morgan Diaz', t.link('Casey Lin')), t.secret(:'S')))) = 'own');
select t.check('TAKE', 'someone it was not offered to: code not_offered', t.code(t.api('anon', t.tk1(t.take(:'oid1', 'Jordan Reyes', t.link('Jordan Reyes')), t.secret(:'S')))) = 'not_offered');
select t.check('TAKE', 'every refusal left the row untaken', t.cov(:'oid1')->>'cover' = '' and not (t.cov(:'oid1') ? 'answer'));
select t.check('TAKE', 'anon can''t write a taker straight into the table (RLS: zero rows changed)',
  (t.api('anon', format($q$with u as (update coverage set data = data || '{"cover":"Jordan Reyes"}'::jsonb where id = %L returning 1) select count(*)::int from u$q$, :'oid1'))->>'r')::int is not distinct from 0
  and t.cov(:'oid1')->>'cover' = '');
select t.api('anon', t.tk1(t.take(:'oid1', 'morgan diaz', t.link('Morgan Diaz')), t.secret(:'S'))) as k1 \gset
select t.check('TAKE', 'Morgan takes it before the mini has looked (status new): recorded', t.okv(:'k1'::jsonb) and (:'k1'::jsonb)->'r'->>'cover' = 'Morgan Diaz', :'k1');
select t.check('TAKE', 'the row: cover as offered, a yes for every shift, by Morgan, SUNNY + Morgan''s link, a time; status untouched',
  t.cov(:'oid1')->>'cover' = 'Morgan Diaz' and t.cov(:'oid1')->'answer'->>'kind' = 'yes' and t.cov(:'oid1')->'answer'->'days' = '[0]'::jsonb
  and t.cov(:'oid1')->'answer'->>'by' = 'Morgan Diaz' and t.cov(:'oid1')->'answer'->>'principal' = 'sunny:' || t.link('Morgan Diaz')
  and t.cov(:'oid1') ? 'takenAt' and t.cov(:'oid1')->>'status' = 'new');
select t.check('TAKE', 'changelog names SUNNY''s take function', t.last_actor(:'oid1') = 'sunny:coverage_take_v1');
select t.api('anon', t.tk1(t.take(:'oid1', 'Quinn Hale', t.link('Quinn Hale')), t.secret(:'S'))) as k2 \gset
select t.check('TAKE', 'Quinn second: code taken, told who was first', t.code(:'k2'::jsonb) = 'taken' and t.why(:'k2'::jsonb) = 'Morgan already took this one.', :'k2');
select t.check('TAKE', 'the first taker stands', t.cov(:'oid1')->>'cover' = 'Morgan Diaz' and t.cov(:'oid1')->'answer'->>'by' = 'Morgan Diaz');
select t.check('TAKE', 'the mini marks it asking-cover, answerIn sunny: the answer survives (top-level merge) and coverage_answer_v2 calls it answered',
  t.api('service_role', format($q$select merge_doc('coverage', %L, '{"status":"asking-cover","answerIn":"sunny"}'::jsonb, 'service:coverage')$q$, :'oid1'))->'r'->'answer'->>'by' = 'Morgan Diaz'
  and t.code(t.api('anon', t.av2(t.ans(:'oid1', 'Morgan Diaz', 'no', t.link('Morgan Diaz')), t.secret(:'S')))) = 'answered');

-- a one-person request and a drop are never taken
select t.api('anon', t.v2(t.req('Riley Park', 'Quinn Hale', jsonb_build_array(t.slot('test-expo', 0, 1, 1, 15)), t.link('Riley Park')), t.secret(:'S'))) as r1 \gset
select t.check('TAKE', 'a one-person request: code not_open',
  t.okv(:'r1'::jsonb) and t.code(t.api('anon', t.tk1(t.take((:'r1'::jsonb)->'r'->>'id', 'Quinn Hale', t.link('Quinn Hale')), t.secret(:'S')))) = 'not_open', :'r1');

-- O2: closed once answerBy has passed; O3: closed once the mini ended it; a case-different spelling is written as offered
select t.api('anon', t.ov1(t.oreq('Taylor Brooks', jsonb_build_array(t.slot('test-expo', 1, 0, 0, 14)), '["Morgan Diaz","Quinn Hale","Avery Stone"]', t.link('Taylor Brooks')), t.secret(:'S'))) as o2 \gset
select (:'o2'::jsonb)->'r'->>'id' as oid2 \gset
select t.check('TAKE', 'past the mini''s answerBy: code closed',
  t.api('service_role', format($q$select merge_doc('coverage', %L, jsonb_build_object('status','asking-cover','answerIn','sunny','answerBy',to_jsonb(now() - interval '1 minute')), 'service:coverage')$q$, :'oid2'))->'r'->>'status' = 'asking-cover'
  and t.code(t.api('anon', t.tk1(t.take(:'oid2', 'Quinn Hale', t.link('Quinn Hale')), t.secret(:'S')))) = 'closed' and t.cov(:'oid2')->>'cover' = '');
select t.api('anon', t.ov1(t.oreq('Skyler West', jsonb_build_array(t.slot('test-expo', 1, 0, 1, 15)), '["Morgan Diaz","Quinn Hale"]', t.link('Skyler West')), t.secret(:'S'))) as o3 \gset
select (:'o3'::jsonb)->'r'->>'id' as oid3 \gset
select t.check('TAKE', 'an ask the mini ended (expired): code closed',
  t.api('service_role', format($q$select merge_doc('coverage', %L, '{"status":"expired","answerIn":"sunny"}'::jsonb, 'service:coverage')$q$, :'oid3'))->'r'->>'status' = 'expired'
  and t.code(t.api('anon', t.tk1(t.take(:'oid3', 'Quinn Hale', t.link('Quinn Hale')), t.secret(:'S')))) = 'closed');
select t.api('anon', t.ov1(t.oreq('Drew Ellis', jsonb_build_array(t.kslot('2026-test-mall', 20)), '["Quinn Hale"]', t.link('Drew Ellis')), t.secret(:'S'))) as o4 \gset
select (:'o4'::jsonb)->'r'->>'id' as oid4 \gset
select t.check('TAKE', 'a kiosk day, taken while asking-cover with answerBy ahead: recorded, cover written as offered',
  t.api('service_role', format($q$select merge_doc('coverage', %L, jsonb_build_object('status','asking-cover','answerIn','sunny','answerBy',to_jsonb(now() + interval '1 day')), 'service:coverage')$q$, :'oid4'))->'r'->>'status' = 'asking-cover'
  and t.okv(t.api('anon', t.tk1(t.take(:'oid4', 'QUINN HALE', t.link('Quinn Hale')), t.secret(:'S')))) and t.cov(:'oid4')->>'cover' = 'Quinn Hale');

-- the switch off: nothing new, no take
select t.api('anon', t.ov1(t.oreq('Jamie Fox', jsonb_build_array(t.kslot('2026-test-mall', 21)), '["Morgan Diaz"]', t.link('Jamie Fox')), t.secret(:'S'))) as o5 \gset
select t.set_open_on(false);
select t.check('OPEN', 'switched off: a take is refused (code off) and the row stays untaken',
  t.code(t.api('anon', t.tk1(t.take((:'o5'::jsonb)->'r'->>'id', 'Morgan Diaz', t.link('Morgan Diaz')), t.secret(:'S')))) = 'off' and t.cov((:'o5'::jsonb)->'r'->>'id')->>'cover' = '');
select t.set_open_on(true);

-- the cap: 8 open asks per rep (asks the team; the one-person limit of 3 counts every open row by the requester)
select t.reset_window();
select t.check('OPEN', 'cap: 8 open asks go through',
  (select count(*) from generate_series(0, 7) i
    where t.okv(t.api('anon', t.ov1(t.oreq('Jordan Reyes', jsonb_build_array(t.slot('cap-expo', 0, i, 0, 14)), '["Quinn Hale"]', t.link('Jordan Reyes')), t.secret(:'S'))))) = 8
  and t.n_open_asks('Jordan Reyes') = 8);
select t.check('OPEN', 'cap: the 9th is refused (code limit)',
  t.code(t.api('anon', t.ov1(t.oreq('Jordan Reyes', jsonb_build_array(t.slot('cap-expo', 0, 8, 0, 14)), '["Quinn Hale"]', t.link('Jordan Reyes')), t.secret(:'S')))) = 'limit');
select t.reset_window();
\endif

\if :is_paused
select t.reset_window();
select t.check('OPEN rollback', 'SUNNY''s caller row paused: an ask is refused (code caller), nothing recorded',
  t.code(t.api('anon', t.ov1(t.oreq('Casey Lin', jsonb_build_array(t.slot('test-expo', 0, 1, 0, 14)), '["Morgan Diaz"]', t.link('Casey Lin')), t.secret(:'S')))) = 'caller'
  and t.n_open_slot('test-expo', 0, 1, 0) = 0);
select t.check('OPEN rollback', 'and a take is refused the same way',
  t.code(t.api('anon', t.tk1(t.take('cv-20000101-0000-abcdef', 'Morgan Diaz', t.link('Morgan Diaz')), t.secret(:'S')))) = 'caller');
\endif

\if :is_revoked
select t.check('OPEN rollback', 'anon''s EXECUTE revoked: the open call is denied (42501)',
  t.denied(t.api('anon', t.ov1(t.oreq('Casey Lin', jsonb_build_array(t.slot('test-expo', 0, 1, 0, 14)), '["Morgan Diaz"]', t.link('Casey Lin')), t.secret(:'S')))));
select t.check('OPEN rollback', 'and the take call is denied too',
  t.denied(t.api('anon', t.tk1(t.take('cv-20000101-0000-abcdef', 'Morgan Diaz', t.link('Morgan Diaz')), t.secret(:'S')))));
\endif
