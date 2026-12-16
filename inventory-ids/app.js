/* Rexius Inventory IDs.
   One job: type the inventory ID for each ingredient Mix Maker can use. The list is the
   Products tool's Mix Maker Ingredients tab, cut down to ingredient, supplier and inventory ID,
   in the same two sections (Bulk Materials, Additives). A box saves itself when you leave it.
   An ingredient that is processed before it can go in a mix also gets its production: what it
   is received as (and that item's inventory ID), then the labor and equipment lines that turn
   it into this ingredient. A line with no production is used as received.
   Who gets this page is ticked on the hub ("Inventory IDs"). The page reads
   core.mix_ingredient_ids() and writes through core.set_inventory_id() and
   core.save_ingredient_production(); it cannot see costs or change anything else.
   The company's inventory item list (core.inventory_items, sql/core_021_inventory_items.sql) backs
   the boxes: typing offers its IDs and names, an ID on the list shows its name underneath, a line
   with no ID shows the closest items to pick from, and "Auto-match" fills the lines whose name
   says the same thing as exactly one item (match.js).
   See sql/core_019_inventory_ids.sql and sql/core_020_ingredient_production.sql. */
(function () {
  'use strict';
  var R = window.RexiusCore, app = document.getElementById('app');
  var $ = function (s, el) { return (el || document).querySelector(s); };
  if (!R || R.problem) { app.innerHTML = '<div class="panel notice"><h2>Couldn\'t start</h2><p>' + (R && R.problem ? R.esc(R.problem) : 'The shared files did not load. Reload the page.') + '</p></div>'; return; }
  var esc = R.esc, core = R.client.schema('core');
  var S = { rows: [], q: '', missing: false, made: false, items: [], byId: {} };
  var M = window.RexiusInvMatch;
  var EQUIP = ['Loader', 'Screen', 'Grinder', 'Excavator', 'Blender', 'Conveyor', 'Trommel', 'Truck'];   /* suggestions; anything can be typed */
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
  function hasProd(r) { var p = r.production; return !!(p && (p.received_name || p.received_inventory_id || (p.steps || []).length)); }

  async function boot() {
    var s = await R.session();
    if (!s) { location.replace(R.safePath((window.REXIUS_CONFIG || {}).hubPath) || '../hub/'); return; }
    R.mountBar({ app: 'Inventory IDs' });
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
    S.rows = (r.data || []).map(function (x) { return Object.assign({}, x, { inventory_id: x.inventory_id || '' }); })
      .sort(function (a, b) { return a.ingredient.localeCompare(b.ingredient) || a.line.localeCompare(b.line) || a.counted_in.localeCompare(b.counted_in); });
  }

  function shell() {
    app.innerHTML =
      '<div class="head"><h1>Inventory IDs</h1><span class="count" id="count"></span></div>' +
      '<p class="muted" style="margin:0 0 10px">Type the inventory ID for each Mix Maker ingredient. A box saves by itself when you move to the next one. Tab or Enter moves down the list. ' +
      'If an ingredient is received as one item and processed into this one, add its production.</p>' +
      '<div class="tools"><input type="search" id="q" placeholder="Search ingredient, supplier or ID" aria-label="Search">' +
      '<label class="chk"><input type="checkbox" id="missing"> Only the ones with no ID yet</label><label class="chk"><input type="checkbox" id="made"> Only processed items</label><span class="sp"></span>' +
      (S.items.length ? '<button type="button" class="btn" id="auto" title="Fill in the lines whose name matches exactly one item on the inventory list">Auto-match</button>' : '') +
      '<span class="bar" aria-hidden="true"><i id="prog"></i></span></div>' +
      '<datalist id="invList">' + S.items.map(function (x) { return '<option value="' + esc(x.id) + '">' + esc(x.descr) + '</option>'; }).join('') + '</datalist>' +
      SECT.map(function (s) {
        return '<section class="sec" id="s-' + s[0] + '"><div class="sechead"><h2>' + s[1] + '</h2><span class="count" id="c-' + s[0] + '"></span></div>' +
          '<div class="scroll"><table><thead><tr><th>Ingredient</th><th>Supplier</th><th>Inventory ID</th><th title="Only for an ingredient that is processed before it goes in a mix">Production</th></tr></thead><tbody id="r-' + s[0] + '"></tbody></table></div></section>';
      }).join('');
    $('#q').addEventListener('input', function (e) { S.q = e.target.value; draw(); });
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

  /* ---------- production: received as -> labor and equipment -> this ingredient ---------- */
  function prodText(r) {
    if (!hasProd(r)) return '';
    var p = r.production;
    return [p.received_name, p.received_inventory_id].concat((p.steps || []).map(function (s) { return s.name; })).join(' ');
  }
  function prodCell(r) {
    var label = esc('production for ' + r.line);
    if (!hasProd(r)) return '<button type="button" class="btn sm ghost" data-prod="' + esc(r.ref) + '" aria-label="Add ' + label + '">+ Add production</button>';
    var p = r.production, steps = p.steps || [];
    return '<div class="flow"><span class="from">' + (p.received_name ? esc(p.received_name) : '<span class="muted">Received item not named</span>') +
      (p.received_inventory_id ? ' <span class="mono">' + esc(p.received_inventory_id) + '</span>' : ' <span class="tag bad">No ID</span>') + '</span>' +
      '<span class="steps">' + (steps.length ? steps.map(function (s) { return '<span class="tag ' + (s.kind === 'labor' ? 'lab' : 'eq') + '">' + esc(s.name) + '</span>'; }).join('') : '<span class="muted">No labor or equipment yet</span>') + '</span></div>' +
      '<button type="button" class="btn sm" data-prod="' + esc(r.ref) + '" aria-label="Edit ' + label + '">Edit</button>';
  }
  function stepRow(s) {
    return '<div class="steprow"><select class="k" aria-label="Kind of line"><option value="equipment"' + (s.kind !== 'labor' ? ' selected' : '') + '>Equipment</option><option value="labor"' + (s.kind === 'labor' ? ' selected' : '') + '>Labor</option></select>' +
      '<input class="nm" maxlength="80" list="equipList" placeholder="Loader, screen, grinder…" value="' + esc(s.name || '') + '" aria-label="Name of this line">' +
      '<button type="button" class="btn sm" data-rm aria-label="Remove this line">Remove</button></div>';
  }
  function prodDialog(row) {
    if (!row) return;
    var p = row.production || {}, had = hasProd(row), known = {};
    EQUIP.forEach(function (n) { known[n.toLowerCase()] = n; });
    S.rows.forEach(function (r) { ((r.production || {}).steps || []).forEach(function (s) { if (s.kind !== 'labor' && !known[s.name.toLowerCase()]) known[s.name.toLowerCase()] = s.name; }); });
    var steps = (p.steps || []).length ? p.steps : [{ kind: 'labor', name: 'Labor' }, { kind: 'equipment', name: '' }];
    var m = openModal('<h2>Production</h2>' +
      '<p class="muted" style="margin:0">Only for an ingredient that is received as one item, processed, and becomes this one. Leave it empty if it is used as received.</p>' +
      '<div class="stage"><span class="num">1</span><b>Received as</b><div class="form">' +
      '<label class="field">What we buy<input id="p-name" maxlength="160" value="' + esc(p.received_name || '') + '" placeholder="Name of the item as it is received"></label>' +
      '<label class="field">Its inventory ID<input id="p-id" class="mono" maxlength="40" autocomplete="off" autocapitalize="characters" spellcheck="false" list="invList" value="' + esc(p.received_inventory_id || '') + '"></label></div></div>' +
      '<div class="stage"><span class="num">2</span><b>Processed with</b><small class="muted"> one line for each: labor, and every piece of equipment</small>' +
      '<div id="p-steps">' + steps.map(stepRow).join('') + '</div>' +
      '<div class="actions"><button type="button" class="btn sm" id="p-eq">+ Equipment</button><button type="button" class="btn sm" id="p-lab">+ Labor</button></div>' +
      '<datalist id="equipList">' + Object.keys(known).sort().map(function (k) { return '<option value="' + esc(known[k]) + '">'; }).join('') + '</datalist></div>' +
      '<div class="stage"><span class="num">3</span><b>Becomes</b><div class="becomes"><b>' + esc(row.line) + '</b>' +
      (row.inventory_id ? '<span class="mono">' + esc(row.inventory_id) + '</span>' : '<span class="tag bad">No inventory ID yet</span>') + '</div></div>' +
      '<p class="hint" id="p-hint"></p>' +
      '<div class="actions">' + (had ? '<button type="button" class="btn danger" id="p-clear">Remove production</button>' : '') + '<span class="sp"></span>' +
      '<button type="button" class="btn" id="p-cancel">Cancel</button><button type="button" class="btn primary" id="p-save">Save</button></div>');
    function add(kind) { $('#p-steps', m).insertAdjacentHTML('beforeend', stepRow({ kind: kind, name: kind === 'labor' ? 'Labor' : '' })); var n = m.querySelectorAll('.steprow .nm'); n[n.length - 1].focus(); }
    $('#p-eq', m).addEventListener('click', function () { add('equipment'); });
    $('#p-lab', m).addEventListener('click', function () { add('labor'); });
    $('#p-steps', m).addEventListener('click', function (e) { if (e.target.closest('[data-rm]')) e.target.closest('.steprow').remove(); });
    $('#p-cancel', m).addEventListener('click', closeModal);
    $('#p-id', m).addEventListener('change', function (e) {   /* an ID from the list names the item */
      var hit = S.byId[e.target.value.trim().toLowerCase()]; if (hit && !$('#p-name', m).value.trim()) $('#p-name', m).value = hit.descr;
    });
    async function send(name, id, list) {
      var hint = $('#p-hint', m); hint.textContent = '';
      var r = await core.rpc('save_ingredient_production', { p_ref: row.ref, p_received_name: name, p_received_id: id, p_steps: list });
      if (r.error) { hint.textContent = 'Not saved: ' + R.friendly(r.error); return; }
      row.production = name || id || list.length ? { received_name: name, received_inventory_id: id, steps: list } : null;
      closeModal(); draw(); toast(row.production ? 'Production saved.' : 'Production removed.');
    }
    $('#p-save', m).addEventListener('click', function () {
      var list = Array.prototype.map.call(m.querySelectorAll('.steprow'), function (el) { return { kind: $('.k', el).value, name: $('.nm', el).value.trim() }; })
        .filter(function (s) { return s.name; });
      var name = $('#p-name', m).value.trim(), id = $('#p-id', m).value.trim();
      /* the starter lines alone, with nothing received, mean nothing was entered */
      if (!name && !id && !had && list.every(function (s) { return s.kind === 'labor' && s.name === 'Labor'; })) { closeModal(); return; }
      if (!name && !id) { $('#p-hint', m).textContent = 'Say what it is received as, or its inventory ID.'; return; }
      if (id && row.inventory_id && id.toLowerCase() === row.inventory_id.toLowerCase()) { $('#p-hint', m).textContent = 'The received item and this ingredient have the same inventory ID. A processed item gets its own ID.'; return; }
      send(name, id, list);
    });
    if (had) $('#p-clear', m).addEventListener('click', function () { send('', '', []); });
    $('#p-name', m).focus();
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
