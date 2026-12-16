// Landing and tour scroll test (16 Dec): the "See how it works" page scrolls freely, its menu stays pinned under
// the header, menu links land below the menu, the header logo isn't covered on small phones, and the landing
// page's feature arrows stop at the ends. Laptop and phone, light and dark.
// Usage: node tests/browser/scroll_test.js [site dir] [screenshot dir]
const { chromium } = require('playwright'); const fs = require('fs'), path = require('path');
const SITE = path.resolve(process.argv[2] || path.join(__dirname, '..', '..'));
const OUT = process.argv[3] || '/tmp/scroll-shots';
const MOCK = fs.readFileSync(path.join(__dirname, 'mock-supabase.js'), 'utf8')
  .replace(/getSession: async\(\)=>\(\{data:\{session:[^}]*\}\}\)/, 'getSession: async()=>({data:{session:null}})');
let ok = 0, fail = 0; const t = (c, m) => { c ? ok++ : (fail++, console.log('FAIL', m)); };

async function open(b, viewport, scheme, mobile, page) {
  const ctx = await b.newContext({ viewport, colorScheme: scheme, isMobile: mobile, hasTouch: mobile });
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
  const p = await ctx.newPage(); const errs = []; p.on('pageerror', e => errs.push(e.message));
  await p.goto('http://localhost/' + page); await p.waitForTimeout(400);
  return { ctx, p, errs };
}

(async () => {
  fs.mkdirSync(OUT, { recursive: true });
  const b = await chromium.launch();
  const sizes = [['laptop', { width: 1366, height: 800 }, false], ['phone', { width: 390, height: 844 }, true]];
  for (const [name, vp, mobile] of sizes) for (const scheme of ['light', 'dark']) {
    const tag = `${name}/${scheme}`;
    const { ctx, p, errs } = await open(b, vp, scheme, mobile, 'tour.html');
    // 1. Scrolling down keeps going (it used to snap back to ~250 px) and the menu stays pinned under the header.
    let last = 0;
    for (let i = 0; i < 6; i++) {
      await p.mouse.wheel(0, 600); await p.waitForTimeout(350);
      const s = await p.evaluate(() => ({ y: scrollY, toc: document.getElementById('toc').getBoundingClientRect().top }));
      t(s.y > last + 400, `${tag}: wheel ${i} moved the page (${last} -> ${s.y})`); last = s.y;
      t(Math.abs(s.toc - 64) <= 2, `${tag}: menu pinned under header (top ${s.toc})`);
    }
    // 2. Menu links land the step just below the menu and highlight it.
    for (const id of ['plans', 'send', 'deck']) {
      await p.click(`#toc a[href="#${id}"]`); await p.waitForTimeout(1800);
      const r = await p.evaluate(id => ({ top: document.getElementById(id).getBoundingClientRect().top, menu: document.getElementById('toc').getBoundingClientRect().bottom,
        on: (document.querySelector('#toc a.on') || {}).getAttribute?.('href') }), id);
      t(r.top >= r.menu - 2 && r.top <= r.menu + 40, `${tag}: #${id} lands below the menu (step ${Math.round(r.top)}, menu ${Math.round(r.menu)})`);
      t(r.on === '#' + id, `${tag}: #${id} highlighted in the menu (${r.on})`);
    }
    // 3. Pipeline: the moving card ends in "Interested" without covering Crunch Foods.
    await p.click('#toc a[href="#pipeline"]'); await p.waitForTimeout(4200);
    const ov = await p.evaluate(() => { const [m, c] = [document.querySelector('#pipeline .mover'), [...document.querySelectorAll('#pipeline .item')].find(e => e.textContent === 'Crunch Foods')].map(e => e.getBoundingClientRect());
      return m.bottom <= c.top + 1 || m.top >= c.bottom - 1; });
    t(ov, `${tag}: pipeline card doesn't cover Crunch Foods`);
    t(await p.evaluate(() => document.documentElement.scrollWidth <= innerWidth), `${tag}: no sideways scroll`);
    await p.screenshot({ path: `${OUT}/tour-${name}-${scheme}.png` });
    t(!errs.length, `${tag}: no page errors ${errs}`);
    await ctx.close();
  }
  // 4. Header logo is not covered by the theme toggle or buttons on small phones (index and tour).
  for (const page of ['index.html', 'tour.html']) for (const w of [320, 360, 390]) for (const scheme of ['light', 'dark']) {
    const { ctx, p } = await open(b, { width: w, height: 740 }, scheme, true, page);
    const r = await p.evaluate(() => { const l = document.querySelector('.top .logo'), n = document.getElementById('nav');
      const range = document.createRange(); range.selectNodeContents(l); const text = range.getBoundingClientRect();
      return { textRight: text.right, logoRight: l.getBoundingClientRect().right, navLeft: n.getBoundingClientRect().left, sw: document.documentElement.scrollWidth }; });
    t(r.textRight <= r.navLeft && r.logoRight <= r.navLeft, `${page} ${w}px ${scheme}: logo clear of the nav (${Math.round(r.textRight)} vs ${Math.round(r.navLeft)})`);
    t(r.sw <= w, `${page} ${w}px ${scheme}: no sideways scroll`);
    if (w === 320) await p.screenshot({ path: `${OUT}/header-${page}-320-${scheme}.png`, clip: { x: 0, y: 0, width: 320, height: 80 } });
    await ctx.close();
  }
  // 5. Landing page feature arrows: "previous" is off at the start, "next" goes off at the last slide.
  for (const [name, vp, mobile] of sizes) {
    const { ctx, p } = await open(b, vp, 'light', mobile, 'index.html');
    const st = () => p.evaluate(() => [document.getElementById('rail-prev').disabled, document.getElementById('rail-next').disabled]);
    t((await st())[0] === true, `${name}: previous arrow off at the start`);
    for (let i = 0; i < 8 && !(await st())[1]; i++) { await p.click('#rail-next'); await p.waitForTimeout(700); }
    const end = await st(); t(end[1] === true && end[0] === false, `${name}: next arrow off at the last slide`);
    // Section links on the landing page land just under the header, not ~300 px down.
    await p.goto('http://localhost/index.html#pricing'); await p.waitForTimeout(1200);
    const top = await p.evaluate(() => document.getElementById('pricing').getBoundingClientRect().top);
    t(top >= 64 && top <= 160, `${name}: index.html#pricing lands under the header (${Math.round(top)})`);
    await ctx.close();
  }
  await b.close();
  console.log(`scroll: ${ok} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
})();
