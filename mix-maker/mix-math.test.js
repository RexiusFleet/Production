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
console.log(fail ? fail + ' FAILED' : 'all math checks passed');
