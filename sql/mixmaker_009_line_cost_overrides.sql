-- =====================================================================
-- Rexius Mix Maker — step 9: a cost typed for one mix
-- ---------------------------------------------------------------------
-- For the PRODUCTION project (fxajnoeoclnbggbkkpxn), after mixmaker_008.
-- Safe to re-run. Only adds.
--
-- Every ingredient row in the mix editor shows what is on hand and its
-- on-hand cost, and the cost can be typed over for that mix (to price with
-- stock that is on the way, say). What was typed is kept on the line:
--   cost_overrides = { "<ingredient id>": cost, … }
-- keyed "p:<product id>" or "f:<fertilizer id>", so a packaged material
-- picked by name can carry a cost for each size it draws on. An ingredient
-- with no entry is priced at its on-hand cost.
--
-- This replaces the on-hand / incoming switch: mixmaker.mixes.cost_basis
-- (step 8) is no longer read or written.
-- =====================================================================
alter table mixmaker.mix_ingredients
  add column if not exists cost_overrides jsonb not null default '{}'::jsonb check (jsonb_typeof(cost_overrides) = 'object');

-- p_lines = [ { ref: "p:<id>" | "f:<id>" | "n:<name>", amount, use_large,
--               name, supplier, round, costs: { "<ingredient id>": cost } } ]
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
  insert into mixmaker.mix_ingredients (mix_id, product_id, fert_item_id, fert_name, supplier, round_mode, cost_overrides, amount, use_large, sort)
  select p_mix,
         case when t.l ->> 'ref' like 'p:%' then substr(t.l ->> 'ref', 3)::uuid end,
         case when t.l ->> 'ref' like 'f:%' then substr(t.l ->> 'ref', 3)::uuid end,
         case when t.l ->> 'ref' like 'n:%' then btrim(t.l ->> 'name') end,
         case when t.l ->> 'ref' like 'n:%' then left(btrim(coalesce(t.l ->> 'supplier', '')), 80) else '' end,
         case when t.l ->> 'ref' like 'n:%' and t.l ->> 'round' in ('down', 'up') then t.l ->> 'round' else 'nearest' end,
         case when jsonb_typeof(t.l -> 'costs') = 'object' then t.l -> 'costs' else '{}'::jsonb end,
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
