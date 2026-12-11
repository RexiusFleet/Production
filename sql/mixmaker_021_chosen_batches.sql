-- Mix Maker: the number of batches is chosen by a person and then holds, so changing an
-- ingredient does not quietly switch it and turn other lines into partial packages.
-- mixes.batches and mix_sizes.batches: null = not chosen yet (the page follows its
-- recommendation), otherwise 1 to 50. mixes_guard treats a change to mixes.batches as a recipe
-- change (an approved mix goes back to draft).
alter table mixmaker.mixes add column if not exists batches integer;
alter table mixmaker.mixes drop constraint if exists mixes_batches_check;
alter table mixmaker.mixes add constraint mixes_batches_check check (batches is null or (batches >= 1 and batches <= 50));
alter table mixmaker.mix_sizes add column if not exists batches integer;
alter table mixmaker.mix_sizes drop constraint if exists mix_sizes_batches_check;
alter table mixmaker.mix_sizes add constraint mix_sizes_batches_check check (batches is null or (batches >= 1 and batches <= 50));
