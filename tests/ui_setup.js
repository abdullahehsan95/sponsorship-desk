const fs=require('fs'),path=require('path');const {JSDOM}=require('jsdom');const SITE=process.argv[2];
const sleep=ms=>new Promise(r=>setTimeout(r,ms));let pass=0,fail=0;const ok=(c,m)=>c?pass++:(fail++,console.log('FAIL',m));
async function go(role,email){
 const calls=[];const inline=f=>`<script>${fs.readFileSync(path.join(SITE,f),'utf8')}</script>`;
 const sb={from:t=>{const q={select(){return q},eq(){return q},order(){return q},limit(){return q},maybeSingle(){return Promise.resolve({data:null})},
   update(row){calls.push(['update',t,row]);return {eq:()=>Promise.resolve({error:null})}},insert(row){calls.push(['insert',t,row]);return Object.assign(Promise.resolve({error:null}),{select(){return {single:()=>Promise.resolve({data:{id:'e1'}})}}})},upsert(row){calls.push(['upsert',t,row]);return Promise.resolve({error:null})}};
   q.then=(res,rej)=>Promise.resolve({data:[],error:null}).then(res,rej);return q;},rpc:async()=>({data:null}),auth:{}};
 let html=fs.readFileSync(path.join(SITE,'setup.html'),'utf8').replace('<script src="https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2"></script>','<script>window.supabase={createClient:()=>window.__sb}</script>')
  .replace('<script src="config.js"></script>','<script>window.APP_CONFIG={SUPABASE_URL:"https://x",SUPABASE_ANON_KEY:"k",N8N:{}}</script>')
  .replace('<script src="lib.js"></script>',inline('lib.js')+`<script>window.boot=async()=>{document.getElementById('loading').hidden=true;document.getElementById('page').hidden=false;return {society:{id:'s1',name:'Dramaline',university:'LUMS',contact_email:${JSON.stringify(email)},role:'${role}'},user:{email:'p@x.example'}}};window.refreshUsage=async()=>({});</script>`);
 const dom=new JSDOM(html,{url:'https://s.example/setup.html',runScripts:'dangerously',pretendToBeVisual:true,beforeParse(w){w.__sb=sb;w.Element.prototype.scrollIntoView=()=>{};w.confirm=()=>true;w.scrollTo=()=>{};}});
 await sleep(200);return {w:dom.window,calls};
}
(async()=>{
 let {w,calls}=await go('president','old@lums.example'); const $=id=>w.document.getElementById(id);
 ok($('s-email').value==='old@lums.example','prefilled');
 $('s-email').value='bad'; $('next').click(); await sleep(100); ok(/doesn't look right/.test(w.document.body.textContent),'bad email blocked');
 $('s-email').value='DRL@lums.example'; $('next').click(); await sleep(200);
 const u=calls.find(c=>c[0]==='update'&&c[1]==='societies'); console.log(JSON.stringify(u)); ok(u&&u[2].contact_email==='drl@lums.example','saved lowercased');
 ({w,calls}=await go('member',null)); ok(w.document.getElementById('s-email').disabled,'member cannot edit');
 console.log(pass,'passed',fail,'failed');process.exit(0);
})();
