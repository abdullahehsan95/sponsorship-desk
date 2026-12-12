// Deck builder test (feat/sponsorship-deck). Runs the real page against tests/browser/mock-deck.js.
// Usage: node tests/browser/deck_builder_test.js [site dir] [screenshot dir]
const { chromium } = require('playwright'); const fs = require('fs'), path = require('path');
const SITE = path.resolve(process.argv[2] || path.join(__dirname, '..', '..'));
const OUT = process.argv[3] || '/tmp/deck-shots';
const MOCK = fs.readFileSync(path.join(__dirname, 'mock-deck.js'), 'utf8');
const D = require(path.join(SITE, 'deck-builder.js'));

let ok = 0, fail = 0;
const t = (c, m) => { c ? ok++ : (fail++, console.log('FAIL', m)); };

// 1. Pure builder checks (no browser)
(function unit() {
  const ev = { id: 'e1', name: 'Fest', audience_size: 1200 };
  const pk = [{ id: 'a', name: 'A', amount: 100, event_ids: [] }, { id: 'b', name: 'B', amount: 900, event_ids: ['e1'] }, { id: 'c', name: 'C', amount: 50, event_ids: ['e2'] }];
  const s = D.buildDeck({ society: { name: 'Soc' }, profile: null, about: null, event: ev, lead: null, packages: pk });
  t(s.length === 6, 'unit: 6 slides');
  t(s.map(x => x.id).join() === 'cover,about,fit,tiers,reach,next', 'unit: slide order');
  const tiers = s[3].items.filter(i => i.role === 'tier').map(i => i.parts[0].text);
  t(tiers.join() === 'B,A', 'unit: packages filtered by event and sorted by amount, got ' + tiers);
  const about = s[1].items;
  t(about.find(i => i.key === 'type').gap && about.find(i => i.key === 'about').gap, 'unit: empty type/about are gaps');
  const txt = D.deckText(s, {});
  t(!/business|film|music|sports/i.test(txt.split('Slide 3')[0]), 'unit: no invented society type in text');
  t(s[4].items.filter(i => i.role === 'stat').every(i => i.est), 'unit: every reach stat is an estimate');
  const local = D.buildDeck({ society: { name: 'Soc' }, profile: {}, about: { society_type: 'sports', about: 'We play.' }, event: ev, packages: [] });
  t(local[1].items.find(i => i.key === 'about').text === 'We play.' && !local[1].items.find(i => i.key === 'about').gap, 'unit: browser fallback for about used');
  t(D.openGaps(s, { 'about:about': 'Real text' }).every(g => g.field.key !== 'about'), 'unit: typed text clears a gap');
  t(D.openGaps(s, { 'about:about': '[still a hint]' }).some(g => g.field.key === 'about'), 'unit: bracketed text stays a gap');
})();

(async () => {
  fs.mkdirSync(OUT, { recursive: true });
  const b = await chromium.launch();
  const n8n = [];
  async function open({ query = '', vp = { width: 1366, height: 860 }, theme = 'light', mobile = false } = {}) {
    const ctx = await b.newContext({ viewport: vp, deviceScaleFactor: 1, isMobile: mobile, hasTouch: mobile });
    await ctx.grantPermissions(['clipboard-read', 'clipboard-write'], { origin: 'http://localhost' });
    await ctx.addInitScript(th => { try { localStorage.setItem('sd-theme', th); } catch (e) {} }, theme);
    await ctx.route('**/*', r => {
      const u = r.request().url();
      if (u.includes('@supabase')) return r.fulfill({ contentType: 'application/javascript', body: MOCK });
      if (u.includes('n8n.devplusops.com')) { n8n.push(u); return r.fulfill({ status: 500, body: '' }); }
      if (u.startsWith('http://localhost')) {
        const f = path.join(SITE, new URL(u).pathname);
        if (!fs.existsSync(f)) return r.fulfill({ status: 404, body: '' });
        return r.fulfill({ contentType: { html: 'text/html', css: 'text/css', js: 'application/javascript' }[path.extname(f).slice(1)] || 'text/plain', body: fs.readFileSync(f) });
      }
      return r.abort();
    });
    const p = await ctx.newPage(); p.errs = []; p.on('pageerror', e => p.errs.push(e.message));
    await p.goto('http://localhost/deck-builder.html' + query); await p.waitForSelector('.slide', { timeout: 5000 }).catch(() => {});
    await p.waitForTimeout(300);
    return p;
  }
  const textOf = (p, sel) => p.$eval(sel, e => e.innerText);

  // 2. Full data, general deck
  let p = await open();
  t((await p.$$('.slide')).length === 6, 'renders 6 slides');
  t(await p.isVisible('#tabs [href="deck-builder.html"][aria-current="page"]'), 'Deck tab is current');
  t(await p.isVisible('#subtabs [href="deck-builder.html"][aria-current="page"]'), 'Make a deck pill is current');
  t(/Student Film Festival/.test(await textOf(p, '.slide-cover')), 'cover has event name');
  t(/Film and media society/.test(await textOf(p, '.slide-about')), 'about slide shows saved society type');
  t(/screen and make short films/.test(await textOf(p, '.slide-about')), 'about slide shows saved about');
  const tierNames = await p.$$eval('.slide-tiers .s-tier-name', els => els.map(e => e.innerText));
  t(tierNames.join() === 'Title sponsor,Gold,Food partner', 'tiers for e1 only, got ' + tierNames);
  t(/In kind/.test(await textOf(p, '.slide-tiers')), 'in-kind package without amount labelled In kind');
  t((await p.$$('.slide-reach .s-est')).length === (await p.$$('.slide-reach .s-statbox')).length && (await p.$$('.slide-reach .s-est')).length >= 3, 'every reach figure has an Estimate badge');
  t(/estimates/i.test(await textOf(p, '.slide-reach .s-foot')), 'reach footnote says estimates');
  t(/films@example.edu/.test(await textOf(p, '.slide-next')) && /Ayesha Example, President/.test(await textOf(p, '.slide-next')), 'contact slide has saved contact');
  t(/15 January 2027/.test(await textOf(p, '.slide-next')), 'deadline from profile');
  await p.screenshot({ path: path.join(OUT, 'deck-laptop-light.png'), fullPage: true });

  // Lead picker + event switch
  await p.selectOption('#lead', 'l1'); await p.waitForTimeout(200);
  t(/Prepared for Northwind Telecom/.test(await textOf(p, '.slide-cover')), 'lead company on cover');
  t(/Sara Ahmed, Brand Manager/.test(await textOf(p, '.slide-cover')), 'lead contact on cover');
  t(/Why Northwind Telecom/.test(await textOf(p, '.slide-fit')), 'lead on brand fit slide');
  await p.selectOption('#lead', 'l2'); await p.waitForTimeout(200);
  t(await p.$eval('#ev', e => e.value) === 'e2', 'picking a lead switches to its event');
  const t2 = await p.$$eval('.slide-tiers .s-tier-name', els => els.map(e => e.innerText));
  t(t2.join() === 'Title sponsor,Workshop partner', 'tiers follow event e2, got ' + t2);
  await p.selectOption('#lead', ''); await p.selectOption('#ev', 'e1'); await p.waitForTimeout(200);

  // Inline edit, persists after reload, reset slide
  const sel = '.slide-cover [data-k="cover:title"]';
  await p.click(sel); await p.keyboard.press('Control+A'); await p.keyboard.type('Film Fest 2027');
  await p.waitForTimeout(100);
  await p.reload(); await p.waitForSelector('.slide'); await p.waitForTimeout(300);
  t((await textOf(p, sel)) === 'Film Fest 2027', 'edit survives reload');
  await p.click('[data-reset="cover"]'); await p.waitForTimeout(200);
  t((await textOf(p, sel)) === 'Student Film Festival', 'reset slide restores built text');

  // Fill a gap: highlight goes away and the counter drops
  const gapsBefore = await p.$$eval('.s-gap', e => e.length);
  await p.click('.slide-fit [data-k="fit:who"]'); await p.keyboard.press('Control+A'); await p.keyboard.type('Students and alumni from 12 universities');
  await p.waitForTimeout(100);
  t((await p.$$eval('.s-gap', e => e.length)) === gapsBefore - 1, 'typing over a gap removes its highlight');
  t(await p.isVisible('#gaps'), 'gap counter visible while gaps remain');

  // Copy Deck Text
  await p.click('#copy'); await p.waitForTimeout(200);
  const clip = await p.evaluate(() => navigator.clipboard.readText());
  t(/Slide 1: Cover/.test(clip) && /Slide 6: Next Steps & Contact/.test(clip), 'copied text has all slides');
  t(/Students and alumni from 12 universities/.test(clip), 'copied text includes edits');
  t(/- Gold \(Rs 300,000\): Stall/.test(clip), 'copied text has tiers');
  t(/\[estimate\]/.test(clip), 'copied text marks estimates');

  // Print: one A4 landscape page per slide, no app chrome
  await p.emulateMedia({ media: 'print' });
  t(!(await p.isVisible('#shell')) && !(await p.isVisible('.db-actions')) && !(await p.isVisible('.db-slidebar')), 'print hides app bar and controls');
  // page.pdf() renders with the emulated media, so keep it on print here.
  const pdf = await p.pdf({ preferCSSPageSize: true, printBackground: true });
  fs.writeFileSync(path.join(OUT, 'deck-print.pdf'), pdf);
  const pages = (pdf.toString('latin1').match(/\/Type\s*\/Page[^s]/g) || []).length;
  t(pages === 6, 'PDF has 6 pages, got ' + pages);
  const box = pdf.toString('latin1').match(/\/MediaBox\s*\[\s*0 0 ([\d.]+) ([\d.]+)\s*\]/);
  t(box && Number(box[1]) > Number(box[2]), 'PDF pages are landscape ' + (box ? box[1] + 'x' + box[2] : ''));
  await p.emulateMedia({ media: 'screen' });
  // Print button warns about open gaps and calls window.print() only after confirming
  await p.evaluate(() => { window.__printed = 0; window.print = () => window.__printed++; });
  await p.click('#print'); await p.waitForTimeout(200);
  t(await p.isVisible('[role="alertdialog"]'), 'print warns while gaps are open');
  await p.keyboard.press('Escape'); await p.waitForTimeout(200);
  t(await p.evaluate(() => window.__printed) === 0, 'cancel does not print');
  t(p.errs.length === 0, 'no page errors: ' + p.errs.join(' | '));
  t((await p.evaluate(() => window.__writes.length)) === 0, 'no Supabase writes');
  await p.context().close();

  // 3. Empty profile: OI-1 gaps, nothing invented
  p = await open({ query: '?empty=1' });
  const about = await textOf(p, '.slide-about');
  t(/\[Society type not set/.test(about) && /We don't write this for you/.test(about), 'empty type/about show gaps');
  t(!/(business|film|music|sports|arts|religious|science|debating|community) (and|society)/i.test(about.replace(/\[.*?\]/g, '').replace(/Sample Film Society/g, '')), 'no invented society type');
  t((await p.$$('.slide-about .s-gap')).length >= 3, 'about slide gaps highlighted');
  t(/No packages saved for this event/.test(await textOf(p, '.slide-tiers')), 'no packages shows a gap');
  t(/\[Add expected attendance\]/.test(await textOf(p, '.slide-reach')), 'missing audience is a gap, not a number');
  t(/\[Add your president/.test(await textOf(p, '.slide-next')) && /\[Add your society's contact email\]/.test(await textOf(p, '.slide-next')), 'missing contact shows gaps');
  await p.screenshot({ path: path.join(OUT, 'deck-empty-gaps-laptop-light.png'), fullPage: true });
  t(p.errs.length === 0, 'no page errors (empty): ' + p.errs.join(' | '));
  await p.context().close();

  // 4. Browser fallback (before migration 20261216): society type/about from Set-up's local copy
  p = await open({ query: '?empty=1' });
  await p.evaluate(() => localStorage.setItem('sd-about:s1', JSON.stringify({ society_type: 'film_media', about: 'Local copy about text.' })));
  await p.reload(); await p.waitForSelector('.slide'); await p.waitForTimeout(300);
  t(/Local copy about text\./.test(await textOf(p, '.slide-about')), 'uses Set-up browser fallback for about');
  await p.context().close();

  // 5. Screenshots: phone light/dark, laptop dark
  for (const [name, o] of [['phone-light', { vp: { width: 390, height: 844 }, mobile: true }], ['phone-dark', { vp: { width: 390, height: 844 }, mobile: true, theme: 'dark' }], ['laptop-dark', { theme: 'dark' }]]) {
    p = await open(o);
    await p.screenshot({ path: path.join(OUT, `deck-${name}.png`), fullPage: true });
    t(p.errs.length === 0, `no page errors (${name})`);
    if (name.startsWith('phone')) t(await p.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1), `no sideways scroll (${name})`);
    await p.context().close();
  }

  t(n8n.length === 0, 'no n8n calls: ' + n8n.join(', '));
  await b.close();
  console.log(`deck builder: ${ok} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
})();
