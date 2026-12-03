-- Dept 14 (Specialty) — reserve stock for an open order (2026-12-03).
-- Each order line can have part or all of its quantity set aside from what is on hand. Nothing leaves
-- inventory until the order is completed; the number only says "this much of the stock is spoken for".
-- replace_order_lines keeps a line's assignment when the caller does not send one (the sales page
-- edits orders without knowing about assignments), capped at the line's new quantity.

alter table dept14.order_lines
  add column if not exists assigned_qty numeric not null default 0;

do $$ begin
  if not exists (select 1 from pg_constraint where conname = 'order_lines_assigned_ok') then
    alter table dept14.order_lines
      add constraint order_lines_assigned_ok check (assigned_qty >= 0 and assigned_qty <= qty);
  end if;
end $$;

create or replace function dept14.replace_order_lines(p_order uuid, p_lines jsonb)
returns void language plpgsql set search_path to '' as $function$
declare v_old jsonb;
begin
  select coalesce(jsonb_agg(jsonb_build_object('item_id', item_id, 'bin_id', bin_id, 'custom_name', custom_name,
                                               'custom_size_ft', custom_size_ft, 'assigned_qty', assigned_qty)), '[]')
    into v_old from dept14.order_lines where order_id = p_order and assigned_qty > 0;
  delete from dept14.order_lines where order_id = p_order;
  insert into dept14.order_lines (order_id, item_id, bin_id, custom_name, custom_size_ft, load_type, qty, assigned_qty)
  select p_order, x.item_id, x.bin_id, x.custom_name, x.custom_size_ft, x.load_type, x.qty,
         greatest(0, least(x.qty, coalesce(x.assigned,
           (select sum((o ->> 'assigned_qty')::numeric) from jsonb_array_elements(v_old) o
             where nullif(o ->> 'item_id', '')::uuid is not distinct from x.item_id
               and nullif(o ->> 'bin_id', '')::uuid is not distinct from x.bin_id
               and nullif(o ->> 'custom_name', '') is not distinct from x.custom_name
               and nullif(o ->> 'custom_size_ft', '')::numeric is not distinct from x.custom_size_ft), 0)))
    from (select nullif(l ->> 'item_id', '')::uuid as item_id, nullif(l ->> 'bin_id', '')::uuid as bin_id,
                 nullif(l ->> 'custom_name', '') as custom_name, nullif(l ->> 'custom_size_ft', '')::numeric as custom_size_ft,
                 nullif(l ->> 'load_type', '') as load_type, (l ->> 'qty')::numeric as qty,
                 nullif(l ->> 'assigned_qty', '')::numeric as assigned
            from jsonb_array_elements(coalesce(p_lines, '[]')) l) x;
end $function$;
