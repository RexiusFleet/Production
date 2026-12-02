-- =====================================================================
-- Rexius core — step 8: supplier and package size on fertilizer items
-- ---------------------------------------------------------------------
-- For the PRODUCTION project (fxajnoeoclnbggbkkpxn), after core_007.
-- Safe to re-run. Only adds.
--
-- Mix Maker now picks a packaged material by its recipe name (Peat Moss),
-- from one supplier or from any, and works each batch out in whole
-- packages. For that every item needs:
--   supplier     who it comes from (free text; blank = not recorded)
--   package_cf   cubic feet in one package, as printed on the bag or bale
-- yards_per_package stays, and is kept equal to package_cf / 27.
-- =====================================================================
alter table core.fert_items
  add column if not exists supplier   text not null default '' check (length(supplier) <= 80),
  add column if not exists package_cf numeric(9,3) check (package_cf is null or package_cf > 0);

update core.fert_items
   set package_cf = round(yards_per_package * 27, 2)
 where package_cf is null and yards_per_package is not null;

-- Starting point: the supplier where the item's name opens with a brand.
-- Everything else is left blank for the inventory team to fill in.
update core.fert_items
   set supplier = case
         when name ilike 'Premier %'  then 'Premier'
         when name ilike 'Sunterra %' then 'Sunterra'
         when name ilike 'DTE %'      then 'DTE'
         when name ilike 'iCoir %'    then 'iCoir'
         when name ilike 'Cosmic %'   then 'Cosmic'
         else supplier end
 where supplier = '';
