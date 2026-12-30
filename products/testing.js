/* Rexius Products — Testing.
   A log of product tests: what was tested, when, what kind of test, who ran it (a lab or one of us),
   the results as numbers typed in, a summary, and the reports attached in whatever form they came
   (PDF, spreadsheet, photo, Word file…). Everyone signed in can read it; people who see costs (the
   inventory team and Mix Maker users) can record a test. A test is changed or removed by the person
   who entered it, or an admin.
   Reads core.product_tests_list(), writes core.save_product_test() / core.delete_product_test().
   Files go to the private "tests" bucket under tests/<test id>/. See sql/core_025_products_cleanup.sql. */
(function () {
  'use strict';
  var R = window.RexiusCore;
  if (!R || R.problem) return;
  var $ = function (s, el) { return (el || document).querySelector(s); };
  var esc = R.esc, core = R.client.schema('core'), view = $('#testing');
  var BUCKET = 'tests', MAX = 15 * 1024 * 1024;
  var KINDS = ['Lab analysis', 'Compost test (STA)', 'pH and EC', 'Nutrients (N-P-K)', 'Particle size / screen', 'Moisture', 'Bulk density / weight', 'Germination / bioassay', 'Contaminants', 'Other'];
  var S = { loaded: false, rows: [], subjects: [], can: false, admin: false, q: '', kind: '', form: null, busy: false, armed: '' };

  function must(r) { if (r.error) throw r.error; return r.data; }
  function soft(r) { return r && !r.error && r.data ? r.data : []; }
  function friendly(err) { return err && err.code === 'P0001' && err.message ? err.message : R.friendly(err); }
  function today() { var d = new Date(); return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0'); }
  function day(d) { var p = String(d || '').split('-'); if (p.length < 3) return ''; return new Date(+p[0], +p[1] - 1, +p[2]).toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' }); }
  function toast(msg) { var t = document.createElement('div'); t.className = 'toast'; t.setAttribute('role', 'status'); t.textContent = msg; document.body.appendChild(t); setTimeout(function () { t.remove(); }, 3600); }
  function uuid() {
    if (window.crypto && crypto.randomUUID) return crypto.randomUUID();
    return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, function (c) { var r = Math.random() * 16 | 0; return (c === 'x' ? r : (r & 3 | 8)).toString(16); });
  }
  /* a file name the storage rule takes: letters, digits, dot, dash, underscore, space */
  function safeName(n) { var s = String(n || 'file').replace(/[^A-Za-z0-9._ -]+/g, '_').replace(/\s+/g, ' ').trim(); if (s.length > 120) { var dot = s.lastIndexOf('.'); s = s.slice(0, 110) + (dot > 0 ? s.slice(dot).slice(0, 10) : ''); } return s || 'file'; }

  async function show() {
    if (S.loaded) return;
    S.loaded = true; view.innerHTML = '<p class="muted">Loading…</p>';
    try { await load(); shell(); draw(); }
    catch (err) { S.loaded = false; view.innerHTML = '<div class="panel notice"><h2>Couldn\'t load the tests</h2><p>' + esc(friendly(err)) + '</p></div>'; }
  }
  async function load() {
    var res = await Promise.all([
      core.rpc('product_tests_list'), core.rpc('can_test'), core.rpc('is_admin'),
      core.from('products').select('id,name,active').order('name'),
      core.from('fert_items').select('id,name,active').order('name'),
      R.client.schema('mixmaker').from('mixes').select('id,name,status')
    ]);
    S.rows = must(res[0]) || [];
    S.can = !res[1].error && res[1].data === true; S.admin = !res[2].error && res[2].data === true;
    var seen = {}, subj = [];
    function add(ref, name) { var k = name.toLowerCase(); if (!name || seen[k]) return; seen[k] = 1; subj.push({ ref: ref, name: name }); }
    soft(res[3]).forEach(function (p) { if (p.active) add('p:' + p.id, p.name); });
    soft(res[5]).forEach(function (m) { if (m.status !== 'archived') add('m:' + m.id, m.name); });
    soft(res[4]).forEach(function (f) { if (f.active) add('f:' + f.id, f.name); });
    S.subjects = subj.sort(function (a, b) { return a.name.localeCompare(b.name); });
  }
  function shell() {
    view.innerHTML =
      '<div class="head"><h1>Testing</h1><span class="count" id="t-count"></span></div>' +
      '<p class="muted" style="margin:0 0 10px">Test results for products, ingredients and mixes, with the reports attached.</p>' +
      '<div class="tools"><input type="search" id="t-q" placeholder="Search product, lab or result" aria-label="Search tests">' +
      '<select id="t-kind" aria-label="Kind of test"><option value="">Every kind of test</option></select><span class="sp"></span>' +
      (S.can ? '<button class="btn primary" id="t-new">Record a test</button>' : '') + '</div>' +
      '<div id="t-form"></div><div id="t-list"></div>';
    $('#t-q').addEventListener('input', function (e) { S.q = e.target.value; draw(); });
    $('#t-kind').addEventListener('change', function (e) { S.kind = e.target.value; draw(); });
    if (S.can) $('#t-new').addEventListener('click', function () { openForm(null); });
    $('#t-list').addEventListener('click', onList);
  }

  /* ---------- the form ---------- */
  function openForm(t) {
    S.form = { id: t ? t.id : uuid(), isNew: !t, kept: t ? (t.files || []).length : 0 };
    var res = (t && t.results && t.results.length ? t.results : []).concat([{}, {}, {}]).slice(0, Math.max(4, (t && t.results ? t.results.length : 0) + 1));
    $('#t-form').innerHTML = '<div class="panel" style="margin-bottom:14px"><h2 style="margin:0 0 10px">' + (t ? 'Change this test' : 'Record a test') + '</h2>' +
      '<div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(200px,1fr));gap:12px 14px">' +
      '<label class="field" style="grid-column:span 2"><span>What was tested</span><input id="tf-subject" list="tf-subjects" autocomplete="off" maxlength="200" placeholder="Product, ingredient or mix" value="' + esc(t ? t.subject : '') + '">' +
      '<datalist id="tf-subjects">' + S.subjects.map(function (s) { return '<option value="' + esc(s.name) + '">'; }).join('') + '</datalist></label>' +
      '<label class="field"><span>Date of the test</span><input type="date" id="tf-date" max="' + today() + '" value="' + esc(t ? t.tested_on : today()) + '"></label>' +
      '<label class="field"><span>Kind of test</span><input id="tf-kind" list="tf-kinds" autocomplete="off" maxlength="80" value="' + esc(t ? t.kind : '') + '"><datalist id="tf-kinds">' + KINDS.map(function (k) { return '<option value="' + esc(k) + '">'; }).join('') + '</datalist></label>' +
      '<label class="field"><span>Lab or person <small>(optional)</small></span><input id="tf-by" maxlength="120" autocomplete="off" value="' + esc(t ? t.tested_by : '') + '"></label>' +
      '<div class="field full"><span>Results <small>(optional: one line per number, such as pH · 6.8, or Moisture · 42 · %)</small></span><div id="tf-results">' + res.map(resRow).join('') + '</div>' +
      '<div><button type="button" class="btn sm" id="tf-more">Add a line</button></div></div>' +
      '<label class="field full"><span>Summary or notes <small>(optional)</small></span><textarea id="tf-summary" rows="3" maxlength="2000">' + esc(t ? t.summary : '') + '</textarea></label>' +
      '<label class="field full"><span>Reports and files <small>(optional: PDF, spreadsheet, photo, Word… up to 15 MB each)</small></span><input type="file" id="tf-files" multiple>' +
      (S.form.kept ? '<small class="muted" style="font-weight:400">' + S.form.kept + ' already attached. Files picked here are added to them.</small>' : '') + '</label>' +
      '</div><div class="hint" id="tf-hint" role="alert" style="margin-top:8px"></div>' +
      '<div class="actions"><span class="sp"></span><button class="btn" id="tf-cancel">Cancel</button><button class="btn primary" id="tf-save">Save test</button></div></div>';
    $('#tf-more').addEventListener('click', function () { $('#tf-results').insertAdjacentHTML('beforeend', resRow({})); });
    $('#tf-cancel').addEventListener('click', closeForm);
    $('#tf-save').addEventListener('click', save);
    $('#tf-subject').focus(); $('#t-form').scrollIntoView({ block: 'nearest' });
  }
  function resRow(r) {
    return '<div class="resrow" style="display:grid;grid-template-columns:2fr 1fr 1fr;gap:6px;margin-bottom:6px">' +
      '<input data-r="name" maxlength="80" placeholder="What was measured" aria-label="What was measured" value="' + esc(r.name || '') + '">' +
      '<input data-r="value" maxlength="80" placeholder="Result" aria-label="Result" value="' + esc(r.value || '') + '">' +
      '<input data-r="unit" maxlength="30" placeholder="Unit" aria-label="Unit" value="' + esc(r.unit || '') + '"></div>';
  }
  function closeForm() { S.form = null; $('#t-form').innerHTML = ''; }
  async function save() {
    if (S.busy || !S.form) return;
    var hint = $('#tf-hint'), subject = $('#tf-subject').value.trim(); hint.textContent = '';
    if (!subject) { hint.textContent = 'Say which product was tested.'; $('#tf-subject').focus(); return; }
    var files = Array.prototype.slice.call($('#tf-files').files || []), big = files.filter(function (f) { return f.size > MAX; })[0];
    if (big) { hint.textContent = big.name + ' is over 15 MB. Attach a smaller copy.'; return; }
    var known = S.subjects.filter(function (s) { return s.name.toLowerCase() === subject.toLowerCase(); })[0];
    var results = Array.prototype.map.call(view.querySelectorAll('.resrow'), function (row) {
      return { name: $('[data-r=name]', row).value, value: $('[data-r=value]', row).value, unit: $('[data-r=unit]', row).value }; });
    S.busy = true; $('#tf-save').disabled = true;
    try {
      var sent = [], used = {};
      for (var i = 0; i < files.length; i++) {
        var name = safeName(files[i].name); while (used[name]) name = '2 ' + name; used[name] = 1;
        var path = 'tests/' + S.form.id + '/' + name;
        hint.className = 'hint info'; hint.textContent = 'Uploading ' + (i + 1) + ' of ' + files.length + '…';
        var up = await R.client.storage.from(BUCKET).upload(path, files[i], { contentType: files[i].type || 'application/octet-stream', upsert: true });
        if (up.error) throw up.error;
        sent.push({ path: path, name: files[i].name, size: files[i].size });
      }
      must(await core.rpc('save_product_test', { p: { id: S.form.id, ref: known ? known.ref : '', subject: subject, tested_on: $('#tf-date').value || today(),
        kind: $('#tf-kind').value, tested_by: $('#tf-by').value, results: results, summary: $('#tf-summary').value, files: sent } }));
      S.rows = must(await core.rpc('product_tests_list')) || [];
      closeForm(); draw(); toast('Test saved for ' + subject + '.');
    } catch (err) { hint.className = 'hint'; hint.textContent = friendly(err); }
    S.busy = false; if ($('#tf-save')) $('#tf-save').disabled = false;
  }

  /* ---------- the list ---------- */
  function draw() {
    var kinds = {}; S.rows.forEach(function (t) { if (t.kind) kinds[t.kind] = 1; });
    var ksel = $('#t-kind'), cur = S.kind;
    ksel.innerHTML = '<option value="">Every kind of test</option>' + Object.keys(kinds).sort().map(function (k) { return '<option value="' + esc(k) + '">' + esc(k) + '</option>'; }).join(''); ksel.value = kinds[cur] ? cur : ''; S.kind = ksel.value;
    var q = S.q.trim().toLowerCase();
    var rows = S.rows.filter(function (t) {
      if (S.kind && t.kind !== S.kind) return false;
      return !q || [t.subject, t.kind, t.tested_by, t.summary, (t.results || []).map(function (r) { return r.name + ' ' + r.value; }).join(' ')].join(' ').toLowerCase().indexOf(q) !== -1;
    });
    $('#t-count').textContent = S.rows.length ? S.rows.length + (S.rows.length === 1 ? ' test' : ' tests') : '';
    $('#t-list').innerHTML = rows.length ? '<div class="scroll"><table><thead><tr><th>Date</th><th>Product</th><th>Test</th><th>Results</th><th>Files</th><th></th></tr></thead><tbody>' + rows.map(function (t) {
      return '<tr><td style="white-space:nowrap"><b>' + esc(day(t.tested_on)) + '</b></td><td class="name"><b>' + esc(t.subject) + '</b></td>' +
        '<td>' + esc(t.kind || '—') + (t.tested_by ? '<span class="sub">' + esc(t.tested_by) + '</span>' : '') + '</td>' +
        '<td class="notes" style="max-width:420px"><div class="chips">' + (t.results || []).map(function (r) { return '<span class="chip">' + esc(r.name) + (r.name && r.value ? ' ' : '') + '<b class="mono">' + esc(r.value) + '</b>' + (r.unit ? ' ' + esc(r.unit) : '') + '</span>'; }).join('') + '</div>' +
          (t.summary ? '<span class="sub" style="white-space:pre-wrap">' + esc(t.summary) + '</span>' : '') + '</td>' +
        '<td>' + (t.files || []).map(function (f) { return '<button class="btn sm" data-file="' + esc(f.path) + '" title="Open ' + esc(f.name) + '">' + esc(f.name.length > 26 ? f.name.slice(0, 24) + '…' : f.name) + '</button>'; }).join(' ') + '</td>' +
        '<td class="n" style="white-space:nowrap">' + (S.can && (S.admin || t.mine) ? '<button class="btn sm" data-edit="' + esc(t.id) + '">Change</button> <button class="btn sm danger" data-del="' + esc(t.id) + '">' + (S.armed === t.id ? 'Confirm remove' : 'Remove') + '</button>' : '') +
          '<span class="sub">' + esc(t.by_name || '') + '</span></td></tr>';
    }).join('') + '</tbody></table></div>' : '<p class="muted">' + (S.rows.length ? 'No tests match.' : 'No tests have been recorded yet.') + '</p>';
  }
  async function onList(e) {
    var f = e.target.closest('[data-file]'), ed = e.target.closest('[data-edit]'), del = e.target.closest('[data-del]');
    if (f) {
      f.disabled = true; var s = await R.client.storage.from(BUCKET).createSignedUrl(f.dataset.file, 600); f.disabled = false;
      if (s.error || !s.data) { toast('Could not open that file.'); return; }
      window.open(s.data.signedUrl, '_blank', 'noopener'); return;
    }
    if (ed) { var t = S.rows.find(function (x) { return x.id === ed.dataset.edit; }); if (t) openForm(t); return; }
    if (del) {
      if (S.armed !== del.dataset.del) { S.armed = del.dataset.del; draw(); return; }
      S.armed = '';
      try { must(await core.rpc('delete_product_test', { p_id: del.dataset.del })); S.rows = must(await core.rpc('product_tests_list')) || []; draw(); toast('Test removed.'); }
      catch (err) { draw(); toast(friendly(err)); }
    }
  }

  window.RexiusTesting = { show: show };
  if (location.hash === '#testing') setTimeout(function () { if (!view.hidden && !S.loaded) show(); }, 300);
})();
