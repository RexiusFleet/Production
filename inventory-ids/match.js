/* Rexius Inventory IDs: suggest items from the company inventory list (core.inventory_items) for an
   ingredient line, by comparing names. 'sure' = the names say the same thing and nothing else comes close. */
(function (root) {
  var STOP = { rexius: 1, the: 1, brand: 1, comp: 1, bulk: 1, mulch: 1, 'in': 1, crushed: 1, quarry: 1, rock: 1, bag: 1, bale: 1, tote: 1, jumbo: 1, and: 1, of: 1, a: 1, premier: 1, profile: 1, certified: 1, inventory: 1, all: 1 };
  var SAME = { fibre: 'fiber', vemiculite: 'vermiculite', coconut: 'coir', deco: 'decobark', nugget: 'nuggets', casting: 'castings', shaving: 'shavings', fine: 'fines' };
  function tokens(s) {
    var t = String(s || '').toLowerCase().replace(/[™®©]/g, '').replace(/(\d)\s*"/g, '$1 ').replace(/cu\.?\s*ft\.?|cuft|\bcf\b|(\d)\s*ft\b/g, '$1 cf ')
      .replace(/(\d(?:\.\d+)?)\s+cf/g, '$1cf').replace(/[^a-z0-9\/.]+/g, ' ').replace(/\.(?!\d)/g, ' ').trim().split(/\s+/), out = {};
    t.forEach(function (w) {
      if (w.length > 3 && /[^s]s$/.test(w)) w = w.slice(0, -1);
      w = SAME[w] || w;
      if (w && !STOP[w]) out[w] = 1;
    });
    return Object.keys(out);
  }
  function score(a, b) {
    if (!a.length || !b.length) return 0;
    var hit = a.filter(function (w) { return b.indexOf(w) !== -1; });
    if (!hit.some(function (w) { return /[a-z]{3}/.test(w) && !/^\d/.test(w); })) return 0;
    /* a size on both sides that disagrees (55cf against 64cf) is a different item */
    var sa = a.filter(function (w) { return /^\d.*cf$/.test(w) || /^\d+\/\d+$/.test(w); }), sb = b.filter(function (w) { return /^\d.*cf$/.test(w) || /^\d+\/\d+$/.test(w); });
    var clash = sa.length && sb.length && !sa.some(function (w) { return sb.indexOf(w) !== -1; });
    var union = a.length + b.length - hit.length, s = 0.5 * hit.length / union + 0.5 * hit.length / Math.min(a.length, b.length);
    return clash ? s * 0.6 : s;
  }
  /* items: [{ id, descr }]. Returns the best few for one line, best first: [{ id, descr, score, sure }] */
  function suggest(line, items, max) {
    var a = tokens(line), list = [];
    items.forEach(function (it) {
      if (/do not use/i.test(it.descr)) return;
      var b = it.tok || (it.tok = tokens(it.descr)), s = score(a, b);
      if (s >= 0.6) list.push({ id: it.id, descr: it.descr, score: s });
    });
    list.sort(function (x, y) { return y.score - x.score; });
    if (list.length) list[0].sure = list[0].score >= 0.99 && (list.length === 1 || list[1].score < 0.8);
    return list.slice(0, max || 2);
  }
  root.RexiusInvMatch = { tokens: tokens, suggest: suggest };
})(typeof window !== 'undefined' ? window : globalThis);
