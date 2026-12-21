{
const E = FilmEngine, BODIES = E.BODIES, STOCKS = E.STOCKS;
const MAX_EDGE = 4032;            // iPhone 12MP width; Safari caps a canvas at 16.7MP
const $ = (s) => document.querySelector(s);
const pick = $('#pick'), status = $('#status'), results = $('#results');
const isTouch = matchMedia('(pointer: coarse)').matches;
if (!isTouch) $('#save').textContent = 'Download';
const st = { body: 'contax_t2', stock: 'portra400', scanner: 'frontier', push: 0, border: 'none', frame: 'camera', flash: 'auto', soft: 2, date: 'off', dust: 'off', leak: 'off', expo: 'auto', camEv: 0, expired: 0 };
try { Object.assign(st, JSON.parse(localStorage.getItem('filmlab3') || '{}')); } catch {}
{ const MOVED = { canon_ae1p: 'sureshot', flash_ps: 'natura', k1000: 'ae1', fm2: 'ae1' }; if (MOVED[st.body]) st.body = MOVED[st.body]; }   // cameras renamed or replaced 21 Dec 2026
if (!BODIES[st.body]) st.body = 'contax_t2';
if (!STOCKS[st.stock]) st.stock = BODIES[st.body].stock;
let files = [], meta = [], outputs = [], jid = 0;
const jobs = new Map(); let worker;
// if the developer crashes (most often a full-size photo running out of memory on a phone), fail what it held
// and start a fresh one, so the next develop still works
function startWorker() {
  worker = new Worker('worker.js?v=20261221h');
  worker.onmessage = (e) => { const j = jobs.get(e.data.id); jobs.delete(e.data.id); e.data.error ? j.no(new Error(e.data.error)) : j.ok(e.data); };
  worker.onerror = (e) => { e.preventDefault && e.preventDefault(); const err = new Error(e.message || 'the developer stopped'); for (const j of jobs.values()) j.no(err); jobs.clear(); worker.terminate(); startWorker(); };
}
startWorker();
const run = (fr, seed, stock) => new Promise((ok, no) => { const id = ++jid; jobs.set(id, { ok, no });
  worker.postMessage({ id, pixels: fr.pixels, w: fr.w, h: fr.h, body: st.body, stock: stock || st.stock, opts: { ...fr.opts, seed, scanner: st.scanner, push: st.push, camEv: st.camEv, expired: st.expired, flash: st.flash, soft: st.soft, auto: st.expo !== 'off', trim: TRIM[st.expo] || 0 } }, [fr.pixels.buffer]); });
const save = () => { try { localStorage.setItem('filmlab3', JSON.stringify(st)); } catch {} };
const TRIM = { dark: -0.5, bright: 0.5 };   // lab exposure: Darker / Brighter print half a stop either side of Auto
const okStock = (b, s) => !BODIES[b].stocks || BODIES[b].stocks.includes(s);

// ---- JPEG metadata: EXIF exposure (FunSaver's fixed shutter), the EXIF block to keep, P3 profile
function readMeta(buf) {
  const v = new DataView(buf), m = { ev100: null, app1: null, p3: false, icc: [] };
  if (v.byteLength < 4 || v.getUint16(0) !== 0xFFD8) return m;
  let p = 2;
  while (p + 4 < v.byteLength) {
    if (v.getUint8(p) !== 0xFF) break;
    const mk = v.getUint8(p + 1), len = v.getUint16(p + 2);
    if (mk === 0xDA) break;
    if (mk === 0xE1 && v.getUint32(p + 4) === 0x45786966 && !m.app1) { m.app1 = new Uint8Array(buf.slice(p, p + 2 + len)); m.ev100 = exifEv(v, p + 10); }
    if (mk === 0xE2) { const s = new Uint8Array(buf, p + 4, len - 2); m.p3 = m.p3 || hasP3(s); if (String.fromCharCode(...s.subarray(0, 11)) === 'ICC_PROFILE') m.icc.push(new Uint8Array(buf.slice(p, p + 2 + len))); }
    p += 2 + len;
  }
  return m;
}
function hasP3(s) { let a = ''; for (let i = 0; i < s.length; i++) a += String.fromCharCode(s[i]); return /Display P3/.test(a) || /Display P3/.test(a.replace(/\0/g, '')); }
function exifEv(v, t) {
  try {
    const le = v.getUint16(t) === 0x4949, u16 = (o) => v.getUint16(t + o, le), u32 = (o) => v.getUint32(t + o, le);
    const tags = (ifd) => { const n = u16(ifd), r = {}; for (let i = 0; i < n; i++) { const e = ifd + 2 + i * 12; r[u16(e)] = e; } return r; };
    const ifd0 = tags(u32(4)); if (!ifd0[0x8769]) return null;
    const ex = tags(u32(ifd0[0x8769] + 8)), rat = (e) => { const o = u32(e + 8); return u32(o) / u32(o + 4); };
    const T = rat(ex[0x829A]), Nf = rat(ex[0x829D]), iso = u16(ex[0x8827] + 8);
    return Math.log2(Nf * Nf / T) - Math.log2(iso / 100);
  } catch { return null; }
}
function exifUpright(app1) {
  const b = app1.slice(), v = new DataView(b.buffer), t = 10, le = v.getUint16(t) === 0x4949;
  try { const ifd = t + v.getUint32(t + 4, le), n = v.getUint16(ifd, le);
    for (let i = 0; i < n; i++) { const e = ifd + 2 + i * 12; if (v.getUint16(e, le) === 0x0112) v.setUint16(e + 8, 1, le); } } catch {}
  return b;
}
// every JPEG we hand out (preview, thumbnails, export) carries the source's colour profile when the pixels are Display P3,
// so the wide-gamut numbers the engine wrote are read as P3 and not as sRGB. Exports also keep the original EXIF.
async function jpeg(canvas, q, i, full) {
  const blob = await new Promise((ok) => canvas.toBlob(ok, 'image/jpeg', q)), m = meta[i];
  const parts = []; if (full && m.app1) parts.push(exifUpright(m.app1)); if (m.p3 && m.icc.length) parts.push(...m.icc);
  if (!parts.length) return blob;
  const j = new Uint8Array(await blob.arrayBuffer());
  return new Blob([j.subarray(0, 2), ...parts, j.subarray(2)], { type: 'image/jpeg' });
}
// ---- read a photo into the camera's frame (3:2 or 6x6) at a given long edge
let firstBmp = null;   // a promise of the first photo's decoded bitmap, shared by the preview and the thumbnails
// Draw part of a bitmap and read its pixels back. willReadFrequently keeps the canvas in memory rather than on the
// graphics card: Chrome can hand back a blank (all transparent) read from a GPU canvas, which develops as flat black.
function readPixels(bmp, sx, sy, sw, sh, w, h, cs) {
  const c = document.createElement('canvas'); c.width = w; c.height = h;
  let ctx; try { ctx = c.getContext('2d', { colorSpace: cs, willReadFrequently: true }); } catch { ctx = c.getContext('2d', { willReadFrequently: true }); }
  ctx.drawImage(bmp, sx, sy, sw, sh, 0, 0, w, h);
  let d; try { d = ctx.getImageData(0, 0, w, h, { colorSpace: cs }); } catch { d = ctx.getImageData(0, 0, w, h); }
  c.width = c.height = 0;
  return d;
}
// a read where every pixel is the same (most often all transparent, or all black) means the browser drew nothing
const flat = (d) => { const a = new Uint32Array(d.data.buffer, d.data.byteOffset, d.data.length >> 2), v = a[0]; for (let i = 1; i < a.length; i++) if (a[i] !== v) return false; return true; };
async function frameOf(i, edge) {
  if (i === 0 && !firstBmp) firstBmp = createImageBitmap(files[0]);
  const bmp = i === 0 ? await firstBmp : await createImageBitmap(files[i]);
  const s = Math.min(1, edge / Math.max(bmp.width, bmp.height));
  const W = Math.round(bmp.width * s), H = Math.round(bmp.height * s), f = st.frame === 'camera' ? E.frameFor(W, H, BODIES[st.body].aspect) : { w: W, h: H, ox: 0, oy: 0 };   // Original keeps the photo's own shape
  const cs = meta[i].p3 ? 'display-p3' : 'srgb';   // read the file's own numbers, as filmcam.py does
  let d = readPixels(bmp, f.ox / s, f.oy / s, f.w / s, f.h / s, f.w, f.h, cs);
  if (i !== 0 && bmp.close) bmp.close();
  if (flat(d)) { // second try: let the decoder do the scaling, then copy without any resampling
    const small = await createImageBitmap(files[i], { resizeWidth: W, resizeHeight: H, resizeQuality: 'high' });
    d = readPixels(small, f.ox, f.oy, f.w, f.h, f.w, f.h, cs); if (small.close) small.close();
    if (flat(d) && d.data[3] === 0) throw new Error('the browser gave back a blank copy of the photo');   // a truly one-colour photo still develops
  }
  return { pixels: d.data, w: f.w, h: f.h, opts: { W, H, ox: f.ox, oy: f.oy, ev100: meta[i].ev100, p3: meta[i].p3, leak: st.leak === 'on', dateText: st.date === 'on' ? stamp(files[i].lastModified) : null } };
}
const blobOf = (c, q) => new Promise((ok) => c.toBlob(ok, 'image/jpeg', q));   // untagged: only for the sRGB 'before' picture
const stamp = (ms) => { const d = new Date(ms); return `'${String(d.getFullYear()).slice(2)}  ${d.getMonth() + 1}  ${d.getDate()}`; };

// ---- scanner dust and emulsion scratches, drawn after the border is composited so they cross the rebate too.
// Light leak and the date-back imprint are exposed on the film itself, so they live in the engine (before the curve).
function finish(c, n) {
  if (st.dust !== 'on') return c;
  const x = c.getContext('2d'), w = c.width, h = c.height, big = Math.max(w, h), rnd = mulberry(n * 977 + w);
  x.save(); x.globalAlpha = 0.8; x.fillStyle = '#f3efe6';   // dust blocks light on the negative, so it scans white
  for (let i = 0; i < 45; i++) { const r = big * (0.0003 + rnd() * rnd() * 0.0016); x.beginPath(); x.arc(rnd() * w, rnd() * h, r, 0, 6.283); x.fill(); }
  x.strokeStyle = '#f3efe6'; x.lineCap = 'round';
  for (let i = 0; i < 2; i++) { // fibres and hairs: thin white curls
    const len = big * (0.02 + rnd() * 0.05), a = rnd() * 6.283, px = rnd() * w, py = rnd() * h;
    x.lineWidth = Math.max(1, big * 0.0004); x.beginPath(); x.moveTo(px, py);
    x.quadraticCurveTo(px + Math.cos(a + 1) * len * 0.6, py + Math.sin(a + 1) * len * 0.6, px + Math.cos(a) * len, py + Math.sin(a) * len); x.stroke();
  }
  // Scratches run the length of the film (cassette lips and rollers), so they are straight and parallel to the long edge.
  // Base-side scratches scatter light and scan white; emulsion scratches strip dye or silver and scan dark.
  const along = w >= h, mono = !!STOCKS[st.stock].mono, ns = 1 + (rnd() < 0.5 ? 1 : 0);
  x.lineWidth = Math.max(1, big * 0.00035); x.lineCap = 'butt';
  for (let i = 0; i < ns; i++) {
    x.strokeStyle = rnd() < 0.7 ? 'rgba(245,242,235,.5)' : mono ? 'rgba(8,8,8,.5)' : 'rgba(70,34,6,.45)';
    const t = rnd(), drift = (rnd() - 0.5) * 0.004 * big; x.beginPath();
    if (along) { x.moveTo(0, t * h); x.lineTo(w, t * h + drift); } else { x.moveTo(t * w, 0); x.lineTo(t * w + drift, h); }
    x.stroke();
  }
  x.restore(); return c;
}
// ---- film borders: filed-out black carrier, full strip with perforations and edge print, or a white print border
function bordered(r, kind, n) {
  const src = document.createElement('canvas'); src.width = r.w; src.height = r.h;
  src.getContext('2d').putImageData(new ImageData(r.pixels, r.w, r.h), 0, 0);
  if (kind === 'none') return finish(src, n);
  const body = BODIES[st.body], stock = STOCKS[st.stock], port = r.h > r.w;
  const L = port ? r.h : r.w, S = port ? r.w : r.h;                 // film runs along the long edge
  const mm = L / body.frame_mm, sq = body.frame_mm > 40;   // 120 roll film: no perforations
  let padL, padS;
  if (kind === 'white') padL = padS = Math.round(S * 0.05);
  else if (kind === 'black') padL = padS = Math.round(mm * 1.2);
  else { padL = Math.round(mm * 2); padS = Math.round(sq ? mm * 2.5 : mm * 5.5); }
  const c = document.createElement('canvas'); c.width = L + 2 * padL; c.height = S + 2 * padS;
  const x = c.getContext('2d');
  x.fillStyle = kind === 'white' ? '#f6f4ef' : '#070707'; x.fillRect(0, 0, c.width, c.height);
  if (port) { x.save(); x.translate(padL, padS + S); x.rotate(-Math.PI / 2); x.drawImage(src, 0, 0); x.restore(); }
  else x.drawImage(src, padL, padS);
  free(src);
  if (kind === 'black') { // a filed carrier is never a clean rectangle
    x.fillStyle = '#070707'; const rnd = mulberry(n + 7);
    for (let i = 0; i < 40; i++) {
      x.fillRect(padL + rnd() * L, padS - 1, mm * (0.2 + rnd()), mm * 0.15 * rnd() + 1);
      x.fillRect(padL + rnd() * L, padS + S - mm * 0.15 * rnd(), mm * (0.2 + rnd()), mm * 0.2);
    }
  }
  if (kind === 'black') { // light through the filed-out carrier: orange C-41 mask, or clear B&W base
    const mono = !!stock.mono, rgb = mono ? '232,232,228' : '255,120,34', a0 = mono ? 0.22 : 0.34, g = mm * 1.1;
    for (const [gx0, gy0, gx1, gy1, rx, ry, rw, rh] of [[0, padS - g, 0, padS, padL, padS - g, L, g], [0, padS + S + g, 0, padS + S, padL, padS + S, L, g], [padL - g, 0, padL, 0, padL - g, padS, g, S], [padL + L + g, 0, padL + L, 0, padL + L, padS, g, S]]) {
      const gr = x.createLinearGradient(gx0, gy0, gx1, gy1); gr.addColorStop(0, `rgba(${rgb},0)`); gr.addColorStop(1, `rgba(${rgb},${a0})`);
      x.fillStyle = gr; x.fillRect(rx, ry, rw, rh);
    }
  }
  if (kind === 'strip') {
    const ink = /ILFORD/.test(stock.edge) ? 'rgba(225,225,220,.85)' : /FUJI/.test(stock.edge) ? 'rgba(228,214,120,.85)' : 'rgba(240,160,58,.88)';
    if (!sq) { // 35mm: 4.75 mm perforation pitch; backlit on a scan, so they read light
      x.fillStyle = 'rgba(236,232,224,.92)';
      for (let k = -1; k < 9; k++) for (const y of [padS - mm * 4.1, padS + S + mm * 2.1]) rr(x, padL + (k + 0.5) * mm * 4.75 - mm, y, mm * 1.98, mm * 2.0, mm * 0.5);
    }
    x.fillStyle = ink; x.font = `700 ${Math.round(mm * 1.25)}px 'Archivo Narrow', sans-serif`; x.textBaseline = 'middle';
    x.fillText(`${stock.edge}   ${n + 1}`, padL + mm * 2, sq ? padS - mm * 1.25 : padS - mm * 1.0);
    x.fillText(`${n + 1}A  ▸`, padL + L * 0.62, sq ? padS + S + mm * 1.25 : padS + S + mm * 1.0);
  }
  if (!port) return finish(c, n);
  const o = document.createElement('canvas'); o.width = c.height; o.height = c.width;   // turn it back upright
  const ox = o.getContext('2d'); ox.translate(o.width, 0); ox.rotate(Math.PI / 2); ox.drawImage(c, 0, 0); free(c);
  return finish(o, n);
}
function rr(x, a, b, w, h, r) { x.beginPath(); x.roundRect ? x.roundRect(a, b, w, h, r) : x.rect(a, b, w, h); x.fill(); }
function mulberry(a) { return () => { a = (a + 0x6D2B79F5) >>> 0; let t = a; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; }

// ---- the lab screen: camera, then film, then how it was exposed and scanned
function seg(id, items, key) {
  $(id).innerHTML = items.map(([v, l]) => `<button type="button" data-v="${v}" aria-pressed="${String(st[key]) === String(v)}">${l}</button>`).join('');
  $(id).onclick = (e) => { const b = e.target.closest('button'); if (!b) return;
    st[key] = (key === 'push' || key === 'soft' || key === 'camEv' || key === 'expired') ? +b.dataset.v : b.dataset.v; save(); seg(id, items, key); preview(); if (!['border', 'date', 'dust', 'leak'].includes(key)) thumbs(); };
}
function drawBodies() {
  $('#bodies').innerHTML = Object.entries(BODIES).map(([k, b]) => `<button type="button" class="body" data-k="${k}" aria-pressed="${k === st.body}"><b>${b.name}</b><small>${b.kind}</small></button>`).join('');
}
$('#bodies').addEventListener('click', (e) => { const b = e.target.closest('.body'); if (!b) return;
  st.body = b.dataset.k; if (!okStock(st.body, st.stock)) st.stock = BODIES[st.body].stock; save(); drawBodies(); preview(); thumbs(); });
let thumbGen = 0;
async function thumbs() {
  const g = ++thumbGen, list = Object.keys(STOCKS).filter((s) => okStock(st.body, s));
  $('#stocks').innerHTML = list.map((k) => `<button type="button" class="frame" data-k="${k}" aria-pressed="${k === st.stock}"><span class="pic${BODIES[st.body].aspect === 1 ? ' sq' : ''}"${BODIES[st.body].aspect !== 1 && BODIES[st.body].aspect !== 1.5 ? ` style="aspect-ratio:${BODIES[st.body].aspect.toFixed(3)}"` : ''}><span class="wait"></span></span><b>${STOCKS[k].short}</b></button>`).join('');
  await Promise.race([prevJob.catch(() => {}), new Promise((ok) => setTimeout(ok, 15000))]);   // the preview goes first, but never holds the films back for long
  for (const k of list) {
    if (g !== thumbGen) return;
    const fr = await frameOf(0, 420); const r = await run(fr, E.crc32(files[0].name), k);
    if (g !== thumbGen) return;
    const c = bordered(r, 'none', 0), img = new Image(); img.alt = ''; img.src = URL.createObjectURL(await jpeg(c, 0.8, 0, false)); free(c);
    $(`#stocks [data-k="${k}"] .pic`)?.replaceChildren(img);
  }
}
$('#stocks').addEventListener('click', (e) => { const b = e.target.closest('.frame'); if (!b) return;
  st.stock = b.dataset.k; save(); $('#stocks').querySelectorAll('.frame').forEach((x) => x.setAttribute('aria-pressed', x === b)); preview(); });
let prevGen = 0, prevJob = Promise.resolve(), prevUrl = null;
const free = (c) => { if (c) c.width = c.height = 0; };   // iOS Safari caps total canvas memory; give it back as soon as a canvas is encoded
function preview() { prevJob = developPreview(); return prevJob; }
async function developPreview() {
  const g = ++prevGen, pv = $('#pv'); pv.classList.add('busy');
  try {
    const fr = await frameOf(0, 1100); const r = await run(fr, E.crc32(files[0].name + st.body + st.stock));
    if (g !== prevGen) return;
    const c = bordered(r, st.border, 0), blob = await jpeg(c, 0.88, 0, false); free(c);
    if (!blob) throw new Error('the browser could not encode the preview');
    if (g !== prevGen) return;
    const url = URL.createObjectURL(blob), img = $('#pvAfter');
    await new Promise((ok, no) => { img.onload = ok; img.onerror = () => no(new Error('the browser could not show the preview')); img.src = url; });
    if (prevUrl) URL.revokeObjectURL(prevUrl); prevUrl = url;
    if (g !== prevGen) return;
    $('#pvCap').textContent = `${BODIES[st.body].name} · ${STOCKS[st.stock].name} · ${E.SCANNERS[st.scanner].name} scan${st.push ? ` · ${st.push > 0 ? '+' : '−'}${Math.abs(st.push)} stop` : ''}${st.camEv ? ` · shot ${st.camEv > 0 ? '+' : '−'}${Math.abs(st.camEv)}` : ''}${st.expired ? ` · expired ${st.expired * 10} yrs` : ''} · hold to compare`;
  } catch (err) {
    if (g === prevGen) $('#pvCap').textContent = 'The preview could not be developed: ' + (err && err.message || err) + '. Tap a film to try again.';
  } finally {
    if (g === prevGen) pv.classList.remove('busy');
  }
}

async function loadFiles(list) {
  files = [...list].filter((f) => f.type.startsWith('image/'));
  if (!files.length) return;
  if (firstBmp) firstBmp.then((b) => b.close && b.close(), () => {}); firstBmp = null;
  meta = await Promise.all(files.map(async (f) => readMeta(await f.arrayBuffer())));
  document.body.dataset.step = 'lab'; results.innerHTML = ''; outputs = [];
  $('#count').textContent = files.length === 1 ? '1 photo' : files.length + ' photos';
  $('#go').textContent = files.length === 1 ? 'Develop' : `Develop ${files.length} photos`;
  const bmp = await createImageBitmap(files[0]), c = document.createElement('canvas'), s = 900 / Math.max(bmp.width, bmp.height);
  c.width = Math.round(bmp.width * s); c.height = Math.round(bmp.height * s); c.getContext('2d').drawImage(bmp, 0, 0, c.width, c.height);
  $('#pvBefore').src = URL.createObjectURL(await blobOf(c, 0.85)); bmp.close && bmp.close();
  drawBodies(); preview(); thumbs();
}
pick.addEventListener('change', () => loadFiles(pick.files));

const drop = $('.drop');
['dragenter', 'dragover'].forEach((ev) => drop.addEventListener(ev, (e) => { e.preventDefault(); drop.classList.add('drag'); }));
['dragleave', 'drop'].forEach((ev) => drop.addEventListener(ev, (e) => { e.preventDefault(); drop.classList.remove('drag'); }));
drop.addEventListener('drop', (e) => e.dataTransfer?.files && loadFiles(e.dataTransfer.files));

seg('#scan', [['lab', 'As calibrated'], ['frontier', 'Frontier'], ['noritsu', 'Noritsu']], 'scanner');
seg('#soft', [[0, 'Sharp'], [1, 'Light'], [2, 'Film'], [3, 'Dreamy']], 'soft');
seg('#push', [[-1, 'Pull −1'], [0, 'Box speed'], [1, 'Push +1'], [2, 'Push +2']], 'push');
seg('#camev', [[-2, '−2'], [-1, '−1'], [0, 'Metered'], [1, '+1'], [2, '+2'], [3, '+3']], 'camEv');
seg('#expired', [[0, 'Fresh'], [1, '10 years'], [2, '20 years'], [3, '30 years']], 'expired');
seg('#expo', [['dark', 'Darker'], ['auto', 'Auto'], ['bright', 'Brighter'], ['off', 'Off']], 'expo');
seg('#flash', [['auto', 'Camera default'], ['off', 'Off'], ['on', 'Flash on']], 'flash');
seg('#date', [['off', 'Off'], ['on', 'On']], 'date');
seg('#dust', [['off', 'Off'], ['on', 'On']], 'dust');
seg('#leak', [['off', 'Off'], ['on', 'On']], 'leak');
seg('#frame', [['original', 'Original'], ['camera', 'Camera format']], 'frame');
seg('#border', [['none', 'None'], ['black', 'Black'], ['strip', 'Full strip'], ['white', 'White']], 'border');

// ---- develop every chosen photo at full size
$('#go').addEventListener('click', async () => {
  if (document.body.dataset.busy) return;
  document.body.dataset.busy = '1'; document.body.dataset.step = 'dev'; outputs = []; results.innerHTML = '';
  const tag = `${st.body}_${st.stock}`;
  let label = '', t0 = 0; const tick = setInterval(() => { status.textContent = `${label} ${Math.round((performance.now() - t0) / 1000)}s`; }, 1000);
  try {
    for (let i = 0; i < files.length; i++) {
      label = `Developing ${i + 1} of ${files.length}…`; t0 = performance.now(); status.textContent = label;
      let edge = MAX_EDGE, r, note = '';
      for (;;) {   // full size first; if the phone runs out of memory, develop that photo at a smaller size and say so
        try { const fr = await frameOf(i, edge); r = await run(fr, E.crc32(files[i].name + st.body + st.stock)); break; }
        catch (err) { if (edge <= 2048) throw err; edge = edge > 3024 ? 3024 : 2048; note = ` · smaller size: full size ran out of memory`; label = `Developing ${i + 1} of ${files.length} at a smaller size…`; }
      }
      const c = bordered(r, st.border, i), out = await jpeg(c, 0.93, i, true);
      const dims = `${c.width}×${c.height}`; c.width = c.height = 0;
      outputs.push(new File([out], files[i].name.replace(/\.[^.]+$/, '') + '_' + tag + '.jpg', { type: 'image/jpeg', lastModified: files[i].lastModified }));
      results.insertAdjacentHTML('beforeend', `<figure class="res"><img src="${URL.createObjectURL(out)}" alt="Developed photo"><figcaption>${dims} · ${((performance.now() - t0) / 1000).toFixed(1)}s${note}</figcaption></figure>`);
    }
    clearInterval(tick);
    status.textContent = `${BODIES[st.body].name} · ${STOCKS[st.stock].name} · ${E.SCANNERS[st.scanner].name} scan. ${isTouch ? 'Save puts them in Photos with the original date.' : 'Download saves the full-resolution JPEG with original EXIF date.'}`;
  } catch (err) { clearInterval(tick); status.textContent = 'This photo could not be developed: ' + (err && err.message || err); }
  delete document.body.dataset.busy; document.body.dataset.step = 'done';
});

// hold the preview to see the original
const pv = $('#pv');
pv.addEventListener('pointerdown', () => pv.classList.add('show'));
['pointerup', 'pointercancel', 'pointerleave'].forEach((t) => pv.addEventListener(t, () => pv.classList.remove('show')));
pv.addEventListener('contextmenu', (e) => e.preventDefault());
window.addEventListener('keydown', (e) => {
  if (e.code === 'Space' && document.body.dataset.step === 'lab' && !e.target.closest('button, input')) {
    e.preventDefault();
    pv.classList.add('show');
  }
});
window.addEventListener('keyup', (e) => { if (e.code === 'Space') pv.classList.remove('show'); });

// ---- save: share sheet ("Save Image") on iPhone; Claude's own saver inside Claude; else download
let dl = null; try { window.claude && claude.use('downloads').then((d) => { dl = d; }, () => {}); } catch {}
async function saveFiles(list) {
  if (navigator.canShare && navigator.canShare({ files: list })) {
    try { await navigator.share({ files: list }); return; } catch (err) { if (err.name === 'AbortError') return; }
  }
  if (dl) { for (const f of list) { try { await dl.save({ filename: f.name, data: f }); } catch (err) { if (err && err.code === 'declined') return; } } return; }
  for (const f of list) { const a = document.createElement('a'); a.href = URL.createObjectURL(f); a.download = f.name; document.body.append(a); a.click(); a.remove(); }
}
$('#save').addEventListener('click', () => { if (outputs.length) saveFiles(outputs); });
// ---- the current look as a .cube LUT (colour and tone; spatial effects need the full develop)
$('#lut').addEventListener('click', () => {
  const s = STOCKS[st.stock], sc = E.SCANNERS[st.scanner].name, pushTxt = st.push ? (st.push > 0 ? ' push ' + st.push : ' pull ' + -st.push) : '';
  const ceTxt = st.camEv ? ` shot ${st.camEv > 0 ? '+' : ''}${st.camEv}` : '', exTxt = st.expired ? ` expired ${st.expired * 10} yrs` : '';
  const title = `Film Lab ${s.short} ${sc}${pushTxt}${ceTxt}${exTxt}`, txt = E.lut(st.stock, { push: st.push, scanner: st.scanner, trim: TRIM[st.expo] || 0, camEv: st.camEv, expired: st.expired, title }, 33);
  const name = title.replace(/[^A-Za-z0-9]+/g, '_').replace(/_+$/, '') + '.cube';
  saveFiles([new File([txt], name, { type: 'text/plain' })]);
});
$('#again').addEventListener('click', () => { pick.value = ''; document.body.dataset.step = 'start'; window.scrollTo(0, 0); });
$('#back').addEventListener('click', () => { document.body.dataset.step = 'lab'; });
}
