-- Products: Inventory IDs and weights folded into Ingredients (2026-12-30).
-- core.ingredient_lines() also returns, for each line: what it is made from (the production entered for
-- it), its weight in pounds per yard and when that last changed. People ticked for "Inventory IDs" on
-- the hub can read the lines too, so they can type IDs on the All ingredients view.
-- Run after core_025_products_cleanup.sql.
drop function if exists core.ingredient_lines();
CREATE OR REPLACE FUNCTION core.ingredient_lines()
 RETURNS TABLE(ref text, name text, kind text, source text, unit text, supplier text, supplier_id uuid, owner text, inventory_id text, inventory_name text, counted numeric, counted_on date, received numeric, on_hand numeric, bought_qty numeric, bought_cost numeric, last_received date, last_cost_each numeric, cost numeric, cost_unit text, in_mixes boolean, tracked boolean, made_from jsonb, lbs_per_yard numeric, weight_updated_at timestamp with time zone)
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
  with rc as (
    select coalesce('f:' || r.item_id, 'p:' || r.product_id) as ref, sum(r.qty) as q, sum(r.qty * r.cost_each) as c, max(r.received_on) as d,
           (array_agg(r.cost_each order by r.received_on desc, r.created_at desc) filter (where r.cost_each is not null))[1] as last_each
    from core.receipts r group by 1)
  select 'f:' || i.id, i.name, 'packaged', 'bought', i.unit, coalesce(s.name, i.supplier, ''), i.supplier_id, coalesce(i.owner, 'rexius'),
         coalesce(i.inventory_id, ''), coalesce(ii.descr, ''), f.on_hand, f.counted_on, f.received, f.stock,
         rc.q, case when core.can_see_costs() then rc.c end, rc.d, case when core.can_see_costs() then rc.last_each end,
         case when core.can_see_costs() then fc.cost end,
         case when i.basis = 'weight' then 'lb' when i.basis = 'per_yard' then 'yd of mix' else coalesce(nullif(i.package, ''), 'package') end,
         i.basis is not null, true, (select jsonb_agg(jsonb_build_object('name', pi.name, 'inventory_id', pi.inventory_id) order by pi.sort, pi.id) from core.ingredient_production_inputs pi where pi.ref = 'f:' || i.id), null::numeric, null::timestamptz
  from core.fert_items i join core.fert_inventory() f on f.id = i.id
  left join core.suppliers s on s.id = i.supplier_id
  left join core.inventory_items ii on ii.invt_id = i.inventory_id
  left join core.fert_costs fc on fc.item_id = i.id
  left join rc on rc.ref = 'f:' || i.id
  where i.active and (core.can_count_fert() or core.can_receive() or core.can_edit_inventory_ids())
  union all
  select 'p:' || p.id, p.name, 'bulk', coalesce(p.source, ''), 'yd', coalesce(ps.name, ''), ps.id, 'rexius',
         coalesce(p.inventory_id, ''), coalesce(ii.descr, ''), null, null, coalesce(rc.q, 0), null,
         rc.q, case when core.can_see_costs() then rc.c end, rc.d, case when core.can_see_costs() then rc.last_each end,
         case when core.can_see_costs() then b.cost_per_yard end, 'yd', coalesce(b.in_mixes, false), false, (select jsonb_agg(jsonb_build_object('name', pi.name, 'inventory_id', pi.inventory_id) order by pi.sort, pi.id) from core.ingredient_production_inputs pi where pi.ref = 'p:' || p.id), p.lbs_per_yard::numeric, p.weight_updated_at::timestamptz
  from core.products p left join core.bulk_inventory b on b.product_id = p.id
  left join lateral (select s.id, s.name from core.product_suppliers x join core.suppliers s on s.id = x.supplier_id
                      where x.product_id = p.id order by x.is_primary desc nulls last, s.name limit 1) ps on true
  left join core.inventory_items ii on ii.invt_id = p.inventory_id
  left join rc on rc.ref = 'p:' || p.id
  where p.active and (p.source = 'bought' or (b.product_id is not null and coalesce(p.source, '') <> 'mixed'))
    and (core.can_count_fert() or core.can_receive() or core.can_edit_inventory_ids());
$function$;
revoke all on function core.ingredient_lines() from public, anon;
grant execute on function core.ingredient_lines() to authenticated;
