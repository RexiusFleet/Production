/* Rexius Products — Weights.
   The current weight of each product (pounds per cubic yard), when it last changed and every weight it
   has had. The apps that need a weight (Bulk Dispatch truck loads, the Blower Scheduler, Mix Maker
   batch weights) read this same number from core.products. Admins type a new weight or upload a sheet;
   each change is kept in the history (core.product_weights). */
(function () {
  'use strict';
  var R = window.RexiusCore;
  if (!R || R.problem) return;
  var $ = function (s, el) { return (el || document).querySelector(s); };
  var esc = R.esc, core = R.client.schema('core'), view = $('#weights');
  var S = { loaded: false, rows: [], apps: {}, used: {}, admin: false, q: '', f: '', open: '' , hist: {} };

  function must(r) { if (r.error) throw r.error; return r.data; }
  function qty(v) { return v == null ? '' : Number(v).toLocaleString(undefined, { maximumFractionDigits: 1 }); }
  function when(d) { return d ? new Date(d).toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' }) : ''; }
  function toast(msg) { var t = document.createElement('div'); t.className = 'toast'; t.setAttribute('role', 'status'); t.textContent = msg; document.body.appendChild(t); setTimeout(function () { t.remove(); }, 3200); }
  var SRC = { manual: 'Typed in', upload: 'Uploaded', estimate: 'Estimate', '': '' };

  async function show() {
    if (S.loaded) { try { await load(); draw(); } catch (e) { toast(R.friendly(e)); } return; }   /* re-read each visit: an upload may have changed them */
    S.loaded = true; view.innerHTML = '<p class="muted">Loading…</p>';
    try { await load(); shell(); draw(); }
    catch (err) { S.loaded = false; view.innerHTML = '<div class="panel notice"><h2>Couldn\'t load the weights</h2><p>' + esc(R.friendly(err)) + '</p></div>'; }
  }
  async function load() {
    var res = await Promise.all([
      core.from('products').select('id,name,category,lbs_per_yard,weight_source,weight_updated_at,active').order('name'),
      core.from('product_apps').select('product_id,app_slug'),
      core.from('apps').select('slug,name'),
      core.rpc('is_admin')
    ]);
    S.rows = must(res[0]).filter(function (p) { return p.active; });
    S.apps = {}; (res[2].error ? [] : res[2].data || []).forEach(function (a) { S.apps[a.slug] = a.name; });
    S.used = {}; (res[1].error ? [] : res[1].data || []).forEach(function (x) { (S.used[x.product_id] = S.used[x.product_id] || []).push(S.apps[x.app_slug] || x.app_slug); });
    S.admin = !res[3].error && res[3].data === true;
  }
  function shell() {
    view.innerHTML =
      '<div class="head"><h1>Weights</h1><span class="count" id="w-count"></span></div>' +
      '<p class="muted" style="margin:0 0 10px">Pounds per cubic yard for each product. The apps that load trucks or weigh batches read the weight from here, so a change shows up in all of them.</p>' +
      '<div class="tools"><input type="search" id="w-q" placeholder="Search products" aria-label="Search products">' +
      '<select id="w-f" aria-label="Show"><option value="">Every product</option><option value="-none">No weight yet</option><option value="-est">Estimates</option></select>' +
      '<span class="sp"></span>' + (S.admin && window.RexiusProductsIO ? '<button class="btn" id="w-up">Upload weights</button>' : '') + '</div><div id="w-list"></div>';
    $('#w-q').addEventListener('input', function (e) { S.q = e.target.value; draw(); });
    $('#w-f').addEventListener('change', function (e) { S.f = e.target.value; draw(); });
    if ($('#w-up')) $('#w-up').addEventListener('click', function () { window.RexiusProductsIO.uploadWeights(); });
    $('#w-list').addEventListener('change', save);
    $('#w-list').addEventListener('click', history);
  }
  function draw() {
    var q = S.q.trim().toLowerCase();
    var rows = S.rows.filter(function (p) {
      if (S.f === '-none' && p.lbs_per_yard != null) return false;
      if (S.f === '-est' && p.weight_source !== 'estimate') return false;
      return !q || (p.name + ' ' + (p.category || '')).toLowerCase().indexOf(q) !== -1;
    });
    var none = S.rows.filter(function (p) { return p.lbs_per_yard == null; }).length;
    $('#w-count').textContent = S.rows.length + ' products' + (none ? ' · ' + none + ' with no weight yet' : '');
    $('#w-list').innerHTML = rows.length ? '<div class="scroll"><table><thead><tr><th>Product</th><th class="n">Lbs per yard</th><th>Last changed</th><th>Used by</th><th></th></tr></thead><tbody>' + rows.map(function (p) {
      var h = S.open === p.id ? S.hist[p.id] : null;
      return '<tr><td class="name"><b>' + esc(p.name) + '</b>' + (p.category ? '<span class="sub">' + esc(p.category) + '</span>' : '') + '</td>' +
        '<td class="n">' + (S.admin ? '<input class="wt" inputmode="decimal" autocomplete="off" data-w="' + esc(p.id) + '" value="' + esc(p.lbs_per_yard == null ? '' : Number(p.lbs_per_yard)) + '" aria-label="Pounds per yard for ' + esc(p.name) + '">'
          : (p.lbs_per_yard == null ? '<span class="warntext">None yet</span>' : '<span class="mono">' + esc(qty(p.lbs_per_yard)) + '</span>')) + '</td>' +
        '<td>' + (p.weight_updated_at ? esc(when(p.weight_updated_at)) : '<span class="muted">—</span>') + (SRC[p.weight_source || ''] ? '<span class="sub">' + esc(SRC[p.weight_source]) + '</span>' : '') + '</td>' +
        '<td><div class="chips">' + (S.used[p.id] || []).map(function (a) { return '<span class="chip">' + esc(a) + '</span>'; }).join('') + '</div></td>' +
        '<td class="n"><button class="btn sm" data-h="' + esc(p.id) + '">' + (S.open === p.id ? 'Hide history' : 'History') + '</button></td></tr>' +
        (h ? '<tr><td colspan="5" style="background:var(--bg)">' + (h.length ? '<div class="chips">' + h.map(function (x) { return '<span class="chip"><b class="mono">' + esc(qty(x.lbs_per_yard)) + '</b> lb · ' + esc(when(x.recorded_at)) + (SRC[x.source || ''] ? ' · ' + esc(SRC[x.source]) : '') + '</span>'; }).join('') + '</div>'
          : '<span class="muted">No earlier weights recorded.</span>') + '</td></tr>' : '');
    }).join('') + '</tbody></table></div>' : '<p class="muted">Nothing matches.</p>';
  }
  async function save(e) {
    var t = e.target; if (!t.dataset.w) return;
    var p = S.rows.find(function (x) { return x.id === t.dataset.w; }), raw = t.value.trim().replace(/[,\s]/g, ''), v = raw === '' ? null : Number(raw);
    if (v !== null && (!isFinite(v) || v <= 0 || v >= 10000)) { toast('Lbs per yard must be between 1 and 9,999.'); t.value = p.lbs_per_yard == null ? '' : Number(p.lbs_per_yard); return; }
    if ((p.lbs_per_yard == null ? null : Number(p.lbs_per_yard)) === v) return;
    t.disabled = true;
    var r = await core.from('products').update({ lbs_per_yard: v, weight_source: v === null ? '' : 'manual' }).eq('id', p.id).select('id,name,category,lbs_per_yard,weight_source,weight_updated_at,active').single();
    t.disabled = false;
    if (r.error) { toast(R.friendly(r.error)); t.value = p.lbs_per_yard == null ? '' : Number(p.lbs_per_yard); return; }
    Object.assign(p, r.data); delete S.hist[p.id]; if (S.open === p.id) S.open = ''; draw(); toast(p.name + ': ' + (v === null ? 'weight cleared' : qty(v) + ' lb per yard') + '.');
  }
  async function history(e) {
    var b = e.target.closest('[data-h]'); if (!b) return;
    var id = b.dataset.h;
    if (S.open === id) { S.open = ''; draw(); return; }
    if (!S.hist[id]) {
      b.disabled = true;
      var r = await core.from('product_weights').select('lbs_per_yard,source,recorded_at').eq('product_id', id).order('recorded_at', { ascending: false }).limit(40);
      b.disabled = false;
      if (r.error) { toast(R.friendly(r.error)); return; }
      S.hist[id] = r.data || [];
    }
    S.open = id; draw();
  }

  window.RexiusWeights = { show: show };
  if (location.hash === '#weights') setTimeout(function () { if (!view.hidden && !S.loaded) show(); }, 300);
})();
