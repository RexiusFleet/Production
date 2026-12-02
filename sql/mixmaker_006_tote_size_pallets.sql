-- =====================================================================
-- Rexius Mix Maker — step 6: tote size per mix, bags per pallet by bag size
-- ---------------------------------------------------------------------
-- Applied to the PRODUCTION project (fxajnoeoclnbggbkkpxn) on 2026-12-02 as
-- migration "mixmaker_006_tote_size_pallets"; kept here as the record.
-- Safe to re-run. Only adds columns.
--
--   mixes.tote_size_yd     the finished-mix tote this mix ships in
--   settings.pallet_bags   how many bags of each size fit on a pallet,
--                          e.g. {"1.5": 60, "2": 50}. Edited on the Settings tab.
-- (mixes.bags_per_pallet from step 4 is no longer used.)
-- =====================================================================
alter table mixmaker.mixes
  add column if not exists tote_size_yd numeric(5,2) not null default 2 check (tote_size_yd > 0);
alter table mixmaker.settings
  add column if not exists pallet_bags jsonb not null default '{"1.25":60,"1.5":60,"1.75":60,"2":60,"2.25":60,"2.5":60}'::jsonb;
