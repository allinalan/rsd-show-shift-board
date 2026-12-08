-- Answering in SUNNY (coverage-answers.sql, 2026-12-08): the cover's yes/no and Alan's approve, recorded on the row by
-- SUNNY (anon key + caller secret + verified link). Runs AS the API (authenticator) after the A3 and drop steps; phase
-- 'open' right after the paste, 'paused' with SUNNY's caller row inactive, 'revoked' after anon loses EXECUTE.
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
select t.check('ANSWER grants', 'coverage_answer_v2: anon may execute', has_function_privilege('anon', 'coverage_answer_v2(jsonb,text)', 'EXECUTE'));
select t.check('ANSWER grants', 'coverage_decide_v2: anon may execute', has_function_privilege('anon', 'coverage_decide_v2(jsonb,text)', 'EXECUTE'));
select t.check('ANSWER grants', 'authenticated may not execute either (Supabase''s default grant taken back)',
  not has_function_privilege('authenticated', 'coverage_answer_v2(jsonb,text)', 'EXECUTE') and not has_function_privilege('authenticated', 'coverage_decide_v2(jsonb,text)', 'EXECUTE'));
select t.check('ANSWER grants', 'service_role may not execute either (the mini reads the row; it never answers for a rep)',
  not has_function_privilege('service_role', 'coverage_answer_v2(jsonb,text)', 'EXECUTE') and not has_function_privilege('service_role', 'coverage_decide_v2(jsonb,text)', 'EXECUTE'));

-- R1: Casey asks Morgan to cover two shifts, through v2 from Casey's own link
select t.api('anon', t.v2(t.req('Casey Lin', 'Morgan Diaz', jsonb_build_array(t.slot('test-expo', 0, 1, 0, 14), t.slot('test-expo', 0, 1, 1, 15)), t.link('Casey Lin')), t.secret(:'S'))) as r1 \gset
select (:'r1'::jsonb)->'r'->>'id' as id1 \gset
select t.check('ANSWER', 'R1 recorded (Casey -> Morgan, two shifts)', t.okv(:'r1'::jsonb), :'r1');
select t.check('ANSWER', 'a row the mini has not marked answerIn sunny can''t be answered here (code not_sunny)',
  t.code(t.api('anon', t.av2(t.ans(:'id1', 'Morgan Diaz', 'yes', t.link('Morgan Diaz')), t.secret(:'S')))) = 'not_sunny');
select t.check('ANSWER', 'the mini marks it: asking-cover, answerIn sunny (merge_doc, service key)',
  t.api('service_role', format($q$select merge_doc('coverage', %L, '{"status":"asking-cover","answerIn":"sunny","approval":"needed"}'::jsonb, 'service:coverage')$q$, :'id1'))->'r'->>'answerIn' = 'sunny');
select t.check('ANSWER', 'wrong caller secret: refused, code caller',
  t.code(t.api('anon', t.av2(t.ans(:'id1', 'Morgan Diaz', 'yes', t.link('Morgan Diaz')), repeat('0', 64)))) = 'caller');
select t.check('ANSWER', 'a short secret is never accepted: code caller',
  t.code(t.api('anon', t.av2(t.ans(:'id1', 'Morgan Diaz', 'yes', t.link('Morgan Diaz')), 'short'))) = 'caller');
select t.check('ANSWER', 'no verified link: code principal',
  t.code(t.api('anon', t.av2(t.ans(:'id1', 'Morgan Diaz', 'yes', 'Morgan Diaz'), t.secret(:'S')))) = 'principal');
select t.check('ANSWER', 'naming someone other than the cover: not_yours',
  t.code(t.api('anon', t.av2(t.ans(:'id1', 'Quinn Hale', 'yes', t.link('Quinn Hale')), t.secret(:'S')))) = 'not_yours');
select t.check('ANSWER', 'the requester''s own link answering for the cover: not_yours',
  t.code(t.api('anon', t.av2(t.ans(:'id1', 'Morgan Diaz', 'yes', t.link('Casey Lin')), t.secret(:'S')))) = 'not_yours');
select t.check('ANSWER', 'an answer that is not yes, no or days: input',
  t.code(t.api('anon', t.av2(t.ans(:'id1', 'Morgan Diaz', 'maybe', t.link('Morgan Diaz')), t.secret(:'S')))) = 'input');
select t.check('ANSWER', 'days out of range: input',
  t.code(t.api('anon', t.av2(t.ans(:'id1', 'Morgan Diaz', 'days', t.link('Morgan Diaz'), '[5]'), t.secret(:'S')))) = 'input');
select t.check('ANSWER', 'the same day twice: input',
  t.code(t.api('anon', t.av2(t.ans(:'id1', 'Morgan Diaz', 'days', t.link('Morgan Diaz'), '[0,0]'), t.secret(:'S')))) = 'input');
select t.check('ANSWER', 'no days picked: input',
  t.code(t.api('anon', t.av2(t.ans(:'id1', 'Morgan Diaz', 'days', t.link('Morgan Diaz'), '[]'), t.secret(:'S')))) = 'input');
select t.check('ANSWER', 'a day as text, not a number: input',
  t.code(t.api('anon', t.av2(t.ans(:'id1', 'Morgan Diaz', 'days', t.link('Morgan Diaz'), '["0"]'), t.secret(:'S')))) = 'input');
select t.check('ANSWER', 'an id that is not a request id: input',
  t.code(t.api('anon', t.av2(t.ans('events; drop table coverage', 'Morgan Diaz', 'yes', t.link('Morgan Diaz')), t.secret(:'S')))) = 'input');
select t.check('ANSWER', 'every refusal so far left the row without an answer', not (t.cov(:'id1') ? 'answer'));
select t.check('ANSWER', 'anon can''t write an answer straight into the table (RLS: zero rows changed)',
  (t.api('anon', format($q$with u as (update coverage set data = data || '{"answer":{"kind":"yes"}}'::jsonb where id = %L returning 1) select count(*)::int from u$q$, :'id1'))->>'r')::int is not distinct from 0
  and not (t.cov(:'id1') ? 'answer'));
select t.api('anon', t.av2(t.ans(:'id1', 'Morgan Diaz', 'days', t.link('Morgan Diaz'), '[1]'), t.secret(:'S'))) as a1 \gset
select t.check('ANSWER', 'Morgan, on Morgan''s own link, takes day 2 only: recorded as days [1]',
  t.okv(:'a1'::jsonb) and (:'a1'::jsonb)->'r'->>'answer' = 'days' and (:'a1'::jsonb)->'r'->'days' = '[1]'::jsonb, :'a1');
select t.check('ANSWER', 'the row carries the answer: kind, days, the cover, SUNNY + Morgan''s link, a time',
  t.cov(:'id1')->'answer'->>'kind' = 'days' and t.cov(:'id1')->'answer'->'days' = '[1]'::jsonb and t.cov(:'id1')->'answer'->>'by' = 'Morgan Diaz'
  and t.cov(:'id1')->'answer'->>'principal' = 'sunny:' || t.link('Morgan Diaz') and t.cov(:'id1')->'answer' ? 'at');
select t.check('ANSWER', 'the function never sets a status (the mini does): still asking-cover', t.cov(:'id1')->>'status' = 'asking-cover');
select t.check('ANSWER', 'changelog names SUNNY''s answer function', t.last_actor(:'id1') = 'sunny:coverage_answer_v2');
select t.check('ANSWER', 'the requester''s principal and via are untouched', t.cov(:'id1')->>'principal' = 'sunny:' || t.link('Casey Lin') and t.cov(:'id1')->>'via' = 'sunny');
select t.check('ANSWER', 'one answer, final: a second one is refused (answered)',
  t.code(t.api('anon', t.av2(t.ans(:'id1', 'Morgan Diaz', 'no', t.link('Morgan Diaz')), t.secret(:'S')))) = 'answered'
  and t.cov(:'id1')->'answer'->>'kind' = 'days');
select t.check('ANSWER', 'the mini''s later merge keeps the answer (merge_doc is a top-level merge)',
  t.api('service_role', format($q$select merge_doc('coverage', %L, '{"status":"waiting-approval","updatedAt":"x"}'::jsonb, 'service:coverage')$q$, :'id1'))->'r'->'answer'->>'kind' = 'days');

-- R2: every day picked is a plain yes; R3: no; R4: yes
select t.api('anon', t.v2(t.req('Taylor Brooks', 'Quinn Hale', jsonb_build_array(t.slot('test-expo', 1, 0, 0, 14), t.slot('test-expo', 1, 0, 1, 15)), t.link('Taylor Brooks')), t.secret(:'S'))) as r2 \gset
select (:'r2'::jsonb)->'r'->>'id' as id2 \gset
select t.api('service_role', format($q$select merge_doc('coverage', %L, '{"status":"asking-cover","answerIn":"sunny"}'::jsonb, 'service:coverage')$q$, :'id2')) as m2 \gset
select t.api('anon', t.av2(t.ans(:'id2', 'Quinn Hale', 'days', t.link('Quinn Hale'), '[1,0]'), t.secret(:'S'))) as a2 \gset
select t.check('ANSWER', 'both days picked reads as yes, days in order [0,1]',
  t.okv(:'a2'::jsonb) and t.cov(:'id2')->'answer'->>'kind' = 'yes' and t.cov(:'id2')->'answer'->'days' = '[0,1]'::jsonb, :'a2');
select t.api('anon', t.v2(t.req('Drew Ellis', 'Morgan Diaz', jsonb_build_array(t.kslot('2026-test-mall', 20)), t.link('Drew Ellis')), t.secret(:'S'))) as r3 \gset
select (:'r3'::jsonb)->'r'->>'id' as id3 \gset
select t.api('service_role', format($q$select merge_doc('coverage', %L, '{"status":"asking-cover","answerIn":"sunny"}'::jsonb, 'service:coverage')$q$, :'id3')) as m3 \gset
select t.check('ANSWER', 'a no is recorded with no days',
  t.okv(t.api('anon', t.av2(t.ans(:'id3', 'morgan diaz', 'no', t.link('Morgan Diaz')), t.secret(:'S')))) and t.cov(:'id3')->'answer'->>'kind' = 'no' and t.cov(:'id3')->'answer'->'days' = '[]'::jsonb);
select t.api('anon', t.v2(t.req('Jamie Fox', 'Avery Stone', jsonb_build_array(t.kslot('2026-test-mall', 21)), t.link('Jamie Fox')), t.secret(:'S'))) as r4 \gset
select (:'r4'::jsonb)->'r'->>'id' as id4 \gset
select t.check('ANSWER', 'a row past asking-cover (expired by the mini) can''t be answered: closed',
  t.api('service_role', format($q$select merge_doc('coverage', %L, '{"status":"expired","answerIn":"sunny"}'::jsonb, 'service:coverage')$q$, :'id4'))->'r'->>'status' = 'expired'
  and t.code(t.api('anon', t.av2(t.ans(:'id4', 'Avery Stone', 'yes', t.link('Avery Stone')), t.secret(:'S')))) = 'closed');

-- a drop is never answered here
select t.set_drop_on(true);
select t.api('anon', t.dv2(t.dreq('Avery Stone', jsonb_build_array(t.slot('test-expo', 0, 0, 0, 14)), t.link('Avery Stone')), t.secret(:'S'))) as dr \gset
select (:'dr'::jsonb)->'r'->>'id' as idd \gset
select t.set_drop_on(false);
select t.check('ANSWER', 'a drop can''t be answered here (code drop)', t.okv(:'dr'::jsonb)
  and t.code(t.api('anon', t.av2(t.ans(:'idd', 'x', 'yes', t.link('Morgan Diaz')), t.secret(:'S')))) = 'drop', :'dr');

-- Alan's approve
select t.unset_approvers();
select t.check('DECIDE', 'nobody published as an approver yet: not_approver',
  t.code(t.api('anon', t.cv2(t.dec(:'id1', 'Alan Test', 'approve', t.link('Alan Test')), t.secret(:'S')))) = 'not_approver');
select t.set_approvers('["Alan Test"]'::jsonb);
select t.check('DECIDE', 'someone not in approvers: not_approver',
  t.code(t.api('anon', t.cv2(t.dec(:'id1', 'Jordan Reyes', 'approve', t.link('Jordan Reyes')), t.secret(:'S')))) = 'not_approver');
select t.check('DECIDE', 'wrong caller secret: code caller', t.code(t.api('anon', t.cv2(t.dec(:'id1', 'Alan Test', 'approve', t.link('Alan Test')), repeat('1', 64)))) = 'caller');
select t.check('DECIDE', 'no verified link: code principal', t.code(t.api('anon', t.cv2(t.dec(:'id1', 'Alan Test', 'approve', 'Alan'), t.secret(:'S')))) = 'principal');
select t.check('DECIDE', 'an action other than approve or decline: input', t.code(t.api('anon', t.cv2(t.dec(:'id1', 'Alan Test', 'move', t.link('Alan Test')), t.secret(:'S')))) = 'input');
select t.check('DECIDE', 'a request still waiting on its cover: closed', t.code(t.api('anon', t.cv2(t.dec(:'id2', 'Alan Test', 'approve', t.link('Alan Test')), t.secret(:'S')))) = 'closed');
select t.check('DECIDE', 'the cover said no: nothing to approve (closed)',
  t.api('service_role', format($q$select merge_doc('coverage', %L, '{"status":"waiting-approval"}'::jsonb, 'service:coverage')$q$, :'id3'))->'r'->>'status' = 'waiting-approval'
  and t.code(t.api('anon', t.cv2(t.dec(:'id3', 'Alan Test', 'approve', t.link('Alan Test')), t.secret(:'S')))) = 'closed');
select t.check('DECIDE', 'the requester''s own link can''t approve their request: own',
  t.code(t.api('anon', t.cv2(t.dec(:'id1', 'Alan Test', 'approve', t.link('Casey Lin')), t.secret(:'S')))) = 'own');
select t.check('DECIDE', 'every refusal so far left R1 without a decision', not (t.cov(:'id1') ? 'decision'));
select t.api('anon', t.cv2(t.dec(:'id1', 'Alan Test', 'approve', t.link('Alan Test')), t.secret(:'S'))) as d1 \gset
select t.check('DECIDE', 'Alan approves R1 (cover said yes to day 2, the mini set waiting-approval): recorded', t.okv(:'d1'::jsonb), :'d1');
select t.check('DECIDE', 'the row carries the decision: approve, by, SUNNY + Alan''s link, a time; status untouched',
  t.cov(:'id1')->'decision'->>'action' = 'approve' and t.cov(:'id1')->'decision'->>'by' = 'Alan Test'
  and t.cov(:'id1')->'decision'->>'principal' = 'sunny:' || t.link('Alan Test') and t.cov(:'id1')->>'status' = 'waiting-approval');
select t.check('DECIDE', 'changelog names SUNNY''s decide function', t.last_actor(:'id1') = 'sunny:coverage_decide_v2');
select t.check('DECIDE', 'a second decision is refused: decided',
  t.code(t.api('anon', t.cv2(t.dec(:'id1', 'Alan Test', 'decline', t.link('Alan Test')), t.secret(:'S')))) = 'decided' and t.cov(:'id1')->'decision'->>'action' = 'approve');
select t.check('DECIDE', 'a decline is recorded too (R2, cover said yes)',
  t.api('service_role', format($q$select merge_doc('coverage', %L, '{"status":"waiting-approval"}'::jsonb, 'service:coverage')$q$, :'id2'))->'r'->>'status' = 'waiting-approval'
  and t.okv(t.api('anon', t.cv2(t.dec(:'id2', 'Alan Test', 'decline', t.link('Alan Test')), t.secret(:'S')))) and t.cov(:'id2')->'decision'->>'action' = 'decline');
select t.check('DECIDE', 'a drop is approved in Slack, never here (drop)',
  t.code(t.api('anon', t.cv2(t.dec(:'idd', 'Alan Test', 'approve', t.link('Alan Test')), t.secret(:'S')))) = 'drop');
-- R5 for the paused / revoked phases: open, marked, waiting on Avery
select t.api('anon', t.v2(t.req('Jordan Reyes', 'Avery Stone', jsonb_build_array(t.slot('test-expo', 0, 0, 1, 15)), t.link('Jordan Reyes')), t.secret(:'S'))) as r5 \gset
select t.check('ANSWER', 'R5 left asking Avery for the rollback phases',
  t.okv(:'r5'::jsonb) and t.api('service_role', format($q$select merge_doc('coverage', %L, '{"status":"asking-cover","answerIn":"sunny"}'::jsonb, 'service:coverage')$q$, (:'r5'::jsonb)->'r'->>'id'))->'r'->>'status' = 'asking-cover', :'r5');
\endif

\if :is_paused
select t.open_ask('Jordan Reyes', 'Avery Stone') as id5 \gset
select t.check('ANSWER rollback', 'SUNNY''s caller row paused: an answer is refused (code caller), nothing recorded',
  t.code(t.api('anon', t.av2(t.ans(:'id5', 'Avery Stone', 'yes', t.link('Avery Stone')), t.secret(:'S')))) = 'caller' and not (t.cov(:'id5') ? 'answer'));
select t.check('ANSWER rollback', 'and a decision is refused the same way',
  t.code(t.api('anon', t.cv2(t.dec(:'id5', 'Alan Test', 'approve', t.link('Alan Test')), t.secret(:'S')))) = 'caller');
\endif

\if :is_revoked
select t.open_ask('Jordan Reyes', 'Avery Stone') as id5 \gset
select t.check('ANSWER rollback', 'anon''s EXECUTE revoked: the answer call is denied (42501)',
  t.denied(t.api('anon', t.av2(t.ans(:'id5', 'Avery Stone', 'yes', t.link('Avery Stone')), t.secret(:'S')))));
select t.check('ANSWER rollback', 'and the decide call is denied too',
  t.denied(t.api('anon', t.cv2(t.dec(:'id5', 'Alan Test', 'approve', t.link('Alan Test')), t.secret(:'S')))));
\endif
