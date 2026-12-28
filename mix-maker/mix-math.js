/* Rexius Mix Maker — the math, with nothing about the page in it, so it can be
   checked on its own (see the worked examples at the bottom of each rule).

   The order of work for one order, the same as the yard does it:
     1. Finished yards            what the customer receives
     2. Mix multiplier            bulk material shrinks when blended, so the raw
                                  blend is finished yards × multiplier
     3. Batch count               raw blend ÷ the biggest batch the blender takes
     4. Recipe % per ingredient   → raw yards per ingredient → per batch
     5. Packages                  a packaged material (peat, perlite) is picked by
                                  its recipe name, from one supplier or from any.
                                  Each batch gets whole packages only: the mix of
                                  package sizes that lands closest to the recipe,
                                  with the next step down and the next step up
                                  offered whenever the recipe can't be hit exactly.
     6. Additives                 dosed to FINISHED yards. The multiplier never
                                  touches them.
     7. Price                     ingredients + production charges, margin on top,
                                  freight and other additions passed through.     */
var MixMath = (function () {
  'use strict';
  var EPS = 1e-9, CF_PER_YARD = 27;
  var WHOLE = { bag: true, tote: true, bale: true, 'jumbo bale': true };

  function n(v) { return v == null || v === '' ? null : Number(v); }
  function ok(v) { return v != null && isFinite(v); }
  function round(v, places) { var f = Math.pow(10, places); return Math.round((v + (v >= 0 ? EPS : -EPS)) * f) / f; }
  function money(v) { return round(v, 2); }
  function norm(s) { return String(s == null ? '' : s).toLowerCase().replace(/[™®©]/g, '').replace(/[^a-z0-9]+/g, ' ').trim(); }
  /* Sold by the whole package: anything that is not loose by the yard or weighed by the pound.
     The word itself (bag, bale, pallet …) comes from how the item is counted. */
  function isWhole(pkg) { return !!pkg && pkg !== 'yard' && pkg !== 'lb' && pkg !== 'unit'; }

  /* ---------- batches ---------- */
  function rawYards(finished, multiplier) { return finished * (multiplier || 1); }
  /* 66 raw yards with a 20 yard blender → 4 batches. 40 → 2. 20 → 1. */
  function suggestBatches(raw, maxBatchYards) {
    if (!(raw > 0) || !(maxBatchYards > 0)) return 1;
    return Math.max(1, Math.ceil(raw / maxBatchYards - EPS));
  }
  /* One line's amount for one batch. Packages round UP so no batch runs short:
     23 bags over 10 batches → 3. 13 over 3 → 5. 100 yards over 3 → 33.3333. */
  function perBatch(total, batches, whole) {
    var v = round(total / Math.max(1, batches), 4);
    return whole ? Math.ceil(v - EPS) : v;
  }

  /* ---------- two package sizes: whole large ones first, then small ----------
     189.2 cu ft per batch, 60 cu ft totes, 4 cu ft bags → 3 totes + 2.3 bags.
     160 cu ft → 2 totes + 10 bags.  40 cu ft → 0 totes + 10 bags.              */
  function decompose(cfPerBatch, largeCf, smallCf) {
    var large = Math.max(0, Math.floor(cfPerBatch / largeCf + EPS));
    var rest = Math.max(0, cfPerBatch - large * largeCf);
    return { large: large, smallSuggested: rest / smallCf };
  }
  /* The whole number used until someone sets their own: round up, and treat a
     trace (under 0.05 of a package) as none. */
  function defaultSmall(suggested) { return suggested < 0.05 ? 0 : Math.ceil(suggested - EPS); }

  /* Which ingredients come in two package sizes. Two rows with the same name,
     both whole packages with a known size, are one ingredient to the mixer. */
  function families(ingredients) {
    var groups = {}, byId = {};
    ingredients.forEach(function (i) {
      if (i.basis !== 'volume' || !isWhole(i.package) || !(n(i.yards_per_package) > 0) || i.active === false) return;
      (groups[norm(i.name)] = groups[norm(i.name)] || []).push(i);
    });
    Object.keys(groups).forEach(function (k) {
      var g = groups[k].slice().sort(function (a, b) { return n(b.yards_per_package) - n(a.yards_per_package); });
      if (g.length < 2 || n(g[0].yards_per_package) === n(g[1].yards_per_package)) return;
      var fam = { large: g[0], small: g[1] };
      g.forEach(function (i) { byId[i.id] = fam; });
    });
    return byId;
  }

  /* ---------- packaged materials, picked by recipe name ----------
     Everything on the Fertilizers list that is sold by the whole package and
     shares a recipe name is one ingredient: "Peat Moss" may be a 1.5 cu ft bag,
     a 3 cu ft bale, a 10 cu ft bale and a 20 cu ft bale from two suppliers.    */
  /* Chosen packages are kept per size worked on: "60x4" is a 60 yd mix in 4 batches. */
  function packKey(yards, batches) { return String(round(Number(yards) || 0, 2)) + 'x' + String(batches); }
  function groupKey(name) { return 'n:' + norm(name); }
  function isGroupKey(id) { return String(id).indexOf('n:') === 0; }
  /* Cubic feet in one package. Entered in cu ft; older rows only have yards. */
  function packCf(i) {
    var cf = n(i.package_cf);
    if (ok(cf) && cf > 0) return cf;
    var y = n(i.yards_per_package);
    return ok(y) && y > 0 ? round(y * CF_PER_YARD, 2) : null;
  }
  /* Additives dosed by the pound work the same way once one recipe name is stocked from
     more than one supplier: the name is picked, then one supplier or any. With `all`, every
     by-the-pound name is returned, so a saved line still resolves if the suppliers change. */
  function groups(ingredients, all) {
    var out = {}, lb = {};
    (ingredients || []).forEach(function (i) {
      if (i.source !== 'fert' || i.active === false) return;
      var k = groupKey(i.name);
      if (i.basis === 'weight') { (lb[k] = lb[k] || { key: k, name: i.name, basis: 'weight', items: [] }).items.push(i); return; }
      if (i.basis !== 'volume' || !isWhole(i.package) || !packCf(i)) return;
      (out[k] = out[k] || { key: k, name: i.name, basis: 'volume', items: [] }).items.push(i);
    });
    Object.keys(lb).forEach(function (k) { if (!out[k] && (all || lb[k].items.length > 1)) out[k] = lb[k]; });
    return out;
  }
  function suppliersOf(group) {
    var seen = {}, list = [];
    ((group && group.items) || []).forEach(function (i) {
      var s = String(i.supplier || '').trim(), k = norm(s);
      if (k && !seen[k]) { seen[k] = 1; list.push(s); }
    });
    return list.sort(function (a, b) { return a.localeCompare(b); });
  }
  /* What a line may draw on: one supplier's packages, or anything stocked.
     Stock held for particular customers is only for those customers. When two
     items are the same size, the first one listed here is the one used: stock
     held for this customer, then the cheaper, then the one with more on hand. */
  function eligible(items, supplier, customerId) {
    var want = norm(supplier);
    function held(i) { return (i.reserved || []).length > 0; }
    return (items || []).filter(function (i) {
      if (want && norm(i.supplier) !== want) return false;
      return !held(i) || (!!customerId && i.reserved.indexOf(customerId) !== -1);
    }).sort(function (a, b) {
      var ca = n(a.cost), cb = n(b.cost);
      return packCf(b) - packCf(a) || (held(b) ? 1 : 0) - (held(a) ? 1 : 0) ||
        (ok(ca) ? ca : Infinity) - (ok(cb) ? cb : Infinity) || (n(b.onHand) || 0) - (n(a.onHand) || 0);
    });
  }

  /* ---------- whole packages closest to a volume ----------
     Given the cu ft one batch calls for and the package sizes allowed, find the
     largest volume at or under it and the smallest at or over it that whole
     packages can make, each with the fewest packages (so big ones first).
       sizes 1.5, 3, 10, 20   wanted 4.5  → exactly 4.5: one 3 + one 1.5
                              wanted 4    → 3 (one 3)  or  4.5 (one 3 + one 1.5)
                              wanted 1    → nothing under it; 1.5 over it
     Worked in hundredths of a cubic foot so 1.5 + 3 is exactly 4.5. A recipe
     percent is typed to a few decimals, so a volume within a hair of what was
     asked for (4.501 for 4.5) counts as hitting it exactly.                    */
  /* The amounts whole packages can be taken in, largest first. A size marked `half` may also be taken as
     half a package (a jumbo bale split between two batches). */
  function coinsOf(sizes) {
    var seen = {}, coins = [];
    (sizes || []).forEach(function (s, idx) {
      var u = Math.round(Number(s.cf) * 100);
      if (u > 0 && !seen[u]) { seen[u] = 1; coins.push({ u: u, idx: idx, full: u }); }
    });
    (sizes || []).forEach(function (s, idx) {
      var u = Math.round(Number(s.cf) * 100), h = Math.round(u / 2);
      if (s.half && h > 0 && !seen[h]) { seen[h] = 1; coins.push({ u: h, idx: idx, full: u, half: true }); }
    });
    return coins.sort(function (a, b) { return b.u - a.u; });
  }
  /* Counts per coin as packages per size: a half coin is half a package of its size. */
  function partsOf(coins, counts) {
    var by = {}, parts = [];
    coins.forEach(function (k, j) {
      if (!(counts[j] > 0)) return;
      if (!by[k.idx]) { by[k.idx] = { index: k.idx, cf: k.full / 100, count: 0 }; parts.push(by[k.idx]); }
      by[k.idx].count += counts[j] * (k.half ? 0.5 : 1);
    });
    return parts;
  }
  /* A short list of ways to take about `targetCf` a batch from the sizes stocked: one size, or two sizes
     together, within a fifth of the target either side. Closest first, with a nudge toward fewer packages. */
  function packOptionsIn(targetCf, sizes, limit, win) {
    var T = Number(targetCf) || 0, list = [], seen = {}, uniq = [], sz = {};
    (sizes || []).forEach(function (s, idx) { var cf = Number(s.cf), k = Math.round(cf * 100); if (cf > 0 && !sz[k]) { sz[k] = 1; uniq.push({ idx: idx, cf: cf, step: s.half ? 0.5 : 1 }); } });
    if (!(T > 0) || !uniq.length) return [];
    function add(parts) {
      parts = parts.filter(function (p) { return p.count > 0; }); if (!parts.length) return;
      var cf = parts.reduce(function (t, p) { return t + p.count * p.cf; }, 0); if (cf < T * (1 - win) - 1e-9 || cf > T * (1 + win) + 1e-9) return;
      var key = parts.map(function (p) { return p.index + ':' + p.count; }).sort().join(',');
      if (seen[key]) return; seen[key] = 1;
      var n = parts.reduce(function (t, p) { return t + Math.ceil(p.count); }, 0);
      list.push({ cf: round(cf, 2), parts: parts, packages: n, score: Math.abs(cf - T) / T + 0.02 * (parts.length - 1) + 0.012 * n });   /* every package opened counts against an option, so towers and jumbos lead and long runs of small bales fall back */
    }
    uniq.forEach(function (a) {
      var max = Math.ceil(T * (1 + win) / a.cf / a.step) * a.step, from = Math.max(0, Math.floor((T * (1 - win) / a.cf - 60 * a.step) / a.step) * a.step), q, lone = T / a.cf;
      [Math.floor(lone / a.step) * a.step, Math.ceil(lone / a.step) * a.step].forEach(function (c) { add([{ index: a.idx, cf: a.cf, count: c }]); });
      for (q = Math.max(a.step, from); q <= max + 1e-9 && q * a.cf < T * (1 + win); q += a.step) {
        uniq.forEach(function (b) {
          if (b.cf >= a.cf) return;
          var rem = (T - q * a.cf) / b.cf; if (rem <= 0) return;
          [Math.floor(rem / b.step) * b.step, Math.ceil(rem / b.step) * b.step].forEach(function (c) { add([{ index: a.idx, cf: a.cf, count: q }, { index: b.idx, cf: b.cf, count: c }]); });   /* the second size may be a half bale too */
        });
      }
    });
    /* the same volume more than one way: keep the way that opens the fewest packages */
    var best = {};
    list.forEach(function (x) { var k = Math.round(x.cf * 100), b = best[k]; if (!b || x.packages < b.packages || (x.packages === b.packages && x.parts.length < b.parts.length)) best[k] = x; });
    list = Object.keys(best).map(function (k) { return best[k]; });
    list.sort(function (x, y) { return x.score - y.score; });
    /* A long run of a small package (more than six of anything but the biggest size) is a last resort:
       shown only when there are few other ways, and then only the best one or so. */
    var biggest = uniq.reduce(function (m, u) { return Math.max(m, u.cf); }, 0);
    function longRun(x) { return x.parts.some(function (p) { return p.count > 6 && p.cf < biggest - 1e-9; }); }
    var lead = list.filter(function (x) { return !longRun(x); }), runs = list.filter(longRun);
    list = lead.concat(runs.slice(0, lead.length >= 4 ? 0 : lead.length >= 2 ? 1 : 3));
    var top = list.slice(0, limit || 5);
    /* always offer something under and something over, when there is one */
    [function (x) { return x.cf < T - 1e-9; }, function (x) { return x.cf > T + 1e-9; }].forEach(function (side) {
      if (!top.some(side)) { var extra = list.filter(side)[0]; if (extra) top[top.length - 1] = extra; }
    });
    return top.sort(function (x, y) { return y.cf - x.cf; });
  }
  /* Any mix of the sizes near the target; a small target against big packages widens the net until there
     is at least something to choose. */
  function packOptionsAny(targetCf, sizes, limit) {
    var wins = [0.2, 0.5, 1, 3], k, out = [];
    for (k = 0; k < wins.length && !out.length; k++) out = packOptionsIn(targetCf, sizes, limit, wins[k]);
    return out;
  }
  /* The options offered for a packaged ingredient. The big packages (towers, jumbos) come first:
       1. one size on its own, the nearest count of each;
       2. two big sizes together.
     Small packages (a fifth the size of the biggest, or less: the 3.8 cu ft bale) are for small batches, so
     they only appear when no big package comes within a fifth of the target, or as one top-up option when
     the big ones all miss by more than a tenth. */
  function packOptions(targetCf, sizes, limit) {
    var T = Number(targetCf) || 0, uniq = [], sz = {};
    (sizes || []).forEach(function (s, idx) { var cf = Number(s.cf), k = Math.round(cf * 100); if (cf > 0 && !sz[k]) { sz[k] = 1; uniq.push({ idx: idx, cf: cf, step: s.half ? 0.5 : 1 }); } });
    if (!(T > 0) || !uniq.length) return [];
    var biggest = uniq.reduce(function (m, u) { return Math.max(m, u.cf); }, 0);
    var bigs = uniq.filter(function (u) { return uniq.length === 1 || u.cf > biggest * 0.2 + 1e-9; }).sort(function (x, y) { return y.cf - x.cf; });
    function near(cf) { return cf >= T * 0.8 - 1e-9 && cf <= T * 1.2 + 1e-9; }
    function opt(parts) { var cf = parts.reduce(function (t, p) { return t + p.count * p.cf; }, 0); return { cf: round(cf, 2), parts: parts, packages: parts.reduce(function (t, p) { return t + Math.ceil(p.count); }, 0), off: Math.abs(cf - T) / T }; }
    var singles = [], mixed = {}, a, b, q, c;
    bigs.forEach(function (u) {
      var lone = T / u.cf, best = null;
      [Math.floor(lone / u.step) * u.step, Math.ceil(lone / u.step) * u.step].forEach(function (n) {
        if (!(n > 0) || !near(n * u.cf)) return;
        var o = opt([{ index: u.idx, cf: u.cf, count: n }]); if (!best || o.off < best.off) best = o;
      });
      if (best) singles.push(best);
    });
    for (a = 0; a < bigs.length; a++) for (b = a + 1; b < bigs.length; b++) {
      for (q = bigs[a].step; q * bigs[a].cf < T * 1.2; q += bigs[a].step) {
        var rem = (T - q * bigs[a].cf) / bigs[b].cf;
        [Math.floor(rem / bigs[b].step) * bigs[b].step, Math.ceil(rem / bigs[b].step) * bigs[b].step].forEach(function (n) {
          if (!(n > 0)) return;
          var o = opt([{ index: bigs[a].idx, cf: bigs[a].cf, count: q }, { index: bigs[b].idx, cf: bigs[b].cf, count: n }]); if (!near(o.cf)) return;
          var k = Math.round(o.cf * 100), had = mixed[k]; if (!had || o.packages < had.packages) mixed[k] = o;   /* the same volume two ways: fewest packages */
        });
      }
    }
    var mixes = Object.keys(mixed).map(function (k) { return mixed[k]; }).sort(function (x, y) { return (x.off + 0.012 * x.packages) - (y.off + 0.012 * y.packages); });
    singles.sort(function (x, y) { return x.off - y.off; });
    var max = limit || 6, out = singles.slice(0, max).concat(mixes.slice(0, Math.max(0, Math.min(3, max - singles.length))));
    if (!out.length) return packOptionsAny(T, sizes, limit);                 /* a small batch: only the small packages reach it */
    if (bigs.length < uniq.length && out.every(function (o) { return o.off > 0.1; })) {
      var topUp = packOptionsAny(T, sizes, 8).filter(function (o) { return Math.abs(o.cf - T) / T <= 0.1; }).sort(function (x, y) { return Math.abs(x.cf - T) - Math.abs(y.cf - T); })[0];
      if (topUp) out.push({ cf: topUp.cf, parts: topUp.parts });
    }
    return out.map(function (o) { return { cf: o.cf, parts: o.parts }; });
  }
  function fit(targetCf, sizes) {
    var coins = coinsOf(sizes);
    if (!coins.length) return null;
    var T = Math.max(0, Number(targetCf) || 0) * 100, big = coins[0].u, small = coins[coins.length - 1].u;
    /* A very large amount: set aside whole largest packages first, then fit the rest. */
    var WINDOW = 40000, pre = T > WINDOW ? Math.floor((T - WINDOW / 2) / big) : 0, rem = T - pre * big;
    var tol = Math.max(2, T * 0.0005), lo = Math.floor(rem + 1e-6), hiWant = Math.ceil(rem - 1e-6), top = Math.ceil(rem + tol) + small;
    var cnt = new Int32Array(top + 1), from = new Int16Array(top + 1), BIGN = 1e9, v, c;
    for (v = 1; v <= top; v++) {
      cnt[v] = BIGN; from[v] = -1;
      for (c = 0; c < coins.length; c++) {
        if (coins[c].u <= v && cnt[v - coins[c].u] + 1 < cnt[v]) { cnt[v] = cnt[v - coins[c].u] + 1; from[v] = c; }
      }
    }
    function build(at) {
      var counts = coins.map(function () { return 0; }), x = at;
      while (x > 0) { counts[from[x]]++; x -= coins[from[x]].u; }
      counts[0] += pre;
      return { cf: (at + pre * big) / 100, parts: partsOf(coins, counts) };
    }
    var d = lo, u = hiWant, hit = -1, x;
    for (x = Math.max(T > 1e-9 ? 1 : 0, Math.ceil(rem - tol)); x <= Math.floor(rem + tol); x++) {   /* close enough to call exact */
      if (cnt[x] < BIGN && (hit < 0 || Math.abs(x - rem) < Math.abs(hit - rem))) hit = x;
    }
    if (hit >= 0) d = u = hit;
    else { while (d > 0 && cnt[d] >= BIGN) d--; while (cnt[u] >= BIGN) u++; }
    var down = build(d), up = build(u);
    return { down: down, up: up, exact: d === u, smallest: small / 100 };
  }
  /* What you would open to take a partial amount from: the fewest whole packages that hold at
     least the amount without leaving more than a quarter of it over.
       91 cu ft with 99 and 6.84 cu ft bales → one 99, not fourteen 6.84s
       10.8 cu ft with 1.5, 3, 10, 20        → a 10 and a 1.5, not a 20
     Among answers with the same number of packages, the one with the least left over.
     Nothing that close → null, and the caller falls back to the next whole amount up. */
  function fewest(targetCf, sizes) {
    var coins = coinsOf(sizes);
    var T = Math.round(Math.max(0, Number(targetCf) || 0) * 100), cap = Math.floor(T * 1.25);
    if (!coins.length || !(T > 0) || cap > 3e6) return null;
    var cnt = new Int32Array(cap + 1), from = new Int8Array(cap + 1), BIGN = 1e9, v, c, best = -1;
    for (v = 1; v <= cap; v++) {
      cnt[v] = BIGN; from[v] = -1;
      for (c = 0; c < coins.length; c++) if (coins[c].u <= v && cnt[v - coins[c].u] + 1 < cnt[v]) { cnt[v] = cnt[v - coins[c].u] + 1; from[v] = c; }
      if (v >= T && cnt[v] < BIGN && (best < 0 || cnt[v] < cnt[best])) best = v;
    }
    if (best < 0) return null;
    var counts = coins.map(function () { return 0; }), x = best;
    while (x > 0) { counts[from[x]]++; x -= coins[from[x]].u; }
    return { cf: best / 100, parts: partsOf(coins, counts) };
  }
  /* Which of the two to use. "nearest" never picks nothing at all, and a dead
     heat goes up so no batch runs short. */
  function pickFit(f, mode, targetCf) {
    if (f.exact) return 'down';
    if (!(f.down.cf > 0)) return 'up';
    if (mode === 'down' || mode === 'up') return mode;
    return targetCf - f.down.cf < f.up.cf - targetCf - 1e-9 ? 'down' : 'up';
  }

  /* ---------- the manifest: every line of one order ----------
     input: { lines:[{ingredient_id, amount, use_large}], ingredients:[…],
              yards, multiplier, batches, customerId,
              overrides:{ ingredient_id: packages per batch, or 'down' | 'up' | 'nearest' } }
     A line for a packaged material picked by name is
       { ingredient_id: 'n:<name>', name, supplier ('' = any), round, amount }
     Every row carries its total, its per-batch amount, and its cost.           */
  function manifest(input) {
    var byId = {}, fam = families(input.ingredients), grp = groups(input.ingredients, true);
    input.ingredients.forEach(function (i) { byId[i.id] = i; });
    var Y = Number(input.yards) || 0, m = Number(input.multiplier) || 1, B = Math.max(1, Math.round(Number(input.batches) || 1));
    var over = input.overrides || {}, raw = rawYards(Y, m);
    /* A bulk line may carry its own loss factor (line.factor, 0.5 to 3); otherwise it takes the mix's. */
    function fOf(l) { var f = Number(l.factor); return f >= 0.5 && f <= 3 ? f : m; }
    function rawOf(l) { return Y * fOf(l); }
    /* input.exact: the recipe is used as written. Where an amount does not come to whole packages
       (or whole steps) the row is marked partial and carries the whole-package amounts either side
       as row.fit, each with the recipe amount that would give it. A line set to round 'down' or
       'up', or an order override of 'down' | 'up' | 'nearest', still rounds to whole packages. */
    function modeOf(l) {
      var o = over[l.ingredient_id];
      if (o === 'down' || o === 'up' || o === 'nearest') return o;
      if (l.round === 'down' || l.round === 'up') return l.round;
      return input.exact ? 'exact' : 'nearest';
    }
    function fitOf(unit, per, down, up, toAmount) {
      function side(q) { return q > 0 ? { qty: round(q, 4), amount: round(toAmount(q), 6) } : null; }
      return { unit: unit, per: round(per, 4), down: side(down), up: side(up), side: side };
    }
    /* say which packages each whole-package amount is, and add the fewest-packages answer when it is a third one */
    function finish(ft, f, few, packs) {
      if (ft.down) ft.down.packs = packs(f.down);
      if (ft.up) ft.up.packs = packs(f.up);
      if (few && Math.abs(few.cf - f.up.cf) > 0.005) { ft.few = ft.side(few.cf); ft.few.packs = packs(few); }
      delete ft.side;
    }
    function pctFor(l) { var rw = rawOf(l); return function (ydPerBatch) { return rw > 0 ? ydPerBatch * B / rw * 100 : 0; }; }
    function doseFor(lbPerBatch) { return Y > 0 ? lbPerBatch * B / Y : 0; }
    /* a quantity taken in steps: the step under, the step over, and which one to use */
    function stepped(per, step, mode) {
      var dn = Math.floor(per / step + 1e-9) * step, up = Math.ceil(per / step - 1e-9) * step, on = Math.abs(dn - up) < 1e-9;
      if (on) return { each: per, on: true, down: dn, up: up };
      if (mode === 'exact') return { each: per, on: false, down: dn, up: up };
      var each = mode === 'down' ? (dn > 0 ? dn : up) : mode === 'up' ? up : Math.max(step, Math.round(per / step + 1e-9) * step);
      return { each: each, on: false, down: dn, up: up, rounded: true };
    }
    var out = { rows: [], finishedYards: Y, multiplier: m, batches: B, rawYards: round(raw, 4), rawPerBatch: round(raw / B, 4),
                pct: 0, cost: 0, complete: true, unchecked: false, lbs: 0, lbsKnown: true };

    (input.lines || []).forEach(function (l) {
      if (isGroupKey(l.ingredient_id)) { groupRow(l); return; }
      var ing = byId[l.ingredient_id]; if (!ing) return;
      var amount = Number(l.amount), cost = n(ing.cost), ypp = n(ing.yards_per_package), lbsYd = n(ing.lbs_per_yard);
      var row = { ingredient_id: ing.id, name: ing.name, basis: ing.basis, amount: amount, note: ing.notes || '', cost: null };
      if (ing.needs_cost_check) out.unchecked = true;

      if (ing.basis === 'weight') {                      /* pounds per FINISHED yard */
        byPound(row, ing, amount, modeOf(l));
      } else if (ing.basis === 'per_yard') {             /* applied to every FINISHED yard */
        row.kind = 'per_yard'; row.forYards = Y;
        row.cost = ok(cost) ? Y * cost : null;
      } else {
        out.pct += amount;
        var yards = rawOf(l) * amount / 100, f = fam[ing.id]; row.factor = fOf(l);
        var split = f && l.use_large !== false, pkgIng = f && !split ? f.small : ing;
        if (split) {                                     /* whole large packages, then whole small ones */
          var L = f.large, S = f.small, d = decompose(yards * CF_PER_YARD / B, n(L.yards_per_package) * CF_PER_YARD, n(S.yards_per_package) * CF_PER_YARD);
          var o = over[l.ingredient_id], small = ok(n(o)) && n(o) >= 0 ? Math.round(n(o)) : defaultSmall(d.smallSuggested);
          row.kind = 'split'; row.suggested = round(d.smallSuggested, 1); row.overridden = ok(n(o));
          row.parts = [{ package: L.package, perBatch: d.large, total: d.large * B }, { package: S.package, perBatch: small, total: small * B }];
          row.yards = round(B * (d.large * n(L.yards_per_package) + small * n(S.yards_per_package)), 4);
          row.cost = ok(n(L.cost)) && ok(n(S.cost)) ? B * (d.large * n(L.cost) + small * n(S.cost)) : (d.large === 0 && ok(n(S.cost)) ? B * small * n(S.cost) : null);
          if (L.needs_cost_check || S.needs_cost_check) out.unchecked = true;
          lbsYd = n(S.lbs_per_yard) != null ? n(S.lbs_per_yard) : n(L.lbs_per_yard);
        } else if (isWhole(pkgIng.package)) {            /* one package size: whole packages per batch */
          var py = n(pkgIng.yards_per_package), need = py ? yards / py : null;
          var o2 = over[l.ingredient_id], each = need == null ? null : ok(n(o2)) && n(o2) >= 0 ? Math.round(n(o2)) : perBatch(need, B, true);
          row.kind = 'package'; row.overridden = ok(n(o2)); row.suggested = need == null ? null : round(need / B, 1);
          row.parts = each == null ? [] : [{ package: pkgIng.package, perBatch: each, total: each * B }];
          row.yards = each == null ? round(yards, 4) : round(each * B * py, 4);
          row.cost = each != null && ok(n(pkgIng.cost)) ? each * B * n(pkgIng.cost) : null;
          if (pkgIng.needs_cost_check) out.unchecked = true;
          lbsYd = n(pkgIng.lbs_per_yard);
        } else {                                         /* loose material: yards */
          var stepY = n(ing.min_yards), perY = yards / B;  /* taken in steps: a quarter-yard bucket, a whole tote */
          var inCf = l.unit === 'cf' && !!ing.measure_in_cf;   /* measured by the cubic foot: taken as typed, no yard steps */
          if (inCf) row.unit = 'cf';
          var inLb = l.unit === 'lb' && !!ing.measure_in_lbs && !!lbsYd;   /* set by weight: the pounds typed stand, no yard steps */
          if (inLb) row.unit = 'lb';
          if (!inCf && !inLb && ok(stepY) && stepY > 0 && perY > 0) {
            var sy = stepped(perY, stepY, modeOf(l)), eachY = sy.each;
            row.minYards = stepY; row.targetYards = round(perY, 4); row.rounded = !!sy.rounded && Math.abs(eachY - perY) > 0.0005;
            if (!sy.on && !sy.rounded && Math.min(perY - sy.down, sy.up - perY) > 0.0005) { row.partial = true; row.fit = fitOf('yd', perY, sy.down, sy.up, pctFor(l)); delete row.fit.side; }
            yards = eachY * B;
          }
          row.kind = 'yards'; row.yards = round(yards, 4); row.perBatchYards = round(yards / B, 4);
          if (ing.package === 'unit' && ypp) row.units = round(yards / ypp, 2);
          row.cost = ok(cost) && ypp ? yards * cost / ypp : null;
          if (ing.measure_in_lbs && lbsYd) {             /* crew weighs it: whole pounds */
            row.kind = 'weighed'; row.totalLbs = Math.round(yards * lbsYd); row.perBatchLbs = Math.round(yards / B * lbsYd);
          }
        }
        if (lbsYd) out.lbs += row.yards * lbsYd; else out.lbsKnown = false;
      }
      if (row.cost == null) out.complete = false; else { out.cost += row.cost; row.cost = money(row.cost); }
      out.rows.push(row);
    });
    function byPound(row, ing, amount, mode) {
      row.kind = 'lbs';
      var perLb = Y * amount / B, step = n(ing.min_lbs), cost = n(ing.cost);
      if (ok(step) && step > 0 && perLb > 0) {           /* weighed out in steps: whole 50 lb bags, or to the pound */
        var sl = stepped(perLb, step, mode || 'nearest'), each = sl.each;
        row.minLbs = step; row.targetLbs = round(perLb, 2); row.rounded = !!sl.rounded && Math.abs(each - perLb) > 0.005;
        if (!sl.on && !sl.rounded && Math.min(perLb - sl.down, sl.up - perLb) > 0.005) { row.partial = true; row.fit = fitOf('lb', perLb, sl.down, sl.up, doseFor); delete row.fit.side; }
        row.perBatchLbs = round(each, 2); row.totalLbs = round(each * B, 2);
      } else { row.totalLbs = round(Y * amount, 2); row.perBatchLbs = round(Y * amount / B, 2); }
      row.cost = ok(cost) ? row.totalLbs * cost : null;
      out.lbs += row.totalLbs;
    }
    /* An additive picked by name: one supplier's stock, or any. Of the lines it may draw on,
       it uses the one held for this customer, then the cheaper, then the one with more on hand. */
    function poundGroupRow(l, g) {
      var amount = Number(l.amount), sup = String(l.supplier || '').trim(), items = eligible(g.items, sup, input.customerId);
      /* "Draw from" one package only (totes, not bags) at this size: nothing else is considered, so an amount that is
         not whole packages is a part of that package, never topped up from another. */
      var onlyId = ((l.packs || {})[packKey(Y, B)] || {})._only, onlyItems = onlyId ? items.filter(function (x) { return x.id === onlyId; }) : [];
      if (onlyItems.length) items = onlyItems;
      var ing = items[0];
      var row = { ingredient_id: l.ingredient_id, name: l.name || g.name, basis: 'weight', kind: 'lbs', amount: amount, supplier: sup, cost: null, note: '' };
      if (onlyItems.length) row.only = onlyId;
      if (!ing) { row.missing = true; row.totalLbs = 0; row.perBatchLbs = 0; out.complete = false; out.rows.push(row); return; }
      /* Every line comes in whole packages (50 lb bags, 2000 lb totes): work out which packages
         a batch takes, closest to the recipe, the same way peat moss is filled from bales. */
      var perLb = Y * amount / B, sized = items.filter(function (x) { return n(x.min_lbs) > 0; });
      if (sized.length === items.length && perLb > 0) {
        var f = fit(perLb, sized.map(function (x) { return { cf: Number(x.min_lbs) }; })), pm = modeOf(l), part = pm === 'exact' && !f.exact;
        /* used as written: the packages to open are the next whole ones up, and only part of the last is used */
        var fewL = part ? fewest(perLb, sized.map(function (x) { return { cf: Number(x.min_lbs) }; })) : null;
        var ch = part ? (fewL || f.up) : f[pickFit(f, pm === 'exact' ? 'nearest' : pm, perLb)], cost = 0, known = true, scale = part ? perLb / ch.cf : 1;
        row.packs = ch.parts.map(function (p) {
          var it = sized[p.index], c = n(it.cost);
          if (ok(c)) cost += p.count * p.cf * c * B * scale; else known = false;
          if (it.needs_cost_check) out.unchecked = true;
          return { item_id: it.id, name: it.stockName || it.name, unit: it.unit || '', lbs: p.cf, perBatch: p.count, total: p.count * B };
        });
        var usedLb = part ? perLb : ch.cf;
        row.perBatchLbs = round(usedLb, 2); row.totalLbs = round(usedLb * B, 2); row.targetLbs = round(perLb, 2);
        row.minLbs = f.smallest; row.rounded = !part && Math.abs(ch.cf - perLb) > 0.005;
        if (part) {
          row.partial = true; row.fit = fitOf('lb', perLb, f.down.cf, f.up.cf, doseFor);
          var lbPacks = function (x) { return x.parts.map(function (p) { return { count: p.count, name: sized[p.index].stockName || sized[p.index].name, lbs: p.cf }; }); };
          finish(row.fit, f, fewL, lbPacks);
        }
        row.item_id = row.packs[0].item_id; row.stock = row.packs.map(function (p) { return p.perBatch + ' × ' + p.name; }).join(' + ');
        row.note = (sup ? sup + ' only · ' : suppliersOf(g).length > 1 ? 'Any supplier · ' : '') + 'Each batch: ' + (part ? qty2(perLb) + ' lb from ' : '') + row.stock;
        out.lbs += row.totalLbs;
        if (!known) out.complete = false; else { out.cost += cost; row.cost = money(cost); }
        out.rows.push(row); return;
      }
      byPound(row, ing, amount, modeOf(l));
      row.item_id = ing.id; row.stock = ing.stockName || ing.name; row.stockSupplier = ing.supplier || '';
      row.note = (sup ? sup + ' only' : suppliersOf(g).length > 1 ? 'Any supplier' : '') ;
      row.note = (row.note ? row.note + ' · ' : '') + row.stock;
      if (ing.needs_cost_check) out.unchecked = true;
      if (row.cost == null) out.complete = false; else { out.cost += row.cost; row.cost = money(row.cost); }
      out.rows.push(row);
    }
    /* A packaged material picked by name: whole packages per batch, closest to the recipe. */
    function groupRow(l) {
      if (grp[l.ingredient_id] && grp[l.ingredient_id].basis === 'weight') return poundGroupRow(l, grp[l.ingredient_id]);
      var g = grp[l.ingredient_id], amount = Number(l.amount), yards = rawOf(l) * amount / 100, target = yards * CF_PER_YARD / B;
      var row = { ingredient_id: l.ingredient_id, name: l.name || (g ? g.name : ''), basis: 'volume', kind: 'fit', amount: amount,
                  supplier: String(l.supplier || '').trim(), parts: [], cost: null, note: '', targetCf: round(target, 2), factor: fOf(l) };
      out.pct += amount;
      var items = g ? eligible(g.items, row.supplier, input.customerId) : [];
      /* Measured out by the cubic foot (worm castings): the package is how it is counted in stock, not a step
         the mix keeps to. Any amount is exact, and the packages are a fraction for inventory. */
      var loose = items.length > 0 && items.every(function (i) { return !!i.by_cf; });
      /* A half package is allowed when the batches come in pairs, so the whole mix takes whole packages. */
      var sizes = items.map(function (i) { return { cf: packCf(i), half: !!i.halves && B % 2 === 0 }; });
      /* Packages chosen for this size and number of batches stand in for the target: they are what goes in. */
      var chose = (l.packs || {})[packKey(Y, B)], picked = null;
      if (chose && items.length) {
        var pp = [], clean = true;
        items.forEach(function (i, idx) {
          var c = Number(chose[i.id]); if (!(c > 0)) return;
          pp.push({ index: idx, cf: packCf(i), count: c });
          if (Math.abs(c - Math.round(c)) > 1e-6 && !(sizes[idx].half && Math.abs(c * 2 - Math.round(c * 2)) < 1e-6)) clean = false;
        });
        if (pp.length) { picked = { cf: round(pp.reduce(function (t, p) { return t + p.count * p.cf; }, 0), 4), parts: pp, clean: clean }; row.wantCf = round(target, 2); target = picked.cf;   /* the target keeps the line's loss factor; the packages are the actual */ row.targetCf = round(target, 2); row.picked = true; }
      }
      var f = !items.length ? null : loose ? (function () { var x = { cf: round(target, 4), parts: target > 0 ? [{ index: 0, cf: packCf(items[0]), count: target / packCf(items[0]) }] : [] }; return { down: x, up: x, exact: true, smallest: 0 }; })()
        : picked && picked.clean ? { down: picked, up: picked, exact: true, smallest: 0 }
        : picked ? (function () {                       /* typed by hand and not whole: the sizes typed, opened to the next whole package */
            function at(fn) { var ps = picked.parts.map(function (p) { return { index: p.index, cf: p.cf, count: fn(p.count - 1e-9 * (fn === Math.ceil ? 1 : -1)) }; }).filter(function (p) { return p.count > 0; }); return { cf: round(ps.reduce(function (t, p) { return t + p.count * p.cf; }, 0), 4), parts: ps }; }
            return { down: at(Math.floor), up: at(Math.ceil), exact: false, smallest: 0 };
          })()
        : fit(target, sizes);
      if (loose) row.loose = true;
      if (!f) {                                          /* nothing stocked fits what was asked for */
        row.missing = true; row.yards = round(yards, 4); row.cf = null;
        out.complete = false; out.lbsKnown = false; out.rows.push(row); return;
      }
      /* packages typed by hand are what goes in, whatever rounding the line once asked for: a count that is not
         whole (3 towers over 4 batches) is used as typed and flagged, never rounded away to nothing */
      var asked = picked && !picked.clean ? 'exact' : modeOf(l), part = asked === 'exact' && !f.exact;
      var fewC = part && !picked ? fewest(target, sizes) : null;
      var use = part ? 'up' : pickFit(f, asked === 'exact' ? 'nearest' : asked, target), chosen = part ? (fewC || f.up) : f[use], cost = 0, costKnown = true, lbs = 0, lbsKnown = true;
      var scale = part ? target / chosen.cf : 1;        /* used as written: open the next whole packages up, use part of the last */
      function describe(x) { return { cf: x.cf, parts: x.parts.map(function (p) { return { package: items[p.index].package, cf: p.cf, perBatch: p.count }; }) }; }
      row.exact = f.exact; row.asked = asked; row.used = f.exact ? 'exact' : part ? 'partial' : use; row.cf = part ? round(target, 2) : chosen.cf;
      if (part) {
        row.partial = true; row.fit = fitOf('cf', target, f.down.cf, f.up.cf, function (cf) { return pctFor(l)(cf / CF_PER_YARD); });
        finish(row.fit, f, fewC, function (x) { return x.parts.map(function (p) { return { count: p.count, package: items[p.index].package, cf: p.cf, packed: items[p.index].packedCf || null }; }); });
      }
      row.options = { down: describe(f.down), up: describe(f.up) };
      row.short = [];
      chosen.parts.forEach(function (p) {
        var i = items[p.index], total = p.count * B, c = n(i.cost), w = n(i.lbs_per_yard);
        row.parts.push({ item_id: i.id, name: i.stockName || i.name, supplier: i.supplier || '', package: i.package, cf: p.cf, packed: i.packedCf || null, perBatch: p.count, total: total });
        if (ok(c)) cost += total * c * scale; else costKnown = false;
        if (i.needs_cost_check) out.unchecked = true;
        if (ok(w) && w > 0) lbs += total * p.cf / CF_PER_YARD * w * scale; else lbsKnown = false;
        /* Counted in packages (not pounds) and the last count is under what this takes. */
        if (ok(n(i.onHand)) && !/^(lb|lbs|pound|pounds)$/i.test(String(i.unit || '').trim()) && total > n(i.onHand) + EPS)
          row.short.push({ name: i.stockName || i.name, need: total, have: n(i.onHand) });
      });
      row.yards = round(B * (part ? target : chosen.cf) / CF_PER_YARD, 4);
      row.actualPct = rawOf(l) > 0 ? round(row.yards / rawOf(l) * 100, 2) : null;
      if (!loose && target > 0) row.packOptions = packOptions(row.wantCf != null ? row.wantCf : target, sizes, 6).map(function (o) { return { cf: o.cf, parts: o.parts.map(function (p) { var i = items[p.index]; return { item_id: i.id, package: i.package, cf: p.cf, packed: i.packedCf || null, count: p.count, cost: n(i.cost) }; }) }; });
      var names = [];
      row.parts.forEach(function (p) { if (names.indexOf(p.name) === -1) names.push(p.name); });
      var lead = row.supplier ? row.supplier + ' only' : suppliersOf(g).length > 1 ? 'Any supplier' : '';
      row.note = lead + (names.length ? (lead ? ' · ' : '') + names.join(', ') : '');
      if (lbsKnown) out.lbs += lbs; else out.lbsKnown = false;
      if (costKnown) { out.cost += cost; row.cost = money(cost); } else out.complete = false;
      out.rows.push(row);
    }
    function qty2(v) { return String(round(v, 2)); }
    /* The loss factor the mix really has: the yards of bulk material that go in for each finished yard
       that comes out. 80 yd of material for a 60 yd mix is 1.33, whatever the percents add up to. */
    var shareSum = 0, weighted = 0, realYards = 0;
    out.rows.forEach(function (r) {
      if (r.basis === 'volume' && r.amount > 0 && r.factor) { shareSum += r.amount; weighted += r.amount * r.factor; }
      if (r.basis === 'volume' && r.kind !== 'per_yard' && r.yards > 0) realYards += Number(r.yards);
    });
    out.actualMultiplier = Y > 0 && realYards > 0 ? round(realYards / Y, 4) : shareSum > 0 ? round(weighted / shareSum, 4) : m;
    /* The raw blend is what the bulk lines really add up to, so every change to a percent, a total or
       a loss factor shows in the batches. At 100% this is finished yards × the actual factor. */
    var rawNow = shareSum > 0 ? Y * weighted / 100 : Y * m;
    out.rawYards = round(rawNow, 4); out.rawPerBatch = round(rawNow / B, 4);
    out.partials = out.rows.filter(function (r) { return r.partial; }).map(function (r) { return r.ingredient_id; });
    out.pct = round(out.pct, 3); out.cost = money(out.cost);
    out.lbs = Math.round(out.lbs); out.lbsPerBatch = Math.round(out.lbs / B);
    return out;
  }

  /* ---------- production charges ----------
     A charge is the per-yard rate for this order's size × finished yards, but
     never less than its minimum.  At $10 a yard, $9 from 30 yd, with a $150
     minimum:  10 yd → $150.  30 yd → $270.                                      */
  function tierRate(tiers, yards) {
    var rate = 0, list = (tiers || []).slice().sort(function (a, b) { return n(a.from_yards) - n(b.from_yards); });
    list.forEach(function (t, k) { if (k === 0 || yards >= n(t.from_yards) - EPS) rate = n(t.per_yard); });
    return rate;
  }
  function production(options, selectedIds, yards) {
    var picked = {}, rows = [], total = 0;
    (selectedIds || []).forEach(function (id) { picked[id] = true; });
    (options || []).forEach(function (o) {
      var on = !!picked[o.id] && (!o.requires || !!picked[o.requires]);
      var rate = tierRate(o.tiers, yards), byYard = rate * yards, min = n(o.min_charge) || 0;
      var cost = on ? money(Math.max(byYard, min)) : 0;
      rows.push({ id: o.id, name: o.name, on: on, rate: rate, cost: cost, atMinimum: on && min > byYard + EPS, requires: o.requires || null });
      total += cost;
    });
    return { rows: rows, cost: money(total) };
  }

  /* ---------- price ----------
     Margin is on the selling price, not on cost:  price = cost ÷ (1 − margin).
     $750 of cost at 25% → $1,000.  Freight and other additions are passed
     through on top with no margin.                                            */
  function price(input) {
    var Y = Number(input.yards) || 0, margin = Number(input.margin) || 0;
    var sub = money((Number(input.ingredientsCost) || 0) + (Number(input.productionCost) || 0));
    var fin = margin <= 0 || margin >= 100 ? sub : money(sub / (1 - margin / 100));
    var other = (input.other || []).reduce(function (s, c) { return s + (Number(c.amount) || 0); }, 0);
    var pass = money((Number(input.freight) || 0) + other);
    var grand = money(fin + pass);
    var out = { subtotal: sub, margin: margin, finalTotal: fin, passThrough: pass, grandTotal: grand,
                costPerYard: Y > 0 ? money(sub / Y) : null, suggestedPerYard: Y > 0 ? money(grand / Y) : null,
                pricePerYard: null, orderTotal: null, actualMargin: null };
    var p = n(input.pricePerYard);
    if (ok(p) && p > 0 && Y > 0) {
      out.pricePerYard = p; out.orderTotal = money(p * Y);
      var net = out.orderTotal - pass;                   /* what is left after the pass-through */
      out.actualMargin = net > 0 ? round((net - sub) / net * 100, 1) : null;
    }
    return out;
  }

  /* ---------- finished mix by the yard, the bag and the tote ----------
     One price ladder, three ways to sell it. A bag or tote is priced as its
     share of a yard, and its margin is worked out the same way as the yard's:
     what is left after the pass-through, less cost, over what is left.
     Bags and totes are alternatives, not a sum: each count is the whole mix
     packed that way. 40 yd in 1.5 cu ft bags → 720 bags → 12 pallets of 60.   */
  function vessels(input) {
    var Y = Number(input.yards) || 0, cpy = n(input.costPerYard), spy = n(input.suggestedPerYard);
    var passPerYard = Y > 0 ? (Number(input.passThrough) || 0) / Y : 0, lby = n(input.lbsPerYard);
    var perPallet = Math.max(1, Math.round(Number(input.bagsPerPallet) || 60));
    function one(kind, vol, typed) {
      var sug = ok(spy) ? money(spy * vol) : null, f = n(typed), fin = ok(f) && f > 0 ? f : null;
      var charge = fin != null ? fin : sug, cost = ok(cpy) ? cpy * vol : null, net = charge == null ? null : charge - passPerYard * vol;
      var w = ok(lby) ? lby * vol : null;
      var r = { kind: kind, volume: vol, suggested: sug, final: fin, price: charge, cost: cost == null ? null : money(cost),
                margin: net != null && cost != null && net > 0 ? round((net - cost) / net * 100, 1) : null,
                weight: w == null ? null : Math.round(w), count: kind === 'yard' ? null : Y > 0 ? Math.ceil(Y / vol - 1e-6) : 0 };
      /* What the whole mix brings in sold this way: yards, or whole bags or totes, at the price charged. */
      r.total = charge == null || !(Y > 0) ? null : money(charge * (kind === 'yard' ? Y : r.count));
      if (kind === 'bag') {
        r.perPallet = perPallet; r.pallets = r.count ? Math.ceil(r.count / perPallet - EPS) : 0;
        r.palletWeight = w == null ? null : Math.round(w * perPallet);
      }
      return r;
    }
    return { yard: one('yard', 1, input.priceYard),
             bag: one('bag', (Number(input.bagCubicFeet) || 1.5) / CF_PER_YARD, input.priceBag),
             tote: one('tote', Number(input.toteYards) || 2, input.priceTote) };
  }

  /* ---------- organic ----------
     What the ingredients allow, to help the person who decides:
       any non-organic ingredient          → non_organic
       else anything not yet classified    → no suggestion
       else every ingredient certified     → certified
       else                                → organic_inputs                    */
  function organicSuggestion(classes) {
    var c = { certified: 0, organic: 0, non_organic: 0, unknown: 0 };
    (classes || []).forEach(function (k) { if (c[k] == null || !k) c.unknown++; else c[k]++; });
    var total = c.certified + c.organic + c.non_organic + c.unknown;
    var suggest = !total ? null : c.non_organic ? 'non_organic' : c.unknown ? null : c.organic ? 'organic_inputs' : 'certified';
    return { suggest: suggest, counts: c, total: total };
  }

  return { rawYards: rawYards, suggestBatches: suggestBatches, perBatch: perBatch, decompose: decompose, defaultSmall: defaultSmall,
           families: families, groups: groups, groupKey: groupKey, isGroupKey: isGroupKey, packCf: packCf, suppliersOf: suppliersOf,
           eligible: eligible, fit: fit, fewest: fewest, packOptions: packOptions, packKey: packKey, pickFit: pickFit, manifest: manifest, tierRate: tierRate, production: production, price: price, vessels: vessels, organicSuggestion: organicSuggestion,
           isWhole: isWhole, norm: norm, round: round, money: money };
})();
if (typeof module !== 'undefined' && module.exports) module.exports = MixMath;
