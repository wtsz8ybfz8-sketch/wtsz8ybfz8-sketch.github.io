// Film Lab flow test: the jobs people do, with budgets. Run: node film-lab/tests/flow.mjs [base-url]
// Needs Playwright. In CI the browser comes from `npx playwright install chromium`; locally set CHROME_PATH (and CHROME_ARGS as JSON).
// Fails (exit 1) when a job breaks or takes more taps than its budget.
import { createRequire } from 'module';
import { fileURLToPath } from 'url';
import path from 'path';
const require = createRequire(import.meta.url);
const { chromium } = require(process.env.PLAYWRIGHT_PATH || 'playwright');
const fs = require('fs');
const HERE = path.dirname(fileURLToPath(import.meta.url)), URL0 = process.argv[2] || 'http://127.0.0.1:8765/film-lab/';
const PHOTO = path.join(HERE, 'exif-test.jpg');
const BUDGET = { clicksToInstagram: 3, tapToPictureMs: 15000 };   // taps after choosing photos: a film, Export, Save
const b = await chromium.launch({ executablePath: process.env.CHROME_PATH || undefined, args: process.env.CHROME_ARGS ? JSON.parse(process.env.CHROME_ARGS) : [] });
let fails = 0; const ok = (c, m, d = '') => { console.log(`${c ? 'PASS' : 'FAIL'}  ${m}${d ? '   [' + d + ']' : ''}`); if (!c) fails++; };
const meter = () => { window.__clicks = 0; addEventListener('click', (e) => { if (e.isTrusted) window.__clicks++; }, true); };
const idle = (p) => p.waitForFunction(() => !document.querySelector('#stage').classList.contains('busy') && document.querySelector('#after').naturalWidth > 0, null, { timeout: 120000 });

for (const [tag, vp] of [['phone', { viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true }], ['desktop', { viewport: { width: 1440, height: 900 } }]]) {
  // bypassCSP lets the test's own waits run under the app's content security policy; the app itself is unchanged
  const ctx = await b.newContext({ ...vp, acceptDownloads: true, bypassCSP: true }); await ctx.addInitScript(meter);
  const p = await ctx.newPage(); const errs = []; p.on('pageerror', (e) => errs.push(e.message));
  await p.goto(URL0);
  // 1. a file that isn't a photo stays on the start screen with a reason
  await p.setInputFiles('#pick', { name: 'IMG_0001.HEIC', mimeType: 'image/heic', buffer: Buffer.from('not really a photo') });
  await p.waitForFunction(() => /Couldn/.test(document.querySelector('#msg').textContent), null, { timeout: 15000 }).catch(() => {});
  ok(await p.evaluate(() => document.body.dataset.step === 'start' && /HEIC/.test(document.querySelector('#msg').textContent)), `${tag}: a photo that can't be opened stays on the start screen and says why`);
  // 2. open a photo, pick a film, export for Instagram
  await p.setInputFiles('#pick', [PHOTO]); await idle(p);
  for (const t of ['camera', 'film', 'light', 'lab', 'extras', 'frame']) { await p.click(`.tool[data-t=${t}]`); await p.waitForTimeout(150);
    const h = await p.evaluate(() => document.querySelector('#stage').getBoundingClientRect().height); ok(h >= vp.viewport.height * 0.35, `${tag}: the photo stays big in ${t}`, `${Math.round(h)} px`); }
  await p.click('.tool[data-t=film]'); await p.evaluate(() => { window.__clicks = 0; });
  const k = await p.$eval('#strip', (s) => [...s.querySelectorAll('.frame[data-k]')].find((f) => f.getAttribute('aria-pressed') !== 'true').dataset.k);
  const t0 = Date.now(); await p.click(`#strip .frame[data-k="${k}"]`); await p.waitForTimeout(100); await idle(p); const tap = Date.now() - t0;
  ok(tap <= BUDGET.tapToPictureMs, `${tag}: a film tap shows the sharp picture`, `${tap} ms`);
  await p.click('#export'); await p.waitForFunction(() => document.querySelector('#saveAll').getAttribute('aria-disabled') === 'false', null, { timeout: 120000 });
  if (tag === 'desktop') {
    const [dl] = await Promise.all([p.waitForEvent('download'), p.click('#saveAll')]); const f = await dl.path(), buf = fs.readFileSync(f);
    const clicks = await p.evaluate(() => window.__clicks); ok(clicks <= BUDGET.clicksToInstagram, `${tag}: photo to Instagram file in ${BUDGET.clicksToInstagram} taps or fewer`, `${clicks} taps`);
    const s = buf.toString('latin1'), exifAt = s.indexOf('Exif\0\0'), le = s.substr(exifAt + 6, 2) === 'II';
    let gps = false; if (exifAt > 0) { const t = exifAt + 6, u16 = (o) => le ? buf.readUInt16LE(t + o) : buf.readUInt16BE(t + o), u32 = (o) => le ? buf.readUInt32LE(t + o) : buf.readUInt32BE(t + o);
      const ifd = u32(4), n = u16(ifd); for (let i = 0; i < n; i++) if (u16(ifd + 2 + i * 12) === 0x8825) gps = true; }
    ok(exifAt > 0 && !gps, `${tag}: the saved photo keeps its camera data but not its location`);
    ok(s.includes('2019:06:01 18:30:00'), `${tag}: the saved photo keeps the date it was taken`);
    ok((s.match(/ICC_PROFILE/g) || []).length <= 1, `${tag}: the saved photo carries at most one colour profile`);
  }
  await p.click('#exClose');
  // 3. back and refresh keep the shoot
  await p.reload(); await p.waitForFunction(() => document.body.dataset.step === 'edit', null, { timeout: 30000 }).catch(() => {});
  ok(await p.evaluate(() => document.body.dataset.step === 'edit'), `${tag}: a refresh brings the photos back`);
  await idle(p); await p.goBack(); await p.waitForTimeout(500);
  ok(p.url().startsWith(URL0) && await p.evaluate(() => document.body.dataset.step === 'start'), `${tag}: back returns to the start screen inside Film Lab`, p.url());
  ok(!errs.length, `${tag}: no script errors`, errs.join(' | '));
  await ctx.close();
}
await b.close();
console.log(fails ? `\n${fails} failed` : '\nAll passed'); process.exit(fails ? 1 : 0);
