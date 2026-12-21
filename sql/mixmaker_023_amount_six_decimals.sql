-- A line's amount (percent of mix, or lb per finished yard) was kept to 3 decimals, which is too coarse
-- to give back exactly the pounds typed for a batch. Keep 6.
alter table mixmaker.mix_ingredients alter column amount type numeric(12,6);
