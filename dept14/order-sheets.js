/* Reads the customer's "This Pallet Contains" sheets (PDF) into draft orders for the Specialty dashboard.
   What the sheet says in text is read: who it is for, the quantities, a PO, "skid 1 of 3", and the sock length when
   only one length is printed beside a quantity. The ticked length on the standard template and the blend logo are
   pictures, so those are left for the person uploading to pick. */
(function(root){
  const PDFJS='https://cdn.jsdelivr.net/npm/pdfjs-dist@3.11.174/build/';
  let lib=null;
  function loadLib(){
    if(lib)return lib;
    lib=new Promise((res,rej)=>{
      if(root.pdfjsLib)return res(root.pdfjsLib);
      const s=document.createElement('script');s.src=PDFJS+'pdf.min.js';
      s.onload=()=>{root.pdfjsLib.GlobalWorkerOptions.workerSrc=PDFJS+'pdf.worker.min.js';res(root.pdfjsLib)};
      s.onerror=()=>{lib=null;rej(new Error('The PDF reader didn’t load. Check the connection and try again.'))};
      document.head.appendChild(s)});
    return lib;
  }

  /* text items → words with a box (top-left origin), splitting an item like "3 ft" into its words */
  function words(items,pageH){
    const out=[];
    items.forEach(it=>{
      const str=it.str||'';if(!str.trim())return;
      const h=Math.abs(it.height||it.transform[3]||0),x0=it.transform[4],bottom=pageH-it.transform[5],w=it.width||0,n=str.length||1;
      let at=0;str.split(/(\s+)/).forEach(part=>{
        if(part.trim())out.push({t:part,x:x0+w*at/n,x2:x0+w*(at+part.length)/n,top:bottom-h,bottom,h});
        at+=part.length});
    });
    return out;
  }

  const isInt=t=>/^\d{1,5}$/.test(t);
  const cy=w=>(w.top+w.bottom)/2;

  /* one page of words → {name, po, skid, lines:[{qty,len}], custom} */
  function parse(ws){
    const each=ws.filter(w=>/^(EACH|EA)$/i.test(w.t));
    /* a length label is a number sitting just left of "ft" on the same baseline */
    const labels=ws.filter(w=>/^ft\.?$/i.test(w.t)).map(f=>{
      const n=ws.filter(w=>isInt(w.t)&&w.x<f.x&&f.x-w.x2<60&&Math.abs(w.bottom-f.bottom)<Math.max(30,f.h*.8)).sort((a,b)=>(f.x-a.x2)-(f.x-b.x2))[0];
      return n?{len:+n.t,x:f.x,y:cy(f),num:n}:null}).filter(Boolean);
    const lenNums=new Set(labels.map(l=>l.num));
    /* the quantity is the big number to the left of each EACH, level with it */
    const used=new Set(),lines=[];
    each.forEach(e=>{
      const q=ws.filter(w=>isInt(w.t)&&!lenNums.has(w)&&!used.has(w)&&w.x<e.x&&e.x-w.x2<260&&w.top-8<=cy(e)&&cy(e)<=w.bottom+8&&w.h>=e.h*1.5)
        .sort((a,b)=>Math.abs(a.bottom-e.bottom)-Math.abs(b.bottom-e.bottom)||(e.x-a.x2)-(e.x-b.x2))[0];
      if(q){used.add(q);lines.push({qty:+q.t,e,lens:[]})}});
    /* each length label belongs to the nearest EACH; one length beside a quantity means that is the length */
    const live=lines.map(l=>l.e);
    labels.forEach(l=>{let best=null,bd=1e9;each.forEach(e=>{const d=Math.hypot((e.x-l.x)*.6,cy(e)-l.y);if(d<bd){bd=d;best=e}});
      const ln=lines[live.indexOf(best)];if(ln&&!ln.lens.includes(l.len))ln.lens.push(l.len)});
    /* who it is for: the large words level with "for:" / "to:" */
    const anchor=ws.filter(w=>/^(for|to):$/i.test(w.t)).sort((a,b)=>a.x-b.x)[0];
    let name='';
    if(anchor){name=ws.filter(w=>w!==anchor&&w.x>anchor.x&&w.h>=anchor.h*1.3&&w.top-6<=cy(anchor)&&cy(anchor)<=w.bottom+6)
      .sort((a,b)=>a.x-b.x).map(w=>w.t).join(' ').replace(/\s+/g,' ').trim()}
    const flat=ws.slice().sort((a,b)=>Math.abs(a.bottom-b.bottom)<12?a.x-b.x:a.bottom-b.bottom).map(w=>w.t).join(' ');
    const po=(flat.match(/(?:^|\s)P\.?O\.?\s*[#:]?\s+([A-Z0-9][A-Z0-9-]{2,})/i)||[])[1]||'';
    const sk=flat.match(/SKID\s+(\d+)\s+OF\s+(\d+)/i);
    return {name,po,skid:sk?{n:+sk[1],of:+sk[2]}:null,custom:/custom|\b50\s+50\b|50\s*\/\s*50/i.test(flat),
      lines:lines.map(l=>({qty:l.qty,len:l.lens.length===1?l.lens[0]:null}))};
  }

  /* a File → {file,name,po,skid,lines,custom,thumb,key}; key spots the same sheet uploaded twice */
  async function read(file){
    const pdfjs=await loadLib();
    const doc=await pdfjs.getDocument({data:new Uint8Array(await file.arrayBuffer())}).promise;
    const out={file,name:'',po:'',skid:null,custom:false,lines:[],thumb:''};const sig=[];
    for(let p=1;p<=Math.min(doc.numPages,6);p++){
      const page=await doc.getPage(p),vp=page.getViewport({scale:1});
      const tc=await page.getTextContent();const r=parse(words(tc.items,vp.height));
      sig.push(tc.items.map(i=>i.str).join('|'));
      if(!out.name)out.name=r.name;if(!out.po)out.po=r.po;if(!out.skid)out.skid=r.skid;out.custom=out.custom||r.custom;out.lines.push(...r.lines);
      if(p===1){const s=Math.min(2,900/vp.width),v=page.getViewport({scale:s}),c=document.createElement('canvas');c.width=v.width;c.height=v.height;
        await page.render({canvasContext:c.getContext('2d'),viewport:v}).promise;out.thumb=c.toDataURL('image/jpeg',.8)}
    }
    out.key=sig.join('~');
    return out;
  }

  root.OrderSheets={read,parse,words};
  if(typeof module!=='undefined')module.exports=root.OrderSheets;
})(typeof window!=='undefined'?window:globalThis);
