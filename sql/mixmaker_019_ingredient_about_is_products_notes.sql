-- "About this ingredient" in Mix Maker is the ingredient's own Notes in the Products tool
-- (core.fert_items.notes, core.products.notes): one place, not a second copy.
-- Mix Maker users write it through this function, which only ever touches the notes.
-- mixmaker.ingredient_notes (mixmaker_018) is no longer read or written.
create or replace function mixmaker.set_ingredient_about(p_product uuid, p_fert uuid[], p_about text) returns integer
 language plpgsql security definer set search_path to '' as $$
declare n int := 0; k int; t text := left(btrim(coalesce(p_about, '')), 500);
begin
  if not mixmaker.has_access() then raise exception 'Your sign-in does not have Mix Maker.' using errcode = 'P0001'; end if;
  if p_product is not null then update core.products set notes = t where id = p_product; get diagnostics k = row_count; n := n + k; end if;
  if p_fert is not null and array_length(p_fert, 1) > 0 then update core.fert_items set notes = t where id = any (p_fert); get diagnostics k = row_count; n := n + k; end if;
  return n;
end; $$;
revoke all on function mixmaker.set_ingredient_about(uuid, uuid[], text) from public;
grant execute on function mixmaker.set_ingredient_about(uuid, uuid[], text) to authenticated;
