-- Delete a mix for good, whatever its status (draft, waiting for the second approval, approved, archived).
-- Only someone who can give the first approval may do it. A mix that orders were written against
-- is kept: archive it instead, so the orders still have their recipe.
create or replace function mixmaker.delete_mix(p_mix uuid) returns void
 language plpgsql security definer set search_path to '' as $$
declare n int;
begin
  if not mixmaker.has_access() or not mixmaker.can_approve('first') then
    raise exception 'Your sign-in is not set up to delete a mix.' using errcode = 'P0001';
  end if;
  select count(*) into n from mixmaker.orders where mix_id = p_mix;
  if n > 0 then
    raise exception 'This mix has % order(s) written against it, so it cannot be deleted. Archive it instead.', n using errcode = 'P0001';
  end if;
  delete from mixmaker.mixes where id = p_mix;
  if not found then raise exception 'That mix is already gone. Reload the page.' using errcode = 'P0001'; end if;
end;
$$;
revoke all on function mixmaker.delete_mix(uuid) from public, anon;
grant execute on function mixmaker.delete_mix(uuid) to authenticated;
