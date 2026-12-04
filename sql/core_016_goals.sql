-- =====================================================================
-- Rexius core — step 16: department goals
-- ---------------------------------------------------------------------
-- For the PRODUCTION project (fxajnoeoclnbggbkkpxn), after core_001 … 015.
-- Safe to re-run. Only adds; nothing existing changes.
--
-- The Goals app (/Production/goals/) records goals by department and shows
-- the reporting matrix: every measure with who records it, where, where it
-- is reported, its target, and the result entered for each month.
--
--   core.goal_departments  one row per department
--   core.goals             department, team and individual goals (a tree:
--                          team goals sit under a department goal, individual
--                          goals under a team or department goal)
--   core.goal_measures     what is tracked for a goal, and its recording and
--                          reporting pathway. `source` says where the number
--                          comes from: 'manual' today; later an app can fill
--                          results itself (quoting app, timesheets …).
--   core.goal_results      one number per measure per month
--   core.can_use_goals()   hub admins + people given the Goals tile
--
-- WHO SEES WHAT. Only hub admins and people granted the `goals` app in the
-- hub can read or change anything here.
-- =====================================================================

create table if not exists core.goal_departments (
  id          uuid primary key default gen_random_uuid(),
  name        text not null check (length(btrim(name)) between 1 and 80),
  sort        int  not null default 100,
  created_at  timestamptz not null default now()
);
create unique index if not exists goal_departments_name_uq on core.goal_departments (lower(btrim(name)));

create table if not exists core.goals (
  id             uuid primary key default gen_random_uuid(),
  department_id  uuid not null references core.goal_departments(id) on delete cascade,
  parent_id      uuid references core.goals(id) on delete cascade,
  level          text not null check (level in ('department', 'team', 'individual')),
  title          text not null check (length(btrim(title)) between 1 and 120),
  role           text not null default '' check (length(role) <= 80),          -- individual goals: Driver, Crew member …
  statement      text not null default '' check (length(statement) <= 500),
  sort           int  not null default 100,
  created_at     timestamptz not null default now(),
  updated_at     timestamptz not null default now(),
  updated_by     uuid references auth.users(id) on delete set null,
  constraint goals_parent_fits_level check (
    (level = 'department' and parent_id is null) or (level <> 'department' and parent_id is not null))
);
create index if not exists goals_department on core.goals (department_id, level, sort);
create index if not exists goals_parent on core.goals (parent_id);

create table if not exists core.goal_measures (
  id            uuid primary key default gen_random_uuid(),
  goal_id       uuid not null references core.goals(id) on delete cascade,
  name          text not null check (length(btrim(name)) between 1 and 200),
  unit          text not null default '' check (length(unit) <= 20),           -- %, hrs, $, yd, count
  target        numeric,
  direction     text not null default 'at_least' check (direction in ('at_least', 'at_most')),
  recorded_by   text not null default '' check (length(recorded_by) <= 120),
  recorded_in   text not null default '' check (length(recorded_in) <= 160),
  reported_in   text not null default '' check (length(reported_in) <= 160),
  source        text not null default 'manual' check (length(source) between 1 and 60),
  sort          int  not null default 100
);
create index if not exists goal_measures_goal on core.goal_measures (goal_id, sort);

create table if not exists core.goal_results (
  measure_id   uuid not null references core.goal_measures(id) on delete cascade,
  period       date not null check (extract(day from period) = 1),             -- first day of the month
  value        numeric not null,
  note         text not null default '' check (length(note) <= 300),
  entered_at   timestamptz not null default now(),
  entered_by   uuid references auth.users(id) on delete set null,
  primary key (measure_id, period)
);

-- ---------------------------------------------------------------------
-- Access
-- ---------------------------------------------------------------------
create or replace function core.can_use_goals()
returns boolean
language sql stable security definer set search_path = ''
as $$
  select core.is_admin() or exists (
    select 1 from core.app_access x where x.user_id = auth.uid() and x.app_slug = 'goals');
$$;

create or replace function core.goals_stamp()
returns trigger language plpgsql set search_path = ''
as $$
begin
  if tg_table_name = 'goal_results' then
    new.entered_at := now(); new.entered_by := auth.uid();
  else
    new.updated_at := now(); new.updated_by := auth.uid();
  end if;
  return new;
end $$;

drop trigger if exists goals_stamp on core.goals;
create trigger goals_stamp before insert or update on core.goals
  for each row execute function core.goals_stamp();
drop trigger if exists goal_results_stamp on core.goal_results;
create trigger goal_results_stamp before insert or update on core.goal_results
  for each row execute function core.goals_stamp();

alter table core.goal_departments enable row level security;
alter table core.goals            enable row level security;
alter table core.goal_measures    enable row level security;
alter table core.goal_results     enable row level security;

drop policy if exists goal_departments_all on core.goal_departments;
drop policy if exists goals_all            on core.goals;
drop policy if exists goal_measures_all    on core.goal_measures;
drop policy if exists goal_results_all     on core.goal_results;
create policy goal_departments_all on core.goal_departments for all to authenticated
  using ((select core.can_use_goals())) with check ((select core.can_use_goals()));
create policy goals_all on core.goals for all to authenticated
  using ((select core.can_use_goals())) with check ((select core.can_use_goals()));
create policy goal_measures_all on core.goal_measures for all to authenticated
  using ((select core.can_use_goals())) with check ((select core.can_use_goals()));
create policy goal_results_all on core.goal_results for all to authenticated
  using ((select core.can_use_goals())) with check ((select core.can_use_goals()));

revoke all on core.goal_departments, core.goals, core.goal_measures, core.goal_results from anon, public;
grant select, insert, update, delete on core.goal_departments, core.goals, core.goal_measures, core.goal_results to authenticated;
revoke all on function core.can_use_goals(), core.goals_stamp() from anon, public;
grant execute on function core.can_use_goals() to authenticated;

-- ---------------------------------------------------------------------
-- Hub tile (admins see it; grant it to others in the hub's access table)
-- ---------------------------------------------------------------------
insert into core.apps (slug, name, description, department, path, sort, open_to_all, uses_catalog) values
  ('goals', 'Goals', 'Department, team and individual goals with the reporting matrix.', 'Shared', '/Production/goals/', 6, false, false)
on conflict (slug) do nothing;

-- ---------------------------------------------------------------------
-- First department: Eugene Blowers (only when no department exists yet)
-- ---------------------------------------------------------------------
do $$
declare
  d uuid; aq uuid; ec uuid; cc uuid; pr uuid; dv uuid; am uuid; fb uuid;
begin
  if exists (select 1 from core.goal_departments) then return; end if;

  insert into core.goal_departments (name, sort) values ('Eugene Blowers', 10) returning id into d;

  insert into core.goals (department_id, level, title, statement, sort)
    values (d, 'department', 'Accurate Quoting', 'Jobs finish at the hours and volume we quoted.', 10) returning id into aq;
  insert into core.goals (department_id, level, title, statement, sort)
    values (d, 'department', 'Equipment Care', 'Trucks and accessories are inspected, maintained, and ready for every job.', 20) returning id into ec;
  insert into core.goals (department_id, level, title, statement, sort)
    values (d, 'department', 'Customer Care', 'Customers, other departments, and our own crew have a good experience working with Eugene Blowers.', 30) returning id into cc;

  insert into core.goal_measures (goal_id, name, unit, direction, recorded_by, recorded_in, reported_in, sort) values
    (aq, 'Jobs within ±10% of quoted hours', '%', 'at_least', 'Department manager', 'Quoting app; timesheet', 'Job Performance Report', 10),
    (aq, 'Jobs within ±5% of quoted volume', '%', 'at_least', 'Department manager', 'Quoting app; timesheet', 'Job Performance Report', 20),
    (aq, 'Unexcused overs, team total', 'jobs', 'at_most', 'Department manager', 'Job Performance Report', 'Monthly roll-up', 30),
    (aq, 'Unexcused overs due to miss-quote', 'jobs', 'at_most', 'Department manager', 'Job Performance Report', 'Monthly roll-up', 40),
    (aq, 'Unexcused overs due to crew', 'jobs', 'at_most', 'Department manager', 'Job Performance Report', 'Monthly roll-up', 50),
    (ec, 'Equipment cost per billable hour', '$', 'at_most', 'Department manager', 'Cost and overhead spreadsheet', 'Manager metrics', 10),
    (ec, 'Overhead per yard', '$', 'at_most', 'Department manager', 'Cost and overhead spreadsheet', 'Manager metrics', 20),
    (ec, 'Overhead per billable project hour', '$', 'at_most', 'Department manager', 'Cost and overhead spreadsheet', 'Manager metrics', 30),
    (cc, 'Feedback that is positive, all sources', '%', 'at_least', '', '', 'Monthly roll-up', 10);

  insert into core.goals (department_id, parent_id, level, title, statement, sort)
    values (d, aq, 'team', 'Project Reports', 'Complete job data for every job, entered the same day.', 10) returning id into pr;
  insert into core.goals (department_id, parent_id, level, title, statement, sort)
    values (d, ec, 'team', 'DVIRs', 'Complete and accurate DVIRs, pre-trip and post-trip.', 10) returning id into dv;
  insert into core.goals (department_id, parent_id, level, title, statement, sort)
    values (d, ec, 'team', 'Accessory maintenance', 'Accessories maintained on schedule (backpack blowers and others).', 20) returning id into am;
  insert into core.goals (department_id, parent_id, level, title, statement, sort)
    values (d, cc, 'team', 'Feedback', 'Feedback gathered from customers, other departments, and crew, and reviewed as a team.', 10) returning id into fb;

  insert into core.goal_measures (goal_id, name, unit, direction, recorded_by, recorded_in, reported_in, sort) values
    (pr, 'Jobs with complete job data', '%', 'at_least', 'Driver and crew', 'Timesheet; schedule app (site notes)', 'Job Performance Report', 10),
    (pr, 'Jobs fueled and loaded the night before', '%', 'at_least', 'Department manager', 'Job Performance Report', 'Monthly roll-up', 20),
    (dv, 'DVIRs submitted of those required', '%', 'at_least', 'Driver', '', 'Monthly roll-up', 10),
    (am, 'Accessory checks done of those scheduled', '%', 'at_least', 'Crew', '', 'Monthly roll-up', 10),
    (fb, 'Feedback items from customers', 'count', 'at_least', '', '', 'Monthly roll-up', 10),
    (fb, 'Feedback items from other departments', 'count', 'at_least', '', '', 'Monthly roll-up', 20),
    (fb, 'Feedback items from crew', 'count', 'at_least', '', '', 'Monthly roll-up', 30);

  insert into core.goals (department_id, parent_id, level, title, role, sort) values
    (d, pr, 'individual', 'Complete timesheet every job', 'Driver', 10),
    (d, pr, 'individual', 'Fuel and load the night before', 'Driver', 20),
    (d, dv, 'individual', 'Pre-trip and post-trip DVIR every shift', 'Driver', 30),
    (d, pr, 'individual', 'Complete timesheet every job', 'Crew member', 40),
    (d, pr, 'individual', 'Site notes in the schedule app', 'Crew member', 50),
    (d, am, 'individual', 'Assigned accessory checks', 'Crew member', 60),
    (d, aq, 'individual', 'Quote within ±10% on hours', 'Crew estimator', 70),
    (d, aq, 'individual', 'Quote within ±10% on hours', 'Department manager', 80),
    (d, aq, 'individual', 'Build the Job Performance Report', 'Department manager', 90),
    (d, aq, 'individual', 'Publish the monthly roll-up', 'Department manager', 100);
end $$;
