/* Rexius Products — Ingredients: All ingredients, Inventory IDs, and the Production flow.
   One list of everything we purchase or make to use again: packaged ingredients and fertilizers
   (counted in bags, totes, bales…) and bulk materials (by the yard). Three views share it:

     All ingredients (#ingredients)   one row per line, or the same lines bucketed under the accounting
                                      system's inventory ID with what was bought and paid added up. The
                                      inventory ID is typed right on the row (a box saves when you leave
                                      it; the company's inventory item list backs it with names and
                                      suggestions; "Auto-match" fills the lines whose name matches exactly
                                      one item). Bulk weights (lbs per yard) are on the row too.
     Inventory IDs (#inventory-ids)   the company's inventory item list, with the lines sitting on each ID.
     Production flow (#production)    what is received on the left, what it is made into on the right
                                      (../inventory-ids/flow.js draws it). A product made from other
                                      products gets its production here.

   Who can type IDs and production: admins and people ticked for "Inventory IDs" on the hub. Who can
   change a weight: admins. Everyone else on the inventory team reads.
   Reads core.ingredient_lines() and core.inventory_items; writes core.set_inventory_id(),
   core.save_ingredient_production() and core.products.lbs_per_yard.
   See sql/core_025_products_cleanup.sql and sql/core_026_inventory_ids_in_products.sql. */
(function () {
  'use strict';
  var R = window.RexiusCore;
  if (!R || R.problem) return;
  var $ = function (s, el) { return (el || document).querySelector(s); };
  var esc = R.esc, core = R.client.schema('core'), M = window.RexiusInvMatch;
  var view = $('#ingredients'), idsView = $('#invids'), flowView = $('#prodflow'), modalRoot = $('#modalRoot');
  var S = { rows: [], items: [], byId: {}, canId: false, admin: false, team: false, canRcv: false, costs: false, built: {}, q: '', f: '', by: 'line', iq: '', iff: '', fq: '', asOf: null, cols: 'stock', into: {} };
  try { S.by = window.localStorage.getItem('products.ing.by') === 'id' ? 'id' : 'line'; S.cols = window.localStorage.getItem('products.ing.cols') === 'goes' ? 'goes' : 'stock'; } catch (e) { /* no storage */ }

  function qty(v) { return v == null ? '—' : Number(v).toLocaleString(undefined, { maximumFractionDigits: 2 }); }
  function money(v) { return v == null ? '' : '$' + Number(v).toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 }); }
  function cost(v) { return v == null ? '' : '$' + Number(v).toFixed(4).replace(/(\.\d\d)0+$/, '$1'); }
  function day(d) { var p = String(d || '').split('-'); if (p.length < 3) return ''; return new Date(+p[0], +p[1] - 1, +p[2]).toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' }); }
  function norm(s) { return String(s == null ? '' : s).toLowerCase(); }
  function toast(msg) { var t = document.createElement('div'); t.className = 'toast'; t.setAttribute('role', 'status'); t.textContent = msg; document.body.appendChild(t); setTimeout(function () { t.remove(); }, 3200); }
  function unitOf(r) { return String(r.unit || '').toLowerCase(); }
  function inputsOf(r) { return (r.production && r.production.inputs) || []; }
  function rowOf(ref) { return S.rows.filter(function (r) { return r.ref === ref; })[0]; }
  /* where a line goes: sold as is (sales channels), made into (lines that list it as a production input), in mixes (Mix Maker recipes) */
  function link() { S.into = {}; S.rows.forEach(function (r) { inputsOf(r).forEach(function (i) { if (i.ref && i.ref !== r.ref) (S.into[i.ref] = S.into[i.ref] || []).push(r); }); }); }
  function intoOf(r) { return S.into[r.ref] || []; }
  function soldOf(r) { return (r.sold_in || []).map(function (n) { return n === 'Blower Scheduler' ? 'Blowers' : n; }); }
  function mixesOf(r) { return r.mixes || []; }

  /* ---------- load (shared by the three views; re-read on each visit) ---------- */
  async function load() {
    var res = await Promise.all([core.rpc('ingredient_lines'), core.from('inventory_items').select('invt_id,descr').order('invt_id'),
      core.rpc('can_edit_inventory_ids'), core.rpc('is_admin'), core.rpc('can_receive'), core.rpc('can_count_fert')]);
    if (res[0].error) throw res[0].error;
    S.items = res[1].error ? [] : (res[1].data || []).map(function (x) { return { id: x.invt_id, descr: x.descr }; });   /* no list: still works, without names or suggestions */
    S.byId = {}; S.items.forEach(function (x) { S.byId[x.id.toLowerCase()] = x; });
    S.canId = !res[2].error && res[2].data === true; S.admin = !res[3].error && res[3].data === true; S.canRcv = !res[4].error && res[4].data === true; S.team = !res[5].error && res[5].data === true;
    var names = {}; (res[0].data || []).forEach(function (r) { names[norm(r.name)] = (names[norm(r.name)] || 0) + 1; });
    S.rows = (res[0].data || []).map(function (r) {
      return Object.assign({}, r, { inventory_id: r.inventory_id || '', line: r.name + (names[norm(r.name)] > 1 && r.unit ? ' | ' + r.unit : ''),
        production: r.made_from && r.made_from.length ? { inputs: r.made_from } : null });
    }).sort(function (a, b) { return a.name.localeCompare(b.name) || String(a.unit).localeCompare(String(b.unit)); });
    S.costs = S.rows.some(function (x) { return x.cost != null || x.bought_cost != null; });
    S.asOf = new Date();
    link(); lists();
  }
  /* the pick lists the ID boxes and the production window type against */
  function lists() {
    var a = document.getElementById('invList'), b = document.getElementById('igLines');
    if (!a) { a = document.createElement('datalist'); a.id = 'invList'; document.body.appendChild(a); }
    if (!b) { b = document.createElement('datalist'); b.id = 'igLines'; document.body.appendChild(b); }
    a.innerHTML = S.items.map(function (x) { return '<option value="' + esc(x.id) + '">' + esc(x.descr) + '</option>'; }).join('');
    b.innerHTML = S.rows.map(function (r) { return '<option value="' + esc(r.line) + '">'; }).join('');
  }
  async function open(el, key, shellFn, drawFn, what) {
    if (!S.built[key]) el.innerHTML = '<p class="muted">Loading…</p>';
    try { await load(); if (!S.built[key]) { shellFn(); S.built[key] = true; } drawFn(); }
    catch (err) { if (S.built[key]) toast(R.friendly(err)); else el.innerHTML = '<div class="panel notice"><h2>Couldn\'t load ' + what + '</h2><p>' + esc(R.friendly(err)) + '</p></div>'; }
  }
  function redraw() { if (S.built.ing && !view.hidden) draw(); if (S.built.ids && !idsView.hidden) drawIds(); if (S.built.flow && !flowView.hidden) drawFlow(); }

  /* ================= All ingredients ================= */
  function show() { return open(view, 'ing', shell, function () { $('#ig-q').value = S.q; $('#ig-by').value = S.by; $('#ig-cols').value = S.cols; draw(); }, 'the ingredients'); }
  function shell() {
    view.innerHTML =
      '<div class="head"><h1>Ingredients</h1><span class="count" id="ig-count"></span></div>' +
      '<p class="muted" style="margin:0 0 10px">Everything we purchase: packaged ingredients and bulk materials, each with its inventory ID. ' +
      (S.canId ? 'Type an inventory ID in its box; it saves when you move on. ' : '') + 'What was bought comes from Receiving. Click a name to see where it goes; Edit opens the rest of a line\'s details.</p>' +
      '<div class="tools"><input type="search" id="ig-q" placeholder="Search ingredient, supplier or inventory ID" aria-label="Search ingredients">' +
      '<select id="ig-f" aria-label="Show"><option value="">Everything</option><option value="packaged">Packaged</option><option value="bulk">Bulk</option>' +
      '<option value="-noid">No inventory ID yet</option><option value="-nosup">No supplier yet</option><option value="-nowt">Bulk with no weight yet</option><option value="-made">Made from other products</option><option value="-bought">Has purchases recorded</option>' +
      '<optgroup label="Where it goes"><option value="-sold">Sold as is</option><option value="-sellmake">Sold as is and made into something</option><option value="-mixnosell">In mixes but not sold</option><option value="-nowhere">Goes nowhere yet</option></optgroup></select>' +
      '<select id="ig-cols" aria-label="Columns"><option value="stock">Stock and cost</option><option value="goes">Where it goes</option></select>' +
      '<select id="ig-by" aria-label="Arrange"><option value="line">By ingredient line</option><option value="id">By inventory ID</option></select>' +
      '<span class="sp"></span>' + (S.canId && S.items.length && M ? '<button type="button" class="btn" id="ig-auto" title="Fill in the lines whose name matches exactly one item on the inventory list">Auto-match IDs</button>' : '') +
      (S.canRcv ? '<a class="btn" href="#receiving">Receive stock</a>' : '') + '</div><div id="ig-list"></div>';
    $('#ig-q').addEventListener('input', function (e) { S.q = e.target.value; draw(); });
    $('#ig-f').addEventListener('change', function (e) { S.f = e.target.value; draw(); });
    $('#ig-by').addEventListener('change', function (e) { S.by = e.target.value; try { window.localStorage.setItem('products.ing.by', S.by); } catch (x) { /* no storage */ } draw(); });
    $('#ig-cols').addEventListener('change', function (e) { S.cols = e.target.value; try { window.localStorage.setItem('products.ing.cols', S.cols); } catch (x) { /* no storage */ } draw(); });
    if ($('#ig-auto')) $('#ig-auto').addEventListener('click', autoMatch);
    var list = $('#ig-list');
    list.addEventListener('change', function (e) { if (e.target.matches('.idin')) saveId(e.target); else if (e.target.matches('.wt')) saveWt(e.target); });
    list.addEventListener('click', function (e) {
      var u = e.target.closest('[data-use]'), p = e.target.closest('[data-prod]'), c = e.target.closest('[data-chain]');
      var ed = e.target.closest('[data-editline]');
      if (ed) editLine(rowOf(ed.dataset.editline));
      else if (c) chain(rowOf(c.dataset.chain));
      else if (u) { var box = list.querySelector('.idin[data-ref="' + u.dataset.ref + '"]'); if (box) { box.value = u.dataset.use; saveId(box); } }
      else if (p) prodDialog(rowOf(p.dataset.prod));
    });
    list.addEventListener('keydown', function (e) {
      if (e.key !== 'Enter' || !e.target.matches('.idin,.wt')) return;
      e.preventDefault();
      var all = Array.prototype.slice.call(list.querySelectorAll(e.target.matches('.idin') ? '.idin' : '.wt')), next = all[all.indexOf(e.target) + 1];
      if (next) { next.focus(); next.select(); } else e.target.blur();
    });
  }
  function shown() {
    var q = norm(S.q).trim();
    return S.rows.filter(function (r) {
      if (S.f === 'packaged' || S.f === 'bulk') { if (r.kind !== S.f) return false; }
      else if (S.f === '-noid') { if (r.inventory_id && !r.justSaved) return false; }
      else if (S.f === '-nosup') { if (r.supplier) return false; }
      else if (S.f === '-nowt') { if (r.kind !== 'bulk' || r.lbs_per_yard != null) return false; }
      else if (S.f === '-made') { if (!inputsOf(r).length) return false; }
      else if (S.f === '-bought') { if (!(Number(r.bought_qty) > 0)) return false; }
      else if (S.f === '-sold') { if (!soldOf(r).length) return false; }
      else if (S.f === '-sellmake') { if (!soldOf(r).length || !intoOf(r).length) return false; }
      else if (S.f === '-mixnosell') { if (!mixesOf(r).length || soldOf(r).length) return false; }
      else if (S.f === '-nowhere') { if (soldOf(r).length || intoOf(r).length || mixesOf(r).length) return false; }
      return !q || norm([r.name, r.supplier, r.inventory_id, r.inventory_name, r.unit, inputsOf(r).map(function (i) { return i.name + ' ' + i.inventory_id; }).join(' ')].join(' ')).indexOf(q) !== -1;
    });
  }
  function tags(r) {
    return '<span class="tag">' + (r.kind === 'bulk' ? 'Bulk' : 'Packaged') + '</span>' + (r.source === 'produced' ? ' <span class="tag warn" title="Made in production, not bought">Produced</span>' : '') +
      (r.in_mixes ? ' <span class="tag go-mix" title="Mix Maker can put this in a recipe">In mixes</span>' : '') + (r.owner && r.owner !== 'rexius' ? ' <span class="tag" title="Customer-owned stock">Customer</span>' : '');
  }
  function madeFrom(r) {
    var ins = inputsOf(r); if (!ins.length) return '';
    return '<span class="sub">Made from ' + ins.map(function (i) { var hit = i.inventory_id && S.byId[i.inventory_id.toLowerCase()]; return esc(i.name || (hit ? hit.descr : '') || i.inventory_id); }).join(', ') +
      (S.canId ? ' <button type="button" class="btn sm" data-prod="' + esc(r.ref) + '" aria-label="' + esc('Change what ' + r.line + ' is made from') + '">Change</button>' : '') + '</span>';
  }
  /* Under an ID box: the item's name when the ID is on the inventory list; the closest items when the box is empty. */
  function ideas(r) { return r.inventory_id || !S.items.length || !M ? [] : (r.ideas || (r.ideas = M.suggest(r.name, S.items, 2))); }
  function idInner(r) {
    var hit = r.inventory_id && S.byId[r.inventory_id.toLowerCase()];
    var name = r.inventory_id ? (hit ? '<span class="sub">' + esc(hit.descr) + '</span>' : S.items.length ? '<span class="sub warntext">Not on the inventory list</span>' : '') : '';
    if (!S.canId) return r.inventory_id ? '<span class="mono">' + esc(r.inventory_id) + '</span>' + name : '<span class="warntext">None yet</span>';
    return '<input class="idin" maxlength="40" autocomplete="off" autocapitalize="characters" spellcheck="false" list="invList" data-ref="' + esc(r.ref) + '" value="' + esc(r.inventory_id) + '" aria-label="' + esc('Inventory ID for ' + r.line) + '">' +
      name + ideas(r).map(function (x) {
        return '<button type="button" class="pick" data-ref="' + esc(r.ref) + '" data-use="' + esc(x.id) + '" title="Use this inventory item"><span class="mono">' + esc(x.id) + '</span> ' + esc(x.descr) + '</button>';
      }).join('');
  }
  function wtCell(r) {
    if (r.kind !== 'bulk') return '<span class="muted" title="Packaged lines carry their weight per package">—</span>';
    var v = r.lbs_per_yard == null ? '' : Number(r.lbs_per_yard);
    return S.admin ? '<input class="wt" inputmode="decimal" autocomplete="off" data-ref="' + esc(r.ref) + '" value="' + esc(v) + '" aria-label="' + esc('Pounds per yard for ' + r.name) + '">'
      : (v === '' ? '<span class="warntext">None yet</span>' : '<span class="mono">' + esc(qty(v)) + '</span>');
  }
  /* One Edit for every line: it opens the form the line lives in (a packaged item, or a bulk product with its sales channels). */
  function canEdit(r) { return r.kind === 'bulk' ? S.admin : S.team; }
  async function editLine(r) {
    if (!r || !canEdit(r)) return;
    var tool = r.kind === 'bulk' ? window.RexiusBulk : window.RexiusFert;
    if (!tool || !tool.edit) { toast('The edit form did not load. Reload the page.'); return; }
    closeModal();
    var res = await tool.edit(r.ref.slice(2));
    if (res === 'missing') toast('That line could not be found. Reload the page.');
    else if (res !== 'ok') toast('The edit form could not be opened.');
  }
  function chips(list, cls, none) { return list.length ? list.map(function (x) { return '<span class="go ' + cls + '">' + esc(x) + '</span>'; }).join('') : '<span class="muted">' + none + '</span>'; }
  function intoChips(r, none) {
    var l = intoOf(r); return l.length ? l.map(function (x) { return '<button type="button" class="go make" data-chain="' + esc(x.ref) + '" title="See where ' + esc(x.line) + ' goes">' + esc(x.line) + '</button>'; }).join('') : '<span class="muted">' + none + '</span>';
  }
  function mixChip(r, none) { var n = mixesOf(r).length; return n ? '<span class="go mix" title="' + esc(mixesOf(r).join(', ')) + '">' + n + (n === 1 ? ' recipe' : ' recipes') + '</span>' : '<span class="muted">' + none + '</span>'; }
  function goesCells(r) {
    return '<td>' + chips(soldOf(r), 'sell', 'Not sold') + '</td><td>' + intoChips(r, 'Nothing') + '</td><td>' + mixChip(r, r.in_mixes ? 'In no recipe yet' : 'Not used') + '</td>';
  }
  function stockCells(r) {
    return '<td>' + (r.supplier ? esc(r.supplier) : '<span class="warntext">None yet</span>') + '</td>' +
      '<td class="n">' + (r.tracked ? '<span class="mono">' + esc(qty(r.on_hand)) + '</span> <span class="muted">' + esc(unitOf(r)) + '</span>' +
        (r.counted_on ? '<span class="sub">counted ' + esc(day(r.counted_on)) + (Number(r.received) > 0 ? ', +' + esc(qty(r.received)) + ' received' : '') + '</span>' : '<span class="sub">never counted</span>')
        : '<span class="muted" title="The volume of this material is not tracked">Not tracked</span>') + '</td>' +
      '<td class="n">' + wtCell(r) + '</td>' +
      '<td class="n">' + (Number(r.bought_qty) > 0 ? '<span class="mono">' + esc(qty(r.bought_qty)) + '</span> <span class="muted">' + esc(unitOf(r)) + '</span><span class="sub">last ' + esc(day(r.last_received)) + '</span>' : '<span class="muted">—</span>') + '</td>' +
      (S.costs ? '<td class="n mono">' + esc(money(r.bought_cost)) + (r.last_cost_each != null ? '<span class="sub">last ' + esc(cost(r.last_cost_each)) + '</span>' : '') + '</td>' +
        '<td class="n mono">' + (r.cost != null ? esc(cost(r.cost)) + '<span class="sub">per ' + esc(r.cost_unit) + '</span>' : '<span class="muted">—</span>') + '</td>' : '');
  }
  function cells(r) {
    return '<td class="name"><button type="button" class="namebtn" data-chain="' + esc(r.ref) + '" title="See where it comes from and where it goes"><b>' + esc(r.name) + '</b></button> <span class="muted">' + esc(r.unit || '') + '</span><span class="sub">' + tags(r) + '</span>' + madeFrom(r) + '</td>' +
      '<td class="id">' + idInner(r) + '</td>' + (S.cols === 'goes' ? goesCells(r) : stockCells(r)) +
      (S.team || S.admin ? '<td class="n">' + (canEdit(r) ? '<button type="button" class="btn sm" data-editline="' + esc(r.ref) + '" aria-label="' + esc('Edit ' + r.line) + '">Edit</button>' : '') + '</td>' : '');
  }
  function count(n) {
    var ids = {}, none = 0; S.rows.forEach(function (r) { if (r.inventory_id) ids[r.inventory_id.toLowerCase()] = 1; else none++; });
    $('#ig-count').textContent = n + ' of ' + S.rows.length + ' lines · ' + Object.keys(ids).length + ' inventory IDs' + (none ? ' · ' + none + ' with no ID yet' : '');
  }
  function bought(g) {
    var byUnit = {}, paid = 0, any = false;
    g.forEach(function (r) { if (r.bought_cost != null) { paid += Number(r.bought_cost); any = true; } if (Number(r.bought_qty) > 0) byUnit[unitOf(r)] = (byUnit[unitOf(r)] || 0) + Number(r.bought_qty); });
    return { text: Object.keys(byUnit).map(function (u) { return qty(byUnit[u]) + ' ' + u; }).join(' + '), paid: any ? paid : null };
  }
  function draw() {
    var goes = S.cols === 'goes', rows = shown(), head = '<thead><tr><th>Ingredient</th><th>Inventory ID</th>' + (goes ? '<th>Sold as is</th><th>Made into</th><th>In mixes</th>'
      : '<th>Supplier</th><th class="n">On hand</th><th class="n">Lbs per yard</th><th class="n">Bought</th>' + (S.costs ? '<th class="n">Paid</th><th class="n">Cost on file</th>' : '')) + (S.team || S.admin ? '<th></th>' : '') + '</tr></thead>';
    count(rows.length);
    if (!rows.length) { $('#ig-list').innerHTML = '<p class="muted">Nothing matches.</p>'; return; }
    if (S.by === 'line') { $('#ig-list').innerHTML = '<div class="scroll"><table>' + head + '<tbody>' + rows.map(function (r) { return '<tr>' + cells(r) + '</tr>'; }).join('') + '</tbody></table></div>'; return; }
    /* by inventory ID: one bucket per ID, lines without one last */
    var groups = {}, order = [];
    rows.forEach(function (r) { var k = r.inventory_id.toLowerCase(); if (!groups[k]) { groups[k] = []; order.push(k); } groups[k].push(r); });
    order.sort(function (a, b) { return (a === '') - (b === '') || a.localeCompare(b); });
    $('#ig-list').innerHTML = '<div class="scroll"><table>' + head + '<tbody>' + order.map(function (k) {
      var g = groups[k], b = bought(g), hit = S.byId[k];
      var label = (k ? '<span class="mono">' + esc(g[0].inventory_id) + '</span> ' + esc(hit ? hit.descr : g[0].inventory_name || '') : 'No inventory ID yet') + ' <span class="muted mono">' + g.length + (g.length === 1 ? ' line' : ' lines') + '</span>';
      return '<tr class="idgrp">' + (goes ? '<th colspan="5">' + label + '</th>' : '<th colspan="5">' + label + '</th>' +
        '<th class="n mono">' + esc(b.text || '—') + '</th>' + (S.costs ? '<th class="n mono">' + (b.paid != null ? esc(money(b.paid)) : '') + '</th><th></th>' : '')) + (S.team || S.admin ? '<th></th>' : '') + '</tr>' +
        g.map(function (r) { return '<tr class="idline">' + cells(r) + '</tr>'; }).join('');
    }).join('') + '</tbody></table></div>';
  }
  async function saveId(box) {
    var row = rowOf(box.dataset.ref); if (!row) return;
    var v = box.value.trim(); if (v === row.inventory_id) { box.value = v; return; }
    box.classList.remove('saved', 'err');
    var r = await core.rpc('set_inventory_id', { p_ref: row.ref, p_value: v });
    if (r.error) { box.classList.add('err'); toast('Not saved: ' + R.friendly(r.error)); return; }
    row.inventory_id = r.data == null ? v : r.data; row.ideas = null; row.justSaved = true;   /* stays on screen under "No inventory ID yet" until the next search */
    var hit = S.byId[row.inventory_id.toLowerCase()]; row.inventory_name = hit ? hit.descr : '';
    var list = $('#ig-list'), at = document.activeElement, atRef = at && at.dataset ? at.dataset.ref : null, cls = at && at.className;
    if (S.by === 'line' && box.isConnected && at !== box) { box.closest('td').innerHTML = idInner(row); count(shown().length); }   /* in place: the box being typed in next is not disturbed */
    else { draw(); if (atRef && cls) { var again = list.querySelector('.' + String(cls).split(' ')[0] + '[data-ref="' + atRef + '"]'); if (again) again.focus(); } }
    var done = list.querySelector('.idin[data-ref="' + row.ref + '"]'); if (done) { done.classList.add('saved'); setTimeout(function () { done.classList.remove('saved'); }, 1500); }
  }
  async function saveWt(box) {
    var row = rowOf(box.dataset.ref); if (!row) return;
    var old = row.lbs_per_yard == null ? null : Number(row.lbs_per_yard), raw = box.value.trim().replace(/[,\s]/g, ''), v = raw === '' ? null : Number(raw);
    if (v !== null && (!isFinite(v) || v <= 0 || v >= 10000)) { toast('Lbs per yard must be between 1 and 9,999.'); box.value = old == null ? '' : old; return; }
    if (old === v) return;
    box.classList.remove('saved', 'err');
    var r = await core.from('products').update({ lbs_per_yard: v, weight_source: v === null ? '' : 'manual' }).eq('id', row.ref.slice(2)).select('id,lbs_per_yard').single();
    if (r.error) { box.classList.add('err'); box.value = old == null ? '' : old; toast('Not saved: ' + R.friendly(r.error)); return; }
    row.lbs_per_yard = v; box.classList.add('saved'); setTimeout(function () { box.classList.remove('saved'); }, 1500);
  }
  async function autoMatch() {
    var todo = S.rows.filter(function (r) { var s = ideas(r); return s.length && s[0].sure; });
    if (!todo.length) { toast('Nothing left that matches by name. Pick from the suggestions under each box.'); return; }
    if (!confirm('Fill in ' + todo.length + ' ' + (todo.length === 1 ? 'line' : 'lines') + ' whose name matches one inventory item exactly?\n\n' +
        todo.slice(0, 12).map(function (r) { return r.line + '  →  ' + r.ideas[0].id + ' ' + r.ideas[0].descr; }).join('\n') + (todo.length > 12 ? '\n…and ' + (todo.length - 12) + ' more' : ''))) return;
    var ok = 0;
    for (var i = 0; i < todo.length; i++) {
      var pick = todo[i].ideas[0], r = await core.rpc('set_inventory_id', { p_ref: todo[i].ref, p_value: pick.id });
      if (!r.error) { todo[i].inventory_id = pick.id; todo[i].inventory_name = pick.descr; todo[i].ideas = null; todo[i].justSaved = true; ok++; }
    }
    draw(); toast(ok + ' filled in.' + (ok < todo.length ? ' ' + (todo.length - ok) + ' could not be saved.' : ''));
  }

  /* ================= Inventory IDs: the company's item list and what sits on each ================= */
  function showIds() { return open(idsView, 'ids', shellIds, drawIds, 'the inventory IDs'); }
  function shellIds() {
    idsView.innerHTML =
      '<div class="head"><h1>Inventory IDs</h1><span class="count" id="ii-count"></span></div>' +
      '<p class="muted" style="margin:0 0 10px">The inventory items from the accounting system, and the ingredient lines that sit on each one. Several lines can share an ID. Click a line to open it under All ingredients' + (S.canId ? ', where its ID is typed' : '') + '.</p>' +
      '<div class="tools"><input type="search" id="ii-q" placeholder="Search ID, item or ingredient" aria-label="Search inventory IDs">' +
      '<select id="ii-f" aria-label="Show"><option value="">Every ID</option><option value="used">In use</option><option value="free">Nothing on it yet</option><option value="off">Typed on a line but not on the list</option></select></div><div id="ii-list"></div>';
    $('#ii-q').addEventListener('input', function (e) { S.iq = e.target.value; drawIds(); });
    $('#ii-f').addEventListener('change', function (e) { S.iff = e.target.value; drawIds(); });
    $('#ii-list').addEventListener('click', function (e) {
      var b = e.target.closest('[data-find]'); if (!b) return;
      S.q = b.dataset.find; S.f = ''; if ($('#ig-f')) $('#ig-f').value = ''; location.hash = '#ingredients';
    });
  }
  function drawIds() {
    var on = {}; S.rows.forEach(function (r) { var k = r.inventory_id.toLowerCase(); if (k) (on[k] = on[k] || []).push(r); });
    var all = S.items.map(function (x) { return { id: x.id, descr: x.descr, listed: true, lines: on[x.id.toLowerCase()] || [] }; });
    Object.keys(on).forEach(function (k) { if (!S.byId[k]) all.push({ id: on[k][0].inventory_id, descr: '', listed: false, lines: on[k] }); });
    var q = norm(S.iq).trim(), used = all.filter(function (x) { return x.lines.length; }).length, none = S.rows.filter(function (r) { return !r.inventory_id; }).length;
    var rows = all.filter(function (x) {
      if (S.iff === 'used' && !x.lines.length) return false;
      if (S.iff === 'free' && x.lines.length) return false;
      if (S.iff === 'off' && x.listed) return false;
      return !q || norm(x.id + ' ' + x.descr + ' ' + x.lines.map(function (r) { return r.line; }).join(' ')).indexOf(q) !== -1;
    });
    $('#ii-count').textContent = S.items.length + ' on the inventory list · ' + used + ' in use' + (none ? ' · ' + none + (none === 1 ? ' line' : ' lines') + ' with no ID yet' : '');
    $('#ii-list').innerHTML = rows.length ? '<div class="scroll"><table><thead><tr><th>Inventory ID</th><th>Item</th><th>Ingredient lines on it</th><th class="n">Bought</th>' + (S.costs ? '<th class="n">Paid</th>' : '') + '</tr></thead><tbody>' + rows.map(function (x) {
      var b = bought(x.lines);
      return '<tr><td class="mono" style="white-space:nowrap">' + esc(x.id) + '</td><td>' + (x.listed ? esc(x.descr) : '<span class="warntext">Not on the inventory list</span>') + '</td>' +
        '<td>' + (x.lines.length ? '<div class="chips">' + x.lines.map(function (r) { return '<button type="button" class="chip" data-find="' + esc(x.id) + '" title="Open under All ingredients">' + esc(r.line) + '</button>'; }).join('') + '</div>' : '<span class="muted">Nothing on it yet</span>') + '</td>' +
        '<td class="n mono">' + esc(b.text || '—') + '</td>' + (S.costs ? '<td class="n mono">' + (b.paid != null ? esc(money(b.paid)) : '') + '</td>' : '') + '</tr>';
    }).join('') + '</tbody></table></div>' : '<p class="muted">' + (S.items.length || all.length ? 'Nothing matches.' : 'The inventory item list has not been loaded yet.') + '</p>';
  }

  /* ================= Production flow ================= */
  function showFlow() { return open(flowView, 'flow', shellFlow, drawFlow, 'the production flow'); }
  function shellFlow() {
    flowView.innerHTML =
      '<div class="head"><h1>Production flow</h1><span class="count" id="pf-count"></span></div>' +
      '<p class="muted" style="margin:0 0 10px">What we receive, on the left, and what it is made into, on the right. Point at a box to follow its flow.' + (S.canId ? ' Click a finished product to change what it is made from.' : '') + '</p>' +
      '<div class="tools"><input type="search" id="pf-q" placeholder="Search product or ID" aria-label="Search the production flow">' +
      '<span class="legend"><span class="key raw"></span>Received<span class="key mid"></span>Made, then used again<span class="key out"></span>Finished</span><span class="sp"></span>' +
      '<span class="muted" id="pf-asof" style="font-size:.8rem"></span><button type="button" class="btn sm" id="pf-refresh">Refresh</button>' +
      (S.canId ? '<button type="button" class="btn primary" id="pf-add">Add production</button>' : '') + '</div><div id="pf-chart"></div>';
    $('#pf-q').addEventListener('input', function (e) { S.fq = e.target.value; drawFlow(); });
    $('#pf-refresh').addEventListener('click', async function () { try { await load(); drawFlow(); toast('Up to date.'); } catch (err) { toast('Couldn\'t refresh: ' + R.friendly(err)); } });
    if ($('#pf-add')) $('#pf-add').addEventListener('click', function () { prodDialog(null); });
  }
  function drawFlow() {
    if (!window.RexiusFlow) { $('#pf-chart').innerHTML = '<p class="muted">The flow chart did not load. Reload the page.</p>'; return; }
    var n = window.RexiusFlow.draw($('#pf-chart'), S.rows, { byId: S.byId, q: S.fq, onEdit: S.canId ? prodDialog : null });
    $('#pf-count').textContent = n.outs + (n.outs === 1 ? ' finished product' : ' finished products') + ' made from ' + n.raws + ' received';
    if (S.asOf) $('#pf-asof').textContent = 'Updated ' + S.asOf.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
  }

  /* ---------- the chain for one material: where it comes from, where it is sold, what it becomes ---------- */
  function goesBox(r, here) {
    return '<div class="cbox' + (here ? ' here' : '') + '">' + (here ? '<b>' + esc(r.line) + '</b>' : '<button type="button" class="namebtn" data-chain="' + esc(r.ref) + '"><b>' + esc(r.line) + '</b></button>') +
      (r.inventory_id ? ' <span class="mono muted">' + esc(r.inventory_id) + '</span>' : '') +
      '<div class="cgo">' + chips(soldOf(r), 'sell', 'Not sold as is') + ' ' + mixChip(r, 'In no recipe') + '</div></div>';
  }
  function chain(r) {
    if (!r) return;
    var ins = inputsOf(r), out = intoOf(r), mx = mixesOf(r);
    var from = ins.length ? ins.map(function (i) { var x = i.ref && rowOf(i.ref); return x ? goesBox(x, false) : '<div class="cbox"><b>' + esc(i.name || i.inventory_id) + '</b>' + (i.inventory_id ? ' <span class="mono muted">' + esc(i.inventory_id) + '</span>' : '') + '<div class="cgo"><span class="muted">Not on the ingredient list</span></div></div>'; }).join('')
      : '<div class="cbox">' + (r.supplier ? '<b>' + esc(r.supplier) + '</b>' : '<span class="warntext">No supplier yet</span>') + '<div class="cgo"><span class="muted">' + (r.source === 'produced' ? 'Produced here; what it is made from is not entered' : 'Bought by the ' + esc(unitOf(r).replace(/s$/, '') || 'unit')) + '</span></div></div>';
    var m = openModal('<h2>' + esc(r.line) + '</h2>' +
      '<div class="chain"><div><div class="clab">' + (ins.length ? 'Made from' : 'Comes from') + '</div>' + from + '</div><div class="carrow" aria-hidden="true">&rarr;</div>' +
      '<div><div class="clab">This material</div>' + goesBox(r, true) + '</div><div class="carrow" aria-hidden="true">&rarr;</div>' +
      '<div><div class="clab">Becomes</div>' + (out.length ? out.map(function (x) { return goesBox(x, false); }).join('') : '<div class="cbox"><span class="muted">Nothing: it is not run through production</span></div>') + '</div></div>' +
      (mx.length ? '<div><div class="clab">Recipes that use it</div><div class="chips">' + mx.slice().sort().map(function (n) { return '<span class="go mix">' + esc(n) + '</span>'; }).join('') + '</div></div>' : '') +
      '<div class="actions">' + (canEdit(r) ? '<button type="button" class="btn" id="c-edit">Edit this line</button>' : '') + (S.canId ? '<button type="button" class="btn" id="c-prod">' + (ins.length ? 'Change what it is made from' : 'It is made from other products') + '</button>' : '') + '<span class="sp"></span><button type="button" class="btn primary" id="c-close">Close</button></div>');
    m.classList.add('wide');
    m.addEventListener('click', function (e) { var b = e.target.closest('[data-chain]'); if (b) chain(rowOf(b.dataset.chain)); });
    $('#c-close', m).addEventListener('click', closeModal);
    if ($('#c-prod', m)) $('#c-prod', m).addEventListener('click', function () { prodDialog(r); });
    if ($('#c-edit', m)) $('#c-edit', m).addEventListener('click', function () { editLine(r); });
  }

  /* ---------- production: one or more products -> this product ---------- */
  function closeModal() { modalRoot.innerHTML = ''; document.removeEventListener('keydown', escClose); }
  function escClose(e) { if (e.key === 'Escape') closeModal(); }
  function openModal(html) {
    modalRoot.innerHTML = '<div class="scrim"><div class="modal" role="dialog" aria-modal="true">' + html + '</div></div>';
    var scrim = $('.scrim', modalRoot);
    scrim.addEventListener('mousedown', function (e) { if (e.target === scrim) closeModal(); });
    document.addEventListener('keydown', escClose);
    return $('.modal', modalRoot);
  }
  function inputRow(i) {
    return '<div class="steprow" data-ref="' + esc(i.ref || '') + '" data-was="' + esc(i.name || '') + '"><input class="iid mono" maxlength="40" list="invList" autocomplete="off" autocapitalize="characters" spellcheck="false" placeholder="Inventory ID" value="' + esc(i.inventory_id || '') + '" aria-label="Inventory ID of this product">' +
      '<input class="nm" maxlength="160" list="igLines" placeholder="Product name: pick one from the list if it is on it" value="' + esc(i.name || '') + '" aria-label="Name of this product">' +
      '<button type="button" class="btn sm" data-rm aria-label="Remove this product">Remove</button></div>';
  }
  function prodDialog(row) {
    if (!S.canId) return;
    var ins = row ? inputsOf(row) : [], had = ins.length > 0;
    var m = openModal('<h2>Production</h2>' +
      '<p class="muted" style="margin:0">Only for a product that is made from other products we receive. Leave it empty if it is used as received.</p>' +
      '<div class="stage"><span class="num">1</span><b>Made from</b><small class="muted"> one line for each product that goes into it</small>' +
      '<div id="p-ins">' + (had ? ins : [{}]).map(inputRow).join('') + '</div>' +
      '<div class="actions" style="margin-top:10px"><button type="button" class="btn sm" id="p-add">+ Add product</button></div></div>' +
      '<div class="stage"><span class="num">2</span><b>Becomes</b>' + (row ? '<div class="becomes"><b>' + esc(row.line) + '</b>' +
        (row.inventory_id ? '<span class="mono">' + esc(row.inventory_id) + '</span>' : '<span class="tag bad">No inventory ID yet</span>') + '</div>'
        : '<div class="steprow"><input class="nm" id="p-line" list="igLines" autocomplete="off" placeholder="Pick the product it becomes" aria-label="The product it becomes"></div>') + '</div>' +
      '<p class="hint" id="p-hint"></p>' +
      '<div class="actions">' + (had ? '<button type="button" class="btn danger" id="p-clear">Remove production</button>' : '') + '<span class="sp"></span>' +
      '<button type="button" class="btn" id="p-cancel">Cancel</button><button type="button" class="btn primary" id="p-save">Save</button></div>');
    $('#p-add', m).addEventListener('click', function () { $('#p-ins', m).insertAdjacentHTML('beforeend', inputRow({})); var n = m.querySelectorAll('#p-ins .iid'); n[n.length - 1].focus(); });
    $('#p-ins', m).addEventListener('click', function (e) { if (e.target.closest('[data-rm]')) e.target.closest('.steprow').remove(); });
    $('#p-ins', m).addEventListener('change', function (e) {   /* an ID from the inventory list names the product */
      if (!e.target.matches('.iid')) return;
      var k = e.target.value.trim().toLowerCase(), hit = S.byId[k], nm = $('.nm', e.target.closest('.steprow'));
      var same = k ? S.rows.filter(function (r) { return r.inventory_id.toLowerCase() === k && r !== row; }) : [];
      if (!nm.value.trim()) nm.value = same.length === 1 ? same[0].line : hit ? hit.descr : '';   /* the one line on that ID, else the item's name */
    });
    $('#p-cancel', m).addEventListener('click', closeModal);
    async function send(target, list) {
      var hint = $('#p-hint', m); hint.textContent = '';
      var r = await core.rpc('save_ingredient_production', { p_ref: target.ref, p_inputs: list });
      if (r.error) { hint.textContent = 'Not saved: ' + R.friendly(r.error); return; }
      target.production = list.length ? { inputs: list } : null; link();
      closeModal(); redraw(); toast(list.length ? 'Production saved.' : 'Production removed.');
    }
    $('#p-save', m).addEventListener('click', function () {
      var target = row;
      if (!target) { var want = norm($('#p-line', m).value).trim(); target = S.rows.filter(function (r) { return norm(r.line) === want; })[0]; if (!target) { $('#p-hint', m).textContent = 'Pick the product it becomes from the list.'; return; } }
      var list = Array.prototype.map.call(m.querySelectorAll('#p-ins .steprow'), function (el) {
        var name = $('.nm', el).value.trim(), on = S.rows.filter(function (r) { return norm(r.line) === norm(name); })[0];   /* a name from the ingredient list links to that line */
        return { name: name, inventory_id: $('.iid', el).value.trim() || (on ? on.inventory_id : ''), ref: on ? on.ref : (name === el.dataset.was && el.dataset.ref) || null };
      })
        .filter(function (i) { return i.name || i.inventory_id; });
      if (!list.length) { if (had) send(target, []); else closeModal(); return; }
      /* an input may carry the same inventory ID as the finished product: some items keep their ID through processing */
      var seen = {}, twice = false;
      list.forEach(function (i) { var k = i.inventory_id.toLowerCase(); if (k) { if (seen[k]) twice = true; seen[k] = 1; } });
      if (twice) { $('#p-hint', m).textContent = 'The same inventory ID is listed twice.'; return; }
      if (list.some(function (i) { return i.ref === target.ref; })) { $('#p-hint', m).textContent = 'A product cannot be made from itself.'; return; }
      send(target, list);
    });
    if (had) $('#p-clear', m).addEventListener('click', function () { send(row, []); });
    var first = m.querySelector('#p-ins .iid'); if (first) first.focus();
  }
  window.addEventListener('beforeunload', function () { var a = document.activeElement; if (a && a.matches && a.matches('.idin,.wt')) a.blur(); });

  /* another view saved a line: re-read whichever of these views is showing */
  function refresh() { if (S.built.ing && !view.hidden) show(); else if (S.built.ids && !idsView.hidden) showIds(); else if (S.built.flow && !flowView.hidden) showFlow(); }
  window.RexiusIngredients = { show: show, showIds: showIds, showFlow: showFlow, refresh: refresh };
})();
