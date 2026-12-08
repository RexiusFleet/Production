-- Mix Maker: every mix is approved twice, first by Dan and then by Mike.
--   draft -> (first approval) -> pending -> (second approval) -> active (shown as Approved)
-- A mix can only become pending or active through approve_mix(). Changing its recipe, mix
-- size, loss factor, organic choice or production choice after an approval sends it back to
-- draft. Orders carry their own two approvals for sizes that leave partial packages the mix
-- was not approved with.

alter table mixmaker.mixes drop constraint if exists mixes_status_check;
alter table mixmaker.mixes add constraint mixes_status_check check (status = any (array['draft','pending','active','archived']));
alter table mixmaker.mixes
  add column if not exists first_approved_at timestamptz, add column if not exists first_approved_by uuid,
  add column if not exists second_approved_at timestamptz, add column if not exists second_approved_by uuid,
  add column if not exists approved_partials jsonb not null default '[]'::jsonb,
  add column if not exists sent_back_note text not null default '';
-- Mixes that were already approved keep their approval.
update mixmaker.mixes set first_approved_at = coalesce(first_approved_at, updated_at), second_approved_at = coalesce(second_approved_at, updated_at)
 where status = 'active';

alter table mixmaker.orders
  add column if not exists first_approved_at timestamptz, add column if not exists first_approved_by uuid,
  add column if not exists second_approved_at timestamptz, add column if not exists second_approved_by uuid,
  add column if not exists approval_sig text not null default '';

-- Who may give each approval. Hub admins may give either.
create table if not exists mixmaker.approvers (
  user_id uuid not null, step text not null check (step in ('first','second')),
  added_at timestamptz not null default now(), primary key (user_id, step));
alter table mixmaker.approvers enable row level security;
drop policy if exists approvers_read on mixmaker.approvers;
create policy approvers_read on mixmaker.approvers for select using ((select mixmaker.has_access()));
drop policy if exists approvers_write on mixmaker.approvers;
create policy approvers_write on mixmaker.approvers for all using ((select core.is_admin())) with check ((select core.is_admin()));
grant select, insert, delete on mixmaker.approvers to authenticated;

create or replace function mixmaker.can_approve(p_step text) returns boolean
 language sql stable security definer set search_path to '' as $$
  select exists (select 1 from core.people p where p.user_id = auth.uid() and p.is_admin)
      or exists (select 1 from mixmaker.approvers a where a.user_id = auth.uid() and a.step = p_step);
$$;
create or replace function mixmaker.my_approvals() returns jsonb
 language sql stable set search_path to '' as $$
  select jsonb_build_object('first', mixmaker.can_approve('first'), 'second', mixmaker.can_approve('second'));
$$;

create or replace function mixmaker.mixes_guard() returns trigger language plpgsql set search_path to '' as $$
declare via_rpc boolean := coalesce(current_setting('mixmaker.approving', true), '') = '1';
begin
  if tg_op = 'INSERT' then
    if new.status in ('pending', 'active') and not via_rpc then new.status := 'draft'; end if;
    return new;
  end if;
  if new.status is distinct from old.status and not via_rpc then
    if new.status = 'pending' or (new.status = 'active' and not (old.status = 'archived' and old.second_approved_at is not null)) then
      raise exception 'A mix is approved with the approve buttons on its page, first by Dan and then by Mike.' using errcode = 'P0001';
    end if;
  end if;
  -- a change to what gets mixed undoes the approvals
  if not via_rpc and new.status in ('pending', 'active') and old.status in ('pending', 'active')
     and (new.multiplier is distinct from old.multiplier or new.default_yards is distinct from old.default_yards
          or new.organic_status is distinct from old.organic_status or new.processing is distinct from old.processing) then
    new.status := 'draft';
  end if;
  if new.status = 'draft' and old.status <> 'draft' then
    new.first_approved_at := null; new.first_approved_by := null; new.second_approved_at := null; new.second_approved_by := null;
    new.approved_partials := '[]'::jsonb;
  end if;
  return new;
end;
$$;
drop trigger if exists mixes_guard on mixmaker.mixes;
create trigger mixes_guard before insert or update on mixmaker.mixes for each row execute function mixmaker.mixes_guard();

create or replace function mixmaker.approve_mix(p_mix uuid, p_step text, p_partials jsonb default '[]'::jsonb) returns text
 language plpgsql set search_path to '' as $$
declare m mixmaker.mixes;
begin
  select * into m from mixmaker.mixes where id = p_mix for update;
  if not found then raise exception 'That mix could not be found.' using errcode = 'P0001'; end if;
  if p_step not in ('first', 'second') or not mixmaker.can_approve(p_step) then
    raise exception 'Your sign-in is not set up to give this approval. An admin can add you on the Settings tab.' using errcode = 'P0001';
  end if;
  perform set_config('mixmaker.approving', '1', true);
  if p_step = 'first' then
    if m.status <> 'draft' then raise exception 'This mix is not a draft any more. Reload the page.' using errcode = 'P0001'; end if;
    update mixmaker.mixes set status = 'pending', first_approved_at = now(), first_approved_by = auth.uid(),
           second_approved_at = null, second_approved_by = null, sent_back_note = '',
           approved_partials = case when jsonb_typeof(p_partials) = 'array' then p_partials else '[]'::jsonb end
     where id = p_mix;
  else
    if m.status <> 'pending' then raise exception 'This mix is not waiting for the second approval. Reload the page.' using errcode = 'P0001'; end if;
    update mixmaker.mixes set status = 'active', second_approved_at = now(), second_approved_by = auth.uid() where id = p_mix;
  end if;
  perform set_config('mixmaker.approving', '', true);
  return (select status from mixmaker.mixes where id = p_mix);
end;
$$;

create or replace function mixmaker.send_back_mix(p_mix uuid, p_note text) returns void
 language plpgsql set search_path to '' as $$
begin
  if not (mixmaker.can_approve('first') or mixmaker.can_approve('second')) then
    raise exception 'Your sign-in is not set up to send a mix back.' using errcode = 'P0001';
  end if;
  update mixmaker.mixes set status = 'draft', sent_back_note = left(btrim(coalesce(p_note, '')), 500)
   where id = p_mix and status in ('pending', 'active');
  if not found then raise exception 'This mix is not waiting for approval. Reload the page.' using errcode = 'P0001'; end if;
end;
$$;

-- An order: both approvals are recorded against what was on the sheet (p_sig). The page asks
-- for them only when the order's size leaves partial packages the mix was not approved with.
create or replace function mixmaker.approve_order(p_order uuid, p_step text, p_sig text) returns void
 language plpgsql set search_path to '' as $$
declare o mixmaker.orders;
begin
  select * into o from mixmaker.orders where id = p_order for update;
  if not found or o.status <> 'draft' then raise exception 'That order is not a draft. Reload the page.' using errcode = 'P0001'; end if;
  if p_step not in ('first', 'second') or not mixmaker.can_approve(p_step) then
    raise exception 'Your sign-in is not set up to give this approval. An admin can add you on the Settings tab.' using errcode = 'P0001';
  end if;
  if p_step = 'first' then
    update mixmaker.orders set first_approved_at = now(), first_approved_by = auth.uid(), second_approved_at = null, second_approved_by = null,
           approval_sig = coalesce(p_sig, '') where id = p_order;
  else
    if o.first_approved_at is null or o.approval_sig is distinct from coalesce(p_sig, '') then
      raise exception 'This order changed since the first approval. It needs the first approval again.' using errcode = 'P0001';
    end if;
    update mixmaker.orders set second_approved_at = now(), second_approved_by = auth.uid() where id = p_order;
  end if;
end;
$$;

-- Saving the recipe lines: if they really changed on a mix that is waiting or approved, it goes back to draft.
create or replace function mixmaker.save_mix_lines(p_mix uuid, p_lines jsonb)
 returns integer language plpgsql set search_path to '' as $function$
declare n int; was text; now_sig text;
begin
  if not exists (select 1 from mixmaker.mixes m where m.id = p_mix) then
    raise exception 'That mix could not be found.' using errcode = 'P0001';
  end if;
  select coalesce(string_agg(concat_ws('|', product_id, fert_item_id, lower(fert_name), lower(supplier), round_mode, amount::float8, use_large), ';' order by sort, id), '')
    into was from mixmaker.mix_ingredients where mix_id = p_mix;
  delete from mixmaker.mix_ingredients where mix_id = p_mix;
  insert into mixmaker.mix_ingredients (mix_id, product_id, fert_item_id, fert_name, supplier, round_mode, cost_overrides, amount, use_large, sort)
  select p_mix,
         case when t.l ->> 'ref' like 'p:%' then substr(t.l ->> 'ref', 3)::uuid end,
         case when t.l ->> 'ref' like 'f:%' then substr(t.l ->> 'ref', 3)::uuid end,
         case when t.l ->> 'ref' like 'n:%' then btrim(t.l ->> 'name') end,
         case when t.l ->> 'ref' like 'n:%' then left(btrim(coalesce(t.l ->> 'supplier', '')), 80) else '' end,
         case when t.l ->> 'ref' like 'n:%' and t.l ->> 'round' in ('down', 'up') then t.l ->> 'round' else 'nearest' end,
         case when jsonb_typeof(t.l -> 'costs') = 'object' then t.l -> 'costs' else '{}'::jsonb end,
         nullif(btrim(coalesce(t.l ->> 'amount', '')), '')::numeric, coalesce((t.l ->> 'use_large')::boolean, true), (t.ord * 10)::int
  from jsonb_array_elements(coalesce(p_lines, '[]'::jsonb)) with ordinality as t(l, ord)
  where t.l ->> 'ref' like 'p:%' or t.l ->> 'ref' like 'f:%'
     or (t.l ->> 'ref' like 'n:%' and btrim(coalesce(t.l ->> 'name', '')) <> '');
  get diagnostics n = row_count;
  select coalesce(string_agg(concat_ws('|', product_id, fert_item_id, lower(fert_name), lower(supplier), round_mode, amount::float8, use_large), ';' order by sort, id), '')
    into now_sig from mixmaker.mix_ingredients where mix_id = p_mix;
  if now_sig is distinct from was then
    update mixmaker.mixes set status = 'draft' where id = p_mix and status in ('pending', 'active');
  end if;
  return n;
end;
$function$;

grant execute on function mixmaker.can_approve(text), mixmaker.my_approvals(), mixmaker.approve_mix(uuid, text, jsonb),
  mixmaker.send_back_mix(uuid, text), mixmaker.approve_order(uuid, text, text), mixmaker.save_mix_lines(uuid, jsonb) to authenticated;
