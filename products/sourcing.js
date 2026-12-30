/* Rexius Products — Suppliers > Sourcing by ingredient.
   The team goes through the Mix Maker ingredients one line at a time (a line is an ingredient and the
   supplier we buy it from; an ingredient bought from two suppliers is two lines) and answers the same
   questions for each:
     1. Who the supplier is            (shown; it is changed with Edit on All ingredients)
     2. Why we buy from them
     3. When and how often we buy      order every N days/weeks/months, lead time, typical order, order type
     4. How much we should have on hand  reorder at, fill back up to
     5. How we receive pricing         how it arrives, how often it changes, delivered or FOB
     6. Special notes                  freight, smallest order, certificates, customs paperwork, anything else
   The numbers are kept as numbers so a purchase schedule can be worked out from them later; every
   section also has a notes box. The list shows how far each line is, who touched it last and whether
   it has been marked done. "Copy to the supplier's other lines" fills blanks on that supplier's other
   lines with the answers that are about the supplier, not the ingredient.
   Filled in by the people in core.sourcing_editors, plus admins and the inventory team; only they see
   the view. Reads core.ingredient_sourcing_list(), writes core.save_sourcing().
   See sql/core_028_sourcing_capture.sql. The supplier's own profile stays on the Suppliers view. */
(function () {
  'use strict';
  var R = window.RexiusCore;
  if (!R || R.problem) return;
  var $ = function (s, el) { return (el || document).querySelector(s); };
  var esc = R.esc, core = R.client.schema('core'), view = $('#sourcing'), modalRoot = $('#modalRoot');
  var S = { loaded: false, rows: [], q: '', sup: '', show: '' };
  var SECT = [['bulk', 'Bulk Materials'], ['adds', 'Additives']];
  var TEXT = ['why', 'ordering', 'order_type', 'freight', 'pricing', 'on_hand_notes', 'certificates', 'customs', 'notes', 'order_every_unit', 'order_unit', 'on_hand_unit', 'price_how', 'price_changes', 'price_terms'];
  var NUM = ['order_every', 'lead_days', 'order_qty', 'min_order', 'on_hand_min', 'on_hand_target'];
  /* answers about the supplier, not the ingredient: safe to copy to that supplier's other lines */
  var SHARED = ['why', 'order_type', 'freight', 'price_how', 'price_changes', 'price_terms', 'pricing', 'certificates', 'customs'];
  var HOW = ['Email', 'PDF price sheet', 'Phone call', 'Supplier website or portal', 'Contract', 'Sales rep visit', 'Quote on request', 'Other'];
  var CHANGES = ['Every order', 'Monthly', 'Quarterly', 'Twice a year', 'Yearly', 'Contract term', 'No pattern'];
  var TERMS = ['Delivered (freight included)', 'FOB (we pay the freight)', 'We haul it ourselves', 'Varies'];
  /* the questions a line is measured against */
  var PARTS = [['Supplier', function (r) { return !!r.supplier; }], ['Why', function (r) { return !!r.why; }],
    ['How often', function (r) { return r.order_every != null || !!r.ordering; }], ['On hand', function (r) { return r.on_hand_min != null || r.on_hand_target != null || !!r.on_hand_notes; }],
    ['Pricing', function (r) { return !!r.price_how || !!r.pricing; }]];

  function norm(s) { return String(s == null ? '' : s).toLowerCase().replace(/[™®©]/g, '').replace(/[^a-z0-9]+/g, ' ').trim(); }
  function toast(msg) { var t = document.createElement('div'); t.className = 'toast'; t.setAttribute('role', 'status'); t.textContent = msg; document.body.appendChild(t); setTimeout(function () { t.remove(); }, 3200); }
  function key(r) { return r.ref + '|' + (r.supplier_id || ''); }
  function rowOf(k) { return S.rows.filter(function (r) { return key(r) === k; })[0]; }
  function answered(r) { return PARTS.filter(function (p) { return p[1](r); }).length; }
  function started(r) { return TEXT.some(function (f) { return f !== 'on_hand_unit' && f !== 'order_unit' && f !== 'order_every_unit' && r[f]; }) || NUM.some(function (f) { return r[f] != null; }); }
  function when(d) { return d ? new Date(d).toLocaleDateString(undefined, { month: 'short', day: 'numeric' }) : ''; }
  function n(v) { return v == null ? '' : String(Number(v)); }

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
      '<div class="head"><h1>Sourcing by ingredient</h1><span class="count" id="s-count"></span></div>' +
      '<p class="muted" style="margin:0 0 10px">Go through the Mix Maker ingredients one line at a time: who we buy it from and why, how often we buy, how much we should keep on hand, how pricing reaches us, and anything special about it. ' +
      'Open a line, answer what you know, and tick it done when it is complete. Many ingredients share a supplier, so a filled line can be copied to that supplier\'s other lines.</p>' +
      '<div class="tools"><input type="search" id="s-q" placeholder="Search ingredient or supplier" aria-label="Search ingredient sourcing">' +
      '<select id="s-sup" aria-label="Supplier"><option value="">Every supplier</option>' +
      Object.keys(sups).sort(function (a, b) { return a.localeCompare(b); }).map(function (k) { return '<option value="' + esc(k) + '">' + esc(k) + ' (' + sups[k] + ')</option>'; }).join('') +
      '<option value="-none">No supplier yet</option></select>' +
      '<select id="s-show" aria-label="Show"><option value="">Every line</option><option value="todo">Not done yet</option><option value="new">Not started</option><option value="part">Started, not done</option><option value="done">Done</option></select>' +
      '<span class="sp"></span><span class="bar" aria-hidden="true" style="height:8px;background:var(--sunken);border-radius:999px;overflow:hidden;flex:0 1 220px;min-width:120px"><i id="s-prog" style="display:block;height:100%;background:var(--accent);width:0"></i></span></div>' +
      SECT.map(function (s) {
        return '<section class="mixsec" id="s-' + s[0] + '"><div class="mixhead"><h2>' + s[1] + '</h2><span class="count" id="s-c-' + s[0] + '"></span></div>' +
          '<div class="scroll"><table><thead><tr><th>Ingredient</th><th>Supplier</th><th>Answered</th><th>Order rhythm</th><th>Keep on hand</th><th>Last changed</th><th></th></tr></thead><tbody id="s-rows-' + s[0] + '"></tbody></table></div></section>';
      }).join('') +
      '<p class="muted" style="margin-top:14px;font-size:.84rem">The supplier on a line comes from the ingredient itself: change it with Edit under Ingredients, All ingredients. ' +
      'The supplier\'s contacts and full profile are on the Suppliers view: click a supplier\'s tag.</p>';
    $('#s-q').addEventListener('input', function (e) { S.q = e.target.value; draw(); });
    $('#s-sup').addEventListener('change', function (e) { S.sup = e.target.value; draw(); });
    $('#s-show').addEventListener('change', function (e) { S.show = e.target.value; draw(); });
    view.addEventListener('click', function (e) { var b = e.target.closest('[data-open]'); if (b) form(rowOf(b.dataset.open)); });
  }

  function rhythm(r) {
    var bits = [];
    if (r.order_every != null) bits.push('Every ' + n(r.order_every) + ' ' + (r.order_every_unit || 'weeks'));
    if (r.lead_days != null) bits.push(n(r.lead_days) + ' day lead');
    return bits.length ? esc(bits.join(' · ')) : r.ordering ? '<span class="muted">In notes</span>' : '<span class="muted">—</span>';
  }
  function keep(r) {
    var u = r.on_hand_unit ? ' ' + r.on_hand_unit : '';
    if (r.on_hand_min != null || r.on_hand_target != null) return esc((r.on_hand_min != null ? 'Reorder at ' + n(r.on_hand_min) + u : '') + (r.on_hand_min != null && r.on_hand_target != null ? ' · ' : '') + (r.on_hand_target != null ? 'up to ' + n(r.on_hand_target) + u : ''));
    return r.on_hand_notes ? '<span class="muted">In notes</span>' : '<span class="muted">—</span>';
  }
  function draw() {
    var q = norm(S.q), done = S.rows.filter(function (r) { return r.done; }).length;
    SECT.forEach(function (s) {
      var mine = S.rows.filter(function (r) { return r.section === s[0]; });
      var list = mine.filter(function (r) {
        if (S.sup && (S.sup === '-none' ? r.supplier : r.supplier !== S.sup)) return false;
        if (S.show === 'todo' && r.done && !r.touched) return false;
        if (S.show === 'new' && (started(r) || r.done) && !r.touched) return false;
        if (S.show === 'part' && (!started(r) || r.done) && !r.touched) return false;
        if (S.show === 'done' && !r.done) return false;
        return !q || norm(r.ingredient + ' ' + r.line + ' ' + r.supplier).indexOf(q) !== -1;
      });
      var T = window.RexiusSupTag;
      $('#s-rows-' + s[0]).innerHTML = list.length ? list.map(function (r) {
        var a = answered(r), miss = PARTS.filter(function (p) { return !p[1](r); }).map(function (p) { return p[0]; });
        return '<tr><td class="name"><b>' + esc(r.line) + '</b>' +
          (norm(r.ingredient) !== norm(r.line) ? '<span class="sub">' + esc(r.ingredient) + '</span>' : '') + (r.counted_in ? '<span class="sub">Counted in ' + esc(r.counted_in) + '</span>' : '') + '</td>' +
          '<td>' + (r.supplier ? (T ? T.tag({ id: r.supplier_id, name: r.supplier }) : esc(r.supplier)) : '<span class="tag bad">No supplier</span>') + '</td>' +
          '<td style="white-space:nowrap">' + (r.done ? '<span class="tag ok">Done</span>' : '<span class="tag' + (a ? ' warn' : '') + '">' + a + ' of ' + PARTS.length + '</span>') +
          (!r.done && miss.length && a ? '<span class="sub" style="white-space:normal">Still needs: ' + esc(miss.join(', ').toLowerCase()) + '</span>' : '') + '</td>' +
          '<td>' + rhythm(r) + '</td><td>' + keep(r) + '</td>' +
          '<td>' + (r.updated_by && started(r) || r.done ? esc(r.updated_by || r.done_by || '') + '<span class="sub">' + esc(when(r.updated_at)) + '</span>' : '<span class="muted">—</span>') + '</td>' +
          '<td class="n"><button type="button" class="btn sm' + (started(r) || r.done ? '' : ' primary') + '" data-open="' + esc(key(r)) + '" aria-label="' + esc((started(r) ? 'Open ' : 'Fill in ') + r.line + (r.supplier ? ' from ' + r.supplier : '')) + '">' + (r.done ? 'Open' : started(r) ? 'Continue' : 'Fill in') + '</button></td></tr>';
      }).join('') : '<tr><td colspan="7" class="empty">' + (mine.length ? 'Nothing matches.' : 'Nothing on the list yet.') + '</td></tr>';
      $('#s-c-' + s[0]).textContent = mine.filter(function (r) { return r.done; }).length + ' of ' + mine.length + ' done' + (list.length !== mine.length ? ' · showing ' + list.length : '');
    });
    var going = S.rows.filter(function (r) { return !r.done && started(r); }).length;
    $('#s-count').textContent = done + ' of ' + S.rows.length + ' lines done' + (going ? ' · ' + going + ' started' : '');
    $('#s-prog').style.width = (S.rows.length ? Math.round(done / S.rows.length * 100) : 0) + '%';
  }

  /* ---------- the form for one line ---------- */
  function closeModal() { modalRoot.innerHTML = ''; document.removeEventListener('keydown', escClose); }
  function escClose(e) { if (e.key === 'Escape') closeModal(); }
  function sel(id, list, cur, blank) {
    var opts = list.slice(); if (cur && opts.indexOf(cur) === -1) opts.push(cur);
    return '<select id="' + id + '"><option value="">' + blank + '</option>' + opts.map(function (o) { return '<option' + (o === cur ? ' selected' : '') + '>' + esc(o) + '</option>'; }).join('') + '</select>';
  }
  function num(id, v, label, w) { return '<input id="' + id + '" inputmode="decimal" autocomplete="off" value="' + esc(n(v)) + '" aria-label="' + esc(label) + '" style="width:' + (w || 90) + 'px">'; }
  function area(id, v, ph, rows) { return '<textarea id="' + id + '" rows="' + (rows || 2) + '" maxlength="2000" placeholder="' + esc(ph) + '">' + esc(v || '') + '</textarea>'; }
  function q(nr, title, body) { return '<div class="stage"><span class="num">' + nr + '</span><b>' + title + '</b><div class="srcq">' + body + '</div></div>'; }
  function form(r) {
    if (!r) return;
    var unit = r.on_hand_unit || r.counted_in || '', ounit = r.order_unit || r.counted_in || '';
    var same = r.supplier ? S.rows.filter(function (x) { return x !== r && x.supplier === r.supplier; }).length : 0;
    modalRoot.innerHTML = '<div class="scrim"><div class="modal wide" role="dialog" aria-modal="true" aria-label="' + esc('Sourcing for ' + r.line) + '"><h2>' + esc(r.line) + '</h2>' +
      (norm(r.ingredient) !== norm(r.line) ? '<p class="muted" style="margin:-8px 0 0">Used in recipes as ' + esc(r.ingredient) + '</p>' : '') +
      q(1, 'Who is the supplier', '<div class="row">' + (r.supplier ? '<b>' + esc(r.supplier) + '</b>' : '<span class="tag bad">No supplier on this line yet</span>') +
        '<span class="muted">' + (r.supplier ? 'Wrong supplier? ' : '') + 'Set it with Edit under Ingredients, All ingredients.</span></div>') +
      q(2, 'Why we buy from them', area('sf-why', r.why, 'Price, quality, the only source, a long relationship, they deliver…')) +
      q(3, 'When and how often we buy',
        '<div class="row"><span>We order about every</span>' + num('sf-order_every', r.order_every, 'Order every', 70) +
        '<select id="sf-order_every_unit" aria-label="Days, weeks or months">' + ['weeks', 'days', 'months'].map(function (u) { return '<option' + ((r.order_every_unit || 'weeks') === u ? ' selected' : '') + '>' + u + '</option>'; }).join('') + '</select>' +
        '<span>and it arrives</span>' + num('sf-lead_days', r.lead_days, 'Lead time in days', 70) + '<span>days after we order.</span></div>' +
        '<div class="row"><span>A typical order is</span>' + num('sf-order_qty', r.order_qty, 'Typical order quantity') + '<input id="sf-order_unit" maxlength="20" value="' + esc(ounit) + '" placeholder="unit" aria-label="Order unit" style="width:110px">' +
        '<span>as</span><input id="sf-order_type" list="orderTypes" maxlength="200" value="' + esc(r.order_type) + '" placeholder="Full truckload, pallets, bulk…" aria-label="Order type" style="flex:1;min-width:180px"></div>' +
        area('sf-ordering', r.ordering, 'Anything else about when we buy: season, how we decide how much, who places the order')) +
      q(4, 'How much we should have on hand',
        '<div class="row"><span>Reorder when we are down to</span>' + num('sf-on_hand_min', r.on_hand_min, 'Reorder at') + '<span>and fill back up to</span>' + num('sf-on_hand_target', r.on_hand_target, 'Fill back up to') +
        '<input id="sf-on_hand_unit" maxlength="20" value="' + esc(unit) + '" placeholder="unit" aria-label="On-hand unit" style="width:110px"></div>' +
        area('sf-on_hand_notes', r.on_hand_notes, 'Why that much: storage space, shelf life, busy season, how long we could go without it')) +
      q(5, 'How we receive pricing',
        '<div class="row"><span>It reaches us by</span>' + sel('sf-price_how', HOW, r.price_how, 'Pick one') + '<span>and changes</span>' + sel('sf-price_changes', CHANGES, r.price_changes, 'Pick one') + '</div>' +
        '<div class="row"><span>The price is</span>' + sel('sf-price_terms', TERMS, r.price_terms, 'Pick one') + '</div>' +
        area('sf-pricing', r.pricing, 'Who sends it and to whom, how much notice we get of an increase, volume breaks, surcharges')) +
      q(6, 'Special notes',
        '<label class="field"><span>Freight</span>' + area('sf-freight', r.freight, 'Who hauls it. Do we backhaul? Carrier, typical freight cost') + '</label>' +
        '<div class="row"><span>The smallest order they take is</span>' + num('sf-min_order', r.min_order, 'Smallest order') + '<span class="muted">in the order unit above. Leave blank if there is none.</span></div>' +
        '<label class="field"><span>Certificates</span>' + area('sf-certificates', r.certificates, 'Organic certificate, OMRI, analysis sheets: what we need from them and how often') + '</label>' +
        '<label class="field"><span>International and customs paperwork</span>' + area('sf-customs', r.customs, 'Country it ships from, broker, duties, documents needed. Leave blank if domestic') + '</label>' +
        '<label class="field"><span>Anything else</span>' + area('sf-notes', r.notes, 'Substitutes, a backup supplier, known problems') + '</label>') +
      '<p class="hint" id="sf-hint" role="alert"></p>' +
      '<div class="actions"><label class="chk"><input type="checkbox" id="sf-done"' + (r.done ? ' checked' : '') + '> This line is done</label>' +
      (r.done && r.done_by ? '<span class="muted" style="font-size:.8rem">by ' + esc(r.done_by) + ', ' + esc(when(r.done_at)) + '</span>' : '') + '<span class="sp"></span>' +
      (same ? '<button type="button" class="btn" id="sf-copy" title="Fills the blank answers on this supplier\'s other lines with the supplier answers typed here: why, order type, freight, pricing, certificates and customs">Save and copy to ' + esc(r.supplier) + '\'s other ' + same + '</button>' : '') +
      '<button type="button" class="btn" id="sf-cancel">Cancel</button><button type="button" class="btn primary" id="sf-save">Save</button></div></div></div>';
    var scrim = $('.scrim', modalRoot), m = $('.modal', modalRoot);
    scrim.addEventListener('mousedown', function (e) { if (e.target === scrim && !dirty()) closeModal(); });
    document.addEventListener('keydown', escClose);
    var first = read();
    function read() {
      var o = {}; TEXT.concat(NUM).forEach(function (f) { var el = $('#sf-' + f, m); o[f] = el ? el.value.trim() : ''; });
      o.done = $('#sf-done', m).checked; return o;
    }
    function dirty() { return JSON.stringify(read()) !== JSON.stringify(first); }
    function check(o) {
      for (var i = 0; i < NUM.length; i++) {
        var t = o[NUM[i]] = o[NUM[i]].replace(/,/g, '');
        if (t !== '' && !/^\d{1,9}(\.\d{1,4})?$/.test(t)) { $('#sf-' + NUM[i], m).focus(); return 'That box takes a number only. Put the rest in the notes underneath.'; }
      }
      if (o.on_hand_min !== '' && o.on_hand_target !== '' && Number(o.on_hand_target) < Number(o.on_hand_min)) { $('#sf-on_hand_target', m).focus(); return '"Fill back up to" should be more than "reorder when we are down to".'; }
      if (o.order_every === '') o.order_every_unit = '';
      if (o.order_qty === '' && o.min_order === '') o.order_unit = '';
      if (o.on_hand_min === '' && o.on_hand_target === '') o.on_hand_unit = '';
      return '';
    }
    function take(row, o) {
      TEXT.forEach(function (f) { row[f] = o[f]; }); NUM.forEach(function (f) { row[f] = o[f] === '' ? null : Number(o[f]); });
      if (o.done && !row.done) { row.done_by = 'you'; row.done_at = new Date().toISOString(); }
      row.done = !!o.done; row.updated_by = 'you'; row.updated_at = new Date().toISOString(); row.touched = true;
    }
    async function save(andCopy) {
      var hint = $('#sf-hint', m), o = read(), bad = check(o); hint.textContent = bad; if (bad) return;
      $('#sf-save', m).disabled = true;
      var res = await core.rpc('save_sourcing', { p_ref: r.ref, p_supplier: r.supplier_id || null, p: o });
      if (res.error) { $('#sf-save', m).disabled = false; hint.textContent = 'Not saved: ' + (res.error.code === 'P0001' && res.error.message ? res.error.message : R.friendly(res.error)); return; }
      take(r, o);
      var copied = 0, failed = 0;
      if (andCopy) {
        var others = S.rows.filter(function (x) { return x !== r && x.supplier === r.supplier; });
        for (var i = 0; i < others.length; i++) {
          var x = others[i], p = {}, changed = false;
          TEXT.forEach(function (f) { p[f] = x[f] || ''; }); NUM.forEach(function (f) { p[f] = x[f] == null ? '' : String(Number(x[f])); }); p.done = !!x.done;
          SHARED.forEach(function (f) { if (!p[f] && o[f]) { p[f] = o[f]; changed = true; } });
          if (!changed) continue;
          var rr = await core.rpc('save_sourcing', { p_ref: x.ref, p_supplier: x.supplier_id || null, p: p });
          if (rr.error) failed++; else { take(x, p); copied++; }
        }
      }
      closeModal(); draw();
      toast(andCopy ? (copied ? 'Saved, and copied to ' + copied + ' other ' + (copied === 1 ? 'line' : 'lines') + '.' : 'Saved. The other lines already had those answers.') + (failed ? ' ' + failed + ' could not be copied.' : '') : 'Saved.');
    }
    $('#sf-cancel', m).addEventListener('click', function () { if (!dirty() || confirm('Close without saving what you typed?')) closeModal(); });
    $('#sf-save', m).addEventListener('click', function () { save(false); });
    if ($('#sf-copy', m)) $('#sf-copy', m).addEventListener('click', function () { save(true); });
    $('#sf-why', m).focus();
  }

  window.RexiusSourcing = { show: show };
  /* the tab switcher may have run before this file was read */
  if (location.hash === '#sourcing') setTimeout(function () { if (!view.hidden && !S.loaded) show(); }, 300);
})();
