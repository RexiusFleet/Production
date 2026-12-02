-- =====================================================================
-- Rexius core — step 11: Dan's 2026 supplier list folded into Suppliers
-- ---------------------------------------------------------------------
-- For the PRODUCTION project, after core_010. Safe to re-run. Only adds
-- and fills blanks: a supplier is created when its name is new, a contact
-- is added when that name is not yet on the supplier, and a field is set
-- only where the profile left it empty. Nothing already filled in changes.
--
-- Source: "Dan Supplier List 2026" (Unless noted otherwise, Dan orders all
-- supplies listed.) The list's items go under "Additional context" so the
-- profile says what is bought there; items are not catalog products.
-- =====================================================================
do $dan$
declare
  r jsonb; c jsonb; sid uuid; i int;
  rows jsonb := $j$
[
{"name":"Supreme Coco","match":"Supreme Coco","cat":"Coconut Coir","web":"","addr":"554 Sutton Place, Ashland, OR 97520","country":"USA","orders":"Dan Sutton","backup":"","ctx":"Items ordered (Dan's 2026 list): Buffered Coir.","contacts":[{"kind":"Primary","name":"John Hoffman","title":"","phone":"530-401-8180 (cell)","email":"johnwhoff957@gmail.com"},{"kind":"Other","name":"Mukesh Sheoran","title":"Owner","phone":"","email":""}]},
{"name":"Cosmic Connections, LLC","match":"Cosmic","cat":"Coconut Coir","web":"","addr":"","country":"USA","orders":"Dan Sutton","backup":"","ctx":"Items ordered (Dan's 2026 list): Low EC Coir.","contacts":[{"kind":"Primary","name":"John Hoffman","title":"","phone":"Office 541-625-3017; cell 530-401-8180","email":"john@cosmicconnectionsllc.com"}]},
{"name":"Premier Tech Horticulture","match":"Premier","cat":"Peat Moss","web":"","addr":"","country":"USA","orders":"Dan Sutton","backup":"","ctx":"Items ordered (Dan's 2026 list): Pro-Moss Emerald Grower Gr. 55 cu ft; Pro-Moss Emerald Grower Gr. 3.8 cu ft.","contacts":[{"kind":"Primary","name":"Erin Rivers","title":"","phone":"360-771-8281","email":"rive@premiertech.com"}]},
{"name":"Sunterra Horticulture (Profile Products)","match":"Sunterra","cat":"Peat Moss","web":"","addr":"","country":"USA","orders":"Dan Sutton","backup":"","ctx":"Items ordered (Dan's 2026 list): Grower Grade 64 cu ft; Grower Grade TOWERS 135 cu ft.","contacts":[{"kind":"Primary","name":"Shahin Ashraf","title":"","phone":"425-282-7152","email":"sashraf@profileproducts.com"}]},
{"name":"Silbrico / Supreme","match":"Silbrico / Supreme","cat":"","web":"","addr":"","country":"USA","orders":"Mike Gordy","backup":"","ctx":"Items ordered (Dan's 2026 list): Perlite Coarse 60 cu ft tote; Perlite Coarse 4 cu ft bag; Perlite Medium 60 cu ft tote; Perlite Medium 4 cu ft bag; Perlite XLP (only when needed). Dan's list names it Sabrico - Supreme Perlite.","contacts":[{"kind":"Primary","name":"Alan Kiraly","title":"Sales Manager","phone":"503-286-4333 x105","email":"alan@supremeperlite.com"}]},
{"name":"Imerys Perlite USA, Inc.","match":"Imerys Perlite USA, Inc.","cat":"Perlite","web":"","addr":"PO Box 117821, Atlanta, GA 30303-3456","country":"USA","orders":"Dan Sutton","backup":"","ctx":"Items ordered (Dan's 2026 list): Perlite Coarse 60 cu ft tote. Via Hawthorn.","contacts":[{"kind":"Primary","name":"Eric Hammons","title":"","phone":"","email":"eric.hammons@imerys.com"}]},
{"name":"Arzania TRW (Thermorock West)","match":"Arzania TRW (Thermorock West)","cat":"Perlite","web":"","addr":"","country":"USA","orders":"Dan Sutton","backup":"","ctx":"Items ordered (Dan's 2026 list): Bi-Mart Perlite (8 quart bags); Wilco Perlite (8 quart bags). Also the alternate vermiculite source.","contacts":[{"kind":"Primary","name":"Chris Hayward","title":"","phone":"805-315-6456","email":"chris.hayward@thermorock.com"}]},
{"name":"NorCal Perlite/Vermiculite (Tierra)","match":"NorCal Perlite/Vermiculite (Tierra)","cat":"Vermiculite","web":"","addr":"","country":"USA","orders":"Dan Sutton","backup":"Palmetto Vermiculite; Arzania TRW (Thermorock West)","ctx":"Items ordered (Dan's 2026 list): Bi-Mart Vermiculite (8 quart bags); Wilco Vermiculite (8 quart bags).","contacts":[{"kind":"Primary","name":"Kim Stewart","title":"Tierra","phone":"Cell 619-787-7116; office 877-730-0990","email":"kim@tierra.ws"}]},
{"name":"Palmetto Vermiculite","match":"Palmetto Vermiculite","cat":"Vermiculite","web":"","addr":"13089 US-221 South; mail PO Box 178, Woodruff, SC 29388","country":"USA","orders":"Dan Sutton","backup":"","ctx":"Items ordered (Dan's 2026 list): Vermiculite (alternate source). Alternate to NorCal.","contacts":[{"kind":"Primary","name":"Ann Tribble","title":"Sales and Compliance","phone":"Direct 864-969-5209; 800-729-2796; fax 864-969-2939","email":"ann@palmettovermiculite.com"}]},
{"name":"Nurturing Nature Organics","match":"Nurturing Nature Organics","cat":"Worm Castings","web":"www.nurturingnature.ca","addr":"","country":"Canada","orders":"Dan Sutton","backup":"","ctx":"Items ordered (Dan's 2026 list): Nurturing Nature Worm Castings; #2 Castings.","contacts":[{"kind":"Primary","name":"Timothy Tombe","title":"President","phone":"Office 778-755-6820; cell 250-826-0021","email":"sales@nurturingnature.ca"}]},
{"name":"Oregon Biochar Solutions","match":"Oregon Biochar Solutions","cat":"","web":"","addr":"","country":"USA","orders":"Jordan","backup":"","ctx":"Items ordered (Dan's 2026 list): Biochar.","contacts":[{"kind":"Other","name":"Main office","title":"","phone":"541-826-9422","email":""}]},
{"name":"Riverbend Materials","match":"Riverbend Materials","cat":"Loam, Sand","web":"","addr":"","country":"USA","orders":"Dan Sutton","backup":"","ctx":"Items ordered (Dan's 2026 list): Ballfield Loam; Regular Loam; Fill Sand; Biofiltration (Swale) Sand; Greens Sand.","contacts":[{"kind":"Primary","name":"Mark Alberts","title":"","phone":"541-521-6352","email":"mark.alberts@rbmaterials.com"}]},
{"name":"EP Minerals / EnviroTech","match":"EP Minerals / EnviroTech","cat":"Diatomaceous Earth, Calcined Clay","web":"","addr":"","country":"USA","orders":"Dan Sutton","backup":"","ctx":"Items ordered (Dan's 2026 list): DeSect powder for Rosy Soil; DE Fine for Opus Grows mixes; Calcined Clay (large orders; coarser for bonsai, finer for Hayward Mix).","contacts":[{"kind":"Primary","name":"David Curtis","title":"EnviroTech sales rep","phone":"","email":"dbcurtis957@gmail.com"}]},
{"name":"Concentrates, Inc.","match":"Concentrates, Inc.","cat":"Diatomaceous Earth","web":"","addr":"","country":"USA","orders":"Dan Sutton","backup":"","ctx":"Items ordered (Dan's 2026 list): DE Powder - Perma Guard Fossil Shell. Always a backup option if Down to Earth is out of inventory.","contacts":[{"kind":"Primary","name":"Kayla Hale","title":"","phone":"503-234-7501 ext 2","email":"kayla@concentratesnw.com"}]},
{"name":"Down to Earth","match":"DTE","cat":"Organic Fertilizer","web":"","addr":"","country":"USA","orders":"Dan Sutton","backup":"Concentrates, Inc.","ctx":"Items ordered (Dan's 2026 list): OG Soil Mix Fertilizer; Hydro Mix Fertilizer; Whatever Fertilizer; Fish Bone Meal; Kelp (Seaweed) Meal; Other individual ingredients when needed.","contacts":[{"kind":"Primary","name":"Chris Bradway","title":"","phone":"541-393-0758; 541-285-7351","email":"cbradway@downtoearthdistributors.com"},{"kind":"Secondary","name":"Adam Cole","title":"","phone":"541-485-5932","email":"acole@downtoearthdistributors.com"}]},
{"name":"Marion Ag","match":"Marion Ag","cat":"","web":"","addr":"","country":"USA","orders":"Mike Gordy","backup":"","ctx":"Items ordered (Dan's 2026 list): Pro-Pell-it Dolomite Lime; Pro-Pell-it Lime Mini (for bag mixes); 4-Way Lime.","contacts":[{"kind":"Other","name":"David Hicks","title":"","phone":"503-705-3991","email":"support@marionag.com"}]},
{"name":"Columbia Carbonates","match":"Columbia Carbonates","cat":"Limestone","web":"","addr":"","country":"USA","orders":"Dan Sutton","backup":"","ctx":"Items ordered (Dan's 2026 list): Natural Limestone (only 1 pallet on hand at any time); Microna Earthmix 14 (for bag mixes).","contacts":[{"kind":"Primary","name":"Jill Lee","title":"","phone":"360-852-0228","email":"JLee@carbonates.com"}]},
{"name":"WonderChar","match":"WonderChar","cat":"Pecan Nut Biochar","web":"","addr":"","country":"USA","orders":"Dan Sutton","backup":"","ctx":"Items ordered (Dan's 2026 list): PecanChar Natural.","contacts":[{"kind":"Primary","name":"John Satterfield","title":"","phone":"832-449-2193","email":"john@wonderchar.tech"}]},
{"name":"PittMoss","match":"PittMoss","cat":"Pitt Moss","web":"","addr":"","country":"USA","orders":"Dan Sutton","backup":"","ctx":"Items ordered (Dan's 2026 list): PittMoss Plentiful.","contacts":[{"kind":"Primary","name":"Margaret (Maggie) Cullinan","title":"","phone":"888-842-3553","email":"maggie.pittmoss@gmail.com"}]},
{"name":"Bear River Zeolite","match":"Bear River Zeolite","cat":"Zeolite","web":"","addr":"","country":"USA","orders":"Dan Sutton","backup":"","ctx":"Items ordered (Dan's 2026 list): 8 x 40 Zeolite (no current need).","contacts":[{"kind":"Primary","name":"Gretchen Lawrence","title":"","phone":"208-589-3696","email":"glawrence@brzeolite.com"}]},
{"name":"Wilbur Ellis Company","match":"Wilbur Ellis Company","cat":"Wetting Agent","web":"","addr":"","country":"USA","orders":"Dan Sutton","backup":"","ctx":"Items ordered (Dan's 2026 list): Aqua Grow 2000 (for synthetic mixes; order when needed).","contacts":[{"kind":"Primary","name":"Ken Doubrava","title":"","phone":"503-981-3521","email":"kdoubrava@wilburellis.com"}]},
{"name":"dpi Global","match":"dpi Global","cat":"Wetting Agent","web":"","addr":"","country":"USA","orders":"Dan Sutton","backup":"","ctx":"Items ordered (Dan's 2026 list): Penetrate 50 (Yucca for organic mixes; order when needed).","contacts":[{"kind":"Primary","name":"Arius Schiff","title":"","phone":"805-962-9467","email":"aschiff@dpiglobal.com"}]},
{"name":"Coast Bio","match":"Coast Bio","cat":"Mycorrhizae","web":"","addr":"","country":"USA","orders":"Dan Sutton","backup":"","ctx":"Items ordered (Dan's 2026 list): Spore! 60 (single species for Opus mixes); Spore! 4 Species Blend (for Rosy Soil).","contacts":[{"kind":"Primary","name":"Mark Ervin or Marisol Ervin","title":"","phone":"530-214-9390","email":"mark.ervin@coastbio.com"}]},
{"name":"Ewing Outdoor Supply","match":"Ewing Outdoor Supply","cat":"Calcined Clay","web":"","addr":"","country":"USA","orders":"Dan Sutton","backup":"","ctx":"Items ordered (Dan's 2026 list): MVP Calcined Clay (coarser material for bonsai; smaller orders, less than truckload).","contacts":[{"kind":"Primary","name":"Michael Sheahan","title":"","phone":"541-736-9351","email":"msheahan@ewingos.com"}]},
{"name":"Poly Pak (Mercury Plastics)","match":"Poly Pak (Mercury Plastics)","cat":"Poly Bags","web":"www.polypak.com","addr":"2939 E. Washington Blvd., Los Angeles, CA 90023","country":"USA","orders":"Dan Sutton","backup":"","ctx":"Items ordered (Dan's 2026 list): Filthy Rich; Garden Valley; Wilco (large bags); BiMart (large bags); Rogue; Coastal; Opus Grows. Main office 323-264-2400, fax 323-264-2407.","contacts":[{"kind":"Primary","name":"Roxanne Eicholtz","title":"","phone":"Direct 323-981-4810; cell 323-243-2901","email":"REicholtz@polypak.com"}]},
{"name":"Western Packaging","match":"Western Packaging","cat":"Poly Bags","web":"","addr":"3615 Pacific Blvd SW, Albany, OR 97321","country":"USA","orders":"Dan Sutton","backup":"","ctx":"Items ordered (Dan's 2026 list): BiMart Fertilizer bags; Western Green Fertilizer bags; BiMart 8 quart bags; Wilco 8 quart bags; Tote bags.","contacts":[{"kind":"Primary","name":"Scott Birky","title":"","phone":"541-928-3856","email":"scott@westernpackaging.com"},{"kind":"Secondary","name":"Bryen Boes","title":"Assistant","phone":"","email":"bboes@westernpackaging.com"}]},
{"name":"ProAmpac","match":"ProAmpac","cat":"Poly Bags","web":"","addr":"701 A Street NE, PO Box 583, Auburn, WA 98071","country":"USA","orders":"Dan Sutton","backup":"","ctx":"Items ordered (Dan's 2026 list): Wilco 3 cu ft bale; Garden Valley 3 cu ft bale (future orders; needs new art and plates when ordering).","contacts":[{"kind":"Primary","name":"Rich Shaw","title":"","phone":"Cell 206-619-3702","email":"Rich.Shaw@proampac.com"}]},
{"name":"Bulldog Bag Ltd.","match":"Bulldog Bag Ltd.","cat":"Poly Bags","web":"","addr":"5838 274th Street, Langley, BC, Canada V4W 0B8","country":"Canada","orders":"Dan Sutton","backup":"","ctx":"Items ordered (Dan's 2026 list): Garden Valley Seed Starter Mix bags. Not sure we want to keep using them.","contacts":[{"kind":"Primary","name":"Steve Bovee","title":"","phone":"Office 604-273-8021; cell 503-332-6927","email":"sbovee@bulldogbag.com"}]},
{"name":"Kendall Packaging","match":"Kendall Packaging","cat":"Poly Bags","web":"","addr":"","country":"USA","orders":"Dan Sutton","backup":"","ctx":"Items ordered (Dan's 2026 list): All Central Aquatics bags (6-9 months inventory, approx.).","contacts":[{"kind":"Primary","name":"Dave Weber","title":"KPC Area Sales Manager","phone":"Mobile 920-243-8256; office 920-882-7030","email":"David.Weber@Kendallpkg.com"},{"kind":"Secondary","name":"Jake Lester","title":"Assistant","phone":"","email":"jake.lester@kendallpkg.com"}]},
{"name":"Redi-Bag","match":"Redi-Bag","cat":"Poly Bags","web":"","addr":"17100 West Valley Hwy, Tukwila, WA 98188","country":"USA","orders":"Dan Sutton","backup":"","ctx":"Items ordered (Dan's 2026 list): Baler bags for all 8 quart bags; 14.5 x 8 x 34 .00250 clear FDA bags - vented.","contacts":[{"kind":"Primary","name":"Athos Ikonomou","title":"","phone":"Main 425-523-1512 ext 319; fax 425-251-3709","email":"athos.ikonomou@redi-bag.com"},{"kind":"Secondary","name":"Breanna Hernandez","title":"Assistant","phone":"","email":"breanna@redi-bag.com"}]},
{"name":"ALC Group","match":"ALC Group","cat":"Bag Plates","web":"","addr":"","country":"USA","orders":"Dan Sutton","backup":"","ctx":"Items ordered (Dan's 2026 list): Printing plates for bags.","contacts":[{"kind":"Primary","name":"Michelle Weis","title":"National Sales","phone":"Cell 503-312-3133","email":"mweis@thealcgroup.com"},{"kind":"Secondary","name":"Danielle Maedel","title":"Designer","phone":"816-303-0393 ext 1271","email":"dmaedel@thealcgroup.com"}]},
{"name":"WestRock","match":"WestRock","cat":"Boxes","web":"","addr":"","country":"USA","orders":"Dan Sutton","backup":"","ctx":"Items ordered (Dan's 2026 list): RSC plain 19.75x13x9.5 (Rosy boxes); RSC plain 19.75x13x11.75 (Central Aquatic boxes); Pallet trays (for fertilizer at Valley Ag).","contacts":[{"kind":"Primary","name":"Justin Foster","title":"","phone":"360-355-3940","email":"justin.r.foster@smurfitwestrock.com"}]},
{"name":"Packaging Corporation of America","match":"Packaging Corporation of America","cat":"Boxes","web":"","addr":"","country":"USA","orders":"Dan Sutton","backup":"","ctx":"Items ordered (Dan's 2026 list): Bark Box 4167-1 EC40 C; Bark Box Lid (D) 4169-1 EC32 C.","contacts":[{"kind":"Primary","name":"Alejandro Ramirez","title":"","phone":"208-467-9612","email":"AlejandroRamirez@packagingcorp.com"}]}
]
$j$::jsonb;
begin
  for r in select * from jsonb_array_elements(rows) loop
    sid := null;
    select id into sid from core.suppliers where core.norm_name(name) = core.norm_name(r->>'match');
    if sid is null then
      insert into core.suppliers (name, category, materials, website, address, country_of_origin, context, ownership, risk, meta)
      values (r->>'name', r->>'cat', r->>'cat', r->>'web', r->>'addr', r->>'country', r->>'ctx',
              jsonb_build_object('decisionOwner', r->>'orders', 'orderPlacer', r->>'orders'),
              case when r->>'backup' <> '' then jsonb_build_object('backup', 'Yes', 'backupSupplier', r->>'backup') else '{}'::jsonb end,
              '{"source": "Dan Supplier List 2026"}'::jsonb)
      returning id into sid;
    else
      update core.suppliers s set
        name = case when s.name = r->>'match' then r->>'name' else s.name end,
        category = case when s.category in ('', 'Fertilizer') and r->>'cat' <> '' then r->>'cat' else s.category end,
        materials = coalesce(nullif(s.materials, ''), r->>'cat'),
        website = coalesce(nullif(s.website, ''), r->>'web'),
        address = coalesce(nullif(s.address, ''), r->>'addr'),
        country_of_origin = coalesce(nullif(s.country_of_origin, ''), r->>'country'),
        context = case when s.context like '%Dan''s 2026 list%' then s.context else btrim(s.context || E'\n' || (r->>'ctx')) end,
        ownership = s.ownership || jsonb_strip_nulls(jsonb_build_object(
          'decisionOwner', case when coalesce(s.ownership->>'decisionOwner', '') = '' then r->>'orders' end,
          'orderPlacer',   case when coalesce(s.ownership->>'orderPlacer', '') = ''   then r->>'orders' end)),
        risk = s.risk || jsonb_strip_nulls(jsonb_build_object(
          'backup',         case when coalesce(s.risk->>'backup', '') = '' and r->>'backup' <> '' then 'Yes' end,
          'backupSupplier', case when coalesce(s.risk->>'backupSupplier', '') = '' and r->>'backup' <> '' then r->>'backup' end)),
        meta = s.meta || jsonb_build_object('source', concat_ws('; ', nullif(s.meta->>'source', ''), 'Dan Supplier List 2026'))
      where s.id = sid and coalesce(s.meta->>'source', '') not like '%Dan Supplier List 2026%';
    end if;

    i := 0;
    for c in select * from jsonb_array_elements(r->'contacts') loop
      if not exists (select 1 from core.supplier_contacts x where x.supplier_id = sid and core.norm_name(x.name) = core.norm_name(c->>'name')) then
        insert into core.supplier_contacts (supplier_id, kind, name, title, phone, email, sort)
        values (sid,
                case when c->>'kind' = 'Primary' and exists (select 1 from core.supplier_contacts x where x.supplier_id = sid and x.kind = 'Primary') then 'Secondary' else c->>'kind' end,
                c->>'name', c->>'title', c->>'phone', c->>'email', 10 + i);
      end if;
      i := i + 1;
    end loop;
  end loop;

  -- Fertilizer items these suppliers cover, where nothing is set yet.
  update core.fert_items f set supplier_id = s.id, supplier = case when f.supplier = '' then s.name else f.supplier end
    from core.suppliers s
   where f.supplier_id is null and (
         (s.name = 'Down to Earth' and (f.name ilike 'Fishbone Meal%' or f.name ilike 'Kelp Meal%'))
      or (s.name = 'Marion Ag' and f.name ilike 'Dolomite Propellit%')
      or (s.name = 'Silbrico / Supreme' and (f.name ilike 'Perlite % Hort. Grade' or f.name ilike 'Perlite % XLP'))
      or (s.name = 'Columbia Carbonates' and f.name ilike 'Microna Ag Lime%')
      or (s.name = 'Coast Bio' and f.name ilike '%Mycorrhizae%')
      or (s.name = 'NorCal Perlite/Vermiculite (Tierra)' and f.name ilike 'Vemiculite%'));

  -- Catalog products from Riverbend Materials.
  insert into core.product_suppliers (product_id, supplier_id, is_primary)
  select p.id, s.id, true
  from core.products p, core.suppliers s
  where s.name = 'Riverbend Materials' and (p.name ilike '%from RiverBend%' or p.name in ('Loam', 'Sandy Loam', 'Garden Sand'))
  on conflict do nothing;
end
$dan$;
