-- Each pile photo remembers how much was on the pile when it was uploaded, so Bulk Dispatch can mark it on the pile bar. (2026-12-04)
alter table yard.pile_photos add column if not exists on_hand_yd numeric(10,2);

create or replace function yard.trg_pile_photo_level() returns trigger
language plpgsql security definer set search_path to 'yard' as $$
begin
  select coalesce(sum(m.qty_yd), 0) into new.on_hand_yd from movements m where m.bin_id = new.bin_id;
  return new;
end $$;

-- named to run after pile_photo_insert (triggers fire in name order), which validates the row first
create or replace trigger pile_photo_level before insert on yard.pile_photos for each row execute function yard.trg_pile_photo_level();

-- photos already on file: the pile as it stood at the moment each was uploaded
update yard.pile_photos p set on_hand_yd = (select coalesce(sum(m.qty_yd), 0) from yard.movements m where m.bin_id = p.bin_id and m.created_at <= p.uploaded_at)
 where on_hand_yd is null;
