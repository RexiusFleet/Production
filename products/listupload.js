/* Rexius Products — upload (and download) the whole list as a spreadsheet.
   One sheet layout does three jobs: it is the list the team edits in a spreadsheet,
   the sheet a count is written on, and the file that is uploaded here.
     (Fertilizer lines may share a product name; Counted in and Supplier tell them apart.)
     Fertilizers:  Current name in the tool | Product name | Group | Supplier | Counted in |
                   Minimum for a mix | Minimum unit | Paid for by | Cost | Incoming cost |
                   Name in a recipe | Organic class | Active | Last count | New count | Package size | Makes (cu ft) | Customer specific | Notes
     Bulk:         Current name in the tool | Product name | Category | Supplier | Cost per yard |
                   Counted in | Minimum for a mix | Minimum unit | Lbs per yard | Organic class | In Mix Maker | Active
   Rules: a row is matched by "Current name in the tool" (or, when that is blank, by
   Product name); no match and no current name = a new item. Only the columns the file has
   are touched. Nothing is saved until the preview is approved. A supplier name is tied to
   its profile on the Suppliers tab; a name with no profile gets a bare one to fill in.
   Items that are not on the sheet are left alone. */
(function () {
  'use strict';
  var R = window.RexiusCore;
  if (!R || R.problem) return;
  var $ = function (s, el) { return (el || document).querySelector(s); };
  var esc = R.esc, core = R.client.schema('core'), modalRoot = $('#modalRoot');
  var ORG = { certified: 'Certified organic', organic: 'Organic input', non_organic: 'Non-organic' };
  var UNIT = { cf: 'cu ft', lb: 'lb', yd: 'per yard', loose: 'loose yd' };
  var COLS = {
    fert: [['cur', 'Current name in the tool'], ['name', 'Product name'], ['grp', 'Group'], ['supplier', 'Supplier'], ['unit', 'Counted in'],
           ['minQty', 'Minimum for a mix'], ['minUnit', 'Minimum unit'], ['owner', 'Paid for by'], ['cost', 'Cost'], ['next', 'Incoming cost'],
           ['mix_name', 'Name in a recipe'], ['org', 'Organic class'], ['active', 'Active'], ['last', 'Last count'], ['count', 'New count'], ['pkg', 'Package size'], ['yield', 'Makes (cu ft)'], ['cust', 'Customer specific'], ['notes', 'Notes']],
    bulk: [['cur', 'Current name in the tool'], ['name', 'Product name'], ['category', 'Category'], ['supplier', 'Supplier'], ['unit', 'Counted in'],
           ['minQty', 'Minimum for a mix'], ['minUnit', 'Minimum unit'], ['cost', 'Cost per yard'],
           ['lbs', 'Lbs per yard'], ['org', 'Organic class'], ['mix', 'In Mix Maker'], ['active', 'Active']]
  };
  /* the columns only one of the two lists has: how a sheet is told apart */
  var SIGN = { fert: ['owner', 'count', 'next', 'grp', 'mix_name', 'last'], bulk: ['lbs', 'mix', 'category'] };
  var WORD = { fert: 'fertilizer', bulk: 'bulk material' }, TAB = { fert: 'Fertilizers', bulk: 'Bulk Inventory' };

  function norm(s) { return String(s == null ? '' : s).toLowerCase().replace(/[™®©]/g, '').replace(/[^a-z0-9]+/g, ' ').trim(); }
  function txt(v) { return String(v == null ? '' : v).replace(/\s+/g, ' ').trim(); }
  /* "$0.40 / lb", "1,250", "60 cu ft" -> the number in front; NaN when there isn't one. */
  function num(v) {
    var m = /^\$?\s*(\d*\.?\d+)/.exec(txt(v).replace(/,/g, ''));
    return m ? parseFloat(m[1]) : NaN;
  }
  function r4(v) { return Math.round(v * 10000) / 10000; }
  function must(r) { if (r.error) throw r.error; return r.data; }
  function toast(msg) {
    var t = document.createElement('div'); t.className = 'toast'; t.setAttribute('role', 'status'); t.textContent = msg;
    document.body.appendChild(t); setTimeout(function () { t.remove(); }, 4200);
  }
  function yn(v) { var k = norm(v); return k === '' ? undefined : /^(y|yes|true|1|x|active)$/.test(k) ? true : /^(n|no|false|0|inactive)$/.test(k) ? false : null; }
  function orgOf(v) { var k = norm(v); return k === '' ? '' : /certified/.test(k) ? 'certified' : /^non|not/.test(k) ? 'non_organic' : /organic/.test(k) ? 'organic' : null; }
  function unitOf(v) { var k = norm(v); return k === '' ? '' : /loose/.test(k) ? 'loose' : /^(cf|cu ft|cubic f|cu foot)/.test(k) ? 'cf' : /^(lb|lbs|pound)/.test(k) ? 'lb' : /yard|^yd/.test(k) ? 'yd' : null; }
  function packWord(unit) {
    var u = txt(unit).toLowerCase(), known = { bags: 'bag', totes: 'tote', bales: 'bale', jumbos: 'jumbo bale', pallets: 'pallet', boxes: 'box', sacks: 'sack' };
    if (known[u]) return known[u];
    if (!u || /^(lb|lbs|pound|pounds)$/.test(u)) return 'package';
    return (u.length > 3 && /s$/.test(u) ? u.slice(0, -1) : u).slice(0, 20);
  }
  function minText(u, q) { return u === 'loose' ? 'Any amount, by the yard' : u === 'cf' ? q + ' cu ft a package' : u === 'lb' ? (q == null ? 'By the lb, any amount' : 'By the lb, ' + q + ' lb steps') : u === 'yd' ? 'Per finished yard' : ''; }
  function today() { var d = new Date(); return d.getFullYear() + '-' + ('0' + (d.getMonth() + 1)).slice(-2) + '-' + ('0' + d.getDate()).slice(-2); }
  function show(v) { return v === '' || v == null ? '—' : v === true ? 'Yes' : v === false ? 'No' : String(v); }

  function openModal(html) {
    modalRoot.innerHTML = '<div class="scrim"><div class="modal wide" role="dialog" aria-modal="true">' + html + '</div></div>';
    document.addEventListener('keydown', escClose);
    return $('.modal', modalRoot);
  }
  function escClose(e) { if (e.key === 'Escape') closeModal(); }
  function closeModal() { modalRoot.innerHTML = ''; document.removeEventListener('keydown', escClose); }

  /* ================= what the tool has now ================= */
  async function loadNow(kind) {
    var N = { kind: kind, canCost: false, sups: [], rows: [] }, res, see;
    if (kind === 'fert') {
      res = await Promise.all([core.from('fert_items').select('*'), core.from('fert_costs').select('*'), core.from('suppliers').select('id,name,active'),
                               core.rpc('fert_inventory'), core.rpc('can_see_costs'), core.from('fert_reserved').select('*'), R.client.schema('mixmaker').from('customers').select('id,name')]);
      N.custs = res[6].error ? [] : res[6].data || [];
      var held = {}; (res[5].error ? [] : res[5].data || []).forEach(function (h) { (held[h.item_id] = held[h.item_id] || []).push(h.customer_id); });
      see = !res[4].error && res[4].data === true && !res[1].error;
      var cost = {}, inv = {};
      (see ? res[1].data : []).forEach(function (c) { cost[c.item_id] = c; });
      (res[3].error ? [] : res[3].data || []).forEach(function (i) { inv[i.id] = i; });
      N.sups = res[2].error ? [] : res[2].data; N.canCost = see;
      N.rows = must(res[0]).map(function (i) {
        var b = i.basis || '', c = cost[i.id] || {}, cf = i.package_cf != null ? Number(i.package_cf) : i.yards_per_package != null ? Math.round(Number(i.yards_per_package) * 2700) / 100 : null;
        return { id: i.id, raw: i, name: i.name, grp: i.grp || '', supplier: supName(N, i.supplier_id) || i.supplier || '', supIds: i.supplier_id ? [i.supplier_id] : [],
                 unit: i.unit || '', pkg: i.package_lbs == null ? null : Number(i.package_lbs), packed: i.packed_cf == null ? null : Number(i.packed_cf), yield: i.yield_cf == null ? null : Number(i.yield_cf), notes: i.notes || '',
                 custIds: (held[i.id] || []).slice().sort(), cust: (held[i.id] || []).map(function (c) { var x = N.custs.find(function (y) { return y.id === c; }); return x ? x.name : ''; }).filter(Boolean).sort().join('; '),
                 minUnit: b === 'volume' ? (i.package === 'yard' ? 'loose' : 'cf') : b === 'weight' ? 'lb' : b === 'per_yard' ? 'yd' : '',
                 minQty: b === 'volume' && i.package === 'yard' ? null : b === 'volume' ? cf : b === 'weight' && i.min_lbs != null ? Number(i.min_lbs) : null,
                 owner: i.owner || 'rexius', cost: c.cost == null ? null : Number(c.cost), next: c.next_cost == null ? null : Number(c.next_cost),
                 mix_name: i.mix_name || '', org: i.organic_class || '', active: i.active !== false,
                 last: inv[i.id] && inv[i.id].on_hand != null ? Number(inv[i.id].on_hand) : null };
      });
    } else {
      res = await Promise.all([core.from('products').select('*'), core.from('bulk_inventory').select('*'), core.from('product_suppliers').select('*'),
                               core.from('suppliers').select('id,name,active')]);
      see = !res[1].error;
      var bi = {}, links = {};
      (see ? res[1].data : []).forEach(function (b) { bi[b.product_id] = b; });
      (res[2].error ? [] : res[2].data).forEach(function (l) { (links[l.product_id] = links[l.product_id] || []).push(l); });
      N.sups = res[3].error ? [] : res[3].data; N.canCost = see;
      N.rows = must(res[0]).map(function (p) {
        var b = bi[p.id] || {}, l = (links[p.id] || []).sort(function (x, y) { return (y.is_primary ? 1 : 0) - (x.is_primary ? 1 : 0) || supName(N, x.supplier_id).localeCompare(supName(N, y.supplier_id)); });
        return { id: p.id, raw: p, name: p.name, category: p.category || '', supIds: l.map(function (x) { return x.supplier_id; }),
                 supplier: l.map(function (x) { return supName(N, x.supplier_id); }).filter(Boolean).join('; '),
                 unit: b.unit || '', minUnit: b.min_qty == null ? '' : b.min_unit === 'cf' ? 'cf' : 'yd', minQty: b.min_qty == null ? null : Number(b.min_qty),
                 cost: b.cost_per_yard == null ? null : Number(b.cost_per_yard), lbs: p.lbs_per_yard == null ? null : Number(p.lbs_per_yard),
                 org: b.organic_class || '', mix: !!b.in_mixes, active: p.active !== false };
      });
    }
    N.rows.sort(function (a, b) { return (a.grp || a.category || '').localeCompare(b.grp || b.category || '') || a.name.localeCompare(b.name); });
    return N;
  }
  function supName(N, id) { var s = N.sups.find(function (x) { return x.id === id; }); return s ? s.name : ''; }
  /* A typed supplier name -> the Suppliers-tab profile it means. Exact name first; then a
     short name that one profile starts with ("Premier" -> "Premier Tech Horticulture"). */
  function findSup(N, typed) {
    var k = norm(typed); if (!k) return null;
    var hit = N.sups.find(function (x) { return norm(x.name) === k; });
    if (hit) return hit;
    if (k.length < 4) return null;
    var near = N.sups.filter(function (x) { var n = norm(x.name); return n.indexOf(k + ' ') === 0 || k.indexOf(n + ' ') === 0; });
    return near.length === 1 ? near[0] : null;
  }

  /* ================= read the file ================= */
  function findHeader(grid, kind) {
    for (var r = 0; r < Math.min(grid.length, 15); r++) {
      var map = {}, row = grid[r] || [];
      for (var c = 0; c < row.length; c++) {
        var k = norm(row[c]); if (!k) continue;
        var best = null;
        COLS[kind].forEach(function (col) {
          var want = norm(col[1]);
          if ((k === want || k.indexOf(want + ' ') === 0) && (!best || want.length > norm(best[1]).length)) best = col;
        });
        if (best && map[best[0]] == null) map[best[0]] = c;
      }
      var other = kind === 'fert' ? 'bulk' : 'fert', theirs = COLS[other].filter(function (c) { return SIGN[other].indexOf(c[0]) !== -1; }).map(function (c) { return norm(c[1]); });
      if (row.some(function (v) { return theirs.indexOf(norm(v)) !== -1; })) continue;      /* that is the other list */
      if (map.name != null && SIGN[kind].some(function (s) { return map[s] != null; })) return { at: r, map: map };
    }
    return null;
  }
  async function readFile(f, kind) {
    var io = window.RexiusProductsIO, sheets;
    if (!io) throw new Error('The spreadsheet reader did not load. Reload the page and try again.');
    if (f.size > 5 * 1024 * 1024) throw new Error('That file is over 5 MB.');
    if (/\.xls$/i.test(f.name)) throw new Error('Old .xls files aren\'t supported. Save as .xlsx or .csv.');
    sheets = /\.xlsx$/i.test(f.name) ? await io.readXlsxAll(await f.arrayBuffer()) : [{ name: '', rows: io.parseDelimited(await f.text()) }];
    return pick(sheets, kind);
  }
  function pick(sheets, kind) {
    var other = kind === 'fert' ? 'bulk' : 'fert', k, h;
    for (k = 0; k < sheets.length; k++) { h = findHeader(sheets[k].rows, kind); if (h) return { sheet: sheets[k].name, grid: sheets[k].rows, head: h }; }
    for (k = 0; k < sheets.length; k++) if (findHeader(sheets[k].rows, other))
      throw new Error('That file has the ' + WORD[other] + ' list, not the ' + WORD[kind] + ' list. Upload it from the ' + TAB[other] + ' tab.');
    throw new Error('Couldn\'t find the list in that file. It needs a header row with "Product name" and the other column names from the downloaded list.');
  }

  /* ================= work out what would change ================= */
  function plan(N, got) {
    var kind = N.kind, map = got.head.map, has = function (k) { return map[k] != null; }, byName = {}, used = {}, newSups = {}, P = { rows: [], sups: [], skipped: [], counts: 0 };
    N.rows.forEach(function (r) { (byName[norm(r.name)] = byName[norm(r.name)] || []).push(r); });
    /* Fertilizer lines may share a product name; Counted in and Supplier then say which line a row means. */
    function supIs(r, typed) {
      var k = norm(typed), s = findSup(N, typed);
      return k ? norm(r.supplier) === k || norm(r.raw.supplier) === k || (!!s && r.supIds.indexOf(s.id) !== -1) : !r.supplier;
    }
    function match(cur, name, unit, sup) {
      var all = byName[norm(cur || name)] || [], list = all.filter(function (r) { return !used[r.id]; });
      if (!all.length) return { none: true };
      if (!list.length) return { twice: used[all[0].id] };
      if (kind === 'bulk') return { item: list[0] };
      var u = function (r) { return !has('unit') || norm(r.unit) === norm(unit); }, sp = function (r) { return !has('supplier') || supIs(r, sup); };
      var both = list.filter(function (r) { return u(r) && sp(r); }), byU = list.filter(u), byS = list.filter(sp);
      if (!cur) return both.length === 1 ? { item: both[0] } : { none: true };          /* no current name: only an exact line, otherwise it is new */
      if (list.length === 1 && all.length === 1) return { item: list[0] };
      return both.length === 1 ? { item: both[0] } : byU.length === 1 ? { item: byU[0] } : byS.length === 1 ? { item: byS[0] } : list.length === 1 ? { item: list[0] } : { unclear: all.length };
    }
    var costCols = N.canCost;
    for (var g = got.head.at + 1; g < got.grid.length; g++) {
      var line = got.grid[g] || [], cell = function (k) { return has(k) ? txt(line[map[k]]) : ''; };
      var cur = cell('cur'), name = cell('name');
      if (!cur && !name) continue;
      var row = { line: g + 1, label: name || cur, changes: [], set: {}, problem: '' };
      var hit = match(cur, name, cell('unit'), cell('supplier')), it = hit.item || null;
      if (kind === 'fert' && (byName[norm(cur || name)] || []).length > (it && !hit.unclear ? 1 : 0)) row.label += [''].concat([cell('unit'), cell('supplier')].filter(Boolean)).join(' | ');
      if (cur && hit.none) { row.problem = 'The tool has nothing called "' + cur + '". Fix the current name, or clear that cell to add this as a new item.'; P.rows.push(row); continue; }
      if (hit.unclear) { row.problem = hit.unclear + ' lines are called "' + cur + '". Counted in and Supplier have to match one of them so the tool knows which line this is.'; P.rows.push(row); continue; }
      if (hit.twice && (cur || kind === 'bulk')) { row.problem = 'This item is on the sheet twice (also on row ' + hit.twice + ').'; P.rows.push(row); continue; }
      row.item = it; row.isNew = !it;
      if (it) used[it.id] = g + 1;
      var was = it || { name: '', grp: '', category: '', supplier: '', supIds: [], unit: '', minUnit: '', minQty: null, owner: 'rexius', cost: null, next: null, mix_name: '', org: '', active: true, lbs: null, mix: false, notes: '', custIds: [], cust: '', packed: null, yield: null, pkg: null };
      var want = {}, bad = function (m) { if (!row.problem) row.problem = m; };
      function put(k, label, v, from) {
        if (v === (from === undefined ? was[k] : from)) return;
        want[k] = v; row.changes.push({ label: label, from: show(from === undefined ? was[k] : from), to: show(v) });
      }
      function money(k, label) {
        if (!has(k) || !costCols) return;
        var t = cell(k), v = t === '' || /^no cost$/i.test(t) ? null : r4(num(t));
        if (v !== null && !(v >= 0)) return bad(label + ' has to be a number.');
        put(k, label, v);
      }
      if (name && name !== was.name) put('name', 'Name', name);
      if (!name && !it) bad('A new item needs a product name.');
      if (has('active')) { var a = yn(cell('active')); if (a === null) bad('Active has to be Yes or No.'); else if (a !== undefined) put('active', 'Active', a); }
      if (has('supplier')) supplier(cell('supplier'));
      if (has('org')) { var o = orgOf(cell('org')); if (o === null) bad('Organic class has to be Certified organic, Organic input or Non-organic.'); else put('org', 'Organic class', o ? ORG[o] : '', was.org ? ORG[was.org] : ''), o !== was.org && (want.org = o); }
      if (kind === 'fert') {
        if (has('grp')) put('grp', 'Group', cell('grp'));
        if (has('unit')) put('unit', 'Counted in', cell('unit'));
        if (has('mix_name')) put('mix_name', 'Name in a recipe', cell('mix_name'));
        if (has('notes')) put('notes', 'Notes', cell('notes'));
        if (has('yield')) { var yt = cell('yield'), yv = yt === '' ? null : Math.round(num(yt) * 100) / 100; if (yv !== null && !(yv > 0)) bad('Makes (cu ft) has to be a number, or blank.'); else if (yv !== (was.yield == null ? null : was.yield)) { want.yield = yv; row.changes.push({ label: 'Makes', from: was.yield == null ? '—' : was.yield + ' cu ft', to: yv === null ? '—' : yv + ' cu ft' }); } }
        if (has('cust')) {                              /* held for these Mix Maker customers only */
          var cn = cell('cust').split(/\s*;\s*/).map(txt).filter(Boolean), cids = [], lost = '';
          cn.forEach(function (nm) { var c = (N.custs || []).find(function (y) { return norm(y.name) === norm(nm); }); if (c) { if (cids.indexOf(c.id) === -1) cids.push(c.id); } else lost = nm; });
          if (lost) bad('Mix Maker has no customer called "' + lost + '". Add the customer there first.');
          else if (cids.slice().sort().join() !== (was.custIds || []).join()) { want.custIds = cids; row.changes.push({ label: 'Can be used by', from: was.cust || 'Any customer', to: cn.join('; ') || 'Any customer' }); }
        }
        if (has('pkg')) {                               /* "50 lb bags", "2000 lb totes": pounds in one package. A volume ("4 cu ft bags") is Minimum for a mix, not this. */
          var pt = cell('pkg'), volume = /cu\.? ?ft|cubic|\bcf\b|\byds?\b|yard/i.test(pt) && !/\blbs?\b|pound/i.test(pt);
          if (volume) {                                 /* the size it is bought at: "55 cu ft", "2 yd" */
            var pk = Math.round(num(pt) * (/\byds?\b|yard/i.test(pt) && !/cu\.? ?ft|cubic f|\bcf\b/i.test(pt) ? 27 : 1) * 100) / 100;
            if (!(pk > 0)) bad('Package size has to start with a number, like "55 cu ft".');
            else if (pk !== was.packed && !(was.packed == null && pk === was.minQty)) { want.packed = pk; row.changes.push({ label: 'Packed size', from: was.packed == null ? '—' : was.packed + ' cu ft', to: pk + ' cu ft' }); }
          } else {
            var pv = pt === '' ? null : Math.round(num(pt) * 100) / 100;
            if (pv !== null && !(pv > 0 && pv <= 10000)) bad('Package size has to start with a number of pounds, like "50 lb bags".');
            else if (pv !== (was.pkg == null ? null : was.pkg)) { want.pkg = pv; row.changes.push({ label: 'Pounds in one package', from: was.pkg == null ? '—' : was.pkg + ' lb', to: pv === null ? '—' : pv + ' lb' }); }
          }
        }
        if (has('owner')) { var ow = norm(cell('owner')); if (ow && !/^(rexius|customer)/.test(ow)) bad('Paid for by has to be Rexius or Customer.'); else if (ow) { var nw = /^customer/.test(ow) ? 'customer' : 'rexius'; if (nw !== was.owner) { want.owner = nw; row.changes.push({ label: 'Paid for by', from: was.owner === 'customer' ? 'Customer' : 'Rexius', to: nw === 'customer' ? 'Customer' : 'Rexius' }); } } }
        if (has('minUnit')) {
          var u = unitOf(cell('minUnit')), qt = has('minQty') ? cell('minQty') : (was.minQty == null ? '' : String(was.minQty)), q = qt === '' ? null : num(qt);
          if (q !== null && !isNaN(q)) q = Math.round(q * 100) / 100;
          var unitWord = packWord(want.unit != null ? want.unit : was.unit);
          if (u === null) bad('Minimum unit has to be cu ft, lb or per yard (or blank when it isn\'t used in mixes).');
          else if (u === 'loose') { if (was.minUnit !== 'loose') { want.minUnit = 'loose'; want.minQty = 27; row.changes.push({ label: 'Minimum for a mix', from: minText(was.minUnit, was.minQty) || 'Not used in mixes', to: minText('loose') }); } }
          else if (u === 'cf' && !(q > 0 && q < 1000)) bad('Minimum for a mix: enter how many cubic feet are in one ' + unitWord + '.');
          else if (u === 'lb' && q !== null && !(q > 0 && q <= 5000)) bad('Minimum for a mix has to be a number of pounds, or blank for any amount.');
          else {
            if (u !== 'cf' && u !== 'lb') q = null;
            var wasMin = minText(was.minUnit, was.minQty), nowMin = minText(u, q);
            if (wasMin !== nowMin) { want.minUnit = u; want.minQty = q; row.changes.push({ label: 'Minimum for a mix', from: wasMin || 'Not used in mixes', to: nowMin || 'Not used in mixes' }); }
          }
        }
        money('cost', 'Cost'); money('next', 'Incoming cost');
        if (!(want.minUnit !== undefined ? want.minUnit : was.minUnit) && want.org !== undefined) {      /* organic class only matters for a mix ingredient */
          delete want.org; row.changes = row.changes.filter(function (c) { return c.label !== 'Organic class'; });
        }
        if (has('count') && cell('count') !== '') {
          var n = num(cell('count'));
          if (!(n >= 0 && n < 10000000)) bad('New count has to be a number, zero or more.'); else { row.count = Math.round(n * 100) / 100; P.counts++; }
        }
      } else {
        if (has('category')) put('category', 'Category', cell('category'));
        if (has('unit') && costCols) put('unit', 'Counted in', cell('unit'));
        if (has('minQty') && costCols) {                 /* the smallest amount a batch takes: yards unless the sheet says cu ft */
          var bt = cell('minQty'), bq = bt === '' ? null : Math.round(num(bt) * 10000) / 10000, bu = has('minUnit') ? unitOf(cell('minUnit')) : (was.minUnit || 'yd');
          if (bq !== null && !(bq > 0 && bq < 1000)) bad('Minimum for a mix has to be a number, or blank for any amount.');
          else if (bq !== null && bu !== 'yd' && bu !== 'cf' && bu !== '') bad('Minimum unit has to be yd or cu ft.');
          else {
            bu = bq === null ? '' : bu || 'yd';
            var wasB = was.minQty == null ? '' : was.minQty + (was.minUnit === 'cf' ? ' cu ft' : ' yd'), nowB = bq === null ? '' : bq + (bu === 'cf' ? ' cu ft' : ' yd');
            if (wasB !== nowB) { want.minUnit = bu; want.minQty = bq; row.changes.push({ label: 'Minimum for a mix', from: wasB || 'Any amount', to: nowB || 'Any amount' }); }
          }
        }
        money('cost', 'Cost per yard');
        if (has('lbs')) { var lt = cell('lbs'), lv = lt === '' ? null : num(lt); if (lv !== null && !(lv > 0 && lv < 10000)) bad('Lbs per yard must be between 1 and 9,999.'); else put('lbs', 'Lbs per yard', lv); }
        if (has('mix') && costCols) { var mx = yn(cell('mix')); if (mx === null) bad('In Mix Maker has to be Yes or No.'); else if (mx !== undefined) put('mix', 'In Mix Maker', mx); }
        if (!costCols) { delete want.org; row.changes = row.changes.filter(function (c) { return c.label !== 'Organic class'; }); }
      }
      row.set = want; P.rows.push(row);

      function supplier(typed) {
        var parts = (kind === 'bulk' ? typed.split(/\s*;\s*/) : [typed]).map(txt).filter(Boolean), ids = [], names = [], fresh = [];
        parts.forEach(function (t) {
          var s = findSup(N, t);
          if (s) { if (ids.indexOf(s.id) === -1) { ids.push(s.id); names.push(s.name); } }
          else { var key = norm(t); if (!newSups[key]) newSups[key] = t; if (fresh.indexOf(key) === -1) { fresh.push(key); names.push(newSups[key]); } }
        });
        if (!fresh.length && ids.join() === was.supIds.join() && (ids.length || !was.supplier)) return;      /* already tied to the same profile(s) */
        want.supIds = ids; want.supNew = fresh; want.supText = names.join('; ');
        row.changes.push({ label: 'Supplier', from: show(was.supplier), to: show(names.join('; ')) + (fresh.length ? ' (new profile)' : '') });
      }
    }
    /* two lines can't end up the same: for fertilizer that is name + counted in + supplier */
    function keyOf(nm, unit, sup) { return kind === 'fert' ? norm(nm) + '|' + norm(unit) + '|' + norm(sup) : norm(nm); }
    function rowKey(x) {
      var i = x.item;
      return keyOf(x.set.name != null ? x.set.name : i ? i.name : '', x.set.unit != null ? x.set.unit : i ? i.unit : '', x.set.supText !== undefined ? x.set.supText : i ? i.raw.supplier || '' : '');
    }
    var owners = {};
    N.rows.forEach(function (r) {
      var x = P.rows.find(function (y) { return y.item === r && !y.problem; }), k = x ? rowKey(x) : keyOf(r.name, r.unit, r.raw.supplier || '');
      (owners[k] = owners[k] || []).push(x || null);
    });
    P.rows.forEach(function (x) { if (x.isNew && !x.problem) { var k = rowKey(x); (owners[k] = owners[k] || []).push(x); } });
    Object.keys(owners).forEach(function (k) {
      if (owners[k].length < 2) return;
      var moved = owners[k].filter(function (x) { return x && (x.isNew || k !== keyOf(x.item.name, x.item.unit, x.item.raw.supplier || '')); })
        .sort(function (a, b) { return (a.isNew ? 1 : 0) - (b.isNew ? 1 : 0) || a.line - b.line; });
      if (moved.length === owners[k].length) moved.shift();      /* nobody held it before: the first row to ask gets it */
      moved.forEach(function (x) {
        if (x) x.problem = kind === 'fert' ? 'Another line already has this name, counted in and supplier. Change one of the three.' : 'Another product already has this name.';
      });
    });
    var live = {};
    P.rows.forEach(function (x) { if (!x.problem && x.set.supNew) x.set.supNew.forEach(function (k) { live[k] = 1; }); });
    P.sups = Object.keys(live).map(function (k) { return newSups[k]; }).sort();
    P.good = P.rows.filter(function (x) { return !x.problem; });
    P.add = P.good.filter(function (x) { return x.isNew; });
    P.change = P.good.filter(function (x) { return !x.isNew && x.changes.length; });
    P.same = P.good.length - P.add.length - P.change.length;
    P.bad = P.rows.filter(function (x) { return x.problem; });
    P.countRows = P.good.filter(function (x) { return x.count != null; });
    P.left = N.rows.filter(function (r) { return !P.rows.some(function (x) { return x.item === r; }); }).length;
    P.costSkipped = !N.canCost && (map.cost != null || map.next != null);
    return P;
  }

  /* ================= save ================= */
  async function apply(N, P, countDate) {
    var kind = N.kind, supId = {}, done = 0, k;
    for (k = 0; k < P.sups.length; k++) {
      var r = await core.from('suppliers').insert({ name: P.sups[k] }).select('id').single();
      if (r.error) {
        var again = must(await core.from('suppliers').select('id,name'));
        var hit = again.find(function (x) { return norm(x.name) === norm(P.sups[k]); });
        if (!hit) throw new Error('Supplier "' + P.sups[k] + '": ' + R.friendly(r.error));
        supId[norm(P.sups[k])] = hit.id;
      } else supId[norm(P.sups[k])] = r.data.id;
    }
    var lines = [];
    try {
      for (k = 0; k < P.good.length; k++) {
        var x = P.good[k], s = x.set, was = x.item, id = was ? was.id : null, row = {}, ids = null;
        if (s.supIds) ids = s.supIds.concat(s.supNew.map(function (n) { return supId[n]; }));
        if (kind === 'fert') {
          if (s.name != null) row.name = s.name;
          if (s.grp != null) row.grp = s.grp;
          if (s.unit != null) row.unit = s.unit;
          if (s.mix_name != null) row.mix_name = s.mix_name;
          if (s.owner != null) row.owner = s.owner;
          if (s.active != null) row.active = s.active;
          if (s.pkg !== undefined) row.package_lbs = s.pkg;
          if (s.packed !== undefined) row.packed_cf = s.packed;
          if (s.yield !== undefined) row.yield_cf = s.yield;
          if (s.notes != null) row.notes = s.notes;
          if (ids) { row.supplier_id = ids[0] || null; row.supplier = s.supText; }
          var mu = s.minUnit !== undefined ? s.minUnit : was ? was.minUnit : '', mq = s.minUnit !== undefined ? s.minQty : was ? was.minQty : null;
          var org = s.org !== undefined ? s.org : was ? was.org : '', unit = s.unit != null ? s.unit : was ? was.unit : '';
          if (s.minUnit !== undefined || s.org !== undefined || (s.unit != null && mu === 'cf')) {
            var basis = { cf: 'volume', lb: 'weight', yd: 'per_yard', loose: 'volume' }[mu] || null, vol = basis === 'volume';
            if (mu === 'loose') mq = 27;
            row.basis = basis; row.package = mu === 'loose' ? 'yard' : vol ? packWord(unit) : null; row.package_cf = vol ? mq : null;
            row.yards_per_package = vol ? r4(mq / 27) : null; row.min_lbs = basis === 'weight' && mq != null ? mq : null;
            row.organic_class = basis ? org || null : null;
          }
          if (x.isNew && row.active == null) row.active = true;
          if (x.isNew) id = must(await core.from('fert_items').insert(row).select('id').single()).id;
          else if (Object.keys(row).length) {
            var u = await core.from('fert_items').update(row).eq('id', id);
            if (u.error) throw u.error;
          }
          var owner = s.owner != null ? s.owner : was ? was.owner : 'rexius';
          if (N.canCost && (s.cost !== undefined || s.next !== undefined || (s.owner === 'customer' && was && (was.cost != null || was.next != null)))) {
            var paid = owner !== 'customer';
            must(await core.from('fert_costs').upsert({ item_id: id, cost: paid ? (s.cost !== undefined ? s.cost : was ? was.cost : null) : null,
              next_cost: paid ? (s.next !== undefined ? s.next : was ? was.next : null) : null, needs_cost_check: false }, { onConflict: 'item_id' }));
          }
          if (s.custIds) {
            if (was && was.custIds.length) must(await core.from('fert_reserved').delete().eq('item_id', id));
            if (s.custIds.length) must(await core.from('fert_reserved').insert(s.custIds.map(function (c) { return { item_id: id, customer_id: c }; })));
          }
          if (x.count != null) lines.push({ id: id, qty: x.count });
        } else {
          if (s.name != null) row.name = s.name;
          if (s.category != null) row.category = s.category;
          if (s.active != null) row.active = s.active;
          if (s.lbs !== undefined) { row.lbs_per_yard = s.lbs; row.weight_source = s.lbs === null ? '' : 'upload'; }
          if (x.isNew && row.active == null) row.active = true;
          if (x.isNew) id = must(await core.from('products').insert(row).select('id').single()).id;
          else if (Object.keys(row).length) { var u2 = await core.from('products').update(row).eq('id', id); if (u2.error) throw u2.error; }
          if (N.canCost && (s.cost !== undefined || s.org !== undefined || s.mix !== undefined || s.unit != null || s.minUnit !== undefined)) {
            var inv = { product_id: id, cost_per_yard: s.cost !== undefined ? s.cost : was ? was.cost : null,
                        unit: s.unit != null ? s.unit : was ? was.unit : '', min_qty: s.minUnit !== undefined ? s.minQty : was ? was.minQty : null,
                        min_unit: (s.minUnit !== undefined ? s.minUnit : was ? was.minUnit : '') || null,
                        organic_class: (s.org !== undefined ? s.org : was ? was.org : '') || null, in_mixes: s.mix !== undefined ? s.mix : was ? was.mix : false };
            if (s.cost !== undefined) inv.needs_cost_check = false;
            must(await core.from('bulk_inventory').upsert(inv, { onConflict: 'product_id' }));
          }
          if (ids) {
            if (was && was.supIds.length) must(await core.from('product_suppliers').delete().eq('product_id', id));
            if (ids.length) must(await core.from('product_suppliers').insert(ids.map(function (sid, n) { return { product_id: id, supplier_id: sid, is_primary: n === 0 }; })));
          }
        }
        done++;
      }
    } catch (err) {
      var e = new Error((done ? done + ' of ' + P.good.length + ' rows were saved before this. ' : '') + 'Stopped at "' + P.good[k].label + '": ' +
        (err.code === '23505' ? (kind === 'fert' ? 'another line already has that name, counted in and supplier.' : 'another product already has that name.') : err.code === '42501' ? 'you aren\'t set up to change this.' : R.friendly(err)) +
        ' Upload the same file again to finish; rows already saved will show as unchanged.');
      throw e;
    }
    if (countDate && lines.length) {
      var c = await core.rpc('save_fert_count', { p_date: countDate, p_lines: lines, p_note: 'From an uploaded list' });
      if (c.error) throw new Error('The list was saved, but the count was not: ' + R.friendly(c.error));
    }
    return { rows: done, counts: countDate ? lines.length : 0 };
  }

  /* ================= dialogs ================= */
  function open(kind, onDone) {
    var m = openModal(
      '<h2>Upload ' + (kind === 'fert' ? 'the fertilizer list' : 'the bulk materials list') + '</h2>' +
      '<p class="muted" style="margin:0">Use the sheet from <b>Download list</b> (or the list workbook made from it). Change it in Excel or Google Sheets, then bring it back here. ' +
      'You\'ll see every change before anything is saved.' + (kind === 'fert' ? ' Numbers typed under <b>New count</b> can be saved as an inventory count at the same time.' : '') + '</p>' +
      '<div class="drop" id="lu-drop"><p style="margin:0 0 10px">Drop a <b>.xlsx</b> or <b>.csv</b> file here</p>' +
      '<input type="file" id="lu-file" accept=".xlsx,.csv,.tsv,.txt" aria-label="Choose a spreadsheet file"></div>' +
      '<div class="hint" id="lu-hint" role="alert"></div>' +
      '<div class="actions"><span class="sp"></span><button class="btn" id="lu-cancel" type="button">Cancel</button></div>');
    var hint = $('#lu-hint', m), drop = $('#lu-drop', m);
    $('#lu-cancel', m).addEventListener('click', closeModal);
    async function take(f) {
      if (!f) return;
      hint.textContent = 'Reading…';
      try { var res = await Promise.all([loadNow(kind), readFile(f, kind)]); preview(res[0], plan(res[0], res[1]), f.name, onDone); }
      catch (err) { hint.textContent = err.message || R.friendly(err); }
    }
    $('#lu-file', m).addEventListener('change', function () { take(this.files[0]); });
    drop.addEventListener('dragover', function (e) { e.preventDefault(); });
    drop.addEventListener('drop', function (e) { e.preventDefault(); take(e.dataTransfer.files[0]); });
  }
  function preview(N, P, fileName, onDone) {
    var kind = N.kind, nothing = !P.add.length && !P.change.length && !P.countRows.length;
    function chip(n, word, cls) { return n ? '<span class="tag ' + (cls || '') + '">' + n + ' ' + word + '</span> ' : ''; }
    function changeRow(x) {
      return '<tr><td><b>' + esc(x.label) + '</b>' + (x.isNew ? ' <span class="tag ok">New</span>' : '') + '</td><td>' +
        x.changes.map(function (c) { return esc(c.label) + ': ' + (x.isNew ? '' : '<span class="muted">' + esc(c.from) + '</span> → ') + '<b>' + esc(c.to) + '</b>'; }).join('<br>') + '</td></tr>';
    }
    var m = openModal(
      '<h2>Check before saving</h2>' +
      '<p style="margin:0" id="lu-sum">' + chip(P.add.length, 'new', 'ok') + chip(P.change.length, 'changed', 'warn') + chip(P.sups.length, 'new supplier profile' + (P.sups.length === 1 ? '' : 's'), 'ok') +
        chip(P.countRows.length, 'count' + (P.countRows.length === 1 ? '' : 's')) + chip(P.bad.length, 'can\'t be read', 'bad') +
        '<span class="muted">' + P.same + ' unchanged' + (P.left ? ' · ' + P.left + ' in the tool but not on the sheet, left as they are' : '') + '</span></p>' +
      (P.costSkipped ? '<p class="muted" style="margin:0">The cost columns are skipped: you aren\'t set up to see costs.</p>' : '') +
      (P.sups.length ? '<p style="margin:0" id="lu-sups"><b>New on the Suppliers tab:</b> ' + esc(P.sups.join(', ')) + '. Each gets a profile with just the name; fill in the rest there.</p>' : '') +
      (P.bad.length ? '<div class="scroll" style="max-height:160px"><table id="lu-bad"><thead><tr><th>Row</th><th>Skipped because</th></tr></thead><tbody>' +
        P.bad.map(function (x) { return '<tr><td>' + x.line + ' · ' + esc(x.label) + '</td><td>' + esc(x.problem) + '</td></tr>'; }).join('') + '</tbody></table></div>' : '') +
      (P.add.length || P.change.length ? '<div class="scroll" style="max-height:340px"><table id="lu-changes"><thead><tr><th>Item</th><th>What changes</th></tr></thead><tbody>' +
        P.add.concat(P.change).map(changeRow).join('') + '</tbody></table></div>' : '') +
      (P.countRows.length ? '<label class="chk"><input type="checkbox" id="lu-count" checked> Save the ' + P.countRows.length + ' number' + (P.countRows.length === 1 ? '' : 's') +
        ' under New count as an inventory count dated <input type="date" id="lu-date" value="' + today() + '" max="' + today() + '" style="width:auto"></label>' : '') +
      (nothing ? '<p style="margin:0">' + (P.bad.length ? 'Nothing else on the sheet differs from the tool.' : 'Nothing on this sheet differs from what the tool already has.') + '</p>' : '') +
      '<div class="hint" id="lu-hint" role="alert"></div>' +
      '<div class="actions"><span class="muted" style="font-size:.84rem">' + esc(fileName) + '</span><span class="sp"></span><button class="btn" id="lu-cancel" type="button">Cancel</button>' +
      '<button class="btn primary" id="lu-save" type="button"' + (nothing ? ' disabled' : '') + '>Save</button></div>');
    $('#lu-cancel', m).addEventListener('click', closeModal);
    $('#lu-save', m).addEventListener('click', async function () {
      var btn = this, hint = $('#lu-hint', m), cb = $('#lu-count', m), date = cb && cb.checked ? $('#lu-date', m).value : '';
      if (cb && cb.checked && !date) { hint.textContent = 'Pick the inventory date for the count.'; return; }
      btn.disabled = true; hint.textContent = 'Saving…';
      try {
        var out = await apply(N, P, date);
        closeModal();
        toast('List saved.' + (out.counts ? ' Count of ' + out.counts + ' item' + (out.counts === 1 ? '' : 's') + ' recorded.' : '') + (P.sups.length ? ' ' + P.sups.length + ' new supplier profile' + (P.sups.length === 1 ? '' : 's') + ' to fill in.' : ''));
      } catch (err) { hint.textContent = err.message || R.friendly(err); btn.textContent = 'Close'; btn.disabled = false; btn.onclick = closeModal; }
      if (onDone) onDone();
    });
  }

  /* ================= download the list in the same layout ================= */
  async function download(kind) {
    try {
      var N = await loadNow(kind), cols = COLS[kind].filter(function (c) { return N.canCost || (kind === 'fert' ? !/^(cost|next)$/.test(c[0]) : !/^(cost|org|mix|unit|minQty|minUnit)$/.test(c[0])); });
      var rows = [cols.map(function (c) { return c[1]; })].concat(N.rows.map(function (r) {
        return cols.map(function (c) {
          var k = c[0];
          return k === 'cur' || k === 'name' ? r.name : k === 'count' ? '' : k === 'pkg' ? (r.pkg != null ? r.pkg + ' lb' : r.packed != null ? r.packed + ' cu ft' : '') : k === 'minUnit' ? (kind === 'bulk' && r.minUnit === 'yd' ? 'yd' : UNIT[r.minUnit] || '') : k === 'org' ? (ORG[r.org] || '')
            : k === 'owner' ? (r.owner === 'customer' ? 'Customer' : 'Rexius') : k === 'active' || k === 'mix' ? (r[k] ? 'Yes' : 'No') : r[k] == null ? '' : r[k];
        });
      }));
      var csv = '﻿' + rows.map(function (r) { return r.map(function (v) { v = String(v); return /[",\n]/.test(v) ? '"' + v.replace(/"/g, '""') + '"' : v; }).join(','); }).join('\r\n');
      var a = document.createElement('a');
      a.href = URL.createObjectURL(new Blob([csv], { type: 'text/csv' })); a.download = (kind === 'fert' ? 'fertilizer-list-' : 'bulk-materials-list-') + today() + '.csv';
      document.body.appendChild(a); a.click(); a.remove(); setTimeout(function () { URL.revokeObjectURL(a.href); }, 1000);
    } catch (err) { toast(R.friendly(err)); }
  }

  window.RexiusListUpload = { open: open, download: download, _plan: plan, _pick: pick };
})();
