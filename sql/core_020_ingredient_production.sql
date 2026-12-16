-- =====================================================================
-- Rexius core — step 20: how a processed ingredient is produced
-- ---------------------------------------------------------------------
-- For the PRODUCTION project (fxajnoeoclnbggbkkpxn), after
-- core_019_inventory_ids.sql. Safe to re-run. Only adds.
--
-- Some ingredients are bought, received into inventory and used as they are.
-- Others are bought and received under one inventory ID, then processed with
-- labor and equipment (a loader, a screen, a grinder: any number of lines) and
-- become a different item, under a different inventory ID, that goes into mixes.
-- For those, this keeps, against the ingredient line Mix Maker uses:
--   core.ingredient_production         what it is received as, and that item's inventory ID
--   core.ingredient_production_steps   the labor and equipment lines, in order
-- ref is the ingredient line: 'p:<core.products id>' or 'f:<core.fert_items id>'.
-- A line with no row here is used as received.
-- Typed in on /Production/inventory-ids/ by the same people who enter inventory
-- IDs; anyone signed in can read it. No costs or hours are kept here yet.
-- =====================================================================
create table if not exists core.ingredient_production (
  ref                    text primary key check (ref ~ '^[pf]:[0-9a-f-]{36}$'),
  received_name          text not null default '' check (length(received_name) <= 160),
  received_inventory_id  text not null default '' check (length(received_inventory_id) <= 40),
  updated_at             timestamptz not null default now(),
  updated_by             uuid references auth.users(id) on delete set null
);
create table if not exists core.ingredient_production_steps (
  id    bigint generated always as identity primary key,
  ref   text not null references core.ingredient_production(ref) on delete cascade,
  kind  text not null check (kind in ('labor', 'equipment')),
  name  text not null check (length(btrim(name)) between 1 and 80),
  sort  int  not null default 0
);
create index if not exists ingredient_production_steps_ref on core.ingredient_production_steps (ref, sort);

alter table core.ingredient_production       enable row level security;
alter table core.ingredient_production_steps enable row level security;
drop policy if exists ingredient_production_read       on core.ingredient_production;
drop policy if exists ingredient_production_steps_read on core.ingredient_production_steps;
create policy ingredient_production_read       on core.ingredient_production       for select to authenticated using (true);
create policy ingredient_production_steps_read on core.ingredient_production_steps for select to authenticated using (true);
revoke all on core.ingredient_production, core.ingredient_production_steps from anon, public;
grant select on core.ingredient_production, core.ingredient_production_steps to authenticated;   -- written only through the function below

-- The Inventory IDs page's list, now with each line's production (null = used as received).
drop function if exists core.mix_ingredient_ids();
create function core.mix_ingredient_ids()
returns table (ref text, section text, ingredient text, line text, supplier text, counted_in text, inventory_id text, production jsonb)
language sql stable security definer set search_path = ''
as $$
  select x.ref, x.section, x.ingredient, x.line, x.supplier, x.counted_in, x.inventory_id,
         (select jsonb_build_object('received_name', ip.received_name, 'received_inventory_id', ip.received_inventory_id,
                   'steps', coalesce((select jsonb_agg(jsonb_build_object('kind', st.kind, 'name', st.name) order by st.sort, st.id)
                                        from core.ingredient_production_steps st where st.ref = ip.ref), '[]'::jsonb))
            from core.ingredient_production ip where ip.ref = x.ref)
  from (
    select 'p:' || p.id as ref, 'bulk' as section, p.name as ingredient, p.name as line,
           coalesce((select string_agg(s.name, ', ' order by ps.is_primary desc, s.name)
                       from core.product_suppliers ps join core.suppliers s on s.id = ps.supplier_id and s.active
                      where ps.product_id = p.id), '') as supplier,
           coalesce(b.unit, '') as counted_in, p.inventory_id
      from core.products p join core.bulk_inventory b on b.product_id = p.id
     where p.active and b.in_mixes and p.source is distinct from 'mixed'
    union all
    select 'f:' || f.id, case when f.basis = 'volume' then 'bulk' else 'adds' end,
           coalesce(nullif(btrim(f.mix_name), ''), f.name), f.name, coalesce(f.supplier, ''), coalesce(f.unit, ''), f.inventory_id
      from core.fert_items f
     where f.active and f.basis is not null
  ) x
  where core.can_edit_inventory_ids();
$$;

-- Save one line's production in one step. p_steps = [ { kind: 'labor' | 'equipment', name } ].
-- Everything blank and no steps = the line is used as received: its production is removed.
create or replace function core.save_ingredient_production(p_ref text, p_received_name text, p_received_id text, p_steps jsonb)
returns void
language plpgsql security definer set search_path = ''
as $$
declare
  nm text := btrim(coalesce(p_received_name, ''));
  rid text := btrim(coalesce(p_received_id, ''));
  steps jsonb := coalesce(p_steps, '[]'::jsonb);
  n int;
begin
  if not core.can_edit_inventory_ids() then
    raise exception 'You are not set up to enter production details.' using errcode = '42501';
  end if;
  if p_ref is null or p_ref !~ '^[pf]:[0-9a-f-]{36}$'
     or not (exists (select 1 from core.products p where p_ref = 'p:' || p.id)
          or exists (select 1 from core.fert_items f where p_ref = 'f:' || f.id)) then
    raise exception 'That line could not be found.' using errcode = 'P0001';
  end if;
  if jsonb_typeof(steps) <> 'array' then steps := '[]'::jsonb; end if;
  select count(*) into n from jsonb_array_elements(steps) s where btrim(coalesce(s ->> 'name', '')) <> '';
  if length(nm) > 160 or length(rid) > 40 or n > 20
     or exists (select 1 from jsonb_array_elements(steps) s where length(btrim(coalesce(s ->> 'name', ''))) > 80) then
    raise exception 'That is too long to save. Shorten it and try again.' using errcode = 'P0001';
  end if;
  if nm = '' and rid = '' and n = 0 then
    delete from core.ingredient_production where ref = p_ref;
    return;
  end if;
  insert into core.ingredient_production (ref, received_name, received_inventory_id, updated_at, updated_by)
  values (p_ref, nm, rid, now(), auth.uid())
  on conflict (ref) do update set received_name = excluded.received_name, received_inventory_id = excluded.received_inventory_id,
                                  updated_at = now(), updated_by = auth.uid();
  delete from core.ingredient_production_steps where ref = p_ref;
  insert into core.ingredient_production_steps (ref, kind, name, sort)
  select p_ref, case when t.s ->> 'kind' = 'labor' then 'labor' else 'equipment' end, btrim(t.s ->> 'name'), (t.ord * 10)::int
    from jsonb_array_elements(steps) with ordinality as t(s, ord)
   where btrim(coalesce(t.s ->> 'name', '')) <> '';
end;
$$;

revoke all on function core.mix_ingredient_ids(), core.save_ingredient_production(text, text, text, jsonb) from anon, public;
grant execute on function core.mix_ingredient_ids(), core.save_ingredient_production(text, text, text, jsonb) to authenticated;
