/* Rexius Products — Mix Maker Ingredients tab.
   Everything Mix Maker can put in a recipe, on one page, split the way Mix Maker splits it:
     Bulk Materials   a share of the mix by volume: loose materials by the yard (ticked
                      "In Mix Maker" on Bulk Inventory) and packaged ones used by the whole
                      package (peat, perlite, coir: set up on Fertilizers)
     Additives        dosed by the pound, or applied to every finished yard (Fertilizers)
   The rule is the same one Mix Maker uses (mix-maker.js, buildIngredients): a line is a bulk
   material when it goes in by volume, an additive otherwise. Lines that share a recipe name
   are one ingredient there, so they are one ingredient here, with a line per package.
   "Add an ingredient" makes a new one from here, the same way Mix Maker's own form does
   (mixmaker.add_ingredient: it lands on Fertilizers, group "Added in Mix Maker"). Nothing else is
   changed on this tab. "Open" takes a line to the tab it is edited on. The inventory
   ID is typed in on its own page, /Production/inventory-ids/ (sql/core_019_inventory_ids.sql). */
(function () {
  'use strict';
  var R = window.RexiusCore;
  if (!R || R.problem) return;
  var $ = function (s, el) { return (el || document).querySelector(s); };
  var esc = R.esc, core = R.client.schema('core'), view = $('#mixing');
  var S = { loaded: false, bulk: [], adds: [], q: '', f: '', custs: [], sups: [] };
  var modalRoot = $('#modalRoot');
  var ORG = { certified: 'Certified organic', organic: 'Organic input', non_organic: 'Non-organic' };

  function norm(s) { return String(s == null ? '' : s).toLowerCase().replace(/[™®©]/g, '').replace(/[^a-z0-9]+/g, ' ').trim(); }
  function must(r) { if (r.error) throw r.error; return r.data; }
  function soft(r) { return r && !r.error && r.data ? r.data : []; }
  function qty(v) { return Number(v).toLocaleString(undefined, { maximumFractionDigits: 2 }); }
  function money(v) { var t = Number(v).toFixed(4).replace(/0{1,2}$/, ''); return '$' + t; }
  function toast(msg) {
    var t = document.createElement('div'); t.className = 'toast'; t.setAttribute('role', 'status'); t.textContent = msg;
    document.body.appendChild(t); setTimeout(function () { t.remove(); }, 3200);
  }
  function isWhole(pkg) { return !!pkg && pkg !== 'yard' && pkg !== 'lb' && pkg !== 'unit'; }
  function cfOf(i) { return i.package_cf != null ? Number(i.package_cf) : i.yards_per_package != null ? Math.round(Number(i.yards_per_package) * 2700) / 100 : null; }

  async function show() {
    if (S.loaded) { try { await load(); rows(); } catch (e) { toast(R.friendly(e)); } return; }   /* re-read each visit */
    S.loaded = true; view.innerHTML = '<p class="muted">Loading…</p>';
    try { await load(); shell(); rows(); }
    catch (err) { S.loaded = false; view.innerHTML = '<div class="panel notice"><h2>Couldn\'t load the Mix Maker ingredients</h2><p>' + esc(R.friendly(err)) + '</p></div>'; }
  }

  async function load() {
    var res = await Promise.all([
      core.from('products').select('id,name,category,active,source,notes,inventory_id').order('name'),
      core.from('bulk_inventory').select('*'),
      core.from('product_suppliers').select('*'),
      core.from('suppliers').select('id,name,active'),
      core.from('product_apps').select('product_id,app_slug'),
      core.from('apps').select('slug,name'),
      core.rpc('fert_inventory'),
      core.from('fert_items').select('id,basis,package,yards_per_package,package_cf,min_lbs,supplier,supplier_id,mix_name,organic_class,owner,package_lbs,inventory_id'),
      core.from('fert_costs').select('item_id,cost,needs_cost_check'),
      core.from('fert_reserved').select('item_id,customer_id'),
      R.client.schema('mixmaker').from('customers').select('id,name'),
      core.from('ingredient_production_inputs').select('ref,name,inventory_id,sort').order('sort')
    ]);
    var products = must(res[0]), inv = {}, supName = {}, sups = {}, appName = {}, apps = {}, more = {}, cost = {}, held = {}, cust = {};
    must(res[1]).forEach(function (b) { inv[b.product_id] = b; });
    soft(res[3]).forEach(function (x) { if (x.active) supName[x.id] = x.name; });
    soft(res[2]).forEach(function (l) { if (supName[l.supplier_id]) (sups[l.product_id] = sups[l.product_id] || []).push({ id: l.supplier_id, name: supName[l.supplier_id], primary: !!l.is_primary }); });
    Object.keys(sups).forEach(function (k) { sups[k].sort(function (a, b) { return (b.primary - a.primary) || a.name.localeCompare(b.name); }); });
    soft(res[5]).forEach(function (a) { appName[a.slug] = a.name; });
    soft(res[4]).forEach(function (a) { if (appName[a.app_slug] && a.app_slug !== 'products') (apps[a.product_id] = apps[a.product_id] || []).push(appName[a.app_slug]); });
    must(res[7]).forEach(function (m) { more[m.id] = m; });
    must(res[8]).forEach(function (c) { cost[c.item_id] = c; });
    soft(res[10]).forEach(function (c) { cust[c.id] = c.name; });
    S.custs = soft(res[10]).slice().sort(function (a, b) { return a.name.localeCompare(b.name); });
    S.sups = soft(res[3]).filter(function (x) { return x.active; }).map(function (x) { return x.name; }).sort(function (a, b) { return a.localeCompare(b); });
    soft(res[9]).forEach(function (r) { (held[r.item_id] = held[r.item_id] || []).push(cust[r.customer_id] || 'a customer'); });

    /* made from other products we receive (sql/core_022): ref -> ["name (id)"] */
    var made = {};
    soft(res[11]).forEach(function (x) { (made[x.ref] = made[x.ref] || []).push((x.name || 'not named') + (x.inventory_id ? ' (' + x.inventory_id + ')' : '')); });
    var bulk = [], adds = [];
    /* loose bulk materials: the same test Mix Maker applies */
    products.forEach(function (p) {
      var b = inv[p.id]; if (!b || !b.in_mixes || !p.active || p.source === 'mixed') return;
      var lim = [];
      if (b.min_qty != null) lim.push('Minimum ' + qty(b.min_qty) + (b.min_unit === 'cf' ? ' cu ft' : ' yd') + ' a batch');
      bulk.push({ key: 'p:' + p.id, inv: p.inventory_id || '', name: p.name, stock: p.name, home: 'bulk', find: p.name, sups: sups[p.id] || [], comes: 'Loose, by the yard', comesSub: lim.join(' · '),
                  onHand: null, counted: false, org: b.organic_class || '', cost: b.cost_per_yard, per: 'yd', check: !!b.needs_cost_check,
                  apps: (apps[p.id] || []).sort(), loose: true, flags: [], notes: p.notes || '' });
    });
    /* everything set up as a mix ingredient on Fertilizers */
    must(res[6]).forEach(function (f) {
      var m = more[f.id]; if (!m || !m.basis || !f.active) return;
      var c = cost[f.id] || {}, mine = m.owner === 'customer', cf = cfOf(m), flags = [], comes, sub = [];
      if (m.basis === 'volume' && isWhole(m.package)) {
        comes = 'Whole ' + m.package + 's';
        if (cf) sub.push(qty(cf) + ' cu ft each (' + qty(cf / 27) + ' yd)');
      } else if (m.basis === 'volume') {
        comes = 'By the yard'; if (f.unit) sub.push('Counted in ' + f.unit);
      } else if (m.basis === 'per_yard') {
        comes = 'Applied to every finished yard';
      } else {
        comes = 'By the pound';
        if (f.unit && !/^(lb|lbs|pound|pounds)$/i.test(f.unit.trim())) sub.push('Counted in ' + f.unit + (m.package_lbs != null ? ', ' + qty(m.package_lbs) + ' lb each' : ''));
        if (m.min_lbs != null) sub.push('Minimum ' + qty(m.min_lbs) + ' lb a batch');
      }
      if (mine) flags.push('Customer-supplied');
      if (held[f.id]) flags.push('Reserved for ' + held[f.id].slice().sort().join(', '));
      var row = { key: 'f:' + f.id, inv: m.inventory_id || '', name: (m.mix_name || '').trim() || f.name, stock: f.name, home: 'fertilizer', find: f.name,
                  sups: (m.supplier || '').trim() ? [{ id: m.supplier_id || null, name: m.supplier.trim() }] : [], comes: comes, comesSub: sub.join(' · '),
                  onHand: f.on_hand, unit: f.unit || '', counted: true, org: m.organic_class || '', cost: mine ? null : c.cost, free: mine,
                  per: m.basis === 'weight' ? 'lb' : m.basis === 'per_yard' ? 'yd of mix' : isWhole(m.package) ? m.package : 'yd',
                  check: !mine && !!c.needs_cost_check, apps: [], flags: flags, notes: f.notes || '', synthetic: m.organic_class === 'non_organic' };
      (m.basis === 'volume' ? bulk : adds).push(row);
    });
    bulk.concat(adds).forEach(function (r) { r.made = made[r.key] || null; });
    S.bulk = family(bulk); S.adds = family(adds);
  }

  /* Lines that share a recipe name are one ingredient: a heading line, then a line per package. */
  function family(list) {
    var by = {}, order = [];
    list.forEach(function (r) { var k = norm(r.name); if (!by[k]) { by[k] = []; order.push(k); } by[k].push(r); });
    return order.map(function (k) {
      var g = by[k].sort(function (a, b) { return a.stock.localeCompare(b.stock); });
      return { name: g[0].name, lines: g };
    }).sort(function (a, b) { return a.name.localeCompare(b.name); });
  }

  function shell() {
    view.innerHTML =
      '<div class="head"><h1>Mix Maker Ingredients</h1><span class="count" id="x-count"></span></div>' +
      '<p class="muted" style="margin:0 0 10px">Everything Mix Maker can put in a recipe, in the same two sections it uses. ' +
      'An ingredient stocked in more than one package or from more than one supplier is listed once, with a line for each.</p>' +
      '<div class="tools"><input type="search" id="x-q" placeholder="Search ingredient, supplier or ID" aria-label="Search Mix Maker ingredients">' +
      '<select id="x-f" aria-label="Filter"><option value="">Everything</option><option value="nocost">No cost yet</option><option value="check">Cost to check</option>' +
      '<option value="nosup">No supplier yet</option><option value="noid">No inventory ID yet</option><option value="made">Made from other products</option><option value="held">Reserved or customer-supplied</option><option value="std">Standard products (also sold)</option>' +
      '<option value="certified">Certified organic</option><option value="organic">Organic input</option><option value="non_organic">Non-organic / synthetic</option><option value="noorg">Not classified</option></select>' +
      '<button class="btn sm primary" id="x-add" type="button">Add an ingredient</button>' +
      '<span class="sp"></span><a class="btn sm" href="#x-bulk">Bulk Materials <b id="x-nb"></b></a><a class="btn sm" href="#x-adds" id="x-jump">Additives <b id="x-na"></b></a></div>' +
      sect('bulk', 'Bulk Materials', 'A share of the mix by volume. Loose materials come from Bulk Inventory; packaged ones (peat, perlite, coir) from Fertilizers.') +
      sect('adds', 'Additives', 'Dosed by the pound, or applied to every finished yard. All from Fertilizers.') +
      '<p class="muted" style="margin-top:14px;font-size:.84rem">A new ingredient: "Add an ingredient" at the top. One already in the Products tool: a loose bulk material, tick or untick "In Mix Maker" on Bulk Inventory · ' +
      'a packaged material or an additive, set or clear "How a mix uses it" on its line on Fertilizers. Costs, suppliers and package sizes are changed there too.</p>';
    $('#x-q').addEventListener('input', function (e) { S.q = e.target.value; rows(); });
    $('#x-f').addEventListener('change', function (e) { S.f = e.target.value; rows(); });
    $('#x-add').addEventListener('click', addDialog);
    /* in-page jumps, without changing the tab's address */
    view.addEventListener('click', function (e) {
      var j = e.target.closest('a[href^="#x-"]');
      if (j) { e.preventDefault(); var el = $(j.getAttribute('href')); if (el) el.scrollIntoView({ behavior: 'smooth', block: 'start' }); return; }
      var o = e.target.closest('[data-open]'); if (o) open(o.dataset.open, o.dataset.find);
    });
  }
  function sect(id, title, blurb) {
    return '<section class="mixsec" id="x-' + id + '"><div class="mixhead"><h2>' + title + '</h2><span class="count" id="x-c-' + id + '"></span><span class="muted">' + blurb + '</span></div>' +
      '<div class="scroll"><table><thead><tr><th>Ingredient</th><th title="Typed in on the Inventory IDs page">Inventory ID</th><th>Supplier</th><th>Goes into a mix</th><th class="n">On hand</th><th>Organic</th><th class="n">Cost</th><th>Notes</th><th></th></tr></thead>' +
      '<tbody id="x-rows-' + id + '"></tbody></table></div></section>';
  }

  function keep(r, q) {
    if (S.f === 'nocost' && (r.free || r.cost != null)) return false;
    if (S.f === 'check' && !r.check) return false;
    if (S.f === 'nosup' && r.sups.length) return false;
    if (S.f === 'noid' && r.inv) return false;
    if (S.f === 'made' && !r.made) return false;
    if (S.f === 'held' && !r.flags.length) return false;
    if (S.f === 'std' && !r.apps.length) return false;
    if ((S.f === 'certified' || S.f === 'organic' || S.f === 'non_organic') && r.org !== S.f) return false;
    if (S.f === 'noorg' && r.org) return false;
    return !q || norm([r.name, r.stock, r.notes, r.inv].concat(r.sups.map(function (x) { return x.name; }), r.flags).join(' ')).indexOf(q) !== -1;
  }
  function supCell(r) {
    var T = window.RexiusSupTag;
    if (!r.sups.length) return '<span class="muted">—</span>';
    return r.sups.map(function (x) { return T ? T.tag(x, { primary: x.primary && r.sups.length > 1 }) : esc(x.name); }).join('');
  }
  function orgCell(r) {
    if (!r.org) return '<span class="muted">Not classified</span>';
    return '<span class="tag' + (r.org === 'non_organic' ? ' warn' : ' ok') + '">' + esc(r.org === 'non_organic' && !r.loose ? 'Synthetic' : ORG[r.org]) + '</span>';
  }
  function costCell(r) {
    if (r.free) return '<span class="muted">No charge</span>';
    if (r.cost == null) return '<span class="tag bad">No cost</span>';
    return '<span class="mono">' + esc(money(r.cost)) + '</span><span class="sub">per ' + esc(r.per) + (r.check ? ' · <span class="warntext">check</span>' : '') + '</span>';
  }
  function handCell(r) {
    if (!r.counted) return '<span class="muted" title="Loose bulk materials are not counted">—</span>';
    if (r.onHand == null) return '<span class="muted">Not counted</span>';
    return '<span class="mono">' + esc(qty(r.onHand)) + '</span>' + (r.unit ? ' <span class="muted">' + esc(r.unit) + '</span>' : '');
  }
  function noteCell(r) {
    var bits = r.flags.map(function (f) { return '<span class="tag">' + esc(f) + '</span>'; });
    if (r.apps.length) bits.push('<span class="tag ok" title="A standard product: also sold through these apps">Standard</span> <span class="muted">' + esc(r.apps.join(', ')) + '</span>');
    if (r.made) bits.push('<span class="tag" title="Made from other products we receive">Processed</span> <span class="muted">from ' + esc(r.made.join(' + ')) + '</span>');
    if (r.notes) bits.push('<span>' + esc(r.notes) + '</span>');
    return bits.join('<br>') || '<span class="muted">—</span>';
  }
  function line(r, cls, label) {
    return '<tr' + (cls ? ' class="' + cls + '"' : '') + '><td class="name"><b>' + esc(label) + '</b>' + (!cls && norm(r.stock) !== norm(label) ? '<span class="sub">' + esc(r.stock) + '</span>' : '') + '</td><td>' + (r.inv ? '<span class="mono">' + esc(r.inv) + '</span>' : '<span class="muted">—</span>') + '</td><td>' + supCell(r) + '</td>' +
      '<td class="how"><span>' + esc(r.comes) + '</span>' + (r.comesSub ? '<span class="sub">' + esc(r.comesSub) + '</span>' : '') + '</td>' +
      '<td class="n">' + handCell(r) + '</td><td>' + orgCell(r) + '</td><td class="n">' + costCell(r) + '</td><td class="notes">' + noteCell(r) + '</td>' +
      '<td class="n go"><button type="button" class="btn sm" data-open="' + r.home + '" data-find="' + esc(r.find) + '" title="' + (r.home === 'bulk' ? 'Open on Bulk Inventory' : 'Open on Fertilizers') + '" aria-label="' + esc('Open ' + r.stock + ' on ' + (r.home === 'bulk' ? 'Bulk Inventory' : 'Fertilizers')) + '">' +
      'Open ›</button></td></tr>';
  }
  function draw(id, fams) {
    var q = norm(S.q), shown = 0, total = fams.length, html = '';
    fams.forEach(function (f) {
      var nameHit = q && norm(f.name).indexOf(q) !== -1;
      var ls = f.lines.filter(function (r) { return keep(r, nameHit ? '' : q); });
      if (!ls.length) return;
      shown++;
      if (f.lines.length === 1) { html += line(ls[0], '', f.name); return; }
      /* one ingredient, several packages or suppliers */
      var on = {}, any = false; f.lines.forEach(function (r) { if (r.onHand != null) { any = true; on[r.unit] = (on[r.unit] || 0) + Number(r.onHand); } });
      var nsup = {}; f.lines.forEach(function (r) { r.sups.forEach(function (x) { nsup[norm(x.name)] = 1; }); }); nsup = Object.keys(nsup).length;
      html += '<tr class="parent"><td class="name"><b>' + esc(f.name) + '</b><span class="sub">' + f.lines.length + ' lines' + (nsup > 1 ? ' · ' + nsup + ' suppliers' : '') + '</span></td>' +
        '<td></td><td><span class="muted" style="font-size:.78rem">see lines below</span></td><td>' + esc(f.lines[0].comes) + '</td>' +
        '<td class="n">' + (any ? Object.keys(on).map(function (u) { return '<span class="mono">' + esc(qty(on[u])) + '</span>' + (u ? ' <span class="muted">' + esc(u) + '</span>' : ''); }).join('<br>') : '<span class="muted">—</span>') + '</td>' +
        '<td></td><td></td><td></td><td></td></tr>' +
        ls.map(function (r) { return line(r, 'subrow', r.stock + (f.lines.some(function (x) { return x !== r && x.stock === r.stock; }) && r.unit ? ' | ' + r.unit : '')); }).join('');
    });
    $('#x-rows-' + id).innerHTML = html || '<tr><td colspan="9" class="empty">' + (total ? 'Nothing matches.' : 'Nothing set up yet.') + '</td></tr>';
    $('#x-c-' + id).textContent = shown === total ? total + ' ingredients' : shown + ' of ' + total;
    return shown;
  }
  function rows() {
    var b = draw('bulk', S.bulk), a = draw('adds', S.adds);
    $('#x-nb').textContent = b; $('#x-na').textContent = a;
    $('#x-count').textContent = (b + a) + ' of ' + (S.bulk.length + S.adds.length);
  }

  /* ---------- a new ingredient, from here ----------
     The same form Mix Maker has for something not on the list yet, saved by the same routine, so an
     ingredient made here and one made there are the same thing. It closes only by its buttons or Esc. */
  function closeModal() { modalRoot.innerHTML = ''; document.removeEventListener('keydown', escClose); }
  function escClose(e) { if (e.key === 'Escape') closeModal(); }
  function addDialog() {
    var opt = function (v, t) { return '<option value="' + esc(v) + '">' + esc(t) + '</option>'; };
    modalRoot.innerHTML = '<div class="scrim"><div class="modal" role="dialog" aria-modal="true" aria-label="New Mix Maker ingredient">' +
      '<h2>New Mix Maker ingredient</h2><p class="muted" style="margin:0">For something that is not in the Products tool yet. It is saved to Fertilizers, in the group "Added in Mix Maker", and Mix Maker can use it straight away. Fill in what you know; the rest can be finished on its line there.</p>' +
      '<div class="form">' +
      '<label class="field full">Name<input id="ci-name" maxlength="160" autocomplete="off"></label>' +
      '<label class="field full">How a mix uses it<select id="ci-kind">' + opt('lb', 'Additive, dosed by the pound') + opt('cf', 'Packaged material, whole packages by volume (peat, perlite)') +
        opt('loose', 'Loose material, any amount by the yard') + opt('yd', 'Applied per finished yard (wetting agent)') + '</select></label>' +
      '<label class="field">Supplier<input id="ci-sup" maxlength="80" list="ci-sups" autocomplete="off"><datalist id="ci-sups">' + S.sups.map(function (x) { return '<option value="' + esc(x) + '">'; }).join('') + '</datalist></label>' +
      '<label class="field"><span>Supplier contact <small>only for a new supplier</small></span><input id="ci-supnote" maxlength="300" placeholder="Rep, phone, email, website" autocomplete="off"></label>' +
      '<label class="field">Counted in<input id="ci-unit" maxlength="20" list="ci-units" placeholder="bags, totes, bales" autocomplete="off"><datalist id="ci-units"><option value="bags"><option value="totes"><option value="bales"><option value="pallets"><option value="lbs"><option value="yards"><option value="gal"></datalist></label>' +
      '<label class="field" id="ci-sizebox"><span id="ci-sizelabel">Package size</span><input id="ci-size" inputmode="decimal" autocomplete="off"></label>' +
      '<label class="chk" id="ci-wholebox" style="grid-column:1/-1"><input type="checkbox" id="ci-whole" checked> Use whole packages only in a mix</label>' +
      '<label class="field">Bought by<select id="ci-owner">' + opt('rexius', 'Rexius') + opt('customer', 'The customer (adds no cost)') + '</select></label>' +
      '<label class="field">Only for this customer<select id="ci-cust">' + opt('', 'Any customer') + S.custs.map(function (c) { return opt(c.id, c.name); }).join('') + '</select></label>' +
      '<label class="field">Organic<select id="ci-org">' + opt('', 'Not classified') + opt('certified', 'Certified organic') + opt('organic', 'Organic input') + opt('non_organic', 'Synthetic (non-organic)') + '</select></label>' +
      '<label class="field" id="ci-costbox"><span id="ci-costlabel">Cost</span><input id="ci-cost" inputmode="decimal" placeholder="0.00" autocomplete="off"></label>' +
      '<label class="field full">Notes<input id="ci-notes" maxlength="500" placeholder="What it is for" autocomplete="off"></label>' +
      '</div><div class="hint" id="ci-hint" role="alert"></div>' +
      '<div class="actions"><span class="sp" style="flex:1"></span><button class="btn" id="ci-cancel" type="button">Cancel</button><button class="btn primary" id="ci-save" type="button">Add ingredient</button></div>' +
      '</div></div>';
    document.addEventListener('keydown', escClose);
    var m = $('.modal', modalRoot), g = function (id) { return $('#' + id, m); }, hint = g('ci-hint');
    var num = function (t) { var v = Number(String(t).replace(/[$,\s]/g, '')); return String(t).trim() === '' || !isFinite(v) ? NaN : v; };
    function shape() {
      var k = g('ci-kind').value, unit = g('ci-unit').value.trim().toLowerCase().replace(/s$/, '') || 'package';
      g('ci-sizebox').style.display = k === 'lb' || k === 'cf' ? '' : 'none';
      g('ci-wholebox').style.display = k === 'lb' ? '' : 'none';
      g('ci-sizelabel').textContent = k === 'cf' ? 'Cubic feet in one ' + unit : 'Pounds in one ' + unit;
      g('ci-costbox').style.display = g('ci-owner').value === 'customer' ? 'none' : '';
      g('ci-costlabel').textContent = 'Cost per ' + (k === 'lb' ? 'lb' : k === 'cf' ? unit : k === 'loose' ? 'yard' : 'yard of mix') + ' (optional)';
    }
    ['ci-kind', 'ci-owner'].forEach(function (id) { g(id).addEventListener('change', shape); }); g('ci-unit').addEventListener('input', shape); shape();
    g('ci-cancel').addEventListener('click', closeModal); g('ci-name').focus();
    g('ci-save').addEventListener('click', async function () {
      var k = g('ci-kind').value, name = g('ci-name').value.trim(), sizeT = g('ci-size').value.trim(), costT = g('ci-cost').value.trim(), btn = this;
      if (!name) { hint.textContent = 'Give the ingredient a name.'; g('ci-name').focus(); return; }
      if (k === 'cf' && !(num(sizeT) > 0)) { hint.textContent = 'Enter the cubic feet in one package.'; g('ci-size').focus(); return; }
      if (k === 'lb' && sizeT !== '' && !(num(sizeT) > 0)) { hint.textContent = 'Package size has to be a number of pounds, or blank.'; g('ci-size').focus(); return; }
      if (costT !== '' && !(num(costT) >= 0)) { hint.textContent = 'Cost has to be a number, or blank.'; g('ci-cost').focus(); return; }
      btn.disabled = true; hint.textContent = '';
      var r = await R.client.schema('mixmaker').rpc('add_ingredient', { p: { name: name, kind: k, supplier: g('ci-sup').value.trim(), supplier_note: g('ci-supnote').value.trim(), unit: g('ci-unit').value.trim(),
        size: k === 'lb' || k === 'cf' ? String(num(sizeT)) : '', whole: g('ci-whole').checked, owner: g('ci-owner').value, customer_id: g('ci-cust').value, organic: g('ci-org').value,
        cost: g('ci-owner').value === 'customer' || costT === '' ? '' : String(num(costT)), notes: g('ci-notes').value.trim() } });
      if (r.error) { btn.disabled = false; hint.textContent = R.friendly(r.error); return; }
      closeModal();
      S.q = name; var box = $('#x-q'); if (box) box.value = name;                /* show the new line */
      try { await load(); rows(); toast('Added. Mix Maker can use ' + name + ' now.'); }
      catch (err) { toast('Added, but the list would not reload: ' + R.friendly(err)); }
      if (window.RexiusFert && window.RexiusFert.reload) window.RexiusFert.reload();   /* the Fertilizers tab shows it too */
    });
  }

  /* Go to the line's own tab with it already searched for. */
  function open(tab, find) {
    location.hash = '#' + tab;
    var id = tab === 'bulk' ? '#b-q' : '#f-q', tries = 0;
    (function wait() {
      var box = $(id);
      if (box) { box.value = find; box.dispatchEvent(new Event('input', { bubbles: true })); window.scrollTo(0, 0); }
      else if (++tries < 40) setTimeout(wait, 100);
    })();
  }

  window.RexiusMixing = { show: show };
  /* the tab switcher may have run before this file was read */
  if (location.hash === '#mix') setTimeout(function () { if (!view.hidden && !S.loaded) show(); }, 300);
})();
