-- =====================================================================
-- Rexius core — step 12: Rexius as a supplier, and item families
-- ---------------------------------------------------------------------
-- For the PRODUCTION project, after core_011. Safe to re-run. Only adds
-- and fills blanks.
--
-- 1. "Rexius" becomes a supplier so products we make ourselves carry a
--    supplier tag like everything else. The Rexius-branded bulk products
--    (™ / ® names) are linked to it as primary; the team adds the rest.
-- 2. Fertilizer items that are one material in several sizes or from
--    several suppliers get the same "Name in a recipe / family"
--    (fert_items.mix_name), so the Fertilizers tab shows them as one line
--    with a sub line per item. Only set where blank.
-- =====================================================================
do $rx$
declare rid uuid;
begin
  select id into rid from core.suppliers where core.norm_name(name) = 'rexius';
  if rid is null then
    insert into core.suppliers (name, category, materials, country_of_origin, ship_from, context, ownership, standing, meta)
    values ('Rexius', 'Made in-house', 'Products Rexius produces itself', 'USA', 'Eugene, OR',
            'Not a vendor: this stands for the products Rexius makes in-house (blends, composts, bagged lines). Linking a product here marks it as made by Rexius rather than bought.',
            '{"decisionOwner": "Production", "orderPlacer": "Production"}'::jsonb, '{"health": "Strong"}'::jsonb,
            '{"source": "Added with sql/core_012"}'::jsonb)
    returning id into rid;
  end if;

  -- Rexius-branded bulk products: the trademarked lines, plus the organic potting soils.
  insert into core.product_suppliers (product_id, supplier_id, is_primary)
  select p.id, rid, true
  from core.products p
  where (p.name ~ '[™®]' or p.name ilike 'Natural & Organic Potting Soil%' or p.name ilike 'Opus %' or p.name ilike 'GVO %' or p.name ilike 'GV Natural%')
    and p.name not ilike 'Pro-Mix%'            -- Premier's brand, not ours
    and p.name not ilike 'Decobark%'           -- bought from NW Bark / Pac Fibre
    and not exists (select 1 from core.product_suppliers x where x.product_id = p.id)
  on conflict do nothing;
end
$rx$;

-- Item families (fert_items.mix_name): same material, different size or supplier.
update core.fert_items f set mix_name = x.fam
from (values
  ('Premier Peat Moss Jumbos', 'Peat Moss'), ('Sunterra Mega Peat Moss', 'Peat Moss'), ('Sunterra Peat Moss Jumbos', 'Peat Moss'),
  ('Perlite Bags Medium', 'Perlite Medium'), ('Perlite Totes Medium', 'Perlite Medium'),
  ('Perlite Bags Hort. Grade', 'Perlite Hort. Grade'), ('Perlite Totes Hort. Grade', 'Perlite Hort. Grade'),
  ('4 Way Lime (totes)', '4 Way Lime'), ('4 Way Lime Bags', '4 Way Lime'),
  ('Nutra Rich 4-3-2 Bags', 'Nutra Rich 4-3-2'), ('Nutra Rich 4-3-2 Totes', 'Nutra Rich 4-3-2'),
  ('Pre Mix w/ Lime (Bags)', 'Pre Mix w/ Lime'), ('Pre Mix w/ Lime (totes)', 'Pre Mix w/ Lime'),
  ('DTE Rexius Hydro (totes)', 'DTE Rexius Hydro'), ('DTE Rexius Hydro Bags', 'DTE Rexius Hydro'),
  ('DTE Rexius OG Potting Mix Fert Bags', 'DTE Rexius OG Potting Mix'), ('DTE Rexius OG Potting Mix Totes', 'DTE Rexius OG Potting Mix'),
  ('Cosmic Coir Fiber Pallets', 'Coir Fiber'), ('iCoir Coir Fibre Pallets - Buffered', 'Coir Fiber')
) as x(item, fam)
where core.norm_name(f.name) = core.norm_name(x.item) and f.mix_name = '';
