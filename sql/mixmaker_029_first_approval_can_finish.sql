-- A mix that fits the preapproved bounds (batches within the screen, whole packages) is finished by the first
-- approval alone. Only what is outside them goes on to the second approver: for the mix, and for each run size.

-- 1. approve_mix takes p_direct: with step 'first' it approves the mix outright. second_approved_at is stamped so
--    the mix reads as fully approved everywhere; second_approved_by stays null, which is how the page knows the
--    second approver was not needed.
drop function if exists mixmaker.approve_mix(uuid, text, jsonb);
create or replace function mixmaker.approve_mix(p_mix uuid, p_step text, p_partials jsonb default '[]'::jsonb, p_direct boolean default false)
 returns text
 language plpgsql
 set search_path to ''
as $function$
declare m mixmaker.mixes;
begin
  select * into m from mixmaker.mixes where id = p_mix for update;
  if not found then raise exception 'That mix could not be found.' using errcode = 'P0001'; end if;
  if p_step not in ('first', 'second') or not mixmaker.can_approve(p_step) then
    raise exception 'Your sign-in is not set up to give this approval. An admin can add you on the Settings tab.' using errcode = 'P0001';
  end if;
  perform set_config('mixmaker.approving', '1', true);
  if p_step = 'first' then
    if m.status <> 'draft' then raise exception 'This mix is not a draft any more. Reload the page.' using errcode = 'P0001'; end if;
    update mixmaker.mixes set status = case when coalesce(p_direct, false) then 'active' else 'pending' end,
           first_approved_at = now(), first_approved_by = auth.uid(),
           second_approved_at = case when coalesce(p_direct, false) then now() end, second_approved_by = null, sent_back_note = '',
           approved_partials = case when jsonb_typeof(p_partials) = 'array' and not coalesce(p_direct, false) then p_partials else '[]'::jsonb end
     where id = p_mix;
  else
    if m.status <> 'pending' then raise exception 'This mix is not waiting for the second approval. Reload the page.' using errcode = 'P0001'; end if;
    update mixmaker.mixes set status = 'active', second_approved_at = now(), second_approved_by = auth.uid() where id = p_mix;
  end if;
  perform set_config('mixmaker.approving', '', true);
  return (select status from mixmaker.mixes where id = p_mix);
end;
$function$;
grant execute on function mixmaker.approve_mix(uuid, text, jsonb, boolean) to authenticated;

-- 2. confirm_mix_size takes p_step: a run size outside the bounds is confirmed by the second approver.
drop function if exists mixmaker.confirm_mix_size(uuid, text);
create or replace function mixmaker.confirm_mix_size(p_size uuid, p_sig text, p_step text default 'first')
 returns void
 language plpgsql
 set search_path to ''
as $function$
begin
  if coalesce(p_step, 'first') not in ('first', 'second') or not mixmaker.can_approve(coalesce(p_step, 'first')) then
    raise exception 'Your sign-in is not set up to confirm this run size. An admin can add you on the Settings tab.' using errcode = 'P0001';
  end if;
  perform set_config('mixmaker.confirming', '1', true);
  update mixmaker.mix_sizes set confirmed_at = now(), confirmed_by = auth.uid(), confirm_sig = coalesce(p_sig, '') where id = p_size;
  if not found then raise exception 'That run size could not be found. Reload the page.' using errcode = 'P0001'; end if;
  perform set_config('mixmaker.confirming', '', true);
end; $function$;
grant execute on function mixmaker.confirm_mix_size(uuid, text, text) to authenticated;

-- 3. A run size's own numbers (by_size under its yards, packs under its "yards x batches") belong to that size, which
--    is confirmed on its own. Changing them no longer sends an approved mix back to draft; only the recipe and the
--    mix size's own numbers do.
create or replace function mixmaker.save_mix_lines(p_mix uuid, p_lines jsonb)
 returns integer
 language plpgsql
 set search_path to ''
as $function$
declare n int; was text; now_sig text; bk text;
begin
  if not exists (select 1 from mixmaker.mixes m where m.id = p_mix) then
    raise exception 'That mix could not be found.' using errcode = 'P0001';
  end if;
  /* the key the mix size's own package choices are kept under, like "60x4" */
  select (m.default_yards::float8)::text || 'x' || coalesce(m.batches, 0)::text into bk from mixmaker.mixes m where m.id = p_mix;
  select coalesce(string_agg(concat_ws('|', product_id, fert_item_id, lower(fert_name), lower(supplier), round_mode, amount::float8, use_large, coalesce(loss_factor::float8::text, '-'), coalesce(packs -> bk, '{}'::jsonb)::text, coalesce(unit, 'yd'), coalesce(by_size -> 'base', '{}'::jsonb)::text), ';' order by sort, id), '')
    into was from mixmaker.mix_ingredients where mix_id = p_mix;
  delete from mixmaker.mix_ingredients where mix_id = p_mix;
  insert into mixmaker.mix_ingredients (mix_id, product_id, fert_item_id, fert_name, supplier, round_mode, cost_overrides, amount, use_large, loss_factor, role, why, decisions, packs, unit, by_size, sort)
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
         case when jsonb_typeof(t.l -> 'by_size') = 'object' then t.l -> 'by_size' else '{}'::jsonb end,
         (t.ord * 10)::int
  from jsonb_array_elements(coalesce(p_lines, '[]'::jsonb)) with ordinality as t(l, ord)
  where t.l ->> 'ref' like 'p:%' or t.l ->> 'ref' like 'f:%'
     or (t.l ->> 'ref' like 'n:%' and btrim(coalesce(t.l ->> 'name', '')) <> '');
  get diagnostics n = row_count;
  select coalesce(string_agg(concat_ws('|', product_id, fert_item_id, lower(fert_name), lower(supplier), round_mode, amount::float8, use_large, coalesce(loss_factor::float8::text, '-'), coalesce(packs -> bk, '{}'::jsonb)::text, coalesce(unit, 'yd'), coalesce(by_size -> 'base', '{}'::jsonb)::text), ';' order by sort, id), '')
    into now_sig from mixmaker.mix_ingredients where mix_id = p_mix;
  if now_sig is distinct from was then
    update mixmaker.mixes set status = 'draft' where id = p_mix and status in ('pending', 'active');
  end if;
  return n;
end;
$function$;
notify pgrst, 'reload schema';
