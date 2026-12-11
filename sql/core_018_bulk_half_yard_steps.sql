-- Bulk products are measured into a mix in half-yard steps, not whole yards (2026-12-11).
-- An amount that is not a whole half yard per batch shows as a partial in Mix Maker.
update core.bulk_inventory set min_qty = 0.5 where min_unit = 'yd' and min_qty = 1;
