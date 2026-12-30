/* Rexius Inventory IDs.
   One job: type the inventory ID for each ingredient Mix Maker can use. The list is the
   Products tool's Mix Maker Ingredients tab, cut down to ingredient, supplier and inventory ID,
   in the same two sections (Bulk Materials, Additives). A box saves itself when you leave it.
   A product that is made from other products we receive also gets its production: one line for
   each product that goes into it (name and inventory ID). A line with no production is used as
   received.
   Who gets this page is ticked on the hub ("Inventory IDs"). The page reads
   core.mix_ingredient_ids() and writes through core.set_inventory_id() and
   core.save_ingredient_production(); it cannot see costs or change anything else.
   The company's inventory item list (core.inventory_items, sql/core_021_inventory_items.sql) backs
   the boxes: typing offers its IDs and names, an ID on the list shows its name underneath, a line
   with no ID shows the closest items to pick from, and "Auto-match" fills the lines whose name
   says the same thing as exactly one item (match.js).
   A second tab, Production flow, draws what has been entered under Production as a flow chart
   (flow.js) and keeps itself current: it re-reads the list every half minute while it is showing.
   See sql/core_019_inventory_ids.sql and sql/core_020_ingredient_production.sql, sql/core_022_production_inputs.sql. */
(function () {
  'use strict';
  var R = window.RexiusCore, app = document.getElementById('app');
  var $ = function (s, el) { return (el || document).querySelector(s); };
  if (!R || R.problem) { app.innerHTML = '<div class="panel notice"><h2>Couldn\'t start</h2><p>' + (R && R.problem ? R.esc(R.problem) : 'The shared files did not load. Reload the page.') + '</p></div>'; return; }
  var esc = R.esc, core = R.client.schema('core');
  var S = { rows: [], q: '', missing: false, made: false, items: [], byId: {}, tab: 'list', fq: '', asOf: null };
  var M = window.RexiusInvMatch;
  var modalRoot = document.getElementById('modalRoot');
  var SECT = [['bulk', 'Bulk Materials'], ['adds', 'Additives']];

  function norm(s) { return String(s == null ? '' : s).toLowerCase().replace(/[™®©]/g, '').replace(/[^a-z0-9]+/g, ' ').trim(); }
  function toast(msg) {
    var t = document.createElement('div'); t.className = 'toast'; t.setAttribute('role', 'status'); t.textContent = msg;
    document.body.appendChild(t); setTimeout(function () { t.remove(); }, 3200);
  }

  function openModal(html) {
    modalRoot.innerHTML = '<div class="scrim"><div class="modal" role="dialog" aria-modal="true">' + html + '</div></div>';
    var scrim = $('.scrim', modalRoot);
    scrim.addEventListener('mousedown', function (e) { if (e.target === scrim) closeModal(); });
    document.addEventListener('keydown', escClose);
    return $('.modal', modalRoot);
  }
  function escClose(e) { if (e.key === 'Escape') closeModal(); }
  function closeModal() { modalRoot.innerHTML = ''; document.removeEventListener('keydown', escClose); }
  function hasProd(r) { return !!(r.production && (r.production.inputs || []).length); }

  async function boot() {
    var s = await R.session();
    if (!s) { location.replace(R.safePath((window.REXIUS_CONFIG || {}).hubPath) || '../hub/'); return; }
    /* shown inside the Products tool (Ingredients > Inventory IDs, Production): Products has the bar and the tabs */
    var embed = /[?&]embed=1/.test(location.search);
    if (embed) document.documentElement.classList.add('embed'); else R.mountBar({ app: 'Inventory IDs' });
    try {
      var ok = await core.rpc('can_edit_inventory_ids');
      if (ok.error) throw ok.error;
      if (ok.data !== true) { app.innerHTML = '<div class="panel notice"><h2>Not set up for you yet</h2><p>Ask an admin to tick "Inventory IDs" next to your name on the hub.</p></div>'; return; }
      await load(); shell(); draw();
    } catch (err) {
      var setup = err && (err.code === 'PGRST202' || err.code === '42883');
      app.innerHTML = '<div class="panel notice"><h2>' + (setup ? 'One-time setup needed' : 'Couldn\'t load the list') + '</h2><p>' +
        (setup ? 'Run <code>sql/core_019_inventory_ids.sql</code> in the Production Supabase SQL editor, then reload this page.' : esc(R.friendly(err))) + '</p></div>';
    }
  }
  async function load() {
    var r = await core.rpc('mix_ingredient_ids');
    if (r.error) throw r.error;
    var it = await core.from('inventory_items').select('invt_id,descr').order('invt_id');
    S.items = it.error ? [] : (it.data || []).map(function (x) { return { id: x.invt_id, descr: x.descr }; });   /* no list yet: the page still works, without suggestions */
    S.byId = {}; S.items.forEach(function (x) { S.byId[x.id.toLowerCase()] = x; });
    S.asOf = new Date();
    S.rows = (r.data || []).map(function (x) { return Object.assign({}, x, { inventory_id: x.inventory_id || '' }); })
      .sort(function (a, b) { return a.ingredient.localeCompare(b.ingredient) || a.line.localeCompare(b.line) || a.counted_in.localeCompare(b.counted_in); });
  }

  function shell() {
    app.innerHTML =
      '<nav class="tabs" aria-label="Sections"><a href="#list" aria-current="page">Inventory IDs</a><a href="#flow">Production flow</a></nav>' +
      '<div id="v-flow" hidden><div class="head"><h1>Production flow</h1><span class="count" id="f-count"></span></div>' +
      '<p class="muted" style="margin:0 0 10px">What we receive, on the left, and what it is made into, on the right. Point at a box to follow its flow. Click a finished product to change what it is made from.</p>' +
      '<div class="tools"><input type="search" id="f-q" placeholder="Search product or ID" aria-label="Search the production flow">' +
      '<span class="legend"><span class="key raw"></span>Received<span class="key mid"></span>Made, then used again<span class="key out"></span>Finished</span><span class="sp"></span>' +
      '<span class="muted" id="f-asof" style="font-size:.8rem"></span><button type="button" class="btn sm" id="f-refresh">Refresh</button></div>' +
      '<div id="f-chart"></div></div>' +
      '<div id="v-list"><div class="head"><h1>Inventory IDs</h1><span class="count" id="count"></span></div>' +
      '<p class="muted" style="margin:0 0 10px">Type the inventory ID for each Mix Maker ingredient. A box saves by itself when you move to the next one. Tab or Enter moves down the list. ' +
      'If a product is made from other products we receive, add its production.</p>' +
      '<div class="tools"><input type="search" id="q" placeholder="Search ingredient, supplier or ID" aria-label="Search">' +
      '<label class="chk"><input type="checkbox" id="missing"> Only the ones with no ID yet</label><label class="chk"><input type="checkbox" id="made"> Only the ones with production</label><span class="sp"></span>' +
      (S.items.length ? '<button type="button" class="btn" id="auto" title="Fill in the lines whose name matches exactly one item on the inventory list">Auto-match</button>' : '') +
      '<span class="bar" aria-hidden="true"><i id="prog"></i></span></div>' +
      '<datalist id="invList">' + S.items.map(function (x) { return '<option value="' + esc(x.id) + '">' + esc(x.descr) + '</option>'; }).join('') + '</datalist>' +
      SECT.map(function (s) {
        return '<section class="sec" id="s-' + s[0] + '"><div class="sechead"><h2>' + s[1] + '</h2><span class="count" id="c-' + s[0] + '"></span></div>' +
          '<div class="scroll"><table><thead><tr><th>Ingredient</th><th>Supplier</th><th>Inventory ID</th><th title="Only for a product that is made from other products">Production</th></tr></thead><tbody id="r-' + s[0] + '"></tbody></table></div></section>';
      }).join('') + '</div>';
    $('#q').addEventListener('input', function (e) { S.q = e.target.value; draw(); });
    $('#f-q').addEventListener('input', function (e) { S.fq = e.target.value; flow(); });
    $('#f-refresh').addEventListener('click', function () { refresh(true); });
    window.addEventListener('hashchange', tab); tab();
    /* live: the flow re-reads itself while it is the tab showing and nothing is being edited */
    setInterval(function () { if (S.tab === 'flow' && !document.hidden && !modalRoot.firstChild) refresh(false); }, 30000);
    document.addEventListener('visibilitychange', function () { if (S.tab === 'flow' && !document.hidden && !modalRoot.firstChild) refresh(false); });
    $('#missing').addEventListener('change', function (e) { S.missing = e.target.checked; draw(); });
    $('#made').addEventListener('change', function (e) { S.made = e.target.checked; draw(); });
    if ($('#auto')) $('#auto').addEventListener('click', autoMatch);
    app.addEventListener('click', function (e) {
      var u = e.target.closest('[data-use]'); if (!u) return;
      var box = app.querySelector('.idin[data-ref="' + u.dataset.ref + '"]'); if (box) { box.value = u.dataset.use; save(box); }
    });
    app.addEventListener('click', function (e) { var b = e.target.closest('[data-prod]'); if (b) prodDialog(S.rows.filter(function (r) { return r.ref === b.dataset.prod; })[0]); });
    app.addEventListener('change', function (e) { if (e.target.matches('.idin')) save(e.target); });
    app.addEventListener('keydown', function (e) {
      if (e.key !== 'Enter' || !e.target.matches('.idin')) return;
      e.preventDefault();
      var all = Array.prototype.slice.call(app.querySelectorAll('.idin')), next = all[all.indexOf(e.target) + 1];
      if (next) { next.focus(); next.select(); } else e.target.blur();
    });
  }

  /* Under a box: the item's name when the ID is on the inventory list; the closest items when the box is empty. */
  function ideas(r) { return r.inventory_id || !S.items.length || !M ? [] : (r.ideas || (r.ideas = M.suggest(r.line, S.items, 2))); }
  function under(r) {
    if (!S.items.length) return '';
    if (r.inventory_id) {
      var hit = S.byId[r.inventory_id.toLowerCase()];
      return hit ? '<span class="sub">' + esc(hit.descr) + '</span>' : '<span class="sub warntext">Not on the inventory list</span>';
    }
    return ideas(r).map(function (x) {
      return '<button type="button" class="pick" data-ref="' + esc(r.ref) + '" data-use="' + esc(x.id) + '" title="Use this inventory item"><span class="mono">' + esc(x.id) + '</span> ' + esc(x.descr) + '</button>';
    }).join('');
  }
  async function autoMatch() {
    var todo = S.rows.filter(function (r) { var s = ideas(r); return s.length && s[0].sure; });
    if (!todo.length) { toast('Nothing left that matches by name. Pick from the suggestions under each box.'); return; }
    if (!confirm('Fill in ' + todo.length + ' ' + (todo.length === 1 ? 'line' : 'lines') + ' whose name matches one inventory item exactly?\n\n' +
        todo.slice(0, 12).map(function (r) { return r.line + '  →  ' + r.ideas[0].id + ' ' + r.ideas[0].descr; }).join('\n') + (todo.length > 12 ? '\n…and ' + (todo.length - 12) + ' more' : ''))) return;
    var ok = 0;
    for (var i = 0; i < todo.length; i++) {
      var r = await core.rpc('set_inventory_id', { p_ref: todo[i].ref, p_value: todo[i].ideas[0].id });
      if (!r.error) { todo[i].inventory_id = todo[i].ideas[0].id; todo[i].justSaved = true; ok++; }
    }
    draw(); toast(ok + ' filled in.' + (ok < todo.length ? ' ' + (todo.length - ok) + ' could not be saved.' : ''));
  }

  /* ---------- tabs, and the Production flow ---------- */
  function tab() {
    S.tab = location.hash === '#flow' ? 'flow' : 'list';
    $('#v-list').hidden = S.tab !== 'list'; $('#v-flow').hidden = S.tab !== 'flow';
    Array.prototype.forEach.call(app.querySelectorAll('nav.tabs a'), function (a) {
      if (a.getAttribute('href') === '#' + S.tab) a.setAttribute('aria-current', 'page'); else a.removeAttribute('aria-current');
    });
    if (S.tab === 'flow') refresh(false); else draw();
  }
  function flow() {
    if (!window.RexiusFlow) return;
    var n = window.RexiusFlow.draw($('#f-chart'), S.rows, { byId: S.byId, q: S.fq, onEdit: prodDialog });
    $('#f-count').textContent = n.outs + (n.outs === 1 ? ' finished product' : ' finished products') + ' made from ' + n.raws + ' received';
    if (S.asOf) $('#f-asof').textContent = 'Live · updated ' + S.asOf.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
  }
  var busy = false;
  async function refresh(loud) {
    if (busy) return; busy = true;
    try { await load(); flow(); if (loud) toast('Up to date.'); }
    catch (err) { flow(); if (loud) toast('Couldn\'t refresh: ' + R.friendly(err)); }
    busy = false;
  }

  /* IDs typed on more than one line: worth a second look, not blocked. */
  function dups() {
    var seen = {};
    S.rows.forEach(function (r) { var k = r.inventory_id.trim().toLowerCase(); if (k) (seen[k] = seen[k] || []).push(r); });
    return seen;
  }
  function draw() {
    var q = norm(S.q), seen = dups(), done = 0;
    S.rows.forEach(function (r) { if (r.inventory_id) done++; });
    SECT.forEach(function (s) {
      var mine = S.rows.filter(function (r) { return r.section === s[0]; }), fam = {}, order = [];
      mine.forEach(function (r) { var k = norm(r.ingredient); if (!fam[k]) { fam[k] = []; order.push(k); } fam[k].push(r); });
      var html = '', shown = 0, got = mine.filter(function (r) { return r.inventory_id; }).length;
      order.forEach(function (k) {
        var g = fam[k], nameHit = q && norm(g[0].ingredient).indexOf(q) !== -1;
        var ls = g.filter(function (r) {
          if (S.missing && r.inventory_id && !r.justSaved) return false;
          if (S.made && !hasProd(r)) return false;
          return !q || nameHit || norm(r.line + ' ' + r.supplier + ' ' + r.inventory_id + ' ' + prodText(r)).indexOf(q) !== -1;
        });
        if (!ls.length) return;
        shown += ls.length;
        if (g.length > 1) html += '<tr class="parent"><td class="name"><b>' + esc(g[0].ingredient) + '</b><span class="sub">' + g.length + ' lines, each with its own ID</span></td><td></td><td></td><td></td></tr>';
        html += ls.map(function (r) {
          var twins = (seen[r.inventory_id.trim().toLowerCase()] || []).filter(function (x) { return x !== r; });
          var same = g.some(function (x) { return x !== r && x.line === r.line; });
          var label = g.length > 1 ? r.line + (same && r.counted_in ? ' | ' + r.counted_in : '') : r.ingredient;
          return '<tr' + (g.length > 1 ? ' class="subrow"' : '') + '><td class="name"><b>' + esc(label) + '</b>' +
            (g.length === 1 && norm(r.line) !== norm(r.ingredient) ? '<span class="sub">' + esc(r.line) + '</span>' : '') + '</td>' +
            '<td>' + (r.supplier ? esc(r.supplier) : '<span class="muted">—</span>') + '</td>' +
            '<td class="id"><input class="idin' + (twins.length ? ' dup' : '') + '" maxlength="40" autocomplete="off" autocapitalize="characters" spellcheck="false" list="invList" data-ref="' + esc(r.ref) + '" value="' + esc(r.inventory_id) +
            '" aria-label="' + esc('Inventory ID for ' + r.line) + '">' +
            under(r) + (twins.length ? '<span class="dupnote">Same ID as ' + esc(twins[0].line) + (twins.length > 1 ? ' and ' + (twins.length - 1) + ' more' : '') + '</span>' : '') + '</td>' +
            '<td class="prod">' + prodCell(r) + '</td></tr>';
        }).join('');
      });
      $('#r-' + s[0]).innerHTML = html || '<tr><td colspan="4" class="empty">' + (mine.length ? (S.missing && !q ? 'Every line here has an ID.' : 'Nothing matches.') : 'Nothing on the list yet.') + '</td></tr>';
      $('#c-' + s[0]).textContent = got + ' of ' + mine.length + ' entered' + (shown !== mine.length ? ' · showing ' + shown : '');
    });
    $('#count').textContent = done + ' of ' + S.rows.length + ' entered';
    $('#prog').style.width = (S.rows.length ? Math.round(done / S.rows.length * 100) : 0) + '%';
  }

  /* ---------- production: one or more products -> this finished product ---------- */
  function inputsOf(r) { return (r.production && r.production.inputs) || []; }
  function prodText(r) { return inputsOf(r).map(function (i) { return i.name + ' ' + i.inventory_id; }).join(' '); }
  function prodCell(r) {
    var label = esc('production for ' + r.line), ins = inputsOf(r);
    if (!ins.length) return '<button type="button" class="btn sm ghost" data-prod="' + esc(r.ref) + '" aria-label="Add ' + label + '">+ Add production</button>';
    return '<div class="flow"><span class="muted from">Made from</span>' + ins.map(function (i) {
      var hit = i.inventory_id && S.byId[i.inventory_id.toLowerCase()];
      return '<span class="from">' + (i.inventory_id ? '<span class="mono">' + esc(i.inventory_id) + '</span> ' : '') + esc(i.name || (hit ? hit.descr : '')) +
        (i.inventory_id ? '' : ' <span class="tag bad">No ID</span>') + '</span>';
    }).join('') + '</div><button type="button" class="btn sm" data-prod="' + esc(r.ref) + '" aria-label="Edit ' + label + '">Edit</button>';
  }
  function inputRow(i) {
    return '<div class="steprow"><input class="iid mono" maxlength="40" list="invList" autocomplete="off" autocapitalize="characters" spellcheck="false" placeholder="Inventory ID" value="' + esc(i.inventory_id || '') + '" aria-label="Inventory ID of this product">' +
      '<input class="nm" maxlength="160" placeholder="Product name" value="' + esc(i.name || '') + '" aria-label="Name of this product">' +
      '<button type="button" class="btn sm" data-rm aria-label="Remove this product">Remove</button></div>';
  }
  function prodDialog(row) {
    if (!row) return;
    var ins = inputsOf(row), had = ins.length > 0;
    var m = openModal('<h2>Production</h2>' +
      '<p class="muted" style="margin:0">Only for a product that is made from other products we receive. Leave it empty if it is used as received.</p>' +
      '<div class="stage"><span class="num">1</span><b>Made from</b><small class="muted"> one line for each product that goes into it</small>' +
      '<div id="p-ins">' + (had ? ins : [{}]).map(inputRow).join('') + '</div>' +
      '<div class="actions"><button type="button" class="btn sm" id="p-add">+ Add product</button></div></div>' +
      '<div class="stage"><span class="num">2</span><b>Becomes</b><div class="becomes"><b>' + esc(row.line) + '</b>' +
      (row.inventory_id ? '<span class="mono">' + esc(row.inventory_id) + '</span>' : '<span class="tag bad">No inventory ID yet</span>') + '</div></div>' +
      '<p class="hint" id="p-hint"></p>' +
      '<div class="actions">' + (had ? '<button type="button" class="btn danger" id="p-clear">Remove production</button>' : '') + '<span class="sp"></span>' +
      '<button type="button" class="btn" id="p-cancel">Cancel</button><button type="button" class="btn primary" id="p-save">Save</button></div>');
    $('#p-add', m).addEventListener('click', function () { $('#p-ins', m).insertAdjacentHTML('beforeend', inputRow({})); var n = m.querySelectorAll('.steprow .iid'); n[n.length - 1].focus(); });
    $('#p-ins', m).addEventListener('click', function (e) { if (e.target.closest('[data-rm]')) e.target.closest('.steprow').remove(); });
    $('#p-ins', m).addEventListener('change', function (e) {   /* an ID from the inventory list names the product */
      if (!e.target.matches('.iid')) return;
      var hit = S.byId[e.target.value.trim().toLowerCase()], nm = $('.nm', e.target.closest('.steprow'));
      if (hit && !nm.value.trim()) nm.value = hit.descr;
    });
    $('#p-cancel', m).addEventListener('click', closeModal);
    async function send(list) {
      var hint = $('#p-hint', m); hint.textContent = '';
      var r = await core.rpc('save_ingredient_production', { p_ref: row.ref, p_inputs: list });
      if (r.error) { hint.textContent = 'Not saved: ' + R.friendly(r.error); return; }
      row.production = list.length ? { inputs: list } : null;
      closeModal(); draw(); if (S.tab === 'flow') flow(); toast(list.length ? 'Production saved.' : 'Production removed.');
    }
    $('#p-save', m).addEventListener('click', function () {
      var list = Array.prototype.map.call(m.querySelectorAll('.steprow'), function (el) { return { name: $('.nm', el).value.trim(), inventory_id: $('.iid', el).value.trim() }; })
        .filter(function (i) { return i.name || i.inventory_id; });
      if (!list.length) { if (had) send([]); else closeModal(); return; }
      /* an input may carry the same inventory ID as the finished product: some items keep their ID through processing */
      var seen = {}, twice = false;
      list.forEach(function (i) { var k = i.inventory_id.toLowerCase(); if (k) { if (seen[k]) twice = true; seen[k] = 1; } });
      if (twice) { $('#p-hint', m).textContent = 'The same inventory ID is listed twice.'; return; }
      send(list);
    });
    if (had) $('#p-clear', m).addEventListener('click', function () { send([]); });
    var first = m.querySelector('.steprow .iid'); if (first) first.focus();
  }

  async function save(box) {
    var row = S.rows.filter(function (r) { return r.ref === box.dataset.ref; })[0]; if (!row) return;
    var v = box.value.trim(); if (v === row.inventory_id) { box.value = v; return; }
    box.classList.remove('saved', 'err');
    var r = await core.rpc('set_inventory_id', { p_ref: row.ref, p_value: v });
    if (r.error) { box.classList.add('err'); toast('Not saved: ' + R.friendly(r.error)); return; }
    row.inventory_id = r.data == null ? v : r.data; row.justSaved = true;   /* stays on screen under "only the ones with no ID" until the next search */
    /* redraw for the counts and duplicate notes, without losing the box being typed in next */
    var at = document.activeElement && document.activeElement.dataset ? document.activeElement.dataset.ref : null, sel = at && document.activeElement.selectionStart;
    draw();
    var done = app.querySelector('.idin[data-ref="' + row.ref + '"]'); if (done) { done.classList.add('saved'); setTimeout(function () { done.classList.remove('saved'); }, 1500); }
    if (at) { var again = app.querySelector('.idin[data-ref="' + at + '"]'); if (again) { again.focus(); try { again.setSelectionRange(sel, sel); } catch (e) { /* not a text box */ } } }
  }
  window.addEventListener('beforeunload', function () { var a = document.activeElement; if (a && a.matches && a.matches('.idin')) a.blur(); });

  boot();
})();
