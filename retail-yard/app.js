/* =============================================================
   Retail Yard Tracker
   - Demo mode (no config.js values): sample data in this browser only.
   - Live mode: config.js is generated at deploy time from environment
     variables by scripts/build.mjs. No keys live in this source file.
   ============================================================= */
'use strict';

/* ---------- Runtime configuration (OWASP A05 / A02) ----------
   config.js sets window.RYT_CONFIG = { supabaseUrl, supabaseKey }.
   The only key that may ever reach a browser is Supabase's PUBLIC key
   (legacy "anon" JWT or new "sb_publishable_…"). It grants nothing on its
   own: every read/write is still checked by Row Level Security and
   column grants in supabase/schema.sql.
   Server-side secrets (service_role / sb_secret_… / Shopify webhook secret)
   live only in Supabase Edge Function secrets. readConfig() refuses to start
   if one is ever pasted into config.js by mistake, so it cannot be used
   from the page. */
function readConfig(){
  const raw=(typeof window!=='undefined'&&window.RYT_CONFIG)||{};
  const url=String(raw.supabaseUrl||'').trim();
  const key=String(raw.supabaseKey||'').trim();
  if(!url&&!key) return {url:'',key:'',problem:null};
  // Only accept an https Supabase project URL (blocks javascript:, http:, look-alike hosts).
  if(!/^https:\/\/[a-z0-9]{20}\.supabase\.co$/.test(url)) return {url:'',key:'',problem:'The Supabase URL in config.js is not a valid https://<project>.supabase.co address.'};
  if(/^sb_secret_/.test(key)) return {url:'',key:'',problem:'config.js contains a SECRET key. Remove it, rotate that key in Supabase, and use the publishable key instead.'};
  if(/^eyJ/.test(key)){
    try{
      const payload=JSON.parse(atob(key.split('.')[1].replace(/-/g,'+').replace(/_/g,'/')));
      if(payload.role!=='anon') return {url:'',key:'',problem:'config.js contains a service_role key. Remove it, rotate it in Supabase, and use the anon/publishable key instead.'};
    }catch{ return {url:'',key:'',problem:'The Supabase key in config.js could not be read.'}; }
  } else if(!/^sb_publishable_[A-Za-z0-9_-]{10,}$/.test(key)){
    return {url:'',key:'',problem:'The Supabase key in config.js is not a public (anon or publishable) key.'};
  }
  return {url,key,problem:null};
}
const CONFIG=readConfig();
const DB_SCHEMA='yard';   // must match the schema in supabase/schema.sql and Data API → Exposed schemas

/* =============================================================
   INPUT VALIDATION (OWASP A03 Injection / A04 Insecure Design)
   -------------------------------------------------------------
   Every write the app makes goes through validateWrite() — one choke point
   in front of both the live and demo adapters, so no form can skip it.
   - Schema per table + operation: types, ranges, lengths, enums, patterns.
   - Unknown fields are REJECTED (not silently dropped).
   - Strings are normalised (NFC), control characters replaced, trimmed.
   This is for fast, friendly feedback. The database enforces the same rules
   independently (CHECK constraints, column grants, RLS in schema.sql), so a
   request that bypasses this page is still validated.
   ============================================================= */
class ValidationError extends Error { constructor(msg){ super(msg); this.name='ValidationError'; } }

const V={
  id:      (o={})=>({type:'id',...o}),
  str:     (max,o={})=>({type:'str',max,...o}),
  num:     (min,max,o={})=>({type:'num',min,max,...o}),
  int:     (min,max,o={})=>({type:'int',min,max,...o}),
  bool:    (o={})=>({type:'bool',...o}),
  oneOf:   (vals,o={})=>({type:'enum',vals,...o}),
  date:    (back,ahead,o={})=>({type:'date',back,ahead,...o}),
  strList: (maxItems,maxLen,o={})=>({type:'strList',maxItems,maxLen,...o}),
};
const HAUL_GROUP_KEYS=['bark','sawdust','primary','fng','turf','compost'];
const TRUCK_NO_RE=/^[A-Za-z0-9][A-Za-z0-9 #/-]{0,19}$/;
const BIN_CODE_RE=/^[A-Za-z0-9][A-Za-z0-9 _-]{0,11}$/;

// req: required on insert. null: may be null. Updates are partial (only listed fields allowed).
const WRITE_SCHEMAS={
  'internal_orders.insert':{
    customer:V.str(120,{req:true,label:'Customer'}), reference:V.str(120,{null:true,label:'Reference'}),
    product_id:V.id({req:true}), bin_id:V.id({req:true}),
    qty_yd:V.num(0.01,1000,{req:true,label:'Volume'}),
    tote_count:V.int(1,1000,{null:true,label:'Number of totes'}), tote_size_yd:V.num(0.01,20,{null:true,label:'Tote size'}),
    pull_on:V.date(366,31,{null:true,label:'Date'}), status:V.oneOf(['pulled'],{req:true}), notes:V.str(500,{null:true,label:'Notes'}) },
  'internal_orders.update':{ status:V.oneOf(['cancelled']) },
  'shopify_order_lines.update':{
    product_id:V.id(), yd_each:V.num(0.01,1000,{label:'Yards per item'}), qty_yd:V.num(0.01,100000,{label:'Volume'}),
    status:V.oneOf(['pulled','ignored']) },
  'products.insert':{
    name:V.str(80,{req:true,label:'Product name'}), sku:V.str(40,{null:true,label:'SKU'}),
    shopify_product_id:V.int(1,Number.MAX_SAFE_INTEGER,{null:true,label:'Shopify product ID'}),
    shopify_titles:V.strList(10,200,{label:'Shopify titles'}), shopify_variant_match:V.str(40,{null:true,label:'Variant text'}),
    haul_group:V.oneOf(HAUL_GROUP_KEYS,{null:true,label:'Haul group'}), active:V.bool(),
    hauled_by:V.oneOf(['bulk','slinger','external'],{null:true,label:'Hauled by'}), supplier:V.str(80,{null:true,label:'Supplier'}),
    order_size_1_yd:V.num(0.25,500,{null:true,label:'Order size 1'}), order_size_2_yd:V.num(0.25,500,{null:true,label:'Order size 2'}) },
  'receipts.insert':{
    bin_id:V.id({req:true,label:'Bin'}), product_id:V.id({req:true,label:'Product'}), qty_yd:V.num(0.01,2000,{req:true,label:'Volume'}),
    delivered_by:V.oneOf(['bulk','slinger','external'],{req:true,label:'Delivered by'}), company:V.str(80,{null:true,label:'Company'}),
    received_on:V.date(31,0,{req:true,label:'Date'}), status:V.oneOf(['done'],{req:true}), notes:V.str(500,{null:true,label:'Notes'}) },
  'receipts.update':{ status:V.oneOf(['cancelled']) },
  'products.update':null,   // same fields as insert, all optional (set below)
  'bins.insert':{
    code:V.str(12,{req:true,pattern:BIN_CODE_RE,label:'Bin code'}), product_id:V.id({null:true}),
    capacity_yd:V.num(0,2000,{req:true,label:'Capacity'}), reorder_yd:V.num(0,2000,{req:true,label:'Reorder point'}),
    sort:V.int(-10000,10000,{label:'Sort order'}), active:V.bool(), notes:V.str(500,{null:true,label:'Notes'}),
    map_x:V.int(1,30,{null:true,label:'Map column'}), map_y:V.int(1,500,{null:true,label:'Map row'}),
    map_w:V.int(1,10,{label:'Map width'}), map_h:V.int(1,50,{label:'Map height'}),
    display_unit:V.oneOf(['yd3','units']), no_capacity:V.bool(), hide_volume:V.bool(), alert_over_yd:V.num(0.01,5000,{null:true,label:'Alert level'}) },
  'bins.update':null,
  'backfill_requests.insert':{
    product_id:V.id({req:true}), bin_id:V.id({req:true}), qty_yd:V.num(0.01,2000,{null:true,label:'Volume'}),   // null: Kevin picks the truck and volume
    needed_by:V.date(31,366,{null:true,label:'Needed by'}), method:V.oneOf(['bulk','slinger'],{req:true}),
    status:V.oneOf(['requested'],{req:true}), notes:V.str(500,{null:true,label:'Notes'}),
    goal:V.oneOf(['load','fill']) },               // one load, or keep hauling until the bin is at the fill level
  'backfill_requests.update':{ status:V.oneOf(['cancelled']), priority:V.int(1,999,{null:true,label:'Priority'}),
    goal:V.oneOf(['load']) },                       // "That's enough" turns a fill order back into a plain one
  'hauls.insert':{
    request_id:V.id({null:true}), method:V.oneOf(['bulk','slinger'],{req:true}),
    truck_no:V.str(20,{req:true,pattern:TRUCK_NO_RE,label:'Truck number'}), loads:V.int(1,50,{label:'Loads'}),
    conditions:V.oneOf(['dry','wet'],{null:true}), product_id:V.id({req:true}), bin_id:V.id({req:true}),
    volume_yd:V.num(0.01,2000,{req:true,label:'Volume'}), haul_on:V.date(366,366,{req:true,label:'Date'}),
    status:V.oneOf(['scheduled','delivered'],{req:true}) },
  'hauls.update':{ status:V.oneOf(['scheduled','en_route','delivered','cancelled']), bin_id:V.id({label:'Bin'}) },
  'debris_events.insert':{
    kind:V.oneOf(['intake','grind','removal'],{req:true}), bin_id:V.id({req:true,label:'Pile'}),
    qty_yd:V.num(0.01,2000,{req:true,label:'Volume'}), to_bin_id:V.id({null:true,label:'Ground pile'}),
    to_qty_yd:V.num(0.01,2000,{null:true,label:'Ground material made'}), source:V.str(120,{null:true,label:'From'}),
    hauler:V.str(40,{null:true,label:'Hauler'}), loads:V.int(1,50,{null:true,label:'Loads'}),
    happened_on:V.date(366,366,{req:true,label:'Date'}), status:V.oneOf(['done','scheduled'],{req:true}),
    notes:V.str(500,{null:true,label:'Notes'}) },
  'debris_events.update':{ status:V.oneOf(['done','cancelled']) },
  'movements.insert':{
    bin_id:V.id({req:true}), product_id:V.id({null:true}), qty_yd:V.num(-5000,5000,{req:true,nonZero:true,label:'Volume'}),
    kind:V.oneOf(['count','adjustment'],{req:true}), occurred_on:V.date(366,1,{req:true,label:'Date'}), note:V.str(300,{null:true,label:'Reason'}) },
};
// Updates of catalog rows: same fields as insert, nothing required.
for(const t of ['products','bins']){
  const s={}; for(const [k,f] of Object.entries(WRITE_SCHEMAS[t+'.insert'])) s[k]={...f,req:false}; WRITE_SCHEMAS[t+'.update']=s;
}

// Strip every Unicode control char (\p{Cc}, incl. U+0085) and line/paragraph separators — matches the DB's [[:cntrl:]] check.
const cleanStr=v=>String(v).normalize('NFC').replace(/[\p{Cc}\u2028\u2029]/gu,' ').replace(/\s{2,}/g,' ').trim();
const isId=v=>typeof v==='string'&&/^[A-Za-z0-9-]{1,64}$/.test(v);   // uuid in live mode; demo ids are similar
function checkField(name,f,v){
  const label=f.label||name;
  if(v===undefined){ if(f.req) throw new ValidationError(`${label} is required.`); return undefined; }
  if(v===null||(typeof v==='string'&&v.trim()==='')){
    if(f.req) throw new ValidationError(`${label} is required.`);
    if(f.null) return null;
    throw new ValidationError(`${label} can't be empty.`);
  }
  switch(f.type){
    case 'id': if(!isId(v)) throw new ValidationError(`${label} is not valid.`); return v;
    case 'str': {
      const s=cleanStr(v);
      if(!s){ if(f.req) throw new ValidationError(`${label} is required.`); return null; }
      if(s.length>f.max) throw new ValidationError(`${label} is too long (max ${f.max} characters).`);
      if(f.pattern&&!f.pattern.test(s)) throw new ValidationError(`${label} has characters that aren't allowed.`);
      return s;
    }
    case 'num': case 'int': {
      const n=typeof v==='number'?v:Number(String(v).trim());
      if(!Number.isFinite(n)) throw new ValidationError(`${label} must be a number.`);
      if(f.type==='int'&&!Number.isInteger(n)) throw new ValidationError(`${label} must be a whole number.`);
      if(n<f.min||n>f.max) throw new ValidationError(`${label} must be between ${f.min} and ${f.max}.`);
      if(f.nonZero&&n===0) throw new ValidationError(`${label} can't be zero.`);
      return f.type==='int'?n:Math.round(n*100)/100;
    }
    case 'bool': if(typeof v!=='boolean') throw new ValidationError(`${label} must be yes or no.`); return v;
    case 'enum': if(!f.vals.includes(v)) throw new ValidationError(`${label} has an unexpected value.`); return v;
    case 'date': {
      if(typeof v!=='string'||!/^\d{4}-\d{2}-\d{2}$/.test(v)||isNaN(Date.parse(v+'T12:00:00'))) throw new ValidationError(`${label} must be a valid date.`);
      const diff=dayDiff(v);
      if(diff< -f.back||diff>f.ahead) throw new ValidationError(`${label} is too far ${diff<0?'in the past':'in the future'}.`);
      return v;
    }
    case 'strList': {
      if(!Array.isArray(v)) throw new ValidationError(`${label} must be a list.`);
      const out=[...new Set(v.map(cleanStr).filter(Boolean))];
      if(out.length>f.maxItems) throw new ValidationError(`${label}: at most ${f.maxItems} entries.`);
      if(out.some(s=>s.length>f.maxLen)) throw new ValidationError(`${label}: each entry must be ${f.maxLen} characters or fewer.`);
      return out;
    }
  }
  throw new ValidationError(`${label} is not valid.`);
}
function validateWrite(table,op,row){
  const schema=WRITE_SCHEMAS[table+'.'+op];
  if(!schema) throw new ValidationError('That change is not allowed from this page.');
  if(!row||typeof row!=='object'||Array.isArray(row)) throw new ValidationError('Invalid data.');
  const extra=Object.keys(row).filter(k=>!(k in schema));
  if(extra.length) throw new ValidationError('Unexpected field: '+extra.slice(0,3).join(', '));   // reject, don't strip
  const out={};
  for(const [k,f] of Object.entries(schema)){
    if(op==='update'&&!(k in row)) continue;
    const v=checkField(k,f,row[k]);
    if(v!==undefined) out[k]=v;
  }
  if(op==='update'&&!Object.keys(out).length) throw new ValidationError('Nothing to save.');
  return out;
}
// Settings are JSON: validate shape per key (mirrors validate_setting() in schema.sql).
function validateSetting(key,value){
  const num=(x,min,max)=>typeof x==='number'&&Number.isFinite(x)&&x>=min&&x<=max;
  switch(key){
    case 'yd_per_unit': if(!num(value,0.5,50)) throw new ValidationError('Cubic yards per unit must be between 0.5 and 50.'); return value;
    case 'tote_sizes':
      if(!Array.isArray(value)||value.length<1||value.length>20||!value.every(x=>num(x,0.01,20))) throw new ValidationError('Tote sizes must be 1–20 numbers above 0 and up to 20 yd³.');
      return value;
    case 'trucks':
      if(!Array.isArray(value)||value.length>30) throw new ValidationError('Up to 30 trucks.');
      return value.map(t=>{
        if(!t||typeof t!=='object'||Object.keys(t).some(k=>!['no','cap'].includes(k))) throw new ValidationError('Invalid truck entry.');
        const no=cleanStr(t.no??''); if(!TRUCK_NO_RE.test(no)) throw new ValidationError('Truck numbers may use letters, digits, spaces, # / - (max 20).');
        const cap={};
        for(const [g,c] of Object.entries(t.cap||{})){
          if(!HAUL_GROUP_KEYS.includes(g)||!c||typeof c!=='object'||Object.keys(c).some(k=>!['dry','wet'].includes(k))) throw new ValidationError('Invalid truck capacity.');
          for(const k of ['dry','wet']) if(c[k]!=null&&!num(c[k],0,500)) throw new ValidationError('Truck capacity must be between 0 and 500 yd³.');
          cap[g]={dry:c.dry??null,wet:c.wet??null};
        }
        return {no,cap};
      });
    case 'shopify_ignore_titles':
      if(!Array.isArray(value)||value.length>500) throw new ValidationError('Up to 500 skipped titles.');
      return [...new Set(value.map(v=>cleanStr(v)).filter(Boolean))].map(s=>{ if(s.length>300) throw new ValidationError('Skipped titles must be 300 characters or fewer.'); return s; });
    default: throw new ValidationError('Unknown setting.');
  }
}
// Wrap an adapter so every write is validated first.
function withValidation(adapter){
  return Object.assign(Object.create(adapter),{
    async insert(t,row){
      // Demo-only: simulated Shopify orders are inserted directly in demo mode.
      if(adapter.mode==='demo'&&t==='shopify_order_lines') return adapter.insert(t,row);
      return adapter.insert(t,validateWrite(t,'insert',row));
    },
    async update(t,id,patch){
      if(!isId(id)) throw new ValidationError('Invalid record.');
      return adapter.update(t,id,validateWrite(t,'update',patch));
    },
    async setSetting(k,v){ return adapter.setSetting(k,validateSetting(k,v)); },
    // Delete a product order (kept on file as cancelled; trucks still booked for it are cancelled too).
    async deleteRequest(id){ if(!isId(id)) throw new ValidationError('Invalid record.'); return adapter.deleteRequest(id); },
    // Correct a recorded grind (pile, amounts, date, notes). The piles are corrected with it.
    async editGrind(id,p){
      if(!isId(id)||!isId(p?.bin_id)) throw new ValidationError('Invalid record.');
      const qy=Number(p.qty_yd), ty=Number(p.to_qty_yd), day=String(p.happened_on||'');
      if(!(qy>0&&qy<=2000)) throw new ValidationError('Amount ground must be between 0 and 2,000 yd³.');
      if(!(ty>0&&ty<=2000)) throw new ValidationError('Ground made must be between 0 and 2,000 yd³.');
      if(!/^\d{4}-\d{2}-\d{2}$/.test(day)) throw new ValidationError('Choose a date.');
      const notes=p.notes?cleanStr(p.notes).slice(0,500):null;
      return adapter.editGrind(id,{bin_id:p.bin_id,qty_yd:qy,to_qty_yd:ty,happened_on:day,notes:notes||null});
    },
    async uploadPhoto(binId,blob,takenAt){
      if(!isId(binId)) throw new ValidationError('Invalid pile.');
      if(!(blob instanceof Blob)||blob.type!=='image/jpeg'||blob.size>5*1024*1024) throw new ValidationError('The photo must be a JPEG under 5 MB.');
      const t=Date.parse(takenAt); if(!(t<=Date.now()+864e5&&t>=Date.now()-366*864e5)) throw new ValidationError('The photo date is out of range.');
      return adapter.uploadPhoto(binId,blob,new Date(t).toISOString());
    },
    async updateMany(t,ids,patch){
      if(!Array.isArray(ids)||!ids.length||ids.length>500||!ids.every(isId)) throw new ValidationError('Invalid records.');
      return adapter.updateMany(t,ids,validateWrite(t,'update',patch));
    },
    async linkTitle(pid,title){
      const t=cleanStr(title);
      if(!isId(pid)||!t||t.length>300) throw new ValidationError('Invalid link.');
      return adapter.linkTitle(pid,t);
    },
  });
}

/* Turn API / database errors into plain messages. Raw database errors are
   logged to the console only, never shown (OWASP A09: no internals in the UI). */
function friendlyError(e){
  if(e instanceof ValidationError) return e.message;
  const code=String(e?.code||''), msg=String(e?.message||''), status=Number(e?.status||0);
  if(code==='RL429'||status===429||/rate limit|too many/i.test(msg)) return 'You’re making changes too quickly. Wait about a minute and try again.';
  if(code==='42501'||/permission denied|row-level security/i.test(msg)) return 'Your account doesn’t have permission to do that.';
  if(code==='23514') return 'One of the values is outside the allowed range.';
  if(code==='22023'&&msg.length<160) return msg;     // our own guard messages are written for people
  if(code==='P0001'&&msg.length<160) return msg;     // RAISE EXCEPTION from our triggers
  if(code==='PGRST301'||/jwt expired/i.test(msg)) return 'Your sign-in expired. Reload the page and sign in again.';
  if(/failed to fetch|network/i.test(msg)) return 'Couldn’t reach the server. Check the connection and try again.';
  return 'Something went wrong. Try again.';
}

const ROLES = {
  // Ordering, scheduled deliveries and confirming deliveries all live on the Order Product tab.
  inventory:{label:'Inventory', tabs:['debris','yard','pulls','backfill','ledger','setup']},
  hauling:{label:'Bulk hauling', tabs:['debris','yard','backfill']},
  debris:{label:'Yard debris', tabs:['debris','yard','backfill']},   // Mike: debris side; retail read-only
  admin:{label:'Admin', tabs:['debris','yard','pulls','backfill','ledger','setup']},
  viewer:{label:'View only', tabs:['debris','yard','backfill']},
};
const TAB_LABELS = {yard:'Retail Bins', debris:'Yard Debris', pulls:'Draw', backfill:'Order Product', hauls:'Hauls', ledger:'Ledger', setup:'Setup'};
const DEMO_USERS = [
  {id:'u-jeff', name:'Jeff Davis', role:'inventory'},
  {id:'u-kevin', name:'Kevin Roemer', email:'kevinr@rexius.com', role:'hauling'},
  {id:'u-mike', name:'Mike', email:'mikeg@rexius.com', role:'debris'},
  {id:'u-admin', name:'Admin', role:'admin'},
];
const METHOD = {bulk:{label:'Bulk truck', who:'Kevin Roemer'}, slinger:{label:'Slinger', who:'Jeff Davis'}};

/* ---------- helpers ---------- */
const $ = (s,r=document)=>r.querySelector(s);
const esc = s => String(s ?? '').replace(/[&<>"']/g, c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const uid = ()=> (crypto.randomUUID ? crypto.randomUUID() : 'id-'+Math.random().toString(36).slice(2)+Date.now().toString(36));
const isoDay = (off=0)=>{const d=new Date(); d.setDate(d.getDate()+off); return d.getFullYear()+'-'+String(d.getMonth()+1).padStart(2,'0')+'-'+String(d.getDate()).padStart(2,'0');};
const nowISO = ()=> new Date().toISOString();
const r1 = n => Math.round((Number(n)||0)*10)/10;
const fmtN = n => r1(n).toLocaleString(undefined,{maximumFractionDigits:1});
const ydu = ()=> Number(S?.settings?.yd_per_unit) || 7.5;
const fmtYd = n => fmtN(n)+' yd³';
const fmtUnits = n => fmtN((Number(n)||0)/ydu())+' units';
// A pile can be shown in units (Setup → "Show amounts in"); everything is still stored in yd³.
const inUnits = b => b?.display_unit==='units';
const bQty = (b,yd) => inUnits(b) ? (Number(yd)||0)/ydu() : Number(yd)||0;
const bUnit = b => inUnits(b) ? 'units' : 'yd³';
const fmtB = (b,yd) => { const v=bQty(b,yd); return fmtN(v)+' '+(inUnits(b)?(r1(v)===1?'unit':'units'):'yd³'); };
// A pile with no capacity (Green Waste): just the volume, no fill level or "of N".
const hasCap = b => !b?.no_capacity;
// Green Waste: the volume is tracked but not shown on the map or the pile card.
const showVol = b => !b?.hide_volume;
const overAlert = b => Number(b?.alert_over_yd)>0 && (Number(S?.onHand?.[b.id])||0) > Number(b.alert_over_yd);
const signed = n => (n>0?'+':n<0?'−':'')+fmtN(Math.abs(n));
function dayDiff(iso){ if(!iso) return null; const [y,m,d]=iso.slice(0,10).split('-').map(Number); const t=new Date(); return Math.round((new Date(y,m-1,d) - new Date(t.getFullYear(),t.getMonth(),t.getDate()))/864e5); }
function fmtDate(iso){
  if(!iso) return '—'; const diff=dayDiff(iso);
  if(diff===0) return 'Today'; if(diff===1) return 'Tomorrow'; if(diff===-1) return 'Yesterday';
  const [y,m,d]=iso.slice(0,10).split('-').map(Number);
  return new Date(y,m-1,d).toLocaleDateString(undefined,{weekday:'short',month:'short',day:'numeric'});
}
const whenDate = iso => { const t=fmtDate(iso); return /^(Today|Tomorrow|Yesterday)$/.test(t)?t.toLowerCase():t; };
const store = {
  get(k,f){ try{ const v=localStorage.getItem(k); return v==null?f:JSON.parse(v);}catch{ return f; } },
  set(k,v){ try{ localStorage.setItem(k,JSON.stringify(v)); }catch{} },
  del(k){ try{ localStorage.removeItem(k);}catch{} }
};
let toastT;
function toast(msg, err){ const t=$('#toast'); t.textContent=msg; t.className='toast'+(err?' err':''); t.hidden=false; clearTimeout(toastT); toastT=setTimeout(()=>t.hidden=true, err?5000:2600); }

/* =============================================================
   Demo adapter — mirrors the database triggers in schema.sql
   ============================================================= */
/* HWY 99 bins from HWY_99_Bins.xlsx ("Current" sheet): [code, product, capacity yd³, map col, map row, width, height] */
const YARD_BINS=[["T1", "Econobark", 150, 2, 2, 1, 5],["T2", "Beautibark", 150, 3, 2, 1, 5],["T3", "Hemlock", 150, 4, 2, 1, 5],["T4", "Primary", 150, 5, 2, 1, 5],["T5", "Flower-n-Garden", 150, 6, 2, 1, 5],["T6", "Turf Start", 150, 7, 2, 1, 5],["T7", "Promix", 150, 8, 2, 1, 5],["L1", "1/4 Minus", 60, 1, 11, 1, 3],["L2", "3/4 Minus", 60, 1, 14, 1, 3],["L3", "3/4 Open", 60, 1, 17, 1, 3],["L4", "3/8 Round", 60, 1, 20, 1, 3],["L5", "3/4 Round", 60, 1, 23, 1, 3],["L6", "1.5 Round", 60, 1, 26, 1, 3],["L7", "Decomposed Granite", 60, 1, 29, 1, 3],["L8", "Beach Sand", 60, 1, 32, 1, 3],["L9", "Pumice", 60, 1, 35, 1, 3],["M1", "LFNW", 90, 6, 8, 1, 3],["M2", "GVO Compost", 90, 6, 11, 1, 3],["M3", "GVO Compost", 90, 6, 14, 1, 4],["M4", "Opus 3", 60, 6, 18, 1, 2],["M5", "Opus Biotope", 60, 6, 20, 1, 2],["M6", "Opus 1", 90, 6, 22, 1, 4],["M7", "GVO NO Potting", 90, 6, 26, 1, 4],["M8", "Loam", 90, 6, 30, 1, 4],["M9", "Garden Sand", 90, 6, 34, 1, 4],["R1", "Proswale", 60, 7, 9, 1, 2],["R2", "Sawdust", 90, 7, 11, 1, 3],["R3", "Red Ultrakote", 90, 7, 14, 1, 4],["R4", "Black Ultrakote", 90, 7, 18, 1, 4],["R5", "Patio Potting Soil", 90, 7, 22, 1, 4],["R6", "Steer Plus", 90, 7, 26, 1, 4],["R7", "Decobark Nuggets", 90, 7, 30, 1, 4],["R8", "Fiberex", 90, 7, 34, 1, 4],["R9", "GVO With Worm Castings", 90, 7, 38, 1, 4],["E1", null, 60, 8, 40, 1, 2]];
/* Yard product → Shopify product title (from products_export.csv) */
const SHOPIFY_TITLES={"Econobark": "Econo-Bark", "Beautibark": "BeautiBark", "Hemlock": "Premium Hemlock", "Primary": "Primary Planting Soil", "Flower-n-Garden": "Flower-n-Garden", "Turf Start": "Premium Turf Start", "Promix": "Pro Mix", "1/4 Minus": "1/4\" Minus", "3/4 Minus": "3/4\" Minus", "3/4 Open": "3/4 Open", "3/8 Round": "3/8\" Round Pea Gravel", "Decomposed Granite": "Decomposed Granite", "Beach Sand": "Beach Sand", "Pumice": "Pumice", "LFNW": "Love Food Not Waste Compost", "GVO Compost": "G.V.O. Organic Compost", "Opus 3": "Opus Grows Mix #3", "Opus Biotope": "Opus Grows Bio-Tope", "Opus 1": "Opus Grows Mix #1", "GVO NO Potting": "G.V All Natural & Organic Potting Soil", "Loam": "Loam", "Garden Sand": "Garden Sand", "Sawdust": "Fresh Sawdust", "Patio Potting Soil": "Patio Potting Soil", "Steer Plus": "Steer Plus", "Decobark Nuggets": "DecoBark Nuggets", "Fiberex": "Fiberex", "GVO With Worm Castings": "G.V.O. Potting Soil w/Worm Castings", "1.5 Round": "1.5 Round", "Red Ultrakote": "UltraKote", "Black Ultrakote": "UltraKote", "3/4 Round": "3/4\" Round", "Alder Sawdust": "Alder Sawdust"};
const SHOPIFY_VARIANT={"Red Ultrakote":"Red","Black Ultrakote":"Black"};
/* Bulk trucks Kevin dispatches (Trucks_and_Hauling.xlsx). Capacity per load in yd³, by product haul group. */
const DEFAULT_TRUCKS=[{"no": "85", "cap": {"bark": {"dry": 37.5, "wet": 37.5}, "sawdust": {"dry": 37.5, "wet": 37.5}, "primary": {"dry": 22.5, "wet": 18.75}, "fng": {"dry": 18.75, "wet": 15.0}, "turf": {"dry": 18.75, "wet": 15.0}, "compost": {"dry": 30, "wet": 25}}}, {"no": "98", "cap": {"bark": {"dry": 60.0, "wet": 48.75}, "primary": {"dry": 45.0, "wet": 37.5}, "fng": {"dry": 37.5, "wet": 30.0}, "turf": {"dry": 37.5, "wet": 30.0}, "compost": {"dry": 52.5, "wet": 45.0}}}];
const HAUL_GROUPS={"bark": "Barks / Fiberex", "sawdust": "Sawdust", "primary": "Primary", "fng": "Flower-n-Garden", "turf": "Turf Start", "compost": "Compost"};
/* From the "Retail Yard Product Ordering" sheet: Kevin hauls these, so Jeff orders them in the app. */
/* [product, Truck 85 units, Truck 98 units] — Kevin's list */
const BULK_PRODUCTS=[["Econobark", 5, 8], ["Beautibark", 5, 8], ["Hemlock", 5, 8], ["Primary", 3, 6], ["Flower-n-Garden", 2.5, 5], ["Turf Start", 2.5, 5], ["LFNW", 4, 7], ["GVO Compost", 4, 7], ["Opus 1", 5, 8], ["GVO NO Potting", 5, 8], ["Sawdust", 5, null], ["Red Ultrakote", 5, 8], ["Black Ultrakote", 5, 8], ["Patio Potting Soil", 5, 8], ["Steer Plus", 4, 7], ["Decobark Nuggets", 5, 8], ["Fiberex", 5, 8], ["GVO With Worm Castings", 5, 8], ["Promix", null, null], ["Proswale", null, null]];
const PRODUCT_HAUL_GROUP={"Econobark": "bark", "Beautibark": "bark", "Hemlock": "bark", "Decobark Nuggets": "bark", "Red Ultrakote": "bark", "Black Ultrakote": "bark", "Fiberex": "bark", "Sawdust": "sawdust", "Alder Sawdust": "sawdust", "Primary": "primary", "Flower-n-Garden": "fng", "Turf Start": "turf", "GVO Compost": "compost", "LFNW": "compost", "Steer Plus": "compost"};
const SHOPIFY_IGNORE=["Grass Seed", "Coir Fibre", "Chicken Compost", "Perlite", "3.8Ft Peat Moss", "Christmas Tree Fees", "Dump Card", "Bio-Bags", "Sand Bags", "Tip Fees-Curbside NEW", "Tip Fees-Food Waste NEW", "Bags", "Sanipac", "Chip Truck", "Opus Grows Mix #2", "Opus Grows Mix Zero", "Worm Castings", "Filled Tote"];
const YARD_LANDMARKS=[{"label": "Scale booth", "x": 3, "y": 29, "w": 1, "h": 3, "kind": "booth"}, {"label": "Bagged goods", "x": 6, "y": 43, "w": 1, "h": 4, "kind": "bags"}];
/* Yard Debris piles: [code, product, role, map column, Shopify "Tip Fees" variant] */
/* Layout (10-column grid): Wood Debris, Ground Debris and Green Waste down the left (each with room for a photo on its right); Food Waste top right, with Excavation tall and narrow below it (its photo sits in the bottom of its own tile). */
/* [code, product, role, [x,y,w,h], Tip Fees variant, display unit, capacity in units, alert over N units] */
const DEBRIS_BINS=[["WOOD","Wood Debris","grind",[1,1,4,5],"Wood Waste"],["GROUND","Ground Debris","ground",[1,7,4,5],null,"units",200,50],["GREEN","Green Waste","grind",[1,15,4,5],"Yard Debris","units"],["EXC","Excavation","dump",[8,7,3,13],"Dirt and Rock"],["FOOD","Food Waste","dump",[8,1,3,5],null]];
function seedDemo(){
  const names=[...new Set(YARD_BINS.map(b=>b[1]).filter(Boolean))];
  const prods=names.map(n=>({id:uid(),name:n,sku:null,shopify_product_id:null,shopify_titles:SHOPIFY_TITLES[n]?[SHOPIFY_TITLES[n]]:[],shopify_variant_match:SHOPIFY_VARIANT[n]||null,haul_group:PRODUCT_HAUL_GROUP[n]||null,hauled_by:BULK_PRODUCTS.some(x=>x[0]===n)?'bulk':null,supplier:null,order_size_1_yd:(BULK_PRODUCTS.find(x=>x[0]===n)?.[1]??null)&&BULK_PRODUCTS.find(x=>x[0]===n)[1]*7.5,order_size_2_yd:(BULK_PRODUCTS.find(x=>x[0]===n)?.[2]??null)&&BULK_PRODUCTS.find(x=>x[0]===n)[2]*7.5,active:true,created_at:nowISO()}));
  const pid=n=>prods.find(p=>p.name===n)?.id||null;
  const bins=YARD_BINS.map(([code,name,cap,x,y,w,h],i)=>({id:uid(),code,product_id:pid(name),capacity_yd:cap,reorder_yd:r1(cap*.25),sort:i,active:true,notes:'',map_x:x,map_y:y,map_w:w,map_h:h,site:'retail',debris_role:null,created_at:nowISO()}));
  DEBRIS_BINS.forEach(([code,name,role,[x,y,w,h],variant,unit,capU,alertU],i)=>{
    const p={id:uid(),name,sku:null,shopify_product_id:null,shopify_titles:variant?['Tip Fees']:[],shopify_variant_match:variant,haul_group:null,active:true,created_at:nowISO()};
    prods.push(p);
    bins.push({id:uid(),code,product_id:p.id,capacity_yd:capU?capU*7.5:100,reorder_yd:0,sort:101+i,active:true,notes:'',map_x:x,map_y:y,map_w:w,map_h:h,site:'debris',debris_role:role,display_unit:unit||'yd3',no_capacity:code==='GREEN'||code==='FOOD',photo_until_grind:true,hide_volume:code==='GREEN',alert_over_yd:alertU?alertU*7.5:null,created_at:nowISO()});
  });
  const B=c=>bins.find(b=>b.code===c);
  const mv=[]; const M=(bin,qty,kind,note,day,by='Jeff Davis')=>mv.push({id:uid(),created_at:new Date(Date.now()+day*864e5).toISOString(),occurred_on:isoDay(day),bin_id:bin.id,product_id:bin.product_id,qty_yd:qty,kind,note,created_by_name:by});
  // Example opening levels (share of capacity) — demo only
  const frac=[.42,.48,.31,.55,.7,.33,.8, .4,.24,.66,.5,.72,.3,.58,.85,.44, .5,.36,.6,.75,.18,.52,.47,.63,.29, .55,.69,.41,.37,.8,.5,.22,.6,.45];
  bins.forEach((b,i)=>{ if(b.product_id&&b.site!=='debris') M(b,r1(b.capacity_yd*(frac[i]??.5)),'count','Opening count (example)',-6); });
  M(B('T2'),-5,'shopify','Shopify #R4790',-3,'Shopify'); M(B('R6'),-4,'shopify','Shopify #R4801',-1,'Shopify');
  M(B('T3'),-15,'internal','Internal order — Eugene Blowers · Santa Clara',-1);
  M(B('T1'),60,'backfill','Truck 98',-1,'Kevin Roemer'); M(B('T1'),15,'backfill','Truck 85',-1,'Kevin Roemer');
  M(B('M2'),-7.5,'internal','Internal order — CAS · WO-2287',0);
  // Yard Debris: opening counts, then example intake / grind / removal / tip fee
  [['EXC',42],['GREEN',63],['WOOD',28],['GROUND',420]].forEach(([c,q])=>M(B(c),q,'count','Opening count (example)',-6));
  const DE=(kind,code,qty,day,status,x={})=>({id:uid(),created_at:new Date(Date.now()+Math.min(day,0)*864e5).toISOString(),kind,bin_id:B(code).id,qty_yd:qty,to_bin_id:null,to_qty_yd:null,source:null,hauler:null,loads:null,happened_on:isoDay(day),status,done_at:status==='done'?nowISO():null,notes:null,created_by_name:'Mike',...x});
  const debris=[
    DE('removal','GROUND',30,1,'scheduled',{hauler:'98',loads:1,created_by_name:'Kevin Roemer'}),
    DE('intake','GREEN',6,-1,'done',{source:'Eugene Blowers crew',created_by_name:'Jeff Davis'}),
    DE('grind','GREEN',20,-1,'done',{to_bin_id:B('GROUND').id,to_qty_yd:9}),
    DE('removal','EXC',12,-2,'done',{hauler:'85',loads:1,created_by_name:'Kevin Roemer'}),
  ];
  const sm=(e,bin,qty,kind,note)=>{ M(bin,qty,kind,note,Math.min(0,dayDiff(e.happened_on)),e.created_by_name); mv[mv.length-1].source_table='debris_events'; mv[mv.length-1].source_id=e.id; };
  sm(debris[1],B('GREEN'),6,'intake','Debris in — Eugene Blowers crew');
  sm(debris[2],B('GREEN'),-20,'grind','Ground into GROUND'); sm(debris[2],B('GROUND'),9,'grind','Ground from GREEN');
  sm(debris[3],B('EXC'),-12,'removal','Hauled away — Truck 85');
  M(B('GREEN'),2,'shopify','Shopify #R4826',0,'Shopify');
  M(B('T3'),-3,'shopify','Shopify #R4823',0,'Shopify'); M(B('T2'),-5,'shopify','Shopify #R4824',0,'Shopify'); M(B('M2'),-4,'shopify','Shopify #R4825',0,'Shopify');
  mv.sort((a,b)=>b.created_at.localeCompare(a.created_at));

  const io=[
    {customer:'Eugene Blowers',reference:'Santa Clara',bin:'T3',qty:15,pull_on:isoDay(-1),status:'pulled',notes:''},
    {customer:'CAS',reference:'WO-2287',bin:'M2',qty:7.5,pull_on:isoDay(0),status:'pulled',notes:''},
  ].map(o=>({id:uid(),created_at:nowISO(),customer:o.customer,reference:o.reference,bin_id:B(o.bin).id,product_id:B(o.bin).product_id,qty_yd:o.qty,pull_on:o.pull_on,status:o.status,pulled_at:o.status==='pulled'?nowISO():null,notes:o.notes,created_by_name:'Jeff Davis'}));

  const L=(order,cust,bin,variant,qty,day,status='pulled',shopId)=>{
    const b=bin?B(bin):null; const p=b?prods.find(x=>x.id===b.product_id):null; const yd=parseFloat(variant)||null;
    const at=new Date(Date.now()+day*864e5).toISOString();
    return {id:uid(),created_at:at,order_name:order,customer_name:cust,ordered_at:at,shopify_product_id:shopId??p?.shopify_product_id??null,product_id:p?.id??null,
      title:p?(p.shopify_titles[0]||p.name):'3/4" Round',variant_title:p?.shopify_variant_match?p.shopify_variant_match+' / '+variant:variant,quantity:qty,yd_each:yd,qty_yd:yd?yd*qty:null,bin_id:b?b.id:null,status,pulled_at:status==='pulled'?at:null};
  };
  const lines=[
    L('#R4823','M. Alvarez','T3','3',1,0),
    L('#R4824','D. Okafor','T2','1',5,0),
    L('#R4825','S. Lindqvist','M2','1',4,0),
    L('#R4801','J. Moreno','R6','1',4,-1,'pulled'),
    L('#R4826','K. Patel','GREEN','1',2,0),
  ];

  const req=(bin,qty,needed,method,status,notes)=>({id:uid(),created_at:nowISO(),bin_id:B(bin).id,product_id:B(bin).product_id,qty_yd:qty,needed_by:isoDay(needed),method,status,notes,created_by_name:'Jeff Davis'});
  const rq=[req('M2',60,1,'bulk','scheduled','Two loads if possible'),req('L2',30,3,'slinger','requested',''),req('T1',75,-1,'bulk','delivered','')];
  const H=(r,truck,vol,day,status)=>({id:uid(),created_at:nowISO(),request_id:r.id,method:r.method,truck_no:truck,loads:1,conditions:'dry',bin_id:r.bin_id,product_id:r.product_id,volume_yd:vol,haul_on:isoDay(day),status,delivered_at:status==='delivered'?nowISO():null,created_by_name:'Kevin Roemer'});
  const hauls=[H(rq[2],'98',60,-1,'delivered'),H(rq[2],'85',15,-1,'delivered'),H(rq[0],'85',30,1,'scheduled')];

  return {v:23,receipts:[],debris_events:debris,userId:'u-jeff',settings:{yd_per_unit:7.5,tote_sizes:[1,1.5],trucks:DEFAULT_TRUCKS,yard_landmarks:YARD_LANDMARKS,shopify_ignore_titles:SHOPIFY_IGNORE},products:prods,bins,movements:mv,internal_orders:io,shopify_order_lines:lines,backfill_requests:rq,hauls};
}

function DemoAdapter(){
  const KEY='ryt-demo-v23';
  let db=store.get(KEY,null); if(!db||db.v!==23){ db=seedDemo(); }
  const save=()=>store.set(KEY,db);
  // An order placed without a volume takes the total of its scheduled trucks (see syncReq).
  const syncReqVolume=id=>{ if(id) syncReq(id); };
  const me=()=>DEMO_USERS.find(u=>u.id===db.userId)||DEMO_USERS[0];
  const defaultBin=pid=>db.bins.filter(b=>b.active!==false&&b.product_id===pid).sort((a,b)=>(a.sort-b.sort)||a.code.localeCompare(b.code))[0]?.id||null;
  const move=m=>db.movements.unshift({id:uid(),created_at:nowISO(),occurred_on:isoDay(),created_by_name:me().name,...m});
  function syncReq(rid){
    const r=db.backfill_requests.find(x=>x.id===rid); if(!r||r.status==='cancelled') return;
    const hs=db.hauls.filter(h=>h.request_id===rid);
    if(r.volume_by_dispatch){ const v=hs.filter(h=>h.status!=='cancelled').reduce((s,h)=>s+Number(h.volume_yd),0); r.qty_yd=v>0?v:null; }
    const del=hs.filter(h=>h.status==='delivered').reduce((s,h)=>s+Number(h.volume_yd),0);
    r.status = r.qty_yd>0&&del>=r.qty_yd ? 'delivered' : hs.some(h=>['en_route','delivered'].includes(h.status)) ? 'in_progress' : hs.some(h=>h.status==='scheduled') ? 'scheduled' : 'requested';
  }
  function pullTrigger(t,row,old){
    if(t==='internal_orders'||t==='shopify_order_lines'){
      const isShop=t==='shopify_order_lines';
      const label=isShop?'Shopify '+row.order_name:'Internal order — '+row.customer+(row.reference?' · '+row.reference:'');
      const sign=id=>isShop&&db.bins.find(b=>b.id===id)?.site==='debris'?1:-1;   // tip fees add to debris piles
      if(row.status==='pulled'&&old.status!=='pulled'){
        if(!row.product_id||row.qty_yd==null) throw new Error('Link this Shopify product before it can draw from inventory');
        row.bin_id=row.bin_id||defaultBin(row.product_id);
        if(!row.bin_id) throw new Error('No bin is set up for this product');
        row.pulled_at=nowISO();
        move({bin_id:row.bin_id,product_id:row.product_id,qty_yd:sign(row.bin_id)*row.qty_yd,kind:isShop?'shopify':'internal',note:label,...(isShop&&!old.status?{created_by_name:'Shopify'}:{})});
      } else if(old.status==='pulled'&&row.status!=='pulled'){
        move({bin_id:old.bin_id,product_id:old.product_id,qty_yd:-sign(old.bin_id)*Number(old.qty_yd),kind:'adjustment',note:(row.status==='cancelled'&&isShop?'Order cancelled — ':isShop?'Reversed draw — ':'Order undone — ')+label});
        row.pulled_at=null;
      }
    }
    if(t==='receipts'){
      // Mirrors trg_receipt_* in ordering_and_receiving.sql
      const b=db.bins.find(x=>x.id===row.bin_id);
      if(!b||b.site==='debris') throw new Error('Choose a Retail Bins bin');
      row.product_id=b.product_id;
      if(row.delivered_by==='external'&&!row.company) throw new Error('Enter the company that delivered it');
      const who=row.delivered_by==='external'?row.company:row.delivered_by==='slinger'?'Slingers':'bulk truck';
      if(row.status==='done'&&!old.status) move({bin_id:b.id,product_id:b.product_id,qty_yd:Number(row.qty_yd),kind:'backfill',note:'Delivered by '+who,occurred_on:row.received_on,source_table:'receipts',source_id:row.id});
      else if(old.status==='done'&&row.status==='cancelled') move({bin_id:b.id,product_id:b.product_id,qty_yd:-Number(old.qty_yd),kind:'adjustment',note:'Delivery undone ('+who+')',source_table:'receipts',source_id:row.id});
      else if(old.status) throw new Error('That change is not allowed');
    }
    if(t==='debris_events'){
      // Mirrors trg_debris_event() in schema.sql
      const b=db.bins.find(x=>x.id===row.bin_id), tb=db.bins.find(x=>x.id===row.to_bin_id);
      if(!b||b.site!=='debris') throw new Error('Choose a Yard Debris bin');
      if(row.kind==='intake'&&b.debris_role==='ground') throw new Error('Ground debris is only added to by grinding');
      if(row.kind==='grind'&&(b.debris_role!=='grind'||!tb||tb.debris_role!=='ground')) throw new Error('Only green waste and wood debris are ground, onto the ground debris pile');
      if(row.status==='scheduled'&&row.kind!=='removal') throw new Error('Only removals can be scheduled');
      if(old.status&&!((old.status==='scheduled'&&['done','cancelled'].includes(row.status))||(old.status==='done'&&row.status==='cancelled'))) throw new Error('That change is not allowed');
      const who=/^\d+$/.test(row.hauler||'')?'Truck '+row.hauler:row.hauler;
      const M=(bin,q,kind,note,extra={})=>move({bin_id:bin.id,product_id:bin.product_id,qty_yd:q,kind,note,source_table:'debris_events',source_id:row.id,...extra});
      if(row.status==='done'&&old.status!=='done'){
        row.done_at=nowISO(); const on={occurred_on:row.happened_on};
        if(row.kind==='intake') M(b,Number(row.qty_yd),'intake','Debris in'+(row.source?' — '+row.source:''),on);
        else if(row.kind==='grind'){ M(b,-Number(row.qty_yd),'grind','Ground into '+tb.code,on); M(tb,Number(row.to_qty_yd),'grind','Ground from '+b.code,on);
          demoPhotos.forEach(p=>{ if((p.bin_id===b.id||p.bin_id===tb.id)&&!p.cleared_at){ p.cleared_at=nowISO(); p.cleared_by_event=row.id; } }); }   // a grind clears both piles' photos
        else M(b,-Number(row.qty_yd),'removal','Hauled away'+(who?' — '+who:''),on);
      } else if(old.status==='done'&&row.status!=='done'){
        row.done_at=null;
        if(row.kind==='grind'){ M(b,Number(old.qty_yd),'adjustment','Grind undone'); M(tb,-Number(old.to_qty_yd),'adjustment','Grind undone');
          demoPhotos.forEach(p=>{ if(p.cleared_by_event===row.id){ p.cleared_at=null; p.cleared_by_event=null; } }); }   // undoing the grind brings it back
        else M(b,(row.kind==='intake'?-1:1)*Number(old.qty_yd),'adjustment',row.kind==='intake'?'Debris in undone':'Removal undone');
      }
    }
    if(t==='hauls'){
      if(row.status==='delivered'&&old.status!=='delivered'){
        row.delivered_at=nowISO();
        move({bin_id:row.bin_id,product_id:row.product_id,qty_yd:Number(row.volume_yd),kind:'backfill',note:'Truck '+row.truck_no+(row.method==='slinger'?' (slinger)':''),occurred_on:row.haul_on});
      } else if(old.status==='delivered'&&row.status!=='delivered'){
        row.delivered_at=null;
        move({bin_id:old.bin_id,product_id:old.product_id,qty_yd:-Number(old.volume_yd),kind:'adjustment',note:'Reversed delivery — Truck '+old.truck_no});
      }
      if(row.request_id) syncReq(row.request_id);
      if(old.request_id&&old.request_id!==row.request_id) syncReq(old.request_id);
    }
  }
  const demoPhotos=[];
  return {
    mode:'demo',
    async uploadPhoto(binId,blob,takenAt){
      const url=await new Promise(r=>{ const fr=new FileReader(); fr.onload=()=>r(fr.result); fr.readAsDataURL(blob); });
      demoPhotos.unshift({id:uid(),bin_id:binId,path:binId+'/'+uid()+'.jpg',taken_at:takenAt,uploaded_at:nowISO(),uploaded_by_name:me().name,cleared_at:null,url});
    },
    async load(){
      const onHand={}; db.movements.forEach(m=>{onHand[m.bin_id]=(onHand[m.bin_id]||0)+Number(m.qty_yd);});
      return {products:db.products,bins:db.bins,onHand,movements:db.movements.slice(0,400),internalOrders:db.internal_orders,
        shopifyLines:db.shopify_order_lines,backfills:db.backfill_requests,hauls:db.hauls,debris:db.debris_events,receipts:db.receipts,photos:demoPhotos.filter(p=>!p.cleared_at),settings:db.settings,me:me()};
    },
    async insert(t,row){
      if(['internal_orders','backfill_requests','hauls'].includes(t)&&db.bins.find(b=>b.id===row.bin_id)?.site==='debris') throw new Error('Yard Debris bins are managed on the Yard Debris tab');
      const tmpl={id:uid(),created_at:nowISO(),created_by_name:me().name};
      const r={...tmpl,...row};
      if(t==='backfill_requests') r.volume_by_dispatch=r.qty_yd==null;
      if(t==='hauls'||t==='shopify_order_lines'||t==='internal_orders'||t==='debris_events'||t==='receipts'){ pullTrigger(t,r,{status:''}); db[t].unshift(r); }
      else db[t].unshift(r);
      if(t==='hauls') syncReqVolume(r.request_id);
      save(); return r;
    },
    async update(t,id,patch){
      const r=db[t].find(x=>x.id===id); if(!r) throw new Error('Record not found');
      const old={...r}; const next={...r,...patch};
      pullTrigger(t,next,old); Object.assign(r,next);
      if(t==='hauls') syncReqVolume(r.request_id);
      save();
    },
    async deleteRequest(id){
      // Mirrors yard.delete_request() in the database
      const r=db.backfill_requests.find(x=>x.id===id); if(!r) throw new Error('That order was not found');
      if(r.status==='delivered') throw new Error('A delivered order can’t be deleted');
      r.status='cancelled';
      db.hauls.forEach(h=>{ if(h.request_id===id&&['scheduled','en_route'].includes(h.status)) h.status='cancelled'; });
      save();
    },
    async editGrind(id,p){
      // Mirrors yard.edit_grind() in the database
      const r=db.debris_events.find(x=>x.id===id);
      if(!r||r.kind!=='grind') throw new Error('That grind was not found');
      if(r.status!=='done') throw new Error('An undone grind can’t be edited');
      const ob=db.bins.find(x=>x.id===r.bin_id), b=db.bins.find(x=>x.id===p.bin_id), tb=db.bins.find(x=>x.id===r.to_bin_id);
      if(!b||b.site!=='debris'||b.debris_role!=='grind') throw new Error('Only green waste and wood debris are ground');
      if(p.bin_id!==r.bin_id||Number(p.qty_yd)!==Number(r.qty_yd)||Number(p.to_qty_yd)!==Number(r.to_qty_yd)||p.happened_on!==r.happened_on){
        const M=(bin,qy,kind,note,on)=>move({bin_id:bin.id,product_id:bin.product_id,qty_yd:qy,kind,note,source_table:'debris_events',source_id:r.id,occurred_on:on});
        M(ob,Number(r.qty_yd),'adjustment','Grind edited (old amount backed out)',r.happened_on); M(tb,-Number(r.to_qty_yd),'adjustment','Grind edited (old amount backed out)',r.happened_on);
        M(b,-Number(p.qty_yd),'grind','Ground into '+tb.code+' (edited)',p.happened_on); M(tb,Number(p.to_qty_yd),'grind','Ground from '+b.code+' (edited)',p.happened_on);
      }
      Object.assign(r,{bin_id:p.bin_id,qty_yd:p.qty_yd,to_qty_yd:p.to_qty_yd,happened_on:p.happened_on,notes:p.notes,edited_at:nowISO(),edited_by_name:me().name});
      save();
    },
    async setSetting(k,v){ db.settings[k]=v; save(); },
    async updateMany(t,ids,patch){ for(const id of ids) await this.update(t,id,patch); },
    async linkTitle(pid,title){
      for(const l of db.shopify_order_lines.filter(x=>x.status==='unmapped'&&x.yd_each&&String(x.title).toLowerCase()===title.toLowerCase()))
        await this.update('shopify_order_lines',l.id,{product_id:pid,qty_yd:r1(l.yd_each*l.quantity),status:'pulled'});
    },
    setUser(id){ db.userId=id; save(); },
    reset(){ db=seedDemo(); save(); },
  };
}

/* =============================================================
   Live adapter — Supabase
   ============================================================= */
function LiveAdapter(cfg){
  // persistSession keeps people signed in on yard devices; tokens are short-lived JWTs that
  // auto-refresh. The CSP in index.html limits where scripts can come from, which is what
  // protects these stored tokens from injected script (OWASP A03/A07).
  // All Retail Yard data lives in its own `yard` schema inside the shared production project,
  // so it never collides with another app's tables in `public`.
  const sb=window.supabase.createClient(cfg.url,cfg.key,{db:{schema:DB_SCHEMA},auth:{persistSession:true,autoRefreshToken:true}});
  const q=p=>p.then(({data,error})=>{ if(error) throw error; return data; });
  // Pile photos live in a private Storage bucket; the page shows them through short-lived signed
  // links, reused until close to expiry so the 30-second refresh doesn't re-download them.
  const BUCKET='yard-photos', urlCache=new Map();
  async function loadPhotos(){
    try{
      const rows=await q(sb.from('pile_photos').select('*').is('cleared_at',null).order('uploaded_at',{ascending:false}).limit(20));
      for(const r of rows){
        const c=urlCache.get(r.path);
        if(c&&c.exp>Date.now()+10*60e3){ r.url=c.url; continue; }
        const {data}=await sb.storage.from(BUCKET).createSignedUrl(r.path,3600);
        if(data?.signedUrl){ r.url=data.signedUrl; urlCache.set(r.path,{url:r.url,exp:Date.now()+3600e3}); }
      }
      return rows;
    }catch(e){ console.warn('Pile photos unavailable (run debris_photos.sql?)',e); return []; }
  }
  return {
    mode:'live', sb,
    async uploadPhoto(binId,blob,takenAt){
      const path=`${binId}/${uid()}.jpg`;
      const {error}=await sb.storage.from(BUCKET).upload(path,blob,{contentType:'image/jpeg',upsert:false});
      if(error) throw error;
      return q(sb.from('pile_photos').insert({bin_id:binId,path,taken_at:takenAt}));
    },
    async session(){ const {data}=await sb.auth.getSession(); return data.session; },
    // Email + password sign-in. No emails are sent. Accounts are created by an admin in
    // Supabase (the sign-in pool is shared with other production apps); access to the yard
    // additionally requires a row in yard.user_invites.
    async signInPassword(email,password){ const {error}=await sb.auth.signInWithPassword({email,password}); if(error) throw error; },
    async changePassword(password){ const {error}=await sb.auth.updateUser({password}); if(error) throw error; },
    async ensureProfile(){ const {data,error}=await sb.rpc('ensure_profile'); if(error) throw error; return data; },
    async signOut(){ await sb.auth.signOut(); },
    async load(){
      const {data:{user}}=await sb.auth.getUser();
      const [products,bins,levels,movements,internalOrders,lines,backfills,hauls,debris,settings,profile]=await Promise.all([
        q(sb.from('products').select('*').order('name')),
        q(sb.from('bins').select('*').order('sort').order('code')),
        q(sb.from('bin_on_hand').select('*')),
        q(sb.from('movements').select('*').order('created_at',{ascending:false}).limit(400)),
        q(sb.from('internal_orders').select('*').order('created_at',{ascending:false}).limit(500)),
        q(sb.from('shopify_order_lines').select('*, shopify_orders(order_name,customer_name,created_at_shopify)').order('created_at',{ascending:false}).limit(500)),
        q(sb.from('backfill_requests').select('*').order('created_at',{ascending:false}).limit(300)),
        q(sb.from('hauls').select('*').order('haul_on',{ascending:false}).limit(500)),
        q(sb.from('debris_events').select('*').order('created_at',{ascending:false}).limit(500)),
        q(sb.from('settings').select('*')),
        q(sb.from('profiles').select('*').eq('id',user.id).maybeSingle()),
      ]);
      const onHand={}; levels.forEach(l=>onHand[l.bin_id]=Number(l.on_hand_yd));
      const shopifyLines=lines.map(l=>({...l,order_name:l.shopify_orders?.order_name,customer_name:l.shopify_orders?.customer_name,ordered_at:l.shopify_orders?.created_at_shopify||l.created_at}));
      const st={}; settings.forEach(s=>st[s.key]=s.value);
      const photos=await loadPhotos();
      const receipts=await q(sb.from('receipts').select('*').order('created_at',{ascending:false}).limit(300))
        .catch(e=>{ console.warn('Deliveries unavailable (run ordering_and_receiving.sql?)',e); return []; });
      return {products,bins,onHand,movements,internalOrders,shopifyLines,backfills,hauls,debris,photos,receipts,settings:st,
        me:{id:user.id,name:profile?.full_name||user.email,role:profile?.role||null}};
    },
    async insert(t,row){ const clean={...row}; delete clean.created_by_name; return q(sb.from(t).insert(clean).select().single()); },
    async update(t,id,patch){ return q(sb.from(t).update(patch).eq('id',id)); },
    async deleteRequest(id){ return q(sb.rpc('delete_request',{p_id:id})); },
    async editGrind(id,p){ return q(sb.rpc('edit_grind',{p_id:id,p_bin_id:p.bin_id,p_qty_yd:p.qty_yd,p_to_qty_yd:p.to_qty_yd,p_happened_on:p.happened_on,p_notes:p.notes})); },
    async setSetting(k,v){ return q(sb.from('settings').upsert({key:k,value:v})); },
    async updateMany(t,ids,patch){ return q(sb.from(t).update(patch).in('id',ids)); },
    async linkTitle(pid,title){ return q(sb.rpc('link_shopify_title',{p_product_id:pid,p_title:title})); },
    // Live updates. onStatus is told when the channel connects or drops, so the app can reconnect.
    subscribe(cb,onStatus){
      const ch=sb.channel('yard-'+Date.now()).on('postgres_changes',{event:'*',schema:DB_SCHEMA},cb)
        .subscribe(st=>onStatus&&onStatus(st));
      return ()=>{ try{ sb.removeChannel(ch); }catch{} };
    },
  };
}

/* =============================================================
   State + derived figures
   ============================================================= */
let A=null, S=null, D=null;
const UI=Object.assign({yardView:'map',selBin:null,binMode:'view',tab:'debris',pullFilter:'all',bfFilter:'all',haulFilter:'upcoming',ledgerBin:'',openHaulFor:null,editBin:null,editProduct:null,mapLine:null},
  {tab:store.get('ryt-tab','yard'),yardView:store.get('ryt-yardview','map')});

const role=()=>S.me.role;
const has=(...r)=>r.includes(role());
const can={
  pull:()=>has('inventory','admin'),
  order:()=>has('inventory','admin'),
  request:()=>has('inventory','admin'),
  dispatch:m=> m==='bulk' ? has('hauling','admin') : has('inventory','admin'),
  haul:()=>has('hauling','inventory','admin'),
  confirmDelivery:()=>has('inventory','admin'),   // undo a delivery the yard recorded itself (Slingers, outside companies). Kevin's loads are confirmed in Bulk Dispatch.
  adjust:()=>has('inventory','admin'),
  setup:()=>has('inventory','admin'),
  binCapacity:()=>has('hauling','inventory','admin'),
  debris:()=>has('admin','inventory','hauling','debris'),   // Yard Debris: Jeff, Kevin, Mike, admins
  photo:()=>has('inventory','admin'),
  receive:()=>has('inventory','admin'),                      // record product delivered without an order                        // pile photos: Jeff and admins
};
const tabsFor=()=> (ROLES[role()]||ROLES.viewer).tabs;

function derive(){
  const d={};
  d.product=Object.fromEntries(S.products.map(p=>[p.id,p]));
  d.bin=Object.fromEntries(S.bins.map(b=>[b.id,b]));
  const liveBins=S.bins.filter(b=>b.active!==false).sort((a,b)=>(a.sort-b.sort)||a.code.localeCompare(b.code));
  // activeBins = the retail side (everything the Retail Bins / Draw / Order Product tabs use).
  const activeBins=liveBins.filter(b=>b.site!=='debris');
  d.activeBins=activeBins;
  d.debrisBins=liveBins.filter(b=>b.site==='debris');
  d.allBins=liveBins;
  S.debris=S.debris||[];
  d.defaultBin=pid=>activeBins.find(b=>b.product_id===pid)?.id||null;
  d.lineBin=l=>l.bin_id||d.defaultBin(l.product_id);
  const out={}, inc={};
  // "Out" = drawn today (Shopify + internal, net of same-day reversals)
  const todayMv=S.movements.filter(m=>(m.occurred_on||m.created_at.slice(0,10))===isoDay()&&d.bin[m.bin_id]?.site!=='debris');
  todayMv.forEach(m=>{ if(['shopify','internal'].includes(m.kind)||(m.kind==='adjustment'&&/^(Order undone|Order cancelled|Reversed draw|Reversed pull)/.test(m.note||''))) out[m.bin_id]=(out[m.bin_id]||0)-Number(m.qty_yd); });
  const openHauls=S.hauls.filter(h=>['scheduled','en_route'].includes(h.status));
  openHauls.forEach(h=>{ inc[h.bin_id]=(inc[h.bin_id]||0)+Number(h.volume_yd); });
  const openReqBins=new Set(S.backfills.filter(r=>!['delivered','cancelled'].includes(r.status)).map(r=>r.bin_id));
  d.stats={};
  liveBins.forEach(b=>{
    const onHand=r1(S.onHand[b.id]||0), o=Math.max(0,r1(out[b.id]||0)), i=r1(inc[b.id]||0), proj=r1(onHand+i);
    const re=Number(b.reorder_yd)||0, cap=Number(b.capacity_yd)||0;
    let st='ok';
    if(!b.product_id) st='empty';
    else if(b.site==='debris') st=overAlert(b)?'alert':'debris';   // debris: only the "over N" alert, no low/full
    else if(onHand<=0) st='out';
    else if(onHand<=re) st='low';
    else if(cap&&onHand>cap) st='over';
    d.stats[b.id]={onHand,out:o,inc:i,proj,st,hasReq:openReqBins.has(b.id),avail:onHand};
  });
  d.openHauls=openHauls;
  d.unmapped=S.shopifyLines.filter(l=>l.status==='unmapped');
  d.drawnToday=r1(Object.values(out).reduce((a,v)=>a+Math.max(0,v),0));
  const isRev=m=>m.kind==='adjustment'&&/^(Order undone|Order cancelled|Reversed draw|Reversed pull)/.test(m.note||'');
  d.ordersToday=Math.max(0,todayMv.filter(m=>['shopify','internal'].includes(m.kind)).length-todayMv.filter(isRev).length);
  d.shopToday=r1(todayMv.filter(m=>m.kind==='shopify'&&(m.occurred_on||m.created_at.slice(0,10))===isoDay()).reduce((s,m)=>s-Number(m.qty_yd),0));
  D=d;
}
const ST_CHIP={debris:['Yard debris','c-mute'],alert:['Over alert level','c-bad'],ok:['OK','c-ok'],low:['Low','c-warn'],watch:['Watch','c-warn'],out:['Out','c-bad'],over:['Over cap','c-info'],empty:['No product','c-mute']};
const prodName=id=>D.product[id]?.name||'Unassigned';
const binLabel=id=>{ const b=D.bin[id]; return b?b.code:'—'; };

/* ---------- Ordering vs receiving ----------
   Jeff orders in the app only what Kevin hauls (hauled_by = bulk). Everything else is
   recorded when it arrives, with who delivered it (Slingers or an outside company). */
const isBulk=pid=>D.product[pid]?.hauled_by==='bulk';
const HAULED_BY={bulk:'Bulk · Kevin',slinger:'Slingers',external:'External company'};
// The two order sizes: a full load on each of Kevin's trucks (Setup can override per product).
function orderSizes(pid){
  const p=D.product[pid]; if(!p) return [];
  const t=trucks();
  return [[t[0]?.no,p.order_size_1_yd],[t[1]?.no,p.order_size_2_yd]].filter(([no])=>no)
    .map(([no,own])=>({no,yd:Number(own)||truckCap(no,pid,'dry')})).filter(x=>x.yd>0);
}
// Room left in a bin for a new order: capacity − on hand − trucks already on the way
// − open orders that don't have a truck yet.
function binRoom(binId){
  const b=D.bin[binId], s=D.stats[binId]; if(!b||!s) return null;
  const waiting=S.backfills.filter(r=>r.bin_id===binId&&OPEN_REQ.includes(r.status)).reduce((t,r)=>{
    const sched=S.hauls.filter(h=>h.request_id===r.id&&h.status!=='cancelled').reduce((a,h)=>a+Number(h.volume_yd),0);
    return t+Math.max(0,Number(r.qty_yd)-sched); },0);
  return r1(Math.max(0,(Number(b.capacity_yd)||0)-s.proj-waiting));
}
function orderSizeBtns(pid,binId=D.defaultBin(pid)){
  const z=orderSizes(pid);
  if(!z.length) return `<span class="muted" style="font-size:.82rem">No truck load sizes set for this product. Enter a volume.</span>`;
  const room=binRoom(binId), b=D.bin[binId];
  // Only the truck loads that fit in the bin without overflowing it.
  const fit=room==null?z:z.filter(x=>x.yd<=room+0.01);
  const roomNote=room==null?'':`<span class="muted" style="font-size:.82rem">Bin ${esc(b.code)} has room for ${fmtN(room)} yd³ (${fmtUnits(room)}).</span>`;
  if(!fit.length) return `<span class="hint warn" style="font-size:.85rem">No full truck load fits: bin ${esc(b.code)} has room for ${fmtN(room)} yd³ (${fmtUnits(room)}), counting what's already ordered.</span>`;
  return fit.map(x=>`<button type="button" class="btn sm size-btn" data-act="orderSize" data-yd="${x.yd}">Truck ${esc(x.no)} load · ${fmtN(x.yd)} yd³ (${fmtUnits(x.yd)})</button>`).join('')+roomNote;
}

/* ---------- shared fragments ---------- */
function productOptions(sel,filter=()=>true){
  return `<option value="">Choose a product</option>`+S.products.filter(p=>p.active!==false&&D.defaultBin(p.id)&&filter(p)).sort((x,y)=>x.name.localeCompare(y.name))
    .map(p=>`<option value="${p.id}" ${p.id===sel?'selected':''}>${esc(p.name)}</option>`).join('');
}
function binOptions(sel, {blank='Choose a bin', withLevel=true, bins=D.activeBins, codes=true}={}){
  // codes:false → product names only; the bin code is kept just for a product stocked in two bins.
  const shared=new Set(bins.filter((b,i)=>b.product_id&&bins.findIndex(x=>x.product_id===b.product_id)!==i).map(b=>b.product_id));
  return `<option value="">${esc(blank)}</option>`+bins.filter(b=>b.product_id).map(b=>{
    const s=D.stats[b.id];
    const code=codes||shared.has(b.product_id)?` — ${esc(b.code)}`:'';
    return `<option value="${b.id}" ${b.id===sel?'selected':''}>${esc(prodName(b.product_id))}${code}${withLevel?` (${fmtN(s.onHand)} yd³)`:''}</option>`;
  }).join('');
}
function qtyField(name='qty', label='Volume', val=''){
  return `<label class="field wide"><span>${label}</span><div class="qty">
    <input id="${name}-${UI.tab}" name="${name}" type="number" step="0.5" min="0.5" required value="${esc(val)}" inputmode="decimal">
    <select name="${name}_unit" aria-label="Unit"><option value="yd">yd³</option><option value="unit">units (${fmtN(ydu())} yd³)</option></select>
  </div></label>`;
}
const toYd=(fd,name='qty')=> r1(Number(fd.get(name))*(fd.get(name+'_unit')==='unit'?ydu():1));
function gauge(b,s){
  const cap=Math.max(Number(b.capacity_yd)||1,1), pct=Math.max(0,Math.min(1,s.onHand/cap));
  const line=b.site==='debris'?Number(b.alert_over_yd)||0:Number(b.reorder_yd)||0;   // debris: the alert level
  const base=56, H=44, y=base-pct*H, ry=base-Math.min(1,line/cap)*H;
  const id='g'+String(b.id).replace(/[^a-z0-9]/gi,'');
  return `<svg class="gauge" viewBox="0 0 140 62" role="img" aria-label="${esc(b.code)} is ${Math.round(pct*100)}% full">
    <defs><clipPath id="${id}"><polygon points="16,56 52,12 88,12 124,56"/></clipPath></defs>
    <rect class="g-wall" x="2" y="12" width="9" height="44" rx="1"/><rect class="g-wall" x="129" y="12" width="9" height="44" rx="1"/>
    <polygon class="g-empty" points="16,56 52,12 88,12 124,56"/>
    <rect class="g-fill" clip-path="url(#${id})" x="0" y="${y.toFixed(1)}" width="140" height="${(base-y).toFixed(1)}"/>
    <line class="g-re" x1="12" x2="128" y1="${ry.toFixed(1)}" y2="${ry.toFixed(1)}"/>
    <line class="g-ground" x1="0" x2="140" y1="56.75" y2="56.75"/>
  </svg>`;
}
function statusChip(s){
  const map={open:['Open','c-acc'],pulled:['Pulled','c-ok'],cancelled:['Cancelled','c-mute'],pending:['To pull','c-acc'],unmapped:['Needs mapping','c-warn'],ignored:['Ignored','c-mute'],
    requested:['Requested','c-warn'],scheduled:['Scheduled','c-info'],in_progress:['In progress','c-info'],delivered:['Delivered','c-ok'],en_route:['En route','c-info'],confirmed:['Delivered ✓','c-ok']};
  const [t,c]=map[s]||[s,'c-mute']; return `<span class="chip ${c}">${esc(t)}</span>`;
}
const confirmBtn=(act,label,attrs,cls='')=>`<button class="btn sm ${cls}" data-act="${act}" data-confirm="${esc(label)}" ${attrs}>${esc(label)}</button>`;

/* ---------- Pile photos ----------
   Jeff can photograph a pile (Green Waste). The photo is shrunk, stamped with the date it was
   taken (from the camera's EXIF data, else the file's date), and stays on the pile until the
   next grind is recorded there; the database then clears it (trg_debris_photo_clear). */
function exifDate(buf){   // DateTimeOriginal (or DateTime) from a JPEG, else null
  try{
    const v=new DataView(buf); if(v.getUint16(0)!==0xFFD8) return null; let o=2;
    while(o+4<v.byteLength){
      const m=v.getUint16(o), len=v.getUint16(o+2);
      if(m===0xFFE1&&v.getUint32(o+4)===0x45786966){
        const t=o+10, le=v.getUint16(t)===0x4949, u16=p=>v.getUint16(p,le), u32=p=>v.getUint32(p,le);
        const str=(p,n)=>{ let r=''; for(let i=0;i<n;i++){ const c=v.getUint8(p+i); if(!c) break; r+=String.fromCharCode(c); } return r; };
        const find=(p,tag)=>{ const n=u16(p); for(let i=0;i<n;i++){ const e=p+2+i*12; if(u16(e)===tag) return e; } return null; };
        const ifd0=t+u32(t+4), subE=find(ifd0,0x8769), dE=(subE&&find(t+u32(subE+8),0x9003))||find(ifd0,0x0132);
        const d=dE&&/^(\d{4}):(\d\d):(\d\d) (\d\d):(\d\d):(\d\d)/.exec(str(t+u32(dE+8),19));
        return d?new Date(+d[1],d[2]-1,+d[3],+d[4],+d[5],+d[6]):null;
      }
      if(m===0xFFDA) break; o+=2+len;
    }
  }catch{}
  return null;
}
const photoWhen=d=>new Date(d).toLocaleString(undefined,{weekday:'short',month:'short',day:'numeric',year:'numeric',hour:'numeric',minute:'2-digit'});
async function preparePhoto(file,label){
  if(file.type&&!/^image\//.test(file.type)) throw new ValidationError('Choose a photo.');
  if(file.size>30*1024*1024) throw new ValidationError('That photo is too large.');
  const buf=await file.arrayBuffer(), now=Date.now(), ok=d=>d&&d<=now+864e5&&d>=now-365*864e5;
  let taken=exifDate(buf);
  if(!ok(taken)) taken=ok(file.lastModified)?new Date(file.lastModified):new Date();
  let img; try{ img=await createImageBitmap(new Blob([buf],{type:file.type||'image/jpeg'})); }
  catch{ throw new ValidationError('That photo format isn’t supported. Take a new photo or choose a JPEG.'); }
  const sc=Math.min(1,1600/Math.max(img.width,img.height)), c=document.createElement('canvas');
  c.width=Math.round(img.width*sc); c.height=Math.round(img.height*sc);
  const x=c.getContext('2d'); x.drawImage(img,0,0,c.width,c.height);
  // Stamp the date on the picture itself.
  const txt=`${label} · ${photoWhen(taken)}`, fs=Math.max(16,Math.round(c.width/34)), pad=Math.round(fs*.6);
  x.font=`600 ${fs}px system-ui, -apple-system, sans-serif`; const w=x.measureText(txt).width+pad*2, h=fs+pad*2;
  x.fillStyle='rgba(0,0,0,.62)'; x.fillRect(0,c.height-h,Math.min(w,c.width),h);
  x.fillStyle='#fff'; x.textBaseline='middle'; x.fillText(txt,pad,c.height-h/2);
  // Re-encoding also drops the original's metadata (GPS location etc.).
  const blob=await new Promise((res,rej)=>c.toBlob(b=>b?res(b):rej(new Error('Couldn’t process the photo.')),'image/jpeg',.82));
  return {blob,takenAt:taken};
}
const pilePhoto=b=>(S.photos||[]).filter(p=>p.bin_id===b.id&&!p.cleared_at).sort((a,c)=>String(c.uploaded_at).localeCompare(String(a.uploaded_at)))[0]||null;
// The most recent grind recorded on a pile, and whether a photo was taken before it.
function lastGrind(b){
  return (S.debris||[]).filter(e=>e.kind==='grind'&&e.status==='done'&&(e.bin_id===b.id||e.to_bin_id===b.id))
    .sort((x,y)=>(y.happened_on+(y.done_at||'')).localeCompare(x.happened_on+(x.done_at||'')))[0]||null;
}
function photoBeforeGrind(b,p){
  const g=lastGrind(b); if(!g||!p) return null;
  const pd=tsDay(p.taken_at);
  if(pd<g.happened_on) return g; if(pd>g.happened_on) return null;
  // Same day: compare with the time the grind was recorded (when it was recorded that day).
  if(g.done_at&&tsDay(g.done_at)===g.happened_on) return new Date(p.taken_at)<new Date(g.done_at)?g:null;
  return g;
}
// Piles that get ground lose their photo at the next grind; the others (Excavation) keep it until a newer one is added.
const photoStays=b=>['grind','ground'].includes(b.debris_role)?'the next grind':'a new photo is added';
const photoShort=d=>new Date(d).toLocaleString(undefined,{month:'short',day:'numeric',hour:'numeric',minute:'2-digit'});
function photoTag(b,p){
  const g=photoBeforeGrind(b,p);
  return g?`<span class="ph-tag" title="This photo was taken before the last grind (${esc(fmtDate(g.happened_on))}), so the pile may look different now.">Before last grind · ${esc(fmtDate(g.happened_on))}</span>`:'';
}
// A clear "Add photo" button on each photo pile, for Jeff and admins. It's a <span>: the tile is the button.
function photoBtn(b){
  if(!b.photo_until_grind||!can.photo()) return '';
  return `<span class="photo-btn" role="button" tabindex="0" data-act="photoPick" data-id="${b.id}">📷 ${pilePhoto(b)?'New photo':'Add photo'}</span>`;
}
async function uploadPilePhoto(file,b){
  toast('Saving photo…');
  let when;
  await run(async()=>{ const {blob,takenAt}=await preparePhoto(file,prodName(b.product_id)); when=takenAt;
    await A.uploadPhoto(b.id,blob,takenAt.toISOString()); });
  if(when) toast(`Photo saved, dated ${photoWhen(when)}. It stays until ${photoStays(b)}.`);
}
// The photo inside its pile's tile (a <span>: the tile itself is the button).
function photoInTile(b,p){
  return `<span class="tphoto"><img src="${esc(p.url||'')}" alt="${esc(prodName(b.product_id))} photo, taken ${esc(photoWhen(p.taken_at))}" loading="lazy">${photoTag(b,p)}
    <span class="ph-date">📷 ${esc(photoShort(p.taken_at))}</span></span>`;
}
// How many free map columns to the right of a pile its photo can use (up to 3).
function photoCols(b,maxX,placed){
  const x=b.map_x+(b.map_w||1), y0=b.map_y, y1=b.map_y+(b.map_h||1)-1;
  const blockers=placed.filter(o=>o!==b&&o.map_x>=x&&o.map_y<=y1&&o.map_y+(o.map_h||1)-1>=y0).map(o=>o.map_x);
  return Math.max(0,Math.min(3,(blockers.length?Math.min(...blockers):maxX+1)-x));
}
function photoSection(b){
  if(!b.photo_until_grind) return '';
  const p=pilePhoto(b);
  const btn=can.photo()?`<label class="btn sm ${p?'':'primary'}" style="cursor:pointer">${p?'Replace photo':'📷 Add photo'}<input type="file" accept="image/*" data-act-change="pilePhoto" data-id="${b.id}" hidden></label>`:'';
  return `<div class="pile-photo">
    ${p?`<figure><img src="${esc(p.url||'')}" alt="${esc(prodName(b.product_id))} photo, ${esc(photoWhen(p.taken_at))}" loading="lazy">
      <figcaption>${photoTag(b,p)}<b>Taken ${esc(photoWhen(p.taken_at))}</b>${p.uploaded_by_name?' · by '+esc(p.uploaded_by_name):''}<br><span class="muted">${['grind','ground'].includes(b.debris_role)?'Stays until the next grind is recorded.':'Stays until a new photo is added.'}</span></figcaption></figure>`
      :`<p class="muted" style="margin:0">${['grind','ground'].includes(b.debris_role)?'No photo since the last grind.':'No photo yet.'}</p>`}
    ${btn}</div>`;
}

/* =============================================================
   Views
   ============================================================= */
const VIEWS={};

/* ---------- Yard ---------- */
VIEWS.yard={
  shell:()=>`<section class="view">
    <div class="split">
      <div class="sec">
        <div class="sec-head"><h2>Product Yard</h2>
          ${can.order()?'<button class="btn sm take" data-act="drawFor">Take out product</button>':''}
          ${can.request()?'<button class="btn sm order" data-act="orderFor">Order product</button>':''}
          ${can.receive()?'<button class="btn sm slinger" data-act="receiveFor">Record Slinger delivery</button>':''}
          <div class="filters" data-dyn="yToggle"></div></div>
        <div class="map-legend"><span><i class="lg-ok"></i>OK</span><span><i class="lg-warn"></i>Low</span><span><i class="lg-bad"></i>Out</span><span>Shading = fill level · ▼ drawn today · ▲ hauls coming</span></div>
        <div data-dyn="yBins"></div>
      </div>
      <aside class="sec">
        <div data-dyn="yDetail" id="bin-detail"></div>
        <h2>Needs attention</h2><div class="alerts" data-dyn="yAlerts"></div>
        <h2>Next 7 days</h2><div data-dyn="yUpcoming"></div>
      </aside>
    </div></section>`,
  dyn:{
    ySummary(){
      const st=D.activeBins.map(b=>D.stats[b.id]);
      const total=st.reduce((s,x)=>s+x.onHand,0), out=st.reduce((s,x)=>s+x.out,0), inc=st.reduce((s,x)=>s+x.inc,0);
      const cap=D.activeBins.reduce((s,b)=>s+(Number(b.capacity_yd)||0),0);
      const low=st.filter(x=>['low','out','watch'].includes(x.st)).length;
      return `<div><span class="k">On hand</span><span class="v num">${fmtN(total)}<small>yd³</small></span><span class="s">${cap?Math.round(total/cap*100):0}% of ${fmtN(cap)} yd³ capacity · ${D.activeBins.length} bins</span></div>
        <div><span class="k">Drawn today</span><span class="v num">${fmtN(D.drawnToday)}<small>yd³</small></span><span class="s">${D.ordersToday} orders · ${fmtN(D.shopToday)} yd³ from Shopify</span></div>
        <div><span class="k">Incoming</span><span class="v num">${fmtN(inc)}<small>yd³</small></span><span class="s">${D.openHauls.length} hauls scheduled or en route</span></div>
        <div><span class="k">Bins to watch</span><span class="v num">${low}</span><span class="s">At or below reorder point</span></div>`;
    },
    yToggle(){ return [['map','Map'],['list','List']].map(([k,l])=>`<button data-act="yardView" data-v="${k}" aria-pressed="${UI.yardView===k}">${l}</button>`).join(''); },
    yBins(){
      if(!D.activeBins.length) return `<div class="empty panel">No bins yet. Add your bins in Setup.</div>`;
      if(UI.yardView==='list') return `<div class="bins">${D.activeBins.map(binCard).join('')}</div>`;
      return yardMap();
    },
    yDetail(){
      return `<div class="empty panel" style="padding:14px">Tap a bin on the map to take out product, order product, record a Slinger delivery or count the bin.</div>`;
    },
    yAlerts(){
      const items=[];
      if(has('inventory','admin')){
        D.activeBins.forEach(b=>{ const s=D.stats[b.id];
          if(['low','out','watch'].includes(s.st)&&!s.hasReq&&b.product_id){
            const why = `is at ${fmtN(s.onHand)} yd³ (reorder at ${fmtN(b.reorder_yd)})`;
            items.push(`<div class="alert" style="--c:var(--${s.st==='out'?'bad':'warn'})"><p><b>${esc(prodName(b.product_id))}</b> ${why}.</p>
              <div class="btns"><button class="btn sm primary" data-act="quickReq" data-bin="${b.id}">${isBulk(b.product_id)?'Order product':'Record Slinger delivery'}</button></div></div>`);
          }});
        if(D.unmapped.length) items.push(`<div class="alert" style="--c:var(--warn)"><p><b>${D.unmapped.length} Shopify line${D.unmapped.length>1?'s':''}</b> are on hold. They draw from inventory once their product is linked.</p><div class="btns"><button class="btn sm" data-act="tab" data-tab="pulls">Link products</button></div></div>`);
        const toConfirm=0;   // Kevin confirms his own deliveries in Bulk Dispatch; nothing for the yard to confirm
        if(toConfirm) items.push(`<div class="alert" style="--c:var(--ok)"><p><b>${toConfirm} deliver${toConfirm>1?'ies':'y'}</b> due today or en route. Confirm ${toConfirm>1?'them':'it'} when the product arrives.</p><div class="btns"><button class="btn sm" data-act="tab" data-tab="backfill">Confirm deliveries</button></div></div>`);
        const slingers=S.backfills.filter(r=>r.method==='slinger'&&r.status==='requested');
        if(slingers.length) items.push(`<div class="alert" style="--c:var(--info)"><p><b>${slingers.length} slinger request${slingers.length>1?'s':''}</b> waiting for you to schedule.</p><div class="btns"><button class="btn sm" data-act="tab" data-tab="backfill">Schedule</button></div></div>`);
      }
      if(has('hauling','admin')){
        S.backfills.filter(r=>r.method==='bulk'&&r.status==='requested').forEach(r=>{
          items.push(`<div class="alert" style="--c:var(--info)"><p>${prioRank()[r.id]?`<span class="prio-n">#${prioRank()[r.id]}</span> `:''}<b>${esc(r.created_by_name||'Jeff')}</b> needs <b>${esc(prodName(r.product_id))}</b>${r.qty_yd?` (<span class="num">${fmtYd(r.qty_yd)}</span>)`:''}.</p>
            <div class="btns"><a class="btn sm primary" style="text-decoration:none" href="../bulk-dispatch/">Schedule in Bulk Dispatch</a></div></div>`);
        });
      }
      return items.join('')||`<div class="empty panel">Nothing needs attention right now.</div>`;
    },
    yUpcoming(){
      const ev=[];
      D.openHauls.forEach(h=>ev.push({d:h.haul_on,q:+h.volume_yd,t:`${prodName(h.product_id)} · Truck ${h.truck_no}`}));
      const list=ev.filter(e=>dayDiff(e.d)<=7).sort((a,b)=>a.d.localeCompare(b.d));
      if(!list.length) return `<div class="empty panel">No pulls or hauls in the next week.</div>`;
      return `<div class="timeline">${list.map(e=>`<div class="tl"><span class="d">${esc(fmtDate(e.d))}</span><span>${esc(e.t)}</span><span class="q num ${e.q<0?'neg':'pos'}">${signed(e.q)}</span></div>`).join('')}</div>`;
    },
  },
};
function binCard(b){
  const s=D.stats[b.id]; const [lbl,cls]=ST_CHIP[s.st];
  const reqBtn = can.request()&&b.product_id&&['low','out','watch'].includes(s.st)
    ? (s.hasReq?`<span class="chip c-info">Product ordered</span>`:`<button class="btn sm" data-act="quickReq" data-bin="${b.id}">${isBulk(b.product_id)?'Order product':'Record Slinger delivery'}</button>`) : '';
  return `<article class="bin st-${s.st}">
    <div class="bin-h"><span class="prod">${esc(prodName(b.product_id))}</span><span class="chip ${cls}">${lbl}</span></div>
    <div class="code">Bin ${esc(b.code)}</div>
    ${gauge(b,s)}
    <div class="level"><b class="num">${fmtN(s.onHand)}</b><span class="of">of ${fmtN(b.capacity_yd)} yd³</span><span class="u">${fmtUnits(s.onHand)}</span></div>
    <dl class="flows"><div><dt>Today</dt><dd class="${s.out?'neg':''}">${s.out?'−'+fmtN(s.out):'0'}</dd></div>
      <div><dt>In</dt><dd class="${s.inc?'pos':''}">${s.inc?'+'+fmtN(s.inc):'0'}</dd></div>
      <div><dt>Projected</dt><dd>${fmtN(s.proj)}</dd></div></dl>
    ${reqBtn}
  </article>`;
}
const isPhone=()=>{ try{ return window.matchMedia('(max-width: 720px)').matches; }catch{ return false; } };
const ZONES={T:'Top row · 150 yd bins',L:'Left side · aggregates',M:'Center row',R:'Right center row',E:'Other'};
function mapTilePhone(b,photo=null){
  const s=D.stats[b.id]; const pct=hasCap(b)?Math.max(0,Math.min(100,s.onHand/Math.max(1,Number(b.capacity_yd)||1)*100)):0;
  return `<button class="ptile st-${s.st} ${photo?'has-photo':''} ${UI.selBin===b.id?'sel':''}" data-act="selBin" data-id="${b.id}" aria-label="${esc(prodName(b.product_id))}, bin ${esc(b.code)}: ${fmtN(bQty(b,s.onHand))} of ${fmtN(bQty(b,b.capacity_yd))} ${inUnits(b)?'units':'cubic yards'}, ${ST_CHIP[s.st][0]}">
      <span class="pt-top"><span class="pt-name">${esc(b.product_id?prodName(b.product_id):'Empty')}</span><span class="tcode">${esc(b.code)}</span></span>
      ${hasCap(b)?`<span class="pt-bar"><i style="width:${pct.toFixed(0)}%"></i></span>`:''}
      ${!showVol(b)?'':`<span class="pt-num num">${hasCap(b)?`<b>${fmtN(bQty(b,s.onHand))}</b> / ${fmtB(b,b.capacity_yd)}`:`<b>${fmtB(b,s.onHand)}</b>`}${s.out?` <span class="f out">▼${fmtN(s.out)}</span>`:''}${s.inc?` <span class="f in">▲${fmtN(s.inc)}</span>`:''}</span>`}
      ${b.site==='debris'?photoBtn(b):''}
      ${photo?photoInTile(b,photo):''}
    </button>`;
}
function yardMapPhone(){
  const groups={};
  D.activeBins.forEach(b=>{ const z=(b.code||'?')[0].toUpperCase(); (groups[z]=groups[z]||[]).push(b); });
  const order=[...Object.keys(ZONES).filter(z=>groups[z]),...Object.keys(groups).filter(z=>!ZONES[z])];
  return order.map(z=>`<section class="zone"><h3>${esc(ZONES[z]||z)}</h3><div class="ptiles">${groups[z].map(mapTilePhone).join('')}</div></section>`).join('');
}
// Retail Bins by default; the Yard Debris tab passes its own piles, no landmarks and 4 columns.
function yardMap(bins=D.activeBins,{landmarks=S.settings.yard_landmarks||[],minCols=8,colMin='96px',phone=yardMapPhone,cls='',photos=false}={}){
  if(isPhone()) return phone();
  const placed=bins.filter(b=>b.map_x&&b.map_y);
  const lms=(landmarks||[]).filter(l=>l&&l.x&&l.y);
  const all=[...placed.map(b=>[b.map_y,b.map_y+(b.map_h||1)-1]),...lms.map(l=>[l.y,l.y+(l.h||1)-1])];
  if(!all.length) return `<div class="empty panel">No bins have a map position yet. Add one in Setup.</div><div class="bins">${bins.map(binCard).join('')}</div>`;
  const minY=Math.min(...all.map(a=>a[0])), maxY=Math.max(...all.map(a=>a[1]));
  const maxX=Math.max(minCols,...placed.map(b=>b.map_x+(b.map_w||1)-1),...lms.map(l=>l.x+(l.w||1)-1));
  // Numbers only: positions come from stored settings and go into a style attribute.
  const n=v=>Math.max(1,Math.min(500,Math.trunc(Number(v))||1));
  const pos=(x,y,w,h)=>`grid-column:${n(x)} / span ${n(w)};grid-row:${n(y-minY+1)} / span ${n(h)}`;
  const tiles=placed.map(b=>{
    const s=D.stats[b.id]; const pct=hasCap(b)?Math.max(0,Math.min(100,s.onHand/Math.max(1,Number(b.capacity_yd)||1)*100)):0;
    const flags=(s.out?`<span class="f out">▼${fmtN(s.out)}</span>`:'')+(s.inc?`<span class="f in">▲${fmtN(s.inc)}</span>`:'');
    // A pile photo is part of the pile's tile: the tile widens into the free space on its right.
    const ph=photos&&b.photo_until_grind&&pilePhoto(b), pw=ph?photoCols(b,maxX,placed):0, w=(b.map_w||1)+pw;
    // No free columns beside it (Excavation, on the right edge): a tall pile shows its photo in the bottom half of its own tile.
    const below=!!ph&&!pw&&(b.map_h||1)>=8;
    // …and a short one (Food Waste) shows it in the right half of its tile.
    const inside=!!ph&&!pw&&!below;
    const style=pos(b.map_x,b.map_y,w,b.map_h)+(pw?`;--ph:${(pw/w*100).toFixed(2)}%`:inside?';--ph:50%':'');
    return `<button class="tile st-${s.st} ${pw||inside?'has-photo':''} ${below?'photo-below':''} ${UI.selBin===b.id?'sel':''}" style="${style}" data-act="selBin" data-id="${b.id}"
        aria-label="${esc(b.code)} ${esc(prodName(b.product_id))}: ${fmtN(bQty(b,s.onHand))} of ${fmtN(bQty(b,b.capacity_yd))} ${inUnits(b)?'units':'cubic yards'}, ${ST_CHIP[s.st][0]}">
      <i class="lvl" style="height:${(below?pct/2:pct).toFixed(0)}%"></i>
      <span class="tcode">${esc(b.code)}</span>
      <span class="tt">${esc(b.product_id?prodName(b.product_id):'Empty')}</span>
      ${showVol(b)?`<span class="tv num">${fmtN(bQty(b,s.onHand))}<small>${hasCap(b)?'/'+fmtN(bQty(b,b.capacity_yd)):''}${inUnits(b)?' units':hasCap(b)&&b.site!=='debris'?'':' yd³'}</small>${flags}</span>`:''}
      ${photos?photoBtn(b):''}
      ${pw||below||inside?photoInTile(b,ph):''}
    </button>`;
  }).join('');
  const marks=lms.map(l=>`<div class="mark mk-${esc(l.kind||'x')}" style="${pos(l.x,l.y,l.w,l.h)}">${esc(l.label)}</div>`).join('');
  const off=bins.filter(b=>!(b.map_x&&b.map_y));
  return `<div class="map-wrap"><div class="map ${cls}" style="grid-template-columns:repeat(${maxX},minmax(${colMin},1fr));grid-template-rows:repeat(${maxY-minY+1},var(--rowh))">${tiles}${marks}</div></div>
    ${off.length?`<div class="muted" style="font-size:.82rem">Not on the map: ${off.map(b=>esc(b.code)).join(', ')}</div>`:''}`;
}

/* ---------- Yard Debris ----------
   The opposite of the retail side: tip fees (Shopify) and intake ADD to the piles,
   grinding moves green waste / wood debris onto Ground Debris, and removals
   (scheduled or logged) take debris away. Mirrors trg_debris_event() in schema.sql. */
const DEBRIS_HINT={dump:'Tip fees and intake add · hauled away',grind:'Tip fees and intake add · ground into Ground Debris · hauled away',ground:'Only grinding adds · hauled away'};
const DEBRIS_KIND={intake:['Debris in','c-ok'],grind:['Grind','c-acc'],removal:['Removal','c-warn'],shopify:['Tip fee','c-info']};
const debrisKindFilter={intake:b=>b.debris_role!=='ground',grind:b=>b.debris_role==='grind',removal:()=>true};
// Shopify timestamps → the local calendar day (a UTC slice would show evening orders as "tomorrow").
const tsDay=t=>{ const d=new Date(t); return isNaN(d)?String(t||'').slice(0,10):d.getFullYear()+'-'+String(d.getMonth()+1).padStart(2,'0')+'-'+String(d.getDate()).padStart(2,'0'); };
const haulerName=h=>/^\d+$/.test(h||'')?'Truck '+h:(h||'');
function debrisBinOpts(filter,sel){
  return D.debrisBins.filter(filter).map(b=>`<option value="${b.id}" data-unit="${inUnits(b)?'unit':'yd'}" ${b.id===sel?'selected':''}>${esc(prodName(b.product_id))}${showVol(b)?` (${fmtB(b,D.stats[b.id].onHand)})`:''}</option>`).join('');
}
function debrisFields(kind,bin){
  // bin given → the pop-up for that pile: the pile is fixed.
  const pick=(label)=>{ const opts=D.debrisBins.filter(debrisKindFilter[kind]);
    return bin ? `<input type="hidden" name="bin_id" value="${esc(bin.id)}">`
      : `<label class="field"><span>${label}</span><select name="bin_id" required data-act-change="debrisBinUnit">${opts.length>1?'<option value="">Choose…</option>':''}${debrisBinOpts(debrisKindFilter[kind])}</select></label>`; };
  // Amount + unit. Defaults to the pile's own unit (units for Green Waste / Ground Debris).
  // units=true → always starts in units (Record grind).
  const num=(name,label,ub,units=false)=>`<label class="field wide"><span>${label}</span><div class="qty">
    <input name="${name}" type="number" step="0.25" min="0.25" required inputmode="decimal">
    <select name="${name}_unit" aria-label="Unit"${name==='qty'&&!units?' data-follows-bin':''}><option value="yd">yd³</option><option value="unit" ${units||inUnits(ub)?'selected':''}>units (${fmtN(ydu())} yd³)</option></select></div></label>`;
  const date=`<label class="field"><span>Date</span><input name="happened_on" type="date" value="${isoDay()}"></label>`;
  const notes=`<label class="field full"><span>Notes</span><input name="notes" maxlength="500"></label>`;
  if(kind==='intake') return pick('Pile')+num('qty','Volume',bin)+
    `<label class="field"><span>From</span><input name="source" maxlength="120" placeholder="Customer, crew or job"></label>`+date+notes;
  if(kind==='grind'){
    const grounds=D.debrisBins.filter(b=>b.debris_role==='ground');
    const to=grounds.length===1?`<input type="hidden" name="to_bin_id" value="${esc(grounds[0].id)}">`
      :`<label class="field"><span>Ground onto</span><select name="to_bin_id" required>${debrisBinOpts(b=>b.debris_role==='ground')}</select></label>`;
    return pick('Ground from')+to+num('qty','Amount ground',bin,true)+num('to_qty','Ground made',grounds[0],true)+date+notes;
  }
  return pick('Pile')+
    `<label class="field"><span>Truck</span><select name="truck_sel" data-act-change="debrisTruck">${trucks().map(t=>`<option value="${esc(t.no)}">Truck ${esc(t.no)}</option>`).join('')}<option value="other">Outside hauler</option></select></label>
    <label class="field" data-other-truck hidden><span>Hauler name</span><input name="truck_other" maxlength="40"></label>
    <label class="field"><span>Loads</span><input name="loads" type="number" min="1" max="50" step="1" value="1"></label>`+num('qty','Volume',bin)+date+
    `<label class="field"><span>Status</span><select name="status"><option value="done">Hauled already (take out now)</option><option value="scheduled">Schedule (confirm when hauled)</option></select></label>`+notes;
}
// Correct a grind that was recorded wrong: which pile, how much went in, how much came out, the date, the note.
function grindEditRow(e){
  const amt=(name,label,yd)=>`<label class="field"><span>${label}</span><div class="qty">
    <input name="${name}" type="number" step="any" min="0.01" required inputmode="decimal" value="${esc(Math.round(Number(yd)/ydu()*1000)/1000)}">
    <select name="${name}_unit" aria-label="Unit"><option value="yd">yd³</option><option value="unit" selected>units (${fmtN(ydu())} yd³)</option></select></div></label>`;
  const piles=D.debrisBins.filter(b=>b.debris_role==='grind');
  return `<tr class="edit-row"><td colspan="9" style="background:var(--sunken)">
    <form class="form inline-form" data-form="grindEdit" data-id="${e.id}" autocomplete="off" style="grid-template-columns:repeat(auto-fit,minmax(150px,1fr))">
      <label class="field"><span>Ground from</span><select name="bin_id" required>${piles.map(b=>`<option value="${esc(b.id)}" ${b.id===e.bin_id?'selected':''}>${esc(prodName(b.product_id))}</option>`).join('')}</select></label>
      ${amt('qty','Amount ground',e.qty_yd)}${amt('to_qty','Ground made',e.to_qty_yd)}
      <label class="field"><span>Date</span><input name="happened_on" type="date" value="${esc(e.happened_on)}" max="${isoDay()}"></label>
      <label class="field full"><span>Notes</span><input name="notes" maxlength="500" value="${esc(e.notes||'')}"></label>
      <div class="form-actions full"><button class="btn primary sm">Save changes</button><button type="button" class="btn sm ghost" data-act="grindEdit" data-id="${e.id}">Cancel</button>
        <span class="hint">Saving corrects both piles to match.</span></div>
    </form></td></tr>`;
}
// Haul away (removals) is switched off on the Yard Debris side; old removal records stay in the Ledger.
const DEBRIS_FORMS={intake:['Add debris','order','Add to pile'],grind:['Record grind','primary','Save grind']};
function debrisCard(b){
  const s=D.stats[b.id];
  return `<article class="bin st-${s.st}">
    <div class="bin-h"><span class="prod">${esc(prodName(b.product_id))}</span></div>
    <div class="code">Pile ${esc(b.code)}</div>
    ${hasCap(b)?gauge(b,s):''}
    ${showVol(b)?`<div class="level"><b class="num">${fmtN(bQty(b,s.onHand))}</b><span class="of">${hasCap(b)?'of '+fmtB(b,b.capacity_yd):bUnit(b)+' on the pile'}</span></div>`:''}
    ${inUnits(b)&&showVol(b)?`<div class="muted" style="font-size:.8rem">${fmtYd(s.onHand)} · 1 unit = ${fmtN(ydu())} yd³</div>`:''}
    ${Number(b.alert_over_yd)>0?`<div style="font-size:.8rem;color:var(--${s.st==='alert'?'bad':'muted'})">${s.st==='alert'?'⚠ Over':'Alert over'} ${fmtB(b,b.alert_over_yd)}</div>`:''}
    <div class="muted" style="font-size:.8rem">${esc(DEBRIS_HINT[b.debris_role]||'')}</div>
  </article>`;
}
const debrisAlerts=()=>(D?.debrisBins||[]).filter(overAlert);
const debrisDue=()=>0;   // no removals on the Yard Debris side
function debrisRemovalRow(e){
  const late=dayDiff(e.happened_on)<0;
  return `<div class="row">
    <span class="chip c-warn">Removal</span>
    <div class="main"><span class="t">${esc(prodName(D.bin[e.bin_id]?.product_id))}</span><span class="m">${esc(haulerName(e.hauler))}${e.loads>1?' × '+e.loads+' loads':''}${e.notes?' · '+esc(e.notes):''} · Scheduled by ${esc(e.created_by_name||'—')}</span></div>
    <span class="vol">${fmtB(D.bin[e.bin_id],e.qty_yd)}</span>
    <span class="date">${esc(fmtDate(e.happened_on))}${late?' <span class="chip c-bad">Late</span>':''}</span>
    <span class="act">${can.debris()?`<button class="btn sm order" data-act="debrisDone" data-id="${e.id}">Confirm removed</button>${confirmBtn('debrisCancel','Cancel',`data-id="${e.id}"`,'cancel')}`:''}</span></div>`;
}
VIEWS.debris={
  shell:()=>{
    const f=UI.debrisForm&&can.debris()?UI.debrisForm:null; const [title,cls,btn]=f?DEBRIS_FORMS[f]:[];
    return `<section class="view">
    <div>
      <div class="sec">
        <div class="sec-head"><h2>Yard Debris</h2>
          ${can.debris()?`<button class="btn sm order" data-act="debrisForm" data-v="intake">Add debris</button>
          <button class="btn sm red" data-act="debrisForm" data-v="grind">Record grind</button>`:''}</div>
        ${f?`<div class="panel panel-pad"><div class="sec-head"><h3 style="margin:0">${esc(title)}</h3><button class="btn sm ghost" data-act="debrisForm" data-v="">Close</button></div>
          <form class="form" data-form="debris" data-kind="${f}" autocomplete="off">${debrisFields(f,null)}
          <div class="form-actions full"><button class="btn ${cls}">${esc(btn)}</button></div></form></div>`:''}
        <p class="muted" style="margin:0;font-size:.85rem">Tip fees and intake add to the piles. Grinding moves green waste and wood debris onto Ground Debris. Tap a pile for its details.</p>
        <div class="alerts" data-dyn="dAlerts"></div>
        <div data-dyn="dMap"></div>
      </div>
      <div class="sec"><div class="sec-head"><h2>Grind history</h2></div><div data-dyn="dGrinds"></div></div>
    </div></section>`;   // Scheduled removals and activity are in each pile's pop-up
  },
  dyn:{
    dSummary(){
      const bins=D.debrisBins, total=bins.reduce((s,b)=>s+D.stats[b.id].onHand,0);
      const wk=e=>e.status==='done'&&dayDiff(e.happened_on)>=-6&&dayDiff(e.happened_on)<=0;
      const tips=S.shopifyLines.filter(l=>l.status==='pulled'&&D.bin[D.lineBin(l)]?.site==='debris'&&dayDiff(tsDay(l.ordered_at||l.created_at))>=-6);
      const inn=S.debris.filter(e=>e.kind==='intake'&&wk(e)).reduce((s,e)=>s+Number(e.qty_yd),0)+tips.reduce((s,l)=>s+Number(l.qty_yd||0),0);
      const ground=S.debris.filter(e=>e.kind==='grind'&&wk(e)).reduce((s,e)=>s+Number(e.to_qty_yd),0);
      return `<div><span class="k">On the piles</span><span class="v num">${fmtN(total)}<small>yd³</small></span><span class="s">${bins.length} piles</span></div>
        <div><span class="k">Came in · 7 days</span><span class="v num">${fmtN(inn)}<small>yd³</small></span><span class="s">${tips.length} tip fee${tips.length===1?'':'s'} plus intake</span></div>
        <div><span class="k">Ground · 7 days</span><span class="v num">${fmtN(ground)}<small>yd³</small></span><span class="s">Ground material made</span></div>
        <div><span class="k">Over alert level</span><span class="v num">${debrisAlerts().length}</span><span class="s">${debrisAlerts().map(b=>esc(prodName(b.product_id))).join(', ')||'None'}</span></div>`;
    },
    dMap(){
      if(!D.debrisBins.length) return `<div class="empty panel">No Yard Debris piles yet. Run schema.sql to add them.</div>`;
      return yardMap(D.debrisBins,{landmarks:[],minCols:10,colMin:'0',cls:'map-debris',photos:true,
        phone:()=>`<div class="ptiles ptiles-debris">${D.debrisBins.map(b=>mapTilePhone(b,b.photo_until_grind&&pilePhoto(b))).join('')}</div>`});
    },
    // Every grind as one line: what went in (from which pile) and what came out onto Ground Debris.
    dGrinds(){
      const all=S.debris.filter(e=>e.kind==='grind'&&e.status!=='scheduled')
        .sort((a,b)=>b.happened_on.localeCompare(a.happened_on)||String(b.created_at).localeCompare(String(a.created_at)));
      if(!all.length) return `<div class="empty panel">No grinds recorded yet.</div>`;
      const done=all.filter(e=>e.status==='done'&&dayDiff(e.happened_on)>=-29);
      const tin=done.reduce((s,e)=>s+Number(e.qty_yd),0), tout=done.reduce((s,e)=>s+Number(e.to_qty_yd),0);
      const pct=(i,o)=>i>0?Math.round(o/i*100)+'%':'—';
      const u=yd=>`${fmtN(Number(yd)/ydu())} <small>units</small>`;
      return `<p class="muted" style="margin:0 0 8px;font-size:.85rem">Last 30 days: <b>${fmtN(tin/ydu())} units</b> ground → <b>${fmtN(tout/ydu())} units</b> made (${pct(tin,tout)}), ${done.length} grind${done.length===1?'':'s'}.</p>
      <div class="tbl-wrap"><table class="grind-tbl"><thead><tr><th>Date</th><th>Input</th><th style="text-align:right">In</th><th>Output</th><th style="text-align:right">Out</th><th style="text-align:right">Yield</th><th>By</th><th>Notes</th><th></th></tr></thead><tbody>
      ${all.slice(0,100).map(e=>{ const off=e.status==='cancelled';
        return `<tr class="${off?'dim':''}"><td>${esc(fmtDate(e.happened_on))}</td>
          <td><b>${esc(prodName(D.bin[e.bin_id]?.product_id))}</b></td><td class="num" style="text-align:right">${u(e.qty_yd)}</td>
          <td>${esc(prodName(D.bin[e.to_bin_id]?.product_id))}</td><td class="num" style="text-align:right">${u(e.to_qty_yd)}</td>
          <td class="num" style="text-align:right">${pct(Number(e.qty_yd),Number(e.to_qty_yd))}</td>
          <td>${esc(e.created_by_name||'—')}</td><td class="muted">${esc(e.notes||'')}${e.edited_at?` <span class="chip c-mute" title="Edited ${esc(fmtDate(String(e.edited_at).slice(0,10)))}${e.edited_by_name?' by '+esc(e.edited_by_name):''}">Edited</span>`:''}</td>
          <td style="white-space:nowrap">${off?'<span class="chip c-mute">Undone</span>':can.debris()?`<button class="btn sm ghost" data-act="grindEdit" data-id="${e.id}">${UI.editGrind===e.id?'Close':'Edit'}</button> `+confirmBtn('debrisUndo','Undo',`data-id="${e.id}"`,'ghost'):''}</td></tr>
          ${!off&&UI.editGrind===e.id&&can.debris()?grindEditRow(e):''}`; }).join('')}
      </tbody></table></div>`;
    },
    dAlerts(){
      return debrisAlerts().map(b=>{ const s=D.stats[b.id];
        return `<div class="alert" style="--c:var(--bad)"><p><b>${esc(prodName(b.product_id))}</b> is over ${fmtB(b,b.alert_over_yd)}: ${fmtB(b,s.onHand)} on the pile.</p></div>`; }).join('');
    },
    dSched(){
      const list=S.debris.filter(e=>e.kind==='removal'&&e.status==='scheduled').sort((a,b)=>a.happened_on.localeCompare(b.happened_on));
      return list.map(debrisRemovalRow).join('')||`<div class="empty">No removals scheduled.</div>`;
    },
    dRecent(){
      const ev=S.debris.filter(e=>e.status!=='scheduled'&&dayDiff(e.happened_on)>=-14).map(e=>{
        const b=D.bin[e.bin_id], tb=D.bin[e.to_bin_id];
        const title=e.kind==='grind'?`${prodName(b?.product_id)} → ${prodName(tb?.product_id)}`:prodName(b?.product_id);
        const meta=[e.kind==='grind'?`${fmtB(b,e.qty_yd)} used, ${fmtB(tb,e.to_qty_yd)} made`:'',e.source,e.hauler&&haulerName(e.hauler)+(e.loads>1?' × '+e.loads:''),e.notes,e.created_by_name&&'by '+e.created_by_name].filter(Boolean).join(' · ');
        const sign=e.kind==='intake'?1:e.kind==='removal'?-1:0;
        return {kind:e.kind,id:e.id,date:e.happened_on,at:e.created_at,title,meta,qty:e.kind==='grind'?e.to_qty_yd:e.qty_yd,qb:e.kind==='grind'?tb:b,sign,cancelled:e.status==='cancelled',undo:e.status==='done'&&can.debris()?confirmBtn('debrisUndo','Undo',`data-id="${e.id}"`,'ghost'):''};
      });
      const tips=S.shopifyLines.filter(l=>['pulled','ignored','cancelled'].includes(l.status)&&l.product_id&&D.bin[D.lineBin(l)]?.site==='debris'&&dayDiff(tsDay(l.ordered_at||l.created_at))>=-14).map(l=>({
        kind:'shopify',id:l.id,date:tsDay(l.ordered_at||l.created_at),at:l.ordered_at||l.created_at,title:prodName(l.product_id),
        meta:`${l.order_name||'Shopify'} · ${l.customer_name||''} · ${l.variant_title||''}${l.quantity>1?' × '+l.quantity:''}`,qty:l.qty_yd,qb:D.bin[D.lineBin(l)],sign:1,cancelled:l.status!=='pulled',
        undo:l.status==='pulled'&&can.pull()?confirmBtn('reverseShop','Reverse',`data-id="${l.id}"`,'ghost'):''}));
      const rows=[...ev,...tips].sort((a,b)=>b.date.localeCompare(a.date)||String(b.at).localeCompare(String(a.at))).slice(0,60);
      if(!rows.length) return `<div class="empty">Nothing in the last 14 days.</div>`;
      return rows.map(r=>{ const [l,c]=DEBRIS_KIND[r.kind];
        return `<div class="row ${r.cancelled?'dim':''}"><span class="chip ${r.cancelled?'c-mute':c}">${r.cancelled?'Undone':l}</span>
          <div class="main"><span class="t">${esc(r.title)}</span><span class="m">${esc(r.meta)}</span></div>
          <span class="vol" style="color:var(--${r.sign<0?'bad':r.sign>0?'ok':'ink'})">${r.sign<0?'−':r.sign>0?'+':''}${fmtB(r.qb,r.qty)}</span>
          <span class="date">${esc(fmtDate(r.date))}</span><span class="act">${r.undo}</span></div>`; }).join('');
    },
  },
};

/* ---------- Orders ---------- */
function drawFormFields(bin){
  // bin given → the pop-up for that bin: product is fixed and the draw comes from THAT bin.
  const product = bin
    ? `<input type="hidden" id="io-prod" name="product_id" value="${esc(bin.product_id)}" data-hint="io-hint" data-hint-bin="${esc(bin.id)}"><input type="hidden" name="bin_id" value="${esc(bin.id)}">`
    : `<label class="field"><span>Product</span><select id="io-prod" name="product_id" required data-hint="io-hint" data-hint-product="1">
          <option value="">Choose a product</option>${S.products.filter(p=>p.active!==false&&D.defaultBin(p.id)).sort((x,y)=>x.name.localeCompare(y.name)).map(p=>`<option value="${p.id}">${esc(p.name)}</option>`).join('')}</select></label>`;
  return `        <label class="field"><span>Customer or department</span><select id="io-cust" name="customer" required data-act-change="custSel">
          <option value="">Choose…</option>${CUSTOMERS.map(c=>`<option>${c}</option>`).join('')}</select></label>
        <label class="field" id="io-other-wrap" hidden><span>Other — who is it for?</span><input id="io-other" name="other" maxlength="100"></label>
        <label class="field"><span>Draw by</span><select id="io-mode" name="mode" data-act-change="drawMode"><option value="volume">Volume</option><option value="totes">Totes</option></select></label>
        <label class="field" data-tote hidden><span>How many totes</span><input id="io-totes" name="totes" type="number" min="1" step="1" inputmode="numeric" data-act-input="toteCalc"></label>
        <label class="field" data-tote hidden><span>Tote size</span><select id="io-tsize" name="tote_size" data-act-change="toteCalc">${toteSizes().map(n=>`<option value="${n}">${fmtN(n)} yd³ tote</option>`).join('')}</select></label>
        ${product}
        <div data-vol style="display:contents">${qtyField('qty','Volume')}</div>
        <div class="field full" data-tote hidden><span>Draw</span><div class="tote-calc num" id="io-calc">Enter how many totes</div></div>
        <label class="field"><span>Date</span><input id="io-date" name="pull_on" type="date" value="${isoDay()}"></label>
        <label class="field full"><span>Notes</span><input id="io-notes" name="notes" maxlength="500"></label>
`;
}
/* A "fill the bin" order aims for this share of the bin's capacity. The database holds the
   real figure (yard.fill_target_pct()); this one is only for what the screens say. */
const FILL_PCT=0.9;
function orderFormFields(bin,qty=''){
  const product = bin
    ? `<input type="hidden" id="rq-bin" name="product_id" value="${esc(bin.product_id)}" data-hint="rq-hint" data-hint-bin="${esc(bin.id)}"><input type="hidden" name="bin_id" value="${esc(bin.id)}">`
    : `<label class="field"><span>Product</span><select id="rq-bin" name="product_id" required data-hint="rq-hint" data-hint-product="1" data-act-change="orderProduct">${productOptions(UI.prefillBin&&D.bin[UI.prefillBin]?.product_id,p=>p.hauled_by==='bulk')}</select></label>`;
  // No volume: Jeff says one load or fill the bin; Kevin picks the trucks and volumes when he schedules it.
  return `        ${product}
        <div class="field"><span>How much</span><div class="seg">
          <label><input type="radio" name="goal" value="load" checked> One load</label>
          <label><input type="radio" name="goal" value="fill"> Fill the bin (to ${Math.round(FILL_PCT*100)}%)</label></div></div>
        <input type="hidden" name="method" value="bulk">
        <label class="field full"><span>Notes for Kevin</span><input id="rq-notes" name="notes" maxlength="500"></label>
`;
}

function receiveFields(bin){
  const p=bin?D.product[bin.product_id]:null, by=p?.hauled_by==='external'?'external':'slinger';
  const product = bin
    ? `<input type="hidden" name="bin_id" value="${esc(bin.id)}">`
    : `<label class="field"><span>Product</span><select name="product_id" required data-act-change="recvProduct">${productOptions()}</select></label>`;
  return `${product}
    ${qtyField('qty','Volume delivered')}
    <label class="field"><span>Delivered by</span><select name="delivered_by" data-act-change="recvBy">
      <option value="slinger" ${by==='slinger'?'selected':''}>Slingers</option>
      <option value="external" ${by==='external'?'selected':''}>External company</option>
      <option value="bulk" ${by==='bulk'?'selected':''}>Bulk truck (Kevin)</option></select></label>
    <label class="field" data-recv-company ${by==='external'?'':'hidden'}><span>Company</span><input name="company" maxlength="80" value="${esc(p?.supplier||'')}" ${by==='external'?'required':''}></label>
    <label class="field"><span>Date delivered</span><input name="received_on" type="date" value="${isoDay()}" max="${isoDay()}"></label>
    <label class="field full"><span>Notes</span><input name="notes" maxlength="500"></label>`;
}
const recvWho=r=>r.delivered_by==='external'?(r.company||'External company'):HAULED_BY[r.delivered_by]||r.delivered_by;

const CUSTOMERS=['Eugene Blowers','CAS','Bagger','Other'];
const trucks=()=>{ const v=S.settings.trucks; return Array.isArray(v)?v:DEFAULT_TRUCKS; };
const truckCap=(no,pid,cond)=>{
  const list=trucks(), i=list.findIndex(t=>String(t.no)===String(no)), t=list[i]; const p=D.product[pid];
  const g=p?.haul_group, c=t&&g&&t.cap?.[g];
  const group=c?Number(c[cond==='wet'?'wet':'dry'])||null:null;
  // Kevin's per-product load (Setup → Products) for this truck, dry; wet falls back to the haul group.
  const own=i===0?Number(p?.order_size_1_yd):i===1?Number(p?.order_size_2_yd):0;
  return cond==='wet'?(group||own||null):(own||group||null);
};
function truckFields(pid,{remaining=0,method='bulk'}={}){
  const opts=trucks().map(t=>`<option value="${esc(t.no)}">Truck ${esc(t.no)}</option>`).join('');
  return `<label class="field"><span>Truck</span><select name="truck_sel" data-act-change="haulCalc">${opts}<option value="other">${method==='slinger'?'Slinger / other':'Other truck'}</option></select></label>
    <label class="field" data-other-truck hidden><span>Truck #</span><input name="truck_other" inputmode="numeric" maxlength="20"></label>
    <label class="field"><span>Conditions</span><select name="conditions" data-act-change="haulCalc"><option value="dry">Dry</option><option value="wet">Wet</option></select></label>
    <label class="field"><span>Loads</span><input name="loads" type="number" min="1" step="1" value="1" data-act-input="haulCalc"></label>
    <label class="field"><span>Volume yd³</span><input name="volume" type="number" step="0.25" min="0.25" required value="${remaining||''}" data-act-input="haulTouch"></label>
    <div class="hint full" data-truck-hint></div>`;
}
const toteSizes=()=>{ const v=S.settings.tote_sizes; return Array.isArray(v)&&v.length?v.map(Number).filter(n=>n>0):[1,1.5]; };
VIEWS.pulls={
  shell:()=>`<section class="view">
    ${can.order()?`<div class="panel panel-pad sec">
      <h2>New internal order</h2>
      <form class="form" data-form="internal" autocomplete="off">
        ${drawFormFields(null)}
        <div class="form-actions full"><button class="btn primary">Save and draw from inventory</button><span class="hint" id="io-hint"></span></div>
      </form></div>`:''}
    <div class="sec">
      <div class="sec-head"><h2>Recent orders</h2>
        ${A.mode==='demo'&&can.pull()?'<button class="btn sm" data-act="simShop">Simulate a Shopify order</button>':''}
        <div class="filters" data-dyn="pFilters"></div></div>
      <p class="muted" style="margin:0;font-size:.85rem">Every order comes off the yard the moment it's saved. Shopify orders draw on their own; internal orders draw when Jeff saves them.</p>
      <div class="rows" data-dyn="pQueue"></div>
    </div>
    ${can.pull()?`<div class="sec"><div class="sec-head"><h2>Shopify lines on hold</h2><span class="muted" style="font-size:.82rem">These haven't drawn yet. Link the product once and this order, plus every future one, draws automatically.</span></div><div class="rows" data-dyn="pUnmapped"></div></div>`:''}
  </section>`,
  dyn:{
    pFilters(){ return [['all','All'],['internal','Internal'],['shopify','Shopify']].map(([k,l])=>`<button data-act="pullFilter" data-v="${k}" aria-pressed="${UI.pullFilter===k}">${l}</button>`).join(''); },
    pQueue(){
      const f=UI.pullFilter;
      const io=f==='shopify'?[]:S.internalOrders.filter(o=>['pulled','cancelled'].includes(o.status))
        .map(o=>({src:'internal',id:o.id,date:o.pull_on||o.created_at.slice(0,10),at:o.pulled_at||o.created_at,title:o.customer,meta:[o.reference,o.notes,o.created_by_name&&'Entered by '+o.created_by_name].filter(Boolean).join(' · '),product_id:o.product_id,qty:o.qty_yd,status:o.status}));
      const sl=f==='internal'?[]:S.shopifyLines.filter(l=>D.bin[D.lineBin(l)]?.site!=='debris'&&(['pulled','cancelled'].includes(l.status)||(l.status==='ignored'&&l.product_id)))
        .map(l=>({src:'shopify',id:l.id,date:(l.ordered_at||l.created_at).slice(0,10),at:l.ordered_at||l.created_at,title:`${l.order_name||'Shopify order'} · ${l.customer_name||''}`,meta:`${l.title} · ${l.variant_title||''}${l.quantity>1?' × '+l.quantity:''}`,product_id:l.product_id,qty:l.qty_yd,status:l.status==='ignored'?'cancelled':l.status}));
      const rows=[...io,...sl].sort((a,b)=>(b.date.localeCompare(a.date))||String(b.at).localeCompare(String(a.at))).slice(0,200);
      if(!rows.length) return `<div class="empty">No orders yet.</div>`;
      return rows.map(r=>{
        let act='';
        if(can.pull()&&r.status==='pulled'){
          act = r.src==='internal' ? confirmBtn('undoIO','Undo',`data-id="${r.id}"`,'ghost') : confirmBtn('reverseShop','Reverse draw',`data-id="${r.id}"`,'ghost');
        }
        return `<div class="row ${r.status==='cancelled'?'dim':''}">
          <span class="chip ${r.src==='shopify'?'c-info':'c-acc'}">${r.src==='shopify'?'Shopify':'Internal'}</span>
          <div class="main"><span class="t">${esc(prodName(r.product_id))}</span><span class="m">${esc(r.title)}${r.meta?' · '+esc(r.meta):''}</span></div>
          <span class="vol">${fmtN(r.qty)} yd³<small>${fmtUnits(r.qty)}</small></span>
          <span class="date">${esc(fmtDate(r.date))}</span>
          <span class="st">${r.status==='pulled'?'<span class="chip c-ok">Drawn</span>':'<span class="chip c-mute">Reversed</span>'}</span>
          <span class="act">${act}</span></div>`;
      }).join('');
    },
    pUnmapped(){
      if(!D.unmapped.length) return `<div class="empty">Nothing on hold. Every Shopify line drew from inventory.</div>`;
      return D.unmapped.map(l=>{
        const open=UI.mapLine===l.id;
        return `<div class="row">
          <span class="chip c-warn">Shopify</span>
          <div class="main"><span class="t">${esc(l.order_name)} · ${esc(l.title)}</span><span class="m">${esc(l.variant_title||'')}${l.yd_each?' yd':''} × ${l.quantity}${l.qty_yd?' = '+fmtYd(l.qty_yd):''} · ${esc(l.customer_name||'')} · No yard product is linked to this Shopify title</span></div>
          <span class="date">${esc(fmtDate((l.ordered_at||l.created_at).slice(0,10)))}</span>
          <span class="act">${open?'':`<button class="btn sm" data-act="mapOpen" data-id="${l.id}">Link product</button>`}${confirmBtn('ignoreLine','Not yard stock',`data-id="${l.id}"`,'ghost')}</span>
          ${open?`<form class="inline-form form" data-form="mapLine" data-id="${l.id}">
            <label class="field"><span>Yard product</span><select name="product_id" required><option value="">Choose…</option>${S.products.filter(p=>p.active!==false).map(p=>`<option value="${p.id}">${esc(p.name)}</option>`).join('')}</select></label>
            <label class="field"><span>Yards per item</span><input name="yd_each" type="number" step="0.5" min="0.5" required value="${esc(l.yd_each??'')}"></label>
            <label class="field"><span><input type="checkbox" name="link" checked> Use for all orders of “${esc(l.title)}”</span></label>
            <div class="form-actions"><button class="btn primary sm">Link and draw</button><button type="button" class="btn sm ghost" data-act="mapClose">Close</button></div></form>`:''}
        </div>`;
      }).join('');
    },
  },
};

/* ---------- Order Product ----------
   Two actions at the top: order product (goes on Kevin's priority list) or record a Slinger
   delivery (adds to the bin straight away). Below: Kevin's priority list, with what he has
   scheduled for each order, and one delivery log for Kevin's and the Slingers' deliveries. */
const LOG_DAYS=30;
const REQ_CHIP={requested:['Waiting on Kevin','c-warn'],scheduled:['Scheduled','c-info'],in_progress:['Partly delivered','c-info']};
// One truck on an order: when, how much, which truck. Kevin confirms the delivery in Bulk Dispatch
// (that adds it to the bin); the yard only sees the result here.
// Bins a product is kept in on the retail side. More than one means a load can go to either.
const productBins=pid=>Object.values(D.bin||{}).filter(b=>b&&b.product_id===pid&&b.active!==false&&b.site!=='debris').sort((a,b)=>String(a.code).localeCompare(String(b.code)));
function schedBin(h){
  const bins=productBins(h.product_id); if(bins.length<2) return '';
  if(h.status==='delivered'||!can.request()) return ` · <span class="muted">Bin ${esc(binLabel(h.bin_id))}</span>`;
  return ` · <label class="muted" style="display:inline-flex;gap:4px;align-items:center">Bin <select data-act-change="haulBin" data-id="${h.id}" aria-label="Bin for this load" style="padding:2px 6px">${bins.map(b=>`<option value="${esc(b.id)}" ${b.id===h.bin_id?'selected':''}>${esc(b.code)}</option>`).join('')}</select></label>`;
}
function schedLine(h){
  const done=h.status==='delivered', late=!done&&dayDiff(h.haul_on)<0;
  const act=late?'<span class="chip c-warn">Not confirmed by Kevin yet</span>':'';
  return `<div class="sched ${done?'done':''}"><span><b>${esc(fmtDate(h.haul_on))}</b> · <span class="num">${fmtYd(h.volume_yd)}</span> <span class="muted">(${fmtUnits(h.volume_yd)})</span> · Truck ${esc(h.truck_no)}${h.loads>1?' × '+h.loads+' loads':''}${schedBin(h)}</span>
    ${done?'<span class="chip c-ok">Delivered</span>':h.status==='en_route'?'<span class="chip c-info">En route</span>':''}${act}</div>`;
}
function prioRow(r,i,n){
  const hs=S.hauls.filter(h=>h.request_id===r.id&&h.status!=='cancelled').sort((a,b)=>String(a.haul_on).localeCompare(String(b.haul_on))||String(a.created_at).localeCompare(String(b.created_at)));
  const del=hs.filter(h=>h.status==='delivered').reduce((t,h)=>t+Number(h.volume_yd),0), sched=hs.reduce((t,h)=>t+Number(h.volume_yd),0);
  // "Fill the bin" is measured against the bin's own level, so it stays open across as many trips as it takes.
  const fill=r.goal==='fill', fb=D.bin[r.bin_id];
  const pbins=productBins(r.product_id), many=pbins.length>1, fbs=many?pbins:(fb?[fb]:[]);
  const fillCap=fbs.reduce((t,b)=>t+Number(b.capacity_yd||0),0);
  const fillTarget=fill&&fillCap>0?r1(fillCap*FILL_PCT):0;
  const fillNow=r1(fbs.reduce((t,b)=>t+Math.max(0,Number(S.onHand[b.id]||0)),0)), fillLeft=fillTarget?r1(Math.max(0,fillTarget-fillNow-(sched-del))):0;
  const what=fill?(fillTarget?`Fill the ${many?'bins':'bin'} to ${Math.round(FILL_PCT*100)}% · ${fmtN(fillNow)} of ${fmtN(fillTarget)} yd³ in${fillLeft>0?`, ${fmtN(fillLeft)} yd³ to go`:''}`:'Fill the bin')
    :r.qty_yd?`${fmtYd(r.qty_yd)} (${fmtUnits(r.qty_yd)})`:'One load';
  const [lbl,cls]=REQ_CHIP[r.status]||[r.status,'c-mute'];
  const edit=can.request();
  return `<tr>
    <td data-l="Priority"><span class="prio-n big">#${i+1}</span></td>
    <td data-l="Product"><div class="pt"><b>${esc(prodName(r.product_id))}</b> <span class="muted">· ${many?'Bins '+esc(pbins.map(b=>b.code).join(' or '))+' — picked per load':'Bin '+esc(binLabel(r.bin_id))}</span></div>
      <div class="pm">${esc(what)}${r.notes?' · '+esc(r.notes):''}</div>
      <div class="pm">Ordered ${esc(whenDate(String(r.created_at).slice(0,10)))}${r.created_by_name?' by '+esc(r.created_by_name):''}</div></td>
    <td data-l="Scheduled">${hs.length?hs.map(schedLine).join(''):'<span class="muted">Not scheduled yet</span>'}</td>
    <td data-l="Status"><span class="chip ${cls}">${lbl}</span></td>
    <td class="pa">${edit?`<div class="act">
        <button class="btn sm" data-act="prioMove" data-id="${r.id}" data-v="top" ${i===0?'disabled':''} aria-label="Move to top">⤒ Top</button>
        <button class="btn sm" data-act="prioMove" data-id="${r.id}" data-v="up" ${i===0?'disabled':''} aria-label="Move up">↑</button>
        <button class="btn sm" data-act="prioMove" data-id="${r.id}" data-v="down" ${i===n-1?'disabled':''} aria-label="Move down">↓</button>
        ${fill?confirmBtn('enoughReq','That’s enough',`data-id="${r.id}" title="Stops the fill. Trucks already booked still come."`,'ghost'):''}</div>`:''}
      ${has('hauling','admin')?`<div class="act"><a class="btn sm ${has('hauling')?'primary':''}" style="text-decoration:none" href="../bulk-dispatch/">${hs.length?'Manage in Bulk Dispatch':'Schedule in Bulk Dispatch'}</a></div>`:''}
      ${canDeleteReq(r)?deleteReqRow(r,hs):''}</td></tr>`;
}
// Everything that has arrived: Kevin's confirmed loads, and deliveries recorded for Slingers or an outside company.
function deliveryLog(){
  const rows=[];
  S.hauls.filter(h=>h.status==='delivered').forEach(h=>{
    const req=S.backfills.find(r=>r.id===h.request_id), sl=h.method==='slinger';
    rows.push({k:sl?'slinger':'kevin',day:h.delivered_at?tsDay(h.delivered_at):h.haul_on,at:h.delivered_at||h.created_at,pid:h.product_id,qty:h.volume_yd,
      who:(sl?'Slingers':'Kevin')+' · Truck '+h.truck_no+(h.loads>1?' × '+h.loads+' loads':''),
      meta:[req?.created_by_name&&'Ordered by '+req.created_by_name,req?.notes].filter(Boolean).join(' · '),undo:sl?['haulUndo',h.id]:null});   // Kevin's loads are undone in Bulk Dispatch
  });
  (S.receipts||[]).forEach(r=>rows.push({k:r.delivered_by==='bulk'?'kevin':r.delivered_by==='slinger'?'slinger':'other',day:r.received_on,at:r.created_at,pid:r.product_id,qty:r.qty_yd,
    who:r.delivered_by==='bulk'?'Kevin · bulk truck':recvWho(r),meta:[r.notes,r.created_by_name&&'Recorded by '+r.created_by_name].filter(Boolean).join(' · '),
    off:r.status==='cancelled',undo:['receiptUndo',r.id]}));
  return rows.filter(x=>dayDiff(x.day)>=-LOG_DAYS).sort((a,b)=>String(b.day).localeCompare(String(a.day))||String(b.at).localeCompare(String(a.at)));
}
const LOG_CHIP={kevin:['Kevin','c-info'],slinger:['Slingers','c-ok'],other:['Outside co.','c-warn']};
VIEWS.backfill={
  shell:()=>{
    const f=UI.orderForm==='order'&&can.request()?'order':UI.orderForm==='receive'&&can.receive()?'receive':null;
    const close=`<button class="btn sm ghost" data-act="orderForm" data-v="">Close</button>`;
    return `<section class="view">
    ${can.request()||can.receive()?`<div class="order-top">
      ${can.request()?`<button class="btn order" data-act="orderForm" data-v="order" aria-pressed="${f==='order'}"><b>Order product</b><small>Goes on Kevin's priority list</small></button>`:''}
      ${can.receive()?`<button class="btn slinger" data-act="orderForm" data-v="receive" aria-pressed="${f==='receive'}"><b>Record Slinger delivery</b><small>Adds the product to its bin</small></button>`:''}</div>`:''}
    ${f==='order'?`<div class="panel panel-pad"><div class="sec-head"><h3 style="margin:0">Order product</h3>${close}</div>
      <form class="form" data-form="request" autocomplete="off" style="margin-top:12px">
        ${orderFormFields(null)}
        <div class="form-actions full"><button class="btn order">Add to Kevin's list</button><span class="hint" id="rq-hint"></span></div>
      </form></div>`:''}
    ${f==='receive'?`<div class="panel panel-pad"><div class="sec-head"><h3 style="margin:0">Record Slinger delivery</h3>${close}</div>
      <p class="muted" style="margin:6px 0 12px;font-size:.85rem">Record what was dropped off and it's added to the bin. It shows in the delivery log below.</p>
      <form class="form" data-form="receipt" autocomplete="off">${receiveFields(null)}
        <div class="form-actions full"><button class="btn slinger">Add to bin</button></div>
      </form></div>`:''}
    <div class="sec"><div class="sec-head"><h2>Kevin's priority list</h2></div>
      <p class="muted" style="margin:0;font-size:.85rem">${can.request()?'Kevin works from the top down; new orders start at the bottom. Once he books a truck, the Scheduled column shows when it is coming and how much.':'Open orders in the order the yard wants them hauled, with what is scheduled for each.'} Kevin confirms each delivery in Bulk Dispatch; that is when the product is added to the bin.</p>
      <div data-dyn="bPriority"></div></div>
    <div class="sec"><div class="sec-head"><h2>Delivery log</h2><div class="filters" data-dyn="bLogFilters"></div></div>
      <p class="muted" style="margin:0;font-size:.85rem">Kevin's deliveries (as he confirms them in Bulk Dispatch) and Slinger deliveries over the last ${LOG_DAYS} days.</p>
      <div class="rows" data-dyn="bLog"></div></div>
  </section>`; },
  dyn:{
    bPriority(){
      const list=priorityList();
      if(!list.length) return `<div class="empty panel">No open orders.${can.request()?' Use “Order product” to add one to Kevin’s list.':''}</div>`;
      return `<div class="tbl-wrap"><table class="prio-tbl"><thead><tr><th>#</th><th>Product</th><th>Scheduled · when and volume</th><th>Status</th><th></th></tr></thead>
        <tbody>${list.map((r,i)=>prioRow(r,i,list.length)).join('')}</tbody></table></div>`;
    },
    bLogFilters(){
      const has3=deliveryLog().some(x=>x.k==='other');
      return [['all','All'],['kevin','Kevin'],['slinger','Slingers'],...(has3?[['other','Outside companies']]:[])]
        .map(([k,l])=>`<button data-act="logFilter" data-v="${k}" aria-pressed="${(UI.logFilter||'all')===k}">${l}</button>`).join('');
    },
    bLog(){
      const f=UI.logFilter||'all', list=deliveryLog().filter(x=>f==='all'||x.k===f);
      if(!list.length) return `<div class="empty">No ${f==='kevin'?'deliveries from Kevin':f==='slinger'?'Slinger deliveries':'deliveries'} in the last ${LOG_DAYS} days.</div>`;
      const total=list.filter(x=>!x.off).reduce((t,x)=>t+Number(x.qty),0);
      return `<div class="row log-total"><div class="main"><span class="m">${list.filter(x=>!x.off).length} deliver${list.filter(x=>!x.off).length===1?'y':'ies'}</span></div><span class="vol">${fmtN(r1(total))} yd³<small>${fmtUnits(total)}</small></span><span class="date"></span><span class="act"></span></div>`
        +list.map(x=>{ const [l,c]=x.off?['Undone','c-mute']:LOG_CHIP[x.k];
        return `<div class="row ${x.off?'dim':''}"><span class="chip ${c}">${l}</span>
          <div class="main"><span class="t">${esc(prodName(x.pid))}</span><span class="m">${esc(x.who)}${x.meta?' · '+esc(x.meta):''}</span></div>
          <span class="vol">+${fmtN(x.qty)} yd³<small>${fmtUnits(x.qty)}</small></span><span class="date">${esc(fmtDate(x.day))}</span>
          <span class="act">${!x.off&&x.undo&&can.confirmDelivery()?confirmBtn(x.undo[0],'Undo',`data-id="${x.undo[1]}"`,'ghost'):''}</span></div>`; }).join('');
    },
  },
};
/* ---------- Priority list ----------
   Jeff ranks the open orders for Kevin (1 = haul first). New orders join at the bottom
   until Jeff moves them. Stored as backfill_requests.priority. */
const OPEN_REQ=['requested','scheduled','in_progress'];
function priorityList(){
  return S.backfills.filter(r=>OPEN_REQ.includes(r.status)&&r.method==='bulk')
    .sort((a,b)=>(a.priority??1e9)-(b.priority??1e9)||String(a.created_at).localeCompare(String(b.created_at)));
}
const prioRank=()=>{ const m={}; priorityList().forEach((r,i)=>m[r.id]=i+1); return m; };

/* Deleting an order is asked twice, on purpose. Jeff and admins can delete any open order;
   Kevin can delete bulk orders (the same thing he can do from Bulk Dispatch). */
const canDeleteReq=r=>can.request()||(r.method==='bulk'&&has('hauling'));
function deleteReqRow(r,hs){
  const step=UI.delReq&&UI.delReq.id===r.id?UI.delReq.step:0;
  const open=hs.filter(h=>['scheduled','en_route'].includes(h.status)).length;
  if(!step) return `<div class="form-actions"><button class="btn sm cancel" data-act="delReq" data-id="${r.id}">Delete order</button></div>`;
  return `<div class="alert" style="--c:var(--bad);margin:0"><p>${step===1
      ?`<b>Delete this order?</b>${open?` ${open} truck${open>1?'s':''} booked for it will be cancelled too.`:''}`
      :`<b>Are you sure?</b> This removes the order for everyone, here and in Bulk Dispatch. It can’t be undone.`}</p>
    <div class="btns"><button class="btn sm ghost" data-act="delReqNo">Keep it</button>
      <button class="btn sm cancel" data-act="delReq" data-id="${r.id}">${step===1?'Delete…':'Yes, delete it'}</button></div></div>`;
}
/* ---------- Ledger ---------- */
VIEWS.ledger={
  shell:()=>`<section class="view">
    ${can.adjust()?`<div class="panel panel-pad sec"><h2>Count or adjust a product</h2>
      <form class="form" data-form="adjust" autocomplete="off">
        <label class="field"><span>Product</span><select id="ad-bin" name="bin_id" required data-hint="ad-hint">${binOptions(null,{bins:D.allBins,blank:'Choose a product',codes:false})}</select></label>
        <div class="field"><span>Type</span><div class="seg">
          <label><input type="radio" name="mode" value="count" checked> Physical count</label>
          <label><input type="radio" name="mode" value="adjust"> Adjust ±</label></div></div>
        ${qtyField('qty','Counted volume or change')}
        <label class="field"><span>Reason</span><input id="ad-note" name="note" maxlength="200" placeholder="Monthly count, spill, mis-pull…"></label>
        <div class="form-actions full"><button class="btn primary">Save to ledger</button><span class="hint" id="ad-hint">A count sets the bin to the number you enter. An adjustment adds or subtracts it (use a minus sign to subtract).</span></div>
      </form></div>`:''}
    <div class="sec"><div class="sec-head"><h2>Ledger</h2>
      <label class="field" style="min-width:220px"><select id="lg-filter" data-act-change="ledgerBin"><option value="">All products</option>${[...new Set(D.allBins.filter(b=>b.product_id).map(b=>b.product_id))].map(id=>`<option value="${id}" ${UI.ledgerBin===id?'selected':''}>${esc(prodName(id))}</option>`).join('')}</select></label></div>
      <div class="rows" data-dyn="lList"></div></div>
  </section>`,
  dyn:{
    lList(){
      const pid=m=>m.product_id||D.bin[m.bin_id]?.product_id;
      const list=S.movements.filter(m=>!UI.ledgerBin||pid(m)===UI.ledgerBin).slice(0,250);   // filter is by product
      if(!list.length) return `<div class="empty">No movements yet.</div>`;
      const K={shopify:['Shopify','c-info'],internal:['Internal','c-acc'],backfill:['Backfill','c-ok'],adjustment:['Adjust','c-warn'],count:['Count','c-mute'],intake:['Debris in','c-ok'],grind:['Grind','c-acc'],removal:['Removal','c-warn']};
      return list.map(m=>{ const [l,c]=K[m.kind]||[m.kind,'c-mute'];
        return `<div class="row"><span class="chip ${c}">${l}</span>
          <div class="main"><span class="t">${esc(prodName(pid(m)))}</span><span class="m">${esc(m.note||'')}${m.created_by_name?' · '+esc(m.created_by_name):''}</span></div>
          <span class="vol" style="color:var(--${m.qty_yd<0?'bad':'ok'})">${signed(Number(m.qty_yd))} yd³</span>
          <span class="date">${esc(fmtDate(m.occurred_on||m.created_at.slice(0,10)))}</span></div>`; }).join('');
    },
  },
};

/* ---------- Setup ---------- */
VIEWS.setup={
  shell:()=>{
    const eb=UI.editBin?S.bins.find(b=>b.id===UI.editBin):null;
    const ep=UI.editProduct?S.products.find(p=>p.id===UI.editProduct):null;
    return `<section class="view">
    <div class="split" style="grid-template-columns:minmax(0,1fr) minmax(0,1fr)">
      <div class="panel panel-pad sec"><h2>${eb?'Edit bin '+esc(eb.code):'Add a bin'}</h2>
        <form class="form" data-form="bin" data-id="${eb?.id||''}" autocomplete="off">
          <label class="field"><span>Bin code</span><input id="bn-code" name="code" required maxlength="12" value="${esc(eb?.code||'')}" placeholder="B-07"></label>
          <label class="field"><span>Product</span><select id="bn-prod" name="product_id"><option value="">Empty / unassigned</option>${S.products.map(p=>`<option value="${p.id}" ${eb?.product_id===p.id?'selected':''}>${esc(p.name)}</option>`).join('')}</select></label>
          <label class="field"><span>Capacity yd³</span><input id="bn-cap" name="capacity_yd" type="number" step="0.5" min="0" required value="${esc(eb?.capacity_yd??'')}"></label>
          <label class="field"><span>Reorder at yd³</span><input id="bn-re" name="reorder_yd" type="number" step="0.5" min="0" required value="${esc(eb?.reorder_yd??'')}"></label>
          <label class="field"><span>Sort order</span><input id="bn-sort" name="sort" type="number" step="1" value="${esc(eb?.sort??S.bins.length)}"></label>
          <label class="field"><span>Map column (1–8)</span><input id="bn-mx" name="map_x" type="number" min="1" max="12" step="1" value="${esc(eb?.map_x??'')}"></label>
          <label class="field"><span>Map row</span><input id="bn-my" name="map_y" type="number" min="1" step="1" value="${esc(eb?.map_y??'')}"></label>
          <label class="field"><span>Map height (rows)</span><input id="bn-mh" name="map_h" type="number" min="1" step="1" value="${esc(eb?.map_h??3)}"></label>
          ${eb?.site==='debris'?`<label class="field"><span>Show amounts in</span><select name="display_unit"><option value="yd3">yd³</option><option value="units" ${inUnits(eb)?'selected':''}>units (${fmtN(ydu())} yd³)</option></select></label>
          <label class="field"><span><input type="checkbox" name="no_capacity" ${eb.no_capacity?'checked':''}> No capacity (just track the volume)</span></label>
          <label class="field"><span><input type="checkbox" name="hide_volume" ${eb.hide_volume?'checked':''}> Don't show the volume on the map</span></label>
          <label class="field"><span>Alert when over (in that unit; blank = off)</span><input name="alert_over" type="number" min="0" step="0.5" value="${Number(eb.alert_over_yd)>0?esc(r1(bQty(eb,eb.alert_over_yd))):''}"></label>`:''}
          <label class="field"><span><input type="checkbox" name="active" ${eb?.active===false?'':'checked'}> Active</span></label>
          <div class="form-actions full"><button class="btn primary">${eb?'Save bin':'Add bin'}</button>${eb?'<button type="button" class="btn ghost" data-act="editBin" data-id="">Cancel</button>':''}</div>
        </form></div>
      <div class="panel panel-pad sec"><h2>${ep?'Edit product':'Add a product'}</h2>
        <form class="form" data-form="product" data-id="${ep?.id||''}" autocomplete="off">
          <label class="field"><span>Name</span><input id="pr-name" name="name" required maxlength="80" value="${esc(ep?.name||'')}"></label>
          <label class="field"><span>SKU</span><input id="pr-sku" name="sku" maxlength="40" value="${esc(ep?.sku||'')}"></label>
          <label class="field full"><span>Shopify product title(s)</span><input id="pr-titles" name="shopify_titles" maxlength="2000" value="${esc((ep?.shopify_titles||[]).join(', '))}" placeholder="e.g. Premium Hemlock — separate several with commas"></label>
          <label class="field"><span>Hauled by</span><select name="hauled_by"><option value="">Not set (record deliveries)</option>${Object.entries(HAULED_BY).map(([k,l])=>`<option value="${k}" ${ep?.hauled_by===k?'selected':''}>${esc(l)}</option>`).join('')}</select></label>
          <label class="field"><span>Supplier / hauler (external)</span><input name="supplier" maxlength="80" value="${esc(ep?.supplier||'')}"></label>
          <label class="field"><span>Order size 1 · Truck ${esc(trucks()[0]?.no||'1')} (yd³, blank = truck load)</span><input name="order_size_1_yd" type="number" min="0.25" step="0.25" value="${esc(ep?.order_size_1_yd??'')}"></label>
          <label class="field"><span>Order size 2 · Truck ${esc(trucks()[1]?.no||'2')} (yd³, blank = truck load)</span><input name="order_size_2_yd" type="number" min="0.25" step="0.25" value="${esc(ep?.order_size_2_yd??'')}"></label>
          <label class="field"><span>Haul group (truck capacity)</span><select id="pr-hg" name="haul_group"><option value="">None</option>${Object.entries(HAUL_GROUPS).map(([k,l])=>`<option value="${k}" ${ep?.haul_group===k?'selected':''}>${esc(l)}</option>`).join('')}</select></label>
          <label class="field full"><span>Only when the Shopify variant includes</span><input id="pr-var" name="shopify_variant_match" maxlength="40" value="${esc(ep?.shopify_variant_match||'')}" placeholder="Leave blank, or e.g. Red when one Shopify product feeds two bins"></label>
          <label class="field full"><span>Shopify product ID</span><input id="pr-shop" name="shopify_product_id" inputmode="numeric" value="${esc(ep?.shopify_product_id||'')}" placeholder="Filled in automatically by the first order"></label>
          <div class="form-actions full"><button class="btn primary">${ep?'Save product':'Add product'}</button>${ep?'<button type="button" class="btn ghost" data-act="editProduct" data-id="">Cancel</button>':''}</div>
        </form></div>
    </div>
    <div class="sec"><h2>Bins</h2><div class="tbl-wrap"><table><thead><tr><th>Bin</th><th>Product</th><th style="text-align:right">On hand</th><th style="text-align:right">Capacity</th><th style="text-align:right">Reorder</th><th>Map spot</th><th>Status</th><th></th></tr></thead><tbody>
      ${S.bins.slice().sort((a,b)=>(a.sort-b.sort)||a.code.localeCompare(b.code)).map(b=>`<tr><td><b>${esc(b.code)}</b></td><td>${esc(prodName(b.product_id))}</td><td class="n">${fmtN(S.onHand[b.id]||0)}</td><td class="n">${fmtN(b.capacity_yd)}</td><td class="n">${fmtN(b.reorder_yd)}</td><td class="muted">${b.map_x&&b.map_y?'Col '+b.map_x+' · Row '+b.map_y:'—'}</td><td>${b.active===false?'<span class="chip c-mute">Inactive</span>':'<span class="chip c-ok">Active</span>'}</td><td><button class="btn sm" data-act="editBin" data-id="${b.id}">Edit</button></td></tr>`).join('')||'<tr><td colspan="8" class="muted">No bins yet.</td></tr>'}
    </tbody></table></div></div>
    <div class="sec"><h2>Products</h2><div class="tbl-wrap"><table><thead><tr><th>Product</th><th>Haul group</th><th>Shopify title</th><th>Shopify ID</th><th>Bins</th><th></th></tr></thead><tbody>
      ${S.products.map(p=>`<tr><td><b>${esc(p.name)}</b><br><span class="muted" style="font-size:.78rem">${p.hauled_by?esc(HAULED_BY[p.hauled_by])+(p.supplier?' · '+esc(p.supplier):''):'Hauled by: not set'}</span></td><td class="muted">${esc(HAUL_GROUPS[p.haul_group]||'—')}</td><td>${(p.shopify_titles||[]).length?esc(p.shopify_titles.join(', '))+(p.shopify_variant_match?' <span class="muted">· variant “'+esc(p.shopify_variant_match)+'”</span>':''):'<span class="chip c-warn">Not linked</span>'}</td><td class="num muted">${p.shopify_product_id?esc(p.shopify_product_id):'—'}</td><td>${S.bins.filter(b=>b.product_id===p.id).map(b=>esc(b.code)).join(', ')||'—'}</td><td><button class="btn sm" data-act="editProduct" data-id="${p.id}">Edit</button></td></tr>`).join('')}
    </tbody></table></div></div>
    <div class="sec"><h2>Bulk trucks</h2>
      <p class="muted" style="margin:0;font-size:.85rem">Units per load (1 unit = ${fmtN(ydu())} yd³). Leave a cell blank if the truck doesn't haul that product. These fill in the volume when Kevin schedules a haul.</p>
      <form data-form="trucks" autocomplete="off"><div class="tbl-wrap"><table class="truck-tbl"><thead><tr><th>Truck</th>${Object.values(HAUL_GROUPS).map(l=>`<th colspan="2">${esc(l)}</th>`).join('')}</tr>
        <tr><th></th>${Object.keys(HAUL_GROUPS).map(()=>'<th>Dry</th><th>Wet</th>').join('')}</tr></thead><tbody>
        ${trucks().map(t=>`<tr><td><b>${esc(t.no)}</b></td>${Object.keys(HAUL_GROUPS).map(g=>['dry','wet'].map(c=>{ const v=t.cap?.[g]?.[c]; return `<td><input name="${esc(t.no)}|${g}|${c}" type="number" step="0.25" min="0" value="${v?Math.round(v/ydu()*100)/100:''}" aria-label="Truck ${esc(t.no)} ${esc(HAUL_GROUPS[g])} ${c}"></td>`; }).join('')).join('')}</tr>`).join('')}
      </tbody></table></div>
      <div class="form-actions" style="margin-top:10px"><label class="field" style="max-width:160px"><span>Add a truck #</span><input name="new_truck" inputmode="numeric" maxlength="20"></label><button class="btn primary">Save trucks</button></div></form></div>
    <div class="sec"><h2>Skipped Shopify items</h2>
      <p class="muted" style="margin:0;font-size:.85rem">Orders for these never draw from the yard (fees, bags, seed). Remove one to have its orders held for review instead.</p>
      <div class="filters">${(S.settings.shopify_ignore_titles||[]).map(t=>`<button data-act="unignore" data-t="${esc(t)}" title="Stop skipping">${esc(t)} ✕</button>`).join('')||'<span class="muted">None</span>'}</div></div>
    <div class="split" style="grid-template-columns:minmax(0,1fr) minmax(0,1fr)">
      <div class="panel panel-pad sec"><h2>Units</h2>
        <form class="form" data-form="units"><label class="field"><span>Cubic yards per unit</span><input id="un-yd" name="yd" type="number" step="0.1" min="0.1" value="${ydu()}"></label>
        <label class="field"><span>Tote sizes, yd³ (comma-separated)</span><input id="un-totes" name="totes" value="${esc(toteSizes().join(', '))}"></label>
        <div class="form-actions"><button class="btn primary">Save</button></div></form></div>
      <div class="panel panel-pad sec"><h2>Connection</h2>
        <p class="muted" style="margin:0">${A.mode==='live'?'Connected to Supabase. Changes sync to everyone in real time.':'Running on demo data saved in this browser only. The live database connection is set when the site is deployed.'}</p>
        <!-- Security: the database URL/key are set at deploy time (config.js from environment
             variables). There is deliberately no in-app field to change them, so a page visitor
             cannot point the app at a different backend. -->
        <div class="form-actions">
            ${A.mode==='demo'?confirmBtn('resetDemo','Reset demo data','',''):''}</div>
      </div>
    </div></section>`;
  },
  dyn:{},
};

/* =============================================================
   Render
   ============================================================= */
function header(){
  const tabs=tabsFor();
  const pullBadge=D.unmapped.length;
  const kevinBadge=S.backfills.filter(r=>r.method==='bulk'&&r.status==='requested').length;
  const confirmBadge=0;   // deliveries are confirmed in Bulk Dispatch
  const badge=t=> t==='pulls'&&pullBadge&&can.pull()?`<span class="badge">${pullBadge}</span>`
    : t==='backfill'&&has('hauling')&&kevinBadge?`<span class="badge">${kevinBadge}</span>`
    : t==='backfill'&&can.confirmDelivery()&&confirmBadge?`<span class="badge" title="Deliveries to confirm">${confirmBadge}</span>`
    : t==='debris'&&(debrisAlerts().length||(can.debris()&&debrisDue()))?`<span class="badge" title="Piles over their alert level, removals due">${debrisAlerts().length+(can.debris()?debrisDue():0)}</span>`:'';
  const who = A.mode==='demo'
    ? `<label class="who"><span>Viewing as</span><select id="demo-user" data-act-change="demoUser">${DEMO_USERS.map(u=>`<option value="${u.id}" ${u.name===S.me.name?'selected':''}>${esc(u.name)} · ${ROLES[u.role].label}</option>`).join('')}</select></label>`
    : `<span class="who">${esc(S.me.name)} · ${esc((ROLES[role()]||ROLES.viewer).label)} <button class="btn sm ghost" style="color:inherit" data-act="changePw">Change password</button><button class="btn sm ghost" style="color:inherit" data-act="signOut">Sign out</button></span>`;
  return `<header class="top"><div class="wrap">
      <div class="brand"><h1>Retail Yard</h1><span>Rexius · retail bins · yard debris · hauling</span></div>
      <span class="mode">${A.mode==='demo'?'Demo':'Live'}</span>${who}
    </div><div class="wrap"><nav class="tabs" role="tablist">${tabs.map(t=>`<button role="tab" aria-selected="${UI.tab===t}" data-act="tab" data-tab="${t}">${TAB_LABELS[t]}${badge(t)}</button>`).join('')}</nav></div></header>
    ${A.mode==='demo'?`<div class="demo-note"><div class="wrap"><b>Demo mode.</b>${window.__offlineNote?'<span>Couldn\'t reach the live Supabase database from here, so this is showing example data.</span>':''}<span>Bins, products and orders here are examples, not live yard figures. Switch people in the top bar to see each role.</span></div></div>`:''}`;
}
function render(){
  if(!tabsFor().includes(UI.tab)) UI.tab=tabsFor()[0];
  $('#app').innerHTML=header()+`<main class="wrap" id="main">${VIEWS[UI.tab].shell()}</main>`;
  renderDyn(true);
}
let dynPending=false;
function renderDyn(force){
  const main=$('#main'); if(!main) return;
  const ae=document.activeElement;
  if(!force && ae && ae.closest('[data-dyn]') && /INPUT|SELECT|TEXTAREA/.test(ae.tagName)){ dynPending=true; return; }
  dynPending=false;
  const v=VIEWS[UI.tab];
  main.querySelectorAll('[data-dyn]').forEach(el=>{ const fn=v.dyn[el.dataset.dyn]; if(fn) el.innerHTML=fn(); });
  document.querySelectorAll('[data-hint]').forEach(updateHint);
}
document.addEventListener('click',e=>{ if(e.target&&e.target.id==='bin-modal') closeBinModal(); });   // click outside the pop-up closes it
(()=>{ try{ const mq=window.matchMedia('(max-width: 720px)'); const h=()=>{ if(S&&(UI.tab==='yard'||UI.tab==='debris')) renderDyn(true); }; mq.addEventListener?mq.addEventListener('change',h):mq.addListener(h); }catch{} })();
document.addEventListener('keydown',e=>{ if(e.key==='Escape'&&UI.selBin) closeBinModal(); });
document.addEventListener('focusout',()=>setTimeout(()=>{ if(dynPending) renderDyn(); },50));

/* ---------- Bin pop-up ----------
   view  → bin level, scheduled hauls, recent activity, Take out / Order buttons
   draw  → take-out form for this bin
   order → order form for this bin
   Lives outside #main so data refreshes don't wipe a half-filled form. */
function binModalHTML(){
  const b=D.bin[UI.selBin]; if(!b) return '';
  const head=(title,sub)=>`<div class="bm-head"><div><div class="bm-title">${esc(title)}</div><div class="bm-sub">${esc(sub)}</div></div>
    <button class="btn sm ghost bm-close" data-act="selBin" data-id="" aria-label="Close">✕</button></div>`;
  const name=prodName(b.product_id);
  if(b.site==='debris'&&UI.binMode!=='count') return debrisModalHTML(b,head,name);
  if(UI.binMode==='draw') return head('Take out product', `${name} · Bin ${b.code}`)+`
    <button class="btn sm ghost bm-back" data-act="binMode" data-v="view">← Back to bin</button>
    <form class="form" data-form="internal" data-modal="1" autocomplete="off">${drawFormFields(b)}
      <div class="form-actions full"><button class="btn take">Take out product</button><span class="hint" id="io-hint"></span></div></form>`;
  if(UI.binMode==='order'){
    const s=D.stats[b.id]; const fill=Math.max(0, r1((Number(b.capacity_yd)||0)-s.proj))||'';
    return head('Order product', `${name} · Bin ${b.code}`)+`
    <button class="btn sm ghost bm-back" data-act="binMode" data-v="view">← Back to bin</button>
    <form class="form" data-form="request" data-modal="1" autocomplete="off">${orderFormFields(b,fill)}
      <div class="form-actions full"><button class="btn order">Send order</button><span class="hint" id="rq-hint"></span></div></form>`;
  }
  if(UI.binMode==='receive'){
    return head('Record Slinger delivery', `${name} · Bin ${b.code}`)+`
    <button class="btn sm ghost bm-back" data-act="binMode" data-v="view">← Back to bin</button>
    <p class="muted" style="margin:0;font-size:.85rem">Record what was dropped off and it's added to this bin.</p>
    <form class="form" data-form="receipt" data-modal="1" autocomplete="off">${receiveFields(b)}
      <div class="form-actions full"><button class="btn slinger">Add to bin</button></div></form>`;
  }
  if(UI.binMode==='count'){
    const s=D.stats[b.id];
    return head('Count bin', `${name} · Bin ${b.code}`)+`
    <button class="btn sm ghost bm-back" data-act="binMode" data-v="view">← Back to bin</button>
    <p class="muted" style="margin:0">The tracker shows <b class="num">${fmtYd(s.onHand)}</b> (${fmtUnits(s.onHand)}). Enter what's actually in the bin; the difference is logged in the Ledger.</p>
    <form class="form" data-form="binCount" data-id="${b.id}" autocomplete="off">
      ${qtyField('qty','Counted volume')}
      <label class="field full"><span>Note (optional)</span><input name="note" maxlength="200" placeholder="Weekly count, spill, mis-pull…"></label>
      <div class="form-actions full"><button class="btn primary">Save count</button></div></form>`;
  }
  const hauls=D.openHauls.filter(h=>h.bin_id===b.id).sort((x,y)=>(x.haul_on||'').localeCompare(y.haul_on||''));
  const recent=S.movements.filter(m=>m.bin_id===b.id).slice(0,5);
  const tl=rows=>`<div class="timeline">${rows.join('')}</div>`;
  return head(name, `Bin ${b.code}`)+`
    ${binCard(b)}
    ${b.product_id&&(can.order()||can.request()||can.receive()||can.adjust())?`<div class="bm-actions">
      ${can.order()?'<button class="btn take" data-act="binMode" data-v="draw">Take out product</button>':''}
      ${can.request()?`<button class="btn order" data-act="binMode" data-v="order" ${isBulk(b.product_id)?'':'disabled'}>Order product</button>`:''}
      ${can.receive()?'<button class="btn slinger" data-act="binMode" data-v="receive">Record Slinger delivery</button>':''}
      ${can.adjust()?'<button class="btn" data-act="binMode" data-v="count">Count bin</button>':''}</div>
      ${can.request()&&!isBulk(b.product_id)?`<div class="muted" style="font-size:.8rem">${esc(name)} isn't on Kevin's order list, so it can't be ordered here. To add it, set “Hauled by” to Bulk · Kevin for the product in Setup.</div>`:''}`:''}
    ${hauls.length?`<div class="muted" style="font:500 .7rem var(--f-mono);text-transform:uppercase;letter-spacing:.08em">Coming in</div>
      ${tl(hauls.map(h=>`<div class="tl"><span class="d">${esc(fmtDate(h.haul_on))}</span><span>Truck ${esc(h.truck_no)} (${esc(h.status.replace('_',' '))})</span><span class="q num pos">${signed(Number(h.volume_yd))}</span></div>`))}`:''}
    ${recent.length?`<div class="muted" style="font:500 .7rem var(--f-mono);text-transform:uppercase;letter-spacing:.08em">Recent activity</div>
      ${tl(recent.map(m=>`<div class="tl"><span class="d">${esc(fmtDate(m.occurred_on||m.created_at.slice(0,10)))}</span><span>${esc(m.note||m.kind)}</span><span class="q num ${m.qty_yd<0?'neg':'pos'}">${signed(Number(m.qty_yd))}</span></div>`))}`:''}
    ${can.binCapacity()?`<form class="cap-form" data-form="binCap" data-id="${b.id}" autocomplete="off">
      <label class="field"><span>Bin capacity</span><div class="qty"><input id="cap-${b.id}" name="capacity" type="number" min="1" step="0.5" inputmode="decimal" value="${esc(b.capacity_yd)}" required><span class="cap-unit">yd³</span></div></label>
      <button class="btn sm">Save capacity</button></form>`:''}
`;
}
function debrisModalHTML(b,head,name){
  const back=`<button class="btn sm ghost bm-back" data-act="binMode" data-v="view">← Back to pile</button>`;
  if(DEBRIS_FORMS[UI.binMode]&&can.debris()){
    const [title,cls,btn]=DEBRIS_FORMS[UI.binMode];
    return head(title,`${name} · Pile ${b.code}`)+back+`<form class="form" data-form="debris" data-kind="${UI.binMode}" data-modal="1" autocomplete="off">${debrisFields(UI.binMode,b)}
      <div class="form-actions full"><button class="btn ${cls}">${esc(btn)}</button></div></form>`;
  }
  const sched=S.debris.filter(e=>e.bin_id===b.id&&e.kind==='removal'&&e.status==='scheduled').sort((x,y)=>x.happened_on.localeCompare(y.happened_on));
  const recent=S.movements.filter(m=>m.bin_id===b.id).slice(0,5);
  const label=t=>`<div class="muted" style="font:500 .7rem var(--f-mono);text-transform:uppercase;letter-spacing:.08em">${t}</div>`;
  return head(name,`Yard Debris · Pile ${b.code}`)+`
    ${debrisCard(b)}
    ${photoSection(b)}
    ${can.debris()||can.adjust()?`<div class="bm-actions">
      ${can.debris()&&b.debris_role!=='ground'?'<button class="btn order" data-act="binMode" data-v="intake">Add debris</button>':''}
      ${can.debris()&&b.debris_role==='grind'?'<button class="btn red" data-act="binMode" data-v="grind">Record grind</button>':''}
      ${can.adjust()?'<button class="btn" data-act="binMode" data-v="count">Count pile</button>':''}</div>`:''}
    ${recent.length?label('Recent activity')+`<div class="timeline">${recent.map(m=>`<div class="tl"><span class="d">${esc(fmtDate(m.occurred_on||m.created_at.slice(0,10)))}</span><span>${esc(m.note||m.kind)}</span><span class="q num ${m.qty_yd<0?'neg':'pos'}">${signed(bQty(b,m.qty_yd))}</span></div>`).join('')}</div>`:''}
    ${can.binCapacity()&&hasCap(b)?`<form class="cap-form" data-form="binCap" data-id="${b.id}" data-unit="${inUnits(b)?'unit':'yd'}" autocomplete="off">
      <label class="field"><span>Pile capacity</span><div class="qty"><input id="cap-${b.id}" name="capacity" type="number" min="1" step="0.5" inputmode="decimal" value="${esc(r1(bQty(b,b.capacity_yd)))}" required><span class="cap-unit">${bUnit(b)}</span></div></label>
      <button class="btn sm">Save capacity</button></form>`:''}`;
}
function renderBinModal(){
  let m=$('#bin-modal');
  if(!m){ m=document.createElement('div'); m.id='bin-modal'; m.hidden=true; document.body.appendChild(m); }
  const open=!!(UI.selBin&&D&&D.bin[UI.selBin]&&(UI.tab==='yard'||UI.tab==='debris'));
  if(!open&&UI.selBin){ UI.selBin=null; }
  m.hidden=!open; document.body.classList.toggle('modal-open',open);
  if(!open){ m.innerHTML=''; return; }
  m.innerHTML=`<div class="bm-panel" role="dialog" aria-modal="true" aria-label="Bin ${esc(D.bin[UI.selBin].code)}">${binModalHTML()}</div>`;
  m.querySelectorAll('[data-hint]').forEach(updateHint);
  if(UI.binMode==='draw') $('#io-cust')?.focus();
  else if(UI.binMode==='order'||UI.binMode==='count'||UI.binMode==='receive') $('#qty-'+UI.tab)?.focus();
  else if(DEBRIS_FORMS[UI.binMode]) $('#bin-modal [name=qty]')?.focus();
}
function closeBinModal(){ UI.selBin=null; UI.binMode='view'; renderBinModal(); renderDyn(true); }

let reloading=null, reloadAgain=false;
async function reload(opts={}){
  // One load at a time; if another change arrives mid-load, load once more after.
  if(reloading){ reloadAgain=true; return reloading; }
  reloading=doReload(opts).finally(()=>{ reloading=null; if(reloadAgain){ reloadAgain=false; reload(); } });
  return reloading;
}
async function doReload({shell=false}={}){
  S=await A.load(); derive();
  if(shell) render(); else { const nav=$('.top'); if(nav) nav.outerHTML=header().split('</header>')[0]+'</header>'; renderDyn(); }
  if(UI.selBin&&UI.binMode==='view') renderBinModal();   // forms in the pop-up are left alone
}
function updateHint(sel){
  const out=$('#'+sel.dataset.hint); if(!out) return;
  const s=D.stats[sel.dataset.hintBin||(sel.dataset.hintProduct?D.defaultBin(sel.value):sel.value)];
  if(!s){ out.textContent=''; out.classList.remove('warn'); return; }
  out.textContent=`${fmtYd(s.onHand)} on hand${s.inc?' · '+fmtN(s.inc)+' yd³ incoming':''}`;
  out.classList.toggle('warn', s.avail<=0);
}

/* =============================================================
   Actions
   ============================================================= */
async function run(fn, ok){
  try{ await fn(); if(ok) toast(ok); await reload(); return true; }
  catch(e){ console.error(e); toast(friendlyError(e), true); await reload().catch(()=>{}); return false; }
}
const ACT={
  // Opens the camera / photo library straight from the map tile.
  photoPick(d){
    const b=D.bin[d.id]; if(!b) return;
    const i=document.createElement('input'); i.type='file'; i.accept='image/*'; i.hidden=true;
    i.onchange=()=>{ const f=i.files?.[0]; i.remove(); if(f) uploadPilePhoto(f,b); };
    document.body.appendChild(i); i.click();
  },
  tab(d){ UI.selBin=null; renderBinModal(); UI.orderForm=null; UI.tab=d.tab; store.set('ryt-tab',UI.tab); UI.prefillBin=null; UI.prefillQty=null; render(); try{ window.scrollTo({top:0}); }catch{} },
  pullFilter(d){ UI.pullFilter=d.v; renderDyn(true); },
  yardView(d){ UI.yardView=d.v; store.set('ryt-yardview',d.v); renderDyn(true); },
  selBin(d){ if(!d.id) return closeBinModal(); UI.selBin=d.id; UI.binMode='view'; renderBinModal(); renderDyn(true); },
  binMode(d){ UI.binMode=d.v; renderBinModal(); },
  countBin(d){ UI.selBin=null; renderBinModal(); UI.tab='ledger'; render(); const sel=$('#ad-bin'); if(sel){ sel.value=d.id; updateHint(sel); $('#qty-ledger')?.focus(); } },
  bfFilter(d){ UI.bfFilter=d.v; renderDyn(true); },
  haulFilter(d){ UI.haulFilter=d.v; renderDyn(true); },
  quickReq(d){
    // From the yard ("Needs attention" list): open the order form in the bin pop-up instead of leaving the map.
    const mode=isBulk(D.bin[d.bin]?.product_id)?'order':'receive';
    if(UI.tab==='yard'&&D.bin[d.bin]){ UI.selBin=d.bin; UI.binMode=mode; renderBinModal(); renderDyn(true); return; }
    if(mode==='receive'){ UI.selBin=d.bin; UI.binMode='receive'; UI.tab='yard'; render(); renderBinModal(); return; }
    const b=D.bin[d.bin], s=D.stats[d.bin];
    UI.prefillBin=d.bin; UI.orderForm='order';
    UI.tab='backfill'; render(); UI.prefillBin=null;
    $('#rq-notes')?.focus();
  },
  drawFor(d){
    UI.tab='pulls'; store.set('ryt-tab',UI.tab); render(); try{ window.scrollTo({top:0}); }catch{}
    const b=d.bin&&D.bin[d.bin], sel=$('#io-prod');
    if(b&&sel){ sel.value=b.product_id; updateHint(sel); $('#qty-pulls')?.focus(); } else $('#io-cust')?.focus();
  },
  orderFor(){ UI.tab='backfill'; store.set('ryt-tab',UI.tab); UI.prefillBin=null; UI.orderForm='order'; render(); $('#rq-bin')?.focus(); try{ window.scrollTo({top:0}); }catch{} },
  receiveFor(){ UI.tab='backfill'; store.set('ryt-tab',UI.tab); UI.orderForm='receive'; render(); $('[data-form="receipt"] select')?.focus(); try{ window.scrollTo({top:0}); }catch{} },
  // The two buttons at the top of Order Product: open one form, or close it with a second tap.
  orderForm(d){ UI.orderForm=d.v&&UI.orderForm!==d.v?d.v:null; render(); if(UI.orderForm) $(UI.orderForm==='order'?'#rq-bin':'[data-form="receipt"] select')?.focus(); },
  logFilter(d){ UI.logFilter=d.v; renderDyn(true); },
  scheduleReq(d){ UI.tab='backfill'; UI.bfFilter='bulk'; UI.openHaulFor=d.id; render(); },
  haulOpen(d){ UI.openHaulFor=d.id; renderDyn(true); const sel=$('[data-form="haul"] [name=truck_sel]'); if(sel){ CHANGE.haulCalc(sel); sel.focus(); } },
  haulClose(){ UI.openHaulFor=null; renderDyn(true); },
  pull(d){ run(()=>A.update(d.src==='shopify'?'shopify_order_lines':'internal_orders',d.id,{status:'pulled'}),'Marked pulled. Bin updated.'); },
  unpull(d){ run(()=>A.update(d.src==='shopify'?'shopify_order_lines':'internal_orders',d.id,{status:d.src==='shopify'?'pending':'open'}),'Pull reversed. Volume returned to the bin.'); },
  reverseShop(d){ run(()=>A.update('shopify_order_lines',d.id,{status:'ignored'}),'Draw reversed. Volume returned to the bin.'); },
  simShop(){
    const opts=D.activeBins.filter(b=>b.product_id&&(D.product[b.product_id]?.shopify_titles||[]).length&&D.defaultBin(b.product_id)===b.id);
    if(!opts.length){ toast('Add a Shopify title to a product in Setup first.',true); return; }
    const b=opts[Math.floor(Math.random()*opts.length)], p=D.product[b.product_id], v=['0.5','1','1','7.5'][Math.floor(Math.random()*4)], qn=v==='1'?1+Math.floor(Math.random()*5):1, yd=r1(Number(v)*qn);
    const n='#R'+(4830+S.shopifyLines.length);
    run(()=>A.insert('shopify_order_lines',{order_name:n,customer_name:'Demo customer',ordered_at:nowISO(),shopify_product_id:p.shopify_product_id,product_id:p.id,title:p.shopify_titles[0],variant_title:p.shopify_variant_match?p.shopify_variant_match+' / '+v:v,quantity:qn,yd_each:Number(v),qty_yd:yd,bin_id:null,status:'pulled'}),
      `Shopify ${n}: ${fmtYd(yd)} ${p.shopify_titles[0]}${p.shopify_variant_match?' ('+p.shopify_variant_match+')':''} drawn from ${b.code}.`);
  },
  undoIO(d){ run(()=>A.update('internal_orders',d.id,{status:'cancelled'}),'Order undone. Volume returned to the bin.'); },
  cancelReq(d){ run(()=>A.update('backfill_requests',d.id,{status:'cancelled'}),'Request cancelled.'); },
  delReq(d){
    const cur=UI.delReq&&UI.delReq.id===d.id?UI.delReq.step:0;
    if(cur<2){ UI.delReq={id:d.id,step:cur+1}; render(); return; }
    UI.delReq=null;
    run(()=>A.deleteRequest(d.id),'Order deleted. Any trucks booked for it were cancelled.');
  },
  delReqNo(){ UI.delReq=null; render(); },
  enoughReq(d){ run(()=>A.update('backfill_requests',d.id,{goal:'load'}),'Fill stopped. The order closes once the trucks already booked are confirmed.'); },
  haulStatus(d){ run(()=>A.update('hauls',d.id,{status:d.v}), d.v==='delivered'?'Delivery confirmed. Volume added to the bin.':'Marked en route.'); },
  haulCancel(d){ run(()=>A.update('hauls',d.id,{status:'cancelled'}),'Haul cancelled.'); },
  debrisHaul(d){ UI.selBin=d.id; UI.binMode='removal'; renderBinModal(); },
  debrisForm(d){ UI.debrisForm=d.v||null; render(); if(UI.debrisForm) $('[data-form="debris"] select, [data-form="debris"] [name=qty]')?.focus(); },
  debrisDone(d){ run(()=>A.update('debris_events',d.id,{status:'done'}),'Removal confirmed. Volume taken off the pile.'); },
  debrisCancel(d){ run(()=>A.update('debris_events',d.id,{status:'cancelled'}),'Removal cancelled.'); },
  debrisUndo(d){ run(()=>A.update('debris_events',d.id,{status:'cancelled'}),'Undone. The piles are back to where they were.'); },
  grindEdit(d){ UI.editGrind=UI.editGrind===d.id?null:d.id; render(); if(UI.editGrind) $('[data-form="grindEdit"] [name=qty]')?.focus(); },
  orderSize(d,el){
    const f=el.closest('form'); const q=f?.querySelector('[name=qty]'), u=f?.querySelector('[name=qty_unit]'); if(!q) return;
    // Truck loads are counted in units, so the size goes in as units.
    const yd=Number(d.yd); q.step='any'; if(u){ u.value='unit'; q.value=Math.round(yd/ydu()*100)/100; } else q.value=yd;
    f.querySelectorAll('.size-btn').forEach(b=>b.classList.toggle('on',b===el));
  },
  async prioMove(d){
    if(UI.prioBusy) return;
    const list=priorityList(); const i=list.findIndex(r=>r.id===d.id); if(i<0) return;
    const [r]=list.splice(i,1);
    const j=d.v==='top'?0:d.v==='up'?Math.max(0,i-1):Math.min(list.length,i+1);
    list.splice(j,0,r);
    // Write 1..n, only where the number changed.
    const changes=list.map((x,k)=>[x,k+1]).filter(([x,n])=>x.priority!==n);
    UI.prioBusy=true;
    await run(async()=>{ for(const [x,n] of changes) await A.update('backfill_requests',x.id,{priority:n}); },
      `${prodName(r.product_id)} is now #${j+1}.`);
    UI.prioBusy=false;
  },
  receiptUndo(d){ run(()=>A.update('receipts',d.id,{status:'cancelled'}),'Delivery undone. Volume taken back out of the bin.'); },
  haulUndo(d){ run(()=>A.update('hauls',d.id,{status:'scheduled'}),'Delivery undone. Volume taken back out of the bin.'); },
  mapOpen(d){ UI.mapLine=d.id; renderDyn(true); },
  mapClose(){ UI.mapLine=null; renderDyn(true); },
  ignoreLine(d){
    const line=S.shopifyLines.find(l=>l.id===d.id); const t=String(line?.title||'').trim();
    run(async()=>{
      const list=[...new Set([...(S.settings.shopify_ignore_titles||[]),t].filter(Boolean))];
      await A.setSetting('shopify_ignore_titles',list);
      const ids=S.shopifyLines.filter(x=>x.status==='unmapped'&&String(x.title).trim().toLowerCase()===t.toLowerCase()).map(x=>x.id);
      if(ids.length) await A.updateMany('shopify_order_lines',ids,{status:'ignored'});   // one request, not one per line
    },`“${t}” is now skipped. Future orders for it won't touch inventory.`);
  },
  unignore(d){ run(()=>A.setSetting('shopify_ignore_titles',(S.settings.shopify_ignore_titles||[]).filter(x=>x!==d.t)),`“${d.t}” will be held for review again.`).then(()=>render()); },
  // The edit form sits at the top of Setup, far above the tables: bring it into view, or Edit looks like it did nothing.
  editBin(d){ UI.editBin=d.id||null; render(); if(d.id) showSetupForm('bin'); },
  editProduct(d){ UI.editProduct=d.id||null; render(); if(d.id) showSetupForm('product'); },
  resetDemo(){ A.reset(); reload({shell:true}).then(()=>toast('Demo data reset.')); },
  reload(){ location.reload(); },
  async signOut(){ await A.signOut(); location.reload(); },
  changePw(){ changePasswordScreen(); },
};
function showSetupForm(k){
  const f=$(`[data-form="${k}"]`); if(!f) return; const p=f.closest('.panel')||f;
  p.classList.add('flash');
  try{ p.scrollIntoView({block:'start'}); }catch{}
  try{ f.querySelector('input,select')?.focus({preventScroll:true}); }catch{}
}
function truckOf(fd){ const v=fd.get('truck_sel'); return v==='other'?String(fd.get('truck_other')||'').trim():String(v||'').trim(); }
const CHANGE={
  // a product kept in two bins: move a booked load to the other one
  haulBin(el){ const v=el.value, id=el.dataset.id; if(!v||!id) return; run(()=>A.update('hauls',id,{bin_id:v}),'Load moved to bin '+binLabel(v)+'. Kevin’s schedule follows.'); },
  haulTouch(el){ el.dataset.touched='1'; },
  haulCalc(el){
    const f=el.closest('form'); if(!f) return;
    const sel=f.querySelector('[name=truck_sel]'), other=f.querySelector('[data-other-truck]');
    if(other){ other.hidden=sel.value!=='other'; f.querySelector('[name=truck_other]').required=sel.value==='other'; }
    const pid=f.dataset.pid||f.querySelector('[name=product_id]')?.value; const cond=f.querySelector('[name=conditions]').value;
    const loadsEl=f.querySelector('[name=loads]'), vol=f.querySelector('[name=volume]'), hint=f.querySelector('[data-truck-hint]');
    const cap=sel.value==='other'?null:truckCap(sel.value,pid,cond);
    if(el===sel||el.name==='conditions'||el.name==='product_id'){
      const rem=Number(f.dataset.remaining)||0; if(cap&&rem&&el!==loadsEl) loadsEl.value=Math.max(1,Math.ceil(rem/cap));
    }
    const n=Math.max(1,parseInt(loadsEl.value,10)||1);
    if(cap){ vol.value=r1(n*cap); delete vol.dataset.touched;
      hint.textContent=`Truck ${sel.value} carries ${fmtN(cap)} yd³ (${fmtUnits(cap)}) of ${HAUL_GROUPS[D.product[pid]?.haul_group]||'this product'} ${cond} per load · ${n} load${n>1?'s':''} = ${fmtYd(n*cap)}`;
      hint.classList.remove('warn'); }
    else { hint.textContent = !pid ? '' : sel.value==='other' ? 'Enter the volume for this truck.' : `No capacity on file for ${prodName(pid)} on Truck ${sel.value}. Enter the volume.`; hint.classList.toggle('warn',!!pid&&sel.value!=='other'); }
    CHANGE.haulRoom(f);
  },
  haulRoom(f){
    const r=f.querySelector('[data-room]'); if(!r) return;
    const room=Number(r.dataset.room), v=Number(f.querySelector('[name=volume]')?.value)||0;
    const over=v>room+0.01;
    r.classList.toggle('warn',over);
    r.textContent=`Bin has room for ${fmtN(room)} yd³ (${fmtUnits(room)}).`+(over?` This would overflow it by ${fmtN(r1(v-room))} yd³.`:'');
  },
  drawMode(){
    const f=$('[data-form="internal"]'); if(!f) return; const totes=$('#io-mode')?.value==='totes';
    f.querySelectorAll('[data-tote]').forEach(e=>e.hidden=!totes);
    const vol=f.querySelector('[data-vol]'); vol.hidden=totes; vol.style.display=totes?'none':'contents';
    f.querySelector('[name=qty]').required=!totes; $('#io-totes').required=totes;
    if(totes) $('#io-totes').focus(); CHANGE.toteCalc();
  },
  toteCalc(){
    const out=$('#io-calc'); if(!out) return; const n=parseInt($('#io-totes').value,10), size=Number($('#io-tsize').value);
    out.textContent = n>0 ? `${n} tote${n>1?'s':''} × ${fmtN(size)} yd³ = ${fmtYd(n*size)}  (${fmtUnits(n*size)})` : 'Enter how many totes';
  },
  custSel(el){ const w=$('#io-other-wrap'); if(w){ w.hidden=el.value!=='Other'; $('#io-other').required=el.value==='Other'; if(el.value==='Other') $('#io-other').focus(); } },
  demoUser(el){ A.setUser(el.value); reload({shell:true}); },
  ledgerBin(el){ UI.ledgerBin=el.value; renderDyn(true); },
  async pilePhoto(el){
    const file=el.files?.[0]; const b=D.bin[el.dataset.id]; el.value=''; if(!file||!b) return;
    await uploadPilePhoto(file,b);
  },
  orderProduct(el){ const box=el.closest('form')?.querySelector('[data-order-sizes]'); if(box) box.innerHTML=el.value?orderSizeBtns(el.value):''; },
  recvBy(el){ const f=el.closest('form'), w=f?.querySelector('[data-recv-company]'); if(!w) return; const ext=el.value==='external'; w.hidden=!ext; const i=w.querySelector('input'); i.required=ext; if(ext) i.focus(); },
  recvProduct(el){ const f=el.closest('form'), p=D.product[el.value]; if(!f||!p) return;
    const by=f.querySelector('[name=delivered_by]'); by.value=p.hauled_by==='external'?'external':'slinger'; CHANGE.recvBy(by);
    const c=f.querySelector('[name=company]'); if(c&&!c.value&&p.supplier) c.value=p.supplier; },
  debrisBinUnit(el){ const o=el.selectedOptions[0]; const u=el.closest('form')?.querySelector('[data-follows-bin]'); if(u&&o?.dataset.unit) u.value=o.dataset.unit; },
  debrisTruck(el){ const f=el.closest('form'); const o=f?.querySelector('[data-other-truck]'); if(!o) return; o.hidden=el.value!=='other'; const i=f.querySelector('[name=truck_other]'); i.required=el.value==='other'; if(el.value==='other') i.focus(); },
};
// Keyboard: Enter/Space on the "Add photo" button inside a map tile.
document.addEventListener('keydown',e=>{ const b=e.target.closest?.('.photo-btn'); if(b&&(e.key==='Enter'||e.key===' ')){ e.preventDefault(); b.click(); } });
document.addEventListener('click',e=>{
  const a=e.target.closest('[data-act]'); if(!a) return;
  if(a.tagName==='SUMMARY') return;
  if(a.dataset.confirm && !a.classList.contains('armed')){
    e.preventDefault(); a.classList.add('armed'); a.textContent='Confirm '+a.dataset.confirm.toLowerCase();
    setTimeout(()=>{ if(a.isConnected){ a.classList.remove('armed'); a.textContent=a.dataset.confirm; } },3500); return;
  }
  const fn=ACT[a.dataset.act]; if(fn){ e.preventDefault(); fn(a.dataset,a); }
});
document.addEventListener('input',e=>{ const el=e.target; if(el.dataset&&el.dataset.actInput&&CHANGE[el.dataset.actInput]) CHANGE[el.dataset.actInput](el); });
document.addEventListener('change',e=>{
  const el=e.target;
  if(el.dataset.actChange&&CHANGE[el.dataset.actChange]) CHANGE[el.dataset.actChange](el);
  if(el.dataset.hint) updateHint(el);
});

const FORM={
  async internal(fd,f){
    let cust=fd.get('customer'); if(cust==='Other'){ const o=fd.get('other').trim(); cust=o?'Other — '+o:'Other'; }
    const pid=fd.get('product_id'); const bin=fd.get('bin_id')||D.defaultBin(pid);   // pop-up: the clicked bin
    const inModal=!!f.dataset.modal;
    const totes=fd.get('mode')==='totes'; const n=parseInt(fd.get('totes'),10), size=Number(fd.get('tote_size'));
    if(totes&&!(n>0)){ toast('Enter how many totes.',true); return; }
    const yd=totes?r1(n*size):toYd(fd);
    if(!(yd>0)){ toast('Enter a volume to draw.',true); return; }
    if(!bin){ toast('That product has no bin. Add one in Setup.',true); return; }
    const toteNote=totes?`${n} × ${fmtN(size)} yd³ tote${n>1?'s':''}`:null;
    const ok=await run(()=>A.insert('internal_orders',{customer:cust,reference:toteNote,bin_id:bin,product_id:pid,tote_count:totes?n:null,tote_size_yd:totes?size:null,
      qty_yd:yd,pull_on:fd.get('pull_on')||isoDay(),status:'pulled',notes:fd.get('notes').trim()||null}),`Took out ${fmtYd(yd)} ${prodName(pid)} for ${cust}${toteNote?' ('+toteNote+')':''}.`);
    if(inModal){ if(ok){ UI.binMode='view'; renderBinModal(); } return; }   // back to the bin, showing the new level
    f.reset(); $('#io-date').value=isoDay(); $('#io-other-wrap').hidden=true; CHANGE.drawMode(); if($('#io-prod')) updateHint($('#io-prod'));
  },
  async request(fd,f){
    const bin=D.bin[fd.get('bin_id')||D.defaultBin(fd.get('product_id'))]; const m='bulk';
    const inModal=!!f.dataset.modal;
    if(!bin){ toast('That product has no bin. Add one in Setup.',true); return; }
    if(!isBulk(bin.product_id)){ toast(`${prodName(bin.product_id)} isn't hauled by Kevin, so it isn't ordered here. Record the delivery when it arrives.`,true); return; }
    const ok=await run(()=>A.insert('backfill_requests',{bin_id:bin.id,product_id:bin.product_id,qty_yd:null,goal:fd.get('goal')==='fill'?'fill':'load',method:m,status:'requested',notes:fd.get('notes').trim()||null}),
      `${prodName(bin.product_id)} added to Kevin's priority list.`);
    if(inModal){ if(ok){ UI.binMode='view'; renderBinModal(); } return; }
    if(ok){ UI.orderForm=null; render(); }
  },
  async haul(fd,f){
    const r=S.backfills.find(x=>x.id===f.dataset.req);
    UI.openHaulFor=null;
    const tr=truckOf(fd); if(!tr){ toast('Enter the truck number.',true); return; }
    await run(()=>A.insert('hauls',{request_id:r.id,method:r.method,truck_no:tr,loads:Math.max(1,parseInt(fd.get('loads'),10)||1),conditions:fd.get('conditions'),bin_id:r.bin_id,product_id:r.product_id,volume_yd:r1(fd.get('volume')),haul_on:fd.get('haul_on')||isoDay(),status:'scheduled'}),'Haul scheduled.');
  },
  async receipt(fd,f){
    const inModal=!!f.dataset.modal;
    const bin=D.bin[fd.get('bin_id')||D.defaultBin(fd.get('product_id'))];
    if(!bin){ toast('That product has no bin. Add one in Setup.',true); return; }
    const qty=toYd(fd); if(!(qty>0)){ toast('Enter the volume delivered.',true); return; }
    const by=fd.get('delivered_by'), company=String(fd.get('company')||'').trim()||null;
    if(by==='external'&&!company){ toast('Enter the company that delivered it.',true); return; }
    const day=fd.get('received_on')||isoDay(); if(dayDiff(day)>0){ toast('The delivery date can’t be in the future.',true); return; }
    const row={bin_id:bin.id,product_id:bin.product_id,qty_yd:qty,delivered_by:by,company:by==='external'?company:null,received_on:day,status:'done',notes:String(fd.get('notes')||'').trim()||null};
    const ok=await run(()=>A.insert('receipts',row),`Added ${fmtYd(qty)} of ${prodName(bin.product_id)}, delivered by ${recvWho(row)}.`);
    if(!ok) return;
    if(inModal){ UI.binMode='view'; renderBinModal(); } else { f.reset(); CHANGE.recvBy(f.querySelector('[name=delivered_by]')); }
  },
  async haulFree(fd,f){
    // A delivery that arrived (or is booked) without an order: create the order and its truck
    // together, so everything shows on the one Order Product board.
    const pid=fd.get('product_id'); const bin=D.bin[D.defaultBin(pid)];
    if(!bin){ toast('That product has no bin. Add one in Setup.',true); return; }
    const tr=truckOf(fd); if(!tr){ toast('Enter the truck number.',true); return; }
    const vol=r1(fd.get('volume')); if(!(vol>0)){ toast('Enter the volume.',true); return; }
    const day=fd.get('haul_on')||isoDay(), method=fd.get('method'), status=fd.get('status');
    const ok=await run(async()=>{
      const req=await A.insert('backfill_requests',{bin_id:bin.id,product_id:bin.product_id,qty_yd:vol,needed_by:day,method,status:'requested',notes:'Logged delivery (no order placed)'});
      await A.insert('hauls',{request_id:req.id,method,truck_no:tr,loads:Math.max(1,parseInt(fd.get('loads'),10)||1),conditions:fd.get('conditions'),bin_id:bin.id,product_id:bin.product_id,volume_yd:vol,haul_on:day,status});
    }, status==='delivered'?'Delivery logged. Volume added to the bin.':'Delivery scheduled. Confirm it when it arrives.');
    if(ok){ f.reset(); if($('#hf-date')) $('#hf-date').value=isoDay(); }
  },
  async debris(fd,f){
    const kind=f.dataset.kind, inModal=!!f.dataset.modal;
    const qty=toYd(fd,'qty'); if(!(qty>0)){ toast('Enter the volume.',true); return; }
    const b=D.bin[fd.get('bin_id')]; if(!b){ toast('Choose a pile.',true); return; }
    const row={kind,bin_id:b.id,qty_yd:qty,happened_on:fd.get('happened_on')||isoDay(),status:'done',notes:String(fd.get('notes')||'').trim()||null};
    const pn=prodName(b.product_id); let msg;
    if(kind==='intake'){ row.source=String(fd.get('source')||'').trim()||null; msg=`Added ${fmtB(b,qty)} to ${pn}.`; }
    else if(kind==='grind'){
      const tq=toYd(fd,'to_qty'); if(!(tq>0)){ toast('Enter how much ground material was made.',true); return; }
      row.to_bin_id=fd.get('to_bin_id'); row.to_qty_yd=tq;
      msg=`Ground ${fmtB(b,qty)} of ${pn} into ${fmtB(D.bin[row.to_bin_id],tq)} of ${prodName(D.bin[row.to_bin_id]?.product_id)}.`;
    } else {
      const h=truckOf(fd); if(!h){ toast('Enter the hauler.',true); return; }
      row.hauler=h; row.loads=Math.max(1,parseInt(fd.get('loads'),10)||1);
      row.status=fd.get('status')==='scheduled'?'scheduled':'done';
      msg=row.status==='done'?`Hauled away ${fmtB(b,qty)} of ${pn}.`:`Removal scheduled: ${fmtB(b,qty)} of ${pn}, ${whenDate(row.happened_on)}.`;
    }
    if(row.status==='done'&&dayDiff(row.happened_on)>0){ toast(kind==='removal'?'A haul that already happened can’t be dated in the future. Choose “Schedule” instead.':'The date can’t be in the future.',true); return; }
    const ok=await run(()=>A.insert('debris_events',row),msg);
    if(!ok) return;
    if(inModal){ UI.binMode='view'; renderBinModal(); } else { UI.debrisForm=null; render(); }
  },
  async grindEdit(fd,f){
    const id=f.dataset.id, e=S.debris.find(x=>x.id===id); if(!e) return;
    const qty=toYd(fd,'qty'), tq=toYd(fd,'to_qty');
    if(!(qty>0)){ toast('Enter how much was ground.',true); return; }
    if(!(tq>0)){ toast('Enter how much ground material was made.',true); return; }
    const day=fd.get('happened_on')||e.happened_on;
    if(dayDiff(day)>0){ toast('The date can’t be in the future.',true); return; }
    const ok=await run(()=>A.editGrind(id,{bin_id:fd.get('bin_id'),qty_yd:qty,to_qty_yd:tq,happened_on:day,notes:String(fd.get('notes')||'').trim()||null}),
      'Grind updated. Both piles have been corrected.');
    if(ok){ UI.editGrind=null; render(); }
  },
  async binCount(fd,f){
    const b=D.bin[f.dataset.id]; if(!b) return;
    const raw=String(fd.get('qty')??'').trim();
    if(raw===''){ toast('Enter the counted volume.',true); return; }
    const v=toYd(fd), cur=D.stats[b.id].onHand, delta=r1(v-cur);
    if(!(v>=0)){ toast('Counted volume can’t be negative.',true); return; }
    if(!delta){ toast(`No change. ${b.code} already reads ${fmtYd(cur)}.`); UI.binMode='view'; renderBinModal(); return; }
    const note=String(fd.get('note')||'').trim();
    const ok=await run(()=>A.insert('movements',{bin_id:b.id,product_id:b.product_id,qty_yd:delta,kind:'count',occurred_on:isoDay(),
      note:`Count: ${fmtN(v)} yd³ (was ${fmtN(cur)})`+(note?' — '+note:'')}),`${prodName(b.product_id)} (${b.code}) set to ${fmtYd(v)}.`);
    if(ok){ UI.binMode='view'; renderBinModal(); }
  },
  async binCap(fd,f){
    const b=D.bin[f.dataset.id]; const cap=r1(Number(fd.get('capacity'))*(f.dataset.unit==='unit'?ydu():1));
    if(!(cap>0)){ toast('Enter a capacity above 0.',true); return; }
    if(cap===Number(b.capacity_yd)){ toast('Capacity unchanged.'); return; }
    await run(()=>A.update('bins',b.id,{capacity_yd:cap}),`${prodName(b.product_id)} (${b.code}) capacity set to ${fmtB(b,cap)}.`);
  },
  async trucks(fd,f){
    const old=trucks(); const list=old.map(t=>({no:t.no,cap:{}}));
    const toYdKeep=(u,prev)=>{ if(!(u>0)) return null; const y=u*ydu(); return prev&&Math.abs(prev-y)<0.05?prev:Math.round(y*100)/100; };
    list.forEach((t,i)=>Object.keys(HAUL_GROUPS).forEach(g=>{ const pc=old[i].cap?.[g]||{};
      const d=toYdKeep(Number(fd.get(`${t.no}|${g}|dry`)),pc.dry), w=toYdKeep(Number(fd.get(`${t.no}|${g}|wet`)),pc.wet);
      if(d||w) t.cap[g]={dry:d,wet:w}; }));
    const add=String(fd.get('new_truck')||'').trim(); if(add&&!list.some(t=>t.no===add)) list.push({no:add,cap:{}});
    await run(()=>A.setSetting('trucks',list),'Trucks saved.'); render();
  },
  async adjust(fd,f){
    const bin=D.bin[fd.get('bin_id')]; const v=toYd(fd); const cur=D.stats[bin.id].onHand;
    const isCount=fd.get('mode')==='count';
    const delta=r1(isCount?v-cur:v);
    if(!delta){ toast('No change. The bin already reads '+fmtYd(cur)+'.'); return; }
    await run(()=>A.insert('movements',{bin_id:bin.id,product_id:bin.product_id,qty_yd:delta,kind:isCount?'count':'adjustment',occurred_on:isoDay(),
      note:(isCount?`Count: ${fmtN(v)} yd³ (was ${fmtN(cur)})`:'Adjustment')+(fd.get('note').trim()?' — '+fd.get('note').trim():'')}),
      `${bin.code} ${isCount?'set to '+fmtYd(v):'adjusted '+signed(delta)+' yd³'}.`);
    f.reset();
  },
  async mapLine(fd,f){
    const line=S.shopifyLines.find(l=>l.id===f.dataset.id); const pid=fd.get('product_id'); const ydEach=r1(fd.get('yd_each'));
    UI.mapLine=null;
    await run(async()=>{
      await A.update('shopify_order_lines',line.id,{product_id:pid,yd_each:ydEach,qty_yd:r1(ydEach*line.quantity),status:'pulled'});
      if(fd.get('link')){
        const prod=D.product[pid]; const t=cleanStr(line.title||'');
        // Only remember the title if it fits the product's limits (≤10 titles, ≤200 chars), so
        // the line is never drawn while the product update fails.
        const known=(prod.shopify_titles||[]).some(x=>x.toLowerCase()===t.toLowerCase());
        const canLearn=t&&t.length<=200&&(known||(prod.shopify_titles||[]).length<10);
        if(canLearn&&!known) await A.update('products',pid,{shopify_titles:[...(prod.shopify_titles||[]),t],...(!prod.shopify_product_id&&line.shopify_product_id?{shopify_product_id:line.shopify_product_id}:{})});
        if(t) await A.linkTitle(pid,t);   // all other held lines with this title, in one request
      }
    },(()=>{ const prod=D.product[pid]; const t=cleanStr(line.title||'');
      const ok=!fd.get('link')||(t.length<=200&&((prod?.shopify_titles||[]).some(x=>x.toLowerCase()===t.toLowerCase())||(prod?.shopify_titles||[]).length<10));
      return ok?'Linked. The order drew from inventory.':'Linked this order. Its Shopify title is too long or the product already has 10 titles, so future orders will still be held.'; })());
  },
  async bin(fd,f){
    const n=k=>{ const v=fd.get(k); return v===''||v==null?null:Number(v); };
    const id=f.dataset.id, old=id?D.bin[id]:null;
    const row={code:fd.get('code').trim(),product_id:fd.get('product_id')||null,capacity_yd:r1(fd.get('capacity_yd')),reorder_yd:r1(fd.get('reorder_yd')),sort:Number(fd.get('sort'))||0,active:!!fd.get('active'),map_x:n('map_x'),map_y:n('map_y'),map_w:old?.map_w||1,map_h:n('map_h')||3};
    if(old?.site==='debris'){
      row.display_unit=fd.get('display_unit')==='units'?'units':'yd3';
      row.no_capacity=!!fd.get('no_capacity'); row.hide_volume=!!fd.get('hide_volume');
      const a=n('alert_over'); row.alert_over_yd=a>0?r1(a*(row.display_unit==='units'?ydu():1)):null;
    }
    UI.editBin=null;
    await run(()=>id?A.update('bins',id,row):A.insert('bins',row), id?'Bin saved.':'Bin added.');
    render();
  },
  async product(fd,f){
    const shop=fd.get('shopify_product_id').trim();
    const titles=[...new Set(fd.get('shopify_titles').split(',').map(t=>t.trim()).filter(Boolean))];
    const row={name:fd.get('name').trim(),sku:fd.get('sku').trim()||null,shopify_product_id:shop?Number(shop):null,shopify_titles:titles,shopify_variant_match:fd.get('shopify_variant_match').trim()||null,haul_group:fd.get('haul_group')||null,
      hauled_by:fd.get('hauled_by')||null,supplier:String(fd.get('supplier')||'').trim()||null,
      order_size_1_yd:Number(fd.get('order_size_1_yd'))>0?Math.round(Number(fd.get('order_size_1_yd'))*100)/100:null,order_size_2_yd:Number(fd.get('order_size_2_yd'))>0?Math.round(Number(fd.get('order_size_2_yd'))*100)/100:null};
    const id=f.dataset.id; UI.editProduct=null;
    await run(()=>id?A.update('products',id,row):A.insert('products',{...row,active:true}), id?'Product saved.':'Product added.');
    render();
  },
  async units(fd){
    const sizes=[...new Set(String(fd.get('totes')).split(',').map(x=>Number(x.trim())).filter(n=>n>0))].sort((a,b)=>a-b);
    await run(async()=>{ await A.setSetting('yd_per_unit',Number(fd.get('yd'))); if(sizes.length) await A.setSetting('tote_sizes',sizes); },'Units and tote sizes saved.'); render();
  },
};
document.addEventListener('submit',e=>{
  const f=e.target; if(!f.dataset.form) return; e.preventDefault();
  const btn=f.querySelector('button:not([type="button"])'); if(btn) btn.disabled=true;
  Promise.resolve(FORM[f.dataset.form](new FormData(f),f)).finally(()=>{ if(btn&&btn.isConnected) btn.disabled=false; });
});

/* =============================================================
   Boot
   ============================================================= */
const MIN_PASSWORD=10;
function signInScreen(){
  $('#app').innerHTML=`<div class="signin panel sec">
    <h1 style="font-size:2rem;text-transform:uppercase">Retail Yard</h1>
    <p class="muted" style="margin:0">Sign in with your Rexius email and password.</p>
    <form class="form" id="si-form" style="grid-template-columns:1fr" novalidate>
      <label class="field"><span>Email</span><input id="si-email" type="email" required autocomplete="username" maxlength="254"></label>
      <label class="field"><span>Password</span><input id="si-pass" type="password" required autocomplete="current-password" maxlength="128"></label>
      <div class="form-actions"><button class="btn primary" id="si-btn">Sign in</button>
        <span class="hint" id="si-hint" aria-live="polite"></span></div>
    </form>
    <p class="muted" style="margin:0;font-size:.85rem">Forgot your password or don't have one? Ask an admin to set one for you.</p></div>`;
  /* Sign-in throttling (OWASP A07). Supabase Auth limits password attempts server-side
     (Authentication → Rate Limits). This client-side lockout just stops accidental hammering
     and explains what's happening instead of showing raw errors. */
  const MAX_TRIES=5, LOCK_MS=5*60*1000, LOCK_KEY='ryt-signin-lock';
  let tries=0;
  const hint=$('#si-hint'), btn=$('#si-btn');
  const say=(msg,warn)=>{ hint.textContent=msg; hint.classList.toggle('warn',!!warn); };
  const lockedFor=()=>{ const until=store.get(LOCK_KEY,0); return until>Date.now()?Math.ceil((until-Date.now())/60000):0; };
  const authMessage=err=>{
    const m=String(err?.message||''), st=Number(err?.status||0);
    if(st===429||/rate limit|too many/i.test(m)) return 'Too many sign-in attempts. Wait a few minutes and try again.';
    if(/invalid login|invalid credentials|invalid grant/i.test(m)) return 'Email or password is incorrect.';
    if(/not confirmed/i.test(m)) return 'This account isn’t confirmed yet. Ask an admin to confirm it.';
    return 'Sign-in failed. Try again.';
  };
  $('#si-form').addEventListener('submit',async e=>{
    e.preventDefault();
    const mins=lockedFor(); if(mins){ say(`Too many failed attempts. Try again in ${mins} minute${mins>1?'s':''}.`,true); return; }
    const email=cleanStr($('#si-email').value).toLowerCase(), pw=$('#si-pass').value;
    if(email.length>254||!/^[^\s@]+@rexius\.com$/.test(email)){ say('Use your @rexius.com email address.',true); return; }
    if(!pw||pw.length>128){ say('Enter your password.',true); return; }
    btn.disabled=true; say('Signing in…');
    try{ await A.signInPassword(email,pw); store.del(LOCK_KEY); await start(); }
    catch(err){
      console.error(err);
      if(++tries>=MAX_TRIES){ store.set(LOCK_KEY,Date.now()+LOCK_MS); say('Too many failed attempts. Try again in 5 minutes.',true); }
      else say(authMessage(err),true);
    }
    finally{ if(btn.isConnected) btn.disabled=false; }
  });
}
function changePasswordScreen(){
  $('#app').innerHTML=`<div class="signin panel sec">
    <h2>Change password</h2>
    <form class="form" id="cp-form" style="grid-template-columns:1fr" novalidate>
      <label class="field"><span>New password (at least ${MIN_PASSWORD} characters)</span><input id="cp-1" type="password" autocomplete="new-password" maxlength="128" required></label>
      <label class="field"><span>Type it again</span><input id="cp-2" type="password" autocomplete="new-password" maxlength="128" required></label>
      <div class="form-actions"><button class="btn primary" id="cp-btn">Save new password</button>
        <button type="button" class="btn ghost" data-act="reload">Cancel</button>
        <span class="hint" id="cp-hint" aria-live="polite"></span></div>
    </form></div>`;
  const hint=$('#cp-hint'); const say=(m,w)=>{ hint.textContent=m; hint.classList.toggle('warn',!!w); };
  $('#cp-form').addEventListener('submit',async e=>{
    e.preventDefault();
    const a=$('#cp-1').value, b=$('#cp-2').value;
    if(a.length<MIN_PASSWORD) return say(`Use at least ${MIN_PASSWORD} characters.`,true);
    if(a.length>128) return say('That password is too long.',true);
    if(a!==b) return say('The two passwords don’t match.',true);
    $('#cp-btn').disabled=true;
    try{ await A.changePassword(a); toast('Password changed.'); await start(); }
    catch(err){ console.error(err); say(/same|different/i.test(String(err?.message))?'Choose a password you haven’t used here before.':/weak|short|characters/i.test(String(err?.message))?'That password is too weak. Make it longer.':'Couldn’t change the password. Try again.',true); $('#cp-btn').disabled=false; }
  });
}
function noAccessScreen(){
  $('#app').innerHTML=`<div class="signin panel sec"><h2>No Retail Yard access yet</h2>
    <p>You're signed in, but your account isn't set up for the Retail Yard.</p>
    <p class="muted">Ask an admin to add your email to the Retail Yard user list (Supabase → Table Editor → schema "yard" → user_invites), then reload.</p>
    <div class="form-actions"><button class="btn primary" data-act="reload">Reload</button><button class="btn ghost" data-act="signOut">Sign out</button></div></div>`;
}
/* Auto-refresh: everyone sees changes without reloading the page.
   1. Live: Supabase pushes each change (Shopify orders, other people's entries) → refresh in under a second.
   2. Backup: every 30 s while the page is on screen, in case the live connection dropped
      (phones sleeping, Wi-Fi changes). Paused while the tab is hidden.
   3. Coming back to the tab, or back online → refresh right away and reconnect.
   Forms being filled in are never wiped: open pop-up forms and focused fields are left alone. */
const POLL_MS=30000;
function autoRefresh(){
  let t, unsub=null, retry=null, gen=0;
  const soon=()=>{ clearTimeout(t); t=setTimeout(()=>reload().catch(console.error),400); };
  const connect=()=>{
    clearTimeout(retry); const my=++gen; if(unsub) unsub();
    unsub=A.subscribe(soon,st=>{
      if(my!==gen||st==='SUBSCRIBED') return;   // ignore the old channel closing
      if(st==='CHANNEL_ERROR'||st==='TIMED_OUT'||st==='CLOSED'){ clearTimeout(retry); retry=setTimeout(connect,10000); }
    });
  };
  connect();
  setInterval(()=>{ if(document.visibilityState==='visible') reload().catch(console.error); },POLL_MS);
  const wake=()=>{ if(document.visibilityState==='visible'){ reload().catch(console.error); connect(); } };
  document.addEventListener('visibilitychange',wake);
  window.addEventListener('online',wake);
}
async function start(){
  try{
    if(A.mode==='live' && !(await A.session())) return signInScreen();
    if(A.mode==='live' && !(await A.ensureProfile())) return noAccessScreen();
    S=await A.load(); derive(); render();
    if(A.mode==='live') autoRefresh();
  }catch(e){
    console.error(e);
    const m=String(e?.message||e);
    const hint=/invalid schema|schema must be one of/i.test(m)
      ? 'In Supabase: Project Settings → Data API → Exposed schemas → add "yard" → Save, then reload.'
      : 'Check that schema.sql has been run in Supabase, then reload.';
    $('#app').innerHTML=`<div class="signin panel sec"><h2>Couldn't load the yard</h2><p>${esc(m)}</p>
      <p class="muted">${esc(hint)}</p>
      <button class="btn" data-act="reload">Reload</button></div>`;
  }
}
async function reachable(url,key){
  try{
    const ctl=new AbortController(); const t=setTimeout(()=>ctl.abort(),6000);
    const r=await fetch(url.replace(/\/$/,'')+'/auth/v1/health',{headers:{apikey:key},signal:ctl.signal}); clearTimeout(t);
    return r.ok||r.status<500;
  }catch{ return false; }
}
(async function boot(){
  try{ store.del('ryt-config'); }catch{}   // purge credentials an older version may have kept in localStorage
  const {url,key,problem}=CONFIG;
  // A deployed site (with a Supabase URL + key) always uses live data; there's no switch to demo.
  // Clear the old "use demo data" choice so anyone who picked it before is back on live data.
  try{ store.del('ryt-force-demo'); }catch{}
  const forceDemo=false;
  if(problem){
    // Fail closed: never connect with a misconfigured or secret key.
    $('#app').innerHTML=`<div class="signin panel sec"><h2>Site configuration problem</h2><p>${esc(problem)}</p>
      <p class="muted">Fix the deploy environment variables and redeploy. See SECURITY.md.</p></div>`;
    return;
  }
  if(url&&key&&!forceDemo){
    if(!window.supabase){
      $('#app').innerHTML=`<div class="signin panel sec"><h2>Couldn't load the sign-in library</h2>
        <p>The page couldn't load vendor/supabase.js, so it can't connect to the yard database.</p>
        <p class="muted">Make sure the vendor folder was deployed with the site, then reload.</p>
        <div class="form-actions"><button class="btn primary" data-act="reload">Reload</button></div></div>`;
      return;
    }
    if(await reachable(url,key)){ A=withValidation(LiveAdapter({url,key})); return start(); }
    // Never fall back to example data on the real site: anything entered there wouldn't be saved.
    $('#app').innerHTML=`<div class="signin panel sec"><h2>Can't reach the yard database</h2>
      <p>Check the internet connection, then try again.</p>
      <div class="form-actions"><button class="btn primary" data-act="reload">Try again</button></div></div>`;
    return;
  } else A=withValidation(DemoAdapter());   // no config (the Claude preview): example data
  start();
})();
