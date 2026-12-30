-- One-off data fix, run 2026-12-30. PittMoss is held for the customer Rosy Soil, and was renamed from
-- "PittMoss (150 cu ft tote)". Rosy Herb and Rosy Seedling (both drafts) had no customer and still
-- pointed at the old name, so the line could not take a quantity.
update mixmaker.mixes set customer_id = (select id from mixmaker.customers where name = 'Rosy Soil')
 where name in ('Rosy Herb', 'Rosy Seedling') and status = 'draft';
update mixmaker.mix_ingredients set fert_name = 'PittMoss'
 where fert_name = 'PittMoss (150 cu ft tote)'
   and mix_id in (select id from mixmaker.mixes where name in ('Rosy Herb', 'Rosy Seedling'));
