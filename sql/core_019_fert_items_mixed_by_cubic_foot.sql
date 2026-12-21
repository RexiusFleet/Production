-- A packaged item that is measured out by the cubic foot when mixing: its package (a tote) is how
-- it is counted in inventory, not a step the mix has to keep to. Worm Castings is the first.
alter table core.fert_items add column if not exists by_cf boolean not null default false;
comment on column core.fert_items.by_cf is 'Mixed by the cubic foot: the package is for inventory only, so a mix may take any amount without it being a partial package.';
update core.fert_items set by_cf = true where lower(name) = 'worm castings' and package = 'tote';
notify pgrst, 'reload schema';
