/* Rexius Mix Maker — the math, with nothing about the page in it, so it can be
   checked on its own (see the worked examples at the bottom of each rule).

   The order of work for one order, the same as the yard does it:
     1. Finished yards            what the customer receives
     2. Mix multiplier            bulk material shrinks when blended, so the raw
                                  blend is finished yards × multiplier
     3. Batch count               raw blend ÷ the biggest batch the blender takes
     4. Recipe % per ingredient   → raw yards per ingredient → per batch
     5. Packages                  an ingredient stocked in two package sizes is
                                  split per batch: whole large packages first,
                                  then whole small ones. Bags, totes and bales are
                                  never shown as fractions.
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
  function isWhole(pkg) { return !!WHOLE[pkg]; }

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

  /* ---------- the manifest: every line of one order ----------
     input: { lines:[{ingredient_id, amount, use_large}], ingredients:[…],
              yards, multiplier, batches, overrides:{ ingredient_id: packages per batch } }
     Every row carries its total, its per-batch amount, and its cost.           */
  function manifest(input) {
    var byId = {}, fam = families(input.ingredients);
    input.ingredients.forEach(function (i) { byId[i.id] = i; });
    var Y = Number(input.yards) || 0, m = Number(input.multiplier) || 1, B = Math.max(1, Math.round(Number(input.batches) || 1));
    var over = input.overrides || {}, raw = rawYards(Y, m);
    var out = { rows: [], finishedYards: Y, multiplier: m, batches: B, rawYards: round(raw, 4), rawPerBatch: round(raw / B, 4),
                pct: 0, cost: 0, complete: true, unchecked: false, lbs: 0, lbsKnown: true };

    (input.lines || []).forEach(function (l) {
      var ing = byId[l.ingredient_id]; if (!ing) return;
      var amount = Number(l.amount), cost = n(ing.cost), ypp = n(ing.yards_per_package), lbsYd = n(ing.lbs_per_yard);
      var row = { ingredient_id: ing.id, name: ing.name, basis: ing.basis, amount: amount, note: ing.notes || '', cost: null };
      if (ing.needs_cost_check) out.unchecked = true;

      if (ing.basis === 'weight') {                      /* pounds per FINISHED yard */
        row.kind = 'lbs'; row.totalLbs = round(Y * amount, 2); row.perBatchLbs = round(Y * amount / B, 2);
        row.cost = ok(cost) ? row.totalLbs * cost : null;
        out.lbs += row.totalLbs;
      } else if (ing.basis === 'per_yard') {             /* applied to every FINISHED yard */
        row.kind = 'per_yard'; row.forYards = Y;
        row.cost = ok(cost) ? Y * cost : null;
      } else {
        out.pct += amount;
        var yards = raw * amount / 100, f = fam[ing.id];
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
           families: families, manifest: manifest, tierRate: tierRate, production: production, price: price, vessels: vessels, organicSuggestion: organicSuggestion,
           isWhole: isWhole, norm: norm, round: round, money: money };
})();
if (typeof module !== 'undefined' && module.exports) module.exports = MixMath;
