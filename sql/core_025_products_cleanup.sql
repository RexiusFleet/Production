-- Products cleanup (2026-12-30): the tool is laid out by what it is for (Ingredients, Production,
-- For sale, Suppliers, Weights, Testing). This file is the database side of three additions:
--   1. Bulk materials can be received too: the volume and cost bought are recorded. Their volume on
--      hand is not tracked, so their cost on file is left alone (the receipt records what was paid).
--   2. core.ingredient_lines(): every purchased line (packaged or bulk) with supplier, inventory ID,
--      on hand, what has been bought and its cost; the Ingredients tab groups it by inventory ID.
--   3. Product testing: a log of tests with typed results and attached files.

-- 1. Receipts for bulk products.
alter table core.receipts alter column item_id drop not null;
alter table core.receipts add column if not exists product_id uuid references core.products(id);
alter table core.receipts drop constraint if exists receipts_one_subject;
alter table core.receipts add constraint receipts_one_subject check ((item_id is null) <> (product_id is null));
create index if not exists receipts_product_day on core.receipts (product_id, received_on);

create or replace function core.save_receipt(p jsonb) returns uuid
language plpgsql security definer set search_path = '' as $$
declare
  it core.fert_items%rowtype; pr core.products%rowtype; v_ref text; v_qty numeric; v_day date; v_each numeric; v_stock numeric; v_cost numeric;
  v_factor numeric; v_old_each numeric; v_new_each numeric; v_after numeric; v_applied boolean := false; v_id uuid;
  v_sup uuid; v_sup_name text; v_bulk boolean;
begin
  if not core.can_receive() then
    raise exception 'Your sign-in is not set up to receive stock. An admin can add you on the Receiving tab.' using errcode = 'P0001';
  end if;
  v_ref := coalesce(nullif(p ->> 'ref', ''), 'f:' || coalesce(p ->> 'item', ''));
  v_bulk := v_ref like 'p:%';
  if v_bulk then
    select * into pr from core.products where id = nullif(substr(v_ref, 3), '')::uuid;
    if not found then raise exception 'Choose the ingredient that arrived.' using errcode = 'P0001'; end if;
  else
    select * into it from core.fert_items where id = nullif(substr(v_ref, 3), '')::uuid;
    if not found then raise exception 'Choose the ingredient that arrived.' using errcode = 'P0001'; end if;
  end if;
  v_qty := nullif(p ->> 'qty', '')::numeric;
  if v_qty is null or v_qty <= 0 or v_qty >= 10000000 then raise exception 'Enter how much arrived, more than zero.' using errcode = 'P0001'; end if;
  v_day := coalesce(nullif(p ->> 'received_on', '')::date, (now() at time zone 'America/Los_Angeles')::date);
  if v_day < date '2020-01-01' or v_day > (now() at time zone 'America/Los_Angeles')::date then
    raise exception 'Pick a received date that is today or earlier.' using errcode = 'P0001';
  end if;
  v_each := nullif(p ->> 'cost_each', '')::numeric;
  if v_each is not null and (v_each < 0 or v_each >= 10000000) then raise exception 'The cost has to be a number, zero or more.' using errcode = 'P0001'; end if;
  v_sup := nullif(p ->> 'supplier_id', '')::uuid;
  v_sup_name := left(btrim(coalesce(p ->> 'supplier', '')), 120);
  if v_sup is not null then select s.name into v_sup_name from core.suppliers s where s.id = v_sup; end if;

  if v_bulk then
    if v_sup is null and v_sup_name = '' then
      select s.id, s.name into v_sup, v_sup_name from core.product_suppliers x join core.suppliers s on s.id = x.supplier_id
       where x.product_id = pr.id order by x.is_primary desc nulls last, s.name limit 1;
    end if;
    select b.cost_per_yard into v_cost from core.bulk_inventory b where b.product_id = pr.id;
    insert into core.receipts (received_on, product_id, qty, cost_each, supplier_id, supplier, slip_no, photo_path, note,
                               on_hand_before, cost_before, cost_after, cost_applied, created_by)
    values (v_day, pr.id, round(v_qty, 2), v_each, v_sup, coalesce(v_sup_name, ''), left(btrim(coalesce(p ->> 'slip_no', '')), 60),
            nullif(p ->> 'photo_path', ''), left(btrim(coalesce(p ->> 'note', '')), 500), null, v_cost, null, false, auth.uid())
    returning id into v_id;
    return v_id;
  end if;

  if v_sup is null and v_sup_name = '' then v_sup := it.supplier_id; v_sup_name := coalesce(it.supplier, ''); end if;
  select f.stock into v_stock from core.fert_inventory() f where f.id = it.id;
  select c.cost into v_cost from core.fert_costs c where c.item_id = it.id;
  v_factor := case when it.basis = 'weight' then case when btrim(coalesce(it.unit, '')) ~* '^(lb|lbs|pound|pounds)$' then 1 else it.package_lbs end
                   when it.basis = 'per_yard' then null else 1 end;
  if v_each is not null and coalesce(it.owner, 'rexius') = 'rexius' and v_factor is not null and v_factor > 0 then
    v_old_each := v_cost * v_factor;
    v_new_each := case when v_old_each is null or coalesce(v_stock, 0) <= 0 then v_each
                       else (v_stock * v_old_each + v_qty * v_each) / (v_stock + v_qty) end;
    v_after := round(v_new_each / v_factor, 4);
    update core.fert_costs set cost = v_after where item_id = it.id;
    if not found then insert into core.fert_costs (item_id, cost) values (it.id, v_after); end if;
    v_applied := true;
  end if;
  insert into core.receipts (received_on, item_id, qty, cost_each, supplier_id, supplier, slip_no, photo_path, note,
                             on_hand_before, cost_before, cost_after, cost_applied, created_by)
  values (v_day, it.id, round(v_qty, 2), v_each, v_sup, coalesce(v_sup_name, ''), left(btrim(coalesce(p ->> 'slip_no', '')), 60),
          nullif(p ->> 'photo_path', ''), left(btrim(coalesce(p ->> 'note', '')), 500),
          v_stock, v_cost, case when v_applied then v_after end, v_applied, auth.uid())
  returning id into v_id;
  return v_id;
end; $$;

drop function if exists core.receipts_list(integer);
create function core.receipts_list(p_limit integer default 200)
returns table (id uuid, received_on date, ref text, item text, unit text, qty numeric, supplier text, slip_no text,
               photo_path text, note text, cost_each numeric, cost_before numeric, cost_after numeric, cost_applied boolean,
               by_name text, mine boolean, created_at timestamptz)
language sql stable security definer set search_path = '' as $$
  select r.id, r.received_on, coalesce('f:' || r.item_id, 'p:' || r.product_id), coalesce(i.name, pr.name), coalesce(i.unit, 'yd'),
         r.qty, r.supplier, r.slip_no, r.photo_path, r.note,
         case when core.can_see_costs() or r.created_by = auth.uid() then r.cost_each end,
         case when core.can_see_costs() then r.cost_before end,
         case when core.can_see_costs() then r.cost_after end,
         r.cost_applied,
         coalesce(nullif(p.full_name, ''), split_part(p.email, '@', 1), ''), r.created_by = auth.uid(), r.created_at
  from core.receipts r left join core.fert_items i on i.id = r.item_id left join core.products pr on pr.id = r.product_id
  left join core.people p on p.user_id = r.created_by
  where core.can_receive() or core.can_count_fert()
  order by r.received_on desc, r.created_at desc
  limit least(greatest(coalesce(p_limit, 200), 1), 1000);
$$;
revoke all on function core.receipts_list(integer) from anon, public;
grant execute on function core.receipts_list(integer) to authenticated;

-- 2. Every purchased line, packaged or bulk.
create or replace function core.ingredient_lines()
returns table (ref text, name text, kind text, source text, unit text, supplier text, supplier_id uuid, owner text,
               inventory_id text, inventory_name text, counted numeric, counted_on date, received numeric, on_hand numeric,
               bought_qty numeric, bought_cost numeric, last_received date, last_cost_each numeric,
               cost numeric, cost_unit text, in_mixes boolean, tracked boolean)
language sql stable security definer set search_path = '' as $$
  with rc as (
    select coalesce('f:' || r.item_id, 'p:' || r.product_id) as ref, sum(r.qty) as q, sum(r.qty * r.cost_each) as c, max(r.received_on) as d,
           (array_agg(r.cost_each order by r.received_on desc, r.created_at desc) filter (where r.cost_each is not null))[1] as last_each
    from core.receipts r group by 1)
  select 'f:' || i.id, i.name, 'packaged', 'bought', i.unit, coalesce(s.name, i.supplier, ''), i.supplier_id, coalesce(i.owner, 'rexius'),
         coalesce(i.inventory_id, ''), coalesce(ii.descr, ''), f.on_hand, f.counted_on, f.received, f.stock,
         rc.q, case when core.can_see_costs() then rc.c end, rc.d, case when core.can_see_costs() then rc.last_each end,
         case when core.can_see_costs() then fc.cost end,
         case when i.basis = 'weight' then 'lb' when i.basis = 'per_yard' then 'yd of mix' else coalesce(nullif(i.package, ''), 'package') end,
         i.basis is not null, true
  from core.fert_items i join core.fert_inventory() f on f.id = i.id
  left join core.suppliers s on s.id = i.supplier_id
  left join core.inventory_items ii on ii.invt_id = i.inventory_id
  left join core.fert_costs fc on fc.item_id = i.id
  left join rc on rc.ref = 'f:' || i.id
  where i.active and (core.can_count_fert() or core.can_receive())
  union all
  select 'p:' || p.id, p.name, 'bulk', coalesce(p.source, ''), 'yd', coalesce(ps.name, ''), ps.id, 'rexius',
         coalesce(p.inventory_id, ''), coalesce(ii.descr, ''), null, null, coalesce(rc.q, 0), null,
         rc.q, case when core.can_see_costs() then rc.c end, rc.d, case when core.can_see_costs() then rc.last_each end,
         case when core.can_see_costs() then b.cost_per_yard end, 'yd', coalesce(b.in_mixes, false), false
  from core.products p left join core.bulk_inventory b on b.product_id = p.id
  left join lateral (select s.id, s.name from core.product_suppliers x join core.suppliers s on s.id = x.supplier_id
                      where x.product_id = p.id order by x.is_primary desc nulls last, s.name limit 1) ps on true
  left join core.inventory_items ii on ii.invt_id = p.inventory_id
  left join rc on rc.ref = 'p:' || p.id
  where p.active and (p.source = 'bought' or (b.product_id is not null and coalesce(p.source, '') <> 'mixed'))
    and (core.can_count_fert() or core.can_receive());
$$;
revoke all on function core.ingredient_lines() from anon, public;
grant execute on function core.ingredient_lines() to authenticated;

-- 3. Product testing.
create table if not exists core.product_tests (
  id uuid primary key default gen_random_uuid(),
  ref text not null default '',            -- 'p:<product>', 'f:<fertilizer item>', 'm:<mix>' or '' for a name typed in
  subject text not null,
  tested_on date not null,
  kind text not null default '',
  tested_by text not null default '',
  results jsonb not null default '[]'::jsonb,   -- [{name, value, unit}]
  summary text not null default '',
  created_at timestamptz not null default now(), created_by uuid);
create table if not exists core.product_test_files (
  id uuid primary key default gen_random_uuid(),
  test_id uuid not null references core.product_tests(id) on delete cascade,
  path text not null, name text not null, size integer);
alter table core.product_tests enable row level security;
alter table core.product_test_files enable row level security;
drop policy if exists product_tests_read on core.product_tests;
create policy product_tests_read on core.product_tests for select to authenticated using (true);
drop policy if exists product_test_files_read on core.product_test_files;
create policy product_test_files_read on core.product_test_files for select to authenticated using (true);
revoke all on core.product_tests, core.product_test_files from anon, public;
grant select on core.product_tests, core.product_test_files to authenticated;

create or replace function core.can_test() returns boolean
language sql stable security definer set search_path = '' as $$ select core.can_see_costs(); $$;

-- p = {id?, ref, subject, tested_on, kind, tested_by, results:[{name,value,unit}], summary, files:[{path,name,size}]}
create or replace function core.save_product_test(p jsonb) returns uuid
language plpgsql security definer set search_path = '' as $$
declare v_id uuid := nullif(p ->> 'id', '')::uuid; v_day date; v_subject text := left(btrim(coalesce(p ->> 'subject', '')), 200); v_res jsonb;
begin
  if not core.can_test() then raise exception 'Your sign-in is not set up to record tests.' using errcode = 'P0001'; end if;
  if v_subject = '' then raise exception 'Say which product was tested.' using errcode = 'P0001'; end if;
  v_day := coalesce(nullif(p ->> 'tested_on', '')::date, (now() at time zone 'America/Los_Angeles')::date);
  if v_day < date '2000-01-01' or v_day > (now() at time zone 'America/Los_Angeles')::date then
    raise exception 'Pick a test date that is today or earlier.' using errcode = 'P0001';
  end if;
  select coalesce(jsonb_agg(jsonb_build_object('name', left(btrim(coalesce(x ->> 'name', '')), 80), 'value', left(btrim(coalesce(x ->> 'value', '')), 80),
                                              'unit', left(btrim(coalesce(x ->> 'unit', '')), 30))), '[]'::jsonb)
    into v_res from jsonb_array_elements(case when jsonb_typeof(p -> 'results') = 'array' then p -> 'results' else '[]'::jsonb end) x
   where btrim(coalesce(x ->> 'name', '')) <> '' or btrim(coalesce(x ->> 'value', '')) <> '';
  -- a new test may bring its own id, so its files can be uploaded under it first
  if v_id is null or not exists (select 1 from core.product_tests t where t.id = v_id) then
    insert into core.product_tests (id, ref, subject, tested_on, kind, tested_by, results, summary, created_by)
    values (coalesce(v_id, gen_random_uuid()), left(coalesce(p ->> 'ref', ''), 60), v_subject, v_day, left(btrim(coalesce(p ->> 'kind', '')), 80), left(btrim(coalesce(p ->> 'tested_by', '')), 120),
            v_res, left(btrim(coalesce(p ->> 'summary', '')), 2000), auth.uid())
    returning id into v_id;
  else
    update core.product_tests set ref = left(coalesce(p ->> 'ref', ''), 60), subject = v_subject, tested_on = v_day,
           kind = left(btrim(coalesce(p ->> 'kind', '')), 80), tested_by = left(btrim(coalesce(p ->> 'tested_by', '')), 120),
           results = v_res, summary = left(btrim(coalesce(p ->> 'summary', '')), 2000)
     where id = v_id and (created_by = auth.uid() or core.is_admin());
    if not found then raise exception 'Only an admin, or the person who entered it, can change a test.' using errcode = 'P0001'; end if;
  end if;
  insert into core.product_test_files (test_id, path, name, size)
  select v_id, x ->> 'path', left(coalesce(x ->> 'name', 'file'), 160), nullif(x ->> 'size', '')::integer
  from jsonb_array_elements(case when jsonb_typeof(p -> 'files') = 'array' then p -> 'files' else '[]'::jsonb end) x
  where (x ->> 'path') ~ ('^tests/' || v_id::text || '/[A-Za-z0-9._ -]{1,140}$');
  return v_id;
end; $$;

create or replace function core.delete_product_test(p_id uuid) returns void
language plpgsql security definer set search_path = '' as $$
begin
  if not (core.is_admin() or exists (select 1 from core.product_tests t where t.id = p_id and t.created_by = auth.uid())) then
    raise exception 'Only an admin, or the person who entered it, can remove a test.' using errcode = 'P0001';
  end if;
  delete from core.product_tests where id = p_id;
end; $$;

create or replace function core.product_tests_list()
returns table (id uuid, ref text, subject text, tested_on date, kind text, tested_by text, results jsonb, summary text,
               files jsonb, by_name text, mine boolean, created_at timestamptz)
language sql stable security definer set search_path = '' as $$
  select t.id, t.ref, t.subject, t.tested_on, t.kind, t.tested_by, t.results, t.summary,
         coalesce((select jsonb_agg(jsonb_build_object('path', f.path, 'name', f.name, 'size', f.size) order by f.name) from core.product_test_files f where f.test_id = t.id), '[]'::jsonb),
         coalesce(nullif(p.full_name, ''), split_part(p.email, '@', 1), ''), t.created_by = auth.uid(), t.created_at
  from core.product_tests t left join core.people p on p.user_id = t.created_by
  where auth.uid() is not null
  order by t.tested_on desc, t.created_at desc limit 1000;
$$;
revoke all on function core.can_test(), core.save_product_test(jsonb), core.delete_product_test(uuid), core.product_tests_list() from anon, public;
grant execute on function core.can_test(), core.save_product_test(jsonb), core.delete_product_test(uuid), core.product_tests_list() to authenticated;

insert into storage.buckets (id, name, public) values ('tests', 'tests', false) on conflict (id) do nothing;
drop policy if exists tests_file_upload on storage.objects;
create policy tests_file_upload on storage.objects for insert to authenticated
  with check (bucket_id = 'tests' and core.can_test() and name ~ '^tests/[0-9a-f-]{36}/[A-Za-z0-9._ -]{1,140}$');
drop policy if exists tests_file_read on storage.objects;
create policy tests_file_read on storage.objects for select to authenticated using (bucket_id = 'tests');
