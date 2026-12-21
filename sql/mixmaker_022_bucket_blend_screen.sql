-- A fourth way to make a mix: bucket blend, then screen. Modelled like "Screen from Blender":
-- an add-on to Bucket Blend ONLY with its own rate (0 until one is set on the Settings tab).
insert into mixmaker.processing_options (name, sort, active, requires, min_charge)
select 'Screen from Bucket Blend', 35, true, o.id, 0
from mixmaker.processing_options o
where o.name = 'Bucket Blend ONLY'
  and not exists (select 1 from mixmaker.processing_options x where x.name = 'Screen from Bucket Blend');
insert into mixmaker.processing_tiers (option_id, from_yards, per_yard)
select o.id, 0, 0 from mixmaker.processing_options o
where o.name = 'Screen from Bucket Blend'
  and not exists (select 1 from mixmaker.processing_tiers t where t.option_id = o.id);
