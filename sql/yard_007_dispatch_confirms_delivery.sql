-- Rexius Production — Retail Yard (2026-12-02).
-- Kevin's deliveries are confirmed from Bulk Dispatch, not from the Retail Yard app: a hauling
-- account may now mark its bulk hauls delivered (and undo that). Nothing else in the guard changed.

create or replace function yard.guard_client_update()
returns trigger language plpgsql set search_path to 'yard' as $function$
begin
  if current_user <> 'authenticated' then return new; end if;

  if tg_table_name = 'bins' then
    -- Hauling (Kevin) may change capacity only.
    if app_role() = 'hauling'
       and row(new.code, new.product_id, new.reorder_yd, new.sort, new.active, new.notes,
               new.map_x, new.map_y, new.map_w, new.map_h)
           is distinct from
           row(old.code, old.product_id, old.reorder_yd, old.sort, old.active, old.notes,
               old.map_x, old.map_y, old.map_w, old.map_h) then
      raise exception 'Hauling accounts can only change bin capacity' using errcode = '42501';
    end if;

  elsif tg_table_name = 'internal_orders' then
    -- A saved draw can only be undone (pulled → cancelled).
    if new.status is distinct from old.status and not (old.status = 'pulled' and new.status = 'cancelled') then
      raise exception 'A saved order can only be undone' using errcode = '22023';
    end if;

  elsif tg_table_name = 'shopify_order_lines' then
    if old.status = 'pulled' and row(new.product_id, new.bin_id, new.yd_each, new.qty_yd)
                                 is distinct from row(old.product_id, old.bin_id, old.yd_each, old.qty_yd) then
      raise exception 'A drawn Shopify line can''t be edited. Reverse it first.' using errcode = '22023';
    end if;
    if new.status is distinct from old.status and not (
         (old.status = 'unmapped' and new.status in ('pulled','ignored')) or
         (old.status = 'pulled'   and new.status = 'ignored')) then
      raise exception 'That status change is not allowed' using errcode = '22023';
    end if;

  elsif tg_table_name = 'backfill_requests' then
    if new.status is distinct from old.status and not (new.status = 'cancelled' and old.status <> 'delivered') then
      raise exception 'A product order can only be cancelled here' using errcode = '22023';
    end if;

  elsif tg_table_name = 'hauls' then
    -- Kevin confirms (or undoes) his own deliveries from Bulk Dispatch; that is what adds the
    -- product to the bin. (Hauling accounts can only touch bulk hauls: see the edit_hauls policy.)
    if new.status is distinct from old.status and not (
         (old.status = 'scheduled' and new.status in ('en_route','delivered','cancelled')) or
         (old.status = 'en_route'  and new.status in ('delivered','cancelled')) or
         (old.status = 'delivered' and new.status = 'scheduled')) then
      raise exception 'That haul status change is not allowed' using errcode = '22023';
    end if;

  elsif tg_table_name = 'debris_events' then
    -- scheduled removal → done (confirmed) or cancelled; anything done → cancelled (undo).
    if new.status is distinct from old.status and not (
         (old.status = 'scheduled' and new.status in ('done','cancelled')) or
         (old.status = 'done'      and new.status = 'cancelled')) then
      raise exception 'That change is not allowed' using errcode = '22023';
    end if;
  end if;
  return new;
end $function$;
