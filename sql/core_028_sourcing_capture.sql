-- Products: the sourcing capture form (2026-12-30).
-- Each Mix Maker ingredient line and supplier gets numbers a reorder schedule can use (how often we order,
-- lead time, order size, smallest order, the on-hand level to reorder at and to fill back to), how pricing
-- arrives, and special notes (certificates, customs paperwork), next to the free-text boxes from before,
-- plus a "done" tick with who and when. Saved a whole form at a time through core.save_sourcing().
-- The people filling it in are rows in core.sourcing_editors (Dan and Nolan were added with Joey).
-- The table and its first functions came from core_023 (applied 2026-12-16).
alter table core.ingredient_sourcing
  add column if not exists order_every numeric, add column if not exists order_every_unit text not null default '',
  add column if not exists lead_days numeric, add column if not exists order_qty numeric, add column if not exists order_unit text not null default '',
  add column if not exists min_order numeric, add column if not exists on_hand_min numeric, add column if not exists on_hand_target numeric,
  add column if not exists on_hand_unit text not null default '', add column if not exists on_hand_notes text not null default '',
  add column if not exists price_how text not null default '', add column if not exists price_changes text not null default '', add column if not exists price_terms text not null default '',
  add column if not exists certificates text not null default '', add column if not exists customs text not null default '', add column if not exists notes text not null default '',
  add column if not exists done boolean not null default false, add column if not exists done_by uuid references auth.users(id) on delete set null, add column if not exists done_at timestamptz;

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
  foreach k in array array['why', 'ordering', 'order_type', 'freight', 'pricing', 'on_hand_notes', 'certificates', 'customs', 'notes'] loop
    if length(btrim(coalesce(p ->> k, ''))) > 2000 then raise exception 'One of the notes is too long to save (2,000 characters at most).' using errcode = 'P0001'; end if;
  end loop;
  foreach k in array array['order_every_unit', 'order_unit', 'on_hand_unit', 'price_how', 'price_changes', 'price_terms'] loop
    if length(btrim(coalesce(p ->> k, ''))) > 60 then raise exception 'One of the short answers is too long.' using errcode = 'P0001'; end if;
  end loop;
  foreach k in array array['order_every', 'lead_days', 'order_qty', 'min_order', 'on_hand_min', 'on_hand_target'] loop
    t := btrim(coalesce(p ->> k, ''));
    if t <> '' and (t !~ '^[0-9]{1,9}(\.[0-9]{1,4})?$') then raise exception 'A number box has something that is not a number in it.' using errcode = 'P0001'; end if;
  end loop;
  if btrim(coalesce(p ->> 'order_every_unit', '')) not in ('', 'days', 'weeks', 'months') then raise exception 'Pick days, weeks or months.' using errcode = 'P0001'; end if;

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
    done = now_done,
    done_by = case when now_done and coalesce(was, false) then s.done_by when now_done then auth.uid() end,
    done_at = case when now_done and coalesce(was, false) then s.done_at when now_done then now() end,
    updated_at = now(), updated_by = auth.uid()
  where s.ref = p_ref and s.supplier_id = sid;
end;
$function$;
revoke all on function core.save_sourcing(text, uuid, jsonb) from public, anon;
grant execute on function core.save_sourcing(text, uuid, jsonb) to authenticated;

drop function if exists core.ingredient_sourcing_list();
CREATE OR REPLACE FUNCTION core.ingredient_sourcing_list()
 RETURNS TABLE(ref text, section text, ingredient text, line text, counted_in text, supplier_id uuid, supplier text, why text, ordering text, order_type text, freight text, pricing text, order_every numeric, order_every_unit text, lead_days numeric, order_qty numeric, order_unit text, min_order numeric, on_hand_min numeric, on_hand_target numeric, on_hand_unit text, on_hand_notes text, price_how text, price_changes text, price_terms text, certificates text, customs text, notes text, done boolean, done_by text, done_at timestamp with time zone, updated_by text, updated_at timestamp with time zone)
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
         (select coalesce(nullif(btrim(pe.full_name), ''), split_part(pe.email, '@', 1)) from core.people pe where pe.user_id = s.updated_by), s.updated_at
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
revoke all on function core.ingredient_sourcing_list() from public, anon;
grant execute on function core.ingredient_sourcing_list() to authenticated;
