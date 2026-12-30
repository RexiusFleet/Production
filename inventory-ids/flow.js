/* Rexius Inventory IDs — Production flow.
   A picture of what is entered under Production on the list: each product we receive on the
   left, an arrow to every finished product it is made into on the right. A received product
   that feeds several finished products is one box with several arrows. When a finished product
   is itself an input to another one (its inventory ID is listed as an input, and only one
   other line has that ID), it sits in a middle column and the flow carries on to the right.
   Each connected group of boxes is drawn on its own band.
   Boxes are plain buttons laid over an SVG that holds the arrows. Pointing at a box, or
   tabbing to it, lights up everything it is connected to. Clicking a finished product opens
   its Production window.
   app.js owns the data and calls RexiusFlow.draw(el, rows, opts) whenever it changes. */
(function (root) {
  'use strict';
  var W = 250, H = 54, GAP_X = 110, GAP_Y = 12, BAND = 30, PAD = 14;

  function norm(s) { return String(s == null ? '' : s).toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim(); }
  function esc(s) { return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; }); }
  function inputsOf(r) { return (r.production && r.production.inputs) || []; }

  /* rows -> { nodes: { id: node }, edges: [[from, to]] } */
  function graph(rows, byId) {
    var made = rows.filter(function (r) { return inputsOf(r).length; }), byInv = {}, nodes = {}, edges = [], seen = {};
    var byRef = {}; rows.forEach(function (r) { byRef[r.ref] = r; });
    made.forEach(function (r) { var k = (r.inventory_id || '').toLowerCase(); if (k) (byInv[k] = byInv[k] || []).push(r); });
    made.forEach(function (r) { nodes['o:' + r.ref] = { id: 'o:' + r.ref, kind: 'out', name: r.line, inv: r.inventory_id || '', row: r, ins: [], outs: [] }; });
    made.forEach(function (r) {
      inputsOf(r).forEach(function (i) {
        var k = (i.inventory_id || '').toLowerCase(), hit = k && byId && byId[k];
        var other = (byInv[k] || []).filter(function (x) { return x !== r; }), id;
        if (i.ref && nodes['o:' + i.ref] && i.ref !== r.ref) id = 'o:' + i.ref;   /* linked to a line that is itself made: the flow chains */
        else if (!i.ref && other.length === 1) id = 'o:' + other[0].ref;          /* not linked: made here too if one other line has that ID */
        else {
          id = 'r:' + (i.ref || k || 'n:' + norm(i.name));
          if (!nodes[id]) nodes[id] = { id: id, kind: 'raw', name: (i.ref && byRef[i.ref] ? byRef[i.ref].line : i.name) || (hit ? hit.descr : '') || 'Not named', inv: (i.ref && byRef[i.ref] ? byRef[i.ref].inventory_id : '') || i.inventory_id || '', ins: [], outs: [] };
        }
        var e = id + '>' + 'o:' + r.ref; if (seen[e]) return; seen[e] = 1;
        edges.push([id, 'o:' + r.ref]);
      });
    });
    /* layers: a received product is column 0; a finished product sits one past its furthest input.
       An arrow that would close a loop is dropped from the layout (it is still drawn). */
    edges.forEach(function (e) { nodes[e[0]].outs.push(e[1]); nodes[e[1]].ins.push(e[0]); });
    var state = {};
    function layer(id) {
      var n = nodes[id]; if (state[id] === 2) return n.layer; if (state[id] === 1) return -1;
      state[id] = 1; var best = -1;
      n.ins.forEach(function (p) { var l = layer(p); if (l > best) best = l; });
      n.layer = n.kind === 'raw' ? 0 : Math.max(1, best + 1); state[id] = 2; return n.layer;
    }
    Object.keys(nodes).forEach(layer);
    return { nodes: nodes, edges: edges };
  }

  /* connected groups, biggest first */
  function groups(g) {
    var parent = {};
    function find(x) { while (parent[x] !== x) { parent[x] = parent[parent[x]]; x = parent[x]; } return x; }
    Object.keys(g.nodes).forEach(function (k) { parent[k] = k; });
    g.edges.forEach(function (e) { parent[find(e[0])] = find(e[1]); });
    var by = {}; Object.keys(g.nodes).forEach(function (k) { var r = find(k); (by[r] = by[r] || []).push(g.nodes[k]); });
    return Object.keys(by).map(function (k) { return by[k]; }).sort(function (a, b) {
      return b.length - a.length || first(a).localeCompare(first(b));
    });
    function first(list) { return list.filter(function (n) { return n.kind === 'out'; }).map(function (n) { return n.name; }).sort()[0] || ''; }
  }

  /* place one group: columns by layer, each column centred on the group's height, ordered to keep arrows short */
  function place(list, top) {
    var cols = []; list.forEach(function (n) { (cols[n.layer] = cols[n.layer] || []).push(n); });
    cols = cols.filter(Boolean);
    cols.forEach(function (c) { c.sort(function (a, b) { return a.name.localeCompare(b.name); }); c.forEach(function (n, i) { n.ord = i; }); });
    function settle(c, side) {
      c.forEach(function (n) { var l = n[side]; n.w = l.length ? l.reduce(function (s, id) { var m = byId[id]; return s + (m ? m.ord : 0); }, 0) / l.length : n.ord; });
      c.sort(function (a, b) { return a.w - b.w || a.name.localeCompare(b.name); }); c.forEach(function (n, i) { n.ord = i; });
    }
    var byId = {}; list.forEach(function (n) { byId[n.id] = n; });
    for (var pass = 0; pass < 3; pass++) {
      for (var i = 1; i < cols.length; i++) settle(cols[i], 'ins');
      for (var j = cols.length - 2; j >= 0; j--) settle(cols[j], 'outs');
    }
    var tall = Math.max.apply(null, cols.map(function (c) { return c.length; })), height = tall * H + (tall - 1) * GAP_Y;
    cols.forEach(function (c, ci) {
      var h = c.length * H + (c.length - 1) * GAP_Y, y0 = top + (height - h) / 2;
      c.forEach(function (n, k) { n.x = PAD + ci * (W + GAP_X); n.y = y0 + k * (H + GAP_Y); });
    });
    return { height: height, cols: cols.length };
  }

  function draw(el, rows, opts) {
    opts = opts || {};
    var g = graph(rows, opts.byId), q = norm(opts.q), gs = groups(g);
    if (q) gs = gs.filter(function (list) { return list.some(function (n) { return norm(n.name + ' ' + n.inv).indexOf(q) !== -1; }); });
    var outs = 0, raws = 0; gs.forEach(function (l) { l.forEach(function (n) { if (n.kind === 'out') outs++; else raws++; }); });
    if (!gs.length) {
      el.innerHTML = '<div class="panel notice"><h2>' + (q ? 'Nothing matches' : 'No production entered yet') + '</h2><p>' +
        (q ? 'No flow has a product with that name or inventory ID.' : 'Add production to a product and its flow shows here.') + '</p></div>';
      return { outs: 0, raws: 0 };
    }
    var y = PAD, maxCols = 1, bands = [], shown = {};
    gs.forEach(function (list, i) {
      var p = place(list, y); bands.push({ y: y - BAND / 2, last: i === gs.length - 1 });
      list.forEach(function (n) { shown[n.id] = n; });
      y += p.height + BAND; if (p.cols > maxCols) maxCols = p.cols;
    });
    var width = PAD * 2 + maxCols * W + (maxCols - 1) * GAP_X, height = y - BAND + PAD;
    var paths = g.edges.filter(function (e) { return shown[e[0]] && shown[e[1]]; }).map(function (e) {
      var a = shown[e[0]], b = shown[e[1]], x1 = a.x + W, y1 = a.y + H / 2, x2 = b.x - 7, y2 = b.y + H / 2, back = x2 < x1, c = back ? 90 : (x2 - x1) / 2;
      return '<path class="edge" data-a="' + esc(a.id) + '" data-b="' + esc(b.id) + '" marker-end="url(#fl-arrow)" d="M' + x1 + ' ' + y1 + ' C' + (x1 + c) + ' ' + y1 + ' ' + (x2 - c) + ' ' + y2 + ' ' + x2 + ' ' + y2 + '"/>';
    }).join('');
    var rules = bands.slice(1).map(function (b) { return '<line class="band" x1="0" x2="' + width + '" y1="' + b.y + '" y2="' + b.y + '"/>'; }).join('');
    var boxes = Object.keys(shown).map(function (k) {
      var n = shown[k], mid = n.kind === 'out' && n.outs.length, hit = q && norm(n.name + ' ' + n.inv).indexOf(q) !== -1;
      var say = n.kind === 'raw' ? 'Received product ' + n.name + ', goes into ' + n.outs.length + (n.outs.length === 1 ? ' product' : ' products')
        : 'Finished product ' + n.name + ', made from ' + n.ins.length + (n.ins.length === 1 ? ' product' : ' products') + '. Opens its production.';
      return '<button type="button" class="fnode ' + (n.kind === 'raw' ? 'raw' : mid ? 'mid' : 'out') + (hit ? ' hit' : '') + '" data-n="' + esc(n.id) + '" style="left:' + n.x + 'px;top:' + n.y + 'px;width:' + W + 'px;height:' + H + 'px" aria-label="' + esc(say) + '">' +
        '<span class="nm">' + esc(n.name) + '</span><span class="inv">' + (n.inv ? esc(n.inv) : '<i>No ID</i>') + '</span></button>';
    }).join('');
    el.innerHTML = '<div class="fscroll"><div class="fcanvas" style="width:' + width + 'px;height:' + height + 'px">' +
      '<svg width="' + width + '" height="' + height + '" aria-hidden="true"><defs><marker id="fl-arrow" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse"><path d="M0 0L10 5L0 10z"/></marker></defs>' +
      rules + paths + '</svg>' + boxes + '</div></div>';

    /* light up a box's whole line of flow: everything upstream and downstream of it */
    var canvas = el.querySelector('.fcanvas'), pinned = null;
    function reach(id) {
      var on = {}; on[id] = 1;
      (function up(x) { shown[x].ins.forEach(function (p) { if (shown[p] && !on[p]) { on[p] = 1; up(p); } }); })(id);
      (function down(x) { shown[x].outs.forEach(function (p) { if (shown[p] && !on[p]) { on[p] = 1; down(p); } }); })(id);
      return on;
    }
    function light(id) {
      var on = id ? reach(id) : null;
      canvas.classList.toggle('dim', !!on);
      Array.prototype.forEach.call(canvas.querySelectorAll('.fnode'), function (b) { b.classList.toggle('on', !!(on && on[b.dataset.n])); });
      Array.prototype.forEach.call(canvas.querySelectorAll('.edge'), function (p) { p.classList.toggle('on', !!(on && on[p.dataset.a] && on[p.dataset.b])); });
    }
    canvas.addEventListener('mouseover', function (e) { var b = e.target.closest('.fnode'); if (b) light(b.dataset.n); });
    canvas.addEventListener('mouseout', function (e) { if (e.target.closest('.fnode')) light(pinned); });
    canvas.addEventListener('focusin', function (e) { var b = e.target.closest('.fnode'); if (b) light(b.dataset.n); });
    canvas.addEventListener('focusout', function () { light(pinned); });
    canvas.addEventListener('click', function (e) {
      var b = e.target.closest('.fnode'); if (!b) { pinned = null; light(null); return; }
      var n = shown[b.dataset.n];
      if (n.kind === 'out' && opts.onEdit) { opts.onEdit(n.row); return; }
      pinned = pinned === n.id ? null : n.id; light(pinned);                  /* a received product: click keeps its flow lit */
    });
    return { outs: outs, raws: raws };
  }

  root.RexiusFlow = { draw: draw, graph: graph };
})(typeof window !== 'undefined' ? window : globalThis);
