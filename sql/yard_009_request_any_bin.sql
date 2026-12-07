-- Retail Yard — a product kept in more than one bin is ordered as the product, not as one bin. (2026-12-07)
-- Jeff orders the product; which bin each load goes into is settled per load: Bulk Dispatch suggests it from the
-- truck's load size, Kevin can change it when he books, and Jeff can move a load to the other bin until it arrives.

-- 1. The feed Bulk Dispatch reads: every bin the product sits in, and the bin each booked load is headed for.
create or replace view yard.dispatch_requests as
 SELECT r.id,
    r.created_at,
    r.status,
    r.priority,
    r.needed_by,
    r.notes,
    r.created_by_name AS requested_by,
    r.qty_yd,
    r.volume_by_dispatch,
    r.product_id,
    p.name AS product,
    ( SELECT array_agg(DISTINCT n.n) AS array_agg
           FROM unnest((ARRAY[p.name, c.name] || COALESCE(c.aliases, '{}'::text[]))) n(n)
          WHERE (n.n IS NOT NULL)) AS product_names,
    c.id AS catalog_product_id,
    r.bin_id,
    b.code AS bin,
    NULLIF(b.capacity_yd, (0)::numeric) AS bin_capacity_yd,
    oh.on_hand_yd AS bin_on_hand_yd,
    COALESCE(h.hauls, '[]'::jsonb) AS hauls,
    r.goal,
    yard.fill_target_pct() AS fill_pct,
    COALESCE(( SELECT jsonb_agg(jsonb_build_object('id', pb.id, 'code', pb.code, 'capacity_yd', NULLIF(pb.capacity_yd, 0),
                                                   'on_hand_yd', GREATEST(COALESCE(po.on_hand_yd, 0), 0)) ORDER BY pb.sort, pb.code)
           FROM yard.bins pb LEFT JOIN yard.bin_on_hand po ON po.bin_id = pb.id
          WHERE pb.product_id = r.product_id AND pb.active AND pb.site = 'retail'), '[]'::jsonb) AS bins
   FROM (((((yard.backfill_requests r
     LEFT JOIN yard.products p ON ((p.id = r.product_id)))
     LEFT JOIN yard.bins b ON ((b.id = r.bin_id)))
     LEFT JOIN yard.bin_on_hand oh ON ((oh.bin_id = r.bin_id)))
     LEFT JOIN LATERAL ( SELECT c_1.id,
            c_1.name,
            c_1.aliases
           FROM core.products c_1
          WHERE ((core.norm_name(c_1.name) = core.norm_name(p.name)) OR (core.norm_name(p.name) IN ( SELECT core.norm_name(a.a) AS norm_name
                   FROM unnest(c_1.aliases) a(a))))
          ORDER BY (core.norm_name(c_1.name) = core.norm_name(p.name)) DESC
         LIMIT 1) c ON (true))
     LEFT JOIN LATERAL ( SELECT jsonb_agg(jsonb_build_object('id', x.id, 'truck_no', x.truck_no, 'volume_yd', x.volume_yd, 'haul_on', x.haul_on, 'status', x.status, 'bin_id', x.bin_id) ORDER BY x.haul_on, x.created_at) AS hauls
           FROM yard.hauls x
          WHERE ((x.request_id = r.id) AND (x.status <> 'cancelled'::text))) h ON (true))
  WHERE ((r.method = 'bulk'::text) AND ((r.status <> ALL (ARRAY['delivered'::text, 'cancelled'::text])) OR (r.created_at > (now() - '45 days'::interval))));

-- 2. "Fill it" is measured across every bin the product sits in.
create or replace function yard.request_status_now(rid uuid, p_goal text default null::text)
 returns text language plpgsql stable security definer set search_path to 'yard' as $function$
declare
  r backfill_requests;
  v_delivered numeric; v_active int; v_sched int; v_enroute int;
  cap numeric; oh numeric;
begin
  select * into r from backfill_requests where id = rid;
  if not found then return null; end if;
  if r.status = 'cancelled' then return 'cancelled'; end if;

  select coalesce(sum(volume_yd) filter (where status = 'delivered'), 0),
         count(*) filter (where status in ('en_route','delivered')),
         count(*) filter (where status = 'scheduled'),
         count(*) filter (where status = 'en_route')
    into v_delivered, v_active, v_sched, v_enroute
    from hauls where request_id = rid;

  if coalesce(p_goal, r.goal) = 'fill' then
    select sum(b.capacity_yd), sum(greatest(coalesce(o.on_hand_yd, 0), 0)) into cap, oh
      from bins b left join bin_on_hand o on o.bin_id = b.id
     where b.active and (b.id = r.bin_id or (r.product_id is not null and b.product_id = r.product_id and b.site = 'retail'));
    if coalesce(cap, 0) > 0 then
      -- done once the product's bins are at the fill level and no truck is still on its way
      return case when oh >= cap * fill_target_pct() and v_delivered > 0
                       and v_sched = 0 and v_enroute = 0 then 'delivered'
                  when v_active > 0 then 'in_progress'
                  when v_sched > 0 then 'scheduled'
                  else 'requested' end;
    end if;
  end if;

  return case when v_delivered >= r.qty_yd then 'delivered'
              when v_active > 0 then 'in_progress'
              when v_sched > 0 then 'scheduled'
              else 'requested' end;
end $function$;

-- 3. A booked load can be pointed at another bin of the same product until it has arrived.
create or replace function yard.trg_haul_bin_change() returns trigger
language plpgsql set search_path to 'yard' as $function$
begin
  if new.bin_id is distinct from old.bin_id then
    if old.status = 'delivered' and new.status = 'delivered' then
      raise exception 'This load has already arrived. Undo the delivery before changing its bin.' using errcode = '22023';
    end if;
    if not exists (select 1 from bins where id = new.bin_id and active and product_id is not distinct from new.product_id) then
      raise exception 'That bin does not hold this product' using errcode = '22023';
    end if;
  end if;
  return new;
end $function$;
create or replace trigger haul_bin_change before update of bin_id on yard.hauls for each row execute function yard.trg_haul_bin_change();
