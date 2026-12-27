/* Film engine: a straight port of filmcam.py (the six looks) so it runs on the phone.
   Same physical chain, same numbers. Works in a Web Worker and in Node (for testing). */
(function (root) {
'use strict';
// v1 looks, split: the body/lens gives format, vignetting, softness, CA, bloom, flash and fixed
// exposure; the stock gives colour, curve, halation (CineStill has no anti-halation layer) and grain.
// The default stock of each body is its v1 pairing, so v1 renders are unchanged.
const BODIES = {
 contax_t2: { name: 'Contax T2', kind: '35mm compact', frame_mm: 36, aspect: 1.5, stock: 'portra400', stocks: null,
  vignette: [0.28, 2.2], corner_soft: 0.25, ca: 0, mtf_um: 9, bloom: 0.04, flash: false, fixed_exposure: null },
 funsaver: { name: 'Kodak FunSaver', kind: 'Disposable, flash', frame_mm: 36, aspect: 1.5, stock: 'ultramax400', stocks: ['ultramax400'],
  vignette: [0.55, 2.0], corner_soft: 0.85, ca: 0.0016, mtf_um: 22, bloom: 0.08, flash: true, fixed_exposure: { f: 10, t: 1 / 125 } },
 ae1: { name: 'Canon AE-1', kind: '35mm SLR', frame_mm: 36, aspect: 1.5, stock: 'cinestill800t', stocks: null,
  vignette: [0.32, 2.2], corner_soft: 0.30, ca: 0, mtf_um: 12, bloom: 0.06, flash: false, fixed_exposure: null },
 m6: { name: 'Leica M6', kind: '35mm rangefinder', frame_mm: 36, aspect: 1.5, stock: 'hp5', stocks: null,
  vignette: [0.30, 2.2], corner_soft: 0.20, ca: 0, mtf_um: 10, bloom: 0.04, flash: false, fixed_exposure: null },
 // v2 additions: lens/format character from published specs, NOT yet calibrated against real scans
 mju2: { name: 'Olympus mju II', kind: '35mm compact, auto flash', frame_mm: 36, aspect: 1.5, stock: 'ultramax400', stocks: null,
  vignette: [0.34, 2.1], corner_soft: 0.30, ca: 0.0005, mtf_um: 10, bloom: 0.05, flash: false, fixed_exposure: null },
 t4: { name: 'Yashica T4', kind: '35mm compact, Tessar', frame_mm: 36, aspect: 1.5, stock: 'portra400', stocks: null,
  vignette: [0.30, 2.2], corner_soft: 0.22, ca: 0, mtf_um: 8, bloom: 0.04, flash: false, fixed_exposure: null },
 rollei: { name: 'Rolleiflex 2.8F', kind: '120 TLR, 6x6', frame_mm: 56, aspect: 1, stock: 'pro400h',
  stocks: ['portra400', 'pro400h', 'cinestill800t', 'cinestill400d', 'gold', 'hp5', 'ektar100', 'e100', 'superia400', 'portra800', 'trix400', 'delta3200'],
  vignette: [0.22, 2.2], corner_soft: 0.20, ca: 0, mtf_um: 8, bloom: 0.04, flash: false, fixed_exposure: null },
 sureshot: { name: 'Canon Sure Shot', kind: '35mm point-and-shoot, flash', frame_mm: 36, aspect: 1.5, stock: 'gold', stocks: null,
  vignette: [0.40, 2.0], corner_soft: 0.45, ca: 0.0008, mtf_um: 15, bloom: 0.06, flash: 'always', ambient_drop: 1.4, fixed_exposure: null },
 // new in v2, not yet calibrated to scans: 6x6 frame (56 mm), so grain and halation are finer
 hasselblad: { name: 'Hasselblad 500C/M', kind: '120 medium format, 6x6', frame_mm: 56, aspect: 1, stock: 'portra400',
  stocks: ['portra400', 'pro400h', 'cinestill800t', 'cinestill400d', 'gold', 'hp5', 'ektar100', 'e100', 'superia400', 'portra800', 'trix400', 'delta3200'],
  vignette: [0.18, 2.2], corner_soft: 0.10, ca: 0, mtf_um: 7, bloom: 0.03, flash: false, fixed_exposure: null },
 // Ricoh GR1: 28mm f/2.8 GR lens; reviews: "The lens is sharp!", "a good amount of contrast", "a touch of vignetting" (35mmc)
 gr1: { name: 'Ricoh GR1', kind: '35mm compact, 28mm f/2.8', frame_mm: 36, aspect: 1.5, stock: 'trix400', stocks: null,
  vignette: [0.26, 2.2], corner_soft: 0.14, ca: 0, mtf_um: 7, bloom: 0.03, flash: false, fixed_exposure: null },
 // Fuji Natura Classica: 28-56mm f/2.8-5.4 zoom made for Natura 1600; its night portrait mode blends a slow shutter
 // with the flash, so the background keeps its ambient light instead of going black (Natura S manual and reviews)
 natura: { name: 'Fuji Natura Classica', kind: '35mm compact, night flash', frame_mm: 36, aspect: 1.5, stock: 'superia400', stocks: null,
  vignette: [0.32, 2.1], corner_soft: 0.30, ca: 0.0004, mtf_um: 11, bloom: 0.05, flash: 'always', ambient_drop: 0.6, fixed_exposure: null },
 // Mamiya 7 + 80mm f/4: 6x7 frame, 56 x 69.5 mm; Ken Rockwell: "sharp at every aperture", "no visible light falloff, even at f/4", "no distortion"
 mamiya7: { name: 'Mamiya 7', kind: '120 rangefinder, 6x7', frame_mm: 69.5, aspect: 69.5 / 56, stock: 'portra400',
  stocks: ['portra400', 'pro400h', 'cinestill800t', 'cinestill400d', 'gold', 'hp5', 'ektar100', 'e100', 'superia400', 'portra800', 'trix400', 'delta3200'],
  vignette: [0.08, 2.2], corner_soft: 0.06, ca: 0, mtf_um: 6, bloom: 0.03, flash: false, fixed_exposure: null },
};
const STOCKS = {
 portra400: { hlDesat: 0.3, name: 'Kodak Portra 400', short: 'Portra 400', edge: 'KODAK PORTRA 400', iso: 400, exposure_ev: 0.5, wb: [1, 1, 1],
  lo: [0.060, 0.055, 0.050], hi: [0.965, 0.955, 0.925], mid: [-0.05, 0, 0.08], k_lo: 0.62, k_hi: 0.42, sat: 0.93,
  hues: [[140, 45, -12, 0.80, 0], [250, 40, -14, 0.78, 0.01], [55, 30, 2, 1.00, 0.01], [25, 25, 4, 0.92, 0]],
  halation: [0.10, 0.004, [1, 0.40, 0.10]], adjacency: 0.12, grain: { um: 11, amp: 0.022, chroma: 0.35, coarse: 0.35 }, mono: null },
 ultramax400: { hlDesat: 0.15, name: 'Kodak UltraMax 400', short: 'UltraMax 400', edge: 'KODAK 400 UL', iso: 400, exposure_ev: 0.3, wb: [1, 1, 0.96],
  lo: [0.065, 0.075, 0.060], hi: [0.975, 0.945, 0.860], mid: [-0.10, 0, 0.10], k_lo: 0.74, k_hi: 0.50, sat: 1.12,
  hues: [[140, 45, -16, 0.92, 0], [250, 40, -6, 0.92, 0], [60, 35, -3, 1.12, 0], [30, 25, 0, 1.12, 0]],
  halation: [0.14, 0.004, [1, 0.45, 0.12]], adjacency: 0.2, grain: { um: 16, amp: 0.032, chroma: 0.45, coarse: 0.45 }, mono: null },
 cinestill800t: { hlDesat: 0.25, name: 'CineStill 800T', short: 'CineStill 800T', edge: 'CINESTILL 800T', iso: 800, exposure_ev: 0, wb: [0.80, 0.94, 1.20],
  lo: [0.040, 0.062, 0.078], hi: [0.965, 0.950, 0.950], mid: [0.05, 0, -0.05], k_lo: 0.64, k_hi: 0.45, sat: 0.96,
  hues: [[140, 45, 18, 0.80, 0], [250, 40, -10, 0.95, 0], [55, 30, -4, 1.0, 0], [25, 25, -3, 1.08, 0]],
  halation: [1.2, 0.006, [1, 0.22, 0.04]], adjacency: 0.15, grain: { um: 18, amp: 0.036, chroma: 0.50, coarse: 0.45 }, mono: null },
 pro400h: { hlDesat: 0.35, name: 'Fujifilm Pro 400H', short: 'Pro 400H', edge: 'FUJI 400H', iso: 400, exposure_ev: 1.0, wb: [0.98, 1, 1],
  lo: [0.075, 0.088, 0.086], hi: [0.950, 0.962, 0.952], mid: [0.05, -0.05, 0], k_lo: 0.52, k_hi: 0.38, sat: 0.84,
  hues: [[140, 50, 16, 0.80, 0.01], [250, 40, -12, 0.72, 0.02], [55, 30, -2, 0.94, 0.015], [25, 25, -6, 0.88, 0]],
  halation: [0.06, 0.004, [1, 0.45, 0.15]], adjacency: 0.12, grain: { um: 10, amp: 0.020, chroma: 0.30, coarse: 0.30 }, mono: null },
 gold: { hlDesat: 0.2, name: 'Kodak Gold (flash-scan tuned)', short: 'Gold', edge: 'KODAK GOLD 200', iso: 200, exposure_ev: 0.35, wb: [0.97, 1, 0.97],
  lo: [0.036, 0.032, 0.024], hi: [0.960, 0.950, 0.905], mid: [0.03, -0.06, 0.06], k_lo: 0.66, k_hi: 0.50, sat: 1.05,
  hues: [[95, 30, 0, 1.12, 0], [55, 35, 6, 0.86, 0], [180, 40, 0, 0.92, 0]],
  halation: [0.08, 0.004, [1, 0.45, 0.12]], adjacency: 0.2, grain: { um: 14, amp: 0.028, chroma: 0.40, coarse: 0.40 }, mono: null },
 ektar100: { hlDesat: 0.10, name: 'Kodak Ektar 100', short: 'Ektar 100', edge: 'KODAK EKTAR 100', iso: 100, exposure_ev: 0.2, wb: [1.01, 1, 0.98],
  lo: [0.050, 0.048, 0.046], hi: [0.975, 0.962, 0.940], mid: [-0.04, 0, 0.04], k_lo: 0.78, k_hi: 0.56, sat: 1.22,
  hues: [[25, 25, 3, 1.10, 0], [140, 45, -6, 1.05, 0], [250, 40, -4, 1.10, 0]],
  halation: [0.07, 0.004, [1, 0.40, 0.10]], adjacency: 0.18, grain: { um: 6, amp: 0.012, chroma: 0.30, coarse: 0.25 }, mono: null },
 superia400: { hlDesat: 0.18, name: 'Fujifilm Superia 400', short: 'Superia 400', edge: 'FUJICOLOR 400', iso: 400, exposure_ev: 0.4, wb: [0.98, 1, 1.02],
  lo: [0.062, 0.066, 0.070], hi: [0.962, 0.962, 0.948], mid: [0.02, -0.02, 0.0], k_lo: 0.66, k_hi: 0.46, sat: 1.06,
  hues: [[140, 45, -8, 1.14, 0], [250, 40, -4, 1.05, 0], [55, 30, -2, 0.96, 0], [25, 25, -2, 0.94, 0]],
  halation: [0.09, 0.004, [1, 0.40, 0.14]], adjacency: 0.16, grain: { um: 14, amp: 0.030, chroma: 0.42, coarse: 0.40 }, mono: null },
 portra800: { hlDesat: 0.28, name: 'Kodak Portra 800', short: 'Portra 800', edge: 'KODAK PORTRA 800', iso: 800, exposure_ev: 0.4, wb: [1, 1, 1],
  lo: [0.058, 0.054, 0.050], hi: [0.962, 0.952, 0.922], mid: [-0.04, 0, 0.07], k_lo: 0.64, k_hi: 0.43, sat: 0.95,
  hues: [[140, 45, -12, 0.82, 0], [250, 40, -14, 0.80, 0.01], [55, 30, 2, 1.00, 0.01], [25, 25, 4, 0.92, 0]],
  halation: [0.11, 0.004, [1, 0.40, 0.10]], adjacency: 0.12, grain: { um: 14, amp: 0.030, chroma: 0.38, coarse: 0.38 }, mono: null },
 trix400: { hlDesat: 0, name: 'Kodak Tri-X 400', short: 'Tri-X 400', edge: 'KODAK TRI-X 400', iso: 400, exposure_ev: 0, wb: [1, 1, 1],
  lo: [0.040, 0.040, 0.040], hi: [0.950, 0.950, 0.950], mid: [0, 0, 0], k_lo: 0.88, k_hi: 0.60, sat: 0, hues: [],
  halation: [0.05, 0.004, [1, 1, 1]], adjacency: 0.28, grain: { um: 22, amp: 0.034, chroma: 0, coarse: 0.55 }, mono: [0.38, 0.50, 0.12] },
 hp5: { hlDesat: 0, name: 'Ilford HP5 Plus', short: 'HP5 Plus', edge: 'ILFORD HP5 PLUS', iso: 400, exposure_ev: 0, wb: [1, 1, 1],
  lo: [0.045, 0.045, 0.045], hi: [0.955, 0.955, 0.955], mid: [0, 0, 0], k_lo: 0.78, k_hi: 0.55, sat: 0, hues: [],
  halation: [0.05, 0.004, [1, 1, 1]], adjacency: 0.25, grain: { um: 20, amp: 0.030, chroma: 0, coarse: 0.50 }, mono: [0.30, 0.56, 0.14] },
 // Ektachrome E100 (Kodak E-4000): EI 100 daylight, RMS granularity 8 "extremely fine", "neutral color balance",
 // "moderately enhanced color saturation", low D-min for clean whites. Reversal film: deep blacks, short highlight latitude.
 e100: { hlDesat: 0.06, name: 'Kodak Ektachrome E100', short: 'Ektachrome E100', edge: 'KODAK E100', iso: 100, exposure_ev: 0, wb: [1, 1, 1], reversal: true,
  lo: [0.018, 0.018, 0.020], hi: [0.985, 0.982, 0.978], mid: [0, 0, 0.02], k_lo: 0.98, k_hi: 0.66, sat: 1.16,
  hues: [[250, 40, -4, 1.10, 0], [140, 45, -4, 1.06, 0], [25, 25, 2, 1.04, 0]],
  halation: [0.05, 0.004, [1, 0.40, 0.10]], adjacency: 0.18, grain: { um: 6, amp: 0.012, chroma: 0.28, coarse: 0.22 }, mono: null },
 // CineStill 400D: daylight colour, ISO 400 (200 to 800), "soft color palette", "warm skin tones", "slight lean to green
 // in the shadows", "fine grain"; no anti-halation layer, so the same red halation as 800T (Japan Camera Hunter review)
 cinestill400d: { hlDesat: 0.25, name: 'CineStill 400D', short: 'CineStill 400D', edge: 'CINESTILL 400D', iso: 400, exposure_ev: 0.3, wb: [1, 1, 1],
  lo: [0.050, 0.062, 0.054], hi: [0.968, 0.955, 0.935], mid: [-0.04, 0, 0.05], k_lo: 0.62, k_hi: 0.44, sat: 1.0,
  hues: [[140, 45, 6, 0.90, 0], [250, 40, -8, 0.92, 0], [55, 30, 2, 1.0, 0.01], [25, 25, 3, 0.96, 0]],
  halation: [1.2, 0.006, [1, 0.22, 0.04]], adjacency: 0.14, grain: { um: 12, amp: 0.024, chroma: 0.36, coarse: 0.35 }, mono: null },
 // Ilford Delta 3200: ISO 1000 true speed, made to be shot at EI 1600 to 6400 (Ilford data sheet), so a frame at 3200 is
 // pushed: hard shadows and the heaviest grain in the range
 delta3200: { hlDesat: 0, name: 'Ilford Delta 3200', short: 'Delta 3200', edge: 'ILFORD DELTA 3200', iso: 3200, exposure_ev: -0.3, wb: [1, 1, 1],
  lo: [0.050, 0.050, 0.050], hi: [0.945, 0.945, 0.945], mid: [0, 0, 0], k_lo: 0.86, k_hi: 0.58, sat: 0, hues: [],
  halation: [0.06, 0.004, [1, 1, 1]], adjacency: 0.30, grain: { um: 30, amp: 0.050, chroma: 0, coarse: 0.65 }, mono: [0.30, 0.56, 0.14] },
};
// lab scan rendition, applied after the film (display-referred). From published lab comparisons,
// not measured from scanner files: Frontier = punchier, warmer, deeper blacks, golden skin;
// Noritsu = neutral black point, flatter, more shadow detail, softer colour.
const SCANNERS = {
 lab: { name: 'As calibrated' },
 frontier: { name: 'Frontier', sharpen: 0.22, contrast: 0.28, black: 0.014, sat: 1.10, warm: [1.018, 1.0, 0.972] },
 noritsu: { name: 'Noritsu', sharpen: 0.10, contrast: -0.16, black: -0.010, sat: 0.95, warm: [1.0, 1.0, 1.005] },
};
const LR = 0.2126, LG = 0.7152, LB = 0.0722;
const REF_EDGE = 4032;   // the long edge the grain was calibrated at (a 12 MP export)

const S2L = new Float32Array(256);
for (let i = 0; i < 256; i++) { const x = i / 255; S2L[i] = x <= 0.04045 ? x / 12.92 : Math.pow((x + 0.055) / 1.055, 2.4); }
const s2l = (x) => x <= 0.04045 ? x / 12.92 : Math.pow((x + 0.055) / 1.055, 2.4);
const l2s = (x) => { x = x < 0 ? 0 : x; return x <= 0.0031308 ? 12.92 * x : 1.055 * Math.pow(x, 1 / 2.4) - 0.055; };

const M1 = [[0.4122214708, 0.5363325363, 0.0514459929], [0.2119034982, 0.6806995451, 0.1073969566], [0.0883024619, 0.2817188376, 0.6299787005]];
const M2 = [[0.2104542553, 0.7936177850, -0.0040720468], [1.9779984951, -2.4285922050, 0.4505937099], [0.0259040371, 0.7827717662, -0.8086757660]];
function inv3(m) {
  const [a, b, c] = m[0], [d, e, f] = m[1], [g, h, i] = m[2];
  const A = e * i - f * h, B = -(d * i - f * g), C = d * h - e * g, det = a * A + b * B + c * C;
  return [[A / det, -(b * i - c * h) / det, (b * f - c * e) / det], [B / det, (a * i - c * g) / det, -(a * f - c * d) / det], [C / det, -(a * h - b * g) / det, (a * e - b * d) / det]];
}
const M1i = inv3(M1), M2i = inv3(M2);
// Display P3 -> linear sRGB (Bradford-adapted, shared D65 white); P3S rows sum to 1, so neutrals stay neutral
const P3S = [[1.2249401, -0.2249401, 0], [-0.0420569, 1.0420569, 0], [-0.0196376, -0.0786361, 1.0982735]], SP3 = inv3(P3S);
const sstep = (a, b, x) => { const t = Math.min(1, Math.max(0, (x - a) / (b - a))); return t * t * (3 - 2 * t); };
function urand(seed) { let a = seed >>> 0; return () => { a = (a + 0x6D2B79F5) >>> 0; let t = a; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; }
// date back: quartz LED imprint as a 7-segment coverage mask at the bottom right of the frame
const SEG7 = { 0: 'abcdef', 1: 'bc', 2: 'abdeg', 3: 'abcdg', 4: 'bcfg', 5: 'acdfg', 6: 'acdefg', 7: 'abc', 8: 'abcdefg', 9: 'abcdfg' };
function dateMask(text, w, h, big, dy, fh, dx, fw) {
  const m = new Float32Array(w * h), Hd = big * 0.028, Wd = Hd * 0.56, t = Hd * 0.15, gap = Hd * 0.3;
  const rect = (a, b, c, d) => { const x0 = Math.max(0, Math.floor(a)), x1 = Math.min(w, Math.ceil(a + c)), y0 = Math.max(0, Math.floor(b)), y1 = Math.min(h, Math.ceil(b + d));
    for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) m[y * w + x] = 1; };
  let total = 0; for (const ch of text) total += ch === ' ' ? Wd * 0.55 : ch === "'" ? t * 1.6 + gap : Wd + gap;
  let x = (fw || w) - big * 0.04 - total - (dx || 0); const y0 = (fh || h) - big * 0.035 - Hd - (dy || 0);
  for (const ch of text) {
    if (ch === ' ') { x += Wd * 0.55; continue; }
    if (ch === "'") { rect(x, y0, t * 1.1, Hd * 0.3); x += t * 1.6 + gap; continue; }
    for (const sg of SEG7[ch] || '') {
      if (sg === 'a') rect(x + t * 0.5, y0, Wd - t, t); if (sg === 'd') rect(x + t * 0.5, y0 + Hd - t, Wd - t, t); if (sg === 'g') rect(x + t * 0.5, y0 + Hd / 2 - t / 2, Wd - t, t);
      if (sg === 'b') rect(x + Wd - t, y0 + t * 0.5, t, Hd / 2 - t * 0.5); if (sg === 'c') rect(x + Wd - t, y0 + Hd / 2, t, Hd / 2 - t * 0.5);
      if (sg === 'f') rect(x, y0 + t * 0.5, t, Hd / 2 - t * 0.5); if (sg === 'e') rect(x, y0 + Hd / 2, t, Hd / 2 - t * 0.5);
    }
    x += Wd + gap;
  }
  return m;
}

// ---- gaussian blur, scipy-compatible (truncate 4, mode reflect)
function kernel(s) {
  const r = Math.floor(4 * s + 0.5), k = new Float32Array(2 * r + 1); let sum = 0;
  for (let i = -r; i <= r; i++) { k[i + r] = Math.exp(-0.5 * i * i / (s * s)); sum += k[i + r]; }
  for (let i = 0; i < k.length; i++) k[i] /= sum;
  return k;
}
const refl = (i, n) => { while (i < 0 || i >= n) { if (i < 0) i = -i - 1; if (i >= n) i = 2 * n - i - 1; } return i; };
function gauss(src, w, h, s) {
  const k = kernel(s), r = (k.length - 1) / 2, n = w * h, out = new Float32Array(n);
  const tmp = new Float32Array(n), row = new Float32Array(w + 2 * r), k0 = k[r];
  for (let y = 0; y < h; y++) {
    const o = y * w;
    for (let x = -r; x < w + r; x++) row[x + r] = src[o + refl(x, w)];
    for (let x = 0; x < w; x++) { // symmetric kernel: pair the taps either side of the centre
      const c = x + r; let a = k0 * row[c];
      for (let j = 1; j <= r; j++) a += k[r + j] * (row[c - j] + row[c + j]);
      tmp[o + x] = a;
    }
  }
  for (let y = 0; y < h; y++) {
    const o = y * w;
    for (let j = 0; j < k.length; j++) {
      const kv = k[j], so = refl(y + j - r, h) * w;
      for (let x = 0; x < w; x++) out[o + x] += kv * tmp[so + x];
    }
  }
  return out;
}
// filmcam.blur: big sigmas run on a decimated copy and come back with linear zoom.
// BLUR_DY is the first row of the band being developed (0 for a whole frame): the decimation grid is laid on the frame's
// rows, not the band's, so a photo developed in bands by several workers gets the same blur as one developed whole.
let BLUR_DY = 0, BLUR_DX = 0;   // BLUR_DX: the same for columns, for a piece of the frame (the full-size view)
const gridStart = (f, d = BLUR_DY) => { const r0 = (f - (d % f)) % f; return r0 > 0 ? r0 - f : 0; };   // first row (or column) of the grid, <= 0
function blur(src, w, h, s) {
  if (s < 0.3) return src;
  if (s <= 3) return gauss(src, w, h, s);
  if (s <= 6) return blurBox(src, w, h, s);
  const f = Math.floor(s / 3), y0 = gridStart(f), x0 = gridStart(f, BLUR_DX), sw = Math.ceil((w - x0) / f), sh = Math.ceil((h - y0) / f);
  const small = new Float32Array(sw * sh);
  for (let y = 0; y < sh; y++) { const yy = Math.max(0, Math.min(h - 1, y0 + y * f)); for (let x = 0; x < sw; x++) small[y * sw + x] = src[yy * w + Math.max(0, Math.min(w - 1, x0 + x * f))]; }
  return zoom(gauss(small, sw, sh, s / f), sw, sh, w, h, x0, 1 / f, y0);
}
// 3-6 px: average f x f blocks (so fine detail can't alias), blur the small copy, zoom back. The block average
// adds (f^2-1)/12 of variance and shifts the centre by (f-1)/2, both taken out, so the result matches gauss().
function blurBox(src, w, h, s) {
  const f = Math.floor(s / 1.5), y0 = gridStart(f), x0 = gridStart(f, BLUR_DX), sw = Math.ceil((w - x0) / f), sh = Math.ceil((h - y0) / f), small = new Float32Array(sw * sh);
  for (let y = 0; y < sh; y++) for (let x = 0; x < sw; x++) {
    let a = 0, n = 0;
    for (let dy = 0; dy < f; dy++) { const yy = y0 + y * f + dy; if (yy < 0) continue; if (yy >= h) break; const o = yy * w; for (let dx = 0; dx < f; dx++) { const xx = x0 + x * f + dx; if (xx < 0) continue; if (xx >= w) break; a += src[o + xx]; n++; } }
    small[y * sw + x] = n ? a / n : 0;
  }
  const ss = Math.sqrt(Math.max(0.25, s * s - (f * f - 1) / 12)) / f;
  return zoom(gauss(small, sw, sh, ss), sw, sh, w, h, x0 + (f - 1) / 2, 1 / f, y0 + (f - 1) / 2);
}
// bilinear zoom: output pixel x reads the small image at (x - off) * k, clamped to its edges
function zoom(b, sw, sh, w, h, off, k, offY) {
  if (offY === undefined) offY = off;
  const out = new Float32Array(w * h), X0 = new Int32Array(w), X1 = new Int32Array(w), TX = new Float32Array(w);
  for (let x = 0; x < w; x++) { let xx = (x - off) * k; xx = xx < 0 ? 0 : xx > sw - 1 ? sw - 1 : xx; const x0 = Math.floor(xx); X0[x] = x0; X1[x] = Math.min(sw - 1, x0 + 1); TX[x] = xx - x0; }
  for (let y = 0; y < h; y++) {
    let yy = (y - offY) * k; yy = yy < 0 ? 0 : yy > sh - 1 ? sh - 1 : yy;
    const y0 = Math.floor(yy), ty = yy - y0, r0 = y0 * sw, r1 = Math.min(sh - 1, y0 + 1) * sw, o = y * w;
    for (let x = 0; x < w; x++) {
      const x0 = X0[x], x1 = X1[x], tx = TX[x];
      const a = b[r0 + x0] + (b[r0 + x1] - b[r0 + x0]) * tx, c = b[r1 + x0] + (b[r1 + x1] - b[r1 + x0]) * tx;
      out[o + x] = a + (c - a) * ty;
    }
  }
  return out;
}

function rng(seed) { // mulberry32 + Box-Muller
  let a = seed >>> 0, spare = null;
  const u = () => { a = (a + 0x6D2B79F5) >>> 0; let t = a; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return (((t ^ (t >>> 14)) >>> 0) + 1) / 4294967297; };
  return () => { if (spare !== null) { const s = spare; spare = null; return s; } const r = Math.sqrt(-2 * Math.log(u())), t = 2 * Math.PI * u(); spare = r * Math.sin(t); return r * Math.cos(t); };
}
function crc32(str) { let c, crc = 0xFFFFFFFF; for (let i = 0; i < str.length; i++) { c = (crc ^ str.charCodeAt(i)) & 0xFF; for (let k = 0; k < 8; k++) c = c & 1 ? (c >>> 1) ^ 0xEDB88320 : c >>> 1; crc = (crc >>> 8) ^ c; } return (crc ^ 0xFFFFFFFF) >>> 0; }

/* develop(rgba, w, h, opts)
   rgba: pixels of the already-cropped 3:2 frame. opts.W/opts.H: size of the full (uncropped) frame
   at this scale, opts.ox/oy: crop offset. Lens falloff is measured on the full frame, as filmcam does. */
function develop(rgba, w, h, bodyKey, stockKey, opts) {
  const o = opts || {}, log = {}, body = BODIES[bodyKey], stock = STOCKS[stockKey || body.stock];
  const fl = o.flash === 'on' ? 'always' : o.flash === 'off' ? false : body.flash;
  const cam = Object.assign({ ambient_drop: 1.7 }, body, stock, { flash: fl, name: body.name + ' + ' + stock.name });
  const scan = SCANNERS[o.scanner || 'lab'], push = o.push || 0;
  const W = o.W || w, H = o.H || h, ox = o.ox || 0, oy = o.oy || 0, N = w * h;
  const big = Math.max(W, H), pxum = big / (cam.frame_mm * 1000);
  // a band of a larger frame (several workers develop one photo together): FH is the frame's height, DY this band's first row in it
  const FH = o.frameH || h, DY = o.bandY || 0; BLUR_DY = DY;
  // a crop of a larger frame (the full-size view): FW is the frame's width, DX the crop's first column in it
  const FW = o.frameW || w, DX = o.bandX || 0; BLUR_DX = DX;
  let R = new Float32Array(N), G = new Float32Array(N), B = new Float32Array(N);
  let hl = new Float32Array(N), rad = new Float32Array(N);
  const p3 = !!o.p3;
  const cx = (W - 1) / 2, cy = (H - 1) / 2, ax = W / big, ay = H / big, nrm = Math.hypot(ax, ay);
  for (let y = 0, i = 0; y < h; y++) {
    const dy = ((y + oy - cy) / cy) * ay;
    for (let x = 0; x < w; x++, i++) {
      const dx = ((x + ox - cx) / cx) * ax;
      rad[i] = Math.sqrt(dx * dx + dy * dy) / nrm;
      let r = S2L[rgba[i * 4]], g = S2L[rgba[i * 4 + 1]], b = S2L[rgba[i * 4 + 2]];
      if (p3) { const r2 = P3S[0][0] * r + P3S[0][1] * g + P3S[0][2] * b, g2 = P3S[1][0] * r + P3S[1][1] * g + P3S[1][2] * b; b = P3S[2][0] * r + P3S[2][1] * g + P3S[2][2] * b; r = r2; g = g2; }   // out-of-gamut values stay: the curve decides
      // 1. highlight headroom (triggered by the brightest channel, as emulsion layers are), 2. stock white balance
      const L = Math.max(r, 0.85 * g, 0.7 * b); let t = (L - 0.8) / 0.2; t = t < 0 ? 0 : t > 1 ? 1 : t; t *= t; hl[i] = t;
      const m = 1 + 2 * t;
      R[i] = r * m * cam.wb[0]; G[i] = g * m * cam.wb[1]; B[i] = b * m * cam.wb[2];
    }
  }
  // 2b. phone photos arrive sharpened (bright/dark outlines on hair and edges). Film never saw that, so take most
  // of the camera's unsharp mask back out first: subtract part of the finest detail band (~1.3 px at 12 MP).
  { const sd = Math.max(0.5, 1.3 * big / REF_EDGE), kd = 0.6;
    for (const C of [R, G, B]) { const b = gauss(C, w, h, sd); for (let i = 0; i < N; i++) { const v = C[i] - kd * (C[i] - b[i]); C[i] = v > 0 ? v : 0; } } }
  // 3. exposure
  const evTrim = Number.isFinite(o.evTrim) ? o.evTrim : 0;   // test-only exposure offset (verify-film.js); the app never sets it
  let ev = cam.exposure_ev - 0.4 * push + evTrim, flash = false; const fx = cam.fixed_exposure;   // push = shot a stop faster than box speed (darker negative), pull = slower
  if (fx && o.ev100 != null) {
    const camEv = Math.log2(fx.f * fx.f / fx.t) - Math.log2(cam.iso / 100);
    const d = Math.max(-4, Math.min(3, o.ev100 - camEv));
    log.scene_ev100 = +o.ev100.toFixed(1); log.exposure_delta = +d.toFixed(1);
    if (cam.flash && d < -1) flash = true; else ev += d * (d > 0 ? 0.35 : 0.8);
  } else if (fx) log.exposure_delta = 'no EXIF: assumed correctly exposed';
  if (cam.flash === 'always') {
    const amb = Math.pow(2, -cam.ambient_drop);
    for (let i = 0; i < N; i++) {
      const beam = 1 - 0.25 * rad[i] * rad[i], Lm = R[i] * LR + G[i] * LG + B[i] * LB;   // wide beam; near/bright surfaces catch more of it
      const bounce = Math.min(1, Math.pow(Lm > 0 ? Lm : 0, 0.55) / 0.6), fall = beam * bounce;
      const m = (amb + (1 - amb) * fall) * (1 + 1.5 * hl[i] * beam);
      R[i] *= m; G[i] *= m; B[i] *= m;
    }
    log.flash = 'direct';
  } else if (flash) {
    for (let i = 0; i < N; i++) { const m = 1 - 0.45 * Math.pow(rad[i], 1.6); R[i] *= m; G[i] *= m; B[i] *= m; }
    const s = big * 0.01;
    for (const C of [R, G, B]) { const bl = blur(C, w, h, s); for (let i = 0; i < N; i++) C[i] = C[i] * 0.85 + bl[i] * 0.15; }
    log.flash = true;
  }
  const evm = Math.pow(2, ev), [vs, vp] = cam.vignette;
  // 4. lens: vignette
  for (let i = 0; i < N; i++) { const m = evm * (1 - vs * Math.pow(rad[i], vp)); R[i] *= m; G[i] *= m; B[i] *= m; }
  // lateral chromatic aberration (red out, blue in), bilinear, edge-clamped
  if (cam.ca) {
    const lcx = cx - ox, lcy = cy - oy;
    const warp = (C, k) => {
      const out = new Float32Array(N);
      for (let y = 0, i = 0; y < h; y++) {
        let sy = lcy + (y - lcy) / k; sy = sy < 0 ? 0 : sy > h - 1 ? h - 1 : sy; const y0 = Math.floor(sy), y1 = Math.min(h - 1, y0 + 1), ty = sy - y0;
        for (let x = 0; x < w; x++, i++) {
          let sx = lcx + (x - lcx) / k; sx = sx < 0 ? 0 : sx > w - 1 ? w - 1 : sx; const x0 = Math.floor(sx), x1 = Math.min(w - 1, x0 + 1), tx = sx - x0;
          out[i] = (C[y0 * w + x0] * (1 - tx) + C[y0 * w + x1] * tx) * (1 - ty) + (C[y1 * w + x0] * (1 - tx) + C[y1 * w + x1] * tx) * ty;
        }
      }
      return out;
    };
    R = warp(R, 1 + cam.ca); B = warp(B, 1 - cam.ca);
  }
  const mtf = cam.mtf_um * pxum;
  R = blur(R, w, h, mtf); G = blur(G, w, h, mtf); B = blur(B, w, h, mtf);
  if (cam.corner_soft) {
    const ss = Math.max(1.5, mtf * 4), mk = new Float32Array(N);
    for (let i = 0; i < N; i++) { let t = (rad[i] - 0.45) / 0.55; t = t < 0 ? 0 : t > 1 ? 1 : t; mk[i] = t * t * cam.corner_soft; }
    for (const C of [R, G, B]) { const s = blur(C, w, h, ss); for (let i = 0; i < N; i++) C[i] = C[i] * (1 - mk[i]) + s[i] * mk[i]; }
  }
  // 4b. softness: sigma in fractions of the long edge, on top of the lens blur above. 'Film' (2) is set so an edge
  // rises 10-90% over ~0.07% of the long edge, as measured on a real 35mm Portra 400 lab scan; 'Dreamy' adds diffusion.
  const SOFT = [[0, 0], [0.0001, 0.03], [0.00025, 0.06], [0.0009, 0.20]], [ss, sg] = SOFT[o.soft == null ? 2 : o.soft];
  if (ss) { R = blur(R, w, h, big * ss); G = blur(G, w, h, big * ss); B = blur(B, w, h, big * ss); }
  if (sg) for (const C of [R, G, B]) { const cp = C.map((v) => v > 1.2 ? 1.2 : v), b = blur(cp, w, h, big * 0.010); for (let i = 0; i < N; i++) C[i] = C[i] * (1 - sg) + b[i] * sg; }
  // 4c. exposures that happen inside the camera, on the film itself (no lens, so after the lens steps):
  // a light leak and the date-back LED. Both go in as linear exposure, so they ride the curve, halate and get grain.
  if (o.leak) {
    // a band of light coming in at one frame edge (worn back seal or door): it burns to yellow-white at the edge,
    // falls off into the frame as red-orange (it reaches the red layer through the base), with brighter streaks.
    const u = urand((o.seed || 1) ^ 0x1eaf), side = u() < 0.5, yc = FH * (0.2 + 0.6 * u()), yspan = FH * (0.35 + 0.4 * u()), depth = big * (0.10 + 0.08 * u());
    const streaks = []; for (let k = 0; k < 3; k++) streaks.push([yc + (u() - 0.5) * yspan, FH * (0.01 + 0.03 * u()), 0.6 + 0.8 * u()]);
    for (let y = 0, i = 0; y < h; y++) {
      const Y = y + DY, ty = (Y - yc) / (yspan / 2), along = Math.exp(-0.5 * ty * ty * 2.2);
      let st = 0; for (const [sy, sw, sa] of streaks) st += sa * Math.exp(-0.5 * ((Y - sy) / sw) ** 2);
      for (let x = 0; x < w; x++, i++) {
        const dx = side ? x + ox : (W - 1 - (x + ox)), g = along * (1 + st) * Math.exp(-dx / depth) * 2.2;
        if (g > 0.002) { R[i] += g; G[i] += g * 0.32; B[i] += g * 0.06; }
      }
    }
  }
  if (o.dateText) {
    const dm = dateMask(o.dateText, w, h, big, DY, FH, DX, FW), blurred = blur(dm, w, h, Math.max(0.5, big * 0.00035)), glow = blur(dm, w, h, Math.max(1, big * 0.0025));
    // projected through the film base from the back, so it reaches the red layer first: orange-red, soft-edged, with a faint glow
    for (let i = 0; i < N; i++) { const v = 1.1 * blurred[i] + 0.3 * glow[i]; if (v > 0) { R[i] += v; G[i] += v * 0.14; B[i] += v * 0.01; } }
  }
  // 5. halation + bloom
  const [hs, hsig, hcol] = cam.halation;
  if (hs > 0) {
    const src = new Float32Array(N);
    // Films with an anti-halation layer (all but CineStill, whose remjet is removed) only halate round real light sources
    // and blown speculars, not round white clothes or skies: their source starts higher (22 Dec 2026 review: Portra, Ektar and
    // UltraMax glowed 9 to 13 levels warm next to plain white).
    const thr = hs >= 1 ? 0.9 : 1.6;
    for (let i = 0; i < N; i++) { const v = Math.max(R[i], 0.85 * G[i], 0.7 * B[i]) - thr; src[i] = v > 0 ? v : 0; }   // a red-only neon halates too
    const halo = blur(src, w, h, hsig * 36000 * pxum);   // sigma in microns on the film (0.004 x 36 mm = 144 um), so 6x6 halates tighter than 35mm
    for (let i = 0; i < N; i++) { const v = hs * halo[i]; R[i] += v * hcol[0]; G[i] += v * hcol[1]; B[i] += v * hcol[2]; }
  }
  if (cam.bloom) {
    for (const C of [R, G, B]) {
      const t = new Float32Array(N); for (let i = 0; i < N; i++) { const v = C[i] - 0.7; t[i] = v > 0 ? v : 0; }
      const b = blur(t, w, h, big * 0.0015); for (let i = 0; i < N; i++) C[i] += cam.bloom * b[i];
    }
  }
  // 5b. adjacency (DIR-coupler edge effect): development is inhibited next to dense areas,
  // so edges gain micro-contrast in log exposure. Spread ~40 um on the negative.
  if (cam.adjacency) {
    const sa = Math.max(0.6, 40 * pxum), a = cam.adjacency;
    for (const C of [R, G, B]) { const b = blur(C, w, h, sa); for (let i = 0; i < N; i++) { const v = C[i] > 1e-5 ? C[i] : 1e-5, m = b[i] > 1e-5 ? b[i] : 1e-5; C[i] = v * Math.pow(v / m, a); } }
  }
  hl = null; rad = null; // no longer needed: free them before the grain fields are made
  const GK = 5.0;
  // 5c. grain fields, generated here and applied in density space inside the film loop below.
  // C-41 layer order: blue (yellow dye) is the fastest, coarsest layer; red the finest.
  const gr = Object.assign({}, cam.grain), rnd = rng(o.grainSeed || o.seed || 1);   // each band gets its own grain seed, so no grain pattern repeats
  // camera exposure (on the negative, before the lab) and expired film; see the display-space step after the scan tone
  const ce = Math.max(-2, Math.min(3, +o.camEv || 0)), ex = Math.max(0, Math.min(3, Math.round(+o.expired || 0)));
  if (!cam.reversal) gr.amp *= ce > 0 ? Math.max(0.75, 1 - 0.08 * ce) : Math.pow(2, -0.45 * ce);   // over: denser negative, finer-looking grain; under: the lab gains up a thin negative
  gr.amp *= 1 + 0.35 * ex; if (ex) log.expired = ex;
  gr.amp *= Math.max(0.5, 1 + 0.28 * push); gr.um *= Math.max(0.5, 1 + 0.18 * push);   // pushed film clumps, pulled film is finer
  // Grain is calibrated on a 4032 px scan. A smaller render (preview, thumbnails, a small source photo) shows
  // what that scan looks like when it is scaled down to this size: finer, lower-RMS grain, not the same per-pixel
  // noise blown up. Each field's correlation grows by the box filter of the downscale, and its amplitude drops to match.
  // At 4032 px (D = 1) this is exactly the original model, so exports are unchanged.
  const pxumRef = REF_EDGE / (cam.frame_mm * 1000), D = Math.max(1, REF_EDGE / big);
  const sigRef = Math.max(0.35, gr.um * pxumRef * 0.5);
  const normStd = (f) => { let m = 0, q = 0; for (let i = 0; i < N; i++) { m += f[i]; q += f[i] * f[i]; } m /= N; const sd = Math.sqrt(Math.max(0, q / N - m * m)) + 1e-6; for (let i = 0; i < N; i++) f[i] /= sd; return f; };
  const field = (sRef) => { // sRef: grain sigma in reference (4032 px) pixels; returns the field as seen at this size, unit std at D = 1
    const e2 = (D * D - 1) / 12, sLow = Math.max(0.35, Math.sqrt(sRef * sRef + e2) / D), amp = sRef / Math.sqrt(sRef * sRef + e2);
    const n = new Float32Array(N); for (let i = 0; i < N; i++) n[i] = rnd(); const f = normStd(gauss(n, w, h, sLow));
    if (amp !== 1) for (let i = 0; i < N; i++) f[i] *= amp; return f; };
  const GD = 0.31;   // display-space grain scale: keeps mid-tone grain where it was (it matched a real Portra 400 scan)
  // Colour in grain: the three dye layers' grain is mostly shared (it follows the same silver), so a scan's colour speckle
  // is a fraction of its brightness speckle (0.13 to 0.3 on the real scans measured 21 Dec 2026). CHROMA_K scales each
  // stock's chroma share to land there.
  const CHROMA_K = 0.42, CH_AMP = [0.93, 1.0, 1.12], CH_SIG = [1.0, 1.0, 1.25], gnoise = [];
  if (!cam.mono) { // keep the brightness grain where it was calibrated: less colour noise must not mean more luminance noise
    const lum = (k, a) => Math.sqrt((LR * a[0] + LG * a[1] + LB * a[2]) ** 2 * (1 - k) ** 2 + ((LR * a[0]) ** 2 + (LG * a[1]) ** 2 + (LB * a[2]) ** 2) * k * k);
    gr.amp *= lum(gr.chroma, [0.85, 1.0, 1.30]) / lum(gr.chroma * CHROMA_K, CH_AMP);
  }
  { const base = field(sigRef); let c2 = field(sigRef * 2.5);
    // the fine + coarse mix is normalised by its own std at 4032 px; at smaller sizes by the same ratio, so its amplitude drop survives
    const k0 = 1 / Math.sqrt(1 + gr.coarse * gr.coarse);
    for (let i = 0; i < N; i++) base[i] += gr.coarse * c2[i];
    c2 = null;
    if (D === 1) normStd(base); else for (let i = 0; i < N; i++) base[i] *= k0;
    if (cam.mono) gnoise.push(base, base, base);
    else for (let c = 0; c < 3; c++) { const f = field(sigRef * CH_SIG[c]), n = new Float32Array(N), ca = CH_AMP[c]; for (let i = 0; i < N; i++) n[i] = ((1 - gr.chroma * CHROMA_K) * base[i] + gr.chroma * CHROMA_K * f[i]) * ca; gnoise.push(n); } }
  // 6. film response, 7. hue signature (OKLCh): per-pixel stages shared with metering and LUT export
  const film = makeFilm(cam, push), tone = scanTone(scan), px = new Float64Array(3);
  // The film response, hue signature and lab scan are per pixel and depend only on the pixel's own exposure, so a
  // large frame reads them from a table baked for this look (log-spaced, trilinear) instead of running them per pixel.
  const colour = colourOf(film, tone, N, o.colourPath);
  // 8. lab exposure: a lab sets print/scan density per frame, so the photo keeps its own brightness and the stock
  // changes tone and colour. Metered on a grid of the exposed frame against the source photo's own median.
  if (o.auto && Number.isFinite(o.labEv)) { // a band: the whole frame's lab exposure was metered once, on a small copy
    const fA = Math.pow(2, o.labEv); log.lab_ev = o.labEv; for (let i = 0; i < N; i++) { R[i] *= fA; G[i] *= fA; B[i] *= fA; }
  } else if (o.auto) {
    const step = Math.max(1, Math.floor(Math.sqrt(N / 16384))), idx = [], tgt = [];
    for (let y = 0; y < h; y += step) for (let x = 0; x < w; x += step) { const i = y * w + x; idx.push(i); tgt.push(l2s(S2L[rgba[i * 4]] * LR + S2L[rgba[i * 4 + 1]] * LG + S2L[rgba[i * 4 + 2]] * LB)); }
    const want = median(tgt) + 0.04 * Math.max(0, cam.exposure_ev);   // stocks shot over (Portra, Pro 400H) keep a slightly airier print
    // metering reads a coarse 24^3 table (13,824 film evaluations) instead of running the film 18 times per sample point
    const mc = N >= LUT_MIN ? colour : colourOf(film, tone, N, 'lut', 24);
    const meter = (f) => { const v = new Float64Array(idx.length); for (let k = 0; k < idx.length; k++) { const i = idx[k]; mc(R[i] * f, G[i] * f, B[i] * f, px); v[k] = px[0] * LR + px[1] * LG + px[2] * LB; } return median(v); };
    const strength = cam.reversal ? 0.25 : cam.fixed_exposure || cam.flash === 'always' ? 0.5 : 1;   // a slide is the final picture: a lab can only nudge its scan   // disposables and direct flash keep part of their exposure character
    let lo2 = -2.5, hi2 = 3.5;
    for (let it = 0; it < 18; it++) { const m = (lo2 + hi2) / 2; if (meter(Math.pow(2, m)) < want) lo2 = m; else hi2 = m; }
    const evA = strength * (lo2 + hi2) / 2 + (Number.isFinite(o.trim) ? o.trim : 0), fA = Math.pow(2, evA);
    log.lab_ev = +evA.toFixed(2); log.labEvExact = evA;
    for (let i = 0; i < N; i++) { R[i] *= fA; G[i] *= fA; B[i] *= fA; }
  }
  if (cam.reversal && ce) { const f = Math.pow(2, ce); for (let i = 0; i < N; i++) { R[i] *= f; G[i] *= f; B[i] *= f; } log.cam_ev = ce; }   // a slide keeps its exposure: over blows the highlights, under goes dark
  // Expired film: speed loss, lower contrast and saturation, more grain, base fog; the cast differs by emulsion
  // ("some moving toward the blue and others toward the magenta or the yellow", Pop Photo). Negative-film camera
  // exposure: Dehancer's Portra 400 test: over holds shadow detail, highlights lean yellow-green and shadows cyan;
  // under loses shadow detail, highlights lean red and shadows go cold.
  const disp = makeDisp(cam, stockKey || body.stock, ce, ex);
  for (let i = 0; i < N; i++) {
    colour(R[i], G[i], B[i], px); if (disp) disp(px);
    { // grain on the scanned print, in display values. Real scans keep grain in the shadows (measured on a CineStill 800T
      // night sky: about 0.4x the mid-tone grain) and in light greys, thinning only in the last highlights and blacks.
      const Yd = px[0] * LR + px[1] * LG + px[2] * LB;
      const p = (0.30 + 0.70 * Math.exp(-0.5 * ((Yd - 0.62) / 0.30) ** 2)) * (0.55 + 0.45 * sstep(0, 0.06, Yd)) * (1 - 0.6 * sstep(0.9, 1, Yd));
      const a = gr.amp * GK * GD * p;
      px[0] += a * gnoise[0][i]; px[1] += a * gnoise[1][i]; px[2] += a * gnoise[2][i];
    }
    R[i] = px[0]; G[i] = px[1]; B[i] = px[2];
  }
  if (scan.sharpen) { // lab scanners sharpen: unsharp mask on luminance, radius ~0.06% of the long edge
    const Y = new Float32Array(N); for (let i = 0; i < N; i++) Y[i] = R[i] * LR + G[i] * LG + B[i] * LB;
    const bl = blur(Y, w, h, Math.max(0.8, big * 0.0006));
    for (let i = 0; i < N; i++) { const d = scan.sharpen * (Y[i] - bl[i]); R[i] += d; G[i] += d; B[i] += d; }
  }
  const out = new Uint8ClampedArray(N * 4);
  for (let i = 0; i < N; i++) {
    let r = R[i], g = G[i], b = B[i];
    if (p3) { // back to Display P3 numbers, so the original's P3 profile can be re-attached on export
      const lr = s2l(r), lg = s2l(g), lb = s2l(b);
      r = l2s(SP3[0][0] * lr + SP3[0][1] * lg + SP3[0][2] * lb); g = l2s(SP3[1][0] * lr + SP3[1][1] * lg + SP3[1][2] * lb); b = l2s(SP3[2][0] * lr + SP3[2][1] * lg + SP3[2][2] * lb);
    }
    out[i * 4] = r * 255; out[i * 4 + 1] = g * 255; out[i * 4 + 2] = b * 255; out[i * 4 + 3] = 255;
  }
  return { pixels: out, log };
}

// display-space step for camera exposure (negative film) and expired film; shared by develop() and lut()
function makeDisp(cam, key, ce, ex) {
  const EXC = { gold: [0.010, 0.006, -0.020], ultramax400: [0.010, 0.006, -0.020], superia400: [0.012, -0.012, 0.006], pro400h: [0.012, -0.012, 0.006] };
  const exc = cam.mono ? [0, 0, 0] : EXC[key] || [-0.010, -0.002, 0.016];
  const camOver = !cam.reversal && ce > 0 ? ce : 0, camUnder = !cam.reversal && ce < 0 ? -ce : 0;
  return camOver || camUnder || ex ? (q) => {
    let Y = q[0] * LR + q[1] * LG + q[2] * LB;
    const sh = 1 - sstep(0, 0.45, Y), hi = sstep(0.55, 1, Y);
    if (camOver) { const k = camOver, c = 1 - 0.05 * k, sat = 1 - 0.05 * k;
      for (let c2 = 0; c2 < 3; c2++) q[c2] = Y + (q[c2] - Y) * sat;
      for (let c2 = 0; c2 < 3; c2++) q[c2] = 0.5 + (q[c2] - 0.5) * c + 0.02 * k * sh;
      q[0] += k * (0.004 * hi - 0.005 * sh); q[1] += k * 0.006 * hi; q[2] += k * (-0.010 * hi + 0.004 * sh); }
    if (camUnder) { const m = camUnder, fog = 0.06 + 0.02 * m, wgt = sh * 0.35 * m;
      for (let c2 = 0; c2 < 3; c2++) q[c2] = q[c2] * (1 - wgt) + fog * wgt;   // thin shadows print as a flat muddy grey
      q[0] += m * (0.008 * hi - 0.006 * sh); q[2] += m * 0.010 * sh; }
    if (ex) { Y = q[0] * LR + q[1] * LG + q[2] * LB; const c = 1 - 0.08 * ex, sat = 1 - 0.12 * ex, fog = 0.025 * ex;
      for (let c2 = 0; c2 < 3; c2++) q[c2] = Y + (q[c2] - Y) * sat;
      for (let c2 = 0; c2 < 3; c2++) q[c2] = 0.5 + (q[c2] - 0.5) * c + fog * (1 - q[c2]) + exc[c2] * ex * (0.6 + 0.4 * sh); }
  } : null;
}
// ---- per-pixel film stages, in linear light. a(): crosstalk, saturation, characteristic curve, hue signature,
// gamut floor (output linear sRGB). b(): to display sRGB, dye highlight desaturation. Grain sits between them in develop().
function makeFilm(cam, push) {
  const pushK = 1 + 0.14 * push, lo = cam.lo.slice(), mid = cam.mid.slice();
  // push development: more contrast, slight colour crossover (cooler shadows, warmer yellower mids, more saturation)
  if (push > 0) { lo[0] = Math.max(lo[0] * 0.5, lo[0] - 0.004 * push); lo[2] += 0.004 * push; mid[0] -= 0.015 * push; mid[2] += 0.02 * push; }
  const hi = cam.hi, klo = cam.k_lo * pushK, khi = cam.k_hi * pushK, mono = cam.mono, sat = cam.sat * (1 + 0.07 * push), hues = cam.hues, hd = cam.hlDesat;
  const XT = 0.03;   // spectral crosstalk: each layer also sees ~3% of the other two, so narrow-band emitters roll off instead of clipping pure
  const curve = (v, c) => { const sc = Math.log2((v < 1e-5 ? 1e-5 : v) / 0.18) - mid[c]; const k = sc < 0 ? klo : khi; return lo[c] + (hi[c] - lo[c]) / (1 + Math.exp(-k * sc * 1.6)); };
  const cl = (v) => v < 0 ? 0 : v > 1 ? 1 : v;
  // pre(): the linear part (crosstalk, saturation or the mono mix); post(): the curve onwards. Split so the colour
  // table can be indexed after pre(), where the curve's own floor at 1e-5 is the table's edge, not a fold inside it.
  const pre = (p) => {
    let r = p[0], g = p[1], b = p[2];
    { const r0 = r, g0 = g, b0 = b; r = (1 - 2 * XT) * r0 + XT * (g0 + b0); g = (1 - 2 * XT) * g0 + XT * (r0 + b0); b = (1 - 2 * XT) * b0 + XT * (r0 + g0); }
    if (mono) { r = g = b = r * mono[0] + g * mono[1] + b * mono[2]; }
    else { const Y = r * LR + g * LG + b * LB; r = Y + (r - Y) * sat; g = Y + (g - Y) * sat; b = Y + (b - Y) * sat; }
    p[0] = r; p[1] = g; p[2] = b;
  };
  const post = (p) => {
    let r = p[0], g = p[1], b = p[2];
    r = s2l(cl(curve(r, 0))); g = s2l(cl(curve(g, 1))); b = s2l(cl(curve(b, 2)));
    if (hues.length) {
      let l1 = M1[0][0] * r + M1[0][1] * g + M1[0][2] * b, m1 = M1[1][0] * r + M1[1][1] * g + M1[1][2] * b, s1 = M1[2][0] * r + M1[2][1] * g + M1[2][2] * b;
      l1 = Math.cbrt(l1 < 0 ? 0 : l1); m1 = Math.cbrt(m1 < 0 ? 0 : m1); s1 = Math.cbrt(s1 < 0 ? 0 : s1);
      let L = M2[0][0] * l1 + M2[0][1] * m1 + M2[0][2] * s1, A = M2[1][0] * l1 + M2[1][1] * m1 + M2[1][2] * s1, Bb = M2[2][0] * l1 + M2[2][1] * m1 + M2[2][2] * s1;
      const C = Math.hypot(A, Bb); let Hd = Math.atan2(Bb, A) * 180 / Math.PI; Hd = ((Hd % 360) + 360) % 360;
      let dh = 0, cm = 1, dl = 0; const cw = C / 0.04 > 1 ? 1 : C / 0.04;
      for (let q = 0; q < hues.length; q++) {
        const [hc, hw, sh, cmul, ls] = hues[q];
        const d = (((Hd - hc + 180) % 360) + 360) % 360 - 180, wg = Math.exp(-0.5 * (d / (hw / 2)) ** 2) * cw;
        dh += wg * sh; cm *= 1 + wg * (cmul - 1); dl += wg * ls;
      }
      const H2 = (Hd + dh) * Math.PI / 180, C2 = C * cm; L += dl; A = C2 * Math.cos(H2); Bb = C2 * Math.sin(H2);
      let a1 = M2i[0][0] * L + M2i[0][1] * A + M2i[0][2] * Bb, a2 = M2i[1][0] * L + M2i[1][1] * A + M2i[1][2] * Bb, a3 = M2i[2][0] * L + M2i[2][1] * A + M2i[2][2] * Bb;
      a1 = a1 * a1 * a1; a2 = a2 * a2 * a2; a3 = a3 * a3 * a3;
      r = M1i[0][0] * a1 + M1i[0][1] * a2 + M1i[0][2] * a3; g = M1i[1][0] * a1 + M1i[1][1] * a2 + M1i[1][2] * a3; b = M1i[2][0] * a1 + M1i[2][1] * a2 + M1i[2][2] * a3;
      { const mn = Math.min(r, g, b), Yl = r * LR + g * LG + b * LB, fl = 0.03 * Yl; // soft gamut floor: dye layers never reach zero light, so the weakest channel is held at 3% of luminance by pulling chroma in (continuous at the threshold)
        if (Yl > 0 && mn < fl) { const k = (Yl - fl) / (Yl - mn); r = Yl + (r - Yl) * k; g = Yl + (g - Yl) * k; b = Yl + (b - Yl) * k; }
        if (r < 0) r = 0; if (g < 0) g = 0; if (b < 0) b = 0; }
    }
    p[0] = r; p[1] = g; p[2] = b;
  };
  const a = (p) => { pre(p); post(p); };
  const b = (p) => {
    let r = l2s(p[0]), g = l2s(p[1]), bl = l2s(p[2]);
    if (hd) { // dye density saturates: highlights lose chroma on the shoulder
      const Yd = r * LR + g * LG + bl * LB; let t = (Yd - 0.65) / 0.35; t = t < 0 ? 0 : t > 1 ? 1 : t; const k = 1 - hd * t * t * (3 - 2 * t);
      r = Yd + (r - Yd) * k; g = Yd + (g - Yd) * k; bl = Yd + (bl - Yd) * k;
    }
    p[0] = r; p[1] = g; p[2] = bl;
  };
  return { a, b, pre, post };
}
// 9. lab scan rendition (display-referred, per pixel; the scanner's sharpening is spatial and stays in develop)
function scanTone(scan) {
  if (scan.contrast === undefined) return () => {};
  const k = 1 / (1 - scan.black), [wr, wg, wb] = scan.warm;
  const sc = (v) => { v = (v - scan.black) * k; const c = v < 0 ? 0 : v > 1 ? 1 : v, s = c * c * (3 - 2 * c); return v + scan.contrast * (s - c); };
  return (p) => {
    let r = p[0], g = p[1], b = p[2];
    const Y = r * LR + g * LG + b * LB, mw = 4 * Y * (1 - Y) > 0 ? 4 * Y * (1 - Y) : 0;   // warmth lives in the mids
    r = Y + (r - Y) * scan.sat; g = Y + (g - Y) * scan.sat; b = Y + (b - Y) * scan.sat;
    r *= 1 + (wr - 1) * mw; g *= 1 + (wg - 1) * mw; b *= 1 + (wb - 1) * mw;
    p[0] = sc(r); p[1] = sc(g); p[2] = sc(b);
  };
}
// colourOf(film, tone, N): film.a, film.b and the scan tone as one function of a pixel's linear exposure.
// Below LUT_MIN pixels it runs them directly (baking would cost more than it saves); above, it bakes a 64^3 table
// over log2 exposure from 1e-5 (the curve's own floor) to 128 and reads it tetrahedrally. On a 1200 px portrait
// (22 Dec 2026) the table was within 0.15 levels of the direct path on average, with 0.04% of pixels more than 4 levels
// off (saturated yellows, blue channel); verify-film.js checks this on every run.
const LUT_N = 64, LUT_LO = Math.log2(1e-5), LUT_HI = 7, LUT_MIN = 500000;
function colourOf(film, tone, N, force, size) {
  const direct = (r, g, b, p) => { p[0] = r; p[1] = g; p[2] = b; film.a(p); film.b(p); tone(p); };
  if (force === 'direct' || (force !== 'lut' && N < LUT_MIN)) return direct;
  const after = (r, g, b, p) => { p[0] = r; p[1] = g; p[2] = b; film.post(p); film.b(p); tone(p); };   // what the table holds
  const n = size || LUT_N, t = new Float32Array(n * n * n * 3), q = new Float64Array(3), st = (LUT_HI - LUT_LO) / (n - 1), ax = new Float64Array(n);
  for (let k = 0; k < n; k++) ax[k] = Math.pow(2, LUT_LO + k * st);
  for (let bi = 0, o = 0; bi < n; bi++) for (let gi = 0; gi < n; gi++) for (let ri = 0; ri < n; ri++, o += 3) { after(ax[ri], ax[gi], ax[bi], q); t[o] = q[0]; t[o + 1] = q[1]; t[o + 2] = q[2]; }
  const inv = 1 / st, top = n - 1 - 1e-9, n2 = n * n;
  const pos = (v) => { let u = (Math.log2(v > 1e-5 ? v : 1e-5) - LUT_LO) * inv; return u < 0 ? 0 : u > top ? top : u; };
  return (r, g, b, p) => {
    p[0] = r; p[1] = g; p[2] = b; film.pre(p);
    const ur = pos(p[0]), ug = pos(p[1]), ub = pos(p[2]), r0 = ur | 0, g0 = ug | 0, b0 = ub | 0, fr = ur - r0, fg = ug - g0, fb = ub - b0;
    const o000 = ((b0 * n2) + g0 * n + r0) * 3, o100 = o000 + 3, o010 = o000 + n * 3, o110 = o010 + 3, o001 = o000 + n2 * 3, o101 = o001 + 3, o011 = o001 + n * 3, o111 = o011 + 3;
    // tetrahedral interpolation: lower error than trilinear on colour tables, exact on the neutral axis
    let w0, w1, w2, w3, oa, ob;
    if (fr >= fg) { if (fg >= fb) { oa = o100; ob = o110; w0 = 1 - fr; w1 = fr - fg; w2 = fg - fb; w3 = fb; } else if (fr >= fb) { oa = o100; ob = o101; w0 = 1 - fr; w1 = fr - fb; w2 = fb - fg; w3 = fg; } else { oa = o001; ob = o101; w0 = 1 - fb; w1 = fb - fr; w2 = fr - fg; w3 = fg; } }
    else { if (fb >= fg) { oa = o001; ob = o011; w0 = 1 - fb; w1 = fb - fg; w2 = fg - fr; w3 = fr; } else if (fb >= fr) { oa = o010; ob = o011; w0 = 1 - fg; w1 = fg - fb; w2 = fb - fr; w3 = fr; } else { oa = o010; ob = o110; w0 = 1 - fg; w1 = fg - fr; w2 = fr - fb; w3 = fb; } }
    for (let c = 0; c < 3; c++) p[c] = w0 * t[o000 + c] + w1 * t[oa + c] + w2 * t[ob + c] + w3 * t[o111 + c];
  };
}
function median(a) { const s = Float64Array.from(a).sort(); return s.length ? s[s.length >> 1] : 0; }

/* lut(stockKey, opts, size): the colour of a stock + push + lab scan as a .cube 3D LUT (sRGB in, sRGB out), for
   Lightroom, CapCut, VN, Resolve and phone editors. A LUT is per pixel, so it carries the curve, colour, crossover and scan,
   but not grain, halation, softness, vignette or flash: those depend on neighbouring pixels. Exposure is set so an
   18% grey card lands where the auto lab would print it. */
function lut(stockKey, opts, size) {
  const o = opts || {}, n = size || 33, stock = STOCKS[stockKey], push = o.push || 0, scan = SCANNERS[o.scanner || 'lab'];
  const cam = Object.assign({}, stock), film = makeFilm(cam, push), tone = scanTone(scan), p = new Float64Array(3);
  const pre = (r, g, b) => { // the develop() stages before the curve that are per pixel: highlight headroom and white balance
    const L = Math.max(r, 0.85 * g, 0.7 * b); let t = (L - 0.8) / 0.2; t = t < 0 ? 0 : t > 1 ? 1 : t; t *= t; const m = 1 + 2 * t;
    p[0] = r * m * cam.wb[0]; p[1] = g * m * cam.wb[1]; p[2] = b * m * cam.wb[2]; };
  const ce = Math.max(-2, Math.min(3, +o.camEv || 0)), ex = Math.max(0, Math.min(3, Math.round(+o.expired || 0))), disp = makeDisp(cam, stockKey, ce, ex);
  const run = (r, g, b, f, d) => { pre(r, g, b); p[0] *= f; p[1] *= f; p[2] *= f; film.a(p); film.b(p); tone(p); if (d && disp) disp(p); };
  const grey = s2l(118 / 255), want = 118 / 255 + 0.04 * Math.max(0, stock.exposure_ev);
  let lo2 = -2.5, hi2 = 3.5;
  for (let it = 0; it < 24; it++) { const m = (lo2 + hi2) / 2; run(grey, grey, grey, Math.pow(2, m)); if (p[0] * LR + p[1] * LG + p[2] * LB < want) lo2 = m; else hi2 = m; }
  const f = Math.pow(2, (lo2 + hi2) / 2 + (Number.isFinite(o.trim) ? o.trim : 0) + (stock.reversal ? ce : 0));   // a slide keeps its camera exposure
  const cl = (v) => (v < 0 ? 0 : v > 1 ? 1 : v).toFixed(6);
  const lines = [`TITLE "${(o.title || 'Film Lab ' + stock.short).replace(/"/g, '')}"`, '# Film Lab: colour and tone only, camera exposure and expired film included. Grain, halation, softness and vignette are not in a LUT.', '# Input and output: sRGB (Rec.709 primaries, sRGB transfer).', `LUT_3D_SIZE ${n}`, 'DOMAIN_MIN 0 0 0', 'DOMAIN_MAX 1 1 1'];
  for (let bi = 0; bi < n; bi++) for (let gi = 0; gi < n; gi++) for (let ri = 0; ri < n; ri++) { // .cube order: red fastest
    run(s2l(ri / (n - 1)), s2l(gi / (n - 1)), s2l(bi / (n - 1)), f, true);
    lines.push(`${cl(p[0])} ${cl(p[1])} ${cl(p[2])}`);
  }
  return lines.join('\n') + '\n';
}

// 3:2 crop of a w x h frame (filmcam step 9)
function frameFor(ww, hh, asp) {
  if (asp === 1) { const s = Math.min(ww, hh); return { w: s, h: s, ox: Math.floor((ww - s) / 2), oy: Math.floor((hh - s) / 2) }; }
  return frame32(ww, hh, asp || 1.5);
}
function frame32(ww, hh, a) {
  let tw, th; a = a || 1.5;
  if (ww >= hh) { if (ww / hh < a) { tw = ww; th = Math.floor(ww / a); } else { tw = Math.floor(hh * a); th = hh; } }
  else { if (hh / ww < a) { th = hh; tw = Math.floor(hh / a); } else { th = Math.floor(ww * a); tw = ww; } }
  th = Math.min(th, hh); tw = Math.min(tw, ww);
  return { w: tw, h: th, ox: Math.floor((ww - tw) / 2), oy: Math.floor((hh - th) / 2) };
}

const api = { BODIES, STOCKS, SCANNERS, develop, lut, frame32, frameFor, crc32, _colourOf: colourOf, _makeFilm: makeFilm, _scanTone: scanTone };
if (typeof module !== 'undefined' && module.exports) module.exports = api; else root.FilmEngine = api;
})(typeof self !== 'undefined' ? self : this);
