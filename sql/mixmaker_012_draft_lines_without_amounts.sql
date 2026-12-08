-- Mix Maker: a draft mix can be saved before it is finished.
-- An ingredient on a draft may have no amount yet, so mix_ingredients.amount may be null
-- (still > 0 when given), and save_mix_lines stores a blank amount as null. A mix is only
-- approved (status 'active') once the page has checked it is complete.
alter table mixmaker.mix_ingredients alter column amount drop not null;
alter table mixmaker.mix_ingredients drop constraint if exists mix_ingredients_amount_check;
alter table mixmaker.mix_ingredients add constraint mix_ingredients_amount_check check (amount is null or amount > 0);
-- save_mix_lines: as in mixmaker_009, with the amount read as
--   nullif(btrim(coalesce(t.l ->> 'amount', '')), '')::numeric
