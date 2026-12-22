-- The applied Volume Loss Factor was kept to 2 decimals, so 1.125 saved as 1.13 and the yards moved
-- after a reload. Keep 4, on mixes and on orders.
alter table mixmaker.mixes alter column multiplier type numeric(8,4);
alter table mixmaker.orders alter column multiplier type numeric(8,4);
