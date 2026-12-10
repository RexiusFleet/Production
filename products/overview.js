/* Rexius Products — All products tab.
   One list of everything, so nothing sits in a corner unseen. Every line answers the same
   three questions:
     1. Where does it come from?  Bought (from a supplier) · Produced (made by a production
        process, not a recipe: compost, BeautiBark) · Mixed (made from a recipe in Mix Maker)
     2. What form is it in?       Bulk (by the yard) · Packaged (bags, totes, bales, pounds)
     3. Where can it go?          Retail Yard · Bulk Delivery · Eugene Blower · Mix ingredient ·
                                  Bagger · Landscape · Customer-specific
   The list is put together from the shared catalog (core.products), the Fertilizers sheet
   (core.fert_items) and Mix Maker's mixes. A mixed product and its recipe are one line.
   "Needs attention" names what is missing on a line. Admins set "comes from" and link a
   mixed product to its recipe here; the rest is changed where it lives (named under the list).
   See sql/core_017_product_source_and_mix_links.sql. */
(function () {
  'use strict';
  var R = window.RexiusCore;
  if (!R || R.problem) return;
  var $ = function (s, el) { return (el || document).querySelector(s); };
  var esc = R.esc, core = R.client.schema('core'), mm = R.client.schema('mixmaker'), view = $('#map');
  var S = { loaded: false, admin: false, rows: [], mixes: [], q: '', src: '', go: '', flag: '', only: false, showOff: false };
  var SRC = { bought: 'Bought', produced: 'Produced', mixed: 'Mixed' };
  var GO = { 'retail-yard': 'Retail Yard', 'bulk-dispatch': 'Bulk Delivery', blower: 'Eugene Blower', mix: 'Mix ingredient',
             bagger: 'Bagger', landscape: 'Landscape', custom: 'Customer-specific' };
  var MIXST = { draft: 'draft', pending: 'waiting for approval', active: 'approved', archived: 'archived' };

  function norm(s) { return String(s == null ? '' : s).toLowerCase().replace(/[™®©]/g, '').replace(/\([^)]*\)/g, ' ').replace(/[^a-z0-9#]+/g, ' ').trim(); }
  function must(r) { if (r.error) throw r.error; return r.data; }
  function soft(r) { return r && !r.error && r.data ? r.data : null; }       /* a list this sign-in may not be allowed to read */
  function toast(msg) {
    var t = document.createElement('div'); t.className = 'toast'; t.setAttribute('role', 'status'); t.textContent = msg;
    document.body.appendChild(t); setTimeout(function () { t.remove(); }, 3200);
  }

  async function show() {
    if (S.loaded) { try { await load(); rows(); } catch (e) { toast(R.friendly(e)); } return; }
    S.loaded = true; view.innerHTML = '<p class="muted">Loading…</p>';
    try { var ad = await core.rpc('is_admin'); S.admin = !ad.error && ad.data === true; await load(); shell(); rows(); }
    catch (err) { S.loaded = false; view.innerHTML = '<div class="panel notice"><h2>Couldn\'t load the product list</h2><p>' + esc(R.friendly(err)) + '</p></div>'; }
  }

  async function load() {
    var res = await Promise.all([
      core.from('products').select('id,name,category,active,source').order('name'),
      core.from('product_apps').select('product_id,app_slug'),
      core.from('bulk_inventory').select('product_id,in_mixes,cost_per_yard'),
      core.from('fert_items').select('id,name,grp,unit,active,basis,supplier,owner'),
      core.from('fert_costs').select('item_id,cost'),
      core.from('fert_reserved').select('item_id'),
      mm.from('mixes').select('id,name,status,uses,product_id'),
      mm.from('mix_ingredients').select('mix_id')
    ]);
    var products = must(res[0]), apps = must(res[1]), bulk = soft(res[2]), fert = soft(res[3]) || [], fcost = soft(res[4]), held = soft(res[5]) || [];
    var mixes = soft(res[6]), lines = soft(res[7]) || [];
    S.canMix = !!mixes; mixes = (mixes || []).filter(function (m) { return m.status !== 'archived'; }); S.mixes = mixes;
    var appsOf = {}, bi = {}, fc = {}, hd = {}, started = {}, mixOf = {};
    apps.forEach(function (a) { (appsOf[a.product_id] = appsOf[a.product_id] || []).push(a.app_slug); });
    (bulk || []).forEach(function (b) { bi[b.product_id] = b; });
    (fcost || []).forEach(function (c) { fc[c.item_id] = c.cost; });
    held.forEach(function (h) { hd[h.item_id] = true; });
    lines.forEach(function (l) { started[l.mix_id] = true; });
    mixes.forEach(function (m) { if (m.product_id) mixOf[m.product_id] = m; });
    var out = [], byName = {};
    function recipeOf(m) { return m ? { id: m.id, name: m.name, status: m.status, started: !!started[m.id] } : null; }

    products.forEach(function (p) {
      if (!p.name) return;
      var b = bi[p.id], m = mixOf[p.id], goes = (appsOf[p.id] || []).filter(function (a) { return GO[a]; });
      if (b && b.in_mixes) goes.push('mix');
      if (m) (m.uses || []).forEach(function (u) { if (GO[u] && goes.indexOf(u) === -1) goes.push(u); });
      var flags = [];
      if (!p.source) flags.push('Comes from not set');
      if (!goes.length) flags.push('Goes nowhere');
      if (p.source === 'mixed' && !m) flags.push('No recipe linked');
      if (p.source === 'mixed' && m && m.status !== 'active') flags.push('Recipe not approved');
      if (p.source === 'mixed' && b && b.in_mixes) flags.push('A mix can\'t be a mix ingredient');
      if (p.source !== 'mixed' && m) flags.push('Has a recipe but is not marked Mixed');
      if (bulk && b && b.in_mixes && b.cost_per_yard == null) flags.push('Mix ingredient with no cost');
      var row = { kind: 'product', id: p.id, name: p.name, sub: p.category || '', active: !!p.active, source: p.source || '', form: 'Bulk', goes: goes, recipe: recipeOf(m), flags: flags };
      out.push(row); (byName[norm(p.name)] = byName[norm(p.name)] || []).push(row);
    });
    fert.forEach(function (f) {
      if (!f.name) return;
      var goes = f.basis ? ['mix'] : [], mine = f.owner === 'customer';
      if (mine || hd[f.id]) goes.push('custom');
      var flags = [];
      if (!f.basis) flags.push('Not set up as a mix ingredient');
      if (!f.supplier && !mine) flags.push('No supplier');
      if (/phase out/i.test(f.grp || '')) flags.push('Marked phase out, still active');
      if (fcost && f.basis && !mine && fc[f.id] == null) flags.push('Mix ingredient with no cost');
      out.push({ kind: 'fert', id: f.id, name: f.name, sub: [f.unit, f.supplier, f.grp].filter(Boolean).join(' · '), active: !!f.active, source: 'bought', form: 'Packaged',
                 goes: goes, recipe: null, flags: flags, note: mine ? 'Supplied by the customer' : '' });
    });
    mixes.forEach(function (m) {
      if (m.product_id || !m.name) return;                       /* shown on its product's line */
      var goes = (m.uses || []).filter(function (u) { return GO[u]; }), flags = [];
      if (!(m.uses || []).length) flags.push('Goes nowhere');
      if ((m.uses || []).indexOf('stock') !== -1) flags.push('Stock mix with no product linked');
      var twin = (byName[norm(m.name)] || []).filter(function (r) { return r.kind === 'product' && !r.recipe; })[0];
      if (twin) flags.push('Looks like the product "' + twin.name + '": link them');
      out.push({ kind: 'mix', id: m.id, name: m.name, sub: 'Recipe in Mix Maker', active: true, source: 'mixed', form: 'Bulk', goes: goes, stock: (m.uses || []).indexOf('stock') !== -1,
                 recipe: recipeOf(m), flags: flags });
    });
    /* two catalog products that read the same */
    Object.keys(byName).forEach(function (k) {
      var g = byName[k].filter(function (r) { return r.active; });
      if (g.length > 1) g.forEach(function (r) { r.flags.push('Possible duplicate of "' + g.filter(function (x) { return x !== r; })[0].name + '"'); });
    });
    out.sort(function (a, b) { return a.name.localeCompare(b.name) || a.kind.localeCompare(b.kind); });
    S.rows = out;
  }

  function shell() {
    function opts(o) { return Object.keys(o).map(function (k) { return '<option value="' + k + '">' + esc(o[k]) + '</option>'; }).join(''); }
    view.innerHTML =
      '<div class="head"><h1>All products</h1><span class="count" id="m-count"></span></div>' +
      '<p class="muted" style="margin:0 0 10px">Everything in one list: what we buy, what we produce, and what we mix. Each line says where it comes from, what form it is in, and where it can go.</p>' +
      '<div class="tools"><input type="search" id="m-q" placeholder="Search name" aria-label="Search all products">' +
      '<select id="m-src" aria-label="Comes from"><option value="">Comes from: anywhere</option>' + opts(SRC) + '<option value="none">Not set</option></select>' +
      '<select id="m-go" aria-label="Goes to"><option value="">Goes to: anywhere</option>' + opts(GO) + '<option value="none">Nowhere</option></select>' +
      '<label class="chk"><input type="checkbox" id="m-only"> Needs attention only</label>' +
      '<label class="chk"><input type="checkbox" id="m-off"> Show inactive</label></div>' +
      '<div class="attn" id="m-attn"></div>' +
      '<div class="scroll"><table><thead><tr><th>Product</th><th>Comes from</th><th>Form</th><th>Goes to</th><th>Recipe</th><th>Needs attention</th></tr></thead><tbody id="m-rows"></tbody></table></div>' +
      '<p class="muted" style="margin-top:10px;font-size:.84rem">Where to change things: which apps sell a product, on Available Products · whether a bulk product is a mix ingredient, on Bulk Inventory · ' +
      'packaged ingredients, on Fertilizers · where a mix goes (bagger, stock, landscape, customer), on the mix in Mix Maker.' + (S.admin ? '' : ' An admin sets "comes from" and links recipes.') + '</p>';
    $('#m-q').addEventListener('input', function (e) { S.q = e.target.value; rows(); });
    $('#m-src').addEventListener('change', function (e) { S.src = e.target.value; rows(); });
    $('#m-go').addEventListener('change', function (e) { S.go = e.target.value; rows(); });
    $('#m-only').addEventListener('change', function (e) { S.only = e.target.checked; if (!S.only) S.flag = ''; rows(); });
    $('#m-off').addEventListener('change', function (e) { S.showOff = e.target.checked; rows(); });
    $('#m-attn').addEventListener('click', function (e) {
      var b = e.target.closest('[data-flag]'); if (!b) return;
      S.flag = S.flag === b.dataset.flag ? '' : b.dataset.flag; S.only = !!S.flag || S.only; $('#m-only').checked = S.only; rows();
    });
    $('#m-rows').addEventListener('change', change);
  }

  /* "Possible duplicate of X" and "Looks like the product X" are counted as one kind each. */
  function kindOf(f) { return /^Possible duplicate/.test(f) ? 'Possible duplicate' : /^Looks like the product/.test(f) ? 'Looks like a product: link them' : f; }

  function rows() {
    var q = norm(S.q), base = S.rows.filter(function (r) { return S.showOff || r.active; });
    var counts = {}; base.forEach(function (r) { r.flags.forEach(function (f) { var k = kindOf(f); counts[k] = (counts[k] || 0) + 1; }); });
    var flagged = base.filter(function (r) { return r.flags.length; }).length;
    $('#m-attn').innerHTML = flagged ? '<b>' + flagged + ' of ' + base.length + ' need attention.</b> ' + Object.keys(counts).sort(function (a, b) { return counts[b] - counts[a]; }).map(function (k) {
      return '<button type="button" class="chip' + (S.flag === k ? ' on' : '') + '" data-flag="' + esc(k) + '">' + esc(k) + ' <b>' + counts[k] + '</b></button>'; }).join('')
      : '<b>Nothing needs attention.</b>';
    var list = base.filter(function (r) {
      if (q && norm(r.name + ' ' + r.sub).indexOf(q) === -1) return false;
      if (S.src && (S.src === 'none' ? r.source : r.source !== S.src)) return false;
      if (S.go && (S.go === 'none' ? r.goes.length || r.stock : r.goes.indexOf(S.go) === -1)) return false;
      if (S.only && !r.flags.length) return false;
      if (S.flag && !r.flags.some(function (f) { return kindOf(f) === S.flag; })) return false;
      return true;
    });
    $('#m-count').textContent = list.length + ' of ' + base.length;
    var free = S.mixes.filter(function (m) { return !m.product_id; });
    $('#m-rows').innerHTML = list.length ? list.map(function (r) {
      var src = r.kind === 'product' && S.admin
        ? '<select class="cell" data-src="' + esc(r.id) + '" aria-label="' + esc('Where ' + r.name + ' comes from') + '"><option value="">Not set</option>' +
          Object.keys(SRC).map(function (k) { return '<option value="' + k + '"' + (r.source === k ? ' selected' : '') + '>' + SRC[k] + '</option>'; }).join('') + '</select>'
        : r.source ? esc(SRC[r.source]) : '<span class="tag bad">Not set</span>';
      var rec = r.recipe ? esc(r.recipe.name === r.name ? '' : r.recipe.name + ' · ') + '<span class="tag' + (r.recipe.status === 'active' ? ' ok' : '') + '">' +
          esc(r.recipe.status === 'draft' && !r.recipe.started ? 'not started' : MIXST[r.recipe.status] || r.recipe.status) + '</span>'
        : r.source === 'mixed' ? '<span class="muted">none</span>' : '<span class="muted">—</span>';
      if (r.kind === 'product' && r.source === 'mixed' && S.admin && S.canMix) {
        rec = '<select class="cell" data-link="' + esc(r.id) + '" aria-label="' + esc('Recipe for ' + r.name) + '"><option value="">No recipe linked</option>' +
          (r.recipe ? '<option value="' + esc(r.recipe.id) + '" selected>' + esc(r.recipe.name) + '</option>' : '') +
          free.map(function (m) { return '<option value="' + esc(m.id) + '">' + esc(m.name) + '</option>'; }).join('') + '</select>' +
          (r.recipe ? '<span class="sub">' + esc(r.recipe.status === 'draft' && !r.recipe.started ? 'not started' : MIXST[r.recipe.status] || r.recipe.status) + '</span>' : '');
      }
      return '<tr' + (r.active ? '' : ' class="off"') + '><td class="name"><b>' + esc(r.name) + '</b>' + (r.active ? '' : ' <span class="tag">Inactive</span>') +
        (r.sub ? '<span class="sub">' + esc(r.sub) + '</span>' : '') + (r.note ? '<span class="sub">' + esc(r.note) + '</span>' : '') + '</td>' +
        '<td>' + src + '</td><td>' + esc(r.form) + '</td>' +
        '<td>' + (r.goes.length || r.stock ? r.goes.map(function (g) { return '<span class="tag go-' + (g === 'mix' ? 'mix' : GO[g] && /Retail|Bulk|Blower/.test(GO[g]) ? 'sale' : 'use') + '">' + esc(GO[g]) + '</span>'; }).join(' ') +
            (r.stock ? ' <span class="tag go-sale">Stock</span>' : '') : '<span class="tag bad">Nowhere</span>') + '</td>' +
        '<td>' + rec + '</td>' +
        '<td>' + (r.flags.length ? r.flags.map(function (f) { return '<span class="flag">' + esc(f) + '</span>'; }).join('') : '<span class="muted">—</span>') + '</td></tr>';
    }).join('') : '<tr><td colspan="6" class="empty">Nothing matches.</td></tr>';
  }

  async function change(e) {
    var t = e.target;
    try {
      if (t.dataset.src) {
        must(await core.from('products').update({ source: t.value || null }).eq('id', t.dataset.src));
      } else if (t.dataset.link) {
        var was = S.mixes.filter(function (m) { return m.product_id === t.dataset.link; })[0];
        if (was && was.id !== t.value) must(await mm.from('mixes').update({ product_id: null }).eq('id', was.id));
        if (t.value) must(await mm.from('mixes').update({ product_id: t.dataset.link }).eq('id', t.value));
      } else return;
      await load(); rows(); toast('Saved.');
    } catch (err) { toast(R.friendly(err)); try { await load(); rows(); } catch (x) { /* keep what is on screen */ } }
  }

  window.RexiusOverview = { show: show };
  /* the tab switcher may have run before this file was read */
  if (location.hash === '#all') setTimeout(function () { if (!view.hidden && !S.loaded) show(); }, 300);
})();
