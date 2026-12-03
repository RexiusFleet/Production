-- Bulk materials get the same two facts fertilizer lines have:
--   unit      what it is counted in (yards, totes, ...)
--   min_qty   the smallest amount a batch may take, in min_unit ('yd' or 'cf').
--             Mix Maker rounds each batch to steps of it; blank = any amount.
alter table core.bulk_inventory
  add column if not exists unit text not null default '' check (length(unit) <= 20),
  add column if not exists min_qty numeric check (min_qty is null or min_qty > 0),
  add column if not exists min_unit text check (min_unit is null or min_unit in ('yd', 'cf'));
