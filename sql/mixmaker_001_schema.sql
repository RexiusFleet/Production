-- =====================================================================
-- Rexius Mix Maker — step 1: schema
-- ---------------------------------------------------------------------
-- Applied to the PRODUCTION project (fxajnoeoclnbggbkkpxn) on 2026-12-01 as
-- migration "mixmaker_001_schema"; kept here as the record. Safe to re-run.
-- Adds a new `mixmaker` schema and one hub tile. Nothing existing is
-- touched: Mix Board (public.mix_*) and the shared catalog (core.products)
-- are left exactly as they are.
--
-- Then: Project Settings → Data API → Exposed schemas → add `mixmaker`.
--
--   mixmaker.ingredients       input materials a mix is built from, with cost
--   mixmaker.ingredient_costs  every cost an ingredient has had (history)
--   mixmaker.customers         built as the rep goes — starts empty
--   mixmaker.contacts          people at a customer
--   mixmaker.mixes             a recipe, for one customer or a house mix
--   mixmaker.mix_ingredients   what is in a mix and how much
--   mixmaker.mix_costs         cost per finished yard of each mix (view)
--
-- The ingredient list and its costs are loaded straight into the database
-- and are deliberately NOT in this repository, which is public.
--
-- Access: hub admins, plus anyone granted the `mix-maker` app on the hub.
-- Ingredient costs are only ever readable by those people.
-- =====================================================================

create schema if not exists mixmaker;

-- "Agritech, LLC" and "agritech llc" are the same name.
create or replace function mixmaker.norm_name(t text)
returns text language sql immutable set search_path = ''
as $$
  select btrim(regexp_replace(regexp_replace(lower(coalesce(t, '')), '[™®©]', '', 'g'), '[^a-z0-9]+', ' ', 'g'));
$$;

create or replace function mixmaker.has_access()
returns boolean
language sql stable security definer set search_path = ''
as $$
  select exists (select 1 from core.people p where p.user_id = auth.uid() and p.is_admin)
      or exists (select 1 from core.app_access x
                  where x.user_id = auth.uid() and x.app_slug = 'mix-maker');
$$;

-- ---------------------------------------------------------------------
-- Ingredients
-- ---------------------------------------------------------------------
-- basis says how an ingredient goes into a mix and how its cost is read:
--   'volume'   a share of the mix by volume (bark, compost, perlite).
--              cost is per package; yards_per_package turns it into $/yard.
--   'weight'   dosed in pounds per finished yard (lime, fertilizer).
--              cost is per pound.
--   'per_yard' a flat charge per finished yard treated (wetting agents).
--              cost is per yard of mix.
create table if not exists mixmaker.ingredients (
  id                 uuid primary key default gen_random_uuid(),
  name               text not null check (length(btrim(name)) between 1 and 160),
  category           text not null default '',
  basis              text not null default 'volume' check (basis in ('volume', 'weight', 'per_yard')),
  package            text not null default 'yard'
                     check (package in ('yard', 'unit', 'bag', 'tote', 'bale', 'jumbo bale', 'lb')),
  cost               numeric(10,4) check (cost is null or cost >= 0),
  yards_per_package  numeric(9,4) check (yards_per_package is null or yards_per_package > 0),
  notes              text not null default '',
  needs_cost_check   boolean not null default false,
  cost_updated_at    timestamptz,
  cost_updated_by    uuid references auth.users(id) on delete set null,
  active             boolean not null default true,
  created_at         timestamptz not null default now(),
  -- a volume ingredient is priced per yard only once its package size is known
  check (basis <> 'weight' or package = 'lb'),
  check (basis <> 'per_yard' or package = 'yard')
);
-- Perlite by the bag and Perlite by the tote are two rows.
create unique index if not exists ingredients_name_package_uq
  on mixmaker.ingredients (mixmaker.norm_name(name), package);

create table if not exists mixmaker.ingredient_costs (
  id             bigint generated always as identity primary key,
  ingredient_id  uuid not null references mixmaker.ingredients(id) on delete cascade,
  cost           numeric(10,4) not null,
  recorded_at    timestamptz not null default now(),
  recorded_by    uuid references auth.users(id) on delete set null
);
create index if not exists ingredient_costs_ingredient
  on mixmaker.ingredient_costs (ingredient_id, recorded_at desc);

create or replace function mixmaker.ingredients_stamp_cost()
returns trigger language plpgsql set search_path = ''
as $$
begin
  if tg_op = 'INSERT' or new.cost is distinct from old.cost then
    if new.cost is not null then
      new.cost_updated_at := now();
      new.cost_updated_by := auth.uid();
      -- Someone typing a cost in the app has checked it. The first load
      -- (no signed-in person) keeps whatever flag it was given.
      if tg_op = 'UPDATE' and auth.uid() is not null then
        new.needs_cost_check := false;
      end if;
    end if;
  end if;
  return new;
end;
$$;

create or replace function mixmaker.ingredients_log_cost()
returns trigger language plpgsql security definer set search_path = ''
as $$
begin
  if new.cost is not null and (tg_op = 'INSERT' or new.cost is distinct from old.cost) then
    insert into mixmaker.ingredient_costs (ingredient_id, cost, recorded_by)
    values (new.id, new.cost, auth.uid());
  end if;
  return new;
end;
$$;

drop trigger if exists ingredients_stamp_cost on mixmaker.ingredients;
create trigger ingredients_stamp_cost before insert or update on mixmaker.ingredients
  for each row execute function mixmaker.ingredients_stamp_cost();
drop trigger if exists ingredients_log_cost on mixmaker.ingredients;
create trigger ingredients_log_cost after insert or update on mixmaker.ingredients
  for each row execute function mixmaker.ingredients_log_cost();

-- ---------------------------------------------------------------------
-- Customers and contacts — start empty, added as mixes are built
-- ---------------------------------------------------------------------
create table if not exists mixmaker.customers (
  id          uuid primary key default gen_random_uuid(),
  name        text not null check (length(btrim(name)) between 1 and 160),
  phone       text not null default '',
  email       text not null default '',
  address     text not null default '',
  city        text not null default '',
  state       text not null default '',
  zip         text not null default '',
  notes       text not null default '',
  active      boolean not null default true,
  created_at  timestamptz not null default now(),
  created_by  uuid default auth.uid() references auth.users(id) on delete set null
);
-- The same customer cannot be entered twice under a near-identical name.
create unique index if not exists customers_name_uq
  on mixmaker.customers (mixmaker.norm_name(name));

create table if not exists mixmaker.contacts (
  id           uuid primary key default gen_random_uuid(),
  customer_id  uuid not null references mixmaker.customers(id) on delete cascade,
  name         text not null check (length(btrim(name)) between 1 and 160),
  title        text not null default '',
  phone        text not null default '',
  email        text not null default '',
  notes        text not null default '',
  created_at   timestamptz not null default now()
);
create index if not exists contacts_customer on mixmaker.contacts (customer_id);

-- ---------------------------------------------------------------------
-- Mixes
-- ---------------------------------------------------------------------
create table if not exists mixmaker.mixes (
  id              uuid primary key default gen_random_uuid(),
  customer_id     uuid references mixmaker.customers(id) on delete restrict,  -- null = house mix
  name            text not null check (length(btrim(name)) between 1 and 160),
  description     text not null default '',
  status          text not null default 'draft' check (status in ('draft', 'active', 'archived')),
  price_per_yard  numeric(10,2) check (price_per_yard is null or price_per_yard >= 0),
  notes           text not null default '',
  created_at      timestamptz not null default now(),
  created_by      uuid default auth.uid() references auth.users(id) on delete set null,
  updated_at      timestamptz not null default now(),
  updated_by      uuid references auth.users(id) on delete set null
);
create index if not exists mixes_customer on mixmaker.mixes (customer_id);
create unique index if not exists mixes_customer_name_uq
  on mixmaker.mixes (coalesce(customer_id, '00000000-0000-0000-0000-000000000000'::uuid),
                     mixmaker.norm_name(name));

-- amount means: percent of the mix (volume), pounds per finished yard
-- (weight), or 1 = applied (per_yard).
create table if not exists mixmaker.mix_ingredients (
  id             uuid primary key default gen_random_uuid(),
  mix_id         uuid not null references mixmaker.mixes(id) on delete cascade,
  ingredient_id  uuid not null references mixmaker.ingredients(id) on delete restrict,
  amount         numeric(9,3) not null check (amount > 0),
  sort           int not null default 100,
  unique (mix_id, ingredient_id)
);
create index if not exists mix_ingredients_mix on mixmaker.mix_ingredients (mix_id);
create index if not exists mix_ingredients_ingredient on mixmaker.mix_ingredients (ingredient_id);

create or replace function mixmaker.mixes_stamp()
returns trigger language plpgsql set search_path = ''
as $$
begin
  new.updated_at := now();
  new.updated_by := auth.uid();
  return new;
end;
$$;
drop trigger if exists mixes_stamp on mixmaker.mixes;
create trigger mixes_stamp before update on mixmaker.mixes
  for each row execute function mixmaker.mixes_stamp();

-- ---------------------------------------------------------------------
-- Cost per finished yard, worked out in one place
-- ---------------------------------------------------------------------
-- (Removed again by mixmaker_002_orders_pricing.sql: cost now depends on order
-- size and package counts, and is worked out in mix-maker/mix-math.js.)
-- cost_complete is false when any ingredient in the mix is missing a cost
-- or a package size, so a half-priced mix never looks finished.
create or replace view mixmaker.mix_costs
with (security_invoker = true) as
select m.id as mix_id,
       coalesce(sum(mi.amount) filter (where i.basis = 'volume'), 0) as volume_percent,
       round(coalesce(sum(case i.basis
               when 'volume'   then mi.amount / 100 * i.cost / i.yards_per_package
               when 'weight'   then mi.amount * i.cost
               when 'per_yard' then i.cost
             end), 0), 2) as cost_per_yard,
       coalesce(bool_and(i.cost is not null
                         and (i.basis <> 'volume' or i.yards_per_package is not null)), true)
         as cost_complete,
       coalesce(bool_or(i.needs_cost_check), false) as has_unchecked_cost,
       count(mi.id) as ingredient_count
from mixmaker.mixes m
left join mixmaker.mix_ingredients mi on mi.mix_id = m.id
left join mixmaker.ingredients i on i.id = mi.ingredient_id
group by m.id;

-- ---------------------------------------------------------------------
-- Row-level security
-- ---------------------------------------------------------------------
alter table mixmaker.ingredients      enable row level security;
alter table mixmaker.ingredient_costs enable row level security;
alter table mixmaker.customers        enable row level security;
alter table mixmaker.contacts         enable row level security;
alter table mixmaker.mixes            enable row level security;
alter table mixmaker.mix_ingredients  enable row level security;

drop policy if exists ingredients_all      on mixmaker.ingredients;
drop policy if exists ingredient_costs_read on mixmaker.ingredient_costs;
drop policy if exists customers_all        on mixmaker.customers;
drop policy if exists contacts_all         on mixmaker.contacts;
drop policy if exists mixes_all            on mixmaker.mixes;
drop policy if exists mix_ingredients_all  on mixmaker.mix_ingredients;

create policy ingredients_all on mixmaker.ingredients for all to authenticated
  using ((select mixmaker.has_access())) with check ((select mixmaker.has_access()));
-- history is written by the trigger only; people can read it
create policy ingredient_costs_read on mixmaker.ingredient_costs for select to authenticated
  using ((select mixmaker.has_access()));
create policy customers_all on mixmaker.customers for all to authenticated
  using ((select mixmaker.has_access())) with check ((select mixmaker.has_access()));
create policy contacts_all on mixmaker.contacts for all to authenticated
  using ((select mixmaker.has_access())) with check ((select mixmaker.has_access()));
create policy mixes_all on mixmaker.mixes for all to authenticated
  using ((select mixmaker.has_access())) with check ((select mixmaker.has_access()));
create policy mix_ingredients_all on mixmaker.mix_ingredients for all to authenticated
  using ((select mixmaker.has_access())) with check ((select mixmaker.has_access()));

revoke all on schema mixmaker from anon, public;
grant usage on schema mixmaker to authenticated;
revoke all on all tables in schema mixmaker from anon, public;
-- Ingredients, customers and mixes are retired (active / archived), not
-- deleted, so nothing a past mix points at can vanish.
grant select, insert, update on mixmaker.ingredients, mixmaker.customers, mixmaker.mixes to authenticated;
grant select, insert, update, delete on mixmaker.contacts, mixmaker.mix_ingredients to authenticated;
grant select on mixmaker.ingredient_costs, mixmaker.mix_costs to authenticated;
revoke all on all functions in schema mixmaker from anon, public;
grant execute on function mixmaker.has_access(), mixmaker.norm_name(text) to authenticated;

-- ---------------------------------------------------------------------
-- Hub tile — hidden from everyone but admins until access is granted
-- ---------------------------------------------------------------------
insert into core.apps (slug, name, description, department, path, sort, open_to_all, uses_catalog)
values ('mix-maker', 'Mix Maker', 'Custom mix recipes, ingredient costs and cost per yard.',
        'Soil Mixing', '/Production/mix-maker/', 24, false, false)
on conflict (slug) do nothing;
