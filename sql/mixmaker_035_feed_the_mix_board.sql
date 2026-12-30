-- Mix Maker feeds the Mix Board (2026-12-30).
-- Every run size in Mix Maker has one row in the Mix Board's catalog (public.mix_products), kept in
-- step by the database. Name, volume, type, line, screen and batches come from Mix Maker. The one
-- thing the production manager sets on the board is the timing (prep). A run size can be scheduled
-- once it is approved, or approved and waiting for Mike, and its timing is set.
--
-- Mix Maker itself writes two things on each run size (mix_sizes.board_state, board_sheet): where
-- the size stands, and its batch sheet as text, so the board can show the sheet to people who have
-- no Mix Maker access and never sees a cost.

-- 1. The catalog as the production manager kept it, before Mix Maker took it over.
create table if not exists mixmaker.board_products_before_feed as select * from public.mix_products;
alter table mixmaker.board_products_before_feed enable row level security;

-- 2. Columns.
alter table public.mix_products
  add column if not exists mix_id uuid,
  add column if not exists mix_size_id uuid,
  add column if not exists mm_state text,
  add column if not exists mm_batches integer,
  add column if not exists mm_yards numeric,
  add column if not exists mm_organic text,
  add column if not exists mm_sheet jsonb,
  add column if not exists mm_made text;
alter table public.mix_products drop constraint if exists mix_products_name_qty_unit_key;
create unique index if not exists mix_products_mix_size_key on public.mix_products (mix_size_id) where mix_size_id is not null;

alter table mixmaker.mix_sizes
  add column if not exists board_state text,
  add column if not exists board_sheet jsonb;
alter table mixmaker.mix_sizes drop constraint if exists mix_sizes_board_state_check;
alter table mixmaker.mix_sizes add constraint mix_sizes_board_state_check
  check (board_state is null or board_state in ('approved', 'needs_mike', 'draft'));

-- 3. How a mix is made, in the Mix Board's words.
create or replace function mixmaker.board_type(p uuid[]) returns text
language sql stable set search_path = '' as $$
  select case
    when bool_or(o.name ~* '^blender$') and bool_or(o.name ~* 'screen from blender') then 'B/S Mix'
    when bool_or(o.name ~* '^blender$') then 'Blender Only'
    when bool_or(o.name ~* 'screen from bucket') then 'Screen Only'
    when bool_or(o.name ~* '^screen only') then 'Screen Only'
    when bool_or(o.name ~* '^bucket') then 'Mix Only'
  end
  from mixmaker.processing_options o where o.id = any (p);
$$;

-- Which of Mix Maker's five ways of making a mix this is. The board's four types cannot tell
-- "bucket blend and screen" from "screen only"; mix_products.mm_made can (set in mix_products_guard).
create or replace function mixmaker.board_made(p_mix uuid) returns text
language sql stable security definer set search_path = '' as $$
  select case
    when bool_or(o.name ~* '^blender$') and bool_or(o.name ~* 'screen from blender') then 'blender_screen'
    when bool_or(o.name ~* '^blender$') then 'blender'
    when bool_or(o.name ~* 'screen from bucket') then 'bucket_screen'
    when bool_or(o.name ~* '^screen only') then 'screen'
    when bool_or(o.name ~* '^bucket') then 'bucket'
  end
  from mixmaker.mixes m join mixmaker.processing_options o on o.id = any (m.processing) where m.id = p_mix;
$$;
revoke all on function mixmaker.board_made(uuid) from public, anon;

-- 4. One mix's run sizes onto the board.
create or replace function mixmaker.sync_board(p_mix uuid) returns void
language plpgsql security definer set search_path = '' as $$
declare
  m mixmaker.mixes%rowtype; z record; pr public.mix_products%rowtype;
  v_type text; v_line text; v_screen text; v_name text; v_units boolean; v_batchtype boolean;
  v_unit text; v_qty numeric; v_state text; v_mm_batches integer; v_batches integer;
  v_prep numeric; v_hours numeric; v_old_yards numeric; v_id uuid;
begin
  select * into m from mixmaker.mixes where id = p_mix;
  if not found then return; end if;
  perform set_config('mixmaker.syncing', '1', true);
  v_type := mixmaker.board_type(m.processing);
  v_batchtype := v_type in ('Blender Only', 'B/S Mix');
  v_line := case when v_type is null then null when v_type = 'Mix Only' then 'mix'
                 when m.organic_status = 'non_organic' then '384'
                 when m.organic_status is not null then '386' end;
  v_screen := case when v_type in ('B/S Mix', 'Screen Only') then case v_line when '386' then '305' when '384' then '383' end end;
  -- the board uses Mix Maker's names, with the Garden Valley lines shortened: GVO, GVN, GV
  v_name := regexp_replace(regexp_replace(regexp_replace(regexp_replace(m.name, '\mGarden Valley Naturals? (&|and) Organics?\M', 'GVO Natural \1 Organic', 'gi'), '\mGarden Valley Organics?\M', 'GVO', 'gi'), '\mGarden Valley Naturals?\M', 'GVN', 'gi'), '\mGarden Valley\M', 'GV', 'gi');
  -- a mix the board counts in units (7.5 yd) stays in units wherever a size comes to whole or half units
  v_units := exists (select 1 from mixmaker.mix_sizes s where s.mix_id = m.id and s.board_unit = 'unit');

  for z in select * from mixmaker.mix_sizes where mix_id = m.id order by yards loop
    v_state := case when m.status = 'archived' then 'archived'
                    when m.status = 'draft' then 'draft'
                    else coalesce(z.board_state, case m.status when 'active' then 'approved' else 'needs_mike' end) end;
    if v_units and (z.yards / 7.5 * 2) = round(z.yards / 7.5 * 2) then v_unit := 'unit'; v_qty := trim_scale(round(z.yards / 7.5, 2));
    else v_unit := 'yd'; v_qty := trim_scale(z.yards); end if;
    v_mm_batches := coalesce(nullif(z.board_sheet ->> 'batches', '')::integer,
                             case when abs(z.yards - coalesce(m.default_yards, 0)) < 0.005 then m.batches end, z.batches);

    pr := null;
    if z.board_product_id is not null then select * into pr from public.mix_products where id = z.board_product_id; end if;
    if pr.id is not null then
      v_old_yards := case pr.unit when 'unit' then pr.qty * 7.5 else pr.qty end;
      v_batches := case when v_batchtype then coalesce(v_mm_batches, pr.batches, 0) else 0 end;
      -- the timing was set for this volume and this way of making it; if either changed it is set again
      v_prep := case when abs(coalesce(v_old_yards, 0) - z.yards) < 0.005
                      and pr.type is not distinct from v_type then pr.prep end;
      v_hours := case when v_prep is null then null when v_batchtype then v_prep + v_batches * 0.5 else v_prep end;
      update public.mix_products set name = v_name, qty = v_qty, unit = v_unit, type = v_type, line = v_line, screen = v_screen,
        batches = v_batches, prep = v_prep, hours = v_hours, active = (m.status <> 'archived'),
        mix_id = m.id, mix_size_id = z.id, mm_state = v_state, mm_batches = v_mm_batches, mm_yards = z.yards,
        mm_organic = m.organic_status, mm_sheet = z.board_sheet
      where id = pr.id;
    else
      v_batches := case when v_batchtype then coalesce(v_mm_batches, 0) else 0 end;
      insert into public.mix_products (name, qty, unit, type, line, screen, prep, batches, hours, active, sort,
                                       mix_id, mix_size_id, mm_state, mm_batches, mm_yards, mm_organic, mm_sheet)
      values (v_name, v_qty, v_unit, v_type, v_line, v_screen, null, v_batches, null, m.status <> 'archived', 100,
              m.id, z.id, v_state, v_mm_batches, z.yards, m.organic_status, z.board_sheet)
      returning id into v_id;
      update mixmaker.mix_sizes set board_product_id = v_id where id = z.id;
    end if;
  end loop;
  perform set_config('mixmaker.syncing', '', true);
end;
$$;
revoke all on function mixmaker.sync_board(uuid) from public, anon, authenticated;

-- 5. Kept in step by triggers.
create or replace function mixmaker.mix_sizes_to_board() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if coalesce(current_setting('mixmaker.syncing', true), '') <> '1' then perform mixmaker.sync_board(new.mix_id); end if;
  return null;
end; $$;
create or replace function mixmaker.mixes_to_board() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  perform mixmaker.sync_board(new.id);
  return null;
end; $$;
-- A run size that is deleted comes off the board. A job already scheduled keeps its catalog row, marked as removed.
create or replace function mixmaker.mix_sizes_off_board() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if old.board_product_id is not null then
    perform set_config('mixmaker.syncing', '1', true);
    if exists (select 1 from public.mix_blocks b where b.product_id = old.board_product_id) then
      update public.mix_products set mm_state = 'archived', active = false, mix_size_id = null where id = old.board_product_id;
    else
      delete from public.mix_products where id = old.board_product_id;
    end if;
    perform set_config('mixmaker.syncing', '', true);
  end if;
  return old;
end; $$;
revoke all on function mixmaker.mix_sizes_to_board() from public, anon, authenticated;
revoke all on function mixmaker.mixes_to_board() from public, anon, authenticated;
revoke all on function mixmaker.mix_sizes_off_board() from public, anon, authenticated;

drop trigger if exists mix_sizes_to_board_ins on mixmaker.mix_sizes;
create trigger mix_sizes_to_board_ins after insert on mixmaker.mix_sizes
  for each row execute function mixmaker.mix_sizes_to_board();
drop trigger if exists mix_sizes_to_board_upd on mixmaker.mix_sizes;
create trigger mix_sizes_to_board_upd after update on mixmaker.mix_sizes
  for each row when (old.yards is distinct from new.yards or old.batches is distinct from new.batches
                     or old.board_state is distinct from new.board_state or old.board_sheet is distinct from new.board_sheet
                     or old.board_unit is distinct from new.board_unit)
  execute function mixmaker.mix_sizes_to_board();
drop trigger if exists mix_sizes_off_board on mixmaker.mix_sizes;
create trigger mix_sizes_off_board before delete on mixmaker.mix_sizes
  for each row execute function mixmaker.mix_sizes_off_board();
drop trigger if exists mixes_to_board on mixmaker.mixes;
create trigger mixes_to_board after update on mixmaker.mixes
  for each row when (old.name is distinct from new.name or old.board_name is distinct from new.board_name
                     or old.status is distinct from new.status or old.organic_status is distinct from new.organic_status
                     or old.processing is distinct from new.processing or old.default_yards is distinct from new.default_yards
                     or old.batches is distinct from new.batches)
  execute function mixmaker.mixes_to_board();

-- 6. On the board, the catalog is Mix Maker's: the production manager sets the timing and nothing else.
create or replace function public.mix_products_guard() returns trigger
language plpgsql set search_path = '' as $$
declare v_prep numeric;
begin
  if coalesce(current_setting('mixmaker.syncing', true), '') = '1' then
    if tg_op = 'DELETE' then return old; end if;
    if new.mix_id is not null then new.mm_made := mixmaker.board_made(new.mix_id); end if;
    return new;
  end if;
  if tg_op = 'INSERT' then
    -- a save that names an existing entry is an edit: let it through to the update rule below
    if exists (select 1 from public.mix_products p where p.id = new.id) then return new; end if;
    raise exception 'Mixes are added in Mix Maker. A run size shows up here once it is approved there.' using errcode = 'P0001';
  elsif tg_op = 'DELETE' then
    raise exception 'Mixes are removed in Mix Maker: archive the mix or delete the run size there.' using errcode = 'P0001';
  end if;
  v_prep := new.prep; new := old; new.prep := v_prep;
  new.hours := case when v_prep is null then null
                    when old.type in ('Blender Only', 'B/S Mix') then v_prep + coalesce(old.batches, 0) * 0.5 else v_prep end;
  if new.hours is not null and new.hours < 0.5 then
    raise exception 'A mix takes at least half an hour on the board.' using errcode = 'P0001';
  end if;
  return new;
end; $$;
drop trigger if exists mix_products_guard_trg on public.mix_products;
create trigger mix_products_guard_trg before insert or update or delete on public.mix_products
  for each row execute function public.mix_products_guard();

-- 7. A job can only be put on the board for a run size that is ready for it.
create or replace function public.mix_blocks_guard() returns trigger
language plpgsql security definer set search_path to 'public' as $function$
declare r text := public.mix_role(); pr public.mix_products%rowtype;
begin
  if r = 'requestor' then
    if new.kind <> 'job' then raise exception 'Requestors can only add mix requests'; end if;
    new.tentative := true;
    new.confirmed := false;
    new.requested_by := auth.uid();
  end if;
  if new.kind = 'job' and new.product_id is not null then
    select * into pr from public.mix_products where id = new.product_id;
    if not found then raise exception 'Unknown product'; end if;
    if pr.mm_state is not null and (tg_op = 'INSERT' or new.product_id is distinct from old.product_id) then
      if pr.mm_state not in ('approved', 'needs_mike') then
        raise exception '% is not approved in Mix Maker yet, so it cannot be scheduled', pr.name;
      elsif pr.hours is null then
        raise exception 'The production manager has not set the timing for % yet', pr.name;
      end if;
    end if;
    if r = 'requestor' and exists (select 1 from public.mix_product_access where user_id = auth.uid())
       and not exists (select 1 from public.mix_product_access where user_id = auth.uid() and product_id = new.product_id) then
      raise exception 'That product is not on your list';
    end if;
    if r <> 'manager' then
      -- details come from the catalog; only the manager may deviate
      new.product := pr.name; new.qty := pr.qty; new.unit := pr.unit; new.screen := pr.screen;
      if pr.type  is not null then new.type  := pr.type;  end if;
      if pr.line  is not null then new.line  := pr.line;  end if;
      if pr.hours is not null then new.hours := pr.hours; new.prep := coalesce(pr.prep, pr.hours); end if;
    end if;
  end if;
  if (tg_op = 'INSERT' and new.confirmed) or (tg_op = 'UPDATE' and new.confirmed is distinct from old.confirmed) then
    if r <> 'manager' then
      raise exception 'Only the production manager can confirm or unconfirm a mix';
    end if;
    new.confirmed_at := case when new.confirmed then now() else null end;
    new.confirmed_by := case when new.confirmed then auth.uid() else null end;
  elsif tg_op = 'UPDATE' then
    new.confirmed_at := old.confirmed_at;
    new.confirmed_by := old.confirmed_by;
  end if;
  if new.confirmed then new.tentative := false; end if;
  if tg_op = 'INSERT' and new.requested_by is null then new.requested_by := auth.uid(); end if;
  new.updated_at := now();
  new.updated_by := auth.uid();
  return new;
end $function$;

-- 8. A run size on the board can be deleted in Mix Maker like any other (it comes off the board with it).
create or replace function mixmaker.delete_base_size(p_mix uuid, p_keep uuid) returns void
language plpgsql security definer set search_path to '' as $function$
declare m mixmaker.mixes; k mixmaker.mix_sizes; kk text; ok0 text;
begin
  if not mixmaker.has_access() or not mixmaker.can_approve('first') then
    raise exception 'Your sign-in is not set up to delete this run size.' using errcode = 'P0001';
  end if;
  select * into m from mixmaker.mixes where id = p_mix for update;
  if not found then raise exception 'That mix could not be found. Reload the page.' using errcode = 'P0001'; end if;
  select * into k from mixmaker.mix_sizes where id = p_keep and mix_id = p_mix;
  if not found or abs(k.yards - m.default_yards) < 0.005 then
    raise exception 'A mix needs at least one run size. Add another run size before deleting this one.' using errcode = 'P0001';
  end if;
  if m.status in ('pending', 'active') and k.confirmed_at is null then
    raise exception 'Confirm another run size first: an approved mix needs at least one approved run size.' using errcode = 'P0001';
  end if;
  kk := (round(k.yards, 2)::float8)::text;
  ok0 := (round(m.default_yards, 2)::float8)::text || 'x';
  perform set_config('mixmaker.approving', '1', true);
  update mixmaker.mix_ingredients mi set
    loss_factor = case when coalesce(mi.by_size -> kk ->> 'f', '') <> '' then (mi.by_size -> kk ->> 'f')::numeric else mi.loss_factor end,
    amount = case when coalesce(mi.by_size -> kk ->> 'a', '') <> '' then (mi.by_size -> kk ->> 'a')::numeric else mi.amount end,
    by_size = (coalesce(mi.by_size, '{}'::jsonb) - kk)
      || case when coalesce(mi.by_size -> kk ->> 'f', '') <> ''
              then jsonb_build_object('base', case when (mi.by_size -> kk) ? 'h'
                     then jsonb_build_object('h', mi.by_size -> kk -> 'h', 'w', coalesce(mi.by_size -> kk ->> 'w', ''))
                     else jsonb_build_object('h', 1) end)
              else '{}'::jsonb end,
    packs = coalesce((select jsonb_object_agg(e.key, e.value) from jsonb_each(coalesce(mi.packs, '{}'::jsonb)) e where left(e.key, length(ok0)) <> ok0), '{}'::jsonb)
  where mi.mix_id = p_mix;
  delete from mixmaker.mix_sizes z where z.mix_id = p_mix and abs(z.yards - m.default_yards) < 0.005;
  update mixmaker.mixes set default_yards = k.yards, batches = coalesce(k.batches, batches) where id = p_mix;
  perform set_config('mixmaker.approving', '', true);
end;
$function$;

-- 9. Every run size onto the board now.
select mixmaker.sync_board(id) from mixmaker.mixes;

-- 10. The production manager approves from the Mix Board (added later the same day).
-- mix_products.mm_mix_status carries the mix's own status (set in mix_products_guard beside mm_made), so the board can
-- tell a recipe waiting for the second approval from a run size waiting on its own. mix_blocks_guard refuses to
-- confirm a job whose run size is still waiting. Both guards were changed in place; see the live functions.
alter table public.mix_products add column if not exists mm_mix_status text;

create or replace function mixmaker.board_approve(p_kind text, p_id uuid) returns text
language plpgsql security definer set search_path = '' as $$
declare v_mix uuid; v_sig text; v_status text;
begin
  -- the Mix Board's production manager need not have Mix Maker itself: the second approval right is what counts
  if not mixmaker.can_approve('second') then
    raise exception 'Your sign-in is not set up to give this approval. An admin can add you in Mix Maker, on the Settings tab.' using errcode = 'P0001';
  end if;
  if p_kind = 'mix' then
    v_mix := p_id;
    perform mixmaker.approve_mix(p_id, 'second', '[]'::jsonb, false);
  elsif p_kind = 'size' then
    select z.mix_id, coalesce(z.board_sheet ->> 'sig', '') into v_mix, v_sig from mixmaker.mix_sizes z where z.id = p_id;
    if v_mix is null then raise exception 'That run size could not be found. Reload the page.' using errcode = 'P0001'; end if;
    if v_sig = '' then raise exception 'Open this mix in Mix Maker once, then approve it here.' using errcode = 'P0001'; end if;
    perform mixmaker.confirm_mix_size(p_id, v_sig, 'second');
    update mixmaker.mix_sizes set board_sheet = board_sheet || '{"needsSize": false}'::jsonb where id = p_id;
  else
    raise exception 'Unknown approval.' using errcode = 'P0001';
  end if;
  select m.status into v_status from mixmaker.mixes m where m.id = v_mix;
  update mixmaker.mix_sizes z set board_state = 'approved'
   where z.mix_id = v_mix and z.board_state = 'needs_mike' and v_status = 'active'
     and not coalesce((z.board_sheet ->> 'needsSize')::boolean, false);
  return v_status;
end; $$;
revoke all on function mixmaker.board_approve(text, uuid) from public, anon;
grant execute on function mixmaker.board_approve(text, uuid) to authenticated;

create or replace function mixmaker.board_send_back(p_mix uuid, p_note text) returns void
language plpgsql security definer set search_path = '' as $$
begin
  if not mixmaker.can_approve('second') then
    raise exception 'Your sign-in is not set up to send a mix back. An admin can add you in Mix Maker, on the Settings tab.' using errcode = 'P0001';
  end if;
  perform mixmaker.send_back_mix(p_mix, p_note);
end; $$;
revoke all on function mixmaker.board_send_back(uuid, text) from public, anon;
grant execute on function mixmaker.board_send_back(uuid, text) to authenticated;
