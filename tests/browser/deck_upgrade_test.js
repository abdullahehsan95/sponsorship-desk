// Make a deck upgrades (12 Dec): company research + tailored slides, 3 deck themes, logo and photo slots.
// Runs the real page against tests/browser/mock-deck.js, with /api/deck-tailor mocked per scenario.
// Usage: node tests/browser/deck_upgrade_test.js [site dir] [screenshot dir]
const { chromium } = require('playwright'); const fs = require('fs'), path = require('path');
const SITE = path.resolve(process.argv[2] || path.join(__dirname, '..', '..'));
const OUT = process.argv[3] || '/tmp/deck-upgrade-shots';
const MOCK = fs.readFileSync(path.join(__dirname, 'mock-deck.js'), 'utf8');
const D = require(path.join(SITE, 'deck-builder.js'));
const API = require(path.join(SITE, 'api', 'deck-tailor.js'));

let ok = 0, fail = 0;
const t = (c, m) => { c ? ok++ : (fail++, console.log('FAIL', m)); };

const RESULT = {
  brand_focus: 'A telecom brand that talks to young, mobile-first audiences.',
  recent_campaigns: ['Youth and music campaigns', 'Digital and data bundles for students', 'Cricket season promotions', 'extra one'],
  audience_overlap: 'Students who are heavy mobile and social media users.',
  cobrand_subtitle: 'Connecting students to film',
  why_points: ['Your audience is mobile-first students.', 'Film is shared on phones.', 'A festival gives on-ground sampling.', 'Fourth.', 'Fifth is cut.'],
  activation_ideas: [{ title: 'Data-free screening app', detail: 'Stream festival shorts without using data.' }, { title: 'Reel contest', detail: 'Best phone-shot reel wins.' }, 'Booth: SIM and bundle booth at the entrance', 'A fourth idea that is cut'],
  confidence: 'medium', caveat: 'General knowledge only.',
};

// 1. Pure checks (no browser)
(async function unit() {
  const base = { society: { name: 'Soc' }, profile: null, about: null, event: { id: 'e1', name: 'Fest', audience_size: 900 }, lead: null, packages: [] };
  const general = D.buildDeck(base);
  t(general.length === 6 && general.map(s => s.id).join() === 'cover,about,fit,tiers,reach,next', 'unit: general deck still 6 slides');
  const tl = D.normalizeTailor(RESULT, 'Jazz', 'Telecom');
  t(tl && tl.why_points.length === 4 && tl.activation_ideas.length === 3 && tl.campaigns.length === 4, 'unit: tailor result is capped (4 points, 3 ideas)');
  t(tl.activation_ideas[2].title === 'Booth' && /SIM/.test(tl.activation_ideas[2].detail), 'unit: "Title: detail" string idea is split');
  t(D.normalizeTailor({ why_points: [] }, 'Jazz') === null && D.normalizeTailor(RESULT, '') === null && D.normalizeTailor(null, 'X') === null, 'unit: empty or nameless result is rejected');
  t(D.normalizeTailor(Object.assign({}, RESULT, { confidence: 'certain' }), 'Jazz').confidence === 'low', 'unit: unknown confidence becomes low');
  const s = D.buildDeck(Object.assign({}, base, { tailor: tl }));
  t(s.map(x => x.id).join() === 'cover,about,fit,why,ideas,tiers,reach,next' && s.map(x => x.n).join() === '1,2,3,4,5,6,7,8', 'unit: tailored deck adds slides 4 and 5');
  t(s[0].items.some(i => i.key === 'cobrand' && i.ai && /^Jazz × Soc: Connecting students/.test(i.text)), 'unit: co-branded cover subtitle, marked AI');
  t(s[3].items.find(i => i.role === 'title').text === 'Why Jazz × Soc', 'unit: slide 4 title is "Why Jazz × Soc"');
  t(s[4].items.filter(i => i.role === 'idea').length === 3, 'unit: slide 5 has 3 activation ideas');
  const about = s[1].items;
  t(about.find(i => i.key === 'type').gap && about.find(i => i.key === 'about').gap, 'unit: tailoring never fills society type/about (OI-1)');
  t(D.aiLines(s, {}).length === 1 + 4 + 6, 'unit: every AI line is counted until edited, got ' + D.aiLines(s, {}).length);
  t(D.aiLines(s, { 'why:w0': 'Our own words' }).length === 10, 'unit: an edited AI line is no longer flagged');
  const txt = D.deckText(s, {});
  t(/Slide 4: Why Jazz × Soc/.test(txt) && /\[AI-suggested, check\]/.test(txt) && /Slide 8: Next Steps/.test(txt), 'unit: copied text marks AI lines and has 8 slides');
  const withLead = D.buildDeck(Object.assign({}, base, { lead: { company: 'Other Co', contact_name: 'Sam' }, tailor: tl }));
  t(!withLead[0].items.some(i => i.key === 'attn') && /Prepared for Jazz/.test(D.deckText(withLead, {})), 'unit: a different lead\'s contact is not put on a Jazz deck');
  t(JSON.stringify(D.fitSize(3000, 2000, 1200)) === '{"w":1200,"h":800}' && JSON.stringify(D.fitSize(800, 600, 1200)) === '{"w":800,"h":600}', 'unit: images shrink to 1200px max, never grow');
  t(D.THEMES.map(x => x[0]).join() === 'classic-navy,editorial-dark,campus-minimal', 'unit: 3 deck themes');

  // API helper, with fetch mocked: no key -> 503, no sign-in -> 401, good -> 200
  const call = async (method, headers, body, deps) => {
    const res = { headers: {}, setHeader(k, v) { this.headers[k] = v; }, end(b) { this.body = b; } };
    const req = { method, headers, body };
    await API.handler(req, res, deps); return { status: res.statusCode, json: JSON.parse(res.body) };
  };
  const fetchOk = async (url, o) => url.includes('/auth/v1/user')
    ? { ok: o.headers.Authorization === 'Bearer good', json: async () => ({ id: 'u1' }) }
    : { ok: true, json: async () => ({ choices: [{ message: { content: '<think>x</think>Here: ' + JSON.stringify(RESULT) } }] }) };
  t((await call('GET', {}, null, { fetch: fetchOk, key: 'k' })).status === 405, 'api: GET is refused');
  t((await call('POST', {}, { company: 'Jazz' }, { fetch: fetchOk, key: 'k' })).status === 401, 'api: needs a signed-in user');
  const off = await call('POST', { authorization: 'Bearer good' }, { company: 'Jazz' }, { fetch: fetchOk, key: '' });
  t(off.status === 503 && off.json.error === 'not_configured', 'api: 503 not_configured without a key');
  t((await call('POST', { authorization: 'Bearer good' }, { company: '' }, { fetch: fetchOk, key: 'k' })).status === 400, 'api: company required');
  const good = await call('POST', { authorization: 'Bearer good' }, { company: 'Jazz', society: { name: 'Soc' } }, { fetch: fetchOk, key: 'k', env: { DECK_TAILOR_MODEL: 'm' } });
  t(good.status === 200 && good.json.result.why_points.length === 5 && good.json.source === 'ai_general_knowledge', 'api: parses model JSON (think tags stripped)');
  const p = API.prompt({ company: 'Jazz', society: { name: 'Soc' } });
  t(/NOT SAVED\. Do not guess/.test(p[1].content) && /NO live web access/.test(p[0].content), 'api: prompt forbids guessing society facts and says no web access');
  // Settings: base URL default and override, model from DECK_TAILOR_MODEL or the first chat model listed
  t(API.baseUrl({}) === 'https://ai-120oss.devplusops.com/v1' && API.baseUrl({ DECK_TAILOR_BASE_URL: 'https://x.example/v1/ ' }) === 'https://x.example/v1', 'api: base URL default and override');
  const seen = [];
  const fetchModels = async (url, o) => {
    seen.push(url);
    if (url.includes('/auth/v1/user')) return { ok: true, json: async () => ({ id: 'u1' }) };
    if (url.endsWith('/models')) return { ok: true, json: async () => ({ data: [{ id: 'embed' }, { id: 'first-chat' }, { id: 'second-chat' }] }) };
    seen.push(JSON.parse(o.body).model);
    return { ok: true, json: async () => ({ choices: [{ message: { content: JSON.stringify(RESULT) } }] }) };
  };
  const auto = await call('POST', { authorization: 'Bearer good' }, { company: 'Jazz' }, { fetch: fetchModels, env: { DECK_TAILOR_API_KEY: 'k', DECK_TAILOR_BASE_URL: 'https://m.example/v1' } });
  t(auto.status === 200 && auto.json.model === 'first-chat' && seen.includes('https://m.example/v1/models') && seen.includes('https://m.example/v1/chat/completions'), 'api: no DECK_TAILOR_MODEL -> first chat model from /models (embed skipped)');
  seen.length = 0;
  await call('POST', { authorization: 'Bearer good' }, { company: 'Jazz' }, { fetch: fetchModels, env: { DECK_TAILOR_API_KEY: 'k', DECK_TAILOR_BASE_URL: 'https://m.example/v1' } });
  t(!seen.some(u => String(u).endsWith('/models')) && seen.includes('first-chat'), 'api: model choice cached between calls');
  seen.length = 0;
  const fixed = await call('POST', { authorization: 'Bearer good' }, { company: 'Jazz' }, { fetch: fetchModels, env: { DECK_TAILOR_API_KEY: 'k', DECK_TAILOR_MODEL: 'my-model' } });
  t(fixed.json.model === 'my-model' && !seen.some(u => String(u).endsWith('/models')) && seen.includes('https://ai-120oss.devplusops.com/v1/chat/completions'), 'api: DECK_TAILOR_MODEL wins, default base URL used');
  const noModels = await call('POST', { authorization: 'Bearer good' }, { company: 'Jazz' }, { fetch: async u => u.includes('/auth/') ? { ok: true, json: async () => ({ id: 'u' }) } : { ok: true, json: async () => ({ data: [{ id: 'embed' }] }) }, env: { DECK_TAILOR_API_KEY: 'k', DECK_TAILOR_BASE_URL: 'https://none.example/v1' } });
  t(noModels.status === 502 && noModels.json.error === 'no_model', 'api: no chat model listed -> 502 no_model');
  const offEnv = await call('POST', { authorization: 'Bearer good' }, { company: 'Jazz' }, { fetch: fetchModels, env: {} });
  t(offEnv.status === 503, 'api: no DECK_TAILOR_API_KEY in env -> 503');
  const bad = await call('POST', { authorization: 'Bearer good' }, { company: 'Jazz' }, { fetch: async (u) => u.includes('/auth/') ? { ok: true, json: async () => ({ id: 'u' }) } : { ok: false, status: 500 }, key: 'k', env: { DECK_TAILOR_MODEL: 'm' } });
  t(bad.status === 502, 'api: model failure is a 502');
  await browser();
})();

async function browser() {
  fs.mkdirSync(OUT, { recursive: true });
  const b = await chromium.launch();
  const n8n = [], apiCalls = [];
  let apiMode = 'ok';
  async function open({ query = '', vp = { width: 1366, height: 860 }, theme = 'light', mobile = false, ctx = null } = {}) {
    if (!ctx) {
      ctx = await b.newContext({ viewport: vp, deviceScaleFactor: 1, isMobile: mobile, hasTouch: mobile });
      await ctx.grantPermissions(['clipboard-read', 'clipboard-write'], { origin: 'http://localhost' });
      await ctx.addInitScript(th => { try { if (!sessionStorage.getItem('seeded')) { localStorage.setItem('sd-theme', th); sessionStorage.setItem('seeded', '1'); } } catch (e) {} }, theme);
      await ctx.route('**/*', r => {
        const u = r.request().url();
        if (u.includes('@supabase')) return r.fulfill({ contentType: 'application/javascript', body: MOCK });
        if (u.includes('n8n.devplusops.com')) { n8n.push(u); return r.fulfill({ status: 500, body: '' }); }
        if (u.startsWith('http://localhost/api/deck-tailor')) {
          apiCalls.push({ auth: r.request().headers().authorization, body: JSON.parse(r.request().postData() || '{}') });
          if (apiMode === 'off') return r.fulfill({ status: 503, contentType: 'application/json', body: '{"error":"not_configured"}' });
          if (apiMode === 'fail-once') { apiMode = 'ok'; return r.fulfill({ status: 502, contentType: 'application/json', body: '{"error":"model_error"}' }); }
          return r.fulfill({ contentType: 'application/json', body: JSON.stringify({ ok: true, company: 'Jazz', result: RESULT }) });
        }
        if (u.startsWith('http://localhost')) {
          const f = path.join(SITE, new URL(u).pathname);
          if (!fs.existsSync(f)) return r.fulfill({ status: 404, body: '' });
          return r.fulfill({ contentType: { html: 'text/html', css: 'text/css', js: 'application/javascript' }[path.extname(f).slice(1)] || 'text/plain', body: fs.readFileSync(f) });
        }
        return r.abort();
      });
    }
    const p = await ctx.newPage(); p.errs = []; p.on('pageerror', e => p.errs.push(e.message));
    await p.goto('http://localhost/deck-builder.html' + query); await p.waitForSelector('.slide', { timeout: 5000 }).catch(() => {});
    await p.waitForTimeout(300);
    return p;
  }
  const textOf = (p, sel) => p.$eval(sel, e => e.innerText);
  const count = (p, sel) => p.$$eval(sel, e => e.length);
  const pdfPages = pdf => (pdf.toString('latin1').match(/\/Type\s*\/Page[^s]/g) || []).length;

  // 2. General mode: blank tailor box keeps the 6-slide deck
  let p = await open();
  t(await p.isVisible('#tailor-card') && await p.isVisible('#tailor-go') && /Research & Tailor Slides/.test(await textOf(p, '#tailor-go')), 'tailor card and button shown');
  t(await count(p, '.slide') === 6, 'general deck: 6 slides');
  await p.click('#tailor-go'); await p.waitForTimeout(200);
  t(/Type a company name/.test(await textOf(p, '#tailor-msg')) && apiCalls.length === 0, 'blank company: friendly note, no research call');
  t(await count(p, '.slide') === 6 && await count(p, '.s-ai') === 0, 'blank company: deck unchanged');

  // 3. Research not switched on (503): Try again, deck stays general
  apiMode = 'off';
  await p.fill('#tailor-company', 'Jazz'); await p.click('#tailor-go'); await p.waitForTimeout(400);
  t(/isn't switched on/.test(await textOf(p, '#tailor-msg')), 'not configured: clear message');
  t(await p.isVisible('#tailor-msg button:has-text("Try again")'), 'not configured: Try again button');
  t(await count(p, '.slide') === 6 && !(await p.isVisible('#insights')), 'not configured: still the general deck');

  // 4. A failure, then Try again works
  apiMode = 'fail-once';
  await p.click('#tailor-msg button:has-text("Try again")'); await p.waitForTimeout(400);
  t(/couldn't research/.test(await textOf(p, '#tailor-msg')) && await p.isVisible('#tailor-msg button:has-text("Try again")'), 'model error: Try again shown');
  await p.fill('#tailor-industry', 'Telecom');
  await p.click('#tailor-msg button:has-text("Try again")'); await p.waitForTimeout(500);
  t(await count(p, '.slide') === 8, 'after Try again: tailored deck has 8 slides');
  const last = apiCalls[apiCalls.length - 1];
  t(last.auth === 'Bearer t' && last.body.company === 'Jazz' && last.body.industry === 'Telecom' && last.body.society.name === 'Sample Film Society', 'research request carries sign-in token, company, industry and society name');
  t(/Film and media/.test(last.body.society.type) && /short films/.test(last.body.society.about), 'research request sends only saved society facts');

  // 5. Insights card and tailored slides
  t(await p.isVisible('#insights') && /Sponsor Fit Insights · Jazz/.test(await textOf(p, '#insights')), 'Sponsor Fit Insights card shown');
  t(/AI-SUGGESTED · NOT VERIFIED/i.test(await textOf(p, '#insights')) && /not a live web search/.test(await textOf(p, '#insights')), 'insights labelled AI-suggested, not verified, not live web');
  t(/Jazz × Sample Film Society: Connecting students to film/.test(await textOf(p, '.slide-cover')) && /Prepared for Jazz/.test(await textOf(p, '.slide-cover')), 'slide 1: co-branded subtitle');
  t(/Why Jazz × Sample Film Society/.test(await textOf(p, '.slide-why')) && await count(p, '.slide-why .s-bullet') === 4, 'slide 4: Why Jazz × Society with 4 points');
  t(await count(p, '.slide-ideas .s-idea') === 3 && /Reel contest/.test(await textOf(p, '.slide-ideas')), 'slide 5: 3 activation ideas');
  t(await p.$$eval('.db-slide', els => els.map(e => e.dataset.slide).join()) === 'cover,about,fit,why,ideas,tiers,reach,next', 'slide order with tailoring');
  t(await count(p, '.slide-why .s-ai-tag') === 1 && await count(p, '.slide-ideas .s-ai-tag') === 1 && await count(p, '.slide-cover .s-ai-tag') === 1, 'AI-suggested tag on slides 1, 4 and 5');
  t(await count(p, '.slide-tiers .s-ai-tag') === 0 && await count(p, '.slide-about .s-ai-tag') === 0, 'no AI tag on society-data slides');
  t(/screen and make short films/.test(await textOf(p, '.slide-about')) && /Film and media society/.test(await textOf(p, '.slide-about')), 'about slide still from saved data');
  t(await count(p, '.slide .s-unchecked') === 11, 'unchecked AI lines underlined, got ' + await count(p, '.slide .s-unchecked'));
  await p.click('.slide-why [data-k="why:w0"]'); await p.keyboard.press('Control+A'); await p.keyboard.type('Students stream films on their phones.'); await p.waitForTimeout(100);
  t(await count(p, '.slide .s-unchecked') === 10, 'editing an AI line clears its mark');
  await p.click('#copy'); await p.waitForTimeout(200);
  const clip = await p.evaluate(() => navigator.clipboard.readText());
  t(/Slide 4: Why Jazz × Sample Film Society/.test(clip) && /\[AI-suggested, check\]/.test(clip) && /Students stream films on their phones\.(?! \[AI)/.test(clip), 'copied text: AI marks, edits unmarked');
  await p.evaluate(() => scrollTo(0, 0)); await p.waitForTimeout(150);
  await p.screenshot({ path: path.join(OUT, 'deck-tailored-laptop-light.png'), fullPage: true });

  // Print warns about unchecked AI lines (after the gaps warning)
  await p.evaluate(() => { window.__printed = 0; window.print = () => window.__printed++; });
  await p.click('#print'); await p.waitForTimeout(200);
  await p.click('[role="alertdialog"] button:has-text("Print anyway")'); await p.waitForTimeout(250);
  t(/AI-suggested line/.test(await textOf(p, '[role="alertdialog"]')), 'print warns about unchecked AI lines');
  await p.click('[role="alertdialog"] button:has-text("Print anyway")'); await p.waitForTimeout(200);
  t(await p.evaluate(() => window.__printed) === 1, 'print goes ahead after both confirmations');

  // Tailoring and its edits survive a reload
  await p.reload(); await p.waitForSelector('.slide'); await p.waitForTimeout(300);
  t(await count(p, '.slide') === 8 && await p.inputValue('#tailor-company') === 'Jazz' && await p.isVisible('#insights'), 'tailoring survives reload');
  t((await textOf(p, '.slide-why [data-k="why:w0"]')) === 'Students stream films on their phones.', 'tailored edit survives reload');

  // 6. Themes: switch, persist, print with exact colours, one slide per landscape page
  const coverBg = () => p.$eval('.slide-cover', e => getComputedStyle(e).backgroundImage + getComputedStyle(e).backgroundColor);
  t(await p.getAttribute('#slides', 'data-theme') === 'classic-navy' && await p.getAttribute('[data-deck-theme="classic-navy"]', 'aria-pressed') === 'true', 'default theme Classic Navy');
  const bgs = {};
  for (const [k] of D.THEMES) {
    await p.click(`[data-deck-theme="${k}"]`); await p.waitForTimeout(100);
    bgs[k] = await coverBg();
    t(await p.getAttribute('#slides', 'data-theme') === k && await p.getAttribute(`[data-deck-theme="${k}"]`, 'aria-pressed') === 'true', 'theme switch: ' + k);
    await p.evaluate(() => scrollTo(0, 0)); await p.waitForTimeout(150);
    await p.screenshot({ path: path.join(OUT, `deck-theme-${k}-laptop.png`), clip: { x: 0, y: 0, width: 1366, height: 2400 }, fullPage: true });
  }
  t(new Set(Object.values(bgs)).size === 3, 'each theme gives the cover a different look');
  await p.reload(); await p.waitForSelector('.slide'); await p.waitForTimeout(300);
  t(await p.getAttribute('#slides', 'data-theme') === 'campus-minimal', 'theme choice survives reload');
  await p.click('[data-deck-theme="editorial-dark"]');
  await p.emulateMedia({ media: 'print' });
  t(await p.$eval('.slide-cover', e => getComputedStyle(e).printColorAdjust) === 'exact', 'print-color-adjust: exact on slides');
  t(!(await p.isVisible('#tailor-card')) && !(await p.isVisible('.db-photos')) && !(await p.isVisible('.s-ai-tag')), 'print hides tailor card, photo slots and AI tags');
  let pdf = await p.pdf({ preferCSSPageSize: true, printBackground: true });
  fs.writeFileSync(path.join(OUT, 'deck-tailored-editorial-dark.pdf'), pdf);
  t(pdfPages(pdf) === 8, 'tailored PDF: 8 pages, one per slide, got ' + pdfPages(pdf));
  const box = pdf.toString('latin1').match(/\/MediaBox\s*\[\s*0 0 ([\d.]+) ([\d.]+)\s*\]/);
  t(box && Number(box[1]) > Number(box[2]), 'PDF pages are landscape');
  await p.emulateMedia({ media: 'screen' });

  // 7. Logo and photos: compressed in the browser to 1200px max, Remove works, PDF stays small
  const bigPng = async (w, h, alpha) => Buffer.from((await p.evaluate(([w, h, alpha]) => {
    const c = document.createElement('canvas'); c.width = w; c.height = h; const g = c.getContext('2d');
    if (!alpha) { const gr = g.createLinearGradient(0, 0, w, h); gr.addColorStop(0, '#c4553a'); gr.addColorStop(1, '#1c2b4a'); g.fillStyle = gr; g.fillRect(0, 0, w, h); }
    for (let i = 0; i < 400; i++) { g.fillStyle = `hsl(${i * 37 % 360},70%,${30 + i % 40}%)`; g.beginPath(); g.arc((i * 997) % w, (i * 631) % h, 20 + i % 90, 0, 7); g.fill(); }
    return c.toDataURL('image/png').split(',')[1];
  }, [w, h, alpha])), 'base64');
  await p.click('#photos summary');
  const logo = await bigPng(2400, 1600, true), ph1 = await bigPng(4000, 3000, false), ph2 = await bigPng(3000, 4000, false);
  t(ph1.length > 1e6, 'test photo is large before compression (' + Math.round(ph1.length / 1024) + ' KB)');
  await p.setInputFiles('#img-logo', { name: 'logo.png', mimeType: 'image/png', buffer: logo });
  await p.setInputFiles('#img-photo1', { name: 'event.png', mimeType: 'image/png', buffer: ph1 });
  await p.setInputFiles('#img-photo2', { name: 'audience.png', mimeType: 'image/png', buffer: ph2 });
  await p.waitForTimeout(1200);
  const dims = await p.$$eval('.slide img', els => els.map(e => [e.closest('.slide').className, e.naturalWidth, e.naturalHeight, getComputedStyle(e).objectFit, e.src.slice(0, 23)]));
  t(dims.length === 3 && dims.every(d => Math.max(d[1], d[2]) <= 1200), 'every image is at most 1200px: ' + dims.map(d => d[1] + 'x' + d[2]).join(', '));
  t(dims.find(d => /slide-cover/.test(d[0]))[3] === 'contain' && dims.filter(d => !/slide-cover/.test(d[0])).every(d => d[3] === 'cover'), 'logo uses object-fit contain, photos cover');
  t(dims.filter(d => !/slide-cover/.test(d[0])).every(d => d[4] === 'data:image/jpeg;base64,'), 'photos are re-encoded as JPEG');
  t(await count(p, '.slide-about.has-photo .s-photo') === 1 && await count(p, '.slide-fit.has-photo .s-photo') === 1 && await count(p, '.slide-cover .s-logo') === 1, 'logo on slide 1, photo 1 on slide 2, photo 2 on slide 3');
  const kb = await p.evaluate(() => ['logo', 'photo1', 'photo2'].map(s => JSON.parse(localStorage.getItem('sd-deck-img:s1:' + s) || 'null')).map(x => x && x.bytes));
  t(kb.every(x => x && x < 600 * 1024), 'compressed sizes kept small: ' + kb.map(x => Math.round(x / 1024) + ' KB').join(', '));
  await p.reload(); await p.waitForSelector('.slide'); await p.waitForTimeout(400);
  t(await count(p, '.slide img') === 3 && await p.isVisible('[data-remove="photo1"]'), 'images survive reload (this browser only)');
  await p.evaluate(() => scrollTo(0, 0)); await p.waitForTimeout(150);
  await p.screenshot({ path: path.join(OUT, 'deck-photos-editorial-dark-laptop.png'), fullPage: true });
  await p.click('[data-deck-theme="classic-navy"]');
  await p.evaluate(() => scrollTo(0, 0)); await p.waitForTimeout(150);
  await p.screenshot({ path: path.join(OUT, 'deck-photos-classic-navy-laptop.png'), fullPage: true });
  await p.emulateMedia({ media: 'print' });
  pdf = await p.pdf({ preferCSSPageSize: true, printBackground: true });
  fs.writeFileSync(path.join(OUT, 'deck-tailored-photos-classic-navy.pdf'), pdf);
  t(pdfPages(pdf) === 8 && pdf.length < 10 * 1024 * 1024, `PDF with 3 images: ${pdfPages(pdf)} pages, ${(pdf.length / 1024 / 1024).toFixed(2)} MB (< 10 MB)`);
  await p.emulateMedia({ media: 'screen' });
  await p.click('[data-remove="photo1"]'); await p.waitForTimeout(200);
  t(await count(p, '.slide-about .s-photo') === 0 && !(await p.evaluate(() => localStorage.getItem('sd-deck-img:s1:photo1'))) && !(await p.isVisible('[data-remove="photo1"]')), 'Remove takes the photo off the slide and out of the browser');
  t(p.errs.length === 0, 'no page errors: ' + p.errs.join(' | '));
  t((await p.evaluate(() => window.__writes.length)) === 0, 'no Supabase writes (tailoring, themes, photos)');

  // 8. Back to the general deck
  await p.click('#tailor-clear'); await p.waitForTimeout(250);
  t(await count(p, '.slide') === 6 && !(await p.isVisible('#insights')) && await count(p, '.s-ai') === 0, 'Back to the general deck: 6 slides, no AI lines');
  t(/Prepared for our sponsors/.test(await textOf(p, '.slide-cover')), 'general cover restored');

  // 9. Picking a lead fills the tailor box; picking another lead drops a different tailored company
  await p.selectOption('#lead', 'l1'); await p.waitForTimeout(200);
  t(await p.inputValue('#tailor-company') === 'Northwind Telecom', 'picking a lead fills the company box');
  await p.evaluate(() => scrollTo(0, 0)); await p.waitForTimeout(150);
  await p.screenshot({ path: path.join(OUT, 'deck-general-laptop-light.png'), fullPage: true });
  await p.context().close();

  // 10. Phone and dark mode with tailoring + photos: no sideways scroll, no errors
  for (const [name, o] of [['phone-light', { vp: { width: 390, height: 844 }, mobile: true }], ['phone-dark', { vp: { width: 390, height: 844 }, mobile: true, theme: 'dark' }], ['laptop-dark', { theme: 'dark' }]]) {
    apiMode = 'ok';
    p = await open(o);
    await p.fill('#tailor-company', 'Jazz'); await p.click('#tailor-go'); await p.waitForTimeout(500);
    t(await count(p, '.slide') === 8, `tailored on ${name}`);
    await p.evaluate(() => scrollTo(0, 0)); await p.waitForTimeout(150);
    await p.screenshot({ path: path.join(OUT, `deck-tailored-${name}.png`), fullPage: true });
    if (name.startsWith('phone')) t(await p.evaluate(() => window.innerWidth === 390 && document.documentElement.scrollWidth <= 391), `no sideways scroll at 390px (${name}): ` + await p.evaluate(() => window.innerWidth + '/' + document.documentElement.scrollWidth));
    t(p.errs.length === 0, `no page errors (${name}): ` + p.errs.join(' | '));
    await p.context().close();
  }

  t(n8n.length === 0, 'no n8n calls: ' + n8n.join(', '));
  await b.close();
  console.log(`deck upgrades: ${ok} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
}
