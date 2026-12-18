-- One time (Alan, 2026-12-18): the shows loaded from last year's Sheets say their price is last year's.
--
-- The page works out how sure every price is (costState, the cost-tag block in index.html). A show rolled on the board
-- keeps last year's price in lastYear.cost, so it can tell. The 2027 shows loaded from the Jan-May and May-Sept books
-- (sheet-sync --first-load and --roll-in) came in with last year's price and nothing that says so, and would read
-- "Unconfirmed". This gives each one a costMark, only where the price is still exactly what it was loaded with.
--
-- It adds one field and changes no price. Running it again writes nothing. The mark is for that price only: once the
-- price changes, whoever changes it, the page stops counting it. Counted read-only on 2026-12-18: 129 shows.
-- To take it back: update events set data = data - 'costMark' where data->'costMark'->>'by' = 'service:cost-labels';
begin;
select set_config('board.actor', 'service:cost-labels', true);
with loaded as (
  select distinct on (c.doc_id) c.doc_id, c.patch->>'cost' as cost
  from changelog c
  where c.tbl = 'events' and c.op = 'insert' and c.patch ? 'cost'
  order by c.doc_id, c.at
), hit as (
  select e.id, e.data->>'cost' as cost, nullif(regexp_replace(e.data->>'cost', '[^0-9.]', '', 'g'), '')::numeric as n
  from events e join loaded l on l.doc_id = e.id
  where e.data->>'year' = '2027'
    and e.data->>'createdBy' in ('service:sheet-sync:first-load', 'service:sheet-sync:roll-in')
    and l.cost = e.data->>'cost'
    and not (e.data ? 'costMark')
)
update events e
set data = e.data || jsonb_build_object('costMark', jsonb_build_object('kind', 'lastYear', 'cost', hit.n, 'by', 'service:cost-labels', 'at', '2026-12-18'))
from hit
where e.id = hit.id and hit.n > 0 and e.data->>'cost' = hit.cost;
commit;
select count(*) as stamped from events where data->'costMark'->>'by' = 'service:cost-labels';
