/* Rexius Products — Bulk Inventory tab.
   The same finished materials as Available Products, with what they cost and
   weigh. Mix Maker reads its bulk ingredients from here: tick "In Mix Maker"
   and the product can be put in a recipe at this cost and weight.
   Only the inventory team (admins + the people picked on the Fertilizers tab)
   sees this tab. Hub admins can also add, edit and delete products here; the
   list is the shared catalog, so a product another app or a saved mix uses
   can be made inactive but not deleted. Costs live in core.bulk_inventory, which only they and Mix
   Maker users can read (see sql/core_007_inventory_for_mixes.sql). */
(function () {
  'use strict';
  var R = window.RexiusCore;
  if (!R || R.problem) return;                      /* products.js already shows the problem */
  var $ = function (s, el) { return (el || document).querySelector(s); };
  var esc = R.esc, core = R.client.schema('core'), view = $('#bulk'), modalRoot = $('#modalRoot');
  var S = { loaded: false, me: {}, products: [], q: '', filter: '', showOff: false };
  var ORG = { certified: 'Certified organic', organic: 'Organic input', non_organic: 'Non-organic' };
  var MAX_LBS = 10000;

  function norm(s) { return String(s == null ? '' : s).toLowerCase().replace(/[™®©]/g, '').replace(/[^a-z0-9]+/g, ' ').trim(); }
  function num(v) {
    var t = String(v == null ? '' : v).replace(/[$,\s]/g, '').replace(/(lbs?|#)$/i, '');
    return t === '' || !/^\d*\.?\d+$/.test(t) ? NaN : parseFloat(t);
  }
  /* "counted in yards · minimum 0.25 yd a batch" */
  function minText(b) {
    var parts = [];
    if (b.unit) parts.push('counted in ' + b.unit);
    if (b.min_qty != null) parts.push('minimum ' + Number(b.min_qty) + (b.min_unit === 'cf' ? ' cu ft' : ' yd') + ' a batch');
    return parts.join(' · ');
  }
  function costText(v) { return v == null ? '' : Number(v).toFixed(4).replace(/0{1,2}$/, ''); }
  function fmtDate(d) { return d ? new Date(d).toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' }) : ''; }
  function must(r) { if (r.error) throw r.error; return r.data; }
  function toast(msg) {
    var t = document.createElement('div'); t.className = 'toast'; t.setAttribute('role', 'status'); t.textContent = msg;
    document.body.appendChild(t); setTimeout(function () { t.remove(); }, 3200);
  }
  function byId(id) { return S.products.find(function (p) { return p.id === id; }); }

  var HAS_CF = false;
  var SALES = ['retail-yard', 'bulk-dispatch', 'blower', 'specialty'];   /* the apps that sell a product as it is */
  async function load() {
    var res = await Promise.all([core.from('products').select('*').order('name'), core.from('bulk_inventory').select('*'),
                                 core.from('product_suppliers').select('*'), core.from('suppliers').select('id,name,active'),
                                 core.from('product_apps').select('*'), core.from('apps').select('slug,name')]);
    var inv = {}, supName = {}, sups = {}, appName = {}, apps = {}, slugs = {};
    S.channels = (res[5].data || []).filter(function (a) { return SALES.indexOf(a.slug) !== -1; }).sort(function (a, b) { return SALES.indexOf(a.slug) - SALES.indexOf(b.slug); });
    (res[4].data || []).forEach(function (a) { (slugs[a.product_id] = slugs[a.product_id] || []).push(a.app_slug); });
    (res[5].data || []).forEach(function (a) { appName[a.slug] = a.name; });
    (res[4].data || []).forEach(function (a) { if (appName[a.app_slug]) (apps[a.product_id] = apps[a.product_id] || []).push(appName[a.app_slug]); });
    must(res[1]).forEach(function (b) { inv[b.product_id] = b; });
    HAS_CF = (res[1].data || []).some(function (b) { return 'measure_in_cf' in b; });   /* offered once the database knows the column */
    /* Suppliers come with sql/core_010_suppliers.sql; until then the column just stays empty. */
    (res[3].data || []).forEach(function (x) { if (x.active) supName[x.id] = x.name; });
    (res[2].data || []).forEach(function (l) {
      if (!supName[l.supplier_id]) return;
      (sups[l.product_id] = sups[l.product_id] || []).push({ id: l.supplier_id, name: supName[l.supplier_id], primary: l.is_primary, notes: l.notes || '' });
    });
    Object.keys(sups).forEach(function (k) { sups[k].sort(function (a, b) { return (b.primary - a.primary) || a.name.localeCompare(b.name); }); });
    S.products = must(res[0]).map(function (p) { return Object.assign({}, p, { inv: inv[p.id] || {}, sups: sups[p.id] || [], apps: (apps[p.id] || []).sort(), slugs: slugs[p.id] || [] }); });
  }
  /* The supplier column: every supplier of the product as a tag, primary first. */
  function supCell(p) {
    var T = window.RexiusSupTag;
    if (!p.sups.length) return '<span class="muted" title="Set on the Suppliers tab">—</span>';
    return p.sups.map(function (x) { return T ? T.tag({ id: x.id, name: x.name }, { primary: x.primary && p.sups.length > 1 }) : esc(x.name); }).join('');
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
      '<select id="b-f" aria-label="Filter"><option value="">Everything</option><option value="mix">In Mix Maker</option><option value="mixstd">In Mix Maker: standard products</option><option value="mixonly">In Mix Maker: ingredients only</option><option value="nosup">No supplier yet</option><option value="multi">More than one supplier</option>' +
      '<option value="nocost">No cost yet</option><option value="check">Cost to check</option><option value="noweight">No weight yet</option></select>' +
      '<label class="chk"><input type="checkbox" id="b-off"> Show inactive</label><span class="sp"></span>' +
      (S.me.is_admin ? '<button class="btn" id="b-down">Download list</button><button class="btn" id="b-list">Upload a list</button><button class="btn" id="b-upload">Upload weights</button><button class="btn primary" id="b-add">Add product</button>' : '') + '</div>' +
      '<div class="scroll"><table><thead><tr><th>Product</th><th title="Who we buy it from. Set on the Suppliers tab; Rexius means we make it.">Supplier</th><th class="n">Cost / yd</th><th>Cost updated</th><th class="n">Lbs / yd</th>' +
      '<th>Weight updated</th><th>Organic</th><th class="c" title="Offered as a bulk ingredient in Mix Maker">In Mix Maker</th>' + (S.me.is_admin ? '<th></th>' : '') + '</tr></thead>' +
      '<tbody id="b-rows"></tbody></table></div>' +
      '<p class="muted" style="margin-top:10px;font-size:.84rem">' + (S.me.is_admin ? 'A product added here also appears on Available Products, with no apps ticked until you tick them there.'
        : 'An admin adds or renames products.') + ' Cost is for one cubic yard.</p>';
    $('#b-q').addEventListener('input', function (e) { S.q = e.target.value; rows(); });
    $('#b-f').addEventListener('change', function (e) { S.filter = e.target.value; rows(); });
    $('#b-off').addEventListener('change', function (e) { S.showOff = e.target.checked; rows(); });
    if ($('#b-list')) {
      $('#b-down').addEventListener('click', function () { if (window.RexiusListUpload) window.RexiusListUpload.download('bulk'); });
      $('#b-list').addEventListener('click', function () { if (window.RexiusListUpload) window.RexiusListUpload.open('bulk', function () { everywhere(); }); });
    }
    var up = $('#b-upload');
    if (up) up.addEventListener('click', function () { if (window.RexiusProductsIO && window.RexiusProductsIO.uploadWeights) window.RexiusProductsIO.uploadWeights(); });
    $('#b-rows').addEventListener('change', onChange);
    if (S.me.is_admin) {
      $('#b-add').addEventListener('click', function () { productDialog(null); });
      $('#b-rows').addEventListener('click', function (e) { var b = e.target.closest('[data-edit]'); if (b) productDialog(byId(b.dataset.edit)); });
    }
  }
  function visible() {
    var q = norm(S.q);
    return S.products.filter(function (p) {
      if (!S.showOff && !p.active) return false;
      if (S.filter === 'mix' && !p.inv.in_mixes) return false;
      if (S.filter === 'mixstd' && !(p.inv.in_mixes && p.apps.length)) return false;
      if (S.filter === 'mixonly' && !(p.inv.in_mixes && !p.apps.length)) return false;
      if (S.filter === 'nocost' && p.inv.cost_per_yard != null) return false;
      if (S.filter === 'check' && !p.inv.needs_cost_check) return false;
      if (S.filter === 'noweight' && p.lbs_per_yard != null) return false;
      if (S.filter === 'nosup' && p.sups.length) return false;
      if (S.filter === 'multi' && p.sups.length < 2) return false;
      return !q || norm(p.name + ' ' + p.category + ' ' + (p.aliases || []).join(' ') + ' ' + p.sups.map(function (x) { return x.name; }).join(' ')).indexOf(q) !== -1;
    });
  }
  function rows() {
    var list = visible(), inMix = S.products.filter(function (p) { return p.active && p.inv.in_mixes; }).length;
    $('#b-count').textContent = list.length + ' of ' + S.products.length + ' · ' + inMix + ' in Mix Maker';
    var T = window.RexiusSupTag, cols = S.me.is_admin ? 9 : 8;
    $('#b-rows').innerHTML = list.length ? list.map(function (p) {
      var b = p.inv, multi = p.sups.length > 1;
      return '<tr class="' + (p.active ? '' : 'off') + (multi ? ' parent' : '') + '"><td class="name"><b>' + esc(p.name) + '</b>' + (p.active ? '' : ' <span class="tag">Inactive</span>') +
        (p.category ? '<span class="sub">' + esc(p.category) + '</span>' : '') + (minText(b) ? '<span class="sub" data-min="' + esc(p.id) + '">' + esc(minText(b)) + '</span>' : '') +
        (b.in_mixes ? '<span class="sub">' + (p.apps.length ? '<span class="tag ok" title="A standard product: also used in these apps">Standard</span> ' + esc(p.apps.join(', ')) : '<span class="tag" title="Only offered as a Mix Maker ingredient">Mix ingredient only</span>') + '</span>' : '') + (multi ? '<span class="sub">' + p.sups.length + ' suppliers</span>' : '') + '</td>' +
        '<td>' + (multi ? '<span class="muted" style="font-size:.78rem">see lines below</span>' : supCell(p)) + '</td>' +
        '<td class="n"><input class="wt" inputmode="decimal" data-cost="' + esc(p.id) + '" value="' + esc(costText(b.cost_per_yard)) + '" aria-label="Cost per yard of ' + esc(p.name) + '"></td>' +
        '<td data-cu="' + esc(p.id) + '">' + costNote(b) + '</td>' +
        '<td class="n"><input class="wt" inputmode="decimal" data-wt="' + esc(p.id) + '" value="' + esc(p.lbs_per_yard == null ? '' : Number(p.lbs_per_yard)) + '" aria-label="Pounds per yard of ' + esc(p.name) + '"></td>' +
        '<td data-wu="' + esc(p.id) + '">' + weightNote(p) + '</td>' +
        '<td><select class="cell" data-org="' + esc(p.id) + '" aria-label="Organic class of ' + esc(p.name) + '"><option value="">Not classified</option>' +
        Object.keys(ORG).map(function (k) { return '<option value="' + k + '"' + (b.organic_class === k ? ' selected' : '') + '>' + esc(ORG[k]) + '</option>'; }).join('') + '</select></td>' +
        '<td class="c"><input type="checkbox" data-mix="' + esc(p.id) + '"' + (b.in_mixes ? ' checked' : '') + ' aria-label="' + esc(p.name + ' in Mix Maker') + '"></td>' +
        (S.me.is_admin ? '<td class="n"><button class="btn sm" data-edit="' + esc(p.id) + '" aria-label="' + esc('Edit ' + p.name) + '">Edit</button></td>' : '') + '</tr>' +
        /* more than one supplier: one sub line per supplier, primary first */
        (multi ? p.sups.map(function (x) {
          return '<tr class="subrow' + (p.active ? '' : ' off') + '"><td class="name"><b>' + esc(p.name) + '</b>' + (x.notes ? '<span class="sub">' + esc(x.notes) + '</span>' : '') + '</td>' +
            '<td>' + (T ? T.tag({ id: x.id, name: x.name }, { primary: x.primary }) : esc(x.name)) + '</td>' +
            '<td colspan="' + (cols - 2) + '" class="muted" style="font-size:.8rem">' + (x.primary ? 'Primary source' : 'Also supplies this product') + '</td></tr>';
        }).join('') : '');
    }).join('') : '<tr><td class="empty" colspan="' + cols + '">' + (S.products.length ? 'No products match.' : 'No products yet. Add them on Available Products.') + '</td></tr>';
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

  /* ================= add, edit, delete a product (admins) ================= */
  function openModal(html) {
    modalRoot.innerHTML = '<div class="scrim"><div class="modal" role="dialog" aria-modal="true">' + html + '</div></div>';
    var scrim = $('.scrim', modalRoot);
    scrim.addEventListener('mousedown', function (e) { if (e.target === scrim) closeModal(); });
    document.addEventListener('keydown', escClose);
    return $('.modal', modalRoot);
  }
  function escClose(e) { if (e.key === 'Escape') closeModal(); }
  function closeModal() { modalRoot.innerHTML = ''; document.removeEventListener('keydown', escClose); }
  /* The other tab shows the same list. */
  async function everywhere(msg) {
    await reload();
    if (window.RexiusProductsIO && window.RexiusProductsIO.reload) window.RexiusProductsIO.reload();
    if (window.RexiusIngredients && window.RexiusIngredients.refresh) window.RexiusIngredients.refresh();
    if (msg) toast(msg);
  }
  /* Where a product is in use: the apps it is ticked for, and saved mixes. */
  async function usedBy(p) {
    var res = await Promise.all([core.from('product_apps').select('app_slug').eq('product_id', p.id), core.from('apps').select('slug,name'),
                                 R.client.schema('mixmaker').from('mix_ingredients').select('mix_id').eq('product_id', p.id)]);
    var names = {}; (res[1].data || []).forEach(function (a) { names[a.slug] = a.name; });
    var mixes = {}; (res[2].data || []).forEach(function (l) { mixes[l.mix_id] = 1; });
    return { apps: must(res[0]).map(function (x) { return names[x.app_slug] || x.app_slug; }).sort(), mixes: Object.keys(mixes).length };
  }
  function productDialog(p) {
    var isNew = !p; p = p || { name: '', category: '', active: true, lbs_per_yard: null, inv: {} };
    var b = p.inv || {}, cats = Array.from(new Set(S.products.map(function (x) { return x.category; }).filter(Boolean))).sort();
    var m = openModal(
      '<h2>' + (isNew ? 'Add product' : 'Edit product') + '</h2><form class="form" novalidate>' +
      '<label class="field full"><span>Name</span><input id="bp-name" maxlength="160" value="' + esc(p.name) + '"></label>' +
      '<label class="field full"><span>Category</span><input id="bp-cat" maxlength="60" list="bp-cats" value="' + esc(p.category || '') + '">' +
      '<datalist id="bp-cats">' + cats.map(function (c) { return '<option value="' + esc(c) + '">'; }).join('') + '</datalist></label>' +
      '<label class="field"><span>Cost per yard <small>(optional)</small></span><input id="bp-cost" inputmode="decimal" placeholder="0.00" value="' + esc(costText(b.cost_per_yard)) + '"></label>' +
      '<label class="field"><span>Lbs per yard <small>(optional)</small></span><input id="bp-wt" inputmode="decimal" value="' + esc(p.lbs_per_yard == null ? '' : Number(p.lbs_per_yard)) + '"></label>' +
      '<label class="field"><span>Counted in <small>(optional)</small></span><input id="bp-unit" maxlength="20" placeholder="yards" value="' + esc(b.unit || '') + '"></label>' +
      '<label class="field"><span>Minimum for a mix <small>(optional)</small></span><span style="display:flex;gap:6px"><input id="bp-min" inputmode="decimal" placeholder="any amount" value="' + esc(b.min_qty == null ? '' : Number(b.min_qty)) + '">' +
      '<select id="bp-minu" aria-label="Minimum unit" style="width:auto"><option value="yd">yd</option><option value="cf"' + (b.min_unit === 'cf' ? ' selected' : '') + '>cu ft</option></select></span></label>' +
      '<label class="field full"><span>Organic</span><select id="bp-org"><option value="">Not classified</option>' +
      Object.keys(ORG).map(function (k) { return '<option value="' + k + '"' + (b.organic_class === k ? ' selected' : '') + '>' + esc(ORG[k]) + '</option>'; }).join('') + '</select></label>' +
      (HAS_CF ? '<label class="chk" style="grid-column:1/-1"><input type="checkbox" id="bp-cf"' + (b.measure_in_cf ? ' checked' : '') + '> Can be measured by the cubic foot <span class="muted">— a mix can take it in cu ft as well as yards</span></label>' : '') +
      '<label class="chk" style="grid-column:1/-1"><input type="checkbox" id="bp-lbs"' + (b.measure_in_lbs ? ' checked' : '') + '> Weighed as well <span class="muted">— batch and mix sheets show pounds next to yards (needs Lbs per yard)</span></label>' +
      '<label class="chk" style="grid-column:1/-1"><input type="checkbox" id="bp-mix"' + (b.in_mixes ? ' checked' : '') + '> In Mix Maker <span class="muted">— offered as a bulk ingredient in a recipe</span></label>' +
      ((S.channels || []).length ? '<div class="field full"><span>Sold as is through <small>(tick each sales channel that offers it)</small></span><span style="display:flex;flex-wrap:wrap;gap:6px 16px;font-weight:400">' +
        S.channels.map(function (a) { return '<label class="chk"><input type="checkbox" data-ch="' + esc(a.slug) + '"' + ((p.slugs || []).indexOf(a.slug) !== -1 ? ' checked' : '') + '> ' + esc(a.name === 'Blower Scheduler' ? 'Blowers' : a.name) + '</label>'; }).join('') + '</span></div>' : '') +
      '<label class="chk" style="grid-column:1/-1"><input type="checkbox" id="bp-active"' + (p.active ? ' checked' : '') + '> Active <span class="muted">— untick to hide it everywhere without deleting it</span></label>' +
      '</form><div class="hint" id="bp-hint" role="alert"></div>' +
      '<div class="actions">' + (isNew ? '' : '<button class="btn danger" id="bp-del" type="button">Delete</button>') +
      '<span class="sp"></span><button class="btn" id="bp-cancel" type="button">Cancel</button><button class="btn primary" id="bp-save" type="button">Save</button></div>');
    var hint = $('#bp-hint', m);
    $('#bp-cancel', m).addEventListener('click', closeModal);
    if (isNew) $('#bp-name', m).focus();

    $('#bp-save', m).addEventListener('click', async function () {
      var name = $('#bp-name', m).value.trim(), costT = $('#bp-cost', m).value.trim(), wtT = $('#bp-wt', m).value.trim();
      var cost = costT === '' ? null : num(costT), wt = wtT === '' ? null : num(wtT);
      if (!name) { hint.textContent = 'Give the product a name.'; return; }
      if (cost !== null && !(cost >= 0)) { hint.textContent = 'Cost has to be a dollar amount.'; return; }
      if (wt !== null && (isNaN(wt) || wt <= 0 || wt >= MAX_LBS)) { hint.textContent = 'Lbs per yard must be between 1 and 9,999.'; return; }
      var minT = $('#bp-min', m).value.trim(), minQ = minT === '' ? null : num(minT);
      if (minQ !== null && !(minQ > 0 && minQ < 1000)) { hint.textContent = 'Minimum for a mix has to be a number, or blank for any amount.'; return; }
      var row = { name: name, category: $('#bp-cat', m).value.trim(), active: $('#bp-active', m).checked };
      if (wt !== (p.lbs_per_yard == null ? null : Number(p.lbs_per_yard))) { row.lbs_per_yard = wt; row.weight_source = wt === null ? '' : 'manual'; }
      if (!isNew && (p.aliases || []).some(function (a) { return norm(a) === norm(name); }))      /* a name is never also its own alias */
        row.aliases = p.aliases.filter(function (a) { return norm(a) !== norm(name); });
      this.disabled = true;
      var r = isNew ? await core.from('products').insert(row).select('id').single() : await core.from('products').update(row).eq('id', p.id).select('id').single();
      if (r.error) { this.disabled = false; hint.textContent = r.error.code === '23505' ? 'A product with that name already exists.' : R.friendly(r.error); return; }
      var inv = { product_id: r.data.id, organic_class: $('#bp-org', m).value || null, in_mixes: $('#bp-mix', m).checked, measure_in_lbs: $('#bp-lbs', m).checked,
                  unit: $('#bp-unit', m).value.trim(), min_qty: minQ, min_unit: minQ === null ? null : $('#bp-minu', m).value };
      if (HAS_CF && $('#bp-cf', m)) inv.measure_in_cf = $('#bp-cf', m).checked;
      /* Typing a cost counts as checking it; leaving it alone keeps its "check" flag. */
      if (cost !== (b.cost_per_yard == null ? null : Number(b.cost_per_yard))) { inv.cost_per_yard = cost; inv.needs_cost_check = false; }
      var r2 = await core.from('bulk_inventory').upsert(inv, { onConflict: 'product_id' });
      /* sales channels: only the boxes that changed */
      var chErr = null, boxes = m.querySelectorAll('[data-ch]');
      for (var c = 0; c < boxes.length; c++) {
        var slug = boxes[c].dataset.ch, had = (p.slugs || []).indexOf(slug) !== -1; if (boxes[c].checked === had) continue;
        var r3 = boxes[c].checked ? await core.from('product_apps').upsert({ product_id: r.data.id, app_slug: slug }) : await core.from('product_apps').delete().eq('product_id', r.data.id).eq('app_slug', slug);
        if (r3.error) chErr = r3.error;
      }
      closeModal();
      await everywhere(chErr ? 'Product saved, but its sales channels were not: ' + R.friendly(chErr) : r2.error ? 'Product saved, but its cost and mix details were not: ' + R.friendly(r2.error) : isNew ? 'Product added.' : 'Saved.');
    });

    if (isNew) return;
    $('#bp-del', m).addEventListener('click', async function () {
      var btn = this;
      if (btn.dataset.armed === 'off') {                 /* in use: this button now makes it inactive */
        btn.disabled = true;
        var r0 = await core.from('products').update({ active: false }).eq('id', p.id);
        if (r0.error) { btn.disabled = false; hint.textContent = R.friendly(r0.error); return; }
        closeModal(); await everywhere('Made inactive.'); return;
      }
      if (!btn.dataset.armed) {
        btn.disabled = true;
        var u;
        try { u = await usedBy(p); } catch (err) { btn.disabled = false; hint.textContent = R.friendly(err); return; }
        btn.disabled = false;
        if (u.apps.length || u.mixes) {
          var parts = [];
          if (u.apps.length) parts.push('ticked for ' + u.apps.join(', '));
          if (u.mixes) parts.push('in ' + u.mixes + ' saved mix' + (u.mixes === 1 ? '' : 'es'));
          hint.textContent = 'This product is ' + parts.join(' and ') + ', so it can\'t be deleted.' + (p.active ? ' Make it inactive to hide it everywhere instead.' : ' It is already inactive.');
          if (p.active) { btn.dataset.armed = 'off'; btn.textContent = 'Make inactive'; btn.classList.remove('danger'); } else btn.hidden = true;
          return;
        }
        btn.dataset.armed = '1'; btn.textContent = 'Confirm delete';
        hint.textContent = 'No app or mix uses this product. Deleting removes it, its cost and its weight history for good.';
        return;
      }
      btn.disabled = true;
      var r = await core.from('products').delete().eq('id', p.id);
      if (r.error) { btn.disabled = false; hint.textContent = r.error.code === '23503' ? 'A saved mix uses this product, so it can\'t be deleted. Make it inactive instead.' : R.friendly(r.error); return; }
      closeModal(); await everywhere('Deleted.');
    });
  }

  /* Open one product's edit window from another view (Ingredients > All ingredients). */
  async function edit(id) {
    if (!S.loaded) await show(); else await load();
    if (!S.loaded) return 'failed';
    if (!S.me.is_admin) return 'no';
    var p = byId(id); if (!p) return 'missing';
    productDialog(p); return 'ok';
  }
  window.RexiusBulk = { show: show, reload: reload, edit: edit };
})();
