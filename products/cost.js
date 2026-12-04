/* Rexius Products — Cost & Pricing tab (hub admins only).
   One line per product on the shared list: who uses it, what it weighs and what
   it costs. The cost is the same number as on Bulk Inventory (core.bulk_inventory
   .cost_per_yard), so Mix Maker and pricing always work from one figure.
   Retail, Bulk and Blower prices are not here yet: a pricing matrix comes later. */
(function () {
  'use strict';
  var R = window.RexiusCore;
  if (!R || R.problem) return;
  var $ = function (s, el) { return (el || document).querySelector(s); };
  var esc = R.esc, core = R.client.schema('core'), view = $('#cost');
  var S = { loaded: false, products: [], q: '', app: '', filter: '' };
  var APPS = [['retail-yard', 'Retail Yard'], ['bulk-dispatch', 'Bulk Dispatch'], ['blower', 'Blower']];

  function norm(s) { return String(s == null ? '' : s).toLowerCase().replace(/[™®©]/g, '').replace(/[^a-z0-9]+/g, ' ').trim(); }
  function num(v) { var t = String(v == null ? '' : v).replace(/[$,\s]/g, ''); return t === '' || !/^\d*\.?\d+$/.test(t) ? NaN : parseFloat(t); }
  function costText(v) { return v == null ? '' : Number(v).toFixed(4).replace(/0{1,2}$/, ''); }
  function money(v) { return v == null || isNaN(v) ? '' : '$' + Number(v).toFixed(2); }
  function fmtDate(d) { return d ? new Date(d).toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' }) : ''; }
  function must(r) { if (r.error) throw r.error; return r.data; }
  function toast(msg) {
    var t = document.createElement('div'); t.className = 'toast'; t.setAttribute('role', 'status'); t.textContent = msg;
    document.body.appendChild(t); setTimeout(function () { t.remove(); }, 3200);
  }
  function byId(id) { return S.products.find(function (p) { return p.id === id; }); }
  /* Cost of a ton, from the cost of a yard and what a yard weighs. */
  function perTon(p) { var c = p.inv.cost_per_yard, w = p.lbs_per_yard; return c == null || !(Number(w) > 0) ? null : Number(c) / Number(w) * 2000; }

  async function load() {
    var res = await Promise.all([core.from('products').select('*').eq('active', true).order('name'),
                                 core.from('bulk_inventory').select('*'), core.from('product_apps').select('*')]);
    var inv = {}, apps = {};
    must(res[1]).forEach(function (b) { inv[b.product_id] = b; });
    must(res[2]).forEach(function (a) { (apps[a.product_id] = apps[a.product_id] || []).push(a.app_slug); });
    S.products = must(res[0]).map(function (p) { return Object.assign({}, p, { inv: inv[p.id] || {}, apps: apps[p.id] || [] }); });
  }
  async function show() {
    if (S.loaded) { try { await load(); rows(); } catch (e) { /* keep what is on screen */ } return; }
    S.loaded = true;
    view.innerHTML = '<p class="muted">Loading…</p>';
    try { await load(); shell(); rows(); }
    catch (err) { S.loaded = false; view.innerHTML = '<div class="panel notice"><h2>Couldn\'t load costs</h2><p>' + esc(R.friendly(err)) + '</p></div>'; }
  }
  function shell() {
    view.innerHTML =
      '<div class="head"><h1>Cost &amp; Pricing</h1><span class="count" id="c-count"></span></div>' +
      '<div class="tools"><input type="search" id="c-q" placeholder="Search name or category" aria-label="Search products">' +
      '<select id="c-app" aria-label="Used by"><option value="">Used by any app</option>' +
      APPS.map(function (a) { return '<option value="' + a[0] + '">' + esc(a[1]) + '</option>'; }).join('') + '<option value="none">No app ticked</option></select>' +
      '<select id="c-f" aria-label="Filter"><option value="">Everything</option><option value="nocost">No cost yet</option><option value="check">Cost to check</option><option value="noweight">No weight yet</option></select></div>' +
      '<div class="scroll"><table><thead><tr><th>Product</th><th title="Ticked on Available Products">Used by</th><th class="n" title="Set on Bulk Inventory">Lbs / yd</th>' +
      '<th class="n" title="Base cost of one cubic yard. The same number as on Bulk Inventory.">Base cost / yd</th><th class="n" title="Worked out from the cost of a yard and its weight">Cost / ton</th><th>Cost updated</th></tr></thead>' +
      '<tbody id="c-rows"></tbody></table></div>' +
      '<p class="muted" style="margin-top:10px;font-size:.84rem">Only hub admins see this tab. Base cost is the same number as on Bulk Inventory, so a change here shows there and in Mix Maker. ' +
      'Names and weights are edited on Available Products and Bulk Inventory. Retail, Bulk and Blower pricing will be added here once the pricing matrix is ready.</p>';
    $('#c-q').addEventListener('input', function (e) { S.q = e.target.value; rows(); });
    $('#c-app').addEventListener('change', function (e) { S.app = e.target.value; rows(); });
    $('#c-f').addEventListener('change', function (e) { S.filter = e.target.value; rows(); });
    $('#c-rows').addEventListener('change', onChange);
  }
  function visible() {
    var q = norm(S.q);
    return S.products.filter(function (p) {
      if (S.app === 'none' ? p.apps.length : (S.app && p.apps.indexOf(S.app) === -1)) return false;
      if (S.filter === 'nocost' && p.inv.cost_per_yard != null) return false;
      if (S.filter === 'check' && !p.inv.needs_cost_check) return false;
      if (S.filter === 'noweight' && p.lbs_per_yard != null) return false;
      return !q || norm(p.name + ' ' + p.category + ' ' + (p.aliases || []).join(' ')).indexOf(q) !== -1;
    });
  }
  function costNote(b) {
    return b.needs_cost_check ? '<span class="tag warn" title="Carried over from the old system. Retype or confirm it.">Check</span>'
      : b.cost_updated_at ? '<span class="muted">' + esc(fmtDate(b.cost_updated_at)) + '</span>' : '';
  }
  function rows() {
    var list = visible(), have = S.products.filter(function (p) { return p.inv.cost_per_yard != null; }).length;
    $('#c-count').textContent = list.length + ' of ' + S.products.length + ' · ' + have + ' with a cost';
    $('#c-rows').innerHTML = list.length ? list.map(function (p) {
      return '<tr><td class="name"><b>' + esc(p.name) + '</b>' + (p.category ? '<span class="sub">' + esc(p.category) + '</span>' : '') + '</td>' +
        '<td>' + (APPS.filter(function (a) { return p.apps.indexOf(a[0]) !== -1; }).map(function (a) { return '<span class="tag">' + esc(a[1]) + '</span>'; }).join(' ') || '<span class="muted">—</span>') + '</td>' +
        '<td class="n">' + (p.lbs_per_yard == null ? '<span class="muted">—</span>' : esc(Number(p.lbs_per_yard))) + '</td>' +
        '<td class="n"><input class="wt" inputmode="decimal" data-cost="' + esc(p.id) + '" value="' + esc(costText(p.inv.cost_per_yard)) + '" aria-label="Base cost per yard of ' + esc(p.name) + '"></td>' +
        '<td class="n" data-ton="' + esc(p.id) + '">' + (money(perTon(p)) || '<span class="muted">—</span>') + '</td>' +
        '<td data-cu="' + esc(p.id) + '">' + costNote(p.inv) + '</td></tr>';
    }).join('') : '<tr><td class="empty" colspan="6">No products match.</td></tr>';
  }
  async function onChange(e) {
    var t = e.target; if (!t.dataset.cost) return;
    var p = byId(t.dataset.cost), raw = t.value.trim(), v = raw === '' ? null : num(raw);
    t.classList.remove('saved', 'err');
    if (v !== null && !(v >= 0)) { t.classList.add('err'); toast('Cost has to be a dollar amount.'); return; }
    try {
      var r = await core.from('bulk_inventory').upsert({ product_id: p.id, cost_per_yard: v, needs_cost_check: false }, { onConflict: 'product_id' }).select().single();
      if (r.error) throw r.error;
      p.inv = r.data; t.classList.add('saved');
      $('[data-cu="' + p.id + '"]', view).innerHTML = costNote(p.inv);
      $('[data-ton="' + p.id + '"]', view).innerHTML = money(perTon(p)) || '<span class="muted">—</span>';
      $('#c-count').textContent = visible().length + ' of ' + S.products.length + ' · ' + S.products.filter(function (x) { return x.inv.cost_per_yard != null; }).length + ' with a cost';
      if (window.RexiusBulk && window.RexiusBulk.reload) window.RexiusBulk.reload();     /* the Bulk Inventory tab shows the same number */
    } catch (err) { t.classList.add('err'); toast(R.friendly(err)); }
  }
  window.RexiusCost = { show: show };
})();
