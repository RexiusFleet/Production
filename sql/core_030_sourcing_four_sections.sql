-- Products: the sourcing form in four sections (2026-12-30).
-- Supplier relationship, purchasing patterns, pricing, what else. New answers: the reasons ticked for a
-- supplier and whether it is the primary or a secondary source, preseason buying (yes/no, how much, when),
-- who gets the pricing, and testing. Run after core_029_sourcing_cost_files.sql.
alter table core.ingredient_sourcing
  add column if not exists reasons text not null default '', add column if not exists role text not null default '',
  add column if not exists preseason text not null default '', add column if not exists preseason_qty numeric, add column if not exists preseason_when text not null default '',
  add column if not exists price_who text not null default '', add column if not exists testing text not null default '';

drop function if exists core.ingredient_sourcing_list();
CREATE OR REPLACE FUNCTION core.ingredient_sourcing_list()
 RETURNS TABLE(ref text, section text, ingredient text, line text, counted_in text, supplier_id uuid, supplier text, why text, ordering text, order_type text, freight text, pricing text, order_every numeric, order_every_unit text, lead_days numeric, order_qty numeric, order_unit text, min_order numeric, on_hand_min numeric, on_hand_target numeric, on_hand_unit text, on_hand_notes text, price_how text, price_changes text, price_terms text, certificates text, customs text, notes text, done boolean, done_by text, done_at timestamp with time zone, updated_by text, updated_at timestamp with time zone, price_breaks jsonb, cost numeric, cost_unit text, cost_date date, cost_note text, cost_on_file numeric, cost_on_file_unit text, produced boolean, made_from jsonb, files jsonb, reasons text, role text, preseason text, preseason_qty numeric, preseason_when text, price_who text, testing text)
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
  select x.ref, x.section, x.ingredient, x.line, x.counted_in, x.supplier_id, x.supplier,
         coalesce(s.why, ''), coalesce(s.ordering, ''), coalesce(s.order_type, ''), coalesce(s.freight, ''), coalesce(s.pricing, ''),
         s.order_every, coalesce(s.order_every_unit, ''), s.lead_days, s.order_qty, coalesce(s.order_unit, ''), s.min_order, s.on_hand_min, s.on_hand_target,
         coalesce(s.on_hand_unit, ''), coalesce(s.on_hand_notes, ''), coalesce(s.price_how, ''), coalesce(s.price_changes, ''), coalesce(s.price_terms, ''),
         coalesce(s.certificates, ''), coalesce(s.customs, ''), coalesce(s.notes, ''), coalesce(s.done, false),
         (select coalesce(nullif(btrim(pe.full_name), ''), split_part(pe.email, '@', 1)) from core.people pe where pe.user_id = s.done_by), s.done_at,
         (select coalesce(nullif(btrim(pe.full_name), ''), split_part(pe.email, '@', 1)) from core.people pe where pe.user_id = s.updated_by), s.updated_at,
         coalesce(s.price_breaks, '[]'::jsonb), s.cost, coalesce(s.cost_unit, ''), s.cost_date, coalesce(s.cost_note, ''),
         case when core.can_see_costs() then coalesce((select fc.cost from core.fert_costs fc where 'f:' || fc.item_id = x.ref), (select b.cost_per_yard from core.bulk_inventory b where 'p:' || b.product_id = x.ref)) end,
         coalesce((select case when i.basis = 'weight' then 'lb' when i.basis = 'per_yard' then 'yd of mix' else coalesce(nullif(i.package, ''), 'package') end from core.fert_items i where 'f:' || i.id = x.ref), 'yd'),
         coalesce((select p.source = 'produced' from core.products p where 'p:' || p.id = x.ref), false) or exists (select 1 from core.ingredient_production ip where ip.ref = x.ref),
         (select jsonb_agg(jsonb_build_object('name', coalesce((select p.name from core.products p where 'p:' || p.id = pi.input_ref), pi.name), 'inventory_id', pi.inventory_id, 'ref', pi.input_ref) order by pi.sort, pi.id)
            from core.ingredient_production_inputs pi where pi.ref = x.ref),
         (select jsonb_agg(jsonb_build_object('id', f.id, 'path', f.path, 'name', f.name, 'at', f.added_at,
                   'by', (select coalesce(nullif(btrim(pe.full_name), ''), split_part(pe.email, '@', 1)) from core.people pe where pe.user_id = f.added_by)) order by f.added_at)
            from core.sourcing_files f where f.ref = x.ref),
         coalesce(s.reasons, ''), coalesce(s.role, ''), coalesce(s.preseason, ''), s.preseason_qty, coalesce(s.preseason_when, ''), coalesce(s.price_who, ''), coalesce(s.testing, '')
  from (
    select 'p:' || p.id as ref, 'bulk' as section, p.name as ingredient, p.name as line, coalesce(b.unit, '') as counted_in,
           ps.supplier_id, coalesce(ps.name, '') as supplier
      from core.products p join core.bulk_inventory b on b.product_id = p.id
      left join lateral (select l.supplier_id, s.name from core.product_suppliers l join core.suppliers s on s.id = l.supplier_id and s.active
                          where l.product_id = p.id) ps on true
     where p.active and b.in_mixes and p.source is distinct from 'mixed'
    union all
    select 'f:' || f.id, case when f.basis = 'volume' then 'bulk' else 'adds' end,
           coalesce(nullif(btrim(f.mix_name), ''), f.name), f.name, coalesce(f.unit, ''),
           f.supplier_id, coalesce(s.name, f.supplier, '')
      from core.fert_items f left join core.suppliers s on s.id = f.supplier_id
     where f.active and f.basis is not null
  ) x
  left join core.ingredient_sourcing s on s.ref = x.ref and s.supplier_id = coalesce(x.supplier_id, '00000000-0000-0000-0000-000000000000')
  where core.can_edit_sourcing();
$function$;

CREATE OR REPLACE FUNCTION core.save_sourcing(p_ref text, p_supplier uuid, p jsonb)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  sid uuid := coalesce(p_supplier, '00000000-0000-0000-0000-000000000000');
  k text; t text; was boolean; now_done boolean := coalesce((p ->> 'done')::boolean, false);
begin
  if not core.can_edit_sourcing() then
    raise exception 'You are not set up to fill in ingredient sourcing.' using errcode = '42501';
  end if;
  if p_ref is null or p_ref !~ '^[pf]:[0-9a-f-]{36}$'
     or not (exists (select 1 from core.products x where p_ref = 'p:' || x.id)
          or exists (select 1 from core.fert_items f where p_ref = 'f:' || f.id)) then
    raise exception 'That line could not be found.' using errcode = 'P0001';
  end if;
  foreach k in array array['why', 'ordering', 'order_type', 'freight', 'pricing', 'on_hand_notes', 'certificates', 'customs', 'notes', 'cost_note', 'reasons', 'price_who', 'testing'] loop
    if length(btrim(coalesce(p ->> k, ''))) > 2000 then raise exception 'One of the notes is too long to save (2,000 characters at most).' using errcode = 'P0001'; end if;
  end loop;
  foreach k in array array['order_every_unit', 'order_unit', 'on_hand_unit', 'price_how', 'price_changes', 'price_terms', 'cost_unit', 'role', 'preseason', 'preseason_when'] loop
    if length(btrim(coalesce(p ->> k, ''))) > 60 then raise exception 'One of the short answers is too long.' using errcode = 'P0001'; end if;
  end loop;
  foreach k in array array['order_every', 'lead_days', 'order_qty', 'min_order', 'on_hand_min', 'on_hand_target', 'cost', 'preseason_qty'] loop
    t := btrim(coalesce(p ->> k, ''));
    if t <> '' and (t !~ '^[0-9]{1,9}(\.[0-9]{1,4})?$') then raise exception 'A number box has something that is not a number in it.' using errcode = 'P0001'; end if;
  end loop;
  if btrim(coalesce(p ->> 'order_every_unit', '')) not in ('', 'days', 'weeks', 'months') then raise exception 'Pick days, weeks or months.' using errcode = 'P0001'; end if;

  if length(coalesce((p -> 'price_breaks')::text, '')) > 3000 then raise exception 'There are too many price breaks to save.' using errcode = 'P0001'; end if;

  select s.done into was from core.ingredient_sourcing s where s.ref = p_ref and s.supplier_id = sid;
  insert into core.ingredient_sourcing (ref, supplier_id, updated_by) values (p_ref, sid, auth.uid()) on conflict (ref, supplier_id) do nothing;
  update core.ingredient_sourcing s set
    why = btrim(coalesce(p ->> 'why', '')), ordering = btrim(coalesce(p ->> 'ordering', '')), order_type = btrim(coalesce(p ->> 'order_type', '')),
    freight = btrim(coalesce(p ->> 'freight', '')), pricing = btrim(coalesce(p ->> 'pricing', '')),
    order_every = nullif(btrim(coalesce(p ->> 'order_every', '')), '')::numeric, order_every_unit = btrim(coalesce(p ->> 'order_every_unit', '')),
    lead_days = nullif(btrim(coalesce(p ->> 'lead_days', '')), '')::numeric, order_qty = nullif(btrim(coalesce(p ->> 'order_qty', '')), '')::numeric,
    order_unit = btrim(coalesce(p ->> 'order_unit', '')), min_order = nullif(btrim(coalesce(p ->> 'min_order', '')), '')::numeric,
    on_hand_min = nullif(btrim(coalesce(p ->> 'on_hand_min', '')), '')::numeric, on_hand_target = nullif(btrim(coalesce(p ->> 'on_hand_target', '')), '')::numeric,
    on_hand_unit = btrim(coalesce(p ->> 'on_hand_unit', '')), on_hand_notes = btrim(coalesce(p ->> 'on_hand_notes', '')),
    price_how = btrim(coalesce(p ->> 'price_how', '')), price_changes = btrim(coalesce(p ->> 'price_changes', '')), price_terms = btrim(coalesce(p ->> 'price_terms', '')),
    certificates = btrim(coalesce(p ->> 'certificates', '')), customs = btrim(coalesce(p ->> 'customs', '')), notes = btrim(coalesce(p ->> 'notes', '')),
    cost = nullif(btrim(coalesce(p ->> 'cost', '')), '')::numeric, cost_unit = btrim(coalesce(p ->> 'cost_unit', '')), cost_note = btrim(coalesce(p ->> 'cost_note', '')),
    cost_date = case when nullif(btrim(coalesce(p ->> 'cost', '')), '') is null then null when (p ->> 'cost_date') ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$' then (p ->> 'cost_date')::date else coalesce(s.cost_date, current_date) end,
    price_breaks = case when jsonb_typeof(p -> 'price_breaks') = 'array' then p -> 'price_breaks' else '[]'::jsonb end,
    reasons = btrim(coalesce(p ->> 'reasons', '')), role = btrim(coalesce(p ->> 'role', '')), preseason = btrim(coalesce(p ->> 'preseason', '')),
    preseason_qty = nullif(btrim(coalesce(p ->> 'preseason_qty', '')), '')::numeric, preseason_when = btrim(coalesce(p ->> 'preseason_when', '')),
    price_who = btrim(coalesce(p ->> 'price_who', '')), testing = btrim(coalesce(p ->> 'testing', '')),
    done = now_done,
    done_by = case when now_done and coalesce(was, false) then s.done_by when now_done then auth.uid() end,
    done_at = case when now_done and coalesce(was, false) then s.done_at when now_done then now() end,
    updated_at = now(), updated_by = auth.uid()
  where s.ref = p_ref and s.supplier_id = sid;
end;
$function$;

revoke all on function core.ingredient_sourcing_list(), core.save_sourcing(text, uuid, jsonb) from public, anon;
grant execute on function core.ingredient_sourcing_list(), core.save_sourcing(text, uuid, jsonb) to authenticated;
