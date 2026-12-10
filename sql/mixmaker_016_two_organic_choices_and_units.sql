-- Two organic choices on a mix: Natural & Organic ('organic') or Non-Organic ('non_organic').
alter table mixmaker.mixes drop constraint if exists mixes_organic_status_check;
update mixmaker.mixes set organic_status = 'organic' where organic_status in ('certified', 'organic_inputs');
alter table mixmaker.mixes add constraint mixes_organic_status_check check (organic_status is null or organic_status = any (array['organic', 'non_organic']));

-- A Mix Board "unit" is 7.5 cubic yards. Run sizes loaded in units become yards; the unit count is kept.
alter table mixmaker.mix_sizes add column if not exists board_qty numeric;
update mixmaker.mix_sizes set board_qty = yards where board_qty is null and board_product_id is not null;
update mixmaker.mix_sizes set yards = board_qty * 7.5 where board_unit = 'unit' and yards = board_qty;
update mixmaker.mixes m set default_yards = z.big
  from (select mix_id, max(yards) big from mixmaker.mix_sizes group by mix_id) z
 where z.mix_id = m.id and m.board_name is not null and m.status = 'draft'
   and not exists (select 1 from mixmaker.mix_ingredients i where i.mix_id = m.id);
