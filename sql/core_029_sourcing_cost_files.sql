-- Products: sourcing form, second pass (2026-12-30).
-- The supplier can be changed from the form (core.set_line_supplier; a new name becomes a new supplier),
-- a line made here says what it is made from (sourcing people may save production), a typed cost with its
-- unit and date, price breaks, and documents attached to the line (core.sourcing_files, private "sourcing"
-- storage bucket under sourcing/<p|f>-<line id>/). Run after core_028_sourcing_capture.sql.
alter table core.ingredient_sourcing
  add column if not exists price_breaks jsonb not null default '[]'::jsonb, add column if not exists cost numeric,
  add column if not exists cost_unit text not null default '', add column if not exists cost_date date, add column if not exists cost_note text not null default '';

create table if not exists core.sourcing_files (
  id uuid primary key default gen_random_uuid(), ref text not null check (ref ~ '^[pf]:[0-9a-f-]{36}$'), supplier_id uuid,
  path text not null unique check (path ~ '^sourcing/[pf]-[0-9a-f-]{36}/[A-Za-z0-9._ -]{1,140}$'), name text not null check (length(name) between 1 and 200),
  size bigint, added_by uuid references auth.users(id) on delete set null, added_at timestamptz not null default now());
alter table core.sourcing_files enable row level security;
revoke all on core.sourcing_files from anon, authenticated;

insert into storage.buckets (id, name, public) values ('sourcing', 'sourcing', false) on conflict (id) do nothing;
drop policy if exists sourcing_file_upload on storage.objects;
create policy sourcing_file_upload on storage.objects for insert to authenticated
  with check (bucket_id = 'sourcing' and core.can_edit_sourcing() and name ~ '^sourcing/[pf]-[0-9a-f-]{36}/[A-Za-z0-9._ -]{1,140}$');
drop policy if exists sourcing_file_read on storage.objects;
create policy sourcing_file_read on storage.objects for select to authenticated using (bucket_id = 'sourcing' and core.can_edit_sourcing());

drop function if exists core.ingredient_sourcing_list();
CREATE OR REPLACE FUNCTION core.add_sourcing_file(p_ref text, p_supplier uuid, p_path text, p_name text, p_size bigint)
 RETURNS uuid
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare v uuid;
begin
  if not core.can_edit_sourcing() then raise exception 'You are not set up to fill in ingredient sourcing.' using errcode = '42501'; end if;
  if p_ref is null or p_ref !~ '^[pf]:[0-9a-f-]{36}$' or p_path is null or p_path !~ ('^sourcing/' || replace(p_ref, ':', '-') || '/[A-Za-z0-9._ -]{1,140}$') then
    raise exception 'That file could not be attached.' using errcode = 'P0001';
  end if;
  insert into core.sourcing_files (ref, supplier_id, path, name, size, added_by)
  values (p_ref, p_supplier, p_path, left(coalesce(nullif(btrim(p_name), ''), 'file'), 200), p_size, auth.uid())
  on conflict (path) do update set name = excluded.name, size = excluded.size, added_by = auth.uid(), added_at = now()
  returning id into v;
  return v;
end;
$function$;

CREATE OR REPLACE FUNCTION core.delete_sourcing_file(p_id uuid)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
begin
  if not core.can_edit_sourcing() then raise exception 'You are not set up to fill in ingredient sourcing.' using errcode = '42501'; end if;
  delete from core.sourcing_files f where f.id = p_id and (f.added_by = auth.uid() or core.is_admin());
  if not found then raise exception 'Only the person who attached a file, or an admin, can remove it.' using errcode = 'P0001'; end if;
end;
$function$;

CREATE OR REPLACE FUNCTION core.ingredient_sourcing_list()
 RETURNS TABLE(ref text, section text, ingredient text, line text, counted_in text, supplier_id uuid, supplier text, why text, ordering text, order_type text, freight text, pricing text, order_every numeric, order_every_unit text, lead_days numeric, order_qty numeric, order_unit text, min_order numeric, on_hand_min numeric, on_hand_target numeric, on_hand_unit text, on_hand_notes text, price_how text, price_changes text, price_terms text, certificates text, customs text, notes text, done boolean, done_by text, done_at timestamp with time zone, updated_by text, updated_at timestamp with time zone, price_breaks jsonb, cost numeric, cost_unit text, cost_date date, cost_note text, cost_on_file numeric, cost_on_file_unit text, produced boolean, made_from jsonb, files jsonb)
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
            from core.sourcing_files f where f.ref = x.ref)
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
  if not (core.can_edit_inventory_ids() or core.can_edit_sourcing()) then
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
  foreach k in array array['why', 'ordering', 'order_type', 'freight', 'pricing', 'on_hand_notes', 'certificates', 'customs', 'notes', 'cost_note'] loop
    if length(btrim(coalesce(p ->> k, ''))) > 2000 then raise exception 'One of the notes is too long to save (2,000 characters at most).' using errcode = 'P0001'; end if;
  end loop;
  foreach k in array array['order_every_unit', 'order_unit', 'on_hand_unit', 'price_how', 'price_changes', 'price_terms', 'cost_unit'] loop
    if length(btrim(coalesce(p ->> k, ''))) > 60 then raise exception 'One of the short answers is too long.' using errcode = 'P0001'; end if;
  end loop;
  foreach k in array array['order_every', 'lead_days', 'order_qty', 'min_order', 'on_hand_min', 'on_hand_target', 'cost'] loop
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
    done = now_done,
    done_by = case when now_done and coalesce(was, false) then s.done_by when now_done then auth.uid() end,
    done_at = case when now_done and coalesce(was, false) then s.done_at when now_done then now() end,
    updated_at = now(), updated_by = auth.uid()
  where s.ref = p_ref and s.supplier_id = sid;
end;
$function$;

CREATE OR REPLACE FUNCTION core.set_line_supplier(p_ref text, p_old uuid, p_name text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  v text := btrim(coalesce(p_name, '')); new_id uuid; pid uuid; zero uuid := '00000000-0000-0000-0000-000000000000';
begin
  if not core.can_edit_sourcing() then raise exception 'You are not set up to fill in ingredient sourcing.' using errcode = '42501'; end if;
  if v = '' or length(v) > 160 then raise exception 'Type the supplier''s name.' using errcode = 'P0001'; end if;
  if p_ref is null or p_ref !~ '^[pf]:[0-9a-f-]{36}$' then raise exception 'That line could not be found.' using errcode = 'P0001'; end if;
  select s.id into new_id from core.suppliers s where core.norm_name(s.name) = core.norm_name(v);
  if new_id is null then
    insert into core.suppliers (name, updated_by) values (v, auth.uid()) returning id into new_id;
  else
    update core.suppliers s set active = true where s.id = new_id and not s.active;
  end if;
  if p_ref like 'f:%' then
    update core.fert_items f set supplier_id = new_id, supplier = (select s.name from core.suppliers s where s.id = new_id) where 'f:' || f.id = p_ref;
    if not found then raise exception 'That line could not be found.' using errcode = 'P0001'; end if;
  else
    pid := substr(p_ref, 3)::uuid;
    if not exists (select 1 from core.products p where p.id = pid) then raise exception 'That line could not be found.' using errcode = 'P0001'; end if;
    if p_old is not null and p_old <> new_id then
      if exists (select 1 from core.product_suppliers x where x.product_id = pid and x.supplier_id = new_id) then
        delete from core.product_suppliers x where x.product_id = pid and x.supplier_id = p_old;
      else
        update core.product_suppliers x set supplier_id = new_id where x.product_id = pid and x.supplier_id = p_old;
      end if;
    end if;
    insert into core.product_suppliers (product_id, supplier_id, is_primary, notes)
    values (pid, new_id, not exists (select 1 from core.product_suppliers x where x.product_id = pid), '') on conflict do nothing;
  end if;
  -- what was already answered for the line follows it to the new supplier
  update core.ingredient_sourcing g set supplier_id = new_id
   where g.ref = p_ref and g.supplier_id = coalesce(p_old, zero) and coalesce(p_old, zero) <> new_id
     and not exists (select 1 from core.ingredient_sourcing z where z.ref = p_ref and z.supplier_id = new_id);
  return jsonb_build_object('id', new_id, 'name', (select s.name from core.suppliers s where s.id = new_id));
end;
$function$;

revoke all on function core.ingredient_sourcing_list(), core.save_sourcing(text, uuid, jsonb), core.add_sourcing_file(text, uuid, text, text, bigint), core.delete_sourcing_file(uuid), core.set_line_supplier(text, uuid, text) from public, anon;
grant execute on function core.ingredient_sourcing_list(), core.save_sourcing(text, uuid, jsonb), core.add_sourcing_file(text, uuid, text, text, bigint), core.delete_sourcing_file(uuid), core.set_line_supplier(text, uuid, text) to authenticated;

-- The people filling in ingredient sourcing can also edit supplier profiles, contacts and which products a
-- supplier has (not delete a supplier; pricing terms only if they see costs).
drop policy if exists suppliers_write on core.suppliers;
drop policy if exists suppliers_add on core.suppliers;
drop policy if exists suppliers_edit on core.suppliers;
drop policy if exists suppliers_delete on core.suppliers;
create policy suppliers_add on core.suppliers for insert to authenticated with check ((select core.can_edit_sourcing()));
create policy suppliers_edit on core.suppliers for update to authenticated using ((select core.can_edit_sourcing())) with check ((select core.can_edit_sourcing()));
create policy suppliers_delete on core.suppliers for delete to authenticated using ((select core.can_count_fert()));
drop policy if exists supplier_contacts_write on core.supplier_contacts;
create policy supplier_contacts_write on core.supplier_contacts for all to authenticated using ((select core.can_edit_sourcing())) with check ((select core.can_edit_sourcing()));
drop policy if exists product_suppliers_write on core.product_suppliers;
create policy product_suppliers_write on core.product_suppliers for all to authenticated using ((select core.can_edit_sourcing())) with check ((select core.can_edit_sourcing()));
drop policy if exists supplier_pricing_write on core.supplier_pricing;
create policy supplier_pricing_write on core.supplier_pricing for all to authenticated using ((select core.can_edit_sourcing() and core.can_see_costs())) with check ((select core.can_edit_sourcing() and core.can_see_costs()));
