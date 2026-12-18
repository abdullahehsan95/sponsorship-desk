// Stand-in Supabase client for the deck builder test. Fictional data, real schema field names.
// ?empty=1: society type, about, event notes, audience, president, email and packages all missing (OI-1 gaps).
// Every write the page attempts is recorded in window.__writes (the deck builder must make none).
(function(){
  const empty = /empty=1/.test(location.search);
  window.__writes = [];
  window.__files = {};
  if (/assets=1/.test(location.search)) {
    const png = atob('iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAYAAABytg0kAAAAFklEQVR4nGP8z8Dwn4GBgYGJAQoAAB8EAgFm0b6WAAAAAElFTkSuQmCC');
    const u = new Uint8Array(png.length); for (let i = 0; i < png.length; i++) u[i] = png.charCodeAt(i);
    window.__files['s1/deck-assets/logo-1000.png'] = new Blob([u], { type: 'image/png' });
    window.__files['s1/deck-assets/photo1-1000.jpg'] = new Blob([u], { type: 'image/png' });
    window.__files['s1/deck-assets/photo1-2000.none'] = new Blob([''], { type: 'text/plain' });
  }
  const SOC = {id:'s1', name:'Sample Film Society', plan:'free', university:'LUMS', join_code:'K7MQ2XPA', contact_email: empty ? null : 'films@example.edu'};
  const T = {
    society_profile: [empty
      ? {society_id:'s1', funding_types:[], sponsor_categories:[], events_planned:null, past_sponsors:null, president_name:null, deadline:null, society_type:null, about:null}
      : {society_id:'s1', funding_types:['cash','in_kind'], sponsor_categories:['telecom','fmcg'], events_planned:3, past_sponsors:'A local juice brand (in-kind drinks)',
         president_name:'Ayesha Example', deadline:'2027-01-15', society_type:'film_media', about:'We screen and make short films, and run an annual student film festival.'}],
    events: [
      {id:'e1', society_id:'s1', name:'Student Film Festival', start_date:'2027-02-20', end_date:'2027-02-22', audience_size: empty ? null : 1500, venue: empty ? null : 'Main Auditorium', budget_goal:900000, notes: empty ? null : 'Three days of screenings, workshops and an awards night.'},
      {id:'e2', society_id:'s1', name:'Screenwriting Workshop', start_date:'2027-03-10', end_date:null, audience_size:80, venue:'Room 101', budget_goal:50000, notes:null},
    ],
    leads: [
      {id:'l1', company:'Northwind Telecom', contact_name:'Sara Ahmed', contact_designation:'Brand Manager', event_id:'e1'},
      {id:'l2', company:'Crunch Foods', contact_name:null, contact_designation:null, event_id:'e2'},
    ],
    packages: empty ? [] : [
      {id:'p1', society_id:'s1', name:'Title sponsor', amount:500000, includes:'Festival named after you, stage backdrop, 4 reels', event_ids:[], in_kind:false},
      {id:'p2', society_id:'s1', name:'Gold', amount:300000, includes:'Stall, logo on backdrop, 2 reels', event_ids:['e1'], in_kind:false},
      {id:'p3', society_id:'s1', name:'Food partner', amount:null, includes:null, event_ids:['e1'], in_kind:true},
      {id:'p4', society_id:'s1', name:'Workshop partner', amount:40000, includes:'Logo on workshop slides', event_ids:['e2'], in_kind:false},
    ],
  };
  function q(table){
    let single=false;
    const res = () => {
      let rows = T[table] || [];
      if (table==='members') rows = [{role:'president', societies:SOC}];
      return {data: single ? (rows[0]||null) : rows, count: rows.length, error:null};
    };
    const write = op => r => { window.__writes.push([op, table, r]); return b; };
    const b = {
      select(){return b}, eq(){return b}, neq(){return b}, in(){return b}, is(){return b}, order(){return b}, limit(){return b},
      maybeSingle(){single=true;return b}, single(){single=true;return b},
      insert:write('insert'), update:write('update'), upsert:write('upsert'), delete:write('delete'),
      then(a,r){ return Promise.resolve(res()).then(a,r); }
    };
    return b;
  }
  const RPC = { society_usage:[{plan:'free',events_count:2,event_limit:1,drafts_this_month:3,draft_limit:10}], is_admin:false };
  const session = {access_token:'t', user:{id:'u1', email:'president@example.edu', user_metadata:{}}};
  window.supabase = { createClient: () => ({
    from: q,
    rpc: (n) => Promise.resolve({data: n in RPC ? RPC[n] : null, error:null}),
    auth: { getSession: async()=>({data:{session}}), getUser: async()=>({data:{user:session.user}}), signOut: async()=>({}),
            onAuthStateChange(){ return {data:{subscription:{unsubscribe(){}}}} } },
    // Storage: uploads are kept in window.__files (path -> Blob) so list/download see them. ?assets=1 starts with a saved logo.
    storage: { from: () => ({
      upload: async (path, blob, o) => { window.__writes.push(['upload', path, (o||{}).contentType, blob && blob.size]); window.__files[path] = blob; return {data:{path}, error:null}; },
      list: async (dir) => ({ data: Object.keys(window.__files).filter(k => k.startsWith(dir + '/')).map(k => ({ name: k.slice(dir.length + 1) })), error: null }),
      download: async (path) => window.__files[path] ? { data: window.__files[path], error: null } : { data: null, error: { message: 'not found' } },
      createSignedUrl: async (path) => ({ data: { signedUrl: 'https://files.example/' + path }, error: null }),
    }) },
  })};
})();
