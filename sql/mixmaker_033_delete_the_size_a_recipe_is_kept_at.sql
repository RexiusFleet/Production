-- A mix needs at least one run size, and no size is special: the size the recipe is kept at can be
-- deleted when another run size takes its place. That other size's own numbers (its loss factors,
-- doses) become the recipe's, the mix keeps its approval, and the old size goes.
-- On an approved or waiting mix the size that takes over must itself be confirmed.
create or replace function mixmaker.delete_base_size(p_mix uuid, p_keep uuid) returns void
 language plpgsql security definer set search_path to '' as $$
declare m mixmaker.mixes; k mixmaker.mix_sizes; kk text; ok0 text;
begin
  if not mixmaker.has_access() or not mixmaker.can_approve('first') then
    raise exception 'Your sign-in is not set up to delete this run size.' using errcode = 'P0001';
  end if;
  select * into m from mixmaker.mixes where id = p_mix for update;
  if not found then raise exception 'That mix could not be found. Reload the page.' using errcode = 'P0001'; end if;
  select * into k from mixmaker.mix_sizes where id = p_keep and mix_id = p_mix;
  if not found or abs(k.yards - m.default_yards) < 0.005 then
    raise exception 'A mix needs at least one run size. Add another run size before deleting this one.' using errcode = 'P0001';
  end if;
  if m.status in ('pending', 'active') and k.confirmed_at is null then
    raise exception 'Confirm another run size first: an approved mix needs at least one approved run size.' using errcode = 'P0001';
  end if;
  if exists (select 1 from mixmaker.mix_sizes z where z.mix_id = p_mix and abs(z.yards - m.default_yards) < 0.005 and z.board_product_id is not null) then
    raise exception 'That run size is on the Mix Board, so it cannot be deleted here.' using errcode = 'P0001';
  end if;
  kk := (round(k.yards, 2)::float8)::text;
  ok0 := (round(m.default_yards, 2)::float8)::text || 'x';
  perform set_config('mixmaker.approving', '1', true);
  update mixmaker.mix_ingredients mi set
    loss_factor = case when coalesce(mi.by_size -> kk ->> 'f', '') <> '' then (mi.by_size -> kk ->> 'f')::numeric else mi.loss_factor end,
    amount = case when coalesce(mi.by_size -> kk ->> 'a', '') <> '' then (mi.by_size -> kk ->> 'a')::numeric else mi.amount end,
    by_size = (coalesce(mi.by_size, '{}'::jsonb) - kk)
      || case when coalesce(mi.by_size -> kk ->> 'f', '') <> ''
              then jsonb_build_object('base', case when (mi.by_size -> kk) ? 'h'
                     then jsonb_build_object('h', mi.by_size -> kk -> 'h', 'w', coalesce(mi.by_size -> kk ->> 'w', ''))
                     else jsonb_build_object('h', 1) end)
              else '{}'::jsonb end,
    packs = coalesce((select jsonb_object_agg(e.key, e.value) from jsonb_each(coalesce(mi.packs, '{}'::jsonb)) e where left(e.key, length(ok0)) <> ok0), '{}'::jsonb)
  where mi.mix_id = p_mix;
  delete from mixmaker.mix_sizes z where z.mix_id = p_mix and abs(z.yards - m.default_yards) < 0.005;
  update mixmaker.mixes set default_yards = k.yards, batches = coalesce(k.batches, batches) where id = p_mix;
  perform set_config('mixmaker.approving', '', true);
end;
$$;
revoke all on function mixmaker.delete_base_size(uuid, uuid) from public, anon;
grant execute on function mixmaker.delete_base_size(uuid, uuid) to authenticated;
