/* Rexius Products — Ingredients > All ingredients.
   Everything we purchase on one page: packaged ingredients and fertilizers (counted in bags, totes,
   bales…) and bulk materials (by the yard). Two ways to look at the same lines:
     By ingredient line   one row per line: 4 Way Lime in bags and 4 Way Lime in totes are two rows
     By inventory ID      the same lines bucketed under the accounting system's inventory ID, with what
                          was bought and paid added up per ID
   What was bought comes from the Receiving view. Cost columns show only for people who see costs.
   Nothing is edited here: a line is changed where it lives (Packaged & fertilizers, Bulk materials).
   Reads core.ingredient_lines(). See sql/core_025_products_cleanup.sql. */
(function () {
  'use strict';
  var R = window.RexiusCore;
  if (!R || R.problem) return;
  var $ = function (s, el) { return (el || document).querySelector(s); };
  var esc = R.esc, core = R.client.schema('core'), view = $('#ingredients');
  var S = { loaded: false, rows: [], q: '', f: '', by: 'line' };
  try { S.by = window.localStorage.getItem('products.ing.by') === 'id' ? 'id' : 'line'; } catch (e) { /* no storage */ }

  function qty(v) { return v == null ? '—' : Number(v).toLocaleString(undefined, { maximumFractionDigits: 2 }); }
  function money(v) { return v == null ? '' : '$' + Number(v).toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 }); }
  function cost(v) { return v == null ? '' : '$' + Number(v).toFixed(4).replace(/(\.\d\d)0+$/, '$1'); }
  function day(d) { var p = String(d || '').split('-'); if (p.length < 3) return ''; return new Date(+p[0], +p[1] - 1, +p[2]).toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' }); }
  function norm(s) { return String(s == null ? '' : s).toLowerCase(); }
  function toast(msg) { var t = document.createElement('div'); t.className = 'toast'; t.setAttribute('role', 'status'); t.textContent = msg; document.body.appendChild(t); setTimeout(function () { t.remove(); }, 3200); }

  async function show() {
    if (S.loaded) { try { await load(); draw(); } catch (e) { toast(R.friendly(e)); } return; }   /* re-read each visit: a receipt may have come in */
    S.loaded = true; view.innerHTML = '<p class="muted">Loading…</p>';
    try { await load(); shell(); draw(); }
    catch (err) { S.loaded = false; view.innerHTML = '<div class="panel notice"><h2>Couldn\'t load the ingredients</h2><p>' + esc(R.friendly(err)) + '</p></div>'; }
  }
  async function load() {
    var r = await core.rpc('ingredient_lines'); if (r.error) throw r.error;
    S.rows = (r.data || []).sort(function (a, b) { return a.name.localeCompare(b.name) || String(a.unit).localeCompare(String(b.unit)); });
    S.costs = S.rows.some(function (x) { return x.cost != null || x.bought_cost != null; });
  }
  function shell() {
    view.innerHTML =
      '<div class="head"><h1>Ingredients</h1><span class="count" id="ig-count"></span></div>' +
      '<p class="muted" style="margin:0 0 10px">Everything we purchase: packaged ingredients and bulk materials. What was bought comes from Receiving. To change a line, open it under Packaged &amp; fertilizers or Bulk materials.</p>' +
      '<div class="tools"><input type="search" id="ig-q" placeholder="Search ingredient, supplier or inventory ID" aria-label="Search ingredients">' +
      '<select id="ig-f" aria-label="Show"><option value="">Everything</option><option value="packaged">Packaged</option><option value="bulk">Bulk</option>' +
      '<option value="-noid">No inventory ID yet</option><option value="-nosup">No supplier yet</option><option value="-bought">Has purchases recorded</option></select>' +
      '<select id="ig-by" aria-label="Arrange"><option value="line">By ingredient line</option><option value="id">By inventory ID</option></select>' +
      '<span class="sp"></span><a class="btn" href="#receiving">Receive stock</a></div><div id="ig-list"></div>';
    $('#ig-by').value = S.by;
    $('#ig-q').addEventListener('input', function (e) { S.q = e.target.value; draw(); });
    $('#ig-f').addEventListener('change', function (e) { S.f = e.target.value; draw(); });
    $('#ig-by').addEventListener('change', function (e) { S.by = e.target.value; try { window.localStorage.setItem('products.ing.by', S.by); } catch (x) { /* no storage */ } draw(); });
  }
  function shown() {
    var q = norm(S.q).trim();
    return S.rows.filter(function (r) {
      if (S.f === 'packaged' || S.f === 'bulk') { if (r.kind !== S.f) return false; }
      else if (S.f === '-noid') { if (r.inventory_id) return false; }
      else if (S.f === '-nosup') { if (r.supplier) return false; }
      else if (S.f === '-bought') { if (!(Number(r.bought_qty) > 0)) return false; }
      return !q || norm([r.name, r.supplier, r.inventory_id, r.inventory_name, r.unit].join(' ')).indexOf(q) !== -1;
    });
  }
  function tags(r) {
    return '<span class="tag">' + (r.kind === 'bulk' ? 'Bulk' : 'Packaged') + '</span>' + (r.source === 'produced' ? ' <span class="tag warn" title="Made in production, not bought">Produced</span>' : '') +
      (r.in_mixes ? ' <span class="tag go-mix" title="Mix Maker can put this in a recipe">In mixes</span>' : '') + (r.owner && r.owner !== 'rexius' ? ' <span class="tag" title="Customer-owned stock">Customer</span>' : '');
  }
  function unitOf(r) { return String(r.unit || '').toLowerCase(); }
  function lineCells(r) {
    return '<td>' + (r.supplier ? esc(r.supplier) : '<span class="warntext">None yet</span>') + '</td>' +
      '<td class="n">' + (r.tracked ? '<span class="mono">' + esc(qty(r.on_hand)) + '</span> <span class="muted">' + esc(unitOf(r)) + '</span>' +
        (r.counted_on ? '<span class="sub">counted ' + esc(day(r.counted_on)) + (Number(r.received) > 0 ? ', +' + esc(qty(r.received)) + ' received' : '') + '</span>' : '<span class="sub">never counted</span>')
        : '<span class="muted" title="The volume of this material is not tracked">Not tracked</span>') + '</td>' +
      '<td class="n">' + (Number(r.bought_qty) > 0 ? '<span class="mono">' + esc(qty(r.bought_qty)) + '</span> <span class="muted">' + esc(unitOf(r)) + '</span><span class="sub">last ' + esc(day(r.last_received)) + '</span>' : '<span class="muted">—</span>') + '</td>' +
      (S.costs ? '<td class="n mono">' + esc(money(r.bought_cost)) + (r.last_cost_each != null ? '<span class="sub">last ' + esc(cost(r.last_cost_each)) + '</span>' : '') + '</td>' +
        '<td class="n mono">' + (r.cost != null ? esc(cost(r.cost)) + '<span class="sub">per ' + esc(r.cost_unit) + '</span>' : '<span class="muted">—</span>') + '</td>' : '');
  }
  function draw() {
    var rows = shown(), head = '<th>Supplier</th><th class="n">On hand</th><th class="n">Bought</th>' + (S.costs ? '<th class="n">Paid</th><th class="n">Cost on file</th>' : '');
    var ids = {}; S.rows.forEach(function (r) { if (r.inventory_id) ids[r.inventory_id] = 1; });
    $('#ig-count').textContent = rows.length + ' of ' + S.rows.length + ' lines · ' + Object.keys(ids).length + ' inventory IDs';
    if (!rows.length) { $('#ig-list').innerHTML = '<p class="muted">Nothing matches.</p>'; return; }
    if (S.by === 'line') {
      $('#ig-list').innerHTML = '<div class="scroll"><table><thead><tr><th>Ingredient</th><th>Inventory ID</th>' + head + '</tr></thead><tbody>' + rows.map(function (r) {
        return '<tr><td class="name"><b>' + esc(r.name) + '</b> <span class="muted">' + esc(r.unit || '') + '</span><span class="sub">' + tags(r) + '</span></td>' +
          '<td>' + (r.inventory_id ? '<span class="mono">' + esc(r.inventory_id) + '</span><span class="sub">' + esc(r.inventory_name) + '</span>' : '<span class="warntext">None yet</span>') + '</td>' + lineCells(r) + '</tr>';
      }).join('') + '</tbody></table></div>';
      return;
    }
    /* by inventory ID: one bucket per ID, lines without one last */
    var groups = {}, order = [];
    rows.forEach(function (r) { var k = r.inventory_id || ''; if (!groups[k]) { groups[k] = []; order.push(k); } groups[k].push(r); });
    order.sort(function (a, b) { return (a === '') - (b === '') || a.localeCompare(b); });
    var cols = 4 + (S.costs ? 2 : 0);
    $('#ig-list').innerHTML = '<div class="scroll"><table><thead><tr><th>Inventory ID / ingredient line</th>' + head + '</tr></thead><tbody>' + order.map(function (k) {
      var g = groups[k], paid = 0, anyPaid = false, byUnit = {};
      g.forEach(function (r) { if (r.bought_cost != null) { paid += Number(r.bought_cost); anyPaid = true; } if (Number(r.bought_qty) > 0) byUnit[unitOf(r)] = (byUnit[unitOf(r)] || 0) + Number(r.bought_qty); });
      var bought = Object.keys(byUnit).map(function (u) { return qty(byUnit[u]) + ' ' + u; }).join(' + ');
      return '<tr class="idgrp"><th>' + (k ? '<span class="mono">' + esc(k) + '</span> ' + esc(g[0].inventory_name) : 'No inventory ID yet') + ' <span class="muted mono">' + g.length + (g.length === 1 ? ' line' : ' lines') + '</span></th>' +
        '<th></th><th></th><th class="n mono">' + esc(bought || '—') + '</th>' + (S.costs ? '<th class="n mono">' + (anyPaid ? esc(money(paid)) : '') + '</th><th></th>' : '') + '</tr>' +
        g.map(function (r) { return '<tr class="idline"><td class="name"><b>' + esc(r.name) + '</b> <span class="muted">' + esc(r.unit || '') + '</span><span class="sub">' + tags(r) + '</span></td>' + lineCells(r) + '</tr>'; }).join('');
    }).join('') + '</tbody></table></div>';
    void cols;
  }

  window.RexiusIngredients = { show: show };
  if (location.hash === '#ingredients') setTimeout(function () { if (!view.hidden && !S.loaded) show(); }, 300);
})();
