-- A mix is archived first (from the main Mixes screen), then deleted from the Archived screen.
create or replace function mixmaker.delete_mix(p_mix uuid) returns void
 language plpgsql security definer set search_path to '' as $$
declare n int; st text;
begin
  if not mixmaker.has_access() or not mixmaker.can_approve('first') then
    raise exception 'Your sign-in is not set up to delete a mix.' using errcode = 'P0001';
  end if;
  select status into st from mixmaker.mixes where id = p_mix for update;
  if not found then raise exception 'That mix is already gone. Reload the page.' using errcode = 'P0001'; end if;
  if st <> 'archived' then raise exception 'Archive this mix first. Archived mixes are deleted from the Archived tab.' using errcode = 'P0001'; end if;
  select count(*) into n from mixmaker.orders where mix_id = p_mix;
  if n > 0 then
    raise exception 'This mix has % order(s) written against it, so it cannot be deleted. It stays archived.', n using errcode = 'P0001';
  end if;
  delete from mixmaker.mixes where id = p_mix;
end;
$$;
revoke all on function mixmaker.delete_mix(uuid) from public, anon;
grant execute on function mixmaker.delete_mix(uuid) to authenticated;
