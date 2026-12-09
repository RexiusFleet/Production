/* Rexius hub — sign in once, see the apps you can open. */
(function () {
  'use strict';
  var R = window.RexiusCore, $ = function (s) { return document.querySelector(s); };
  var app = $('#app'), who = $('#who');
  var esc = R ? R.esc : function (s) { return String(s); };

  if (!R || R.problem) {
    app.innerHTML = '<div class="panel notice"><h2>Site configuration problem</h2><p>' +
      esc(R ? R.problem : 'The shared Rexius file did not load.') + '</p></div>';
    return;
  }

  /* ---------- sign-in ---------- */
  function signInScreen() {
    who.hidden = true;
    app.innerHTML =
      '<div class="panel signin"><h1>Rexius Apps</h1>' +
      '<p class="muted" style="margin:0">Sign in with your Rexius email and password.</p>' +
      '<form id="si" novalidate style="display:grid;gap:12px">' +
      '<label class="field"><span>Email</span><input id="si-email" type="email" required autocomplete="username" maxlength="254"></label>' +
      '<label class="field"><span>Password</span><input id="si-pass" type="password" required autocomplete="current-password" maxlength="128"></label>' +
      '<div><button class="btn primary" id="si-btn">Sign in</button></div>' +
      '<div class="hint" id="si-hint" role="alert"></div></form>' +
      '<p class="muted" style="margin:0;font-size:.85rem"><a href="#" id="si-forgot">Forgot your password, or don\'t have one yet?</a></p></div>';
    $('#si-forgot').addEventListener('click', function (e) { e.preventDefault(); resetScreen($('#si-email').value.trim()); });
    $('#si').addEventListener('submit', async function (e) {
      e.preventDefault();
      var email = $('#si-email').value.trim(), pass = $('#si-pass').value, btn = $('#si-btn'), hint = $('#si-hint');
      if (!email || !pass) { hint.textContent = 'Enter your email and password.'; return; }
      btn.disabled = true; hint.textContent = '';
      try { await R.signIn(email, pass); await home(); }
      catch (err) { hint.textContent = R.friendly(err); btn.disabled = false; }
    });
    $('#si-email').focus();
  }

  /* ---------- forgot password: emailed code, typed in here ---------- */
  function resetScreen(prefill) {
    who.hidden = true;
    app.innerHTML =
      '<div class="panel signin"><h1>Reset your password</h1>' +
      '<p class="muted" style="margin:0">Enter your Rexius email and we\'ll send you a code.</p>' +
      '<form id="rs" novalidate style="display:grid;gap:12px">' +
      '<label class="field"><span>Email</span><input id="rs-email" type="email" required autocomplete="username" maxlength="254"></label>' +
      '<div><button class="btn primary" id="rs-btn">Email me a code</button> <button class="btn" type="button" id="rs-back">Back to sign in</button></div>' +
      '<div class="hint" id="rs-hint" role="alert"></div></form></div>';
    $('#rs-email').value = prefill || '';
    $('#rs-back').addEventListener('click', signInScreen);
    $('#rs').addEventListener('submit', async function (e) {
      e.preventDefault();
      var email = $('#rs-email').value.trim(), btn = $('#rs-btn'), hint = $('#rs-hint');
      if (!/^\S+@\S+\.\S+$/.test(email)) { hint.textContent = 'Enter your email address.'; return; }
      btn.disabled = true; hint.textContent = '';
      try { await R.sendResetCode(email); codeScreen(email); }
      catch (err) { hint.textContent = R.friendly(err); btn.disabled = false; }
    });
    $('#rs-email').focus();
  }

  function codeScreen(email) {
    var verified = false;
    app.innerHTML =
      '<div class="panel signin"><h1>Check your email</h1>' +
      '<p class="muted" style="margin:0">If <strong>' + esc(email) + '</strong> has an account, a code is on its way. ' +
      'Type the code here and choose a new password. Don\'t click any link in the email.</p>' +
      '<form id="cd" novalidate style="display:grid;gap:12px">' +
      '<label class="field"><span>Code from the email</span><input id="cd-code" inputmode="numeric" autocomplete="one-time-code" maxlength="12" required></label>' +
      '<label class="field"><span>New password</span><input id="cd-p1" type="password" autocomplete="new-password" maxlength="128" required></label>' +
      '<label class="field"><span>New password again</span><input id="cd-p2" type="password" autocomplete="new-password" maxlength="128" required></label>' +
      '<div><button class="btn primary" id="cd-btn">Save new password</button> <button class="btn" type="button" id="cd-again">Send a new code</button></div>' +
      '<div class="hint" id="cd-hint" role="alert"></div></form></div>';
    $('#cd-again').addEventListener('click', function () { resetScreen(email); });
    $('#cd').addEventListener('submit', async function (e) {
      e.preventDefault();
      var code = $('#cd-code').value.replace(/\D/g, ''), p1 = $('#cd-p1').value, p2 = $('#cd-p2').value;
      var btn = $('#cd-btn'), hint = $('#cd-hint');
      if (!verified && (code.length < 6 || code.length > 10)) { hint.textContent = 'Enter the code from the email.'; return; }
      if (p1.length < 8) { hint.textContent = 'Use at least 8 characters for the new password.'; return; }
      if (p1 !== p2) { hint.textContent = 'The two passwords don\'t match.'; return; }
      btn.disabled = true; hint.textContent = '';
      try {
        if (!verified) {                       /* a code only works once */
          await R.checkResetCode(email, code);
          verified = true; $('#cd-code').disabled = true; $('#cd-again').hidden = true;
        }
        await R.setPassword(p1);
        await home();
      } catch (err) { hint.textContent = R.friendly(err); btn.disabled = false; }
    });
    $('#cd-code').focus();
  }

  /* ---------- setup not finished ---------- */
  function setupScreen(msg) {
    app.innerHTML =
      '<div class="panel notice"><h2>One-time setup needed</h2>' +
      '<p class="muted" style="margin:0">' + esc(msg.replace(/^SETUP:\s*/, '')) + '</p><ol>' +
      '<li>In the Production Supabase project, open the SQL editor and run <code>sql/core_001_hub.sql</code>.</li>' +
      '<li>Project Settings → Data API → Exposed schemas → add <code>core</code>.</li>' +
      '<li>Reload this page.</li></ol>' +
      '<div><button class="btn" id="out">Sign out</button></div></div>';
    $('#out').addEventListener('click', leave);
  }

  async function leave() { await R.signOut(); signInScreen(); }

  /* ---------- tiles ---------- */
  async function home() {
    var s = await R.session();
    if (!s) return signInScreen();
    app.innerHTML = '<p class="muted">Loading your apps…</p>';
    var hub;
    try { hub = await R.myHub(); }
    catch (err) {
      var m = R.friendly(err);
      if (/^SETUP:/.test(m)) return setupScreen(m);
      app.innerHTML = '<div class="panel notice"><h2>Couldn\'t load your apps</h2><p>' + esc(m) +
        '</p><div><button class="btn primary" id="again">Try again</button> <button class="btn" id="out">Sign out</button></div></div>';
      $('#again').addEventListener('click', home); $('#out').addEventListener('click', leave);
      return;
    }
    var me = hub.me || {}, apps = (hub.apps || []).filter(function (a) { return R.safePath(a.path); });

    who.hidden = false;
    who.innerHTML = '<span>' + esc(me.full_name || me.email || '') + (me.is_admin ? ' · Admin' : '') +
      '</span><button class="btn ghost" id="out">Sign out</button>';
    $('#out').addEventListener('click', leave);

    app.innerHTML = '<p class="eyebrow">Your apps</p>' + (apps.length
      ? '<ul class="tiles">' + apps.map(function (a) {
          return '<li><a class="tile" href="' + esc(R.safePath(a.path)) + '">' +
            '<span class="dept">' + esc(a.department) + '</span><h2>' + esc(a.name) + '</h2>' +
            '<p>' + esc(a.description) + '</p><span class="go">Open →</span></a></li>';
        }).join('') + '</ul>'
      : '<div class="panel"><p style="margin:0">You don\'t have any apps yet. Ask an admin to give you access.</p></div>') +
      (me.is_admin ? '<section class="admin" id="admin"></section>' : '');
    if (me.is_admin) adminPanel();
  }

  /* ---------- admin: who can open what ---------- */
  async function adminPanel() {
    var box = $('#admin'), core = R.client.schema('core');
    box.innerHTML = '<p class="muted">Loading access…</p>';
    var res = await Promise.all([
      core.from('apps').select('slug,name,open_to_all,active').order('sort'),
      core.from('people').select('user_id,email,full_name,is_admin').order('email'),
      core.from('app_access').select('user_id,app_slug')
    ]);
    var bad = res.find(function (r) { return r.error; });
    if (bad) { box.innerHTML = '<p class="hint">' + esc(R.friendly(bad.error)) + '</p>'; return; }
    var apps = res[0].data.filter(function (a) { return a.active; }), people = res[1].data, has = {};
    res[2].data.forEach(function (x) { has[x.user_id + '|' + x.app_slug] = true; });

    box.innerHTML =
      '<div class="admin-head"><h2>Who can open what</h2>' +
      '<span class="muted">Everyone with an account is listed, whether or not they have signed in yet. Each app still applies its own permissions inside.</span></div>' +
      '<div class="scroll"><table><thead><tr><th>Person</th>' +
      apps.map(function (a) { return '<th>' + esc(a.name) + '</th>'; }).join('') + '</tr></thead><tbody>' +
      '<tr class="all-row"><td>Everyone signed in</td>' + apps.map(function (a) {
        return '<td><input type="checkbox" data-all="' + esc(a.slug) + '"' + (a.open_to_all ? ' checked' : '') +
          ' aria-label="' + esc(a.name) + ' open to everyone"></td>';
      }).join('') + '</tr>' +
      people.map(function (p) {
        return '<tr><td>' + esc(p.full_name || p.email) + (p.is_admin ? '<span class="tag">Admin</span>' : '') + '</td>' +
          apps.map(function (a) {
            var open = a.open_to_all || p.is_admin;
            return '<td><input type="checkbox" data-u="' + esc(p.user_id) + '" data-app="' + esc(a.slug) + '"' +
              (open || has[p.user_id + '|' + a.slug] ? ' checked' : '') + (open ? ' disabled' : '') +
              ' aria-label="' + esc(p.email + ' can open ' + a.name) + '"></td>';
          }).join('') + '</tr>';
      }).join('') + '</tbody></table></div><div class="hint" id="adm-hint" role="alert"></div>';

    if (box.dataset.bound) return;
    box.dataset.bound = '1';
    box.addEventListener('change', async function (e) {
      var t = e.target, hint = $('#adm-hint'), r;
      if (!t.matches('input[type=checkbox]')) return;
      t.disabled = true; hint.textContent = '';
      if (t.dataset.all) {
        r = await core.from('apps').update({ open_to_all: t.checked }).eq('slug', t.dataset.all);
      } else if (t.checked) {
        r = await core.from('app_access').upsert({ user_id: t.dataset.u, app_slug: t.dataset.app });
      } else {
        r = await core.from('app_access').delete().eq('user_id', t.dataset.u).eq('app_slug', t.dataset.app);
      }
      if (r.error) { t.checked = !t.checked; t.disabled = false; hint.textContent = R.friendly(r.error); return; }
      if (t.dataset.all) adminPanel(); else t.disabled = false;
    });
  }

  home().catch(function (err) {
    app.innerHTML = '<div class="panel notice"><h2>Something went wrong</h2><p>' + esc(R.friendly(err)) + '</p></div>';
  });
})();
