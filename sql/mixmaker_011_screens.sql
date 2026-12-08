-- Mix Maker: batch limits by screen.
-- An organic mix (certified, or all organic inputs) runs on Screen 386; a non-organic mix
-- on Screen 384. Each holds its own yards and pounds per batch, and the batch count of an
-- order is worked out from the screen its mix uses.
alter table mixmaker.settings add column if not exists screens jsonb not null default
  '{"organic":{"name":"Screen 386","max_yards":18,"max_lbs":18000},"non_organic":{"name":"Screen 384","max_yards":15,"max_lbs":15000}}'::jsonb;
