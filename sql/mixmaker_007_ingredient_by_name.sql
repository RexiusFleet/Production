-- =====================================================================
-- Rexius Mix Maker — step 7: packaged materials picked by name + supplier
-- ---------------------------------------------------------------------
-- For the PRODUCTION project (fxajnoeoclnbggbkkpxn), after
-- core_008_fert_supplier.sql. Safe to re-run. Only adds.
--
-- A recipe line for a packaged material no longer points at one item on
-- the Fertilizers list. It names the material (fert_name, "Peat Moss"),
-- says whether it must come from one supplier (supplier; blank = any),
-- and how to settle a batch that whole packages can't hit exactly
-- (round_mode: the nearest step, the step down, or the step up).
-- Which packages that means is worked out when the mix or order is opened,
-- from whatever is on the Fertilizers list under that name at the time.
-- =====================================================================
alter table mixmaker.mix_ingredients
  add column if not exists fert_name  text check (fert_name is null or length(btrim(fert_name)) between 1 and 160),
  add column if not exists supplier   text not null default '' check (length(supplier) <= 80),
  add column if not exists round_mode text not null default 'nearest' check (round_mode in ('nearest', 'down', 'up'));
create unique index if not exists mix_ingredients_name_uq
  on mixmaker.mix_ingredients (mix_id, core.norm_name(fert_name)) where fert_name is not null;

-- p_lines = [ { ref: "p:<id>" | "f:<id>" | "n:<name>", amount, use_large,
--               name, supplier, round } ]   (name, supplier, round: "n:" lines)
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
  insert into mixmaker.mix_ingredients (mix_id, product_id, fert_item_id, fert_name, supplier, round_mode, amount, use_large, sort)
  select p_mix,
         case when t.l ->> 'ref' like 'p:%' then substr(t.l ->> 'ref', 3)::uuid end,
         case when t.l ->> 'ref' like 'f:%' then substr(t.l ->> 'ref', 3)::uuid end,
         case when t.l ->> 'ref' like 'n:%' then btrim(t.l ->> 'name') end,
         case when t.l ->> 'ref' like 'n:%' then left(btrim(coalesce(t.l ->> 'supplier', '')), 80) else '' end,
         case when t.l ->> 'ref' like 'n:%' and t.l ->> 'round' in ('down', 'up') then t.l ->> 'round' else 'nearest' end,
         (t.l ->> 'amount')::numeric, coalesce((t.l ->> 'use_large')::boolean, true), (t.ord * 10)::int
  from jsonb_array_elements(coalesce(p_lines, '[]'::jsonb)) with ordinality as t(l, ord)
  where t.l ->> 'ref' like 'p:%' or t.l ->> 'ref' like 'f:%'
     or (t.l ->> 'ref' like 'n:%' and btrim(coalesce(t.l ->> 'name', '')) <> '');
  get diagnostics n = row_count;
  return n;
end;
$$;

revoke all on function mixmaker.save_mix_lines(uuid, jsonb) from anon, public;
grant execute on function mixmaker.save_mix_lines(uuid, jsonb) to authenticated;
