/* Rexius Products — the supplier tag every tab shares.
   A colored tag with the supplier's name that opens its profile on the
   Suppliers tab. Each supplier gets a steady hue from its id, so the same
   supplier looks the same on every tab; Rexius (made in-house) is the brand
   green. Clicks on any [data-sup] anywhere on the page open the profile. */
(function () {
  'use strict';
  var esc = function (s) { return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; }); };
  function hue(id) { var h = 0, s = String(id || ''); for (var i = 0; i < s.length; i++) h = (h * 31 + s.charCodeAt(i)) % 360; return h; }
  function isRexius(name) { return /^rexius$/i.test(String(name || '').trim()); }
  /* sup: {id, name}; opts: {primary, plain}. A supplier with no id (a typed name) is a plain grey tag. */
  function tag(sup, opts) {
    opts = opts || {};
    if (!sup || !sup.name) return '';
    var cls = 'stag' + (isRexius(sup.name) ? ' rexius' : '') + (opts.primary ? ' primary' : '') + (sup.id ? '' : ' loose');
    var title = isRexius(sup.name) ? 'Made by Rexius' : (opts.primary ? 'Primary supplier — open profile' : (sup.id ? 'Open supplier profile' : 'Typed name; not linked to a profile yet'));
    var inner = esc(sup.name) + (opts.primary ? ' <span class="star">★</span>' : '');
    if (!sup.id) return '<span class="' + cls + '" title="' + esc(title) + '">' + inner + '</span>';
    return '<a class="' + cls + '" href="#suppliers" data-sup="' + esc(sup.id) + '" style="--h:' + hue(sup.id) + '" title="' + esc(title) + '">' + inner + '</a>';
  }
  document.addEventListener('click', function (e) {
    var a = e.target.closest('a[data-sup]'); if (!a) return;
    var id = a.dataset.sup;
    setTimeout(function () { if (window.RexiusSuppliers) window.RexiusSuppliers.open(id); }, 0);
  });
  window.RexiusSupTag = Object.freeze({ tag: tag, hue: hue, isRexius: isRexius });
})();
