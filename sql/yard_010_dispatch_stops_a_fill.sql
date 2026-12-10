-- Rexius Production — Retail Yard (2026-12-10).
-- "That's enough" from Bulk Dispatch. A fill order stays open until the bin reaches the fill
-- level, but some products come in set batches (a custom mix), so the bin never gets there.
-- Jeff could already stop a fill in Retail Yard; Kevin's hauling account could not. This does
-- the same thing for both: the order becomes a plain one for what has been hauled or booked,
-- and closes as soon as those loads are confirmed delivered.

create or replace function yard.request_enough(p_id uuid)
returns yard.backfill_requests language plpgsql security definer set search_path to 'yard' as $function$
declare r backfill_requests;
begin
  if coalesce(app_role(), '') not in ('admin', 'inventory', 'hauling') then
    raise exception 'Your account can''t change product orders' using errcode = '42501';
  end if;
  select * into r from backfill_requests where id = p_id for update;
  if not found then
    raise exception 'That order was not found' using errcode = '22023';
  end if;
  if app_role() = 'hauling' and r.method <> 'bulk' then
    raise exception 'Slinger orders are managed by the yard' using errcode = '42501';
  end if;
  if r.status in ('cancelled', 'delivered') or r.goal <> 'fill' then return r; end if;
  if not exists (select 1 from hauls where request_id = p_id and status <> 'cancelled') then
    raise exception 'Nothing has been hauled or booked for this order yet. Delete it instead.' using errcode = '22023';
  end if;
  update backfill_requests set goal = 'load' where id = p_id;   -- the goal trigger works out the new status
  select * into r from backfill_requests where id = p_id;
  return r;
end $function$;

revoke all on function yard.request_enough(uuid) from public, anon;
grant execute on function yard.request_enough(uuid) to authenticated;
