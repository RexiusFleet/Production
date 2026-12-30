-- Products: where each ingredient goes (2026-12-30).
-- 1. A production input can point at the ingredient line it is (input_ref), so "made into" is exact
--    instead of guessed from a shared inventory ID. Existing inputs were linked where the name said so.
-- 2. core.ingredient_lines() also returns, for each line: the sales channels it is sold in (sold_in),
--    the Mix Maker recipes that use it (mixes), and the line each production input is (made_from[].ref).
--    Produced products and anything named in a production are lines too.
-- Run after core_026_inventory_ids_in_products.sql.
alter table core.ingredient_production_inputs add column if not exists input_ref text;
update core.ingredient_production_inputs i set input_ref = 'p:' || p.id
  from core.products p
 where i.input_ref is null and p.active and 'p:' || p.id <> i.ref
   and (lower(btrim(p.name)) = lower(btrim(i.name))
     or (i.inventory_id = '0301004' and p.inventory_id = '0301004' and p.name ilike 'decobark nuggets')
     or (i.inventory_id = '0303300' and p.inventory_id = '0303300' and lower(p.name) = 'sawdust' and i.name ilike 'fresh sawdust'));

CREATE OR REPLACE FUNCTION core.save_ingredient_production(p_ref text, p_inputs jsonb)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  ins jsonb := coalesce(p_inputs, '[]'::jsonb);
  n int;
  old jsonb;  -- links already on this product's inputs: an input saved again without one (the older Inventory IDs page) keeps it
begin
  if not core.can_edit_inventory_ids() then
    raise exception 'You are not set up to enter production details.' using errcode = '42501';
  end if;
  if p_ref is null or p_ref !~ '^[pf]:[0-9a-f-]{36}$'
     or not (exists (select 1 from core.products p where p_ref = 'p:' || p.id)
          or exists (select 1 from core.fert_items f where p_ref = 'f:' || f.id)) then
    raise exception 'That line could not be found.' using errcode = 'P0001';
  end if;
  if jsonb_typeof(ins) <> 'array' then ins := '[]'::jsonb; end if;
  select count(*) into n from jsonb_array_elements(ins) s
   where btrim(coalesce(s ->> 'name', '')) <> '' or btrim(coalesce(s ->> 'inventory_id', '')) <> '';
  if n > 30 or exists (select 1 from jsonb_array_elements(ins) s
                        where length(btrim(coalesce(s ->> 'name', ''))) > 160 or length(btrim(coalesce(s ->> 'inventory_id', ''))) > 40) then
    raise exception 'That is too long to save. Shorten it and try again.' using errcode = 'P0001';
  end if;
  if n = 0 then
    delete from core.ingredient_production where ref = p_ref;
    return;
  end if;
  insert into core.ingredient_production (ref, updated_at, updated_by) values (p_ref, now(), auth.uid())
  on conflict (ref) do update set updated_at = now(), updated_by = auth.uid();
  select coalesce(jsonb_object_agg(lower(o.name) || '|' || lower(o.inventory_id), o.input_ref), '{}'::jsonb) into old
    from core.ingredient_production_inputs o where o.ref = p_ref and o.input_ref is not null;
  delete from core.ingredient_production_inputs where ref = p_ref;
  insert into core.ingredient_production_inputs (ref, name, inventory_id, input_ref, sort)
  select p_ref, btrim(coalesce(t.s ->> 'name', '')), btrim(coalesce(t.s ->> 'inventory_id', '')), case when t.s ->> 'ref' ~ '^[pf]:[0-9a-f-]{36}$' and t.s ->> 'ref' <> p_ref then t.s ->> 'ref' else old ->> (lower(btrim(coalesce(t.s ->> 'name', ''))) || '|' || lower(btrim(coalesce(t.s ->> 'inventory_id', '')))) end, (t.ord * 10)::int
    from jsonb_array_elements(ins) with ordinality as t(s, ord)
   where btrim(coalesce(t.s ->> 'name', '')) <> '' or btrim(coalesce(t.s ->> 'inventory_id', '')) <> '';
end;
$function$;

drop function if exists core.ingredient_lines();
CREATE OR REPLACE FUNCTION core.ingredient_lines()
 RETURNS TABLE(ref text, name text, kind text, source text, unit text, supplier text, supplier_id uuid, owner text, inventory_id text, inventory_name text, counted numeric, counted_on date, received numeric, on_hand numeric, bought_qty numeric, bought_cost numeric, last_received date, last_cost_each numeric, cost numeric, cost_unit text, in_mixes boolean, tracked boolean, made_from jsonb, lbs_per_yard numeric, weight_updated_at timestamp with time zone, sold_in jsonb, mixes jsonb)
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
         i.basis is not null, true, (select jsonb_agg(jsonb_build_object('name', pi.name, 'inventory_id', pi.inventory_id, 'ref', pi.input_ref) order by pi.sort, pi.id) from core.ingredient_production_inputs pi where pi.ref = 'f:' || i.id), null::numeric, null::timestamptz, null::jsonb, (select jsonb_agg(distinct m.name) from mixmaker.mix_ingredients mi join mixmaker.mixes m on m.id = mi.mix_id where m.status <> 'archived' and (mi.fert_item_id = i.id or (mi.fert_item_id is null and mi.product_id is null and lower(btrim(mi.fert_name)) = lower(coalesce(nullif(btrim(i.mix_name), ''), i.name)))))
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
         case when core.can_see_costs() then b.cost_per_yard end, 'yd', coalesce(b.in_mixes, false), false, (select jsonb_agg(jsonb_build_object('name', pi.name, 'inventory_id', pi.inventory_id, 'ref', pi.input_ref) order by pi.sort, pi.id) from core.ingredient_production_inputs pi where pi.ref = 'p:' || p.id), p.lbs_per_yard::numeric, p.weight_updated_at::timestamptz, (select jsonb_agg(a.name order by a.sort, a.name) from core.product_apps pa join core.apps a on a.slug = pa.app_slug where pa.product_id = p.id and pa.app_slug in ('retail-yard', 'bulk-dispatch', 'blower', 'specialty')), (select jsonb_agg(distinct m.name) from mixmaker.mix_ingredients mi join mixmaker.mixes m on m.id = mi.mix_id where m.status <> 'archived' and mi.product_id = p.id)
  from core.products p left join core.bulk_inventory b on b.product_id = p.id
  left join lateral (select s.id, s.name from core.product_suppliers x join core.suppliers s on s.id = x.supplier_id
                      where x.product_id = p.id order by x.is_primary desc nulls last, s.name limit 1) ps on true
  left join core.inventory_items ii on ii.invt_id = p.inventory_id
  left join rc on rc.ref = 'p:' || p.id
  where p.active and (p.source in ('bought', 'produced') or (b.product_id is not null and coalesce(p.source, '') <> 'mixed')
         or exists (select 1 from core.ingredient_production_inputs x where x.input_ref = 'p:' || p.id) or exists (select 1 from core.ingredient_production ip where ip.ref = 'p:' || p.id))
    and (core.can_count_fert() or core.can_receive() or core.can_edit_inventory_ids());
$function$;
revoke all on function core.ingredient_lines() from public, anon;
grant execute on function core.ingredient_lines() to authenticated;
