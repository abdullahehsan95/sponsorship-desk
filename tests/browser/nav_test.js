// Navigation test (12 Dec, feat/simpler-nav): 5 main tabs, sub-tab pills, account menu; every page reachable.
// Usage: node tests/browser/nav_test.js [site dir] [screenshot dir]
const { chromium } = require('playwright'); const fs = require('fs'), path = require('path');
const SITE = path.resolve(process.argv[2] || path.join(__dirname, '..', '..'));
const OUT = process.argv[3] || '/tmp/nav-shots';
const BASE = fs.readFileSync(path.join(__dirname, 'mock-supabase.js'), 'utf8');
const PAGES = ['app.html', 'leads.html', 'contacts.html', 'approvals.html', 'reply.html', 'pipeline.html', 'mail.html',
  'deck-builder.html', 'deck.html', 'setup.html', 'team.html', 'plan.html', 'history.html', 'admin.html'];
let ok = 0, fail = 0; const t = (c, m) => { c ? ok++ : (fail++, console.log('FAIL', m)); };

async function ctxFor(b, admin, viewport, scheme) {
  // The shared mock has no admin data; give the admin page empty lists so it loads.
  const MOCK = BASE.replace('is_admin:false', 'is_admin:' + admin + ', admin_overview:[], admin_recent_failures:[]');
  const ctx = await b.newContext({ viewport, colorScheme: scheme });
  await ctx.route('**/*', r => {
    const u = r.request().url();
    if (u.includes('@supabase')) return r.fulfill({ contentType: 'application/javascript', body: MOCK });
    if (u.startsWith('http://localhost')) {
      const f = path.join(SITE, new URL(u).pathname);
      if (!fs.existsSync(f)) return r.fulfill({ status: 404, body: '' });
      return r.fulfill({ contentType: { html: 'text/html', css: 'text/css', js: 'application/javascript' }[path.extname(f).slice(1)] || 'text/plain', body: fs.readFileSync(f) });
    }
    return r.abort();
  });
  return ctx;
}

(async () => {
  fs.mkdirSync(OUT, { recursive: true });
  const b = await chromium.launch();
  const errs = [];
  for (const admin of [false, true]) {
    const ctx = await ctxFor(b, admin, { width: 1280, height: 800 }, 'light'); const p = await ctx.newPage();
    p.on('pageerror', e => errs.push(e.message + ' on ' + p.url()));
    const reach = new Set();
    for (const pg of PAGES) {
      if (pg === 'admin.html' && !admin) continue;
      await p.goto('http://localhost/' + pg); await p.waitForTimeout(500);
      const tabs = await p.$$eval('#tabs a > span:not(.nav-badge)', as => as.map(a => a.textContent));
      t(tabs.join(',') === 'Desk,Leads,Approvals,Replies,Deck', pg + ': 5 main tabs, got ' + tabs.join(','));
      const links = await p.$$eval('#shell a[href]', as => as.map(a => a.getAttribute('href')));
      links.forEach(h => reach.add(h.split(/[?#]/)[0]));
      t(await p.$$eval('#tabs a', as => as.every(a => a.querySelector('svg.nav-ico'))), pg + ': every main tab has an icon');
      t(await p.isVisible('#subtabs [aria-current="page"]'), pg + ': pill row shows, with this page marked');
      const marked = await p.$$eval('#shell [aria-current="page"]', as => as.map(a => a.getAttribute('href')));
      t(marked.includes(pg), pg + ': its own link is marked current');
    }
    for (const pg of PAGES) if (pg !== 'admin.html' || admin) t(reach.has(pg), (admin ? 'owner' : 'member') + ': ' + pg + ' reachable from the navigation');
    if (!admin) t(!reach.has('admin.html'), 'member: no Admin link');
    // Badges come from numbers the pages already load (Desk, Approvals, Pipeline): no extra queries.
    await p.goto('http://localhost/app.html'); await p.waitForTimeout(600);
    const want = await p.evaluate(() => [...document.querySelectorAll('#stats .stat')].map(x => x.textContent));
    const pending = parseInt((want.find(x => /waiting for approval/.test(x)) || '0'), 10);
    const badge = await p.$eval('#tabs [data-key="approvals"] .nav-badge', b => b.hidden ? 0 : parseInt(b.textContent, 10));
    t(badge === pending, `approvals badge ${badge} matches the Desk number ${pending}`);
    await p.goto('http://localhost/team.html'); await p.waitForTimeout(400);
    t(await p.$eval('#tabs [data-key="approvals"] .nav-badge', b => b.hidden ? 0 : parseInt(b.textContent, 10)) === pending, 'badge carries over to other pages');
    await ctx.close();
  }
  // Screenshots: phone and laptop, light and dark, with the menu open on a settings page.
  for (const [name, vp] of [['phone', { width: 390, height: 844 }], ['laptop', { width: 1280, height: 800 }]])
    for (const scheme of ['light', 'dark']) {
      const ctx = await ctxFor(b, true, vp, scheme); const p = await ctx.newPage();
      await p.goto('http://localhost/app.html'); await p.waitForTimeout(700);
      await p.screenshot({ path: `${OUT}/desk-${name}-${scheme}.png` });
      await p.goto('http://localhost/reply.html'); await p.waitForTimeout(600);
      if (name === 'phone') { const w = await p.$eval('#tabs', n => n.scrollWidth <= n.clientWidth); t(w, `phone ${scheme}: 5 tabs fit without scrolling`); }
      await p.screenshot({ path: `${OUT}/replies-${name}-${scheme}.png` });
      await p.goto('http://localhost/team.html'); await p.waitForTimeout(600);
      await p.click('.account summary'); await p.waitForTimeout(300);
      await p.screenshot({ path: `${OUT}/menu-${name}-${scheme}.png` });
      await p.goto('http://localhost/deck-builder.html'); await p.waitForTimeout(800);
      await p.screenshot({ path: `${OUT}/deck-${name}-${scheme}.png` });
      await ctx.close();
    }
  await b.close();
  t(!errs.length, 'no page errors: ' + errs.join(' | '));
  console.log(`navigation: ${ok} passed, ${fail} failed`); process.exit(fail ? 1 : 0);
})();
