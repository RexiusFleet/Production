-- 019 — Biochar sheet: Stormwater logo totes, counted on a wash job the same way blank white totes are.
-- submit_biochar_run already accepts any item of kind 'other' as an "in" line on a wash job, so only the item is new.
insert into dept14.items (line, code, kind, name, blend, size_ft, is_custom, unit, sort)
values ('biochar','MAT','other','Stormwater logo totes', null, null, false, 'ea', 16)
on conflict (code, name) do update set active = true;
