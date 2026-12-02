-- =====================================================================
-- Rexius core — step 6: fertilizer history grid (Products app)
-- ---------------------------------------------------------------------
-- Run once in the Supabase SQL editor of the PRODUCTION project, after
-- core_005_fertilizer.sql. Safe to re-run. Adds one read-only function.
--
--   core.fert_history(n)  the last n counts (default 12) and, for every
--                         item, what was on hand as of each of them.
--
-- Returns  { "counts": [ {id, count_date, note}, … oldest first ],
--            "cells":  { "<item id>": { "<count id>": [qty, counted] } } }
-- "counted" is false when the item was left out of that count and the
-- number is carried forward from the count before it.
-- =====================================================================
create or replace function core.fert_history(n int default 12)
returns jsonb
language sql stable set search_path = ''
as $$
  with c as (
    select id, count_date, created_at, note
    from core.fert_counts
    order by count_date desc, created_at desc
    limit least(greatest(coalesce(n, 12), 1), 36)
  ),
  cells as (
    select i.id as item_id, c.id as count_id, x.qty, (l.item_id is not null) as counted
    from core.fert_items i
    cross join c
    left join core.fert_count_lines l on l.count_id = c.id and l.item_id = i.id
    left join lateral (
      select l2.qty
      from core.fert_count_lines l2 join core.fert_counts c2 on c2.id = l2.count_id
      where l2.item_id = i.id and (c2.count_date, c2.created_at) <= (c.count_date, c.created_at)
      order by c2.count_date desc, c2.created_at desc
      limit 1
    ) x on true
  )
  select jsonb_build_object(
    'counts', coalesce((select jsonb_agg(jsonb_build_object('id', id, 'count_date', count_date, 'note', note)
                                         order by count_date, created_at) from c), '[]'::jsonb),
    'cells',  coalesce((select jsonb_object_agg(t.item_id, t.m) from (
                          select item_id, jsonb_object_agg(count_id, jsonb_build_array(qty, counted)) as m
                          from cells where qty is not null group by item_id) t), '{}'::jsonb));
$$;

revoke all on function core.fert_history(int) from anon, public;
grant execute on function core.fert_history(int) to authenticated;
