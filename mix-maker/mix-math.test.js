/* Checks for mix-math.js. Run with:  node mix-math.test.js
   The quantities come from worked examples the yard agreed on. Every cost and
   rate in this file is made up: real ones live only in the database. */
const M = require('./mix-math.js');
let fail = 0; const eq = (got, want, msg) => { const ok = JSON.stringify(got) === JSON.stringify(want); if (!ok) fail++; console.log((ok ? 'PASS ' : 'FAIL ') + msg + (ok ? '' : '  got ' + JSON.stringify(got) + ' want ' + JSON.stringify(want))); };
const r1 = v => Math.round(v * 10) / 10;
// --- Dave: auto-split-totes-bags.md normative cases (60 cu ft tote, 4 cu ft bag)
let d = M.decompose(189.2, 60, 4); eq([d.large, r1(d.smallSuggested)], [3, 2.3], 'Case A: 189.2 cu ft/batch -> 3 totes + 2.3 bags');
d = M.decompose(160, 60, 4); eq([d.large, r1(d.smallSuggested)], [2, 10], 'Case B: 160 cu ft/batch -> 2 totes + 10 bags');
d = M.decompose(120 / 3, 60, 4); eq([d.large, r1(d.smallSuggested)], [0, 10], "Case C: 2 totes' worth over 3 batches -> all bags");
d = M.decompose(125 * 4 / 3, 60, 4); eq([d.large, r1(d.smallSuggested)], [2, 11.7], '#868 regression: 125 bag-equivalents / 3 batches -> 2 totes + 11.7 bags per batch (never a fractional tote)');
// --- Dave: whole-bag-batches.md
eq(M.perBatch(23, 10, true), 3, '23 bags over 10 batches -> 3');
eq(M.perBatch(13, 3, true), 5, '13 bags over 3 batches -> 5');
eq(M.perBatch(30, 3, true), 10, '30 bags over 3 batches -> 10 (exact)');
eq(M.perBatch(3, 2, true), 2, '3 totes over 2 batches -> 2');
eq(M.perBatch(100, 3, false), 33.3333, '100 yd over 3 batches -> 33.3333');
eq(M.perBatch(0, 3, true), 0, 'zero stays zero');
// --- Dave: order-manifest-batch-sheet.md, order 512: 55 yd finished x 1.20, 3 batches
const ing = [
  { id: 'ac', name: 'Activated Compost', basis: 'volume', package: 'unit', cost: 100, yards_per_package: 7.5 },
  { id: 'fw', name: 'Foodwaste Compost', basis: 'volume', package: 'yard', cost: 20, yards_per_package: 1 },
  { id: 'bl', name: 'Ballfield Loam', basis: 'volume', package: 'yard', cost: 30, yards_per_package: 1 },
  { id: 'bc', name: 'Biochar', basis: 'volume', package: 'yard', cost: 90, yards_per_package: 1 },
  { id: 'pb', name: 'Perlite', basis: 'volume', package: 'bag', cost: 10, yards_per_package: 4 / 27 },
  { id: 'pt', name: 'Perlite', basis: 'volume', package: 'tote', cost: 100, yards_per_package: 60 / 27 },
  { id: 'li', name: 'Lime', basis: 'weight', package: 'lb', cost: 0.5 },
  { id: 'yu', name: 'Yucca', basis: 'per_yard', package: 'yard', cost: 2 },
  { id: 'pm', name: 'ProMoss', basis: 'volume', package: 'bale', cost: 20, yards_per_package: 0.4444 },
];
let m = M.manifest({ ingredients: ing, yards: 55, multiplier: 1.2, batches: 3, lines: [
  { ingredient_id: 'ac', amount: 65 }, { ingredient_id: 'fw', amount: 20 }, { ingredient_id: 'bl', amount: 5 }, { ingredient_id: 'bc', amount: 10 }, { ingredient_id: 'li', amount: 5 }, { ingredient_id: 'yu', amount: 1 }] });
eq([m.rawYards, m.rawPerBatch, m.finishedYards], [66, 22, 55], 'order 512 header: 66 yd raw, 22 per batch, 55 finished');
eq([m.rows[0].yards, m.rows[0].units, m.rows[0].perBatchYards], [42.9, 5.72, 14.3], 'Activated Compost 42.9 yd (5.72 u), 14.3 per batch');
eq([m.rows[1].yards, m.rows[1].perBatchYards], [13.2, 4.4], 'Foodwaste Compost 13.2 yd, 4.4 per batch');
eq([m.rows[2].yards, m.rows[2].perBatchYards], [3.3, 1.1], 'Ballfield Loam 3.3 yd, 1.1 per batch');
eq([m.rows[3].yards, m.rows[3].perBatchYards], [6.6, 2.2], 'Biochar 6.6 yd, 2.2 per batch');
eq([m.rows[4].totalLbs, m.rows[4].perBatchLbs], [275, 91.67], 'fertilizer/lime dosed to FINISHED yards: 5 lb x 55 = 275 lb (multiplier not applied)');
eq(m.rows[5].cost, 110, 'per-yard additive costed on finished yards: 55 x 2.00');
eq(m.rows[0].cost, 572, 'compost cost = 5.72 units x $100');
// --- mix-level-multiplier.md: 40 finished x 1.3 = 52 raw
eq(M.rawYards(40, 1.3), 52, '40 yd finished x 1.3 -> 52 yd raw');
eq([M.suggestBatches(52, 20), M.suggestBatches(40, 20), M.suggestBatches(20, 20), M.suggestBatches(66, 20)], [3, 2, 1, 4], 'batch count from raw blend and a 20 yd blender');
// --- split line inside a manifest, with and without the operator's bag count
const perl = pct => M.manifest({ ingredients: ing, yards: 40, multiplier: 1, batches: 3, lines: [{ ingredient_id: 'pb', amount: pct }] });
let p = perl(189.2 * 3 / 27 / 40 * 100).rows[0];
eq([p.kind, p.parts[0].perBatch, p.parts[0].package, p.suggested, p.parts[1].perBatch, p.parts[1].total], ['split', 3, 'tote', 2.3, 3, 9], 'manifest Case A: 3 totes + 3 bags per batch (2.3 suggested, rounded up)');
eq(p.cost, 3 * (3 * 100 + 3 * 10), 'split costed from the actual packages: 9 totes + 9 bags');
p = M.manifest({ ingredients: ing, yards: 40, multiplier: 1, batches: 3, overrides: { pb: 2 }, lines: [{ ingredient_id: 'pb', amount: 189.2 * 3 / 27 / 40 * 100 }] }).rows[0];
eq([p.parts[1].perBatch, p.overridden, p.cost], [2, true, 3 * (3 * 100 + 2 * 10)], "operator sets 2 bags: sheet and cost follow the operator's number");
p = M.manifest({ ingredients: ing, yards: 40, multiplier: 1, batches: 3, lines: [{ ingredient_id: 'pb', amount: 189.2 * 3 / 27 / 40 * 100, use_large: false }] }).rows[0];
eq([p.kind, p.parts[0].package, p.parts[0].perBatch], ['package', 'bag', 48], 'No totes: 47.3 bags per batch -> 48 whole bags');
p = M.manifest({ ingredients: ing, yards: 20, multiplier: 1, batches: 1, lines: [{ ingredient_id: 'pm', amount: 10 }] }).rows[0];
eq([p.kind, p.parts[0].perBatch], ['package', 5], 'single package size: 2 yd of peat / 0.4444 = 4.5 bales -> 5');
// --- multiplier scales split volume before the split (#838)
p = M.manifest({ ingredients: ing, yards: 40, multiplier: 1.3, batches: 3, lines: [{ ingredient_id: 'pb', amount: 25 }] }).rows[0];
eq([p.parts[0].perBatch, p.suggested], [1, 14.3], 'multiplier applied before the split: 13 yd raw perlite / 3 = 117 cu ft -> 1 tote + 14.3 bags');
// --- production charges (made-up rates)
const blender = { id: 'b', name: 'Blender', min_charge: 150, tiers: [{ from_yards: 0, per_yard: 10 }, { from_yards: 30, per_yard: 9 }, { from_yards: 60, per_yard: 8 }] };
const screenB = { id: 's', name: 'Screen from Blender', min_charge: 0, requires: 'b', tiers: [{ from_yards: 0, per_yard: 0 }] };
const bucket = { id: 'k', name: 'Bucket Blend ONLY', min_charge: 120, tiers: [{ from_yards: 0, per_yard: 4 }] };
const opts = [blender, screenB, bucket];
eq([10, 29.9, 30, 59, 60, 200].map(y => M.production(opts, ['b'], y).cost), [150, 299, 270, 531, 480, 1600], 'tiered rate: minimum at 10 yd, steps at 30 and 60 yd');
eq(M.production(opts, ['b'], 10).rows[0].atMinimum, true, 'minimum flagged when it applies');
eq(M.production(opts, ['k'], 20).cost, 120, 'flat rate: 20 yd x $4 = $80 -> $120 minimum');
eq(M.production(opts, ['s'], 40).cost, 0, 'Screen from Blender does nothing without Blender');
eq(M.production(opts, ['b', 'k'], 40).cost, 360 + 160, 'two options add up');
let pr = M.price({ yards: 40, ingredientsCost: 550, productionCost: 200, margin: 25, freight: 240, other: [{ label: 'Pallets', amount: 60 }], pricePerYard: 35 });
eq([pr.subtotal, pr.finalTotal, pr.passThrough, pr.grandTotal, pr.suggestedPerYard], [750, 1000, 300, 1300, 32.5], 'margin on price: $750 / (1 - 0.25) = $1,000; freight + additions passed through; $32.50 / yd suggested');
eq([pr.orderTotal, pr.actualMargin], [1400, 31.8], 'locked price $35 x 40 = $1,400; margin after pass-through 31.8%');
eq(M.price({ yards: 40, ingredientsCost: 720, margin: 0 }).finalTotal, 720, 'no margin -> cost');
// --- weight
m = M.manifest({ ingredients: [{ id: 'a', name: 'Bark', basis: 'volume', package: 'yard', cost: 20, yards_per_package: 1, lbs_per_yard: 800 }, { id: 'p', name: 'Pumice', basis: 'volume', package: 'yard', cost: 28, yards_per_package: 1, lbs_per_yard: 1150, measure_in_lbs: true }, { id: 'l', name: 'Lime', basis: 'weight', package: 'lb', cost: 0.2 }], yards: 40, multiplier: 1.25, batches: 2, lines: [{ ingredient_id: 'a', amount: 80 }, { ingredient_id: 'p', amount: 20 }, { ingredient_id: 'l', amount: 5 }] });
eq([m.rows[1].kind, m.rows[1].perBatchLbs, m.rows[1].totalLbs], ['weighed', 5750, 11500], 'weighed ingredient: 5 yd per batch x 1,150 lb = 5,750 lb per batch');
eq([m.lbs, m.lbsPerBatch, m.lbsKnown], [43700, 21850, true], 'batch weight = bulk at raw yards + additives');
eq(M.manifest({ ingredients: ing, yards: 10, multiplier: 1, batches: 1, lines: [{ ingredient_id: 'fw', amount: 100 }] }).lbsKnown, false, 'missing weights are reported, not guessed');
// --- by the yard, the bag and the tote (made-up numbers): 40 yd, $750 cost, $1,300 suggested incl. $300 pass-through
let v = M.vessels({ yards: 40, costPerYard: 18.75, suggestedPerYard: 32.5, passThrough: 300, lbsPerYard: 1000, bagCubicFeet: 1.5, toteYards: 2, bagsPerPallet: 60 });
eq([v.yard.suggested, v.yard.margin, v.yard.weight], [32.5, 25, 1000], 'per yard: suggested price carries the target margin');
eq([v.bag.suggested, v.bag.count, v.bag.weight, v.bag.pallets, v.bag.palletWeight, v.bag.margin], [1.81, 720, 56, 12, 3333, 25.2], '1.5 cu ft bags: $1.81, 720 bags, 56 lb, 12 pallets of 3,333 lb');
eq([v.tote.suggested, v.tote.count, v.tote.weight, v.tote.margin], [65, 20, 2000, 25], '2 yd totes: $65, 20 totes, 2,000 lb');
v = M.vessels({ yards: 40, costPerYard: 18.75, suggestedPerYard: 32.5, passThrough: 300, bagCubicFeet: 1.5, priceBag: 2.5, priceYard: 35 });
eq([v.bag.final, v.bag.margin, v.bag.suggested, v.tote.margin, v.yard.margin, v.bag.weight], [2.5, 50, 1.81, 25, 31.8, null], 'each price set on its own: bag 50%, tote still 25%, yard 31.8%; suggested kept; no weight -> blank');
eq([v.yard.total, v.bag.total, v.tote.total], [1400, 1800, 1300], 'totals: 40 yd x $35; 720 bags x $2.50; 20 totes x $65 suggested');
eq(M.vessels({ yards: 41, costPerYard: 1, suggestedPerYard: 2, bagCubicFeet: 2 }).bag.count, 554, 'bag count rounds up: 41 yd in 2 cu ft bags = 553.5 -> 554');
// --- organic suggestion
eq(M.organicSuggestion(['certified', 'certified']).suggest, 'certified', 'all certified -> certified');
eq(M.organicSuggestion(['certified', 'organic']).suggest, 'organic_inputs', 'certified + organic input -> organic inputs');
eq(M.organicSuggestion(['certified', 'non_organic', null]).suggest, 'non_organic', 'any non-organic -> non-organic');
eq([M.organicSuggestion(['certified', null]).suggest, M.organicSuggestion(['certified', null]).counts.unknown], [null, 1], 'unclassified ingredient -> no suggestion');
// --- whole packages closest to the recipe (peat moss: 1.5 cu ft bag, 3, 10 and 20 cu ft bales, two suppliers; costs made up)
const sz = [{ cf: 1.5 }, { cf: 3 }, { cf: 10 }, { cf: 20 }];
const show = x => [x.cf, x.parts.map(q => q.count + 'x' + q.cf).join('+')];
let f = M.fit(4.5, sz); eq([f.exact, show(f.down)], [true, [4.5, '1x3+1x1.5']], '4.5 cu ft a batch -> exactly one 3 cu ft bale + one 1.5 cu ft bag');
f = M.fit(4, sz); eq([f.exact, show(f.down), show(f.up)], [false, [3, '1x3'], [4.5, '1x3+1x1.5']], '4 cu ft a batch -> step down to 3 (one bale) or up to 4.5 (bale + bag)');
eq([M.pickFit(f, 'nearest', 4), M.pickFit(f, 'down', 4), M.pickFit(f, 'up', 4)], ['up', 'down', 'up'], '4 is nearer 4.5 than 3; either can be forced');
f = M.fit(3.4, sz); eq(M.pickFit(f, 'nearest', 3.4), 'down', '3.4 is nearer 3 than 4.5');
f = M.fit(3.75, sz); eq(M.pickFit(f, 'nearest', 3.75), 'up', 'a dead heat goes up so no batch runs short');
f = M.fit(1, sz); eq([show(f.down), show(f.up), M.pickFit(f, 'nearest', 1), M.pickFit(f, 'down', 1)], [[0, ''], [1.5, '1x1.5'], 'up', 'up'], 'under the smallest package: never round an ingredient away to nothing');
f = M.fit(31.5, sz); eq([f.exact, show(f.down)], [true, [31.5, '1x20+1x10+1x1.5']], '31.5 -> fewest packages: 20 + 10 + 1.5');
f = M.fit(12, sz); eq([f.exact, show(f.down)], [true, [12, '4x3']], '12 -> four 3s (10 + 1.5 falls short, 10 + 3 goes over)');
f = M.fit(11, sz); eq([show(f.down), show(f.up)], [[10.5, '3x3+1x1.5'], [11.5, '1x10+1x1.5']], '11 -> 10.5 or 11.5');
f = M.fit(7, [{ cf: 3 }, { cf: 10 }]); eq([show(f.down), show(f.up)], [[6, '2x3'], [9, '3x3']], 'only 3 and 10 cu ft bales: 7 -> 6 or 9');
f = M.fit(1234.5, sz); eq([f.exact, f.down.cf, f.down.parts[0].cf, f.down.parts.reduce((a, q) => a + q.count * q.cf, 0)], [true, 1234.5, 20, 1234.5], 'a very large batch still lands exactly, mostly in the largest package');
eq(M.fit(4, []), null, 'no package sizes -> nothing to fit');
f = M.fit(4.5009, sz); eq([f.exact, f.down.cf], [true, 4.5], 'a percent typed to three decimals (4.5009 cu ft) still counts as exactly 4.5');
f = M.fit(0.01, sz); eq([f.exact, f.down.cf, f.up.cf], [false, 0, 1.5], 'a trace is not rounded away to nothing: it is 0 or one bag, and one bag is used');
f = M.fit(4.45, sz); eq([f.exact, f.down.cf, f.up.cf], [false, 3, 4.5], '4.45 is a real miss: 3 or 4.5');
const peat = [
  { id: 'f:1', source: 'fert', name: 'Peat Moss', stockName: 'Premier Peat Bag', supplier: 'Premier', basis: 'volume', package: 'bag', package_cf: 1.5, cost: 6, reserved: [], onHand: 40, unit: 'bags', lbs_per_yard: 300 },
  { id: 'f:2', source: 'fert', name: 'Peat Moss', stockName: 'Premier Peat Bale', supplier: 'Premier', basis: 'volume', package: 'bale', package_cf: 3, cost: 11, reserved: [], onHand: 2, unit: 'bales', lbs_per_yard: 300 },
  { id: 'f:3', source: 'fert', name: 'Peat Moss', stockName: 'Sunterra Peat Bale 10', supplier: 'Sunterra', basis: 'volume', package: 'bale', package_cf: 10, cost: 30, reserved: [], onHand: 100, unit: 'bales', lbs_per_yard: 300 },
  { id: 'f:4', source: 'fert', name: 'Peat Moss', stockName: 'Sunterra Peat Jumbo', supplier: 'Sunterra', basis: 'volume', package: 'jumbo bale', package_cf: 20, cost: 55, reserved: [], onHand: 100, unit: 'bales', lbs_per_yard: 300 },
  { id: 'f:5', source: 'fert', name: 'Peat Moss', stockName: 'Sunterra Peat Bale 3', supplier: 'Sunterra', basis: 'volume', package: 'bale', package_cf: 3, cost: 9, reserved: [], onHand: 100, unit: 'bales', lbs_per_yard: 300 },
  { id: 'f:6', source: 'fert', name: 'Peat Moss', stockName: 'Held Peat Bag', supplier: 'Premier', basis: 'volume', package: 'bag', package_cf: 1, cost: 0, reserved: ['cust-9'], onHand: 10, unit: 'bags', lbs_per_yard: 300 },
  { id: 'p:b', source: 'bulk', name: 'Bark', basis: 'volume', package: 'yard', yards_per_package: 1, cost: 20, lbs_per_yard: 800 },
];
const g = M.groups(peat)[M.groupKey('Peat Moss')];
eq([g.items.length, M.suppliersOf(g)], [6, ['Premier', 'Sunterra']], 'six peat moss items are one ingredient with two suppliers');
eq(M.eligible(g.items, '', null).map(i => i.id), ['f:4', 'f:3', 'f:5', 'f:2', 'f:1'], 'any supplier: stock held for a customer is left out; the cheaper of two 3 cu ft bales comes first');
eq(M.eligible(g.items, 'premier', 'cust-9').map(i => i.id), ['f:2', 'f:1', 'f:6'], 'one supplier, for the customer the held bags belong to');
// 10 finished yards, no shrink, 3 batches; peat at 5% = 0.5 yd = 13.5 cu ft = 4.5 cu ft a batch
const mk = (pct, extra, more) => M.manifest(Object.assign({ ingredients: peat, yards: 10, multiplier: 1, batches: 3, lines: [{ ingredient_id: 'p:b', amount: 100 - pct }, Object.assign({ ingredient_id: 'n:peat moss', name: 'Peat Moss', amount: pct }, extra || {})] }, more || {}));
let r = mk(5).rows[1];
eq([r.kind, r.exact, r.targetCf, r.cf, r.parts.map(q => q.perBatch + ' ' + q.name)], ['fit', true, 4.5, 4.5, ['1 Sunterra Peat Bale 3', '1 Premier Peat Bag']], 'any supplier, 4.5 cu ft a batch: one 3 cu ft bale (the cheaper one) + one 1.5 cu ft bag');
eq([r.parts.map(q => q.total), r.cost, r.yards, r.actualPct, r.note], [[3, 3], 45, 0.5, 5, 'Any supplier · Sunterra Peat Bale 3, Premier Peat Bag'], 'three batches: 3 bales + 3 bags, $45, still 5% of the mix');
r = mk(5, { supplier: 'Premier' }).rows[1];
eq([r.parts.map(q => q.name), r.cost, r.short], [['Premier Peat Bale', 'Premier Peat Bag'], 51, [{ name: 'Premier Peat Bale', need: 3, have: 2 }]], 'Premier only: Premier bale + bag, and a warning that 3 bales are needed with 2 on hand');
r = mk(5, { supplier: 'Sunterra' }).rows[1];
eq([r.exact, r.used, r.cf, r.options.down.cf, r.options.up.cf, r.actualPct], [false, 'up', 6, 3, 6, 6.67], 'Sunterra only has 3, 10 and 20: 4.5 -> 3 or 6 (a dead heat, so 6); the mix ends up 6.67% peat');
r = mk(5, { supplier: 'Sunterra', round: 'down' }).rows[1];
eq([r.used, r.cf, r.parts.map(q => q.perBatch), r.cost, r.actualPct], ['down', 3, [1], 27, 3.33], 'stepped down: one 3 cu ft bale a batch, 3.33% peat');
r = mk(5, { supplier: 'Sunterra', round: 'down' }, { overrides: { 'n:peat moss': 'up' } }).rows[1];
eq([r.used, r.cf], ['up', 6], 'an order can choose the other step than the mix did');
r = mk(40 / 9).rows[1];
eq([r.targetCf, r.exact, r.options.down.cf, r.options.up.cf, r.used], [4, false, 3, 4.5, 'up'], 'recipe works out to 4 cu ft a batch -> offer 3 or 4.5, use 4.5');
let mm = mk(5, { supplier: 'Nobody' });
eq([mm.rows[1].missing, mm.complete, mm.pct], [true, false, 100], 'a supplier with nothing stocked: the line is flagged and the mix is not complete');
mm = mk(5); eq([mm.cost, mm.complete, mm.lbsKnown, mm.lbs], [235, true, true, 7750], 'costs and weights add up with the bulk material: $190 + $45; 7,600 lb + 150 lb');
// --- additives weighed out in steps (minimum for a mix): lime in whole 50 lb bags, kelp to the pound, blood meal any amount
const adds = [
  { id: 'p:b', source: 'bulk', name: 'Bark', basis: 'volume', package: 'yard', yards_per_package: 1, cost: 20 },
  { id: 'f:lime', source: 'fert', name: 'Lime', basis: 'weight', package: 'lb', min_lbs: 50, cost: 0.1 },
  { id: 'f:kelp', source: 'fert', name: 'Kelp', basis: 'weight', package: 'lb', min_lbs: 1, cost: 2 },
  { id: 'f:blood', source: 'fert', name: 'Blood Meal', basis: 'weight', package: 'lb', cost: 1 },
];
// 30 finished yards in 2 batches; lime 4.2 lb/yd = 63 lb a batch; kelp 0.45 lb/yd = 6.75 lb a batch; blood 0.45 lb/yd
let am = M.manifest({ ingredients: adds, yards: 30, multiplier: 1, batches: 2, lines: [{ ingredient_id: 'p:b', amount: 100 }, { ingredient_id: 'f:lime', amount: 4.2 }, { ingredient_id: 'f:kelp', amount: 0.45 }, { ingredient_id: 'f:blood', amount: 0.45 }] });
eq([am.rows[1].perBatchLbs, am.rows[1].totalLbs, am.rows[1].targetLbs, am.rows[1].rounded, am.rows[1].cost], [50, 100, 63, true, 10], 'lime: 63 lb a batch -> one whole 50 lb bag a batch, 100 lb in all, costed on what is used');
eq([am.rows[2].perBatchLbs, am.rows[2].totalLbs, am.rows[2].rounded], [7, 14, true], 'kelp to the pound: 6.75 -> 7 lb a batch');
eq([am.rows[3].perBatchLbs, am.rows[3].totalLbs, am.rows[3].rounded], [6.75, 13.5, undefined], 'no minimum set: weighed as before, any amount');
am = M.manifest({ ingredients: adds, yards: 30, multiplier: 1, batches: 2, lines: [{ ingredient_id: 'p:b', amount: 100 }, { ingredient_id: 'f:lime', amount: 5 }, { ingredient_id: 'f:lime2', amount: 1 }] });
eq([am.rows[1].perBatchLbs, am.rows[1].rounded], [100, true], '75 lb a batch is a dead heat between 50 and 100 -> up');
am = M.manifest({ ingredients: adds, yards: 30, multiplier: 1, batches: 2, lines: [{ ingredient_id: 'p:b', amount: 100 }, { ingredient_id: 'f:lime', amount: 0.5 }] });
eq(am.rows[1].perBatchLbs, 50, 'under one bag is still one bag, never nothing');
eq([M.isWhole('pallet'), M.isWhole('bag'), M.isWhole('yard'), M.isWhole('lb'), M.isWhole('')], [true, true, false, false, false], 'any counting word is a whole package; loose yards and pounds are not');
// --- an additive by the pound, stocked from two suppliers: picked by name, then one supplier or any
const lime = [
  { id: 'p:b', source: 'bulk', name: 'Bark', basis: 'volume', package: 'yard', yards_per_package: 1, cost: 10 },
  { id: 'f:a', source: 'fert', name: '4 Way Lime', stockName: '4 Way Lime Bags', basis: 'weight', supplier: 'Marion Ag', cost: 0.24, onHand: 100, reserved: [] },
  { id: 'f:b', source: 'fert', name: '4 Way Lime', stockName: '4 Way Lime Bags', basis: 'weight', supplier: 'Acme', cost: 0.20, onHand: 5, reserved: [] },
  { id: 'f:c', source: 'fert', name: '4 Way Lime', stockName: '4 Way Lime Totes', basis: 'weight', supplier: 'Acme', cost: 0.22, onHand: 9, reserved: ['c9'] },
  { id: 'f:n1', source: 'fert', name: 'Nutra Rich', stockName: 'Nutra Rich Bags', basis: 'weight', supplier: 'Stutzmans', cost: 0.3, reserved: [] },
  { id: 'f:n2', source: 'fert', name: 'Nutra Rich', stockName: 'Nutra Rich Totes', basis: 'weight', supplier: 'Stutzmans', cost: 0.28, reserved: [] }];
const lg = M.groups(lime), lk = M.groupKey('4 Way Lime');
eq([!!lg[lk], lg[lk].basis, !!lg[M.groupKey('Nutra Rich')]], [true, 'weight', true], 'by the pound: lines that share a name are one ingredient');
const lm = sup => M.manifest({ ingredients: lime, yards: 10, multiplier: 1, batches: 2, customerId: null, lines: [{ ingredient_id: 'p:b', amount: 100 }, { ingredient_id: lk, name: '4 Way Lime', supplier: sup, amount: 5 }] }).rows[1];
eq([lm('').item_id, lm('').totalLbs, lm('').cost, lm('').note], ['f:b', 50, 10, 'Any supplier · 4 Way Lime Bags'], 'any supplier: the cheaper line, held stock left alone');
eq([lm('Marion Ag').item_id, lm('Marion Ag').cost, lm('Marion Ag').note], ['f:a', 12, 'Marion Ag only · 4 Way Lime Bags'], 'one supplier: that supplier\'s line and cost');
eq(M.manifest({ ingredients: lime, yards: 10, multiplier: 1, batches: 2, customerId: 'c9', lines: [{ ingredient_id: lk, name: '4 Way Lime', supplier: '', amount: 5 }] }).rows[0].item_id, 'f:c', 'stock held for this customer is used first');
eq([lm('Nobody').missing, lm('Nobody').cost], [true, null], 'a supplier with nothing stocked: not stocked, no cost');
// --- a bulk material with a minimum: each batch takes whole steps of it
const stepIng = [{ id: 'p:a', source: 'bulk', name: 'Bark', basis: 'volume', package: 'yard', yards_per_package: 1, cost: 10 },
                 { id: 'p:s', source: 'bulk', name: 'Sand', basis: 'volume', package: 'yard', yards_per_package: 1, cost: 40, min_yards: 0.25 }];
const sm = M.manifest({ ingredients: stepIng, yards: 10, multiplier: 1, batches: 3, lines: [{ ingredient_id: 'p:a', amount: 90 }, { ingredient_id: 'p:s', amount: 10 }] });
eq([sm.rows[1].perBatchYards, sm.rows[1].yards, sm.rows[1].rounded, sm.rows[1].cost, sm.rows[0].rounded], [0.25, 0.75, true, 30, undefined], 'bulk minimum: 0.333 yd a batch becomes one 0.25 yd step, priced at what is used');
// --- an additive stocked in bags and totes: pick the name, the batch says which packages
const clay = [{ id: 'f:t', source: 'fert', name: 'Calcined Clay', stockName: 'Calcined Clay (tote)', basis: 'weight', min_lbs: 2500, supplier: 'EP', cost: 0.30, unit: 'totes', reserved: [] },
              { id: 'f:g', source: 'fert', name: 'Calcined Clay', stockName: 'Calcined Clay (bags)', basis: 'weight', min_lbs: 50, supplier: 'EP', cost: 0.35, unit: 'bags', reserved: [] }];
const cm = (yards, amt) => M.manifest({ ingredients: clay, yards: yards, multiplier: 1, batches: 1, lines: [{ ingredient_id: M.groupKey('Calcined Clay'), name: 'Calcined Clay', supplier: '', amount: amt }] }).rows[0];
eq([cm(10, 13).packs.map(p => p.perBatch + 'x' + p.lbs).join('+'), cm(10, 13).perBatchLbs, cm(10, 13).rounded, cm(10, 13).cost], ['3x50', 150, true, 52.5], '130 lb a batch: three 50 lb bags');
eq([cm(100, 26).packs.map(p => p.perBatch + 'x' + p.lbs).join('+'), cm(100, 26).totalLbs, cm(100, 26).cost], ['1x2500+2x50', 2600, 785], '2600 lb a batch: one tote and two bags, each at its own cost');
console.log(fail ? fail + ' FAILED' : 'all math checks passed');
