-- Mix Maker: why a mix is built the way it is.
--   mixes.purpose                what the mix is for
--   mix_ingredients.role         the job an ingredient does in this mix
--   mix_ingredients.why          why it is in this mix
--   mix_ingredients.decisions    reasons for departures, keyed factor | partial | supplier | cost
--   ingredient_notes             what an ingredient does in general, shared by every mix;
--                                key is p:<product id>, f:<fertilizer item id> or n:<grouped name>
--   notes_log                    every note as written, with who and when (insert and read only)
-- save_mix_lines stores role, why and decisions from each line. Notes are not part of what is
-- approved: changing one does not send an approved mix back to draft.
alter table mixmaker.mixes add column if not exists purpose text not null default '';
alter table mixmaker.mix_ingredients
  add column if not exists role text,
  add column if not exists why text not null default '',
  add column if not exists decisions jsonb not null default '{}'::jsonb;
alter table mixmaker.mix_ingredients drop constraint if exists mix_ingredients_decisions_check;
alter table mixmaker.mix_ingredients add constraint mix_ingredients_decisions_check check (jsonb_typeof(decisions) = 'object');
create table if not exists mixmaker.ingredient_notes (
  key text primary key, about text not null default '',
  updated_at timestamptz not null default now(), updated_by uuid default auth.uid());
alter table mixmaker.ingredient_notes enable row level security;
drop policy if exists ingredient_notes_all on mixmaker.ingredient_notes;
create policy ingredient_notes_all on mixmaker.ingredient_notes for all using ((select mixmaker.has_access())) with check ((select mixmaker.has_access()));
grant select, insert, update, delete on mixmaker.ingredient_notes to authenticated;
create table if not exists mixmaker.notes_log (
  id uuid primary key default gen_random_uuid(),
  mix_id uuid references mixmaker.mixes(id) on delete cascade,
  mix_name text not null default '', ingredient_key text, ingredient_name text not null default '',
  kind text not null, note text not null default '', detail text not null default '',
  by_user uuid default auth.uid(), by_name text not null default '', at timestamptz not null default now());
create index if not exists notes_log_mix on mixmaker.notes_log (mix_id, at desc);
create index if not exists notes_log_ing on mixmaker.notes_log (ingredient_key, at desc);
alter table mixmaker.notes_log enable row level security;
drop policy if exists notes_log_read on mixmaker.notes_log;
create policy notes_log_read on mixmaker.notes_log for select using ((select mixmaker.has_access()));
drop policy if exists notes_log_add on mixmaker.notes_log;
create policy notes_log_add on mixmaker.notes_log for insert with check ((select mixmaker.has_access()));
grant select, insert on mixmaker.notes_log to authenticated;
