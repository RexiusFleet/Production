-- =====================================================================
-- Rexius core — step 9: minimum amount for a mix, and incoming cost
-- ---------------------------------------------------------------------
-- For the PRODUCTION project (fxajnoeoclnbggbkkpxn), after core_008.
-- Safe to re-run. Only adds, and loosens one check.
--
-- The Fertilizers sheet now asks one question about how a mix may use an
-- item, "Minimum for a mix":
--   3 cu ft    a whole package of that size (basis 'volume', package_cf)
--   50 lb      weighed out in steps of that many pounds (basis 'weight',
--              min_lbs); 1 lb = to the pound, blank = any amount
--   per yard   applied to every finished yard (basis 'per_yard')
-- The package word (bag, bale, tote …) now comes from "Counted in", so it
-- is no longer limited to four choices.
--
-- core.fert_costs.next_cost is the cost of stock that is on the way, when
-- it differs from the stock on hand. Mix Maker prices a mix with one or
-- the other, chosen on the mix (see mixmaker_008).
-- =====================================================================
alter table core.fert_items
  add column if not exists min_lbs numeric(9,3) check (min_lbs is null or min_lbs > 0);

alter table core.fert_items drop constraint if exists fert_items_package_check;
alter table core.fert_items add constraint fert_items_package_check
  check (package is null or length(btrim(package)) between 1 and 20);

alter table core.fert_costs
  add column if not exists next_cost numeric(10,4) check (next_cost is null or next_cost >= 0);
