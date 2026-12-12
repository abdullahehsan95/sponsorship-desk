const { chromium } = require('playwright'); const fs = require('fs'), path = require('path');
const SITE = process.argv[2] || '/home/claude/sponsorship-desk'; const MOCK = fs.readFileSync('/tmp/shots/mock-supabase.js', 'utf8');
(async () => {
  const b = await chromium.launch(); const ctx = await b.newContext({ viewport: { width: 390, height: 844 } });
  const calls = [];
  await ctx.route('**/*', r => {
    const u = r.request().url();
    if (u.includes('@supabase')) return r.fulfill({ contentType: 'application/javascript', body: MOCK });
    if (u.includes('n8n.devplusops.com')) {
      calls.push([u, r.request().postData()]);
      return r.fulfill({ contentType: 'application/json', headers: { 'access-control-allow-origin': '*' }, body: JSON.stringify({ ok: true, draft_id: 'd1', channel: 'email', to: { name: 'Sara' } }) });
    }
    if (u.startsWith('http://localhost')) {
      const p = new URL(u).pathname; const f = path.join(SITE, p);
      if (!fs.existsSync(f)) return r.fulfill({ status: 404, body: '' });
      return r.fulfill({ contentType: { html: 'text/html', css: 'text/css', js: 'application/javascript' }[path.extname(f).slice(1)] || 'text/plain', body: fs.readFileSync(f) });
    }
    return r.abort();
  });
  const p = await ctx.newPage(); const errs = []; p.on('pageerror', e => errs.push(e.message));
  let ok = 0, fail = 0; const t = (c, m) => { c ? ok++ : (fail++, console.log('FAIL', m)); };
  await p.goto('http://localhost/app.html?fresh=1'); await p.waitForTimeout(800);
  t(await p.isVisible('#quick'), 'quick visible'); t(await p.isVisible('#qs1-go'), 'step1 active'); t(!(await p.isVisible('#start-card')), 'improve card hidden on first run');
  await p.click('#qs1-skip'); await p.waitForTimeout(500);
  t(await p.isVisible('#qs2-go'), 'step2 active after skip');
  await p.click('#qs2-go'); t(/company's name/.test(await p.textContent('#qs2-msg')), 'needs company');
  await p.fill('#qs-company', 'Acme Telecom'); await p.click('#qs2-go'); t(/email or a WhatsApp/.test(await p.textContent('#qs2-msg')), 'needs contact');
  await p.fill('#qs-email', 'sara@acme.example'); await p.click('#qs2-go'); await p.waitForTimeout(600);
  t(await p.isVisible('#qs3-go'), 'step3 active');
  // OI-1 (12 Dec): step 3 now asks what the society is before the first draft.
  await p.selectOption('#qs-type', 'arts_culture'); await p.fill('#qs-about-text', 'We stage plays and run a drama festival (sample).');
  await p.click('#qs3-go'); await p.waitForTimeout(1200);
  const call = calls.find(c => c[0].includes('draft-outreach'));
  t(!!call, 'workflow called'); const body = JSON.parse((call || [])[1] || '{}');
  t(body.channel === 'email' && body.language === 'english' && body.lead_id, 'payload ' + JSON.stringify(body));
  t(await p.isVisible('#qs-draft .draft-preview'), 'draft preview shown'); t(await p.isVisible('a[href^="approvals.html#d-d1"]'), 'approve link');
  await p.goto('http://localhost/tour.html'); await p.waitForTimeout(500); t((await p.$$('.toc a')).length === 12, 'tour toc 12');
  await p.goto('http://localhost/contacts.html'); await p.waitForTimeout(800);
  t((await p.$$('#list .item')).length === 8, '8 contacts'); await p.click('[data-f="whatsapp"]'); t((await p.$$('#list .item')).length === 3, 'wa filter 3');
  await p.fill('#search', 'bilal'); t((await p.$$('#list .item')).length === 1, 'search');
  await p.goto('http://localhost/leads.html?lead=l2'); await p.waitForTimeout(800);
  t(await p.isVisible('#pkg-l2'), 'package picker on lead'); t(/For Omar Khan by email · omar@bluefin/.test(await p.textContent('#to-l2')), 'recipient line: ' + await p.textContent('#to-l2'));
  await p.selectOption('#ch-l2', 'whatsapp'); t(/No WhatsApp number/.test(await p.textContent('#to-l2')), 'wa no number warning');
  await p.selectOption('#pkg-l2', 'other'); t(await p.isVisible('#ask-l2'), 'other shows free text');
  console.log(ok, 'passed', fail, 'failed', errs.length ? 'errors: ' + errs.join(' | ') : 'no page errors'); await b.close();
})();
