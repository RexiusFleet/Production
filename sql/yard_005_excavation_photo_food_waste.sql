-- Rexius Production — Retail Yard, Yard Debris side (2026-12-02).
-- 1. Excavation takes a photo, like the other piles. It is never ground, so its photo stays until a newer
--    one is added: adding a photo to a pile that isn't part of grinding retires that pile's earlier photo.
-- 2. New pile: Food Waste, top right of the Yard Debris map (above Excavation). Intake adds, hauled away.
--    No capacity set (volume only) and no Shopify tip fee linked to it.

update yard.bins set photo_until_grind = true where code = 'EXC';

create or replace function yard.trg_pile_photo_insert()
returns trigger language plpgsql security definer set search_path to 'yard' as $function$
declare v_role text;
begin
  select debris_role into v_role from bins where id = new.bin_id and photo_until_grind;
  if not found then
    raise exception 'That pile doesn''t take photos' using errcode = '22023';
  end if;
  if new.path !~ ('^' || new.bin_id::text || '/[0-9a-f-]{36}\.jpg$') then
    raise exception 'Invalid photo path' using errcode = '22023';
  end if;
  if new.taken_at > now() + interval '1 day' or new.taken_at < now() - interval '366 days' then
    raise exception 'The photo date is out of range' using errcode = '22023';
  end if;
  new.uploaded_at := now(); new.uploaded_by := auth.uid(); new.uploaded_by_name := actor_name();
  new.cleared_at := null; new.cleared_by_event := null;
  -- Piles that are never ground have no grind to clear their photo, so a new photo replaces the old one.
  if v_role is distinct from 'grind' and v_role is distinct from 'ground' then
    update pile_photos set cleared_at = now() where bin_id = new.bin_id and cleared_at is null;
  end if;
  return new;
end $function$;

insert into yard.products (name) values ('Food Waste') on conflict (name) do nothing;

insert into yard.bins (code, product_id, capacity_yd, reorder_yd, sort, active, map_x, map_y, map_w, map_h,
                       site, debris_role, display_unit, no_capacity, photo_until_grind, hide_volume)
select 'FOOD', p.id, 0, 0, 105, true, 8, 1, 3, 5, 'debris', 'dump', 'yd3', true, false, false
  from yard.products p where p.name = 'Food Waste'
on conflict (code) do nothing;
