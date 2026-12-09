// Stand-in Supabase client with fictional sample data, for screenshots only.
(function(){
  const now = Date.now(), ago = d => new Date(now - d*864e5).toISOString();
  const SOC = {id:'s1', name:'Sample Dramatics Society', plan:'free', university:'LUMS', join_code:'K7MQ2XPA', contact_email:'society@example.edu'};
  const L = [
    {id:'l1',company:'Northwind Telecom',contact_name:'Sara Ahmed',contact_email:'sara@northwind.example',contact_phone:'+92 300 5550001',status:'interested',amount:600000,designation:'Brand Manager',source:'import',notes:'Met at career fair',event_id:'e1',events:{name:'Annual Festival'},updated_at:ago(1),created_at:ago(9)},
    {id:'l2',company:'Bluefin Bank',contact_name:'Omar Khan',contact_email:'omar@bluefin.example',contact_phone:null,status:'contacted',amount:null,event_id:'e1',events:{name:'Annual Festival'},updated_at:ago(2),created_at:ago(8)},
    {id:'l3',company:'Crunch Foods',contact_name:'Hina Raza',contact_designation:'Brand Manager',contact_email:null,contact_phone:'+92 321 5550002',status:'wants_call',amount:null,event_id:'e1',events:{name:'Annual Festival'},updated_at:ago(1),created_at:ago(7)},
    {id:'l4',company:'Pixel Motors',contact_name:null,contact_email:'hello@pixel.example',contact_phone:null,status:'new',event_id:'e1',events:{name:'Annual Festival'},updated_at:ago(3),created_at:ago(3)},
    {id:'l5',company:'Evergreen Pharma',contact_name:'Ali Shah',contact_email:'ali@evergreen.example',status:'needs_human',event_id:'e1',events:{name:'Annual Festival'},updated_at:ago(0.5),created_at:ago(6)},
    {id:'l6',company:'Lumen Energy',contact_name:'Zara Malik',contact_email:'zara@lumen.example',status:'declined',event_id:'e1',events:{name:'Annual Festival'},updated_at:ago(4),created_at:ago(10)},
  ];
  const lead = id => L.find(l=>l.id===id);
  const D = [
    {id:'d1',lead_id:'l4',event_id:'e1',subject:'Partnering on the Annual Festival',body:'Dear Pixel Motors team,\n\nSample Dramatics Society at LUMS is hosting its Annual Festival, three days of theatre with 2,000+ expected visitors. We think the Title package would put Pixel Motors in front of exactly the audience you want.\n\nCould we share the deck and set up a short call this week?\n\nRegards,\nSample Dramatics Society',status:'pending',created_at:ago(0.2),leads:lead('l4'),societies:SOC},
    {id:'d2',lead_id:'l3',event_id:'e1',subject:null,channel:'whatsapp',language:'roman_urdu',ask:'Food partner · Rs 150,000',to_name:'Hina Raza',to_phone:'+92 321 5550002',body:'Assalam o Alaikum Hina, Sample Dramatics Society ki taraf se. Hamara Annual Festival 3 din ka hai, aur Crunch Foods ke liye Food Partner package perfect rahega. Kya is hafte 10 minute baat ho sakti hai?',status:'pending',created_at:ago(0.3),leads:lead('l3'),societies:SOC},
    {id:'d3',lead_id:'l1',subject:'Annual Festival sponsorship',body:'Dear Sara, ...',status:'sent',sent_at:ago(5),sent_to:'sara@northwind.example',sent_via:'desk',created_at:ago(6),leads:lead('l1'),societies:SOC},
    {id:'d4',lead_id:'l2',subject:'Annual Festival sponsorship',body:'Dear Omar, ...',status:'sent',sent_at:ago(3),sent_to:'omar@bluefin.example',sent_via:'desk',created_at:ago(4),leads:lead('l2'),societies:SOC},
    {id:'d5',lead_id:'l3',subject:null,body:'Salam Hina, ...',status:'sent',sent_at:ago(2),sent_via:'whatsapp',created_at:ago(2.5),leads:lead('l3'),societies:SOC},
  ];
  const R = [
    {id:'r1',lead_id:'l1',raw_text:'Hi, thanks. Gold works for us, budget around 6 lac. Send the invoice details.',label:'interested',amount:600000,confidence:.92,flagged:false,source:'inbox',channel:'email',created_at:ago(1),leads:lead('l1')},
    {id:'r2',lead_id:'l3',raw_text:'Ji theek hai, Thursday 4 baje call kar lein.',label:'wants_call',amount:null,confidence:.88,source:'paste',channel:'whatsapp',created_at:ago(1),leads:lead('l3')},
    {id:'r3',lead_id:'l5',raw_text:'Forwarding to the right person, they may get back.',label:'needs_human',confidence:.41,flagged:true,source:'inbox',channel:'email',created_at:ago(.5),leads:lead('l5')},
  ];
  const T = {
    leads:L, drafts:D, replies:R,
    events:[{id:'e1',society_id:'s1',name:'Annual Festival',event_date:'2027-02-20',audience_size:2000,goal_amount:1500000,created_at:ago(10)}],
    society_profile:[{society_id:'s1',style_note:'Warm, confident, short.',description:'Theatre society at LUMS'}],
    uploaded_files:[{id:'f1',file_name:'Sponsorship deck 2027 (sample).pdf',kind:'deck',status:'indexed',created_at:ago(8)}],
    ai_runs:[{id:'a1',workflow:'draft_outreach',ok:true,created_at:ago(.2),latency_ms:4200,cost_pkr:0.21},{id:'a2',workflow:'classify_reply',ok:true,created_at:ago(1),latency_ms:2100,cost_pkr:0.08}],
    lead_contacts:[{id:'c1',lead_id:'l1',name:'Bilal Khan',designation:'Marketing Lead',phone:'+92 321 7654321',email:null,source:'reply',created_at:ago(1)},{id:'c2',lead_id:'l3',name:null,designation:null,phone:'042 111 222 333',email:null,source:'import',created_at:ago(5)}], doc_chunks:[],
    packages:[{id:'p1',society_id:'s1',name:'Title sponsor',amount:500000,includes:'Name on the festival, stage backdrop, 4 reels',event_ids:[],in_kind:false},{id:'p2',society_id:'s1',name:'Gold',amount:300000,includes:'Stall, logo on stage backdrop, 2 reels',event_ids:['e1'],in_kind:false},{id:'p3',society_id:'s1',name:'Food partner',amount:150000,includes:'Food stall rights',event_ids:[],in_kind:true}],
    societies:[SOC],
  };
  const MEMBERS_TEAM = [{user_id:'u1',role:'president',email:'president@example.edu',created_at:ago(10)},{user_id:'u2',role:'approver',email:'finance@example.edu',created_at:ago(9)}];
  if (/fresh/.test(location.search)) { T.drafts=[]; T.leads=[]; T.uploaded_files=[]; T.replies=[]; T.lead_contacts=[]; T.packages=[]; }
  function q(table){
    let cols='', single=false, head=false, inserted=null;
    const res = () => {
      if (inserted) return {data: single ? inserted[0] : inserted, error:null};
      let rows = T[table] || [];
      if (table==='drafts' && /mail\.html/.test(location.pathname)) rows = rows.filter(d=>d.sent_at);
      if (table==='members') rows = /societies\(/.test(cols) ? [{role:'president',societies:SOC}] : MEMBERS_TEAM;
      if (head) return {data:null, count:rows.length, error:null};
      return {data: single ? (rows[0]||null) : rows, count: rows.length, error:null};
    };
    const b = {
      select(c,o){ cols=c||''; if(o&&o.head) head=true; return b; },
      eq(){return b}, neq(){return b}, in(){return b}, is(){return b}, not(){return b}, gte(){return b}, lte(){return b}, gt(){return b}, lt(){return b},
      or(){return b}, ilike(){return b}, order(){return b}, limit(){return b}, range(){return b},
      maybeSingle(){single=true;return b}, single(){single=true;return b},
      insert(r){ const arr=(Array.isArray(r)?r:[r]).map((x,i)=>Object.assign({id:table+'-new'+Date.now()+i, created_at:new Date().toISOString()},x)); (T[table]=T[table]||[]).push(...arr); inserted=arr; return b; }, update(){return b}, upsert(){return b}, delete(){return b},
      then(a,r){ return Promise.resolve(res()).then(a,r); }
    };
    return b;
  }
  const RPC = {
    society_usage:[{plan:'free',events_count:1,event_limit:1,drafts_this_month:7,draft_limit:10,members_count:2,member_limit:2}],
    is_admin:false,
  };
  const session = {access_token:'t', user:{id:'u1', email:'president@example.edu', user_metadata:{}}};
  window.supabase = { createClient: () => ({
    from: q,
    rpc: (n) => Promise.resolve({data: n in RPC ? RPC[n] : null, error:null}),
    auth: { getSession: async()=>({data:{session: /(signin|signup|reset)\.html/.test(location.pathname) ? null : session}}), getUser: async()=>({data:{user:session.user}}), signOut: async()=>({}),
            onAuthStateChange(){ return {data:{subscription:{unsubscribe(){}}}} } },
    storage: { from: () => ({ upload: async()=>({error:null}) }) },
  })};
})();
