-- Pounds in one package of a fertilizer line (a 50 lb bag, a 2000 lb tote).
-- Lets a count of bags or totes also read as pounds on hand. Blank = not known,
-- or the line is counted in pounds or sold by volume.
alter table core.fert_items
  add column if not exists package_lbs numeric check (package_lbs is null or (package_lbs > 0 and package_lbs <= 10000));
