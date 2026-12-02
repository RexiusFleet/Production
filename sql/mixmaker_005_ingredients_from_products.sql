-- =====================================================================
-- Rexius Mix Maker — step 5: ingredients come from the Products tool
-- ---------------------------------------------------------------------
-- For the PRODUCTION project (fxajnoeoclnbggbkkpxn), after
-- core_007_inventory_for_mixes.sql. Safe to re-run. Only adds.
--
-- A recipe line now points at a bulk product (core.products) or at a
-- fertilizer item (core.fert_items), never at Mix Maker's own old list.
-- mixmaker.ingredients is left in place, unused, until its rows have been
-- matched across.
-- =====================================================================

alter table mixmaker.mix_ingredients alter column ingredient_id drop not null;
alter table mixmaker.mix_ingredients
  add column if not exists product_id    uuid references core.products(id)   on delete restrict,
  add column if not exists fert_item_id  uuid references core.fert_items(id) on delete restrict;
create unique index if not exists mix_ingredients_product_uq on mixmaker.mix_ingredients (mix_id, product_id)   where product_id is not null;
create unique index if not exists mix_ingredients_fert_uq    on mixmaker.mix_ingredients (mix_id, fert_item_id) where fert_item_id is not null;
create index if not exists mix_ingredients_product on mixmaker.mix_ingredients (product_id);
create index if not exists mix_ingredients_fert    on mixmaker.mix_ingredients (fert_item_id);

-- A saved batch sheet line remembers what it came from as text ("p:<id>" or
-- "f:<id>"). It is a record, so it does not hold the ingredient in place.
alter table mixmaker.order_lines add column if not exists ingredient_ref text not null default '';

-- Replace a mix's recipe lines in one step, so a failed save never leaves a
-- mix half written.  p_lines = [ { ref: "p:<id>" | "f:<id>", amount, use_large } ]
create or replace function mixmaker.save_mix_lines(p_mix uuid, p_lines jsonb)
returns int
language plpgsql set search_path = ''
as $$
declare n int;
begin
  if not exists (select 1 from mixmaker.mixes m where m.id = p_mix) then
    raise exception 'That mix could not be found.' using errcode = 'P0001';
  end if;
  delete from mixmaker.mix_ingredients where mix_id = p_mix;
  insert into mixmaker.mix_ingredients (mix_id, product_id, fert_item_id, amount, use_large, sort)
  select p_mix,
         case when t.l ->> 'ref' like 'p:%' then substr(t.l ->> 'ref', 3)::uuid end,
         case when t.l ->> 'ref' like 'f:%' then substr(t.l ->> 'ref', 3)::uuid end,
         (t.l ->> 'amount')::numeric, coalesce((t.l ->> 'use_large')::boolean, true), (t.ord * 10)::int
  from jsonb_array_elements(coalesce(p_lines, '[]'::jsonb)) with ordinality as t(l, ord)
  where t.l ->> 'ref' like 'p:%' or t.l ->> 'ref' like 'f:%';
  get diagnostics n = row_count;
  return n;
end;
$$;

-- Same as before, but each line's source is kept as text.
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

  insert into mixmaker.order_lines (order_id, sort, ingredient_ref, name, row)
  select oid, (t.ord * 10)::int, coalesce(t.l ->> 'ingredient_id', ''), t.l ->> 'name', t.l -> 'row'
  from jsonb_array_elements(p -> 'lines') with ordinality as t(l, ord);
  return oid;
end;
$$;

revoke all on function mixmaker.save_mix_lines(uuid, jsonb) from anon, public;
grant execute on function mixmaker.save_mix_lines(uuid, jsonb) to authenticated;
