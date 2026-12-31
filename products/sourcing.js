/* Rexius Products — Suppliers > Sourcing by ingredient.
   The team goes through the Mix Maker ingredients one line at a time (a line is an ingredient and the
   supplier we buy it from; an ingredient bought from two suppliers is two lines) and answers the same
   questions for each:
     1. Supplier relationship   Why do we buy from this supplier? The supplier (typed or picked; a new name is
                                added as a supplier; its profile opens from here), primary or secondary, the reasons
                                ticked, the story. When Rexius is the supplier the line is made here and says from what.
     2. Purchasing patterns     When and how much do we purchase? Preseason buying, the in-season rhythm, lead time,
                                most common and smallest order, the on-hand levels to reorder at and fill back to.
     3. Pricing                 What does pricing look like? How we receive it, how often, who gets it, delivered or
                                FOB, today's cost with its unit and date, price breaks.
     4. What else               Customs, certifications, testing, freight, anything else, and documents.
   The form opens under the line, one line at a time, and "Save and open the next line" walks down the list.
   The numbers are kept as numbers so a purchase schedule can be worked out from them later; every
   section also has a notes box. The list shows how far each line is, who touched it last and whether
   it has been marked done. "Copy to the supplier's other lines" fills blanks on that supplier's other
   lines with the answers that are about the supplier, not the ingredient.
   Filled in by the people in core.sourcing_editors, plus admins and the inventory team; only they see
   the view. Reads core.ingredient_sourcing_list(), writes core.save_sourcing(), core.set_line_supplier(),
   core.save_ingredient_production() and core.add_sourcing_file() / core.delete_sourcing_file() (private "sourcing" bucket).
   See sql/core_028_sourcing_capture.sql and sql/core_029_sourcing_cost_files.sql. The supplier's own profile stays on the Suppliers view. */
(function () {
  'use strict';
  var R = window.RexiusCore;
  if (!R || R.problem) return;
  var $ = function (s, el) { return (el || document).querySelector(s); };
  var esc = R.esc, core = R.client.schema('core'), view = $('#sourcing');
  var S = { loaded: false, rows: [], sups: [], q: '', sup: '', show: '', open: '', draft: null, first: '', busy: false, spec: {} };
  var SECT = [['bulk', 'Bulk Materials'], ['adds', 'Additives']];
  var TEXT = ['why', 'ordering', 'order_type', 'freight', 'pricing', 'on_hand_notes', 'certificates', 'customs', 'notes', 'order_every_unit', 'order_unit', 'on_hand_unit', 'price_how', 'price_changes', 'price_terms',
    'reasons', 'role', 'preseason', 'preseason_when', 'price_who', 'testing'];
  var NUM = ['order_every', 'lead_days', 'order_qty', 'min_order', 'on_hand_min', 'on_hand_target', 'preseason_qty'];
  /* answers about the supplier, not the ingredient: safe to copy to that supplier's other lines */
  var SHARED = ['why', 'reasons', 'order_type', 'freight', 'price_how', 'price_changes', 'price_terms', 'price_who', 'pricing', 'certificates', 'customs'];
  var REASONS = ['Price', 'Quality', 'Only source', 'Secondary option', 'Certifications', 'Relationship', 'Location or freight', 'Reliable supply'];
  var ROLES = ['Primary supplier', 'Secondary (backup) supplier', 'One of several we split between', 'Only supplier'];
  var PRE = ['buy ahead', 'do not buy ahead', 'sometimes buy ahead'];
  var HOW = ['Email', 'PDF price sheet', 'Phone call', 'Supplier website or portal', 'Contract', 'Sales rep visit', 'Quote on request', 'Other'];
  var CHANGES = ['Every order', 'Monthly', 'Quarterly', 'Twice a year', 'Yearly', 'Contract term', 'No pattern'];
  var TERMS = ['Delivered (freight included)', 'FOB (we pay the freight)', 'We haul it ourselves', 'Varies'];
  /* the questions a line is measured against */
  var PARTS = [['Relationship', function (r) { return !!r.supplier && (!!r.why || !!r.reasons); }],
    ['Purchasing', function (r) { return r.order_every != null || r.order_qty != null || !!r.preseason || !!r.ordering; }],
    ['Pricing', function (r) { return !!r.price_how || r.cost != null || !!r.pricing; }],
    ['What else', function (r) { return !!(r.customs || r.certificates || r.testing || r.freight || r.notes) || (r.files || []).length > 0; }]];
  /* a line that has only been talked through: notes, but none of the numbers a schedule would use */
  function notesOnly(r) { return started(r) && !NUM.concat(['cost']).some(function (f) { return r[f] != null; }); }

  function norm(s) { return String(s == null ? '' : s).toLowerCase().replace(/[™®©]/g, '').replace(/[^a-z0-9]+/g, ' ').trim(); }
  function toast(msg) { var t = document.createElement('div'); t.className = 'toast'; t.setAttribute('role', 'status'); t.textContent = msg; document.body.appendChild(t); setTimeout(function () { t.remove(); }, 3200); }
  function key(r) { return r.ref + '|' + (r.supplier_id || ''); }
  function rowOf(k) { return S.rows.filter(function (r) { return key(r) === k; })[0]; }
  function answered(r) { return PARTS.filter(function (p) { return p[1](r); }).length; }
  function started(r) { return r.cost != null || (r.price_breaks || []).length > 0 || (r.files || []).length > 0 || TEXT.some(function (f) { return f !== 'on_hand_unit' && f !== 'order_unit' && f !== 'order_every_unit' && r[f]; }) || NUM.some(function (f) { return r[f] != null; }); }
  function when(d) { return d ? new Date(d).toLocaleDateString(undefined, { month: 'short', day: 'numeric' }) : ''; }
  function n(v) { return v == null ? '' : String(Number(v)); }

  async function show() {
    if (S.loaded) return;
    S.loaded = true; view.innerHTML = '<p class="muted">Loading…</p>';
    try { await load(); shell(); draw(); }
    catch (err) { S.loaded = false; view.innerHTML = '<div class="panel notice"><h2>Couldn\'t load ingredient sourcing</h2><p>' + esc(R.friendly(err)) + '</p></div>'; }
  }
  async function load() {
    var both = await Promise.all([core.rpc('ingredient_sourcing_list'), core.from('suppliers').select('id,name,active').order('name')]), r = both[0];
    if (r.error) throw r.error;
    S.sups = both[1].error ? [] : (both[1].data || []).filter(function (x) { return x.active; });
    S.rows = (r.data || []).sort(function (a, b) { return a.ingredient.localeCompare(b.ingredient) || a.line.localeCompare(b.line) || a.supplier.localeCompare(b.supplier); });
  }

  function shell() {
    view.innerHTML =
      '<div class="head"><h1>Sourcing by ingredient</h1><span class="count" id="s-count"></span></div>' +
      '<p class="muted" style="margin:0 0 10px">Go through the Mix Maker ingredients one line at a time: the supplier relationship, our purchasing patterns, what pricing looks like, and what else we need to know. ' +
      'Open a line and it expands right there. Each section has one box for typing what is said; the numbers and pick lists are under "Add the specifics" for when you have them. Tick the line done when it is complete. Many ingredients share a supplier, so a filled line can be copied to that supplier\'s other lines.</p>' +
      '<div class="tools"><input type="search" id="s-q" placeholder="Search ingredient or supplier" aria-label="Search ingredient sourcing">' +
      '<select id="s-sup" aria-label="Supplier"></select>' +
      '<select id="s-show" aria-label="Show"><option value="">Every line</option><option value="todo">Not done yet</option><option value="new">Not started</option><option value="part">Started, not done</option><option value="done">Done</option></select>' +
      '<span class="sp"></span><span class="bar" aria-hidden="true" style="height:8px;background:var(--sunken);border-radius:999px;overflow:hidden;flex:0 1 220px;min-width:120px"><i id="s-prog" style="display:block;height:100%;background:var(--accent);width:0"></i></span></div>' +
      SECT.map(function (s) {
        return '<section class="mixsec" id="s-' + s[0] + '"><div class="mixhead"><h2>' + s[1] + '</h2><span class="count" id="s-c-' + s[0] + '"></span></div>' +
          '<div class="scroll"><table><thead><tr><th>Ingredient</th><th>Supplier</th><th>Answered</th><th>Order rhythm</th><th>Keep on hand, cost</th><th>Last changed</th><th></th></tr></thead><tbody id="s-rows-' + s[0] + '"></tbody></table></div></section>';
      }).join('') +
      '<p class="muted" style="margin-top:14px;font-size:.84rem">To change a line\'s supplier, open the line and type the new name in the first box. ' +
      'The supplier\'s contacts and full profile are on the Suppliers view: click a supplier\'s tag.</p>';
    $('#s-q').addEventListener('input', function (e) { S.q = e.target.value; draw(); });
    $('#s-sup').addEventListener('change', function (e) { S.sup = e.target.value; draw(); });
    $('#s-show').addEventListener('change', function (e) { S.show = e.target.value; draw(); });
    view.addEventListener('click', function (e) {
      var b = e.target.closest('[data-open]');
      if (b) { if (S.open === b.dataset.open) close(false); else open(b.dataset.open); return; }
      if (e.target.closest('.srcbox')) onFormClick(e);
    });
    view.addEventListener('toggle', function (e) { if (e.target.dataset && e.target.dataset.spec) S.spec[e.target.dataset.spec] = e.target.open; }, true);   /* which specifics are open survives a redraw */
    view.addEventListener('input', onInput); view.addEventListener('change', function (e) { if (e.target.id === 'sf-files') upload(e.target); else onInput(e); });
    view.addEventListener('keydown', function (e) { if (e.key === 'Enter' && e.target.id === 'sf-madein') { e.preventDefault(); addMade(); } });
    window.addEventListener('beforeunload', function (e) { if (dirty()) { e.preventDefault(); e.returnValue = ''; } });
  }

  function rhythm(r) {
    var bits = [];
    if (r.order_every != null) bits.push('Every ' + n(r.order_every) + ' ' + (r.order_every_unit || 'weeks'));
    if (r.lead_days != null) bits.push(n(r.lead_days) + ' day lead');
    if (r.preseason) bits.push('Preseason: ' + (r.preseason === 'buy ahead' ? 'yes' : r.preseason === 'do not buy ahead' ? 'no' : 'sometimes'));
    return bits.length ? esc(bits.join(' · ')) : r.ordering ? '<span class="muted">In notes</span>' : '<span class="muted">—</span>';
  }
  function costCell(r) { return r.cost != null ? '$' + esc(Number(r.cost).toFixed(4).replace(/(\.\d\d)0+$/, '$1')) + (r.cost_unit ? ' / ' + esc(r.cost_unit) : '') : ''; }
  function keep(r) {
    var u = r.on_hand_unit ? ' ' + r.on_hand_unit : '';
    if (r.on_hand_min != null || r.on_hand_target != null) return esc((r.on_hand_min != null ? 'Reorder at ' + n(r.on_hand_min) + u : '') + (r.on_hand_min != null && r.on_hand_target != null ? ' · ' : '') + (r.on_hand_target != null ? 'up to ' + n(r.on_hand_target) + u : ''));
    return r.on_hand_notes ? '<span class="muted">In notes</span>' : '<span class="muted">—</span>';
  }
  function draw() {
    var q = norm(S.q), done = S.rows.filter(function (r) { return r.done; }).length;
    var sups = {}, lines = {}; S.rows.forEach(function (r) { if (r.supplier) sups[r.supplier] = (sups[r.supplier] || 0) + 1; lines[r.line] = 1; });
    if (S.sup && S.sup !== '-none' && !sups[S.sup]) S.sup = '';
    $('#s-sup').innerHTML = '<option value="">Every supplier</option>' + Object.keys(sups).sort(function (a, b) { return a.localeCompare(b); }).map(function (k) { return '<option value="' + esc(k) + '">' + esc(k) + ' (' + sups[k] + ')</option>'; }).join('') + '<option value="-none">No supplier yet</option>';
    $('#s-sup').value = S.sup;
    var dl = document.getElementById('srcSups') || document.body.appendChild(Object.assign(document.createElement('datalist'), { id: 'srcSups' }));
    dl.innerHTML = S.sups.map(function (x) { return '<option value="' + esc(x.name) + '">'; }).join('');
    var ll = document.getElementById('srcLines') || document.body.appendChild(Object.assign(document.createElement('datalist'), { id: 'srcLines' }));
    ll.innerHTML = Object.keys(lines).sort().map(function (x) { return '<option value="' + esc(x) + '">'; }).join('');
    SECT.forEach(function (s) {
      var mine = S.rows.filter(function (r) { return r.section === s[0]; });
      var list = mine.filter(function (r) {
        if (key(r) === S.open) return true;   /* the line being filled in stays put while you search */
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
        var isOpen = key(r) === S.open;
        return '<tr' + (isOpen ? ' class="srcopen"' : '') + '><td class="name"><b>' + esc(r.line) + '</b>' +
          (norm(r.ingredient) !== norm(r.line) ? '<span class="sub">' + esc(r.ingredient) + '</span>' : '') + (r.counted_in ? '<span class="sub">Counted in ' + esc(r.counted_in) + '</span>' : '') + '</td>' +
          '<td>' + (r.supplier ? (T ? T.tag({ id: r.supplier_id, name: r.supplier }) : esc(r.supplier)) : '<span class="tag bad">No supplier</span>') +
            (isRexius(r.supplier) || r.produced ? '<span class="sub">' + ((r.made_from || []).length ? 'Made from ' + esc(r.made_from.map(function (x) { return x.name; }).join(', ')) : 'Made here; from what is not entered') + '</span>' : '') + '</td>' +
          '<td style="white-space:nowrap">' + (r.done ? '<span class="tag ok">Done</span>' : '<span class="tag' + (a ? ' warn' : '') + '">' + a + ' of ' + PARTS.length + '</span>') +
          (!r.done && miss.length && a ? '<span class="sub" style="white-space:normal">Still needs: ' + esc(miss.join(', ').toLowerCase()) + '</span>' : '') +
          (notesOnly(r) ? '<span class="sub">Notes only, no numbers yet</span>' : '') + '</td>' +
          '<td>' + rhythm(r) + '</td><td>' + keep(r) + (costCell(r) ? '<span class="sub mono">' + costCell(r) + (r.cost_date ? ' · ' + esc(when(r.cost_date + 'T12:00:00')) : '') + '</span>' : '') +
            ((r.files || []).length ? '<span class="sub">' + r.files.length + (r.files.length === 1 ? ' document' : ' documents') + '</span>' : '') + '</td>' +
          '<td>' + (r.updated_by && started(r) || r.done ? esc(r.updated_by || r.done_by || '') + '<span class="sub">' + esc(when(r.updated_at)) + '</span>' : '<span class="muted">—</span>') + '</td>' +
          '<td class="n"><button type="button" class="btn sm' + (started(r) || r.done ? '' : ' primary') + '" data-open="' + esc(key(r)) + '" aria-label="' + esc((started(r) ? 'Open ' : 'Fill in ') + r.line + (r.supplier ? ' from ' + r.supplier : '')) + '">' + (isOpen ? 'Close' : r.done ? 'Open' : started(r) ? 'Continue' : 'Fill in') + '</button></td></tr>' +
          (isOpen && S.draft ? '<tr class="srcform"><td colspan="7">' + formHtml(r, S.draft) + '</td></tr>' : '');
      }).join('') : '<tr><td colspan="7" class="empty">' + (mine.length ? 'Nothing matches.' : 'Nothing on the list yet.') + '</td></tr>';
      $('#s-c-' + s[0]).textContent = mine.filter(function (r) { return r.done; }).length + ' of ' + mine.length + ' done' + (list.length !== mine.length ? ' · showing ' + list.length : '');
    });
    var going = S.rows.filter(function (r) { return !r.done && started(r); }).length;
    $('#s-count').textContent = done + ' of ' + S.rows.length + ' lines done' + (going ? ' · ' + going + ' started' : '');
    $('#s-prog').style.width = (S.rows.length ? Math.round(done / S.rows.length * 100) : 0) + '%';
  }

  /* ---------- the form for one line: it opens under the line, one at a time ---------- */
  function today() { var d = new Date(); return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0'); }
  function isRexius(name) { return /^rexius\b/i.test(String(name || '').trim()); }
  function safeName(nm) { var x = String(nm || 'file').replace(/[^A-Za-z0-9._ -]+/g, '_').replace(/\s+/g, ' ').trim(); if (x.length > 120) { var dot = x.lastIndexOf('.'); x = x.slice(0, 110) + (dot > 0 ? x.slice(dot).slice(0, 10) : ''); } return x || 'file'; }
  /* what the form starts from: the line as saved */
  function draftOf(r) {
    var v = { supplier: r.supplier || '', done: !!r.done, cost_date: r.cost_date || '' };
    TEXT.forEach(function (f) { v[f] = r[f] || ''; }); NUM.concat(['cost']).forEach(function (f) { v[f] = n(r[f]); });
    v.cost_unit = r.cost_unit || r.cost_on_file_unit || r.counted_in || ''; v.cost_note = r.cost_note || '';
    v.on_hand_unit = r.on_hand_unit || r.counted_in || ''; v.order_unit = r.order_unit || r.counted_in || ''; v.order_every_unit = r.order_every_unit || 'weeks';
    v.breaks = (r.price_breaks || []).map(function (x) { return { qty: x.qty == null ? '' : String(x.qty), price: x.price == null ? '' : String(x.price), note: x.note || '' }; });
    v.made = (r.made_from || []).map(function (x) { return { name: x.name || '', inventory_id: x.inventory_id || '', ref: x.ref || null }; });
    return v;
  }
  function open(k) {
    if (S.open && S.open !== k && dirty() && !confirm('Close the line you have open without saving what you typed?')) return;
    var r = rowOf(k); if (!r) return;
    S.open = k; S.draft = draftOf(r); S.first = JSON.stringify(S.draft); S.spec = {}; draw();
    var el = view.querySelector('tr.srcform'); if (el && el.previousElementSibling) el.previousElementSibling.scrollIntoView({ block: 'start', behavior: 'smooth' });
    var w = $('#sf-why'); if (w) w.focus({ preventScroll: true });
  }
  function close(force) { if (!force && dirty() && !confirm('Close without saving what you typed?')) return; S.open = ''; S.draft = null; draw(); }
  function dirty() { return !!(S.open && S.draft && JSON.stringify(S.draft) !== S.first); }
  function sel(id, list, cur, blank) {
    var opts = list.slice(); if (cur && opts.indexOf(cur) === -1) opts.push(cur);
    return '<select id="sf-' + id + '" data-sf="' + id + '"><option value="">' + blank + '</option>' + opts.map(function (o) { return '<option' + (o === cur ? ' selected' : '') + '>' + esc(o) + '</option>'; }).join('') + '</select>';
  }
  function num(id, v, label, w) { return '<input id="sf-' + id + '" data-sf="' + id + '" inputmode="decimal" autocomplete="off" value="' + esc(v) + '" aria-label="' + esc(label) + '" style="width:' + (w || 90) + 'px">'; }
  function txt(id, v, label, w, ph, list) { return '<input id="sf-' + id + '" data-sf="' + id + '" maxlength="' + (id === 'order_type' ? 200 : id === 'supplier' ? 160 : 20) + '" autocomplete="off"' + (list ? ' list="' + list + '"' : '') + ' value="' + esc(v) + '" placeholder="' + esc(ph || '') + '" aria-label="' + esc(label) + '" style="' + w + '">'; }
  function area(id, v, ph, rows) { return '<textarea id="sf-' + id + '" data-sf="' + id + '" rows="' + (rows || 2) + '" maxlength="2000" placeholder="' + esc(ph) + '">' + esc(v || '') + '</textarea>'; }
  function q(nr, title, body) { return '<div class="stage"><span class="num">' + nr + '</span><b>' + title + '</b><div class="srcq">' + body + '</div></div>'; }
  function breaksHtml(v) {
    return v.breaks.map(function (b, i) {
      return '<div class="row"><span>Order at least</span><input data-b="' + i + '" data-bf="qty" inputmode="decimal" value="' + esc(b.qty) + '" aria-label="Quantity for this price" style="width:80px">' +
        '<span>' + esc(v.order_unit || 'units') + ' and the price is $</span><input data-b="' + i + '" data-bf="price" inputmode="decimal" value="' + esc(b.price) + '" aria-label="Price at this quantity" style="width:90px">' +
        '<input data-b="' + i + '" data-bf="note" maxlength="200" value="' + esc(b.note) + '" placeholder="Note (optional)" aria-label="Note for this price break" style="flex:1;min-width:120px">' +
        '<button type="button" class="btn sm" data-brm="' + i + '" aria-label="Remove this price break">Remove</button></div>';
    }).join('') + '<div><button type="button" class="btn sm" id="sf-badd">+ Add a price break</button></div>';
  }
  function madeHtml(v) {
    return '<div class="chips">' + (v.made.length ? v.made.map(function (x, i) { return '<span class="go make">' + esc(x.name || x.inventory_id) + ' <button type="button" class="xbtn" data-mrm="' + i + '" aria-label="' + esc('Remove ' + x.name) + '">&times;</button></span>'; }).join('')
      : '<span class="warntext">What it is made from has not been entered yet.</span>') + '</div>' +
      '<div class="row"><input id="sf-madein" list="srcLines" maxlength="160" autocomplete="off" placeholder="Product it is made from" aria-label="Product it is made from" style="flex:1;min-width:180px"><button type="button" class="btn sm" id="sf-madd">Add</button></div>';
  }
  function filesHtml(r) {
    var fs = r.files || [];
    return (fs.length ? '<div class="chips">' + fs.map(function (f) { return '<span class="go"><button type="button" class="namebtn" data-file="' + esc(f.path) + '" title="Open ' + esc(f.name) + (f.by ? ', added by ' + esc(f.by) : '') + '">' + esc(f.name.length > 34 ? f.name.slice(0, 32) + '…' : f.name) + '</button> <button type="button" class="xbtn" data-frm="' + esc(f.id) + '" aria-label="' + esc('Remove ' + f.name) + '">&times;</button></span>'; }).join('') + '</div>' : '') +
      '<div class="row"><input type="file" id="sf-files" multiple aria-label="Attach documents"><span class="muted" id="sf-fstat" role="status">Price sheets, quotes, emails saved as PDF, certificates, photos… up to 15 MB each. They attach straight away.</span></div>';
  }
  function reasonsHtml(v) {
    var have = String(v.reasons || '').split(',').map(function (x) { return x.trim(); }).filter(Boolean);
    return REASONS.map(function (x) { return '<label class="chk"><input type="checkbox" data-reason="' + esc(x) + '"' + (have.indexOf(x) !== -1 ? ' checked' : '') + '> ' + esc(x) + '</label>'; }).join('');
  }
  function sect(nr, title, ask, body) { return '<div class="stage"><span class="num">' + nr + '</span><b>' + title + '</b><span class="muted" style="font-size:.84rem"> ' + ask + '</span><div class="srcq">' + body + '</div></div>'; }
  function formHtml(r, v) {
    var same = r.supplier ? S.rows.filter(function (x) { return x !== r && x.supplier === r.supplier; }).length : 0;
    var made = isRexius(v.supplier) || r.produced || v.made.length;
    /* each section leads with one large box for what is said; the numbers and pick lists sit underneath, closed until wanted */
    function spec(k, fields, body) {
      var has = fields.some(function (f) { return f === 'breaks' ? v.breaks.length : (v[f] !== '' && v[f] != null && !(f === 'order_every_unit' || f === 'order_unit' || f === 'on_hand_unit' || f === 'cost_unit')); });
      if (S.spec[k] == null) S.spec[k] = !!has;
      return '<details class="spec" data-spec="' + k + '"' + (S.spec[k] ? ' open' : '') + '><summary>' + (has ? 'The specifics' : 'Add the specifics') + ' <span class="muted">(optional)</span></summary><div class="srcq">' + body + '</div></details>';
    }
    return '<div class="srcbox" role="group" aria-label="' + esc('Sourcing for ' + r.line) + '"><div class="srcgrid">' +
      sect(1, 'Supplier relationship', 'Why do we buy from this supplier?',
        '<div class="row"><span>Supplier</span>' + txt('supplier', v.supplier, 'Supplier', 'flex:1;min-width:200px', 'Type or pick the supplier', 'srcSups') +
        (r.supplier_id && norm(v.supplier) === norm(r.supplier) ? '<button type="button" class="btn sm" id="sf-supedit" title="Contacts, address, terms, logistics and the rest of this supplier\'s profile">Edit ' + esc(r.supplier) + '\'s profile</button>' : '') + '</div>' +
        (made ? '<div class="madebox"><b>' + (isRexius(v.supplier) ? 'Rexius is the supplier because we make it here.' : 'This one is made here.') + '</b> It is made from:<div id="sf-made">' + madeHtml(v) + '</div></div>' : '') +
        area('why', v.why, made ? 'Why we make it ourselves, or why we buy what goes into it where we do' : 'Price, a secondary option, certifications, the relationship… type it as it is said', 6) +
        spec('rel', ['role', 'reasons'],
          '<div class="row"><span>For this ingredient they are our</span>' + sel('role', ROLES, v.role, 'Pick one') + '</div>' +
          '<div class="row" id="sf-reasons" style="gap:4px 16px"><span>We buy from them for</span>' + reasonsHtml(v) + '</div>' +
          '<span class="muted" style="font-size:.8rem">To change the supplier, type or pick another name above and save. A name that is not on the list is added as a new supplier.</span>')) +
      sect(2, 'Purchasing patterns', 'When and how much do we purchase?',
        area('ordering', v.ordering, 'Do we buy it preseason, and how much? In season? What is the lead time? What are the minimum or most common order quantities for us?', 6) +
        spec('buy', ['preseason', 'preseason_qty', 'preseason_when', 'order_every', 'lead_days', 'order_qty', 'order_type', 'min_order', 'on_hand_min', 'on_hand_target'],
          '<div class="row"><span>Before the season we</span>' + sel('preseason', PRE, v.preseason, 'Pick one') + '<span>about</span>' + num('preseason_qty', v.preseason_qty, 'Preseason quantity', 80) +
          txt('order_unit', v.order_unit, 'Order unit', 'width:100px', 'unit') + '<span>ordered in</span>' + txt('preseason_when', v.preseason_when, 'When the preseason order is placed', 'width:130px', 'January') + '</div>' +
          '<div class="row"><span>In season we order about every</span>' + num('order_every', v.order_every, 'Order every', 64) +
          '<select id="sf-order_every_unit" data-sf="order_every_unit" aria-label="Days, weeks or months">' + ['weeks', 'days', 'months'].map(function (u) { return '<option' + (v.order_every_unit === u ? ' selected' : '') + '>' + u + '</option>'; }).join('') + '</select>' +
          '<span>and it takes</span>' + num('lead_days', v.lead_days, 'Lead time in days', 64) + '<span>days to arrive.</span></div>' +
          '<div class="row"><span>Our most common order is</span>' + num('order_qty', v.order_qty, 'Most common order quantity', 80) + '<span>' + esc(v.order_unit || 'in that unit') + ', as</span>' +
          txt('order_type', v.order_type, 'Order type', 'flex:1;min-width:150px', 'Full truckload, pallets, bulk…', 'orderTypes') + '</div>' +
          '<div class="row"><span>The smallest order they take is</span>' + num('min_order', v.min_order, 'Smallest order', 80) + '</div>' +
          '<div class="row"><span>Reorder when we are down to</span>' + num('on_hand_min', v.on_hand_min, 'Reorder at', 80) + '<span>and fill back up to</span>' + num('on_hand_target', v.on_hand_target, 'Fill back up to', 80) +
          txt('on_hand_unit', v.on_hand_unit, 'On-hand unit', 'width:100px', 'unit') + '</div>' +
          (v.on_hand_notes ? area('on_hand_notes', v.on_hand_notes, 'On-hand notes') : ''))) +
      sect(3, 'Pricing', 'What does pricing look like?',
        area('pricing', v.pricing, 'How do we receive it? How often does it change? Who gets the pricing?', 6) +
        spec('price', ['price_how', 'price_changes', 'price_who', 'price_terms', 'cost', 'breaks'],
          '<div class="row"><span>We receive it by</span>' + sel('price_how', HOW, v.price_how, 'Pick one') + '<span>and it changes</span>' + sel('price_changes', CHANGES, v.price_changes, 'Pick one') + '</div>' +
          '<div class="row"><span>It goes to</span><input id="sf-price_who" data-sf="price_who" maxlength="200" autocomplete="off" value="' + esc(v.price_who) + '" placeholder="A name, or a shared inbox" aria-label="Who gets the pricing" style="flex:1;min-width:200px">' +
          '<span>and the price is</span>' + sel('price_terms', TERMS, v.price_terms, 'Pick one') + '</div>' +
          '<div class="row"><span>Right now it costs $</span>' + num('cost', v.cost, 'Cost', 100) + '<span>per</span>' + txt('cost_unit', v.cost_unit, 'Cost unit', 'width:110px', 'lb, yd, bag…') +
          '<span>as of</span><input type="date" id="sf-cost_date" data-sf="cost_date" value="' + esc(v.cost_date) + '" max="' + today() + '" aria-label="Date of this cost"></div>' +
          (r.cost_on_file != null ? '<span class="muted" style="font-size:.8rem">Cost on file, which Mix Maker prices from: $' + esc(Number(r.cost_on_file).toFixed(4).replace(/(\.\d\d)0+$/, '$1')) + ' per ' + esc(r.cost_on_file_unit) + '. The cost typed here is kept with this line and does not change it.</span>'
            : '<span class="muted" style="font-size:.8rem">The cost typed here is kept with this line. It does not change the cost Mix Maker prices from.</span>') +
          '<div id="sf-breaks">' + breaksHtml(v) + '</div>' +
          (v.cost_note ? area('cost_note', v.cost_note, 'Cost notes') : ''))) +
      sect(4, 'What else do we need to know?', 'About this product or this supplier.',
        area('notes', v.notes, 'Customs process, certifications, testing, freight, substitutes, known problems…', 6) +
        spec('else', ['customs', 'certificates', 'testing', 'freight'],
          '<label class="field"><span>Customs and international paperwork</span>' + area('customs', v.customs, 'Country it ships from, broker, duties, documents needed') + '</label>' +
          '<label class="field"><span>Certifications</span>' + area('certificates', v.certificates, 'Organic certificate, OMRI, what we need from them and how often it renews') + '</label>' +
          '<label class="field"><span>Testing</span>' + area('testing', v.testing, 'Lab analysis they send or we run, how often, what we check on arrival') + '</label>' +
          '<label class="field"><span>Freight</span>' + area('freight', v.freight, 'Who hauls it. Do we backhaul? Carrier, typical freight cost') + '</label>') +
        '<div class="field"><span>Documents</span><div id="sf-docs">' + filesHtml(r) + '</div></div>') +
      '</div><p class="hint" id="sf-hint" role="alert"></p>' +
      '<div class="actions"><label class="chk"><input type="checkbox" id="sf-done" data-sf="done"' + (v.done ? ' checked' : '') + '> This line is done</label>' +
      (r.done && r.done_by ? '<span class="muted" style="font-size:.8rem">by ' + esc(r.done_by) + ', ' + esc(when(r.done_at)) + '</span>' : '') + '<span class="sp"></span>' +
      (same ? '<button type="button" class="btn" id="sf-copy" title="Also fills the blank answers on this supplier\'s other lines with the answers that are about the supplier: reasons, why, order type, how pricing arrives and who gets it, customs, certifications and freight">Save and copy to ' + esc(r.supplier) + '\'s other ' + same + '</button>' : '') +
      '<button type="button" class="btn" id="sf-cancel">Close</button><button type="button" class="btn" id="sf-save">Save</button><button type="button" class="btn primary" id="sf-next">Save and open the next line</button></div></div>';
  }
  /* typing goes into the draft as it happens, so a redraw (search, filter) never loses it */
  function onInput(e) {
    var t = e.target, v = S.draft; if (!v) return;
    if (t.dataset.reason) { v.reasons = Array.prototype.map.call(view.querySelectorAll('[data-reason]:checked'), function (c) { return c.dataset.reason; }).join(', '); }
    else if (t.dataset.sf) { v[t.dataset.sf] = t.type === 'checkbox' ? t.checked : t.value; if ((t.dataset.sf === 'supplier' || t.dataset.sf === 'order_unit') && e.type === 'change') redrawForm(); }
    else if (t.dataset.bf && v.breaks[+t.dataset.b]) v.breaks[+t.dataset.b][t.dataset.bf] = t.value;
  }
  function redrawForm() { var r = rowOf(S.open), cell = view.querySelector('tr.srcform td'); if (r && cell) cell.innerHTML = formHtml(r, S.draft); }
  function part(id, html) { var el = $('#' + id); if (el) el.innerHTML = html; }
  function addMade() {
    var box = $('#sf-madein'), name = box ? box.value.trim() : ''; if (!name) return;
    var on = S.rows.filter(function (x) { return norm(x.line) === norm(name) && key(x) !== S.open; })[0];
    if (S.draft.made.some(function (x) { return norm(x.name) === norm(name); })) { box.value = ''; return; }
    S.draft.made.push({ name: on ? on.line : name, inventory_id: '', ref: on ? on.ref : null }); part('sf-made', madeHtml(S.draft)); $('#sf-madein').focus();
  }
  async function onFormClick(e) {
    var t = e.target, r = rowOf(S.open); if (!r || !S.draft) return;
    if (t.closest('#sf-badd')) { S.draft.breaks.push({ qty: '', price: '', note: '' }); part('sf-breaks', breaksHtml(S.draft)); var qs = view.querySelectorAll('[data-bf=qty]'); qs[qs.length - 1].focus(); }
    else if (t.closest('[data-brm]')) { S.draft.breaks.splice(+t.closest('[data-brm]').dataset.brm, 1); part('sf-breaks', breaksHtml(S.draft)); }
    else if (t.closest('#sf-madd')) addMade();
    else if (t.closest('[data-mrm]')) { S.draft.made.splice(+t.closest('[data-mrm]').dataset.mrm, 1); part('sf-made', madeHtml(S.draft)); }
    else if (t.closest('[data-file]')) {
      var s = await R.client.storage.from('sourcing').createSignedUrl(t.closest('[data-file]').dataset.file, 600);
      if (s.error || !s.data) toast('Could not open that file.'); else window.open(s.data.signedUrl, '_blank', 'noopener');
    }
    else if (t.closest('[data-frm]')) {
      var id = t.closest('[data-frm]').dataset.frm, res = await core.rpc('delete_sourcing_file', { p_id: id });
      if (res.error) { toast(res.error.code === 'P0001' && res.error.message ? res.error.message : R.friendly(res.error)); return; }
      r.files = (r.files || []).filter(function (f) { return f.id !== id; }); shareFiles(r); part('sf-docs', filesHtml(r)); toast('Removed.');
    }
    else if (t.closest('#sf-supedit')) {
      if (!window.RexiusSuppliers || !window.RexiusSuppliers.edit) { toast('The supplier form did not load. Reload the page.'); return; }
      if ((await window.RexiusSuppliers.edit(r.supplier_id)) !== 'ok') toast('That supplier could not be opened.');
    }
    else if (t.closest('#sf-cancel')) close(false);
    else if (t.closest('#sf-save')) save(false, false);
    else if (t.closest('#sf-next')) save(false, true);
    else if (t.closest('#sf-copy')) save(true, false);
  }
  function shareFiles(r) { S.rows.forEach(function (x) { if (x.ref === r.ref) x.files = r.files; }); }   /* documents belong to the ingredient line, whichever supplier row is open */
  async function upload(input) {
    var r = rowOf(S.open), files = Array.prototype.slice.call(input.files || []), stat = $('#sf-fstat'); if (!r || !files.length) return;
    var big = files.filter(function (f) { return f.size > 15 * 1024 * 1024; })[0];
    if (big) { stat.textContent = big.name + ' is over 15 MB. Attach a smaller copy.'; stat.className = 'warntext'; input.value = ''; return; }
    var ok = 0, bad = '';
    for (var i = 0; i < files.length; i++) {
      stat.textContent = 'Uploading ' + (i + 1) + ' of ' + files.length + '…';
      var name = safeName(files[i].name), path = 'sourcing/' + r.ref.replace(':', '-') + '/' + name;
      var up = await R.client.storage.from('sourcing').upload(path, files[i], { contentType: files[i].type || 'application/octet-stream', upsert: false });
      if (up.error && !/exists|duplicate/i.test(up.error.message || '')) { bad = R.friendly(up.error); continue; }
      var res = await core.rpc('add_sourcing_file', { p_ref: r.ref, p_supplier: r.supplier_id || null, p_path: path, p_name: files[i].name, p_size: files[i].size });
      if (res.error) { bad = R.friendly(res.error); continue; }
      r.files = (r.files || []).filter(function (f) { return f.path !== path; }).concat([{ id: res.data, path: path, name: files[i].name, by: 'you', at: new Date().toISOString() }]); ok++;
    }
    shareFiles(r); part('sf-docs', filesHtml(r));
    toast(ok ? ok + (ok === 1 ? ' document attached.' : ' documents attached.') + (bad ? ' Some were not: ' + bad : '') : 'Not attached: ' + bad);
  }
  function reveal(el) { if (!el) return; var d = el.closest('details'); if (d) { d.open = true; S.spec[d.dataset.spec] = true; } el.focus(); }
  function check(v) {
    var nums = NUM.concat(['cost']);
    for (var i = 0; i < nums.length; i++) {
      var t = v[nums[i]] = String(v[nums[i]] || '').replace(/[$,\s]/g, '');
      if (t !== '' && !/^\d{1,9}(\.\d{1,4})?$/.test(t)) { var el = $('#sf-' + nums[i]); reveal(el); return 'That box takes a number only. Put the rest in the notes underneath.'; }
    }
    if (v.on_hand_min !== '' && v.on_hand_target !== '' && Number(v.on_hand_target) < Number(v.on_hand_min)) { reveal($('#sf-on_hand_target')); return '"Fill back up to" should be more than "reorder when we are down to".'; }
    var breaks = [];
    for (var b = 0; b < v.breaks.length; b++) {
      var x = v.breaks[b], qy = String(x.qty || '').replace(/[,\s]/g, ''), pr = String(x.price || '').replace(/[$,\s]/g, ''), note = String(x.note || '').trim();
      if (qy === '' && pr === '' && !note) continue;
      if ((qy !== '' && !/^\d{1,9}(\.\d{1,4})?$/.test(qy)) || (pr !== '' && !/^\d{1,9}(\.\d{1,4})?$/.test(pr))) return 'A price break needs a number for the quantity and for the price.';
      breaks.push({ qty: qy === '' ? null : Number(qy), price: pr === '' ? null : Number(pr), note: note });
    }
    if (breaks.length > 12) return 'Twelve price breaks at most. Put the rest in the notes.';
    v.price_breaks = breaks.sort(function (a, c) { return (a.qty || 0) - (c.qty || 0); });
    if (!String(v.supplier || '').trim() && rowOf(S.open).supplier) return 'A line keeps a supplier once it has one. Type the supplier\'s name.';
    return '';
  }
  function payload(v) {
    var p = { done: !!v.done, price_breaks: v.price_breaks, cost: v.cost, cost_unit: v.cost === '' ? '' : String(v.cost_unit || '').trim(), cost_date: v.cost === '' ? '' : (v.cost_date || today()), cost_note: String(v.cost_note || '').trim() };
    TEXT.forEach(function (f) { p[f] = String(v[f] || '').trim(); }); NUM.forEach(function (f) { p[f] = v[f]; });
    if (p.order_every === '') p.order_every_unit = '';
    if (p.order_qty === '' && p.min_order === '' && p.preseason_qty === '' && !p.price_breaks.length) p.order_unit = '';
    if (p.on_hand_min === '' && p.on_hand_target === '') p.on_hand_unit = '';
    return p;
  }
  function take(row, p) {
    TEXT.forEach(function (f) { row[f] = p[f]; }); NUM.concat(['cost']).forEach(function (f) { row[f] = p[f] === '' ? null : Number(p[f]); });
    row.cost_unit = p.cost_unit; row.cost_date = p.cost_date || null; row.cost_note = p.cost_note; row.price_breaks = p.price_breaks;
    if (p.done && !row.done) { row.done_by = 'you'; row.done_at = new Date().toISOString(); }
    row.done = !!p.done; row.updated_by = 'you'; row.updated_at = new Date().toISOString(); row.touched = true;
  }
  function bare(x) {   /* a line's saved answers, as the save function takes them */
    var p = { done: !!x.done, price_breaks: x.price_breaks || [], cost: n(x.cost), cost_unit: x.cost_unit || '', cost_date: x.cost_date || '', cost_note: x.cost_note || '' };
    TEXT.forEach(function (f) { p[f] = x[f] || ''; }); NUM.forEach(function (f) { p[f] = n(x[f]); }); return p;
  }
  async function save(andCopy, andNext) {
    var r = rowOf(S.open), v = S.draft, hint = $('#sf-hint'); if (!r || !v || S.busy) return;
    var bad = check(v); hint.textContent = bad; if (bad) return;
    var name = String(v.supplier || '').trim(), swap = name && norm(name) !== norm(r.supplier);
    if (swap && !S.sups.some(function (x) { return norm(x.name) === norm(name); }) && !confirm('"' + name + '" is not on the supplier list. Add it as a new supplier and put it on this line?')) return;
    S.busy = true; hint.className = 'hint info'; hint.textContent = 'Saving…';
    function fail(err) { S.busy = false; hint.className = 'hint'; hint.textContent = 'Not saved: ' + (err.code === 'P0001' && err.message ? err.message : R.friendly(err)); }
    var merged = false;
    if (swap) {
      var sw = await core.rpc('set_line_supplier', { p_ref: r.ref, p_old: r.supplier_id || null, p_name: name });
      if (sw.error) return fail(sw.error);
      merged = S.rows.some(function (x) { return x !== r && x.ref === r.ref && x.supplier_id === sw.data.id; });   /* that supplier already had its own line for this ingredient */
      r.supplier_id = sw.data.id; r.supplier = sw.data.name;
      if (!S.sups.some(function (x) { return x.id === sw.data.id; })) S.sups.push({ id: sw.data.id, name: sw.data.name });
    }
    var p = payload(v), res = await core.rpc('save_sourcing', { p_ref: r.ref, p_supplier: r.supplier_id || null, p: p });
    if (res.error) return fail(res.error);
    take(r, p);
    var was = JSON.stringify((r.made_from || []).map(function (x) { return [x.name, x.ref]; })), now = JSON.stringify(v.made.map(function (x) { return [x.name, x.ref]; })), madeErr = '';
    if (was !== now) {
      var pr = await core.rpc('save_ingredient_production', { p_ref: r.ref, p_inputs: v.made });
      if (pr.error) madeErr = ' What it is made from was not saved: ' + R.friendly(pr.error);
      else S.rows.forEach(function (x) { if (x.ref === r.ref) { x.made_from = v.made.slice(); if (v.made.length) x.produced = true; } });
    }
    var copied = 0, failed = 0;
    if (andCopy) {
      var others = S.rows.filter(function (x) { return x !== r && x.supplier === r.supplier; });
      for (var i = 0; i < others.length; i++) {
        var x = others[i], o = bare(x), changed = false;
        SHARED.forEach(function (f) { if (!o[f] && p[f]) { o[f] = p[f]; changed = true; } });
        if (!changed) continue;
        var rr = await core.rpc('save_sourcing', { p_ref: x.ref, p_supplier: x.supplier_id || null, p: o });
        if (rr.error) failed++; else { take(x, o); copied++; }
      }
    }
    S.busy = false;
    var next = andNext ? nextKey(S.open) : '';
    S.open = ''; S.draft = null;
    if (swap && merged) { try { await load(); } catch (e) { /* the list as it was */ } if (next && !rowOf(next)) next = ''; }
    if (next) open(next); else draw();
    toast((andCopy ? (copied ? 'Saved, and copied to ' + copied + ' other ' + (copied === 1 ? 'line' : 'lines') + '.' : 'Saved. The other lines already had those answers.') + (failed ? ' ' + failed + ' could not be copied.' : '') : 'Saved.') + madeErr + (andNext && !next ? ' That was the last line showing.' : ''));
  }
  /* the next line down the list as it is showing */
  function nextKey(k) { var all = Array.prototype.map.call(view.querySelectorAll('[data-open]'), function (b) { return b.dataset.open; }), i = all.indexOf(k); return i === -1 ? (all[0] || '') : (all[i + 1] || ''); }

  /* a supplier's profile was saved elsewhere: re-read the list (a new name shows), keeping the line being filled in as typed */
  async function refresh() { if (!S.loaded || !$('#s-count')) return; try { await load(); if (S.open && !rowOf(S.open)) { S.open = ''; S.draft = null; } draw(); } catch (e) { /* the list as it was */ } }
  window.RexiusSourcing = { show: show, refresh: refresh };
  /* the tab switcher may have run before this file was read */
  if (location.hash === '#sourcing') setTimeout(function () { if (!view.hidden && !S.loaded) show(); }, 300);
})();
