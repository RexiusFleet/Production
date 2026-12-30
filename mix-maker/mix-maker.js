/* Rexius Mix Maker — recipes, prices, orders and batch sheets for custom mixes.
   Data lives in the `mixmaker` schema of the Production project.
   All of the arithmetic is in mix-math.js; this file is the page. */
(function () {
  'use strict';
  var R = window.RexiusCore, M = window.MixMath;
  var $ = function (s, el) { return (el || document).querySelector(s); };
  var app = $('#app'), modalRoot = $('#modalRoot');
  var esc = R ? R.esc : String;

  if (!R || R.problem || !M) {
    app.innerHTML = '<div class="panel notice"><h2>Site configuration problem</h2><p>' +
      esc(R && R.problem ? R.problem : 'A shared Rexius file did not load.') + '</p></div>';
    return;
  }
  var db = R.client.schema('mixmaker'), core = R.client.schema('core');
  var S = { me: {}, settings: {}, options: [], ingredients: [], customers: [], mixes: [], lines: [], orders: [],
            tab: 'mixes', q: '', status: 'open', ostatus: 'open', showOff: false, can: {} };
  /* Every mix is approved twice. These are the names the page uses for the two steps. */
  var STEP = { first: 'Dan', second: 'Mike' };
  var MIXST = { draft: 'draft', pending: 'waiting for ' + STEP.second, active: 'approved', archived: 'archived' };
  var E = null;   /* the mix being edited */
  var O = null;   /* the order on screen */
  /* A mix is one of two things. It decides the screen the mix runs on, and so the batch size. */
  var ORGANIC = { organic: 'Natural & Organic', non_organic: 'Non-Organic' };
  /* The job an ingredient does in a mix. Picked per line, so notes can be sorted and searched by it. */
  var ROLES = { structure: 'Structure', aeration: 'Aeration', drainage: 'Drainage', water: 'Water holding', nutrition: 'Nutrition', ph: 'pH',
                biology: 'Biology', wetting: 'Wetting', filler: 'Filler', other: 'Other' };
  /* "Other" can be typed out: stored as other:<what was typed>. */
  function roleKey(r) { return String(r || '').indexOf('other') === 0 ? 'other' : r || ''; }
  function roleText(r) { return String(r || '').indexOf('other:') === 0 ? String(r).slice(6) : ''; }
  function roleLabel(r) { return roleText(r) || ROLES[roleKey(r)] || r || ''; }
  /* The yard works in units as well as yards: one unit is 7.5 cubic yards. */
  var UNIT_YD = 7.5;
  function unitsText(y) { var u = Number(y) / UNIT_YD; return qty(u) + ' ' + plural('unit', u); }
  /* A size in units, said only when it comes to whole or half units (75 yd is 10, 56.25 yd is 7.5); 20 yd, at 2.67, says nothing. */
  function unitsNice(y) { var u = Number(y) / UNIT_YD; return u > 0 && Math.abs(u * 2 - Math.round(u * 2)) < 0.01 ? qty(Math.round(u * 2) / 2) + ' ' + plural('unit', Math.round(u * 2) / 2) : ''; }
  /* What kind of mix it is. Each kind is its own list to work through. */
  var MIXTYPE = { bagger: 'Bagger', stock: 'Stock', landscape: 'Landscape', custom: 'Customer-specific' };
  var MIXTYPE_HELP = { bagger: 'Run for the bagging line', stock: 'Sold from the Retail Yard, Bulk Delivery and Eugene Blower', landscape: 'Made for landscape jobs', custom: 'Made for a particular customer' };
  var ICLASS = { certified: 'Certified organic', organic: 'Organic input', non_organic: 'Synthetic (non-organic)' };
  var BAG_SIZES = [1.25, 1.5, 1.75, 2, 2.25, 2.5], TOTE_SIZES = [1, 1.5, 2, 2.5, 3];
  var STATUS = { draft: 'Draft', finalized: 'Finalized', complete: 'Complete', cancelled: 'Cancelled' };
  var norm = M.norm;

  /* ---------- small helpers ---------- */
  function num(v) {
    var t = String(v == null ? '' : v).replace(/[$,%\s]/g, '');
    return t === '' || !/^\d*\.?\d+$/.test(t) ? NaN : parseFloat(t);
  }
  function money(v) {
    return v == null || !isFinite(Number(v)) ? '—'
      : '$' + Number(v).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  }
  /* Pound prices need more than two places ($0.11, $0.035). */
  function costText(v) { return v == null || !isFinite(Number(v)) ? '' : Number(v).toFixed(4).replace(/0{1,2}$/, ''); }
  function qty(v, places) {
    var t = Number(v).toFixed(places == null ? 2 : places);
    return t.indexOf('.') === -1 ? t : t.replace(/\.?0+$/, '');
  }
  function whole(v) { return Number(v).toLocaleString('en-US', { maximumFractionDigits: 0 }); }
  function fmtDate(d) {
    if (!d) return '';
    var x = /^\d{4}-\d{2}-\d{2}$/.test(d) ? new Date(d + 'T12:00:00') : new Date(d);
    return x.toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' });
  }
  function plural(word, count) {
    if (Math.abs(count - 1) < 1e-9) return word;
    return /(ch|sh|s|x)$/.test(word) ? word + 'es' : word + 's';
  }
  function toast(msg) {
    var t = document.createElement('div'); t.className = 'toast'; t.setAttribute('role', 'status'); t.textContent = msg;
    document.body.appendChild(t); setTimeout(function () { t.remove(); }, Math.max(3200, String(msg).length * 65));
  }
  function must(r) { if (r.error) throw r.error; return r.data; }
  /* Every ingredient by id. A packaged material picked by its recipe name ("n:peat moss")
     is one entry that stands for all of its sizes and suppliers. */
  function ingMap() {
    var m = {}, g = M.groups(S.ingredients, true);
    S.ingredients.forEach(function (i) { m[i.id] = i; });
    Object.keys(g).forEach(function (k) { m[k] = groupIng(k, g[k].name, g[k]); });
    return m;
  }
  function groupIng(key, name, group) {
    /* by the pound: one line of stock is used at a time, so it reads like any other additive */
    if (group && group.basis === 'weight') return { id: key, source: 'pick', name: name, basis: 'weight', package: 'lb', active: true, reserved: [], group: group };
    return { id: key, source: 'group', name: name, basis: 'volume', package: 'package', active: true, reserved: [], group: group || { key: key, name: name, items: [] } };
  }
  /* The ingredient a line points at. A name with nothing left under it still shows, so it can be fixed. */
  function ingOf(l, byId) {
    return byId[l.ingredient_id] || (M.isGroupKey(l.ingredient_id) ? groupIng(l.ingredient_id, l.name || l.ingredient_id.slice(2)) : null);
  }
  /* A loose bulk material this line measures by the cubic foot: its boxes read and take cu ft. */
  function byCf(l, ing) { return !!(l && ing && l.unit === 'cf' && ing.measure_in_cf); }
  /* A bulk material the crew weighs as well, with its pounds per yard known: yards and pounds are both typed and shown. */
  function lbsOf(ing) { return ing && ing.source === 'bulk' && ing.measure_in_lbs && Number(ing.lbs_per_yard) > 0 ? Number(ing.lbs_per_yard) : 0; }
  function lineOf(l, amount) {
    return { ingredient_id: l.ingredient_id, amount: amount, use_large: l.use_large !== false,
             name: l.name || '', supplier: l.supplier || '', round: l.round === 'down' || l.round === 'up' ? l.round : 'nearest',
             factor: l.factor == null ? '' : String(l.factor), costs: Object.assign({}, l.costs || {}),
             role: l.role || '', why: l.why || '', dec: Object.assign({}, l.dec || {}),
             unit: l.unit === 'cf' || l.unit === 'lb' ? l.unit : '',
             bySize: JSON.parse(JSON.stringify(l.bySize || l.by_size || {})),
             packs: JSON.parse(JSON.stringify(l.packs || {})) };
  }
  /* The loss factor a bulk line uses: its own when set apart, otherwise the one applied to the mix. */
  /* A number of packages: 3, or with a half bale "½" and "2½". */
  function pkn(v) { var n = Number(v), w = Math.floor(n + 1e-9), half = Math.abs(n - w - 0.5) < 1e-6; return half ? (w ? whole(w) : '') + '\u00bd' : Math.abs(n - Math.round(n)) < 1e-6 ? whole(n) : qty(n); }
  function lineFactor(l, applied) { var f = num(l.factor); return f >= 0.5 && f <= 3 ? f : applied; }
  /* "99 cu ft bale"; for a compressed bale, the size it is sold as first: "55 cu ft bale (99 cu ft expanded)". */
  function packName(pkg, cf, count, packed) {
    var n = count == null ? 1 : count, pk = Number(packed);
    if (pk > 0 && Math.abs(pk - Number(cf)) > 0.005) return qty(pk) + ' cu ft ' + plural(pkg, n) + ' (' + qty(cf) + ' cu ft expanded' + (n > 1 ? ' each' : '') + ')';
    return qty(cf) + ' cu ft ' + plural(pkg, n);
  }
  function custName(id) { var c = S.customers.find(function (x) { return x.id === id; }); return c ? c.name : ''; }
  function mixById(id) { return S.mixes.find(function (m) { return m.id === id; }); }
  /* A saved recipe line as the page reads it. */
  function lineRow(l) {
    return Object.assign({}, l, { name: l.fert_name || '', round: l.round_mode || 'nearest', costs: l.cost_overrides || {}, factor: l.loss_factor == null ? '' : String(Number(l.loss_factor)), dec: l.decisions || {},
      ingredient_id: l.fert_name ? M.groupKey(l.fert_name) : l.product_id ? 'p:' + l.product_id : l.fert_item_id ? 'f:' + l.fert_item_id : String(l.ingredient_id || '') });
  }
  function linesOf(mixId) { return S.lines.filter(function (l) { return l.mix_id === mixId; }); }
  function activeOptions() { return S.options.filter(function (o) { return o.active; }); }
  /* How many bags of a size fit on a pallet is set once, on the Settings tab. */
  function perPalletFor(bag) {
    var m = S.settings.pallet_bags || {}, v = Number(m[String(bag)]);
    return v > 0 ? v : 60;
  }
  function marginOf(v) { var t = num(v); return isFinite(t) ? t : Number(S.settings.default_margin) || 0; }
  /* Typing yards instead of percents rarely lands on exactly 100.000, so allow a hundredth. */
  function addsUp(pct) { return Math.abs(100 - pct) <= 0.01; }
  function friendly(err) { return err && err.code === 'P0001' && err.message ? err.message : R.friendly(err); }

  /* How a mix is made is one choice, named the way the Mix Board names its job types. */
  function prodChoices() {
    var a = activeOptions();
    function find(re) { var o = a.find(function (x) { return re.test(x.name); }); return o ? o.id : null; }
    var bl = find(/^blender$/i), sc = find(/screen from blender/i), so = find(/^screen only/i), bk = find(/^bucket blend only/i) || find(/^bucket/i), bks = find(/screen from bucket/i);
    var list = [];
    if (bl && sc) list.push({ key: 'bs', label: 'Blender, mix and screen', ids: [bl, sc], board: 'B/S Mix' });
    if (bl) list.push({ key: 'blend', label: 'Blender only (no screen)', ids: [bl], board: 'Blender Only' });
    if (so) list.push({ key: 'screen', label: 'Screen only', ids: [so], board: 'Screen Only' });
    if (bk) list.push({ key: 'bucket', label: 'Bucket blend only', ids: [bk], board: 'Mix Only' });
    if (bk && bks) list.push({ key: 'bucketscreen', label: 'Bucket blend and screen', ids: [bk, bks], board: '' });
    return list;
  }
  function prodChoiceOf(ids) {
    var mine = (ids || []).slice().sort().join(',');
    return prodChoices().find(function (c) { return c.ids.slice().sort().join(',') === mine; }) || null;
  }
  function prodLabel(ids) {
    var c = prodChoiceOf(ids);
    if (c) return c.label;
    return activeOptions().filter(function (o) { return (ids || []).indexOf(o.id) !== -1; }).map(function (o) { return o.name; }).join(' + ') || 'Production not set';
  }
  /* What the ingredients say about organic, for the lines of one recipe. */
  function organicOf(lines) {
    var byId = ingMap(), named = { non_organic: [], unknown: [] };
    var classes = [], cust = E ? E.customer_id : null;
    lines.forEach(function (l) {
      var i = ingOf(l, byId), list = i && i.source === 'group' ? M.eligible(i.group.items, l.supplier, cust) : i && i.source === 'pick' ? M.eligible(i.group.items, l.supplier, cust).slice(0, 1) : [i];
      if (!list.length) list = [null];
      list.forEach(function (x) {
        var k = x ? x.organic_class || null : null, nm = x ? x.stockName || x.name : '';
        if (x && k === 'non_organic') named.non_organic.push(nm);
        if (x && !k) named.unknown.push(nm);
        classes.push(k);
      });
    });
    var res = M.organicSuggestion(classes);
    res.named = named; return res;
  }
  function packOf(w, sizes, prices) {
    var known = w.man.lbsKnown && w.man.finishedYards > 0 && w.man.rows.length;
    return M.vessels({ yards: w.man.finishedYards, costPerYard: w.man.complete ? w.price.costPerYard : null,
                       suggestedPerYard: w.man.complete ? w.price.suggestedPerYard : null, passThrough: w.price.passThrough,
                       lbsPerYard: known ? w.man.lbs / w.man.finishedYards : null, bagCubicFeet: sizes.bag, toteYards: sizes.tote,
                       bagsPerPallet: perPalletFor(sizes.bag), priceYard: prices.yard, priceBag: prices.bag, priceTote: prices.tote });
  }

  /* Everything worked out for one recipe at one size. `batches` blank = suggested. */
  function costUnit(i) { return i.basis === 'weight' ? 'lb' : i.basis === 'per_yard' ? 'yd of mix' : i.package || 'package'; }
  function unitCost(v) { return v == null ? '—' : '$' + plainCost(v); }
  function plainCost(v) { return Number(v).toFixed(4).replace(/(\.\d\d)0+$/, '$1'); }
  /* The costs typed over for one recipe: ingredient id -> cost. Anything not here is at its on-hand cost. */
  function typedCosts(lines) {
    var out = {};
    (lines || []).forEach(function (l) {
      Object.keys(l.costs || {}).forEach(function (k) { var v = Number(l.costs[k]); if (l.costs[k] !== '' && l.costs[k] != null && isFinite(v) && v >= 0) out[k] = v; });
    });
    return out;
  }
  /* A run size can carry numbers of its own: a loss factor (bulk materials) or a dose (additives) typed while that
     size was on screen. They are kept on the line under the size's yards and used whenever that size is worked out.
     The mix's own size never has any: it is the recipe as saved, and sizes with nothing of their own follow it. */
  function sizeKey(y) { return String(Math.round(Number(y) * 100) / 100); }
  function linesAt(recipe, Y) {
    if (!(Y > 0) || (Number(recipe.baseYards) > 0 && Math.abs(Number(recipe.baseYards) - Y) < 0.005)) return recipe.lines;
    var k = sizeKey(Y);
    return recipe.lines.map(function (l) {
      var o = l.bySize && l.bySize[k]; if (!o) return l;
      var c = Object.assign({}, l); if (o.f != null && o.f !== '') c.factor = o.f; if (o.a != null && o.a !== '') c.amount = Number(o.a);
      return c;
    });
  }
  function work(recipe, yards, batches, overrides) {
    var Y = Number(yards) || 0, m = Number(recipe.multiplier) || 1;
    recipe = Object.assign({}, recipe, { lines: linesAt(recipe, Y) });
    var screen = screenFor(recipe.organic), suggested = 1;
    /* a number of batches somebody chose for this size holds, whatever the ingredients do */
    if (!(batches > 0) && recipe.batchesFor) batches = recipe.batchesFor(Y) || 0;
    var B = batches > 0 ? Math.round(batches) : suggested;
    var typed = typedCosts(recipe.lines), ings = S.ingredients, edited = [], swapped = {};
    if (Object.keys(typed).length) ings = S.ingredients.map(function (i) {
      if (typed[i.id] == null || i.customerSupplied || (i.cost != null && Number(i.cost) === typed[i.id])) return i;
      swapped[i.id] = 1; edited.push({ id: i.id, name: i.stockName || i.name, unit: costUnit(i), was: i.cost, now: typed[i.id] });
      return Object.assign({}, i, { cost: typed[i.id], needs_cost_check: false });
    });
    var run = function (n) { return M.manifest({ lines: recipe.lines, ingredients: ings, yards: Y, multiplier: m, batches: n, overrides: overrides, customerId: recipe.customerId || null, exact: true }); };
    /* A bucket blend that is not screened never goes over a screen, so it has no batch limit: one batch unless more are chosen. */
    var free = (prodChoiceOf(recipe.processing) || {}).key === 'bucket';
    if (free) screen = { key: screen.key, name: 'Bucket blend only: no batch limit', maxYards: Infinity, maxLbs: Infinity, set: true, none: true };
    suggested = free ? 1 : M.suggestBatches(run(1).rawYards, screen.maxYards);   /* the raw blend depends on each line's own loss factor */
    /* the screen also has a weight limit: add batches until one batch is light enough */
    var trial = run(suggested);
    while (!free && trial.lbsKnown && trial.lbsPerBatch > screen.maxLbs && suggested < 50) { suggested++; trial = run(suggested); }
    if (!(batches > 0)) B = suggested;
    var man = B === suggested ? trial : run(B);
    /* mark each line priced at a typed cost, and keep only the changes this recipe really uses */
    var inUse = {};
    man.rows.forEach(function (r) {
      var ids = [r.ingredient_id].concat((r.parts || []).map(function (x) { return x.item_id; }), r.item_id ? [r.item_id] : [], (r.packs || []).map(function (x) { return x.item_id; }));
      r.edited = ids.some(function (k) { return swapped[k]; });
      ids.forEach(function (k) { inUse[k] = 1; });
    });
    edited = edited.filter(function (e) { return inUse[e.id]; });
    var prod = M.production(activeOptions(), recipe.processing, Y);
    var price = M.price({ yards: Y, ingredientsCost: man.cost, productionCost: prod.cost, margin: recipe.margin,
                          freight: recipe.freight, other: recipe.other, pricePerYard: recipe.price });
    var over = free ? '' : Y > 0 && man.rows.length ? (man.rawPerBatch > screen.maxYards + 0.005 ? qty(man.rawPerBatch) + ' yd a batch is over the screen\'s ' + qty(screen.maxYards) + ' yd'
      : man.lbsKnown && man.lbsPerBatch > screen.maxLbs ? whole(man.lbsPerBatch) + ' lb a batch is over the screen\'s ' + whole(screen.maxLbs) + ' lb' : '') : '';
    return { man: man, prod: prod, price: price, batches: B, suggested: suggested, chosen: batches > 0, over: over, edited: edited, screen: screen };
  }
  function recipeOfMix(m) {
    return { multiplier: m.multiplier, baseYards: Number(m.default_yards) || 0, processing: m.processing || [], margin: marginOf(m.target_margin), freight: m.freight,
             other: m.other_charges || [], price: m.price_per_yard, customerId: m.customer_id || null, organic: m.organic_status || '',
             lines: linesOf(m.id).filter(function (l) { return Number(l.amount) > 0; }).map(function (l) { return lineOf(l, Number(l.amount)); }),
             batchesFor: function (Y) {
               if (Number(m.default_yards) > 0 && Math.abs(Number(m.default_yards) - Y) < 0.005) return Number(m.batches) || 0;
               var z = m.id ? sizesOf(m.id).filter(function (x) { return Math.abs(Number(x.yards) - Y) < 0.005; })[0] : null;
               return z ? Number(z.batches) || 0 : 0;
             } };
  }

  /* ---------- run sizes ----------
     The sizes a mix is run at (from the Mix Board). A size whose batches come out the same as the
     mix's own size has the same batch sheet, so there is nothing more to confirm. A size with a
     different batch size, or different partial packages, is confirmed on its own. */
  function sizesOf(mixId) { return (S.sizes || []).filter(function (z) { return z.mix_id === mixId; }).sort(function (a, b) { return Number(b.yards) - Number(a.yards); }); }
  function sizeCheck(recipe, baseYards, z) {
    var y = Number(z.yards), w = work(recipe, y), base = Number(baseYards) > 0 ? work(recipe, Number(baseYards)) : null;
    var ps = partialsOf(w), key = function (ww) { return partialsOf(ww).map(function (r) { return r.ingredient_id; }).sort().join(','); };
    var isBase = base && Math.abs(y - Number(baseYards)) < 0.005;
    var packed = w.man.rows.filter(function (r) { return r.kind === 'fit' && !r.loose; });
    /* bulk materials whose volume nobody has typed at this size yet */
    var byIng = ingMap(), sk = sizeKey(y), untyped = recipe.lines.filter(function (l) {
      if (!isLoose(ingOf(l, byIng))) return false;
      var bs = l.bySize || {}, o = bs[sk];
      return isBase ? !((bs.base || {}).h !== 0 && num(l.factor) > 0) : !(o && o.f != null && o.f !== '' && o.h !== 0);
    }).map(function (l) { return (ingOf(l, byIng) || {}).name; });
    var same = !!base && !packed.length && !untyped.length && Math.abs(w.man.rawPerBatch - base.man.rawPerBatch) < 0.005 && key(w) === key(base);
    var pk = M.packKey(y, w.batches), auto = recipe.lines.some(function (l) { var c = (l.packs || {})[pk]; return !!(c && c._auto); });
    var sig = [y, w.batches, w.man.rawPerBatch].join('|') + '|' + packed.map(function (r) { return r.ingredient_id + '~' + (r.parts || []).map(function (x) { return x.item_id + 'x' + x.perBatch; }).join('+'); }).join(',') + '|' + linesAt(recipe, isBase ? 0 : y).map(function (l) { return [l.ingredient_id, l.amount, l.factor || '', l.supplier || ''].join(':'); }).join(',') +
      '|' + ps.map(function (r) { return r.ingredient_id + '=' + r.fit.per; }).sort().join(',');
    var has = w.man.rows.length > 0, done = !!z.confirmed_at && z.confirm_sig === sig;
    return { w: w, partials: ps, isBase: isBase, same: same, sig: sig, has: has, done: done, needs: has && !isBase && !same && !done, auto: auto, second: !!w.over || ps.length > 0, untyped: untyped, unpicked: packed.some(function (r) { return !r.picked; }) };
  }
  /* One run size of a mix: approved, waiting, or still a draft, and why. */
  function sizeState(c, mixStatus) {
    if (!c.has) return { key: 'draft', label: 'Draft', why: 'No ingredients yet' };
    if (c.needs) {
      var todoWhy = !c.w.chosen ? 'Choose its number of batches, then confirm it' : c.untyped.length ? 'Volumes still to type at this size: ' + c.untyped.join(', ') : c.unpicked ? 'Packages still to choose at this size' : '';
      if (todoWhy) return { key: 'draft', label: 'Needs review', why: todoWhy };
      /* worked out, but outside the preapproved bounds: the second approver confirms this size */
      if (c.second) return { key: 'wait', label: 'Needs ' + STEP.second, second: true, why: [c.w.over ? 'Its batches are over the screen (' + c.w.over + ')' : '', c.partials.length ? 'It uses partial packages' : ''].filter(Boolean).join('; ') + '. ' + STEP.second + ' confirms this size' };
      return { key: 'draft', label: 'Needs review', why: c.auto ? 'Packages filled in from another size: check them, then confirm' : 'Not confirmed at this size yet' };
    }
    if (c.done && mixStatus !== 'active' && mixStatus !== 'pending') return { key: 'ok', label: 'Confirmed', why: 'Size confirmed; the recipe is not approved yet' };
    if (mixStatus === 'active') return { key: 'ok', label: 'Approved', why: c.same && !c.isBase ? 'Same batches as an approved size' : '' };
    if (mixStatus === 'pending') return { key: 'wait', label: 'Waiting for ' + STEP.second, why: '' };
    return { key: 'draft', label: 'Draft', why: 'The recipe is not approved yet' };
  }
  /* The size the editor is working at: a run size being worked on, otherwise the mix's own size. */
  function curYards() {
    if (E && E.runId) { var z = (S.sizes || []).find(function (x) { return x.id === E.runId; }); if (z) return Number(z.yards); E.runId = ''; swapIn(); }
    return E && num(E.yards) > 0 ? num(E.yards) : 0;
  }
  /* Where a Mix Board product stands. */
  /* Where the mix size itself stands: it follows the mix's own approval. */
  function mixSizeState(status, has) {
    return status === 'active' ? { key: 'ok', label: 'Approved', why: '' } : status === 'pending' ? { key: 'wait', label: 'Waiting for ' + STEP.second, why: '' }
      : { key: 'draft', label: 'Draft', why: has ? 'The recipe is not approved yet' : 'No ingredients yet' };
  }
  /* The mix size is approved by approving the mix: the same button, offered on the size itself. */
  function mixApproveBtn(status, cls) {
    return status === 'draft' && S.can.first ? '<button type="button" class="btn sm addbtn ' + (cls || '') + '" data-zmix="approve1">Approve this size</button> '
      : status === 'pending' && S.can.second ? '<button type="button" class="btn sm addbtn ' + (cls || '') + '" data-zmix="approve2">Approve (' + esc(STEP.second) + ')</button> ' : '';
  }
  function boardState(m) {
    var lines = linesOf(m.id), recipe = recipeOfMix(m), todo = 0, sizes = [];
    sizesOf(m.id).forEach(function (z) {
      var c = sizeCheck(recipe, m.default_yards, z); if (c.needs) todo++;
      sizes.push({ yards: Number(z.yards), state: sizeState(c, m.status) });
    });
    /* the mix size is a size too, even when it is not listed as a run size */
    var my = Number(m.default_yards);
    if (my > 0 && !sizes.some(function (z) { return Math.abs(z.yards - my) < 0.005; })) sizes.push({ yards: my, state: mixSizeState(m.status, lines.length > 0) });
    sizes.sort(function (a, b) { return a.yards - b.yards; });          /* smallest to largest, as on the recipe page */
    return { state: m.status === 'active' ? (todo ? 'sizes' : 'done') : m.status === 'pending' ? 'pending' : lines.length ? 'started' : 'new', todo: todo, sizes: sizes };
  }

  /* ---------- the Mix Board ----------
     The Mix Board schedules straight from the run sizes here. The database keeps one board entry per
     run size; what it cannot work out itself is where a size stands and what its batch sheet says, so
     this page writes both on the size (board_state, board_sheet) whenever they are out of date. The
     sheet is text only, with no costs, so the crew can read it on the board without Mix Maker access. */
  function boardStamp(m, z) {
    var c = sizeCheck(recipeOfMix(m), m.default_yards, z), st = sizeState(c, m.status), w = c.w, sc = w.screen || {};
    var state = st.key === 'wait' ? 'needs_mike' : st.key === 'ok' && m.status === 'active' ? 'approved' : 'draft';
    var r2 = function (v) { return Math.round(Number(v) * 100) / 100; };
    return { state: state, sheet: !c.has ? null : {
      batches: w.batches, chosen: !!w.chosen, yards: Number(z.yards), rawYards: r2(w.man.rawYards), perBatch: r2(w.man.rawPerBatch),
      lbsPerBatch: w.man.lbsKnown ? Math.round(w.man.lbsPerBatch) : null,
      production: prodLabel(m.processing), organic: ORGANIC[m.organic_status] || '', screen: sc.set && !sc.none ? sc.name : '',
      status: st.label, why: st.why || '', over: w.over || '',
      /* what the Mix Board needs to offer Mike's approval of this size: whether it is his to give, and the fingerprint it covers */
      needsSize: !!(c.needs && st.second), sig: c.needs && st.second ? c.sig : '', partials: c.partials.map(function (r) { return r.name; }),
      rows: w.man.rows.map(function (r) { var t = rowText(r, w.batches); return { name: r.name, note: r.note || '', share: t.share, total: t.total, perBatch: t.perBatch }; }) } };
  }
  /* The database stores the sheet with its keys in its own order, so compare by sorted keys. */
  function canon(v) {
    if (Array.isArray(v)) return '[' + v.map(canon).join(',') + ']';
    if (v && typeof v === 'object') return '{' + Object.keys(v).sort().map(function (k) { return JSON.stringify(k) + ':' + canon(v[k]); }).join(',') + '}';
    return JSON.stringify(v === undefined ? null : v);
  }
  var stamping = false, stampAgain = false;
  async function stampBoard() {
    if (stamping) { stampAgain = true; return; }
    if (S.sizesErr || !S.sizes || !S.sizes.length) return;
    stamping = true;
    try {
      var todo = [];
      S.mixes.forEach(function (m) {
        if (m.status === 'archived') return;
        sizesOf(m.id).forEach(function (z) {
          var b; try { b = boardStamp(m, z); } catch (e) { return; }
          if ((z.board_state || '') !== b.state || canon(z.board_sheet || null) !== canon(b.sheet)) todo.push({ z: z, b: b });
        });
      });
      for (var i = 0; i < todo.length; i++) {
        var t = todo[i], r = await db.from('mix_sizes').update({ board_state: t.b.state, board_sheet: t.b.sheet }).eq('id', t.z.id);
        if (r.error) break;                               /* the board keeps what it had; the next load tries again */
        t.z.board_state = t.b.state; t.z.board_sheet = t.b.sheet;
      }
    } catch (e) { /* never in the way of the page */ }
    stamping = false;
    if (stampAgain) { stampAgain = false; stampBoard(); }
  }

  /* How one line reads on a sheet. Saved with the order so a locked sheet never changes. */
  function rowText(r, batches) {
    /* "3 totes + 3 bags"; a size with none is left out, unless that leaves nothing to show. */
    function parts(key) {
      var all = r.parts || [], p = all.filter(function (x) { return x[key] > 0; });
      if (!p.length && all.length) p = [all[all.length - 1]];
      return p.map(function (x) { return whole(x[key]) + ' ' + plural(x.package, x[key]); }).join(' + ');
    }
    var share = r.basis === 'volume' ? qty(r.amount, 3) + '%' : r.basis === 'weight' ? qty(r.amount, 3) + ' lb / yd' : 'Per yard';
    if (r.kind === 'yards' && r.unit === 'cf') return { share: share, total: qty(r.yards * 27) + ' cu ft', perBatch: qty(r.perBatchYards * 27) + ' cu ft' };   /* measured by the cubic foot */
    if (r.kind === 'yards') return { share: share, total: qty(r.yards) + ' yd' + (r.units != null ? ' (' + qty(r.units) + ' u)' : ''), perBatch: qty(r.perBatchYards) + ' yd' };
    if (r.kind === 'weighed') return { share: share, total: qty(r.yards) + ' yd\n' + whole(r.totalLbs) + ' lb', perBatch: qty(r.yards / batches) + ' yd\n' + whole(r.perBatchLbs) + ' lb' };   /* weighed as well: yards and pounds */
    if (r.kind === 'split' || r.kind === 'package') return { share: share, total: parts('total') || '—', perBatch: parts('perBatch') || '—' };
    if (r.kind === 'fit') {                              /* one package size to a line: "1 × 3 cu ft bale" */
      var sized = function (key) { return (r.parts || []).map(function (x) { return pkn(x[key]) + ' × ' + packName(x.package, x.cf, x[key], x.packed); }).join('\n'); };
      if (r.loose) return { share: share, total: qty(r.cf * batches) + ' cu ft', perBatch: qty(r.cf) + ' cu ft' };
      if (r.partial) return { share: share, total: qty(r.cf * batches) + ' cu ft\nfrom ' + sized('total'), perBatch: qty(r.cf) + ' cu ft\nfrom ' + sized('perBatch') };
      return { share: share, total: sized('total') || '—', perBatch: sized('perBatch') || '—' };
    }
    if (r.kind === 'lbs') return { share: share, total: qty(r.totalLbs) + ' lb', perBatch: qty(r.perBatchLbs) + ' lb' };
    return { share: share, total: 'For ' + qty(r.forYards) + ' yd', perBatch: 'For ' + qty(r.forYards / batches) + ' yd' };
  }
  /* Which screen a mix runs on and what one batch on it holds. Organic mixes (certified, or
     all organic inputs) use one screen, non-organic the other. Until the mix is classified
     the smaller of the two is used, so a batch is never planned too big. */
  function screenFor(status) {
    var sc = S.settings.screens || {}, mk = function (k, d) { var x = sc[k] || {}; return { key: k, name: x.name || d[0], maxYards: Number(x.max_yards) > 0 ? Number(x.max_yards) : d[1], maxLbs: Number(x.max_lbs) > 0 ? Number(x.max_lbs) : d[2] }; };
    var org = mk('organic', ['Screen 386', 18, 18000]), non = mk('non_organic', ['Screen 384', 15, 15000]);
    if (status === 'organic' || status === 'certified' || status === 'organic_inputs') return Object.assign(org, { set: true });
    if (status === 'non_organic') return Object.assign(non, { set: true });
    var small = org.maxYards < non.maxYards ? org : non;
    return { key: '', name: 'Screen not chosen', maxYards: small.maxYards, maxLbs: Math.min(org.maxLbs, non.maxLbs), set: false };
  }
  function volumeLine(w) {
    var m = w.man;
    if (!(m.finishedYards > 0)) return '';
    var lead = (w.screen && w.screen.set ? w.screen.name + ' · ' : w.screen ? 'No organic choice yet, so planned at the smaller screen\'s ' + qty(w.screen.maxYards) + ' yd a batch · ' : '') + m.batches + ' ' + plural('batch', m.batches) + ' × ' + qty(m.rawPerBatch) + ' yd = ' + qty(m.rawYards) + ' yd';
    return (m.actualMultiplier || m.multiplier) !== 1 ? lead + ' raw blend · ' + qty(m.finishedYards) + ' yd finished' : lead;
  }
  function weightNote(m, screen) {
    if (!m.rows.length) return { text: '', bad: false };
    if (!m.lbsKnown) return { text: 'Batch weight unknown: some ingredients have no weight per yard yet.', bad: false };
    var max = screen ? screen.maxLbs : Number(S.settings.max_batch_lbs) || 0, over = max && m.lbsPerBatch > max;
    return { text: 'About ' + whole(m.lbsPerBatch) + ' lb per batch' + (over ? ', over the ' + whole(max) + ' lb limit' + (screen && screen.set ? ' of ' + screen.name : '') + '. Add a batch.' : '.'), bad: !!over };
  }

  /* ---------- partial packages ----------
     The recipe is used as written. A line that does not come to whole packages is "partial":
     the page offers the whole-package amounts either side, and a partial left as it is has
     to be approved. */
  function fitQty(f, q) { return qty(q) + (f.unit === 'cf' ? ' cu ft' : ' ' + f.unit); }
  function partialsOf(w) { return w.man.rows.filter(function (r) { return r.partial && r.fit; }); }
  function partialText(r) {
    var f = r.fit, sides = [f.down, f.up, f.few].filter(Boolean).map(function (x) { return fitQty(f, x.qty); });
    return r.name + ': ' + fitQty(f, f.per) + ' a batch. Whole packages would be ' + sides.join(' or ') + '.';
  }
  function partialList(rows) { return '<ul class="plist">' + rows.map(function (r) { return '<li>' + esc(partialText(r)) + '</li>'; }).join('') + '</ul>'; }
  /* Under a partial line: one row per whole-package fix, laid out under the same columns, so the
     percent, total, per batch and cost it would give can be read straight down. */
  /* A whole-package option reached by moving a bulk line's loss factor and leaving its percent alone.
     Null when the line is not a bulk one, or the factor would fall outside 0.5 to 3 (then the percent moves). */
  function optFactor(l, optAmount) {
    var ing = ingOf(l, ingMap()), a = num(l.amount);
    if (!ing || ing.basis !== 'volume' || !(a > 0) || !(optAmount > 0)) return null;
    var nf = M.round(lineFactor(l, editorRecipe().multiplier) * optAmount / a, 8);
    return nf >= 0.5 && nf <= 3 ? nf : null;
  }
  /* The packages chosen for a line at the size and batches on screen, or null. */
  function curPackKey() { var Y = curYards(); return Y ? M.packKey(Y, work(editorRecipe(), Y).batches) : ''; }
  function chosenPacks(l) { var k = curPackKey(), c = k && l.packs ? l.packs[k] : null; return c && Object.keys(c).length ? c : null; }
  function setChosen(l, counts) {
    var k = curPackKey(), clean = {}; if (!k) return;
    Object.keys(counts).forEach(function (id) { if (id.charAt(0) !== '_' && Number(counts[id]) > 0) clean[id] = M.round(Number(counts[id]), 8); });   /* fine enough that cubic feet typed for a by-the-cu-ft item come back exactly */
    l.packs = Object.assign({}, l.packs || {}); l.packs[k] = clean;   /* the loss factor stays as set: it belongs to the target, the packages are the actual */
  }
  /* Once one size is worked out, the other run sizes are filled in from it: the same recipe, the batches
     recommended for that size, and for each packaged ingredient the same kinds of package scaled to that
     batch (to whole packages, or halves where allowed). They are proposals, marked `_auto`, for Dan to look
     over and confirm; a size already confirmed, or packages somebody chose by hand, are left alone. */
  function proposeSizes() {
    if (!E.id) return 0;
    var baseY = curYards(); if (!baseY) return 0;
    var recipe = editorRecipe(), baseB = work(recipe, baseY).batches, baseKey = M.packKey(baseY, baseB), byId = ingMap(), made = 0;
    var targets = sizesOf(E.id).map(function (z) { return { z: z, y: Number(z.yards) }; });
    if (E.runId && num(E.yards) > 0 && !targets.some(function (t) { return Math.abs(t.y - num(E.yards)) < 0.005; })) targets.push({ z: null, y: num(E.yards) });
    targets.forEach(function (t) {
      if (Math.abs(t.y - baseY) < 0.005) return;
      if (t.z && t.z.confirmed_at && sizeCheck(editorRecipe(), num(E.yards), t.z).done) return;      /* confirmed: not touched */
      var w0 = work(editorRecipe(), t.y), B = w0.batches;
      if (t.z && !(Number(t.z.batches) >= 1)) {            /* hold the recommended batches so the proposal has something to stand on */
        t.z.batches = B; db.from('mix_sizes').update({ batches: B }).eq('id', t.z.id).then(function (r) { if (r.error) toast(friendly(r.error)); });
      } else if (!t.z && !(Math.round(num(E.batches)) >= 1)) E.batches = String(B);
      var key = M.packKey(t.y, B), scale = (t.y / B) / (baseY / baseB), did = false;
      E.lines.forEach(function (l) {
        var ing = ingOf(l, byId), base = (l.packs || {})[baseKey]; if (!ing || !ing.group || ing.basis === 'weight' || !base || !(num(l.amount) > 0)) return;
        var have = (l.packs || {})[key]; if (have && !have._auto && Object.keys(have).length) return;   /* chosen by hand */
        var items = M.eligible(ing.group.items, l.supplier, E.customer_id), next = { _auto: 1 }, cf = 0, baseCf = 0;
        items.forEach(function (x) {
          var c = Number(base[x.id]) || 0; if (!(c > 0)) return;
          var step = x.by_cf ? 0 : x.halves && B % 2 === 0 ? 0.5 : 1, n = step ? Math.round(c * scale / step) * step : c * scale;
          baseCf += c * M.packCf(x); if (n > 0) { next[x.id] = M.round(n, 8); cf += n * M.packCf(x); }
        });
        var want = baseCf * scale;
        if (!(cf > 0) || Math.abs(cf - want) / want > 0.15) {  /* the same packages do not scale to this batch: take the nearest option */
          var o = M.packOptions(want, items.map(function (x) { return { cf: M.packCf(x), half: !!x.halves && B % 2 === 0 }; }), 6).sort(function (a, b) { return Math.abs(a.cf - want) - Math.abs(b.cf - want); })[0];
          if (!o) return; next = { _auto: 1 }; o.parts.forEach(function (q) { next[items[q.index].id] = q.count; });
        }
        l.packs = Object.assign({}, l.packs || {}); l.packs[key] = next; did = true;
      });
      if (did) made++;
    });
    return made;
  }
  /* Ways to reach a packaged ingredient's target, one to a row under the same columns, each with what it costs. */
  function optionRows(l, r, w, Y) {
    var B = w.batches, opts = r.packOptions || [], typed = typedCosts([l]), others = rawSum(w) - (r.yards > 0 ? Number(r.yards) : 0);
    var want = r.wantCf != null ? r.wantCf : r.cf, cur = chosenPacks(l);
    /* the target the options are aiming at, as headings over the columns they are compared in */
    function oh(label, value, unit) { return '<span class="opth">' + label + '</span>' + (value ? '<span class="optv"><b>' + value + '</b>' + (unit ? ' <span class="optu">' + unit + '</span>' : '') + '</span>' : ''); }
    var head = '<tr class="fixrow opthead" data-for="' + esc(l.ingredient_id) + '">' +
      '<td>' + oh('Package options') + '<span class="sub">Choosing one fills in the packages. The target stays as typed.</span>' +
        '<div class="optcols"><span title="Packages in each batch">Batch</span><span title="Packages in the whole mix">' + (B > 1 ? 'All ' + esc(whole(B)) : 'Total') + '</span><span>Package</span></div></td>' +
      '<td class="n">' + oh('Target %', esc(qty(num(l.amount), 4)) + '%') + '</td><td></td>' +
      '<td class="n">' + oh('Actual %') + '</td>' +
      '<td class="n">' + oh('Target<br>total', esc(qty(want * B)), 'cu ft') + '</td>' +
      '<td class="n">' + oh('Target<br>per batch', esc(qty(want)), 'cu ft') + '</td>' +
      '<td></td><td></td><td class="n">' + oh('Cost') + '</td><td></td></tr>';
    return head + opts.map(function (o, k) {
      var cost = 0, known = true, yd = o.cf * B / 27;
      o.parts.forEach(function (q) { var c = typed[q.item_id] != null ? typed[q.item_id] : q.cost; if (c == null || isNaN(c)) known = false; else cost += q.count * B * c; });
      var mine = !!cur && o.parts.length === Object.keys(cur).filter(function (k) { return k.charAt(0) !== '_'; }).length && o.parts.every(function (q) { return Math.abs((Number(cur[q.item_id]) || 0) - q.count) < 1e-6; });
      /* how many, then what: the count is a chip of its own so it reads apart from the size and name */
      var text = o.parts.map(function (q, qi) {
        var pk = Number(q.packed), comp = pk > 0 && Math.abs(pk - Number(q.cf)) > 0.005;   /* a compressed bale: sold size first, expanded after */
        return '<span class="optpart"><span class="optq" title="Each batch">' + esc(pkn(q.count)) + '</span> <span class="optq optqt" title="All ' + esc(whole(B)) + ' ' + esc(plural('batch', B)) + '">' + esc(pkn(q.count * B)) + '</span> <span class="optn">× <b>' +
          esc(qty(comp ? pk : q.cf) + ' cu ft ' + plural(q.package, q.count > 1 ? 2 : 1)) + '</b>' + (comp ? ' <span class="fixexp">(' + esc(qty(q.cf)) + ' expanded)</span>' : '') + '</span></span>';
      }).join(' ');
      return '<tr class="fixrow optrow' + (mine ? ' mine' : '') + '" data-for="' + esc(l.ingredient_id) + '"><td><div class="optline"><span class="fixopt">&#8627; ' + esc(String(k + 1)) + '.</span> <div class="optparts">' + text + '</div></div></td>' +
        '<td></td><td></td><td class="n mono">' + (others + yd > 0 ? esc(actPct(yd / (others + yd) * 100)) + '<span class="unit" data-u="of mix"></span>' : '') + '</td>' +
        '<td class="n mono">' + esc(qty(o.cf * B)) + '<span class="unit" data-u="cu ft"></span></td><td class="n mono">' + esc(qty(o.cf)) + '<span class="unit" data-u="cu ft"></span>' +
          '<span class="sub">' + (Math.abs(o.cf - want) < 0.005 ? 'on target' : esc(qty(Math.abs(o.cf - want))) + ' ' + (o.cf > want ? 'over' : 'under')) + '</span></td>' +
        '<td></td><td></td><td class="n mono">' + (known ? esc(money(cost)) : '—') + '</td>' +
        '<td class="n">' + (mine ? '<span class="tag ok">In use</span>' : '<button type="button" class="btn sm" data-optuse="' + esc(l.ingredient_id) + '" data-k="' + k + '">Use</button>') + '</td></tr>';
    }).join('');
  }
  function fixRows(l, r, w, Y) {
    var f = r.fit, vol = r.basis === 'volume', rec = editorRecipe();
    function show(q) { return vol ? qty(f.unit === 'cf' ? q / 27 : q) + ' yd' : qty(q) + ' lb'; }
    var sides = [f.down, f.up, f.few].filter(Boolean);
    function packsText(x) {
      return (x.packs || []).map(function (q) { return pkn(q.count) + ' × ' + (q.name ? q.name + ' (' + qty(q.lbs) + ' lb)' : packName(q.package, q.cf, q.count, q.packed)); }).join(' + ');
    }
    return sides.map(function (x, k) {
      var nf = optFactor(l, x.amount);
      var trial = Object.assign({}, rec, { lines: rec.lines.map(function (y) { return y.ingredient_id === l.ingredient_id ? Object.assign({}, y, nf != null ? { factor: String(nf) } : { amount: x.amount }) : y; }) });
      var tw = work(trial, Y), tr = tw.man.rows.find(function (y) { return y.ingredient_id === l.ingredient_id; });
      return '<tr class="fixrow" data-for="' + esc(l.ingredient_id) + '"><td><span class="fixopt">&#8627; Whole-package option' + (sides.length > 1 ? ' ' + (k + 1) : '') + '</span> ' +
          (tw.batches !== w.batches ? '<span class="tag warn" title="This option changes the total enough to change the number of batches, so its per-batch amount would no longer be a whole package.">would make it ' + esc(whole(tw.batches)) + ' ' + esc(plural('batch', tw.batches)) + '</span> ' : '') +
          '<b>' + esc(packsText(x) || fitQty(f, x.qty) + ' a batch').replace(/(\([^)]*expanded[^)]*\))/g, '<span class="muted fixexp">$1</span>') + '</b></td>' +
        '<td class="n mono">' + (nf != null ? '' : esc(qty(x.amount, 4)) + (vol ? '%' : ' lb/yd')) + '</td>' +
        (vol ? '<td class="n mono">' + (nf != null ? esc(qty(nf, 2)) : '') + '</td><td class="n mono">' + (tr && tr.yards > 0 && rawSum(tw) > 0 ? esc(actPct(tr.yards / rawSum(tw) * 100)) : '') + '</td>' : '') +
        '<td class="n mono">' + esc(show(x.qty * tw.batches)) + '</td>' +
        '<td class="n mono">' + esc(show(x.qty)) + (f.unit === 'cf' ? '<span class="sub">' + esc(qty(x.qty)) + ' cu ft</span>' : '') + '</td>' +
        '<td></td><td></td><td class="n mono">' + (tr && tr.cost != null ? esc(money(tr.cost)) : '—') + '</td>' +
        '<td class="n"><button type="button" class="btn sm" data-fitset="' + esc(l.ingredient_id) + '" data-val="' + esc(x.amount) + '">Use</button></td></tr>';
    }).join('');
  }
  /* On the ingredient's own line: that it is a partial, in a few words. */
  function partialTag(r) {
    var from = r.kind === 'fit' && r.parts && r.parts.length
      ? ' from ' + r.parts.map(function (x) { return pkn(x.perBatch) + ' × ' + packName(x.package, x.cf, x.perBatch, x.packed); }).join(' + ') : '';
    return '<span class="tag bad">Partial package</span> <span class="muted">Each batch uses <b>' + esc(fitQty(r.fit, r.fit.per)) + '</b>' + esc(from) +
      ' · needs ' + esc(STEP.second) + '\'s approval</span>';
  }
  /* Yards of bulk material the mix really takes, line by line. */
  /* A share of the mix as a whole number; a trace under half a percent reads "<1%", not 0. */
  function actPct(v) { return qty(v, v >= 1 ? 1 : 2) + '%'; }   /* one decimal; under 1% keeps two */
  function rawSum(w) { return w.man.rows.reduce(function (t, x) { return t + (x.basis === 'volume' && x.kind !== 'per_yard' && x.yards > 0 ? Number(x.yards) : 0); }, 0); }
  /* The percent box shows a round number; the exact figure stays behind it and is noted underneath when they differ. */
  function showPct(l) {
    var inp = $('[data-amt="' + l.ingredient_id + '"]'), note = $('[data-exact="' + l.ingredient_id + '"]'); if (!inp || !note) return;
    var v = num(l.amount), rounded = false;   /* the percent is shown as it is */
    if (inp !== document.activeElement) inp.value = rounded ? String(Math.round(v)) : l.amount;
    note.textContent = rounded ? 'exact ' + qty(v, 4) : '';
  }
  function detailOpen(id) { return E.fix[id] != null ? !!E.fix[id] : !!E.fixAll; }
  function when(ts) { return ts ? fmtDate(String(ts).slice(0, 10)) : ''; }

  /* ================= load ================= */
  async function boot() {
    var s = await R.session();
    if (!s) { location.replace(R.safePath((window.REXIUS_CONFIG || {}).hubPath) || '../hub/'); return; }
    R.mountBar({ app: 'Mix Maker' });
    try {
      var hub = await R.myHub(); S.me = hub.me || {};
      var allowed = S.me.is_admin || (hub.apps || []).some(function (a) { return a.slug === 'mix-maker'; });
      if (!allowed) {
        app.innerHTML = '<div class="panel notice"><h2>No access yet</h2><p class="muted" style="margin:0">' +
          'Your account has not been given Mix Maker. Ask a hub admin to add it for you.</p></div>';
        return;
      }
      await load(); render();
    } catch (err) { failScreen(err); }
  }
  /* Ingredients are not kept here. Bulk materials come from the Products tool's
     Bulk Inventory, additives and packaged materials from its Fertilizers tab.
     A line points at one of them as "p:<product id>" or "f:<fertilizer id>", or, for a
     packaged material picked by its recipe name, as "n:<name>" with a supplier (or any). */
  function buildIngredients(products, bulk, fert, fertMore, fertCosts, reserved) {
    var out = [], bi = {}, fm = {}, fc = {}, rs = {};
    bulk.forEach(function (b) { bi[b.product_id] = b; });
    fertMore.forEach(function (f) { fm[f.id] = f; });
    fertCosts.forEach(function (c) { fc[c.item_id] = c; });
    reserved.forEach(function (r) { (rs[r.item_id] = rs[r.item_id] || []).push(r.customer_id); });
    products.forEach(function (p) {
      var b = bi[p.id]; if (!b || p.source === 'mixed') return;   /* a mix cannot go into another mix */
      out.push({ id: 'p:' + p.id, source: 'bulk', about: p.notes || '', name: p.name, stockName: p.name, basis: 'volume', package: 'yard', yards_per_package: 1,
                 min_yards: b.min_qty == null ? null : b.min_unit === 'cf' ? Number(b.min_qty) / 27 : Number(b.min_qty), unit: b.unit || '',
                 cost: b.cost_per_yard, needs_cost_check: !!b.needs_cost_check, lbs_per_yard: p.lbs_per_yard, measure_in_lbs: !!b.measure_in_lbs, measure_in_cf: !!b.measure_in_cf, organic_class: b.organic_class || null,
                 active: !!(p.active && b.in_mixes), notes: '', reserved: [], customerSupplied: false });
    });
    /* Lines can share a product name; "Counted in", then the supplier, tells them apart. */
    function stockLabel(f, m) {
      var k = M.norm(f.name), same = fert.filter(function (x) { return x.id !== f.id && M.norm(x.name) === k; });
      if (!same.length) return f.name;
      var parts = f.unit ? [f.unit] : [], sup = (m.supplier || '').trim();
      if (sup && (!f.unit || same.some(function (x) { return M.norm(x.unit) === M.norm(f.unit); }))) parts.push(sup);
      return f.name + (parts.length ? ' | ' + parts.join(' | ') : '');
    }
    fert.forEach(function (f) {
      var m = fm[f.id]; if (!m || !m.basis) return;
      var c = fc[f.id] || {}, mine = m.owner === 'customer';
      out.push({ id: 'f:' + f.id, source: 'fert', about: m.notes || '', name: (m.mix_name || '').trim() || f.name, stockName: stockLabel(f, m), basis: m.basis,
                 package: m.basis === 'weight' ? 'lb' : m.basis === 'per_yard' ? 'yard' : m.package, yards_per_package: m.yards_per_package,
                 package_cf: m.package_cf, min_lbs: m.min_lbs, by_cf: !!m.by_cf, halves: !!m.halves, supplier: (m.supplier || '').trim(),
                 nextCost: mine || c.next_cost == null ? null : Number(c.next_cost),
                 cost: mine ? 0 : c.cost, needs_cost_check: !mine && !!c.needs_cost_check, lbs_per_yard: m.lbs_per_yard,
                 organic_class: m.organic_class || null, active: !!f.active, notes: mine ? 'Customer-supplied' : '',
                 reserved: rs[f.id] || [], customerSupplied: mine, onHand: f.on_hand, unit: f.unit || '', packedCf: m.packed_cf == null ? null : Number(m.packed_cf), packageLbs: m.package_lbs == null ? null : Number(m.package_lbs), yieldCf: m.yield_cf == null ? null : Number(m.yield_cf) });
    });
    return out.sort(function (a, b) { return a.name.localeCompare(b.name); });
  }
  async function load() {
    var res = await Promise.all([
      core.from('products').select('id,name,category,lbs_per_yard,active,source,notes').order('name'),
      db.from('customers').select('*').order('name'),
      db.from('mixes').select('*').order('name'),
      db.from('mix_ingredients').select('*').order('sort'),
      db.from('settings').select('*'),
      db.from('processing_options').select('*').order('sort'),
      db.from('processing_tiers').select('*').order('from_yards'),
      db.from('orders').select('*').order('number', { ascending: false }),
      core.from('bulk_inventory').select('*'),
      core.rpc('fert_inventory'),
      core.from('fert_items').select('id,basis,package,yards_per_package,package_cf,min_lbs,supplier,lbs_per_yard,mix_name,organic_class,owner,package_lbs,yield_cf,packed_cf,notes,by_cf,halves'),
      core.from('fert_costs').select('*'),
      core.from('fert_reserved').select('*'),
      db.rpc('my_approvals'),
      db.from('mix_sizes').select('*').order('sort')
    ]);
    S.inotes = {};                                      /* shared notes typed this visit; otherwise read off the ingredient */
    S.sizes = (res[14] && !res[14].error && res[14].data) || []; S.sizesErr = res[14] && res[14].error ? friendly(res[14].error) : '';
    S.can = (res[13] && !res[13].error && res[13].data) || {};
    S.ingredients = buildIngredients(must(res[0]), must(res[8]), must(res[9]) || [], must(res[10]), must(res[11]), must(res[12]));
    S.customers = must(res[1]); S.mixes = must(res[2]);
    S.lines = must(res[3]).map(lineRow);
    S.settings = must(res[4])[0] || {};
    var tiers = must(res[6]);
    S.options = must(res[5]).map(function (o) {
      return Object.assign({}, o, { tiers: tiers.filter(function (t) { return t.option_id === o.id; }) });
    });
    S.orders = must(res[7]);
    stampBoard();
  }
  function failScreen(err) {
    var code = err && err.code, m = String((err && err.message) || '');
    var exposed = code === 'PGRST106' || /schema must be one of|invalid schema/i.test(m);
    var missing = code === '42P01' || code === 'PGRST205' || code === 'PGRST202';
    app.innerHTML = '<div class="panel notice"><h2>' + (exposed || missing ? 'One-time setup needed' : 'Couldn\'t load Mix Maker') + '</h2>' +
      (exposed ? '<p class="muted" style="margin:0">In the Production Supabase project, open Project Settings → Data API → ' +
                 'Exposed schemas, add <code>mixmaker</code>, save, then reload this page.</p>'
       : missing ? '<p class="muted" style="margin:0">Run the newest <code>sql/mixmaker_*.sql</code> files in the Production Supabase SQL editor, then reload this page.</p>'
       : '<p>' + esc(R.friendly(err)) + '</p>') + '</div>';
  }
  async function refresh(msg) { await load(); render(); if (msg) toast(msg); }

  /* ================= frame ================= */
  var TABS = ['mixes', 'orders', 'customers', 'settings'];
  function render() {
    if (O) { renderOrder(); return; }
    if (E) { renderEditor(); return; }
    app.innerHTML =
      '<div class="head"><h1>Mix Maker</h1><span class="count" id="count"></span><a class="btn sm invlink" href="../products/#fertilizer" target="_blank" rel="noopener" title="Opens the Fertilizers sheet in the Products tool: what is on hand, at what cost">Inventory on hand &#8599;</a></div>' +
      '<div class="tabs" role="tablist">' + TABS.map(function (t) {
        return '<button class="tab" role="tab" data-tab="' + t + '" aria-selected="' + (S.tab === t) + '">' +
          t.charAt(0).toUpperCase() + t.slice(1) + '</button>';
      }).join('') + '</div><div id="view"></div>';
    $('.tabs').addEventListener('click', function (e) {
      var t = e.target.closest('[data-tab]'); if (!t) return;
      S.tab = t.dataset.tab; S.q = ''; render();
    });
    ({ mixes: mixesView, orders: ordersView, customers: customersView, settings: settingsView })[S.tab]();
  }

  /* ================= mixes ================= */
  function mixesView() {
    $('#view').innerHTML =
      '<div class="tools"><input type="search" id="q" placeholder="Search mix or customer" aria-label="Search mixes">' +
      '<select id="ftype" aria-label="Filter by mix type"><option value="">Goes anywhere</option>' + Object.keys(MIXTYPE).map(function (k) { return '<option value="' + k + '">' + esc(MIXTYPE[k]) + ' mixes</option>'; }).join('') + '</select>' +
      '<span class="sp"></span><button class="btn primary" id="newMix">New mix</button></div>' +
      /* where each mix stands, as tabs: the count on each is for the whole list, whatever is searched */
      '<div class="subtabs" id="fstatus" role="tablist" aria-label="Mixes by status"></div><div id="boardNote"></div><div id="waitNote"></div>' +
      '<div class="scroll"><table><thead><tr><th>Mix</th><th>Customer</th><th class="n">Run sizes</th>' +
      '<th>Status</th><th><span class="sr">Archive or delete</span></th></tr></thead>' +
      '<tbody id="rows"></tbody></table></div>';
    $('#q').value = S.q;
    $('#q').addEventListener('input', function (e) { S.q = e.target.value; mixRows(); });
    $('#fstatus').addEventListener('click', function (e) { var b = e.target.closest('[data-st]'); if (!b) return; S.status = b.dataset.st; mixRows(); });
    $('#ftype').value = S.mtype || ''; $('#ftype').addEventListener('change', function (e) { S.mtype = e.target.value; mixRows(); });
    $('#newMix').addEventListener('click', function () { openEditor(null); });
    $('#waitNote').addEventListener('click', function (e) { if (!e.target.closest('button')) return; S.status = 'pending'; mixRows(); });
    $('#rows').addEventListener('click', function (e) {
      var ar = e.target.closest('[data-arch]'); if (ar) { archiveMixDialog(mixById(ar.dataset.arch)); return; }
      var dm = e.target.closest('[data-delmix]'); if (dm) { deleteMixDialog(mixById(dm.dataset.delmix)); return; }
      var b = e.target.closest('[data-open]'); if (b) openEditor(mixById(b.dataset.open));
    });
    mixRows();
  }
  function mixRows() {
    var q = norm(S.q), floor = Number(S.settings.min_margin) || 0;
    /* Progress through one kind of mix: the kind picked in the filter, or bagger mixes until one is. */
    var ptype = S.mtype || 'bagger', bstate = {};
    S.mixes.forEach(function (m) { if (m.status !== 'archived' && ((m.uses || []).length || m.board_name)) bstate[m.id] = boardState(m); });
    var bids = Object.keys(bstate).filter(function (k) { return (mixById(k).uses || []).indexOf(ptype) !== -1; }), bc = { 'new': 0, started: 0, pending: 0, sizes: 0, done: 0 };
    bids.forEach(function (k) { bc[bstate[k].state]++; });
    $('#boardNote').innerHTML = bids.length ? '<div class="boardbar"><b>' + esc(MIXTYPE[ptype]) + ' mixes: ' + bc.done + ' of ' + bids.length + ' confirmed</b>' +
      '<span>' + bc.sizes + ' approved with a run size still to confirm</span><span>' + bc.pending + ' waiting for ' + esc(STEP.second) + '</span><span>' + bc.started + ' in progress</span><span>' + bc['new'] + ' not started</span>' +
      '<span class="bartrack"><span style="width:' + Math.round(bc.done / bids.length * 100) + '%"></span></span></div>' : '';
    var inType = S.mixes.filter(function (m) { return !S.mtype || (m.uses || []).indexOf(S.mtype) !== -1; });
    var nOf = function (st) { return inType.filter(function (m) { return st === 'open' ? m.status !== 'archived' : st === 'board' ? !!(bstate[m.id] && bstate[m.id].state !== 'done') : m.status === st; }).length; };
    $('#fstatus').innerHTML = [['open', 'All'], ['draft', 'Draft'], ['pending', 'Awaiting ' + STEP.second], ['active', 'Approved'], ['archived', 'Archived'], ['board', 'Run sizes to confirm']].map(function (t) {
      return '<button type="button" class="subtab' + (t[0] === 'board' ? ' aside' : '') + '" role="tab" data-st="' + t[0] + '" aria-selected="' + (S.status === t[0]) + '">' + esc(t[1]) + ' <span class="n">' + nOf(t[0]) + '</span></button>'; }).join('');
    var list = S.mixes.filter(function (m) {
      if (S.mtype && (m.uses || []).indexOf(S.mtype) === -1) return false;
      if (S.status === 'board' ? !(bstate[m.id] && bstate[m.id].state !== 'done') : S.status === 'open' ? m.status === 'archived' : m.status !== S.status) return false;
      return !q || norm(m.name + ' ' + custName(m.customer_id)).indexOf(q) !== -1;
    });
    $('#count').textContent = list.length + ' of ' + S.mixes.length + ' mixes';
    var waitN = S.mixes.filter(function (m) { return m.status === 'pending'; }).length;
    $('#waitNote').innerHTML = waitN && S.status !== 'pending' ? '<button class="link waitlink">' + waitN + ' ' + plural('mix', waitN) + ' waiting for ' + esc(STEP.second) + '\'s approval</button>' : '';
    $('#rows').innerHTML = list.length ? list.map(function (m) {
      var sized = Number(m.default_yards) > 0, w = sized ? work(recipeOfMix(m), m.default_yards) : null;
      var has = w && w.man.rows.length, p = has ? w.price : null, mg = p && w.man.complete ? p.actualMargin : null;
      return '<tr><td><button class="link" data-open="' + esc(m.id) + '">' + esc(m.name) + '</button>' +
        (m.description ? '<span class="sub">' + esc(m.description) + '</span>' : '') +
        (m.uses || []).map(function (u) { return ' <span class="tag">' + esc(MIXTYPE[u] || u) + '</span>'; }).join('') +
        (bstate[m.id] ? (bstate[m.id].state === 'new' ? ' <span class="tag bad">Not started</span>' : '') +
          (bstate[m.id].todo ? ' <span class="tag warn">' + bstate[m.id].todo + ' run ' + plural('size', bstate[m.id].todo) + ' to confirm</span>' : '') : '') +
        '<span class="sub">' + esc(prodLabel(m.processing)) + ' · ' + esc(ORGANIC[m.organic_status] || 'Organic not set') + '</span></td>' +
        '<td>' + (m.customer_id ? esc(custName(m.customer_id)) : '<span class="muted">House mix</span>') + '</td>' +
        /* the sizes the mix is run at; a mix with none listed shows its own size */
        '<td class="n mono">' + (bstate[m.id] && bstate[m.id].sizes.length ? '<span class="rslist">' + bstate[m.id].sizes.map(function (z) {
            return '<span class="rs ' + z.state.key + '" title="' + esc(qty(z.yards) + ' yd, ' + unitsText(z.yards) + ': ' + z.state.label + (z.state.why ? '. ' + z.state.why : '')) + '">' + esc(qty(z.yards)) + ' yd' + (unitsNice(z.yards) ? ' <span class="rsu">' + esc(unitsNice(z.yards)) + '</span>' : '') + '</span>'; }).join('') + '</span>'
          : sized ? esc(qty(m.default_yards)) + ' yd' + (unitsNice(m.default_yards) ? '<span class="sub">' + esc(unitsNice(m.default_yards)) + '</span>' : '') : '<span class="tag">Not set</span>') + '</td>' +
        '<td><span class="tag sttag' + (m.status === 'active' ? ' ok' : m.status === 'pending' ? ' warn' : '') + '">' + esc(MIXST[m.status] || m.status) + '</span></td>' +
        '<td class="actcol">' + (m.status !== 'archived' ? '<button type="button" class="btn sm rowact delmix" data-arch="' + esc(m.id) + '" title="Move this mix to the Archived tab">Archive</button>'
            : S.can.first ? '<button type="button" class="btn sm rowact delmix" data-delmix="' + esc(m.id) + '" title="Delete this archived mix for good">Delete</button>' : '') + '</td></tr>';
    }).join('') : '<tr><td colspan="5" class="empty">' +
      (S.mixes.length ? 'No mixes match.' : 'No mixes yet. Choose New mix to build the first one.') + '</td></tr>';
  }

  /* ================= mix editor ================= */
  function openEditor(mix, copy) {
    var src = mix ? linesOf(mix.id) : [];
    E = {
      id: mix && !copy ? mix.id : null,
      customer_id: mix ? mix.customer_id : null,
      name: mix ? mix.name + (copy ? ' (copy)' : '') : '',
      description: mix ? mix.description : '',
      status: mix && !copy ? mix.status : 'draft',
      yards: mix && mix.default_yards != null ? qty(mix.default_yards) : '',
      yards0: mix && !copy && Number(mix.default_yards) > 0 ? Number(mix.default_yards) : 0,
      batches: mix && mix.batches ? String(mix.batches) : '',
      multiplier: mix ? qty(mix.multiplier, 4) : '1',
      processing: mix ? (mix.processing || []).slice() : [],
      margin: mix && mix.target_margin != null ? qty(mix.target_margin) : '',
      freight: mix && Number(mix.freight) ? qty(mix.freight) : '',
      other: mix ? otherIn(mix.other_charges) : [],
      price: mix && mix.price_per_yard != null ? String(mix.price_per_yard) : '',
      priceBag: mix && mix.price_per_bag != null ? String(mix.price_per_bag) : '',
      priceTote: mix && mix.price_per_tote != null ? String(mix.price_per_tote) : '',
      organic: mix && mix.organic_status ? mix.organic_status : '',
      uses: mix && Array.isArray(mix.uses) ? mix.uses.slice() : [],
      purpose: mix && mix.purpose ? mix.purpose : '', open: {}, fix: {}, fixAll: false, act: {}, seen: null,
      bagSize: mix && Number(mix.bag_size_cf) ? Number(mix.bag_size_cf) : 1.5,
      toteSize: mix && Number(mix.tote_size_yd) ? Number(mix.tote_size_yd) : 2,
      notes: mix ? mix.notes : '',
      blenderNotes: mix ? mix.blender_notes || '' : '',
      lines: src.map(function (l) { return lineOf(l, l.amount == null ? '' : String(Number(l.amount))); })
    };
    /* Reopen on the run size that was on screen when this mix was last saved here, so the numbers read as they were left. */
    if (E.id) { try { var lastRun = window.localStorage.getItem('mm.run.' + E.id); if (lastRun && sizesOf(E.id).some(function (z) { return z.id === lastRun; })) E.runId = lastRun; } catch (e) { /* no storage: the mix size shows */ } }
    /* batches chosen on the run size that is the mix's own size count for the mix too */
    if (E.id && !(Math.round(num(E.batches)) >= 1)) {
      var tw = sizesOf(E.id).filter(function (z) { return num(E.yards) > 0 && Math.abs(Number(z.yards) - num(E.yards)) < 0.005 && Number(z.batches) >= 1; })[0];
      if (tw) E.batches = String(tw.batches);
    }
    swapIn(); refreshLock();
    var fresh = !!copy;
    O = null; render(); window.scrollTo(0, 0);
    if (E) E.savedSig = fresh ? '' : editSig();           /* taken once the page has drawn, so nothing the draw fills in counts as a change */
    barState();
  }
  /* ---------- unsaved changes, and autosave ----------
     editSig() is everything Save would write, as one string; the mix has unsaved changes when it differs from
     what was last saved. A draft that has been saved once saves itself a moment after the typing stops. An
     approved mix does not (any change to its recipe sends it back to draft), and neither does a brand-new mix
     until its first Save: both show "Unsaved changes" and ask before the page is left. */
  var autoTimer = null, checkTimer = null, autoBusy = null;
  function editSig() {
    stash();
    return JSON.stringify([E.name, E.description, E.customer_id, E.yards, E.batches, E.multiplier, E.processing, E.margin, E.freight, E.other, E.price, E.priceBag, E.priceTote,
      E.organic, E.notes, E.uses, E.bagSize, E.toteSize,
      E.lines.map(function (l) { return [l.ingredient_id, l.baseA, l.baseF, l.bySize, l.packs, l.unit, l.supplier, l.round, l.costs, l.use_large !== false, l.name]; })]);
  }
  function isDirty() { return !!E && E.savedSig !== undefined && editSig() !== E.savedSig; }
  function canAuto() { return !!E && !!E.id && E.status === 'draft'; }
  function barState() {
    var el = $('#barState'); if (!el || !E) return;
    var d = isDirty();
    el.textContent = E.autoState === 'saving' ? 'Saving…'
      : d ? 'Unsaved changes' + (canAuto() ? (E.autoWhy ? ' · not autosaved: ' + E.autoWhy : '') : E.id ? ' · approved mixes are not autosaved' : ' · autosave starts after the first Save')
      : E.autoState === 'saved' ? 'All changes saved ' + E.autoAt : E.autoState === 'failed' ? 'Autosave failed: ' + E.autoWhy : '';
    el.className = 'barstate' + (d || E.autoState === 'failed' ? ' dirty' : '');
  }
  function checkDirty() {
    if (!E || E.savedSig === undefined) return;
    var d = isDirty(); barState();
    clearTimeout(autoTimer);
    if (d && canAuto()) autoTimer = setTimeout(autoSave, 2500);
  }
  function touched() { if (!E) return; clearTimeout(checkTimer); checkTimer = setTimeout(checkDirty, 60); }
  ['input', 'change', 'click'].forEach(function (ev) { document.addEventListener(ev, touched, true); });
  window.addEventListener('beforeunload', function (e) { if (isDirty()) { e.preventDefault(); e.returnValue = ''; } });
  function autoSave() {
    clearTimeout(autoTimer);
    if (!canAuto() || !isDirty()) return Promise.resolve();
    if (autoBusy) return autoBusy.then(autoSave);
    autoBusy = saveMix('auto').then(function () { autoBusy = null; barState(); }, function () { autoBusy = null; });
    return autoBusy;
  }
  /* Leaving the editor: a draft is saved on the way out; anything else that would be lost is asked about. */
  async function closeEditor() {
    clearTimeout(autoTimer); clearTimeout(checkTimer);
    if (E && isDirty()) {
      if (canAuto()) await autoSave();
      if (E && isDirty() && !window.confirm('This mix has changes that are not saved' + (E.autoWhy ? ' (' + E.autoWhy + ')' : '') + '. Leave without saving them?')) { barState(); return; }
    }
    E = null; render();
  }
  /* In the editor each line shows the numbers of the size on screen. Behind them it keeps the recipe's own
     (baseF, baseA) and each run size's own (bySize). stash() files what is on screen where it belongs;
     swapIn() puts a size's numbers on screen. */
  function runKey() {
    if (!E || !E.runId) return '';
    var z = (S.sizes || []).find(function (x) { return x.id === E.runId; });
    return z && !(num(E.yards) > 0 && Math.abs(num(E.yards) - Number(z.yards)) < 0.005) ? sizeKey(z.yards) : '';
  }
  function stash() {
    if (!E) return;
    var k = runKey(), byId = ingMap();
    E.lines.forEach(function (l) {
      if (!l.bySize) l.bySize = {};
      if (!('baseA' in l)) { l.baseA = l.amount; l.baseF = l.factor; return; }
      var ing = ingOf(l, byId), dose = !!ing && ing.basis === 'weight';
      if (!k) { l.baseA = l.amount; l.baseF = l.factor; return; }
      if (!dose || !(num(l.baseA) > 0)) l.baseA = l.amount;            /* a percent is the recipe's; so is the first dose a new line gets */
      var o = {}, had = l.bySize[k] || {};               /* once a size has a number of its own it keeps one, even when it matches the recipe's */
      if (l.factor !== '' && l.factor != null && (had.f != null || had.h === 1 || String(l.factor) !== String(l.baseF == null ? '' : l.baseF))) o.f = l.factor;   /* a volume typed here is this size's own even when it matches the recipe's */
      if (dose && num(l.amount) > 0 && (had.a != null || num(l.amount) !== num(l.baseA))) o.a = l.amount;
      if (o.f != null && had.h != null) o.h = had.h;     /* 1: the volume was typed; 0: only a working loss factor */
      if (had.w != null && had.w !== '') o.w = had.w;    /* the working loss factor a typed volume started from */
      if (Object.keys(o).length) l.bySize[k] = o; else delete l.bySize[k];
    });
  }
  function swapIn() {
    var k = runKey();
    E.lines.forEach(function (l) {
      if (!('baseA' in l)) { l.baseA = l.amount; l.baseF = l.factor; }
      var o = k && l.bySize ? l.bySize[k] : null;
      l.factor = o && o.f != null && o.f !== '' ? o.f : l.baseF;
      l.amount = o && o.a != null && o.a !== '' ? String(o.a) : l.baseA;
    });
  }
  /* A bulk material's volume is typed, not worked out. The target % and the working loss factor only suggest a
     volume, shown grey in the empty Total and Per batch boxes; the number somebody types there is the actual, and the
     actual loss factor is worked back from it. Once typed it stays, whatever the target % or working loss factor do
     later, until it is retyped, cleared or Recalculate is pressed. Kept with the line, under the size's yards or under
     "base" for the mix size:  h 0 = only a working loss factor (anything else with a factor of its own is a typed
     volume);  w = the working loss factor a typed volume started from. */
  function holdKey() { return runKey() || 'base'; }
  function setHold(l, on) {
    if (!l.bySize) l.bySize = {};
    var k = holdKey(), ent = Object.assign({}, l.bySize[k] || {});
    ent.h = on ? 1 : 0; l.bySize[k] = ent;
  }
  function heldAt(l, k) {
    var b = l.bySize || {};
    if (k && k !== 'base') { var o = b[k]; return !!o && o.f != null && o.f !== '' && o.h !== 0; }
    /* a line that had a loss factor of its own before volumes had to be typed counts as typed: that is how it got one */
    var f = num(k === 'base' ? l.baseF : l.factor); return f > 0 && (b.base || {}).h !== 0;
  }
  function workingOf(l) { var e = (l.bySize || {})[holdKey()]; return e && e.w != null ? String(e.w) : ''; }
  /* Let go of a typed volume: the line is a suggestion again, from its working loss factor. */
  function releaseHold(l) {
    stash();
    var k = runKey(), w = workingOf(l);
    if (k) { if (num(w) >= 0.5 && num(w) <= 3) l.bySize[k] = { f: w, h: 0 }; else delete l.bySize[k]; }
    else { l.factor = num(w) >= 0.5 && num(w) <= 3 ? w : ''; l.baseF = l.factor; if (l.factor) l.bySize.base = { h: 0 }; else delete l.bySize.base; }
    swapIn();
  }
  function isLoose(ing) { return !!ing && ing.basis === 'volume' && !ing.group; }
  function heldHere(l) { return heldAt(l, runKey()); }
  /* The percent box is about to be typed in: remember the percent and every held loss factor, so each new percent
     can be worked from where it started (and not from the half-typed numbers in between). */
  function pctSnap(l) {
    stash();
    var by = {}; Object.keys(l.bySize || {}).forEach(function (k) { if (k !== 'base' && heldAt(l, k)) by[k] = l.bySize[k].f; });
    l.pctSnap = { p0: num(l.baseA), base: heldAt(l, 'base') ? l.baseF : null, by: by };
  }
  function holdThrough(l, p1) {
    var sn = l.pctSnap; l.holdNote = '';
    if (!sn || !(sn.p0 > 0) || !(p1 > 0)) return;
    stash();
    var keep = function (f0) { var v = M.round(num(f0) * sn.p0 / p1, 8); if (v >= 0.5 && v <= 3) return String(v); l.holdNote = 'A typed amount could not be kept at this percent: it would need a loss factor outside 0.5 to 3.'; return f0; };
    if (sn.base != null) l.baseF = keep(sn.base);
    Object.keys(sn.by).forEach(function (k) { if (l.bySize[k]) l.bySize[k].f = keep(sn.by[k]); });
    var k = runKey(), o = k ? l.bySize[k] : null;
    l.factor = o && o.f != null && o.f !== '' ? o.f : l.baseF;
  }
  document.addEventListener('focusin', function (e) {
    var id = E && e.target && e.target.dataset ? e.target.dataset.amt : null; if (!id) return;
    var l = E.lines.find(function (x) { return x.ingredient_id === id; }), ing = l && ingOf(l, ingMap());
    if (l && ing && ing.basis === 'volume' && !ing.group) pctSnap(l); else if (l) l.pctSnap = null;
  });
  document.addEventListener('click', function (e) {
    var rc = E && e.target.closest ? e.target.closest('[data-recalc]') : null; if (!rc) return;
    var l = E.lines.find(function (x) { return x.ingredient_id === rc.dataset.recalc; }); if (!l) return;
    releaseHold(l); drawCalc();
  });
  /* Work on another size (or '' for the mix's own): what is on screen is filed first. */
  function setRun(id) { stash(); E.runId = id || ''; swapIn(); refreshLock(); }
  /* A confirmed run size is locked: its numbers, and the recipe behind them, cannot be changed while it is on screen.
     Unlocking clears the confirmation (for the size the recipe is approved at, the approval), so it is a draft again.
     Worked out when a size comes on screen and after a save, a confirmation or an unlock: never while typing. */
  function refreshLock() {
    if (!E) return;
    E.lockStale = false; E.lock = null;
    if (!E.id) return;
    var mix = mixById(E.id) || {}, z = E.runId ? S.sizes.find(function (x) { return x.id === E.runId; }) : null, baseY = num(E.yards);
    var onBase = !z || (baseY > 0 && Math.abs(Number(z.yards) - baseY) < 0.005);
    if (onBase) {
      if (mix.status === 'active' || mix.status === 'pending') E.lock = { base: true, yards: baseY, label: mix.status === 'active' ? 'Approved' : 'Approved, waiting for ' + STEP.second };
    } else if (z.confirmed_at && sizeCheck(editorRecipe(), baseY, z).done) E.lock = { base: false, id: z.id, yards: Number(z.yards), label: 'Confirmed' };
  }
  function applyLock() {
    var on = !!(E && E.lock), root = $('#view') || document.body;
    Array.prototype.forEach.call(document.querySelectorAll('[data-lk]'), function (x) { if (!on) { x.disabled = false; x.removeAttribute('data-lk'); } });
    Array.prototype.forEach.call(document.querySelectorAll('.lockable'), function (x) { x.classList.toggle('islocked', on); });
    if (!on) return;
    var sel = '[data-sec="bulk"] input,[data-sec="bulk"] select,[data-sec="bulk"] button,[data-sec="adds"] input,[data-sec="adds"] select,[data-sec="adds"] button,' +
      '[data-sec="size"] input,[data-sec="prod"] input,[data-sec="org"] input,[data-sec="org"] select,#runStrip [data-zedit],#runStrip [data-zsave]';
    Array.prototype.forEach.call(document.querySelectorAll(sel), function (x) {
      if (x.closest('.nbar') || x.closest('.notesrow') || x.closest('.sect') || x.matches('[data-ntoggle],[data-nhist],[data-dtoggle],[data-szshow]')) return;   /* notes can still be read and written */
      if (x.disabled && !x.hasAttribute('data-lk')) return;
      x.disabled = true; x.setAttribute('data-lk', '1');
    });
  }
  function unlockDialog() {
    if (!E || !E.lock) return;
    var lk = E.lock, id = E.id, can = S.can.first || S.can.second;
    var m = openModal('<h2>Unlock this run size</h2><p style="margin:0"><b>Unlock the ' + esc(qty(lk.yards)) + ' yd run size?</b> ' +
      (lk.base ? 'The recipe is approved at this size, so unlocking sends the mix back to draft. It has to be approved again after the edits' + ((mixById(id) || {}).second_approved_by ? ', and ' + esc(STEP.second) + '\'s approval is cleared' : '') + '.'
        : 'It goes back to draft and has to be confirmed again after the edits. The other run sizes stay as they are.') + '</p>' +
      '<div class="hint" id="ul-hint" role="alert">' + (can ? '' : 'Your sign-in is not set up to unlock a run size.') + '</div>' +
      '<div class="actions">' + (can ? '<button class="btn primary" id="ul-ok">Unlock to edit</button>' : '') + '<button class="btn" id="ul-cancel">Keep it locked</button></div>');
    $('#ul-cancel', m).addEventListener('click', closeModal);
    if (can) $('#ul-ok', m).addEventListener('click', async function () {
      this.disabled = true;
      try {
        if (isDirty()) { this.disabled = false; $('#ul-hint', m).textContent = 'Save your other changes first, then unlock.'; return; }
        if (lk.base) {
          must(await db.from('mixes').update({ status: 'draft' }).eq('id', id));
          closeModal(); E = null; await load(); openEditor(mixById(id)); toast('Unlocked. The mix is a draft again: approve it after the edits.');
        } else {
          must(await db.rpc('unconfirm_mix_size', { p_size: lk.id }));
          S.sizes = must(await db.from('mix_sizes').select('*').order('sort'));
          closeModal(); refreshLock(); drawLines(); drawCalc(); toast('Unlocked. The ' + qty(lk.yards) + ' yd run size is a draft again: confirm it after the edits.');
        }
      } catch (err) { this.disabled = false; $('#ul-hint', m).textContent = friendly(err); }
    });
  }
  function baseLine(l) { return Object.assign({}, l, { factor: l.baseF, amount: l.baseA }); }
  function cleanLines() {
    stash();
    return E.lines.filter(function (l) { return num(l.baseA) > 0; })
      .map(function (l) { return lineOf(baseLine(l), num(l.baseA)); });
  }
  /* An addition is a quantity at a price. Ones saved before that were a single amount: one at that price. */
  function otherIn(list) {
    return (list || []).map(function (c) {
      var price = c.price != null ? c.price : c.amount;
      return { label: c.label || '', qty: String(c.qty != null ? c.qty : 1), price: price == null ? '' : String(price) };
    });
  }
  function cleanOther(list) {
    return list.filter(function (c) { return (c.label || '').trim() || num(c.price) > 0; }).map(function (c) {
      var q = num(c.qty) > 0 ? num(c.qty) : c.qty.trim() === '' ? 1 : 0, pr = num(c.price) > 0 ? num(c.price) : 0;
      return { label: (c.label || '').trim(), qty: q, price: pr, amount: M.money(q * pr) };
    });
  }
  function editorRecipe() {
    return { multiplier: num(E.multiplier) > 0 ? num(E.multiplier) : 1, baseYards: num(E.yards) > 0 ? num(E.yards) : 0, processing: E.processing, margin: marginOf(E.margin),
             freight: num(E.freight) > 0 ? num(E.freight) : 0, other: cleanOther(E.other), price: num(E.price), lines: cleanLines(), customerId: E.customer_id || null, organic: E.organic || '',
             batchesFor: function (Y) {
               var z = E.id ? sizesOf(E.id).filter(function (x) { return Math.abs(Number(x.yards) - Y) < 0.005; })[0] : null;
               if (E.runId) { var run = sizesOf(E.id).filter(function (x) { return x.id === E.runId; })[0]; if (run && Math.abs(Number(run.yards) - Y) < 0.005) return Number(run.batches) || 0; }
               if (num(E.yards) > 0 && Math.abs(num(E.yards) - Y) < 0.005) return Math.round(num(E.batches)) || (z ? Number(z.batches) || 0 : 0);
               return z ? Number(z.batches) || 0 : 0;
             } };
  }

  function priceBoxHtml(prefix, ladderOnly) {
    if (ladderOnly) return '<div class="pricebox"><dl class="break" id="' + prefix + 'Break"></dl></div>';
    return '<div class="pricebox"><dl class="break" id="' + prefix + 'Break"></dl>' +
      '<label class="field">Final price per yard<input id="' + prefix + 'Price" inputmode="decimal" placeholder="0.00" autocomplete="off">' +
      '<small id="' + prefix + 'PriceNote"></small></label></div>';
  }
  /* Under the Pricing heading: whether this price is on on-hand costs throughout, or which
     costs were typed over in the recipe. The costs themselves are changed on the ingredient rows. */
  function drawEdits(prefix, list) {
    var box = $('#' + prefix + 'Edits'); if (!box) return;
    list = list || [];
    box.className = 'costbasis' + (list.length ? ' inc' : ' quiet');
    box.innerHTML = !list.length ? 'Priced with the <b>on-hand cost</b> of every ingredient. To price with a different cost, type it in the recipe\'s Cost each column.'
      : '<span class="glabel">' + list.length + ' ' + plural('cost', list.length) + ' changed from on hand for this mix</span>' +
        '<table class="cbtable"><thead><tr><th>Ingredient</th><th class="n">On hand</th><th class="n">Used in this price</th></tr></thead><tbody>' +
        list.map(function (x) {
          return '<tr><td>' + esc(x.name) + '</td><td class="n mono">' + esc(unitCost(x.was)) + ' <span class="muted">/ ' + esc(x.unit) + '</span></td>' +
            '<td class="n mono used">' + esc(unitCost(x.now)) + ' <span class="muted">/ ' + esc(x.unit) + '</span></td></tr>';
        }).join('') + '</tbody></table>';
  }
  /* The cost-to-price ladder, the same on a mix and on an order. */
  function drawBreak(prefix, w, margin) {
    var p = w.price, has = w.man.rows.length > 0, floor = Number(S.settings.min_margin) || 0;
    function line(k, v, cls) { return '<dt class="' + (cls || '') + '">' + k + '</dt><dd class="mono ' + (cls || '') + '">' + v + '</dd>'; }
    $('#' + prefix + 'Break').innerHTML = !has ? '<dt class="muted">Add ingredients to see the price.</dt><dd></dd>' :
      line('Ingredients' + ((w.edited || []).length ? ' <span class="tag warn">' + w.edited.length + ' ' + plural('cost', w.edited.length) + ' changed</span>' : ''), esc(money(w.man.cost))) +
      line('Production', esc(money(w.prod.cost))) +
      line('Cost', esc(money(p.subtotal)) + ' <span class="muted">· ' + esc(money(p.costPerYard)) + ' / yd</span>', 'sum') +
      line('With ' + esc(qty(margin)) + '% margin', esc(money(p.finalTotal))) +
      line('Freight and additions', esc(money(p.passThrough))) +
      line('Suggested total', esc(money(p.grandTotal)) + ' <span class="muted">· ' + esc(money(p.suggestedPerYard)) + ' / yd</span>', 'sum') +
      (!w.man.complete ? line('<span class="tag bad">Incomplete</span>', 'An ingredient has no cost, so these totals are short.') : '') +
      (w.man.unchecked ? line('<span class="tag warn">Check costs</span>', 'Uses a cost that has not been checked.') : '');
    var note = $('#' + prefix + 'PriceNote'); if (!note) return;
    if (p.actualMargin == null || !w.man.complete) { note.textContent = has ? 'Round the suggested price and enter it here.' : ''; note.className = ''; }
    else {
      note.textContent = money(p.orderTotal) + ' for ' + qty(w.man.finishedYards) + ' yd · ' + p.actualMargin.toFixed(1) + '% margin' +
        (p.actualMargin < floor ? ' — under the ' + qty(floor) + '% minimum' : '');
      note.className = p.actualMargin < floor ? 'badtext' : '';
    }
  }
  function otherRowsHtml(list) {
    return list.map(function (c, k) {
      var line = num(c.price) > 0 ? money((num(c.qty) > 0 ? num(c.qty) : c.qty.trim() === '' ? 1 : 0) * num(c.price)) : '—';
      return '<div class="otherrow"><input data-ol="' + k + '" value="' + esc(c.label) + '" placeholder="What it is" aria-label="Addition description" autocomplete="off">' +
        '<input class="numin" data-oq="' + k + '" value="' + esc(c.qty) + '" inputmode="decimal" placeholder="Qty" aria-label="Addition quantity">' +
        '<input class="numin" data-op="' + k + '" value="' + esc(c.price) + '" inputmode="decimal" placeholder="Price each" aria-label="Addition price each">' +
        '<span class="mono otot" data-ot="' + k + '">' + esc(line) + '</span>' +
        '<button type="button" class="btn sm" data-orm="' + k + '" aria-label="Remove addition">Remove</button></div>';
    }).join('');
  }
  /* Freight + other additions inputs, shared by the mix and the order. */
  function wirePass(box, state, changed) {
    function draw() { $('[data-other]', box).innerHTML = otherRowsHtml(state.other); }
    draw();
    box.addEventListener('input', function (e) {
      var t = e.target;
      if (t.dataset.ol != null) state.other[+t.dataset.ol].label = t.value;
      else if (t.dataset.oq != null || t.dataset.op != null) {
        var k = t.dataset.oq != null ? +t.dataset.oq : +t.dataset.op, c = state.other[k];
        if (t.dataset.oq != null) c.qty = t.value; else c.price = t.value;
        var q = num(c.qty) > 0 ? num(c.qty) : c.qty.trim() === '' ? 1 : 0;
        $('[data-ot="' + k + '"]', box).textContent = num(c.price) > 0 ? money(q * num(c.price)) : '—';
      }
      else if (t.dataset.freight != null) state.freight = t.value;
      else return;
      changed();
    });
    box.addEventListener('click', function (e) {
      var rm = e.target.closest('[data-orm]'), add = e.target.closest('[data-oadd]');
      if (rm) { state.other.splice(+rm.dataset.orm, 1); draw(); changed(); }
      if (add) { state.other.push({ label: '', qty: '1', price: '' }); draw(); var all = box.querySelectorAll('[data-ol]'); all[all.length - 1].focus(); }
    });
  }
  function passHtml(freight) {
    return '<label class="field">Freight<input data-freight inputmode="decimal" placeholder="0.00" autocomplete="off" value="' + esc(freight) + '">' +
      '<small>Passed through with no margin.</small></label>' +
      '<div class="field">Other additions<div class="otherhead"><span>What it is</span><span>Qty</span><span>Price each</span><span>Total</span><span></span></div><div data-other></div><div><button type="button" class="btn sm" data-oadd>Add an addition</button></div></div>';
  }

  function renderEditor() {
    function pick(id, list, unit) {
      return '<label class="vsize">Size <select id="' + id + '">' + list.map(function (b) { return '<option value="' + b + '">' + b + ' ' + unit + '</option>'; }).join('') + '</select></label>';
    }
    function vrow(k, id, sub) {
      return '<div class="vrow"><span class="k">' + k + '</span><span class="v mono" id="' + id + '"></span></div>' + (sub ? '<span class="sub vsub" id="' + sub + '"></span>' : '');
    }
    function vcol(key, title, id, size, weights) {
      return '<div class="vessel"><h3>' + title + '</h3>' + size +
        vrow('Suggested', 'v-' + key + '-sug') +
        '<label class="vrow"><span class="k">Final price</span><input class="numin" id="' + id + '" inputmode="decimal" autocomplete="off"></label>' +
        vrow('Margin', 'v-' + key + '-margin') +
        '<div class="vrow vtotal"><span class="k">Total</span><span class="v mono" id="v-' + key + '-total"></span></div><span class="sub vsub" id="v-' + key + '-count"></span>' +
        weights + '</div>';
    }
    app.innerHTML =
      '<div class="editor">' +
      '<div class="head"><button class="link" id="back">&#8249; All mixes</button><a class="btn sm invlink" href="../products/#fertilizer" target="_blank" rel="noopener" title="Opens the Fertilizers sheet in the Products tool: what is on hand, at what cost">Inventory on hand &#8599;</a></div>' +
      '<div class="head"><h1 id="title"></h1><span class="tag" id="stTag"></span><span class="tag" id="orgTag" hidden></span></div>' +
      '<div class="panel apprbox" id="apprBox"></div>' +
      '<div class="panel orgpanel" data-sec="org"><div class="sect"><h2>Natural &amp; Organic or Non-Organic</h2><span class="muted">Choose this first. It decides which screen the mix runs on, and so how much fits in a batch.</span></div>' +
      '<div class="orgchoices" id="orgList"></div><small id="orgNote"></small></div>' +

      '<div class="panel"><div class="grid2">' +
      '<label class="field">Mix name<input id="name" maxlength="160" autocomplete="off"></label>' +
      '<div class="field"><label for="cust">Customer</label><div class="picker">' +
      '<input id="cust" autocomplete="off" placeholder="Type to find or add a customer">' +
      '<div class="picklist" id="custList" hidden></div></div><small id="custNote"></small></div>' +
      '<fieldset class="field usebox"><legend>Where this mix goes</legend><div id="useList">' + Object.keys(MIXTYPE).map(function (k) {
        return '<label class="chk" title="' + esc(MIXTYPE_HELP[k]) + '"><input type="checkbox" data-use="' + k + '"> ' + esc(MIXTYPE[k]) + '</label>'; }).join('') + '</div><small>Tick every one that applies.</small></fieldset>' +
      '<label class="field">Description<input id="desc" maxlength="300" autocomplete="off"></label>' +
      '<label class="field" style="grid-column:1/-1">What this mix is for<textarea id="purpose" rows="2" maxlength="2000" placeholder="What it has to do, who it is for, and anything that shaped the recipe"></textarea>' +
      '<small>Notes on each ingredient are under the Notes button on its line. <span class="nstate"></span>' + (E.id ? ' <button type="button" class="linkbtn" id="noteHist">See every note written on this mix</button>' : '') + '</small></label>' +
      '<label class="field">Status<select id="status"></select><small>Approval is given with the buttons at the bottom of the page.</small></label>' +
      '</div></div>' +

      '<div class="panel" data-sec="size"><div class="sect"><h2>Run size</h2><span class="muted">The yards and batches of the run size being worked on. Choose or add run sizes under Run sizes.</span></div>' +
      '<div class="grid2 sizegrid"><label class="field">Finished yards<input id="yards" inputmode="decimal" autocomplete="off" placeholder="e.g. 40"><small id="yardUnits"></small></label>' +
      '<div class="field"><label for="batches">Batches</label><input id="batches" inputmode="numeric" autocomplete="off" aria-describedby="batchHelp"><small id="batchHelp"></small></div>' +
      '<div class="field">At this size<div class="readout" id="sizeOut"></div><small id="sizeNote"></small></div></div></div>' +

      '<div class="panel" id="sizesPanel" hidden><div class="sect"><h2>Run sizes</h2><span class="muted">The sizes this mix is run at. Click a card to work on the mix at that size: the batches, packages and costs below all switch to it.</span></div>' +
      '<div class="runstrip" id="runStrip" hidden></div>' +
      '<div id="sizeSum" class="sizesum"></div>' +
      '<div class="scroll"><table><thead><tr><th class="n">Run size</th><th>Batches</th><th>Partial packages at this size</th><th>Status</th><th></th></tr></thead><tbody id="sizeRows"></tbody></table></div>' +
      '<div class="addbar"><label class="inline">Add a run size <input class="numin" id="sizeNew" inputmode="decimal" autocomplete="off"> yd</label><button class="btn sm" id="sizeAdd">Add</button><span class="hint" id="sizeHint" role="alert"></span></div></div>' +
      '<div class="panel" data-sec="prod"><div class="sect"><h2>Production</h2><span class="muted">How the mix is made, and where it can be made.</span></div>' +
      '<fieldset class="choices"><legend>How it is made</legend><div id="procList"></div><small id="procNote"></small></fieldset>' +
      '<label class="field blendfield">Notes for the blender operator<textarea id="blenderNotes" rows="3" maxlength="4000" placeholder="e.g. Load the bark first. Wet the peat before it goes in. Blend 4 minutes."></textarea>' +
      '<small id="blenderState">' + (E.id ? 'Printed on the order sheet. Saved when you leave the box; changing these notes does not affect approval.' : 'Printed on the order sheet. Saved with the mix.') + '</small></label></div>' +

      /* Bulk materials and additives: two parts of one recipe, in one frame. */
      '<div class="panel recipe"><div class="batchbar" id="batchBar" aria-live="polite"></div><div class="part" data-sec="bulk"><div class="sect"><h2>Bulk materials</h2>' +
      '<span class="muted">Type each material\'s target percent and working loss factor: together they suggest a volume, shown grey in the Total and Per batch boxes. Then type the volume to use; the actual loss factor is worked back from it. Bags, bales and totes are worked out in whole packages per batch. Cost each starts at the on-hand cost; type over it to price this mix differently.</span>' +
      '<span class="sp"></span><button type="button" class="linkbtn" id="fixAll"></button><span class="mono" id="pctTotal"></span></div>' +
      '<div class="lfbar"><label class="lfbox">Volume Loss Factor, applied <input class="numin" id="mult" inputmode="decimal" autocomplete="off">' +
      '<small>Fills in the Loss factor box on every bulk material. Change a line\'s own box to set it apart. 1.3 means 40 finished yards takes 52 yards of that material.</small></label>' +
      '<div class="lfbox">Volume Loss Factor, actual for this mix <span class="readout mono" id="multActual">—</span>' +
      '<small id="multNote"></small></div></div>' +
      '<div class="scroll"><table class="flow"><thead><tr class="grp"><th></th><th colspan="2" class="g-work" title="What the rep types to set the target: run size × loss factor × target %">Working</th>' +
      '<th colspan="3" class="g-act" title="What really goes into the mix once packages or amounts are settled">Actual</th><th class="g-hand"></th><th colspan="3" class="g-price" title="Preliminary pricing: what each unit costs and what the line comes to">Pricing</th></tr>' +
      '<tr><th>Ingredient</th><th class="n">Target %<br>of mix</th><th class="n">Loss<br>factor</th><th class="n" title="The real share this line is of all the bulk material going in, after loss factors and package sizes">Actual %<br>of mix</th><th class="n">Total<br>yd</th>' +
      '<th class="n">Per batch<br>yd</th><th class="n">On hand</th><th class="n">Cost<br>each</th><th class="n">Line<br>cost</th><th></th></tr></thead><tbody id="bulkBody"></tbody>' +
      '<tfoot><tr><td>All bulk materials</td><td class="n mono" id="bPct"></td><td class="n mono" id="bLf"></td><td class="n mono" id="bAct"></td><td class="n mono" id="bTot"></td>' +
      '<td class="n mono" id="bPer"></td><td></td><td></td><td class="n mono" id="bCost"></td><td></td></tr></tfoot></table></div>' +
      '<div class="addrow"><button type="button" class="btn primary addbtn" id="addBulk">+ Add bulk materials</button><button type="button" class="btn" data-custom="cf" title="For something that is not on the list yet. It is added to the Products tool as well.">+ New ingredient not on the list</button></div>' +
      '<small class="from">Bulk materials come from <a href="../products/#bulk">Bulk Inventory</a> and packaged ones from <a href="../products/#fertilizer">Fertilizers</a>, in the Products tool.</small></div>' +

      '<div class="part" data-sec="adds"><div class="sect"><h2>Additives</h2>' +
      '<span class="muted">Dosed to finished yards, so the Volume Loss Factor never touches them. Type any one of the three.</span></div>' +
      '<div class="scroll"><table><thead><tr><th>Ingredient</th><th class="n">Lbs per yd</th><th class="n">Total, lb</th>' +
      '<th class="n">Per batch, lb</th><th class="n">On hand</th><th class="n">Cost each</th><th class="n">Cost</th><th></th></tr></thead><tbody id="addBody"></tbody>' +
      '<tfoot><tr><td>All additives</td><td></td><td class="n mono" id="aTot"></td><td class="n mono" id="aPer"></td>' +
      '<td></td><td></td><td class="n mono" id="aCost"></td><td></td></tr></tfoot></table></div>' +
      '<div class="addrow"><button type="button" class="btn primary addbtn" id="addAdd">+ Add additives</button><button type="button" class="btn" data-custom="lb" title="For something that is not on the list yet. It is added to the Products tool as well.">+ New ingredient not on the list</button></div>' +
      '<small class="from">Additives come from <a href="../products/#fertilizer">Fertilizers</a> in the Products tool.</small></div>' +
      '<div class="recipefoot"><span>All ingredients</span><span class="mono" id="rCost"></span></div></div>' +

      '<div class="panel" data-sec="price"><div class="sect"><h2>Pricing</h2></div><div class="costbasis" id="mEdits"></div><div class="grid2">' +
      '<div class="stack"><label class="field">Target margin, %<input id="margin" inputmode="decimal" autocomplete="off">' +
      '<small>Margin on the selling price. Blank uses the default.</small></label>' +
      '<div class="stack" id="passBox">' + passHtml(E.freight) + '</div></div>' +
      priceBoxHtml('m', true) + '</div>' +
      '<div class="vessels">' +
      vcol('yard', 'Per yard', 'mPrice', '<span class="vsize muted">1 cubic yard</span>', vrow('Weight of a yard', 'v-yard-weight')) +
      vcol('bag', 'Per bag', 'mPriceBag', pick('bagSize', BAG_SIZES, 'cu ft'), vrow('Weight of a bag', 'v-bag-weight') + vrow('Weight of a pallet', 'v-bag-pallet', 'v-bag-palletn')) +
      vcol('tote', 'Per tote', 'mPriceTote', pick('toteSize', TOTE_SIZES, 'yd'), vrow('Weight of a tote', 'v-tote-weight')) + '</div>' +
      '<small id="mPriceNote"></small></div>' +

      '<label class="field">Notes<textarea id="notes" rows="2" maxlength="2000"></textarea></label>' +
      '<div class="hint" id="hint" role="alert"></div>' +
      '<div class="actions"><button class="btn primary" id="save">' + (E.status === 'draft' ? 'Save draft' : 'Save mix') + '</button>' +
      (E.status === 'draft' && S.can.first ? '<button class="btn addbtn" id="approve1">Approve and send to ' + esc(STEP.second) + '</button>' : '') +
      (E.status === 'pending' && S.can.second ? '<button class="btn addbtn" id="approve2">Approve (' + esc(STEP.second) + ')</button>' : '') +
      (E.status === 'pending' && (S.can.first || S.can.second) ? '<button class="btn" id="sendBack">Send back to draft</button>' : '') +
      (E.status === 'active' ? '<button class="btn" id="saveOrder">Save and start an order</button>' : '') +
      '<button class="btn" id="cancel"' + (E.id && E.status === 'draft' ? ' title="A draft saves as you go, so there is nothing to cancel: this closes it">Close' : '>Cancel') + '</button><span class="sp"></span>' +
      (E.id ? '<button class="btn" id="dupe">Duplicate</button>' : '') +
      (E.id && E.status === 'archived' && S.can.first ? '<button class="btn delmix" id="delMix">Delete mix</button>' : '') + '</div></div>';

    $('#name').value = E.name; $('#desc').value = E.description;
    var wasMix = E.id ? mixById(E.id) : null, wasSt = wasMix ? wasMix.status : 'draft';
    $('#status').innerHTML = '<option value="draft">Draft — still being worked out</option>' +
      (wasSt === 'pending' ? '<option value="pending">Waiting for ' + esc(STEP.second) + '\'s approval</option>' : '') +
      (wasSt === 'active' || (wasSt === 'archived' && wasMix.second_approved_at) ? '<option value="active">Approved — ready to quote and order</option>' : '') +
      '<option value="archived">Archived</option>';
    $('#status').value = E.status;
    $('#yards').value = E.yards; $('#mult').value = E.multiplier; $('#margin').value = E.margin;
    $('#margin').placeholder = qty(S.settings.default_margin || 0);
    $('#mPrice').value = E.price; $('#mPriceBag').value = E.priceBag; $('#mPriceTote').value = E.priceTote;
    $('#bagSize').value = String(E.bagSize); $('#toteSize').value = String(E.toteSize);
    $('#notes').value = E.notes; $('#cust').value = custName(E.customer_id);
    drawHead(); drawProc(); drawLines(); custNote();

    $('#back').addEventListener('click', closeEditor);
    $('#cancel').addEventListener('click', closeEditor);
    $('#name').addEventListener('input', function (e) { E.name = e.target.value; drawHead(); });
    [].forEach.call(document.querySelectorAll('#useList [data-use]'), function (c) { c.checked = E.uses.indexOf(c.dataset.use) !== -1; });
    $('#useList').addEventListener('change', function (e) { var u = e.target.dataset.use; if (!u) return; E.uses = E.uses.filter(function (x) { return x !== u; }); if (e.target.checked) E.uses.push(u); });
    $('#desc').addEventListener('input', function (e) { E.description = e.target.value; });
    $('#purpose').value = E.purpose; $('#purpose').addEventListener('input', function (e) { E.purpose = e.target.value; queueNotes(); });
    $('#purpose').addEventListener('change', autosaveNotes);
    if ($('#noteHist')) $('#noteHist').addEventListener('click', function () { notesHistory(''); });
    E.snap = noteSnap();
    var recipeEl = document.querySelector('.panel.recipe');
    recipeEl.addEventListener('click', function (e) {
      var tg = e.target.closest('[data-ntoggle]'), hs = e.target.closest('[data-nhist]');
      if (hs) { notesHistory(hs.dataset.nhist); return; }
      var sz = e.target.closest('[data-szshow]');
      if (sz) { E.sz = E.sz || {}; E.sz[sz.dataset.szshow] = true; drawCalc(); return; }
      var dt = e.target.closest('[data-dtoggle]');
      if (dt) { E.fix[dt.dataset.dtoggle] = dt.getAttribute('aria-expanded') !== 'true'; drawCalc(); return; }
      if (e.target.closest('#fixAll')) { E.fixAll = !E.fixAll; E.fix = {}; drawCalc(); return; }
      if (!tg) return;
      var id = tg.dataset.ntoggle; E.open[id] = !E.open[id];
      var nr = document.querySelector('tr.notesrow[data-notes="' + id + '"]'); if (nr) { nr.hidden = !E.open[id]; if (E.open[id]) { var f = nr.querySelector('[data-ndecin]:placeholder-shown') || nr.querySelector('[data-nwhy]'); if (f) f.focus(); } }
    });
    recipeEl.addEventListener('input', function (e) {
      var t = e.target, id = t.dataset.nwhy || t.dataset.ndecin || t.dataset.nabout || t.dataset.nroletext; if (!id) return;
      var l = E.lines.find(function (x) { return x.ingredient_id === id; }); if (!l) return;
      if (t.dataset.nroletext) { l.role = t.value.trim() ? 'other:' + t.value.trim() : 'other'; noteFlag(l); queueNotes(); return; }
      if (!l.dec) l.dec = {};
      if (t.dataset.nwhy) l.why = t.value; else if (t.dataset.ndecin) l.dec[t.dataset.k] = t.value; else S.inotes[id] = t.value;
      noteFlag(l); if (!t.dataset.nabout) queueNotes();
    });
    recipeEl.addEventListener('change', async function (e) {
      var t = e.target;
      if (t.dataset.nrole) {
        var l = E.lines.find(function (x) { return x.ingredient_id === t.dataset.nrole; }), box = document.querySelector('[data-nroletext="' + t.dataset.nrole + '"]');
        if (l) { l.role = t.value === 'other' && box && box.value.trim() ? 'other:' + box.value.trim() : t.value; noteFlag(l); autosaveNotes(); if (!E.id) queueNotes(); }
        if (box) { box.hidden = t.value !== 'other'; if (t.value === 'other') box.focus(); }
        return;
      }
      if (t.dataset.nroletext) { autosaveNotes(); return; }
      if (t.dataset.nwhy || t.dataset.ndecin) { autosaveNotes(); return; }   /* leaving a box saves straight away */
      if (t.dataset.nabout) {                           /* shared by every mix, so it is saved as soon as it is written */
        var key = t.dataset.nabout, text = t.value.trim(), ing = ingMap()[key] || {};
        var items = ing.group ? ing.group.items : key.indexOf('f:') === 0 ? [ing] : [];
        var r = await db.rpc('set_ingredient_about', { p_product: key.indexOf('p:') === 0 ? key.slice(2) : null,
          p_fert: items.map(function (x) { return String(x.id || '').slice(2); }).filter(Boolean), p_about: text });
        if (r.error) { toast(friendly(r.error)); return; }
        S.inotes[key] = text; items.concat(ing.id ? [ing] : []).forEach(function (x) { x.about = text; });
        S.ingredients.forEach(function (x) { if (x.id === key || items.some(function (y) { return y.id === x.id; })) x.about = text; });
        logNotes([{ mix_id: null, mix_name: '', ingredient_key: key, ingredient_name: ing.name || '', kind: 'about', note: text, detail: '' }]);
      }
    });
    $('#notes').addEventListener('input', function (e) { E.notes = e.target.value; });
    $('#blenderNotes').value = E.blenderNotes || '';
    $('#blenderNotes').addEventListener('input', function (e) { E.blenderNotes = e.target.value; });
    /* the operator's notes save on their own, so they can be changed on an approved mix without a full save */
    $('#blenderNotes').addEventListener('change', async function () {
      if (!E || !E.id) return;
      var id = E.id, text = (E.blenderNotes || '').trim(), st = $('#blenderState'), mix = mixById(id);
      if (mix && (mix.blender_notes || '') === text) return;
      try { must(await db.from('mixes').update({ blender_notes: text }).eq('id', id)); if (mix) mix.blender_notes = text; if (st) st.textContent = 'Saved.'; }
      catch (err) { if (st) st.innerHTML = '<span class="badtext">Not saved: ' + esc(friendly(err)) + '</span>'; }
    });
    $('#status').addEventListener('change', function (e) { E.status = e.target.value; renderEditor(); });
    $('#yards').addEventListener('input', function (e) { if (E.runId) return; E.yards = e.target.value; drawProc(); drawCalc(); });
    /* on a run size the box is that size's yards: a new number changes the run size, once it is typed */
    $('#yards').addEventListener('change', function (e) { if (E.runId) changeRunYards(E.runId, e.target.value).then(function (done) { if (!done) drawCalc(); }); });
    function setBatches(v) {
      var n = String(v).trim() === '' ? '' : String(Math.round(num(v)));
      /* A run size listed at the mix's own yards is the mix size: the two share one number of batches. */
      var twin = function (z) { return !!z && num(E.yards) > 0 && Math.abs(Number(z.yards) - num(E.yards)) < 0.005; };
      var z = E.runId ? S.sizes.find(function (x) { return x.id === E.runId; }) : E.id ? sizesOf(E.id).filter(twin)[0] : null;
      if (E.runId && !z) return;
      if (z) {
        z.batches = n === '' || !(Number(n) >= 1) ? null : Number(n);
        db.from('mix_sizes').update({ batches: z.batches }).eq('id', z.id).then(function (r) { if (r.error) toast(friendly(r.error)); });
      }
      if (!E.runId || twin(z)) E.batches = n;
      drawCalc();
    }
    $('#batches').addEventListener('input', function (e) { var v = e.target.value.trim(), okB = v === '' || (Math.round(num(v)) >= 1 && Math.round(num(v)) <= 50); e.target.classList.toggle('err', !okB); if (okB) setBatches(v); });
    $('#batchHelp').addEventListener('click', function (e) { var b = e.target.closest('[data-usebatch]'); if (b) { e.preventDefault(); setBatches(b.dataset.usebatch); } });
    $('#batchBar').addEventListener('click', function (e) {
      if (e.target.closest('[data-zunlock]')) { unlockDialog(); return; }
      if (!e.target.closest('#barSave')) return;
      $('#save').click();
      /* anything the save needs first is said at the bottom of the page: bring it up here too */
      setTimeout(function () { var hn = $('#hint'), msg = hn ? hn.textContent.trim() : ''; if (msg) toast(msg); }, 60);
    });
    $('#mult').addEventListener('input', function (e) {
      E.multiplier = e.target.value;
      /* a new applied factor moves the target of every packaged line that follows it: bring their options back */
      E.lines.forEach(function (l) { if (String(l.factor || '').trim() === '' && chosenPacks(l)) E.fix[l.ingredient_id] = true; });
      drawCalc();
    });
    $('#margin').addEventListener('input', function (e) { E.margin = e.target.value; drawCalc(); });
    $('#mPrice').addEventListener('input', function (e) { E.price = e.target.value; drawCalc(); });
    $('#mPriceBag').addEventListener('input', function (e) { E.priceBag = e.target.value; drawCalc(); });
    $('#mPriceTote').addEventListener('input', function (e) { E.priceTote = e.target.value; drawCalc(); });
    $('#bagSize').addEventListener('change', function (e) { E.bagSize = Number(e.target.value); drawCalc(); });
    $('#toteSize').addEventListener('change', function (e) { E.toteSize = Number(e.target.value); drawCalc(); });
    $('#procList').addEventListener('change', function (e) {
      var c = prodChoices().find(function (x) { return x.key === e.target.value; }); if (!c) return;
      E.processing = c.ids.slice(); drawProc(); drawCalc();
    });
    $('#orgList').addEventListener('change', function (e) { E.organic = e.target.value; drawHead(); drawCalc(); });
    wirePass($('#passBox'), E, drawCalc);
    $('#addBulk').addEventListener('click', function () { pickerDialog('bulk'); });
    $('#addAdd').addEventListener('click', function () { pickerDialog('add'); });
    Array.prototype.forEach.call(document.querySelectorAll('[data-custom]'), function (b) { b.addEventListener('click', function () { customDialog(b.dataset.custom); }); });
    ['#bulkBody', '#addBody'].forEach(function (sel) {
      $(sel).addEventListener('input', function (e) {
        var t = e.target, id = t.dataset.amt || t.dataset.pbin || t.dataset.totin || t.dataset.lf || t.dataset.pblb || t.dataset.totlb; if (!id) return;
        var l = E.lines.find(function (x) { return x.ingredient_id === id; }); if (!l) return;
        if (t.dataset.amt) {
          l.amount = t.value; t.classList.toggle('err', !(num(l.amount) > 0));
          holdThrough(l, num(l.amount));                 /* yards somebody typed stay as typed */
          /* a new target leaves the packages already chosen alone and brings the options back to pick from */
          if (chosenPacks(l)) E.fix[id] = true;
          drawCalc();
          var hn = $('[data-lfnote="' + id + '"]'); if (hn && l.holdNote) hn.textContent = l.holdNote;
          return;
        }
        if (t.dataset.lf) {                              /* this line's own loss factor; the applied one again when cleared or matched */
          var lv = t.value.trim(), ln = num(lv), okLf = lv === '' || (ln >= 0.5 && ln <= 3);
          if (isLoose(ingOf(l, ingMap())) && heldHere(l)) {   /* a volume is typed: the working loss factor is only noted, the volume stays */
            var hk = holdKey(); l.bySize[hk] = Object.assign({}, l.bySize[hk] || {}, { w: okLf ? lv : '' });
            t.classList.toggle('err', !okLf); drawCalc(); return;
          }
          l.factor = lv === '' || (okLf && ln === editorRecipe().multiplier) ? '' : lv;
          setHold(l, false);                             /* a working number: it changes the suggested volume, nothing is typed yet */
          if (chosenPacks(l)) E.fix[id] = true;   /* a new factor moves the target: the packages stay, the options come back */
          t.classList.toggle('err', !okLf); drawCalc(); return;
        }
        /* Yards (or pounds) typed for one batch or for the whole order: work back to the percent (or dose). */
        var v = num(t.value), Y = curYards(), ing = ingOf(l, ingMap());
        if (t.value.trim() === '' && isLoose(ing)) { t.classList.remove('err'); if (heldHere(l)) { releaseHold(l); drawCalc(); } return; }   /* cleared: a suggestion again */
        t.classList.toggle('err', !(v > 0));
        if (!(v > 0) || !Y || !ing) return;
        var w = work(editorRecipe(), Y), total = (t.dataset.pbin ? v * w.batches : v) / (byCf(l, ing) ? 27 : 1);
        /* Pounds typed for a weighed bulk material: the same line, set by weight. Yards typed put it back by the yard. */
        if (t.dataset.pblb || t.dataset.totlb) { if (!lbsOf(ing)) return; total = (t.dataset.pblb ? v * w.batches : v) / lbsOf(ing); l.unit = 'lb'; }
        else if (l.unit === 'lb') l.unit = '';
        if (isLoose(ing)) {                              /* an amount typed: it stays until it is retyped, cleared or recalculated */
          if (!heldHere(l)) { var wk0 = String(l.factor || '').trim(); setHold(l, true); l.bySize[holdKey()].w = num(wk0) >= 0.5 && num(wk0) <= 3 ? wk0 : ''; }
          else setHold(l, true);
        }
        if (ing.basis === 'volume' && num(l.amount) > 0) {
          /* A bulk material with its percent set: the yards typed are what it really takes, so the
             line's loss factor moves to match and the percent stays as the recipe has it. */
          var nf = M.round(total / (Y * num(l.amount) / 100), 8), applied = editorRecipe().multiplier;   /* fine enough that the yards typed come back exactly */
          l.factor = isLoose(ing) ? String(nf) : nf === applied ? '' : String(nf);
          drawCalc(); return;
        }
        /* Pounds typed for a batch are the figure everything else follows, so the dose is kept fine enough
           to give exactly those pounds back; the lb per yd box shows it rounded. */
        l.amount = String(M.round(ing.basis === 'volume' ? total / (Y * lineFactor(l, editorRecipe().multiplier)) * 100 : total / Y, 6));
        var pin = $('[data-amt="' + id + '"]'); if (pin) { pin.value = l.amount; pin.classList.toggle('err', !(num(l.amount) > 0)); }
        drawCalc();
      });
      $(sel).addEventListener('focusin', function (e) {
        var id = e.target.dataset && e.target.dataset.amt, l = id && E.lines.find(function (x) { return x.ingredient_id === id; });
        if (l && e.target.value !== String(l.amount)) { e.target.value = l.amount; if (e.target.select) e.target.select(); }   /* the exact figure, ready to type over */
      });
      $(sel).addEventListener('focusout', function (e) {
        var id = e.target.dataset && e.target.dataset.amt, l = id && E.lines.find(function (x) { return x.ingredient_id === id; });
        if (l) setTimeout(function () { showPct(l); }, 0);
      });
      $(sel).addEventListener('change', function (e) {
        if (e.target.dataset.lf) { drawCalc(); return; }  /* leaving the box: show the factor now in force */
        if (e.target.dataset.pkeach || e.target.dataset.pkall) {   /* packages typed for one size */
          var okPk = setPacks(e.target.dataset.line, e.target.dataset.pkeach || e.target.dataset.pkall, e.target.value, !!e.target.dataset.pkall);
          e.target.classList.toggle('err', !okPk); e.target.title = okPk ? '' : packWhy || 'That needs a loss factor outside 0.5 to 3. Change the % of mix instead.';
          var cellPk = e.target.closest('td'), oldMsg = cellPk && cellPk.querySelector('.pkmsg'); if (oldMsg) oldMsg.remove();
          if (!okPk && cellPk) cellPk.insertAdjacentHTML('beforeend', '<span class="sub badtext pkmsg">' + (packWhy ? 'Not used. ' + esc(packWhy) : 'Not used. It needs at least one package and a loss factor between 0.5 and 3; change the % of mix if it needs more.') + '</span>');
          if (okPk) drawCalc();
          return;
        }
        if (e.target.dataset.uc) {                       /* a cost typed for this mix */
          var okCost = setCost(e.target.dataset.line, e.target.dataset.uc, e.target.value);
          e.target.classList.toggle('err', !okCost);
          if (okCost) { e.target.blur(); drawCalc(); }
          return;
        }
        var on = e.target.dataset.only;                  /* which package this size draws the additive from */
        if (on != null) {
          var ol = E.lines.find(function (x) { return x.ingredient_id === on; }), ok2 = curPackKey();
          if (ol && ok2) { ol.packs = Object.assign({}, ol.packs || {}); if (e.target.value) ol.packs[ok2] = { _only: e.target.value }; else delete ol.packs[ok2]; drawLines(); drawCalc(); }
          return;
        }
        var lu = e.target.dataset.lunit;                 /* this line by the cubic yard or the cubic foot: same amount, read the other way */
        if (lu != null) { var ll = E.lines.find(function (x) { return x.ingredient_id === lu; }); if (ll) { ll.unit = e.target.value === 'cf' ? 'cf' : ''; drawLines(); drawCalc(); } return; }
        var sup = e.target.dataset.sup;                  /* one supplier, or anything stocked */
        if (sup != null) { E.lines.find(function (x) { return x.ingredient_id === sup; }).supplier = e.target.value; drawCalc(); return; }
        var id = e.target.dataset.large; if (!id) return;
        E.lines.find(function (x) { return x.ingredient_id === id; }).use_large = e.target.checked; drawCalc();
      });
      $(sel).addEventListener('click', function (e) {
        var uc = e.target.closest('[data-ucset]');       /* back to the on-hand cost, or use the incoming cost */
        if (uc) { setCost(uc.dataset.line, uc.dataset.ucset, uc.dataset.val); drawCalc(); return; }
        var ou = e.target.closest('[data-optuse]');      /* one of the package options */
        if (ou) {
          var ol = E.lines.find(function (x) { return x.ingredient_id === ou.dataset.optuse; }), oY = curYards(); if (!ol || !oY) return;
          var orow = work(editorRecipe(), oY).man.rows.find(function (x) { return x.ingredient_id === ol.ingredient_id; }), opt = orow && (orow.packOptions || [])[Number(ou.dataset.k)]; if (!opt) return;
          var oc = {}; opt.parts.forEach(function (q) { oc[q.item_id] = q.count; });
          setChosen(ol, oc); delete E.fix[ol.ingredient_id]; drawCalc(); return;
        }
        var pw = e.target.closest('[data-pkwhole]');     /* the packages shown, taken whole */
        if (pw) { if (setPacks(pw.dataset.line, pw.dataset.pkwhole, pw.dataset.val, false)) drawCalc(); return; }
        var fs = e.target.closest('[data-fitset]');      /* change the recipe to a whole-package amount */
        if (fs) {
          var fl = E.lines.find(function (x) { return x.ingredient_id === fs.dataset.fitset; }); if (!fl) return;
          var nfU = optFactor(fl, Number(fs.dataset.val));
          if (nfU != null) {                             /* taking a suggested volume is choosing it: it counts as typed */
            var fIng = ingOf(fl, ingMap());
            if (isLoose(fIng)) { if (!heldHere(fl)) { var fw = String(fl.factor || '').trim(); setHold(fl, true); fl.bySize[holdKey()].w = num(fw) >= 0.5 && num(fw) <= 3 ? fw : ''; } fl.factor = String(nfU); }
            else fl.factor = nfU === editorRecipe().multiplier ? '' : String(nfU);
            fl.round = 'nearest'; drawCalc(); return;
          }
          fl.amount = String(Number(fs.dataset.val)); fl.round = 'nearest';
          var fin = $('[data-amt="' + fs.dataset.fitset + '"]'); if (fin) { fin.value = fl.amount; fin.classList.remove('err'); }
          drawCalc(); return;
        }
        var step = e.target.closest('[data-round]');     /* the step down, the step up, or back to the closest */
        if (step) { E.lines.find(function (x) { return x.ingredient_id === step.dataset.line; }).round = step.dataset.round; drawCalc(); return; }
        /* Removing a line asks first: the X turns into Remove / Keep, and goes back by itself if left alone. */
        function disarm(btn) { if (!btn || !btn.dataset.armed) return; delete btn.dataset.armed; btn.classList.remove('armed'); btn.innerHTML = '&#10005;'; var k = btn.parentNode && btn.parentNode.querySelector('[data-rmkeep]'); if (k) k.remove(); }
        var keep = e.target.closest('[data-rmkeep]');
        if (keep) { disarm(keep.parentNode.querySelector('[data-rm]')); return; }
        var b = e.target.closest('[data-rm]'); if (!b) return;
        if (!b.dataset.armed) {
          b.dataset.armed = '1'; b.classList.add('armed'); b.textContent = 'Remove';
          b.insertAdjacentHTML('afterend', '<button type="button" class="btn sm rmkeep" data-rmkeep="1">Keep</button>');
          setTimeout(function () { if (document.body.contains(b)) disarm(b); }, 8000);
          return;
        }
        E.lines = E.lines.filter(function (x) { return x.ingredient_id !== b.dataset.rm; }); drawLines();
      });
    });
    $('#save').addEventListener('click', function () { saveMix(''); });
    [['saveOrder', 'order'], ['approve1', 'approve1'], ['approve2', 'approve2']].forEach(function (x) {
      var b = $('#' + x[0]); if (b) b.addEventListener('click', function () { saveMix(x[1]); });
    });
    if ($('#sendBack')) $('#sendBack').addEventListener('click', sendBackDialog);
    if ($('#delMix')) $('#delMix').addEventListener('click', function () { deleteMixDialog(mixById(E.id)); });
    $('#sizesPanel').addEventListener('click', sizeAction);
    $('#runStrip').addEventListener('click', function (e) {
      e.stopPropagation();                               /* the cards sit inside the Run sizes panel: they are handled here, once */
      var v = e.target.closest('[data-zview]');
      if (v) { if (E.runId !== v.dataset.zview) { setRun(v.dataset.zview); E.sizeEdit = ''; drawLines(); drawCalc(); } return; }
      sizeAction(e);                                     /* back to the mix size, or confirm the size on screen */
    });
    /* a new yardage typed for a run size */
    $('#sizesPanel').addEventListener('change', function (e) { var t = e.target; if (t.dataset.zval) changeRunYards(t.dataset.zval, t.value); });
    $('#sizesPanel').addEventListener('mousedown', function (e) { if (e.target.closest('[data-zcancel]')) { var zi = $('[data-zval]'); if (zi) zi.value = zi.defaultValue; } });
    $('#sizesPanel').addEventListener('keydown', function (e) { if (e.key === 'Escape' && e.target.dataset.zval) { E.sizeEdit = ''; drawCalc(); } });
    if (E.id) $('#dupe').addEventListener('click', function () { openEditor(mixById(E.id), true); });
    customerPicker();
  }
  function drawHead() {
    $('#title').textContent = E.name.trim() || 'New mix';
    var t = $('#stTag'); t.textContent = MIXST[E.status] || E.status; t.className = 'tag' + (E.status === 'active' ? ' ok' : E.status === 'pending' ? ' warn' : '');
    var o = $('#orgTag'); o.hidden = !E.organic; o.textContent = ORGANIC[E.organic] || '';
    o.className = 'tag' + (E.organic === 'non_organic' ? '' : ' ok');
  }
  function drawProc() {
    var Y = curYards(), mine = prodChoiceOf(E.processing);
    $('#procList').innerHTML = prodChoices().map(function (c) {
      var cost = M.production(activeOptions(), c.ids, Y).cost;
      return '<label class="choice"><input type="radio" name="prod" value="' + c.key + '"' + (mine && mine.key === c.key ? ' checked' : '') + '>' +
        '<span><b>' + esc(c.label) + '</b>' + (c.board ? '<span class="sub">On the Mix Board: ' + esc(c.board) + '</span>' : '') + '</span>' +
        '<span class="muted mono">' + (!c.ids.length ? '' : !Y ? '' : cost === 0 ? 'no charge' : esc(money(cost))) + '</span></label>';
    }).join('');
    $('#procNote').textContent = !E.processing.length ? 'Pick how this mix is made.' : mine ? (Y ? 'Charges are for ' + qty(Y) + ' finished yards. Rates and minimums are on the Settings tab.' : 'Enter a run size to see the charge.')
      : 'This mix has a combination that is not on this list. Pick one to replace it.';
  }
  /* A synthetic ingredient makes the mix Non-Organic, whatever was chosen. Runs before the batches
     are worked out, because the choice sets the screen. */
  function autoOrganic() {
    var syn = organicOf(cleanLines()).named.non_organic.filter(function (x, k, a) { return a.indexOf(x) === k; });
    if (syn.length && E.organic !== 'non_organic') { E.organic = 'non_organic'; E.orgAuto = true; drawHead(); }
    if (!syn.length) E.orgAuto = false;
    return syn;
  }
  function drawOrganic(syn) {
    var o = organicOf(cleanLines());
    $('#orgList').innerHTML = Object.keys(ORGANIC).map(function (k) {
      var sc = screenFor(k), locked = k === 'organic' && syn.length > 0;
      return '<label class="choice' + (E.organic === k ? ' on' : '') + (locked ? ' off' : '') + '"><input type="radio" name="org" value="' + k + '"' + (E.organic === k ? ' checked' : '') + (locked ? ' disabled' : '') + '>' +
        '<span><b>' + esc(ORGANIC[k]) + '</b><span class="sub">' + esc(sc.name + ' · up to ' + qty(sc.maxYards) + ' yd or ' + whole(sc.maxLbs) + ' lb a batch') + '</span></span></label>';
    }).join('');
    var note = $('#orgNote'), txt = '', bad = false;
    if (syn.length) { txt = (E.orgAuto ? 'Changed to Non-Organic automatically. ' : 'This mix has to be Non-Organic. ') + 'Synthetic in this mix: ' + syn.join(', ') + '.'; bad = true; }
    else if (!E.organic) { txt = 'Not chosen yet. Until it is, batches are planned on the smaller screen.'; bad = true; }
    else if (E.organic === 'organic' && o.named.unknown.length) { txt = 'Not classified yet, so not checked: ' + o.named.unknown.join(', ') + '. Set them in the Products tool.'; bad = true; }
    note.textContent = txt; note.className = bad ? 'badtext' : '';
  }
  function heldFor(i) { return !!E.customer_id && i.reserved.indexOf(E.customer_id) !== -1; }
  /* Just the ingredient lists, after one was added from here. */
  async function reloadIngredients() {
    var res = await Promise.all([core.from('products').select('id,name,category,lbs_per_yard,active,source,notes').order('name'), core.from('bulk_inventory').select('*'), core.rpc('fert_inventory'),
      core.from('fert_items').select('id,basis,package,yards_per_package,package_cf,min_lbs,supplier,lbs_per_yard,mix_name,organic_class,owner,package_lbs,yield_cf,packed_cf,notes,by_cf,halves'),
      core.from('fert_costs').select('*'), core.from('fert_reserved').select('*')]);
    S.ingredients = buildIngredients(must(res[0]), must(res[1]), must(res[2]) || [], must(res[3]), must(res[4]), must(res[5]));
  }
  /* An ingredient that is not on the list yet: Dan fills in what he knows, it is saved to the
     Fertilizers list in the Products tool (group "Added in Mix Maker") and put on this mix. */
  async function customDialog(kind) {
    var sups = []; try { sups = must(await core.from('suppliers').select('name,active').order('name')).filter(function (x) { return x.active; }); } catch (e) { sups = []; }
    var opt = function (v, t, sel) { return '<option value="' + esc(v) + '"' + (sel ? ' selected' : '') + '>' + esc(t) + '</option>'; };
    var m = openModal(
      '<h2>New ingredient</h2><p class="muted" style="margin:0">For something that is not on the list yet. It is saved to the Products tool too, so fill in what you know; the rest can be finished there.</p>' +
      '<div class="form2">' +
      '<label class="field full">Name<input id="ci-name" maxlength="160" autocomplete="off"></label>' +
      '<label class="field full">How a mix uses it<select id="ci-kind">' + opt('lb', 'Additive, dosed by the pound', kind === 'lb') + opt('cf', 'Packaged material, whole packages by volume (peat, perlite)', kind === 'cf') +
        opt('loose', 'Loose material, any amount by the yard') + opt('yd', 'Applied per finished yard (wetting agent)') + '</select></label>' +
      '<label class="field">Supplier<input id="ci-sup" maxlength="80" list="ci-sups" autocomplete="off"><datalist id="ci-sups">' + sups.map(function (x) { return '<option value="' + esc(x.name) + '">'; }).join('') + '</datalist></label>' +
      '<label class="field">Supplier contact <small class="muted">only for a new supplier</small><input id="ci-supnote" maxlength="300" placeholder="Rep, phone, email, website" autocomplete="off"></label>' +
      '<label class="field">Counted in<input id="ci-unit" maxlength="20" list="ci-units" placeholder="bags, totes, bales" autocomplete="off"><datalist id="ci-units"><option value="bags"><option value="totes"><option value="bales"><option value="pallets"><option value="lbs"><option value="yards"><option value="gal"></datalist></label>' +
      '<label class="field" id="ci-sizebox"><span id="ci-sizelabel">Package size</span><input id="ci-size" inputmode="decimal" autocomplete="off"></label>' +
      '<label class="field full" id="ci-wholebox" style="flex-direction:row;display:flex;gap:8px;align-items:center;font-weight:400"><input type="checkbox" id="ci-whole" checked> Use whole packages only in a mix</label>' +
      '<label class="field">Bought by<select id="ci-owner">' + opt('rexius', 'Rexius') + opt('customer', 'The customer (adds no cost)') + '</select></label>' +
      '<label class="field">Only for this customer<select id="ci-cust">' + opt('', 'Any customer') + S.customers.filter(function (c) { return c.active !== false; }).map(function (c) { return opt(c.id, c.name, E && E.customer_id === c.id && false); }).join('') + '</select></label>' +
      '<label class="field">Organic<select id="ci-org">' + opt('', 'Not classified') + opt('certified', 'Certified organic') + opt('organic', 'Organic input') + opt('non_organic', 'Synthetic (non-organic)') + '</select></label>' +
      '<label class="field" id="ci-costbox"><span id="ci-costlabel">Cost</span><input id="ci-cost" inputmode="decimal" placeholder="0.00" autocomplete="off"></label>' +
      '<label class="field full">Notes<input id="ci-notes" maxlength="500" placeholder="What it is for" autocomplete="off"></label>' +
      '</div><div class="hint" id="ci-hint" role="alert"></div>' +
      '<div class="actions"><span class="sp" style="flex:1"></span><button class="btn" id="ci-cancel" type="button">Cancel</button><button class="btn primary" id="ci-save" type="button">Add to this mix</button></div>');
    var g = function (id) { return $('#' + id, m); }, hint = g('ci-hint');
    function shape() {
      var k = g('ci-kind').value, unit = g('ci-unit').value.trim().toLowerCase().replace(/s$/, '') || 'package';
      g('ci-sizebox').style.display = k === 'lb' || k === 'cf' ? '' : 'none';
      g('ci-wholebox').style.display = k === 'lb' ? 'flex' : 'none';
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
      var r = await db.rpc('add_ingredient', { p: { name: name, kind: k, supplier: g('ci-sup').value.trim(), supplier_note: g('ci-supnote').value.trim(), unit: g('ci-unit').value.trim(),
        size: k === 'lb' || k === 'cf' ? sizeT : '', whole: g('ci-whole').checked, owner: g('ci-owner').value, customer_id: g('ci-cust').value, organic: g('ci-org').value,
        cost: g('ci-owner').value === 'customer' ? '' : costT, notes: g('ci-notes').value.trim() } });
      if (r.error) { btn.disabled = false; hint.textContent = R.friendly(r.error); return; }
      try { await reloadIngredients(); } catch (err) { btn.disabled = false; hint.textContent = 'Saved, but the list would not reload: ' + R.friendly(err) + ' Reload the page to see it.'; return; }
      closeModal();
      addLine('f:' + r.data);
    });
  }
  /* Search the list and tick as many as are wanted; they all go onto the mix together. */
  var PICK = { bulk: [], add: [] };
  function pickerDialog(which) {
    var list = PICK[which], bulk = which === 'bulk', chosen = {};
    var m = openModal('<h2>' + (bulk ? 'Add bulk materials' : 'Add additives') + '</h2>' +
      '<input type="search" id="pk-q" placeholder="Search by name or supplier" autocomplete="off" aria-label="Search ingredients">' +
      '<div class="pklist" id="pk-list" role="group" aria-label="Ingredients"></div>' +
      '<div class="hint" id="pk-none"></div>' +
      '<div class="actions"><span class="muted" id="pk-n"></span><span style="flex:1"></span><button class="btn" id="pk-cancel" type="button">Cancel</button><button class="btn primary" id="pk-add" type="button" disabled>Add to the mix</button></div>');
    var box = $('#pk-list', m), q = $('#pk-q', m), add = $('#pk-add', m);
    function draw() {
      var words = M.norm(q.value).split(' ').filter(Boolean);
      var hits = list.filter(function (o) { var f = M.norm(o.find + ' ' + o.detail); return words.every(function (w) { return f.indexOf(w) !== -1; }); });
      box.innerHTML = hits.map(function (o) {
        return '<label class="pkrow" data-text="' + esc(o.text) + '"><input type="checkbox" value="' + esc(o.id) + '"' + (chosen[o.id] ? ' checked' : '') + '>' +
          '<span class="pkname"><b>' + esc(o.name) + '</b>' + (o.sups > 1 ? ' <span class="tag" title="Once it is in the mix, choose the supplier on its line. It starts as any supplier.">' + o.sups + ' suppliers · choose in the mix</span>' : '') + (o.detail ? '<span class="sub">' + esc(o.detail) + '</span>' : '') + '</span>' +
          '<span class="pkon mono">' + esc(o.onHand) + '</span></label>'; }).join('');
      $('#pk-none', m).textContent = hits.length ? '' : list.length ? 'Nothing matches. Clear the search, or use "New ingredient not on the list".' : 'Everything on the list is already in this mix.';
    }
    function count() {
      var n = Object.keys(chosen).length;
      add.disabled = !n; add.textContent = n ? 'Add ' + n + ' to the mix' : 'Add to the mix'; $('#pk-n', m).textContent = n ? n + ' ticked' : list.length + ' to choose from';
    }
    box.addEventListener('change', function (e) { if (e.target.checked) chosen[e.target.value] = 1; else delete chosen[e.target.value]; count(); });
    q.addEventListener('input', draw);
    q.addEventListener('keydown', function (e) {                /* Enter with one match left: tick it */
      if (e.key !== 'Enter') return;
      var boxes = box.querySelectorAll('input'); e.preventDefault();
      if (boxes.length === 1 && !boxes[0].checked) { boxes[0].checked = true; chosen[boxes[0].value] = 1; count(); q.value = ''; draw(); }
      else if (Object.keys(chosen).length && !q.value) add.click();
    });
    $('#pk-cancel', m).addEventListener('click', closeModal);
    add.addEventListener('click', function () {
      var ids = Object.keys(chosen);                      /* in the order they were ticked, not the order of the list */
      closeModal(); addLines(ids);
    });
    draw(); count(); q.focus();
  }
  function addLines(ids) {
    if (!ids.length) return;
    var map = ingMap();
    ids.forEach(function (id) {
      var ing = map[id];
      E.lines.push({ ingredient_id: id, amount: ing && ing.basis === 'per_yard' ? '1' : '', use_large: true, name: ing && ing.group ? ing.name : '', supplier: '', round: 'nearest', costs: {} });
    });
    drawLines();
    var inp = $('[data-amt="' + ids[0] + '"]'); if (inp) inp.focus();
  }
  function addLine(id) {
    if (!id) return;
    var ing = ingMap()[id];
    E.lines.push({ ingredient_id: id, amount: ing && ing.basis === 'per_yard' ? '1' : '', use_large: true,
                   name: ing && ing.group ? ing.name : '', supplier: '', round: 'nearest', costs: {} });
    drawLines();
    var inp = $('[data-amt="' + id + '"]'); if (inp) inp.focus();
  }
  /* ---------- notes ----------
     Why the mix is the way it is, written where each decision is made: the job an ingredient does
     in this mix, why it is there, what the ingredient does in general (shared by every mix), and
     a reason for each departure from the usual (a loss factor set apart, a partial package kept,
     one supplier chosen, a cost typed over). */
  /* What an ingredient does in general: its Notes in the Products tool. A grouped ingredient
     (peat moss in several sizes) shares one note across its stock lines. */
  function aboutOf(key) {
    if (S.inotes[key] != null) return S.inotes[key];
    var i = ingMap()[key]; if (!i) return '';
    if (i.group) { var hit = i.group.items.filter(function (x) { return String(x.about || '').trim(); })[0]; return hit ? hit.about : ''; }
    return i.about || '';
  }
  function cleanDec(d) { var o = {}; Object.keys(d || {}).forEach(function (k) { var v = String(d[k] || '').trim(); if (v) o[k] = v; }); return o; }
  function decisionsOf(l, r, applied) {
    var out = [], lf = lineFactor(l, applied);
    if (String(l.factor || '').trim() !== '' && lf !== applied) out.push({ k: 'factor', text: 'Loss factor ' + qty(lf, 2) + ' where the mix applies ' + qty(applied, 2) });
    if (r && r.partial && r.fit) out.push({ k: 'partial', text: 'Partial package kept: ' + fitQty(r.fit, r.fit.per) + ' a batch' });
    if (l.supplier) out.push({ k: 'supplier', text: l.supplier + ' only' });
    if (Object.keys(l.costs || {}).length) out.push({ k: 'cost', text: 'Cost typed over for this mix' });
    return out;
  }
  function notesRow(l, i, cols) {
    var id = esc(l.ingredient_id);
    return '<tr class="notesrow" data-notes="' + id + '"' + (E.open[l.ingredient_id] ? '' : ' hidden') + '><td colspan="' + cols + '"><div class="notesbox">' +
      '<label class="field">Its job in this mix<select data-nrole="' + id + '"><option value="">Not set</option>' +
        Object.keys(ROLES).map(function (k) { return '<option value="' + k + '"' + (roleKey(l.role) === k ? ' selected' : '') + '>' + esc(ROLES[k]) + '</option>'; }).join('') + '</select>' +
        '<input data-nroletext="' + id + '" maxlength="80" placeholder="Type the job" list="roleOthers" aria-label="' + esc('The job ' + i.name + ' does in this mix') + '" value="' + esc(roleText(l.role)) + '"' + (roleKey(l.role) === 'other' ? '' : ' hidden') + '>' +
        '<small data-nusual="' + id + '"></small></label>' +
      '<label class="field">Why it is in this mix<textarea rows="2" maxlength="2000" data-nwhy="' + id + '" placeholder="Why this ingredient, and why this much">' + esc(l.why || '') + '</textarea></label>' +
      '<label class="field">About ' + esc(i.name) + ', for every mix<textarea rows="2" maxlength="500" data-nabout="' + id + '" placeholder="What this ingredient does in general">' + esc(aboutOf(l.ingredient_id)) + '</textarea>' +
        '<small>This is the ingredient\'s Notes in the Products tool, shared by every mix. Saved as soon as you leave the box.</small></label>' +
      '<div class="ndec" data-ndec="' + id + '"></div>' +
      '<div class="nfoot"><span class="nstate"></span>' + (E.id ? '<button type="button" class="linkbtn" data-nhist="' + id + '">History</button>' : '') + '<button type="button" class="linkbtn" data-ntoggle="' + id + '">Close notes</button></div></div></td></tr>';
  }
  /* The marker beside the Notes button: a reason still owed, or notes written. */
  function noteFlag(l) {
    if (!l.dec) l.dec = {};
    var el = document.querySelector('[data-nflag="' + l.ingredient_id + '"]'); if (!el) return 0;
    var act = E.act[l.ingredient_id] || [], owed = act.filter(function (d) { return !String(l.dec[d.k] || '').trim(); }).length;
    var any = l.role || String(l.why || '').trim() || String(aboutOf(l.ingredient_id) || '').trim() || act.some(function (d) { return String(l.dec[d.k] || '').trim(); });
    el.innerHTML = owed ? '<button type="button" class="tag warn whybtn" data-ntoggle="' + esc(l.ingredient_id) + '" title="A decision on this line has no reason noted">Why?' + (owed > 1 ? ' ×' + owed : '') + '</button>'
      : any ? '<span class="tag ok">Noted</span>' : '';
    return owed;
  }
  /* Called from drawCalc with the worked rows: which decisions each line carries now, and a box for each reason. */
  function drawNotes(w) {
    var applied = w.man.multiplier, first = !E.seen, owedAll = 0; if (first) E.seen = {};
    E.lines.forEach(function (l) {
      if (!l.dec) l.dec = {};                           /* a line just added from the picker */
      var id = l.ingredient_id, r = w.man.rows.find(function (x) { return x.ingredient_id === id; }), act = decisionsOf(l, r, applied);
      E.act[id] = act;
      var fresh = act.filter(function (d) { return !E.seen[id + '|' + d.k]; });
      act.forEach(function (d) { E.seen[id + '|' + d.k] = true; });
      var nr = document.querySelector('tr.notesrow[data-notes="' + id + '"]'), box = document.querySelector('[data-ndec="' + id + '"]');
      /* a decision just made, with no reason yet: open the notes on that line and ask */
      if (!first && nr && fresh.some(function (d) { return !String(l.dec[d.k] || '').trim(); })) { /* the Notes button shows WHY? instead of the notes opening by themselves */ }
      if (box && !box.contains(document.activeElement)) box.innerHTML = act.map(function (d) {
        return '<label class="field whyfield">' + esc(d.text) + '<input data-ndecin="' + esc(id) + '" data-k="' + d.k + '" maxlength="500" placeholder="Why?" value="' + esc(l.dec[d.k] || '') + '"></label>'; }).join('');
      var us = document.querySelector('[data-nusual="' + id + '"]');
      if (us) {
        var others = S.lines.filter(function (x) { return x.ingredient_id === id && x.mix_id !== E.id; }), tally = {}, top = '';
        others.forEach(function (x) { if (x.role) tally[x.role] = (tally[x.role] || 0) + 1; });
        Object.keys(tally).forEach(function (k) { if (!top || tally[k] > tally[top]) top = k; });
        us.textContent = others.length ? 'In ' + others.length + ' other ' + plural('mix', others.length) + (top ? ', usually for ' + roleLabel(top).toLowerCase() : '') + '.' : '';
      }
      owedAll += noteFlag(l);
    });
    E.owed = owedAll;
  }
  function noteSnap() {
    var o = { purpose: (E.purpose || '').trim(), lines: {} };
    E.lines.forEach(function (l) { o.lines[l.ingredient_id] = { role: l.role || '', why: (l.why || '').trim(), dec: cleanDec(l.dec) }; });
    return o;
  }
  function logNotes(rows) {
    if (!rows.length) return;
    var who = S.me.full_name || S.me.name || S.me.email || '';
    db.from('notes_log').insert(rows.map(function (r) { return Object.assign({ by_name: who }, r); })).then(function () {}, function () {});
  }
  /* After a save: every note that changed goes into the log, as written. */
  function logChanged(mixId, mixName, only) {
    var was = E.snap || { purpose: '', lines: {} }, now = noteSnap(), byId = ingMap(), rows = [];
    function add(key, kind, note, detail) { rows.push({ mix_id: mixId, mix_name: mixName, ingredient_key: key, ingredient_name: key ? (byId[key] || {}).name || '' : '', kind: kind, note: note, detail: detail || '' }); }
    if (now.purpose !== was.purpose) add(null, 'purpose', now.purpose);
    Object.keys(now.lines).forEach(function (id) {
      if (only && only.indexOf(id) === -1) return;
      var a = now.lines[id], b = was.lines[id] || { role: '', why: '', dec: {} };
      if (a.role !== b.role) add(id, 'role', roleLabel(a.role));
      if (a.why !== b.why) add(id, 'why', a.why);
      Object.keys(Object.assign({}, a.dec, b.dec)).forEach(function (k) {
        if ((a.dec[k] || '') !== (b.dec[k] || '')) add(id, 'decision', a.dec[k] || '', ((E.act[id] || []).find(function (d) { return d.k === k; }) || {}).text || k);
      });
    });
    logNotes(rows);
  }
  /* ---------- notes save themselves ----------
     A moment after typing stops, and whenever a notes box is left, the notes go to the saved mix
     on their own. Only notes are sent, never the recipe. A mix that has not been saved once, or an
     ingredient added since the last save, has nowhere to save to yet, and the page says so. */
  var noteTimer = null;
  function notesPending() { return !!E && JSON.stringify(noteSnap()) !== JSON.stringify(E.snap || {}); }
  function noteState(text, cls) {
    [].forEach.call(document.querySelectorAll('.nstate'), function (el) { el.textContent = text; el.className = 'nstate ' + (cls || ''); });
  }
  function queueNotes() {
    if (!E) return;
    if (!E.id) { noteState(notesPending() ? 'Not saved yet. Save the mix once and notes will save themselves after that.' : '', 'badtext'); return; }
    noteState('Saving notes…', 'muted'); clearTimeout(noteTimer); noteTimer = setTimeout(autosaveNotes, 1200);
  }
  async function autosaveNotes() {
    clearTimeout(noteTimer);
    if (!E || !E.id || !notesPending()) return;
    var mixId = E.id, mixName = E.name.trim() || (mixById(E.id) || {}).name || '', inDb = {};
    linesOf(mixId).forEach(function (l) { inDb[l.ingredient_id] = true; });
    var ids = E.lines.filter(function (l) { return inDb[l.ingredient_id]; }).map(function (l) { return l.ingredient_id; });
    var send = E.lines.filter(function (l) { return inDb[l.ingredient_id]; }).map(function (l) {
      return { ref: l.ingredient_id, name: l.name, role: l.role || '', why: (l.why || '').trim(), decisions: cleanDec(l.dec) }; });
    var r = await db.rpc('save_mix_notes', { p_mix: mixId, p_purpose: (E && E.purpose) || '', p_lines: send });
    if (!E || E.id !== mixId) return;
    if (r.error) { noteState('Notes not saved: ' + friendly(r.error), 'badtext'); return; }
    logChanged(mixId, mixName, ids);
    var now = noteSnap(), snap = E.snap || { purpose: '', lines: {} }; snap.purpose = now.purpose; ids.forEach(function (id) { snap.lines[id] = now.lines[id]; }); E.snap = snap;
    var m = mixById(mixId); if (m) m.purpose = now.purpose;      /* keep what is loaded in step, so nothing reads stale */
    S.lines.forEach(function (x) { if (x.mix_id === mixId && now.lines[x.ingredient_id] && inDb[x.ingredient_id]) { x.role = now.lines[x.ingredient_id].role; x.why = now.lines[x.ingredient_id].why; x.dec = now.lines[x.ingredient_id].dec; x.decisions = x.dec; } });
    var t = new Date().toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' });
    noteState(notesPending() ? 'Notes saved ' + t + ', except on ingredients added since the mix was last saved. Save the mix to keep those.' : 'Notes saved ' + t, notesPending() ? 'badtext' : 'oktext');
  }
  window.addEventListener('beforeunload', function (e) { if (notesPending()) { e.preventDefault(); e.returnValue = ''; } });

  var NOTEKIND = { purpose: 'What the mix is for', role: 'Job in this mix', why: 'Why it is in this mix', decision: 'Decision', about: 'About the ingredient' };
  async function notesHistory(key) {
    var m = openModal('<h2>' + (key ? 'Notes on ' + esc((ingMap()[key] || {}).name || 'this ingredient') : 'Every note on this mix') + '</h2><div id="nh-body"><p class="muted">Loading…</p></div>' +
      '<div class="actions"><span class="sp"></span><button class="btn" id="nh-close">Close</button></div>');
    $('#nh-close', m).addEventListener('click', closeModal);
    var q = db.from('notes_log').select('*').order('at', { ascending: false }).limit(300);
    q = key ? q.eq('ingredient_key', key) : q.eq('mix_id', E.id);
    var r = await q; if (!$('#nh-body', m)) return;
    var rows = r.error ? null : (r.data || []).filter(function (x) { return !key || x.mix_id === E.id || x.kind === 'about' || x.mix_id; });
    $('#nh-body', m).innerHTML = r.error ? '<p>' + esc(friendly(r.error)) + '</p>' : rows.length ? '<div class="nhist">' + rows.map(function (x) {
      return '<div class="nhrow"><span class="sub">' + esc(when(x.at)) + (x.by_name ? ' · ' + esc(x.by_name) : '') + (x.mix_name ? ' · ' + esc(x.mix_name) : '') + (!key && x.ingredient_name ? ' · ' + esc(x.ingredient_name) : '') + '</span>' +
        '<b>' + esc(NOTEKIND[x.kind] || x.kind) + (x.detail ? ': ' + esc(x.detail) : '') + '</b><div>' + (x.note ? esc(x.note) : '<span class="muted">cleared</span>') + '</div></div>'; }).join('') + '</div>'
      : '<p class="muted">Nothing written yet. Notes are logged when the mix is saved.</p>';
  }

  function drawLines() {
    var byId = ingMap(), fam = M.families(S.ingredients), usedFam = [], used = {};
    E.lines.forEach(function (l) { used[l.ingredient_id] = true; if (fam[l.ingredient_id]) usedFam.push(fam[l.ingredient_id]); });
    /* A packaged material: its name, then one supplier or any. The sizes it can draw on,
       the whole packages per batch and the step down / step up are filled in by drawCalc. */
    /* One supplier or any: only offered when the name is stocked from more than one. */
    function supPick(l, i) {
      var id = esc(l.ingredient_id), sups = M.suppliersOf(i.group);
      var known = !l.supplier || sups.some(function (x) { return M.norm(x) === M.norm(l.supplier); });
      if (sups.length < 2 && known) return sups.length ? '<span class="sub">' + esc(sups[0]) + '</span>' : '';
      return '<select class="supsel" data-sup="' + id + '" aria-label="' + esc('Supplier for ' + i.name) + '"><option value="">Any supplier</option>' +
        sups.map(function (x) { return '<option value="' + esc(x) + '"' + (l.supplier && M.norm(x) === M.norm(l.supplier) ? ' selected' : '') + '>' + esc(x) + ' only</option>'; }).join('') +
        (known ? '' : '<option value="' + esc(l.supplier) + '" selected>' + esc(l.supplier) + ' only (none stocked)</option>') + '</select>';
    }
    /* An additive stocked from more than one supplier: its name, one supplier or any, and
       under it the line of stock this mix draws on (filled in by drawCalc). */
    /* An additive stocked in more than one package (40 lb bags and 2,000 lb totes): which one this size draws from.
       Left alone, the packages closest to the amount are used, mixing sizes; one picked, only that one is opened. */
    function drawPick(l, i) {
      var k = curPackKey(), items = M.eligible((i.group || {}).items || [], l.supplier, E.customer_id).filter(function (x) { return Number(x.min_lbs) > 0; });
      if (!k || items.length < 2) return '';
      var cur = ((l.packs || {})[k] || {})._only || '';
      return '<label class="sub unitpick">Draw from <select class="supsel" data-only="' + esc(l.ingredient_id) + '" aria-label="' + esc('Package to draw ' + i.name + ' from') + '"><option value="">Closest fit, any package</option>' +
        items.map(function (x) { return '<option value="' + esc(x.id) + '"' + (cur === x.id ? ' selected' : '') + '>' + esc((x.stockName || x.name) + ' only (' + whole(x.min_lbs) + ' lb)') + '</option>'; }).join('') + '</select></label>';
    }
    /* Stock held for particular customers: said on the line, by name. Green when this mix's customer is one of them. */
    function onlyTag(items) {
      var held = (items || []).filter(function (x) { return x.reserved && x.reserved.length; }); if (!held.length) return '';
      var ids = []; held.forEach(function (x) { x.reserved.forEach(function (c) { if (ids.indexOf(c) === -1) ids.push(c); }); });
      var names = ids.map(custName).filter(Boolean).join(', ') || 'one customer', all = held.length === items.length;
      var mine = !!E.customer_id && ids.indexOf(E.customer_id) !== -1;
      return ' <span class="tag onlyfor' + (all ? (mine ? ' ok' : ' bad') : '') + '" title="' + esc(all ? (mine ? 'This ingredient is held for this mix\'s customer.' : 'This ingredient is held for ' + names + ', not for this mix\'s customer.')
        : 'Some of the packages under this name are held for ' + names + '. The rest can go in any mix.') + '">' + esc((all ? 'Only for ' : 'Some stock only for ') + names) + '</span>';
    }
    function pickRow(l, i) {
      var id = esc(l.ingredient_id), bad = !(num(l.amount) > 0);
      return '<tr class="ingrow"><td><div class="gname"><b>' + esc(i.name) + '</b>' + onlyTag((i.group || {}).items) + supPick(l, i) + '</div>' + drawPick(l, i) + '<span class="sub" data-using="' + id + '"></span><span class="sub" data-fitnote="' + id + '"></span></td>' +
        '<td class="n"><input class="numin' + (bad && l.amount !== '' ? ' err' : '') + '" inputmode="decimal" data-amt="' + id + '" value="' + esc(l.amount) + '" aria-label="' + esc('Pounds per yard of ' + i.name) + '"><span class="unit" data-u="lb / yd"></span></td>' +
        '<td class="n"><input class="numin" inputmode="decimal" data-totin="' + id + '" aria-label="' + esc(i.name + ' total') + '"><span class="unit" data-u="lb"></span><span class="sub mono" data-tot="' + id + '"></span></td>' +
        '<td class="n"><input class="numin" inputmode="decimal" data-pbin="' + id + '" aria-label="' + esc(i.name + ' per batch') + '"><span class="unit" data-u="lb"></span><span class="sub mono" data-pb="' + id + '"></span></td>' +
        '<td class="n" data-oh="' + id + '"></td><td class="n" data-ucbox="' + id + '"></td><td class="n mono" data-cost="' + id + '"></td>' +
        '<td class="n"><button class="btn sm" data-rm="' + id + '" aria-label="Remove ' + esc(i.name) + '" title="Remove">&#10005;</button></td></tr>';
    }
    function groupRow(l, i) {
      var id = esc(l.ingredient_id), bad = !(num(l.amount) > 0);
      return '<tr class="grow ingrow"><td><div class="gname"><b>' + esc(i.name) + '</b>' + onlyTag((i.group || {}).items) + supPick(l, i) + '</div><span class="sub" data-fitnote="' + id + '"></span></td>' +
        '<td class="n"><input class="numin' + (bad && l.amount !== '' ? ' err' : '') + '" inputmode="decimal" data-amt="' + id + '" value="' + esc(l.amount) +
        '" aria-label="' + esc('Percent of ' + i.name) + '"><span class="unit" data-u="%"></span><span class="sub muted" data-exact="' + id + '"></span></td>' +
        '<td class="n"><input class="numin lfin" inputmode="decimal" data-lf="' + id + '" aria-label="' + esc('Loss factor for ' + i.name) + '"><span class="unit" data-u="factor"></span><span class="sub badtext" data-lfnote="' + id + '"></span></td>' +
        '<td class="n mono" data-act="' + id + '" data-unit="of mix"></td>' +
        '<td class="n mono muted" data-gtot="' + id + '"><span data-tot="' + id + '" hidden></span></td>' +
        '<td class="n mono muted" data-gper="' + id + '"><span data-pb="' + id + '" hidden></span></td>' +
        '<td class="n muted" title="Each size is listed underneath">by size</td><td class="n muted" title="Each size is listed underneath">by size</td>' +
        '<td class="n mono" data-cost="' + id + '"></td>' +
        '<td class="n"><button class="btn sm" data-rm="' + id + '" aria-label="Remove ' + esc(i.name) + '" title="Remove">&#10005;</button></td></tr>' +
        '<tr class="gdetail"><td colspan="10"><div class="gband" data-fit="' + id + '"></div></td></tr>';
    }
    function row(l) {
      var i = ingOf(l, byId); if (!i) return '';
      if (i.source === 'group') return groupRow(l, i);
      if (i.source === 'pick') return pickRow(l, i);
      var f = fam[i.id], bad = !(num(l.amount) > 0), flagged = f ? f.large.needs_cost_check || f.small.needs_cost_check : i.needs_cost_check;
      return '<tr class="ingrow"><td><b>' + esc(i.name) + '</b>' +
        (f ? '<label class="chk sub"><input type="checkbox" data-large="' + esc(i.id) + '"' + (l.use_large !== false ? ' checked' : '') + '> Use ' + esc(f.large.package) + 's, then ' + esc(f.small.package) + 's</label>'
           : i.basis === 'volume' && i.package !== 'yard' ? '<span class="sub">By the ' + esc(i.package) + '</span>' : '') +
        (flagged ? ' <span class="tag warn">Check cost</span>' : '') + (i.active ? '' : ' <span class="tag">Inactive</span>') +
        onlyTag([i]) +
        (i.source === 'fert' && i.stockName !== i.name ? '<span class="sub">' + esc(i.stockName) + '</span>' : '') +
        (i.source === 'bulk' && i.measure_in_lbs ? (lbsOf(i) ? '<span class="sub">Type yards or pounds · ' + esc(qty(lbsOf(i))) + ' lb a yard' + (l.unit === 'lb' ? ' · <b>set by weight</b>' : '') + '</span>'
          : '<span class="sub badtext">To use pounds, fill in Lbs per yard for ' + esc(i.name) + ' in Bulk Inventory.</span>') : '') +
        (i.measure_in_cf ? '<label class="sub unitpick">Measured by <select class="supsel" data-lunit="' + esc(i.id) + '" aria-label="' + esc('Unit for ' + i.name) + '"><option value="">cubic yard</option><option value="cf"' + (l.unit === 'cf' ? ' selected' : '') + '>cubic foot</option></select></label>' : '') +
        '<span class="sub" data-fitnote="' + esc(i.id) + '"></span></td>' +
        '<td class="n">' + (i.basis === 'per_yard' ? '<span class="muted">Applied</span>'
          : '<input class="numin' + (bad && l.amount !== '' ? ' err' : '') + '" inputmode="decimal" data-amt="' + esc(i.id) +
            '" value="' + esc(l.amount) + '" aria-label="' + esc((i.basis === 'volume' ? 'Percent of ' : 'Pounds per yard of ') + i.name) + '"><span class="unit" data-u="' + (i.basis === 'volume' ? '%' : 'lb / yd') + '"></span>' + (i.basis === 'volume' ? '<span class="sub muted" data-exact="' + esc(i.id) + '"></span>' : '')) + '</td>' +
        (i.basis === 'volume' ? '<td class="n"><input class="numin lfin" inputmode="decimal" data-lf="' + esc(i.id) + '" aria-label="' + esc('Loss factor for ' + i.name) + '"><span class="unit" data-u="factor"></span><span class="sub badtext" data-lfnote="' + esc(i.id) + '"></span></td><td class="n mono" data-act="' + esc(i.id) + '" data-unit="of mix"></td>' : '') +
        (i.basis === 'per_yard'
          ? '<td class="n mono" data-tot="' + esc(i.id) + '"></td><td class="n mono" data-pb="' + esc(i.id) + '"></td>'
          : '<td class="n"><input class="numin" inputmode="decimal" data-totin="' + esc(i.id) + '" aria-label="' + esc(i.name + ' total') + '"><span class="unit" data-u="' + (i.basis === 'volume' ? (byCf(l, i) ? 'cu ft' : 'yd') : 'lb') + '"></span>' + (lbsOf(i) ? '<input class="numin lbin" inputmode="decimal" data-totlb="' + esc(i.id) + '" aria-label="' + esc(i.name + ' total pounds') + '"><span class="unit" data-u="lb"></span>' : '') + '<span class="sub mono" data-tot="' + esc(i.id) + '"></span></td>' +
            '<td class="n"><input class="numin" inputmode="decimal" data-pbin="' + esc(i.id) + '" aria-label="' + esc(i.name + ' per batch') + '"><span class="unit" data-u="' + (i.basis === 'volume' ? (byCf(l, i) ? 'cu ft' : 'yd') : 'lb') + '"></span>' + (lbsOf(i) ? '<input class="numin lbin" inputmode="decimal" data-pblb="' + esc(i.id) + '" aria-label="' + esc(i.name + ' pounds per batch') + '"><span class="unit" data-u="lb"></span>' : '') + '<span class="sub mono" data-pb="' + esc(i.id) + '"></span></td>') +
        '<td class="n">' + onHandText(i) + '</td><td class="n" data-ucbox="' + esc(i.id) + '">' + (f ? '<span class="muted">—</span>' : '') + '</td>' +
        '<td class="n mono" data-cost="' + esc(i.id) + '"></td>' +
        '<td class="n"><button class="btn sm" data-rm="' + esc(i.id) + '" aria-label="Remove ' + esc(i.name) + '" title="Remove">&#10005;</button></td></tr>';
    }
    var bulk = E.lines.filter(function (l) { var i = ingOf(l, byId); return i && i.basis === 'volume'; });
    var adds = E.lines.filter(function (l) { var i = ingOf(l, byId); return i && i.basis !== 'volume'; });
    $('#bulkBody').innerHTML = bulk.map(function (l) { var h = row(l); return h ? h + notesRow(l, ingOf(l, byId), 10) : ''; }).join('') || '<tr><td colspan="10" class="empty">Add the first bulk material below.</td></tr>';
    $('#addBody').innerHTML = adds.map(function (l) { var h = row(l); return h ? h + notesRow(l, ingOf(l, byId), 8) : ''; }).join('') || '<tr><td colspan="8" class="empty">No additives.</td></tr>';
    var typed = {}; S.lines.concat(E.lines).forEach(function (x) { var t = roleText(x.role); if (t) typed[t.toLowerCase()] = t; });
    var dl = document.getElementById('roleOthers'); if (!dl) { dl = document.createElement('datalist'); dl.id = 'roleOthers'; document.body.appendChild(dl); }
    dl.innerHTML = Object.keys(typed).sort().map(function (k) { return '<option value="' + esc(typed[k]) + '">'; }).join('');
    E.lines.forEach(function (l) {                      /* the Notes button on each ingredient's own line */
      var rm = document.querySelector('[data-rm="' + l.ingredient_id + '"]'), td = rm && rm.closest('tr').querySelector('td');
      if (td) td.insertAdjacentHTML('beforeend', '<span class="nbar"><button type="button" class="notebtn" data-ntoggle="' + esc(l.ingredient_id) + '">Notes</button><span data-nflag="' + esc(l.ingredient_id) + '"></span></span>');
    });
    /* Loose bulk materials one by one; a packaged material once, by its recipe name, however
       many sizes and suppliers it comes in. */
    var picks = M.groups(S.ingredients);               /* names offered once, not line by line */
    Object.keys(picks).forEach(function (k) { if (picks[k].basis !== 'weight') delete picks[k]; });
    /* What can still be added, for the search-and-tick panel: one entry per ingredient. */
    function listFor(test, withGroups) {
      var list = S.ingredients.filter(function (i) {
        return i.active && !used[i.id] && test(i) && !(i.source === 'fert' && i.basis === 'volume' && M.isWhole(i.package)) && !(i.source === 'fert' && picks[M.groupKey(i.name)]);
      }).map(function (i) {
        var detail = [i.stockName !== i.name && i.stockName.indexOf(i.name + ' | ') !== 0 ? i.stockName : i.stockName.indexOf(i.name + ' | ') === 0 ? i.stockName.slice(i.name.length + 3) : '',
          i.source === 'fert' ? i.supplier || '' : '', i.customerSupplied ? 'customer-supplied' : '', i.reserved.length ? 'reserved for ' + i.reserved.map(custName).filter(Boolean).join(', ') : ''].filter(Boolean);
        return { name: i.name, id: i.id, detail: detail.join(' · '), text: (i.stockName.indexOf(i.name + ' | ') === 0 ? i.stockName : i.name + (i.stockName !== i.name ? ' (' + i.stockName + ')' : '')) +
          (i.customerSupplied ? ' — customer-supplied' : '') +
          (i.reserved.length ? ' — reserved for ' + i.reserved.map(custName).filter(Boolean).join(', ') : ''),
          onHand: i.source === 'fert' && i.onHand != null ? qty(i.onHand) + (i.unit ? ' ' + i.unit : '') : '', find: [i.name, i.stockName, i.supplier || '', i.category || ''].join(' ') };
      });
      var grouped = function (g, k, what) {
        var sup = M.suppliersOf(g), on = {}, tot = 0, any = false;
        g.items.forEach(function (x) { if (x.onHand != null) { any = true; on[x.unit || ''] = (on[x.unit || ''] || 0) + Number(x.onHand); } });
        return { name: g.name, id: k, sups: sup.length, detail: what + (sup.length ? ' · ' + sup.join(', ') : ''), text: g.name + ' — ' + what + (what.indexOf('by the lb') === 0 ? '' : sup.length ? ', ' + sup.length + ' ' + plural('supplier', sup.length) : ''),
          onHand: any ? Object.keys(on).map(function (u) { return qty(on[u]) + (u ? ' ' + u : ''); }).join(' + ') : '',
          find: [g.name].concat(g.items.map(function (x) { return x.stockName + ' ' + (x.supplier || ''); })).join(' ') };
      };
      if (withGroups) Object.keys(byId).forEach(function (k) {
        var g = byId[k]; if (g.source !== 'group' || used[k]) return;
        var sizes = {}; g.group.items.forEach(function (x) { sizes[M.packCf(x)] = 1; });
        var ns = Object.keys(sizes).length;
        list.push(grouped(g.group, k, 'whole packages, ' + ns + ' ' + plural('size', ns)));
      });
      if (!withGroups) Object.keys(picks).forEach(function (k) {
        var sup = M.suppliersOf(picks[k]).length;
        if (!used[k]) list.push(grouped(picks[k], k, 'by the lb, ' + (sup > 1 ? sup + ' suppliers' : picks[k].items.length + ' packages')));
      });
      return list.sort(function (x, y) { return x.name.localeCompare(y.name); });
    }
    PICK = { bulk: listFor(function (i) { return i.basis === 'volume'; }, true), add: listFor(function (i) { return i.basis !== 'volume'; }) };
    drawCalc();
  }
  /* Everything that is worked out, without touching what is being typed. */
  function drawCalc() {
    var synNow = autoOrganic();
    var h = $('#hint'); if (h) h.textContent = '';
    var Y = curYards(), rec = editorRecipe(), w = work(rec, Y), byRow = {};
    w.man.rows.forEach(function (r) { byRow[r.ingredient_id] = r; });
    var ings = ingMap();
    function fill(sel, v) {   /* never overwrite the box being typed in */
      var el = $(sel); if (!el) return;
      el.disabled = !Y; el.placeholder = Y ? '' : 'needs run size'; el.title = Y ? '' : 'Enter the run size at the top to see yards and batches';
      if (el !== document.activeElement) { el.value = v == null ? '' : qty(v); el.classList.remove('err'); }
    }
    E.lines.forEach(function (l) {
      var r = byRow[l.ingredient_id], t = r && Y ? rowText(r, w.batches) : null, ing = ingOf(l, ings);
      var pb = $('[data-pb="' + l.ingredient_id + '"]'), tt = $('[data-tot="' + l.ingredient_id + '"]'); if (!pb || !ing) return;
      if (ing.basis === 'per_yard') { pb.textContent = t ? t.perBatch : '—'; tt.textContent = t ? t.total : '—'; }
      else {
        var lfIn = $('[data-lf="' + l.ingredient_id + '"]'), applied = w.man.multiplier, lf = lineFactor(l, applied);
        if (lfIn) {
          var rawLf = String(l.factor || '').trim(), badLf = rawLf !== '' && !(num(rawLf) >= 0.5 && num(rawLf) <= 3);
          if (lfIn !== document.activeElement) { lfIn.value = badLf ? (isNaN(num(rawLf)) ? rawLf : qty(num(rawLf), 2)) : qty(lf, 2); lfIn.classList.toggle('err', badLf); }
          lfIn.classList.toggle('changed', lf !== applied); lfIn.title = lf !== applied ? 'Set apart from the applied factor of ' + qty(applied, 2) + '. Exact: ' + qty(lf, 4) + '. Clear the box to follow it again.' : 'Follows the applied factor';
        }
        var loose = isLoose(ing), held = loose && heldHere(l);
        if (lfIn && loose) {                              /* the box is the working loss factor; a typed volume gives the actual one, said underneath */
          var wk = num(workingOf(l)), lu = lfIn.nextElementSibling, actual = num(l.factor);
          if (held) {
            if (lfIn !== document.activeElement) { lfIn.value = qty(wk > 0 ? wk : applied, 2); lfIn.classList.remove('err'); }
            lfIn.classList.toggle('changed', wk > 0 && wk !== applied);
            lfIn.title = 'Working loss factor: it only sets the suggested volume. The volume typed gives the actual loss factor, ' + qty(actual, 4) + '.';
          }
          if (lu && lu.classList.contains('unit')) lu.setAttribute('data-u', held ? 'working · actual ' + qty(actual, 2) : 'working');
        }
        /* A factor outside 0.5 to 3 (usually from yards typed for the line) cannot be used, but the boxes
           still show the yards it stands for, so total and per batch agree with what was typed. */
        var lfRaw = String(l.factor || '').trim(), lfBad = lfRaw !== '' && !(num(lfRaw) >= 0.5 && num(lfRaw) <= 3), lfShow = lfBad && num(lfRaw) > 0 ? num(lfRaw) : lf;
        var lfNote = $('[data-lfnote="' + l.ingredient_id + '"]');
        if (lfNote) lfNote.textContent = lfBad ? (held ? 'The volume typed needs a loss factor outside 0.5 to 3. Change the percent or the volume.' : 'Has to be 0.5 to 3. Change the percent instead.') : '';
        var a = num(l.amount), total = a > 0 && Y ? (ing.basis === 'volume' ? Y * lfShow * a / 100 : Y * a) : null;
        if (ing.basis === 'weight') {                     /* the dose box shows three decimals; the exact figure is behind it */
          var doseIn = $('[data-amt="' + l.ingredient_id + '"]');
          if (doseIn && doseIn !== document.activeElement && a > 0) doseIn.value = qty(a, 3);
        }
        var kU = byCf(l, ing) ? 27 : 1;                  /* cubic feet in the boxes when the line is measured that way */
        /* not typed yet: the boxes are empty and the suggested volume shows grey inside them */
        var put = loose && !held ? function (sel, v) {
          var el = $(sel); if (!el) return;
          el.disabled = !Y; el.title = Y ? 'Suggested from the target % and working loss factor. Type the volume to use.' : 'Enter the run size at the top to see yards and batches';
          if (el !== document.activeElement) { el.value = ''; el.classList.remove('err'); }
          el.placeholder = Y ? (v == null ? '' : qty(v)) : 'needs run size';
        } : fill;
        put('[data-pbin="' + l.ingredient_id + '"]', total == null ? null : total / w.batches * kU);
        put('[data-totin="' + l.ingredient_id + '"]', total == null ? null : total * kU);
        /* Typed or calculated: a number somebody typed for this size reads plain; one worked out (from the target % and the
           mix's loss factor, or from the mix size on a run size nobody has typed on) reads lighter and says so. */
        var rk = runKey(), ownAt = rk && l.bySize ? l.bySize[rk] : null, isDose = !!ing && ing.basis === 'weight';
        var typedHere = ing && ing.basis === 'per_yard' ? null : isDose ? (rk ? !!ownAt && ownAt.a != null : true) : loose ? held : heldHere(l);
        ['pbin', 'totin', 'pblb', 'totlb', 'lf'].forEach(function (a) {
          var box = $('[data-' + a + '="' + l.ingredient_id + '"]'); if (!box) return;
          var show = typedHere != null && total != null && a !== 'lf';
          box.classList.toggle('calcnum', show && !typedHere);
          var u = box.nextElementSibling; if (u && u.classList.contains('unit')) { if (show) u.setAttribute('data-src', typedHere ? 'typed' : loose ? 'suggested' : 'calculated'); else u.removeAttribute('data-src'); }
        });
        var pbTd = pb.closest('td'), rcb = pbTd.querySelector('[data-recalc]'), wantRc = typedHere === true && total != null && (rk || !isDose);
        if (wantRc && !rcb) pbTd.insertAdjacentHTML('beforeend', '<button type="button" class="linkbtn recalc" data-recalc="' + esc(l.ingredient_id) + '" title="Stop holding the typed amount: work this line out from the target % and loss factor again">Recalculate</button>');
        else if (!wantRc && rcb) rcb.remove();
        /* Under the yards: what that is in whole packages, units or pounds. */
        var packs = r && t && (r.kind === 'split' || r.kind === 'package' || r.kind === 'weighed' || r.kind === 'fit');
        pb.textContent = packs ? t.perBatch + (r.kind === 'split' ? ' (' + qty(r.suggested, 1) + ' ' + plural(r.parts[1].package, r.suggested) + ' worked out)' : '') : '';
        tt.textContent = packs ? t.total.replace(/ \(.*\)$/, '') : r && t && r.units != null ? qty(r.units) + ' u' : '';
        if (r && Y && r.kind === 'weighed') {             /* weighed as well: pounds in their own boxes under the yards */
          if (lbsOf(ing)) { pb.textContent = ''; tt.textContent = ''; } else { pb.textContent = whole(r.perBatchLbs) + ' lb'; tt.textContent = whole(r.totalLbs) + ' lb'; }
        }
        if (lbsOf(ing)) {
          put('[data-pblb="' + l.ingredient_id + '"]', r && Y && r.kind === 'weighed' ? r.perBatchLbs : total == null ? null : Math.round(total / w.batches * lbsOf(ing)));
          put('[data-totlb="' + l.ingredient_id + '"]', r && Y && r.kind === 'weighed' ? r.totalLbs : total == null ? null : Math.round(total * lbsOf(ing)));
        }
        if (r && Y && r.kind === 'yards' && r.rounded) {   /* a bulk material taken in steps: what the batch really takes */
          pb.textContent = 'Uses ' + qty(r.perBatchYards) + ' yd · ' + qty(r.minYards) + ' yd steps';
          tt.textContent = 'Uses ' + qty(r.yards) + ' yd';
        }
        if (kU > 1 && total != null) { pb.textContent = qty(total / w.batches, 3) + ' yd'; tt.textContent = qty(total, 3) + ' yd'; }   /* by the cubic foot: the yards it comes to, underneath */
        /* Weighed out in steps (whole 50 lb bags, or to the pound): say what the batch really takes. */
        if (r && Y && r.kind === 'lbs' && r.rounded) {
          pb.textContent = 'Uses ' + qty(r.perBatchLbs) + ' lb · ' + qty(r.minLbs) + ' lb steps';
          tt.textContent = 'Uses ' + qty(r.totalLbs) + ' lb';
        }
      }
      [].slice.call(document.querySelectorAll('tr.fixrow[data-for="' + l.ingredient_id + '"]')).forEach(function (x) { x.remove(); });
      var mainTr = pb.closest('tr'), isPart = !!(r && Y && r.partial && r.fit);
      /* The whole-package options and the sizes in stock stay folded away until asked for, so the table reads one ingredient a line. */
      var actEl = $('[data-act="' + l.ingredient_id + '"]');
      if (actEl) { var allY = rawSum(w); actEl.textContent = r && Y && r.yards > 0 && allY > 0 ? actPct(r.yards / allY * 100) : '—'; }
      showPct(l);
      var bandEl = $('[data-fit="' + l.ingredient_id + '"]'), dOpen = detailOpen(l.ingredient_id), hasDetail = isPart;
      var nOpt = isPart ? [r.fit.down, r.fit.up, r.fit.few].filter(Boolean).length : 0;
      /* A packaged ingredient offers ways to reach its target in packages. They show by themselves until one is
         chosen (or typed), and again whenever the target changes. */
      var packOpts = ing.source === 'group' && r && Y && !r.loose && !r.missing ? (r.packOptions || []) : [], unchosen = packOpts.length > 0 && !r.picked;   /* the packages are Dan's to choose, even when the target happens to make whole ones */
      if (ing.source === 'group') {
        dOpen = E.fix[l.ingredient_id] != null ? !!E.fix[l.ingredient_id] : unchosen || !!E.fixAll; hasDetail = packOpts.length > 0; nOpt = packOpts.length;
        if (mainTr && hasDetail && dOpen) mainTr.insertAdjacentHTML('afterend', optionRows(l, r, w, Y));
      } else if (mainTr && isPart && dOpen) mainTr.insertAdjacentHTML('afterend', fixRows(l, r, w, Y));
      if (mainTr && ing.source === 'group') drawSizeRows(l, ing, r, Y, w, mainTr);
      if (mainTr) { mainTr.classList.toggle('haspart', isPart); mainTr.classList.toggle('dopen', hasDetail && dOpen); }
      var what = ing.source === 'group' ? (nOpt ? 'package options' : '') : nOpt ? whole(nOpt) + ' whole-package ' + plural('option', nOpt) : '';
      var eachB = '';
      var lead = unchosen ? '<span class="tag warn">Packages not chosen</span> <span class="muted">The target is <b>' + esc(qty(r.cf)) + ' cu ft</b> a batch. Pick an option' + (E.sz && E.sz[l.ingredient_id] ? ', or type the packages below' : ', or <button type="button" class="linkbtn" data-szshow="' + esc(l.ingredient_id) + '">type the packages by hand</button>') + '.</span> '
        : isPart ? partialTag(r) + ' ' : eachB;
      var fnote = $('[data-fitnote="' + l.ingredient_id + '"]'); if (fnote) fnote.innerHTML = lead +
        (hasDetail && what ? '<button type="button" class="linkbtn dtog" data-dtoggle="' + esc(l.ingredient_id) + '" aria-expanded="' + (dOpen ? 'true' : 'false') + '">' + (dOpen ? '&#9652; Hide ' : '&#9662; Show ') + esc(what) + '</button>' : '');
      if (ing.source === 'group') drawFit(l, ing, r, Y, w.batches);
      if (bandEl) { var bandTr = bandEl.closest('tr'); bandTr.classList.toggle('partband', isPart); bandTr.hidden = !bandEl.innerHTML; }
      var stock = ing;                                   /* the line of stock a by-name additive draws on */
      if (ing.source === 'pick') {
        stock = (r && r.item_id && S.ingredients.find(function (x) { return x.id === r.item_id; })) || M.eligible(ing.group.items, l.supplier, E.customer_id)[0] || null;
        var us = $('[data-using="' + l.ingredient_id + '"]'), oh = $('[data-oh="' + l.ingredient_id + '"]');
        if (us && r && r.packs) us.innerHTML = 'Each batch: ' + (r.partial ? '<b>' + esc(qty(r.perBatchLbs)) + ' lb</b> from ' : '') + r.packs.map(function (x) { return '<b>' + x.perBatch + '</b> × ' + esc(x.name) + ' <span class="muted">(' + esc(qty(x.lbs)) + ' lb)</span>'; }).join(' + ');
        else if (us) us.innerHTML = stock ? 'Using ' + esc(stock.stockName) + (stock.supplier && !l.supplier ? ' · ' + esc(stock.supplier) : '') +
            (stock.reserved.length ? ' <span class="tag ok">Held for this customer</span>' : '')
          : '<span class="badtext">Nothing on the Fertilizers list matches' + (l.supplier ? ' from ' + esc(l.supplier) : '') + '.</span>';
        if (oh) oh.innerHTML = stock ? onHandText(stock) : '<span class="muted">—</span>';
      }
      var c = $('[data-cost="' + l.ingredient_id + '"]');
      c.innerHTML = !r ? '—' : r.missing ? '<span class="tag bad">Not stocked</span>' : r.cost == null ? '<span class="tag bad">No cost</span>' : Y ? esc(money(r.cost)) +
        (r.edited ? '<span class="sub"><span class="tag warn" title="Priced at a cost typed for this mix, not the on-hand cost">Cost changed</span></span>' : '') +
        (paidBy(stock || ing, r) ? '<span class="sub"><span class="tag paid" title="The customer paid for this stock, so it adds no cost to the mix">' + paidBy(stock || ing, r) + '</span></span>' : '') : '—';
      var ub = $('[data-ucbox="' + l.ingredient_id + '"]');   /* the cost-each box, unless it is being typed in */
      if (ub && ing.source !== 'group' && !ub.querySelector(':scope > .muted:only-child') && !(ub.contains(document.activeElement) && document.activeElement.classList.contains('uc'))) ub.innerHTML = stock ? costBox(l, stock) : '—';
    });
    var off = M.round(100 - w.man.pct, 3), good = addsUp(w.man.pct), pt = $('#pctTotal');
    /* the target percents are a working reference: they can total more or less than 100. The actual % always totals 100. */
    pt.textContent = 'Target total ' + qty(w.man.pct, good ? 2 : 3) + '%' + (good ? '' : off > 0 ? ' · ' + qty(off, 3) + '% under 100' : ' · ' + qty(-off, 3) + '% over 100');
    pt.title = 'A reference only. The actual % of mix, from the volumes typed, always totals 100%.';
    pt.className = 'mono ' + (good ? 'oktext' : 'muted');
    /* Totals for each part of the recipe, and for all of it. */
    var bulk = { yards: 0, cost: 0, n: 0, short: false }, adds = { lbs: 0, cost: 0, n: 0, short: false };
    w.man.rows.forEach(function (r) {
      var b = r.basis === 'volume' ? bulk : adds; b.n++;
      if (r.basis === 'volume') bulk.yards += Y * (r.factor || w.man.multiplier) * r.amount / 100;
      if (r.basis === 'weight') adds.lbs += r.totalLbs;
      if (r.cost == null) b.short = true; else b.cost += r.cost;
    });
    function costCell(b) { return !b.n || !Y ? '—' : money(b.cost) + (b.short ? ' +' : ''); }
    $('#bPct').textContent = qty(w.man.pct, good ? 2 : 3) + '%';
    var apart = w.man.rows.filter(function (r) { return r.basis === 'volume' && r.factor && r.factor !== w.man.multiplier; }).length;
    $('#bLf').textContent = bulk.n ? qty(w.man.actualMultiplier, 2) : '—';
    $('#bAct').textContent = Y && rawSum(w) > 0 ? '100%' : '—';
    $('#multActual').textContent = bulk.n ? qty(w.man.actualMultiplier, 2) : '—';
    $('#multNote').textContent = !bulk.n ? 'Worked out from each bulk material\'s loss factor and its share of the mix.'
      : apart ? apart + ' ' + plural('line', apart) + ' set apart from the applied ' + qty(w.man.multiplier, 2) + '. ' + (Y ? qty(Y) + ' finished yards takes ' + qty(w.man.rawYards) + ' yards of bulk material.' : '')
      : 'Every line uses the applied factor.' + (Y ? ' ' + qty(Y) + ' finished yards takes ' + qty(w.man.rawYards) + ' yards of bulk material.' : '');
    $('#bPer').textContent = Y && bulk.n ? qty(bulk.yards / w.batches) + ' yd' : '—';
    $('#bTot').textContent = Y && bulk.n ? qty(bulk.yards) + ' yd' : '—';
    $('#bCost').textContent = costCell(bulk);
    $('#aPer').textContent = Y && adds.lbs ? qty(adds.lbs / w.batches) + ' lb' : '—';
    $('#aTot').textContent = Y && adds.lbs ? qty(adds.lbs) + ' lb' : '—';
    $('#aCost').textContent = costCell(adds);
    $('#rCost').textContent = !Y || !w.man.rows.length ? '—'
      : money(w.man.cost) + (w.man.complete ? '' : ' +') + ' · ' + money(w.man.cost / Y) + ' per finished yard';
    var wn = weightNote(w.man, w.screen);
    var waiting = !Y && E.lines.some(function (l) { return num(l.amount) > 0; });      /* amounts typed, but nothing to work them out against */
    $('#sizeOut').textContent = Y ? volumeLine(w) : waiting ? 'Enter a run size to see total yards and yards per batch.' : 'Enter a run size.';
    $('#sizeOut').classList.toggle('badtext', waiting); var yb = $('#yards'); if (yb && yb !== document.activeElement) yb.classList.toggle('err', waiting);
    var sn = $('#sizeNote'); sn.textContent = Y ? wn.text : ''; sn.className = wn.bad ? 'badtext' : '';
    drawOrganic(synNow);
    drawBreak('m', Y ? w : { man: { rows: [] }, prod: {}, price: {} }, rec.margin);
    drawEdits('m', w.edited);
    if (!Y) $('#mBreak').innerHTML = '<dt class="muted">Enter a run size to price this mix.</dt><dd></dd>';
    drawVessels(w, Y);
    /* the batches box: what was chosen for the size being worked on, with the recommended number as a guide */
    var bb0 = $('#batches'), bh = $('#batchHelp');
    if (bb0 && bh) {
      if (bb0 !== document.activeElement) { bb0.value = w.chosen ? String(w.batches) : ''; bb0.classList.remove('err'); }
      bb0.placeholder = Y ? String(w.suggested) : ''; bb0.disabled = !Y;
      var useBtn = function (label) { return ' <button type="button" class="linkbtn" data-usebatch="' + w.suggested + '">' + label + '</button>'; };
      bh.innerHTML = !Y ? 'Enter the run size first.'
        : !w.chosen ? '<span class="badtext">Not chosen yet.</span> It is following the recommended ' + w.suggested + ', which can change as ingredients change.' + useBtn('Choose ' + w.suggested)
        : (w.over ? '<span class="badtext">' + esc(w.over) + '.</span> ' : '') + (w.batches === w.suggested ? 'Recommended for this size: ' + w.suggested + '. Held at ' + w.batches + ' until you change it.'
          : 'Recommended: ' + w.suggested + '.' + useBtn('Use ' + w.suggested));
    }
    var fa = $('#fixAll'); if (fa) { fa.hidden = !document.querySelector('[data-dtoggle]'); fa.textContent = E.fixAll ? 'Hide all package details' : 'Show all package details'; }
    drawNotes(w);
    drawAppr(w, Y);
    drawSizes(Y);
    var mY = num(E.yards) > 0 ? num(E.yards) : 0, yu = $('#yardUnits');
    if (yu) yu.textContent = E.runId && Y ? '= ' + unitsText(Y) + ' of ' + UNIT_YD + ' yd.'
      : mY ? '= ' + unitsText(mY) + ' of ' + UNIT_YD + ' yd' + (E.id && sizesOf(E.id).length > 1 ? '. This mix has ' + sizesOf(E.id).length + ' run sizes, listed under Run sizes below.' : '') : 'One unit is ' + UNIT_YD + ' cubic yards.';
    /* Stays in view while the recipe scrolls: how many batches, and how big each is. */
    var bb = $('#batchBar');
    if (bb) bb.innerHTML = !Y ? '<span class="muted">Enter a run size to see the batches.</span>'
      : (sizesOf(E.id).length > 1 || E.runId ? '<span class="barsize" title="The size the numbers below are for. Change it in Run sizes, above.">Working on <b>' + esc(qty(Y)) + ' yd</b></span>' : '') +
        '<span><b>' + esc(whole(w.batches)) + '</b> ' + esc(plural('batch', w.batches)) + (w.chosen ? '' : ' <span class="muted">(recommended)</span>') + (w.over ? ' <span class="badtext">over the screen</span>' : '') + '</span>' +
        '<span><b>' + esc(qty(w.man.rawPerBatch)) + ' yd</b> per batch</span>' +
        '<span><b>' + esc(qty(w.man.rawYards)) + ' yd</b> of bulk material</span>' +
        '<span><b>' + esc(qty(Y)) + ' yd</b> finished' + (unitsNice(Y) ? ' <span class="muted">(' + esc(unitsNice(Y)) + ')</span>' : '') + '</span>' +
        '<span>Loss factor, actual <b>' + esc(bulk.n ? qty(w.man.actualMultiplier, 2) : '—') + '</b></span>' +
        '<span title="' + esc(w.man.rows.length ? 'Ingredients ' + money(w.man.cost / Y) + ' + production ' + money(w.prod.cost / Y) + ' per finished yard' : '') + '"><b>' +
          esc(w.man.rows.length ? money((w.man.cost + w.prod.cost) / Y) + (w.man.complete ? '' : ' +') : '—') + '</b> per finished yard' +
          (w.man.rows.length ? ' <span class="muted">' + (E.processing.length ? 'with production' : 'no production chosen') + '</span>' : '') + '</span>';
    /* Save is always within reach in the bar; it presses the same Save as the bottom of the page. */
    if (E.lockStale) refreshLock();
    if (bb && E.lock) bb.insertAdjacentHTML('beforeend', '<span class="barlock" title="This run size is locked so its numbers cannot be changed by accident">&#128274; ' + esc(qty(E.lock.yards)) + ' yd locked · ' + esc(E.lock.label) + '</span><button type="button" class="btn sm barsave barunlock" data-zunlock="1">Unlock to edit</button>');
    if (bb && $('#save')) bb.insertAdjacentHTML('beforeend', '<span class="barstate" id="barState" aria-live="polite"></span><button type="button" class="btn sm barsave" id="barSave"' + (E.lock ? ' style="margin-left:0"' : '') + '>' + esc($('#save').textContent) + '</button>');
    barState(); applyLock();
    /* the bar wraps onto a second line when it has to, and the column titles stick just under it */
    if (bb) document.documentElement.style.setProperty('--barh', (bb.offsetHeight || 38) + 'px');
  }
  /* Things about a mix that do not stop the first approval but are put in front of the second approver to settle:
     batches bigger than the screen takes. (The target percents are only a reference and may total anything.) */
  function settleList(w, Y) {
    var out = [];
    if (!Y || !w.man.rows.length) return out;
    if (w.over) out.push('Batches are over the screen: ' + w.over);
    return out;
  }
  /* Outside the preapproved bounds: batches bigger than the screen takes, or partial packages. A mix inside them is
     finished by the first approval; one outside them goes on to the second approver. */
  function needsSecond(w, Y) { return !!Y && w.man.rows.length > 0 && (!!w.over || partialsOf(w).length > 0); }
  /* Where the mix stands with its two approvals, and the partial packages being signed off. */
  function drawAppr(w, Y) {
    var box = $('#apprBox'); if (!box) return;
    var m = E.id ? mixById(E.id) : null, st = E.status, ps = Y ? partialsOf(w) : [];
    var ns = needsSecond(w, Y), ab = $('#approve1');
    if (ab) ab.textContent = ns ? 'Approve and send to ' + STEP.second : 'Approve';
    var lead = st === 'active' && m && !m.second_approved_by ? 'Approved by ' + STEP.first + (m.first_approved_at ? ' on ' + when(m.first_approved_at) : '') + '. It is inside the preapproved screen sizes and whole packages, so it did not need ' + STEP.second + '.'
      : st === 'active' ? 'Approved by ' + STEP.first + (m && m.first_approved_at ? ' on ' + when(m.first_approved_at) : '') + ' and ' + STEP.second + (m && m.second_approved_at ? ' on ' + when(m.second_approved_at) : '') + '.'
      : st === 'pending' ? STEP.first + ' approved this' + (m && m.first_approved_at ? ' on ' + when(m.first_approved_at) : '') + '. Waiting for ' + STEP.second + '.'
      : st === 'archived' ? 'Archived.' : ns || !Y || !w.man.rows.length ? 'Draft. It needs ' + STEP.first + '\'s approval, then ' + STEP.second + '\'s, before it can be ordered.'
      : 'Draft. It needs ' + STEP.first + '\'s approval. It is inside the preapproved screen sizes and whole packages, so it does not need ' + STEP.second + '\'s.';
    box.innerHTML = '<b>' + esc(lead) + '</b>' +
      (st === 'draft' && m && m.sent_back_note ? '<div class="badtext">Sent back: ' + esc(m.sent_back_note) + '</div>' : '') +
      (st !== 'draft' && st !== 'archived' ? '<div class="muted">Changing the recipe, loss factor, production or organic choice sends it back to draft.</div>' : '') +
      (E.owed ? '<div class="muted">' + E.owed + ' ' + plural('decision', E.owed) + ' in this mix ' + (E.owed === 1 ? 'has' : 'have') + ' no reason noted yet. Look for <b>Why?</b> on the ingredient lines.</div>' : '') +
      (settleList(w, Y).length ? '<div class="fitwarn"><b>For ' + esc(STEP.second) + ' to ' + (st === 'active' ? 'have settled' : 'settle') + ':</b><ul>' + settleList(w, Y).map(function (x) { return '<li>' + esc(x) + '.</li>'; }).join('') + '</ul></div>' : '') +
      (ps.length ? '<div class="fitwarn"><b>Partial packages ' + esc(STEP.second) + (st === 'active' ? ' approved' : ' is asked to approve') + ':</b>' + partialList(ps) + '</div>'
        : Y && w.man.rows.length ? '<div class="muted">Every ingredient comes to whole packages at this size.</div>' : '');
  }
  /* The run sizes of a saved mix: what each one comes to, and whether it still needs confirming. */
  function drawSizes(Y) {
    var panel = $('#sizesPanel'); if (!panel) return;
    panel.hidden = !E.id; if (!E.id) return;
    /* on the recipe page the sizes run smallest to largest */
    var zs = sizesOf(E.id).reverse(), recipe = editorRecipe(), baseY = num(E.yards) > 0 ? num(E.yards) : 0, mixSt = (mixById(E.id) || {}).status, n = { ok: 0, wait: 0, draft: 0 };
    recipe.lines = recipe.lines.filter(function (l) { return num(l.amount) > 0; });
    var mixListed = zs.some(function (z) { return Math.abs(Number(z.yards) - baseY) < 0.005; }), mixRow = '';
    if (baseY && !mixListed && E.id) {
      var mw = work(recipe, baseY), mhas = mw.man.rows.length > 0, mst = mixSizeState(mixSt, mhas), mps = partialsOf(mw), mon = !E.runId;
      mixRow = '<tr class="sizerow' + (mon ? ' on' : '') + '" data-zback="1" title="Work on the mix at this size"><td class="n mono"><b>' + esc(qty(baseY)) + ' yd</b><span class="sub">' + esc(unitsNice(baseY) || '') + '</span></td>' +
        '<td>' + (mhas ? '<b>' + esc(whole(mw.batches)) + '</b> × ' + esc(qty(mw.man.rawPerBatch)) + ' yd' + (mw.over ? '<span class="sub badtext">' + esc(mw.over) + '</span>' : '') : '—') + '</td>' +
        '<td>' + (!mhas ? '—' : mps.length ? partialList(mps) : '<span class="muted">None: whole packages</span>') + '</td>' +
        '<td><span class="tag ' + (mst.key === 'ok' ? 'ok' : mst.key === 'wait' ? 'warn' : 'bad') + '">' + esc(mst.label) + '</span>' + (mst.why ? '<span class="sub">' + esc(mst.why) + '</span>' : '') + '</td>' +
        '<td class="n">' + (mon ? '<span class="tag ok">Working on this size</span> ' : '<button type="button" class="btn sm" data-zback="1">Work on this size</button> ') + (mhas ? mixApproveBtn(mixSt) : '') + '</td></tr>';
    }
    var rowHtml = zs.map(function (z) {
      var c = sizeCheck(recipe, baseY, z), w = c.w, st = sizeState(c, mixSt), on = E.runId === z.id || (!E.runId && c.isBase); n[st.key]++;
      return '<tr class="sizerow' + (on ? ' on' : '') + '" data-zview="' + esc(z.id) + '" title="Work on the mix at this size">' +
        '<td class="n mono">' + (E.sizeEdit === z.id
          ? '<input class="numin" data-zval="' + esc(z.id) + '" inputmode="decimal" value="' + esc(qty(z.yards)) + '" aria-label="Run size in yards"> yd'
          : '<b>' + esc(qty(z.yards)) + ' yd</b><span class="sub">' + esc([unitsNice(z.yards), z.board_state === 'approved' || z.board_state === 'needs_mike' ? 'on the Mix Board' : ''].filter(Boolean).join(' · ')) + '</span>') + '</td>' +
        '<td>' + (c.has ? '<b>' + esc(whole(w.batches)) + '</b> × ' + esc(qty(w.man.rawPerBatch)) + ' yd' + (w.chosen ? '' : '<span class="sub">batches not chosen</span>') + (w.over ? '<span class="sub badtext">' + esc(w.over) + '</span>' : '') : '—') + '</td>' +
        '<td>' + (!c.has ? '—' : c.partials.length ? partialList(c.partials) : '<span class="muted">None: whole packages</span>') + '</td>' +
        '<td><span class="tag ' + (st.key === 'ok' ? 'ok' : st.key === 'wait' ? 'warn' : 'bad') + '">' + esc(st.label) + '</span>' + (st.why ? '<span class="sub">' + esc(st.why) + '</span>' : '') +
          (!c.needs && c.done ? '<span class="sub">Size confirmed ' + esc(when(z.confirmed_at)) + '</span>' : '') + '</td><td class="n">' +
        (on ? '<span class="tag ok">Working on this size</span> ' : '<button type="button" class="btn sm" data-zview="' + esc(z.id) + '">Work on this size</button> ') +
        (c.needs && (st.second ? S.can.second : S.can.first) ? '<button type="button" class="btn sm addbtn" data-zok="' + esc(z.id) + '" data-sig="' + esc(c.sig) + '" data-step="' + (st.second ? 'second' : 'first') + '">' + (st.second ? 'Confirm (' + esc(STEP.second) + ')' : 'Confirm this size') + '</button> ' : '') +
        (c.isBase && c.has ? mixApproveBtn(mixSt) : '') +
        '<button type="button" class="btn sm" data-zedit="' + esc(z.id) + '" title="Change the yards of this run size">Edit</button> ' +
        ((c.isBase && zs.length < 2) ? '' : '<button type="button" class="btn sm" data-zrm="' + esc(z.id) + '" title="Remove">&#10005;</button>') + '</td></tr>';
    }), mixAt = zs.filter(function (z) { return Number(z.yards) < baseY; }).length;
    if (mixRow) rowHtml.splice(mixAt, 0, mixRow);
    $('#sizeRows').innerHTML = rowHtml.length ? rowHtml.join('') : '<tr><td colspan="5" class="empty">' + (S.sizesErr ? 'The run sizes could not be read: ' + esc(S.sizesErr) : 'No run sizes yet. Add the sizes this mix is made at.') + '</td></tr>';
    /* the same sizes as a strip over the recipe: which one is on screen, and where each one stands */
    var strip = $('#runStrip');
    if (strip) {
      var onMix = !E.runId, mixIn = zs.some(function (z) { return Math.abs(Number(z.yards) - baseY) < 0.005; });
      var pills = zs.map(function (z) {
        var c = sizeCheck(recipe, baseY, z), st = sizeState(c, mixSt), on = E.runId === z.id || (onMix && Math.abs(Number(z.yards) - baseY) < 0.005);
        var cls = st.label === 'Needs review' ? 'review' : st.key === 'ok' ? 'ok' : st.second ? 'second' : st.key === 'wait' ? 'wait' : 'draft';
        return '<button type="button" class="runpill ' + cls + (on ? ' on' : '') + '" ' + (Math.abs(Number(z.yards) - baseY) < 0.005 ? 'data-zback="1"' : 'data-zview="' + esc(z.id) + '"') + ' aria-pressed="' + (on ? 'true' : 'false') + '" title="' + esc(st.why || st.label) + '">' +
          '<span class="runy">' + esc(qty(z.yards)) + ' yd' + (unitsNice(z.yards) ? ' <span class="runu">' + esc(unitsNice(z.yards)) + '</span>' : '') + '</span><span class="runb">' + (c.has ? esc(whole(c.w.batches)) + ' ' + esc(plural('batch', c.w.batches)) : 'no recipe yet') + '</span>' +
          '<span class="runs">' + (on ? 'Working on this · ' : '') + esc(st.label) + '</span></button>';
      });
      var mxs = mixSizeState(mixSt, recipe.lines.length > 0);
      if (baseY && !mixIn) pills.splice(mixAt, 0, '<button type="button" class="runpill ' + (mxs.key === 'ok' ? 'ok' : mxs.key === 'wait' ? 'wait' : 'draft') + (onMix ? ' on' : '') + '" data-zback="1" aria-pressed="' + (onMix ? 'true' : 'false') + '" title="' + esc(mxs.why || mxs.label) + '"><span class="runy">' + esc(qty(baseY)) + ' yd' + (unitsNice(baseY) ? ' <span class="runu">' + esc(unitsNice(baseY)) + '</span>' : '') + '</span><span class="runb">' + (function () { var bw = work(recipe, baseY); return bw.man.rows.length ? esc(whole(bw.batches)) + ' ' + esc(plural('batch', bw.batches)) : 'no recipe yet'; })() + '</span><span class="runs">' + (onMix ? 'Working on this · ' : '') + esc(mxs.label) + '</span></button>');
      strip.hidden = pills.length < 2;
      var cur = E.runId ? zs.find(function (z) { return z.id === E.runId; }) : null, cc = cur ? sizeCheck(recipe, baseY, cur) : null, cst = cc ? sizeState(cc, mixSt) : {};
      strip.innerHTML = '<span class="runlab">Run sizes</span>' + pills.join('') +
        (cc && cc.needs && (cst.second ? S.can.second : S.can.first) ? '<button type="button" class="btn sm addbtn runok" data-zok="' + esc(cur.id) + '" data-sig="' + esc(cc.sig) + '" data-step="' + (cst.second ? 'second' : 'first') + '">Confirm the ' + esc(qty(cur.yards)) + ' yd size' + (cst.second ? ' (' + esc(STEP.second) + ')' : '') + '</button>' : '') +
        (onMix && baseY && recipe.lines.length ? mixApproveBtn(mixSt, 'runok') : '') +
        (cur && E.sizeEdit === cur.id ? '<span class="runedit">Change the ' + esc(qty(cur.yards)) + ' yd size to <input class="numin" data-zval="' + esc(cur.id) + '" inputmode="decimal" value="' + esc(qty(cur.yards)) + '" aria-label="New run size in yards"> yd <button type="button" class="btn sm addbtn" data-zsave="1">Save</button> <button type="button" class="btn sm" data-zcancel="1">Cancel</button></span>'
          : cur ? '<button type="button" class="btn sm" data-zedit="' + esc(cur.id) + '">Change this size</button>' + '<button type="button" class="btn sm runrm" data-zrm="' + esc(cur.id) + '">Delete this size</button>'
          : (function () { var bz = onMix ? zs.find(function (z) { return Math.abs(Number(z.yards) - baseY) < 0.005; }) : null; return bz && zs.length > 1 ? '<button type="button" class="btn sm runrm" data-zrm="' + esc(bz.id) + '">Delete this size</button>' : ''; })()) +
        '<span class="runhelp">Numbers typed on a size stay with that size.</span>';
    }
    var run = E.runId ? zs.find(function (z) { return z.id === E.runId; }) : null;
    var del = E.sizeDel ? zs.find(function (z) { return z.id === E.sizeDel.id; }) : null; if (E.sizeDel && !del) E.sizeDel = null;
    $('#sizeSum').innerHTML = (del ? '<div class="sizedel" role="alertdialog">' + (E.sizeDel.step === 1
        ? '<b>Delete the ' + esc(qty(del.yards)) + ' yd run size?</b> <button type="button" class="btn sm danger" data-zdel="yes">Yes, delete it</button> <button type="button" class="btn sm" data-zdel="no">Keep it</button>'
        : '<b>Are you sure?</b> Deleting the ' + esc(qty(del.yards)) + ' yd run size also removes its batches, typed volumes and package choices' + (del.board_product_id ? ', and takes it off the Mix Board (if it has already been scheduled there, it is kept as archived for the history)' : '') + '. It cannot be undone. <button type="button" class="btn sm danger" data-zdel="yes">Delete for good</button> <button type="button" class="btn sm" data-zdel="no">Keep it</button>') + '</div>' : '') +
      (zs.length ? '<b>' + n.ok + ' of ' + zs.length + ' run ' + plural('size', zs.length) + ' approved</b>' +
        (n.wait ? '<span>' + n.wait + ' waiting for ' + esc(STEP.second) + '</span>' : '') + (n.draft ? '<span class="badtext">' + n.draft + ' draft or not complete</span>' : '') : '') +
      '';
    /* the Finished yards box shows the size being worked on; it is the mix's own size again on the way back */
    var yb = $('#yards'); if (yb) { yb.disabled = false; yb.title = run ? 'The run size being worked on. Type a new number to change this run size.' : ''; if (yb !== document.activeElement) yb.value = run ? qty(run.yards) : E.yards; }
    var zin = $('[data-zval]'); if (zin && zin !== document.activeElement) { zin.focus(); zin.select(); }
  }
  /* A run size's own numbers are kept on the lines under its yards (and its packages under "yards x batches").
     Changing the size carries them to the new yards; deleting it clears them. */
  function moveSizeKeys(oldY, newY) {
    stash();
    var ok0 = sizeKey(oldY), pre = M.packKey(oldY, 0).split('x')[0] + 'x', nk = newY == null ? null : sizeKey(newY), npre = newY == null ? null : M.packKey(newY, 0).split('x')[0] + 'x';
    E.lines.forEach(function (l) {
      if (l.bySize && l.bySize[ok0]) {
        var o = l.bySize[ok0];
        if (nk) l.bySize[nk] = o.f != null && o.f !== '' ? { h: 0, w: o.f } : o;
        delete l.bySize[ok0];
      }
      Object.keys(l.packs || {}).forEach(function (k) {
        if (k.indexOf(pre) !== 0) return;
        l.packs = Object.assign({}, l.packs); if (npre) l.packs[npre + k.slice(pre.length)] = Object.assign({}, l.packs[k], { _auto: 1 }); delete l.packs[k];
      });
    });
  }
  /* No size is special: the one the recipe is kept at can go when another run size takes its place.
     On an approved or waiting mix that other size has to be confirmed itself. */
  function isBaseSize(z) { return !!z && num(E.yards) > 0 && Math.abs(Number(z.yards) - num(E.yards)) < 0.005; }
  function takeOverSize(z) {
    var others = sizesOf(E.id).filter(function (x) { return x.id !== z.id; }).reverse(), st = (mixById(E.id) || {}).status;
    if (!others.length) return { why: 'A mix needs at least one run size. Add another run size before deleting this one.' };
    var recipe = editorRecipe(), baseY = num(E.yards), done = others.filter(function (x) { return sizeCheck(recipe, baseY, x).done; });
    if (st === 'pending' || st === 'active') return done.length ? { keep: done[0] } : { why: 'Confirm another run size first: an approved mix needs at least one approved run size.' };
    return { keep: done[0] || others[0] };
  }
  async function changeRunYards(id, raw) {
    var y = num(raw), hint = $('#sizeHint'), z = S.sizes.find(function (x) { return x.id === id; }); hint.textContent = '';
    if (!z) return false;
    if (!(y > 0)) { hint.textContent = 'Enter the run size in yards.'; return false; }
    if (Math.abs(Number(z.yards) - y) < 0.005) { E.sizeEdit = ''; drawCalc(); return true; }
    if (sizesOf(E.id).some(function (x) { return x.id !== id && Math.abs(Number(x.yards) - y) < 0.005; })) { hint.textContent = 'That size is already listed.'; return false; }
    var zb = isBaseSize(z), mst = (mixById(E.id) || {}).status;
    if (zb ? (mst === 'active' || mst === 'pending') : (z.confirmed_at && sizeCheck(editorRecipe(), num(E.yards), z).done)) {
      hint.textContent = 'The ' + qty(z.yards) + ' yd run size is locked. Work on it and press Unlock to edit before changing its yards.'; E.sizeEdit = ''; drawCalc(); return false;
    }
    if (num(E.yards) > 0 && Math.abs(Number(z.yards) - num(E.yards)) < 0.005) {      /* the size the recipe is kept at */
      if (E.runId) setRun('');
      E.yards = qty(y); E.sizeEdit = ''; $('#yards').value = E.yards; drawProc(); drawLines(); drawCalc(); checkDirty(); touched();
      toast('Run size changed to ' + qty(y) + ' yd. Check its volumes and packages.'); return true;
    }
    try {
      var was = Number(z.yards);
      must(await db.from('mix_sizes').update({ yards: y }).eq('id', id));
      moveSizeKeys(was, y);
      S.sizes = must(await db.from('mix_sizes').select('*').order('sort')); E.sizeEdit = '';
      swapIn(); drawLines(); drawCalc(); checkDirty(); toast('Run size changed from ' + qty(was) + ' yd to ' + qty(y) + ' yd. Type its volumes again and check its packages.');
      return true;
    } catch (err) { hint.textContent = friendly(err); return false; }
  }
  async function sizeAction(e) {
    var okb = e.target.closest('[data-zok]'), rm = e.target.closest('[data-zrm]'), hint = $('#sizeHint'); hint.textContent = '';
    if (e.target.closest('[data-zval]')) return;                       /* typing a new size */
    var zm = e.target.closest('[data-zmix]'); if (zm) { if (E.runId) { setRun(''); drawLines(); drawCalc(); } saveMix(zm.dataset.zmix); return; }
    if (e.target.closest('[data-zback]')) { setRun(''); drawLines(); drawCalc(); return; }
    var ed = e.target.closest('[data-zedit]'); if (ed) { E.sizeEdit = ed.dataset.zedit; E.sizeDel = null; drawCalc(); return; }
    if (e.target.closest('[data-zcancel]')) { E.sizeEdit = ''; drawCalc(); return; }
    if (e.target.closest('[data-zsave]')) return;                      /* leaving the box saves it */
    /* deleting asks twice */
    var dl = e.target.closest('[data-zdel]');
    if (dl) {
      if (dl.dataset.zdel === 'no' || !E.sizeDel) { E.sizeDel = null; drawCalc(); return; }
      if (E.sizeDel.step === 1) { E.sizeDel.step = 2; drawCalc(); return; }
      var gone = S.sizes.find(function (x) { return x.id === E.sizeDel.id; }); E.sizeDel = null;
      try {
        if (gone && isBaseSize(gone)) {
          /* the recipe moves onto another run size, then this one goes; the server does both in one step */
          var over = takeOverSize(gone); if (!over.keep) { hint.textContent = over.why; drawCalc(); return; }
          if (isDirty()) { if (canAuto()) await saveMix('auto'); if (isDirty()) { hint.textContent = 'Save the mix first, then delete the run size.'; drawCalc(); return; } }
          var mid = E.id, gy = qty(gone.yards);
          must(await db.rpc('delete_base_size', { p_mix: mid, p_keep: over.keep.id }));
          try { window.localStorage.setItem('mm.run.' + mid, ''); } catch (e2) { /* no storage */ }
          E = null; await load(); openEditor(mixById(mid)); toast('The ' + gy + ' yd run size was deleted.');
          return;
        }
        if (gone) {
          if (E.runId === gone.id) setRun('');
          must(await db.from('mix_sizes').delete().eq('id', gone.id));
          if (!(num(E.yards) > 0 && Math.abs(num(E.yards) - Number(gone.yards)) < 0.005)) moveSizeKeys(Number(gone.yards), null);
          S.sizes = must(await db.from('mix_sizes').select('*').order('sort')); swapIn(); drawLines(); drawCalc(); checkDirty(); toast('The ' + qty(gone.yards) + ' yd run size was deleted.');
        }
      } catch (err) { hint.textContent = friendly(err); drawCalc(); }
      return;
    }
    var vw = !okb && !rm && e.target.id !== 'sizeAdd' && !e.target.closest('.addbar') ? e.target.closest('[data-zview]') : null;
    if (vw) { setRun(E.runId === vw.dataset.zview ? '' : vw.dataset.zview); E.sizeEdit = ''; drawLines(); drawCalc(); return; }
    try {
      if (okb) {
        var saved = mixById(E.id), sigL = function (l) { return [l.ingredient_id, Number(l.amount), l.factor || '', JSON.stringify(l.bySize || {})]; },
          dirty = JSON.stringify(recipeOfMix(saved).lines.map(sigL)) !== JSON.stringify(cleanLines().map(sigL)) || num(E.multiplier) !== Number(saved.multiplier);
        if (dirty) { hint.textContent = 'Save the mix first, then confirm the size, so what is confirmed is what is saved.'; return; }
        var zz = S.sizes.find(function (x) { return x.id === okb.dataset.zok; }), zw = zz ? work(editorRecipe(), Number(zz.yards)) : null;
        if (zw && !zw.chosen) { hint.textContent = 'Choose the number of batches for this size first: click "Work on this size" and fill in the Batches box.'; return; }
        var zc = zz ? sizeCheck(editorRecipe(), num(E.yards), zz) : null;
        if (zc && zc.untyped.length) { hint.textContent = 'This size cannot be confirmed yet. Type the volume for ' + zc.untyped.join(', ') + ' while this size is on screen.'; return; }
        /* over the screen or using partial packages: the second approver's to confirm */
        var zSecond = !!zc && zc.second;
        if (zSecond && !S.can.second) { hint.textContent = 'This size is outside the preapproved bounds, so ' + STEP.second + ' confirms it.'; return; }
        okb.disabled = true; must(await db.rpc('confirm_mix_size', { p_size: okb.dataset.zok, p_sig: okb.dataset.sig, p_step: zSecond ? 'second' : 'first' })); E.lockStale = true;
      } else if (rm) {
        var rz = S.sizes.find(function (x) { return x.id === rm.dataset.zrm; });
        if (isBaseSize(rz)) { var to = takeOverSize(rz); if (!to.keep) { hint.textContent = to.why; return; } }
        E.sizeDel = { id: rm.dataset.zrm, step: 1 }; E.sizeEdit = ''; drawCalc(); return;
      }
      else if (e.target.id === 'sizeAdd') {
        var y = num($('#sizeNew').value); if (!(y > 0)) { hint.textContent = 'Enter the run size in yards.'; return; }
        if (sizesOf(E.id).some(function (z) { return Number(z.yards) === y; })) { hint.textContent = 'That size is already listed.'; return; }
        must(await db.from('mix_sizes').insert({ mix_id: E.id, yards: y, board_unit: 'yd', sort: 99 })); $('#sizeNew').value = '';
      } else return;
      S.sizes = must(await db.from('mix_sizes').select('*').order('sort')); drawCalc();
      if (okb) toast('Run size confirmed.');
    } catch (err) { hint.textContent = friendly(err); if (okb) okb.disabled = false; }
  }
  /* Deleting a mix, whatever its status. Asks twice; the server keeps a mix that has orders. */
  /* Archiving from the list: the mix moves to the Archived tab, where it can be deleted. */
  function archiveMixDialog(mix) {
    if (!mix) return;
    var st = mix.status, m = openModal('<h2>Archive this mix</h2><p style="margin:0"><b>Archive ' + esc(mix.name) + '?</b> ' +
      esc(st === 'active' ? 'It is approved.' : st === 'pending' ? 'It is waiting for ' + STEP.second + '.' : 'It is a draft.') + ' It moves to the Archived tab and can no longer be quoted or ordered. It can be deleted from there.</p>' +
      '<div class="hint" id="am-hint" role="alert"></div><div class="actions"><button class="btn primary" id="am-ok">Archive</button><button class="btn" id="am-cancel">Cancel</button></div>');
    $('#am-cancel', m).addEventListener('click', closeModal);
    $('#am-ok', m).addEventListener('click', async function () {
      this.disabled = true;
      try { must(await db.from('mixes').update({ status: 'archived' }).eq('id', mix.id)); closeModal(); await refresh(mix.name + ' was archived.'); }
      catch (err) { this.disabled = false; $('#am-hint', m).textContent = friendly(err); }
    });
  }
  function deleteMixDialog(mix) {
    if (!mix) return;
    var id = mix.id, name = mix.name || 'this mix', step = 1, stNote = 'It is archived.';
    var m = openModal('<h2>Delete this mix</h2><div id="dm-body"></div><div class="hint" id="dm-hint" role="alert"></div>' +
      '<div class="actions"><button class="btn danger" id="dm-ok"></button><button class="btn" id="dm-cancel">Keep it</button></div>');
    function draw() {
      $('#dm-body', m).innerHTML = step === 1 ? '<p style="margin:0"><b>Delete ' + esc(name) + '?</b> ' + esc(stNote) + '</p>'
        : '<p style="margin:0"><b>Are you sure?</b> Deleting ' + esc(name) + ' removes its recipe, run sizes, approvals and notes. It cannot be undone.</p>';
      $('#dm-ok', m).textContent = step === 1 ? 'Yes, delete it' : 'Delete for good';
    }
    draw();
    $('#dm-cancel', m).addEventListener('click', closeModal);
    $('#dm-ok', m).addEventListener('click', async function () {
      if (step === 1) { step = 2; draw(); return; }
      this.disabled = true;
      try { must(await db.rpc('delete_mix', { p_mix: id })); closeModal(); E = null; await refresh(name + ' was deleted.'); }
      catch (err) { this.disabled = false; $('#dm-hint', m).textContent = friendly(err); }
    });
  }
  function sendBackDialog() {
    var id = E.id, m = openModal('<h2>Send back to draft</h2><p class="muted" style="margin:0">The mix goes back to draft and needs both approvals again.</p>' +
      '<label class="field">What needs to change<textarea id="sb-note" rows="3" maxlength="500"></textarea></label><div class="hint" id="sb-hint" role="alert"></div>' +
      '<div class="actions"><button class="btn primary" id="sb-ok">Send back</button><button class="btn" id="sb-cancel">Cancel</button></div>');
    $('#sb-cancel', m).addEventListener('click', closeModal);
    $('#sb-ok', m).addEventListener('click', async function () {
      this.disabled = true;
      try { must(await db.rpc('send_back_mix', { p_mix: id, p_note: $('#sb-note', m).value })); closeModal(); E = null; await refresh('Sent back to draft.'); }
      catch (err) { this.disabled = false; $('#sb-hint', m).textContent = friendly(err); }
    });
  }
  /* "Customer paid" when the customer bought everything this line uses; for a packaged
     material drawing on several sizes, says so when only some of them are the customer's. */
  function paidBy(ing, r) {
    if (ing.source !== 'group') return ing.customerSupplied ? 'Customer paid' : '';
    var parts = (r && r.parts) || [], mine = parts.filter(function (x) { var i = S.ingredients.find(function (y) { return y.id === x.item_id; }); return i && i.customerSupplied; }).length;
    return !mine ? '' : mine === parts.length ? 'Customer paid' : 'Part customer paid';
  }
  /* What the last count found. Bulk materials by the yard are not counted. */
  function onHandText(i) {
    if (i.source !== 'fert') return '<span class="muted" title="Loose bulk materials are not counted">—</span>';
    return i.onHand == null ? '<span class="muted">not counted</span>' : '<span class="mono">' + esc(qty(i.onHand)) + '</span>' + (i.unit ? ' <span class="muted">' + esc(i.unit) + '</span>' : '') +
      (i.packageLbs && !/^(lb|lbs|pound|pounds)$/i.test(i.unit.trim()) ? '<span class="sub mono">' + esc(qty(Math.round(i.onHand * i.packageLbs * 100) / 100)) + ' lb</span>' : '') +
      (i.yieldCf ? '<span class="sub mono" title="Usable in mixes">' + esc(qty(Math.round(i.onHand * i.yieldCf / 27 * 10) / 10)) + ' yd</span>' : '');
  }
  /* The cost of one unit, as used for this mix: the on-hand cost until someone types over it. */
  function costBox(l, x) {
    if (x.customerSupplied) return '<span class="tag paid" title="The customer paid for this stock, so it adds no cost to the mix">Customer paid</span>';
    var base = x.cost == null ? null : Number(x.cost), typed = typedCosts([l])[x.id];
    var edited = typed != null && typed !== base, used = edited ? typed : base, line = esc(l.ingredient_id), id = esc(x.id);
    return '<div class="costin' + (edited ? ' edited' : '') + '"><span class="muted">$</span><input class="numin uc" inputmode="decimal" data-uc="' + id + '" data-line="' + line +
      '" value="' + esc(used == null ? '' : plainCost(used)) + '" placeholder="' + (base == null ? 'no cost' : '') + '" aria-label="' + esc('Cost of ' + (x.stockName || x.name) + ' for this mix') + '">' +
      '<span class="muted u">/ ' + esc(costUnit(x)) + '</span></div>' +
      '<span class="sub">' + (edited ? 'on hand ' + esc(unitCost(base)) + ' · <button type="button" class="linkbtn" data-ucset="' + id + '" data-line="' + line + '" data-val="">reset</button>'
        : base == null ? '<span class="badtext">no cost on the sheet</span>' : 'on-hand cost') +
      (x.nextCost != null && Number(x.nextCost) !== used ? ' · incoming ' + esc(unitCost(x.nextCost)) + ' <button type="button" class="linkbtn" data-ucset="' + id + '" data-line="' + line + '" data-val="' + esc(x.nextCost) + '">use</button>' : '') + '</span>';
  }
  function setCost(lineId, itemId, raw) {
    var l = E.lines.find(function (x) { return x.ingredient_id === lineId; }), base = S.ingredients.find(function (x) { return x.id === itemId; });
    if (!l || !base) return true;
    var t = String(raw == null ? '' : raw).replace(/[$,\s]/g, ''), v = num(t);
    l.costs = l.costs || {};
    if (t === '' || (base.cost != null && v === Number(base.cost))) delete l.costs[itemId];
    else if (v >= 0) l.costs[itemId] = v;
    else return false;
    return true;
  }
  /* The band under a packaged material. Left: the whole packages in each batch. Middle: when
     whole packages can't hit the recipe, the amount under it and the amount over it to choose
     between. Right, folded away: every size it may draw on and what was on hand. */
  function chips(parts, key) {
    return parts.map(function (x) { return '<span class="pk"><b>' + esc(whole(x[key])) + '</b> × ' + esc(packName(x.package, x.cf, x[key], x.packed)) + '</span>'; }).join('');
  }
  /* Under a packaged ingredient's line: only what stops it working. The sizes themselves are rows of the table. */
  function drawFit(l, ing, r, Y, batches) {
    var id = l.ingredient_id, box = $('[data-fit="' + id + '"]');
    if (!box) return;
    var items = M.eligible(ing.group.items, l.supplier, E.customer_id);
    box.innerHTML = items.length ? '' : '<span class="badtext">Nothing on the Fertilizers list matches' + (l.supplier ? ' from ' + esc(l.supplier) : '') +
      '. Give the item this recipe name, a package size' + (l.supplier ? ' and this supplier' : '') + ' in the Products tool.</span>';
  }
  /* A packaged ingredient (peat, coir, perlite…) is mixed by the package, so each size it comes in is a row of
     its own in the table's columns: how many each batch takes and how many in all, both of which can be typed.
     Typing a number of packages works the percent of the mix back from it. */
  function drawSizeRows(l, ing, r, Y, w, mainTr) {
    var id = l.ingredient_id, B = w.batches, old = [].slice.call(document.querySelectorAll('tr.sizerow[data-for="' + id + '"]'));
    var ae = document.activeElement, mine = ae && ae.closest && ae.closest('tr.sizerow[data-for="' + id + '"]');
    var show = !!(r && Y && !r.missing && num(l.amount) > 0), cfB = show ? r.cf : null, unchosen = show && !r.picked && !r.loose;
    var gt = $('[data-gtot="' + id + '"]'), gp = $('[data-gper="' + id + '"]');
    function setKeep(cell, text) { var keep = cell.querySelector('[hidden]'); cell.textContent = text; if (keep) cell.appendChild(keep); }
    /* the number in the cell, its unit underneath like every other column */
    var pkNow = (l.packs || {})[curPackKey()], pkSrc = pkNow && pkNow._auto ? 'calculated' : 'chosen';   /* filled in from another size, or picked here */
    function setUnit(cell, on) { if (on) cell.setAttribute('data-unit', 'cu ft · ' + pkSrc); else cell.removeAttribute('data-unit'); cell.classList.toggle('calcnum', !!on && pkSrc === 'calculated'); }
    if (gt) { setKeep(gt, show && !unchosen ? qty(cfB * B) : '—'); setUnit(gt, show && !unchosen); }
    if (gp) { setKeep(gp, show && !unchosen ? qty(cfB) : '—'); setUnit(gp, show && !unchosen); }
    if (mine && ae.classList.contains('uc')) return;      /* a cost is being typed in one of these rows */
    var focusKey = mine ? (ae.dataset.pkeach ? 'pkeach=' + ae.dataset.pkeach : ae.dataset.pkall ? 'pkall=' + ae.dataset.pkall : ae.dataset.uc ? 'uc=' + ae.dataset.uc : '') : '';
    old.forEach(function (x) { x.remove(); });
    /* until packages are chosen the sizes stay folded away: the options are the thing to look at */
    if (unchosen && (r.packOptions || []).length && !(E.sz && E.sz[id])) return;
    var items = M.eligible(ing.group.items, l.supplier, E.customer_id); if (!items.length) return;
    var inUse = {}; ((show && !unchosen && r.parts) || []).forEach(function (x) { inUse[x.item_id] = x; });
    var partId = null, partUsed = 0, partOf = 0;
    if (show && r.partial && !unchosen && r.parts.length) {            /* the shortfall comes out of the smallest size opened */
      var opened = r.parts.reduce(function (t, x) { return t + x.perBatch * x.cf; }, 0);
      var last = r.parts.reduce(function (m, x) { return !m || x.cf < m.cf ? x : m; }, null);
      partId = last.item_id; partOf = last.perBatch * last.cf; partUsed = Math.max(0, partOf - (opened - r.cf));
    }
    var seen = {}, rawY = Y ? Y * lineFactor(l, w.man.multiplier) : 0, short = {}, typedC = typedCosts([l]);
    /* what each size adds to the line's cost; a partial is charged for what is used, as the line total is */
    var openedCf = ((show && !unchosen && r.parts) || []).reduce(function (t, x) { return t + x.perBatch * x.cf; }, 0), useScale = show && r.partial && openedCf > 0 ? r.cf / openedCf : 1;
    ((show && r.short) || []).forEach(function (x) { short[x.name] = x; });
    var html = items.map(function (x) {
      var cf = M.packCf(x), key = Math.round(cf * 100), first = !seen[key]; seen[key] = 1;
      var u = inUse[x.id], each = u ? u.perBatch : 0, sh = short[x.stockName || x.name];
      var allRaw = rawSum(w), share = u && allRaw > 0 && !r.partial ? actPct(each * cf * B / 27 / allRaw * 100) : '';
      function box(all) {
        if (!first && !u) return '<span class="muted">not used</span>';
        var n = all ? each * B : each, attr = all ? 'data-pkall' : 'data-pkeach', opens = n;
        /* A partial shows what the batch really takes (2.96 bales), so whole numbers in these boxes always mean whole packages. */
        if (x.id === partId && cf > 0) { n = M.round((partUsed / cf) * (all ? B : 1), 4); if (all) opens = Math.ceil(partUsed / cf * B - 1e-6); }   /* over the whole mix, only what is really opened */
        if (x.by_cf) {                                    /* measured by the cubic foot: the tote count is for inventory */
          return '<span class="pkcell"><input class="numin pkin" inputmode="decimal" ' + attr + '="' + esc(x.id) + '" data-line="' + esc(id) + '" data-cf="1" value="' + (Y ? esc(qty(n * cf)) : '') + '"' + (Y ? '' : ' disabled placeholder="needs mix size"') +
            ' aria-label="' + esc(x.stockName + ' cubic feet' + (all ? ' in all' : ' in each batch')) + '"><span class="muted pku">cu ft</span></span>' +
            (u ? '<span class="sub">' + esc(qty(n)) + ' ' + esc(plural(x.package, 2)) + ' from stock</span>' : '');
        }
        return '<span class="pkcell"><input class="numin pkin" inputmode="decimal" ' + attr + '="' + esc(x.id) + '" data-line="' + esc(id) + '" value="' + (Y && !unchosen ? esc(qty(n)) : '') + '"' + (Y ? (unchosen ? ' placeholder="—" title="Pick a package option, or type the packages"' : '') : ' disabled placeholder="needs mix size"') +
          ' aria-label="' + esc(packName(x.package, cf, 2, x.packedCf) + (all ? ' in all' : ' in each batch')) + '"><span class="muted pku">' + esc(plural(x.package, n === 1 ? 1 : 2)) + '</span></span>' +
          (x.id === partId ? '<span class="sub"><span class="tag bad">Partial</span> opens ' + esc(whole(opens)) + ', uses ' + esc(qty(partUsed * (all ? B : 1))) + ' of ' + esc(qty(partOf * (all ? B : 1))) + ' cu ft' +
            (all ? '' : ' · <button type="button" class="linkbtn" data-pkwhole="' + esc(x.id) + '" data-line="' + esc(id) + '" data-val="' + esc(each) + '" title="Move this line\'s loss factor so each batch takes exactly the whole packages it opens">use it whole</button>') + '</span>' : '');
      }
      return '<tr class="sizerow' + (u ? ' using' : '') + (r && r.partial && !unchosen ? ' haspart' : '') + '" data-for="' + esc(id) + '"><td><span class="szname">&#8627; ' + esc(x.by_cf ? 'By the cubic foot' : packName(x.package, cf, 1, x.packedCf)) + '</span>' +
        (x.by_cf ? '<span class="sub">Stocked in ' + esc(packName(x.package, cf, 2, x.packedCf)) + ', for inventory only</span>' : '') +
        '<span class="sub">' + esc(x.stockName) + (x.reserved.length ? ' <span class="tag">Held for this customer</span>' : '') + '</span></td>' +
        '<td></td><td></td><td class="n mono muted"' + (share ? ' data-unit="of mix"' : '') + '>' + esc(share) + '</td>' +
        '<td class="n">' + box(true) + '</td><td class="n">' + box(false) + '</td>' +
        '<td class="n">' + onHandText(x) + (sh ? '<span class="sub badtext">needs ' + esc(whole(sh.need)) + '</span>' : '') + '</td><td class="n">' + costBox(l, x) + '</td>' +
        '<td class="n mono" data-sizecost="' + esc(x.id) + '">' + (function () {
          if (!u) return '';
          if (x.customerSupplied) return esc(money(0));
          var c = typedC[x.id] != null ? typedC[x.id] : x.cost;
          return c == null || isNaN(Number(c)) ? '—' : esc(money(each * B * Number(c) * useScale));
        })() + '</td><td></td></tr>';
    }).join('');
    mainTr.insertAdjacentHTML('afterend', html);
    if (focusKey) { var k = focusKey.split('='), el = document.querySelector('tr.sizerow[data-for="' + id + '"] [data-' + k[0] + '="' + k[1] + '"]'); if (el) { el.focus(); if (el.select) el.select(); } }
  }
  /* A number of packages typed for one size: the percent of the mix that makes exactly that. */
  /* A tower is only ever used whole: it cannot be split between batches. */
  function isTower(x) { return /tower/i.test([x.name, x.stockName, x.package].join(' ')); }
  var packWhy = '';
  function setPacks(lineId, itemId, raw, all) {
    packWhy = '';
    var l = E.lines.find(function (x) { return x.ingredient_id === lineId; }), ing = l && ingOf(l, ingMap()), Y = curYards();
    if (!l || !ing || !ing.group || !Y) return false;
    var n = String(raw).trim() === '' ? 0 : num(raw); if (!(n >= 0)) return false;
    var w = work(editorRecipe(), Y), r = w.man.rows.find(function (x) { return x.ingredient_id === lineId; }), B = w.batches;
    var items = M.eligible(ing.group.items, l.supplier, E.customer_id), counts = {}, had = chosenPacks(l);
    /* start from what is in the boxes: the packages chosen, or whole packages the target already makes */
    if (had) Object.keys(had).forEach(function (k) { if (k.charAt(0) !== '_') counts[k] = had[k]; });
    else if (r && !r.missing && r.parts && r.loose) r.parts.forEach(function (x) { counts[x.item_id] = x.perBatch; });
    var typedFor = items.filter(function (x) { return x.id === itemId; })[0];
    if (typedFor && typedFor.by_cf) n = n / M.packCf(typedFor);   /* cubic feet were typed, not packages */
    counts[itemId] = all ? n / B : n;
    if (typedFor && isTower(typedFor) && Math.abs(counts[itemId] - Math.round(counts[itemId])) > 1e-6) {
      var lo = Math.floor(counts[itemId]), hi = lo + 1;
      packWhy = 'A tower cannot be split. ' + (all ? qty(n) + ' over ' + whole(B) + ' ' + plural('batch', B) + ' is ' + qty(counts[itemId]) + ' a batch. ' : '') + 'Use whole towers in each batch: ' + (lo > 0 ? whole(lo * (all ? B : 1)) + ' or ' : '') + whole(hi * (all ? B : 1)) + (all ? ' in all' : ' a batch') + '.';
      return false;
    }
    var cf = items.reduce(function (t, x) { return t + (Number(counts[x.id]) || 0) * M.packCf(x); }, 0), rawY = Y * lineFactor(l, w.man.multiplier);
    if (!(cf > 0) || !(rawY > 0)) return false;
    if (!(num(l.amount) > 0)) {                         /* no target yet: the packages typed set it */
      l.amount = String(M.round(cf * B / 27 / rawY * 100, 6));
      var pin = $('[data-amt="' + lineId + '"]'); if (pin) { pin.value = l.amount; pin.classList.remove('err'); }
    }
    setChosen(l, counts);                               /* the target stays; these are what goes in */
    return true;
  }
  /* By the yard, the bag and the tote: suggested, what will be charged, the margin that leaves, and the weight. */
  function drawVessels(w, Y) {
    var has = Y > 0 && w.man.rows.length > 0, floor = Number(S.settings.min_margin) || 0;
    var v = packOf(w, { bag: E.bagSize, tote: E.toteSize }, { yard: num(E.price), bag: num(E.priceBag), tote: num(E.priceTote) });
    var low = false;
    function lb(x) { return has && x != null ? whole(x) + ' lb' : '—'; }
    ['yard', 'bag', 'tote'].forEach(function (k) {
      var r = v[k], show = has && w.man.complete;
      $('#v-' + k + '-sug').textContent = show && r.suggested != null ? money(r.suggested) : '—';
      var m = $('#v-' + k + '-margin'), under = show && r.margin != null && r.margin < floor;
      m.textContent = show && r.margin != null ? r.margin.toFixed(1) + '%' + (r.final == null ? ' at suggested' : '') : '—';
      m.className = 'v mono' + (under ? ' badtext' : ''); if (under) low = true;
      $('#v-' + k + '-total').textContent = show && r.total != null ? money(r.total) : '—';
      $('#v-' + k + '-count').textContent = !has ? '' : k === 'yard' ? qty(Y) + ' yd' : whole(r.count) + ' ' + plural(k, r.count);
      $('#v-' + k + '-weight').textContent = lb(r.weight);
      var inp = $('#' + (k === 'yard' ? 'mPrice' : k === 'bag' ? 'mPriceBag' : 'mPriceTote'));
      inp.placeholder = show && r.suggested != null ? r.suggested.toFixed(2) : '0.00';
    });
    $('#v-bag-pallet').textContent = lb(v.bag.palletWeight);
    $('#v-bag-palletn').textContent = has ? whole(v.bag.pallets) + ' ' + plural('pallet', v.bag.pallets) + ' · ' + v.bag.perPallet + ' bags of ' + qty(E.bagSize) + ' cu ft on each' : '';
    var note = $('#mPriceNote');
    note.textContent = !has ? '' : low ? 'A price here leaves less than the ' + qty(floor) + '% minimum margin.'
      : 'Leave a final price blank to use the suggested one. Each price is set on its own.';
    note.className = low ? 'badtext' : '';
  }

  /* ---------- customer: find one, or add it without leaving the mix ---------- */
  function custNote() { $('#custNote').textContent = E.customer_id ? '' : 'No customer chosen — this saves as a house mix.'; }
  function customerPicker() {
    var inp = $('#cust'), list = $('#custList');
    function close() { list.hidden = true; list.innerHTML = ''; }
    function draw() {
      var text = inp.value.trim(), q = norm(text), words = q.split(' ').filter(Boolean);
      var hits = S.customers.filter(function (c) {
        if (!c.active) return false;
        var n = norm(c.name);
        return !q || n.indexOf(q) !== -1 || q.indexOf(n) !== -1 || (words.length && words[0].length > 2 && n.split(' ')[0] === words[0]);
      }).slice(0, 8);
      var exact = S.customers.find(function (c) { return norm(c.name) === q; });
      list.innerHTML = hits.map(function (c) {
        return '<button type="button" class="pick" data-pick="' + esc(c.id) + '">' + esc(c.name) +
          (c.city ? ' <span class="muted">· ' + esc(c.city) + '</span>' : '') + '</button>';
      }).join('') +
        (q && !exact ? (hits.length ? '<div class="pick note">Already on the list? Pick it above instead of adding it again.</div>' : '') +
          '<button type="button" class="pick new" data-new="1">+ Add “' + esc(text) + '” as a new customer</button>' : '') +
        '<button type="button" class="pick" data-pick="">House mix (no customer)</button>';
      list.hidden = false;
    }
    function choose(id) { E.customer_id = id || null; inp.value = custName(E.customer_id); close(); custNote(); drawLines(); }
    inp.addEventListener('focus', draw);
    inp.addEventListener('input', function () { E.customer_id = null; custNote(); draw(); });
    inp.addEventListener('keydown', function (e) { if (e.key === 'Escape') { close(); inp.blur(); } });
    inp.addEventListener('blur', function () {
      setTimeout(function () {
        if (!E || !document.body.contains(inp) || list.contains(document.activeElement)) return;
        close(); if (!E.customer_id) inp.value = '';
      }, 150);
    });
    /* mousedown, so the choice lands before the box loses focus */
    list.addEventListener('mousedown', function (e) { if (e.target.closest('.pick')) e.preventDefault(); });
    list.addEventListener('click', async function (e) {
      var b = e.target.closest('.pick'); if (!b || b.classList.contains('note')) return;
      if (!b.dataset.new) { choose(b.dataset.pick); return; }
      var name = inp.value.trim(); b.disabled = true;
      try {
        var made = must(await db.from('customers').insert({ name: name }).select().single());
        S.customers.push(made); S.customers.sort(function (a, c) { return a.name.localeCompare(c.name); });
        choose(made.id); toast('Customer added.');
      } catch (err) {
        if (err && err.code === '23505') {   /* someone else added it, or it is switched off */
          S.customers = must(await db.from('customers').select('*').order('name'));
          var hit = S.customers.find(function (x) { return norm(x.name) === norm(name); });
          if (hit) { choose(hit.id); toast('That customer was already on the list.'); return; }
        }
        $('#hint').textContent = R.friendly(err); close();
      }
    });
  }

  async function saveMix(then) {
    var hint = $('#hint'), byId = ingMap();
    var auto = then === 'auto';                         /* autosave: the same save, said nothing about, and the editor stays as it is */
    if (!auto && autoBusy) { try { await autoBusy; } catch (e) { /* the save below says what is wrong */ } if (!E) return; }
    if (!auto) clearTimeout(autoTimer);
    if (auto) { E.autoWhy = ''; hint = { textContent: '' }; }
    hint.textContent = '';
    function stop(msg, sel) { if (auto) { E.autoWhy = msg.replace(/\.$/, ''); E.autoState = ''; barState(); return; } hint.textContent = msg; var f = sel && $(sel); if (f) f.focus(); }
    var name = E.name.trim(), price = E.price.trim() === '' ? null : num(E.price);
    var yards = E.yards.trim() === '' ? null : num(E.yards), mult = num(E.multiplier);
    var margin = E.margin.trim() === '' ? null : num(E.margin), freight = E.freight.trim() === '' ? 0 : num(E.freight);
    var approving = then === 'approve1';
    if (auto && !name) return stop('Give the mix a name.');
    var proposed = auto ? 0 : proposeSizes();            /* the other run sizes follow from the one just worked out */
    if (!name && approving) return stop('Give the mix a name.', '#name');
    if (!name) name = 'Untitled mix ' + new Date().toLocaleString(undefined, { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
    if (yards !== null && !(yards > 0)) return stop('Run size has to be a number of yards.', '#yards');
    if (!(mult >= 0.5 && mult <= 3)) return stop('The Volume Loss Factor has to be between 0.5 and 3. Use 1 for no loss.', '#mult');
    if (margin !== null && !(margin >= 0 && margin < 100)) return stop('Target margin has to be a percent under 100.', '#margin');
    if (!(freight >= 0)) return stop('Freight has to be a dollar amount.', '[data-freight]');
    if (E.other.some(function (c) { return (c.price.trim() !== '' && !(num(c.price) >= 0)) || (c.qty.trim() !== '' && !(num(c.qty) >= 0)); })) return stop('Each addition needs a quantity and a price.');
    if (price !== null && !(price >= 0)) return stop('Final price per yard has to be a number.', '#mPrice');
    var priceBag = E.priceBag.trim() === '' ? null : num(E.priceBag), priceTote = E.priceTote.trim() === '' ? null : num(E.priceTote);
    if (priceBag !== null && !(priceBag >= 0)) return stop('Final price per bag has to be a number.', '#mPriceBag');
    if (priceTote !== null && !(priceTote >= 0)) return stop('Final price per tote has to be a number.', '#mPriceTote');
    var badLf = E.lines.find(function (l) { return String(l.factor || '').trim() !== '' && !(num(l.factor) >= 0.5 && num(l.factor) <= 3); });
    if (badLf) return stop('The loss factor for ' + (ingOf(badLf, byId) || {}).name + ' has to be between 0.5 and 3.', '[data-lf="' + badLf.ingredient_id + '"]');
    var wrong = E.lines.find(function (l) { return String(l.amount).trim() !== '' && !(num(l.amount) > 0); });
    if (wrong) return stop('The amount for ' + (ingOf(wrong, byId) || {}).name + ' has to be a number above zero, or blank.', '[data-amt="' + wrong.ingredient_id + '"]');
    /* A draft keeps every ingredient, with or without an amount. Only an approved mix has to be complete. */
    stash();                                            /* the size on screen is filed; what is saved is the recipe plus each size's own numbers */
    var lines = E.lines.map(function (l) { return lineOf(baseLine(l), num(l.baseA) > 0 ? num(l.baseA) : ''); }), w = work(editorRecipe(), yards || 0);
    var todo = [], blank = E.lines.filter(function (l) { return !(num(l.amount) > 0); }), gone = w.man.rows.find(function (r) { return r.missing; });
    if (!E.lines.length) todo.push('at least one ingredient');
    if (blank.length) todo.push('an amount for ' + blank.map(function (l) { return (ingOf(l, byId) || {}).name; }).join(', '));
    var untyped = E.lines.filter(function (l) { return num(l.baseA) > 0 && isLoose(ingOf(l, byId)) && !heldAt(l, 'base'); });
    if (untyped.length) todo.push('a volume typed for ' + untyped.map(function (l) { return (ingOf(l, byId) || {}).name; }).join(', '));
    if (!yards) todo.push('a run size');
    else if (!(Math.round(num(E.batches)) >= 1)) todo.push('a number of batches chosen');
    var settle = settleList(w, yards || 0);              /* over the screen, or over 100%: not a stop, the second approver decides */
    if (!E.processing.length) todo.push('a production choice');
    if (!E.organic) todo.push('an organic choice');
    if (gone) todo.push('a match on the Fertilizers list for ' + gone.name + (gone.supplier ? ' from ' + gone.supplier : ''));
    /* costs are filled in later: a recipe is approved without them */
    if (then === 'order' && E.status !== 'active') return stop('This mix needs ' + STEP.first + '\'s and ' + STEP.second + '\'s approval before an order can be started.');
    if (approving && todo.length) return stop('This mix can\'t be approved yet. It still needs ' + todo.join('; ') + '. Save it as a draft until then.');
    var sigNow = editSig(), editing = E;
    if (auto) { E.autoState = 'saving'; barState(); }
    var wasStatus = E.status, btns = auto ? [] : [$('#save'), $('#saveOrder'), $('#approve1'), $('#approve2'), $('#barSave')].filter(Boolean); btns.forEach(function (b) { b.disabled = true; });
    try {
      var row = { customer_id: E.customer_id, name: name, description: E.description.trim(), status: E.status,
                  price_per_yard: price, notes: E.notes.trim(), blender_notes: (E.blenderNotes || '').trim(), default_yards: yards, batches: Math.round(num(E.batches)) >= 1 ? Math.round(num(E.batches)) : null, multiplier: mult, target_margin: margin,
                  processing: E.processing.filter(function (id) { return activeOptions().some(function (o) { return o.id === id; }); }),
                  freight: freight, other_charges: cleanOther(E.other), organic_status: E.organic || null, purpose: (E.purpose || '').trim(), uses: Object.keys(MIXTYPE).filter(function (k) { return E.uses.indexOf(k) !== -1; }),
                  price_per_bag: priceBag, price_per_tote: priceTote, bag_size_cf: E.bagSize, tote_size_yd: E.toteSize };
      var saved = E.id ? must(await db.from('mixes').update(row).eq('id', E.id).select().single())
                       : must(await db.from('mixes').insert(row).select().single());
      E.id = saved.id; E.lockStale = true;
      try { window.localStorage.setItem('mm.run.' + saved.id, E.runId || ''); } catch (e) { /* no storage */ }
      /* every size is a run size: the one the recipe is kept at gets a row like the others, and follows its yards */
      if (yards > 0) {
        try {
          var near = function (a, b) { return Math.abs(Number(a) - Number(b)) < 0.005; }, mine = (S.sizes || []).filter(function (z) { return z.mix_id === saved.id; });
          if (!mine.some(function (z) { return near(z.yards, yards); })) {
            var prev = E.yards0 > 0 ? mine.find(function (z) { return near(z.yards, E.yards0); }) : null;
            if (prev) must(await db.from('mix_sizes').update({ yards: yards }).eq('id', prev.id));
            else must(await db.from('mix_sizes').insert({ mix_id: saved.id, yards: yards, board_unit: 'yd', sort: 99 }));
            S.sizes = must(await db.from('mix_sizes').select('*').order('sort'));
          }
          E.yards0 = yards;
        } catch (e) { /* the size still shows from the mix; the row is made on the next save */ }
      }
      /* The recipe lines are replaced in one step, so a failed save never leaves a mix half written. */
      must(await db.rpc('save_mix_lines', { p_mix: saved.id, p_lines: lines.map(function (l) {
        return { ref: l.ingredient_id, amount: l.amount, use_large: l.use_large !== false, name: l.name, supplier: l.supplier, round: l.round, costs: l.costs || {}, factor: lineFactor(l, 0) || '', packs: l.packs || {}, by_size: l.bySize || {}, unit: l.unit === 'cf' || l.unit === 'lb' ? l.unit : '', role: l.role || '', why: (l.why || '').trim(), decisions: cleanDec(l.dec) };
      }) }));
      if (auto) {                                        /* what the page remembers as saved is brought up to date; the editor is left alone */
        var freshLines = must(await db.from('mix_ingredients').select('*').eq('mix_id', saved.id).order('sort'));
        S.mixes = S.mixes.map(function (x) { return x.id === saved.id ? saved : x; });
        S.lines = S.lines.filter(function (l) { return l.mix_id !== saved.id; }).concat(freshLines.map(lineRow));
        editing.savedSig = sigNow; editing.autoState = 'saved'; editing.autoAt = new Date().toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' });
        if (E === editing) { barState(); if (isDirty()) checkDirty(); }
        return;
      }
      /* The two approvals. The second is only given to what the first approved: if this save changed the recipe, it is a draft again. */
      var cur = must(await db.from('mixes').select('status').eq('id', saved.id).single()).status;
      var direct = !needsSecond(w, yards || 0);          /* inside the bounds: the first approval finishes it */
      if (then === 'approve1' && cur === 'draft') must(await db.rpc('approve_mix', { p_mix: saved.id, p_step: 'first', p_partials: partialsOf(w).map(function (r) { return r.ingredient_id; }), p_direct: direct }));
      if (then === 'approve2' && cur === 'pending') must(await db.rpc('approve_mix', { p_mix: saved.id, p_step: 'second', p_partials: [] }));
      clearTimeout(noteTimer); logChanged(saved.id, name);
      E = null; await load();
      var now = (mixById(saved.id) || saved).status;
      if (then === 'order' && now === 'active') { newOrder(mixById(saved.id)); toast('Mix saved.'); }
      else {
        render();
        toast((now === 'draft' && wasStatus !== 'draft' && wasStatus !== 'archived' ? 'Saved. What gets mixed changed, so this mix is a draft again and needs both approvals.'
          : now === 'draft' ? 'Draft saved.' + (todo.length ? ' Before it can be approved it needs ' + todo.join('; ') + '.' : ' It is ready for ' + STEP.first + '\'s approval.')
          : now === 'pending' && then === 'approve1' ? 'Approved. It is now waiting for ' + STEP.second + '.' + (settle.length ? ' For ' + STEP.second + ' to settle: ' + settle.join('; ') + '.' : '')
          : now === 'active' && then === 'approve2' ? 'Approved. This mix can now be ordered.'
          : now === 'active' && then === 'approve1' ? 'Approved. It is inside the preapproved bounds, so it did not need ' + STEP.second + '.' : 'Mix saved.') +
          (proposed ? ' ' + proposed + ' other run ' + plural('size', proposed) + ' ' + (proposed === 1 ? 'was' : 'were') + ' filled in from this one and ' + (proposed === 1 ? 'needs' : 'need') + ' review.' : ''));
      }
    } catch (err) {
      btns.forEach(function (b) { b.disabled = false; });
      if (auto) { editing.autoState = 'failed'; editing.autoWhy = R.friendly(err); if (E === editing) barState(); return; }
      hint.textContent = err && err.code === '23505'
        ? (E.customer_id ? 'This customer already has a mix with that name.' : 'There is already a house mix with that name.')
        : R.friendly(err);
    }
  }

  /* ================= orders ================= */
  function ordersView() {
    $('#view').innerHTML =
      '<div class="tools"><input type="search" id="q" placeholder="Search order, mix or customer" aria-label="Search orders">' +
      '<select id="fstatus" aria-label="Filter by status"><option value="open">Draft and finalized</option><option value="draft">Draft</option>' +
      '<option value="finalized">Finalized</option><option value="complete">Complete</option><option value="cancelled">Cancelled</option></select>' +
      '<span class="sp"></span><button class="btn primary" id="newOrder">New order</button></div>' +
      '<div class="scroll"><table><thead><tr><th>Order</th><th>Customer</th><th>Mix</th><th class="n">Finished</th><th class="n">Batches</th>' +
      '<th>Mix date</th><th class="n">Total</th><th>Status</th></tr></thead><tbody id="rows"></tbody></table></div>';
    $('#q').value = S.q; $('#fstatus').value = S.ostatus;
    $('#q').addEventListener('input', function (e) { S.q = e.target.value; orderRows(); });
    $('#fstatus').addEventListener('change', function (e) { S.ostatus = e.target.value; orderRows(); });
    $('#newOrder').addEventListener('click', pickMixDialog);
    $('#rows').addEventListener('click', function (e) {
      var b = e.target.closest('[data-open]'); if (b) openOrder(S.orders.find(function (o) { return o.id === b.dataset.open; }));
    });
    orderRows();
  }
  function orderRows() {
    var q = norm(S.q);
    var list = S.orders.filter(function (o) {
      if (S.ostatus === 'open' ? (o.status !== 'draft' && o.status !== 'finalized') : o.status !== S.ostatus) return false;
      return !q || norm('#' + o.number + ' ' + o.mix_name + ' ' + o.customer_name).indexOf(q) !== -1;
    });
    $('#count').textContent = list.length + ' of ' + S.orders.length + ' orders';
    $('#rows').innerHTML = list.length ? list.map(function (o) {
      var total = o.pricing && o.pricing.orderTotal != null ? o.pricing.orderTotal : null;
      return '<tr><td><button class="link mono" data-open="' + esc(o.id) + '">#' + esc(o.number) + '</button></td>' +
        '<td>' + (o.customer_name ? esc(o.customer_name) : '<span class="muted">House mix</span>') + '</td><td>' + esc(o.mix_name) + '</td>' +
        '<td class="n mono">' + esc(qty(o.finished_yards)) + ' yd</td><td class="n mono">' + esc(o.batch_count) + '</td>' +
        '<td>' + (o.mix_date ? esc(fmtDate(o.mix_date)) : '<span class="muted">Not set</span>') + '</td>' +
        '<td class="n mono">' + esc(money(total)) + '</td>' +
        '<td><span class="tag' + (o.status === 'finalized' ? ' ok' : '') + '">' + esc(STATUS[o.status]) + '</span></td></tr>';
    }).join('') : '<tr><td colspan="8" class="empty">' +
      (S.orders.length ? 'No orders match.' : 'No orders yet. An order turns a mix into a batch sheet.') + '</td></tr>';
  }
  function pickMixDialog() {
    var ready = S.mixes.filter(function (m) { return m.status === 'active'; });
    var m = openModal('<h2>New order</h2>' + (ready.length
      ? '<label class="field">Which mix?<select id="pm">' + ready.map(function (x) {
          return '<option value="' + esc(x.id) + '">' + esc(x.name + (x.customer_id ? ' — ' + custName(x.customer_id) : ' — house mix')) + '</option>'; }).join('') + '</select></label>'
      : '<p class="muted" style="margin:0">There are no active mixes yet. Build a mix and set it to Active first.</p>') +
      '<div class="actions">' + (ready.length ? '<button class="btn primary" id="pmGo">Start order</button>' : '') + '<button class="btn" id="pmCancel">Cancel</button></div>');
    $('#pmCancel', m).addEventListener('click', closeModal);
    if (ready.length) $('#pmGo', m).addEventListener('click', function () { var mix = mixById($('#pm', m).value); closeModal(); newOrder(mix); });
  }
  function newOrder(mix) {
    O = { id: null, number: null, status: 'draft', mix_id: mix.id, customer_id: mix.customer_id, mix_name: mix.name, customer_name: custName(mix.customer_id),
          yards: mix.default_yards != null ? qty(mix.default_yards) : '', multiplier: qty(mix.multiplier, 4), batches: '', date: '', overrides: {},
          price: mix.price_per_yard != null ? String(mix.price_per_yard) : '', freight: Number(mix.freight) ? qty(mix.freight) : '',
          other: otherIn(mix.other_charges),
          notes: '', saved: null, checks: {} };
    E = null; render(); window.scrollTo(0, 0);
  }
  async function openOrder(o) {
    var lines = [], checks = {};
    try {
      lines = must(await db.from('order_lines').select('*').eq('order_id', o.id).order('sort'));
      if (o.status !== 'draft' && lines.length) {
        must(await db.from('order_checks').select('order_line_id,batch_no').in('order_line_id', lines.map(function (l) { return l.id; })))
          .forEach(function (c) { checks[c.order_line_id + '|' + c.batch_no] = true; });
      }
    } catch (err) { toast(R.friendly(err)); return; }
    var p = o.pricing || {};
    O = { id: o.id, number: o.number, status: o.status, mix_id: o.mix_id, customer_id: o.customer_id, mix_name: o.mix_name, customer_name: o.customer_name,
          yards: qty(o.finished_yards), multiplier: qty(o.multiplier, 4), batches: String(o.batch_count), date: o.mix_date || '',
          overrides: Object.assign({}, o.overrides || {}), price: o.price_per_yard != null ? String(o.price_per_yard) : '',
          freight: Number(p.freight) ? qty(p.freight) : '',
          other: otherIn(p.other),
          notes: o.notes || '', saved: { order: o, lines: lines }, checks: checks };
    E = null; render(); window.scrollTo(0, 0);
  }
  function closeOrder() { O = null; S.tab = 'orders'; render(); }

  /* A draft is worked out live from the mix as it is now. */
  function orderRecipe() {
    var mix = mixById(O.mix_id) || {};
    var r = recipeOfMix(Object.assign({ id: O.mix_id }, mix));
    r.multiplier = num(O.multiplier) > 0 ? num(O.multiplier) : 1;
    r.freight = num(O.freight) > 0 ? num(O.freight) : 0; r.other = cleanOther(O.other); r.price = num(O.price);
    r.customerId = O.customer_id || r.customerId;
    return r;
  }
  function orderWork() {
    var over = {};
    Object.keys(O.overrides).forEach(function (k) {
      if (O.overrides[k] === 'down' || O.overrides[k] === 'up') over[k] = O.overrides[k];   /* a packaged material's step */
      else if (num(O.overrides[k]) >= 0) over[k] = num(O.overrides[k]);
    });
    return work(orderRecipe(), num(O.yards) > 0 ? num(O.yards) : 0, num(O.batches) >= 1 ? num(O.batches) : 0, over);
  }

  function sheetHeadHtml() {
    return '<div class="head"><h1 id="oTitle"></h1><span class="tag" id="oTag"></span></div>' +
      '<div class="sheetmeta"><span id="oFor"></span><span class="mono" id="oVolume"></span><span id="oDate"></span></div>';
  }
  function renderOrder() {
    var draft = O.status === 'draft';
    app.innerHTML = '<div class="editor">' +
      '<div class="head noprint"><button class="link" id="back">&#8249; All orders</button><a class="btn sm invlink" href="../products/#fertilizer" target="_blank" rel="noopener" title="Opens the Fertilizers sheet in the Products tool: what is on hand, at what cost">Inventory on hand &#8599;</a></div>' + sheetHeadHtml() +
      (draft ? '<div class="panel noprint"><div class="gridauto">' +
        '<label class="field">Finished yards<input id="oYards" inputmode="decimal" autocomplete="off"></label>' +
        '<label class="field">Volume Loss Factor<input id="oMult" inputmode="decimal" autocomplete="off"></label>' +
        '<label class="field">Batches<input id="oBatches" inputmode="numeric" autocomplete="off"><small id="oBatchNote"></small></label>' +
        '<label class="field">Yards per batch<input id="oPer" inputmode="decimal" autocomplete="off"><small>Raw blend in one batch. Change it and the finished yards follow.</small></label>' +
        '<label class="field">Mix date<input id="oDateIn" type="date"></label></div>' +
        '<small id="oWeight"></small></div>' : '') +

      (draft ? '<div class="panel noprint apprbox" id="oAppr" hidden></div>' : '') +
      '<div class="panel"><div class="sect"><h2>Batch sheet</h2><span class="muted noprint" id="oProgress"></span></div>' +
      '<div class="scroll"><table class="sheet"><thead id="sheetHead"></thead><tbody id="sheetBody"></tbody></table></div>' +
      '<div class="sheetfoot"><div id="oProd"></div><div id="oWeightLocked"></div><div id="oNotesOut" class="printonly"></div></div></div>' +

      '<div class="panel noprint"><div class="sect"><h2>Price</h2>' + (draft ? '' : '<span class="muted">As saved with the order.</span>') + '</div>' +
      '<div class="costbasis" id="oEdits"></div>' +
      '<div class="grid2">' + (draft ? '<div class="stack" id="oPass">' + passHtml(O.freight) + '</div>' : '<div class="stack" id="oPassOut"></div>') +
      (draft ? priceBoxHtml('o') : '<div class="pricebox"><dl class="break" id="oBreak"></dl><div id="oPriceOut"></div></div>') + '</div></div>' +

      (function () { var bn = ((mixById(O.mix_id) || {}).blender_notes || '').trim(); return bn ? '<div class="blendnote"><b>Notes for the blender operator</b><p>' + esc(bn) + '</p></div>' : ''; })() +
      '<label class="field noprint">Notes for the crew<textarea id="oNotes" rows="2" maxlength="2000"></textarea></label>' +
      '<div class="hint noprint" id="hint" role="alert"></div><div class="actions noprint" id="oActions"></div></div>';

    $('#back').addEventListener('click', closeOrder);
    $('#oNotes').value = O.notes;
    $('#oNotes').addEventListener('input', function (e) { O.notes = e.target.value; });
    if (draft) {
      $('#oYards').value = O.yards; $('#oMult').value = O.multiplier; $('#oBatches').value = O.batches; $('#oDateIn').value = O.date;
      $('#oPrice').value = O.price;
      $('#oYards').addEventListener('input', function (e) { O.yards = e.target.value; drawOrder(); });
      $('#oMult').addEventListener('input', function (e) { O.multiplier = e.target.value; drawOrder(); });
      $('#oBatches').addEventListener('input', function (e) { O.batches = e.target.value; drawOrder(); });
      /* Total = yards per batch × batches. Typing the batch size keeps the batch count and moves the total. */
      $('#oPer').addEventListener('input', function (e) {
        var v = num(e.target.value); e.target.classList.toggle('err', !(v > 0)); if (!(v > 0)) return;
        var w = orderWork(), m = num(O.multiplier) > 0 ? num(O.multiplier) : 1;
        if (!(num(O.batches) >= 1)) { O.batches = String(w.batches); $('#oBatches').value = O.batches; }
        O.yards = qty(v * w.batches / m); $('#oYards').value = O.yards; drawOrder();
      });
      $('#oDateIn').addEventListener('change', function (e) { O.date = e.target.value; drawOrder(); });
      $('#oPrice').addEventListener('input', function (e) { O.price = e.target.value; drawOrder(true); });
      wirePass($('#oPass'), O, function () { drawOrder(true); });
      /* The operator's whole number of packages per batch. Blank goes back to the worked-out number. */
      $('#sheetBody').addEventListener('change', function (e) {
        var id = e.target.dataset.over; if (id == null) return;
        var v = e.target.value.trim();
        if (v === 'down' || v === 'up') O.overrides[id] = v;
        else if (v === '' || !(num(v) >= 0)) delete O.overrides[id]; else O.overrides[id] = String(Math.round(num(v)));
        /* Redraw after the keyboard has moved on, then put the cursor back where it went. */
        setTimeout(function () {
          if (!O) return;
          var a = document.activeElement, next = a && a.dataset ? a.dataset.over : null;
          drawOrder();
          var f = next != null && $('[data-over="' + next + '"]'); if (f) { f.focus(); f.select(); }
        }, 0);
      });
    } else {
      $('#sheetBody').addEventListener('change', toggleCheck);
    }
    drawOrder();
  }
  function drawOrder(priceOnly) {
    var draft = O.status === 'draft', h = $('#hint'); if (h) h.textContent = '';
    var saved = O.saved && O.saved.order, sp = saved ? saved.pricing || {} : {};
    var w = draft ? orderWork() : null, B = draft ? w.batches : saved.batch_count;
    $('#oTitle').textContent = (O.number ? 'Order #' + O.number + ' · ' : 'New order · ') + O.mix_name;
    var tag = $('#oTag'); tag.textContent = STATUS[O.status]; tag.className = 'tag' + (O.status === 'finalized' ? ' ok' : '');
    $('#oFor').textContent = O.customer_name ? 'For ' + O.customer_name : 'House mix';
    $('#oVolume').textContent = draft ? volumeLine(w) : sp.volumeLine || '';
    $('#oDate').textContent = O.date ? 'Mix date ' + fmtDate(O.date) : '';
    $('#oNotesOut').textContent = O.notes ? 'Notes: ' + O.notes : '';

    if (draft) {
      var wn = weightNote(w.man, w.screen), ow = $('#oWeight'); ow.textContent = wn.text; ow.className = wn.bad ? 'badtext' : '';
      var per = w.man.rawPerBatch, min = Number(S.settings.min_batch_yards) || 0, max = w.screen.maxYards;
      $('#oBatches').placeholder = String(w.suggested);
      var op = $('#oPer'); if (op !== document.activeElement) { op.value = w.man.finishedYards > 0 ? qty(w.man.rawPerBatch) : ''; op.classList.remove('err'); }
      var bn = $('#oBatchNote');
      bn.textContent = !(w.man.finishedYards > 0) ? '' : num(O.batches) >= 1 && num(O.batches) !== w.suggested
        ? 'Worked out: ' + w.suggested + '. ' + (max && isFinite(max) && per > max ? 'Each batch is over the ' + qty(max) + ' yd limit.' : min && per < min && w.batches > 1 ? 'Each batch is under ' + qty(min) + ' yd.' : '')
        : w.screen.none ? 'Bucket blend only has no batch limit. Type a number to split it into batches.'
        : 'Worked out for ' + (w.screen.set ? w.screen.name : 'the smaller screen, until the mix has an organic choice') + ': ' + qty(max) + ' yd or ' + whole(w.screen.maxLbs) + ' lb a batch. Type a number to change it.';
      bn.className = max && isFinite(max) && per > max ? 'badtext' : '';
      drawBreak('o', w, orderRecipe().margin);
      drawEdits('o', w.edited);
      drawOrderAppr(w);
      var mx = mixById(O.mix_id) || {};
      $('#oProd').textContent = sheetLine(prodLabel(mx.processing), ORGANIC[mx.organic_status], mx.organic_status);
    } else {
      $('#oProd').textContent = sp.productionLabel ? sheetLine(sp.productionLabel, sp.organicLabel, sp.organicStatus) : prodLine(sp.production || []);
      $('#oWeightLocked').textContent = sp.weightNote || '';
      drawSavedPrice(sp); drawEdits('o', sp.costEdits);
    }
    if (!priceOnly) drawSheet(w, B);
    drawOrderActions();
  }
  /* On a draft order: use the recipe as written (a partial package, which needs approving),
     or round this line down or up to whole packages for this order. */
  function stepPick(r) {
    var cur = O.overrides[r.ingredient_id] === 'down' || O.overrides[r.ingredient_id] === 'up' ? O.overrides[r.ingredient_id] : '', f = r.fit;
    function opt(v, text, off) { return '<option value="' + v + '"' + (cur === v ? ' selected' : '') + (off ? ' disabled' : '') + '>' + esc(text) + '</option>'; }
    return '<select class="stepsel" data-over="' + esc(r.ingredient_id) + '" aria-label="' + esc('Whole packages of ' + r.name + ' per batch') + '">' +
      opt('', 'As the recipe' + (f ? ' (partial)' : '')) + opt('down', f && f.down ? 'Down to ' + fitQty(f, f.down.qty) : 'Round down', f && !f.down) +
      opt('up', f && f.up ? 'Up to ' + fitQty(f, f.up.qty) : 'Round up') + '</select>' + (f ? '<span class="sub">Recipe calls for ' + esc(fitQty(f, f.per)) + '</span>' : '');
  }
  /* The partial packages on this order that the mix was not approved with, and a fingerprint of
     what an approval of them covers. Any change to the size, batches or rounding needs it again. */
  function orderNeeds(w) {
    var mx = mixById(O.mix_id) || {}, okd = Array.isArray(mx.approved_partials) ? mx.approved_partials : [];
    var rows = partialsOf(w).filter(function (r) { return okd.indexOf(r.ingredient_id) === -1; });
    var sig = rows.length ? [num(O.yards), w.batches, num(O.multiplier) > 0 ? num(O.multiplier) : 1].join('|') + '|' +
      rows.map(function (r) { return r.ingredient_id + '=' + r.fit.per; }).sort().join(',') : '';
    var so = O.saved && O.saved.order, one = !!(so && so.first_approved_at && so.approval_sig === sig), two = one && !!so.second_approved_at;
    return { rows: rows, sig: sig, first: one, second: two, ok: !rows.length || two };
  }
  function drawOrderAppr(w) {
    var box = $('#oAppr'); if (!box) return;
    var n = orderNeeds(w), so = O.saved && O.saved.order;
    box.hidden = !n.rows.length; if (!n.rows.length) { box.innerHTML = ''; return; }
    box.innerHTML = '<b>At this size the order leaves partial packages that were not approved on the mix.</b>' + partialList(n.rows) +
      '<div>' + esc(n.second ? 'Approved by ' + STEP.first + ' on ' + when(so.first_approved_at) + ' and ' + STEP.second + ' on ' + when(so.second_approved_at) + '.'
        : n.first ? STEP.first + ' approved this on ' + when(so.first_approved_at) + '. Waiting for ' + STEP.second + '.'
        : 'It needs ' + STEP.first + '\'s approval, then ' + STEP.second + '\'s, before it can be finalized. Or round those lines to whole packages under Set per batch.') + '</div>' +
      '<div class="actions">' + (!n.first && S.can.first ? '<button class="btn addbtn" id="oAp1">Approve (' + esc(STEP.first) + ')</button>' : '') +
      (n.first && !n.second && S.can.second ? '<button class="btn addbtn" id="oAp2">Approve (' + esc(STEP.second) + ')</button>' : '') + '</div>';
    var b1 = $('#oAp1'), b2 = $('#oAp2');
    if (b1) b1.addEventListener('click', function () { saveOrder(false, 'first'); });
    if (b2) b2.addEventListener('click', function () { saveOrder(false, 'second'); });
  }
  function sheetLine(prod, organic, status) { var sc = status ? screenFor(status) : null; return 'Production: ' + prod + ' · Organic: ' + (organic || 'not set') + (sc && sc.set ? ' · ' + sc.name : ''); }
  function prodLine(rows) {
    return rows.length ? 'Production: ' + rows.map(function (r) { return r.name + ' ' + (r.on ? 'YES' : 'NO'); }).join(' · ') : '';
  }
  function drawSheet(w, B) {
    var draft = O.status === 'draft', live = O.status === 'finalized', cols = [];
    for (var b = 1; b <= B; b++) cols.push(b);
    $('#sheetHead').innerHTML = '<tr><th>Ingredient</th><th class="n">Share</th><th class="n">Total</th><th class="n">Per batch</th>' +
      (draft ? '<th class="n noprint">Set per batch</th>' : '') +
      cols.map(function (c) { return '<th class="c bx">B' + c + '</th>'; }).join('') + '</tr>';
    var rows = draft ? w.man.rows.map(function (r) { return { id: null, row: r, text: rowText(r, B) }; })
                     : O.saved.lines.map(function (l) { return { id: l.id, row: l.row, text: l.row.text }; });
    var done = 0, cells = rows.length * B;
    $('#sheetBody').innerHTML = rows.length ? rows.map(function (x) {
      var r = x.row, part = r.parts && r.parts[r.parts.length - 1], canSet = draft && (r.kind === 'split' || r.kind === 'package') && part;
      return '<tr><td><b>' + esc(r.name) + '</b>' + (r.note ? '<span class="sub">' + esc(r.note) + '</span>' : '') + '</td>' +
        '<td class="n mono">' + esc(x.text.share) + '</td><td class="n mono">' + esc(x.text.total).replace(/\n/g, '<br>') + '</td>' +
        '<td class="n mono strong">' + esc(x.text.perBatch).replace(/\n/g, '<br>') +
        (r.kind === 'fit' && r.cf ? '<span class="sub">' + esc(qty(r.cf)) + ' cu ft' + (r.exact === false && r.actualPct != null ? ' · ' + esc(qty(r.actualPct, 2)) + '% of the mix' : '') + '</span>' : '') + '</td>' +
        (draft ? '<td class="n noprint">' + (canSet ? '<input class="numin sm" inputmode="numeric" data-over="' + esc(r.ingredient_id) + '" value="' +
          esc(O.overrides[r.ingredient_id] != null ? O.overrides[r.ingredient_id] : '') + '" placeholder="' + esc(part.perBatch) +
          '" aria-label="' + esc(plural(part.package, 2) + ' of ' + r.name + ' per batch') + '"><span class="sub">' + esc(plural(part.package, 2)) +
          (r.suggested != null ? ' · ' + esc(qty(r.suggested, 1)) + ' worked out' : '') + '</span>'
          : draft && r.kind !== 'split' && r.kind !== 'package' && (r.partial || O.overrides[r.ingredient_id] === 'down' || O.overrides[r.ingredient_id] === 'up') ? stepPick(r) : '') + '</td>' : '') +
        cols.map(function (c) {
          var on = !draft && !!O.checks[x.id + '|' + c]; if (on) done++;
          return '<td class="c bx">' + (draft ? '<span class="box"></span>'
            : '<input type="checkbox" data-line="' + esc(x.id) + '" data-batch="' + c + '"' + (on ? ' checked' : '') + (live ? '' : ' disabled') +
              ' aria-label="' + esc(r.name + ', batch ' + c) + '">') + '</td>';
        }).join('') + '</tr>';
    }).join('') : '<tr><td colspan="' + (5 + B) + '" class="empty">This mix has no ingredients.</td></tr>';
    $('#oProgress').textContent = draft ? 'Finalize the order to start ticking off batches.' : cells ? done + ' of ' + cells + ' ticked' : '';
  }
  async function toggleCheck(e) {
    var t = e.target, line = t.dataset.line; if (!line) return;
    var key = line + '|' + t.dataset.batch, on = t.checked;
    t.disabled = true;
    try {
      if (on) {
        var r = await db.from('order_checks').insert({ order_line_id: line, batch_no: +t.dataset.batch });
        if (r.error && r.error.code !== '23505') throw r.error;   /* already ticked by someone else is fine */
      } else must(await db.from('order_checks').delete().eq('order_line_id', line).eq('batch_no', +t.dataset.batch));
      if (on) O.checks[key] = true; else delete O.checks[key];
      var all = app.querySelectorAll('[data-line]'), done = app.querySelectorAll('[data-line]:checked').length;
      $('#oProgress').textContent = done + ' of ' + all.length + ' ticked';
    } catch (err) { t.checked = !on; $('#hint').textContent = friendly(err); }
    t.disabled = O.status !== 'finalized';
  }
  function drawSavedPrice(p) {
    function line(k, v, cls) { return '<dt class="' + (cls || '') + '">' + k + '</dt><dd class="mono ' + (cls || '') + '">' + v + '</dd>'; }
    $('#oBreak').innerHTML = line('Ingredients' + ((p.costEdits || []).length ? ' <span class="tag warn">' + p.costEdits.length + ' ' + plural('cost', p.costEdits.length) + ' changed</span>' : ''), esc(money(p.ingredientsCost))) + line('Production', esc(money(p.productionCost))) +
      line('Cost', esc(money(p.subtotal)) + ' <span class="muted">· ' + esc(money(p.costPerYard)) + ' / yd</span>', 'sum') +
      line('With ' + esc(qty(p.margin || 0)) + '% margin', esc(money(p.finalTotal))) + line('Freight and additions', esc(money(p.passThrough))) +
      line('Suggested total', esc(money(p.grandTotal)) + ' <span class="muted">· ' + esc(money(p.suggestedPerYard)) + ' / yd</span>', 'sum');
    $('#oPriceOut').innerHTML = p.orderTotal != null
      ? '<div class="stat"><span class="k">Order total</span><span class="v">' + esc(money(p.orderTotal)) + '</span><span class="sub">' +
        esc(money(p.pricePerYard)) + ' / yd' + (p.actualMargin != null ? ' · ' + esc(Number(p.actualMargin).toFixed(1)) + '% margin' : '') + '</span></div>'
      : '<small>No final price was entered.</small>';
    $('#oPassOut').innerHTML = '<div class="field">Freight<div class="mono">' + esc(money(p.freight || 0)) + '</div></div>' +
      ((p.other || []).length ? '<div class="field">Other additions' + p.other.map(function (c) {
        return '<div><span>' + esc(c.label || 'Addition') + '</span> <span class="mono">' + (c.qty != null ? esc(qty(c.qty)) + ' × ' + esc(money(c.price)) + ' = ' : '') + esc(money(c.amount)) + '</span></div>'; }).join('') + '</div>' : '');
  }
  function drawOrderActions() {
    var st = O.status, a = '';
    if (st === 'draft') a = '<button class="btn primary" id="oFinal">Finalize for the crew</button><button class="btn" id="oSave">Save draft</button>';
    if (st === 'finalized') a = '<button class="btn primary" id="oDone">Mark complete</button><button class="btn" id="oReopen" title="Unlocks the order and clears its ticks">Reopen to change</button>';
    if (st === 'complete') a = '<button class="btn" id="oUndone">Back to finalized</button>';
    if (st === 'cancelled') a = '<button class="btn" id="oRestore">Restore as a draft</button>';
    a += '<span class="sp"></span><button class="btn" id="oPrint">Print batch sheet</button>' +
      (O.id && (st === 'draft' || st === 'finalized') ? '<button class="btn danger" id="oCancel">Cancel order</button>' : '');
    $('#oActions').innerHTML = a;
    function on(id, fn) { var b = $('#' + id); if (b) b.addEventListener('click', fn); }
    on('oPrint', function () { window.print(); });
    on('oSave', function () { saveOrder(false); });
    on('oFinal', function () { saveOrder(true); });
    on('oDone', function () { setStatus('complete', 'Order marked complete.'); });
    on('oUndone', function () { setStatus('finalized', 'Order is back with the crew.'); });
    on('oReopen', function () { setStatus('draft', 'Order reopened. Its ticks were cleared.'); });
    on('oRestore', function () { setStatus('draft', 'Order restored as a draft.'); });
    on('oCancel', function () { setStatus('cancelled', 'Order cancelled.'); });
  }
  async function setStatus(status, msg) {
    try {
      var row = must(await db.from('orders').update({ status: status, notes: O.notes.trim() }).eq('id', O.id).select().single());
      await load(); toast(msg);
      if (status === 'cancelled') { closeOrder(); return; }
      await openOrder(S.orders.find(function (o) { return o.id === row.id; }) || row);
    } catch (err) { $('#hint').textContent = friendly(err); }
  }
  async function saveOrder(finalize, approve) {
    var hint = $('#hint'); hint.textContent = '';
    function stop(msg, sel) { hint.textContent = msg; var f = sel && $(sel); if (f) f.focus(); }
    var Y = num(O.yards), mult = num(O.multiplier), price = O.price.trim() === '' ? null : num(O.price);
    if (!(Y > 0)) return stop('Enter the finished yards for this order.', '#oYards');
    if (!(mult >= 0.5 && mult <= 3)) return stop('The Volume Loss Factor has to be between 0.5 and 3. Use 1 for no loss.', '#oMult');
    if (O.batches.trim() !== '' && !(num(O.batches) >= 1 && num(O.batches) <= 50 && num(O.batches) % 1 === 0)) return stop('Batches has to be a whole number from 1 to 50.', '#oBatches');
    if (O.freight.trim() !== '' && !(num(O.freight) >= 0)) return stop('Freight has to be a dollar amount.', '[data-freight]');
    if (price !== null && !(price >= 0)) return stop('Final price per yard has to be a number.', '#oPrice');
    var w = orderWork(), rec = orderRecipe();
    if (!w.man.rows.length) return stop('This mix has no ingredients yet.');
    if (finalize) {
      if (!w.man.complete) return stop('An ingredient has no cost yet. Add it in the Products tool before finalizing.');
    }
    var p = w.price, wn = weightNote(w.man, w.screen);
    var mx = mixById(O.mix_id) || {};
    if (finalize && !mx.organic_status) return stop('The mix has no organic choice yet. Set it on the mix before finalizing.');
    var need = orderNeeds(w);
    if (finalize && !need.ok) return stop('This order leaves partial packages that were not approved on the mix. It needs ' + STEP.first + '\'s approval, then ' + STEP.second + '\'s, or round those lines to whole packages.');
    var pricing = { costEdits: w.edited, productionLabel: prodLabel(mx.processing), organicLabel: ORGANIC[mx.organic_status] || '', organicStatus: mx.organic_status || '',
                    ingredientsCost: w.man.cost, productionCost: w.prod.cost, production: w.prod.rows, subtotal: p.subtotal, costPerYard: p.costPerYard,
                    margin: rec.margin, finalTotal: p.finalTotal, freight: rec.freight, other: rec.other, passThrough: p.passThrough,
                    grandTotal: p.grandTotal, suggestedPerYard: p.suggestedPerYard, pricePerYard: p.pricePerYard, orderTotal: p.orderTotal,
                    actualMargin: p.actualMargin, rawYards: w.man.rawYards, rawPerBatch: w.man.rawPerBatch, volumeLine: volumeLine(w),
                    lbs: w.man.lbsKnown ? w.man.lbs : null, lbsPerBatch: w.man.lbsKnown ? w.man.lbsPerBatch : null, weightNote: wn.text };
    var payload = { id: O.id || '', mix_id: O.mix_id, customer_id: O.customer_id || '', mix_name: O.mix_name, customer_name: O.customer_name,
                    finished_yards: Y, multiplier: mult, batch_count: w.batches, mix_date: O.date || '', overrides: O.overrides, pricing: pricing,
                    price_per_yard: price == null ? '' : price, notes: O.notes.trim(),
                    lines: w.man.rows.map(function (r) { return { ingredient_id: r.ingredient_id, name: r.name, row: Object.assign({}, r, { text: rowText(r, w.batches) }) }; }) };
    var btns = [$('#oSave'), $('#oFinal')]; btns.forEach(function (b) { if (b) b.disabled = true; });
    try {
      var id = must(await db.rpc('save_order', { p: payload }));
      if (approve) must(await db.rpc('approve_order', { p_order: id, p_step: approve, p_sig: need.sig }));
      if (finalize) must(await db.from('orders').update({ status: 'finalized' }).eq('id', id));
      await load(); toast(finalize ? 'Order finalized. The batch sheet is locked.' : approve === 'first' ? 'Approved. The order is now waiting for ' + STEP.second + '.' : approve === 'second' ? 'Approved. The order can be finalized.' : 'Draft saved.');
      await openOrder(S.orders.find(function (o) { return o.id === id; }));
    } catch (err) { btns.forEach(function (b) { if (b) b.disabled = false; }); hint.textContent = friendly(err); }
  }

  /* ================= customers ================= */
  function customersView() {
    $('#view').innerHTML =
      '<div class="tools"><input type="search" id="q" placeholder="Search customers" aria-label="Search customers">' +
      '<label class="chk"><input type="checkbox" id="off"> Show inactive</label><span class="sp"></span>' +
      '<button class="btn primary" id="addCust">Add customer</button></div>' +
      '<div class="scroll"><table><thead><tr><th>Customer</th><th>Phone</th><th>Email</th><th>City</th><th class="n">Mixes</th><th class="n">Orders</th><th></th></tr></thead>' +
      '<tbody id="rows"></tbody></table></div>';
    $('#q').value = S.q; $('#off').checked = S.showOff;
    $('#q').addEventListener('input', function (e) { S.q = e.target.value; custRows(); });
    $('#off').addEventListener('change', function (e) { S.showOff = e.target.checked; custRows(); });
    $('#addCust').addEventListener('click', function () { custDialog(null); });
    $('#rows').addEventListener('click', function (e) {
      var b = e.target.closest('[data-edit]'); if (b) custDialog(S.customers.find(function (c) { return c.id === b.dataset.edit; }));
    });
    custRows();
  }
  function custRows() {
    var q = norm(S.q);
    var list = S.customers.filter(function (c) {
      return (S.showOff || c.active) && (!q || norm(c.name + ' ' + c.city + ' ' + c.email).indexOf(q) !== -1);
    });
    $('#count').textContent = list.length + ' of ' + S.customers.length + ' customers';
    $('#rows').innerHTML = list.length ? list.map(function (c) {
      var n = S.mixes.filter(function (m) { return m.customer_id === c.id && m.status !== 'archived'; }).length;
      var o = S.orders.filter(function (x) { return x.customer_id === c.id && x.status !== 'cancelled'; }).length;
      return '<tr class="' + (c.active ? '' : 'off') + '"><td><b>' + esc(c.name) + '</b>' +
        (c.active ? '' : ' <span class="tag">Inactive</span>') + '</td><td>' + esc(c.phone) + '</td><td>' + esc(c.email) + '</td>' +
        '<td>' + esc(c.city) + '</td><td class="n mono">' + n + '</td><td class="n mono">' + o + '</td>' +
        '<td class="n"><button class="btn sm" data-edit="' + esc(c.id) + '">Edit</button></td></tr>';
    }).join('') : '<tr><td colspan="7" class="empty">' +
      (S.customers.length ? 'No customers match.' : 'No customers yet. They are added as mixes are built, or add one here.') + '</td></tr>';
  }
  async function custDialog(c) {
    var contacts = [], gone = [];
    if (c) { try { contacts = must(await db.from('contacts').select('*').eq('customer_id', c.id).order('created_at')); } catch (err) { toast(R.friendly(err)); return; } }
    var F = ['name', 'phone', 'email', 'address', 'city', 'state', 'zip', 'notes'];
    var m = openModal('<h2>' + (c ? 'Edit customer' : 'Add customer') + '</h2><div class="form">' +
      '<label class="field full">Name<input id="c-name" maxlength="160" autocomplete="off"></label>' +
      '<label class="field">Phone<input id="c-phone" maxlength="40" autocomplete="off"></label>' +
      '<label class="field">Email<input id="c-email" maxlength="160" autocomplete="off"></label>' +
      '<label class="field full">Delivery address<input id="c-address" maxlength="200" autocomplete="off"></label>' +
      '<label class="field">City<input id="c-city" maxlength="80" autocomplete="off"></label>' +
      '<div class="grid2"><label class="field">State<input id="c-state" maxlength="2" autocomplete="off"></label>' +
      '<label class="field">ZIP<input id="c-zip" maxlength="10" autocomplete="off"></label></div>' +
      '<label class="field full">Notes<input id="c-notes" maxlength="500" autocomplete="off"></label>' +
      '<div class="field full">Contacts<div id="c-contacts"></div>' +
      '<div><button class="btn sm" id="c-addContact">Add a contact</button></div></div>' +
      '<label class="chk full"><input type="checkbox" id="c-active"> Active customer</label></div>' +
      '<div class="hint" id="c-hint" role="alert"></div>' +
      '<div class="actions"><button class="btn primary" id="c-save">Save</button><button class="btn" id="c-cancel">Cancel</button></div>');
    F.forEach(function (f) { $('#c-' + f, m).value = c ? c[f] || '' : ''; });
    $('#c-active', m).checked = c ? c.active : true;
    var box = $('#c-contacts', m);
    function drawContacts() {
      box.innerHTML = contacts.map(function (k, n) {
        return '<div class="contact">' + ['name', 'phone', 'email'].map(function (f) {
          return '<input data-n="' + n + '" data-f="' + f + '" value="' + esc(k[f] || '') + '" placeholder="' +
            f.charAt(0).toUpperCase() + f.slice(1) + '" aria-label="Contact ' + f + '" autocomplete="off">'; }).join('') +
          '<button class="btn sm" data-drop="' + n + '" aria-label="Remove contact">Remove</button></div>';
      }).join('') || '<small>No contacts yet.</small>';
    }
    drawContacts();
    box.addEventListener('input', function (e) { var n = e.target.dataset.n; if (n != null) contacts[+n][e.target.dataset.f] = e.target.value; });
    box.addEventListener('click', function (e) {
      var b = e.target.closest('[data-drop]'); if (!b) return;
      var k = contacts.splice(+b.dataset.drop, 1)[0]; if (k.id) gone.push(k.id); drawContacts();
    });
    $('#c-addContact', m).addEventListener('click', function () { contacts.push({ name: '', phone: '', email: '' }); drawContacts(); });
    $('#c-cancel', m).addEventListener('click', closeModal);
    $('#c-save', m).addEventListener('click', async function () {
      var hint = $('#c-hint', m), btn = this, row = {}; hint.textContent = '';
      F.forEach(function (f) { row[f] = $('#c-' + f, m).value.trim(); });
      row.state = row.state.toUpperCase(); row.active = $('#c-active', m).checked;
      if (!row.name) { hint.textContent = 'Give the customer a name.'; return; }
      var keep = contacts.filter(function (k) { return (k.name || '').trim(); });
      if (contacts.some(function (k) { return !(k.name || '').trim() && ((k.phone || '') + (k.email || '')).trim(); })) {
        hint.textContent = 'Each contact needs a name.'; return;
      }
      btn.disabled = true;
      try {
        var saved = c ? must(await db.from('customers').update(row).eq('id', c.id).select().single())
                      : must(await db.from('customers').insert(row).select().single());
        var dropIds = gone.concat(contacts.filter(function (k) { return k.id && !(k.name || '').trim(); }).map(function (k) { return k.id; }));
        if (dropIds.length) must(await db.from('contacts').delete().in('id', dropIds));
        for (var n = 0; n < keep.length; n++) {
          var k = keep[n], cr = { customer_id: saved.id, name: k.name.trim(), phone: (k.phone || '').trim(), email: (k.email || '').trim() };
          must(k.id ? await db.from('contacts').update(cr).eq('id', k.id) : await db.from('contacts').insert(cr));
        }
        closeModal(); await refresh('Customer saved.');
      } catch (err) {
        btn.disabled = false;
        hint.textContent = err && err.code === '23505' ? 'There is already a customer with that name.' : R.friendly(err);
      }
    });
    $('#c-name', m).focus();
  }

  /* ================= settings ================= */
  function settingsView() {
    var st = S.settings;
    $('#count').textContent = '';
    $('#view').innerHTML =
      '<div class="editor"><div class="panel"><div class="sect"><h2>Batches</h2><span class="muted">Used to work out how many batches an order needs.</span></div>' +
      '<div class="grid3"><label class="field">Organic mixes run on<input id="s-oname" maxlength="40"><small>Natural &amp; Organic mixes.</small></label>' +
      '<label class="field">Largest batch, yards<input id="s-oyd" inputmode="decimal"><small>Raw blend one batch holds.</small></label>' +
      '<label class="field">Heaviest batch, lbs<input id="s-olb" inputmode="numeric"><small>Batches are added to stay under this.</small></label>' +
      '<label class="field">Non-organic mixes run on<input id="s-nname" maxlength="40"></label>' +
      '<label class="field">Largest batch, yards<input id="s-nyd" inputmode="decimal"></label>' +
      '<label class="field">Heaviest batch, lbs<input id="s-nlb" inputmode="numeric"></label>' +
      '<label class="field">Smallest batch, yards<input id="s-min" inputmode="decimal"><small>A warning shows under this.</small></label></div></div>' +
      '<div class="panel"><div class="sect"><h2>Margin</h2></div><div class="grid3">' +
      '<label class="field">Default target margin, %<input id="s-def" inputmode="decimal"><small>Used when a mix does not set its own.</small></label>' +
      '<label class="field">Minimum margin, %<input id="s-floor" inputmode="decimal"><small>A price under this is flagged.</small></label></div></div>' +
      '<div class="panel"><div class="sect"><h2>Pallets</h2><span class="muted">How many bags of each size fit on one pallet. Used for pallet counts and pallet weight.</span></div>' +
      '<div class="gridauto">' + BAG_SIZES.map(function (b) {
        return '<label class="field">' + b + ' cu ft bags<input inputmode="numeric" data-pal="' + b + '" value="' + esc(perPalletFor(b)) + '" aria-label="' + b + ' cubic foot bags per pallet"></label>'; }).join('') + '</div></div>' +
      '<div class="panel"><div class="sect"><h2>Production charges</h2><span class="muted">Rate per finished yard by order size, never less than the minimum. These get margin like ingredients.</span></div>' +
      '<div class="scroll"><table><thead><tr><th>Option</th><th class="n">Minimum</th><th>Rate per yard, by order size</th></tr></thead><tbody id="s-opts"></tbody></table></div></div>' +
      '<div class="panel"><div class="sect"><h2>Approvals</h2><span class="muted">Every mix is approved by ' + esc(STEP.first) + ' first, then by ' + esc(STEP.second) + '. Hub admins can give either approval.</span></div>' +
      (S.me.is_admin ? '<button class="btn" id="s-appr">Choose who can approve</button>' : '<span class="muted">A hub admin chooses who can approve.</span>') + '</div>' +
      '<div class="hint" id="hint" role="alert"></div><div class="actions"><button class="btn primary" id="s-save">Save settings</button></div></div>';
    if ($('#s-appr')) $('#s-appr').addEventListener('click', approversDialog);
    var so = screenFor('organic'), sn = screenFor('non_organic');
    $('#s-oname').value = so.name; $('#s-oyd').value = qty(so.maxYards); $('#s-olb').value = so.maxLbs;
    $('#s-nname').value = sn.name; $('#s-nyd').value = qty(sn.maxYards); $('#s-nlb').value = sn.maxLbs; $('#s-min').value = qty(st.min_batch_yards || 0);
    $('#s-def').value = qty(st.default_margin || 0); $('#s-floor').value = qty(st.min_margin || 0);
    $('#s-opts').innerHTML = S.options.map(function (o) {
      var req = o.requires ? S.options.find(function (x) { return x.id === o.requires; }) : null;
      return '<tr><td><b>' + esc(o.name) + '</b>' + (req ? '<span class="sub">Only with ' + esc(req.name) + '</span>' : '') + '</td>' +
        '<td class="n"><input class="numin" inputmode="decimal" data-min="' + esc(o.id) + '" value="' + esc(qty(o.min_charge)) + '" aria-label="Minimum for ' + esc(o.name) + '"></td>' +
        '<td>' + o.tiers.map(function (t, k) {
          return '<label class="chk tier">' + (o.tiers.length > 1 ? 'From ' + esc(qty(t.from_yards)) + ' yd' : 'Any size') +
            ' <input class="numin sm" inputmode="decimal" data-tier="' + esc(o.id) + '|' + esc(t.from_yards) + '" value="' + esc(qty(t.per_yard)) +
            '" aria-label="' + esc(o.name + ' rate from ' + qty(t.from_yards) + ' yards') + '"></label>'; }).join('') + '</td></tr>';
    }).join('');
    $('#s-save').addEventListener('click', async function () {
      var hint = $('#hint'), btn = this; hint.textContent = '';
      var scr = { organic: { name: $('#s-oname').value.trim() || 'Screen 386', max_yards: num($('#s-oyd').value), max_lbs: num($('#s-olb').value) },
                  non_organic: { name: $('#s-nname').value.trim() || 'Screen 384', max_yards: num($('#s-nyd').value), max_lbs: num($('#s-nlb').value) } };
      if (!(scr.organic.max_yards > 0 && scr.organic.max_lbs > 0 && scr.non_organic.max_yards > 0 && scr.non_organic.max_lbs > 0)) { hint.textContent = 'Batch limits have to be numbers above zero.'; return; }
      var row = { max_batch_yards: Math.max(scr.organic.max_yards, scr.non_organic.max_yards), min_batch_yards: num($('#s-min').value), max_batch_lbs: Math.max(scr.organic.max_lbs, scr.non_organic.max_lbs), screens: scr,
                  default_margin: num($('#s-def').value), min_margin: num($('#s-floor').value) };
      if (!(row.max_batch_yards > 0) || !(row.min_batch_yards > 0) || !(row.max_batch_lbs > 0)) { hint.textContent = 'Batch limits have to be numbers above zero.'; return; }
      if (!(row.min_batch_yards < Math.min(scr.organic.max_yards, scr.non_organic.max_yards))) { hint.textContent = 'The smallest batch has to be under the largest.'; return; }
      if (!(row.default_margin >= 0 && row.default_margin < 100) || !(row.min_margin >= 0 && row.min_margin < 100)) { hint.textContent = 'Margins have to be percents under 100.'; return; }
      var pal = {}, palBad = false;
      [].slice.call(app.querySelectorAll('[data-pal]')).forEach(function (i) { var n = num(i.value); if (!(n >= 1 && n <= 500 && n % 1 === 0)) palBad = true; pal[i.dataset.pal] = n; });
      if (palBad) { hint.textContent = 'Bags per pallet has to be a whole number.'; return; }
      row.pallet_bags = pal;
      var mins = [].slice.call(app.querySelectorAll('[data-min]')), tiers = [].slice.call(app.querySelectorAll('[data-tier]'));
      if (mins.concat(tiers).some(function (i) { return !(num(i.value) >= 0); })) { hint.textContent = 'Every charge has to be a dollar amount.'; return; }
      btn.disabled = true;
      try {
        must(await db.from('settings').update(row).eq('id', true));
        for (var a = 0; a < mins.length; a++) {
          var o = S.options.find(function (x) { return x.id === mins[a].dataset.min; });
          if (Number(o.min_charge) !== num(mins[a].value)) must(await db.from('processing_options').update({ min_charge: num(mins[a].value) }).eq('id', o.id));
        }
        for (var b = 0; b < tiers.length; b++) {
          var key = tiers[b].dataset.tier.split('|'), opt = S.options.find(function (x) { return x.id === key[0]; });
          var t = opt.tiers.find(function (x) { return String(x.from_yards) === key[1]; });
          if (Number(t.per_yard) !== num(tiers[b].value)) must(await db.from('processing_tiers').update({ per_yard: num(tiers[b].value) }).eq('option_id', key[0]).eq('from_yards', t.from_yards));
        }
        await refresh('Settings saved.');
      } catch (err) { btn.disabled = false; hint.textContent = R.friendly(err); }
    });
  }

  /* Who gives each of the two approvals. A tick saves straight away. */
  async function approversDialog() {
    var m = openModal('<h2>Who can approve</h2><p class="muted" style="margin:0">Tick who gives each approval. Hub admins can always give either.</p>' +
      '<div id="ap-body"><p class="muted">Loading…</p></div><div class="hint" id="ap-hint" role="alert"></div>' +
      '<div class="actions"><span class="sp"></span><button class="btn" id="ap-close">Done</button></div>');
    $('#ap-close', m).addEventListener('click', function () { closeModal(); refresh(); });
    var people, picked = {};
    try {
      var res = await Promise.all([core.from('people').select('user_id,email,full_name,is_admin').order('email'), db.from('approvers').select('user_id,step')]);
      people = must(res[0]); must(res[1]).forEach(function (x) { picked[x.user_id + '|' + x.step] = true; });
    } catch (err) { $('#ap-body', m).innerHTML = '<p>' + esc(R.friendly(err)) + '</p>'; return; }
    if (!$('#ap-body', m)) return;
    function box(p, step) {
      return '<td class="c"><input type="checkbox" data-uid="' + esc(p.user_id) + '" data-step="' + step + '"' + (p.is_admin || picked[p.user_id + '|' + step] ? ' checked' : '') +
        (p.is_admin ? ' disabled' : '') + ' aria-label="' + esc((p.full_name || p.email) + ' gives ' + STEP[step] + '\'s approval') + '"></td>';
    }
    $('#ap-body', m).innerHTML = '<div class="scroll" style="max-height:50vh;overflow:auto"><table><thead><tr><th>Person</th><th class="c">First (' + esc(STEP.first) +
      ')</th><th class="c">Second (' + esc(STEP.second) + ')</th></tr></thead><tbody>' + people.map(function (p) {
        return '<tr><td><b>' + esc(p.full_name || p.email) + '</b>' + (p.full_name ? '<span class="sub">' + esc(p.email) + '</span>' : '') +
          (p.is_admin ? ' <span class="tag">Admin</span>' : '') + '</td>' + box(p, 'first') + box(p, 'second') + '</tr>'; }).join('') + '</tbody></table></div>';
    $('#ap-body', m).addEventListener('change', async function (e) {
      var t = e.target; if (!t.dataset.uid) return;
      t.disabled = true; $('#ap-hint', m).textContent = '';
      var r = t.checked ? await db.from('approvers').insert({ user_id: t.dataset.uid, step: t.dataset.step })
                        : await db.from('approvers').delete().eq('user_id', t.dataset.uid).eq('step', t.dataset.step);
      t.disabled = false;
      if (r.error) { t.checked = !t.checked; $('#ap-hint', m).textContent = R.friendly(r.error); }
    });
  }

  /* ================= dialogs ================= */
  /* A click outside a pop-up does nothing: it closes with its own buttons or Esc, so a stray click never loses work. */
  function openModal(html) {
    modalRoot.innerHTML = '<div class="scrim"><div class="modal" role="dialog" aria-modal="true">' + html + '</div></div>';
    var scrim = $('.scrim', modalRoot);
    document.addEventListener('keydown', escClose);
    return $('.modal', modalRoot);
  }
  function escClose(e) { if (e.key === 'Escape') closeModal(); }
  function closeModal() { modalRoot.innerHTML = ''; document.removeEventListener('keydown', escClose); }

  boot().catch(failScreen);
})();
