/* Rexius Products — Bulk Inventory tab.
   The same finished materials as Available Products, with what they cost and
   weigh. Mix Maker reads its bulk ingredients from here: tick "In Mix Maker"
   and the product can be put in a recipe at this cost and weight.
   Only the inventory team (admins + the people picked on the Fertilizers tab)
   sees this tab. Costs live in core.bulk_inventory, which only they and Mix
   Maker users can read (see sql/core_007_inventory_for_mixes.sql). */
(function () {
  'use strict';
  var R = window.RexiusCore;
  if (!R || R.problem) return;                      /* products.js already shows the problem */
  var $ = function (s, el) { return (el || document).querySelector(s); };
  var esc = R.esc, core = R.client.schema('core'), view = $('#bulk');
  var S = { loaded: false, me: {}, products: [], q: '', filter: '', showOff: false };
  var ORG = { certified: 'Certified organic', organic: 'Organic input', non_organic: 'Non-organic' };
  var MAX_LBS = 10000;

  function norm(s) { return String(s == null ? '' : s).toLowerCase().replace(/[™®©]/g, '').replace(/[^a-z0-9]+/g, ' ').trim(); }
  function num(v) {
    var t = String(v == null ? '' : v).replace(/[$,\s]/g, '').replace(/(lbs?|#)$/i, '');
    return t === '' || !/^\d*\.?\d+$/.test(t) ? NaN : parseFloat(t);
  }
  function costText(v) { return v == null ? '' : Number(v).toFixed(4).replace(/0{1,2}$/, ''); }
  function fmtDate(d) { return d ? new Date(d).toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' }) : ''; }
  function must(r) { if (r.error) throw r.error; return r.data; }
  function toast(msg) {
    var t = document.createElement('div'); t.className = 'toast'; t.setAttribute('role', 'status'); t.textContent = msg;
    document.body.appendChild(t); setTimeout(function () { t.remove(); }, 3200);
  }
  function byId(id) { return S.products.find(function (p) { return p.id === id; }); }

  async function load() {
    var res = await Promise.all([core.from('products').select('*').order('name'), core.from('bulk_inventory').select('*')]);
    var inv = {};
    must(res[1]).forEach(function (b) { inv[b.product_id] = b; });
    S.products = must(res[0]).map(function (p) { return Object.assign({}, p, { inv: inv[p.id] || {} }); });
  }
  async function show() {
    if (S.loaded) return;
    S.loaded = true;
    view.innerHTML = '<p class="muted">Loading…</p>';
    try { var hub = await R.myHub(); S.me = hub.me || {}; await load(); shell(); rows(); }
    catch (err) { S.loaded = false; fail(err); }
  }
  async function reload() { if (!S.loaded) return; try { await load(); rows(); } catch (err) { toast(R.friendly(err)); } }
  function fail(err) {
    var setup = err && (err.code === '42P01' || err.code === 'PGRST205' || err.code === 'PGRST202');
    view.innerHTML = '<div class="panel notice"><h2>' + (setup ? 'One-time setup needed' : 'Couldn\'t load bulk inventory') + '</h2>' +
      (setup ? '<p class="muted" style="margin:0">Run <code>sql/core_007_inventory_for_mixes.sql</code> in the Production Supabase SQL editor, then reload this page.</p>'
             : '<p>' + esc(R.friendly(err)) + '</p>') + '</div>';
  }

  function shell() {
    view.innerHTML =
      '<div class="head"><h1>Bulk Inventory</h1><span class="count" id="b-count"></span></div>' +
      '<div class="tools"><input type="search" id="b-q" placeholder="Search name or category" aria-label="Search bulk inventory">' +
      '<select id="b-f" aria-label="Filter"><option value="">Everything</option><option value="mix">In Mix Maker</option>' +
      '<option value="nocost">No cost yet</option><option value="check">Cost to check</option><option value="noweight">No weight yet</option></select>' +
      '<label class="chk"><input type="checkbox" id="b-off"> Show inactive</label><span class="sp"></span>' +
      (S.me.is_admin ? '<button class="btn" id="b-upload">Upload weights</button>' : '') + '</div>' +
      '<div class="scroll"><table><thead><tr><th>Product</th><th class="n">Cost / yd</th><th>Cost updated</th><th class="n">Lbs / yd</th>' +
      '<th>Weight updated</th><th>Organic</th><th class="c" title="Offered as a bulk ingredient in Mix Maker">In Mix Maker</th></tr></thead>' +
      '<tbody id="b-rows"></tbody></table></div>' +
      '<p class="muted" style="margin-top:10px;font-size:.84rem">Add or rename a product on Available Products. Cost is for one cubic yard.</p>';
    $('#b-q').addEventListener('input', function (e) { S.q = e.target.value; rows(); });
    $('#b-f').addEventListener('change', function (e) { S.filter = e.target.value; rows(); });
    $('#b-off').addEventListener('change', function (e) { S.showOff = e.target.checked; rows(); });
    var up = $('#b-upload');
    if (up) up.addEventListener('click', function () { if (window.RexiusProductsIO && window.RexiusProductsIO.uploadWeights) window.RexiusProductsIO.uploadWeights(); });
    $('#b-rows').addEventListener('change', onChange);
  }
  function visible() {
    var q = norm(S.q);
    return S.products.filter(function (p) {
      if (!S.showOff && !p.active) return false;
      if (S.filter === 'mix' && !p.inv.in_mixes) return false;
      if (S.filter === 'nocost' && p.inv.cost_per_yard != null) return false;
      if (S.filter === 'check' && !p.inv.needs_cost_check) return false;
      if (S.filter === 'noweight' && p.lbs_per_yard != null) return false;
      return !q || norm(p.name + ' ' + p.category + ' ' + (p.aliases || []).join(' ')).indexOf(q) !== -1;
    });
  }
  function rows() {
    var list = visible(), inMix = S.products.filter(function (p) { return p.active && p.inv.in_mixes; }).length;
    $('#b-count').textContent = list.length + ' of ' + S.products.length + ' · ' + inMix + ' in Mix Maker';
    $('#b-rows').innerHTML = list.length ? list.map(function (p) {
      var b = p.inv;
      return '<tr class="' + (p.active ? '' : 'off') + '"><td class="name"><b>' + esc(p.name) + '</b>' + (p.active ? '' : ' <span class="tag">Inactive</span>') +
        (p.category ? '<span class="sub">' + esc(p.category) + '</span>' : '') + '</td>' +
        '<td class="n"><input class="wt" inputmode="decimal" data-cost="' + esc(p.id) + '" value="' + esc(costText(b.cost_per_yard)) + '" aria-label="Cost per yard of ' + esc(p.name) + '"></td>' +
        '<td data-cu="' + esc(p.id) + '">' + costNote(b) + '</td>' +
        '<td class="n"><input class="wt" inputmode="decimal" data-wt="' + esc(p.id) + '" value="' + esc(p.lbs_per_yard == null ? '' : Number(p.lbs_per_yard)) + '" aria-label="Pounds per yard of ' + esc(p.name) + '"></td>' +
        '<td data-wu="' + esc(p.id) + '">' + weightNote(p) + '</td>' +
        '<td><select class="cell" data-org="' + esc(p.id) + '" aria-label="Organic class of ' + esc(p.name) + '"><option value="">Not classified</option>' +
        Object.keys(ORG).map(function (k) { return '<option value="' + k + '"' + (b.organic_class === k ? ' selected' : '') + '>' + esc(ORG[k]) + '</option>'; }).join('') + '</select></td>' +
        '<td class="c"><input type="checkbox" data-mix="' + esc(p.id) + '"' + (b.in_mixes ? ' checked' : '') + ' aria-label="' + esc(p.name + ' in Mix Maker') + '"></td></tr>';
    }).join('') : '<tr><td class="empty" colspan="7">' + (S.products.length ? 'No products match.' : 'No products yet. Add them on Available Products.') + '</td></tr>';
  }
  function costNote(b) {
    return b.needs_cost_check ? '<span class="tag warn" title="Carried over from the old system. Retype or confirm it.">Check</span>'
      : b.cost_updated_at ? '<span class="muted">' + esc(fmtDate(b.cost_updated_at)) + '</span>' : '';
  }
  function weightNote(p) {
    return p.weight_source === 'estimate' ? '<span class="tag warn">Estimate</span>'
      : p.weight_updated_at ? '<span class="muted">' + esc(fmtDate(p.weight_updated_at)) + '</span>' : '';
  }

  /* One row in core.bulk_inventory per product, made the first time anything is set. */
  async function saveInv(p, patch) {
    var row = Object.assign({ product_id: p.id }, patch);
    var r = await core.from('bulk_inventory').upsert(row, { onConflict: 'product_id' }).select().single();
    if (r.error) throw r.error;
    p.inv = r.data;
  }
  async function onChange(e) {
    var t = e.target, p;
    try {
      if (t.dataset.cost) {
        p = byId(t.dataset.cost); var raw = t.value.trim(), v = raw === '' ? null : num(raw);
        t.classList.remove('saved', 'err');
        if (v !== null && !(v >= 0)) { t.classList.add('err'); toast('Cost has to be a dollar amount.'); return; }
        /* Typing a cost counts as checking it, even when the number did not change. */
        await saveInv(p, { cost_per_yard: v, needs_cost_check: false });
        t.classList.add('saved'); $('[data-cu="' + p.id + '"]').innerHTML = costNote(p.inv);
      } else if (t.dataset.wt) {
        p = byId(t.dataset.wt); var rw = t.value.trim(), w = rw === '' ? null : num(rw);
        t.classList.remove('saved', 'err');
        if (w !== null && (isNaN(w) || w <= 0 || w >= MAX_LBS)) { t.classList.add('err'); toast('Enter pounds per yard between 1 and 9,999.'); return; }
        if (w === (p.lbs_per_yard == null ? null : Number(p.lbs_per_yard))) return;
        must(await core.rpc('set_product_weight', { p_id: p.id, p_lbs: w }));
        p.lbs_per_yard = w; p.weight_source = w === null ? '' : 'manual'; p.weight_updated_at = w === null ? null : new Date().toISOString();
        t.classList.add('saved'); $('[data-wu="' + p.id + '"]').innerHTML = weightNote(p);
      } else if (t.dataset.org != null && t.dataset.org !== '') {
        await saveInv(byId(t.dataset.org), { organic_class: t.value || null });
      } else if (t.dataset.mix) {
        p = byId(t.dataset.mix); t.disabled = true;
        try { await saveInv(p, { in_mixes: t.checked }); } finally { t.disabled = false; }
        var n = S.products.filter(function (x) { return x.active && x.inv.in_mixes; }).length;
        $('#b-count').textContent = $('#b-count').textContent.replace(/· \d+ in Mix Maker/, '· ' + n + ' in Mix Maker');
      }
    } catch (err) {
      if (t.type === 'checkbox') t.checked = !t.checked; else t.classList.add('err');
      toast(R.friendly(err));
    }
  }

  window.RexiusBulk = { show: show, reload: reload };
})();
