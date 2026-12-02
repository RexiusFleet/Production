-- =====================================================================
-- Rexius Mix Maker — step 2: orders, batch sheets and pricing
-- ---------------------------------------------------------------------
-- Applied to the PRODUCTION project (fxajnoeoclnbggbkkpxn) on 2026-12-02 as
-- migration "mixmaker_002_orders_pricing"; kept here as the record. Run after
-- mixmaker_001_schema.sql. Safe to re-run.
--
-- Adds, inside the `mixmaker` schema only:
--   settings             batch limits and margin floor (one row)
--   processing_options   how a mix is made: Blender, Screen, Bucket Blend…
--   processing_tiers     each option's per-yard rate by order size
--   orders               one mix, for so many finished yards, in so many batches
--   order_lines          the batch sheet, frozen when the order is saved
--   order_checks         one tick per line per batch
--   save_order()         saves an order and its lines in one step
-- and a few columns on ingredients, mixes and mix_ingredients.
--
-- This repository is public, so this file carries NO real numbers: the
-- production rates, minimums and margin settings below are placeholders.
-- The live values are set on the Settings tab of the app.
--
-- The amounts on a batch sheet are worked out by the page (mix-math.js) and
-- stored here as they were when the order was saved, so a later change to a
-- recipe or a cost never changes a sheet that is already in the yard.
-- =====================================================================

-- ---------------------------------------------------------------------
-- Ingredients: weight, and whether the crew weighs it instead of scooping it
-- ---------------------------------------------------------------------
alter table mixmaker.ingredients
  add column if not exists lbs_per_yard    numeric(8,2) check (lbs_per_yard is null or lbs_per_yard > 0),
  add column if not exists measure_in_lbs  boolean not null default false;

-- ---------------------------------------------------------------------
-- Mixes: shrink, typical order size, and how the mix is priced
-- ---------------------------------------------------------------------
alter table mixmaker.mixes
  add column if not exists multiplier     numeric(4,2)  not null default 1.00 check (multiplier >= 0.5 and multiplier <= 3),
  add column if not exists default_yards  numeric(8,2)  check (default_yards is null or default_yards > 0),
  add column if not exists target_margin  numeric(5,2)  check (target_margin is null or (target_margin >= 0 and target_margin < 100)),
  add column if not exists processing     uuid[]        not null default '{}',
  add column if not exists freight        numeric(10,2) not null default 0 check (freight >= 0),
  add column if not exists other_charges  jsonb         not null default '[]'::jsonb;

-- false = "no totes": use only the small package for this line
alter table mixmaker.mix_ingredients
  add column if not exists use_large boolean not null default true;

-- The first version worked cost out in this view. Cost now depends on order
-- size and package counts, so it is worked out in one place: mix-math.js.
drop view if exists mixmaker.mix_costs;

-- ---------------------------------------------------------------------
-- Settings (one row)
-- ---------------------------------------------------------------------
create table if not exists mixmaker.settings (
  id               boolean primary key default true check (id),
  max_batch_yards  numeric(6,2) not null default 20    check (max_batch_yards > 0),
  min_batch_yards  numeric(6,2) not null default 12    check (min_batch_yards > 0),
  max_batch_lbs    int          not null default 12000 check (max_batch_lbs > 0),
  min_margin       numeric(5,2) not null default 0     check (min_margin >= 0 and min_margin < 100),
  default_margin   numeric(5,2) not null default 0     check (default_margin >= 0 and default_margin < 100),
  updated_at       timestamptz  not null default now(),
  updated_by       uuid references auth.users(id) on delete set null,
  check (min_batch_yards < max_batch_yards)
);
insert into mixmaker.settings (id) values (true) on conflict (id) do nothing;

-- ---------------------------------------------------------------------
-- Production options and their rates
-- ---------------------------------------------------------------------
create table if not exists mixmaker.processing_options (
  id          uuid primary key default gen_random_uuid(),
  name        text not null unique check (length(btrim(name)) between 1 and 80),
  min_charge  numeric(10,2) not null default 0 check (min_charge >= 0),
  requires    uuid references mixmaker.processing_options(id) on delete set null,  -- only counts when this one is also on
  sort        int not null default 100,
  active      boolean not null default true
);
create table if not exists mixmaker.processing_tiers (
  option_id   uuid not null references mixmaker.processing_options(id) on delete cascade,
  from_yards  numeric(8,2)  not null check (from_yards >= 0),
  per_yard    numeric(10,2) not null check (per_yard >= 0),
  primary key (option_id, from_yards)
);

insert into mixmaker.processing_options (name, min_charge, sort) values
  ('Blender',           0, 10),
  ('Bucket Blend ONLY', 0, 30),
  ('Screen ONLY',       0, 40)
on conflict (name) do nothing;
insert into mixmaker.processing_options (name, min_charge, sort, requires)
select 'Screen from Blender', 0, 20, id from mixmaker.processing_options where name = 'Blender'
on conflict (name) do nothing;

insert into mixmaker.processing_tiers (option_id, from_yards, per_yard)
select o.id, t.from_yards, t.per_yard
from (values ('Blender', 0, 0), ('Blender', 30, 0), ('Blender', 60, 0),
             ('Screen from Blender', 0, 0), ('Bucket Blend ONLY', 0, 0), ('Screen ONLY', 0, 0)) t(name, from_yards, per_yard)
join mixmaker.processing_options o on o.name = t.name
on conflict (option_id, from_yards) do nothing;

-- ---------------------------------------------------------------------
-- Orders
-- ---------------------------------------------------------------------
-- draft      being planned; everything can change; saving rebuilds the sheet
-- finalized  locked and with the crew; batches are ticked off
-- complete   mixed; nothing changes
-- cancelled  kept for the record, off the list
create table if not exists mixmaker.orders (
  id              uuid primary key default gen_random_uuid(),
  number          int generated always as identity unique,
  mix_id          uuid not null references mixmaker.mixes(id) on delete restrict,
  customer_id     uuid references mixmaker.customers(id) on delete restrict,
  mix_name        text not null,
  customer_name   text not null default '',
  finished_yards  numeric(8,2) not null check (finished_yards > 0),
  multiplier      numeric(4,2) not null default 1.00 check (multiplier >= 0.5 and multiplier <= 3),
  batch_count     int not null check (batch_count between 1 and 50),
  mix_date        date,
  status          text not null default 'draft' check (status in ('draft', 'finalized', 'complete', 'cancelled')),
  overrides       jsonb not null default '{}'::jsonb,   -- packages per batch the operator set, by ingredient
  pricing         jsonb not null default '{}'::jsonb,   -- the price breakdown as it stood when saved
  price_per_yard  numeric(10,2) check (price_per_yard is null or price_per_yard >= 0),
  notes           text not null default '',
  created_at      timestamptz not null default now(),
  created_by      uuid default auth.uid() references auth.users(id) on delete set null,
  updated_at      timestamptz not null default now(),
  updated_by      uuid references auth.users(id) on delete set null,
  finalized_at    timestamptz,
  finalized_by    uuid references auth.users(id) on delete set null,
  completed_at    timestamptz
);
create index if not exists orders_mix      on mixmaker.orders (mix_id);
create index if not exists orders_customer on mixmaker.orders (customer_id);
create index if not exists orders_status   on mixmaker.orders (status, mix_date);

create table if not exists mixmaker.order_lines (
  id             uuid primary key default gen_random_uuid(),
  order_id       uuid not null references mixmaker.orders(id) on delete cascade,
  sort           int not null default 100,
  ingredient_id  uuid references mixmaker.ingredients(id) on delete set null,
  name           text not null,
  row            jsonb not null   -- total, per batch, packages and cost for this line, as saved
);
create index if not exists order_lines_order      on mixmaker.order_lines (order_id, sort);
create index if not exists order_lines_ingredient on mixmaker.order_lines (ingredient_id);

create table if not exists mixmaker.order_checks (
  order_line_id  uuid not null references mixmaker.order_lines(id) on delete cascade,
  batch_no       int  not null check (batch_no between 1 and 50),
  checked_at     timestamptz not null default now(),
  checked_by     uuid default auth.uid() references auth.users(id) on delete set null,
  primary key (order_line_id, batch_no)
);

-- Stamps, and the lock: once an order has left draft, the amounts and the
-- price on it cannot be changed. Only its status and notes can.
create or replace function mixmaker.orders_guard()
returns trigger language plpgsql set search_path = ''
as $$
begin
  new.updated_at := now();
  new.updated_by := auth.uid();
  if old.status <> 'draft' and (
       new.mix_id is distinct from old.mix_id or new.customer_id is distinct from old.customer_id
    or new.mix_name is distinct from old.mix_name or new.customer_name is distinct from old.customer_name
    or new.finished_yards is distinct from old.finished_yards or new.multiplier is distinct from old.multiplier
    or new.batch_count is distinct from old.batch_count or new.overrides is distinct from old.overrides
    or new.pricing is distinct from old.pricing or new.price_per_yard is distinct from old.price_per_yard
    or new.mix_date is distinct from old.mix_date) then
    raise exception 'This order is locked. Reopen it to make changes.' using errcode = 'P0001';
  end if;
  if new.status is distinct from old.status then
    if new.status = 'finalized' and old.status = 'draft' then
      new.finalized_at := now(); new.finalized_by := auth.uid();
    elsif new.status = 'draft' then
      new.finalized_at := null; new.finalized_by := null; new.completed_at := null;
    end if;
    if new.status = 'complete' then new.completed_at := now(); end if;
    if new.status = 'finalized' and old.status = 'complete' then new.completed_at := null; end if;
  end if;
  return new;
end;
$$;
drop trigger if exists orders_guard on mixmaker.orders;
create trigger orders_guard before update on mixmaker.orders
  for each row execute function mixmaker.orders_guard();

-- Reopening an order clears its ticks: the sheet may be about to change.
create or replace function mixmaker.orders_clear_checks()
returns trigger language plpgsql security definer set search_path = ''
as $$
begin
  if new.status = 'draft' and old.status <> 'draft' then
    delete from mixmaker.order_checks c using mixmaker.order_lines l
     where l.id = c.order_line_id and l.order_id = new.id;
  end if;
  return new;
end;
$$;
drop trigger if exists orders_clear_checks on mixmaker.orders;
create trigger orders_clear_checks after update on mixmaker.orders
  for each row execute function mixmaker.orders_clear_checks();

-- Save an order and its batch sheet lines together, or not at all.
-- p = { id?, mix_id, customer_id, mix_name, customer_name, finished_yards,
--       multiplier, batch_count, mix_date, overrides, pricing, price_per_yard,
--       notes, lines: [ { ingredient_id, name, row } ] }
create or replace function mixmaker.save_order(p jsonb)
returns uuid
language plpgsql set search_path = ''
as $$
declare
  oid uuid := nullif(p ->> 'id', '')::uuid;
  st  text;
begin
  if jsonb_typeof(p -> 'lines') is distinct from 'array' or jsonb_array_length(p -> 'lines') = 0 then
    raise exception 'An order needs at least one ingredient.' using errcode = 'P0001';
  end if;

  if oid is null then
    insert into mixmaker.orders (mix_id, customer_id, mix_name, customer_name, finished_yards, multiplier,
                                 batch_count, mix_date, overrides, pricing, price_per_yard, notes)
    values ((p ->> 'mix_id')::uuid, nullif(p ->> 'customer_id', '')::uuid, p ->> 'mix_name',
            coalesce(p ->> 'customer_name', ''), (p ->> 'finished_yards')::numeric, (p ->> 'multiplier')::numeric,
            (p ->> 'batch_count')::int, nullif(p ->> 'mix_date', '')::date, coalesce(p -> 'overrides', '{}'::jsonb),
            coalesce(p -> 'pricing', '{}'::jsonb), nullif(p ->> 'price_per_yard', '')::numeric, coalesce(p ->> 'notes', ''))
    returning id into oid;
  else
    select status into st from mixmaker.orders where id = oid for update;
    if st is null then
      raise exception 'That order could not be found.' using errcode = 'P0001';
    elsif st <> 'draft' then
      raise exception 'This order is locked. Reopen it to make changes.' using errcode = 'P0001';
    end if;
    update mixmaker.orders
       set finished_yards = (p ->> 'finished_yards')::numeric, multiplier = (p ->> 'multiplier')::numeric,
           batch_count = (p ->> 'batch_count')::int, mix_date = nullif(p ->> 'mix_date', '')::date,
           mix_name = p ->> 'mix_name', customer_name = coalesce(p ->> 'customer_name', ''),
           overrides = coalesce(p -> 'overrides', '{}'::jsonb), pricing = coalesce(p -> 'pricing', '{}'::jsonb),
           price_per_yard = nullif(p ->> 'price_per_yard', '')::numeric, notes = coalesce(p ->> 'notes', '')
     where id = oid;
    delete from mixmaker.order_lines where order_id = oid;
  end if;

  insert into mixmaker.order_lines (order_id, sort, ingredient_id, name, row)
  select oid, (t.ord * 10)::int, nullif(t.l ->> 'ingredient_id', '')::uuid, t.l ->> 'name', t.l -> 'row'
  from jsonb_array_elements(p -> 'lines') with ordinality as t(l, ord);
  return oid;
end;
$$;

create or replace function mixmaker.settings_stamp()
returns trigger language plpgsql set search_path = ''
as $$
begin
  new.updated_at := now(); new.updated_by := auth.uid();
  return new;
end;
$$;
drop trigger if exists settings_stamp on mixmaker.settings;
create trigger settings_stamp before update on mixmaker.settings
  for each row execute function mixmaker.settings_stamp();

-- ---------------------------------------------------------------------
-- Row-level security
-- ---------------------------------------------------------------------
alter table mixmaker.settings            enable row level security;
alter table mixmaker.processing_options  enable row level security;
alter table mixmaker.processing_tiers    enable row level security;
alter table mixmaker.orders              enable row level security;
alter table mixmaker.order_lines         enable row level security;
alter table mixmaker.order_checks        enable row level security;

drop policy if exists settings_all            on mixmaker.settings;
drop policy if exists processing_options_all  on mixmaker.processing_options;
drop policy if exists processing_tiers_all    on mixmaker.processing_tiers;
drop policy if exists orders_all              on mixmaker.orders;
drop policy if exists order_lines_read        on mixmaker.order_lines;
drop policy if exists order_lines_insert      on mixmaker.order_lines;
drop policy if exists order_lines_delete      on mixmaker.order_lines;
drop policy if exists order_checks_read       on mixmaker.order_checks;
drop policy if exists order_checks_insert     on mixmaker.order_checks;
drop policy if exists order_checks_delete     on mixmaker.order_checks;

create policy settings_all on mixmaker.settings for all to authenticated
  using ((select mixmaker.has_access())) with check ((select mixmaker.has_access()));
create policy processing_options_all on mixmaker.processing_options for all to authenticated
  using ((select mixmaker.has_access())) with check ((select mixmaker.has_access()));
create policy processing_tiers_all on mixmaker.processing_tiers for all to authenticated
  using ((select mixmaker.has_access())) with check ((select mixmaker.has_access()));
create policy orders_all on mixmaker.orders for all to authenticated
  using ((select mixmaker.has_access())) with check ((select mixmaker.has_access()));

-- Batch sheet lines change only while their order is a draft.
create policy order_lines_read on mixmaker.order_lines for select to authenticated
  using ((select mixmaker.has_access()));
create policy order_lines_insert on mixmaker.order_lines for insert to authenticated
  with check ((select mixmaker.has_access()) and exists (
    select 1 from mixmaker.orders o where o.id = order_id and o.status = 'draft'));
create policy order_lines_delete on mixmaker.order_lines for delete to authenticated
  using ((select mixmaker.has_access()) and exists (
    select 1 from mixmaker.orders o where o.id = order_id and o.status = 'draft'));

-- Ticks happen only while the order is finalized and with the crew.
create policy order_checks_read on mixmaker.order_checks for select to authenticated
  using ((select mixmaker.has_access()));
create policy order_checks_insert on mixmaker.order_checks for insert to authenticated
  with check ((select mixmaker.has_access()) and exists (
    select 1 from mixmaker.order_lines l join mixmaker.orders o on o.id = l.order_id
     where l.id = order_line_id and o.status = 'finalized' and batch_no <= o.batch_count));
create policy order_checks_delete on mixmaker.order_checks for delete to authenticated
  using ((select mixmaker.has_access()) and exists (
    select 1 from mixmaker.order_lines l join mixmaker.orders o on o.id = l.order_id
     where l.id = order_line_id and o.status = 'finalized'));

revoke all on all tables in schema mixmaker from anon, public;
grant select, update on mixmaker.settings, mixmaker.processing_options, mixmaker.processing_tiers to authenticated;
grant select, insert, update on mixmaker.orders to authenticated;
grant select, insert, delete on mixmaker.order_lines, mixmaker.order_checks to authenticated;
revoke all on all functions in schema mixmaker from anon, public;
grant execute on function mixmaker.has_access(), mixmaker.norm_name(text), mixmaker.save_order(jsonb) to authenticated;
