-- Dept 14 (Specialty) — the biochar production sheet assigns what it made to an open order (2026-12-03).
--  * form_options('biochar') also returns the open biochar orders (customer, date, lines with qty and
--    what is already assigned), so the sheet can offer them. The sheet has no sign-in: this makes open
--    customers' names and quantities visible to anyone who has the sheet link (decided 2026-12-03).
--  * A sheet's "out" lines may carry order_id. That much is counted against the order line for the same
--    product (assigned_qty, capped at the line's quantity); anything over stays in inventory, unassigned.
--    A line with no order goes into inventory, for the manager to assign from the Sales log.
--  * Sheets are never auto-assigned afterwards (orders_applied = true on insert).
--  * run_lines.order_id records which order a line was made for; replace_run_children keeps it.

alter table dept14.run_lines add column if not exists order_id uuid references dept14.orders(id) on delete set null;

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
    'orders',    coalesce((select jsonb_agg(jsonb_build_object('id', o.id, 'customer', o.customer, 'date', o.order_date,
                             'lines', coalesce((select jsonb_agg(jsonb_build_object('item_id', l.item_id, 'custom_name', l.custom_name,
                                        'custom_size_ft', l.custom_size_ft, 'qty', l.qty, 'assigned', l.assigned_qty))
                                        from dept14.order_lines l where l.order_id = o.id and l.item_id is not null), '[]'))
                             order by o.order_date, o.created_at)
                           from dept14.orders o where o.line = 'biochar' and not o.completed), '[]'))
  end;
$function$;

create or replace function dept14.replace_run_children(p_run uuid, p_workers uuid[], p_lines jsonb)
returns void language plpgsql set search_path to '' as $function$
begin
  delete from dept14.run_workers where run_id = p_run;
  insert into dept14.run_workers (run_id, employee_id)
  select p_run, w from unnest(coalesce(p_workers, '{}')) w on conflict do nothing;
  delete from dept14.run_lines where run_id = p_run;
  insert into dept14.run_lines (run_id, direction, item_id, qty, custom_size_ft, custom_name, tote_count, tote_size_yd, order_id)
  select p_run, l ->> 'direction', (l ->> 'item_id')::uuid, (l ->> 'qty')::numeric,
         nullif(l ->> 'custom_size_ft', '')::numeric, nullif(l ->> 'custom_name', ''),
         nullif(l ->> 'tote_count', '')::numeric, nullif(l ->> 'tote_size_yd', '')::numeric,
         (select o.id from dept14.orders o where o.id = nullif(l ->> 'order_id', '')::uuid)
    from jsonb_array_elements(coalesce(p_lines, '[]')) l;
end $function$;

create or replace function dept14.submit_biochar_run(payload jsonb)
returns uuid language plpgsql security definer set search_path to '' as $function$
declare
  v_run   uuid;
  v_job   text := lower(payload ->> 'job_type');
  v_date  date := (payload ->> 'production_date')::date;
  v_hours numeric := (payload ->> 'hours')::numeric;
  v_line  jsonb;
  v_kind  text;
  v_ok    text[];
  v_w     text;
  v_pend  jsonb := coalesce(payload -> 'pending_totes', '[]');
  v_oid   uuid;
  v_cust  text;
  v_refs  text[] := '{}';
  n_in int := 0; n_out int := 0;
begin
  if v_job is null or v_job not in ('wash','sock','bag') then raise exception 'Pick a production type'; end if;
  if v_date is null or v_date > current_date + 1 or v_date < current_date - 120 then
    raise exception 'Production date must be within the last 120 days'; end if;
  if v_hours is null or v_hours <= 0 or v_hours > 24 then raise exception 'Hours must be between 0 and 24'; end if;
  if jsonb_array_length(coalesce(payload -> 'worker_ids', '[]')) = 0 then
    raise exception 'Pick at least one employee'; end if;
  if jsonb_typeof(v_pend) <> 'array' then raise exception 'Bad custom totes'; end if;
  if jsonb_array_length(v_pend) > 0 then
    if v_job <> 'wash' then raise exception 'Custom totes only go on a wash job'; end if;
    if nullif(trim(payload ->> 'notes'), '') is null then raise exception 'Write the custom tote size in Notes'; end if;
    for v_line in select * from jsonb_array_elements(v_pend) loop
      if not exists (select 1 from dept14.items where id = (v_line ->> 'item_id')::uuid and line = 'biochar' and active and kind = 'blend') then
        raise exception 'Unknown product'; end if;
      if coalesce((v_line ->> 'count')::numeric, 0) <= 0 then raise exception 'Enter how many custom totes'; end if;
    end loop;
  end if;

  insert into dept14.production_runs (line, job_type, production_date, hours, boxes, pallets,
                                      order_refs, notes, source, created_by, pending_totes, orders_applied)
  values ('biochar', v_job, v_date, v_hours,
          nullif(payload ->> 'boxes','')::int, nullif(payload ->> 'pallets','')::int,
          coalesce(array(select trim(x) from jsonb_array_elements_text(coalesce(payload -> 'order_refs','[]')) x
                         where trim(x) <> ''), '{}'),
          nullif(trim(payload ->> 'notes'), ''), 'form', auth.uid(),
          (select coalesce(jsonb_agg(jsonb_build_object('item_id', p ->> 'item_id',
                                                        'custom_name', nullif(trim(p ->> 'custom_name'), ''),
                                                        'count', (p ->> 'count')::numeric)), '[]')
             from jsonb_array_elements(v_pend) p),
          true)       -- the sheet says which order it is for; nothing is auto-assigned later
  returning id into v_run;

  for v_w in select jsonb_array_elements_text(payload -> 'worker_ids') loop
    if not exists (select 1 from dept14.employees where id = v_w::uuid and active) then
      raise exception 'Unknown employee'; end if;
    insert into dept14.run_workers (run_id, employee_id) values (v_run, v_w::uuid) on conflict do nothing;
  end loop;

  for v_line in select * from jsonb_array_elements(coalesce(payload -> 'lines', '[]')) loop
    v_kind := null;
    select kind into v_kind from dept14.items
      where id = (v_line ->> 'item_id')::uuid and line = 'biochar' and active;
    if v_kind is null then raise exception 'Unknown product'; end if;
    if coalesce((v_line ->> 'qty')::numeric, 0) <= 0 then raise exception 'Quantities must be more than 0'; end if;

    v_ok := case
      when v_job = 'wash' and v_line ->> 'direction' = 'in'  then array['raw','other']
      when v_job = 'wash' and v_line ->> 'direction' = 'out' then array['blend']
      when v_job in ('sock','bag') and v_line ->> 'direction' = 'in' then array['blend']
      when v_job = 'sock' and v_line ->> 'direction' = 'out' then array['sock']
      when v_job = 'bag'  and v_line ->> 'direction' = 'out' then array['bag']
    end;
    if v_ok is null or not (v_kind = any(v_ok)) then
      raise exception 'That product doesn''t belong on a % job', v_job; end if;

    -- made for an open order? count it against that order's line for this product
    v_oid := case when v_line ->> 'direction' = 'out' then nullif(v_line ->> 'order_id', '')::uuid end;
    if v_oid is not null then
      select customer into v_cust from dept14.orders where id = v_oid and line = 'biochar' and not completed;
      if not found then raise exception 'That order is no longer open. Reload the sheet and pick again'; end if;
      update dept14.order_lines ol
         set assigned_qty = least(ol.qty, ol.assigned_qty + (v_line ->> 'qty')::numeric)
       where ol.id = (select x.id from dept14.order_lines x
                       where x.order_id = v_oid and x.item_id = (v_line ->> 'item_id')::uuid
                         and x.custom_size_ft is not distinct from nullif(v_line ->> 'custom_size_ft','')::numeric
                         and nullif(x.custom_name, '') is not distinct from nullif(trim(v_line ->> 'custom_name'), '')
                       order by (x.assigned_qty < x.qty) desc, x.id limit 1);
      if found then
        if not (v_cust = any(v_refs)) then v_refs := v_refs || v_cust; end if;
      else
        v_oid := null;      -- the order has no line for this product: it goes into inventory
      end if;
    end if;

    insert into dept14.run_lines (run_id, direction, item_id, qty, custom_size_ft, custom_name, tote_count, tote_size_yd, order_id)
    values (v_run, v_line ->> 'direction', (v_line ->> 'item_id')::uuid,
            (v_line ->> 'qty')::numeric, nullif(v_line ->> 'custom_size_ft','')::numeric,
            nullif(trim(v_line ->> 'custom_name'), ''),
            nullif(v_line ->> 'tote_count','')::numeric, nullif(v_line ->> 'tote_size_yd','')::numeric, v_oid);
    if v_kind <> 'other' then
      if v_line ->> 'direction' = 'in' then n_in := n_in + 1; else n_out := n_out + 1; end if;
    end if;
  end loop;

  if n_out = 0 and jsonb_array_length(v_pend) = 0 then raise exception 'Enter what was made'; end if;
  if n_in = 0 then raise exception 'Enter what material was used'; end if;
  if array_length(v_refs, 1) > 0 then
    update dept14.production_runs set order_refs = v_refs where id = v_run;
  end if;
  return v_run;
end $function$;
