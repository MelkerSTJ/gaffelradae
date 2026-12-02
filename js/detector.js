/* Gaffelradar v2 — AI-modell, geometri, spårning, larm */
(() => {
'use strict';
const { LIB, GROUP, load, clamp, store } = window.GR;

/* ---------- Modell ---------- */
async function fetchModel(url, onProgress) {
  let cache = null;
  try { cache = await caches.open('gaffelradar-models-v1'); const hit = await cache.match(url); if (hit) { onProgress && onProgress(1, true); return new Uint8Array(await hit.arrayBuffer()); } } catch (e) { cache = null; }
  const r = await fetch(url);
  if (!r.ok) throw new Error('model ' + r.status);
  const total = Number(r.headers.get('content-length')) || 19e6;
  let buf;
  if (r.body && r.body.getReader) {
    const rd = r.body.getReader(), parts = []; let got = 0;
    for (;;) { const { done, value } = await rd.read(); if (done) break; parts.push(value); got += value.length; onProgress && onProgress(Math.min(got / total, 0.99)); }
    buf = new Uint8Array(got); let o = 0; for (const p of parts) { buf.set(p, o); o += p.length; }
  } else buf = new Uint8Array(await r.arrayBuffer());
  try { if (cache) await cache.put(url, new Response(buf.slice(), { headers: { 'content-type': 'application/octet-stream' } })); } catch (e) {}
  onProgress && onProgress(1);
  return buf;
}

// Modellvarianter. out = modellens klasser → grupp + tröskel. (Standard om models.json inte går att läsa.)
const DOG_OUT = [{ g: 'person', thr: 0.30 }, { g: 'truck', thr: 0.30 }, { g: 'pallet', thr: 0.35 }, { g: 'load', thr: 0.40 }];
const VARIANTS = {
  fast:  { label: 'Snabb',    land: 'models/dog-n-land.onnx',    port: 'models/dog-n-port.onnx',    out: DOG_OUT },
  exact: { label: 'Noggrann', land: 'models/dog-n832-land.onnx', port: 'models/dog-n832-port.onnx', out: DOG_OUT, size: { land: { w: 832, h: 480 }, port: { w: 480, h: 832 } } }
};
// models/models.json kan byta modeller och klasser utan kodändring
async function loadManifest() {
  try {
    const r = await fetch('models/models.json', { cache: 'no-store' }); if (!r.ok) return;
    const m = await r.json();
    for (const k of ['fast', 'exact']) {
      const v = m[k]; if (!v || typeof v.land !== 'string' || typeof v.port !== 'string' || !Array.isArray(v.out)) continue;
      const out = v.out.filter(o => o && GROUP[o.g] && Number.isFinite(o.thr)).map(o => ({ g: o.g, thr: o.thr }));
      const sz = v.size && Array.isArray(v.size.land) && Array.isArray(v.size.port) && [...v.size.land, ...v.size.port].every(n => Number.isInteger(n) && n >= 160 && n <= 1280 && n % 32 === 0)
        ? { land: { w: v.size.land[0], h: v.size.land[1] }, port: { w: v.size.port[0], h: v.size.port[1] } } : null;
      if (out.length) VARIANTS[k] = { label: String(v.label || VARIANTS[k].label), land: v.land, port: v.port, out, ver: String(m.version || ''), size: sz };
    }
  } catch (e) {}
}
const SIZE = { land: { w: 640, h: 384 }, port: { w: 384, h: 640 } };

class Detector {
  constructor(variant) {
    this.variant = VARIANTS[variant] ? variant : 'fast';
    this.sessions = {}; this.loading = {}; this.session = null; this.ep = ''; this.ms = 0; this.kind = '';
    this.cv = document.createElement('canvas'); this.ctx = this.cv.getContext('2d', { willReadFrequently: true });
    this.input = null;
  }
  async init(onProgress, kind) {
    await Promise.all([load(LIB.ort, () => window.ort), loadManifest()]);
    const ort = window.ort;
    ort.env.wasm.wasmPaths = LIB.ortBase;
    ort.env.wasm.numThreads = self.crossOriginIsolated ? Math.max(1, Math.min(4, (navigator.hardwareConcurrency || 4) - 1)) : 1;
    ort.env.logLevel = 'error';
    try { ort.env.webgpu.powerPreference = 'high-performance'; } catch (e) {}
    await this.loadModel(kind || (innerWidth > innerHeight ? 'land' : 'port'), onProgress);
    return this.ep;
  }
  key(kind) { return this.variant + ':' + kind; }
  async setVariant(v, onProgress) {
    if (!VARIANTS[v] || v === this.variant) return;
    const kind = this.kind || (innerWidth > innerHeight ? 'land' : 'port');
    const prev = this.variant; this.variant = v;
    try { await this.loadModel(kind, onProgress); } catch (e) { this.variant = prev; throw e; }
  }
  loadModel(kind, onProgress) {
    const key = this.key(kind);
    if (this.sessions[key]) return Promise.resolve();
    if (this.loading[key]) return this.loading[key];
    const V = VARIANTS[this.variant];
    this.loading[key] = (async () => {
      const ort = window.ort, Z = (V.size || SIZE)[kind];
      const bytes = await fetchModel(V[kind] + (V.ver ? '?v=' + encodeURIComponent(V.ver) : ''), onProgress);
      const tries = this.ep ? [this.ep] : (navigator.gpu ? ['webgpu', 'wasm'] : ['wasm']);
      let lastErr = null;
      for (const ep of tries) {
        try {
          const s = await ort.InferenceSession.create(bytes, { executionProviders: [ep], graphOptimizationLevel: 'all' });
          const t = new ort.Tensor('float32', new Float32Array(3 * Z.w * Z.h), [1, 3, Z.h, Z.w]);
          await s.run({ [s.inputNames[0]]: t }); await s.run({ [s.inputNames[0]]: t });
          this.sessions[key] = s; this.ep = ep; if (!this.session) this.session = s;
          return;
        } catch (e) { lastErr = e; }
      }
      this.loading[key] = null;
      throw lastErr || new Error('no backend');
    })();
    return this.loading[key];
  }
  // src: video/canvas; crop i källpixlar. Returnerar rådetektioner i källpixlar.
  async detect(src, crop) {
    const { sx, sy, sw, sh } = crop;
    const want = sw >= sh ? 'land' : 'port';
    let kind = want, key = this.key(want);
    if (!this.sessions[key]) {
      this.loadModel(want).catch(() => {});
      key = Object.keys(this.sessions).find(k => k.startsWith(this.variant + ':')) || Object.keys(this.sessions)[0];
      if (!key) return [];
      kind = key.split(':')[1];
    }
    const V = VARIANTS[key.split(':')[0]], Z = (V.size || SIZE)[kind], session = this.sessions[key], MW = Z.w, MH = Z.h, OUTS = V.out;
    if (this.cv.width !== MW || this.cv.height !== MH) { this.cv.width = MW; this.cv.height = MH; }
    this.ctx.imageSmoothingEnabled = true; this.ctx.imageSmoothingQuality = 'high';
    if (!this.input || this.input.length !== 3 * MW * MH) this.input = new Float32Array(3 * MW * MH);
    this.kind = kind;
    // Fyll hela bilden (liten sträckning) när formatet nästan stämmer – grå kanter sänker träffsäkerheten.
    const ar = (sw / sh) / (MW / MH);
    let rx, ry, px, py, dw, dh;
    if (ar > 0.85 && ar < 1.18) { rx = MW / sw; ry = MH / sh; px = 0; py = 0; dw = MW; dh = MH; }
    else { const r = Math.min(MW / sw, MH / sh); rx = ry = r; dw = Math.round(sw * r); dh = Math.round(sh * r); px = (MW - dw) >> 1; py = (MH - dh) >> 1; }
    const g = this.ctx;
    g.fillStyle = '#727272'; g.fillRect(0, 0, MW, MH);
    g.drawImage(src, sx, sy, sw, sh, px, py, dw, dh);
    const d = g.getImageData(0, 0, MW, MH).data, inp = this.input, A = MW * MH;
    for (let i = 0, j = 0; i < A; i++, j += 4) { inp[i] = d[j] / 255; inp[i + A] = d[j + 1] / 255; inp[i + 2 * A] = d[j + 2] / 255; }
    const ort = window.ort, t0 = performance.now();
    const out = await session.run({ [session.inputNames[0]]: new ort.Tensor('float32', inp, [1, 3, MH, MW]) });
    this.ms = this.ms ? this.ms * 0.8 + (performance.now() - t0) * 0.2 : performance.now() - t0;
    const o = out[session.outputNames[0]], y = o.data, cand = [];
    if (o.dims.length === 3 && o.dims[2] === 6) {
      // NMS-fri utgång: [x1, y1, x2, y2, poäng, klass]
      for (let i = 0; i < o.dims[1]; i++) {
        const q = i * 6, s = y[q + 4], c = Math.round(y[q + 5]);
        if (!OUTS[c] || s < OUTS[c].thr) continue;
        cand.push({ o: c, s, x1: y[q], y1: y[q + 1], x2: y[q + 2], y2: y[q + 3] });
      }
    } else {
      const N = o.dims[2], NC = o.dims[1] - 4;
      for (let i = 0; i < N; i++) {
        let best = -1, bs = 0;
        for (let c = 0; c < NC; c++) { const v = y[(4 + c) * N + i]; if (v > bs) { bs = v; best = c; } }
        if (best < 0 || !OUTS[best] || bs < OUTS[best].thr) continue;
        const cx = y[i], cy = y[N + i], w = y[2 * N + i], h = y[3 * N + i];
        cand.push({ o: best, s: bs, x1: cx - w / 2, y1: cy - h / 2, x2: cx + w / 2, y2: cy + h / 2 });
      }
    }
    cand.sort((a, b) => b.s - a.s);
    const keep = [];
    for (const c of cand) {
      let ok = true;
      for (const k of keep) {
        const ix = Math.max(0, Math.min(c.x2, k.x2) - Math.max(c.x1, k.x1)), iy = Math.max(0, Math.min(c.y2, k.y2) - Math.max(c.y1, k.y1)), inter = ix * iy;
        const u = (c.x2 - c.x1) * (c.y2 - c.y1) + (k.x2 - k.x1) * (k.y2 - k.y1) - inter;
        if (u > 0 && inter / u > 0.5) { ok = false; break; }
      }
      if (ok) keep.push(c);
      if (keep.length >= 40) break;
    }
    return keep.map(k => {
      const x1 = clamp((k.x1 - px) / rx, 0, sw) + sx, y1 = clamp((k.y1 - py) / ry, 0, sh) + sy;
      const x2 = clamp((k.x2 - px) / rx, 0, sw) + sx, y2 = clamp((k.y2 - py) / ry, 0, sh) + sy;
      return { g: OUTS[k.o].g, o: k.o, s: k.s, x: x1, y: y1, w: x2 - x1, h: y2 - y1 };
    }).filter(d => d.w > 2 && d.h > 2);
  }
}

/* ---------- Geometri: golvplan + storlek ----------
   Kamera på höjd h (m), optisk axel lutad ned pitch (rad). f i pixlar för hela bilden. */
function makeGeo(o) { return { f: o.f, cx: o.vw / 2, cy: o.vh / 2, vw: o.vw, vh: o.vh, h: o.h, th: o.pitch, has: o.hasPitch }; }
// avstånd längs golvet till punkt i bildrad v (pixlar), eller null om ovanför horisonten
function groundDist(G, v) {
  const t = (G.cy - v) / G.f, c = Math.cos(G.th), s = Math.sin(G.th);
  const den = s - t * c;
  if (den <= 0.004) return null;
  const D = G.h * (c + t * s) / den;
  return D > 0 ? D : null;
}
function lateral(G, u, D) { const zc = D * Math.cos(G.th) + G.h * Math.sin(G.th); return (u - G.cx) * zc / G.f; }
// projicera golvpunkt (L i sidled, D framåt) till bildpixlar
function project(G, L, D) {
  const c = Math.cos(G.th), s = Math.sin(G.th), zc = D * c + G.h * s, yc = -G.h * c + D * s;
  if (zc <= 0.05) return null;
  return { u: G.cx + G.f * L / zc, v: G.cy - G.f * yc / zc };
}
// Fusion av golvavstånd och storleksavstånd (inverst varians-viktat)
function measure(G, det) {
  const gp = GROUP[det.g], vh = G.vh, vw = G.vw;
  const cutB = det.y + det.h >= vh - 3, cutT = det.y <= 3, cutL = det.x <= 3, cutR = det.x + det.w >= vw - 3;
  const ests = [];
  if (G.has && !cutB) {
    const D = groundDist(G, det.y + det.h);
    if (D != null && D < 60) {
      const dep = Math.atan2(G.h, D), err = 0.011 / Math.max(Math.sin(dep) * Math.cos(dep), 0.004);
      ests.push({ D, e: Math.max(err, 0.04) });
    }
  }
  if (gp.H && !cutT && !cutB) ests.push({ D: gp.H * G.f / det.h, e: gp.err });
  else if (gp.H && det.g === 'person' && (cutT || cutB)) ests.push({ D: Math.min(gp.H * G.f / det.h, gp.W * G.f / Math.max(det.w, 2)), e: 0.3 });
  if (gp.W && !cutL && !cutR && det.g !== 'person') ests.push({ D: gp.W * G.f / det.w, e: gp.err + 0.05 });
  if (!ests.length) return null;
  let wsum = 0, dsum = 0;
  for (const q of ests) { const w = 1 / (q.e * q.e); wsum += w; dsum += w * q.D; }
  const D = clamp(dsum / wsum, 0.3, 60);
  return { D, L: lateral(G, det.x + det.w / 2, D) };
}

/* ---------- Spårning (IoU + hastighet) ---------- */
class Tracker {
  constructor() { this.tr = []; this.next = 1; }
  update(dets, G, now) {
    const used = new Set();
    for (const d of dets) d.m = measure(G, d);
    // matcha befintliga spår
    const pairs = [];
    for (const t of this.tr) for (let j = 0; j < dets.length; j++) {
      const d = dets[j]; if (d.g !== t.g) continue;
      const iou = iouBox(t.box, d);
      const dc = Math.hypot((t.box.x + t.box.w / 2) - (d.x + d.w / 2), (t.box.y + t.box.h / 2) - (d.y + d.h / 2)) / Math.max(t.box.w, t.box.h, 1);
      const score = iou > 0.1 ? iou : (dc < 0.8 ? 0.05 * (1 - dc) : 0);
      if (score > 0) pairs.push({ t, j, score });
    }
    pairs.sort((a, b) => b.score - a.score);
    const matched = new Set();
    for (const p of pairs) {
      if (matched.has(p.t) || used.has(p.j)) continue;
      matched.add(p.t); used.add(p.j);
      const d = dets[p.j], t = p.t, dt = Math.max((now - t.at) / 1000, 0.016);
      t.box = { x: d.x, y: d.y, w: d.w, h: d.h }; t.s = d.s; t.o = d.o;
      if (d.m) {
        if (t.d == null) { t.d = d.m.D; t.L = d.m.L; }
        else {
          const a = clamp(dt * 6, 0.25, 0.8);
          const nd = t.d + (d.m.D - t.d) * a, nL = t.L + (d.m.L - t.L) * a;
          const vd = (nd - t.d) / dt, vL = (nL - t.L) / dt;
          t.vd = t.vd == null ? vd : t.vd + (vd - t.vd) * 0.25;
          t.vL = t.vL == null ? vL : t.vL + (vL - t.vL) * 0.25;
          t.d = nd; t.L = nL;
        }
      }
      t.hits++; t.at = now; t.seen = now;
    }
    for (let j = 0; j < dets.length; j++) {
      if (used.has(j)) continue;
      const d = dets[j];
      this.tr.push({ id: this.next++, g: d.g, o: d.o, s: d.s, box: { x: d.x, y: d.y, w: d.w, h: d.h }, d: d.m ? d.m.D : null, L: d.m ? d.m.L : 0, vd: null, vL: null, hits: 1, at: now, seen: now, born: now });
    }
    this.tr = this.tr.filter(t => now - t.seen < 600);
    return this.tr.filter(t => t.hits >= 2 && now - t.seen < 250);
  }
}
function iouBox(a, b) {
  const ix = Math.max(0, Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x)), iy = Math.max(0, Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y));
  const inter = ix * iy, u = a.w * a.h + b.w * b.h - inter;
  return u > 0 ? inter / u : 0;
}

/* ---------- Larm & kollisionstid ---------- */
function analyse(tracks, cfg) {
  const W2 = cfg.corridor / 2;
  let stop = null, warn = null, nearP = null;
  for (const t of tracks) {
    t.ttc = null; t.inPath = false;
    if (t.d == null) continue;
    const closing = t.vd != null ? -t.vd : 0;
    if (closing > 0.35) {
      t.ttc = t.d / closing;
      const Lp = t.L + (t.vL || 0) * Math.min(t.ttc, 3);
      t.inPath = Math.abs(t.L) < W2 || Math.abs(Lp) < W2;
    } else t.inPath = Math.abs(t.L) < W2;
    const side = Math.abs(t.L) < W2 ? 'rakt fram' : t.L < 0 ? 'till vänster' : 'till höger';
    const from = (t.vL || 0) > 0.4 && t.L < 0 ? 'från vänster' : (t.vL || 0) < -0.4 && t.L > 0 ? 'från höger' : side;
    if (t.g === 'person') {
      if (nearP == null || t.d < nearP.d) nearP = t;
      if (t.d < 2.0 || (t.inPath && t.d < 3.5) || (t.inPath && t.ttc != null && t.ttc < 1.6)) { if (!stop || t.d < stop.d) stop = { why: t.ttc != null && t.ttc < 1.6 ? 'ttc' : 'person', g: 'person', d: t.d, ttc: t.ttc, id: t.id, side: from }; }
      else if (t.d < 6 || (t.ttc != null && t.ttc < 3 && t.inPath)) { if (!warn || t.d < warn.d) warn = { why: 'person', g: 'person', d: t.d, ttc: t.ttc, id: t.id, side: from }; }
    } else if (t.g === 'truck') {
      if (t.inPath && t.ttc != null && t.ttc < 1.6) { if (!stop || t.d < stop.d) stop = { why: 'ttc', g: 'truck', d: t.d, ttc: t.ttc, id: t.id, side: from }; }
      else if ((t.inPath && t.d < 6) || (t.ttc != null && t.ttc < 3 && t.inPath) || ((t.vL || 0) * -Math.sign(t.L) > 0.5 && t.d < 10)) { if (!warn || t.d < warn.d) warn = { why: 'truck', g: 'truck', d: t.d, ttc: t.ttc, id: t.id, side: from }; }
    }
  }
  return { stop, warn, nearP: nearP ? nearP.d : null };
}

/* ---------- Pallassistent ---------- */
function palletAssist(tracks, G, cfg) {
  let best = null;
  for (const t of tracks) {
    if ((t.g !== 'pallet' && t.g !== 'load') || t.d == null) continue;
    const cx = t.box.x + t.box.w / 2;
    if (Math.abs(cx - G.cx) > G.vw * 0.3) continue;
    // avstånd från pallens bredd (funkar även uppe i ställ)
    const cut = t.box.x <= 3 || t.box.x + t.box.w >= G.vw - 3;
    const D = cut ? t.d : 0.8 * G.f / t.box.w;
    if (D > 3.2) continue;
    if (!best || D < best.D || (t.g === 'pallet' && best.t.g !== 'pallet' && D < best.D + 0.5)) best = { t, D };
  }
  if (!best) return null;
  const { t, D } = best;
  const lat = (t.box.x + t.box.w / 2 - G.cx) * D / G.f - (cfg.forkX || 0);
  const pocketY = (G.cy - (t.box.y + t.box.h)) * D / G.f + 0.075;
  const vert = cfg.forkY == null ? null : pocketY - cfg.forkY;
  const ok = Math.abs(lat) < 0.03 && (vert == null || Math.abs(vert) < 0.03);
  return { id: t.id, g: t.g, D, lat, vert, pocketY, ok, b: t.box };
}

window.GR.Detector = Detector;
window.GR.VARIANTS = VARIANTS;
window.GR.Geo = { makeGeo, groundDist, lateral, project, measure };
window.GR.Tracker = Tracker;
window.GR.analyse = analyse;
window.GR.palletAssist = palletAssist;
})();
