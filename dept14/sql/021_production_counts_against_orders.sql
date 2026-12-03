-- Dept 14 (Specialty) — production counts against open orders (2026-12-03).
-- A production record that has not yet been counted against open orders carries orders_applied = false.
-- The dashboard picks those up (whatever entered them: the phone sheets or the dashboard), assigns what
-- they made to open orders that are still short of that product, oldest / highest-ranked first, and
-- marks them counted. Everything already on file is treated as counted.

alter table dept14.production_runs add column if not exists orders_applied boolean not null default true;
alter table dept14.dryer_runs      add column if not exists orders_applied boolean not null default true;
alter table dept14.picker_runs     add column if not exists orders_applied boolean not null default true;
alter table dept14.bagging_runs    add column if not exists orders_applied boolean not null default true;

alter table dept14.production_runs alter column orders_applied set default false;
alter table dept14.dryer_runs      alter column orders_applied set default false;
alter table dept14.picker_runs     alter column orders_applied set default false;
alter table dept14.bagging_runs    alter column orders_applied set default false;
