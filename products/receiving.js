/* Rexius Products — Receiving tab.
   Stock that arrives is entered here: the ingredient, how many, the date, and off the packing slip the
   cost, supplier and slip number, with a photo of the slip and a note. A receipt adds to what is on
   hand (last count + received since). A cost on a receipt moves the ingredient's cost to the weighted
   average of what was on hand and what arrived; the database works that out, so a receiver never
   sees the cost on file.
   Entered by the people an admin ticks under "Who can receive" (core.receivers), plus admins; only
   they see the tab. Reads core.receipts_list(), writes core.save_receipt() / core.delete_receipt().
   Slip photos go to the private "receipts" bucket. See sql/core_024_receiving.sql.
   Bulk materials are not received here yet: they have no counts to start from. */
(function () {
  'use strict';
  var R = window.RexiusCore;
  if (!R || R.problem) return;
  var $ = function (s, el) { return (el || document).querySelector(s); };
  var esc = R.esc, core = R.client.schema('core'), view = $('#receiving'), modalRoot = $('#modalRoot');
  var BUCKET = 'receipts';
  var S = { loaded: false, items: [], sups: [], rows: [], admin: false, q: '', busy: false, armed: '' };

  function must(r) { if (r.error) throw r.error; return r.data; }
  function friendly(err) { return err && err.code === 'P0001' && err.message ? err.message : R.friendly(err); }
  function qty(v) { return v == null ? '—' : Number(v).toLocaleString(undefined, { maximumFractionDigits: 2 }); }
  function money(v) { return v == null ? '' : '$' + Number(v).toFixed(4).replace(/(\.\d\d)0+$/, '$1'); }
  function today() { var d = new Date(); return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0'); }
  function day(d) { var p = String(d || '').split('-'); if (p.length < 3) return ''; return new Date(+p[0], +p[1] - 1, +p[2]).toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' }); }
  function toast(msg) {
    var t = document.createElement('div'); t.className = 'toast'; t.setAttribute('role', 'status'); t.textContent = msg;
    document.body.appendChild(t); setTimeout(function () { t.remove(); }, 3600);
  }
  /* "Bags" -> "bag": what one of them is called, for the cost box */
  function one(unit) { var u = String(unit || '').trim().toLowerCase(); if (/^(lb|lbs|pound|pounds)$/.test(u)) return 'lb'; return u.replace(/s$/, '') || 'package'; }
  function label(i) { return i.name + ' · ' + (i.unit || 'each') + (i.supplier ? ' · ' + i.supplier : ''); }
  function itemById(id) { return S.items.find(function (i) { return i.id === id; }); }

  async function show() {
    if (S.loaded) return;
    S.loaded = true; view.innerHTML = '<p class="muted">Loading…</p>';
    try { await load(); shell(); draw(); }
    catch (err) { S.loaded = false; view.innerHTML = '<div class="panel notice"><h2>Couldn\'t load receiving</h2><p>' + esc(friendly(err)) + '</p></div>'; }
  }
  async function load() {
    var res = await Promise.all([
      core.rpc('fert_inventory'),
      core.from('fert_items').select('id,supplier,supplier_id,owner,basis,package_lbs'),
      core.from('suppliers').select('id,name,active').order('name'),
      core.rpc('receipts_list', { p_limit: 300 }),
      core.rpc('is_admin')
    ]);
    var inv = must(res[0]) || [], extra = {}; (must(res[1]) || []).forEach(function (x) { extra[x.id] = x; });
    S.items = inv.filter(function (i) { return i.active; }).map(function (i) { return Object.assign({}, i, extra[i.id] || {}); })
      .sort(function (a, b) { return a.name.localeCompare(b.name) || String(a.unit).localeCompare(String(b.unit)); });
    S.sups = (must(res[2]) || []).filter(function (s) { return s.active !== false; });
    S.rows = must(res[3]) || [];
    S.admin = !res[4].error && res[4].data === true;
  }
  async function reloadRows() {
    var res = await Promise.all([core.rpc('receipts_list', { p_limit: 300 }), core.rpc('fert_inventory')]);
    S.rows = must(res[0]) || [];
    var inv = {}; (must(res[1]) || []).forEach(function (i) { inv[i.id] = i; });
    S.items.forEach(function (i) { var n = inv[i.id]; if (n) { i.on_hand = n.on_hand; i.counted_on = n.counted_on; i.received = n.received; i.stock = n.stock; } });
  }

  function shell() {
    view.innerHTML =
      '<div class="head"><h1>Receiving</h1><span class="count" id="rc-count"></span></div>' +
      '<p class="muted" style="margin:0 0 10px">Enter stock as it arrives. It is added to what is on hand until the next count. ' +
      'A delivery received on a count day is taken as already counted.</p>' +
      '<div class="panel" style="margin-bottom:14px"><div class="form" id="rc-form" style="display:grid;grid-template-columns:repeat(auto-fit,minmax(200px,1fr));gap:12px 14px">' +
        '<label class="field full"><span>Ingredient</span><input id="rc-item" list="rc-items" autocomplete="off" placeholder="Start typing the ingredient">' +
        '<datalist id="rc-items">' + S.items.map(function (i) { return '<option value="' + esc(label(i)) + '">'; }).join('') + '</datalist>' +
        '<small id="rc-now" class="muted" style="font-weight:400"></small></label>' +
        '<label class="field"><span id="rc-qty-l">How many arrived</span><input id="rc-qty" inputmode="decimal" autocomplete="off"></label>' +
        '<label class="field"><span>Date received</span><input type="date" id="rc-date" max="' + today() + '" value="' + today() + '"></label>' +
        '<label class="field"><span id="rc-cost-l">Cost on this delivery <small>(optional)</small></span><input id="rc-cost" inputmode="decimal" autocomplete="off" placeholder="From the slip or invoice"></label>' +
        '<label class="field"><span>Supplier</span><select id="rc-sup"><option value="">The ingredient\'s usual supplier</option>' +
          S.sups.map(function (s) { return '<option value="' + esc(s.id) + '">' + esc(s.name) + '</option>'; }).join('') + '</select></label>' +
        '<label class="field"><span>Packing slip or PO number <small>(optional)</small></span><input id="rc-slip" maxlength="60" autocomplete="off"></label>' +
        '<label class="field"><span>Photo of the slip <small>(optional)</small></span><input type="file" id="rc-photo" accept="image/*" capture="environment"></label>' +
        '<label class="field full"><span>Note <small>(optional: damaged bags, short shipment…)</small></span><input id="rc-note" maxlength="500" autocomplete="off"></label>' +
      '</div><div class="hint" id="rc-hint" role="alert" style="margin-top:8px"></div>' +
      '<div class="actions"><span class="sp"></span>' + (S.admin ? '<button class="btn" id="rc-who">Who can receive</button>' : '') +
      '<button class="btn primary" id="rc-save">Save receipt</button></div></div>' +
      '<div class="tools"><input type="search" id="rc-q" placeholder="Search receipts" aria-label="Search receipts"></div>' +
      '<div id="rc-list"></div>';
    $('#rc-item').addEventListener('input', picked);
    $('#rc-save').addEventListener('click', save);
    $('#rc-q').addEventListener('input', function (e) { S.q = e.target.value; draw(); });
    if (S.admin) $('#rc-who').addEventListener('click', whoDialog);
    $('#rc-list').addEventListener('click', onList);
  }
  function chosen() { var v = $('#rc-item').value.trim(); return S.items.find(function (i) { return label(i) === v; }) || null; }
  function picked() {
    var i = chosen();
    $('#rc-qty-l').textContent = i ? 'How many ' + String(i.unit || 'packages').toLowerCase() + ' arrived' : 'How many arrived';
    $('#rc-cost-l').innerHTML = (i ? 'Cost per ' + esc(one(i.unit)) : 'Cost') + ' on this delivery <small>(optional)</small>';
    $('#rc-now').textContent = !i ? '' : 'On hand now: ' + qty(i.stock) + ' ' + String(i.unit || '').toLowerCase() +
      (i.counted_on ? ' (counted ' + qty(i.on_hand) + ' on ' + day(i.counted_on) + (Number(i.received) > 0 ? ', ' + qty(i.received) + ' received since' : '') + ')' : ' (never counted)') +
      (i.owner && i.owner !== 'rexius' ? ' · customer-owned: its cost is recorded but not averaged' : '');
  }

  /* A phone photo is several megabytes: shrink it to a readable slip before it goes up. */
  function shrink(file) {
    return new Promise(function (resolve, reject) {
      var img = new Image(), url = URL.createObjectURL(file);
      img.onload = function () {
        var max = 1600, k = Math.min(1, max / Math.max(img.width, img.height)), c = document.createElement('canvas');
        c.width = Math.round(img.width * k); c.height = Math.round(img.height * k);
        c.getContext('2d').drawImage(img, 0, 0, c.width, c.height); URL.revokeObjectURL(url);
        c.toBlob(function (b) { b ? resolve(b) : reject(new Error('Could not read that photo.')); }, 'image/jpeg', 0.82);
      };
      img.onerror = function () { URL.revokeObjectURL(url); reject(new Error('Could not read that photo. Try another picture.')); };
      img.src = url;
    });
  }
  function uuid() {
    if (window.crypto && crypto.randomUUID) return crypto.randomUUID();
    return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, function (c) { var r = Math.random() * 16 | 0; return (c === 'x' ? r : (r & 3 | 8)).toString(16); });
  }

  async function save() {
    if (S.busy) return;
    var hint = $('#rc-hint'), i = chosen(), q = Number($('#rc-qty').value), costTxt = $('#rc-cost').value.trim().replace(/[$,]/g, '');
    hint.textContent = '';
    if (!i) { hint.textContent = 'Choose the ingredient from the list.'; $('#rc-item').focus(); return; }
    if (!($('#rc-qty').value.trim()) || !isFinite(q) || q <= 0) { hint.textContent = 'Enter how many arrived, more than zero.'; $('#rc-qty').focus(); return; }
    if (costTxt !== '' && (!isFinite(Number(costTxt)) || Number(costTxt) < 0)) { hint.textContent = 'The cost has to be a number.'; $('#rc-cost').focus(); return; }
    S.busy = true; $('#rc-save').disabled = true;
    try {
      var path = null, file = $('#rc-photo').files[0];
      if (file) {
        var blob = await shrink(file); path = 'slips/' + uuid() + '.jpg';
        var up = await R.client.storage.from(BUCKET).upload(path, blob, { contentType: 'image/jpeg', upsert: false });
        if (up.error) throw up.error;
      }
      must(await core.rpc('save_receipt', { p: { item: i.id, qty: q, received_on: $('#rc-date').value || today(), cost_each: costTxt === '' ? null : Number(costTxt),
        supplier_id: $('#rc-sup').value || null, slip_no: $('#rc-slip').value, photo_path: path, note: $('#rc-note').value } }));
      await reloadRows();
      ['rc-item', 'rc-qty', 'rc-cost', 'rc-slip', 'rc-note'].forEach(function (id) { $('#' + id).value = ''; });
      $('#rc-photo').value = ''; $('#rc-sup').value = ''; picked(); draw();
      toast('Received ' + qty(q) + ' ' + String(i.unit || '').toLowerCase() + ' of ' + i.name + '.');
      if (window.RexiusFert) window.RexiusFert.reload();
      $('#rc-item').focus();
    } catch (err) { hint.textContent = friendly(err); }
    S.busy = false; $('#rc-save').disabled = false;
  }

  function draw() {
    var q = S.q.trim().toLowerCase();
    var rows = S.rows.filter(function (r) { return !q || [r.item, r.supplier, r.slip_no, r.note, r.by_name].join(' ').toLowerCase().indexOf(q) !== -1; });
    var costs = S.rows.some(function (r) { return r.cost_each != null; });
    $('#rc-count').textContent = S.rows.length ? S.rows.length + (S.rows.length === 1 ? ' receipt' : ' receipts') : '';
    $('#rc-list').innerHTML = rows.length
      ? '<div class="scroll"><table><thead><tr><th>Received</th><th>Ingredient</th><th class="n">Quantity</th><th>Supplier</th><th>Slip</th>' +
        (costs ? '<th class="n">Cost</th>' : '') + '<th>Note</th><th>By</th><th></th></tr></thead><tbody>' +
        rows.map(function (r) {
          return '<tr><td style="white-space:nowrap"><b>' + esc(day(r.received_on)) + '</b></td><td class="name"><b>' + esc(r.item) + '</b></td>' +
            '<td class="n mono">' + esc(qty(r.qty)) + ' <span class="muted">' + esc(String(r.unit || '').toLowerCase()) + '</span></td>' +
            '<td>' + esc(r.supplier || '—') + '</td><td class="mono">' + esc(r.slip_no || '') + '</td>' +
            (costs ? '<td class="n mono">' + (r.cost_each != null ? esc(money(r.cost_each)) + '<span class="sub">per ' + esc(one(r.unit)) + '</span>' : '') +
              (r.cost_after != null ? '<span class="sub" title="The ingredient\'s cost after this delivery, averaged with what was on hand">cost now ' + esc(money(r.cost_after)) + (r.cost_before != null ? ', was ' + esc(money(r.cost_before)) : '') + '</span>'
                : r.cost_each != null && !r.cost_applied ? '<span class="sub">recorded only</span>' : '') + '</td>' : '') +
            '<td class="notes">' + esc(r.note) + '</td><td>' + esc(r.by_name || '—') + '</td><td class="n" style="white-space:nowrap">' +
            (r.photo_path ? '<button class="btn sm" data-photo="' + esc(r.photo_path) + '">Slip photo</button> ' : '') +
            (S.admin || r.mine ? '<button class="btn sm danger" data-del="' + esc(r.id) + '">' + (S.armed === r.id ? 'Confirm remove' : 'Remove') + '</button>' : '') + '</td></tr>';
        }).join('') + '</tbody></table></div>'
      : '<p class="muted">' + (S.rows.length ? 'No receipts match.' : 'Nothing has been received yet.') + '</p>';
  }
  async function onList(e) {
    var ph = e.target.closest('[data-photo]'), del = e.target.closest('[data-del]');
    if (ph) {
      ph.disabled = true;
      var s = await R.client.storage.from(BUCKET).createSignedUrl(ph.dataset.photo, 600);
      ph.disabled = false;
      if (s.error || !s.data) { toast('Could not open that photo.'); return; }
      window.open(s.data.signedUrl, '_blank', 'noopener');
      return;
    }
    if (del) {
      if (S.armed !== del.dataset.del) { S.armed = del.dataset.del; draw(); return; }
      S.armed = '';
      try { var msg = must(await core.rpc('delete_receipt', { p_id: del.dataset.del })); await reloadRows(); picked(); draw(); toast(msg || 'Receipt removed.'); if (window.RexiusFert) window.RexiusFert.reload(); }
      catch (err) { draw(); toast(friendly(err)); }
    }
  }

  /* ---------- who may receive (admins only) ---------- */
  function closeModal() { modalRoot.innerHTML = ''; document.removeEventListener('keydown', escClose); }
  function escClose(e) { if (e.key === 'Escape') closeModal(); }
  async function whoDialog() {
    modalRoot.innerHTML = '<div class="scrim"><div class="modal" role="dialog" aria-modal="true"><h2>Who can receive</h2>' +
      '<p class="muted" style="margin:0">Tick the people who enter stock as it arrives. They see this tab and nothing about costs on file.</p>' +
      '<div id="rw-body"><p class="muted">Loading…</p></div><div class="hint" id="rw-hint" role="alert"></div>' +
      '<div class="actions"><span class="sp"></span><button class="btn" id="rw-close">Done</button></div></div></div>';
    var m = $('.modal', modalRoot);
    document.addEventListener('keydown', escClose);
    $('#rw-close', m).addEventListener('click', closeModal);
    var people, picked;
    try {
      var res = await Promise.all([core.from('people').select('user_id,email,full_name,is_admin').order('email'), core.from('receivers').select('user_id')]);
      people = must(res[0]); picked = new Set(must(res[1]).map(function (x) { return x.user_id; }));
    } catch (err) { $('#rw-body', m).innerHTML = '<p>' + esc(friendly(err)) + '</p>'; return; }
    if (!$('#rw-body', m)) return;
    $('#rw-body', m).innerHTML = '<div class="scroll" style="max-height:50vh;overflow:auto"><table><tbody>' + people.map(function (p) {
      return '<tr><td class="c" style="width:40px"><input type="checkbox" data-uid="' + esc(p.user_id) + '"' +
        (p.is_admin || picked.has(p.user_id) ? ' checked' : '') + (p.is_admin ? ' disabled' : '') +
        ' aria-label="' + esc((p.full_name || p.email) + ' can receive stock') + '"></td><td><b>' + esc(p.full_name || p.email) + '</b>' +
        (p.full_name ? '<span class="sub">' + esc(p.email) + '</span>' : '') + '</td><td class="n">' + (p.is_admin ? '<span class="tag">Admin</span>' : '') + '</td></tr>';
    }).join('') + '</tbody></table></div>';
    $('#rw-body', m).addEventListener('change', async function (e) {
      var t = e.target; if (!t.dataset.uid) return;
      t.disabled = true; $('#rw-hint', m).textContent = '';
      var r = t.checked ? await core.from('receivers').insert({ user_id: t.dataset.uid }) : await core.from('receivers').delete().eq('user_id', t.dataset.uid);
      t.disabled = false;
      if (r.error) { t.checked = !t.checked; $('#rw-hint', m).textContent = friendly(r.error); }
    });
  }

  window.RexiusReceiving = { show: show };
  /* the tab switcher may have run before this file was read */
  if (location.hash === '#receiving') setTimeout(function () { if (!view.hidden && !S.loaded) show(); }, 300);
})();
