-- =====================================================================
-- Rexius core — step 10: suppliers behind the products we order
-- ---------------------------------------------------------------------
-- For the PRODUCTION project (fxajnoeoclnbggbkkpxn), after core_001 … 009.
-- Safe to re-run. Only adds; nothing existing changes.
--
-- The Products app gets a Suppliers tab: one sourcing profile per supplier,
-- following the Supply Chain / Inventory "Supplier Sourcing Profile" form
-- (overview, standing, internal ownership, contacts, purchasing, pricing,
-- freight, receiving, risk & backup, annual review). Each profile links to
-- the catalog products and fertilizer items we buy from that supplier.
--
--   core.suppliers           one row per supplier; the form's sections as json
--   core.supplier_contacts   the people we call there
--   core.supplier_pricing    price, spend and volume breaks (cost-gated)
--   core.product_suppliers   which catalog products come from which supplier
--   core.fert_items          + supplier_id (fert_items.supplier stays as text
--                              for Mix Maker; the id is the link)
--   core.supplier_for_products()  "who supplies X" for the other tabs
--
-- WHO SEES WHAT. Anyone signed in reads supplier profiles and contacts, the
-- same as the product list. Prices and spend sit in core.supplier_pricing,
-- read by the people who may see costs (core.can_see_costs). Hub admins and
-- the inventory team (core.can_count_fert) add and edit everything.
-- =====================================================================

create table if not exists core.suppliers (
  id                uuid primary key default gen_random_uuid(),
  name              text not null check (length(btrim(name)) between 1 and 160),
  category          text not null default '' check (length(category) <= 60),   -- Bark, Amendment, Bulk material …
  materials         text not null default '' check (length(materials) <= 300), -- what we buy, in words
  website           text not null default '' check (length(website) <= 200),
  country_of_origin text not null default '' check (length(country_of_origin) <= 120),
  ship_from         text not null default '' check (length(ship_from) <= 300),
  address           text not null default '' check (length(address) <= 300),
  context           text not null default '' check (length(context) <= 2000),
  -- The form's sections, kept as they are filled in. Keys match products/suppliers.js.
  standing          jsonb not null default '{}'::jsonb,   -- buyerSize, priority, priorityNotes, yearsWorking, health, notes
  ownership         jsonb not null default '{}'::jsonb,   -- decisionOwner, orderPlacer, dayToDay, informants[], notifyPlaced, notifyReceived
  purchasing        jsonb not null default '{}'::jsonb,   -- avgOrderQty, uom, pattern, fullSeason, buffer, bufferAmount, bufferSetBy, notes
  logistics         jsonb not null default '{}'::jsonb,   -- freightArrangedBy, freightIncluded, fuelSurcharge, surchargeCalc, originComplications, originNotes, documentation[], leadTime, carrier, notes
  receiving         jsonb not null default '{}'::jsonb,   -- location, bin, specialEquipment, equipment, advanceNotice, noticeDetails, minMax, signoff, notes
  risk              jsonb not null default '{}'::jsonb,   -- level, vulnerability, backup, backupSupplier, reorderTrigger, failureHistory, notes
  review            jsonb not null default '{}'::jsonb,   -- frequency, leader, lastNegotiation, contractDates, satisfied, switchTriggers, singlePersonKnowledge, other
  meta              jsonb not null default '{}'::jsonb,   -- completedBy, dateCompleted, lastReviewed, source
  active            boolean not null default true,
  created_at        timestamptz not null default now(),
  updated_at        timestamptz not null default now(),
  updated_by        uuid references auth.users(id) on delete set null,
  constraint suppliers_sections_are_objects check (
    jsonb_typeof(standing) = 'object' and jsonb_typeof(ownership) = 'object' and jsonb_typeof(purchasing) = 'object'
    and jsonb_typeof(logistics) = 'object' and jsonb_typeof(receiving) = 'object' and jsonb_typeof(risk) = 'object'
    and jsonb_typeof(review) = 'object' and jsonb_typeof(meta) = 'object')
);
create unique index if not exists suppliers_name_uq on core.suppliers (core.norm_name(name));

create table if not exists core.supplier_contacts (
  id            uuid primary key default gen_random_uuid(),
  supplier_id   uuid not null references core.suppliers(id) on delete cascade,
  kind          text not null default 'Other' check (kind in ('Primary', 'Secondary', 'Logistics / Freight', 'Other')),
  name          text not null default '' check (length(name) <= 160),
  title         text not null default '' check (length(title) <= 160),
  phone         text not null default '' check (length(phone) <= 60),
  email         text not null default '' check (length(email) <= 160),
  relationship  text not null default '' check (length(relationship) <= 60),  -- Close friend / trusted, Acquaintance, Near retirement, New contact
  notes         text not null default '' check (length(notes) <= 500),
  sort          int  not null default 0
);
create index if not exists supplier_contacts_supplier on core.supplier_contacts (supplier_id, sort);

create table if not exists core.supplier_pricing (
  supplier_id     uuid primary key references core.suppliers(id) on delete cascade,
  annual_spend    text not null default '' check (length(annual_spend) <= 300),    -- "2025: $129,925.04; 2026 YTD: …"
  current_price   text not null default '' check (length(current_price) <= 2000),  -- per unit / UOM, one line per product
  pricing_type    text not null default '' check (pricing_type in ('', 'Fixed contract', 'Negotiated per order', 'Market-based', 'Mixed')),
  volume_breaks   jsonb not null default '[]'::jsonb check (jsonb_typeof(volume_breaks) = 'array'), -- [{qty, price, notes}]
  hit_thresholds  text not null default '' check (hit_thresholds in ('', 'Yes', 'No', 'Sometimes')),
  notes           text not null default '' check (length(notes) <= 2000),
  updated_at      timestamptz not null default now(),
  updated_by      uuid references auth.users(id) on delete set null
);

create table if not exists core.product_suppliers (
  product_id   uuid not null references core.products(id) on delete cascade,
  supplier_id  uuid not null references core.suppliers(id) on delete cascade,
  is_primary   boolean not null default false,
  notes        text not null default '' check (length(notes) <= 300),
  primary key (product_id, supplier_id)
);
create index if not exists product_suppliers_supplier on core.product_suppliers (supplier_id);

alter table core.fert_items
  add column if not exists supplier_id uuid references core.suppliers(id) on delete set null;
create index if not exists fert_items_supplier on core.fert_items (supplier_id);

-- Stamp who last changed a profile.
create or replace function core.suppliers_stamp()
returns trigger language plpgsql set search_path = ''
as $$
begin
  new.updated_at := now();
  new.updated_by := auth.uid();
  return new;
end $$;
drop trigger if exists suppliers_stamp on core.suppliers;
create trigger suppliers_stamp before insert or update on core.suppliers
  for each row execute function core.suppliers_stamp();
drop trigger if exists supplier_pricing_stamp on core.supplier_pricing;
create trigger supplier_pricing_stamp before insert or update on core.supplier_pricing
  for each row execute function core.suppliers_stamp();

-- "Who supplies this?" for a list of products, in one call.
create or replace function core.supplier_for_products(ids uuid[])
returns table (product_id uuid, supplier_id uuid, supplier_name text, is_primary boolean)
language sql stable set search_path = ''
as $$
  select ps.product_id, s.id, s.name, ps.is_primary
  from core.product_suppliers ps
  join core.suppliers s on s.id = ps.supplier_id
  where ps.product_id = any (ids) and s.active
  order by ps.is_primary desc, s.name;
$$;

-- ---------------------------------------------------------------------
-- Row-level security
-- ---------------------------------------------------------------------
alter table core.suppliers         enable row level security;
alter table core.supplier_contacts enable row level security;
alter table core.supplier_pricing  enable row level security;
alter table core.product_suppliers enable row level security;

drop policy if exists suppliers_read  on core.suppliers;
drop policy if exists suppliers_write on core.suppliers;
create policy suppliers_read  on core.suppliers for select to authenticated using (true);
create policy suppliers_write on core.suppliers for all to authenticated
  using ((select core.can_count_fert())) with check ((select core.can_count_fert()));

drop policy if exists supplier_contacts_read  on core.supplier_contacts;
drop policy if exists supplier_contacts_write on core.supplier_contacts;
create policy supplier_contacts_read  on core.supplier_contacts for select to authenticated using (true);
create policy supplier_contacts_write on core.supplier_contacts for all to authenticated
  using ((select core.can_count_fert())) with check ((select core.can_count_fert()));

drop policy if exists supplier_pricing_read  on core.supplier_pricing;
drop policy if exists supplier_pricing_write on core.supplier_pricing;
create policy supplier_pricing_read  on core.supplier_pricing for select to authenticated
  using ((select core.can_see_costs()));
create policy supplier_pricing_write on core.supplier_pricing for all to authenticated
  using ((select core.can_count_fert())) with check ((select core.can_count_fert()));

drop policy if exists product_suppliers_read  on core.product_suppliers;
drop policy if exists product_suppliers_write on core.product_suppliers;
create policy product_suppliers_read  on core.product_suppliers for select to authenticated using (true);
create policy product_suppliers_write on core.product_suppliers for all to authenticated
  using ((select core.can_count_fert())) with check ((select core.can_count_fert()));

revoke all on core.suppliers, core.supplier_contacts, core.supplier_pricing, core.product_suppliers from anon, public;
grant select, insert, update, delete on core.suppliers, core.supplier_contacts, core.supplier_pricing, core.product_suppliers to authenticated;
revoke all on function core.supplier_for_products(uuid[]), core.suppliers_stamp() from anon, public;
grant execute on function core.supplier_for_products(uuid[]) to authenticated;

-- =====================================================================
-- STARTING LIST — the eight sourcing profiles filled in by hand (Oct 2026),
-- plus a bare row for every supplier already named on a fertilizer item.
-- A supplier is only added when its name is new, so re-running never
-- overwrites what the team has since changed.
-- =====================================================================

do $seed$
declare sid uuid;
begin

  -- Keller Lumber
  if not exists (select 1 from core.suppliers where core.norm_name(name) = core.norm_name('Keller Lumber')) then
    insert into core.suppliers (name, category, materials, website, country_of_origin, ship_from, address, context,
                                standing, ownership, purchasing, logistics, receiving, risk, review, meta)
    values ('Keller Lumber', 'Bulk material', 'Chips', 'kellerlumberco.com', 'USA', 'Roseburg, OR', '4418 N.E. Stephens Street, Roseburg, OR 97470', '',
            '{"buyerSize": "", "priority": "Situational", "priorityNotes": "", "yearsWorking": "10+ years", "health": "Solid", "notes": ""}'::jsonb, '{"decisionOwner": "Mike Gordy", "orderPlacer": "Mike Gordy", "dayToDay": "", "informants": [], "notifyPlaced": "N/A", "notifyReceived": "N/A"}'::jsonb, '{"avgOrderQty": "Truckload", "uom": "Units", "pattern": "As needed", "fullSeason": "", "buffer": "", "bufferAmount": "", "bufferSetBy": "", "notes": ""}'::jsonb, '{"freightArrangedBy": "Supplier arranges it", "freightIncluded": "Yes", "fuelSurcharge": "", "surchargeCalc": "", "originComplications": "No", "originNotes": "", "documentation": ["Bill of lading"], "leadTime": "1 week", "carrier": "", "notes": ""}'::jsonb, '{"location": "#03 Bulk Chip Bin", "bin": "", "specialEquipment": "Yes", "equipment": "Truck dump", "advanceNotice": "No", "noticeDetails": "", "minMax": "130 units max", "signoff": "N/A", "notes": "N/A"}'::jsonb, '{"level": "Medium", "vulnerability": "Bulk material supply — market demand", "backup": "No", "backupSupplier": "", "reorderTrigger": "20 units", "failureHistory": "", "notes": ""}'::jsonb, '{"frequency": "", "leader": "", "lastNegotiation": "", "contractDates": "", "satisfied": "Yes", "switchTriggers": "", "singlePersonKnowledge": "Contact / order process", "other": ""}'::jsonb, '{"completedBy": "", "dateCompleted": "", "lastReviewed": "", "source": "Handwritten profile, scanned Oct 2026"}'::jsonb)
    returning id into sid;
    insert into core.supplier_pricing (supplier_id, annual_spend, current_price, pricing_type, volume_breaks, hit_thresholds, notes)
    values (sid, '2025: $129,925.04', '', 'Market-based', '[]'::jsonb, '', '');
    insert into core.supplier_contacts (supplier_id, kind, name, title, phone, email, relationship, notes, sort) values (sid, 'Primary', 'Lenny', 'Product Logistics', '541-733-9079', '', 'Acquaintance', '', 0);
  end if;

  -- Marion Ag
  if not exists (select 1 from core.suppliers where core.norm_name(name) = core.norm_name('Marion Ag')) then
    insert into core.suppliers (name, category, materials, website, country_of_origin, ship_from, address, context,
                                standing, ownership, purchasing, logistics, receiving, risk, review, meta)
    values ('Marion Ag', 'Amendment', 'Fertilizer', 'marionag.com', '', '18745 Butteville Rd, Aurora, OR 97002; 9400 St Paul Hwy, Aurora, OR 97002', 'Admin office: 7746 St Paul Hwy, St Paul, OR 97137', '',
            '{"buyerSize": "", "priority": "Situational", "priorityNotes": "", "yearsWorking": "10+ years", "health": "Solid", "notes": ""}'::jsonb, '{"decisionOwner": "Mike Gordy", "orderPlacer": "Mike Gordy", "dayToDay": "", "informants": [], "notifyPlaced": "Trucking, Accounts Payable", "notifyReceived": "Mike Gordy"}'::jsonb, '{"avgOrderQty": "26 pallets", "uom": "Totes / bags", "pattern": "As needed", "fullSeason": "No", "buffer": "", "bufferAmount": "", "bufferSetBy": "", "notes": ""}'::jsonb, '{"freightArrangedBy": "We arrange it", "freightIncluded": "No — billed separately", "fuelSurcharge": "", "surchargeCalc": "", "originComplications": "No", "originNotes": "", "documentation": ["Bill of lading"], "leadTime": "1–2 weeks", "carrier": "In-house", "notes": ""}'::jsonb, '{"location": "#03 Fertilizer Warehouse", "bin": "Non-organic warehouse", "specialEquipment": "Yes", "equipment": "Forklift", "advanceNotice": "Yes", "noticeDetails": "Day of — Trucking / Mike Gordy", "minMax": "Min for totes: 15; min for bags: 2 pallets", "signoff": "#03 personnel", "notes": ""}'::jsonb, '{"level": "Low", "vulnerability": "Timing — materials supply", "backup": "", "backupSupplier": "", "reorderTrigger": "15 totes; 2 pallets of bags", "failureHistory": "", "notes": ""}'::jsonb, '{"frequency": "", "leader": "", "lastNegotiation": "", "contractDates": "", "satisfied": "Yes", "switchTriggers": "", "singlePersonKnowledge": "Ordering process", "other": ""}'::jsonb, '{"completedBy": "", "dateCompleted": "", "lastReviewed": "", "source": "Handwritten profile, scanned Oct 2026"}'::jsonb)
    returning id into sid;
    insert into core.supplier_pricing (supplier_id, annual_spend, current_price, pricing_type, volume_breaks, hit_thresholds, notes)
    values (sid, '', 'Rexius 3-1-2: tote $805.84, bag $21.74
4-Way Lime: tote $536.00, bag $14.69
Lime Mini Prill: tote $306.00, bag $8.40', 'Market-based', '[]'::jsonb, '', '');
    insert into core.supplier_contacts (supplier_id, kind, name, title, phone, email, relationship, notes, sort) values (sid, 'Primary', 'Sarah Spalding', 'Marion Ag support team', '503-633-4561', 'support@marionag.com', '', '', 0);
    insert into core.supplier_contacts (supplier_id, kind, name, title, phone, email, relationship, notes, sort) values (sid, 'Secondary', 'Ashlee', 'Marion Ag support team', '503-633-4561', 'support@marionag.com', '', '', 1);
    insert into core.supplier_contacts (supplier_id, kind, name, title, phone, email, relationship, notes, sort) values (sid, 'Logistics / Freight', 'In house (Rexius trucking)', '', '', '', '', '', 2);
  end if;

  -- Milann Farms Trucking
  if not exists (select 1 from core.suppliers where core.norm_name(name) = core.norm_name('Milann Farms Trucking')) then
    insert into core.suppliers (name, category, materials, website, country_of_origin, ship_from, address, context,
                                standing, ownership, purchasing, logistics, receiving, risk, review, meta)
    values ('Milann Farms Trucking', 'Amendment', 'Pumice; Trucking', '', 'USA', '', '61535 S Hwy 97, Ste 5, Box 354, Bend, OR 97702', '',
            '{"buyerSize": "", "priority": "Situational", "priorityNotes": "", "yearsWorking": "5+ years", "health": "Solid", "notes": ""}'::jsonb, '{"decisionOwner": "Mike Gordy", "orderPlacer": "Mike Gordy", "dayToDay": "", "informants": [], "notifyPlaced": "N/A", "notifyReceived": "N/A"}'::jsonb, '{"avgOrderQty": "Truck", "uom": "Tons", "pattern": "As needed", "fullSeason": "No", "buffer": "", "bufferAmount": "", "bufferSetBy": "", "notes": ""}'::jsonb, '{"freightArrangedBy": "Supplier arranges it", "freightIncluded": "Yes", "fuelSurcharge": "Yes", "surchargeCalc": "", "originComplications": "", "originNotes": "", "documentation": ["Bill of lading"], "leadTime": "1–2 weeks", "carrier": "", "notes": ""}'::jsonb, '{"location": "#03 Custom mix pads", "bin": "Lower and Upper Pumice Bins, #03", "specialEquipment": "No", "equipment": "", "advanceNotice": "No", "noticeDetails": "", "minMax": "", "signoff": "", "notes": ""}'::jsonb, '{"level": "Low", "vulnerability": "Timing", "backup": "Yes", "backupSupplier": "JF Rodriguez", "reorderTrigger": "Upper bin: 30 units; lower bin: 20 units", "failureHistory": "", "notes": ""}'::jsonb, '{"frequency": "", "leader": "", "lastNegotiation": "", "contractDates": "", "satisfied": "Yes", "switchTriggers": "", "singlePersonKnowledge": "Order contact", "other": ""}'::jsonb, '{"completedBy": "", "dateCompleted": "", "lastReviewed": "", "source": "Handwritten profile, scanned Oct 2026"}'::jsonb)
    returning id into sid;
    insert into core.supplier_pricing (supplier_id, annual_spend, current_price, pricing_type, volume_breaks, hit_thresholds, notes)
    values (sid, '2025: $69,385.61', '', '', '[]'::jsonb, '', '');
    insert into core.supplier_contacts (supplier_id, kind, name, title, phone, email, relationship, notes, sort) values (sid, 'Primary', 'Jamie McCright', 'Owner', '541-420-7124', '', 'Acquaintance', '', 0);
  end if;

  -- NW Bark
  if not exists (select 1 from core.suppliers where core.norm_name(name) = core.norm_name('NW Bark')) then
    insert into core.suppliers (name, category, materials, website, country_of_origin, ship_from, address, context,
                                standing, ownership, purchasing, logistics, receiving, risk, review, meta)
    values ('NW Bark', 'Bark', 'Deco Nuggets; Mini Nuggets; Pebble', '', 'USA — Boring, OR', 'Boring, OR', '29570 SE Wally Rd, Boring, OR', '',
            '{"buyerSize": "Medium", "priority": "Yes", "priorityNotes": "Priority on Deco nuggets if more than 1 load available", "yearsWorking": "Consistently 6–7 years", "health": "Strong", "notes": "Rusty used to communicate with Bill; Kevin takes over."}'::jsonb, '{"decisionOwner": "Kevin Roemer (Mike orders mini-nuggets through Kevin)", "orderPlacer": "Kevin Roemer", "dayToDay": "Kevin Roemer", "informants": [{"name": "Bill Walsh Jr.", "role": "President / CEO (NW Bark)", "provides": "Point of contact for ordering"}], "notifyPlaced": "Mike, Yard 1", "notifyReceived": "Kevin + Yard 1"}'::jsonb, '{"avgOrderQty": "In season 2–4 loads/week; out of season 1–2 loads/week", "uom": "Units / truckload", "pattern": "As needed", "fullSeason": "Yes", "buffer": "No", "bufferAmount": "", "bufferSetBy": "", "notes": "Mike / Dan project how much pebble for OBB. Deco — as needed for orchid bark."}'::jsonb, '{"freightArrangedBy": "We arrange it", "freightIncluded": "No — billed separately", "fuelSurcharge": "Yes", "surchargeCalc": "11% — with hauler (Bowers)", "originComplications": "No", "originNotes": "", "documentation": ["Bill of lading"], "leadTime": "Weekly ordering, no issues", "carrier": "Bowers Trucking", "notes": ""}'::jsonb, '{"location": "Yard 1 / specialty alley", "bin": "Yard 1 bins/piles + Jumbo bins", "specialEquipment": "No", "equipment": "", "advanceNotice": "No", "noticeDetails": "", "minMax": "Keep barn filled; Mike coordinates mini-nuggets (Pebble)", "signoff": "Yard 1 — driver leaves invoice in scale shack; Kevin orders", "notes": ""}'::jsonb, '{"level": "Medium", "vulnerability": "None — Deco = Jumbo orchid, so we have a backup", "backup": "Yes", "backupSupplier": "Pac Fibre (Jumbo)", "reorderTrigger": "Space in barn", "failureHistory": "Use Pac Fibre if NW Bark down", "notes": "Deco can be hard if they have breakdowns"}'::jsonb, '{"frequency": "Bill + Kevin talk 2–4 times/month", "leader": "Kevin Roemer", "lastNegotiation": "March 2026 — general increase on price list", "contractDates": "No", "satisfied": "Yes", "switchTriggers": "They offset Jumbo orchid; no issues", "singlePersonKnowledge": "No", "other": "No"}'::jsonb, '{"completedBy": "Kevin Roemer", "dateCompleted": "2026-07-27", "lastReviewed": "", "source": "Handwritten profile, scanned Oct 2026"}'::jsonb)
    returning id into sid;
    insert into core.supplier_pricing (supplier_id, annual_spend, current_price, pricing_type, volume_breaks, hit_thresholds, notes)
    values (sid, '2025: $165,935; 2026 YTD: $125,440', 'Deco: $170/unit
Mini nuggets: $130/unit', 'Fixed contract', '[]'::jsonb, 'No', '');
    insert into core.supplier_contacts (supplier_id, kind, name, title, phone, email, relationship, notes, sort) values (sid, 'Primary', 'Bill Walsh Jr.', 'CEO / President', '503-807-2262', 'BillW@NWBark.com', 'Close friend / trusted', '', 0);
  end if;

  -- Oregon Biochar Solutions
  if not exists (select 1 from core.suppliers where core.norm_name(name) = core.norm_name('Oregon Biochar Solutions')) then
    insert into core.suppliers (name, category, materials, website, country_of_origin, ship_from, address, context,
                                standing, ownership, purchasing, logistics, receiving, risk, review, meta)
    values ('Oregon Biochar Solutions', 'Bio-char (specialty)', 'Bio-char', 'www.chardirect.com', 'USA — Central Point, OR', 'Central Point, OR', '2350 Avenue G, White City, OR 97503', 'Also noted on the form as “Bio-Mass One”.',
            '{"buyerSize": "Medium", "priority": "Yes", "priorityNotes": "Volume pricing; long-term relationship via Jordan", "yearsWorking": "10 years", "health": "Strong", "notes": "Jordan has the relationship and talks with them."}'::jsonb, '{"decisionOwner": "Jordan", "orderPlacer": "Kevin Roemer", "dayToDay": "Jordan", "informants": [], "notifyPlaced": "Kevin, Mike, Yard 1", "notifyReceived": "Kevin"}'::jsonb, '{"avgOrderQty": "1 truckload (75–90 yards)", "uom": "Yards", "pattern": "As needed", "fullSeason": "No", "buffer": "No", "bufferAmount": "", "bufferSetBy": "", "notes": "Switched from washing in totes to bulk; still keep totes for customers who order them."}'::jsonb, '{"freightArrangedBy": "We arrange it", "freightIncluded": "No — billed separately", "fuelSurcharge": "Yes", "surchargeCalc": "11% from C-Ray", "originComplications": "No", "originNotes": "", "documentation": ["Bill of lading"], "leadTime": "A week or so", "carrier": "C-Ray Trucking (bulk); Rexius (totes)", "notes": ""}'::jsonb, '{"location": "Covered bin down specialty", "bin": "First bin, specialty alley", "specialEquipment": "No", "equipment": "", "advanceNotice": "Yes", "noticeDetails": "Heads-up from trucking, just to know when to expect it", "minMax": "Bin half to quarter full prompts order", "signoff": "Front office", "notes": ""}'::jsonb, '{"level": "Low", "vulnerability": "Customers going direct", "backup": "Yes", "backupSupplier": "Pacific Biochar", "reorderTrigger": "Bin 1/2 to 1/4 full", "failureHistory": "They deliver", "notes": ""}'::jsonb, '{"frequency": "Never — always looking for other suppliers", "leader": "Jordan", "lastNegotiation": "2024", "contractDates": "No", "satisfied": "Yes", "switchTriggers": "Proprietary bio-char sourced; locked down", "singlePersonKnowledge": "Jordan knows the people and has secured the relationship", "other": "No beneficial relationship — Jordan is always searching for other suppliers."}'::jsonb, '{"completedBy": "Kevin Roemer", "dateCompleted": "2026-07-27", "lastReviewed": "", "source": "Handwritten profile, scanned Oct 2026"}'::jsonb)
    returning id into sid;
    insert into core.supplier_pricing (supplier_id, annual_spend, current_price, pricing_type, volume_breaks, hit_thresholds, notes)
    values (sid, '2025: $42,320; 2026 YTD: $20,280', '', 'Mixed', '[]'::jsonb, 'Yes', 'Jordan gets volume pricing. Jordan talks to them on tote / bulk pricing.');
    insert into core.supplier_contacts (supplier_id, kind, name, title, phone, email, relationship, notes, sort) values (sid, 'Primary', 'Betty Straub', 'Sales Manager', '541-275-1169', 'betty@chardirect.com', 'Acquaintance', '', 0);
    insert into core.supplier_contacts (supplier_id, kind, name, title, phone, email, relationship, notes, sort) values (sid, 'Secondary', 'Jennifer Mercado', 'Operations Lead', '650-436-9342', 'jenn@chardirect.com', 'Acquaintance', '', 1);
  end if;

  -- Pac Fibre
  if not exists (select 1 from core.suppliers where core.norm_name(name) = core.norm_name('Pac Fibre')) then
    insert into core.suppliers (name, category, materials, website, country_of_origin, ship_from, address, context,
                                standing, ownership, purchasing, logistics, receiving, risk, review, meta)
    values ('Pac Fibre', 'Bulk', 'Hemlock; Nuggets; Orchid bark; Pebble', 'pacfibresoils.com', 'USA — Washington', 'Longview, WA', '177 Fibre Way, Longview, WA 98632', 'Points of contact: Duane Deneese, Mark House.',
            '{"buyerSize": "Large", "priority": "Yes", "priorityNotes": "Last-minute loads; hemlock priority; nugget priority; special mixes (pre-screened pebble for Roxy)", "yearsWorking": "20+ years", "health": "Strong", "notes": "Dan + Duane started it; Calvin revives back hauls; Kevin coordinates with Duane + Mark now. Meet every August at the Far West show."}'::jsonb, '{"decisionOwner": "Kevin Roemer, Dan Sutton", "orderPlacer": "Kevin Roemer", "dayToDay": "Kevin Roemer", "informants": [{"name": "Dan Sutton", "role": "V.P.", "provides": "Pricing, negotiating"}, {"name": "Mike Gordy", "role": "Production Manager", "provides": "Inventory; asks Kevin to order"}], "notifyPlaced": "Kevin / Mike / Calvin / Dan", "notifyReceived": "Kevin / Mike"}'::jsonb, '{"avgOrderQty": "4–5 truckloads/week", "uom": "Units / full truck", "pattern": "Full season upfront; As needed", "fullSeason": "Yes", "buffer": "Sometimes", "bufferAmount": "Extra truckload / 2 on ground", "bufferSetBy": "Kevin / Mike", "notes": "Order from them year-round and product differs: orchid bark year-round; hemlock in season; medium nugget in season."}'::jsonb, '{"freightArrangedBy": "We arrange it", "freightIncluded": "Yes", "fuelSurcharge": "Yes", "surchargeCalc": "As of 2026", "originComplications": "No", "originNotes": "", "documentation": ["Bill of lading", "Back haul"], "leadTime": "", "carrier": "", "notes": ""}'::jsonb, '{"location": "Coburg, OR", "bin": "Yard 1, specialty", "specialEquipment": "No", "equipment": "", "advanceNotice": "Yes", "noticeDetails": "Kevin orders a week in advance, +/- a day or two", "minMax": "Spring/summer: hemlock 30–40 units, nuggets 20 units. Orchid bark: when barn is low; stock up before winter.", "signoff": "Front office — Kevin, Nate, Joey", "notes": ""}'::jsonb, '{"level": "Low", "vulnerability": "N/A", "backup": "Yes", "backupSupplier": "NW Bark / Sierra Pacific", "reorderTrigger": "Hemlock / nuggets: 20 units. Orchid bark: low barn inventory.", "failureHistory": "They are on it; no issues", "notes": ""}'::jsonb, '{"frequency": "Far West show every August", "leader": "Kevin Roemer / Dan Sutton", "lastNegotiation": "Aug 2025 / Jan 2026 — negotiated price for fines for OBB mix. Came down significantly because they had a large inventory.", "contractDates": "Price changes usually happen in December", "satisfied": "Yes", "switchTriggers": "N/A — won’t and shouldn’t switch", "singlePersonKnowledge": "No", "other": "No"}'::jsonb, '{"completedBy": "Kevin Roemer", "dateCompleted": "2026-07-27", "lastReviewed": "", "source": "Handwritten profile, scanned Oct 2026"}'::jsonb)
    returning id into sid;
    insert into core.supplier_pricing (supplier_id, annual_spend, current_price, pricing_type, volume_breaks, hit_thresholds, notes)
    values (sid, '', 'See Pac Fibre price list', 'Mixed', '[{"qty": "Year round", "price": "Depends on product", "notes": ""}]'::jsonb, '', 'Pricing comes out in December. Talks about supply, new products and pricing start in August.');
    insert into core.supplier_contacts (supplier_id, kind, name, title, phone, email, relationship, notes, sort) values (sid, 'Primary', 'Duane Deneese', 'General Manager', '360-430-3464', 'ddeneese@pacificfibre.com', 'Close friend / trusted', 'Great human; relationship and happy to have him in our corner.', 0);
    insert into core.supplier_contacts (supplier_id, kind, name, title, phone, email, relationship, notes, sort) values (sid, 'Secondary', 'Mark House', 'Dispatch / Sales', '360-957-2597', 'mhouse@pacfibre.com', 'Close friend / trusted', 'Great guy; text works great.', 1);
  end if;

  -- Silbrico / Supreme
  if not exists (select 1 from core.suppliers where core.norm_name(name) = core.norm_name('Silbrico / Supreme')) then
    insert into core.suppliers (name, category, materials, website, country_of_origin, ship_from, address, context,
                                standing, ownership, purchasing, logistics, receiving, risk, review, meta)
    values ('Silbrico / Supreme', 'Amendment', 'Perlite', 'silbrico.com', 'USA', 'Portland, OR', '4600 N Suttle Rd, Portland, OR 97217', '',
            '{"buyerSize": "", "priority": "Situational", "priorityNotes": "", "yearsWorking": "10+ years", "health": "Strong", "notes": ""}'::jsonb, '{"decisionOwner": "Mike Gordy / Dan Sutton", "orderPlacer": "Mike Gordy / Dan Sutton", "dayToDay": "N/A", "informants": [{"name": "Dan Sutton", "role": "V.P.", "provides": "Company relationship"}], "notifyPlaced": "Trucking / Accounts Payable", "notifyReceived": "Mike Gordy"}'::jsonb, '{"avgOrderQty": "26 pallets", "uom": "Totes / bags", "pattern": "As needed", "fullSeason": "No", "buffer": "", "bufferAmount": "", "bufferSetBy": "", "notes": "As needed"}'::jsonb, '{"freightArrangedBy": "We arrange it", "freightIncluded": "No — billed separately", "fuelSurcharge": "", "surchargeCalc": "", "originComplications": "No", "originNotes": "", "documentation": ["Bill of lading"], "leadTime": "1–2 weeks", "carrier": "In-house", "notes": ""}'::jsonb, '{"location": "#03 Custom mix production sites", "bin": "", "specialEquipment": "Yes", "equipment": "Forklift", "advanceNotice": "Yes", "noticeDetails": "Day of — Dept #03 and Trucking", "minMax": "", "signoff": "#03 personnel", "notes": ""}'::jsonb, '{"level": "Low", "vulnerability": "Timing", "backup": "Yes", "backupSupplier": "", "reorderTrigger": "20 pallets of totes; 3 pallets of bags", "failureHistory": "", "notes": ""}'::jsonb, '{"frequency": "", "leader": "", "lastNegotiation": "", "contractDates": "", "satisfied": "Yes", "switchTriggers": "", "singlePersonKnowledge": "", "other": ""}'::jsonb, '{"completedBy": "", "dateCompleted": "", "lastReviewed": "", "source": "Handwritten profile, scanned Oct 2026"}'::jsonb)
    returning id into sid;
    insert into core.supplier_pricing (supplier_id, annual_spend, current_price, pricing_type, volume_breaks, hit_thresholds, notes)
    values (sid, '2025: $62,840.40', 'Medium: totes $282.00, bags $11.40
Coarse: totes $282.00, bags $11.40', 'Market-based', '[]'::jsonb, '', '');
    insert into core.supplier_contacts (supplier_id, kind, name, title, phone, email, relationship, notes, sort) values (sid, 'Primary', 'Alan Kiraly', 'Sales Manager', '503-286-4333', 'akiraly@silbrico.com', 'Acquaintance', '', 0);
    insert into core.supplier_contacts (supplier_id, kind, name, title, phone, email, relationship, notes, sort) values (sid, 'Secondary', 'Mariah Stevens', 'Logistics', '', 'supportpdx@silbrico.com', '', '', 1);
    insert into core.supplier_contacts (supplier_id, kind, name, title, phone, email, relationship, notes, sort) values (sid, 'Logistics / Freight', 'In house (Rexius trucking)', '', '', '', '', '', 2);
  end if;

  -- Stutzmans / J&D Fertilizers, Ltd
  if not exists (select 1 from core.suppliers where core.norm_name(name) = core.norm_name('Stutzmans / J&D Fertilizers, Ltd')) then
    insert into core.suppliers (name, category, materials, website, country_of_origin, ship_from, address, context,
                                standing, ownership, purchasing, logistics, receiving, risk, review, meta)
    values ('Stutzmans / J&D Fertilizers, Ltd', 'Amendment', 'Fertilizer', 'stutzman.us.com', 'USA', '9205 S Kraxberger Rd, Canby, OR 97013', '9205 S Kraxberger Rd, Canby, OR 97013', '',
            '{"buyerSize": "", "priority": "Situational", "priorityNotes": "", "yearsWorking": "10+ years", "health": "Solid", "notes": ""}'::jsonb, '{"decisionOwner": "Mike Gordy", "orderPlacer": "Mike Gordy", "dayToDay": "N/A", "informants": [{"name": "Joe Arbuckle", "role": "", "provides": "Purchase"}], "notifyPlaced": "Accounts Payable, Trucking", "notifyReceived": "#03 personnel, Mike Gordy"}'::jsonb, '{"avgOrderQty": "26 pallets", "uom": "Totes / bags", "pattern": "As needed", "fullSeason": "No", "buffer": "", "bufferAmount": "", "bufferSetBy": "", "notes": ""}'::jsonb, '{"freightArrangedBy": "We arrange it", "freightIncluded": "No — billed separately", "fuelSurcharge": "", "surchargeCalc": "", "originComplications": "No", "originNotes": "", "documentation": ["Bill of lading"], "leadTime": "1–2 weeks", "carrier": "In-house", "notes": ""}'::jsonb, '{"location": "#03 Fertilizer Warehouse", "bin": "Organic warehouse", "specialEquipment": "Yes", "equipment": "Forklift", "advanceNotice": "Yes", "noticeDetails": "Day of", "minMax": "Min 10 totes; 2 pallets of bags", "signoff": "#03 personnel", "notes": ""}'::jsonb, '{"level": "Low", "vulnerability": "Timing — availability", "backup": "No", "backupSupplier": "", "reorderTrigger": "Min 10 totes; 2 pallets of bags", "failureHistory": "", "notes": ""}'::jsonb, '{"frequency": "", "leader": "", "lastNegotiation": "", "contractDates": "", "satisfied": "Yes", "switchTriggers": "", "singlePersonKnowledge": "", "other": ""}'::jsonb, '{"completedBy": "", "dateCompleted": "", "lastReviewed": "", "source": "Handwritten profile, scanned Oct 2026"}'::jsonb)
    returning id into sid;
    insert into core.supplier_pricing (supplier_id, annual_spend, current_price, pricing_type, volume_breaks, hit_thresholds, notes)
    values (sid, '2025: $29,450', 'Totes: $304.00
Bags: $6.67', 'Market-based', '[]'::jsonb, '', '');
    insert into core.supplier_contacts (supplier_id, kind, name, title, phone, email, relationship, notes, sort) values (sid, 'Primary', 'Kim', 'Logistic support', '503-266-4610', 'stutzmans@canby.com', 'Acquaintance', '', 0);
    insert into core.supplier_contacts (supplier_id, kind, name, title, phone, email, relationship, notes, sort) values (sid, 'Secondary', 'Brooklyn Eldred', 'Logistic support', '503-266-4610', 'brooklyn@stutzmans.us.com', 'Acquaintance', '', 1);
    insert into core.supplier_contacts (supplier_id, kind, name, title, phone, email, relationship, notes, sort) values (sid, 'Logistics / Freight', 'In house (Rexius trucking)', '', '', '', '', '', 2);
  end if;

  -- Suppliers already named on fertilizer items (Premier, Sunterra, DTE …): a bare row each, to fill in later.
  insert into core.suppliers (name, category, meta)
  select distinct btrim(f.supplier), 'Fertilizer', '{"source":"Named on a fertilizer item"}'::jsonb
  from core.fert_items f
  where btrim(f.supplier) <> ''
    and not exists (select 1 from core.suppliers s where core.norm_name(s.name) = core.norm_name(f.supplier));

  -- Link fertilizer items to the supplier they already name.
  update core.fert_items f
     set supplier_id = s.id
    from core.suppliers s
   where f.supplier_id is null and btrim(f.supplier) <> '' and core.norm_name(s.name) = core.norm_name(f.supplier);

  -- Fertilizer items the profiles cover (by product name). Only where nothing is set yet.
  update core.fert_items f set supplier_id = s.id, supplier = case when f.supplier = '' then s.name else f.supplier end
    from core.suppliers s
   where f.supplier_id is null and (
         (s.name = 'Marion Ag' and f.name ilike '4 Way Lime%')
      or (s.name = 'Silbrico / Supreme' and f.name ilike 'Perlite % Medium'));

  -- Catalog products the profiles cover. A starting point for the team to confirm.
  insert into core.product_suppliers (product_id, supplier_id, is_primary)
  select p.id, s.id, x.prim
  from (values
      ('Pumice', 'Milann Farms Trucking', true),
      ('Decobark Nuggets', 'NW Bark', true),
      ('Decobark Nuggets', 'Pac Fibre', false),
      ('Premium Hemlock Bark Mulch', 'Pac Fibre', true)
    ) as x(product, supplier, prim)
  join core.products p on core.norm_name(p.name) = core.norm_name(x.product)
  join core.suppliers s on core.norm_name(s.name) = core.norm_name(x.supplier)
  on conflict do nothing;
end
$seed$;
