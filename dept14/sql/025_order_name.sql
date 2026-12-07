-- Dept 14 (Specialty) — biochar orders get an order name (2026-12-07).
-- The sale form has an "Order name" box under Customer (the job or end customer the order is for).
-- form_options('biochar') hands it to the production sheet as "name", shown next to the customer.

alter table dept14.orders add column if not exists order_name text;
alter table dept14.orders drop constraint if exists orders_order_name_len;
alter table dept14.orders add constraint orders_order_name_len check (order_name is null or length(order_name) <= 80);

create or replace function dept14.form_options(p_line text default 'biochar')
returns jsonb language sql stable security definer set search_path to '' as $function$
  select case when p_line = 'orchid' then jsonb_build_object(
    'employees', coalesce((select jsonb_agg(jsonb_build_object('id', id, 'name', name) order by name)
                           from dept14.employees where active and on_dryer_sheet), '[]'),
    'products',  coalesce((select jsonb_agg(jsonb_build_object('id', id, 'name', name) order by sort)
                           from dept14.bins where active and dryer_input), '[]'),
    'bins',      coalesce((select jsonb_agg(jsonb_build_object('id', id, 'name', name) order by sort)
                           from dept14.bins where active and kind = 'dried'), '[]'))
  else jsonb_build_object(
    'employees', coalesce((select jsonb_agg(jsonb_build_object('id', id, 'name', name) order by name)
                           from dept14.employees where active and on_biochar_sheet), '[]'),
    'items',     coalesce((select jsonb_agg(jsonb_build_object('id', id, 'code', code, 'kind', kind, 'blend', blend,
                             'name', name, 'unit', unit, 'is_custom', is_custom) order by sort)
                           from dept14.items where active and line = 'biochar'), '[]'),
    'tote_sizes', coalesce((select value from dept14.settings where key = 'tote_sizes'), '[]'),
    'orders',    coalesce((select jsonb_agg(jsonb_build_object('id', o.id, 'customer', o.customer, 'name', o.order_name, 'date', o.order_date,
                             'lines', coalesce((select jsonb_agg(jsonb_build_object('item_id', l.item_id, 'custom_name', l.custom_name,
                                        'custom_size_ft', l.custom_size_ft, 'qty', l.qty, 'assigned', l.assigned_qty))
                                        from dept14.order_lines l where l.order_id = o.id and l.item_id is not null), '[]'))
                             order by o.order_date, o.created_at)
                           from dept14.orders o where o.line = 'biochar' and not o.completed), '[]'))
  end;
$function$;
