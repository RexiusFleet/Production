-- Products: receiving (2026-12-30).
-- Stock that arrives is recorded as a receipt against a fertilizer / packaged item. That gives three
-- numbers per item:
--   last count   what was physically counted (unchanged, fert_inventory().on_hand)
--   on hand      last count + received since that count (fert_inventory().stock). Usage by mix jobs
--                comes off this once the Mix Board records a job's actuals.
--   projected    on hand less what requested and scheduled jobs still need (not built yet).
-- A delivery received on a count day is taken as already counted.
-- A receipt with a cost moves the item's cost to the weighted average of what is on hand and what
-- arrived. Customer-owned stock and items priced per yard of mix keep their cost: the receipt only records it.
-- A new count remembers what on hand was expected to be, so the difference can be listed.
-- Bulk materials are not received here yet: they have no counts to start from.

-- 1. Who may receive (picked by an admin), and the receipts.
create table if not exists core.receivers (
  user_id uuid primary key references auth.users(id) on delete cascade,
  added_at timestamptz not null default now(), added_by uuid);
alter table core.receivers enable row level security;
drop policy if exists receivers_read on core.receivers;
create policy receivers_read on core.receivers for select to authenticated using (user_id = auth.uid() or core.is_admin());
drop policy if exists receivers_admin on core.receivers;
create policy receivers_admin on core.receivers for all to authenticated using (core.is_admin()) with check (core.is_admin());
revoke all on core.receivers from anon, public;
grant select, insert, delete on core.receivers to authenticated;

create or replace function core.can_receive() returns boolean
language sql stable security definer set search_path = '' as $$
  select core.is_admin() or exists (select 1 from core.receivers r where r.user_id = auth.uid());
$$;

create table if not exists core.receipts (
  id uuid primary key default gen_random_uuid(),
  received_on date not null,
  item_id uuid not null references core.fert_items(id),
  qty numeric not null check (qty > 0),
  cost_each numeric check (cost_each >= 0),          -- per package (or per pound for an item counted in pounds), as on the slip
  supplier_id uuid references core.suppliers(id),
  supplier text not null default '',
  slip_no text not null default '',
  photo_path text,
  note text not null default '',
  on_hand_before numeric, cost_before numeric, cost_after numeric, cost_applied boolean not null default false,
  created_at timestamptz not null default now(), created_by uuid);
create index if not exists receipts_item_day on core.receipts (item_id, received_on);
alter table core.receipts enable row level security;
-- costs are on the rows, so only the inventory team reads the table; everyone else goes through receipts_list()
drop policy if exists receipts_read on core.receipts;
create policy receipts_read on core.receipts for select to authenticated using ((select core.can_count_fert()));
revoke all on core.receipts from anon, public;
grant select on core.receipts to authenticated;

-- 2. The inventory list gains what was received since the last count, and on hand now.
drop function if exists core.fert_inventory();
create function core.fert_inventory()
returns table (id uuid, name text, grp text, unit text, notes text, active boolean, on_hand numeric, counted_on date,
               prev_qty numeric, prev_date date, received numeric, stock numeric)
language sql stable security definer set search_path = '' as $$
  select i.id, i.name, i.grp, i.unit, i.notes, i.active, h.q[1], h.d[1], h.q[2], h.d[2],
         coalesce(r.q, 0),
         case when h.q[1] is null and r.q is null then null else coalesce(h.q[1], 0) + coalesce(r.q, 0) end
  from core.fert_items i
  left join lateral (
    select array_agg(x.qty order by x.rn) as q, array_agg(x.count_date order by x.rn) as d
    from (
      select l.qty, c.count_date,
             row_number() over (order by c.count_date desc, c.created_at desc) as rn
      from core.fert_count_lines l join core.fert_counts c on c.id = l.count_id
      where l.item_id = i.id
      order by c.count_date desc, c.created_at desc
      limit 2
    ) x
  ) h on true
  left join lateral (
    select sum(x.qty) as q from core.receipts x
    where x.item_id = i.id and (h.d[1] is null or x.received_on > h.d[1])
  ) r on true
  where auth.uid() is not null
  order by i.grp, i.name;
$$;
revoke all on function core.fert_inventory() from anon, public;
grant execute on function core.fert_inventory() to authenticated;

-- 3. Save a receipt.  p = {item, qty, received_on, cost_each, supplier_id, supplier, slip_no, photo_path, note}
create or replace function core.save_receipt(p jsonb) returns uuid
language plpgsql security definer set search_path = '' as $$
declare
  it core.fert_items%rowtype; v_qty numeric; v_day date; v_each numeric; v_stock numeric; v_cost numeric;
  v_factor numeric; v_old_each numeric; v_new_each numeric; v_after numeric; v_applied boolean := false; v_id uuid;
  v_sup uuid; v_sup_name text;
begin
  if not core.can_receive() then
    raise exception 'Your sign-in is not set up to receive stock. An admin can add you on the Receiving tab.' using errcode = 'P0001';
  end if;
  select * into it from core.fert_items where id = nullif(p ->> 'item', '')::uuid;
  if not found then raise exception 'Choose the ingredient that arrived.' using errcode = 'P0001'; end if;
  v_qty := nullif(p ->> 'qty', '')::numeric;
  if v_qty is null or v_qty <= 0 or v_qty >= 10000000 then raise exception 'Enter how many arrived, more than zero.' using errcode = 'P0001'; end if;
  v_day := coalesce(nullif(p ->> 'received_on', '')::date, (now() at time zone 'America/Los_Angeles')::date);
  if v_day < date '2020-01-01' or v_day > (now() at time zone 'America/Los_Angeles')::date then
    raise exception 'Pick a received date that is today or earlier.' using errcode = 'P0001';
  end if;
  v_each := nullif(p ->> 'cost_each', '')::numeric;
  if v_each is not null and (v_each < 0 or v_each >= 10000000) then raise exception 'The cost has to be a number, zero or more.' using errcode = 'P0001'; end if;
  v_sup := nullif(p ->> 'supplier_id', '')::uuid;
  v_sup_name := left(btrim(coalesce(p ->> 'supplier', '')), 120);
  if v_sup is not null then select s.name into v_sup_name from core.suppliers s where s.id = v_sup; end if;
  if v_sup is null and v_sup_name = '' then v_sup := it.supplier_id; v_sup_name := coalesce(it.supplier, ''); end if;

  select f.stock into v_stock from core.fert_inventory() f where f.id = it.id;
  select c.cost into v_cost from core.fert_costs c where c.item_id = it.id;

  -- one package in the unit the cost is kept in: pounds for a weight item, the package itself otherwise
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

-- Remove a receipt entered by mistake. The cost goes back to what it was if nothing has changed it since.
create or replace function core.delete_receipt(p_id uuid) returns text
language plpgsql security definer set search_path = '' as $$
declare r core.receipts%rowtype; v_now numeric; v_msg text := 'Receipt removed.';
begin
  select * into r from core.receipts where id = p_id;
  if not found then raise exception 'That receipt is already gone.' using errcode = 'P0001'; end if;
  if not (core.is_admin() or (core.can_receive() and r.created_by = auth.uid())) then
    raise exception 'Only an admin, or the person who entered it, can remove a receipt.' using errcode = 'P0001';
  end if;
  if r.cost_applied then
    select c.cost into v_now from core.fert_costs c where c.item_id = r.item_id;
    if v_now is not distinct from r.cost_after and r.cost_before is not null then
      update core.fert_costs set cost = r.cost_before where item_id = r.item_id;
      v_msg := 'Receipt removed and the cost put back.';
    else
      v_msg := 'Receipt removed. The cost has changed since, so check it on the Fertilizers tab.';
    end if;
  end if;
  delete from core.receipts where id = p_id;
  return v_msg;
end; $$;

-- The receipts, newest first. Costs only for people who see costs, or on a receipt you entered yourself.
create or replace function core.receipts_list(p_limit integer default 200)
returns table (id uuid, received_on date, item_id uuid, item text, unit text, qty numeric, supplier text, slip_no text,
               photo_path text, note text, cost_each numeric, cost_before numeric, cost_after numeric, cost_applied boolean,
               by_name text, mine boolean, created_at timestamptz)
language sql stable security definer set search_path = '' as $$
  select r.id, r.received_on, r.item_id, i.name, i.unit, r.qty, r.supplier, r.slip_no, r.photo_path, r.note,
         case when core.can_see_costs() or r.created_by = auth.uid() then r.cost_each end,
         case when core.can_see_costs() then r.cost_before end,
         case when core.can_see_costs() then r.cost_after end,
         r.cost_applied,
         coalesce(nullif(p.full_name, ''), split_part(p.email, '@', 1), ''), r.created_by = auth.uid(), r.created_at
  from core.receipts r join core.fert_items i on i.id = r.item_id
  left join core.people p on p.user_id = r.created_by
  where core.can_receive() or core.can_count_fert()
  order by r.received_on desc, r.created_at desc
  limit least(greatest(coalesce(p_limit, 200), 1), 1000);
$$;

revoke all on function core.can_receive(), core.save_receipt(jsonb), core.delete_receipt(uuid), core.receipts_list(integer) from anon, public;
grant execute on function core.can_receive(), core.save_receipt(jsonb), core.delete_receipt(uuid), core.receipts_list(integer) to authenticated;

-- 4. A count remembers what on hand was expected to be when it was taken.
alter table core.fert_count_lines add column if not exists expected numeric;

create or replace function core.fert_count_expect(p_count uuid) returns void
language sql security definer set search_path = '' as $$
  update core.fert_count_lines l set expected = e.expected
  from (
    select l2.item_id,
           case when pv.qty is null and rc.q is null then null else coalesce(pv.qty, 0) + coalesce(rc.q, 0) end as expected
    from core.fert_count_lines l2 join core.fert_counts c on c.id = l2.count_id
    left join lateral (
      select l3.qty, c3.count_date from core.fert_count_lines l3 join core.fert_counts c3 on c3.id = l3.count_id
      where l3.item_id = l2.item_id and c3.id <> c.id and (c3.count_date, c3.created_at) < (c.count_date, c.created_at)
      order by c3.count_date desc, c3.created_at desc limit 1
    ) pv on true
    left join lateral (
      select sum(x.qty) as q from core.receipts x
      where x.item_id = l2.item_id and x.received_on <= c.count_date and (pv.count_date is null or x.received_on > pv.count_date)
    ) rc on true
    where l2.count_id = p_count
  ) e
  where l.count_id = p_count and l.item_id = e.item_id;
$$;
revoke all on function core.fert_count_expect(uuid) from anon, public, authenticated;

-- save_fert_count() calls fert_count_expect(cid) just before it returns (changed in place on the live function).

-- Where a count differed from what was expected.
create or replace function core.fert_count_differences(p_count uuid)
returns table (item_id uuid, name text, unit text, expected numeric, counted numeric, diff numeric)
language sql stable security definer set search_path = '' as $$
  select i.id, i.name, i.unit, l.expected, l.qty, l.qty - l.expected
  from core.fert_count_lines l join core.fert_items i on i.id = l.item_id
  where l.count_id = p_count and l.expected is not null and l.qty <> l.expected and auth.uid() is not null
  order by abs(l.qty - l.expected) desc, i.name;
$$;
revoke all on function core.fert_count_differences(uuid) from anon, public;
grant execute on function core.fert_count_differences(uuid) to authenticated;

-- 5. Photos of packing slips.
insert into storage.buckets (id, name, public) values ('receipts', 'receipts', false) on conflict (id) do nothing;
drop policy if exists receipts_slip_upload on storage.objects;
create policy receipts_slip_upload on storage.objects for insert to authenticated
  with check (bucket_id = 'receipts' and core.can_receive() and name ~ '^slips/[0-9a-f-]{36}\.jpg$');
drop policy if exists receipts_slip_read on storage.objects;
create policy receipts_slip_read on storage.objects for select to authenticated
  using (bucket_id = 'receipts' and (core.can_receive() or core.can_count_fert()));
