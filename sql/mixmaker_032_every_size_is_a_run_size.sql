-- Every size a mix is made at is listed as a run size, including the one the recipe is kept at.
-- Adds the missing row for mixes whose own size was not among their run sizes (4 mixes on 2026-12-29).
insert into mixmaker.mix_sizes (mix_id, yards, board_unit, sort, batches)
select m.id, m.default_yards, 'yd', 99, m.batches from mixmaker.mixes m
where m.default_yards > 0
  and not exists (select 1 from mixmaker.mix_sizes z where z.mix_id = m.id and abs(z.yards - m.default_yards) < 0.005);
