/* Rexius Goals — goals by department (department → team → individual) and the
   reporting matrix: every measure with who records it, where, where it is
   reported, its target, and the number entered for each month.
   Tables: core.goal_departments, core.goals, core.goal_measures, core.goal_results
   (sql/core_016_goals.sql). */
(function () {
  'use strict';
  var R = window.RexiusCore, $ = function (s, el) { return (el || document).querySelector(s); };
  var $$ = function (s, el) { return Array.prototype.slice.call((el || document).querySelectorAll(s)); };
  var app = $('#app'), modalRoot = $('#modalRoot');
  var esc = R ? R.esc : String;

  if (!R || R.problem) {
    app.innerHTML = '<div class="panel notice"><h2>Site configuration problem</h2><p>' +
      esc(R ? R.problem : 'The shared Rexius file did not load.') + '</p></div>';
    return;
  }
  var core = R.client.schema('core');
  var MONTHS = 6;
  var MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  var LEVEL = { department: 'Department goal', team: 'Team goal', individual: 'Individual goal' };
  var now = new Date();
  var S = { depts: [], goals: [], measures: [], res: {}, dept: '', view: 'map',
            end: { y: now.getFullYear(), m: now.getMonth() }, webInd: false, webShut: {} };
  /* One colour per department on the goal web, in the order departments are listed. */
  var WEB_COLORS = ['#2D6A43', '#2F6DB5', '#B7741A', '#8A4FB0', '#B23A30', '#1F8A8A', '#7A7F2A', '#C25A8A', '#55606E', '#A0622D'];

  function must(r) { if (r.error) throw r.error; return r.data; }
  function toast(msg) {
    var t = document.createElement('div'); t.className = 'toast'; t.setAttribute('role', 'status'); t.textContent = msg;
    document.body.appendChild(t); setTimeout(function () { t.remove(); }, 3200);
  }
  function bySort(a, b) { return (a.sort - b.sort) || String(a.title || a.name).localeCompare(String(b.title || b.name)); }
  function nextSort(list) { return list.reduce(function (mx, x) { return Math.max(mx, x.sort || 0); }, 0) + 10; }
  function num(v) {
    var t = String(v == null ? '' : v).replace(/[,\s$%]/g, '');
    return t === '' || !/^-?\d*\.?\d+$/.test(t) ? NaN : parseFloat(t);
  }
  function fmt(v) { return v == null ? '' : String(Number(v)); }

  /* ---------- months shown in the matrix ---------- */
  function months() {
    var out = [];
    for (var i = MONTHS - 1; i >= 0; i--) {
      var d = new Date(S.end.y, S.end.m - i, 1), y = d.getFullYear(), m = d.getMonth();
      out.push({ key: y + '-' + (m < 9 ? '0' : '') + (m + 1) + '-01', label: MON[m] + ' ' + String(y).slice(2) });
    }
    return out;
  }

  /* ---------- data ---------- */
  function kids(parentId, level) {
    return S.goals.filter(function (g) { return g.parent_id === parentId && (!level || g.level === level); }).sort(bySort);
  }
  function deptGoals(deptId) {
    return S.goals.filter(function (g) { return g.department_id === deptId && g.level === 'department'; }).sort(bySort);
  }
  function measuresOf(goalId) {
    return S.measures.filter(function (m) { return m.goal_id === goalId; }).sort(function (a, b) { return a.sort - b.sort; });
  }
  function goalById(id) { return S.goals.filter(function (g) { return g.id === id; })[0]; }

  async function load() {
    var res = await Promise.all([
      core.from('goal_departments').select('*').order('sort'),
      core.from('goals').select('*'),
      core.from('goal_measures').select('*')
    ]);
    S.depts = must(res[0]); S.goals = must(res[1]); S.measures = must(res[2]);
    if (S.dept !== 'all' && !S.depts.some(function (d) { return d.id === S.dept; })) S.dept = S.depts.length ? S.depts[0].id : '';
    await loadResults();
  }
  async function loadResults() {
    var ms = months();
    var rows = must(await core.from('goal_results').select('measure_id,period,value')
      .gte('period', ms[0].key).lte('period', ms[ms.length - 1].key));
    S.res = {};
    rows.forEach(function (r) { S.res[r.measure_id + '|' + r.period] = Number(r.value); });
  }

  /* ---------- start ---------- */
  async function boot() {
    var s = await R.session();
    if (!s) { location.replace(R.safePath((window.REXIUS_CONFIG || {}).hubPath) || '../hub/'); return; }
    R.mountBar({ app: 'Goals' });
    try {
      var ok = must(await core.rpc('can_use_goals'));
      if (!ok) {
        app.innerHTML = '<div class="panel notice"><h2>No access yet</h2><p class="muted" style="margin:0">' +
          'Ask a hub admin to turn on the Goals app for your sign-in.</p></div>';
        return;
      }
      route(); await load(); render();
    } catch (err) { fail(err); }
  }
  function fail(err) {
    var m = R.friendly(err);
    app.innerHTML = '<div class="panel notice"><h2>Couldn\'t load goals</h2><p class="muted" style="margin:0">' +
      esc(m.replace(/^SETUP:\s*/, '')) + '</p>' +
      (/^SETUP:/.test(m) ? '<p style="margin:0">Run <code>sql/core_016_goals.sql</code> in the Production project, then reload.</p>' : '') + '</div>';
  }
  function route() {
    S.view = location.hash === '#matrix' ? 'matrix' : location.hash === '#web' ? 'web' : 'map';
    if (S.view === 'map' && S.dept === 'all') S.dept = S.depts.length ? S.depts[0].id : '';
  }
  window.addEventListener('hashchange', function () { route(); render(); });

  /* ---------- page ---------- */
  function render() {
    var opts = S.depts.map(function (d) {
      return '<option value="' + esc(d.id) + '"' + (d.id === S.dept ? ' selected' : '') + '>' + esc(d.name) + '</option>';
    }).join('');
    if (S.view === 'matrix' && S.depts.length > 1) {
      opts = '<option value="all"' + (S.dept === 'all' ? ' selected' : '') + '>All departments</option>' + opts;
    }
    var head = '<div class="head"><h1>Goals</h1>' +
      (S.depts.length && S.view !== 'web' ? '<label class="muted" for="dept">Department</label><select id="dept">' + opts + '</select>' +
        (S.dept && S.dept !== 'all' ? '<button class="btn sm" data-act="dept-edit">Rename</button>' : '') : '') +
      '<span class="sp"></span><button class="btn" data-act="dept-new">+ Department</button></div>' +
      '<nav class="tabs" aria-label="Views">' +
      '<a href="#web"' + (S.view === 'web' ? ' aria-current="page"' : '') + '>All departments</a>' +
      '<a href="#map"' + (S.view === 'map' ? ' aria-current="page"' : '') + '>Goal map</a>' +
      '<a href="#matrix"' + (S.view === 'matrix' ? ' aria-current="page"' : '') + '>Reporting matrix</a></nav>';
    var body = !S.depts.length
      ? '<div class="panel empty">No departments yet. Add the first one to start recording goals.</div>'
      : S.view === 'matrix' ? matrix() : S.view === 'web' ? web() : map();
    app.innerHTML = head + body;
    if (S.view === 'web') drawLinks();
  }

  /* ---------- goal web: every department and its goals on one page ---------- */
  function plural(n, one, many) { return n + ' ' + (n === 1 ? one : many); }
  function wn(box, kidsHtml, attrs) {
    return '<div class="wn"' + (attrs || '') + '>' + box + (kidsHtml ? '<div class="wkids">' + kidsHtml + '</div>' : '') + '</div>';
  }
  function webGoal(g) {
    var inds = kids(g.id, 'individual'), n = measuresOf(g.id).length;
    var meta = n ? [plural(n, 'measure', 'measures')] : g.level === 'individual' ? [] : ['No measure yet'];
    if (g.level !== 'individual' && inds.length && !S.webInd) meta.push(plural(inds.length, 'individual goal', 'individual goals'));
    var cls = g.level === 'department' ? 'wg' : g.level === 'team' ? 'wt' : 'wi';
    var label = g.level === 'individual' && g.role ? '<em>' + esc(g.role) + '</em> ' + esc(g.title) : esc(g.title);
    var box = '<button class="wbox ' + cls + '" data-act="goal" data-id="' + esc(g.id) + '" title="Open this goal and its measures"><b>' + label + '</b>' +
      (meta.length ? '<span>' + meta.join(' · ') + '</span>' : '') + '</button>';
    var under = g.level === 'individual' ? '' :
      (g.level === 'department' ? kids(g.id, 'team').map(webGoal).join('') : '') +
      (S.webInd ? inds.map(webGoal).join('') : '');
    return wn(box, under);
  }
  function web() {
    var goalsAll = 0, measAll = 0;
    var depts = S.depts.map(function (d, i) {
      var top = deptGoals(d.id), shut = !!S.webShut[d.id];
      var all = S.goals.filter(function (g) { return g.department_id === d.id; });
      var ms = all.reduce(function (n, g) { return n + measuresOf(g.id).length; }, 0);
      goalsAll += all.length; measAll += ms;
      var box = '<button class="wbox wd" data-act="web-dept" data-id="' + esc(d.id) + '" aria-expanded="' + (shut ? 'false' : 'true') +
        '" title="' + (shut ? 'Show' : 'Hide') + ' this department\'s goals"><b>' + esc(d.name) + '</b><span>' +
        (all.length ? plural(top.length, 'department goal', 'department goals') + ' · ' + plural(ms, 'measure', 'measures') : 'No goals yet') +
        '</span></button>';
      var c = WEB_COLORS[i % WEB_COLORS.length];
      return wn(box, shut ? '' : top.map(webGoal).join(''), ' data-c="' + c + '" style="--c:' + c + '"');
    }).join('');
    var root = '<div class="wbox wr"><b>Rexius</b><span>' + plural(S.depts.length, 'department', 'departments') + ' · ' +
      plural(goalsAll, 'goal', 'goals') + ' · ' + plural(measAll, 'measure', 'measures') + '</span></div>';
    return '<div class="bar"><span class="muted">Select a department to fold it. Select a goal to open it.</span><span class="sp"></span>' +
      '<button class="btn sm" data-act="web-ind" aria-pressed="' + (S.webInd ? 'true' : 'false') + '">' +
      (S.webInd ? 'Hide individual goals' : 'Show individual goals') + '</button>' +
      '<button class="btn sm" data-act="web-all">' + (Object.keys(S.webShut).length ? 'Unfold all' : 'Fold all') + '</button></div>' +
      '<div class="web" id="web"><svg class="wlinks" aria-hidden="true"></svg>' + wn(root, depts) + '</div>';
  }
  /* Curved lines from each box to the boxes under it, measured from where the boxes landed. */
  function drawLinks() {
    var el = $('#web'); if (!el) return;
    var svg = $('.wlinks', el);
    svg.setAttribute('width', 0); svg.setAttribute('height', 0); svg.innerHTML = '';
    var wr = el.getBoundingClientRect(), ox = el.scrollLeft - wr.left - el.clientLeft, oy = el.scrollTop - wr.top - el.clientTop, out = '';
    $$('.wn', el).forEach(function (n) {
      var wrap = n.children[1]; if (!wrap) return;
      var a = n.children[0].getBoundingClientRect(), x1 = a.right + ox, y1 = a.top + a.height / 2 + oy;
      Array.prototype.forEach.call(wrap.children, function (k) {
        var b = k.children[0].getBoundingClientRect(), x2 = b.left + ox, y2 = b.top + b.height / 2 + oy, mx = (x1 + x2) / 2;
        var owner = k.closest('[data-c]'), c = owner ? owner.getAttribute('data-c') : '';
        out += '<path d="M' + x1.toFixed(1) + ' ' + y1.toFixed(1) + 'C' + mx.toFixed(1) + ' ' + y1.toFixed(1) + ' ' + mx.toFixed(1) + ' ' +
          y2.toFixed(1) + ' ' + x2.toFixed(1) + ' ' + y2.toFixed(1) + '"' + (/^#[0-9A-Fa-f]{6}$/.test(c) ? ' style="stroke:' + c + '"' : '') + '/>';
      });
    });
    svg.setAttribute('width', el.scrollWidth); svg.setAttribute('height', el.scrollHeight);
    svg.innerHTML = out;
  }
  var linkTimer = 0;
  function redrawSoon() { if (S.view !== 'web') return; cancelAnimationFrame(linkTimer); linkTimer = requestAnimationFrame(drawLinks); }
  window.addEventListener('resize', redrawSoon);
  if (document.fonts && document.fonts.ready) document.fonts.ready.then(redrawSoon);

  /* ---------- goal map ---------- */
  function box(g, cls) {
    var n = measuresOf(g.id).length;
    var label = g.level === 'individual' && g.role ? esc(g.role) + ': ' + esc(g.title) : esc(g.title);
    return '<button class="goal ' + cls + '" data-act="goal" data-id="' + esc(g.id) + '"><b>' + label + '</b>' +
      (g.statement && g.level !== 'individual' ? '<span>' + esc(g.statement) + '</span>' : '') +
      '<span class="n">' + (n ? n + (n === 1 ? ' measure' : ' measures') : 'No measure yet') + '</span></button>';
  }
  function addBtn(level, parentId, text) {
    return '<button class="btn sm add" data-act="goal-new" data-level="' + level + '" data-parent="' + esc(parentId || '') + '">' + text + '</button>';
  }
  function map() {
    var cols = deptGoals(S.dept).map(function (g) {
      var teams = kids(g.id, 'team').map(function (t) {
        return '<div class="team">' + box(t, 'tm') + '<div class="inds">' +
          kids(t.id, 'individual').map(function (i) { return box(i, 'ind'); }).join('') +
          addBtn('individual', t.id, '+ Individual goal') + '</div></div>';
      }).join('');
      var direct = kids(g.id, 'individual');
      return '<section class="col"><div class="level">Department goal</div>' + box(g, 'dept') +
        '<div class="level">Team goals</div>' + teams + addBtn('team', g.id, '+ Team goal') +
        '<div class="level">Individual goals under ' + esc(g.title) + '</div><div class="inds">' +
        direct.map(function (i) { return box(i, 'ind'); }).join('') + addBtn('individual', g.id, '+ Individual goal') + '</div></section>';
    }).join('');
    return '<div class="map">' + cols +
      '<section class="col"><div class="level">New</div>' + addBtn('department', '', '+ Department goal') + '</section></div>';
  }

  /* ---------- reporting matrix ---------- */
  function hitClass(m, v) {
    if (v == null || m.target == null) return '';
    var ok = m.direction === 'at_most' ? v <= Number(m.target) : v >= Number(m.target);
    return ok ? ' hit' : ' miss';
  }
  function matrixRows(deptId, ms, span) {
    function head(g, cls) {
      var label = g.level === 'individual' && g.role ? g.role + ': ' + g.title : g.title;
      var none = measuresOf(g.id).length ? '' : ' <span class="muted" style="font-weight:400;text-transform:none;letter-spacing:0;font-family:var(--f-body);font-size:.84rem">· no measure yet</span>';
      return '<tr class="' + cls + '"><th colspan="' + span + '" scope="rowgroup"><button class="linkish" style="color:inherit;text-decoration:none;font:inherit;letter-spacing:inherit;text-transform:inherit" data-act="goal" data-id="' +
        esc(g.id) + '" title="Edit this goal and its measures">' + esc(label) + '</button>' + none + '</th></tr>';
    }
    function rows(g) {
      return measuresOf(g.id).map(function (m) {
        var tgt = m.target == null ? '<span class="muted">—</span>'
          : (m.direction === 'at_most' ? '≤ ' : '≥ ') + esc(fmt(m.target)) + (m.unit ? ' ' + esc(m.unit) : '');
        return '<tr><td class="m">' + esc(m.name) + (m.unit ? ' <span class="muted">(' + esc(m.unit) + ')</span>' : '') + '</td>' +
          '<td class="w">' + esc(m.recorded_by) + '</td><td class="w">' + esc(m.recorded_in) + '</td><td class="w">' + esc(m.reported_in) + '</td>' +
          '<td class="mono">' + tgt + '</td>' +
          ms.map(function (p) {
            var v = S.res[m.id + '|' + p.key];
            return '<td class="n"><input class="val' + hitClass(m, v) + '" inputmode="decimal" autocomplete="off" aria-label="' +
              esc(m.name + ', ' + p.label) + '" data-m="' + esc(m.id) + '" data-p="' + p.key + '" value="' + esc(fmt(v)) + '"></td>';
          }).join('') + '</tr>';
      }).join('');
    }
    return deptGoals(deptId).map(function (g) {
      return head(g, 'gd') + rows(g) +
        kids(g.id, 'team').map(function (t) {
          return head(t, 'gt') + rows(t) + kids(t.id, 'individual').map(function (i) { return head(i, 'gi') + rows(i); }).join('');
        }).join('') +
        kids(g.id, 'individual').map(function (i) { return head(i, 'gi') + rows(i); }).join('');
    }).join('');
  }
  function matrix() {
    var ms = months(), span = 5 + ms.length;
    var list = S.dept === 'all' ? S.depts : S.depts.filter(function (d) { return d.id === S.dept; });
    var body = list.map(function (d) {
      var r = matrixRows(d.id, ms, span);
      return (S.dept === 'all' ? '<tr class="gdep"><th colspan="' + span + '">' + esc(d.name) + '</th></tr>' : '') +
        (r || '<tr><td colspan="' + span + '" class="empty">No goals yet. Add them on the Goal map.</td></tr>');
    }).join('');
    return '<div class="bar"><span class="muted">Type a number in a month to record it. It saves when you leave the box.</span><span class="sp"></span>' +
      '<button class="btn sm" data-act="prev" aria-label="Earlier months">‹ Earlier</button>' +
      '<button class="btn sm" data-act="today">This month</button>' +
      '<button class="btn sm" data-act="next" aria-label="Later months">Later ›</button></div>' +
      '<div class="scroll"><table><thead><tr><th>Goal and measure</th><th>Recorded by</th><th>Recorded in</th><th>Reported in</th><th>Target</th>' +
      ms.map(function (p) { return '<th class="n">' + p.label + '</th>'; }).join('') + '</tr></thead><tbody>' + body + '</tbody></table></div>';
  }

  async function saveResult(inp) {
    var id = inp.getAttribute('data-m'), period = inp.getAttribute('data-p'), key = id + '|' + period;
    var raw = inp.value.trim(), m = S.measures.filter(function (x) { return x.id === id; })[0];
    inp.classList.remove('err', 'hit', 'miss');
    try {
      if (raw === '') {
        if (S.res[key] == null) return;
        must(await core.from('goal_results').delete().eq('measure_id', id).eq('period', period));
        delete S.res[key];
      } else {
        var v = num(raw);
        if (isNaN(v)) { inp.classList.add('err'); toast('Enter a number, or leave it blank.'); return; }
        if (S.res[key] === v) { inp.value = fmt(v); }
        else {
          must(await core.from('goal_results').upsert({ measure_id: id, period: period, value: v }, { onConflict: 'measure_id,period' }));
          S.res[key] = v; inp.value = fmt(v);
        }
        var c = hitClass(m, v).trim(); if (c) inp.classList.add(c);
      }
    } catch (err) { inp.classList.add('err'); toast(R.friendly(err)); }
  }

  /* ---------- dialogs ---------- */
  function closeModal() { modalRoot.innerHTML = ''; }
  function openModal(html, wide) {
    modalRoot.innerHTML = '<div class="scrim"><div class="modal' + (wide ? ' wide' : '') + '" role="dialog" aria-modal="true">' + html + '</div></div>';
    var first = $('input,select,textarea', modalRoot); if (first) first.focus();
  }

  function deptDialog(d) {
    openModal('<h2>' + (d ? 'Rename department' : 'New department') + '</h2>' +
      '<label class="field"><span>Department name</span><input id="d-name" maxlength="80" value="' + esc(d ? d.name : '') + '"></label>' +
      '<div class="hint" id="d-hint" role="alert"></div><div class="actions">' +
      '<button class="btn primary" id="d-save">Save</button><button class="btn" data-close>Cancel</button><span class="sp"></span>' +
      (d ? '<button class="btn danger" id="d-del">Delete department</button>' : '') + '</div>');
    $('#d-save').addEventListener('click', async function () {
      var name = $('#d-name').value.trim();
      if (!name) { $('#d-hint').textContent = 'Give the department a name.'; return; }
      try {
        if (d) must(await core.from('goal_departments').update({ name: name }).eq('id', d.id));
        else { var row = must(await core.from('goal_departments').insert({ name: name, sort: nextSort(S.depts) }).select().single()); S.dept = row.id; }
        closeModal(); await load(); render();
      } catch (err) { $('#d-hint').textContent = err && err.code === '23505' ? 'A department with that name already exists.' : R.friendly(err); }
    });
    if (d) $('#d-del').addEventListener('click', async function () {
      if (!this.hasAttribute('data-sure')) {
        this.setAttribute('data-sure', ''); this.textContent = 'Confirm: delete department, its goals and results'; return;
      }
      try { must(await core.from('goal_departments').delete().eq('id', d.id)); closeModal(); await load(); render(); }
      catch (err) { $('#d-hint').textContent = R.friendly(err); }
    });
  }

  function measureRow(m) {
    m = m || {};
    function f(label, cls, key, extra) {
      return '<label' + (cls ? ' class="' + cls + '"' : '') + '>' + label + '<input data-k="' + key + '" value="' + esc(m[key] == null ? '' : fmt2(key, m[key])) + '"' + (extra || '') + '></label>';
    }
    return '<div class="measure" data-id="' + esc(m.id || '') + '">' +
      f('What is measured', 'wide', 'name', ' maxlength="200" placeholder="Jobs within ±10% of quoted hours"') +
      f('Unit', '', 'unit', ' maxlength="20" placeholder="%"') +
      f('Target', '', 'target', ' inputmode="decimal" placeholder="none"') +
      '<label>Good is<select data-k="direction"><option value="at_least"' + (m.direction === 'at_most' ? '' : ' selected') + '>At least</option>' +
      '<option value="at_most"' + (m.direction === 'at_most' ? ' selected' : '') + '>At most</option></select></label>' +
      '<div class="path">' + f('Recorded by', '', 'recorded_by', ' maxlength="120" placeholder="Driver and crew"') +
      f('Recorded in', '', 'recorded_in', ' maxlength="160" placeholder="Timesheet"') +
      f('Reported in', '', 'reported_in', ' maxlength="160" placeholder="Monthly roll-up"') +
      '<button class="btn sm danger" data-act="m-del" type="button">Remove</button></div></div>';
  }
  function fmt2(key, v) { return key === 'target' ? fmt(v) : v; }

  function goalDialog(g) {
    var isNew = !g.id, level = g.level;
    var parents = S.goals.filter(function (p) {
      return p.department_id === g.department_id && p.id !== g.id &&
        (level === 'team' ? p.level === 'department' : level === 'individual' ? p.level !== 'individual' : false);
    }).sort(function (a, b) { return (a.level === b.level ? 0 : a.level === 'department' ? -1 : 1) || bySort(a, b); });
    var ms = isNew ? [] : measuresOf(g.id);
    openModal('<h2>' + (isNew ? 'New ' : 'Edit ') + LEVEL[level].toLowerCase() + '</h2><div class="form">' +
      '<label class="field' + (level === 'individual' ? '' : ' full') + '"><span>Title</span><input id="g-title" maxlength="120" value="' + esc(g.title || '') + '"></label>' +
      (level === 'individual' ? '<label class="field"><span>Role</span><input id="g-role" maxlength="80" placeholder="Driver, Crew member…" value="' + esc(g.role || '') + '"></label>' : '') +
      (level !== 'department' ? '<label class="field full"><span>Supports</span><select id="g-parent">' + parents.map(function (p) {
        return '<option value="' + esc(p.id) + '"' + (p.id === g.parent_id ? ' selected' : '') + '>' + esc(p.title) + ' (' + (p.level === 'department' ? 'department goal' : 'team goal') + ')</option>';
      }).join('') + '</select></label>' : '') +
      '<label class="field full"><span>What it means <small>optional, one sentence</small></span><textarea id="g-statement" rows="2" maxlength="500">' + esc(g.statement || '') + '</textarea></label></div>' +
      '<h3 class="sec">Measures and reporting</h3>' +
      '<p class="muted" style="margin:0">Each measure becomes a row in the reporting matrix.</p>' +
      '<div id="g-measures" style="display:grid;gap:8px">' + ms.map(measureRow).join('') + '</div>' +
      '<div><button class="btn sm add" data-act="m-add" type="button">+ Measure</button></div>' +
      '<div class="hint" id="g-hint" role="alert"></div><div class="actions">' +
      '<button class="btn primary" id="g-save">Save</button><button class="btn" data-close>Cancel</button><span class="sp"></span>' +
      (isNew ? '' : '<button class="btn danger" id="g-del">Delete goal</button>') + '</div>', true);

    $('#g-save').addEventListener('click', async function () {
      var hint = $('#g-hint'), btn = this, title = $('#g-title').value.trim();
      if (!title) { hint.textContent = 'Give the goal a title.'; return; }
      var rows = [], bad = '';
      $$('.measure', modalRoot).forEach(function (el, i) {
        var o = { id: el.getAttribute('data-id') || null, sort: (i + 1) * 10 };
        $$('[data-k]', el).forEach(function (inp) { o[inp.getAttribute('data-k')] = inp.value.trim(); });
        if (!o.name) { bad = 'Every measure needs a name, or remove the empty one.'; return; }
        if (o.target === '') o.target = null; else { o.target = num(o.target); if (isNaN(o.target)) bad = 'Targets must be numbers. Put the unit in the Unit box.'; }
        rows.push(o);
      });
      if (bad) { hint.textContent = bad; return; }
      var rec = { title: title, statement: $('#g-statement').value.trim() };
      if (level === 'individual') rec.role = $('#g-role').value.trim();
      if (level !== 'department') {
        rec.parent_id = $('#g-parent').value;
        if (!rec.parent_id) { hint.textContent = 'Pick the goal this one supports.'; return; }
      }
      btn.disabled = true; hint.textContent = '';
      try {
        var id = g.id;
        if (isNew) {
          rec.department_id = g.department_id; rec.level = level;
          rec.sort = nextSort(S.goals.filter(function (x) { return x.department_id === g.department_id && x.level === level; }));
          id = must(await core.from('goals').insert(rec).select('id').single()).id;
        } else must(await core.from('goals').update(rec).eq('id', id));
        var keep = rows.filter(function (r) { return r.id; }).map(function (r) { return r.id; });
        var gone = ms.filter(function (m) { return keep.indexOf(m.id) === -1; }).map(function (m) { return m.id; });
        if (gone.length) must(await core.from('goal_measures').delete().in('id', gone));
        for (var i = 0; i < rows.length; i++) {
          var r = rows[i], body = { goal_id: id, name: r.name, unit: r.unit, target: r.target, direction: r.direction,
            recorded_by: r.recorded_by, recorded_in: r.recorded_in, reported_in: r.reported_in, sort: r.sort };
          if (r.id) must(await core.from('goal_measures').update(body).eq('id', r.id));
          else must(await core.from('goal_measures').insert(body));
        }
        closeModal(); await load(); render(); toast('Saved.');
      } catch (err) { hint.textContent = R.friendly(err); btn.disabled = false; }
    });
    if (!isNew) $('#g-del').addEventListener('click', async function () {
      if (!this.hasAttribute('data-sure')) {
        this.setAttribute('data-sure', '');
        this.textContent = 'Confirm: delete this goal, the goals under it, and their results'; return;
      }
      try { must(await core.from('goals').delete().eq('id', g.id)); closeModal(); await load(); render(); }
      catch (err) { $('#g-hint').textContent = R.friendly(err); }
    });
  }

  /* ---------- events ---------- */
  modalRoot.addEventListener('click', function (e) {
    var t = e.target;
    if (t.hasAttribute('data-close')) return closeModal();
    var act = t.getAttribute('data-act');
    if (act === 'm-add') { $('#g-measures').insertAdjacentHTML('beforeend', measureRow()); var all = $$('.measure', modalRoot); $('input', all[all.length - 1]).focus(); }
    if (act === 'm-del') {
      var row = t.closest('.measure');
      if (row.getAttribute('data-id') && !t.hasAttribute('data-sure')) { t.setAttribute('data-sure', ''); t.textContent = 'Confirm: removes its results'; return; }
      row.remove();
    }
  });
  document.addEventListener('keydown', function (e) { if (e.key === 'Escape' && modalRoot.firstChild) closeModal(); });

  app.addEventListener('click', async function (e) {
    var t = e.target.closest('[data-act]'); if (!t) return;
    var act = t.getAttribute('data-act');
    if (act === 'dept-new') return deptDialog(null);
    if (act === 'dept-edit') return deptDialog(S.depts.filter(function (d) { return d.id === S.dept; })[0]);
    if (act === 'goal') { var g = goalById(t.getAttribute('data-id')); if (g) goalDialog(g); return; }
    if (act === 'web-dept') { var w = t.getAttribute('data-id'); if (S.webShut[w]) delete S.webShut[w]; else S.webShut[w] = true; return render(); }
    if (act === 'web-ind') { S.webInd = !S.webInd; return render(); }
    if (act === 'web-all') {
      if (Object.keys(S.webShut).length) S.webShut = {}; else S.depts.forEach(function (x) { S.webShut[x.id] = true; });
      return render();
    }
    if (act === 'goal-new') {
      return goalDialog({ level: t.getAttribute('data-level'), parent_id: t.getAttribute('data-parent') || null, department_id: S.dept });
    }
    if (act === 'prev' || act === 'next' || act === 'today') {
      var d = act === 'today' ? new Date() : new Date(S.end.y, S.end.m + (act === 'prev' ? -MONTHS : MONTHS), 1);
      S.end = { y: d.getFullYear(), m: d.getMonth() };
      try { await loadResults(); render(); } catch (err) { toast(R.friendly(err)); }
    }
  });
  app.addEventListener('change', function (e) {
    var t = e.target;
    if (t.id === 'dept') { S.dept = t.value; render(); return; }
    if (t.classList.contains('val')) saveResult(t);
  });

  boot();
})();
