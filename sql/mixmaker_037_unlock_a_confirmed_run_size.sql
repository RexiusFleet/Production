-- A confirmed run size is locked on screen. Unlocking it clears its confirmation, so it is a draft
-- size again and has to be confirmed after the edits. Anyone who can approve may unlock.
create or replace function mixmaker.unconfirm_mix_size(p_size uuid) returns void
 language plpgsql security definer set search_path to '' as $$
begin
  if not mixmaker.has_access() or not (mixmaker.can_approve('first') or mixmaker.can_approve('second')) then
    raise exception 'Your sign-in is not set up to unlock a run size.' using errcode = 'P0001';
  end if;
  perform set_config('mixmaker.confirming', '1', true);
  update mixmaker.mix_sizes set confirmed_at = null, confirmed_by = null, confirm_sig = '' where id = p_size;
  if not found then
    perform set_config('mixmaker.confirming', '', true);
    raise exception 'That run size could not be found. Reload the page.' using errcode = 'P0001';
  end if;
  perform set_config('mixmaker.confirming', '', true);
end;
$$;
revoke all on function mixmaker.unconfirm_mix_size(uuid) from public, anon;
grant execute on function mixmaker.unconfirm_mix_size(uuid) to authenticated;
