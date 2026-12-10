-- Every product answers "where does it come from": bought | produced | mixed.
alter table core.products add column if not exists source text;
alter table core.products drop constraint if exists products_source_check;
alter table core.products add constraint products_source_check check (source is null or source = any (array['bought', 'produced', 'mixed']));

-- First guesses (2026-12-10), for people to correct on the All products tab:
-- Soil & compost with no bulk inventory line -> mixed; supplied by Rexius -> produced; any other supplier -> bought.
update core.products p set source = case
    when p.category = 'Soil & compost' and not exists (select 1 from core.bulk_inventory b where b.product_id = p.id) then 'mixed'
    when exists (select 1 from core.product_suppliers ps join core.suppliers s on s.id = ps.supplier_id where ps.product_id = p.id and s.name ilike 'rexius%') then 'produced'
    when exists (select 1 from core.product_suppliers ps where ps.product_id = p.id) then 'bought'
    else null end
 where p.source is null;

-- A mix: where it goes (any of bagger, stock, landscape, custom), and the product it is sold as.
-- One recipe per product. mixes.mix_type (mixmaker_017) is no longer written; uses replaces it.
alter table mixmaker.mixes add column if not exists uses text[] not null default '{}';
alter table mixmaker.mixes drop constraint if exists mixes_uses_check;
alter table mixmaker.mixes add constraint mixes_uses_check check (uses <@ array['bagger', 'stock', 'landscape', 'custom']::text[]);
update mixmaker.mixes set uses = array[mix_type] where mix_type is not null and uses = '{}';
alter table mixmaker.mixes add column if not exists product_id uuid references core.products(id) on delete set null;
create unique index if not exists mixes_product_uq on mixmaker.mixes (product_id) where product_id is not null;
update mixmaker.mixes m set product_id = p.id
  from core.products p
 where m.product_id is null and p.source = 'mixed' and lower(btrim(p.name)) = lower(btrim(m.name))
   and not exists (select 1 from mixmaker.mixes x where x.product_id = p.id);
update mixmaker.mixes set uses = array_append(uses, 'stock') where product_id is not null and not ('stock' = any (uses));
