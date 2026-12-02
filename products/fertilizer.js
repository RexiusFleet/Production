/* Rexius Products — Fertilizer inventory tab.
   A dated count sheet: pick an inventory date, type what is on hand, save.
   Every count is kept, so each item shows its last number and the change.
   Reads/writes core.fert_* (see sql/core_005_fertilizer.sql). */
(function () {
  'use strict';
  var R = window.RexiusCore;
  if (!R || R.problem) return;                      /* products.js already shows the problem */
  var $ = function (s, el) { return (el || document).querySelector(s); };
  var esc = R.esc, core = R.client.schema('core');
  var view = $('#fert'), histView = $('#ferthist'), catalog = $('#app'), tabs = $('#tabs'), modalRoot = $('#modalRoot');
  var H = { counts: [], cells: {}, items: [], q: '', grp: '', showOff: false, seq: 0 };
  var S = { loaded: false, me: {}, can: false, items: [], q: '', grp: '', showOff: false, counting: false };
  var GROUPS = ['Organic', 'Non-Organic', 'Customer', 'Oregon Blueberry', 'Peat Moss'], LAST = 'Phase Out';
  var UNITS = ['bags', 'totes', 'pallets', 'jumbos', 'lbs'];

  /* ================= small helpers ================= */
  function norm(s) { return String(s == null ? '' : s).toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim(); }
  /* "1,850 lbs" -> 1850.  Blank or not a number -> NaN. */
  function num(v) {
    if (typeof v === 'number') return isFinite(v) ? v : NaN;
    var t = String(v == null ? '' : v).replace(/,/g, '').trim().replace(/\s*[a-z]+\.?$/i, '');
    return /^\d*\.?\d+$/.test(t) ? parseFloat(t) : NaN;
  }
  function qty(v) { return v == null ? '—' : Number(v).toLocaleString(undefined, { maximumFractionDigits: 2 }); }
  function day(d) {                                  /* 'YYYY-MM-DD' -> "Dec 2, 2026", no timezone shift */
    if (!d) return '';
    var p = String(d).slice(0, 10).split('-');
    return new Date(+p[0], +p[1] - 1, +p[2]).toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' });
  }
  function today() {
    var n = new Date();
    return n.getFullYear() + '-' + String(n.getMonth() + 1).padStart(2, '0') + '-' + String(n.getDate()).padStart(2, '0');
  }
  function must(r) { if (r.error) throw r.error; return r.data; }
  function toast(msg) {
    var t = document.createElement('div'); t.className = 'toast'; t.setAttribute('role', 'status'); t.textContent = msg;
    document.body.appendChild(t); setTimeout(function () { t.remove(); }, 3200);
  }
  function openModal(html, wide) {
    modalRoot.innerHTML = '<div class="scrim"><div class="modal' + (wide ? ' wide' : '') + '" role="dialog" aria-modal="true">' + html + '</div></div>';
    var scrim = $('.scrim', modalRoot);
    scrim.addEventListener('mousedown', function (e) { if (e.target === scrim) closeModal(); });
    document.addEventListener('keydown', escClose);
    return $('.modal', modalRoot);
  }
  function escClose(e) { if (e.key === 'Escape') closeModal(); }
  function closeModal() { modalRoot.innerHTML = ''; document.removeEventListener('keydown', escClose); }
  function byId(id) { return S.items.find(function (i) { return i.id === id; }); }
  function grpRank(g) {
    var i = GROUPS.indexOf(g);
    return i >= 0 ? i : g === LAST ? 900 : g === '' ? 999 : 500;
  }
  function groupsOf(list) {
    var seen = {};
    list.forEach(function (i) { seen[i.grp || ''] = 1; });
    return Object.keys(seen).sort(function (a, b) { return grpRank(a) - grpRank(b) || a.localeCompare(b); });
  }
  function grpName(g) { return g || 'No group'; }
  function latestDate() {
    return S.items.reduce(function (m, i) { return i.counted_on && i.counted_on > m ? i.counted_on : m; }, '');
  }

  /* ================= tabs ================= */
  function showTab() {
    var h = location.hash, which = h === '#fertilizer' ? 'fert' : h === '#fertilizer-history' ? 'hist' : 'cat';
    var cur = which === 'cat' ? '#products' : h;
    catalog.hidden = which !== 'cat'; view.hidden = which !== 'fert'; histView.hidden = which !== 'hist';
    Array.prototype.forEach.call(tabs.querySelectorAll('a'), function (a) {
      if (a.getAttribute('href') === cur) a.setAttribute('aria-current', 'page');
      else a.removeAttribute('aria-current');
    });
    if (which === 'fert' && !S.loaded) start();
    if (which === 'hist') historyTab();             /* re-read each visit so a count just saved shows up */
  }
  R.session().then(function (s) {
    if (!s) return;                                  /* products.js sends them to the hub to sign in */
    tabs.hidden = false;
    window.addEventListener('hashchange', showTab);
    showTab();
  });
  window.addEventListener('beforeunload', function (e) {
    if (S.counting && entered().length) { e.preventDefault(); e.returnValue = ''; }
  });

  /* ================= load ================= */
  async function start() {
    S.loaded = true;
    view.innerHTML = '<p class="muted">Loading…</p>';
    try {
      var res = await Promise.all([R.myHub(), core.rpc('can_count_fert'), core.rpc('fert_inventory')]);
      S.me = res[0].me || {};
      S.can = must(res[1]) === true;
      S.items = must(res[2]) || [];
      listView();
    } catch (err) { S.loaded = false; failScreen(err); }
  }
  async function reload(msg) {
    try { S.items = must(await core.rpc('fert_inventory')) || []; if (!S.counting) rows(); if (msg) toast(msg); }
    catch (err) { toast(R.friendly(err)); }
  }
  function failScreen(err) {
    var m = R.friendly(err), setup = /^SETUP:/.test(m) || (err && (err.code === '42P01' || err.code === 'PGRST205'));
    view.innerHTML = '<div class="panel notice"><h2>' + (setup ? 'One-time setup needed' : 'Couldn\'t load fertilizer inventory') + '</h2>' +
      (setup ? '<p class="muted" style="margin:0">Run <code>sql/core_005_fertilizer.sql</code> in the Production Supabase SQL editor, then reload this page.</p>'
             : '<p>' + esc(m) + '</p>') + '</div>';
  }

  /* ================= inventory list ================= */
  function listView() {
    S.counting = false;
    var admin = !!S.me.is_admin;
    view.innerHTML =
      '<div class="head"><h1>Fertilizer inventory</h1><span class="count" id="f-count"></span>' +
      (S.can ? '' : '<span class="tag noprint">View only</span>') + '</div>' +
      '<p class="ponly psheet">Inv. date: ______________ &nbsp;&nbsp; Counted by: ______________________</p>' +
      '<div class="tools">' +
      '<input type="search" id="f-q" placeholder="Search fertilizer" aria-label="Search fertilizer">' +
      '<select id="f-grp" aria-label="Filter by group"></select>' +
      '<label class="chk"><input type="checkbox" id="f-off"> Show inactive</label><span class="sp"></span>' +
      '<button class="btn" id="f-print">Print count sheet</button>' +
      '<button class="btn" id="f-hist">Count history</button>' +
      (admin ? '<button class="btn" id="f-who">Counters</button>' : '') +
      (S.can ? '<button class="btn" id="f-add">Add item</button><button class="btn primary" id="f-new">Enter a count</button>' : '') +
      '</div>' +
      '<div class="scroll"><table><thead><tr><th>Product</th><th class="n">On hand</th>' +
      '<th class="noprint wide">Counted</th><th class="n noprint">Change</th><th class="ponly pbox">Count</th>' +
      '<th class="noprint"></th></tr></thead><tbody id="f-rows"></tbody></table></div>';
    $('#f-q').value = S.q; $('#f-off').checked = S.showOff;
    $('#f-q').addEventListener('input', function (e) { S.q = e.target.value; rows(); });
    $('#f-grp').addEventListener('change', function (e) { S.grp = e.target.value; rows(); });
    $('#f-off').addEventListener('change', function (e) { S.showOff = e.target.checked; rows(); });
    $('#f-print').addEventListener('click', function () { window.print(); });
    $('#f-hist').addEventListener('click', historyDialog);
    if (admin) $('#f-who').addEventListener('click', countersDialog);
    if (S.can) {
      $('#f-add').addEventListener('click', function () { itemDialog(null); });
      $('#f-new').addEventListener('click', function () { countView(null); });
    }
    $('#f-rows').addEventListener('click', function (e) {
      var b = e.target.closest('[data-item]'); if (b) itemDialog(byId(b.dataset.item));
    });
    rows();
  }

  function visible() {
    var q = norm(S.q), last = latestDate();
    return S.items.filter(function (i) {
      if (!S.showOff && !i.active) return false;
      if (S.grp === '-zero') { if (!(i.on_hand != null && Number(i.on_hand) === 0)) return false; }
      else if (S.grp === '-missed') { if (i.counted_on === last && last) return false; }
      else if (S.grp && (i.grp || '') !== S.grp.slice(1)) return false;
      return !q || norm(i.name + ' ' + i.grp + ' ' + i.notes).indexOf(q) !== -1;
    });
  }
  function groupOptions() {
    var sel = $('#f-grp'), all = groupsOf(S.items);
    sel.innerHTML = '<option value="">All groups</option>' +
      all.map(function (g) { return '<option value="=' + esc(g) + '">' + esc(grpName(g)) + '</option>'; }).join('') +
      '<option value="-zero">Out (0 on hand)</option><option value="-missed">Not in the latest count</option>';
    sel.value = S.grp; if (sel.value !== S.grp) { S.grp = ''; sel.value = ''; }
  }
  function change(i) {
    if (i.on_hand == null || i.prev_qty == null) return '<span class="muted">—</span>';
    var d = Math.round((Number(i.on_hand) - Number(i.prev_qty)) * 100) / 100;
    if (!d) return '<span class="muted">0</span>';
    return '<span class="mono ' + (d > 0 ? 'up' : 'down') + '" title="Was ' + esc(qty(i.prev_qty)) + ' on ' + esc(day(i.prev_date)) + '">' +
      (d > 0 ? '+' : '−') + esc(qty(Math.abs(d))) + '</span>';
  }
  function rows() {
    groupOptions();
    var list = visible(), last = latestDate(), live = S.items.filter(function (i) { return i.active; }).length;
    $('#f-count').textContent = (list.length === live && !S.showOff ? live + ' items' : list.length + ' of ' + S.items.length + ' items') +
      (last ? ' · last count ' + day(last) : ' · no counts yet');
    var html = '';
    groupsOf(list).forEach(function (g) {
      var mine = list.filter(function (i) { return (i.grp || '') === g; });
      html += '<tr class="grp"><th colspan="6">' + esc(grpName(g)) + ' <span class="muted mono">' + mine.length + '</span></th></tr>';
      html += mine.map(function (i) {
        return '<tr class="' + (i.active ? '' : 'off') + '"><td class="name"><b>' + esc(i.name) + '</b>' +
          (i.active ? '' : ' <span class="tag">Inactive</span>') +
          (i.notes ? '<span class="sub">' + esc(i.notes) + '</span>' : '') + '</td>' +
          '<td class="n"><span class="mono">' + esc(qty(i.on_hand)) + '</span>' + (i.unit && i.on_hand != null ? ' <span class="muted">' + esc(i.unit) + '</span>' : '') + '</td>' +
          '<td class="noprint wide">' + (i.counted_on ? '<span class="muted">' + esc(day(i.counted_on)) + '</span>' +
            (i.counted_on < last ? ' <span class="tag warn" title="This item was not in the latest count">Older</span>' : '')
            : '<span class="tag warn">Never counted</span>') + '</td>' +
          '<td class="n noprint">' + change(i) + '</td><td class="ponly pbox"></td>' +
          '<td class="n noprint"><button class="btn sm" data-item="' + esc(i.id) + '">' + (S.can ? 'Edit' : 'History') + '</button></td></tr>';
      }).join('');
    });
    $('#f-rows').innerHTML = html || '<tr><td class="empty" colspan="6">' + (S.items.length ? 'No items match.' : 'No fertilizer items yet.') + '</td></tr>';
  }

  /* ================= entering a count ================= */
  function entered() {
    return Array.prototype.filter.call(view.querySelectorAll('input[data-count]'), function (el) { return el.value.trim() !== ''; });
  }
  /* edit = { id, count_date, note, lines: {itemId: qty} } to correct a saved count; null for a new one. */
  function countView(edit) {
    S.counting = true;
    var lines = edit ? edit.lines : {};
    var list = S.items.filter(function (i) { return i.active || lines[i.id] != null; });
    var html = '';
    groupsOf(list).forEach(function (g) {
      html += '<tr class="grp"><th colspan="3">' + esc(grpName(g)) + '</th></tr>';
      html += list.filter(function (i) { return (i.grp || '') === g; }).map(function (i) {
        return '<tr><td class="name"><b>' + esc(i.name) + '</b></td>' +
          '<td class="n"><span class="mono">' + esc(qty(i.on_hand)) + '</span>' +
          (i.counted_on ? '<span class="sub wide">' + esc(day(i.counted_on)) + '</span>' : '') + '</td>' +
          '<td class="n" style="white-space:nowrap"><input class="wt" inputmode="decimal" autocomplete="off" data-count="' + esc(i.id) + '" value="' +
          esc(lines[i.id] != null ? Number(lines[i.id]) : '') + '" aria-label="Count for ' + esc(i.name) + '">' +
          '<span class="unit muted">' + esc(i.unit) + '</span></td></tr>';
      }).join('');
    });
    view.innerHTML =
      '<div class="head"><h1>' + (edit ? 'Correct a count' : 'Enter a count') + '</h1></div>' +
      '<div class="panel" style="margin-bottom:12px"><div class="form">' +
      '<label class="field"><span>Inventory date</span><input type="date" id="c-date" max="' + today() + '" value="' + esc(edit ? edit.count_date : today()) + '"></label>' +
      '<label class="field"><span>Note <small>(optional)</small></span><input id="c-note" maxlength="300" value="' + esc(edit ? edit.note : '') + '"></label>' +
      '</div><p class="muted" style="margin:12px 0 0;font-size:.85rem">Type what is on hand for each item. Leave a box blank if the item wasn\'t counted — it keeps its last number. ' +
      '<label class="link">Or fill the boxes from a count spreadsheet<input type="file" id="c-file" accept=".xlsx,.csv,.tsv,.txt" hidden></label>.</p></div>' +
      '<div class="scroll"><table><thead><tr><th>Product</th><th class="n">On hand now</th><th class="n">New count</th></tr></thead><tbody id="c-rows">' + html + '</tbody></table></div>' +
      '<div class="countbar"><span id="c-n" class="mono"></span><span class="hint" id="c-hint" role="alert"></span><span class="sp"></span>' +
      '<button class="btn" id="c-cancel">Cancel</button><button class="btn primary" id="c-save">Save count</button></div>';
    var hint = $('#c-hint'), total = list.length;

    function check(el) {
      var raw = el.value.trim(), v = num(raw);
      el.classList.toggle('err', raw !== '' && (isNaN(v) || v >= 10000000));
    }
    function tally() { $('#c-n').textContent = entered().length + ' of ' + total + ' entered'; }
    Array.prototype.forEach.call(view.querySelectorAll('input[data-count]'), check);
    tally();

    $('#c-rows').addEventListener('input', function (e) {
      if (e.target.dataset.count) { check(e.target); tally(); hint.textContent = ''; $('#c-cancel').textContent = 'Cancel'; delete $('#c-cancel').dataset.armed; }
    });
    $('#c-rows').addEventListener('keydown', function (e) {       /* Enter / arrows walk down the sheet */
      if (!e.target.dataset.count || ['Enter', 'ArrowDown', 'ArrowUp'].indexOf(e.key) === -1) return;
      var all = Array.prototype.slice.call(view.querySelectorAll('input[data-count]'));
      var next = all[all.indexOf(e.target) + (e.key === 'ArrowUp' ? -1 : 1)];
      e.preventDefault(); if (next) { next.focus(); next.select(); }
    });
    $('#c-cancel').addEventListener('click', function () {
      if (entered().length && !this.dataset.armed) { this.dataset.armed = '1'; this.textContent = 'Discard this count?'; return; }
      listView();
    });
    $('#c-file').addEventListener('change', async function (e) {
      var f = e.target.files[0]; e.target.value = ''; if (!f) return;
      hint.textContent = '';
      try { hint.textContent = fillFrom(await readGrid(f)); hint.classList.add('info'); }
      catch (err) { hint.classList.remove('info'); hint.textContent = err.message || String(err); }
      Array.prototype.forEach.call(view.querySelectorAll('input[data-count]'), check); tally();
    });
    $('#c-save').addEventListener('click', async function () {
      var btn = this, date = $('#c-date').value, done = entered();
      hint.classList.remove('info'); hint.textContent = '';
      if (!date) { hint.textContent = 'Pick the inventory date.'; return; }
      if (date > today()) { hint.textContent = 'The inventory date can\'t be in the future.'; return; }
      if (view.querySelector('input[data-count].err')) { hint.textContent = 'Fix the boxes marked in red — numbers only.'; view.querySelector('input[data-count].err').focus(); return; }
      if (!done.length) { hint.textContent = 'Enter at least one count.'; return; }
      btn.disabled = true;
      var r = await core.rpc('save_fert_count', {
        p_date: date, p_note: $('#c-note').value.trim(), p_id: edit ? edit.id : null,
        p_lines: done.map(function (el) { return { id: el.dataset.count, qty: num(el.value) }; })
      });
      if (r.error) { btn.disabled = false; hint.textContent = R.friendly(r.error); return; }
      S.counting = false;
      listView(); window.scrollTo(0, 0);
      await reload('Count saved — ' + done.length + ' item' + (done.length === 1 ? '' : 's') + '.');
    });
  }

  /* Read a count spreadsheet (the old Fertilizer Inventory sheet, or any sheet with
     a product name and its number in the next filled cell) and fill matching boxes. */
  async function readGrid(f) {
    var io = window.RexiusProductsIO;
    if (!io) throw new Error('The spreadsheet reader did not load. Reload the page and try again.');
    if (f.size > 5 * 1024 * 1024) throw new Error('That file is over 5 MB.');
    if (/\.xls$/i.test(f.name)) throw new Error('Old .xls files aren\'t supported. Save as .xlsx or .csv.');
    return /\.xlsx$/i.test(f.name) ? await io.readXlsx(await f.arrayBuffer()) : io.parseDelimited(await f.text());
  }
  function fillFrom(grid) {
    var boxes = {}, filled = 0, loose = [];
    Array.prototype.forEach.call(view.querySelectorAll('input[data-count]'), function (el) {
      var i = byId(el.dataset.count); if (i) boxes[norm(i.name)] = el;
    });
    grid.forEach(function (row) {
      for (var c = 0; c < row.length; c++) {
        var name = String(row[c] == null ? '' : row[c]).trim();
        if (!name || !isNaN(num(name))) continue;
        var next = '';
        for (var k = c + 1; k < row.length && !next; k++) next = String(row[k] == null ? '' : row[k]).trim();
        var v = num(next);
        if (isNaN(v)) continue;
        var el = boxes[norm(name)];
        if (el) { el.value = String(Math.round(v * 100) / 100); filled++; } else loose.push(name);
        c = row.length;
      }
    });
    if (!filled && !loose.length) throw new Error('Couldn\'t find product names with numbers beside them in that file.');
    return 'Filled ' + filled + ' box' + (filled === 1 ? '' : 'es') + ' from the file. Check them, then save.' +
      (loose.length ? ' Not on this list: ' + loose.slice(0, 12).join(', ') + (loose.length > 12 ? ' and ' + (loose.length - 12) + ' more' : '') + '.' : '');
  }

  /* ================= history tab: items down, the last 12 counts across ================= */
  async function historyTab() {
    var seq = ++H.seq;
    if (!H.counts.length) histView.innerHTML = '<p class="muted">Loading…</p>';
    try {
      var res = await Promise.all([core.rpc('fert_history', { n: 12 }), core.rpc('fert_inventory')]);
      if (seq !== H.seq) return;
      var d = must(res[0]) || {};
      H.counts = d.counts || []; H.cells = d.cells || {}; H.items = must(res[1]) || [];
    } catch (err) {
      if (seq !== H.seq) return;
      var m = R.friendly(err), setup = /^SETUP:/.test(m) || (err && (err.code === '42P01' || err.code === 'PGRST205'));
      histView.innerHTML = '<div class="panel notice"><h2>' + (setup ? 'One-time setup needed' : 'Couldn\'t load fertilizer history') + '</h2>' +
        (setup ? '<p class="muted" style="margin:0">Run <code>sql/core_006_fertilizer_history.sql</code> in the Production Supabase SQL editor, then reload this page.</p>'
               : '<p>' + esc(m) + '</p>') + '</div>';
      return;
    }
    var groups = groupsOf(H.items);
    if (H.grp && groups.indexOf(H.grp.slice(1)) === -1) H.grp = '';
    histView.innerHTML =
      '<div class="head"><h1>Fertilizer history</h1><span class="count" id="h-count"></span></div>' +
      '<div class="tools noprint">' +
      '<input type="search" id="h-q" placeholder="Search fertilizer" aria-label="Search fertilizer">' +
      '<select id="h-grp" aria-label="Filter by group"><option value="">All groups</option>' +
      groups.map(function (g) { return '<option value="=' + esc(g) + '">' + esc(grpName(g)) + '</option>'; }).join('') + '</select>' +
      '<label class="chk"><input type="checkbox" id="h-off"> Show inactive</label><span class="sp"></span>' +
      '<span class="muted" style="font-size:.82rem">Grey = not counted that day, carried from the count before</span></div>' +
      '<div class="scroll" id="h-scroll"><table class="hist"><thead><tr><th>Product</th>' +
      (H.counts.length ? H.counts.map(function (c, k) {
        return '<th class="d' + (k === H.counts.length - 1 ? ' new' : '') + '"' + (c.note ? ' title="' + esc(c.note) + '"' : '') + '>' + esc(shortDay(c.count_date)) + '<span class="sub">' + esc(String(c.count_date).slice(0, 4)) + '</span></th>';
      }).join('') : '<th>No counts yet</th>') +
      '</tr></thead><tbody id="h-rows"></tbody></table></div>';
    $('#h-q').value = H.q; $('#h-grp').value = H.grp; $('#h-off').checked = H.showOff;
    $('#h-q').addEventListener('input', function (e) { H.q = e.target.value; histRows(); });
    $('#h-grp').addEventListener('change', function (e) { H.grp = e.target.value; histRows(); });
    $('#h-off').addEventListener('change', function (e) { H.showOff = e.target.checked; histRows(); });
    histRows();
    var sc = $('#h-scroll'); sc.scrollLeft = sc.scrollWidth;          /* newest count is on the right */
  }
  function shortDay(d) {                               /* "Dec 2" */
    var p = String(d).slice(0, 10).split('-');
    return new Date(+p[0], +p[1] - 1, +p[2]).toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
  }
  function histRows() {
    var q = norm(H.q), n = H.counts.length, last = n - 1, cols = Math.max(n, 1) + 1, html = '';
    var list = H.items.filter(function (i) {
      if (!H.showOff && !i.active) return false;
      if (H.grp && (i.grp || '') !== H.grp.slice(1)) return false;
      return !q || norm(i.name + ' ' + i.grp).indexOf(q) !== -1;
    });
    $('#h-count').textContent = list.length + ' items · ' + (n ? 'last ' + n + ' count' + (n === 1 ? '' : 's') : 'no counts yet');
    groupsOf(list).forEach(function (g) {
      html += '<tr class="grp"><th colspan="' + cols + '"><span class="stick">' + esc(grpName(g)) + '</span></th></tr>';
      html += list.filter(function (i) { return (i.grp || '') === g; }).map(function (i) {
        var mine = H.cells[i.id] || {};
        return '<tr class="' + (i.active ? '' : 'off') + '"><td class="name"><b>' + esc(i.name) + '</b>' +
          (i.unit ? ' <span class="muted">' + esc(i.unit) + '</span>' : '') + '</td>' +
          (n ? H.counts.map(function (c, k) {
            var v = mine[c.id];
            return '<td class="v' + (k === last ? ' new' : '') + (v && !v[1] ? ' carry' : '') + '"' +
              (v && !v[1] ? ' title="Not counted on this date — carried from the count before"' : '') + '>' + (v ? esc(qty(v[0])) : '<span class="muted">—</span>') + '</td>';
          }).join('') : '<td></td>') + '</tr>';
      }).join('');
    });
    $('#h-rows').innerHTML = html || '<tr><td class="empty" colspan="' + cols + '">' + (H.items.length ? 'No items match.' : 'No fertilizer items yet.') + '</td></tr>';
  }

  /* ================= count history ================= */
  async function historyDialog() {
    var admin = !!S.me.is_admin;
    var m = openModal('<h2>Count history</h2><div id="h-body"><p class="muted">Loading…</p></div>' +
      '<div class="hint" id="h-hint" role="alert"></div><div class="actions"><span class="sp"></span><button class="btn" id="h-close">Close</button></div>', true);
    $('#h-close', m).addEventListener('click', closeModal);
    var list;
    try { list = must(await core.rpc('fert_count_list')) || []; }
    catch (err) { $('#h-body', m).innerHTML = '<p>' + esc(R.friendly(err)) + '</p>'; return; }
    if (!$('#h-body', m)) return;                    /* closed while loading */
    $('#h-body', m).innerHTML = list.length
      ? '<div class="scroll" style="max-height:56vh;overflow:auto"><table><thead><tr><th>Inventory date</th><th class="n">Items</th><th>Entered by</th><th>Note</th><th></th></tr></thead><tbody>' +
        list.map(function (c) {
          return '<tr><td><b>' + esc(day(c.count_date)) + '</b></td><td class="n mono">' + esc(c.items) + '</td>' +
            '<td>' + esc(c.by_name || '—') + '</td><td class="muted">' + esc(c.note) + '</td><td class="n" style="white-space:nowrap">' +
            (S.can ? '<button class="btn sm" data-fix="' + esc(c.id) + '">Correct</button> ' : '') +
            (admin ? '<button class="btn sm danger" data-del="' + esc(c.id) + '">Delete</button>' : '') + '</td></tr>';
        }).join('') + '</tbody></table></div>'
      : '<p class="muted">No counts have been saved yet.</p>';
    $('#h-body', m).addEventListener('click', async function (e) {
      var fix = e.target.closest('[data-fix]'), del = e.target.closest('[data-del]'), hint = $('#h-hint', m), r;
      if (fix) {
        var c = list.find(function (x) { return x.id === fix.dataset.fix; });
        fix.disabled = true;
        r = await core.from('fert_count_lines').select('item_id,qty').eq('count_id', c.id);
        if (r.error) { fix.disabled = false; hint.textContent = R.friendly(r.error); return; }
        var lines = {}; r.data.forEach(function (l) { lines[l.item_id] = l.qty; });
        closeModal(); countView({ id: c.id, count_date: c.count_date, note: c.note, lines: lines }); window.scrollTo(0, 0);
      } else if (del) {
        if (!del.dataset.armed) {
          Array.prototype.forEach.call(m.querySelectorAll('[data-del]'), function (b) { delete b.dataset.armed; b.textContent = 'Delete'; });
          del.dataset.armed = '1'; del.textContent = 'Confirm delete';
          hint.textContent = 'This removes that count for good. Items go back to the number from their count before it.'; return;
        }
        del.disabled = true;
        r = await core.rpc('delete_fert_count', { p_id: del.dataset.del });
        if (r.error) { del.disabled = false; hint.textContent = R.friendly(r.error); return; }
        closeModal(); await reload('Count deleted.');
      }
    });
  }

  /* ================= one item: details, edit, its past counts ================= */
  function itemDialog(i) {
    var isNew = !i, admin = !!S.me.is_admin;
    i = i || { name: '', grp: S.grp.charAt(0) === '=' ? S.grp.slice(1) : '', unit: '', notes: '', active: true };
    var opts = function (a) { return a.map(function (x) { return '<option value="' + esc(x) + '">'; }).join(''); };
    var m = openModal(
      '<h2>' + (isNew ? 'Add fertilizer item' : S.can ? 'Edit item' : esc(i.name)) + '</h2>' +
      (S.can ? '<form class="form" novalidate>' +
        '<label class="field full"><span>Name</span><input id="i-name" maxlength="160" value="' + esc(i.name) + '"></label>' +
        '<label class="field"><span>Group</span><input id="i-grp" maxlength="60" list="i-grps" value="' + esc(i.grp) + '">' +
        '<datalist id="i-grps">' + opts(groupsOf(S.items.concat({ grp: LAST })).filter(Boolean)) + '</datalist></label>' +
        '<label class="field"><span>Counted in <small>(optional)</small></span><input id="i-unit" maxlength="20" list="i-units" placeholder="bags, totes, lbs…" value="' + esc(i.unit) + '">' +
        '<datalist id="i-units">' + opts(UNITS) + '</datalist></label>' +
        '<label class="field full"><span>Notes</span><textarea id="i-notes" rows="2" maxlength="500">' + esc(i.notes) + '</textarea></label>' +
        '<label class="chk" style="grid-column:1/-1"><input type="checkbox" id="i-active"' + (i.active ? ' checked' : '') + '> Active <span class="muted">— untick to take it off the count sheet</span></label></form>' : '') +
      (isNew ? '' : '<div class="field"><span>Past counts</span><div id="i-hist" class="muted" style="font-weight:400">Loading…</div></div>') +
      '<div class="hint" id="i-hint" role="alert"></div><div class="actions">' +
      (!isNew && admin ? '<button class="btn danger" id="i-del" type="button">Delete</button>' : '') + '<span class="sp"></span>' +
      '<button class="btn" id="i-cancel" type="button">' + (S.can ? 'Cancel' : 'Close') + '</button>' +
      (S.can ? '<button class="btn primary" id="i-save" type="button">Save</button>' : '') + '</div>');
    var hint = $('#i-hint', m);
    $('#i-cancel', m).addEventListener('click', closeModal);
    if (S.can && isNew) $('#i-name', m).focus();

    if (!isNew) core.rpc('fert_item_history', { item: i.id }).then(function (r) {
      var box = $('#i-hist', m); if (!box) return;
      if (r.error) { box.textContent = R.friendly(r.error); return; }
      box.innerHTML = r.data.length
        ? '<div class="scroll" style="max-height:200px;overflow:auto"><table><tbody>' + r.data.map(function (h) {
            return '<tr><td>' + esc(day(h.count_date)) + '</td><td class="n mono">' + esc(qty(h.qty)) + (i.unit ? ' ' + esc(i.unit) : '') +
              '</td><td class="muted">' + esc(h.note) + '</td></tr>';
          }).join('') + '</tbody></table></div>'
        : 'Not counted yet.';
    });
    if (!S.can) return;

    $('#i-save', m).addEventListener('click', async function () {
      var name = $('#i-name', m).value.trim();
      if (!name) { hint.textContent = 'Give the item a name.'; return; }
      var row = { name: name, grp: $('#i-grp', m).value.trim(), unit: $('#i-unit', m).value.trim(),
                  notes: $('#i-notes', m).value.trim(), active: $('#i-active', m).checked };
      this.disabled = true;
      var r = isNew ? await core.from('fert_items').insert(row) : await core.from('fert_items').update(row).eq('id', i.id);
      if (r.error) { this.disabled = false; hint.textContent = r.error.code === '23505' ? 'An item with that name is already on the list.' : R.friendly(r.error); return; }
      closeModal(); await reload(isNew ? 'Item added.' : 'Saved.');
    });
    if (isNew || !admin) return;
    $('#i-del', m).addEventListener('click', async function () {
      if (!this.dataset.armed) { this.dataset.armed = '1'; this.textContent = 'Confirm delete'; hint.textContent = 'This removes the item and all of its past counts for good. Untick "Active" instead to just take it off the sheet.'; return; }
      this.disabled = true;
      var r = await core.from('fert_items').delete().eq('id', i.id);
      if (r.error) { this.disabled = false; hint.textContent = R.friendly(r.error); return; }
      closeModal(); await reload('Deleted.');
    });
  }

  /* ================= who may enter counts (admins only) ================= */
  async function countersDialog() {
    var m = openModal('<h2>Who can enter counts</h2>' +
      '<p class="muted" style="margin:0">Tick the people who count fertilizer. They can enter and correct counts and add or edit items. Everyone else who signs in can look but not change anything.</p>' +
      '<div id="w-body"><p class="muted">Loading…</p></div><div class="hint" id="w-hint" role="alert"></div>' +
      '<div class="actions"><span class="sp"></span><button class="btn" id="w-close">Done</button></div>');
    $('#w-close', m).addEventListener('click', closeModal);
    var people, picked;
    try {
      var res = await Promise.all([core.from('people').select('user_id,email,full_name,is_admin').order('email'),
                                   core.from('fert_counters').select('user_id')]);
      people = must(res[0]); picked = new Set(must(res[1]).map(function (x) { return x.user_id; }));
    } catch (err) { $('#w-body', m).innerHTML = '<p>' + esc(R.friendly(err)) + '</p>'; return; }
    if (!$('#w-body', m)) return;
    $('#w-body', m).innerHTML = '<div class="scroll" style="max-height:50vh;overflow:auto"><table><tbody>' + people.map(function (p) {
      return '<tr><td class="c" style="width:40px"><input type="checkbox" data-uid="' + esc(p.user_id) + '"' +
        (p.is_admin || picked.has(p.user_id) ? ' checked' : '') + (p.is_admin ? ' disabled' : '') +
        ' aria-label="' + esc((p.full_name || p.email) + ' can enter counts') + '"></td><td><b>' + esc(p.full_name || p.email) + '</b>' +
        (p.full_name ? '<span class="sub">' + esc(p.email) + '</span>' : '') + '</td><td class="n">' +
        (p.is_admin ? '<span class="tag">Admin</span>' : '') + '</td></tr>';
    }).join('') + '</tbody></table></div>';
    $('#w-body', m).addEventListener('change', async function (e) {
      var t = e.target; if (!t.dataset.uid) return;
      t.disabled = true; $('#w-hint', m).textContent = '';
      var r = t.checked ? await core.from('fert_counters').insert({ user_id: t.dataset.uid })
                        : await core.from('fert_counters').delete().eq('user_id', t.dataset.uid);
      t.disabled = false;
      if (r.error) { t.checked = !t.checked; $('#w-hint', m).textContent = R.friendly(r.error); }
    });
  }
})();
