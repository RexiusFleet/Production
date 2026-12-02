-- =====================================================================
-- Rexius core — step 5: fertilizer inventory (a tab in the Products app)
-- ---------------------------------------------------------------------
-- Run once in the Supabase SQL editor of the PRODUCTION project, after
-- core_001 … core_004. Safe to re-run. Nothing existing is changed.
--
-- Fertilizer items are counted in bags, totes, pallets and pounds, not
-- weighed per cubic yard, and no other app sells them, so they get their
-- own list rather than rows in core.products.
--
--   core.fert_items          one row per fertilizer item
--   core.fert_counts         one row per inventory count (a date)
--   core.fert_count_lines    the number counted for each item on a count
--   core.fert_counters       people (besides admins) who may enter counts
--   core.fert_inventory()    every item with its latest and previous count
--   core.save_fert_count()   saves a new count, or corrects an old one
--
-- Everyone signed in can read. Admins and picked counters can enter counts
-- and add or edit items. Only admins delete, and only admins pick counters.
-- =====================================================================

create table if not exists core.fert_items (
  id          uuid primary key default gen_random_uuid(),
  name        text not null check (length(btrim(name)) between 1 and 160),
  grp         text not null default '' check (length(grp) <= 60),   -- Organic, Non-Organic, Peat Moss, …
  unit        text not null default '' check (length(unit) <= 20),  -- bags, totes, lbs … (optional)
  notes       text not null default '' check (length(notes) <= 500),
  active      boolean not null default true,
  created_at  timestamptz not null default now()
);
create unique index if not exists fert_items_name_uq on core.fert_items (core.norm_name(name));

create table if not exists core.fert_counts (
  id          uuid primary key default gen_random_uuid(),
  count_date  date not null,
  note        text not null default '' check (length(note) <= 300),
  created_at  timestamptz not null default now(),
  created_by  uuid references auth.users(id) on delete set null,
  updated_at  timestamptz,
  updated_by  uuid references auth.users(id) on delete set null
);
create index if not exists fert_counts_date on core.fert_counts (count_date desc, created_at desc);

create table if not exists core.fert_count_lines (
  count_id  uuid not null references core.fert_counts(id) on delete cascade,
  item_id   uuid not null references core.fert_items(id) on delete cascade,
  qty       numeric(10,2) not null check (qty >= 0),
  primary key (count_id, item_id)
);
create index if not exists fert_count_lines_item on core.fert_count_lines (item_id);

create table if not exists core.fert_counters (
  user_id   uuid primary key references core.people(user_id) on delete cascade,
  added_at  timestamptz not null default now(),
  added_by  uuid references auth.users(id) on delete set null
);

-- ---------------------------------------------------------------------
-- Who may enter counts: admins, plus anyone an admin has picked.
-- ---------------------------------------------------------------------
create or replace function core.can_count_fert()
returns boolean
language sql stable security definer set search_path = ''
as $$
  select core.is_admin()
      or exists (select 1 from core.fert_counters c where c.user_id = auth.uid());
$$;

-- ---------------------------------------------------------------------
-- Functions the page calls
-- ---------------------------------------------------------------------
-- Every item with what is on hand (its most recent count) and the count before that.
create or replace function core.fert_inventory()
returns table (id uuid, name text, grp text, unit text, notes text, active boolean,
               on_hand numeric, counted_on date, prev_qty numeric, prev_date date)
language sql stable set search_path = ''
as $$
  select i.id, i.name, i.grp, i.unit, i.notes, i.active, h.q[1], h.d[1], h.q[2], h.d[2]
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
  order by i.grp, i.name;
$$;

-- One item's past counts, newest first.
create or replace function core.fert_item_history(item uuid)
returns table (count_date date, qty numeric, note text)
language sql stable set search_path = ''
as $$
  select c.count_date, l.qty, c.note
  from core.fert_count_lines l join core.fert_counts c on c.id = l.count_id
  where l.item_id = item
  order by c.count_date desc, c.created_at desc
  limit 60;
$$;

-- The list of counts, newest first, with who entered each one.
create or replace function core.fert_count_list()
returns table (id uuid, count_date date, note text, created_at timestamptz, by_name text, items int)
language sql stable security definer set search_path = ''
as $$
  select c.id, c.count_date, c.note, c.created_at,
         coalesce(nullif(p.full_name, ''), split_part(p.email, '@', 1), ''),
         (select count(*)::int from core.fert_count_lines l where l.count_id = c.id)
  from core.fert_counts c
  left join core.people p on p.user_id = c.created_by
  where auth.uid() is not null
  order by c.count_date desc, c.created_at desc
  limit 200;
$$;

-- Save a count.  p_lines = [{"id": "<item id>", "qty": 12.5}, …]
-- Items left out are simply "not counted this time" and keep their last number.
-- Pass p_id to correct a count that was already saved (its lines are replaced).
create or replace function core.save_fert_count(p_date date, p_lines jsonb, p_note text default '', p_id uuid default null)
returns uuid
language plpgsql security definer set search_path = ''
as $$
declare cid uuid;
begin
  if not core.can_count_fert() then
    raise exception 'You are not set up to enter fertilizer counts' using errcode = '42501';
  end if;
  if p_date is null or p_date < date '2020-01-01'
     or p_date > (now() at time zone 'America/Los_Angeles')::date then
    raise exception 'Pick an inventory date that is today or earlier';
  end if;
  if p_lines is null or jsonb_typeof(p_lines) <> 'array' or jsonb_array_length(p_lines) = 0 then
    raise exception 'Enter at least one count';
  end if;
  if exists (select 1 from jsonb_to_recordset(p_lines) as r(id uuid, qty numeric)
             where r.id is null or r.qty is null or r.qty < 0 or r.qty >= 10000000) then
    raise exception 'Every count has to be a number, zero or more';
  end if;

  if p_id is null then
    insert into core.fert_counts (count_date, note, created_by)
    values (p_date, left(coalesce(p_note, ''), 300), auth.uid())
    returning id into cid;
  else
    update core.fert_counts
       set count_date = p_date, note = left(coalesce(p_note, ''), 300),
           updated_at = now(), updated_by = auth.uid()
     where id = p_id
    returning id into cid;
    if cid is null then raise exception 'That count no longer exists'; end if;
    delete from core.fert_count_lines where count_id = cid;
  end if;

  insert into core.fert_count_lines (count_id, item_id, qty)
  select cid, r.id, round(r.qty, 2)
  from jsonb_to_recordset(p_lines) as r(id uuid, qty numeric);

  return cid;
end $$;

create or replace function core.delete_fert_count(p_id uuid)
returns void
language plpgsql security definer set search_path = ''
as $$
begin
  if not core.is_admin() then
    raise exception 'Only an admin can delete a count' using errcode = '42501';
  end if;
  delete from core.fert_counts where id = p_id;
end $$;

-- ---------------------------------------------------------------------
-- Row-level security
-- ---------------------------------------------------------------------
alter table core.fert_items       enable row level security;
alter table core.fert_counts      enable row level security;
alter table core.fert_count_lines enable row level security;
alter table core.fert_counters    enable row level security;

drop policy if exists fert_items_read   on core.fert_items;
drop policy if exists fert_items_add    on core.fert_items;
drop policy if exists fert_items_edit   on core.fert_items;
drop policy if exists fert_items_delete on core.fert_items;
create policy fert_items_read   on core.fert_items for select to authenticated using (true);
create policy fert_items_add    on core.fert_items for insert to authenticated with check (core.can_count_fert());
create policy fert_items_edit   on core.fert_items for update to authenticated
  using (core.can_count_fert()) with check (core.can_count_fert());
create policy fert_items_delete on core.fert_items for delete to authenticated using (core.is_admin());

-- Counts are read by everyone and written only through the functions above.
drop policy if exists fert_counts_read on core.fert_counts;
create policy fert_counts_read on core.fert_counts for select to authenticated using (true);
drop policy if exists fert_count_lines_read on core.fert_count_lines;
create policy fert_count_lines_read on core.fert_count_lines for select to authenticated using (true);

drop policy if exists fert_counters_read  on core.fert_counters;
drop policy if exists fert_counters_admin on core.fert_counters;
create policy fert_counters_read  on core.fert_counters for select to authenticated
  using (user_id = auth.uid() or core.is_admin());
create policy fert_counters_admin on core.fert_counters for all to authenticated
  using (core.is_admin()) with check (core.is_admin());

revoke all on core.fert_items, core.fert_counts, core.fert_count_lines, core.fert_counters from anon, public;
grant select, insert, update, delete on core.fert_items to authenticated;
grant select on core.fert_counts, core.fert_count_lines to authenticated;
grant select, insert, delete on core.fert_counters to authenticated;

revoke all on function core.can_count_fert(), core.fert_inventory(), core.fert_item_history(uuid),
              core.fert_count_list(), core.save_fert_count(date, jsonb, text, uuid),
              core.delete_fert_count(uuid) from anon, public;
grant execute on function core.can_count_fert(), core.fert_inventory(), core.fert_item_history(uuid),
              core.fert_count_list(), core.save_fert_count(date, jsonb, text, uuid),
              core.delete_fert_count(uuid) to authenticated;

-- =====================================================================
-- STARTING LIST — the Fertilizer Inventory spreadsheet (2 Dec 2026).
-- Only runs while the list is empty, so re-running never duplicates or
-- undoes later changes. The sheet had no inventory date filled in, so its
-- numbers are saved as a first count dated the day the sheet was saved.
-- =====================================================================
do $seed$
declare cid uuid;
begin
  if exists (select 1 from core.fert_items) then
    raise notice 'Fertilizer list already has items — starting list skipped.';
    return;
  end if;

  create temp table _fert (name text, grp text, unit text, qty numeric) on commit drop;
  insert into _fert (name, grp, unit, qty) values
    ('4-Way Species Mycorrhizae', 'Organic', '', 0.5),
    ('Alfalfa Meal', 'Organic', '', 47),
    ('Azomite', 'Organic', '', 12),
    ('Basalt Rock Dust (T)', 'Organic', '', 25),
    ('Blood Meal', 'Organic', '', 2),
    ('Bone Meal', 'Organic', '', 11),
    ('California Organic - Tote', 'Organic', 'lbs', 1850),
    ('Calphos', 'Organic', '', 24),
    ('Cascade Basalt Mineral Soil Booster', 'Organic', '', 40),
    ('Cosmic Coir Fiber Pallets', 'Organic', '', 67),
    ('Cottonseed', 'Organic', '', 0),
    ('Crab Meal', 'Organic', 'lbs', 100),
    ('Diatomite Totes', 'Organic', '', 20),
    ('DTE Bio Live', 'Organic', '', 3),
    ('DTE ''Hawaiian'' Soil Mix', 'Organic', '', 0),
    ('DTE Organic S&G', 'Organic', '', 21),
    ('DTE ''Regular'' Soil Mix', 'Organic', '', 8),
    ('DTE Rexius Bloom Boost Bags', 'Organic', '', 189),
    ('DTE Rexius Hydro (totes)', 'Organic', '', 6),
    ('DTE Rexius Hydro Bags', 'Organic', '', 122),
    ('DTE Rexius OG Potting Mix Fert Bags', 'Organic', '', 114),
    ('DTE Rexius OG Potting Mix Totes', 'Organic', '', 11),
    ('Epson Salt', 'Organic', '', 2.5),
    ('Feather Meal', 'Organic', '', 63),
    ('Fish Meal', 'Organic', '', 17),
    ('Fishbone Meal', 'Organic', '', 16),
    ('Glacial Dust', 'Organic', '', 100),
    ('Humic', 'Organic', '', 8),
    ('iCoir Coir Fibre Pallets - Buffered', 'Organic', '', 56),
    ('Kelp Meal w/ Trace Minerals', 'Organic', '', 35),
    ('Langbeinite', 'Organic', '', 7),
    ('Microblend', 'Organic', '', 142),
    ('Microna Ag Lime ( Natural Limestone)', 'Organic', '', 492),
    ('Neem Seed', 'Organic', '', 42),
    ('Archipelago Bat Guano', 'Organic', '', 9),
    ('Phos Bat Guano 0-7-0', 'Organic', '', 59),
    ('RO Wild Bat Guano', 'Organic', '', 12),
    ('Sea Bird Shit', 'Organic', '', 0),
    ('Shell Flour (Oyster)', 'Organic', '', 202),
    ('Shrimp Meal', 'Organic', '', 14),
    ('Single Species Mycorrhizae', 'Organic', '', 0.2),
    ('St. Paul Pre Mix 2000 Bags', 'Organic', '', 25),
    ('Vemiculite', 'Organic', '', 18),
    ('Whatever Totes', 'Organic', '', 7),
    ('11-52-0', 'Non-Organic', '', 2),
    ('4 Way Lime (totes)', 'Non-Organic', '', 18),
    ('4 Way Lime Bags', 'Non-Organic', '', 113),
    ('Dolomite Propellit', 'Non-Organic', '', 297),
    ('Granular Gypsum Bags', 'Non-Organic', '', 215),
    ('Greenhouse 10-5-7 Bags', 'Non-Organic', '', 58),
    ('Iron Sulphate Bags', 'Non-Organic', '', 76),
    ('Nutra Rich 4-3-2 Bags', 'Non-Organic', '', 187),
    ('Nutra Rich 4-3-2 Totes', 'Non-Organic', '', 27.5),
    ('Nutra Rich 8-2-4 Bags', 'Non-Organic', '', 113),
    ('Perlite Bags Hort. Grade', 'Non-Organic', '', 165),
    ('Perlite Bags Medium', 'Non-Organic', '', 51),
    ('Perlite Bags XLP', 'Non-Organic', '', 0),
    ('Perlite Totes Hort. Grade', 'Non-Organic', '', 76),
    ('Perlite Totes K. Falls', 'Non-Organic', '', 0),
    ('Perlite Totes Medium', 'Non-Organic', '', 46),
    ('Pre Mix w/ Lime (Bags)', 'Non-Organic', '', 110),
    ('Pre Mix w/ Lime (totes)', 'Non-Organic', '', 17),
    ('Special 13-4-8 Bags', 'Non-Organic', '', 60),
    ('Urea', 'Non-Organic', '', 9),
    ('Kelly Green Pallets', 'Customer', '', 4),
    ('Entrust Nutrition 16-5-10', 'Oregon Blueberry', '', 118),
    ('No N Dukes 0-0-2', 'Oregon Blueberry', '', 9),
    ('Oregon Blueberry Apex 16-5-9 Bags', 'Oregon Blueberry', '', 136),
    ('Oregon Blueberry Premix Bags', 'Oregon Blueberry', '', 312),
    ('Special Premix 3-0-1', 'Oregon Blueberry', '', 80),
    ('Premier Peat Moss Jumbos', 'Peat Moss', '', 291),
    ('Sunterra Mega Peat Moss', 'Peat Moss', '', 387),
    ('Sunterra Peat Moss Jumbos', 'Peat Moss', '', 244),
    ('Barley - Totes', 'Phase Out', '', 2.5),
    ('Green Sand', 'Phase Out', '', 8),
    ('Tenn Brown Rock', 'Phase Out', '', 21),
    ('Yara Live', 'Phase Out', '', 29);

  insert into core.fert_items (name, grp, unit) select name, grp, unit from _fert;

  insert into core.fert_counts (count_date, note)
  values (date '2026-12-02', 'Starting numbers from the Fertilizer Inventory spreadsheet')
  returning id into cid;

  insert into core.fert_count_lines (count_id, item_id, qty)
  select cid, i.id, f.qty
  from _fert f join core.fert_items i on core.norm_name(i.name) = core.norm_name(f.name);

  raise notice 'Fertilizer starting list built: % items.', (select count(*) from core.fert_items);
end
$seed$;
