/* Rexius Products — Ingredient Sourcing tab.
   Every Mix Maker ingredient with the supplier we buy it from, and five boxes to fill in for
   that pairing:
     Why this supplier · Ordering (how often, and how we decide how much) · Order type (full
     truckload, pallets, bulk, capacity) · Freight (do we backhaul, who hauls) · Pricing (how we
     get it, how often, landed or FOB)
   One line per ingredient and supplier, in Mix Maker's two sections. An ingredient bought from
   two suppliers is two lines. A box saves itself when you leave it. Many ingredients come from
   the same supplier, so a filled line can be copied to that supplier's other lines (blank
   boxes only).
   Filled in by the people in core.sourcing_editors, plus admins and the inventory team; only
   they see the tab. Reads core.ingredient_sourcing_list(), writes core.save_ingredient_sourcing().
   See sql/core_023_ingredient_sourcing.sql. The supplier's own profile stays on the Suppliers tab. */
(function () {
  'use strict';
  var R = window.RexiusCore;
  if (!R || R.problem) return;
  var $ = function (s, el) { return (el || document).querySelector(s); };
  var esc = R.esc, core = R.client.schema('core'), view = $('#sourcing');
  var S = { loaded: false, rows: [], q: '', sup: '', todo: false };
  var F = [['why', 'Why this supplier', 'Why we buy it from them'],
           ['ordering', 'Ordering', 'How often we order, and how we decide how much'],
           ['order_type', 'Order type', 'Full truckload, pallets, bulk, capacity…'],
           ['freight', 'Freight', 'Who hauls it. Do we backhaul?'],
           ['pricing', 'Pricing', 'How we get pricing, how often. Landed or FOB?']];
  var SECT = [['bulk', 'Bulk Materials'], ['adds', 'Additives']];

  function norm(s) { return String(s == null ? '' : s).toLowerCase().replace(/[™®©]/g, '').replace(/[^a-z0-9]+/g, ' ').trim(); }
  function toast(msg) {
    var t = document.createElement('div'); t.className = 'toast'; t.setAttribute('role', 'status'); t.textContent = msg;
    document.body.appendChild(t); setTimeout(function () { t.remove(); }, 3200);
  }
  function key(r) { return r.ref + '|' + (r.supplier_id || ''); }
  function filled(r) { return F.filter(function (f) { return r[f[0]]; }).length; }

  async function show() {
    if (S.loaded) return;
    S.loaded = true; view.innerHTML = '<p class="muted">Loading…</p>';
    try { await load(); shell(); draw(); }
    catch (err) { S.loaded = false; view.innerHTML = '<div class="panel notice"><h2>Couldn\'t load ingredient sourcing</h2><p>' + esc(R.friendly(err)) + '</p></div>'; }
  }
  async function load() {
    var r = await core.rpc('ingredient_sourcing_list');
    if (r.error) throw r.error;
    S.rows = (r.data || []).sort(function (a, b) { return a.ingredient.localeCompare(b.ingredient) || a.line.localeCompare(b.line) || a.supplier.localeCompare(b.supplier); });
  }

  function shell() {
    var sups = {}; S.rows.forEach(function (r) { if (r.supplier) sups[r.supplier] = (sups[r.supplier] || 0) + 1; });
    view.innerHTML =
      '<div class="head"><h1>Ingredient Sourcing</h1><span class="count" id="s-count"></span></div>' +
      '<p class="muted" style="margin:0 0 10px">Each Mix Maker ingredient and who we buy it from. Fill in the five boxes for each line; a box saves by itself when you leave it. ' +
      'When several ingredients come from the same supplier, fill one line and use "Copy to the rest" on it.</p>' +
      '<div class="tools"><input type="search" id="s-q" placeholder="Search ingredient or supplier" aria-label="Search ingredient sourcing">' +
      '<select id="s-sup" aria-label="Supplier"><option value="">Every supplier</option>' +
      Object.keys(sups).sort(function (a, b) { return a.localeCompare(b); }).map(function (k) { return '<option value="' + esc(k) + '">' + esc(k) + ' (' + sups[k] + ')</option>'; }).join('') +
      '<option value="-none">No supplier yet</option></select>' +
      '<label class="chk"><input type="checkbox" id="s-todo"> Only lines not finished</label></div>' +
      '<datalist id="orderTypes"><option value="Full truckload"><option value="Partial truckload (LTL)"><option value="Pallets"><option value="Bulk"><option value="Capacity (as much as they can supply)"><option value="Totes"><option value="Will call"></datalist>' +
      SECT.map(function (s) {
        return '<section class="mixsec" id="s-' + s[0] + '"><div class="mixhead"><h2>' + s[1] + '</h2><span class="count" id="s-c-' + s[0] + '"></span></div>' +
          '<div class="scroll"><table class="src"><thead><tr><th>Ingredient</th><th>Supplier</th>' +
          F.map(function (f) { return '<th title="' + esc(f[2]) + '">' + esc(f[1]) + '</th>'; }).join('') + '</tr></thead><tbody id="s-rows-' + s[0] + '"></tbody></table></div></section>';
      }).join('') +
      '<p class="muted" style="margin-top:14px;font-size:.84rem">The supplier on a line comes from Bulk Inventory or Fertilizers; change it there. ' +
      'The supplier\'s contacts and full profile are on the Suppliers tab: click a supplier\'s tag.</p>';
    $('#s-q').addEventListener('input', function (e) { S.q = e.target.value; draw(); });
    $('#s-sup').addEventListener('change', function (e) { S.sup = e.target.value; draw(); });
    $('#s-todo').addEventListener('change', function (e) { S.todo = e.target.checked; draw(); });
    view.addEventListener('change', function (e) { if (e.target.matches('[data-f]')) save(e.target); });
    view.addEventListener('input', function (e) { if (e.target.matches('textarea[data-f]')) grow(e.target); });
    view.addEventListener('click', function (e) { var b = e.target.closest('[data-copy]'); if (b) copy(b.dataset.copy); });
  }
  function grow(t) { t.style.height = 'auto'; t.style.height = Math.min(220, t.scrollHeight + 2) + 'px'; }

  function draw() {
    var q = norm(S.q), done = 0;
    S.rows.forEach(function (r) { if (filled(r) === F.length) done++; });
    SECT.forEach(function (s) {
      var mine = S.rows.filter(function (r) { return r.section === s[0]; });
      var list = mine.filter(function (r) {
        if (S.sup && (S.sup === '-none' ? r.supplier : r.supplier !== S.sup)) return false;
        if (S.todo && filled(r) === F.length && !r.touched) return false;
        return !q || norm(r.ingredient + ' ' + r.line + ' ' + r.supplier).indexOf(q) !== -1;
      });
      var T = window.RexiusSupTag;
      $('#s-rows-' + s[0]).innerHTML = list.length ? list.map(function (r) {
        var k = esc(key(r)), same = r.supplier ? S.rows.filter(function (x) { return x !== r && x.supplier === r.supplier; }).length : 0;
        return '<tr><td class="name"><b>' + esc(r.line) + '</b>' +
          (norm(r.ingredient) !== norm(r.line) ? '<span class="sub">' + esc(r.ingredient) + '</span>' : '') + (r.counted_in ? '<span class="sub">Counted in ' + esc(r.counted_in) + '</span>' : '') + '</td>' +
          '<td class="sup">' + (r.supplier ? (T ? T.tag({ id: r.supplier_id, name: r.supplier }) : esc(r.supplier)) : '<span class="tag bad">No supplier</span>') +
          (same && filled(r) ? '<button type="button" class="linkbtn" data-copy="' + k + '" title="Fills the blank boxes on this supplier\'s other lines with what is typed here">Copy to the rest of ' + esc(r.supplier) + ' (' + same + ')</button>' : '') + '</td>' +
          F.map(function (f) {
            var label = esc(f[1] + ' for ' + r.line + (r.supplier ? ' from ' + r.supplier : ''));
            return '<td>' + (f[0] === 'order_type'
              ? '<input class="cell" list="orderTypes" maxlength="2000" data-k="' + k + '" data-f="' + f[0] + '" value="' + esc(r[f[0]]) + '" placeholder="' + esc(f[2]) + '" aria-label="' + label + '">'
              : '<textarea class="cell" rows="2" maxlength="2000" data-k="' + k + '" data-f="' + f[0] + '" placeholder="' + esc(f[2]) + '" aria-label="' + label + '">' + esc(r[f[0]]) + '</textarea>') + '</td>';
          }).join('') + '</tr>';
      }).join('') : '<tr><td colspan="7" class="empty">' + (mine.length ? 'Nothing matches.' : 'Nothing on the list yet.') + '</td></tr>';
      $('#s-c-' + s[0]).textContent = mine.filter(function (r) { return filled(r) === F.length; }).length + ' of ' + mine.length + ' finished' + (list.length !== mine.length ? ' · showing ' + list.length : '');
    });
    $('#s-count').textContent = done + ' of ' + S.rows.length + ' lines finished';
    Array.prototype.forEach.call(view.querySelectorAll('textarea[data-f]'), function (t) { if (t.value) grow(t); });
  }
  function rowOf(k) { return S.rows.filter(function (r) { return key(r) === k; })[0]; }

  async function put(r, field, v) {
    var res = await core.rpc('save_ingredient_sourcing', { p_ref: r.ref, p_supplier: r.supplier_id || null, p_field: field, p_value: v });
    if (res.error) throw res.error;
    r[field] = res.data == null ? v : res.data; r.touched = true;   /* stays on screen under "not finished" until the next search */
  }
  async function save(box) {
    var r = rowOf(box.dataset.k), f = box.dataset.f; if (!r) return;
    var v = box.value.trim(); if (v === r[f]) return;
    box.classList.remove('saved', 'err');
    var had = filled(r);
    try { await put(r, f, v); } catch (err) { box.classList.add('err'); toast('Not saved: ' + R.friendly(err)); return; }
    box.classList.add('saved'); setTimeout(function () { box.classList.remove('saved'); }, 1500);
    /* counts, and the copy link once a line has something in it, without redrawing the box being typed in next */
    if ((had === 0) !== (filled(r) === 0) || (had === F.length) !== (filled(r) === F.length)) {
      var at = document.activeElement, ak = at && at.dataset ? at.dataset.k : null, af = ak && at.dataset.f, typed = ak ? at.value : null;
      draw();
      if (ak) { var again = view.querySelector('[data-k="' + ak + '"][data-f="' + af + '"]'); if (again) { again.value = typed; again.focus(); } }
    }
  }
  /* Fill the blank boxes on the same supplier's other lines from this one. Nothing typed is overwritten. */
  async function copy(k) {
    var from = rowOf(k); if (!from) return;
    var jobs = [];
    S.rows.forEach(function (r) {
      if (r === from || r.supplier !== from.supplier) return;
      F.forEach(function (f) { if (from[f[0]] && !r[f[0]]) jobs.push([r, f[0], from[f[0]]]); });
    });
    if (!jobs.length) { toast('Nothing to copy: the other ' + from.supplier + ' lines are already filled in.'); return; }
    var lines = {}; jobs.forEach(function (j) { lines[key(j[0])] = 1; }); lines = Object.keys(lines).length;
    if (!confirm('Copy what is typed for ' + from.line + ' into the blank boxes on ' + lines + ' other ' + from.supplier + ' ' + (lines === 1 ? 'line' : 'lines') + '?\n\nBoxes that already have something in them are left alone.')) return;
    var ok = 0;
    for (var i = 0; i < jobs.length; i++) { try { await put(jobs[i][0], jobs[i][1], jobs[i][2]); ok++; } catch (e) { /* counted below */ } }
    draw(); toast(ok === jobs.length ? 'Copied to ' + lines + ' ' + (lines === 1 ? 'line' : 'lines') + '.' : ok + ' of ' + jobs.length + ' boxes copied. Try again for the rest.');
  }

  window.RexiusSourcing = { show: show };
  /* the tab switcher may have run before this file was read */
  if (location.hash === '#sourcing') setTimeout(function () { if (!view.hidden && !S.loaded) show(); }, 300);
})();
