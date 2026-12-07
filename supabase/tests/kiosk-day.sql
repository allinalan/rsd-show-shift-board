-- Behavioral checks for supabase/kiosk-day.sql (set_kiosk_day). The shell starts a throwaway cluster, stands in for
-- auth.role() and is_editor(), and applies the paste twice. Made-up names only.

\set ON_ERROR_STOP on

insert into kiosks (id, data) values ('2026-arrowhead', '{"name": "Arrowhead", "shifts": {
  "2026-11-30": {"rep": "Joaquin"},
  "2026-12-01": {"rep": "Kendall / Matt", "note": "Matt leaves at 3"},
  "2026-12-02": {"rep": "Zach", "notWorked": true},
  "2026-12-25": {"rep": "__X__", "note": "Christmas"}}}');

create function kd(p_date text, p_seen jsonb, p_value jsonb) returns jsonb language sql as $$
  select set_kiosk_day('2026-arrowhead', p_date, p_seen, p_value, 'service:test') $$;
create function day_of(p_date text) returns jsonb language sql as $$
  select data->'shifts'->p_date from kiosks where id = '2026-arrowhead' $$;
create function want(got jsonb, expected jsonb, what text) returns void language plpgsql as $$
begin
  if got is distinct from expected then raise exception '%: expected % got %', what, expected, got; end if;
end $$;

-- the service key may write; nobody else who isn't an editor
select set_config('test.role', 'service_role', false);

-- a day alone: marked didn't work, the person kept
select want(kd('2026-11-30', '{"rep": "Joaquin"}', '{"rep": "Joaquin", "notWorked": true}'),
  '{"ok": true, "day": {"rep": "Joaquin", "notWorked": true}}', 'mark alone');
select want(day_of('2026-11-30'), '{"rep": "Joaquin", "notWorked": true}', 'mark alone, stored');

-- a stale read: nothing changes, and the answer says what the day holds now
select want(kd('2026-11-30', '{"rep": "Joaquin"}', '{"rep": "Zach"}'),
  '{"ok": false, "why": "changed", "now": {"rep": "Joaquin", "notWorked": true}}', 'stale seen');
select want(day_of('2026-11-30'), '{"rep": "Joaquin", "notWorked": true}', 'stale seen, unchanged');

-- a split day: one name off, the note set, the other day of the mall untouched
select want(kd('2026-12-01', '{"rep": "Kendall / Matt", "note": "Matt leaves at 3"}',
  '{"rep": "Matt", "note": "Matt leaves at 3; Kendall didn''t work this day (set-up day, said in ALMA Stats)"}'),
  '{"ok": true, "day": {"rep": "Matt", "note": "Matt leaves at 3; Kendall didn''t work this day (set-up day, said in ALMA Stats)"}}', 'split, one off');
select want(day_of('2026-11-30'), '{"rep": "Joaquin", "notWorked": true}', 'another day untouched');

-- a note left out is kept; '' removes it
select want(kd('2026-12-01', day_of('2026-12-01'), '{"rep": "Matt"}')->'day'->'note',
  '"Matt leaves at 3; Kendall didn''t work this day (set-up day, said in ALMA Stats)"', 'note kept');
select want(kd('2026-12-01', day_of('2026-12-01'), '{"rep": "Matt", "note": ""}')->'day', '{"rep": "Matt"}', 'note removed');

-- a different person clears "didn't work"; the same person keeps it
select want(kd('2026-12-02', '{"rep": "Zach", "notWorked": true}', '{"rep": "Zach"}')->'day', '{"rep": "Zach", "notWorked": true}', 'same person keeps the mark');
select want(kd('2026-12-02', '{"rep": "Zach", "notWorked": true}', '{"rep": "Cameron"}')->'day', '{"rep": "Cameron"}', 'new person clears the mark');
select want(kd('2026-11-30', '{"rep": "Joaquin", "notWorked": true}', '{"rep": "Joaquin", "notWorked": false}')->'day', '{"rep": "Joaquin"}', 'worked after all');

-- the mark is one person's: never empty, closed or a split
select want(kd('2026-12-25', '{"rep": "__X__", "note": "Christmas"}', '{"rep": "__X__", "notWorked": true}'), '{"ok": false, "why": "bad"}', 'closed not marked');
select want(kd('2026-12-02', '{"rep": "Cameron"}', '{"rep": "", "notWorked": true}'), '{"ok": false, "why": "bad"}', 'empty not marked');
select want(kd('2026-12-02', '{"rep": "Cameron"}', '{"rep": "Cameron / Zach", "notWorked": true}'), '{"ok": false, "why": "bad"}', 'split not marked');
select want(kd('2026-12-02', '{"rep": "Cameron"}', '{"rep": "Cameron", "notWorked": "yes"}'), '{"ok": false, "why": "bad"}', 'notWorked a boolean');
select want(day_of('2026-12-02'), '{"rep": "Cameron"}', 'refusals change nothing');

-- what isn't there is "gone"; what is malformed is "bad"
select want(kd('2026-12-03', '{}', '{"rep": "Zach"}'), '{"ok": false, "why": "gone"}', 'a day the mall does not have');
select want(set_kiosk_day('2026-nowhere', '2026-11-30', '{}', '{"rep": "Zach"}'), '{"ok": false, "why": "gone"}', 'a mall that is not there');
select want(kd('11/30/2026', '{}', '{"rep": "Zach"}'), '{"ok": false, "why": "bad"}', 'a date not ISO');
select want(kd('2026-11-30', '{"rep": "Joaquin"}', '{"name": "Zach"}'), '{"ok": false, "why": "bad"}', 'no rep');
select want(kd('2026-11-30', '{"rep": "Joaquin"}', jsonb_build_object('rep', repeat('x', 121))), '{"ok": false, "why": "bad"}', 'rep too long');
select want(kd('2026-11-30', '{"rep": "Joaquin"}', jsonb_build_object('rep', 'Joaquin', 'note', repeat('x', 201))), '{"ok": false, "why": "bad"}', 'note too long');

-- not an editor, not the service key: refused with an error, nothing written
select set_config('test.role', 'authenticated', false);
do $$ begin
  perform set_kiosk_day('2026-arrowhead', '2026-11-30', '{"rep": "Joaquin"}', '{"rep": "Zach"}');
  raise exception 'a non-editor wrote';
exception when insufficient_privilege then null;
end $$;
-- an editor may
select set_config('test.editor', 'yes', false);
select want(kd('2026-12-02', '{"rep": "Cameron"}', '{"rep": "Cameron", "notWorked": true}')->'ok', 'true', 'an editor writes');
select set_config('test.editor', '', false);

-- anon has no execute at all
do $$ begin
  if has_function_privilege('anon', 'set_kiosk_day(text, text, jsonb, jsonb, text)', 'execute') then raise exception 'anon can execute set_kiosk_day'; end if;
  if not has_function_privilege('service_role', 'set_kiosk_day(text, text, jsonb, jsonb, text)', 'execute') then raise exception 'service_role cannot execute'; end if;
  if not has_function_privilege('authenticated', 'set_kiosk_day(text, text, jsonb, jsonb, text)', 'execute') then raise exception 'authenticated cannot execute'; end if;
end $$;
