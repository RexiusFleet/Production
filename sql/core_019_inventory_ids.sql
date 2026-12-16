-- =====================================================================
-- Rexius core — step 19: an inventory ID on every Mix Maker ingredient
-- ---------------------------------------------------------------------
-- For the PRODUCTION project (fxajnoeoclnbggbkkpxn). Safe to re-run. Only adds.
--
-- Each line Mix Maker can put in a recipe gets an inventory ID: loose bulk
-- materials (core.products) and everything set up for mixes on the Fertilizers
-- list (core.fert_items). It is typed in on its own small page,
-- /Production/inventory-ids/, by the people ticked for the "Inventory IDs"
-- tile on the hub. They see the ingredient, its supplier and the ID, and
-- nothing else: no costs, no counts. They cannot change anything but the ID.
-- =====================================================================
alter table core.products   add column if not exists inventory_id text not null default '' check (length(inventory_id) <= 40);
alter table core.fert_items add column if not exists inventory_id text not null default '' check (length(inventory_id) <= 40);

create or replace function core.can_edit_inventory_ids()
returns boolean
language sql stable security definer set search_path = ''
as $$
  select exists (select 1 from core.people p where p.user_id = auth.uid() and p.is_admin)
      or exists (select 1 from core.app_access x where x.user_id = auth.uid() and x.app_slug = 'inventory-ids');
$$;

-- The same list as the Mix Maker Ingredients tab in Products, cut down to what
-- this page shows. section: 'bulk' (goes in by volume) or 'adds' (by the pound
-- or per finished yard): the rule Mix Maker itself uses.
create or replace function core.mix_ingredient_ids()
returns table (ref text, section text, ingredient text, line text, supplier text, counted_in text, inventory_id text)
language sql stable security definer set search_path = ''
as $$
  select 'p:' || p.id, 'bulk', p.name, p.name,
         coalesce((select string_agg(s.name, ', ' order by ps.is_primary desc, s.name)
                     from core.product_suppliers ps join core.suppliers s on s.id = ps.supplier_id and s.active
                    where ps.product_id = p.id), ''),
         coalesce(b.unit, ''), p.inventory_id
    from core.products p join core.bulk_inventory b on b.product_id = p.id
   where core.can_edit_inventory_ids() and p.active and b.in_mixes and p.source is distinct from 'mixed'
  union all
  select 'f:' || f.id, case when f.basis = 'volume' then 'bulk' else 'adds' end,
         coalesce(nullif(btrim(f.mix_name), ''), f.name), f.name, coalesce(f.supplier, ''), coalesce(f.unit, ''), f.inventory_id
    from core.fert_items f
   where core.can_edit_inventory_ids() and f.active and f.basis is not null;
$$;

create or replace function core.set_inventory_id(p_ref text, p_value text)
returns text
language plpgsql security definer set search_path = ''
as $$
declare v text := btrim(coalesce(p_value, '')); n int;
begin
  if not core.can_edit_inventory_ids() then
    raise exception 'You are not set up to enter inventory IDs.' using errcode = '42501';
  end if;
  if length(v) > 40 then
    raise exception 'An inventory ID can be up to 40 characters.' using errcode = 'P0001';
  end if;
  if p_ref like 'p:%' then
    update core.products set inventory_id = v where id = substr(p_ref, 3)::uuid;
  elsif p_ref like 'f:%' then
    update core.fert_items set inventory_id = v where id = substr(p_ref, 3)::uuid;
  else
    raise exception 'That line could not be found.' using errcode = 'P0001';
  end if;
  get diagnostics n = row_count;
  if n = 0 then raise exception 'That line could not be found.' using errcode = 'P0001'; end if;
  return v;
end;
$$;

revoke all on function core.can_edit_inventory_ids(), core.mix_ingredient_ids(), core.set_inventory_id(text, text) from anon, public;
grant execute on function core.can_edit_inventory_ids(), core.mix_ingredient_ids(), core.set_inventory_id(text, text) to authenticated;

-- The hub tile. Not open to everyone: an admin ticks who gets it.
insert into core.apps (slug, name, description, department, path, sort, open_to_all, active, uses_catalog)
values ('inventory-ids', 'Inventory IDs', 'Enter the inventory ID for each Mix Maker ingredient.', 'Soil Mixing', '/Production/inventory-ids/', 26, false, true, false)
on conflict (slug) do nothing;
