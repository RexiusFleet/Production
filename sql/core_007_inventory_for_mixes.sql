-- =====================================================================
-- Rexius core — step 7: Products becomes the one place for ingredients
-- ---------------------------------------------------------------------
-- For the PRODUCTION project (fxajnoeoclnbggbkkpxn), after core_001 … 006
-- and mixmaker_001 … 004. Safe to re-run. Only adds; nothing existing changes.
--
-- The Products tool gets three tabs:
--   Available Products   the finished materials and which apps use them
--   Bulk Inventory       cost and weight of those bulk materials
--   Fertilizers          the fertilizer inventory, with what Mix Maker needs
-- Mix Maker stops keeping its own ingredient list and reads these instead.
--
--   core.bulk_inventory    cost, organic class and "use in mixes" per product
--   core.fert_costs        cost per fertilizer item
--   core.fert_reserved     which customers a fertilizer item is held for
--   core.cost_history      every cost either list has had
--   core.fert_items        + how it is dosed, package size, organic class, owner
--   core.set_product_weight()  lets the inventory team correct a weight
--
-- WHO SEES COST. Anyone signed in can read the product and fertilizer lists
-- (other apps depend on that), so costs are kept in their own tables.
--   read costs:   hub admins, the inventory team, and Mix Maker users
--   change them:  hub admins and the inventory team
-- "The inventory team" is the list an admin picks on the Fertilizers tab
-- (core.fert_counters): the same people who enter counts.
-- =====================================================================

create or replace function core.can_see_costs()
returns boolean
language sql stable security definer set search_path = ''
as $$
  select core.can_count_fert()
      or exists (select 1 from core.app_access x where x.user_id = auth.uid() and x.app_slug = 'mix-maker');
$$;

-- ---------------------------------------------------------------------
-- Bulk inventory: one optional row per product
-- ---------------------------------------------------------------------
create table if not exists core.bulk_inventory (
  product_id       uuid primary key references core.products(id) on delete cascade,
  cost_per_yard    numeric(10,4) check (cost_per_yard is null or cost_per_yard >= 0),
  needs_cost_check boolean not null default false,
  organic_class    text check (organic_class is null or organic_class in ('certified', 'organic', 'non_organic')),
  in_mixes         boolean not null default false,   -- offered as a bulk ingredient in Mix Maker
  cost_updated_at  timestamptz,
  cost_updated_by  uuid references auth.users(id) on delete set null
);

-- ---------------------------------------------------------------------
-- Fertilizers: what Mix Maker needs to know about an item
-- ---------------------------------------------------------------------
-- basis says how the item goes into a mix (blank = not used in mixes):
--   'weight'    dosed in pounds per finished yard; cost is per pound
--   'per_yard'  applied to every finished yard;    cost is per finished yard
--   'volume'    a share of the mix by volume, in whole packages; cost is per
--               package, and yards_per_package says how big one is
-- mix_name is the name it goes by in a recipe. Two items with the same
-- mix_name and different package sizes (a tote and a bag) are one ingredient
-- that Mix Maker splits into whole packages.
-- owner 'customer' means the customer supplied it: it is counted like anything
-- else, but goes into a mix at no cost.
alter table core.fert_items
  add column if not exists basis             text check (basis is null or basis in ('weight', 'per_yard', 'volume')),
  add column if not exists package           text check (package is null or package in ('bag', 'tote', 'bale', 'jumbo bale')),
  add column if not exists yards_per_package numeric(9,4) check (yards_per_package is null or yards_per_package > 0),
  add column if not exists lbs_per_yard      numeric(8,2) check (lbs_per_yard is null or lbs_per_yard > 0),
  add column if not exists mix_name          text not null default '' check (length(mix_name) <= 160),
  add column if not exists organic_class     text check (organic_class is null or organic_class in ('certified', 'organic', 'non_organic')),
  add column if not exists owner             text not null default 'rexius' check (owner in ('rexius', 'customer'));

create table if not exists core.fert_costs (
  item_id          uuid primary key references core.fert_items(id) on delete cascade,
  cost             numeric(10,4) check (cost is null or cost >= 0),
  needs_cost_check boolean not null default false,
  cost_updated_at  timestamptz,
  cost_updated_by  uuid references auth.users(id) on delete set null
);

-- No rows for an item = any customer can use it.
create table if not exists core.fert_reserved (
  item_id      uuid not null references core.fert_items(id) on delete cascade,
  customer_id  uuid not null references mixmaker.customers(id) on delete cascade,
  primary key (item_id, customer_id)
);
create index if not exists fert_reserved_customer on core.fert_reserved (customer_id);

create table if not exists core.cost_history (
  id           bigint generated always as identity primary key,
  kind         text not null check (kind in ('bulk', 'fert')),
  ref_id       uuid not null,
  cost         numeric(10,4) not null,
  recorded_at  timestamptz not null default now(),
  recorded_by  uuid references auth.users(id) on delete set null
);
create index if not exists cost_history_ref on core.cost_history (kind, ref_id, recorded_at desc);

-- Stamp a cost when it changes, and keep the history.
create or replace function core.bulk_cost_stamp()
returns trigger language plpgsql security definer set search_path = ''
as $$
begin
  if new.cost_per_yard is not null and (tg_op = 'INSERT' or new.cost_per_yard is distinct from old.cost_per_yard) then
    new.cost_updated_at := now();
    new.cost_updated_by := auth.uid();
    insert into core.cost_history (kind, ref_id, cost, recorded_by) values ('bulk', new.product_id, new.cost_per_yard, auth.uid());
  end if;
  return new;
end;
$$;
create or replace function core.fert_cost_stamp()
returns trigger language plpgsql security definer set search_path = ''
as $$
begin
  if new.cost is not null and (tg_op = 'INSERT' or new.cost is distinct from old.cost) then
    new.cost_updated_at := now();
    new.cost_updated_by := auth.uid();
    insert into core.cost_history (kind, ref_id, cost, recorded_by) values ('fert', new.item_id, new.cost, auth.uid());
  end if;
  return new;
end;
$$;
drop trigger if exists cost_stamp on core.bulk_inventory;
create trigger cost_stamp before insert or update on core.bulk_inventory
  for each row execute function core.bulk_cost_stamp();
drop trigger if exists cost_stamp on core.fert_costs;
create trigger cost_stamp before insert or update on core.fert_costs
  for each row execute function core.fert_cost_stamp();

-- The catalog itself is still admin-only to edit. This lets the inventory
-- team correct one thing on it: a product's weight.
create or replace function core.set_product_weight(p_id uuid, p_lbs numeric)
returns void
language plpgsql security definer set search_path = ''
as $$
begin
  if not core.can_count_fert() then
    raise exception 'Only the inventory team can change weights.' using errcode = '42501';
  end if;
  if p_lbs is not null and (p_lbs <= 0 or p_lbs >= 10000) then
    raise exception 'Pounds per yard has to be between 1 and 9,999.' using errcode = 'P0001';
  end if;
  update core.products
     set lbs_per_yard = p_lbs, weight_source = case when p_lbs is null then '' else 'manual' end
   where id = p_id;
end;
$$;

-- ---------------------------------------------------------------------
-- Row-level security
-- ---------------------------------------------------------------------
alter table core.bulk_inventory enable row level security;
alter table core.fert_costs     enable row level security;
alter table core.fert_reserved  enable row level security;
alter table core.cost_history   enable row level security;

drop policy if exists bulk_inventory_read  on core.bulk_inventory;
drop policy if exists bulk_inventory_write on core.bulk_inventory;
drop policy if exists fert_costs_read      on core.fert_costs;
drop policy if exists fert_costs_write     on core.fert_costs;
drop policy if exists fert_reserved_read   on core.fert_reserved;
drop policy if exists fert_reserved_write  on core.fert_reserved;
drop policy if exists cost_history_read    on core.cost_history;

create policy bulk_inventory_read on core.bulk_inventory for select to authenticated
  using ((select core.can_see_costs()));
create policy bulk_inventory_write on core.bulk_inventory for all to authenticated
  using ((select core.can_count_fert())) with check ((select core.can_count_fert()));
create policy fert_costs_read on core.fert_costs for select to authenticated
  using ((select core.can_see_costs()));
create policy fert_costs_write on core.fert_costs for all to authenticated
  using ((select core.can_count_fert())) with check ((select core.can_count_fert()));
create policy fert_reserved_read on core.fert_reserved for select to authenticated
  using ((select core.can_see_costs()));
create policy fert_reserved_write on core.fert_reserved for all to authenticated
  using ((select core.can_count_fert())) with check ((select core.can_count_fert()));
create policy cost_history_read on core.cost_history for select to authenticated
  using ((select core.can_count_fert()));

revoke all on core.bulk_inventory, core.fert_costs, core.fert_reserved, core.cost_history from anon, public;
grant select, insert, update on core.bulk_inventory, core.fert_costs to authenticated;
grant select, insert, delete on core.fert_reserved to authenticated;
grant select on core.cost_history to authenticated;
revoke all on function core.can_see_costs(), core.set_product_weight(uuid, numeric), core.bulk_cost_stamp(), core.fert_cost_stamp() from anon, public;
grant execute on function core.can_see_costs(), core.set_product_weight(uuid, numeric) to authenticated;

-- The inventory team picks which customers an item is held for, so they
-- need the customer list even without the Mix Maker tile.
create or replace function mixmaker.has_access()
returns boolean
language sql stable security definer set search_path = ''
as $$
  select exists (select 1 from core.people p where p.user_id = auth.uid() and p.is_admin)
      or exists (select 1 from core.app_access x
                  where x.user_id = auth.uid() and x.app_slug = 'mix-maker')
      or exists (select 1 from core.fert_counters c where c.user_id = auth.uid());
$$;
