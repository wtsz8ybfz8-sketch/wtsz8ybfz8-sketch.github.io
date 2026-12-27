{
const E = FilmEngine, BODIES = E.BODIES, STOCKS = E.STOCKS;
const VER = (document.currentScript && new URL(document.currentScript.src).search) || '';   // ?v=... from index.html
const MAX_EDGE = 4032;            // iPhone 12MP width; Safari caps a canvas at 16.7MP
const $ = (s) => document.querySelector(s);
const isTouch = matchMedia('(pointer: coarse)').matches;
const TRIM = { dark: -0.5, bright: 0.5 };   // lab exposure: Darker / Brighter print half a stop either side of Auto
const NUM = new Set(['push', 'soft', 'camEv', 'expired', 'strength']);
const LOOK_KEYS = ['body', 'stock', 'scanner', 'push', 'soft', 'camEv', 'expired', 'expo', 'flash', 'date', 'dust', 'leak', 'frame', 'border', 'strength'];
const st = { body: 'contax_t2', stock: 'portra400', scanner: 'frontier', push: 0, border: 'none', frame: 'camera', flash: 'auto', soft: 2, date: 'off', dust: 'off', leak: 'off', expo: 'auto', camEv: 0, expired: 0, strength: 100 };
try { Object.assign(st, JSON.parse(localStorage.getItem('filmlab3') || '{}')); } catch {}
{ const MOVED = { canon_ae1p: 'sureshot', flash_ps: 'natura', k1000: 'ae1', fm2: 'ae1' }; if (MOVED[st.body]) st.body = MOVED[st.body]; }   // cameras renamed or replaced 21 Dec 2026
if (!BODIES[st.body]) st.body = 'contax_t2';
const okStock = (b, s) => !!STOCKS[s] && (!BODIES[b].stocks || BODIES[b].stocks.includes(s));
if (!okStock(st.body, st.stock)) st.stock = BODIES[st.body].stock;
let looks = []; try { looks = JSON.parse(localStorage.getItem('filmlab-looks') || '[]').filter((l) => BODIES[l.body] && okStock(l.body, l.stock)); } catch {}
const save = () => { try { localStorage.setItem('filmlab3', JSON.stringify(st)); localStorage.setItem('filmlab-looks', JSON.stringify(looks)); } catch {} };
let files = [], meta = [], trims = [], cur = 0, tool = 'film';
$('#counts').textContent = `${Object.keys(BODIES).length} cameras · ${Object.keys(STOCKS).length} films · ${Object.keys(E.SCANNERS).length} lab scans`;

// ---- developers. Each lane is its own worker, so the preview never waits behind thumbnails or exports.
// A lane can be cancelled: work that is out of date is stopped, not left running.
const CANCELLED = 'cancelled';
class Lane {
  constructor() { this.jid = 0; this.start(); }
  start() {
    this.w = new Worker('worker.js' + VER); this.jobs = new Map();
    this.w.onmessage = (e) => { const j = this.jobs.get(e.data.id); if (!j) return; this.jobs.delete(e.data.id); e.data.error ? j.no(new Error(e.data.error)) : j.ok(e.data); };
    // the developer crashed (most often a full-size photo running out of memory): fail what it held, start a fresh one
    this.w.onerror = (e) => { e.preventDefault && e.preventDefault(); const err = new Error(e.message || 'the developer stopped'); this.fail(err); this.w.terminate(); this.start(); };
  }
  fail(err) { for (const j of this.jobs.values()) j.no(err); this.jobs.clear(); }
  cancel() { if (!this.jobs.size) return; this.w.terminate(); this.fail(new Error(CANCELLED)); this.start(); }
  run(fr, s, seed, trim) {
    return new Promise((ok, no) => { const id = ++this.jid; this.jobs.set(id, { ok, no });
      this.w.postMessage({ id, pixels: fr.pixels, w: fr.w, h: fr.h, body: s.body, stock: s.stock,
        opts: { ...fr.opts, seed, scanner: s.scanner, push: s.push, camEv: s.camEv, expired: s.expired, flash: s.flash, soft: s.soft, auto: s.expo !== 'off', trim: (TRIM[s.expo] || 0) + (trim || 0) } }, [fr.pixels.buffer]); });
  }
}
const pvLane = new Lane(), thLane = new Lane();
// One photo is developed in bands of rows by several workers at once, one per spare processor core. The film engine
// lays its blur grid on the frame's rows and each band brings enough rows either side for the widest blur, so the bands
// join without a seam: on 22 Dec 2026 a 12 MP CineStill frame in 3 bands matched the whole-frame develop pixel for pixel.
const CORES = Math.max(1, Math.min(4, (navigator.hardwareConcurrency || 2) - 1));
const pvLanes = [pvLane]; for (let k = 1; k < CORES; k++) pvLanes.push(new Lane());
async function runBanded(lanes, fr, s, seed, trim, labEv) {
  const n = Math.min(lanes.length, Math.max(1, Math.floor(fr.h / 256)));
  if (n < 2) return lanes[0].run(fr, s, seed, trim);
  const { w, h } = fr, m = Math.ceil(0.045 * Math.max(fr.opts.W, fr.opts.H)), out = new Uint8ClampedArray(w * h * 4), jobs = [];
  for (let k = 0; k < n; k++) {
    const a = Math.round(k * h / n), b = Math.round((k + 1) * h / n), s0 = Math.max(0, a - m), s1 = Math.min(h, b + m);
    const band = { pixels: fr.pixels.slice(s0 * w * 4, s1 * w * 4), w, h: s1 - s0, opts: { ...fr.opts, oy: fr.opts.oy + s0, bandY: (fr.opts.bandY || 0) + s0, frameH: fr.opts.frameH || h, labEv, grainSeed: seed + k * 7919 } };
    jobs.push(lanes[k].run(band, s, seed, trim).then((r) => out.set(r.pixels.subarray((a - s0) * w * 4, (b - s0) * w * 4), a * w * 4)));
  }
  try { await Promise.all(jobs); } catch (err) { lanes.forEach((l) => l.cancel()); throw err; }
  return { pixels: out, w, h };
}
const cancelled = (err) => err && err.message === CANCELLED;

// ---- JPEG metadata: EXIF exposure (FunSaver's fixed shutter), the EXIF block to keep, P3 profile
function readMeta(buf) {
  const v = new DataView(buf), m = { ev100: null, app1: null, p3: false, icc: [], taken: null };
  if (v.byteLength < 4 || v.getUint16(0) !== 0xFFD8) return m;
  let p = 2;
  while (p + 4 < v.byteLength) {
    if (v.getUint8(p) !== 0xFF) break;
    const mk = v.getUint8(p + 1), len = v.getUint16(p + 2);
    if (mk === 0xDA) break;
    if (mk === 0xE1 && v.getUint32(p + 4) === 0x45786966 && !m.app1) { m.app1 = new Uint8Array(buf.slice(p, p + 2 + len)); m.ev100 = exifEv(v, p + 10); m.taken = exifTaken(v, p + 10); }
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
// the date the photo was taken (DateTimeOriginal, else DateTime), as local time in ms; null when the file has none
function exifTaken(v, t) {
  try {
    const le = v.getUint16(t) === 0x4949, u16 = (o) => v.getUint16(t + o, le), u32 = (o) => v.getUint32(t + o, le);
    const tags = (ifd) => { const n = u16(ifd), r = {}; for (let i = 0; i < n; i++) { const e = ifd + 2 + i * 12; r[u16(e)] = e; } return r; };
    const str = (e) => { const o = u32(e + 8); let a = ''; for (let i = 0; i < 19; i++) a += String.fromCharCode(v.getUint8(t + o + i)); return a; };
    const ifd0 = tags(u32(4)); let s = null;
    if (ifd0[0x8769]) { const ex = tags(u32(ifd0[0x8769] + 8)); if (ex[0x9003]) s = str(ex[0x9003]); }
    if (!s && ifd0[0x0132]) s = str(ifd0[0x0132]);
    const m = s && /^(\d{4}):(\d\d):(\d\d) (\d\d):(\d\d):(\d\d)/.exec(s); if (!m || m[1] === '0000') return null;
    return new Date(+m[1], +m[2] - 1, +m[3], +m[4], +m[5], +m[6]).getTime();
  } catch { return null; }
}
// The EXIF block an export keeps: upright (the pixels already are), and without the GPS position or the original's
// embedded preview picture, which would show the unedited photo in some viewers.
function exifClean(app1) {
  const b = app1.slice(), v = new DataView(b.buffer), t = 10, le = v.getUint16(t) === 0x4949;
  const u16 = (o) => v.getUint16(t + o, le), u32 = (o) => v.getUint32(t + o, le), size = b.length - t;
  const zero = (o, n) => { if (o >= 0 && o + n <= size) b.fill(0, t + o, t + o + n); };
  const TS = [0, 1, 1, 2, 4, 8, 1, 1, 2, 4, 8, 4, 8];   // bytes per value by EXIF type
  try {
    const ifd = u32(4); let n = u16(ifd);
    for (let i = 0; i < n; i++) {
      const e = ifd + 2 + i * 12, tag = u16(e);
      if (tag === 0x0112) v.setUint16(t + e + 8, 1, le);
      if (tag === 0x8825) { // GPS: wipe its directory and values, then take the pointer out of IFD0
        const g = u32(e + 8), gn = u16(g);
        for (let k = 0; k < gn; k++) { const ge = g + 2 + k * 12, bytes = (TS[u16(ge + 2)] || 1) * u32(ge + 4); if (bytes > 4) zero(u32(ge + 8), bytes); }
        zero(g, 2 + gn * 12 + 4);
        b.copyWithin(t + e, t + e + 12, t + ifd + 2 + n * 12 + 4); n--; v.setUint16(t + ifd, n, le); zero(ifd + 2 + n * 12 + 4, 12); i--;
      }
    }
    const nx = ifd + 2 + n * 12, ifd1 = u32(nx);
    if (ifd1) { // IFD1 holds the embedded preview: wipe the picture and its directory, and end the chain at IFD0
      const n1 = u16(ifd1); let jo = 0, jl = 0;
      for (let k = 0; k < n1; k++) { const e = ifd1 + 2 + k * 12, tag = u16(e); if (tag === 0x0201) jo = u32(e + 8); if (tag === 0x0202) jl = u32(e + 8); }
      if (jo && jl) zero(jo, jl);
      zero(ifd1, 2 + n1 * 12 + 4); v.setUint32(t + nx, 0, le);
    }
  } catch {}
  return b;
}
function exifUpright(app1) {
  const b = app1.slice(), v = new DataView(b.buffer), t = 10, le = v.getUint16(t) === 0x4949;
  try { const ifd = t + v.getUint32(t + 4, le), n = v.getUint16(ifd, le);
    for (let i = 0; i < n; i++) { const e = ifd + 2 + i * 12; if (v.getUint16(e, le) === 0x0112) v.setUint16(e + 8, 1, le); } } catch {}
  return b;
}
// every JPEG we hand out carries the source's colour profile when the pixels are Display P3,
// so the wide-gamut numbers the engine wrote are read as P3 and not as sRGB. Exports also keep the original EXIF (date).
async function jpeg(canvas, q, i, full) {
  const blob = await new Promise((ok) => canvas.toBlob(ok, 'image/jpeg', q)), m = meta[i];
  if (!blob) throw new Error('the browser could not encode the photo');
  const parts = []; if (full && m.app1) parts.push(exifClean(m.app1)); if (m.p3 && m.icc.length) parts.push(...m.icc);
  if (!parts.length) return blob;
  let j = new Uint8Array(await blob.arrayBuffer());
  if (m.p3 && m.icc.length) j = withoutIcc(j);   // the browser may write its own sRGB profile: a file must carry one profile only
  return new Blob([j.subarray(0, 2), ...parts, j.subarray(2)], { type: 'image/jpeg' });
}

// remove APP2 ICC_PROFILE segments from a JPEG the browser wrote
function withoutIcc(j) {
  const keep = [j.subarray(0, 2)]; let p = 2;
  while (p + 4 <= j.length && j[p] === 0xFF && j[p + 1] !== 0xDA) {
    const len = (j[p + 2] << 8) | j[p + 3], seg = j.subarray(p, p + 2 + len);
    const icc = j[p + 1] === 0xE2 && String.fromCharCode(...j.subarray(p + 4, p + 15)) === 'ICC_PROFILE';
    if (!icc) keep.push(seg); p += 2 + len;
  }
  keep.push(j.subarray(p)); const out = new Uint8Array(keep.reduce((a, x) => a + x.length, 0)); let o = 0; for (const x of keep) { out.set(x, o); o += x.length; }
  return out;
}
// ---- read a photo into the camera's frame at a given size
// The photo on screen stays decoded, so a tap never decodes the full photo again.
let curBmp = null, curBmpFor = -1;
function bitmapOf(i) {
  if (i === curBmpFor) return curBmp;
  if (curBmp) curBmp.then((b) => b.close && b.close(), () => {});
  curBmpFor = i; curBmp = createImageBitmap(files[i]); return curBmp;
}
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
const flat = (d) => { const a = new Uint32Array(d.data.buffer, d.data.byteOffset, d.data.length >> 2), v = a[0]; for (let i = 1; i < a.length; i++) if (a[i] !== v) return false; return true; };
// Crop a w x h rectangle to aspect a (width / height), centred.
const cropTo = (f, a) => { if (f.w / f.h > a) { const w = Math.round(f.h * a); return { w, h: f.h, ox: f.ox + Math.floor((f.w - w) / 2), oy: f.oy }; } const h = Math.round(f.w / a); return { w: f.w, h, ox: f.ox, oy: f.oy + Math.floor((f.h - h) / 2) }; };
// size: { edge } for the long edge of the camera frame, or { box: [w, h], fill } for an Instagram canvas
async function frameOf(i, size, s) {
  const own = i === curBmpFor || i === cur, bmp = own ? await bitmapOf(i) : await createImageBitmap(files[i]);
  try {
    const bw = bmp.width, bh = bmp.height;
    let f = s.frame === 'camera' ? E.frameFor(bw, bh, BODIES[s.body].aspect) : { w: bw, h: bh, ox: 0, oy: 0 };   // Original keeps the photo's own shape
    let k;
    if (size.box) {
      const [TW, TH] = size.box;
      if (size.fill) { f = cropTo(f, TW / TH); k = Math.min(1, TW / f.w); }
      else k = Math.min(1, Math.min(TW / f.w, TH / f.h) * 0.9);   // leave room for the backing around the whole frame
    } else k = Math.min(1, size.edge / Math.max(f.w, f.h));
    const W = Math.round(bw * k), H = Math.round(bh * k), w = Math.max(1, Math.round(f.w * k)), h = Math.max(1, Math.round(f.h * k));
    const ox = Math.round(f.ox * k), oy = Math.round(f.oy * k);
    const cs = meta[i].p3 ? 'display-p3' : 'srgb';   // read the file's own numbers, as filmcam.py does
    let d = readPixels(bmp, f.ox, f.oy, f.w, f.h, w, h, cs);
    if (flat(d)) { // second try: let the decoder do the scaling, then copy without any resampling
      const small = await createImageBitmap(files[i], { resizeWidth: W, resizeHeight: H, resizeQuality: 'high' });
      d = readPixels(small, ox, oy, w, h, w, h, cs); if (small.close) small.close();
      if (flat(d) && d.data[3] === 0) throw new Error('the browser gave back a blank copy of the photo');   // a truly one-colour photo still develops
    }
    return { pixels: d.data, w, h, opts: { W, H, ox, oy, ev100: meta[i].ev100, p3: meta[i].p3, leak: s.leak === 'on', dateText: s.date === 'on' ? stamp(meta[i].taken || files[i].lastModified) : null } };
  } finally { if (!own && bmp.close) bmp.close(); }
}
const stamp = (ms) => { const d = new Date(ms); return `'${String(d.getFullYear()).slice(2)}  ${d.getMonth() + 1}  ${d.getDate()}`; };
const seedOf = (i, s) => E.crc32(files[i].name + s.body + s.stock);
// strength: mix the developed frame back towards the original
function mix(dev, orig, strength) {
  if (strength >= 100 || !orig) return dev;
  const t = strength / 100, out = new Uint8ClampedArray(dev.length);
  for (let i = 0; i < dev.length; i += 4) { out[i] = orig[i] + (dev[i] - orig[i]) * t; out[i + 1] = orig[i + 1] + (dev[i + 1] - orig[i + 1]) * t; out[i + 2] = orig[i + 2] + (dev[i + 2] - orig[i + 2]) * t; out[i + 3] = 255; }
  return out;
}

// ---- scanner dust and emulsion scratches, drawn after the border is composited so they cross the rebate too.
// Light leak and the date-back imprint are exposed on the film itself, so they live in the engine (before the curve).
function finish(c, n, s) {
  if (s.dust !== 'on') return c;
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
  const along = w >= h, mono = !!STOCKS[s.stock].mono, ns = 1 + (rnd() < 0.5 ? 1 : 0);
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
function bordered(r, kind, n, s) {
  const src = document.createElement('canvas'); src.width = r.w; src.height = r.h;
  src.getContext('2d').putImageData(new ImageData(r.pixels, r.w, r.h), 0, 0);
  if (kind === 'none') return finish(src, n, s);
  const body = BODIES[s.body], stock = STOCKS[s.stock], port = r.h > r.w;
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
    // light through the filed-out carrier: orange C-41 mask, or clear B&W base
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
  if (!port) return finish(c, n, s);
  const o = document.createElement('canvas'); o.width = c.height; o.height = c.width;   // turn it back upright
  const ox = o.getContext('2d'); ox.translate(o.width, 0); ox.rotate(Math.PI / 2); ox.drawImage(c, 0, 0); free(c);
  return finish(o, n, s);
}
function rr(x, a, b, w, h, r) { x.beginPath(); x.roundRect ? x.roundRect(a, b, w, h, r) : x.rect(a, b, w, h); x.fill(); }
function mulberry(a) { return () => { a = (a + 0x6D2B79F5) >>> 0; let t = a; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; }
const free = (c) => { if (c) c.width = c.height = 0; };   // iOS Safari caps total canvas memory; give it back as soon as a canvas is encoded

// ---- undo and redo: every change to the look, and each photo's own brightness
const past = [], future = [];
const snap = () => JSON.stringify({ st, trims });
function remember() { past.push(snap()); if (past.length > 100) past.shift(); future.length = 0; syncTop(); }
function restore(from, to) {
  if (!from.length) return; to.push(snap()); const s = JSON.parse(from.pop());
  const camera = s.st.body !== st.body; Object.assign(st, s.st); trims = s.trims; save(); syncTop(); drawPanel(); preview(); if (camera) thumbs(true);
}
$('#undo').onclick = () => restore(past, future);
$('#redo').onclick = () => restore(future, past);
const lookOf = (s) => Object.fromEntries(LOOK_KEYS.map((k) => [k, s[k]]));
const sameLook = (a, b) => LOOK_KEYS.every((k) => String(a[k]) === String(b[k]));
function syncTop() {
  $('#undo').disabled = !past.length; $('#redo').disabled = !future.length;
  const saved = looks.some((l) => sameLook(l, st));
  $('#star').setAttribute('aria-pressed', saved); $('#star').setAttribute('aria-label', saved ? 'Remove this saved look' : 'Save this look');
}
$('#star').onclick = () => {
  const i = looks.findIndex((l) => sameLook(l, st));
  if (i >= 0) looks.splice(i, 1);
  else { const n = looks.reduce((m, l) => Math.max(m, l.n || 0), 0) + 1; looks.unshift({ ...lookOf(st), n }); }
  save(); syncTop(); if (tool === 'film') thumbs(true);
};
// one change from a tap: remember it, apply it, redevelop the preview
function set(key, v) {
  if (String(st[key]) === String(v)) return;
  remember(); st[key] = NUM.has(key) ? +v : v;
  if (key === 'body' && !okStock(st.body, st.stock)) st.stock = BODIES[st.body].stock;
  save(); syncTop(); drawPanel(); preview(); if (key === 'body') thumbs(true);
}

// ---- tools: one row of six; only the open one shows its settings
const ICON = {
  camera: '<path d="M3.5 8h4l1.6-2.5h5.8L16.5 8h4v11h-17z"/><circle cx="12" cy="13.2" r="3.6"/>',
  film: '<rect x="4" y="3.5" width="16" height="17"/><path d="M8 3.5v17M16 3.5v17M4 8h4M4 12h4M4 16h4M16 8h4M16 12h4M16 16h4"/>',
  light: '<circle cx="12" cy="12" r="4"/><path d="M12 2.5v2.5M12 19v2.5M2.5 12H5M19 12h2.5M5.3 5.3l1.8 1.8M16.9 16.9l1.8 1.8M5.3 18.7l1.8-1.8M16.9 7.1l1.8-1.8"/>',
  lab: '<path d="M9 3.5h6M10 3.5v6L4.8 18.6A1.3 1.3 0 0 0 6 20.5h12a1.3 1.3 0 0 0 1.2-1.9L14 9.5v-6"/><path d="M7.5 14.5h9"/>',
  extras: '<path d="M12 3.5l1.8 5.2 5.2 1.8-5.2 1.8L12 17.5l-1.8-5.2L5 10.5l5.2-1.8z"/><path d="M18.5 16v4M16.5 18h4"/>',
  frame: '<rect x="3.5" y="3.5" width="17" height="17"/><rect x="7" y="7" width="10" height="10"/>'
};
const TOOLS = [['camera', 'Camera'], ['film', 'Film'], ['light', 'Light'], ['lab', 'Lab'], ['extras', 'Extras'], ['frame', 'Frame']];
const OPTS = {
  camEv: ['Camera exposure', [[-2, '−2'], [-1, '−1'], [0, 'Metered'], [1, '+1'], [2, '+2'], [3, '+3']], 'On the negative: over gives soft pastel colour, under gives muddy shadows and grain. Slide film keeps it as shot.'],
  push: ['Push / pull', [[-1, 'Pull −1'], [0, 'Box speed'], [1, 'Push +1'], [2, 'Push +2']]],
  expo: ['Lab exposure', [['dark', 'Darker'], ['auto', 'Auto'], ['bright', 'Brighter'], ['off', 'Off']]],
  flash: ['Flash', [['auto', 'Camera default'], ['off', 'Off'], ['on', 'Flash on']]],
  scanner: ['Lab scan', [['lab', 'As calibrated'], ['frontier', 'Frontier'], ['noritsu', 'Noritsu']]],
  soft: ['Softness', [[0, 'Sharp'], [1, 'Light'], [2, 'Film'], [3, 'Dreamy']]],
  expired: ['Expired film', [[0, 'Fresh'], [1, '10 years'], [2, '20 years'], [3, '30 years']]],
  date: ['Date stamp', [['off', 'Off'], ['on', 'On']]],
  leak: ['Light leak', [['off', 'Off'], ['on', 'On']]],
  dust: ['Dust and scratches', [['off', 'Off'], ['on', 'On']]],
  frame: ['Shape', [['camera', 'Camera format'], ['original', 'Original']]],
  border: ['Border', [['none', 'None'], ['black', 'Black'], ['strip', 'Full strip'], ['white', 'White']]]
};
const PANELS = { light: ['camEv', 'push', 'expo', 'flash'], lab: ['scanner', 'soft', 'expired'], extras: ['date', 'leak', 'dust'], frame: ['frame', 'border'] };
$('#tools').innerHTML = TOOLS.map(([k, l]) => `<button class="tool" type="button" role="tab" data-t="${k}" aria-selected="${k === tool}"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linejoin="round" stroke-linecap="round">${ICON[k]}</svg>${l}</button>`).join('');
$('#tools').onclick = (e) => { const b = e.target.closest('.tool'); if (!b) return; tool = b.dataset.t;
  $('#tools').querySelectorAll('.tool').forEach((x) => x.setAttribute('aria-selected', x === b)); drawPanel(); };
const optRow = (key) => { const [label, items, note] = OPTS[key];
  return `<div class="row"><h2>${label}</h2><div class="opts" data-key="${key}">${items.map(([v, l]) => `<button class="opt" type="button" data-v="${v}" aria-pressed="${String(st[key]) === String(v)}">${l}</button>`).join('')}</div></div>${note ? `<p class="note">${note}</p>` : ''}`; };
// Sliders: on iPhone a range only moves if you catch its small knob, and a tap on the track does nothing.
// Here a touch anywhere on the slider jumps the knob there and drags it, and the filled part of the track follows.
const fill = (r) => r.style.setProperty('--p', ((r.value - r.min) / (r.max - r.min) * 100) + '%');
function touchRange(r, before) {
  fill(r); r.addEventListener('input', () => fill(r));
  const to = (e) => { const b = r.getBoundingClientRect(), k = 13, f = Math.max(0, Math.min(1, (e.clientX - b.left - k) / (b.width - 2 * k)));
    const step = +r.step || 1, v = Math.round((+r.min + f * (r.max - r.min)) / step) * step, nv = String(+v.toFixed(4));
    if (nv !== r.value) { r.value = nv; r.dispatchEvent(new Event('input', { bubbles: true })); } };
  // keyboard and mouse: one undo step per press, taken before the value moves
  r.addEventListener('pointerdown', (e) => { if (e.pointerType === 'mouse') before(); }, true);
  r.addEventListener('keydown', () => before(), true);
  // touch: wait to see which way the finger goes. Up or down scrolls the panel (touch-action: pan-y);
  // sideways drags the knob, and a tap without moving jumps it there.
  let d = null;
  r.addEventListener('pointerdown', (e) => { if (e.pointerType !== 'touch' && e.pointerType !== 'pen') return; d = { x: e.clientX, y: e.clientY, id: e.pointerId, drag: false }; });
  r.addEventListener('pointermove', (e) => { if (!d || e.pointerId !== d.id) return;
    if (!d.drag) { const dx = Math.abs(e.clientX - d.x), dy = Math.abs(e.clientY - d.y); if (dy > 8 && dy > dx) { d = null; return; } if (dx < 6) return;
      d.drag = true; before(); try { r.setPointerCapture(e.pointerId); } catch {} }
    e.preventDefault(); to(e); });
  r.addEventListener('pointerup', (e) => { if (!d) return; if (!d.drag) { before(); to(e); } d = null; r.dispatchEvent(new Event('change', { bubbles: true })); });
  r.addEventListener('pointercancel', () => { if (d && d.drag) r.dispatchEvent(new Event('change', { bubbles: true })); d = null; });
  r.addEventListener('click', (e) => { if (e.pointerType === 'touch') e.preventDefault(); });
}
const slider = (id, label, min, max, step, val, fmt) => `<div class="slide"><label for="${id}">${label}</label><input id="${id}" type="range" min="${min}" max="${max}" step="${step}" value="${val}"><output for="${id}">${fmt(val)}</output></div>`;
const fmtEv = (v) => (v > 0 ? '+' : v < 0 ? '−' : '') + Math.abs(+v).toFixed(1);
let panelFor = null;
function drawPanel() {
  const p = $('#panel'); let h = '';
  const same = panelFor === tool, top = p.scrollTop, lefts = same ? [...p.querySelectorAll('.opts,.strip')].map((x) => x.scrollLeft) : null; panelFor = tool;
  if (tool === 'camera') h = `<div class="strip" id="strip"></div><p class="note">Your photo through each camera, with the film it would usually carry. Film then shows only what this camera can load.</p>`;
  else if (tool === 'film') h = `<div class="strip" id="strip"></div>${slider('strength', 'Strength', 0, 100, 1, st.strength, (v) => v)}`;
  else h = PANELS[tool].map(optRow).join('') + (tool === 'light' ? slider('trim', files.length > 1 ? 'This photo' : 'Brightness', -1, 1, 0.1, trims[cur] || 0, fmtEv) : '');
  p.innerHTML = h;
  // a slider takes one undo step per gesture, before its value moves
  const held = (r) => () => { if (!r.dataset.held) { remember(); r.dataset.held = 1; } };
  p.querySelectorAll('input[type=range]').forEach((r) => touchRange(r, held(r)));
  if (tool === 'film' || tool === 'camera') thumbs();
  if (tool === 'film') { const r = $('#strength');
    r.oninput = () => { st.strength = +r.value; r.nextElementSibling.textContent = r.value; showMix(); }; r.onchange = () => { delete r.dataset.held; save(); syncTop(); thumbs(); }; }
  if (tool === 'light') { const r = $('#trim');
    r.oninput = () => { r.nextElementSibling.textContent = fmtEv(r.value); }; r.onchange = () => { delete r.dataset.held; trims[cur] = +r.value; keepTrims(); preview(); }; }
  if (same) { p.scrollTop = top; p.querySelectorAll('.opts,.strip').forEach((x, k) => { if (lefts[k] != null) x.scrollLeft = lefts[k]; }); }   // a tap keeps your place
  else { p.scrollTop = 0; const on = p.querySelector('.opts [aria-pressed=true]'); if (on) on.closest('.opts').scrollLeft = Math.max(0, on.offsetLeft - 40); }
}
$('#panel').addEventListener('click', (e) => {
  const o = e.target.closest('.opt'); if (o) return set(o.parentElement.dataset.key, o.dataset.v);
  const f = e.target.closest('.frame'); if (!f) return;
  if (f.dataset.b) return set('body', f.dataset.b);
  if (f.dataset.look) { const l = looks[+f.dataset.look]; if (!l || sameLook(l, st)) return; remember(); const camera = l.body !== st.body; Object.assign(st, lookOf(l)); save(); syncTop(); drawPanel(); preview(); if (camera) thumbs(true); }
  else set('stock', f.dataset.k);
});

// ---- the film strip: your photo in every film this camera takes, saved looks first.
// Drawn only when the photo, the camera or a saved look changes, or when you open Film after changing the light or lab.
const camStock = (b) => okStock(b, st.stock) ? st.stock : BODIES[b].stock;
const stripItems = () => tool === 'camera'
  ? Object.entries(BODIES).map(([b, B]) => ({ b, s: { ...st, body: b, stock: camStock(b) }, label: B.name, sub: B.kind }))
  : [...looks.map((l, i) => ({ look: i, s: l, label: 'Look ' + l.n })), ...Object.keys(STOCKS).filter((k) => okStock(st.body, k)).map((k) => ({ k, s: { ...st, stock: k }, label: STOCKS[k].short }))];
const attrOf = (it) => it.b ? `data-b="${it.b}"` : it.look != null ? `data-look="${it.look}"` : `data-k="${it.k}"`;
const thumbCache = new Map();   // key: photo + settings that change a thumbnail; value: image URL
const thumbKey = (s) => [files[cur].name, cur, s.body, s.stock, s.scanner, s.push, s.camEv, s.expired, s.expo, s.flash, s.soft, s.strength, s.leak, s.date, s.frame, trims[cur] || 0].join('|');
function drawStrip() {
  const el = $('#strip'); if (!el) return; const keep = el.scrollLeft, fresh = el.dataset.for !== tool; el.dataset.for = tool;
  el.innerHTML = stripItems().map((it) => { const url = thumbCache.get(thumbKey(it.s)), ar = BODIES[it.s.body].aspect, odd = Math.abs(ar - 1.5) > 0.01;   // square and 6x7 frames get their own shape
    const on = it.b ? it.b === st.body : it.look != null ? sameLook(it.s, st) : it.k === st.stock && !looks.some((l) => sameLook(l, st));
    return `<button type="button" class="frame${it.look != null ? ' look' : ''}${it.b ? ' cam' : ''}" ${attrOf(it)} aria-pressed="${on}" aria-label="${it.label}"><span class="pic"${odd ? ` style="--ar:${ar.toFixed(3)}"` : ''}>${url ? `<img src="${url}" alt="">` : '<span class="wait"></span>'}</span><b>${it.label}</b>${it.sub ? `<small>${it.sub}</small>` : ''}</button>`; }).join('');
  const on = el.querySelector('[aria-pressed=true]'); el.scrollLeft = fresh && on ? Math.max(0, on.offsetLeft - 60) : keep;
}
let thumbGen = 0;
async function thumbs(force) {
  if (!files.length || (tool !== 'film' && tool !== 'camera')) return;
  const g = ++thumbGen; if (force) thLane.cancel();
  const todo = stripItems().filter((it) => !thumbCache.has(thumbKey(it.s)));
  if (!todo.length) return drawStrip();
  drawStrip();
  await new Promise((ok) => setTimeout(ok, 30));   // let the preview's quick pass start first
  for (const it of todo) {
    if (g !== thumbGen) return;
    try {
      const fr = await frameOf(cur, { edge: 200 }, it.s), orig = it.s.strength < 100 ? fr.pixels.slice() : null;
      const r = await thLane.run(fr, it.s, E.crc32(files[cur].name), trims[cur]);
      if (g !== thumbGen) return;
      const c = bordered({ ...r, pixels: mix(r.pixels, orig, it.s.strength) }, 'none', 0, it.s), url = URL.createObjectURL(await jpeg(c, 0.8, cur, false)); free(c);
      thumbCache.set(thumbKey(it.s), url);
      const el = $('#strip') && $(`#strip [${attrOf(it)}] .pic`);
      if (el) el.innerHTML = `<img src="${url}" alt="">`;
    } catch (err) { if (cancelled(err)) return; }
  }
}

// ---- the preview: a quick small develop first, then the sharp one. A new tap stops the old work.
let prevGen = 0, last = null, urls = [];
async function preview() {
  if (!files.length) return;
  const g = ++prevGen, stage = $('#stage'), s = { ...st }, i = cur; pvLanes.forEach((l) => l.cancel()); stage.classList.add('busy'); fullOff();
  try {
    let labEv;   // metered once on the quick pass, so the sharp pass (and the export) print at the same brightness
    for (const edge of [480, 1200]) {
      const fr = await frameOf(i, { edge }, s); if (g !== prevGen) return;
      const orig = fr.pixels.slice(), r = edge === 480 ? await pvLane.run(fr, s, seedOf(i, s), trims[i]) : await runBanded(pvLanes, fr, s, seedOf(i, s), trims[i], labEv);
      if (edge === 480) labEv = r.log && r.log.labEvExact;
      if (g !== prevGen) return;
      last = { r, orig, s, i, labEv }; await showMix(true);
      if (g !== prevGen) return;
    }
    $('#cap').textContent = caption(s);
  } catch (err) {
    if (g === prevGen && !cancelled(err)) $('#cap').textContent = 'This photo could not be developed (' + String(err && err.message || err).replace(/\.+$/, '') + '). Tap a film to try again.';
  } finally { if (g === prevGen) stage.classList.remove('busy'); }
}
const caption = (s) => `${BODIES[s.body].name} · ${STOCKS[s.stock].name}${s.push ? ` · ${s.push > 0 ? 'push +' : 'pull −'}${Math.abs(s.push)}` : ''}${s.camEv ? ` · shot ${s.camEv > 0 ? '+' : '−'}${Math.abs(s.camEv)}` : ''}${s.expired ? ` · expired ${s.expired * 10} yrs` : ''}${st.strength < 100 ? ` · ${st.strength}%` : ''}` + (seenFull() ? '' : ' · double-tap for full size');
// draw the last develop with the current strength, and the original at the same crop and border for comparing
let mixing = null;
async function showMix(withBefore) {
  if (!last) return; if (mixing) { mixing.again = true; mixing.before = mixing.before || withBefore; return; }
  mixing = { before: withBefore };
  try {
    do {
      mixing.again = false; withBefore = mixing.before; mixing.before = false;
      const { r, orig, s, i } = last, c = bordered({ ...r, pixels: mix(r.pixels, orig, st.strength) }, s.border, i, s);   // frame number i, as the export uses
      const a = URL.createObjectURL(await jpeg(c, 0.9, i, false)); free(c);
      await load($('#after'), a);
      if (withBefore) { const b = bordered({ w: r.w, h: r.h, pixels: orig.slice() }, s.border, i, { ...s, dust: 'off' }); const bu = URL.createObjectURL(await jpeg(b, 0.85, i, false)); free(b); await load($('#before'), bu); }
      if (!$('#stage').classList.contains('busy')) $('#cap').textContent = caption(s);
    } while (mixing.again);
  } finally { mixing = null; }
}
function load(img, url) { return new Promise((ok) => { const old = img.dataset.url; img.onload = img.onerror = () => { if (old) URL.revokeObjectURL(old); img.alt = img.id === 'after' ? 'Your photo in the chosen camera and film' : img.id === 'full' ? 'Part of your photo at the size it saves' : 'Original photo'; ok(); }; img.dataset.url = url; img.src = url; }); }

// ---- compare: hold the photo for the original, or switch on the split line and drag it
const stage = $('#stage'); let holdT = 0;
function splitAt(e) { const im = $('#after').getBoundingClientRect(), x = Math.max(0, Math.min(1, (e.clientX - im.left) / im.width));
  stage.style.setProperty('--x', (x * 100).toFixed(2) + '%'); stage.style.setProperty('--lx', (im.left - stage.getBoundingClientRect().left + x * im.width) + 'px'); }
stage.addEventListener('pointerdown', (e) => { if (stage.classList.contains('split')) { stage.setPointerCapture(e.pointerId); splitAt(e); } else holdT = setTimeout(() => stage.classList.add('hold'), 90); });
stage.addEventListener('pointermove', (e) => { if (stage.classList.contains('split') && e.buttons) splitAt(e); });
['pointerup', 'pointercancel', 'pointerleave'].forEach((t) => stage.addEventListener(t, () => { clearTimeout(holdT); stage.classList.remove('hold'); }));
stage.addEventListener('contextmenu', (e) => e.preventDefault());
// ---- full size: double-tap the photo to see that spot at the size it saves, with the grain and glow the file will have.
// The preview is a small develop, so its grain is a scaled-down impression; this develops a screen-sized piece at export
// scale, one image pixel to one screen pixel. Double-tap again, or tap any setting, to go back.
let fullGen = 0, lastTap = null;
function seenFull() { try { return !!localStorage.getItem('filmlab-full'); } catch { return true; } }
function fullOff() { fullGen++; stage.classList.remove('full'); }
async function fullAt(e) {
  const im = $('#after'), nw = im.naturalWidth, nh = im.naturalHeight; if (!last || !nw) return;
  const box = im.getBoundingClientRect(), sc = Math.min(box.width / nw, box.height / nh), left = box.left + (box.width - nw * sc) / 2, top = box.top + (box.height - nh * sc) / 2;
  // shortcut: assumes the film sits centred inside any border, so a tap on a deep bottom border lands near the film's edge
  const { r, s, i, labEv } = last, bx = (nw - r.w) / 2, by = (nh - r.h) / 2;
  const fx = Math.max(0, Math.min(1, ((e.clientX - left) / sc - bx) / r.w)), fy = Math.max(0, Math.min(1, ((e.clientY - top) / sc - by) / r.h));
  try { localStorage.setItem('filmlab-full', '1'); } catch {}
  const g = ++fullGen; pvLanes.forEach((l) => l.cancel()); stage.classList.add('busy', 'full'); $('#cap').textContent = 'Developing this spot at full size…';
  try {
    const bmp = await bitmapOf(i), bw = bmp.width, bh = bmp.height;
    const f = s.frame === 'camera' ? E.frameFor(bw, bh, BODIES[s.body].aspect) : { w: bw, h: bh, ox: 0, oy: 0 };
    const k = Math.min(1, MAX_EDGE / Math.max(f.w, f.h)), W = Math.round(bw * k), H = Math.round(bh * k), fw = Math.round(f.w * k), fh = Math.round(f.h * k);
    const dpr = devicePixelRatio || 1, cw = Math.min(fw, Math.round(stage.clientWidth * dpr), 1600), ch = Math.min(fh, Math.round(stage.clientHeight * dpr), 1600);
    const x0 = Math.max(0, Math.min(fw - cw, Math.round(fx * fw - cw / 2))), y0 = Math.max(0, Math.min(fh - ch, Math.round(fy * fh - ch / 2)));
    // develop with a margin as wide as the widest blur, so halation from just outside the crop still reaches it
    const m = Math.ceil(0.045 * Math.max(W, H)), ax = Math.max(0, x0 - m), ay = Math.max(0, y0 - m), aw = Math.min(fw, x0 + cw + m) - ax, ah = Math.min(fh, y0 + ch + m) - ay;
    const d = readPixels(bmp, f.ox + ax / k, f.oy + ay / k, aw / k, ah / k, aw, ah, meta[i].p3 ? 'display-p3' : 'srgb');
    const fr = { pixels: d.data, w: aw, h: ah, opts: { W, H, ox: Math.round(f.ox * k) + ax, oy: Math.round(f.oy * k) + ay, bandX: ax, frameW: fw, bandY: ay, frameH: fh,
      ev100: meta[i].ev100, p3: meta[i].p3, leak: s.leak === 'on', dateText: s.date === 'on' ? stamp(meta[i].taken || files[i].lastModified) : null } };
    const orig = d.data.slice(), dv = await runBanded(pvLanes, fr, s, seedOf(i, s), trims[i], labEv);
    if (g !== fullGen) return;
    const px = mix(dv.pixels, orig, s.strength), c = document.createElement('canvas'); c.width = cw; c.height = ch;
    const out = new ImageData(cw, ch); for (let y = 0; y < ch; y++) out.data.set(px.subarray(((y + y0 - ay) * aw + (x0 - ax)) * 4, ((y + y0 - ay) * aw + (x0 - ax) + cw) * 4), y * cw * 4);
    c.getContext('2d').putImageData(out, 0, 0);
    await load($('#full'), URL.createObjectURL(await jpeg(c, 0.92, i, false))); free(c);
    if (g === fullGen) $('#cap').textContent = 'Full size, as it saves · double-tap to go back';
  } catch (err) {
    if (g === fullGen) { stage.classList.remove('full'); if (!cancelled(err)) $('#cap').textContent = 'Full size could not be shown (' + String(err && err.message || err).replace(/\.+$/, '') + ').'; }
  } finally { if (g === fullGen) stage.classList.remove('busy'); }
}
stage.addEventListener('pointerup', (e) => {
  if (stage.classList.contains('split') || e.button > 0) return;
  const t = { at: e.timeStamp, x: e.clientX, y: e.clientY };
  if (lastTap && t.at - lastTap.at < 320 && Math.hypot(t.x - lastTap.x, t.y - lastTap.y) < 30) { lastTap = null; if (stage.classList.contains('full')) { fullOff(); $('#cap').textContent = last ? caption(last.s) : ''; } else fullAt(e); }
  else lastTap = t;
});

$('#split').onclick = () => { const on = !stage.classList.toggle('split') ? false : true; $('#split').setAttribute('aria-pressed', on);
  if (on) { const im = $('#after').getBoundingClientRect(); splitAt({ clientX: im.left + im.width / 2 }); } };
window.addEventListener('keydown', (e) => {
  if (document.body.dataset.step !== 'edit' || e.target.closest('input')) return;
  if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'z') { e.preventDefault(); e.shiftKey ? restore(future, past) : restore(past, future); }
  else if (e.code === 'Space' && !e.target.closest('button')) { e.preventDefault(); stage.classList.add('hold'); }
});
window.addEventListener('keyup', (e) => { if (e.code === 'Space') stage.classList.remove('hold'); });
$('#tagR').textContent = 'Film';

// ---- photos: the whole shoot along the top; the look applies to all, brightness can be nudged per photo
// Each photo is opened once, small, before the editor shows: that proves it can be read (a HEIC on a computer, a damaged
// or empty file is named on the start screen instead of opening a black editor) and gives the strip its thumbnails.
let loadGen = 0;
const msg = (h) => { $('#msg').innerHTML = h; };
const escH = (t) => String(t).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
async function loadFiles(list, restored) {
  const g = ++loadGen, all = [...list].filter((f) => f.type.startsWith('image/') || /\.(jpe?g|png|webp|heic|heif|avif|gif)$/i.test(f.name));
  const other = [...list].length - all.length;
  if (!all.length) { msg(other ? `<b>That isn't a photo.</b> Choose JPEG, PNG, WebP or HEIC photos.` : ''); return; }
  msg(all.length > 1 ? `Opening ${all.length} photos…` : 'Opening your photo…');
  const opened = await Promise.all(all.map(async (f) => { try { const b = await createImageBitmap(f, { resizeWidth: 120, resizeQuality: 'medium' }); return { f, b }; } catch { return { f, b: null }; } }));
  if (g !== loadGen) { opened.forEach((o) => o.b && o.b.close && o.b.close()); return; }
  const ok = opened.filter((o) => o.b), bad = opened.filter((o) => !o.b).map((o) => o.f.name);
  const heic = bad.some((n) => /\.hei[cf]$/i.test(n));
  const why = heic ? 'This browser can\'t read HEIC photos. On iPhone, choose them from Photos; on a computer, export them as JPEG first.' : 'The file may be damaged, or isn\'t a photo.';
  if (!ok.length) { msg(`<b>Couldn't open ${escH(bad.length === 1 ? bad[0] : bad.length + ' photos')}.</b> ${why}`); pick.value = ''; return; }
  msg(bad.length ? `<b>Left out ${escH(bad.length === 1 ? bad[0] : bad.length + ' photos')}.</b> ${why}` : '');
  files = ok.map((o) => o.f); cur = 0; curBmpFor = -1; if (curBmp) curBmp.then((b) => b.close && b.close(), () => {}); curBmp = null;
  trims = (restored && restored.trims && restored.trims.length === files.length) ? restored.trims : files.map(() => 0);
  past.length = future.length = 0; thumbCache.forEach((u) => URL.revokeObjectURL(u)); thumbCache.clear();
  meta = await Promise.all(files.map(async (f) => readMeta(await f.slice(0, 262144).arrayBuffer())));   // camera data sits in the first few KB
  if (g !== loadGen) return;
  document.body.dataset.step = 'edit'; window.scrollTo(0, 0);
  if (!history.state || history.state.fl !== 'edit') history.pushState({ fl: 'edit' }, '');   // the phone's back swipe returns here, not out of Film Lab
  $('#after').removeAttribute('src'); $('#before').removeAttribute('src'); last = null;
  $('#shots').hidden = files.length < 2;
  $('#shots').innerHTML = files.length < 2 ? '' : files.map((f, i) => `<button class="shot" type="button" data-i="${i}" aria-current="${i === 0}" aria-label="Photo ${i + 1} of ${files.length}"><small>${i + 1}</small></button>`).join('');
  syncTop(); drawPanel(); preview(); thumbs(true);
  if (!restored) keepShoot(files);
  for (let i = 0; i < ok.length; i++) {   // small originals for the batch strip
    const b = ok[i].b;
    try { if (files.length > 1 && g === loadGen) { const c = document.createElement('canvas'); c.width = b.width; c.height = b.height; c.getContext('2d').drawImage(b, 0, 0);
      const u = URL.createObjectURL(await new Promise((r) => c.toBlob(r, 'image/jpeg', 0.7))); free(c); const el = g === loadGen && $(`#shots [data-i="${i}"]`); if (el) el.style.backgroundImage = `url(${u})`; } } catch {}
    if (b.close) b.close();
  }
}
// ---- the shoot survives a refresh: the picked photos are kept in this browser (IndexedDB) until you go back to Photos
const DB = 'filmlab-shoot';
function db() { return new Promise((ok, no) => { try { const r = indexedDB.open(DB, 1); r.onupgradeneeded = () => r.result.createObjectStore('s'); r.onsuccess = () => ok(r.result); r.onerror = () => no(r.error); } catch (e) { no(e); } }); }
async function keepShoot(list) {
  try { const total = list.reduce((a, f) => a + f.size, 0); if (total > 400e6) return dropShoot();   // too big to keep: a refresh starts over
    const d = await db(); const tx = d.transaction('s', 'readwrite'); tx.objectStore('s').put({ files: list, trims: [...trims] }, 'shoot'); d.close(); } catch {}
}
async function dropShoot() { try { const d = await db(); d.transaction('s', 'readwrite').objectStore('s').delete('shoot'); d.close(); } catch {} }
let trimSave = 0;
function keepTrims() { clearTimeout(trimSave); trimSave = setTimeout(async () => { try { const d = await db(), os = d.transaction('s', 'readwrite').objectStore('s'), r = os.get('shoot');
  r.onsuccess = () => { if (r.result) os.put({ ...r.result, trims: [...trims] }, 'shoot'); }; } catch {} }, 400); }
(async () => { try { const d = await db(); const r = d.transaction('s').objectStore('s').get('shoot');
  r.onsuccess = () => { d.close(); const v = r.result; if (v && v.files && v.files.length && document.body.dataset.step === 'start' && !files.length) loadFiles(v.files, v); }; } catch {} })();
$('#shots').onclick = (e) => { const b = e.target.closest('.shot'); if (!b || +b.dataset.i === cur) return; cur = +b.dataset.i;
  $('#shots').querySelectorAll('.shot').forEach((x) => x.setAttribute('aria-current', x === b)); if (tool === 'light') drawPanel(); preview(); thumbs(true); };
const pick = $('#pick');
pick.addEventListener('change', () => loadFiles(pick.files));
const drop = $('.drop');
['dragenter', 'dragover'].forEach((ev) => drop.addEventListener(ev, (e) => { e.preventDefault(); drop.classList.add('drag'); }));
['dragleave', 'drop'].forEach((ev) => drop.addEventListener(ev, (e) => { e.preventDefault(); drop.classList.remove('drag'); }));
drop.addEventListener('drop', (e) => e.dataTransfer?.files && loadFiles(e.dataTransfer.files));
function toStart() { loadGen++; pvLane.cancel(); thLane.cancel(); closeExport(); pick.value = ''; document.body.dataset.step = 'start'; files = []; dropShoot(); msg(''); }
$('#photos').onclick = () => { if (history.state && history.state.fl === 'edit') history.back(); else toStart(); };
window.addEventListener('popstate', () => { if (document.body.dataset.step === 'edit' && !(history.state && history.state.fl === 'edit')) toStart(); });

// ---- export: one button, sized for where the photos are going. Developing starts as soon as the sheet opens,
// so Save is ready by the time you've picked; Instagram sizes develop only the pixels Instagram keeps.
const SIZES = { post: ['Instagram post', [1080, 1350], '1080 × 1350'], story: ['Instagram story', [1080, 1920], '1080 × 1920'], full: ['Full size', null, 'up to 4032'] };
const ex = { size: 'post', fit: 'whole', mat: 'white' };
try { Object.assign(ex, JSON.parse(localStorage.getItem('filmlab-export') || '{}')); } catch {}
let outputs = [], exGen = 0, pool = [];
const saveWord = () => isTouch ? 'Save' : 'Download';
function drawSheet() {
  $('#exTitle').textContent = files.length === 1 ? 'Export 1 photo' : `Export ${files.length} photos`;
  $('#sizes').innerHTML = Object.entries(SIZES).map(([k, [l, , d]]) => `<button class="size" type="button" data-k="${k}" aria-pressed="${k === ex.size}">${l}<span>${d}</span></button>`).join('');
  const row = (id, key, items) => { $(id).innerHTML = items.map(([v, l]) => `<button class="opt" type="button" data-v="${v}" aria-pressed="${ex[key] === v}">${l}</button>`).join(''); $(id).dataset.key = key; };
  row('#fit', 'fit', [['whole', 'Whole photo'], ['fill', 'Fill the frame']]); row('#mat', 'mat', [['white', 'White'], ['black', 'Black']]);
  const box = ex.size !== 'full'; $('#fitRow').hidden = !box; $('#matRow').hidden = !box || ex.fit === 'fill';
}
function openExport() { if (!files.length) return; drawSheet(); $('#sheet').classList.add('open'); prepare(); setTimeout(() => $('#saveAll').focus(), 50); }
function closeExport() { $('#sheet').classList.remove('open'); exGen++; pool.forEach((l) => l.cancel()); }
$('#export').onclick = openExport;
$('#exClose').onclick = closeExport;
$('#sheet').addEventListener('click', (e) => { if (e.target === $('#sheet')) closeExport(); });
window.addEventListener('keydown', (e) => { if (e.key === 'Escape' && $('#sheet').classList.contains('open')) closeExport(); });
$('#sizes').onclick = (e) => { const b = e.target.closest('.size'); if (!b || b.dataset.k === ex.size) return; ex.size = b.dataset.k; keepEx(); };
['#fit', '#mat'].forEach((id) => { $(id).onclick = (e) => { const b = e.target.closest('.opt'); if (!b || ex[$(id).dataset.key] === b.dataset.v) return; ex[$(id).dataset.key] = b.dataset.v; keepEx(); }; });
function keepEx() { try { localStorage.setItem('filmlab-export', JSON.stringify(ex)); } catch {} drawSheet(); prepare(); }
async function prepare() {
  const g = ++exGen, s = { ...st }, n = files.length, full = ex.size === 'full', spec = SIZES[ex.size][1], tw = [...trims];
  delete $('#saveAll').dataset.retry;
  pool.forEach((l) => l.cancel());
  // full size, or fewer photos than cores: one photo at a time, in bands across every worker (a phone has memory for one
  // full-size frame); otherwise several photos at once, one worker each
  const banded = full || n < CORES, want = banded ? 1 : Math.max(1, Math.min(n, CORES));
  while (pool.length < CORES) pool.push(new Lane());
  outputs = new Array(n); let done = 0;
  const btn = $('#saveAll'), stat = $('#exStatus'); btn.setAttribute('aria-disabled', 'true'); btn.textContent = n === 1 ? 'Developing…' : `Developing 0 of ${n}…`; stat.textContent = '';
  const t0 = performance.now(), notes = [];
  let next = 0;
  const work = async (lane) => {
    while (next < n) {
      const i = next++;
      outputs[i] = await developOne(i, banded ? pool.slice(0, CORES) : [lane], s, full, spec, tw[i], notes, g);
      if (g !== exGen) return;
      done++; btn.textContent = done < n ? `Developing ${done} of ${n}…` : '';
    }
  };
  try {
    await Promise.all(pool.slice(0, want).map(work));
    if (g !== exGen) return;
    btn.setAttribute('aria-disabled', 'false');
    btn.textContent = n === 1 ? `${saveWord()} to ${isTouch ? 'Photos' : 'this computer'}` : `${saveWord()} ${n} photos to ${isTouch ? 'Photos' : 'this computer'}`;
    stat.textContent = `Ready in ${((performance.now() - t0) / 1000).toFixed(1)} s${notes.length ? ' · ' + notes[0] : ''}${isTouch ? '. Keeps the date taken, not the location.' : '. Keeps the date taken, not the location.'}`;
  } catch (err) {
    if (g !== exGen || cancelled(err)) return;
    btn.textContent = 'Try again'; btn.setAttribute('aria-disabled', 'false'); btn.dataset.retry = 1;
    stat.textContent = 'A photo could not be developed: ' + (err && err.message || err);
  }
}
async function developOne(i, lanes, s, full, box, trim, notes, g) {
  let r, orig, edge = MAX_EDGE;
  for (;;) {   // full size first; if the phone runs out of memory, develop that photo smaller and say so
    try {
      const fr = await frameOf(i, full ? { edge } : { box, fill: ex.fit === 'fill' }, s);
      if (g !== exGen) throw new Error(CANCELLED);   // the size or sheet changed while this photo was being read: don't send it on
      fr.opts.colourPath = 'direct';   // the saved photo runs the film maths per pixel; only the preview reads the faster colour table
      let labEv;   // bands meter the lab exposure once, on the same small copy the preview meters, so the file prints as the preview shows
      if (lanes.length > 1 && s.expo !== 'off') { const pf = await frameOf(i, full ? { edge: 480 } : { box: box.map((v) => Math.round(v * 0.4)), fill: ex.fit === 'fill' }, s); const pr = await lanes[0].run(pf, s, seedOf(i, s), trim); labEv = pr.log && pr.log.labEvExact; }
      if (g !== exGen) throw new Error(CANCELLED);
      orig = s.strength < 100 ? fr.pixels.slice() : null; r = await runBanded(lanes, fr, s, seedOf(i, s), trim, labEv); break;
    } catch (err) {
      if (cancelled(err) || !full || edge <= 2048) throw err;
      edge = edge > 3024 ? 3024 : 2048; notes[0] = 'some photos are smaller: full size ran out of memory';
    }
  }
  if (g !== exGen) throw new Error(CANCELLED);
  let c = bordered({ ...r, pixels: mix(r.pixels, orig, s.strength) }, s.border, i, s);
  if (box) { // place the frame on an Instagram canvas
    const [TW, TH] = box, o = document.createElement('canvas'); o.width = TW; o.height = TH; const x = o.getContext('2d');
    x.fillStyle = ex.mat === 'black' ? '#0b0b0b' : '#f6f4ef'; x.fillRect(0, 0, TW, TH);
    const k = ex.fit === 'fill' ? Math.max(TW / c.width, TH / c.height) : Math.min(1, TW * 0.9 / c.width, TH * 0.9 / c.height);
    const w = Math.round(c.width * k), h = Math.round(c.height * k); x.imageSmoothingQuality = 'high';
    x.drawImage(c, Math.round((TW - w) / 2), Math.round((TH - h) / 2), w, h); free(c); c = o;
  }
  const out = await jpeg(c, 0.93, i, true); free(c);
  const tag = `${s.body}_${s.stock}${box ? '_' + (box[1] > 1500 ? 'story' : 'post') : ''}`;
  return new File([out], files[i].name.replace(/\.[^.]+$/, '') + '_' + tag + '.jpg', { type: 'image/jpeg', lastModified: files[i].lastModified });
}
// save: share sheet ("Save Image") on iPhone; Claude's own saver inside Claude; else download
let dl = null; try { window.claude && claude.use('downloads').then((d) => { dl = d; }, () => {}); } catch {}
async function saveFiles(list) {
  if (navigator.canShare && navigator.canShare({ files: list })) {
    try { await navigator.share({ files: list }); return true; } catch (err) { if (err.name === 'AbortError') return false; }
  }
  if (dl) { for (const f of list) { try { await dl.save({ filename: f.name, data: f }); } catch (err) { if (err && err.code === 'declined') return false; } } return true; }
  for (const f of list) { const a = document.createElement('a'); a.href = URL.createObjectURL(f); a.download = f.name; document.body.append(a); a.click(); a.remove(); }
  return true;
}
$('#saveAll').onclick = async () => {
  const b = $('#saveAll'); if (b.dataset.retry) { delete b.dataset.retry; return prepare(); }
  if (b.getAttribute('aria-disabled') === 'true' || !outputs.every(Boolean)) return;
  if (await saveFiles(outputs)) $('#exStatus').textContent = isTouch ? 'Saved. Choose another size, or close.' : 'Downloaded.';
};
// the current look as a .cube LUT (colour and tone; grain, halation and softness need the full develop)
$('#lut').onclick = () => {
  const s = STOCKS[st.stock], sc = E.SCANNERS[st.scanner].name, pushTxt = st.push ? (st.push > 0 ? ' push ' + st.push : ' pull ' + -st.push) : '';
  const ceTxt = st.camEv ? ` shot ${st.camEv > 0 ? '+' : ''}${st.camEv}` : '', exTxt = st.expired ? ` expired ${st.expired * 10} yrs` : '';
  const title = `Film Lab ${s.short} ${sc}${pushTxt}${ceTxt}${exTxt}`, txt = E.lut(st.stock, { push: st.push, scanner: st.scanner, trim: TRIM[st.expo] || 0, camEv: st.camEv, expired: st.expired, title }, 33);
  saveFiles([new File([txt], title.replace(/[^A-Za-z0-9]+/g, '_').replace(/_+$/, '') + '.cube', { type: 'text/plain' })]);
};
}
// open with no signal from the home screen (sw.js keeps the app's own files; photos never leave the phone)
if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js').catch(() => {});
