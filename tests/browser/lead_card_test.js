// Leads card test (13 Dec): email found in a messy import (contact name / notes) offers "Use <email>",
// saves only on click; long notes clamp to 3 lines with Show more / Show less.
// Usage: node tests/browser/lead_card_test.js [site dir] [screenshot dir]
const { chromium } = require('playwright'); const fs = require('fs'), path = require('path');
const SITE = path.resolve(process.argv[2] || path.join(__dirname, '..', '..'));
const OUT = process.argv[3] || '/tmp/lead-card-shots'; fs.mkdirSync(OUT, { recursive: true });
const BASE = fs.readFileSync(path.join(__dirname, 'mock-supabase.js'), 'utf8');
const DUMP = 'Keywords: ' + Array.from({ length: 60 }, (_, i) => ['saas', 'fintech', 'payments', 'b2b', 'marketing', 'telecom'][i % 6] + ' ' + i).join(', ');
const EXTRA = `
    {id:'m1',company:'Apollo Name Co',contact_name:'Ayesha Tariq ayesha.tariq@apollo-name.example',contact_email:null,contact_phone:null,status:'new',event_id:'e1',events:{name:'Annual Festival'},created_at:ago(0.1)},
    {id:'m2',company:'Apollo Notes Co',contact_name:'Faisal Iqbal',contact_email:null,contact_phone:null,status:'new',notes:${JSON.stringify(DUMP + ' · reach: FAISAL@notes-co.example.com.pk · more keywords after it')},event_id:'e1',events:{name:'Annual Festival'},created_at:ago(0.1)},
    {id:'m3',company:'Has Contact Email Co',contact_name:'x@inname.example',contact_email:null,contact_phone:null,status:'new',event_id:'e1',created_at:ago(0.1)},
    {id:'m4',company:'Short Notes Co',contact_name:'Plain Name',contact_email:null,contact_phone:'+92 300 5550009',status:'new',notes:'Met at fest',event_id:'e1',created_at:ago(0.1)},
    {id:'m5',company:'Bad Email Co',contact_name:'not an email @ here',contact_email:null,contact_phone:null,status:'new',notes:'write to sales@ nowhere',event_id:'e1',created_at:ago(0.1)},`;
const MOCK = BASE
  .replace('const L = [', 'const L = [' + EXTRA)
  .replace("lead_contacts:[", "lead_contacts:[{id:'c9',lead_id:'m3',name:'Other',email:'real@contact.example',source:'manual',created_at:ago(1)},")
  .replace('update(){return b}', 'update(v){ (window.__updates=window.__updates||[]).push({table, v}); if (window.__failUpdate) { inserted=null; const e={message:"network down"}; return {eq(){ return Promise.resolve({error:e}); }}; } return {eq:(c,id)=>{ window.__updates[window.__updates.length-1].id=id; return Promise.resolve({error:null}); }}; }');
if (MOCK === BASE) throw new Error('mock patch failed');

let pass = 0, fail = 0; const t = (c, m) => { c ? pass++ : (fail++, console.log('FAIL', m)); };
(async () => {
  const b = await chromium.launch(); const errs = [];
  for (const [dev, vp] of [['laptop', { width: 1366, height: 860 }], ['phone', { width: 390, height: 844 }]]) for (const theme of ['light', 'dark']) {
    const ctx = await b.newContext({ viewport: vp, deviceScaleFactor: 2, isMobile: dev === 'phone', hasTouch: dev === 'phone' });
    await ctx.addInitScript(th => { try { localStorage.setItem('sd-theme', th); localStorage.removeItem('sd-draft-prefs'); } catch (e) {} }, theme);
    await ctx.route('**/*', r => {
      const u = r.request().url();
      if (u.includes('@supabase')) return r.fulfill({ contentType: 'application/javascript', body: MOCK });
      if (u.startsWith('http://localhost')) {
        const f = path.join(SITE, new URL(u).pathname);
        if (!fs.existsSync(f)) return r.fulfill({ status: 404, body: '' });
        return r.fulfill({ contentType: { html: 'text/html', css: 'text/css', js: 'application/javascript' }[path.extname(f).slice(1)] || 'text/plain', body: fs.readFileSync(f) });
      }
      if (u.includes('fonts.googleapis') || u.includes('fonts.gstatic')) return r.continue();
      return r.abort();
    });
    const p = await ctx.newPage(); const tag = `${dev}/${theme}`;
    p.on('pageerror', e => { if (!/Transition was aborted/.test(e.message)) errs.push(tag + ': ' + e.message); });
    await p.goto('http://localhost/leads.html'); await p.waitForSelector('#lead-m2'); await p.waitForTimeout(400);

    // Screenshot (before any save, so no toast): card with clamped notes and the "Use <email>" button.
    await p.click('#lead-m2 [data-act="draft-open"]'); await p.selectOption('#ch-m2', 'email'); await p.waitForTimeout(200);
    await p.evaluate(() => scrollTo(0, 0)); await p.waitForTimeout(150);
    const box = await p.evaluate(() => { const r = document.getElementById('lead-m2').getBoundingClientRect(); return { x: r.x + scrollX - 8, y: r.y + scrollY - 8, width: r.width + 16, height: r.height + 16 }; });
    await p.screenshot({ path: `${OUT}/lead-card-${dev}-${theme}.png`, fullPage: true, clip: box });
    await p.click('#lead-m2 [data-act="draft-close"]');

    // 1. Email in contact name -> button next to the "No email" warning, nothing saved before the click.
    await p.click('#lead-m1 [data-act="draft-open"]'); await p.selectOption('#ch-m1', 'email');
    const to1 = await p.textContent('#to-m1');
    t(/No email for Apollo Name Co yet/.test(to1) && /contact name/.test(to1), tag + ' m1 warning + source: ' + to1);
    const btn1 = '#to-m1 [data-act="use-email"]';
    t((await p.textContent(btn1)).trim() === 'Use ayesha.tariq@apollo-name.example', tag + ' m1 button label');
    t(!(await p.evaluate(() => (window.__updates || []).length)), tag + ' nothing saved before click');
    // Not offered on the WhatsApp channel.
    await p.selectOption('#ch-m1', 'whatsapp'); t(!(await p.$(btn1)), tag + ' no button on whatsapp'); await p.selectOption('#ch-m1', 'email');
    // Error path keeps the button and saves nothing locally.
    await p.evaluate(() => { window.__failUpdate = true; });
    await p.click(btn1); await p.waitForTimeout(300);
    t(/No email for/.test(await p.textContent('#to-m1')) && !!(await p.$(btn1)), tag + ' failed save keeps warning + button');
    t(await p.isVisible('#lead-m1 .notice'), tag + ' failed save shows an error');
    await p.evaluate(() => { window.__failUpdate = false; window.__updates = []; });
    await p.click(btn1); await p.waitForTimeout(300);
    const ups = await p.evaluate(() => window.__updates);
    t(ups.length === 1 && ups[0].table === 'leads' && ups[0].id === 'm1' && JSON.stringify(ups[0].v) === '{"contact_email":"ayesha.tariq@apollo-name.example"}', tag + ' update payload ' + JSON.stringify(ups));
    t(/For Ayesha Tariq ayesha\.tariq@apollo-name\.example by email · ayesha\.tariq@apollo-name\.example/.test(await p.textContent('#to-m1')), tag + ' recipient after save: ' + await p.textContent('#to-m1'));
    t(!(await p.$(btn1)), tag + ' button gone after save');
    t((await p.textContent('#lead-m1 .lead-who')).includes(' · ayesha.tariq@apollo-name.example'), tag + ' card shows saved email');
    t(await p.isVisible('#lead-m1 .draft-opts'), tag + ' draft options stay open after save');

    // 2. Email in notes (mixed case, multi-part TLD).
    await p.click('#lead-m2 [data-act="draft-open"]'); await p.selectOption('#ch-m2', 'email');
    t((await p.textContent('#to-m2 [data-act="use-email"]')).trim() === 'Use FAISAL@notes-co.example.com.pk', tag + ' m2 from notes');
    t(/notes/.test(await p.textContent('#to-m2 .found-email')), tag + ' m2 says notes');

    // 3. Contact on the Contacts page already has an email -> no button. 4. No valid email -> no button.
    await p.click('#lead-m3 [data-act="draft-open"]'); await p.selectOption('#ch-m3', 'email');
    t(!(await p.$('#to-m3 [data-act="use-email"]')), tag + ' m3 contact email -> no button');
    await p.click('#lead-m5 [data-act="draft-open"]'); await p.selectOption('#ch-m5', 'email');
    t(!(await p.$('#to-m5 [data-act="use-email"]')) && /No email for Bad Email Co/.test(await p.textContent('#to-m5')), tag + ' m5 invalid -> plain warning');
    // Lead with a real email never shows it.
    await p.click('#lead-l2 [data-act="draft-open"]'); t(!(await p.$('#to-l2 [data-act="use-email"]')), tag + ' l2 has email -> no button');

    // 5. Notes clamp.
    const h = await p.evaluate(() => { const e = document.getElementById('notes-m2'); const lh = parseFloat(getComputedStyle(e).lineHeight); return { h: e.clientHeight, sh: e.scrollHeight, lh }; });
    t(h.h <= h.lh * 3 + 2 && h.sh > h.h, tag + ' m2 notes clamped to 3 lines ' + JSON.stringify(h));
    const tog = '#lead-m2 [data-act="notes"]';
    t(await p.isVisible(tog) && (await p.textContent(tog)).trim() === 'Show more', tag + ' Show more visible');
    t(!(await p.isVisible('#lead-m4 [data-act="notes"]')), tag + ' short notes have no toggle');
    t(!(await p.isVisible('#lead-l1 [data-act="notes"]')), tag + ' l1 short notes no toggle');
    await p.click(tog);
    const h2 = await p.evaluate(() => document.getElementById('notes-m2').clientHeight);
    t(h2 > h.h * 2 && (await p.textContent(tog)).trim() === 'Show less' && (await p.getAttribute(tog, 'aria-expanded')) === 'true', tag + ' expanded ' + h2);
    await p.fill('#search', 'apollo'); await p.waitForTimeout(150);
    t((await p.textContent('#lead-m2 [data-act="notes"]')).trim() === 'Show less', tag + ' expanded state kept after search re-render');
    await p.click('#lead-m2 [data-act="notes"]');
    t((await p.evaluate(() => document.getElementById('notes-m2').clientHeight)) <= h.lh * 3 + 2, tag + ' collapsed again');
    await p.fill('#search', 'keywords'); await p.waitForTimeout(150);
    t(!!(await p.$('#lead-m2')), tag + ' search still matches text hidden by the clamp');
    await ctx.close();
  }
  console.log(`lead card: ${pass} passed, ${fail} failed`, errs.length ? 'errors: ' + errs.join(' | ') : 'no page errors');
  await b.close(); process.exit(fail || errs.length ? 1 : 0);
})();
