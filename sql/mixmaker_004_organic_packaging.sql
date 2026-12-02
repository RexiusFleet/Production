-- =====================================================================
-- Rexius Mix Maker — step 4: organic, per-vessel prices, packaging
-- ---------------------------------------------------------------------
-- Applied to the PRODUCTION project (fxajnoeoclnbggbkkpxn) on 2026-12-02 as
-- migration "mixmaker_004_organic_packaging"; kept here as the record.
-- (Step 3 only removed the mix_costs view; it is folded into step 2's file.)
-- Run after mixmaker_002_orders_pricing.sql. Safe to re-run. Only adds columns.
--
--   ingredients.organic_class   what the ingredient is, to help decide a mix
--   mixes.organic_status        what a person decided the mix is
--   mixes.price_per_bag / tote  final prices, each set on its own
--   mixes.bag_size_cf           the finished-mix bag this mix ships in
--   mixes.bags_per_pallet       a handling choice, used for pallet counts
-- =====================================================================

alter table mixmaker.ingredients
  add column if not exists organic_class text
    check (organic_class is null or organic_class in ('certified', 'organic', 'non_organic'));

alter table mixmaker.mixes
  add column if not exists organic_status   text
    check (organic_status is null or organic_status in ('certified', 'organic_inputs', 'non_organic')),
  add column if not exists price_per_bag    numeric(10,2) check (price_per_bag is null or price_per_bag >= 0),
  add column if not exists price_per_tote   numeric(10,2) check (price_per_tote is null or price_per_tote >= 0),
  add column if not exists bag_size_cf      numeric(5,2)  not null default 1.5 check (bag_size_cf > 0),
  add column if not exists bags_per_pallet  int           not null default 60  check (bags_per_pallet between 1 and 500);
