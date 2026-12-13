const fs=require('fs'), path=require('path'); const {JSDOM}=require('jsdom');
const SITE=process.argv[2];
let pass=0,fail=0; const ok=(c,m)=>{c?pass++:(fail++,console.log('FAIL',m))};
const sleep=ms=>new Promise(r=>setTimeout(r,ms));
function page(file,{data,calls,wf,search=''}){
  const inline=f=>`<script>${fs.readFileSync(path.join(SITE,f),'utf8')}</script>`;
  const sb={ from:(t)=>{ const q={ select(){return q}, eq(){return q}, order(){return q}, limit(){return q},
      insert(row){ calls.push(['insert',t,row]); const r={error:null}; return Object.assign(Promise.resolve(r),{select(){return {single:()=>Promise.resolve({data:{id:'new1',...row},error:null})}}}) },
      update(row){ calls.push(['update',t,row]); const u={eq(){ return Object.assign(Promise.resolve({error:null}),{select(){return {single:()=>Promise.resolve({data:{id:'x',status:row.status||'pending'},error:null})}}}) }}; return u; } };
      q.then=(res,rej)=>Promise.resolve({data:data[t]||[],error:null}).then(res,rej); return q; },
    rpc:async()=>({data:null,error:{code:'PGRST202',message:'Could not find the function'}}),   // 13 Dec: the page now asks for the send status (P0-8); answer "no P0-8"
    auth:{getSession:async()=>({data:{session:{access_token:'tok'}}})} };
  let html=fs.readFileSync(path.join(SITE,file),'utf8')
   .replace('<script src="https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2"></script>',`<script>window.supabase={createClient:()=>window.__sb}</script>`)
   .replace('<script src="config.js"></script>',`<script>window.APP_CONFIG={SUPABASE_URL:"https://x.supabase.co",SUPABASE_ANON_KEY:"k",N8N:{draft_outreach:"https://n8n/x",classify_reply:"https://n8n/c"}}</script>`)
   .replace('<script src="lib.js"></script>', inline('lib.js')+`<script>window.boot=async()=>{document.getElementById('loading')&&(document.getElementById('loading').hidden=true);document.getElementById('page').hidden=false;return {society:{id:'s1',name:'LUMS Dramaline',role:'president'}}};window.loadEventOptions=async(sel)=>{sel.innerHTML='<option value="">None</option>';return []};window.refreshUsage=async()=>({plan:'pro'});window.callWorkflow=async(n,p)=>{window.__wf.push([n,p]);return window.__wfOut[n]};</script>`)
   .replace('<script src="import.js"></script>', inline('import.js'));
  const dom=new JSDOM(html,{url:'https://site.example/'+file+search,runScripts:'dangerously',pretendToBeVisual:true,beforeParse(w){ w.__sb=sb; w.__wf=[]; w.__wfOut=wf||{}; w.Element.prototype.scrollIntoView=()=>{}; w.confirm=()=>true; w.alert=m=>calls.push(['alert',m]); w.localStorage.clear(); }});
  return dom.window;
}
(async()=>{
 // ---- leads
 let calls=[]; let w=page('leads.html',{calls,data:{leads:[{id:'l1',company:'Pepsi',contact_name:'Sara Ahmed',contact_phone:'+923005550001',contact_email:null,status:'new',events:null},{id:'l2',company:'HBL',contact_email:'a@hbl.example',status:'new',events:null}],drafts:[]}, wf:{draft_outreach:{draft_id:'d9'}}});
 await sleep(200); let $=id=>w.document.getElementById(id);
 const openBtn=$('lead-l1').querySelector('[data-act="draft-open"]'); ok(openBtn&&openBtn.textContent==='Draft with AI','draft btn');
 openBtn.click(); await sleep(20);
 ok(!$('lead-l1').querySelector('.draft-opts').hidden,'opts shown'); ok($('ch-l1').value==='whatsapp','phone-only lead defaults to whatsapp');
 $('lead-l2').querySelector('[data-act="draft-open"]').click(); ok($('ch-l2').value==='email','email lead defaults to email');
 $('lang-l1').value='roman_urdu'; $('ask-l1').value='Gold package';
 $('lead-l1').querySelector('[data-act="draft"]').click(); await sleep(50);
 const p=w.__wf[0]&&w.__wf[0][1]; console.log('payload',JSON.stringify(p));
 ok(p&&p.channel==='whatsapp'&&p.language==='roman_urdu'&&p.ask==='Gold package'&&p.lead_id==='l1','payload');
 ok(JSON.parse(w.localStorage.getItem('sd-draft-prefs')).language==='roman_urdu','prefs saved');
 // write myself as whatsapp
 $('lead-l1').querySelector('.draft-opts [data-act="write"]').click(); await sleep(50);
 const ins=calls.find(c=>c[0]==='insert'&&c[1]==='drafts'); console.log('write-myself',JSON.stringify(ins&&ins[2]));
 ok(ins&&ins[2].subject===null&&/Assalam o Alaikum Sara/.test(ins[2].body),'whatsapp manual draft');
 // ---- approvals
 calls=[]; w=page('approvals.html',{calls,data:{drafts:[
   {id:'d1',lead_id:'l1',subject:null,body:'Salam Sara ji, Gold 6 lac?',status:'approved',created_at:new Date().toISOString(),leads:{company:'Pepsi',contact_name:'Sara',contact_phone:'0300 5550001',status:'new'}},
   {id:'d2',lead_id:'l2',subject:'Hi',body:'Dear HBL',status:'approved',created_at:new Date().toISOString(),leads:{company:'HBL',contact_email:'a@hbl.example',status:'new'}},
   {id:'d3',lead_id:'l3',subject:null,body:'Salam',status:'pending',created_at:new Date().toISOString(),leads:{company:'Jazz',status:'new'}}]}});
 await sleep(200); $=id=>w.document.getElementById(id);
 w.document.querySelector('[data-tab="approved"]').click(); await sleep(20);
 const a=$('d-d1').querySelector('a.btn'); console.log('wa href',a&&a.href);
 ok(a&&a.textContent.includes('Open in WhatsApp')&&a.href.startsWith('https://wa.me/923005550001?text=Salam%20Sara'),'wa link');
 ok($('s-d1').closest('.field').hidden,'subject hidden for wa'); ok($('d-d1').textContent.includes('WhatsApp message'),'wa label');
 // 13 Dec: test mode is on (P0-8), so emails have no mailto and say why.
 ok(!$('d-d2').querySelector('a[href^="mailto:"]')&&$('d-d2').querySelector('[data-role="test-note"]'),'email: no mailto in test mode'); ok(!$('d-d2').textContent.includes('Open in WhatsApp'),'email no wa');
 $('d-d1').querySelector('[data-act="mark"]').click(); await sleep(30); w.document.querySelector('[data-sd="yes"]').click(); await sleep(50);   // P0-2 in-site dialog
 ok(calls.some(c=>c[0]==='update'&&c[1]==='drafts'&&c[2].status==='sent'),'mark sent');
 w.document.querySelector('[data-tab="pending"]').click(); await sleep(20);
 $('b-d3').value='Salam ji, edited'; $('d-d3').querySelector('[data-act="approve"]').click(); await sleep(50);
 const up=calls.filter(c=>c[0]==='update'&&c[1]==='drafts'); console.log(JSON.stringify(up.slice(-2)));
 ok(up.some(c=>c[2].subject===null&&c[2].body==='Salam ji, edited'),'approve keeps null subject');
 ok(/WhatsApp number/.test((w.document.getElementById('sd-toasts')||{}).textContent||''),'no-number toast (P0-2 replaced alert)');
 // ---- reply
 calls=[]; w=page('reply.html',{calls,search:'?lead=l1',data:{leads:[{id:'l1',company:'Pepsi',status:'contacted',contact_phone:null,contact_email:null,contact_name:null}],replies:[]},
   wf:{classify_reply:{ok:true,label:'interested',amount:600000,confidence:0.9,flagged:false,reply_id:'r1',contacts:[{name:'Bilal Khan',designation:'Brand Manager',phone:'0321 5550002',email:null},{name:'Hina',designation:null,phone:null,email:null}]}}});
 await sleep(200); $=id=>w.document.getElementById(id);
 ok($('lead').value==='l1','lead preselected'); $('channel').value='whatsapp'; $('text').value='Ji Gold theek hai, Bilal Khan (Brand Manager) 0321 5550002 se baat karein';
 $('go').click(); await sleep(50);
 ok(w.__wf[0][1].channel==='whatsapp','channel sent');
 ok($('result').textContent.includes('Bilal Khan (Brand Manager)'),'contact shown'); ok($('result').textContent.includes('no phone or email'),'name-only noted');
 $('result').querySelector('[data-save-contact="0"]').click(); await sleep(50);
 const lc=calls.find(c=>c[1]==='lead_contacts'); console.log(JSON.stringify(lc&&lc[2]));
 ok(lc&&lc[2].phone==='+92 321 5550002'&&lc[2].source==='whatsapp'&&lc[2].reply_id==='r1'&&lc[2].society_id==='s1','contact row');
 const lu=calls.find(c=>c[0]==='update'&&c[1]==='leads'); ok(lu&&lu[2].contact_phone==='+92 321 5550002'&&lu[2].contact_name==='Bilal Khan','lead filled');
 ok(/Saved to Pepsi/.test($('contact-msg').textContent),'saved msg');

 // ---- mail record
 calls=[]; const L1={id:'l1',company:'Pepsi',contact_name:'Sara',contact_email:'sara@pepsi.example',contact_phone:'+92 300 5550001'};
 w=page('mail.html',{calls,data:{drafts:[{id:'d1',lead_id:'l1',subject:'Sponsor us',body:'Dear Sara',sent_at:'2026-12-09T10:00:00Z',sent_to:'sara@pepsi.example',sent_via:'desk',leads:L1},
   {id:'d2',lead_id:'l2',subject:null,body:'Salam ji',sent_at:'2026-12-09T11:00:00Z',leads:{id:'l2',company:'HBL',contact_phone:'0300 1'}}],
   replies:[{id:'r1',lead_id:'l1',raw_text:'Ji 6 lac theek hai',label:'interested',amount:600000,created_at:'2026-12-09T12:00:00Z',source:'inbox',leads:L1}]}});
 await sleep(200); $=id=>w.document.getElementById(id);
 const th=[...w.document.querySelectorAll('.mail-thread')]; console.log('threads',th.map(t=>t.querySelector('strong').textContent));
 ok(th.length===2 && th[0].textContent.includes('Pepsi'),'2 threads, newest first');
 ok(th[0].textContent.includes('read from the desk inbox') && th[0].textContent.includes('sent from the desk') && th[0].textContent.includes('Rs'),'pepsi events');
 ok(th[1].textContent.includes('WhatsApp to 0300 1') && th[1].textContent.includes('Waiting for reply'),'whatsapp thread waiting');
 ok(/2 sent · 1 reply · 2 companies/.test($('totals').textContent),'totals');
 w.document.querySelector('[data-f="waiting"]').click(); ok(w.document.querySelectorAll('.mail-thread').length===1,'waiting filter');
 w.document.querySelector('[data-f="all"]').click(); $('search').value='6 lac'; $('search').dispatchEvent(new w.Event('input')); ok(w.document.querySelectorAll('.mail-thread').length===1,'search text');
 // empty state
 w=page('mail.html',{calls:[],data:{}}); await sleep(200); ok(w.document.getElementById('list').textContent.includes('Nothing sent yet'),'empty');
 console.log(pass,'passed',fail,'failed'); process.exit(fail?1:0);
})();
