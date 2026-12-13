// Site-wide edge-case audit (13 Dec). Runs the real pages against tests/browser/mock-supabase.js with dirty rows added
// ("null"/"undefined"/"N/A" fields, a designation that repeats the name, unbroken 120-character names and URLs, long
// replies and drafts), and checks what the audit fixed:
//   1. dirty fields never render as "undefined" / "null" / "NaN" / "John Doe (John Doe)"
//   2. no horizontal scrolling at 375 px on any page, light and dark
//   3. text contrast >= 4.5:1 (3:1 for large text) on every page, dialog and toast, light and dark
//   4. deep links (#lead-, ?lead=, #d-, #packages) outline the item after the async load; a missing item says so
//   5. duplicate company check ignores case/spacing/"Pvt Ltd"; the list and counts update without a reload
//   6. double-clicks never send two AI requests or two inserts; failed saves keep typed input
//   7. stale top-bar badges are corrected on Leads / Replies / Pipeline
//   8. "About your society" typing survives a refresh
//   9. long replies / answers clamp with Show more / Show less
//  10. /api/deck-tailor: fenced / messy JSON, response_format fallback, friendly messages for every error
//  11. Make a deck print-to-PDF: 3 themes x general (6) and tailored (8) slides, one slide per page, nothing clipped
// Usage: node tests/browser/audit_test.js [site dir] [screenshot dir]
const { chromium } = require('playwright'); const fs = require('fs'), path = require('path');
const SITE = path.resolve(process.argv[2] || path.join(__dirname, '..', '..'));
const OUT = process.argv[3] || '/tmp/audit-shots'; fs.mkdirSync(OUT, { recursive: true });
const API = require(path.join(SITE, 'api', 'deck-tailor.js'));
const BASE = fs.readFileSync(path.join(__dirname, 'mock-supabase.js'), 'utf8');
const DECK_MOCK = fs.readFileSync(path.join(__dirname, 'mock-deck.js'), 'utf8');

const LONG_URL = 'https://www.example.com/' + 'verylongpathsegment'.repeat(12);
const LONG_EMAIL = 'a'.repeat(67) + '@' + 'b'.repeat(28) + '.example';
const DIRTY_LEADS = `
  {id:'x1',company:'  Dirty   Data Co ',contact_name:'John Doe',contact_designation:'john doe',contact_email:'null',contact_phone:'undefined',status:'new',notes:'See ${LONG_URL} and ' + 'word '.repeat(150),event_id:'e1',events:{name:'Annual Festival'},created_at:ago(0.05)},
  {id:'x2',company:'Unbroken${'X'.repeat(120)}@corp.example',contact_name:'${LONG_EMAIL}',contact_designation:' ',contact_email:'${LONG_EMAIL}',contact_phone:'N/A',status:'new',notes:null,event_id:null,events:null,created_at:ago(0.06)},`;
const MOCK = BASE
  .replace('const L = [', 'const L = [' + DIRTY_LEADS)
  .replace('const R = [', `const R = [{id:'rx',lead_id:'x1',raw_text:'Long reply ' + '${LONG_URL} '.repeat(3) + 'lorem ipsum '.repeat(80),label:'needs_human',amount:'6 lac',confidence:.3,flagged:false,created_at:ago(.01),leads:{company:'  Dirty   Data Co ',contact_name:'null'}},{id:'ry',lead_id:'x2',raw_text:null,label:'weird',created_at:ago(.02),leads:null},`)
  .replace('const D = [', `const D = [{id:'dx',lead_id:'x2',subject:'S',body:'Body with ${LONG_URL} ' + 'text '.repeat(200),status:'pending',to_name:'${LONG_EMAIL}',to_email:'${LONG_EMAIL}',created_at:ago(0.01),leads:{company:'Dirty',contact_name:'undefined'}},`)
  // inserts are recorded; window.__failInsert makes them fail like a dropped connection
  .replace(/insert\(r\)\{[^\n]*?inserted=arr; return b; \}/, `insert(r){ (window.__inserts=window.__inserts||[]).push({table, r}); if (window.__failInsert) { inserted=[]; b.__fail=true; return b; } const arr=(Array.isArray(r)?r:[r]).map((x,i)=>Object.assign({id:table+'-new'+Date.now()+i, created_at:new Date().toISOString()},x)); (T[table]=T[table]||[]).push(...arr); inserted=arr; return b; }`)
  .replace('then(a,r){ return Promise.resolve(res()).then(a,r); }', 'then(a,r){ return Promise.resolve(b.__fail ? {data:null,error:{message:"Failed to fetch"}} : res()).then(a,r); }')
  .replace('delete(){return b}', `delete(){ return { eq:(c,id)=>{ T[table]=(T[table]||[]).filter(x=>x.id!==id); if (table==='leads') T.drafts=T.drafts.filter(d=>d.lead_id!==id); return Promise.resolve({error:null}); } }; }`);
if (!/__failInsert/.test(MOCK) || !/b\.__fail \?/.test(MOCK) || !/T\.drafts=T\.drafts\.filter/.test(MOCK)) throw new Error('mock patch failed');

let pass = 0, fail = 0; const t = (c, m) => { c ? pass++ : (fail++, console.log('FAIL', m)); };
const pageErrors = [];

(async () => {
  await apiTests();
  const b = await chromium.launch();
  const n8n = []; let n8nDelay = 0;
  const apiCalls = [];
  async function newCtx({ vp = { width: 1280, height: 860 }, theme = 'light', mobile = false, mock = MOCK, seed = true } = {}) {
    const ctx = await b.newContext({ viewport: vp, deviceScaleFactor: 1, isMobile: mobile, hasTouch: mobile, reducedMotion: 'reduce' });   // no fade-in mid-way during checks
    if (seed) await ctx.addInitScript(th => { try { if (!sessionStorage.getItem('seeded')) { localStorage.setItem('sd-theme', th); sessionStorage.setItem('seeded', '1'); } } catch (e) {} }, theme);
    await ctx.route('**/*', async r => {
      const u = r.request().url();
      if (u.includes('@supabase')) return r.fulfill({ contentType: 'application/javascript', body: mock });
      if (u.includes('n8n.devplusops.com')) {
        n8n.push([u, r.request().postData()]);
        if (n8nDelay) await new Promise(res => setTimeout(res, n8nDelay));
        return r.fulfill({ status: 500, contentType: 'application/json', headers: { 'access-control-allow-origin': '*' }, body: '{"ok":false,"error":"TypeError: Cannot read properties of undefined (reading \'x\') at Code:12"}' });
      }
      if (u.startsWith('http://localhost/api/deck-tailor')) {
        apiCalls.push(r.request().postData());
        await new Promise(res => setTimeout(res, 400));
        return r.fulfill({ status: 502, contentType: 'application/json', body: JSON.stringify({ error: 'model_auth', message: API.MESSAGES.model_auth }) });
      }
      if (u.startsWith('http://localhost')) {
        let pn = new URL(u).pathname; if (pn === '/') pn = '/index.html';
        const f = path.join(SITE, pn);
        if (!fs.existsSync(f)) return r.fulfill({ status: 404, body: '' });
        return r.fulfill({ contentType: { html: 'text/html', css: 'text/css', js: 'application/javascript' }[path.extname(f).slice(1)] || 'text/plain', body: fs.readFileSync(f) });
      }
      if (u.includes('fonts.googleapis') || u.includes('fonts.gstatic')) return r.continue().catch(() => {});
      return r.abort();
    });
    return ctx;
  }
  async function open(ctx, url, wait = 900) {
    const p = await ctx.newPage();
    p.on('pageerror', e => { if (!/Transition was aborted/.test(e.message)) pageErrors.push(url + ': ' + e.message); });
    await p.goto('http://localhost/' + url); await p.waitForTimeout(wait);
    return p;
  }
  const txt = (p, sel) => p.$eval(sel, e => e.innerText).catch(() => '');

  // ---------- 1. Dirty data ----------
  {
    const ctx = await newCtx();
    for (const pg of ['leads.html', 'contacts.html', 'pipeline.html', 'approvals.html', 'reply.html', 'mail.html', 'app.html']) {
      const p = await open(ctx, pg);
      if (pg === 'mail.html') await p.$$eval('details', ds => ds.forEach(d => d.open = true));
      const body = await p.evaluate(() => document.getElementById('page').innerText);
      t(!/\bundefined\b|\bnull\b|\bNaN\b/.test(body), `${pg}: no "undefined"/"null"/"NaN" in the page: ` + (body.match(/.{0,40}\b(undefined|null|NaN)\b.{0,20}/) || [''])[0]);
      t(!/John Doe \(John Doe\)|John Doe · John Doe/i.test(body), `${pg}: name never repeated as its own designation`);
      await p.close();
    }
    const p = await open(ctx, 'leads.html');
    t((await txt(p, '#lead-x1 .lead-who')) === 'John Doe · Annual Festival', 'leads: dirty lead shows "John Doe · Annual Festival", got: ' + await txt(p, '#lead-x1 .lead-who'));
    t((await txt(p, '#lead-x1 .item-head strong')) === 'Dirty Data Co', 'leads: company spacing tidied for display');
    t((await txt(p, '#lead-x2 .lead-who')) === LONG_EMAIL, 'leads: name that is just the email shows once');
    // Contact "null" email is not treated as an address
    await p.click('#lead-x1 [data-act="draft-open"]'); await p.selectOption('#ch-x1', 'email');
    t(/No email for Dirty Data Co yet/.test(await txt(p, '#to-x1')), 'leads: "null" email counts as no email');
    await p.close();
    const ap = await open(ctx, 'approvals.html');
    t((await txt(ap, '#d-dx .meta')).split(LONG_EMAIL).length === 2, 'approvals: "To:" shows the address once when the name is the address');
    await ap.close();
    const rp = await open(ctx, 'reply.html');
    t(!/Rs NaN/.test(await txt(rp, '#recent')), 'replies: an amount like "6 lac" never shows "Rs NaN"');
    await rp.close();
    await ctx.close();
  }

  // ---------- 2 + 3. 375 px layout and contrast, both themes ----------
  const PAGES = ['index', 'tour', 'signin', 'signup', 'reset', 'app', 'app?fresh=1', 'contacts', 'leads', 'approvals', 'reply', 'mail', 'pipeline', 'deck', 'deck-builder', 'history', 'setup', 'team', 'plan'];
  for (const theme of ['light', 'dark']) {
    const ctx = await newCtx({ vp: { width: 375, height: 812 }, theme, mobile: true });
    for (const name of PAGES) {
      const [pn, qs] = name.split('?');
      const p = await open(ctx, pn + '.html' + (qs ? '?' + qs : ''), 1100);
      await p.evaluate(() => document.querySelectorAll('.reveal').forEach(e => e.classList.add('in')));
      await p.waitForTimeout(250);
      const r = await p.evaluate(audit);
      t(r.overflow <= 0, `${name} ${theme} 375px: no horizontal scroll (page is ${r.overflow}px too wide; ${r.wide.join(', ')})`);
      t(!r.low.length, `${name} ${theme}: text contrast >= 4.5:1: ${r.low.join(' | ')}`);
      if (name === 'leads') {
        // a dialog, a toast and a disabled button in this theme
        await p.evaluate(() => { sdConfirm({ title: 'Delete Acme?', message: 'This also deletes its drafts.', confirmLabel: 'Delete', danger: true }); sdToast('Saved.', 'ok'); sdToast('Something went wrong.', 'error'); sdToast('Check this.', 'warn'); document.getElementById('add').disabled = true; });
        await p.waitForTimeout(400);
        const d = await p.evaluate(audit);
        t(!d.low.length, `${theme}: dialog, toasts and disabled button readable: ${d.low.join(' | ')}`);
        await p.screenshot({ path: `${OUT}/dialog-toast-phone-${theme}.png` });
      }
      if (['leads', 'approvals', 'reply', 'pipeline'].includes(name)) await p.screenshot({ path: `${OUT}/${name}-phone-${theme}.png`, fullPage: true });
      await p.close();
    }
    // selects: native option lists use the theme colours
    const p = await open(ctx, 'leads.html');
    const opt = await p.evaluate(() => { const o = document.querySelector('#event option'); const cs = getComputedStyle(o); return [cs.color, cs.backgroundColor]; });
    t(opt[0] !== opt[1] && opt[1] !== 'rgba(0, 0, 0, 0)', `${theme}: <option> has its own colours (${opt.join(' on ')})`);
    await p.close(); await ctx.close();
  }

  // ---------- 4. Deep links ----------
  {
    const ctx = await newCtx({ vp: { width: 1280, height: 700 } });
    let p = await open(ctx, 'leads.html#lead-l6', 1200);
    t(await p.$eval('#lead-l6', e => e.classList.contains('deep-link')), 'leads#lead-<id>: item outlined after the list loads');
    t(await p.$eval('#lead-l6', e => { const r = e.getBoundingClientRect(); return r.top >= 0 && r.bottom <= innerHeight + 40; }), 'leads#lead-<id>: item scrolled into view');
    t(await p.evaluate(() => document.activeElement && document.activeElement.id === 'lead-l6'), 'leads#lead-<id>: focus moved to the item');
    await p.close();
    p = await open(ctx, 'leads.html?lead=l6#lead-l6', 1200);
    t(await p.isVisible('#lead-l6 .draft-opts') && await p.$eval('#lead-l6', e => e.classList.contains('deep-link')), 'leads?lead=<id>: drafting opened and item outlined');
    await p.close();
    p = await open(ctx, 'leads.html?lead=l4', 1200);
    t(!(await p.isVisible('#lead-l4 .draft-opts')) && await p.$eval('#lead-l4', e => e.classList.contains('deep-link')), 'leads?lead=<id> with a draft already waiting: outlined, no second draft form');
    await p.close();
    p = await open(ctx, 'leads.html#lead-gone', 1200);
    t(/isn't in your leads any more/.test(await txt(p, '#sd-toasts')), 'leads: a deep link to a deleted lead says so');
    await p.close();
    p = await open(ctx, 'approvals.html#d-d3', 1200);
    t(await p.$eval('[data-tab="sent"]', e => e.getAttribute('aria-pressed')) === 'true' && await p.$eval('#d-d3', e => e.classList.contains('deep-link')), 'approvals#d-<id>: opens the Sent tab and outlines the draft');
    await p.close();
    p = await open(ctx, 'approvals.html#d-nope', 1200);
    t(/isn't in the list any more/.test(await txt(p, '#sd-toasts')), 'approvals: deep link to a missing draft says so');
    await p.close();
    p = await open(ctx, 'deck.html#packages', 1200);
    t(await p.$eval('#packages', e => e.classList.contains('deep-link') && e.getBoundingClientRect().top >= 0 && e.getBoundingClientRect().top < innerHeight / 2), 'deck#packages: scrolled to and outlined after packages load');
    await p.close(); await ctx.close();
  }

  // ---------- 5 + 6 + 7. Duplicates, double-clicks, failed saves, badges ----------
  {
    const ctx = await newCtx();
    // stale badge from an earlier page: corrected as soon as Leads has its rows
    let p = await open(ctx, 'app.html');
    await p.evaluate(() => { const k = Object.keys(sessionStorage).find(x => x.startsWith('sd-cache:')); const c = JSON.parse(sessionStorage.getItem(k)); c.badges = { approvals: 42, replies: 42 }; sessionStorage.setItem(k, JSON.stringify(c)); });
    await p.close();
    p = await open(ctx, 'leads.html', 1200);
    const badge = k => p.$eval(`#tabs [data-key="${k}"] .nav-badge`, e => e.hidden ? '0' : e.textContent);
    t(await badge('approvals') === '3' && await badge('replies') === '1', `leads: stale badges (42) corrected to the real counts (${await badge('approvals')}, ${await badge('replies')})`);
    const before = await txt(p, '#count');
    // duplicate with different spacing/case/suffix
    await p.fill('#company', '  northwind   TELECOM (Pvt.) Ltd '); await p.fill('#email', 'x@northwind.example');
    await p.click('#add'); await p.waitForTimeout(250);
    t(/Northwind Telecom is already in your leads/.test(await txt(p, '[role="alertdialog"]')), 'leads: duplicate found despite case, spacing and "(Pvt.) Ltd"');
    await p.click('[data-sd="no"]'); await p.waitForTimeout(100);
    t(!(await p.evaluate(() => (window.__inserts || []).length)), 'leads: cancelled duplicate inserts nothing');
    // failed save keeps the typed values
    await p.fill('#company', 'Fresh Company'); await p.fill('#contact', 'Amna  Khan');
    await p.evaluate(() => { window.__failInsert = true; });
    await p.click('#add'); await p.waitForTimeout(300);
    t(await p.inputValue('#company') === 'Fresh Company' && await p.inputValue('#contact') === 'Amna  Khan' && /couldn't reach the server/.test(await txt(p, '#form-msg')), 'leads: failed add keeps what was typed and says why');
    await p.evaluate(() => { window.__failInsert = false; window.__inserts = []; });
    await p.dblclick('#add'); await p.waitForTimeout(500);
    const ins = await p.evaluate(() => (window.__inserts || []).filter(x => x.table === 'leads'));
    t(ins.length === 1 && ins[0].r.contact_name === 'Amna Khan', `leads: double-click on Add lead inserts once, spacing tidied (${ins.length})`);
    t(await p.$('#list .item strong >> text=Fresh Company') && await txt(p, '#count') !== before, 'leads: new company and count appear without a reload');
    // Write it myself: double-click -> one draft
    // The page moves to Approvals after the insert, so draft inserts are counted in sessionStorage (kept across that move).
    await p.evaluate(() => { sessionStorage.setItem('draftInserts', '0'); const orig = sb.from.bind(sb);
      sb.from = t => { const q = orig(t); if (t === 'drafts') { const ins = q.insert; q.insert = r => { sessionStorage.setItem('draftInserts', String(+sessionStorage.getItem('draftInserts') + 1)); return ins(r); }; } return q; }; });
    await p.evaluate(() => { const b = document.querySelector('#lead-l6 .main-acts [data-act="write"]'); b.click(); b.click(); });
    await p.waitForTimeout(800);
    const di = await p.evaluate(() => +sessionStorage.getItem('draftInserts'));
    t(di === 1, `leads: double-click on "Write it myself" makes one draft (${di})`);
    await p.close();
    // Draft with AI: double-click -> one n8n request; technical n8n error shown in plain words with Try again
    p = await open(ctx, 'leads.html', 1200);
    n8n.length = 0; n8nDelay = 600;
    await p.click('#lead-l6 [data-act="draft-open"]');
    await p.evaluate(() => { const b = document.querySelector('#lead-l6 [data-act="draft"]'); b.click(); b.click(); setTimeout(() => b.click(), 50); });
    await p.waitForTimeout(150);
    t(await p.$eval('#lead-l6 [data-act="draft"]', e => e.disabled), 'leads: Draft button disabled at once');
    await p.waitForTimeout(1500);
    t(n8n.length === 1, `leads: triple-click sends one draft request (${n8n.length})`);
    const errText = await txt(p, '#lead-l6 .notice');
    t(/had a problem/.test(errText) && !/TypeError|Cannot read|Code:12/.test(errText) && await p.isVisible('#lead-l6 .notice button:has-text("Try again")'), 'leads: stack-trace error from n8n shown as a plain message with Try again: ' + errText);
    n8nDelay = 0;
    // delete -> approvals badge drops (lead l4 has pending draft d1)
    await p.click('#lead-l4 [data-act="delete"]'); await p.click('[data-sd="yes"]'); await p.waitForTimeout(600);
    t(await badge('approvals') === '2', `leads: deleting a company with a waiting draft updates the Approvals badge (${await badge('approvals')})`);
    await p.close();
    // reply: classify double-click -> one request, text kept on failure
    p = await open(ctx, 'reply.html');
    n8n.length = 0; n8nDelay = 400;
    await p.selectOption('#lead', 'l2'); await p.fill('#text', 'Yes we are interested, call us.');
    await p.evaluate(() => { const f = document.getElementById('form'); f.requestSubmit(); f.requestSubmit(); });
    await p.waitForTimeout(1200);
    t(n8n.length === 1, `reply: double submit sends one request (${n8n.length})`);
    t(await p.inputValue('#text') === 'Yes we are interested, call us.' && await p.isVisible('#form-msg button:has-text("Try again")'), 'reply: failed AI read keeps the pasted reply and offers Try again');
    n8nDelay = 0;
    // long reply clamps with Show more / Show less
    const clampBtn = '#recent [data-clamp="rt-rx"]';
    t(await p.isVisible(clampBtn) && await p.$eval('#rt-rx', e => e.scrollHeight > e.clientHeight + 2), 'reply: long reply clamped with Show more');
    await p.click(clampBtn);
    t((await txt(p, clampBtn)) === 'Show less' && await p.$eval('#rt-rx', e => e.classList.contains('open')), 'reply: Show more opens the full reply');
    await p.click(clampBtn);
    t((await txt(p, clampBtn)) === 'Show more', 'reply: Show less closes it again');
    t(!(await p.isVisible('#recent [data-clamp="rt-r2"]')), 'reply: short reply has no Show more');
    await p.close();
    // pipeline: failed move puts the dropdown back
    p = await open(ctx, 'pipeline.html');
    await p.evaluate(() => { const orig = sb.from.bind(sb); sb.from = t => { const q = orig(t); q.update = () => ({ eq: () => Promise.resolve({ error: { message: 'Failed to fetch' } }) }); return q; }; });
    await p.selectOption('[data-move="l2"]', 'interested'); await p.waitForTimeout(300);
    t(await p.$eval('[data-move="l2"]', e => e.value) === 'contacted', 'pipeline: failed move puts the dropdown back to the saved status');
    await p.close(); await ctx.close();
  }

  // ---------- 8. About your society survives a refresh ----------
  {
    const ctx = await newCtx();
    let p = await open(ctx, 'app.html?fresh=1');
    // The About fields sit in quick-start step 3 (shown once steps 1-2 are done), so they are filled the way typing would.
    await p.evaluate(() => { const s = document.getElementById('qs-type'), a = document.getElementById('qs-about-text');
      s.value = 'film_media'; s.dispatchEvent(new Event('change')); a.value = 'We make short films and run a student film festival.'; a.dispatchEvent(new Event('input')); });
    await p.reload(); await p.waitForTimeout(900);
    t(await p.inputValue('#qs-type') === 'film_media' && await p.inputValue('#qs-about-text') === 'We make short films and run a student film festival.', 'quick start: unsaved About text and type come back after a refresh');
    await p.close();
    p = await open(ctx, 'setup.html');
    t(await p.inputValue('#s-about') === 'We make short films and run a student film festival.', 'set-up: shows the same unsaved About text');
    await p.close(); await ctx.close();
  }

  // ---------- Deck: tailor Enter twice -> one call; server message shown ----------
  {
    const ctx = await newCtx({ mock: DECK_MOCK });
    const p = await open(ctx, 'deck-builder.html');
    apiCalls.length = 0;
    await p.fill('#tailor-company', 'Jazz');
    await p.press('#tailor-company', 'Enter'); await p.press('#tailor-company', 'Enter'); await p.click('#tailor-go', { force: true }).catch(() => {});
    await p.waitForTimeout(900);
    t(apiCalls.length === 1, `deck: Enter + Enter + click sends one research request (${apiCalls.length})`);
    t(/DECK_TAILOR_API_KEY/.test(await txt(p, '#tailor-msg')) && await p.isVisible('#tailor-msg button:has-text("Try again")'), 'deck: server message (bad key) shown with Try again');
    await p.close(); await ctx.close();
  }

  // ---------- 11. Print-to-PDF: 3 themes x general / tailored ----------
  {
    const RESULT = { brand_focus: 'Youth connectivity.', recent_campaigns: ['Student bundles'], audience_overlap: 'Students.', cobrand_subtitle: 'Connecting the festival crowd',
      why_points: ['A'.repeat(190), 'Second reason that is long enough to wrap twice on a slide in print.', 'Third.'], activation_ideas: [{ title: 'Charging lounge', detail: 'D'.repeat(200) }, { title: 'Photo booth', detail: 'Branded booth.' }, { title: 'Data packs', detail: 'Free data for attendees.' }], confidence: 'medium', caveat: 'General knowledge.' };
    const ctx = await newCtx({ mock: DECK_MOCK });
    const pdfPages = pdf => (pdf.toString('latin1').match(/\/Type\s*\/Page[^s]/g) || []).length;
    for (const theme of ['classic-navy', 'editorial-dark', 'campus-minimal']) for (const mode of ['general', 'tailored']) {
      const p = await ctx.newPage(); p.on('pageerror', e => pageErrors.push('deck print: ' + e.message));
      await p.addInitScript(([th, tl]) => { localStorage.setItem('sd-deck-theme', th); if (tl) localStorage.setItem('sd-deck-tailor:s1', tl); else localStorage.removeItem('sd-deck-tailor:s1'); },
        [theme, mode === 'tailored' ? JSON.stringify(Object.assign({ company: 'Jazz', industry: 'Telecom', campaigns: RESULT.recent_campaigns }, RESULT)) : '']);
      await p.goto('http://localhost/deck-builder.html'); await p.waitForSelector('.slide'); await p.waitForTimeout(400);
      if (mode === 'tailored') await p.evaluate(r => { const t = window.DeckBuilder.normalizeTailor(r, 'Jazz', 'Telecom'); localStorage.setItem('sd-deck-tailor:s1', JSON.stringify(t)); }, RESULT), await p.reload(), await p.waitForSelector('.slide'), await p.waitForTimeout(400);
      await p.emulateMedia({ media: 'print' });
      const slides = await p.$$eval('.db-slide', e => e.length);
      const want = mode === 'tailored' ? 8 : 6;
      t(slides === want, `print ${theme} ${mode}: ${want} slides (${slides})`);
      const clip = await p.evaluate(() => [...document.querySelectorAll('.slide')].map((s, i) => {
        const sr = s.getBoundingClientRect(); const bad = [...s.querySelectorAll('.slide-in *')].filter(e => { const r = e.getBoundingClientRect(); return r.height && (r.bottom > sr.bottom + 1 || r.right > sr.right + 1); });
        return bad.length ? `slide ${i + 1}: ${bad[0].className} ends ${Math.round(bad[0].getBoundingClientRect().bottom - sr.bottom)}px below` : '';
      }).filter(Boolean));
      t(!clip.length, `print ${theme} ${mode}: no text runs off a slide: ${clip.join('; ')}`);
      t(await p.$eval('.slide', e => getComputedStyle(e).printColorAdjust) === 'exact', `print ${theme} ${mode}: exact colours`);
      const pdf = await p.pdf({ preferCSSPageSize: true, printBackground: true });
      fs.writeFileSync(`${OUT}/deck-${theme}-${mode}.pdf`, pdf);
      t(pdfPages(pdf) === want, `print ${theme} ${mode}: PDF has one page per slide (${pdfPages(pdf)} of ${want})`);
      await p.close();
    }
    await ctx.close();
  }

  await b.close();
  t(!pageErrors.length, 'no page errors: ' + pageErrors.join(' | '));
  console.log(`audit: ${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
})().catch(e => { console.error(e); process.exit(1); });

// Runs in the page: horizontal overflow, elements past the right edge, and text below WCAG AA contrast.
function audit() {
  const out = { overflow: document.documentElement.scrollWidth - innerWidth, wide: [], low: [] };
  const parse = c => { const m = String(c).match(/rgba?\(([^)]+)\)/); if (!m) return null; const v = m[1].split(/[ ,\/]+/).filter(Boolean).map(Number); return [v[0], v[1], v[2], v.length > 3 ? v[3] : 1]; };
  const lum = ([r, g, b]) => { const f = c => { c /= 255; return c <= .03928 ? c / 12.92 : Math.pow((c + .055) / 1.055, 2.4); }; return .2126 * f(r) + .7152 * f(g) + .0722 * f(b); };
  const bgOf = el => {
    const layers = [];
    for (let e = el; e; e = e.parentElement) {
      const cs = getComputedStyle(e);
      if (cs.backgroundImage !== 'none') return null;           // gradients and images: skipped, not guessed
      const c = parse(cs.backgroundColor); if (c && c[3] > 0) { layers.push(c); if (c[3] >= 1) break; }
    }
    let col = document.documentElement.dataset.theme === 'dark' ? [14, 15, 18] : [248, 247, 244];
    for (let i = layers.length - 1; i >= 0; i--) { const [r, g, b, a] = layers[i]; col = [r * a + col[0] * (1 - a), g * a + col[1] * (1 - a), b * a + col[2] * (1 - a)]; }
    return col;
  };
  const vis = el => {
    const r = el.getBoundingClientRect(); const cs = getComputedStyle(el);
    if (!(r.width > 0 && r.height > 0 && cs.visibility !== 'hidden')) return false;
    let o = 1; for (let e = el; e; e = e.parentElement) o *= Number(getComputedStyle(e).opacity);
    return o >= 0.5;   // fading in/out (closed menus, reveal animations) is not what people read; disabled buttons (0.72) are checked
  };
  // With a dialog open, only the dialog and the toasts are on top.
  const modal = document.querySelector('.sd-modal-back');
  for (const el of document.querySelectorAll('body *')) {
    if (modal && !el.closest('.sd-modal, .sd-toasts')) continue;
    if (el.closest('details:not([open]) > :not(summary)')) continue;   // inside a closed menu or section
    if (!vis(el) || el.closest('.slide, svg')) continue;
    const r = el.getBoundingClientRect();
    if (r.right > innerWidth + 1 && !el.closest('.tabs, .subtabs, .rail, .tour-nav, [style*="overflow-x"], .db-slides') && getComputedStyle(el).position !== 'fixed') {
      let scroller = false; for (let e = el.parentElement; e; e = e.parentElement) if (/auto|scroll/.test(getComputedStyle(e).overflowX)) { scroller = true; break; }
      if (!scroller) out.wide.push(el.tagName.toLowerCase() + (el.id ? '#' + el.id : '') + '.' + String(el.className).split(' ')[0]);
    }
    const own = [...el.childNodes].filter(n => n.nodeType === 3 && n.textContent.trim()).map(n => n.textContent.trim()).join(' ');
    if (!own && !/INPUT|TEXTAREA|SELECT/.test(el.tagName)) continue;
    let opacity = 1; for (let e = el; e; e = e.parentElement) opacity *= Number(getComputedStyle(e).opacity);
    const cs = getComputedStyle(el); const fg = parse(cs.color); const bg = bgOf(el); if (!fg || !bg) continue;
    const a = fg[3] * opacity; const f = [fg[0] * a + bg[0] * (1 - a), fg[1] * a + bg[1] * (1 - a), fg[2] * a + bg[2] * (1 - a)];
    const L1 = lum(f), L2 = lum(bg); const ratio = (Math.max(L1, L2) + .05) / (Math.min(L1, L2) + .05);
    const size = parseFloat(cs.fontSize), big = size >= 24 || (size >= 18.6 && Number(cs.fontWeight) >= 700);
    const disabled = el.disabled || el.closest('[disabled]');
    const need = disabled ? 3 : big ? 3 : 4.5;   // disabled controls: 3:1 so they stay readable
    if (ratio < need - 0.01) out.low.push(`${ratio.toFixed(2)} ${el.tagName.toLowerCase()}.${String(el.className).split(' ')[0]} "${(own || el.value || '').slice(0, 24)}"`);
  }
  out.wide = [...new Set(out.wide)].slice(0, 6); out.low = [...new Set(out.low)].slice(0, 10);
  return out;
}

// ---------- 10. /api/deck-tailor unit tests (no network) ----------
async function apiTests() {
  const P = API.parseJson;
  const obj = { brand_focus: 'x', why_points: ['a'] };
  const J = JSON.stringify(obj);
  const ok = v => v && v.brand_focus === 'x';
  t(ok(P(J)), 'api parse: plain JSON');
  t(ok(P('```json\n' + J + '\n```')), 'api parse: ```json fence');
  t(ok(P('```\n' + J + '\n```')), 'api parse: fence without language');
  t(ok(P('Sure! Here it is:\n```JSON\n' + J + '\n```\nHope that helps {smile}')), 'api parse: fence inside prose with stray braces after');
  t(ok(P('Note {not json} first, then ' + J)), 'api parse: stray braces before the JSON');
  t(ok(P('<think>Let me plan {draft}</think>\n```json\n' + J + '```')), 'api parse: think block then fence');
  t(ok(P('<think>unfinished reasoning ' + J)), 'api parse: unclosed think tag still finds the JSON');
  t(ok(P('﻿' + J)), 'api parse: BOM');
  t(ok(P(JSON.stringify(J))), 'api parse: JSON string holding JSON');
  t(ok(P('{"brand_focus":"x","why_points":["a"],"note":"has } brace"}')), 'api parse: brace inside a string value');
  t(P('[1,2,3]') === null && P('42') === null && P('') === null && P(null) === null && P('{}') === null && P('no json here') === null && P('{"a": ') === null, 'api parse: arrays, numbers, empty, {} and broken JSON -> null');

  const call = async (body, deps, headers = { authorization: 'Bearer good' }) => {
    let status = 0, raw = '';
    const res = { setHeader() {}, end(b) { raw = b; }, set statusCode(s) { status = s; } };
    await API.handler({ method: 'POST', headers, body }, res, deps);
    return { status, json: JSON.parse(raw) };
  };
  const auth = u => u.includes('/auth/v1/user') ? { ok: true, json: async () => ({ id: 'u1' }) } : null;
  const content = c => async (u, o) => auth(u) || { ok: true, status: 200, json: async () => ({ choices: [{ message: { content: c } }] }) };
  const env = { DECK_TAILOR_MODEL: 'm' };
  let r = await call({ company: 'Jazz' }, { key: 'k', env, fetch: content('```json\n' + J + '\n```') });
  t(r.status === 200 && r.json.result.brand_focus === 'x', 'api: fenced model answer -> 200');
  // response_format rejected with 400 -> retried once without it
  const bodies = [];
  r = await call({ company: 'Jazz' }, { key: 'k', env, fetch: async (u, o) => auth(u) || (bodies.push(JSON.parse(o.body)), bodies.length === 1 ? { ok: false, status: 400, json: async () => ({}) } : { ok: true, status: 200, json: async () => ({ choices: [{ message: { content: J } }] }) }) });
  t(r.status === 200 && bodies.length === 2 && bodies[0].response_format && !bodies[1].response_format, 'api: 400 on response_format -> one retry without it');
  r = await call({ company: 'Jazz' }, { key: 'k', env, fetch: async u => auth(u) || { ok: false, status: 401, json: async () => ({}) } });
  t(r.status === 502 && r.json.error === 'model_auth' && /DECK_TAILOR_API_KEY/.test(r.json.message), 'api: 401 from the model -> model_auth with a plain message');
  r = await call({ company: 'Jazz' }, { key: 'k', env, fetch: async u => auth(u) || { ok: false, status: 429, json: async () => ({}) } });
  t(r.json.error === 'rate_limited' && /busy/.test(r.json.message), 'api: 429 -> rate_limited');
  r = await call({ company: 'Jazz' }, { key: 'k', env, fetch: async u => auth(u) || { ok: false, status: 404, json: async () => ({}) } });
  t(r.json.error === 'model_not_found' && /DECK_TAILOR_MODEL/.test(r.json.message), 'api: 404 -> model_not_found');
  r = await call({ company: 'Jazz' }, { key: 'k', env, fetch: content('   ') });
  t(r.status === 502 && r.json.error === 'empty_model_output', 'api: empty content -> empty_model_output');
  r = await call({ company: 'Jazz' }, { key: 'k', env, fetch: async u => auth(u) || { ok: true, status: 200, json: async () => ({ choices: [{ message: { content: '', reasoning_content: 'thinking... ' + J } }] }) } });
  t(r.status === 200, 'api: answer only in reasoning_content is still read');
  r = await call({ company: 'Jazz' }, { key: 'k', env, fetch: content('I cannot help with that.') });
  t(r.status === 502 && r.json.error === 'bad_model_output' && r.json.message, 'api: prose without JSON -> bad_model_output with message');
  r = await call({ company: 'Jazz' }, { key: 'k', env, fetch: async u => auth(u) || { ok: true, status: 200, json: async () => { throw new SyntaxError('Unexpected token <'); } } });
  t(r.status === 502 && r.json.error === 'bad_model_output' && !/Unexpected token/.test(JSON.stringify(r.json)), 'api: HTML instead of JSON -> bad_model_output, no raw error leaked');
  r = await call({ company: 'Jazz' }, { key: 'k', env, fetch: async u => { if (auth(u)) return auth(u); const e = new Error('x'); e.name = 'AbortError'; throw e; } });
  t(r.status === 504 && r.json.error === 'timeout' && r.json.message, 'api: timeout -> 504 with message');
  r = await call({ company: 'Jazz' }, { key: 'k', env: { DECK_TAILOR_BASE_URL: 'https://slash.example/v1///' }, fetch: async u => auth(u) || { ok: false, status: 401, json: async () => ({}) } });
  t(r.json.error === 'model_auth', 'api: /models 401 -> model_auth (bad key), trailing slashes stripped: ' + API.baseUrl({ DECK_TAILOR_BASE_URL: 'https://slash.example/v1///' }));
  r = await call('{not json', { key: 'k', env, fetch: content(J) });
  t(r.status === 400 && r.json.error === 'bad_request', 'api: unreadable request body -> 400 bad_request');
  r = await call({ company: 'Jazz' }, { key: 'k', env, fetch: content(J) }, {});
  t(r.status === 401 && /Sign in again/.test(r.json.message), 'api: signed out -> 401 with message');
  t(Object.values(API.MESSAGES).every(m => m && m.length < 200 && !/[{}<>]/.test(m)), 'api: every error message is a short plain sentence');
}
