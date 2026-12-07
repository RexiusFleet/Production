-- Dept 14 (Specialty) — socks by blend, and zeolite as a product (2026-12-07).
--  * Socks come in Basic and Zapt. The existing "Sock · N ft" items are the Basic socks (all stock and past
--    production stay there); Zapt gets its own items "Sock · N ft · Zapt".
--  * A one-off blend (a 50/50, a Peat sock) is a custom sock: the custom sock item with a length and a blend name.
--    The check on run lines used to wipe the name on custom socks; it now keeps it.
--  * Zeolite is counted, bought and sold by the pound, so items may use the unit 'lb'.

alter table dept14.items drop constraint if exists items_unit_check;
alter table dept14.items add constraint items_unit_check check (unit = any (array['yd','ea','totes','lb']));

create or replace function dept14.check_custom_size()
returns trigger language plpgsql set search_path to '' as $function$
declare v_custom boolean; v_kind text;
begin
  select is_custom, kind into v_custom, v_kind from dept14.items where id = new.item_id;
  new.custom_name := nullif(trim(new.custom_name), '');
  if not v_custom then
    new.custom_size_ft := null; new.custom_name := null;
  elsif v_kind = 'sock' then
    if new.custom_size_ft is null then raise exception 'Custom size needs a length in feet'; end if;
    -- custom_name, when given, is the sock's blend (blank = Basic)
  else
    if new.custom_name is null then raise exception 'Custom blend needs a name'; end if;
    new.custom_size_ft := null;
  end if;
  return new;
end $function$;

insert into dept14.items (line, code, kind, name, blend, size_ft, is_custom, unit, active, sort)
select 'biochar', '14-14-SO1', 'sock', 'Sock · ' || z || ' ft · Zapt', 'Zapt', z, false, 'ea', true, 33 + row_number() over (order by z)
  from (select size_ft::numeric as z from dept14.items where kind = 'sock' and not is_custom and blend is null and active) s
on conflict (code, name) do update set active = true, blend = excluded.blend, size_ft = excluded.size_ft;

insert into dept14.items (line, code, kind, name, is_custom, unit, active, sort)
values ('biochar', 'MAT', 'other', 'Zeolite', false, 'lb', true, 60)
on conflict (code, name) do update set active = true, unit = 'lb';
