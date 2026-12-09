const { chromium } = require('playwright');
const fs = require('fs'), path = require('path');
const SITE = process.argv[2], OUT = process.argv[3], only = process.argv[4];
const PAGES = ['index','tour','signin','signup','app','app?fresh=1','contacts','leads','approvals','reply','mail','pipeline','deck','history','setup','team','plan'];
const MOCK = fs.readFileSync('/tmp/shots/mock-supabase.js','utf8');
(async () => {
  fs.mkdirSync(OUT, { recursive: true });
  const browser = await chromium.launch();
  const errors = [];
  for (const theme of ['dark','light']) for (const [dev, vp] of [['phone',{width:390,height:844}],['laptop',{width:1366,height:860}]]) {
    const ctx = await browser.newContext({ viewport: vp, deviceScaleFactor: 2, isMobile: dev==='phone', hasTouch: dev==='phone' });
    await ctx.addInitScript(t => { try { localStorage.setItem('sd-theme', t); } catch(e){} }, theme);
    await ctx.route('**/*', route => {
      const u = route.request().url();
      if (u.includes('cdn.jsdelivr.net/npm/@supabase')) return route.fulfill({ contentType:'application/javascript', body: MOCK });
      if (u.startsWith('http://localhost')) {
        let p = decodeURIComponent(new URL(u).pathname); if (p === '/') p = '/index.html';
        const f = path.join(SITE, p);
        if (!fs.existsSync(f)) return route.fulfill({ status: 404, body: '' });
        const ext = path.extname(f).slice(1);
        const ct = { html:'text/html', css:'text/css', js:'application/javascript', svg:'image/svg+xml' }[ext] || 'application/octet-stream';
        return route.fulfill({ contentType: ct, body: fs.readFileSync(f) });
      }
      if (u.includes('fonts.googleapis') || u.includes('fonts.gstatic')) return route.continue();
      return route.abort();
    });
    for (const name of PAGES) {
      if (only && !only.split(',').includes(name.split('?')[0]) && !only.split(',').includes(name)) continue;
      const page = await ctx.newPage();
      page.on('pageerror', e => errors.push(`${name} ${theme} ${dev}: ${e.message}`));
      page.on('console', m => { if (m.type()==='error' && !/Failed to load resource/.test(m.text())) errors.push(`${name} ${theme} ${dev} console: ${m.text()}`); });
      const [pn, qs] = name.split('?'); await page.goto('http://localhost/' + pn + '.html' + (qs ? '?' + qs : ''), { waitUntil: 'load' });
      await page.evaluate(() => document.fonts && document.fonts.ready);
      // reveal everything and let animations settle
      await page.evaluate(() => document.querySelectorAll('.reveal').forEach(e => e.classList.add('in')));
      if (name === 'index') await page.evaluate(() => { const t = document.getElementById('typing'); t.textContent = t.dataset.text; });
      await page.waitForTimeout(1400);
      if (pn === 'tour') await page.evaluate(() => { document.querySelectorAll('.step').forEach(s => s.classList.add('in')); document.querySelectorAll('[data-type]').forEach(e => e.textContent = e.dataset.type); document.querySelectorAll('[data-timer]').forEach(e => e.textContent = '2:48'); });
      await page.waitForTimeout(pn === 'tour' ? 2500 : 0);
      await page.screenshot({ path: `${OUT}/${name.replace('?fresh=1','-first-visit')}-${dev}-${theme}.png`, fullPage: true });
      await page.close();
    }
    await ctx.close();
  }
  await browser.close();
  console.log(errors.length ? errors.join('\n') : 'no page errors');
})();
