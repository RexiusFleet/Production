-- Fertilizer lines may share a product name.
-- "4 Way Lime" can be on the list in bags and in totes, or in bags from two
-- suppliers. Each is its own line with its own count and cost. What has to be
-- unique is the name together with what it is counted in and who supplies it.
drop index if exists core.fert_items_name_uq;
create unique index if not exists fert_items_line_uq
  on core.fert_items (core.norm_name(name), core.norm_name(unit), core.norm_name(supplier));
