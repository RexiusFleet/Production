-- Mix Maker: each bulk material can carry its own Volume Loss Factor.
-- mix_ingredients.loss_factor is null when the line follows the mix's applied factor
-- (mixes.multiplier), or 0.5 to 3 when it has been set apart. save_mix_lines stores it from
-- each line's "factor" and counts a change to it as a recipe change (back to draft).
alter table mixmaker.mix_ingredients add column if not exists loss_factor numeric;
alter table mixmaker.mix_ingredients drop constraint if exists mix_ingredients_loss_factor_check;
alter table mixmaker.mix_ingredients add constraint mix_ingredients_loss_factor_check check (loss_factor is null or (loss_factor >= 0.5 and loss_factor <= 3));
-- save_mix_lines: as in mixmaker_013, with loss_factor read as
--   nullif(btrim(coalesce(t.l ->> 'factor', '')), '')::numeric
-- and added to the before/after signature as coalesce(loss_factor::float8::text, '-').
