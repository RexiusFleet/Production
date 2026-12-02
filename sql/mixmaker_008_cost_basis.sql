-- =====================================================================
-- Rexius Mix Maker — step 8: which costs a mix is priced with
-- ---------------------------------------------------------------------
-- For the PRODUCTION project (fxajnoeoclnbggbkkpxn), after
-- core_009_fert_minimum_incoming_cost.sql. Safe to re-run. Only adds.
--
--   'current'   the cost of the stock on hand (the default)
--   'incoming'  the cost of stock on the way, for every ingredient that has
--               one; the rest stay on their on-hand cost
-- An order keeps its own choice inside its pricing record.
-- =====================================================================
alter table mixmaker.mixes
  add column if not exists cost_basis text not null default 'current' check (cost_basis in ('current', 'incoming'));
