-- A bulk product the crew also weighs (pumice): batch and mix sheets show pounds as well as yards.
-- Needs the product's lbs per yard to be filled in.
alter table core.bulk_inventory add column if not exists measure_in_lbs boolean not null default false;
comment on column core.bulk_inventory.measure_in_lbs is 'Show pounds as well as yards for this product on Mix Maker batch and mix sheets (uses products.lbs_per_yard).';
update core.bulk_inventory b set measure_in_lbs = true from core.products p where p.id = b.product_id and lower(p.name) = 'pumice';
notify pgrst, 'reload schema';
