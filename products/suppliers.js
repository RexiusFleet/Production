/* Rexius Products — Suppliers tab.
   One sourcing profile per supplier, following the Supply Chain / Inventory
   "Supplier Sourcing Profile" form, linked to the catalog products and
   fertilizer items we buy from them. Reads/writes core.suppliers,
   core.supplier_contacts, core.supplier_pricing, core.product_suppliers and
   core.fert_items.supplier_id (see sql/core_010_suppliers.sql).
   Everyone signed in can read profiles and contacts. Prices and spend show
   only to the people who may see costs. Admins and the inventory team edit. */
(function () {
  'use strict';
  var R = window.RexiusCore;
  if (!R || R.problem) return;                      /* products.js already shows the problem */
  var $ = function (s, el) { return (el || document).querySelector(s); };
  var esc = R.esc, core = R.client.schema('core'), view = $('#suppliers'), modalRoot = $('#modalRoot');
  var S = { loaded: false, me: {}, can: false, canCost: false, list: [], products: [], ferts: [], q: '', cat: '', risk: '', flag: '', showOff: false };

  /* ---------- the form, section by section (keys match the jsonb columns) ---------- */
  var SEC = [
    { id: 'overview', n: '1', title: 'Supplier overview', top: true, f: [
      { k: 'category', l: 'Product category', list: 'cats' }, { k: 'materials', l: 'Material type(s)', w: 1 }, { k: 'website', l: 'Website' },
      { k: 'country_of_origin', l: 'Country of origin' }, { k: 'ship_from', l: 'Primary ship-from location', w: 1 },
      { k: 'address', l: 'Supplier address (freight / documentation)', w: 1 }, { k: 'context', l: 'Additional context', t: 'textarea', w: 1 }] },
    { id: 'standing', n: '2', title: 'Relationship & purchasing standing', f: [
      { k: 'buyerSize', l: 'Our size as a buyer', o: ['Small', 'Medium', 'Large'] },
      { k: 'priority', l: 'Priority or special treatment?', o: ['Yes', 'No', 'Situational'] },
      { k: 'priorityNotes', l: 'If yes — what that looks like', t: 'textarea' },
      { k: 'yearsWorking', l: 'How long we have worked together' },
      { k: 'health', l: 'Overall relationship health', o: ['Strong', 'Solid', 'Neutral', 'Fragile'] },
      { k: 'notes', l: 'Context on standing, history, how we navigate it', t: 'textarea', w: 1 }] },
    { id: 'ownership', n: '3', title: 'Internal ownership', f: [
      { k: 'decisionOwner', l: 'Owns the purchasing decision' }, { k: 'orderPlacer', l: 'Places the actual order' }, { k: 'dayToDay', l: 'Manages the relationship day-to-day' },
      { k: 'informants', l: 'Who else provides information for this purchase', t: 'table', cols: [['name', 'Name'], ['role', 'Role / title'], ['provides', 'What they provide']] },
      { k: 'notifyPlaced', l: 'Notify when an order is placed' }, { k: 'notifyReceived', l: 'Notify when an order is received' }] },
    { id: 'contacts', n: '4', title: 'Key contacts', contacts: true },
    { id: 'purchasing', n: '5', title: 'Purchasing volume & patterns', f: [
      { k: 'avgOrderQty', l: 'Avg. order quantity' }, { k: 'uom', l: 'Unit of measure' },
      { k: 'pattern', l: 'Purchasing pattern', o: ['Full season upfront', 'Seasonal top-offs', 'Quarterly', 'Monthly', 'As needed', 'Full season upfront; As needed'] },
      { k: 'fullSeason', l: 'Purchase enough for the full season?', o: ['Yes', 'No', 'Typically, with adjustments'] },
      { k: 'buffer', l: 'Add a buffer to base need?', o: ['Yes', 'No', 'Sometimes'] },
      { k: 'bufferAmount', l: 'Buffer amount (% or units)' }, { k: 'bufferSetBy', l: 'Who sets the buffer' },
      { k: 'notes', l: 'Notes on volume, timing, how orders have been managed', t: 'textarea', w: 1 }] },
    { id: 'pricing', n: '6', title: 'Pricing & volume breaks', cost: true, f: [
      { k: 'annual_spend', l: 'Estimated annual spend', m: 1 },
      { k: 'current_price', l: 'Current price per unit / UOM', t: 'textarea', m: 1, w: 1 },
      { k: 'pricing_type', l: 'Fixed or negotiated?', o: ['Fixed contract', 'Negotiated per order', 'Market-based', 'Mixed'] },
      { k: 'hit_thresholds', l: 'Consistently hit volume breaks?', o: ['Yes', 'No', 'Sometimes'] },
      { k: 'volume_breaks', l: 'Volume break thresholds', t: 'table', cols: [['qty', 'Order qty / threshold'], ['price', 'Price per unit'], ['notes', 'Notes / conditions']] },
      { k: 'notes', l: 'Pricing notes, contract terms, annual change patterns, negotiation history', t: 'textarea', w: 1 }] },
    { id: 'logistics', n: '7', title: 'Order logistics & freight', f: [
      { k: 'freightArrangedBy', l: 'Who arranges freight', o: ['We arrange it', 'Supplier arranges it', 'Third-party broker', 'Varies by order'] },
      { k: 'freightIncluded', l: 'Freight included in price?', o: ['Yes', 'No — billed separately', 'Partially'] },
      { k: 'fuelSurcharge', l: 'Fuel surcharges apply?', o: ['Yes', 'No', 'Sometimes'] },
      { k: 'surchargeCalc', l: 'How the surcharge is calculated' },
      { k: 'originComplications', l: 'Country / port of origin complications?', o: ['Yes', 'No'] },
      { k: 'originNotes', l: 'If yes — customs, delays, duties, documentation' },
      { k: 'documentation', l: 'Special documentation required', t: 'multi', o: ['Bill of lading', 'Certificate of origin', 'MSDS / SDS', 'Phytosanitary cert', 'Import permits', 'Back haul', 'Other'], w: 1 },
      { k: 'leadTime', l: 'Typical lead time, order to delivery' }, { k: 'carrier', l: 'Preferred carrier(s) / freight broker' },
      { k: 'notes', l: 'Other freight, logistics or documentation details', t: 'textarea', w: 1 }] },
    { id: 'receiving', n: '8', title: 'On-site receiving & space', f: [
      { k: 'location', l: 'Where material is received / stored on-site' }, { k: 'bin', l: 'Specific bin, bay or storage area' },
      { k: 'specialEquipment', l: 'Special equipment needed to receive?', o: ['Yes', 'No'] }, { k: 'equipment', l: 'Equipment or setup required' },
      { k: 'advanceNotice', l: 'Advance notice required for delivery?', o: ['Yes', 'No'] }, { k: 'noticeDetails', l: 'How much notice and who coordinates' },
      { k: 'minMax', l: 'Min / max on-site inventory levels', w: 1 }, { k: 'signoff', l: 'Who physically receives and signs off' },
      { k: 'notes', l: 'Receiving process, space constraints, seasonal storage', t: 'textarea', w: 1 }] },
    { id: 'risk', n: '9', title: 'Risk, backup & continuity', f: [
      { k: 'level', l: 'Supply risk with this vendor', o: ['Low', 'Medium', 'High'] },
      { k: 'vulnerability', l: 'Our biggest vulnerability with this supplier' },
      { k: 'backup', l: 'Backup or secondary supplier?', o: ['Yes', 'No', 'In process'] }, { k: 'backupSupplier', l: 'Backup supplier' },
      { k: 'reorderTrigger', l: 'Minimum inventory level that triggers a reorder', w: 1 },
      { k: 'failureHistory', l: 'What happened when they failed to deliver on time', t: 'textarea' },
      { k: 'notes', l: 'Other risk, dependency or continuity notes', t: 'textarea' }] },
    { id: 'review', n: '10', title: 'Relationship management & annual review', f: [
      { k: 'frequency', l: 'How often we formally review this relationship' }, { k: 'leader', l: 'Who leads the review' },
      { k: 'lastNegotiation', l: 'Last price / terms negotiation and outcome', t: 'textarea', w: 1 },
      { k: 'contractDates', l: 'Contract renewal dates or notice periods to track' },
      { k: 'satisfied', l: 'Satisfied with performance?', o: ['Yes', 'Mostly', 'No — see notes'] },
      { k: 'switchTriggers', l: 'What would make us consider switching' },
      { k: 'singlePersonKnowledge', l: 'Anything only one person on our team knows', w: 1 },
      { k: 'other', l: 'Anything else relevant to managing this relationship over time', t: 'textarea', w: 1 }] },
    { id: 'meta', n: '✎', title: 'Profile record', f: [
      { k: 'completedBy', l: 'Completed by' }, { k: 'dateCompleted', l: 'Date completed', t: 'date' }, { k: 'lastReviewed', l: 'Last reviewed', t: 'date' }, { k: 'source', l: 'Source' }] }
  ];
  var KINDS = ['Primary', 'Secondary', 'Logistics / Freight', 'Other'], RELS = ['Close friend / trusted', 'Acquaintance', 'Near retirement', 'New contact'];
  var PRICE_COLS = ['annual_spend', 'current_price', 'pricing_type', 'hit_thresholds', 'volume_breaks', 'notes'];

  /* ================= helpers ================= */
  function norm(s) { return String(s == null ? '' : s).toLowerCase().replace(/[™®©]/g, '').replace(/[^a-z0-9]+/g, ' ').trim(); }
  function must(r) { if (r.error) throw r.error; return r.data; }
  function toast(msg) {
    var t = document.createElement('div'); t.className = 'toast'; t.setAttribute('role', 'status'); t.textContent = msg;
    document.body.appendChild(t); setTimeout(function () { t.remove(); }, 3200);
  }
  function openModal(html) {
    modalRoot.innerHTML = '<div class="scrim"><div class="modal wide" role="dialog" aria-modal="true">' + html + '</div></div>';
    var scrim = $('.scrim', modalRoot);
    scrim.addEventListener('mousedown', function (e) { if (e.target === scrim) closeModal(); });
    document.addEventListener('keydown', escClose);
    return $('.modal', modalRoot);
  }
  function escClose(e) { if (e.key === 'Escape') closeModal(); }
  function closeModal() { modalRoot.innerHTML = ''; document.removeEventListener('keydown', escClose); }
  function byId(id) { return S.list.find(function (s) { return s.id === id; }); }
  function fmtDate(d) { return d ? new Date(d).toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' }) : ''; }
  function val(s, sec, f) { return sec.top ? s[f.k] : sec.cost ? (s.pricing || {})[f.k] : (s[sec.id] || {})[f.k]; }
  function blank(v) { return v == null || v === '' || (Array.isArray(v) && !v.length); }
  function gaps(s) {
    var n = 0;
    SEC.forEach(function (sec) { if (sec.id === 'meta' || sec.contacts) return; if (sec.cost && !S.canCost) return; sec.f.forEach(function (f) { if (blank(val(s, sec, f))) n++; }); });
    if (!s.contacts.length) n++;
    return n;
  }
  function riskTag(l) { return l ? '<span class="tag ' + (l === 'High' ? 'bad' : l === 'Medium' ? 'warn' : 'ok') + '">' + esc(l) + ' risk</span>' : ''; }
  function healthTag(h) { return h ? '<span class="tag ' + (h === 'Strong' ? 'ok' : h === 'Fragile' ? 'bad' : h === 'Neutral' ? 'warn' : '') + '">' + esc(h) + '</span>' : ''; }
  function noBackup(s) { return (s.risk || {}).backup === 'No' || (s.risk || {}).backup === 'In process'; }
  function single(s) { var v = String((s.review || {}).singlePersonKnowledge || '').trim(); return !!v && !/^(no|none|n\/a)$/i.test(v); }
  function primary(s) { return s.contacts.find(function (c) { return c.kind === 'Primary'; }) || s.contacts[0]; }
  function productsOf(s) { return S.products.filter(function (p) { return p.sup[s.id]; }); }
  function fertsOf(s) { return S.ferts.filter(function (f) { return f.supplier_id === s.id; }); }

  /* ================= load ================= */
  async function load() {
    var res = await Promise.all([
      core.from('suppliers').select('*').order('name'),
      core.from('supplier_contacts').select('*').order('sort'),
      core.from('supplier_pricing').select('*'),
      core.from('product_suppliers').select('*'),
      core.from('products').select('id,name,category,active').order('name'),
      core.from('fert_items').select('id,name,grp,supplier,supplier_id,active').order('name')
    ]);
    var list = must(res[0]), contacts = {}, pricing = {};
    must(res[1]).forEach(function (c) { (contacts[c.supplier_id] = contacts[c.supplier_id] || []).push(c); });
    S.canCost = !res[2].error;                                     /* the table reads as empty, not an error, when cost is hidden; the rpc below decides */
    (res[2].data || []).forEach(function (p) { pricing[p.supplier_id] = p; });
    list.forEach(function (s) { s.contacts = contacts[s.id] || []; s.pricing = pricing[s.id] || {}; });
    S.list = list;
    var links = {};
    must(res[3]).forEach(function (l) { (links[l.product_id] = links[l.product_id] || {})[l.supplier_id] = l; });
    S.products = must(res[4]).map(function (p) { p.sup = links[p.id] || {}; return p; });
    S.ferts = res[5].error ? [] : res[5].data;
  }
  async function show() {
    if (S.loaded) return;
    S.loaded = true;
    view.innerHTML = '<p class="muted">Loading…</p>';
    try {
      var res = await Promise.all([R.myHub(), core.rpc('can_count_fert'), core.rpc('can_see_costs'), core.rpc('can_edit_sourcing')]);
      /* the inventory team edits everything; the people filling in ingredient sourcing edit profiles too, but not which packaged items a supplier has */
      S.me = res[0].me || {}; S.team = !res[1].error && res[1].data === true; S.can = S.team || (!res[3].error && res[3].data === true); S.canCost = !res[2].error && res[2].data === true;
      await load(); shell(); rows();
      if (S.openAfter) { var id = S.openAfter; S.openAfter = null; if (byId(id)) detail(byId(id)); }
    } catch (err) { S.loaded = false; fail(err); }
  }
  async function reload(msg) {
    try { await load(); if ($('#s-rows')) rows(); if (msg) toast(msg); if (msg && window.RexiusSourcing && window.RexiusSourcing.refresh) window.RexiusSourcing.refresh(); }
    catch (err) { toast(R.friendly(err)); }
  }
  function fail(err) {
    var setup = err && (err.code === '42P01' || err.code === 'PGRST205' || err.code === 'PGRST202');
    view.innerHTML = '<div class="panel notice"><h2>' + (setup ? 'One-time setup needed' : 'Couldn\'t load suppliers') + '</h2>' +
      (setup ? '<p class="muted" style="margin:0">Run <code>sql/core_010_suppliers.sql</code> in the Production Supabase SQL editor, then reload this page.</p>'
             : '<p>' + esc(R.friendly(err)) + '</p>') + '</div>';
  }

  /* ================= list ================= */
  function shell() {
    var cats = Array.from(new Set(S.list.map(function (s) { return s.category; }).filter(Boolean))).sort();
    view.innerHTML =
      '<div class="head"><h1>Suppliers</h1><span class="count" id="s-count"></span>' + (S.can ? '' : '<span class="tag">View only</span>') + '</div>' +
      '<div class="tools"><input type="search" id="s-q" placeholder="Search supplier, material, contact, location" aria-label="Search suppliers">' +
      '<select id="s-cat" aria-label="Category"><option value="">All categories</option>' + cats.map(function (c) { return '<option>' + esc(c) + '</option>'; }).join('') + '</select>' +
      '<select id="s-risk" aria-label="Risk"><option value="">Any risk</option><option>Low</option><option>Medium</option><option>High</option></select>' +
      '<select id="s-flag" aria-label="Flag"><option value="">Everything</option><option value="nobackup">No backup supplier</option><option value="single">Single-person knowledge</option>' +
      '<option value="gaps">Profile has gaps</option><option value="noproducts">Nothing linked yet</option></select>' +
      '<label class="chk"><input type="checkbox" id="s-off"> Show inactive</label><span class="sp"></span>' +
      (S.can ? '<button class="btn primary" id="s-add">Add supplier</button>' : '') + '</div>' +
      '<div class="scroll"><table><thead><tr><th>Supplier</th><th>Materials</th><th>Supplies</th><th>Primary contact</th><th>Lead time</th><th>Risk</th><th>Relationship</th><th></th></tr></thead>' +
      '<tbody id="s-rows"></tbody></table></div>' +
      '<p class="muted" style="margin-top:10px;font-size:.84rem">One profile per supplier, from the Supplier Sourcing Profile form. ' +
      (S.can ? 'Open a supplier to see the full profile, edit it, and tick the products and fertilizer items we buy from them.' : 'Open a supplier to see the full profile. Admins and the inventory team edit.') +
      (S.canCost ? '' : ' Prices and spend show only to the inventory team and Mix Maker users.') + '</p>';
    $('#s-q').addEventListener('input', function (e) { S.q = e.target.value; rows(); });
    $('#s-cat').addEventListener('change', function (e) { S.cat = e.target.value; rows(); });
    $('#s-risk').addEventListener('change', function (e) { S.risk = e.target.value; rows(); });
    $('#s-flag').addEventListener('change', function (e) { S.flag = e.target.value; rows(); });
    $('#s-off').addEventListener('change', function (e) { S.showOff = e.target.checked; rows(); });
    if (S.can) $('#s-add').addEventListener('click', function () { editDialog(null); });
    $('#s-rows').addEventListener('click', function (e) {
      var b = e.target.closest('[data-open]'); if (b) detail(byId(b.dataset.open));
    });
  }
  function visible() {
    var q = norm(S.q);
    return S.list.filter(function (s) {
      if (!S.showOff && !s.active) return false;
      if (S.cat && s.category !== S.cat) return false;
      if (S.risk && (s.risk || {}).level !== S.risk) return false;
      if (S.flag === 'nobackup' && !noBackup(s)) return false;
      if (S.flag === 'single' && !single(s)) return false;
      if (S.flag === 'gaps' && !gaps(s)) return false;
      if (S.flag === 'noproducts' && (productsOf(s).length || fertsOf(s).length)) return false;
      if (!q) return true;
      var hay = [s.name, s.category, s.materials, s.ship_from, s.address, s.website, (s.risk || {}).backupSupplier, (s.ownership || {}).decisionOwner]
        .concat(s.contacts.map(function (c) { return c.name + ' ' + c.title + ' ' + c.email; }))
        .concat(productsOf(s).map(function (p) { return p.name; })).concat(fertsOf(s).map(function (f) { return f.name; })).join(' ');
      return norm(hay).indexOf(q) !== -1;
    });
  }
  function rows() {
    var list = visible();
    var nb = S.list.filter(function (s) { return s.active && noBackup(s); }).length, sg = S.list.filter(function (s) { return s.active && single(s); }).length;
    $('#s-count').textContent = list.length + ' of ' + S.list.length + (nb ? ' · ' + nb + ' without a backup' : '') + (sg ? ' · ' + sg + ' single-person' : '');
    $('#s-rows').innerHTML = list.length ? list.map(function (s) {
      var c = primary(s), ps = productsOf(s), fs = fertsOf(s), g = gaps(s), n = ps.length + fs.length;
      return '<tr class="' + (s.active ? '' : 'off') + '"><td class="name"><b><a class="link" data-open="' + esc(s.id) + '" href="#suppliers">' + esc(s.name) + '</a></b>' +
        (s.active ? '' : ' <span class="tag">Inactive</span>') +
        '<span class="sub">' + esc([s.category, s.ship_from].filter(Boolean).join(' · ')) + '</span></td>' +
        '<td>' + esc(s.materials) + '</td>' +
        '<td>' + (n ? esc(ps.map(function (p) { return p.name; }).concat(fs.map(function (f) { return f.name; })).slice(0, 3).join(', ')) + (n > 3 ? '<span class="sub">+ ' + (n - 3) + ' more</span>' : '') : '<span class="muted">—</span>') + '</td>' +
        '<td>' + (c ? esc(c.name) + (c.phone ? '<span class="sub mono">' + esc(c.phone) + '</span>' : '') : '<span class="muted">—</span>') + '</td>' +
        '<td>' + esc((s.logistics || {}).leadTime || '') + '</td>' +
        '<td>' + riskTag((s.risk || {}).level) + (noBackup(s) ? ' <span class="tag bad">No backup</span>' : '') + '</td>' +
        '<td>' + healthTag((s.standing || {}).health) + (single(s) ? ' <span class="tag warn">Single-person</span>' : '') + (g ? '<span class="sub">' + g + ' blank' + (g > 1 ? 's' : '') + '</span>' : '') + '</td>' +
        '<td class="n"><button class="btn sm" data-open="' + esc(s.id) + '">' + (S.can ? 'Open' : 'View') + '</button></td></tr>';
    }).join('') : '<tr><td class="empty" colspan="8">' + (S.list.length ? 'No suppliers match.' : 'No suppliers yet.' + (S.can ? ' Add the first one.' : '')) + '</td></tr>';
  }

  /* ================= one supplier: read ================= */
  function field(s, sec, f) {
    var v = val(s, sec, f);
    if (f.t === 'table') {
      var rowsT = Array.isArray(v) ? v : [];
      if (!rowsT.length) return '<div class="field full"><span>' + esc(f.l) + '</span><span class="muted" style="font-weight:400">Not recorded</span></div>';
      return '<div class="field full"><span>' + esc(f.l) + '</span><div class="scroll"><table><thead><tr>' + f.cols.map(function (c) { return '<th>' + esc(c[1]) + '</th>'; }).join('') + '</tr></thead><tbody>' +
        rowsT.map(function (r) { return '<tr>' + f.cols.map(function (c) { return '<td>' + esc(r[c[0]] || '') + '</td>'; }).join('') + '</tr>'; }).join('') + '</tbody></table></div></div>';
    }
    var txt = f.t === 'multi' ? (Array.isArray(v) ? v.join(', ') : '') : (v || '');
    return '<div class="field' + (f.w ? ' full' : '') + '"><span>' + esc(f.l) + '</span><span style="font-weight:400;white-space:pre-line;overflow-wrap:anywhere' + (f.m ? ';font-family:var(--f-mono)' : '') + '">' +
      (txt ? esc(txt) : '<span class="muted">Not recorded</span>') + '</span></div>';
  }
  function contactsRead(s) {
    if (!s.contacts.length) return '<p class="muted" style="margin:0">No contacts recorded.</p>';
    return '<div class="scroll"><table><thead><tr><th>Type</th><th>Name</th><th>Title</th><th>Phone</th><th>Email</th><th>Relationship</th><th>Notes</th></tr></thead><tbody>' +
      s.contacts.map(function (c) {
        return '<tr><td>' + esc(c.kind) + '</td><td><b>' + esc(c.name) + '</b></td><td>' + esc(c.title) + '</td>' +
          '<td class="mono">' + esc(c.phone) + (c.phone ? ' <button class="linkbtn" style="display:inline" data-copy="' + esc(c.phone) + '" type="button">copy</button>' : '') + '</td>' +
          '<td class="mono">' + esc(c.email) + (c.email ? ' <button class="linkbtn" style="display:inline" data-copy="' + esc(c.email) + '" type="button">copy</button>' : '') + '</td>' +
          '<td>' + esc(c.relationship) + '</td><td class="muted">' + esc(c.notes) + '</td></tr>';
      }).join('') + '</tbody></table></div>';
  }
  function suppliesRead(s) {
    var ps = productsOf(s), fs = fertsOf(s);
    if (!ps.length && !fs.length) return '<p class="muted" style="margin:0">Nothing linked yet.' + (S.can ? ' Edit the profile to tick the products and fertilizer items we buy from them.' : '') + '</p>';
    return '<div class="sum">' + ps.map(function (p) {
        return '<span class="tag' + (p.sup[s.id].is_primary ? ' ok' : '') + '" title="' + (p.sup[s.id].is_primary ? 'Primary supplier' : 'Also supplies') + '">' + esc(p.name) + (p.sup[s.id].is_primary ? ' ★' : '') + '</span>';
      }).join('') + fs.map(function (f) { return '<span class="tag warn" title="Fertilizer item">' + esc(f.name) + '</span>'; }).join('') + '</div>' +
      (ps.some(function (p) { return p.sup[s.id].is_primary; }) ? '<p class="muted" style="margin:6px 0 0;font-size:.8rem">★ primary supplier for that product. Orange tags are fertilizer items.</p>' : '');
  }
  function detail(s) {
    if (!s) return;
    var c = primary(s), ps = productsOf(s), fs = fertsOf(s);
    var facts = [['Decision owner', (s.ownership || {}).decisionOwner], ['Orders placed by', (s.ownership || {}).orderPlacer], ['Primary contact', c ? [c.name, c.phone].filter(Boolean).join(' · ') : ''],
                 ['Lead time', (s.logistics || {}).leadTime], ['Reorder trigger', (s.risk || {}).reorderTrigger], ['Backup', (s.risk || {}).backupSupplier || (s.risk || {}).backup]];
    if (S.canCost && s.pricing.annual_spend) facts.push(['Annual spend', s.pricing.annual_spend]);
    var m = openModal(
      '<div class="actions" style="align-items:flex-start"><div><h2>' + esc(s.name) + (s.active ? '' : ' <span class="tag">Inactive</span>') + '</h2>' +
      '<div class="sum" style="margin-top:6px">' + (s.category ? '<span class="tag">' + esc(s.category) + '</span>' : '') + riskTag((s.risk || {}).level) + healthTag((s.standing || {}).health) +
      ((s.standing || {}).yearsWorking ? '<span class="tag">' + esc(s.standing.yearsWorking) + '</span>' : '') + (noBackup(s) ? '<span class="tag bad">No backup supplier</span>' : '') +
      (single(s) ? '<span class="tag warn">Single-person knowledge</span>' : '') + '</div></div><span class="sp"></span>' +
      (S.can ? '<button class="btn primary" id="d-edit" type="button">Edit profile</button>' : '') + '</div>' +
      '<div class="form" style="background:var(--sunken);border-radius:var(--r);padding:10px 12px">' + facts.map(function (x) {
        return '<div class="field"><span>' + esc(x[0]) + '</span><span style="font-weight:400">' + (x[1] ? esc(x[1]) : '<span class="muted">—</span>') + '</span></div>'; }).join('') + '</div>' +
      '<div><h3 class="sec" style="border:0;padding-top:0;margin-top:0">Supplies</h3>' + suppliesRead(s) + '</div>' +
      SEC.map(function (sec) {
        if (sec.cost && !S.canCost) return '';
        var body = sec.contacts ? contactsRead(s) : '<div class="form">' + sec.f.map(function (f) { return field(s, sec, f); }).join('') + '</div>';
        var g = sec.contacts ? (s.contacts.length ? 0 : 1) : sec.f.filter(function (f) { return blank(val(s, sec, f)); }).length;
        return '<details class="dsec"' + (sec.n === '1' || sec.n === '4' || sec.n === '9' ? ' open' : '') + '><summary><span class="num">' + esc(sec.n) + '</span> ' + esc(sec.title) +
          (g && sec.id !== 'meta' ? '<span class="muted" style="font-weight:400;font-size:.78rem;margin-left:8px">' + g + ' blank</span>' : '') + '</summary>' + body + '</details>';
      }).join('') +
      '<p class="muted" style="margin:0;font-size:.8rem">' + (s.updated_at ? 'Last changed ' + esc(fmtDate(s.updated_at)) + '. ' : '') + ((s.meta || {}).completedBy ? 'Profile completed by ' + esc(s.meta.completedBy) + ((s.meta || {}).dateCompleted ? ' on ' + esc(fmtDate(s.meta.dateCompleted)) : '') + '.' : '') + '</p>' +
      '<div class="actions"><span class="sp"></span><button class="btn" id="d-close" type="button">Close</button></div>');
    $('#d-close', m).addEventListener('click', closeModal);
    if (S.can) $('#d-edit', m).addEventListener('click', function () { editDialog(s); });
    m.addEventListener('click', function (e) {
      var b = e.target.closest('[data-copy]'); if (!b) return;
      var txt = b.dataset.copy;
      (navigator.clipboard ? navigator.clipboard.writeText(txt) : Promise.reject()).then(function () { toast('Copied'); }, function () { toast(txt); });
    });
  }

  /* ================= one supplier: edit ================= */
  function inputFor(sec, f, v, id) {
    if (f.o) return '<select id="' + id + '" data-f="' + f.k + '"><option value="">—</option>' + f.o.map(function (o) { return '<option' + (o === v ? ' selected' : '') + '>' + esc(o) + '</option>'; }).join('') +
      (v && f.o.indexOf(v) === -1 ? '<option selected>' + esc(v) + '</option>' : '') + '</select>';
    if (f.t === 'textarea') return '<textarea id="' + id + '" data-f="' + f.k + '" rows="2" maxlength="2000">' + esc(v || '') + '</textarea>';
    if (f.t === 'date') return '<input type="date" id="' + id + '" data-f="' + f.k + '" value="' + esc(v || '') + '">';
    if (f.t === 'multi') { var arr = Array.isArray(v) ? v : []; return '<div class="checks" data-multi="' + f.k + '">' + f.o.map(function (o, i) { return '<label class="chk"><input type="checkbox" id="' + id + '_' + i + '" value="' + esc(o) + '"' + (arr.indexOf(o) !== -1 ? ' checked' : '') + '> ' + esc(o) + '</label>'; }).join('') + '</div>'; }
    if (f.t === 'table') { var rowsT = Array.isArray(v) ? v : []; return '<div class="scroll" data-table="' + f.k + '"><table class="setup"><thead><tr>' + f.cols.map(function (c) { return '<th>' + esc(c[1]) + '</th>'; }).join('') + '<th></th></tr></thead><tbody>' +
      rowsT.map(function (r) { return trow(f.cols, r); }).join('') + '</tbody></table><button type="button" class="btn sm" data-addrow style="margin:6px">+ Add row</button></div>'; }
    return '<input type="text" id="' + id + '" data-f="' + f.k + '" maxlength="300" list="' + (f.list ? 'sd-' + f.list : '') + '" value="' + esc(v || '') + '">';
  }
  function trow(cols, r) {
    return '<tr>' + cols.map(function (c) {
      return '<td>' + (c[2] ? '<select class="cell" data-col="' + c[0] + '"><option value="">—</option>' + c[2].map(function (o) { return '<option' + (o === r[c[0]] ? ' selected' : '') + '>' + esc(o) + '</option>'; }).join('') + '</select>'
        : '<input class="cell" data-col="' + c[0] + '" placeholder="' + esc(c[1]) + '" value="' + esc(r[c[0]] || '') + '">') + '</td>';
    }).join('') + '<td><button type="button" class="linkbtn" data-rmrow>remove</button></td></tr>';
  }
  var CCOLS = [['kind', 'Type', KINDS], ['name', 'Name'], ['title', 'Title / role'], ['phone', 'Phone'], ['email', 'Email'], ['relationship', 'Relationship', RELS], ['notes', 'Notes']];
  function editDialog(s) {
    var isNew = !s;
    s = s || { name: '', category: '', materials: '', website: '', country_of_origin: '', ship_from: '', address: '', context: '', active: true, contacts: [], pricing: {},
               standing: {}, ownership: {}, purchasing: {}, logistics: {}, receiving: {}, risk: {}, review: {}, meta: { source: '' } };
    var cats = Array.from(new Set(S.list.map(function (x) { return x.category; }).filter(Boolean))).sort();
    var m = openModal(
      '<h2>' + (isNew ? 'Add supplier' : 'Edit ' + esc(s.name)) + '</h2>' +
      '<datalist id="sd-cats">' + cats.map(function (c) { return '<option value="' + esc(c) + '">'; }).join('') + '</datalist>' +
      '<form class="form" id="sf" novalidate>' +
      '<label class="field full"><span>Supplier / company name</span><input id="e-name" maxlength="160" value="' + esc(s.name) + '"></label>' +
      SEC.map(function (sec) {
        if (sec.cost && !S.canCost) return '';
        var body;
        if (sec.contacts) body = '<div class="field full"><span>Contacts</span><div class="scroll" data-table="contacts"><table class="setup"><thead><tr>' + CCOLS.map(function (c) { return '<th>' + esc(c[1]) + '</th>'; }).join('') + '<th></th></tr></thead><tbody>' +
          s.contacts.map(function (c) { return trow(CCOLS, c); }).join('') + '</tbody></table><button type="button" class="btn sm" data-addrow style="margin:6px">+ Add contact</button></div></div>';
        else body = sec.f.map(function (f) {
          var id = 'e-' + sec.id + '-' + f.k, wide = f.w || f.t === 'table' || f.t === 'multi' || f.t === 'textarea';
          return '<div class="field' + (wide ? ' full' : '') + '" data-sec="' + sec.id + '"><label for="' + id + '">' + esc(f.l) + '</label>' + inputFor(sec, f, val(s, sec, f), id) + '</div>';
        }).join('');
        return '<h3 class="full sec"><span class="num">' + esc(sec.n) + '</span> ' + esc(sec.title) + '</h3>' + body;
      }).join('') +
      '<h3 class="full sec">Supplies</h3>' +
      '<div class="field full"><span>Catalog products we buy from them <small>— tick the product; tick ★ if they are the main source</small></span><div class="checks" id="e-prods" style="max-height:220px">' +
      S.products.filter(function (p) { return p.active || p.sup[s.id]; }).map(function (p) {
        var l = p.sup[s.id];
        return '<span class="pair"><label class="chk"><input type="checkbox" data-prod="' + esc(p.id) + '"' + (l ? ' checked' : '') + '> ' + esc(p.name) + '</label>' +
          '<label class="chk" title="Primary supplier"><input type="checkbox" data-prim="' + esc(p.id) + '"' + (l && l.is_primary ? ' checked' : '') + (l ? '' : ' disabled') + '> ★</label></span>';
      }).join('') + '</div></div>' +
      '<div class="field full"><span>Fertilizer items we buy from them <small>— an item has one supplier; ticking it here moves it from any other</small></span><div class="checks" id="e-ferts" style="max-height:220px">' +
      S.ferts.filter(function (f) { return f.active || f.supplier_id === s.id; }).map(function (f) {
        var other = f.supplier_id && f.supplier_id !== s.id ? byId(f.supplier_id) : null;
        return '<label class="chk"><input type="checkbox" data-fert="' + esc(f.id) + '"' + (f.supplier_id === s.id ? ' checked' : '') + (S.team ? '' : ' disabled title="Change a packaged item\'s supplier on its line under Sourcing by ingredient"') + '> ' + esc(f.name) + (other ? ' <span class="muted">(' + esc(other.name) + ')</span>' : '') + '</label>';
      }).join('') + '</div></div>' +
      '<label class="chk full" style="grid-column:1/-1"><input type="checkbox" id="e-active"' + (s.active ? ' checked' : '') + '> Active <span class="muted">— untick to hide the supplier without deleting it</span></label>' +
      '</form><div class="hint" id="e-hint" role="alert"></div>' +
      '<div class="actions">' + (isNew || !S.me.is_admin ? '' : '<button class="btn danger" id="e-del" type="button">Delete</button>') +
      '<span class="sp"></span><button class="btn" id="e-cancel" type="button">Cancel</button><button class="btn primary" id="e-save" type="button">Save</button></div>');
    var hint = $('#e-hint', m), form = $('#sf', m);
    $('#e-cancel', m).addEventListener('click', function () { closeModal(); if (!isNew) detail(byId(s.id) || s); });
    if (isNew) $('#e-name', m).focus();
    form.addEventListener('click', function (e) {
      var add = e.target.closest('[data-addrow]'), rm = e.target.closest('[data-rmrow]');
      if (add) {
        var wrap = add.closest('[data-table]'), key = wrap.dataset.table, cols = key === 'contacts' ? CCOLS : SEC.reduce(function (a, sec) { return a || (sec.f || []).find(function (f) { return f.k === key && f.t === 'table'; }); }, null).cols;
        wrap.querySelector('tbody').insertAdjacentHTML('beforeend', trow(cols, {}));
      }
      if (rm) rm.closest('tr').remove();
    });
    form.addEventListener('change', function (e) {
      if (e.target.dataset.prod) { var prim = form.querySelector('[data-prim="' + e.target.dataset.prod + '"]'); prim.disabled = !e.target.checked; if (!e.target.checked) prim.checked = false; }
    });
    function tableRows(wrap) {
      return Array.prototype.map.call(wrap.querySelectorAll('tbody tr'), function (tr) {
        var o = {}; tr.querySelectorAll('[data-col]').forEach(function (i) { o[i.dataset.col] = i.value.trim(); }); return o;
      }).filter(function (o) { return Object.keys(o).some(function (k) { return o[k] && k !== 'kind' && k !== 'relationship'; }); });
    }
    function collect() {
      var row = { name: $('#e-name', m).value.trim(), active: $('#e-active', m).checked }, pricing = {};
      SEC.forEach(function (sec) {
        if (sec.contacts || (sec.cost && !S.canCost)) return;
        var obj = sec.top ? row : sec.cost ? pricing : (row[sec.id] = {});
        sec.f.forEach(function (f) {
          if (f.t === 'multi') { obj[f.k] = Array.prototype.map.call(form.querySelectorAll('[data-multi="' + f.k + '"] input:checked'), function (i) { return i.value; }); return; }
          if (f.t === 'table') { obj[f.k] = tableRows(form.querySelector('[data-table="' + f.k + '"]')); return; }
          /* ids are unique per section, so look the input up by id */
          var inp = $('#e-' + sec.id + '-' + f.k, m); obj[f.k] = inp ? inp.value.trim() : '';
        });
      });
      return { row: row, pricing: pricing, contacts: tableRows(form.querySelector('[data-table="contacts"]')) };
    }

    $('#e-save', m).addEventListener('click', async function () {
      var d = collect(), btn = this;
      if (!d.row.name) { hint.textContent = 'Give the supplier a name.'; $('#e-name', m).focus(); return; }
      if (d.contacts.some(function (c) { return !c.name; })) { hint.textContent = 'Every contact needs a name (or remove the row).'; return; }
      btn.disabled = true; hint.textContent = '';
      try {
        var r = isNew ? await core.from('suppliers').insert(d.row).select('id').single() : await core.from('suppliers').update(d.row).eq('id', s.id).select('id').single();
        if (r.error) throw r.error;
        var id = r.data.id;
        if (S.canCost) must(await core.from('supplier_pricing').upsert(Object.assign({ supplier_id: id }, d.pricing), { onConflict: 'supplier_id' }));
        /* Contacts: replace the set. */
        must(await core.from('supplier_contacts').delete().eq('supplier_id', id));
        if (d.contacts.length) must(await core.from('supplier_contacts').insert(d.contacts.map(function (c, i) { return Object.assign({ supplier_id: id, sort: i }, c, { kind: c.kind || 'Other' }); })));
        /* Products: replace the set. */
        var links = Array.prototype.map.call(form.querySelectorAll('[data-prod]:checked'), function (i) {
          return { product_id: i.dataset.prod, supplier_id: id, is_primary: form.querySelector('[data-prim="' + i.dataset.prod + '"]').checked }; });
        must(await core.from('product_suppliers').delete().eq('supplier_id', id));
        if (links.length) must(await core.from('product_suppliers').insert(links));
        /* Fertilizer items: one supplier each. */
        var want = new Set(Array.prototype.map.call(form.querySelectorAll('[data-fert]:checked'), function (i) { return i.dataset.fert; }));
        var had = isNew ? [] : fertsOf(s).map(function (f) { return f.id; });
        var drop = had.filter(function (x) { return !want.has(x); }), addF = Array.from(want).filter(function (x) { return had.indexOf(x) === -1; });
        if (drop.length) must(await core.from('fert_items').update({ supplier_id: null }).in('id', drop));
        for (var k = 0; k < drop.length; k++) { var fd = S.ferts.find(function (f) { return f.id === drop[k]; }); if (fd && norm(fd.supplier) === norm(s.name)) must(await core.from('fert_items').update({ supplier: '' }).eq('id', fd.id)); }
        if (addF.length) must(await core.from('fert_items').update({ supplier_id: id }).in('id', addF));
        for (var k2 = 0; k2 < addF.length; k2++) { var fa = S.ferts.find(function (f) { return f.id === addF[k2]; }); if (fa && !fa.supplier) must(await core.from('fert_items').update({ supplier: d.row.name }).eq('id', fa.id)); }
        closeModal();
        await reload(isNew ? 'Supplier added.' : 'Saved.');
        if (window.RexiusProductsIO && window.RexiusProductsIO.reload) window.RexiusProductsIO.reload();
        detail(byId(id));
      } catch (err) {
        btn.disabled = false;
        hint.textContent = err && err.code === '23505' ? 'A supplier with that name already exists.' : err && err.code === '42501' ? 'Only admins and the inventory team can change suppliers.' : R.friendly(err);
      }
    });
    var del = $('#e-del', m);
    if (del) del.addEventListener('click', async function () {
      if (!this.dataset.armed) { this.dataset.armed = '1'; this.textContent = 'Confirm delete'; hint.textContent = 'This removes the supplier, its contacts and its product links for good. Untick "Active" instead to just hide it.'; return; }
      this.disabled = true;
      var r = await core.from('suppliers').delete().eq('id', s.id);
      if (r.error) { this.disabled = false; hint.textContent = R.friendly(r.error); return; }
      closeModal(); await reload('Deleted.');
      if (window.RexiusProductsIO && window.RexiusProductsIO.reload) window.RexiusProductsIO.reload();
    });
  }

  window.RexiusSuppliers = {
    show: show, reload: reload,
    /* Other tabs open a supplier by id (the Supplier column on Available Products). */
    open: function (id) { if (S.loaded && byId(id)) detail(byId(id)); else { S.openAfter = id; show(); } },
    /* Sourcing by ingredient opens a supplier's edit window in place. */
    edit: async function (id) {
      if (!S.loaded) await show(); else { try { await load(); } catch (e) { /* what is loaded */ } }
      var s = byId(id); if (!s) return 'missing';
      if (S.can) editDialog(s); else detail(s);
      return 'ok';
    }
  };
})();
