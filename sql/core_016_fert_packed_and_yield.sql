-- What a package turns into once it is opened.
--   packed_cf  the size it is bought at (a 55 cu ft compressed peat bale)
--   yield_cf   usable cu ft one counted package makes when it is not the package
--              size itself (a 1 metric ton coir pallet hydrates to 15 yd = 405 cu ft)
-- package_cf stays what a mix takes from one whole package (99 cu ft from that bale).
alter table core.fert_items
  add column if not exists packed_cf numeric check (packed_cf is null or packed_cf > 0),
  add column if not exists yield_cf numeric check (yield_cf is null or yield_cf > 0);
