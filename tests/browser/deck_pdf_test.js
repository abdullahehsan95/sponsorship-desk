// Deck builder: saved logo/photos (storage) and "Save PDF to files". Runs against tests/browser/mock-deck.js.
// Usage: node tests/browser/deck_pdf_test.js [site dir] [screenshot dir]
const { chromium } = require('playwright'); const fs = require('fs'), path = require('path');
const SITE = path.resolve(process.argv[2] || path.join(__dirname, '..', '..'));
const OUT = process.argv[3] || '/tmp/deck-shots';
const MOCK = fs.readFileSync(path.join(__dirname, 'mock-deck.js'), 'utf8');
let ok = 0, fail = 0;
const t = (c, m) => { c ? ok++ : (fail++, console.log('FAIL', m)); };
(async () => {
  fs.mkdirSync(OUT, { recursive: true });
  const b = await chromium.launch();
  async function open(query = '') {
    const ctx = await b.newContext({ viewport: { width: 1366, height: 860 }, deviceScaleFactor: 1, acceptDownloads: true });
    await ctx.route('**/*', r => {
      const u = r.request().url();
      if (u.includes('@supabase')) return r.fulfill({ contentType: 'application/javascript', body: MOCK });
      if (u.startsWith('http://localhost')) {
        const f = path.join(SITE, new URL(u).pathname);
        if (!fs.existsSync(f)) return r.fulfill({ status: 404, body: '' });
        return r.fulfill({ contentType: { html: 'text/html', css: 'text/css', js: 'application/javascript' }[path.extname(f).slice(1)] || 'text/plain', body: fs.readFileSync(f) });
      }
      if (u.startsWith('data:') || u.startsWith('blob:')) return r.continue();
      return r.abort();
    });
    const p = await ctx.newPage(); p.errs = []; p.on('pageerror', e => p.errs.push(e.message));
    p.on('console', m => { if (m.type()==='warning') console.log('WARN', m.text()); if (m.type() === 'error' && !/Failed to load resource|ERR_FAILED/.test(m.text())) p.errs.push('console: ' + m.text()); });
    await p.goto('http://localhost/deck-builder.html' + query); await p.waitForSelector('.slide', { timeout: 5000 }).catch(() => {});
    await p.waitForTimeout(600);
    return p;
  }

  // 1. Saved assets load from files: logo yes, photo1 removed by a newer .none marker
  let p = await open('?assets=1');
  t(await p.$('.slide-cover .s-logo img'), 'saved logo shows on the cover');
  t(!(await p.$('.slide-about .s-photo')), 'photo removed by newer marker stays removed');
  t(/saved/.test(await p.textContent('#size-logo')), 'logo slot says saved, got ' + await p.textContent('#size-logo'));
  t((await p.evaluate(() => window.__writes.length)) === 0, 'loading makes no writes');

  // 2. Uploading a photo saves it to deck-assets
  const img = path.join(OUT, 'tiny.png');
  fs.writeFileSync(img, Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAYAAABytg0kAAAAFklEQVR4nGP8z8Dwn4GBgYGJAQoAAB8EAgFm0b6WAAAAAElFTkSuQmCC', 'base64'));
  await p.setInputFiles('#img-photo2', img); await p.waitForTimeout(600);
  let w = await p.evaluate(() => window.__writes);
  t(w.some(x => x[0] === 'upload' && /^s1\/deck-assets\/photo2-\d+\.jpg$/.test(x[1])), 'photo upload goes to deck-assets, got ' + JSON.stringify(w));
  t(await p.$('.slide-fit .s-photo img'), 'uploaded photo shows on slide 3');
  // Remove writes a .none marker
  await p.click('[data-remove="photo2"]'); await p.waitForTimeout(300);
  w = await p.evaluate(() => window.__writes);
  t(w.some(x => x[0] === 'upload' && /photo2-\d+\.none$/.test(x[1])), 'remove saves a marker');

  // 3. Save PDF to files
  await p.click('#save-pdf');
  // confirm dialogs for gaps/AI lines, if any
  for (let i = 0; i < 3; i++) { await p.waitForTimeout(300); const c = await p.$('.sd-modal [data-sd=yes]'); if (c) { await c.click(); await p.waitForTimeout(200); } }
  await p.waitForFunction(() => window.__writes.some(x => x[1] === 'uploaded_files'), null, { timeout: 30000 }).catch(() => {});
  w = await p.evaluate(() => window.__writes);
  const pdfUp = w.find(x => x[0] === 'upload' && /\.pdf$/.test(x[1]));
  const row = w.find(x => x[1] === 'uploaded_files');
  t(pdfUp && pdfUp[2] === 'application/pdf' && pdfUp[3] > 20000, 'PDF uploaded, size ' + (pdfUp && pdfUp[3]));
  t(row && row[2].kind === 'deck' && /^Sponsorship deck - General - Student Film Festival\.pdf$/.test(row[2].file_name) && row[2].storage_path === pdfUp[1], 'uploaded_files row ' + JSON.stringify(row && row[2]));
  t(/Add deck link/.test(await p.textContent('#pdf-msg')), 'message points to Add deck link');
  // Pull the PDF out and save it for a look
  const b64 = await p.evaluate(async (k) => { const bl = window.__files[k]; const buf = new Uint8Array(await bl.arrayBuffer()); let s = ''; for (const c of buf) s += String.fromCharCode(c); return btoa(s); }, pdfUp && pdfUp[1]);
  fs.writeFileSync(path.join(OUT, 'deck.pdf'), Buffer.from(b64, 'base64'));
  t(Buffer.from(b64, 'base64').toString('latin1').startsWith('%PDF'), 'file is a PDF');
  t(!(await p.evaluate(() => document.body.classList.contains('db-exporting'))), 'export class removed');
  t(p.errs.length === 0, 'no page errors: ' + p.errs.join(' | '));
  await p.screenshot({ path: path.join(OUT, 'after-save.png'), fullPage: false });
  for (const th of ['classic-navy', 'editorial-dark', 'campus-minimal']) {
    await p.click(`[data-deck-theme="${th}"]`); await p.waitForTimeout(150);
    const el = await p.$('.db-slide[data-slide="tiers"] .slide'); await el.screenshot({ path: path.join(OUT, `tiers-${th}.png`) });
    const c = await p.$('.db-slide[data-slide="cover"] .slide'); await c.screenshot({ path: path.join(OUT, `cover-${th}.png`) });
  }
  await b.close();
  console.log(`deck pdf test: ${ok} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
})();
