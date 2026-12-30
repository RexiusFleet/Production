/* Rexius Products — Fertilizer inventory tab.
   A dated count sheet: pick an inventory date, type what is on hand, save.
   Every count is kept, so each item shows its last number and the change.
   Reads/writes core.fert_* (see sql/core_005_fertilizer.sql). */
(function () {
  'use strict';
  var R = window.RexiusCore;
  if (!R || R.problem) return;                      /* products.js already shows the problem */
  var $ = function (s, el) { return (el || document).querySelector(s); };
  var esc = R.esc, core = R.client.schema('core');
  var view = $('#fert'), histView = $('#ferthist'), bulkView = $('#bulk'), supView = $('#suppliers'), mapView = $('#map'), mixView = $('#mixing'), srcView = $('#sourcing'), rcvView = $('#receiving'), catalog = $('#app'), tabs = $('#tabs'), modalRoot = $('#modalRoot');
  var costView = $('#cost'), admin = false, canSrc = false, canRcv = false, canId = false;   /* Ingredient Sourcing: its own picked people, plus the team */   /* Cost & Pricing is for hub admins only */
  var team = null;   /* the inventory team (admins + picked people) sees Bulk Inventory and Fertilizers */
  var H = { counts: [], cells: {}, items: [], q: '', grp: '', showOff: false, seq: 0 };
  var S = { loaded: false, me: {}, can: false, items: [], q: '', grp: '', showOff: false, counting: false };
  var GROUPS = ['Organic', 'Non-Organic', 'Customer', 'Oregon Blueberry', 'Peat Moss'], LAST = 'Phase Out';
  var UNITS = ['bags', 'totes', 'pallets', 'jumbos', 'lbs'];

  /* ================= small helpers ================= */
  function norm(s) { return String(s == null ? '' : s).toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim(); }
  /* "1,850 lbs" -> 1850.  Blank or not a number -> NaN. */
  function num(v) {
    if (typeof v === 'number') return isFinite(v) ? v : NaN;
    var t = String(v == null ? '' : v).replace(/,/g, '').trim().replace(/\s*[a-z]+\.?$/i, '');
    return /^\d*\.?\d+$/.test(t) ? parseFloat(t) : NaN;
  }
  function qty(v) { return v == null ? '—' : Number(v).toLocaleString(undefined, { maximumFractionDigits: 2 }); }
  function day(d) {                                  /* 'YYYY-MM-DD' -> "Dec 2, 2026", no timezone shift */
    if (!d) return '';
    var p = String(d).slice(0, 10).split('-');
    return new Date(+p[0], +p[1] - 1, +p[2]).toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' });
  }
  function today() {
    var n = new Date();
    return n.getFullYear() + '-' + String(n.getMonth() + 1).padStart(2, '0') + '-' + String(n.getDate()).padStart(2, '0');
  }
  function must(r) { if (r.error) throw r.error; return r.data; }
  function toast(msg) {
    var t = document.createElement('div'); t.className = 'toast'; t.setAttribute('role', 'status'); t.textContent = msg;
    document.body.appendChild(t); setTimeout(function () { t.remove(); }, 3200);
  }
  function openModal(html, wide) {
    modalRoot.innerHTML = '<div class="scrim"><div class="modal' + (wide ? ' wide' : '') + '" role="dialog" aria-modal="true">' + html + '</div></div>';
    var scrim = $('.scrim', modalRoot);
    scrim.addEventListener('mousedown', function (e) { if (e.target === scrim) closeModal(); });
    document.addEventListener('keydown', escClose);
    return $('.modal', modalRoot);
  }
  function escClose(e) { if (e.key === 'Escape') closeModal(); }
  function closeModal() { modalRoot.innerHTML = ''; document.removeEventListener('keydown', escClose); }
  function byId(id) { return S.items.find(function (i) { return i.id === id; }); }
  function grpRank(g) {
    var i = GROUPS.indexOf(g);
    return i >= 0 ? i : g === LAST ? 900 : g === '' ? 999 : 500;
  }
  function groupsOf(list) {
    var seen = {};
    list.forEach(function (i) { seen[i.grp || ''] = 1; });
    return Object.keys(seen).sort(function (a, b) { return grpRank(a) - grpRank(b) || a.localeCompare(b); });
  }
  function grpName(g) { return g || 'No group'; }
  function latestDate() {
    return S.items.reduce(function (m, i) { return i.counted_on && i.counted_on > m ? i.counted_on : m; }, '');
  }

  /* ================= tabs ================= */
  /* The tool is laid out by what it is for. Each section (top row) holds one or more views (second row);
     every view keeps the address it always had, so old links and bookmarks still land in the right place. */
  var ingView = $('#ingredients'), idsView = $('#invids'), flowView = $('#prodflow'), wtView = $('#weights'), testView = $('#testing'), subtabs = $('#subtabs');
  function ing(fn) { return function () { if (window.RexiusIngredients) window.RexiusIngredients[fn](); }; }
  function idTeam() { return team || canId; }   /* people ticked for Inventory IDs reach the ingredient list too */
  function call(name) { return function () { if (window[name]) window[name].show(); }; }
  var TOPS = [['ing', 'Ingredients'], ['prod', 'Production'], ['sale', 'For sale'], ['sup', 'Suppliers'], ['test', 'Testing']];
  var VIEWS = [
    { h: '#ingredients', top: 'ing', label: 'All ingredients', el: ingView, can: idTeam, show: ing('show') },
    { h: '#fertilizer', top: 'ing', label: 'Packaged & fertilizers', el: view, can: function () { return team; }, show: function () { if (!S.loaded) start(); } },
    { h: '#bulk', top: 'ing', label: 'Bulk materials', el: bulkView, can: function () { return team; }, show: call('RexiusBulk') },
    { h: '#mix', top: 'ing', label: 'In Mix Maker', el: mixView, can: function () { return team; }, show: call('RexiusMixing') },
    { h: '#receiving', top: 'ing', label: 'Receiving', el: rcvView, can: function () { return canRcv; }, show: call('RexiusReceiving') },
    { h: '#fertilizer-history', top: 'ing', label: 'Count history', el: histView, can: function () { return team; }, show: function () { historyTab(); } },   /* re-read each visit so a count just saved shows up */
    { h: '#inventory-ids', top: 'ing', label: 'Inventory IDs', el: idsView, can: idTeam, show: ing('showIds') },
    { h: '#weights', top: 'ing', label: 'Weights', el: wtView, can: function () { return true; }, show: call('RexiusWeights') },
    { h: '#production', top: 'prod', label: 'Production flow', el: flowView, can: idTeam, show: ing('showFlow') },
    { h: '#products', top: 'sale', label: 'By sales channel', el: catalog, can: function () { return true; }, show: function () {} },
    { h: '#all', top: 'sale', label: 'All products', el: mapView, can: function () { return team; }, show: call('RexiusOverview') },
    { h: '#cost', top: 'sale', label: 'Costs', el: costView, can: function () { return admin; }, show: call('RexiusCost') },
    { h: '#suppliers', top: 'sup', label: 'Suppliers', el: supView, can: function () { return true; }, show: call('RexiusSuppliers') },
    { h: '#sourcing', top: 'sup', label: 'Sourcing by ingredient', el: srcView, can: function () { return canSrc; }, show: call('RexiusSourcing') },
    { h: '#testing', top: 'test', label: 'Testing', el: testView, can: function () { return true; }, show: call('RexiusTesting') }
  ];
  function showTab() {
    var h = location.hash, v = VIEWS.filter(function (x) { return x.h === h; })[0];
    if (!v || !v.el || !v.can()) { v = VIEWS.filter(function (x) { return x.h === '#products'; })[0]; if (h && h !== '#products') history.replaceState(null, '', '#products'); }
    VIEWS.forEach(function (x) { if (x.el) x.el.hidden = x !== v; });
    var open = VIEWS.filter(function (x) { return x.el && x.can(); });
    tabs.innerHTML = TOPS.map(function (t) {
      var first = open.filter(function (x) { return x.top === t[0]; })[0];
      return first ? '<a href="' + first.h + '"' + (v.top === t[0] ? ' aria-current="page"' : '') + '>' + esc(t[1]) + '</a>' : '';
    }).join('');
    var mine = open.filter(function (x) { return x.top === v.top; });
    subtabs.hidden = mine.length < 2;
    subtabs.innerHTML = mine.map(function (x) { return '<a href="' + x.h + '"' + (x === v ? ' aria-current="page"' : '') + '>' + esc(x.label) + '</a>'; }).join('');
    v.show();
  }
  R.session().then(async function (s) {
    if (!s) return;                                  /* products.js sends them to the hub to sign in */
    try { var r = await core.rpc('can_count_fert'); team = !r.error && r.data === true; } catch (e) { team = false; }
    try { var ad = await core.rpc('is_admin'); admin = !ad.error && ad.data === true; } catch (e) { admin = false; }
    try { var sr = await core.rpc('can_edit_sourcing'); canSrc = !sr.error && sr.data === true; } catch (e) { canSrc = false; }
    try { var rv = await core.rpc('can_receive'); canRcv = !rv.error && rv.data === true; } catch (e) { canRcv = false; }
    try { var iv = await core.rpc('can_edit_inventory_ids'); canId = !iv.error && iv.data === true; } catch (e) { canId = false; }
    tabs.hidden = false;
    window.addEventListener('hashchange', showTab);
    showTab();
  });
  window.addEventListener('beforeunload', function (e) {
    if ((S.counting && entered().length) || (S.setup && dirtyIds().length)) { e.preventDefault(); e.returnValue = ''; }
  });

  /* ================= load ================= */
  async function start() {
    S.loaded = true;
    view.innerHTML = '<p class="muted">Loading…</p>';
    try {
      var res = await Promise.all([R.myHub(), core.rpc('can_count_fert'), fetchItems(), core.rpc('can_see_costs')]);
      S.me = res[0].me || {};
      S.can = must(res[1]) === true;
      S.canCost = !res[3].error && res[3].data === true;
      S.items = res[2];
      listView();
    } catch (err) { S.loaded = false; failScreen(err); }
  }
  var MORE = 'id,basis,package,yards_per_package,package_cf,min_lbs,supplier,supplier_id,lbs_per_yard,mix_name,organic_class,owner,package_lbs,packed_cf,yield_cf,by_cf,halves';
  /* Cubic feet in one package: entered in cu ft; rows from before that only have yards. */
  function cfOf(i) { return i.package_cf != null ? Number(i.package_cf) : i.yards_per_package != null ? Math.round(Number(i.yards_per_package) * 2700) / 100 : null; }
  var DOSE = { weight: 'Additive, dosed by the pound', per_yard: 'Additive, applied per finished yard', volume: 'Packaged bulk material (perlite, peat)' };
  var ORG = { certified: 'Certified organic', organic: 'Organic input', non_organic: 'Synthetic (non-organic)' };
  var PACKS = ['bag', 'tote', 'bale', 'jumbo bale'];
  async function fetchItems() {
    var res = await Promise.all([core.rpc('fert_inventory'), core.from('fert_items').select(MORE),
                                 core.from('fert_costs').select('*'), core.from('fert_reserved').select('*'),
                                 R.client.schema('mixmaker').from('customers').select('id,name,active').order('name'),
                                 core.from('suppliers').select('id,name').eq('active', true).order('name')]);
    var items = must(res[0]) || [], more = {}, cost = {}, held = {};
    S.suppliers = res[5].error ? [] : res[5].data;        /* the Suppliers tab's list; empty until core_010 is run */
    must(res[1]).forEach(function (m) { more[m.id] = m; });
    must(res[2]).forEach(function (c) { cost[c.item_id] = c; });
    must(res[3]).forEach(function (r) { (held[r.item_id] = held[r.item_id] || []).push(r.customer_id); });
    S.customers = res[4].error ? null : res[4].data;       /* null = Mix Maker is not set up yet */
    items.forEach(function (i) {
      Object.assign(i, more[i.id] || {});
      i.cost = cost[i.id] ? cost[i.id].cost : null; i.needs_cost_check = !!(cost[i.id] && cost[i.id].needs_cost_check);
      i.next_cost = cost[i.id] && cost[i.id].next_cost != null ? cost[i.id].next_cost : null;
      i.reserved = held[i.id] || [];
    });
    return items;
  }
  /* The Suppliers-tab profile a typed supplier name belongs to, if any. */
  function supplierIdFor(name) {
    var k = norm(name), hit = k ? (S.suppliers || []).find(function (x) { return norm(x.name) === k; }) : null;
    return hit ? hit.id : null;
  }
  /* Lines may share a product name (4 Way Lime in bags and in totes, or from two suppliers).
     What tells them apart is "Counted in", then the supplier: "Bags | Marion Ag". */
  function tagOf(i, items) {
    var k = norm(i.name), same = (items || S.items).filter(function (x) { return x.id !== i.id && norm(x.name) === k; });
    if (!same.length) return '';
    var parts = i.unit ? [i.unit] : [];
    if (i.supplier && (!i.unit || same.some(function (x) { return norm(x.unit) === norm(i.unit); }))) parts.push(i.supplier);
    return parts.join(' | ');
  }
  function fullName(i, items) { var t = tagOf(i, items); return i.name + (t ? ' | ' + t : ''); }
  function nameHtml(i, items) { var t = tagOf(i, items); return '<b>' + esc(i.name) + '</b>' + (t ? ' <span class="ltag">' + esc(t) + '</span>' : ''); }
  function custName(id) { var c = (S.customers || []).find(function (x) { return x.id === id; }); return c ? c.name : ''; }
  function money(v, places) { return '$' + Number(v).toFixed(places || 2).replace(/(\.\d\d)0+$/, '$1'); }
  /* "Minimum for a mix": the smallest amount a mix may take of this item. */
  function minCell(i) {
    if (!i.basis) return '<span class="muted">Not used in mixes</span>';
    if (i.basis === 'per_yard') return 'Per finished yard';
    if (i.basis === 'weight') return i.min_lbs == null ? 'Any amount, by the lb' : Number(i.min_lbs) === 1 ? 'To the pound' : '<span class="mono">' + esc(qty(i.min_lbs)) + '</span> lb steps';
    if (i.package === 'yard') return 'Any amount, by the yard' + (i.yield_cf != null ? '<span class="sub">1 ' + esc(packWord(i.unit)) + ' makes ' + esc(qty(Math.round(Number(i.yield_cf) / 27 * 100) / 100)) + ' yd</span>' : '');
    return cfOf(i) ? '<span class="mono">' + esc(qty(cfOf(i))) + '</span> cu ft<span class="sub">whole ' + esc(i.package || 'package') + (i.packed_cf != null ? ' · ' + esc(qty(i.packed_cf)) + ' cu ft packed' : '') + '</span>' : '<span class="tag bad">No size</span>';
  }
  function costUnit(basis, pkg) { return basis === 'weight' ? 'lb' : basis === 'per_yard' ? 'yd of mix' : basis === 'volume' ? pkg || 'package' : 'each'; }
  /* The singular counting word, for "whole bale" and "$ / bale": bags -> bag. */
  function packWord(unit) {
    var u = String(unit || '').trim().toLowerCase(), known = { bags: 'bag', totes: 'tote', bales: 'bale', jumbos: 'jumbo bale', pallets: 'pallet', boxes: 'box', sacks: 'sack' };
    if (known[u]) return known[u];
    if (!u || /^(lb|lbs|pound|pounds)$/.test(u)) return 'package';
    return (u.length > 3 && /s$/.test(u) ? u.slice(0, -1) : u).slice(0, 20);
  }
  /* On the list itself, someone who may change costs types straight into the cost and incoming-cost
     boxes. Leaving a box (or Enter) saves that one cost. */
  function quickCost(i, k) {
    var v = k === 'cost' ? i.cost : i.next_cost;
    return '<span class="pair qc"><span class="muted">$</span><input class="cell num qcost' + (k === 'cost' && v == null && i.basis ? ' missing' : '') + '" inputmode="decimal" data-qc="' + esc(i.id) + '" data-k="' + k +
      '" value="' + (v == null ? '' : esc(String(Number(v)))) + '" placeholder="' + (k === 'cost' ? (i.basis ? 'no cost' : '—') : '—') + '" aria-label="' + esc((k === 'cost' ? 'Cost of ' : 'Incoming cost of ') + i.name) + '">' +
      '<span class="muted u">/ ' + esc(costUnit(i.basis, i.package)) + '</span></span>' + (k === 'cost' && i.needs_cost_check ? ' <span class="tag warn">Check</span>' : '');
  }
  async function saveQuickCost(t) {
    var i = byId(t.dataset.qc), k = t.dataset.k, raw = t.value.trim(), val = raw === '' ? null : num(raw);
    if (!i) return;
    if (val !== null && !(val >= 0)) { t.classList.add('err'); toast('A cost has to be a dollar amount, or blank.'); return; }
    var was = k === 'cost' ? i.cost : i.next_cost;
    if ((was == null ? null : Number(was)) === val && !(k === 'cost' && val !== null && i.needs_cost_check)) { t.classList.remove('err'); return; }
    t.disabled = true;
    var row = { item_id: i.id, cost: k === 'cost' ? val : (i.cost == null ? null : Number(i.cost)), next_cost: k === 'next' ? val : (i.next_cost == null ? null : Number(i.next_cost)), needs_cost_check: k === 'cost' ? false : !!i.needs_cost_check };
    var r = await core.from('fert_costs').upsert(row, { onConflict: 'item_id' });
    t.disabled = false;
    if (r.error) { t.classList.add('err'); toast(R.friendly(r.error)); return; }
    i.cost = row.cost; i.next_cost = row.next_cost; i.needs_cost_check = row.needs_cost_check;
    t.classList.remove('err'); t.classList.toggle('missing', k === 'cost' && val == null && !!i.basis); t.classList.add('saved'); setTimeout(function () { t.classList.remove('saved'); }, 1500);
    toast((k === 'cost' ? 'Cost' : 'Incoming cost') + ' saved for ' + i.name + '.');
  }
  function costCell(i) {
    if (i.owner === 'customer') return '<span class="tag ok" title="The customer paid for this stock. Counted here, but adds no cost to a mix.">Customer paid</span>';
    if (S.can && S.canCost && !S.counting) return quickCost(i, 'cost');
    if (i.cost == null) return i.basis ? '<span class="tag bad">No cost</span>' : '<span class="muted">—</span>';
    return '<span class="mono">' + esc(money(i.cost, 4)) + '</span><span class="muted"> / ' + esc(costUnit(i.basis, i.package)) + '</span>' +
      (i.needs_cost_check ? ' <span class="tag warn">Check</span>' : '');
  }
  function nextCell(i) {
    if (i.owner !== 'customer' && S.can && S.canCost && !S.counting) return quickCost(i, 'next');
    if (i.owner === 'customer' || i.next_cost == null) return '<span class="muted">—</span>';
    var d = i.cost == null ? null : Number(i.next_cost) - Number(i.cost);
    return '<span class="mono">' + esc(money(i.next_cost, 4)) + '</span><span class="muted"> / ' + esc(costUnit(i.basis, i.package)) + '</span>' +
      (d ? '<span class="sub ' + (d > 0 ? 'down' : 'up') + '">' + (d > 0 ? '+' : '−') + esc(money(Math.abs(d), 4)) + '</span>' : '');
  }
  function forCell(i) {
    if (!i.reserved.length) return '<span class="muted">Any customer</span>';
    return '<span class="tag warn">Reserved</span> ' + esc(i.reserved.map(custName).filter(Boolean).join(', ') || 'a customer');
  }
  async function reload(msg) {
    try { S.items = await fetchItems(); if (!S.counting) { rows(); setupBar(); } if (msg) toast(msg); if (msg && window.RexiusIngredients && window.RexiusIngredients.refresh) window.RexiusIngredients.refresh(); }
    catch (err) { toast(R.friendly(err)); }
  }
  function failScreen(err) {
    var m = R.friendly(err), setup = /^SETUP:/.test(m) || (err && (err.code === '42P01' || err.code === 'PGRST205'));
    view.innerHTML = '<div class="panel notice"><h2>' + (setup ? 'One-time setup needed' : 'Couldn\'t load fertilizer inventory') + '</h2>' +
      (setup ? '<p class="muted" style="margin:0">Run <code>sql/core_005_fertilizer.sql</code> in the Production Supabase SQL editor, then reload this page.</p>'
             : '<p>' + esc(m) + '</p>') + '</div>';
  }

  /* ================= inventory list ================= */
  /* The sheet has two modes. Looking: the eight things a mix needs to know about each item,
     plus the incoming cost. Setting up: the same columns as boxes, edited down the list like a
     spreadsheet and saved together. */
  var D = {};                                        /* item id -> edited values, while setting up */
  function valsOf(i) {
    var b = i.basis || '';
    return { name: i.name, supplier: i.supplier || '', unit: i.unit || '',
             minUnit: b === 'volume' ? (i.package === 'yard' ? 'loose' : 'cf') : b === 'weight' ? 'lb' : b === 'per_yard' ? 'yd' : '',
             minQty: b === 'volume' && i.package === 'yard' ? '' : b === 'volume' ? (cfOf(i) == null ? '' : String(cfOf(i))) : b === 'weight' && i.min_lbs != null ? String(Number(i.min_lbs)) : '',
             owner: i.owner || 'rexius', who: (i.reserved || []).length ? 'some' : 'any', reserved: (i.reserved || []).slice().sort(),
             cost: i.cost == null ? '' : String(Number(i.cost)), next: i.next_cost == null ? '' : String(Number(i.next_cost)),
             mix_name: i.mix_name || '', org: i.organic_class || '', pkg: i.package_lbs == null ? '' : String(Number(i.package_lbs)) };
  }
  function tidy(v) {                                 /* what would be saved, for telling a real change from a retyped one */
    var mix = v.minUnit !== '', paid = v.owner !== 'customer';
    return JSON.stringify([v.name.trim(), v.supplier.trim(), v.unit.trim(), v.minUnit, v.minUnit === 'cf' || v.minUnit === 'lb' ? v.minQty.trim() : '',
      v.owner, v.who === 'some' ? v.reserved.slice().sort() : [], paid ? v.cost.trim() : '', paid ? v.next.trim() : '', v.mix_name.trim(), mix ? v.org : '', (v.pkg || '').trim()]);
  }
  function dirtyIds() { return Object.keys(D).filter(function (id) { var i = byId(id); return i && tidy(D[id]) !== tidy(valsOf(i)); }); }

  function listView() {
    S.counting = false;
    var admin = !!S.me.is_admin, setup = !!S.setup;
    view.innerHTML =
      '<div class="head"><h1>Fertilizers</h1><span class="count" id="f-count"></span>' +
      (S.can ? '' : '<span class="tag noprint">View only</span>') + (setup ? '<span class="tag warn noprint">Setting up items</span>' : '') + '</div>' +
      '<p class="ponly psheet">Inv. date: ______________ &nbsp;&nbsp; Counted by: ______________________</p>' +
      '<div class="tools">' +
      '<input type="search" id="f-q" placeholder="Search fertilizer" aria-label="Search fertilizer">' +
      '<select id="f-grp" aria-label="Filter by group"></select>' +
      '<label class="chk"><input type="checkbox" id="f-off"> Show inactive</label><span class="sp"></span>' +
      (setup ? '<span class="muted" style="font-size:.84rem">Type down the list, then save once. Tab moves to the next box.</span>'
        : '<button class="btn" id="f-print">Print count sheet</button>' +
          '<button class="btn" id="f-hist">Count history</button><a class="btn" href="#fertilizer-history">Last 12 counts</a>' +
          (admin ? '<button class="btn" id="f-who">Counters</button>' : '') +
          (S.can ? '<button class="btn" id="f-down" title="The whole list as a spreadsheet: edit it, count on it, upload it back">Download list</button><button class="btn" id="f-up">Upload a list</button><button class="btn" id="f-add">Add item</button><button class="btn" id="f-setup">Set up items</button><button class="btn primary" id="f-new">Enter a count</button>' : '')) +
      '</div>' +
      '<div class="scroll"><table class="' + (setup ? 'setup' : 'sheet8') + '"><thead><tr><th>Product</th>' +
      '<th class="noprint">Supplier</th><th class="noprint">Counted in</th><th class="noprint">Minimum for a mix</th>' +
      '<th class="noprint">Paid for by</th><th class="noprint">Can be used by</th>' +
      '<th class="n">On hand<span class="sub noprint">last count + received</span></th><th class="ponly pbox">Count</th>' +
      '<th class="noprint">Cost<span class="sub">stock on hand</span></th><th class="noprint">Incoming cost<span class="sub">stock on the way</span></th>' +
      (setup ? '<th class="noprint">Name in a recipe / family</th><th class="noprint">Organic</th>' : '<th class="noprint">Notes</th><th class="noprint"></th>') +
      '</tr></thead><tbody id="f-rows"></tbody></table></div>' +
      (setup ? '<div class="countbar"><span id="s-n" class="mono"></span><span class="hint" id="s-hint" role="alert"></span><span class="sp"></span>' +
        '<button class="btn" id="s-done">Done</button><button class="btn primary" id="s-save">Save changes</button></div>' +
        '<datalist id="s-sups"></datalist><datalist id="s-units">' + UNITS.map(function (x) { return '<option value="' + esc(x) + '">'; }).join('') + '</datalist>' : '');
    $('#f-q').value = S.q; $('#f-off').checked = S.showOff;
    $('#f-q').addEventListener('input', function (e) { S.q = e.target.value; rows(); });
    $('#f-grp').addEventListener('change', function (e) { S.grp = e.target.value; rows(); });
    $('#f-off').addEventListener('change', function (e) { S.showOff = e.target.checked; rows(); });
    if (setup) wireSetup();
    else {
      $('#f-print').addEventListener('click', function () { window.print(); });
      $('#f-hist').addEventListener('click', historyDialog);
      if (admin) $('#f-who').addEventListener('click', countersDialog);
      if (S.can) {
        $('#f-add').addEventListener('click', function () { itemDialog(null); });
        $('#f-down').addEventListener('click', function () { if (window.RexiusListUpload) window.RexiusListUpload.download('fert'); });
        $('#f-up').addEventListener('click', function () { if (window.RexiusListUpload) window.RexiusListUpload.open('fert', function () { reload(); if (window.RexiusSuppliers && window.RexiusSuppliers.reload) window.RexiusSuppliers.reload(); }); });
        $('#f-new').addEventListener('click', function () { countView(null); });
        $('#f-setup').addEventListener('click', function () { S.setup = true; D = {}; listView(); });
      }
      $('#f-rows').addEventListener('change', function (e) { if (e.target.dataset.qc) saveQuickCost(e.target); });
      $('#f-rows').addEventListener('keydown', function (e) { if (e.key === 'Enter' && e.target.dataset.qc) e.target.blur(); });
      $('#f-rows').addEventListener('click', function (e) {
        var b = e.target.closest('[data-item]'); if (b) itemDialog(byId(b.dataset.item));
      });
    }
    rows(); setupBar();
  }
  /* A count of bags or totes as pounds, once the weight of one package is known. */
  /* A count of bales or pallets as usable yards, once what one package makes is known. */
  /* On hand now: the last count plus what has been received since (the Receiving tab). */
  function nowQty(i) { return i.stock != null ? i.stock : i.on_hand; }
  function ydOnHand(i) {
    var cf = i.yield_cf != null ? Number(i.yield_cf) : i.basis === 'volume' && i.package !== 'yard' ? cfOf(i) : null;
    return cf == null || nowQty(i) == null ? null : Math.round(Number(nowQty(i)) * cf / 27 * 10) / 10;
  }
  function lbsOnHand(i) {
    if (i.package_lbs == null || nowQty(i) == null || /^(lb|lbs|pound|pounds)$/i.test((i.unit || '').trim())) return null;
    return Math.round(Number(nowQty(i)) * Number(i.package_lbs) * 100) / 100;
  }
  function onHandCell(i, last) {
    return '<span class="mono">' + esc(qty(nowQty(i))) + '</span>' + (Number(i.received) > 0 ? '<span class="sub noprint mono" title="Counted, plus what has been received since">' + esc(qty(i.on_hand == null ? 0 : i.on_hand)) + ' counted + ' + esc(qty(i.received)) + ' received</span>' : '') + (lbsOnHand(i) != null ? '<span class="sub noprint mono">' + esc(qty(lbsOnHand(i))) + ' lb</span>' : '') + (ydOnHand(i) != null ? '<span class="sub noprint mono" title="Usable in mixes">' + esc(qty(ydOnHand(i))) + ' yd</span>' : '') +
      '<span class="sub noprint">' + (i.counted_on ? esc(day(i.counted_on)) + (i.counted_on < last ? ' · <span class="warntext" title="This item was not in the latest count">older</span>' : '') : 'never counted') + '</span>';
  }

  /* ----- setting up: one row of boxes per item ----- */
  function setupRow(i, last) {
    var v = D[i.id] || valsOf(i), id = esc(i.id), paid = v.owner !== 'customer', mix = v.minUnit !== '';
    var basis = { cf: 'volume', lb: 'weight', yd: 'per_yard', loose: 'volume' }[v.minUnit] || null, unit = costUnit(basis, v.minUnit === 'loose' ? 'yd' : packWord(v.unit));
    var box = function (f, cls, extra) { return '<input class="cell ' + (cls || '') + '" data-f="' + f + '" value="' + esc(v[f]) + '" ' + (extra || '') + ' aria-label="' + esc(f + ' for ' + i.name) + '">'; };
    var pick = function (f, map) { return '<select class="cell" data-f="' + f + '" aria-label="' + esc(f + ' for ' + i.name) + '">' + Object.keys(map).map(function (k) {
      return '<option value="' + esc(k) + '"' + (v[f] === k ? ' selected' : '') + '>' + esc(map[k]) + '</option>'; }).join('') + '</select>'; };
    var held = v.reserved.map(custName).filter(Boolean);
    return '<tr data-row="' + id + '" class="' + (i.active ? '' : 'off') + (D[i.id] && tidy(D[i.id]) !== tidy(valsOf(i)) ? ' dirty' : '') + '">' +
      '<td class="name">' + box('name', 'wide', 'maxlength="160"') + '</td>' +
      '<td>' + box('supplier', '', 'maxlength="80" list="s-sups"') + '</td>' +
      '<td><span class="pair">' + box('unit', 'short', 'maxlength="20" list="s-units" placeholder="bags"') + box('pkg', 'num short', 'inputmode="decimal" placeholder="lb each" title="Pounds in one package"') + '</span></td>' +
      '<td><div class="pair">' + box('minQty', 'num', 'inputmode="decimal" placeholder="' + (v.minUnit === 'cf' ? 'size' : v.minUnit === 'lb' ? 'any' : '') + '"' + (v.minUnit === 'cf' || v.minUnit === 'lb' ? '' : ' disabled')) +
        pick('minUnit', { '': 'Not used in mixes', cf: 'cu ft · whole ' + packWord(v.unit), loose: 'loose · any amount by the yard', lb: 'lb · weighed out', yd: 'per finished yard' }) + '</div></td>' +
      '<td>' + pick('owner', { rexius: 'Rexius', customer: 'Customer' }) + '</td>' +
      '<td>' + pick('who', { any: 'Any customer', some: 'Reserved for…' }) +
        (v.who === 'some' ? '<button type="button" class="linkbtn" data-pick="' + id + '">' + (held.length ? esc(held.join(', ')) : 'Pick customers') + '</button>' : '') + '</td>' +
      '<td class="n">' + onHandCell(i, last) + '</td>' +
      (!paid ? '<td colspan="2"><span class="tag ok" title="The customer paid for this stock. Counted here, but adds no cost to a mix.">Customer paid</span> <span class="muted" style="font-size:.78rem">adds no cost to a mix</span></td>'
        : S.canCost ? '<td><div class="pair">' + box('cost', 'num', 'inputmode="decimal" placeholder="0.00"') + '<span class="muted u">/ ' + esc(unit) + '</span></div></td>' +
        '<td><div class="pair">' + box('next', 'num', 'inputmode="decimal" placeholder="same"') +
        (v.next.trim() !== '' ? '<button type="button" class="linkbtn" data-arrived="' + id + '" title="The new stock is here: make this the cost and clear the incoming cost">Arrived</button>' : '') + '</div></td>'
        : '<td class="muted">—</td><td class="muted">—</td>') +
      '<td>' + box('mix_name', '', 'maxlength="160" placeholder="' + esc(i.name) + '"') + '</td>' +
      '<td><select class="cell" data-f="org"' + (mix ? '' : ' disabled') + ' aria-label="' + esc('Organic class for ' + i.name) + '"><option value="">Not classified</option>' +
        Object.keys(ORG).map(function (k) { return '<option value="' + k + '"' + (v.org === k ? ' selected' : '') + '>' + esc(ORG[k]) + '</option>'; }).join('') + '</select></td></tr>';
  }
  function setupBar() {
    if (!S.setup || !$('#s-n')) return;
    var n = dirtyIds().length;
    $('#s-n').textContent = n ? n + ' item' + (n === 1 ? '' : 's') + ' changed' : 'No changes yet';
    $('#s-save').disabled = !n;
    $('#s-done').textContent = 'Done'; delete $('#s-done').dataset.armed;      /* anything changing un-arms the discard */
    var sups = {}; (S.suppliers || []).forEach(function (x) { sups[x.name] = 1; }); S.items.forEach(function (x) { if ((x.supplier || '').trim()) sups[x.supplier.trim()] = 1; });
    Object.keys(D).forEach(function (k) { if (D[k].supplier.trim()) sups[D[k].supplier.trim()] = 1; });
    $('#s-sups').innerHTML = Object.keys(sups).sort().map(function (x) { return '<option value="' + esc(x) + '">'; }).join('');
  }
  function redrawRow(id) {
    var tr = view.querySelector('tr[data-row="' + id + '"]'), i = byId(id); if (!tr || !i) return;
    var t = document.createElement('tbody'); t.innerHTML = setupRow(i, latestDate());
    tr.replaceWith(t.firstChild); setupBar();
  }
  function wireSetup() {
    var body = $('#f-rows'), hint = $('#s-hint');
    function take(el) {                               /* a box changed: remember it */
      var tr = el.closest('tr[data-row]'), id = tr.dataset.row, i = byId(id);
      D[id] = D[id] || valsOf(i); D[id][el.dataset.f] = el.value;
      tr.classList.toggle('dirty', tidy(D[id]) !== tidy(valsOf(i)));
      hint.textContent = ''; $('#s-done').textContent = 'Done'; delete $('#s-done').dataset.armed;
      return id;
    }
    body.addEventListener('input', function (e) { if (e.target.dataset.f && e.target.tagName === 'INPUT') { take(e.target); setupBar(); } });
    body.addEventListener('change', function (e) {      /* a choice, or leaving a box that other boxes depend on */
      var f = e.target.dataset.f; if (!f) return;
      var id = take(e.target);
      if (e.target.tagName === 'SELECT' || f === 'next' || f === 'unit') {
        if (f === 'who' && e.target.value === 'some' && !D[id].reserved.length) { redrawRow(id); pickCustomers(id); return; }
        redrawRow(id);
      }
    });
    body.addEventListener('keydown', function (e) {     /* Enter and the arrows walk down a column */
      if (e.target.tagName !== 'INPUT' || ['Enter', 'ArrowDown', 'ArrowUp'].indexOf(e.key) === -1) return;
      var col = Array.prototype.slice.call(body.querySelectorAll('input[data-f="' + e.target.dataset.f + '"]:not([disabled])'));
      var next = col[col.indexOf(e.target) + (e.key === 'ArrowUp' ? -1 : 1)];
      e.preventDefault(); if (next) { next.focus(); next.select(); }
    });
    body.addEventListener('click', function (e) {
      var p = e.target.closest('[data-pick]'), a = e.target.closest('[data-arrived]');
      if (p) pickCustomers(p.dataset.pick);
      if (a) { var id = a.dataset.arrived, i = byId(id); D[id] = D[id] || valsOf(i); D[id].cost = D[id].next; D[id].next = ''; redrawRow(id); }
    });
    $('#s-done').addEventListener('click', function () {
      if (dirtyIds().length && !this.dataset.armed) { this.dataset.armed = '1'; this.textContent = 'Discard changes?'; return; }
      S.setup = false; D = {}; listView();
    });
    $('#s-save').addEventListener('click', saveSetup);
  }
  /* Which customers an item is held for. */
  function pickCustomers(id) {
    var i = byId(id); D[id] = D[id] || valsOf(i);
    var chosen = new Set(D[id].reserved);
    var m = openModal('<h2>Reserved for</h2><p class="muted" style="margin:0">' + esc(D[id].name) + ' can only go into mixes for the customers ticked here.</p>' +
      '<div id="p-list" class="checks"></div>' +
      '<div class="actions"><input id="p-new" maxlength="160" placeholder="Add a customer" style="flex:1;min-width:0;padding:7px 10px;background:var(--bg);border:1px solid var(--line);border-radius:var(--r)">' +
      '<button class="btn sm" id="p-add" type="button">Add</button></div><div class="hint" id="p-hint" role="alert"></div>' +
      '<div class="actions"><span class="sp"></span><button class="btn primary" id="p-ok">Done</button></div>');
    function draw() {
      $('#p-list', m).innerHTML = S.customers === null ? '<span class="muted">Mix Maker has not been set up yet, so there are no customers to pick.</span>'
        : S.customers.length ? S.customers.filter(function (c) { return c.active || chosen.has(c.id); }).map(function (c) {
            return '<label class="chk"><input type="checkbox" data-cust="' + esc(c.id) + '"' + (chosen.has(c.id) ? ' checked' : '') + '> ' + esc(c.name) + '</label>'; }).join('')
        : '<span class="muted">No customers yet. Add one below.</span>';
    }
    draw();
    $('#p-list', m).addEventListener('change', function (e) {
      var c = e.target.dataset.cust; if (!c) return;
      if (e.target.checked) chosen.add(c); else chosen.delete(c);
    });
    $('#p-add', m).addEventListener('click', async function () {
      var name = $('#p-new', m).value.trim(), hint = $('#p-hint', m); if (!name) return;
      var hit = (S.customers || []).find(function (c) { return norm(c.name) === norm(name); });
      if (!hit) {
        var r = await R.client.schema('mixmaker').from('customers').insert({ name: name }).select('id,name,active').single();
        if (r.error) { hint.textContent = R.friendly(r.error); return; }
        hit = r.data; S.customers = (S.customers || []).concat(hit).sort(function (a, b) { return a.name.localeCompare(b.name); });
      }
      chosen.add(hit.id); $('#p-new', m).value = ''; draw();
    });
    $('#p-ok', m).addEventListener('click', function () {
      D[id].reserved = Array.from(chosen).sort();
      if (!D[id].reserved.length) D[id].who = 'any';
      closeModal(); redrawRow(id);
    });
  }
  async function saveSetup() {
    var ids = dirtyIds(), hint = $('#s-hint'), btn = $('#s-save'), k, v, q;
    function stop(id, f, msg) { hint.textContent = msg; var el = view.querySelector('tr[data-row="' + id + '"] [data-f="' + f + '"]'); if (el) el.focus(); }
    for (k = 0; k < ids.length; k++) {                  /* check everything before anything is written */
      v = D[ids[k]]; q = num(v.minQty);
      var who = v.name.trim() || byId(ids[k]).name;
      if (!v.name.trim()) return stop(ids[k], 'name', 'Every item needs a name.');
      if (v.minUnit === 'cf' && !(q > 0 && q < 1000)) return stop(ids[k], 'minQty', who + ': enter how many cubic feet are in one ' + packWord(v.unit) + '.');
      if (v.minUnit === 'lb' && v.minQty.trim() !== '' && !(q > 0 && q <= 5000)) return stop(ids[k], 'minQty', who + ': the smallest weighed amount has to be a number of pounds, or blank for any amount.');
      if ((v.pkg || '').trim() !== '' && !(num(v.pkg) > 0 && num(v.pkg) <= 10000)) return stop(ids[k], 'pkg', who + ': pounds in one package has to be a number, or blank.');
      if (v.owner !== 'customer' && v.cost.trim() !== '' && !(num(v.cost) >= 0)) return stop(ids[k], 'cost', who + ': the cost has to be a number.');
      if (v.owner !== 'customer' && v.next.trim() !== '' && !(num(v.next) >= 0)) return stop(ids[k], 'next', who + ': the incoming cost has to be a number.');
      if (v.who === 'some' && !v.reserved.length) return stop(ids[k], 'who', who + ': pick at least one customer, or choose "Any customer".');
    }
    btn.disabled = true; hint.textContent = '';
    var done = 0;
    try {
      for (k = 0; k < ids.length; k++) {
        var id = ids[k], i = byId(id); v = D[id]; q = num(v.minQty);
        var loose = v.minUnit === 'loose', basis = { cf: 'volume', lb: 'weight', yd: 'per_yard', loose: 'volume' }[v.minUnit] || null, vol = basis === 'volume', paid = v.owner !== 'customer';
        if (loose) q = 27;                              /* loose by the yard: one "package" is a yard */
        var r = await core.from('fert_items').update({
          name: v.name.trim(), supplier: v.supplier.trim(), supplier_id: supplierIdFor(v.supplier), unit: v.unit.trim(), owner: v.owner, basis: basis,
          package: loose ? 'yard' : vol ? packWord(v.unit) : null, package_cf: vol ? q : null, yards_per_package: vol ? Math.round(q / 27 * 10000) / 10000 : null,
          min_lbs: basis === 'weight' && v.minQty.trim() !== '' ? q : null, package_lbs: (v.pkg || '').trim() === '' ? null : num(v.pkg),
          mix_name: v.mix_name.trim(), organic_class: basis ? v.org || null : null }).eq('id', id);
        if (r.error) throw new Error((v.name.trim() || i.name) + ': ' + (r.error.code === '23505' ? 'another line already has that name, counted in and supplier.' : R.friendly(r.error)));
        if (S.canCost) {
          var cost = paid && v.cost.trim() !== '' ? num(v.cost) : null, next = paid && v.next.trim() !== '' ? num(v.next) : null;
          var was = i.cost == null ? null : Number(i.cost), wasNext = i.next_cost == null ? null : Number(i.next_cost);
          if (cost !== was || next !== wasNext || (cost !== null && i.needs_cost_check))
            must(await core.from('fert_costs').upsert({ item_id: id, cost: cost, next_cost: next, needs_cost_check: false }, { onConflict: 'item_id' }));
        }
        var held = v.who === 'some' ? v.reserved.slice().sort() : [];
        if (held.join(',') !== (i.reserved || []).slice().sort().join(',')) {
          must(await core.from('fert_reserved').delete().eq('item_id', id));
          if (held.length) must(await core.from('fert_reserved').insert(held.map(function (c) { return { item_id: id, customer_id: c }; })));
        }
        delete D[id]; done++;
      }
    } catch (err) {
      await reload(); btn.disabled = false;
      hint.textContent = (done ? done + ' saved. ' : '') + 'Stopped at ' + (err.message || R.friendly(err));
      return;
    }
    await reload(done + ' item' + (done === 1 ? '' : 's') + ' saved.');
  }

  function visible() {
    var q = norm(S.q), last = latestDate();
    return S.items.filter(function (i) {
      if (!S.showOff && !i.active) return false;
      if (S.grp === '-zero') { if (!(i.on_hand != null && Number(i.on_hand) === 0)) return false; }
      else if (S.grp === '-missed') { if (i.counted_on === last && last) return false; }
      else if (S.grp && (i.grp || '') !== S.grp.slice(1)) return false;
      return !q || norm(i.name + ' ' + i.grp + ' ' + i.notes + ' ' + (i.mix_name || '') + ' ' + (i.supplier || '') + ' ' + (i.reserved || []).map(custName).join(' ')).indexOf(q) !== -1;
    });
  }
  function groupOptions() {
    var sel = $('#f-grp'), all = groupsOf(S.items);
    sel.innerHTML = '<option value="">All groups</option>' +
      all.map(function (g) { return '<option value="=' + esc(g) + '">' + esc(grpName(g)) + '</option>'; }).join('') +
      '<option value="-zero">Out (0 on hand)</option><option value="-missed">Not in the latest count</option>';
    sel.value = S.grp; if (sel.value !== S.grp) { S.grp = ''; sel.value = ''; }
  }
  function change(i) {
    if (i.on_hand == null || i.prev_qty == null) return '<span class="muted">—</span>';
    var d = Math.round((Number(i.on_hand) - Number(i.prev_qty)) * 100) / 100;
    if (!d) return '<span class="muted">0</span>';
    return '<span class="mono ' + (d > 0 ? 'up' : 'down') + '" title="Was ' + esc(qty(i.prev_qty)) + ' on ' + esc(day(i.prev_date)) + '">' +
      (d > 0 ? '+' : '−') + esc(qty(Math.abs(d))) + '</span>';
  }
  /* The supplier tag for an item: its profile when the name is linked, otherwise the typed name. */
  function supCell(i) {
    var T = window.RexiusSupTag, sup = i.supplier_id ? (S.suppliers || []).find(function (x) { return x.id === i.supplier_id; }) : null;
    if (sup) return T ? T.tag(sup) : esc(sup.name);
    if (i.supplier) return T ? T.tag({ id: null, name: i.supplier }) : esc(i.supplier);
    return '<span class="muted">—</span>';
  }
  function parentRow(name, fam, last) {
    var sups = [], ids = {};
    fam.forEach(function (x) { var k = x.supplier_id || norm(x.supplier || ''); if (!k || ids[k]) return; ids[k] = 1; sups.push(x); });
    var on = fam.reduce(function (a, x) { return x.on_hand == null ? a : a + Number(x.on_hand); }, 0), units = {}; fam.forEach(function (x) { if (x.unit) units[x.unit] = 1; });
    return '<tr class="parent"><td class="name"><b>' + esc(name) + '</b><span class="sub noprint">' + sups.length + ' supplier' + (sups.length === 1 ? '' : 's') + ' · ' + fam.length + ' items</span></td>' +
      '<td class="noprint">' + sups.map(supCell).join('') + '</td>' +
      '<td class="noprint" colspan="4"><span class="muted" style="font-size:.8rem">' + (fam.every(function (x) { return x.basis === 'volume'; }) ? 'One ingredient in recipes; Mix Maker fills it in whole packages from any line below.' : 'One product; each line below is counted and priced on its own.') + '</span></td>' +
      '<td class="n"><span class="mono">' + (Object.keys(units).length === 1 ? esc(qty(on)) + ' <span class="muted" style="font-size:.78rem">' + esc(Object.keys(units)[0]) + '</span>' : '<span class="muted">mixed units</span>') + '</span></td><td class="ponly pbox"></td>' +
      '<td class="noprint" colspan="' + (S.setup ? 3 : 4) + '"></td></tr>';
  }
  function itemRow(i, last, sub) {
    var extra = [sub ? (i.package ? 'per ' + i.package : '') + (cfOf(i) ? ' · ' + qty(cfOf(i)) + ' cu ft' : '') : (i.mix_name ? 'in recipes as ' + i.mix_name : ''), i.organic_class ? ORG[i.organic_class] : '']
      .map(function (x) { return String(x || '').replace(/^ · /, ''); }).filter(Boolean);
    return '<tr class="' + (i.active ? '' : 'off') + (sub ? ' subrow' : '') + '"><td class="name">' + nameHtml(i) +
      (i.active ? '' : ' <span class="tag">Inactive</span>') +
      (extra.length ? '<span class="sub noprint">' + esc(extra.join(' · ')) + '</span>' : '') + '</td>' +
      '<td class="noprint">' + supCell(i) + '</td>' +
      '<td class="noprint">' + (i.unit ? esc(i.unit) : '<span class="muted">—</span>') + (i.package_lbs != null ? '<span class="sub">' + esc(qty(i.package_lbs)) + ' lb each</span>' : '') + '</td>' +
      '<td class="noprint">' + minCell(i) + '</td>' +
      '<td class="noprint">' + (i.owner === 'customer' ? '<span class="tag">Customer</span>' : 'Rexius') + '</td>' +
      '<td class="noprint">' + forCell(i) + '</td>' +
      '<td class="n">' + onHandCell(i, last) + '</td><td class="ponly pbox"></td>' +
      '<td class="noprint">' + costCell(i) + '</td><td class="noprint">' + nextCell(i) + '</td>' +
      '<td class="noprint notes">' + (i.notes ? esc(i.notes) : '<span class="muted">—</span>') + '</td>' +
      '<td class="n noprint"><button class="btn sm" data-item="' + esc(i.id) + '">' + (S.can ? 'More' : 'History') + '</button></td></tr>';
  }
  function rows() {
    groupOptions();
    var list = visible(), last = latestDate(), live = S.items.filter(function (i) { return i.active; }).length;
    $('#f-count').textContent = (list.length === live && !S.showOff ? live + ' items' : list.length + ' of ' + S.items.length + ' items') +
      (last ? ' · last count ' + day(last) : ' · no counts yet');
    var html = '', cols = 12;
    groupsOf(list).forEach(function (g) {
      var mine = list.filter(function (i) { return (i.grp || '') === g; });
      html += '<tr class="grp"><th colspan="' + cols + '">' + esc(grpName(g)) + ' <span class="muted mono">' + mine.length + '</span></th></tr>';
      if (S.setup) { html += mine.map(function (i) { return setupRow(i, last); }).join(''); return; }
      /* Items that are one ingredient in a recipe (the same "Name in a recipe", e.g. Peat Moss) are shown
         as one parent line, then a sub line per item: each supplier, package size and cost. */
      var seen = {};
      mine.forEach(function (i) {
        /* the recipe name when it has one, otherwise the product name it shares with other lines */
        var famKey = function (x) { return norm((x.mix_name || '').trim() || x.name); }, key = famKey(i);
        var fam = mine.filter(function (x) { return famKey(x) === key; });
        if (fam.length > 1) {
          if (seen[key]) return;
          seen[key] = 1;
          html += parentRow((i.mix_name || '').trim() || i.name, fam, last) + fam.map(function (x) { return itemRow(x, last, true); }).join('');
        } else html += itemRow(i, last, false);
      });
    });
    $('#f-rows').innerHTML = html || '<tr><td class="empty" colspan="' + cols + '">' + (S.items.length ? 'No items match.' : 'No fertilizer items yet.') + '</td></tr>';
  }

  /* ================= entering a count ================= */
  function entered() {
    return Array.prototype.filter.call(view.querySelectorAll('input[data-count]'), function (el) { return el.value.trim() !== ''; });
  }
  /* edit = { id, count_date, note, lines: {itemId: qty} } to correct a saved count; null for a new one. */
  function countView(edit) {
    S.counting = true;
    var lines = edit ? edit.lines : {};
    var list = S.items.filter(function (i) { return i.active || lines[i.id] != null; });
    var html = '';
    groupsOf(list).forEach(function (g) {
      html += '<tr class="grp"><th colspan="3">' + esc(grpName(g)) + '</th></tr>';
      html += list.filter(function (i) { return (i.grp || '') === g; }).map(function (i) {
        return '<tr><td class="name">' + nameHtml(i) + '</td>' +
          '<td class="n"><span class="mono">' + esc(qty(nowQty(i))) + '</span>' +
          (i.counted_on ? '<span class="sub wide">' + esc(day(i.counted_on)) + (Number(i.received) > 0 ? ' + ' + esc(qty(i.received)) + ' received' : '') + '</span>' : '') + '</td>' +
          '<td class="n" style="white-space:nowrap"><input class="wt" inputmode="decimal" autocomplete="off" data-count="' + esc(i.id) + '" value="' +
          esc(lines[i.id] != null ? Number(lines[i.id]) : '') + '" aria-label="Count for ' + esc(fullName(i)) + '">' +
          '<span class="unit muted">' + esc(i.unit) + '</span></td></tr>';
      }).join('');
    });
    view.innerHTML =
      '<div class="head"><h1>' + (edit ? 'Correct a count' : 'Enter a count') + '</h1></div>' +
      '<div class="panel" style="margin-bottom:12px"><div class="form">' +
      '<label class="field"><span>Inventory date</span><input type="date" id="c-date" max="' + today() + '" value="' + esc(edit ? edit.count_date : today()) + '"></label>' +
      '<label class="field"><span>Note <small>(optional)</small></span><input id="c-note" maxlength="300" value="' + esc(edit ? edit.note : '') + '"></label>' +
      '</div><p class="muted" style="margin:12px 0 0;font-size:.85rem">Type what is on hand for each item. Leave a box blank if the item wasn\'t counted — it keeps its last number. ' +
      '<label class="link">Or fill the boxes from a count spreadsheet<input type="file" id="c-file" accept=".xlsx,.csv,.tsv,.txt" hidden></label>.</p></div>' +
      '<div class="scroll"><table><thead><tr><th>Product</th><th class="n">On hand now</th><th class="n">New count</th></tr></thead><tbody id="c-rows">' + html + '</tbody></table></div>' +
      '<div class="countbar"><span id="c-n" class="mono"></span><span class="hint" id="c-hint" role="alert"></span><span class="sp"></span>' +
      '<button class="btn" id="c-cancel">Cancel</button><button class="btn primary" id="c-save">Save count</button></div>';
    var hint = $('#c-hint'), total = list.length;

    function check(el) {
      var raw = el.value.trim(), v = num(raw);
      el.classList.toggle('err', raw !== '' && (isNaN(v) || v >= 10000000));
    }
    function tally() { $('#c-n').textContent = entered().length + ' of ' + total + ' entered'; }
    Array.prototype.forEach.call(view.querySelectorAll('input[data-count]'), check);
    tally();

    $('#c-rows').addEventListener('input', function (e) {
      if (e.target.dataset.count) { check(e.target); tally(); hint.textContent = ''; $('#c-cancel').textContent = 'Cancel'; delete $('#c-cancel').dataset.armed; }
    });
    $('#c-rows').addEventListener('keydown', function (e) {       /* Enter / arrows walk down the sheet */
      if (!e.target.dataset.count || ['Enter', 'ArrowDown', 'ArrowUp'].indexOf(e.key) === -1) return;
      var all = Array.prototype.slice.call(view.querySelectorAll('input[data-count]'));
      var next = all[all.indexOf(e.target) + (e.key === 'ArrowUp' ? -1 : 1)];
      e.preventDefault(); if (next) { next.focus(); next.select(); }
    });
    $('#c-cancel').addEventListener('click', function () {
      if (entered().length && !this.dataset.armed) { this.dataset.armed = '1'; this.textContent = 'Discard this count?'; return; }
      listView();
    });
    $('#c-file').addEventListener('change', async function (e) {
      var f = e.target.files[0]; e.target.value = ''; if (!f) return;
      hint.textContent = '';
      try { hint.textContent = fillFrom(await readGrid(f)); hint.classList.add('info'); }
      catch (err) { hint.classList.remove('info'); hint.textContent = err.message || String(err); }
      Array.prototype.forEach.call(view.querySelectorAll('input[data-count]'), check); tally();
    });
    $('#c-save').addEventListener('click', async function () {
      var btn = this, date = $('#c-date').value, done = entered();
      hint.classList.remove('info'); hint.textContent = '';
      if (!date) { hint.textContent = 'Pick the inventory date.'; return; }
      if (date > today()) { hint.textContent = 'The inventory date can\'t be in the future.'; return; }
      if (view.querySelector('input[data-count].err')) { hint.textContent = 'Fix the boxes marked in red — numbers only.'; view.querySelector('input[data-count].err').focus(); return; }
      if (!done.length) { hint.textContent = 'Enter at least one count.'; return; }
      btn.disabled = true;
      var r = await core.rpc('save_fert_count', {
        p_date: date, p_note: $('#c-note').value.trim(), p_id: edit ? edit.id : null,
        p_lines: done.map(function (el) { return { id: el.dataset.count, qty: num(el.value) }; })
      });
      if (r.error) { btn.disabled = false; hint.textContent = R.friendly(r.error); return; }
      S.counting = false;
      listView(); window.scrollTo(0, 0);
      await reload('Count saved — ' + done.length + ' item' + (done.length === 1 ? '' : 's') + '.');
    });
  }

  /* Read a count spreadsheet (the old Fertilizer Inventory sheet, or any sheet with
     a product name and its number in the next filled cell) and fill matching boxes. */
  async function readGrid(f) {
    var io = window.RexiusProductsIO;
    if (!io) throw new Error('The spreadsheet reader did not load. Reload the page and try again.');
    if (f.size > 5 * 1024 * 1024) throw new Error('That file is over 5 MB.');
    if (/\.xls$/i.test(f.name)) throw new Error('Old .xls files aren\'t supported. Save as .xlsx or .csv.');
    return /\.xlsx$/i.test(f.name) ? await io.readXlsx(await f.arrayBuffer()) : io.parseDelimited(await f.text());
  }
  function fillFrom(grid) {
    var boxes = {}, filled = 0, loose = [];
    Array.prototype.forEach.call(view.querySelectorAll('input[data-count]'), function (el) {
      var i = byId(el.dataset.count); if (!i) return;
      boxes[norm(fullName(i))] = el; if (!tagOf(i)) boxes[norm(i.name)] = el;      /* a shared name needs its tag: "4 Way Lime | Bags" */
    });
    grid.forEach(function (row) {
      for (var c = 0; c < row.length; c++) {
        var name = String(row[c] == null ? '' : row[c]).trim();
        if (!name || !isNaN(num(name))) continue;
        var next = '';
        for (var k = c + 1; k < row.length && !next; k++) next = String(row[k] == null ? '' : row[k]).trim();
        var v = num(next);
        if (isNaN(v)) continue;
        var el = boxes[norm(name)];
        if (el) { el.value = String(Math.round(v * 100) / 100); filled++; } else loose.push(name);
        c = row.length;
      }
    });
    if (!filled && !loose.length) throw new Error('Couldn\'t find product names with numbers beside them in that file.');
    return 'Filled ' + filled + ' box' + (filled === 1 ? '' : 'es') + ' from the file. Check them, then save.' +
      (loose.length ? ' Not on this list: ' + loose.slice(0, 12).join(', ') + (loose.length > 12 ? ' and ' + (loose.length - 12) + ' more' : '') + '.' : '');
  }

  /* ================= history tab: items down, the last 12 counts across ================= */
  async function historyTab() {
    var seq = ++H.seq;
    if (!H.counts.length) histView.innerHTML = '<p class="muted">Loading…</p>';
    try {
      var res = await Promise.all([core.rpc('fert_history', { n: 12 }), core.rpc('fert_inventory'), core.from('fert_items').select('id,supplier')]);
      if (seq !== H.seq) return;
      var d = must(res[0]) || {};
      H.counts = d.counts || []; H.cells = d.cells || {}; H.items = must(res[1]) || [];
      var hs = {}; (res[2].data || []).forEach(function (x) { hs[x.id] = x.supplier || ''; }); H.items.forEach(function (x) { x.supplier = hs[x.id] || ''; });
    } catch (err) {
      if (seq !== H.seq) return;
      var m = R.friendly(err), setup = /^SETUP:/.test(m) || (err && (err.code === '42P01' || err.code === 'PGRST205'));
      histView.innerHTML = '<div class="panel notice"><h2>' + (setup ? 'One-time setup needed' : 'Couldn\'t load fertilizer history') + '</h2>' +
        (setup ? '<p class="muted" style="margin:0">Run <code>sql/core_006_fertilizer_history.sql</code> in the Production Supabase SQL editor, then reload this page.</p>'
               : '<p>' + esc(m) + '</p>') + '</div>';
      return;
    }
    var groups = groupsOf(H.items);
    if (H.grp && groups.indexOf(H.grp.slice(1)) === -1) H.grp = '';
    histView.innerHTML =
      '<div class="head"><h1>Fertilizer history</h1><span class="count" id="h-count"></span></div>' +
      '<div class="tools noprint">' +
      '<input type="search" id="h-q" placeholder="Search fertilizer" aria-label="Search fertilizer">' +
      '<select id="h-grp" aria-label="Filter by group"><option value="">All groups</option>' +
      groups.map(function (g) { return '<option value="=' + esc(g) + '">' + esc(grpName(g)) + '</option>'; }).join('') + '</select>' +
      '<label class="chk"><input type="checkbox" id="h-off"> Show inactive</label><span class="sp"></span>' +
      '<span class="muted" style="font-size:.82rem">Grey = not counted that day, carried from the count before</span></div>' +
      '<div class="scroll" id="h-scroll"><table class="hist"><thead><tr><th>Product</th>' +
      (H.counts.length ? H.counts.map(function (c, k) {
        return '<th class="d' + (k === H.counts.length - 1 ? ' new' : '') + '"' + (c.note ? ' title="' + esc(c.note) + '"' : '') + '>' + esc(shortDay(c.count_date)) + '<span class="sub">' + esc(String(c.count_date).slice(0, 4)) + '</span></th>';
      }).join('') : '<th>No counts yet</th>') +
      '</tr></thead><tbody id="h-rows"></tbody></table></div>';
    $('#h-q').value = H.q; $('#h-grp').value = H.grp; $('#h-off').checked = H.showOff;
    $('#h-q').addEventListener('input', function (e) { H.q = e.target.value; histRows(); });
    $('#h-grp').addEventListener('change', function (e) { H.grp = e.target.value; histRows(); });
    $('#h-off').addEventListener('change', function (e) { H.showOff = e.target.checked; histRows(); });
    histRows();
    var sc = $('#h-scroll'); sc.scrollLeft = sc.scrollWidth;          /* newest count is on the right */
  }
  function shortDay(d) {                               /* "Dec 2" */
    var p = String(d).slice(0, 10).split('-');
    return new Date(+p[0], +p[1] - 1, +p[2]).toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
  }
  function histRows() {
    var q = norm(H.q), n = H.counts.length, last = n - 1, cols = Math.max(n, 1) + 1, html = '';
    var list = H.items.filter(function (i) {
      if (!H.showOff && !i.active) return false;
      if (H.grp && (i.grp || '') !== H.grp.slice(1)) return false;
      return !q || norm(i.name + ' ' + i.grp).indexOf(q) !== -1;
    });
    $('#h-count').textContent = list.length + ' items · ' + (n ? 'last ' + n + ' count' + (n === 1 ? '' : 's') : 'no counts yet');
    groupsOf(list).forEach(function (g) {
      html += '<tr class="grp"><th colspan="' + cols + '"><span class="stick">' + esc(grpName(g)) + '</span></th></tr>';
      html += list.filter(function (i) { return (i.grp || '') === g; }).map(function (i) {
        var mine = H.cells[i.id] || {};
        return '<tr class="' + (i.active ? '' : 'off') + '"><td class="name">' + (tagOf(i, H.items) ? nameHtml(i, H.items) : '<b>' + esc(i.name) + '</b>' +
          (i.unit ? ' <span class="muted">' + esc(i.unit) + '</span>' : '')) + '</td>' +
          (n ? H.counts.map(function (c, k) {
            var v = mine[c.id];
            return '<td class="v' + (k === last ? ' new' : '') + (v && !v[1] ? ' carry' : '') + '"' +
              (v && !v[1] ? ' title="Not counted on this date — carried from the count before"' : '') + '>' + (v ? esc(qty(v[0])) : '<span class="muted">—</span>') + '</td>';
          }).join('') : '<td></td>') + '</tr>';
      }).join('');
    });
    $('#h-rows').innerHTML = html || '<tr><td class="empty" colspan="' + cols + '">' + (H.items.length ? 'No items match.' : 'No fertilizer items yet.') + '</td></tr>';
  }

  /* ================= count history ================= */
  async function historyDialog() {
    var admin = !!S.me.is_admin;
    var m = openModal('<h2>Count history</h2><div id="h-body"><p class="muted">Loading…</p></div>' +
      '<div class="hint" id="h-hint" role="alert"></div><div class="actions"><span class="sp"></span><button class="btn" id="h-close">Close</button></div>', true);
    $('#h-close', m).addEventListener('click', closeModal);
    var list;
    try { list = must(await core.rpc('fert_count_list')) || []; }
    catch (err) { $('#h-body', m).innerHTML = '<p>' + esc(R.friendly(err)) + '</p>'; return; }
    if (!$('#h-body', m)) return;                    /* closed while loading */
    $('#h-body', m).innerHTML = list.length
      ? '<div class="scroll" style="max-height:56vh;overflow:auto"><table><thead><tr><th>Inventory date</th><th class="n">Items</th><th>Entered by</th><th>Note</th><th></th></tr></thead><tbody>' +
        list.map(function (c) {
          return '<tr><td><b>' + esc(day(c.count_date)) + '</b></td><td class="n mono">' + esc(c.items) + '</td>' +
            '<td>' + esc(c.by_name || '—') + '</td><td class="muted">' + esc(c.note) + '</td><td class="n" style="white-space:nowrap">' +
            '<button class="btn sm" data-diff="' + esc(c.id) + '">Differences</button> ' +
            (S.can ? '<button class="btn sm" data-fix="' + esc(c.id) + '">Correct</button> ' : '') +
            (admin ? '<button class="btn sm danger" data-del="' + esc(c.id) + '">Delete</button>' : '') + '</td></tr>';
        }).join('') + '</tbody></table></div>'
      : '<p class="muted">No counts have been saved yet.</p>';
    $('#h-body', m).addEventListener('click', async function (e) {
      var fix = e.target.closest('[data-fix]'), del = e.target.closest('[data-del]'), dif = e.target.closest('[data-diff]'), hint = $('#h-hint', m), r;
      if (dif) {
        /* where this count differed from what on hand was expected to be (the count before it plus what was received) */
        var old = m.querySelector('tr.diffrow'); if (old) { var same = old.dataset.for === dif.dataset.diff; old.remove(); if (same) return; }
        dif.disabled = true; r = await core.rpc('fert_count_differences', { p_count: dif.dataset.diff }); dif.disabled = false;
        if (r.error) { hint.textContent = R.friendly(r.error); return; }
        var tr = document.createElement('tr'); tr.className = 'diffrow'; tr.dataset.for = dif.dataset.diff;
        tr.innerHTML = '<td colspan="5" style="background:var(--bg)">' + ((r.data || []).length
          ? '<table><thead><tr><th>Product</th><th class="n">Expected</th><th class="n">Counted</th><th class="n">Difference</th></tr></thead><tbody>' + r.data.map(function (d) {
              return '<tr><td><b>' + esc(d.name) + '</b> <span class="muted">' + esc(d.unit || '') + '</span></td><td class="n mono">' + esc(qty(d.expected)) + '</td><td class="n mono">' + esc(qty(d.counted)) + '</td><td class="n mono ' + (Number(d.diff) < 0 ? 'warntext' : '') + '">' + (Number(d.diff) > 0 ? '+' : '') + esc(qty(d.diff)) + '</td></tr>'; }).join('') + '</tbody></table>'
          : '<span class="muted">No differences recorded for this count. Counts saved before receiving was added have nothing to compare against.</span>') + '</td>';
        dif.closest('tr').after(tr);
      } else if (fix) {
        var c = list.find(function (x) { return x.id === fix.dataset.fix; });
        fix.disabled = true;
        r = await core.from('fert_count_lines').select('item_id,qty').eq('count_id', c.id);
        if (r.error) { fix.disabled = false; hint.textContent = R.friendly(r.error); return; }
        var lines = {}; r.data.forEach(function (l) { lines[l.item_id] = l.qty; });
        closeModal(); countView({ id: c.id, count_date: c.count_date, note: c.note, lines: lines }); window.scrollTo(0, 0);
      } else if (del) {
        if (!del.dataset.armed) {
          Array.prototype.forEach.call(m.querySelectorAll('[data-del]'), function (b) { delete b.dataset.armed; b.textContent = 'Delete'; });
          del.dataset.armed = '1'; del.textContent = 'Confirm delete';
          hint.textContent = 'This removes that count for good. Items go back to the number from their count before it.'; return;
        }
        del.disabled = true;
        r = await core.rpc('delete_fert_count', { p_id: del.dataset.del });
        if (r.error) { del.disabled = false; hint.textContent = R.friendly(r.error); return; }
        closeModal(); await reload('Count deleted.');
      }
    });
  }

  /* ================= one item: details, edit, its past counts ================= */
  function itemDialog(i) {
    var isNew = !i, admin = !!S.me.is_admin;
    i = i || { name: '', grp: S.grp.charAt(0) === '=' ? S.grp.slice(1) : '', unit: '', notes: '', active: true, owner: 'rexius', reserved: [], mix_name: '' };
    var sel = function (id, map, cur, blank) {
      return '<select id="' + id + '">' + (blank ? '<option value="">' + blank + '</option>' : '') + Object.keys(map).map(function (k) {
        return '<option value="' + esc(k) + '"' + (cur === k ? ' selected' : '') + '>' + esc(map[k]) + '</option>'; }).join('') + '</select>';
    };
    var packMap = {}; PACKS.forEach(function (x) { packMap[x] = x; });
    if (i.package) packMap[i.package] = i.package;        /* the sheet takes the word from "Counted in" */
    var chosen = new Set(i.reserved || []);
    var opts = function (a) { return a.map(function (x) { return '<option value="' + esc(x) + '">'; }).join(''); };
    var m = openModal(
      '<h2>' + (isNew ? 'Add fertilizer item' : S.can ? 'Edit item' : esc(i.name)) + '</h2>' +
      (S.can ? '<form class="form" novalidate>' +
        '<label class="field full"><span>Name</span><input id="i-name" maxlength="160" value="' + esc(i.name) + '"></label>' +
        '<label class="field"><span>Group</span><input id="i-grp" maxlength="60" list="i-grps" value="' + esc(i.grp) + '">' +
        '<datalist id="i-grps">' + opts(groupsOf(S.items.concat({ grp: LAST })).filter(Boolean)) + '</datalist></label>' +
        '<label class="field"><span>Counted in <small>(optional)</small></span><input id="i-unit" maxlength="20" list="i-units" placeholder="bags, totes, lbs…" value="' + esc(i.unit) + '">' +
        '<datalist id="i-units">' + opts(UNITS) + '</datalist></label>' +
        '<label class="field"><span>Pounds in one package <small>(optional)</small></span><input id="i-pkg" inputmode="decimal" placeholder="50" value="' + esc(i.package_lbs == null ? '' : Number(i.package_lbs)) + '"></label>' +
        '<label class="field full"><span>Supplier <small>(optional) — a mix can ask for one supplier\'s product, or take any. A name from the Suppliers tab links the item to that profile.</small></span>' +
        '<input id="i-sup" maxlength="80" list="i-sups" value="' + esc(i.supplier || '') + '"><datalist id="i-sups">' +
        opts(Array.from(new Set((S.suppliers || []).map(function (x) { return x.name; }).concat(S.items.map(function (x) { return (x.supplier || '').trim(); })).filter(Boolean))).sort()) + '</datalist></label>' +
        '<label class="field full"><span>Notes</span><textarea id="i-notes" rows="2" maxlength="500">' + esc(i.notes) + '</textarea></label>' +
        '<label class="field"><span>Whose stock</span>' + sel('i-owner', { rexius: 'Rexius bought it', customer: 'Supplied by a customer' }, i.owner || 'rexius') +
        '<small id="i-ownerNote"></small></label>' +
        '<label class="field"><span>Who can use it</span>' + sel('i-for', { any: 'Any customer', some: 'Reserved for specific customers' }, chosen.size ? 'some' : 'any') + '</label>' +
        '<div class="field full" id="i-custW" hidden><span>Reserved for</span><div id="i-custs" class="checks"></div>' +
        '<div class="actions"><input id="i-newCust" maxlength="160" placeholder="Add a customer" style="flex:1;min-width:0;padding:7px 10px;background:var(--bg);border:1px solid var(--line);border-radius:var(--r)">' +
        '<button class="btn sm" id="i-addCust" type="button">Add</button></div></div>' +
        '<h3 class="full sec">In Mix Maker</h3>' +
        '<label class="field full"><span>Used in a mix as</span>' + sel('i-basis', DOSE, i.basis || '', 'Not used in mixes') + '</label>' +
        '<label class="field" id="i-costW"><span id="i-costL">Cost</span><input id="i-cost" inputmode="decimal" value="' + esc(i.cost == null ? '' : Number(i.cost)) + '"></label>' +
        '<label class="field" id="i-orgW"><span>Organic</span>' + sel('i-org', ORG, i.organic_class || '', 'Not classified') + '</label>' +
        '<label class="field" id="i-packW"><span>Package</span>' + sel('i-pack', packMap, i.package || 'bag') + '</label>' +
        '<label class="field" id="i-ypW"><span>Cubic feet in one package <small>(a 2 yd tote is 54)</small></span><input id="i-yp" inputmode="decimal" value="' + esc(cfOf(i) == null ? '' : cfOf(i)) + '"></label>' +
        '<label class="chk full" id="i-bycfW"><input type="checkbox" id="i-bycf"' + (i.by_cf ? ' checked' : '') + '> Measured by the cubic foot in a mix <small>(the package is for inventory only, so a mix can take any amount. Worm castings.)</small></label>' +
        '<label class="chk full" id="i-halfW"><input type="checkbox" id="i-half"' + (i.halves ? ' checked' : '') + '> Can be used as half a package per batch <small>(as long as the whole mix takes a whole number. Jumbo peat bales.)</small></label>' +
        '<label class="field" id="i-lbW"><span>Weight, lbs per yard <small>(optional)</small></span><input id="i-lbs" inputmode="decimal" value="' + esc(i.lbs_per_yard == null ? '' : Number(i.lbs_per_yard)) + '"></label>' +
        '<label class="field full" id="i-mnW"><span>Name in a recipe / family <small>(optional)</small></span><input id="i-mixname" maxlength="160" value="' + esc(i.mix_name || '') + '">' +
        '<small>Give every size and supplier of one material the same name here (Peat Moss): the list shows them as one line with a sub line per item, and Mix Maker treats them as one ingredient worked out in whole packages.</small></label>' +
        '<label class="chk" style="grid-column:1/-1"><input type="checkbox" id="i-active"' + (i.active ? ' checked' : '') + '> Active <span class="muted">— untick to take it off the count sheet</span></label></form>' : '') +
      (isNew ? '' : '<div class="field"><span>Past counts</span><div id="i-hist" class="muted" style="font-weight:400">Loading…</div></div>') +
      '<div class="hint" id="i-hint" role="alert"></div><div class="actions">' +
      (!isNew && admin ? '<button class="btn danger" id="i-del" type="button">Delete</button>' : '') + '<span class="sp"></span>' +
      '<button class="btn" id="i-cancel" type="button">' + (S.can ? 'Cancel' : 'Close') + '</button>' +
      (S.can ? '<button class="btn primary" id="i-save" type="button">Save</button>' : '') + '</div>');
    var hint = $('#i-hint', m);
    $('#i-cancel', m).addEventListener('click', closeModal);
    if (S.can && isNew) $('#i-name', m).focus();
    function drawCusts() {
      var box = $('#i-custs', m); if (!box) return;
      box.innerHTML = S.customers === null ? '<small>The customer list comes from Mix Maker, which is not set up yet.</small>'
        : S.customers.length ? S.customers.filter(function (c) { return c.active || chosen.has(c.id); }).map(function (c) {
            return '<label class="chk"><input type="checkbox" data-cust="' + esc(c.id) + '"' + (chosen.has(c.id) ? ' checked' : '') + '> ' + esc(c.name) + '</label>'; }).join('')
        : '<small>No customers yet. Add the first one below.</small>';
    }
    function sync() {
      var b = $('#i-basis', m).value, own = $('#i-owner', m).value === 'customer';
      $('#i-custW', m).hidden = $('#i-for', m).value !== 'some';
      $('#i-ownerNote', m).textContent = own ? 'Counted like anything else. Its cost is never used in mix pricing.' : '';
      $('#i-costW', m).hidden = own;
      $('#i-costL', m).textContent = b === 'weight' ? 'Cost per pound' : b === 'per_yard' ? 'Cost per finished yard' : b === 'volume' ? 'Cost per ' + $('#i-pack', m).value : 'Cost';
      ['#i-packW', '#i-ypW', '#i-lbW', '#i-bycfW', '#i-halfW'].forEach(function (x) { $(x, m).hidden = b !== 'volume'; });
      $('#i-orgW', m).hidden = !b;
    }
    if (S.can) {
      drawCusts(); sync();
      ['#i-basis', '#i-owner', '#i-for', '#i-pack'].forEach(function (x) { $(x, m).addEventListener('change', sync); });
      $('#i-custs', m).addEventListener('change', function (e) {
        var id = e.target.dataset.cust; if (!id) return;
        if (e.target.checked) chosen.add(id); else chosen.delete(id);
      });
      $('#i-addCust', m).addEventListener('click', async function () {
        var name = $('#i-newCust', m).value.trim(); if (!name) return;
        hint.textContent = '';
        var r = await R.client.schema('mixmaker').from('customers').insert({ name: name }).select('id,name,active').single();
        if (r.error && r.error.code === '23505') {
          var hit = (S.customers || []).find(function (c) { return norm(c.name) === norm(name); });
          if (hit) { chosen.add(hit.id); $('#i-newCust', m).value = ''; drawCusts(); } else hint.textContent = 'That customer is already on the list.';
          return;
        }
        if (r.error) { hint.textContent = R.friendly(r.error); return; }
        S.customers = (S.customers || []).concat(r.data).sort(function (a, b) { return a.name.localeCompare(b.name); });
        chosen.add(r.data.id); $('#i-newCust', m).value = ''; drawCusts();
      });
    }

    if (!isNew) core.rpc('fert_item_history', { item: i.id }).then(function (r) {
      var box = $('#i-hist', m); if (!box) return;
      if (r.error) { box.textContent = R.friendly(r.error); return; }
      box.innerHTML = r.data.length
        ? '<div class="scroll" style="max-height:200px;overflow:auto"><table><tbody>' + r.data.map(function (h) {
            return '<tr><td>' + esc(day(h.count_date)) + '</td><td class="n mono">' + esc(qty(h.qty)) + (i.unit ? ' ' + esc(i.unit) : '') +
              '</td><td class="muted">' + esc(h.note) + '</td></tr>';
          }).join('') + '</tbody></table></div>'
        : 'Not counted yet.';
    });
    if (!S.can) return;

    $('#i-save', m).addEventListener('click', async function () {
      var name = $('#i-name', m).value.trim();
      if (!name) { hint.textContent = 'Give the item a name.'; return; }
      var basis = $('#i-basis', m).value || null, own = $('#i-owner', m).value, vol = basis === 'volume';
      var costT = $('#i-cost', m).value.trim(), cost = own === 'customer' || costT === '' ? null : num(costT);
      var ypT = $('#i-yp', m).value.trim(), cf = vol && ypT !== '' ? num(ypT) : null, yp = cf > 0 ? Math.round(cf / 27 * 10000) / 10000 : null;
      var lbT = $('#i-lbs', m).value.trim(), lbs = vol && lbT !== '' ? num(lbT) : null;
      if (cost !== null && !(cost >= 0)) { hint.textContent = 'Cost has to be a number.'; return; }
      if (vol && !(cf > 0 && cf < 1000)) { hint.textContent = 'Enter how many cubic feet are in one ' + $('#i-pack', m).value + ', so a mix can be worked out in whole packages.'; return; }
      if (lbs !== null && !(lbs > 0)) { hint.textContent = 'Weight has to be a number of pounds.'; return; }
      var held = $('#i-for', m).value === 'some' ? Array.from(chosen) : [];
      if ($('#i-for', m).value === 'some' && !held.length) { hint.textContent = 'Tick at least one customer, or choose "Any customer".'; return; }
      var pkgT = $('#i-pkg', m).value.trim(), pkg = pkgT === '' ? null : num(pkgT);
      if (pkg !== null && !(pkg > 0 && pkg <= 10000)) { hint.textContent = 'Pounds in one package has to be a number, or blank.'; return; }
      var row = { name: name, grp: $('#i-grp', m).value.trim(), unit: $('#i-unit', m).value.trim(), package_lbs: pkg,
                  notes: $('#i-notes', m).value.trim(), active: $('#i-active', m).checked, owner: own, basis: basis,
                  package: vol ? $('#i-pack', m).value : null, yards_per_package: yp, package_cf: vol ? cf : null, by_cf: vol && $('#i-bycf', m).checked, halves: vol && $('#i-half', m).checked,
                  supplier: $('#i-sup', m).value.trim(), supplier_id: supplierIdFor($('#i-sup', m).value), lbs_per_yard: lbs,
                  organic_class: basis ? $('#i-org', m).value || null : null, mix_name: $('#i-mixname', m).value.trim() };
      this.disabled = true;
      var r = isNew ? await core.from('fert_items').insert(row).select('id').single() : await core.from('fert_items').update(row).eq('id', i.id).select('id').single();
      if (r.error) { this.disabled = false; hint.textContent = r.error.code === '23505' ? 'A line with that name, counted in and supplier is already on the list. Change one of the three.' : R.friendly(r.error); return; }
      var id = r.data.id, was = i.cost == null ? null : Number(i.cost);
      try {
        /* Cost lives in its own protected table. Typing one counts as checking it. */
        if (own !== 'customer' && (cost !== was || (cost !== null && i.needs_cost_check)))
          must(await core.from('fert_costs').upsert({ item_id: id, cost: cost, needs_cost_check: false }, { onConflict: 'item_id' }));
        var before = (i.reserved || []).slice().sort().join(','), after = held.slice().sort().join(',');
        if (before !== after) {
          must(await core.from('fert_reserved').delete().eq('item_id', id));
          if (held.length) must(await core.from('fert_reserved').insert(held.map(function (c) { return { item_id: id, customer_id: c }; })));
        }
      } catch (err) { this.disabled = false; hint.textContent = R.friendly(err); return; }
      closeModal(); await reload(isNew ? 'Item added.' : 'Saved.');
    });
    if (isNew || !admin) return;
    $('#i-del', m).addEventListener('click', async function () {
      if (!this.dataset.armed) { this.dataset.armed = '1'; this.textContent = 'Confirm delete'; hint.textContent = 'This removes the item and all of its past counts for good. Untick "Active" instead to just take it off the sheet.'; return; }
      this.disabled = true;
      var r = await core.from('fert_items').delete().eq('id', i.id);
      if (r.error) { this.disabled = false; hint.textContent = R.friendly(r.error); return; }
      closeModal(); await reload('Deleted.');
    });
  }

  /* ================= who may enter counts (admins only) ================= */
  async function countersDialog() {
    var m = openModal('<h2>Who can enter counts</h2>' +
      '<p class="muted" style="margin:0">Tick the people who count fertilizer. They can enter and correct counts and add or edit items. Everyone else who signs in can look but not change anything.</p>' +
      '<div id="w-body"><p class="muted">Loading…</p></div><div class="hint" id="w-hint" role="alert"></div>' +
      '<div class="actions"><span class="sp"></span><button class="btn" id="w-close">Done</button></div>');
    $('#w-close', m).addEventListener('click', closeModal);
    var people, picked;
    try {
      var res = await Promise.all([core.from('people').select('user_id,email,full_name,is_admin').order('email'),
                                   core.from('fert_counters').select('user_id')]);
      people = must(res[0]); picked = new Set(must(res[1]).map(function (x) { return x.user_id; }));
    } catch (err) { $('#w-body', m).innerHTML = '<p>' + esc(R.friendly(err)) + '</p>'; return; }
    if (!$('#w-body', m)) return;
    $('#w-body', m).innerHTML = '<div class="scroll" style="max-height:50vh;overflow:auto"><table><tbody>' + people.map(function (p) {
      return '<tr><td class="c" style="width:40px"><input type="checkbox" data-uid="' + esc(p.user_id) + '"' +
        (p.is_admin || picked.has(p.user_id) ? ' checked' : '') + (p.is_admin ? ' disabled' : '') +
        ' aria-label="' + esc((p.full_name || p.email) + ' can enter counts') + '"></td><td><b>' + esc(p.full_name || p.email) + '</b>' +
        (p.full_name ? '<span class="sub">' + esc(p.email) + '</span>' : '') + '</td><td class="n">' +
        (p.is_admin ? '<span class="tag">Admin</span>' : '') + '</td></tr>';
    }).join('') + '</tbody></table></div>';
    $('#w-body', m).addEventListener('change', async function (e) {
      var t = e.target; if (!t.dataset.uid) return;
      t.disabled = true; $('#w-hint', m).textContent = '';
      var r = t.checked ? await core.from('fert_counters').insert({ user_id: t.dataset.uid })
                        : await core.from('fert_counters').delete().eq('user_id', t.dataset.uid);
      t.disabled = false;
      if (r.error) { t.checked = !t.checked; $('#w-hint', m).textContent = R.friendly(r.error); }
    });
  }
  /* Another tab added an item (Mix Maker Ingredients): show it here too, if this tab has been opened. */
  /* Open one item's window from another view (Ingredients > All ingredients). */
  async function editItem(id) {
    if (!S.loaded) await start(); else { try { S.items = await fetchItems(); } catch (e) { /* keep what is loaded */ } }
    if (!S.loaded || !S.items) return 'failed';
    var i = byId(id); if (!i) return 'missing';
    itemDialog(i); return 'ok';
  }
  window.RexiusFert = { reload: function () { if (S.items && $('#f-q')) reload(); }, edit: editItem };
})();
