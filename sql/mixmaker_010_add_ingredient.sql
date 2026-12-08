-- Mix Maker: add an ingredient that is not on the list yet.
-- mixmaker.add_ingredient(p jsonb) -> the new core.fert_items id.
-- Anyone with Mix Maker access may call it. It writes one fertilizer line in the group
-- "Added in Mix Maker" (so it can be reviewed in the Products tool), ties or creates the
-- supplier profile, and saves an optional cost (flagged to check) and customer hold.
-- p: name, kind ('lb' | 'cf' | 'loose' | 'yd'), supplier, supplier_note, unit, size, whole,
--    owner ('rexius' | 'customer'), customer_id, organic, cost, notes.
-- The function body is the one applied to Production as migration mixmaker_010_add_ingredient.

create or replace function mixmaker.add_ingredient(p jsonb) returns uuid
language plpgsql security definer set search_path = '' as $$
declare
  v_name text := btrim(coalesce(p->>'name', ''));
  v_kind text := coalesce(p->>'kind', '');
  v_sup text := btrim(coalesce(p->>'supplier', ''));
  v_unit text := left(btrim(coalesce(p->>'unit', '')), 20);
  v_size numeric := nullif(btrim(coalesce(p->>'size', '')), '')::numeric;
  v_owner text := case when p->>'owner' = 'customer' then 'customer' else 'rexius' end;
  v_cost numeric := nullif(btrim(coalesce(p->>'cost', '')), '')::numeric;
  v_org text := nullif(p->>'organic', '');
  v_cust uuid := nullif(p->>'customer_id', '')::uuid;
  v_whole boolean := coalesce((p->>'whole')::boolean, true);
  sid uuid; iid uuid;
begin
  if not mixmaker.has_access() then raise exception 'You are not set up to use Mix Maker' using errcode = '42501'; end if;
  if length(v_name) < 1 or length(v_name) > 160 then raise exception 'Give the ingredient a name'; end if;
  if v_kind not in ('lb', 'cf', 'loose', 'yd') then raise exception 'Pick how a mix uses it'; end if;
  if v_kind = 'cf' and not coalesce(v_size > 0 and v_size < 1000, false) then raise exception 'Enter the cubic feet in one package'; end if;
  if v_kind = 'lb' and v_size is not null and not (v_size > 0 and v_size <= 10000) then raise exception 'Package size has to be a number of pounds'; end if;
  if v_org is not null and v_org not in ('certified', 'organic', 'non_organic') then raise exception 'Unknown organic class'; end if;
  if v_cost is not null and v_cost < 0 then raise exception 'Cost has to be zero or more'; end if;
  if v_cust is not null and not exists (select 1 from mixmaker.customers c where c.id = v_cust) then raise exception 'That customer no longer exists'; end if;
  if v_sup <> '' then
    select s.id, s.name into sid, v_sup from core.suppliers s where core.norm_name(s.name) = core.norm_name(v_sup) limit 1;
    if sid is null then
      v_sup := left(btrim(p->>'supplier'), 80);
      insert into core.suppliers (name, context) values (v_sup, left(btrim(coalesce(p->>'supplier_note', '')), 1000)) returning id into sid;
    end if;
  end if;
  begin
    insert into core.fert_items (name, grp, supplier, supplier_id, unit, organic_class, basis, package, package_cf, yards_per_package, min_lbs, package_lbs, owner, notes)
    values (v_name, 'Added in Mix Maker', left(v_sup, 80), sid, v_unit, v_org,
      case v_kind when 'lb' then 'weight' when 'yd' then 'per_yard' else 'volume' end,
      case v_kind when 'loose' then 'yard' when 'cf' then coalesce(nullif(regexp_replace(lower(v_unit), 's$', ''), ''), 'package') end,
      case v_kind when 'loose' then 27 when 'cf' then v_size end,
      case v_kind when 'loose' then 1 when 'cf' then round(v_size / 27, 4) end,
      case when v_kind = 'lb' and v_whole then v_size end,
      case when v_kind = 'lb' then v_size end,
      v_owner, left(btrim(coalesce(p->>'notes', '')), 500))
    returning id into iid;
  exception when unique_violation then
    raise exception 'The list already has a line with that name, counted in and supplier';
  end;
  if v_cost is not null and v_owner = 'rexius' then
    insert into core.fert_costs (item_id, cost, needs_cost_check) values (iid, v_cost, true);
  end if;
  if v_cust is not null then insert into core.fert_reserved (item_id, customer_id) values (iid, v_cust); end if;
  return iid;
end $$;
revoke all on function mixmaker.add_ingredient(jsonb) from public, anon;
grant execute on function mixmaker.add_ingredient(jsonb) to authenticated;
