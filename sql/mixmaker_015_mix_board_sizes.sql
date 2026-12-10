-- Mix Maker: the Mix Board's products as mixes to be confirmed, with their run sizes.
-- mixes.board_name links a mix to the Mix Board product of that name (public.mix_products).
-- mix_sizes holds each size the Mix Board runs it at. A size whose batches differ from the
-- mix's own size is confirmed by the first approver with confirm_mix_size(); confirm_sig is a
-- fingerprint of what was confirmed, so a later recipe change asks for it again.
alter table mixmaker.mixes add column if not exists board_name text;
create table if not exists mixmaker.mix_sizes (
  id uuid primary key default gen_random_uuid(),
  mix_id uuid not null references mixmaker.mixes(id) on delete cascade,
  yards numeric not null check (yards > 0),
  board_product_id uuid, board_unit text,
  confirmed_at timestamptz, confirmed_by uuid, confirm_sig text not null default '',
  sort integer not null default 0, created_at timestamptz not null default now(),
  unique (mix_id, yards));
alter table mixmaker.mix_sizes enable row level security;
drop policy if exists mix_sizes_all on mixmaker.mix_sizes;
create policy mix_sizes_all on mixmaker.mix_sizes for all using ((select mixmaker.has_access())) with check ((select mixmaker.has_access()));
grant select, insert, update, delete on mixmaker.mix_sizes to authenticated;
-- mix_sizes_guard (trigger) and confirm_mix_size(p_size, p_sig): confirmation fields can only be
-- set through the function, which needs the first approval right.
-- Loaded once on 2026-12-10: one draft mix per active Mix Board product name (35), mix size = its
-- largest run, and 57 run sizes.
