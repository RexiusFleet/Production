-- 018 — Dryer log: the size of the totes a run was put into (2, 2.35 or 3 cubic yards).
-- Nullable: runs logged before this, and runs that went to a bin, have no size.
alter table dept14.dryer_runs add column if not exists tote_size_yd numeric;
alter table dept14.dryer_runs drop constraint if exists dryer_runs_tote_size_check;
alter table dept14.dryer_runs add constraint dryer_runs_tote_size_check
  check (tote_size_yd is null or (destination = 'totes' and tote_size_yd in (2, 2.35, 3)));

create or replace function dept14.submit_dryer_run(payload jsonb)
 returns uuid
 language plpgsql
 security definer
 set search_path to ''
as $function$
declare
  v_run   uuid;
  v_date  date    := (payload ->> 'production_date')::date;
  v_in    numeric := (payload ->> 'yards_in')::numeric;
  v_out   numeric := (payload ->> 'yards_out')::numeric;
  v_hours numeric := (payload ->> 'hours')::numeric;
  v_dest  text    := lower(payload ->> 'destination');
  v_prod  uuid    := nullif(payload ->> 'product_id','')::uuid;
  v_bin   uuid    := nullif(payload ->> 'bin_id','')::uuid;
  v_totes numeric := nullif(payload ->> 'totes','')::numeric;
  v_size  numeric := nullif(payload ->> 'tote_size_yd','')::numeric;
  v_w     text;
begin
  if v_date is null or v_date > current_date + 1 or v_date < current_date - 120 then
    raise exception 'Production date must be within the last 120 days'; end if;
  if jsonb_array_length(coalesce(payload -> 'worker_ids', '[]')) = 0 then
    raise exception 'Pick at least one person'; end if;
  if v_prod is null or not exists (select 1 from dept14.bins where id = v_prod and active and dryer_input) then
    raise exception 'Pick what went into the dryer'; end if;
  if v_in is null or v_in <= 0 then raise exception 'Enter the yards that went in'; end if;
  if v_out is null or v_out < 0 then raise exception 'Enter the yards that came out'; end if;
  if v_out > v_in then raise exception 'Yards out can''t be more than yards in'; end if;
  if v_hours is null or v_hours <= 0 or v_hours > 24 then raise exception 'Hours must be between 0 and 24'; end if;
  if v_dest not in ('totes','bin') then raise exception 'Pick totes or bin'; end if;
  if v_dest = 'bin' then
    if v_bin is null or not exists (select 1 from dept14.bins where id = v_bin and active and kind = 'dried') then
      raise exception 'Pick which bin it went to'; end if;
    v_totes := null; v_size := null;
  else
    if v_totes is null or v_totes < 0 then raise exception 'Enter how many totes were made'; end if;
    -- a sheet still open from before the size question sends none: accepted, the size is just blank
    if v_size is not null and v_size not in (2, 2.35, 3) then raise exception 'Pick the tote size'; end if;
    v_bin := null;
  end if;

  insert into dept14.dryer_runs (production_date, product_bin_id, yards_in, yards_out, hours,
                                 destination, bin_id, totes, tote_size_yd, notes, source, created_by)
  values (v_date, v_prod, v_in, v_out, v_hours, v_dest, v_bin, v_totes, v_size,
          nullif(trim(payload ->> 'notes'), ''), 'form', auth.uid())
  returning id into v_run;

  for v_w in select jsonb_array_elements_text(payload -> 'worker_ids') loop
    if not exists (select 1 from dept14.employees where id = v_w::uuid and active) then
      raise exception 'Unknown crew member'; end if;
    insert into dept14.dryer_run_workers (run_id, employee_id) values (v_run, v_w::uuid) on conflict do nothing;
  end loop;
  return v_run;
end $function$;
