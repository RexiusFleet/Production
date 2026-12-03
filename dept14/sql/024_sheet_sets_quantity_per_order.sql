-- Dept 14 (Specialty) — the production sheet can say exactly how much of a run goes to each order (2026-12-03).
-- An "out" line may carry order_qty: {"<order id>": quantity}. An order listed there gets at most that much
-- (never more than it still needs or than was made). Orders in order_ids with no quantity are still filled
-- automatically, in the order picked. The rest goes into inventory.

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
  v_first uuid;
  v_o     text;
  v_ol    uuid;
  v_rem   numeric;
  v_give  numeric;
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

    -- made for open orders? fill them in the order the crew picked: each gets what it still needs of this
    -- product before the next gets any; whatever is left goes into inventory, unassigned
    v_first := null;
    if v_line ->> 'direction' = 'out' then
      v_rem := (v_line ->> 'qty')::numeric;
      for v_o in select x from jsonb_array_elements_text(
                   case when jsonb_typeof(v_line -> 'order_ids') = 'array' then v_line -> 'order_ids'
                        when nullif(v_line ->> 'order_id', '') is not null then jsonb_build_array(v_line ->> 'order_id')
                        else '[]'::jsonb end) x loop
        v_oid := v_o::uuid;
        select customer into v_cust from dept14.orders where id = v_oid and line = 'biochar' and not completed;
        if not found then raise exception 'One of those orders is no longer open. Reload the sheet and pick again'; end if;
        exit when v_rem <= 0;
        v_ol := null;
        select x.id, least(v_rem, x.qty - x.assigned_qty,
                           greatest(coalesce(nullif(v_line -> 'order_qty' ->> v_o, '')::numeric, v_rem), 0))
          into v_ol, v_give from dept14.order_lines x
         where x.order_id = v_oid and x.item_id = (v_line ->> 'item_id')::uuid
           and x.custom_size_ft is not distinct from nullif(v_line ->> 'custom_size_ft','')::numeric
           and nullif(x.custom_name, '') is not distinct from nullif(trim(v_line ->> 'custom_name'), '')
           and x.assigned_qty < x.qty
         order by x.id limit 1;
        if v_ol is not null and v_give > 0 then
          update dept14.order_lines set assigned_qty = assigned_qty + v_give where id = v_ol;
          v_rem := v_rem - v_give;
          if v_first is null then v_first := v_oid; end if;
          if not (v_cust = any(v_refs)) then v_refs := v_refs || v_cust; end if;
        end if;
      end loop;
    end if;
    v_oid := v_first;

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
