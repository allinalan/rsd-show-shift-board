-- kiosk-day:start
-- ---------- one kiosk day, written only if it still holds what was read (2026-12-06) ----------
-- The Kiosk tab's set_slot. ALMA Stats changes one rep's mall day when they tell it they didn't work it (ALMA's write
-- gate #20; plan 3 of the mall kiosk stats build, Alan's answers of 2026-12-06): their day marked "didn't work", their
-- name taken off a split day with a note, or the day moved to the teammate who covered. The page's own kiosk saves still
-- send the whole `shifts` map through merge_doc; this is the guarded write a routine uses for one day.
--   set_kiosk_day  one day of one mall (`kiosks` row p_kiosk, `shifts[p_date]`), written only if that day is still
--                  exactly `p_seen` (the whole day object: rep, note, notWorked); otherwise nothing changes and the answer
--                  says what the day holds now. `p_value.rep` replaces the person (two joined by " / " for a split);
--                  `p_value.note` sets the day's note ('' removes it; left out keeps it); `p_value.notWorked` (true / false)
--                  marks or clears "didn't work", only on one person (never an empty day, a closed day or a split), and a
--                  different person always clears it. Only a day the mall already has can be written.
-- Answers { ok: true, day } or { ok: false, why: 'changed' (with now) | 'gone' | 'bad' } and never raises for a stale
-- write; only a non-editor gets an error. Only the service key may name the changelog actor.
-- Also in supabase/schema.sql. Safe to run again.
create or replace function set_kiosk_day(p_kiosk text, p_date text, p_seen jsonb, p_value jsonb, p_actor text default null)
returns jsonb language plpgsql security definer set search_path = public as $$
declare d jsonb; cur jsonb; nv jsonb; rep text; note text; nw boolean;
begin
  if not (is_editor() or auth.role() = 'service_role') then raise exception 'not an editor' using errcode = '42501'; end if;
  if p_kiosk is null or p_date is null or p_date !~ '^\d{4}-\d{2}-\d{2}$'
     or jsonb_typeof(p_seen) is distinct from 'object' or jsonb_typeof(p_value) is distinct from 'object'
     or jsonb_typeof(p_value->'rep') is distinct from 'string' then
    return jsonb_build_object('ok', false, 'why', 'bad');
  end if;
  rep := btrim(p_value->>'rep');
  if length(rep) > 120 then return jsonb_build_object('ok', false, 'why', 'bad'); end if;
  if p_value ? 'note' then
    if jsonb_typeof(p_value->'note') is distinct from 'string' then return jsonb_build_object('ok', false, 'why', 'bad'); end if;
    note := btrim(p_value->>'note');
    if length(note) > 200 then return jsonb_build_object('ok', false, 'why', 'bad'); end if;
  end if;
  if p_value ? 'notWorked' then
    if jsonb_typeof(p_value->'notWorked') is distinct from 'boolean' then return jsonb_build_object('ok', false, 'why', 'bad'); end if;
    nw := (p_value->>'notWorked')::boolean;
    if nw and (rep = '' or rep = '__X__' or position('/' in rep) > 0) then return jsonb_build_object('ok', false, 'why', 'bad'); end if;
  end if;
  select data into d from kiosks where id = p_kiosk for update;
  if d is null then return jsonb_build_object('ok', false, 'why', 'gone'); end if;
  if jsonb_typeof(d->'shifts'->p_date) is distinct from 'object' then return jsonb_build_object('ok', false, 'why', 'gone'); end if;
  cur := d->'shifts'->p_date;
  if cur <> p_seen then return jsonb_build_object('ok', false, 'why', 'changed', 'now', cur); end if;
  nv := cur || jsonb_build_object('rep', rep);
  if note is not null then nv := case when note = '' then nv - 'note' else nv || jsonb_build_object('note', note) end; end if;
  if nw is not null then nv := case when nw then nv || '{"notWorked": true}'::jsonb else nv - 'notWorked' end;
  elsif coalesce(cur->>'rep', '') <> rep then nv := nv - 'notWorked';
  end if;
  if p_actor is not null and auth.role() = 'service_role' then perform set_config('board.actor', p_actor, true); end if;
  update kiosks set data = jsonb_set(data, array['shifts', p_date], nv) where id = p_kiosk;
  return jsonb_build_object('ok', true, 'day', nv);
end $$;
revoke all on function set_kiosk_day(text, text, jsonb, jsonb, text) from public;
-- Supabase grants anon execute on every new function in public by default: take it back (the function refuses anon anyway)
revoke execute on function set_kiosk_day(text, text, jsonb, jsonb, text) from anon;
grant execute on function set_kiosk_day(text, text, jsonb, jsonb, text) to authenticated, service_role;
-- kiosk-day:end
