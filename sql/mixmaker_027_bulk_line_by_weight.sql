-- A weighed bulk material (pumice) can be set by weight on a mix line: unit 'lb' beside 'cf'. The amount stays a percent of the mix.
alter table mixmaker.mix_ingredients drop constraint if exists mix_ingredients_unit_check;
alter table mixmaker.mix_ingredients add constraint mix_ingredients_unit_check check (unit is null or unit in ('cf', 'lb'));
comment on column mixmaker.mix_ingredients.unit is 'cf when this line is measured by the cubic foot, lb when it is set by weight; null for the usual unit.';

create or replace function mixmaker.save_mix_lines(p_mix uuid, p_lines jsonb)
 returns integer
 language plpgsql
 set search_path to ''
as $function$
declare n int; was text; now_sig text;
begin
  if not exists (select 1 from mixmaker.mixes m where m.id = p_mix) then
    raise exception 'That mix could not be found.' using errcode = 'P0001';
  end if;
  select coalesce(string_agg(concat_ws('|', product_id, fert_item_id, lower(fert_name), lower(supplier), round_mode, amount::float8, use_large, coalesce(loss_factor::float8::text, '-'), packs::text, coalesce(unit, 'yd')), ';' order by sort, id), '')
    into was from mixmaker.mix_ingredients where mix_id = p_mix;
  delete from mixmaker.mix_ingredients where mix_id = p_mix;
  insert into mixmaker.mix_ingredients (mix_id, product_id, fert_item_id, fert_name, supplier, round_mode, cost_overrides, amount, use_large, loss_factor, role, why, decisions, packs, unit, sort)
  select p_mix,
         case when t.l ->> 'ref' like 'p:%' then substr(t.l ->> 'ref', 3)::uuid end,
         case when t.l ->> 'ref' like 'f:%' then substr(t.l ->> 'ref', 3)::uuid end,
         case when t.l ->> 'ref' like 'n:%' then btrim(t.l ->> 'name') end,
         case when t.l ->> 'ref' like 'n:%' then left(btrim(coalesce(t.l ->> 'supplier', '')), 80) else '' end,
         case when t.l ->> 'ref' like 'n:%' and t.l ->> 'round' in ('down', 'up') then t.l ->> 'round' else 'nearest' end,
         case when jsonb_typeof(t.l -> 'costs') = 'object' then t.l -> 'costs' else '{}'::jsonb end,
         nullif(btrim(coalesce(t.l ->> 'amount', '')), '')::numeric, coalesce((t.l ->> 'use_large')::boolean, true),
         nullif(btrim(coalesce(t.l ->> 'factor', '')), '')::numeric,
         nullif(btrim(coalesce(t.l ->> 'role', '')), ''), left(btrim(coalesce(t.l ->> 'why', '')), 2000),
         case when jsonb_typeof(t.l -> 'decisions') = 'object' then t.l -> 'decisions' else '{}'::jsonb end,
         case when jsonb_typeof(t.l -> 'packs') = 'object' then t.l -> 'packs' else '{}'::jsonb end,
         case when t.l ->> 'unit' in ('cf', 'lb') then t.l ->> 'unit' end,
         (t.ord * 10)::int
  from jsonb_array_elements(coalesce(p_lines, '[]'::jsonb)) with ordinality as t(l, ord)
  where t.l ->> 'ref' like 'p:%' or t.l ->> 'ref' like 'f:%'
     or (t.l ->> 'ref' like 'n:%' and btrim(coalesce(t.l ->> 'name', '')) <> '');
  get diagnostics n = row_count;
  select coalesce(string_agg(concat_ws('|', product_id, fert_item_id, lower(fert_name), lower(supplier), round_mode, amount::float8, use_large, coalesce(loss_factor::float8::text, '-'), packs::text, coalesce(unit, 'yd')), ';' order by sort, id), '')
    into now_sig from mixmaker.mix_ingredients where mix_id = p_mix;
  if now_sig is distinct from was then
    update mixmaker.mixes set status = 'draft' where id = p_mix and status in ('pending', 'active');
  end if;
  return n;
end;
$function$;
notify pgrst, 'reload schema';
