-- Mix Maker: what kind of mix it is. bagger | stock (sold from the Retail Yard, Bulk Delivery
-- and Eugene Blower) | landscape | custom. The 35 mixes loaded from the Mix Board are bagger mixes.
alter table mixmaker.mixes add column if not exists mix_type text;
alter table mixmaker.mixes drop constraint if exists mixes_mix_type_check;
alter table mixmaker.mixes add constraint mixes_mix_type_check check (mix_type is null or mix_type = any (array['bagger', 'stock', 'landscape', 'custom']));
update mixmaker.mixes set mix_type = 'bagger' where board_name is not null and mix_type is null;
