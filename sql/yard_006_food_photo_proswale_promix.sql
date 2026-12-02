-- Rexius Production — Retail Yard (2026-12-02).
-- 1. Food Waste pile takes a photo (like Excavation: it stays until a newer one is added).
-- 2. Promix goes on Kevin's order list (hauled by bulk).
-- 3. New product Proswale, on Kevin's order list; bin R1 changes from Alder Sawdust to Proswale.
--    Alder Sawdust stays in the product list, with no bin. R1's level is not changed here.
-- 4. Proswale is added to the shared catalog for Retail Yard and Bulk Dispatch.

update yard.bins set photo_until_grind = true where code = 'FOOD';

update yard.products set hauled_by = 'bulk' where name = 'Promix';

insert into yard.products (name, hauled_by) values ('Proswale', 'bulk')
on conflict (name) do update set hauled_by = 'bulk';

update yard.bins b set product_id = p.id
  from yard.products p
 where p.name = 'Proswale' and b.code = 'R1';

insert into core.products (name, category)
select 'Proswale', 'Soil & compost'
 where not exists (select 1 from core.products where core.norm_name(name) = core.norm_name('Proswale'));

insert into core.product_apps (product_id, app_slug)
select c.id, s.slug
  from core.products c cross join (values ('retail-yard'), ('bulk-dispatch')) s(slug)
 where c.name = 'Proswale'
on conflict do nothing;
