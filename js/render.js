/* Gaffelradar v2 — ritning av rutor, golvlinjer och pallassistent ovanpå video */
(() => {
'use strict';
const { GROUP, fmtM, fmtS } = window.GR;

function fitCanvas(cv) {
  const dpr = Math.min(window.devicePixelRatio || 1, 2), W = cv.clientWidth, H = cv.clientHeight;
  if (cv.width !== Math.round(W * dpr) || cv.height !== Math.round(H * dpr)) { cv.width = Math.round(W * dpr); cv.height = Math.round(H * dpr); }
  const g = cv.getContext('2d'); g.setTransform(dpr, 0, 0, dpr, 0, 0);
  return { g, W, H };
}
function rr(g, x, y, w, h, r) { g.beginPath(); if (g.roundRect) g.roundRect(x, y, w, h, r); else g.rect(x, y, w, h); }
function viewMap(W, H, vw, vh, fit, z) {
  let s = fit === 'cover' ? Math.max(W / vw, H / vh) : Math.min(W / vw, H / vh);
  s *= z || 1;
  const dw = vw * s, dh = vh * s, ox = (W - dw) / 2, oy = (H - dh) / 2;
  return { s, dw, dh, ox, oy, X: nx => ox + nx * dw, Y: ny => oy + ny * dh };
}
function label(g, text, x, y, col, W, H, big, placed) {
  g.font = (big ? '700 22px' : '700 17px') + ' "Barlow Condensed","Arial Narrow",sans-serif';
  const tw = g.measureText(text).width + 16, th = big ? 30 : 25;
  let ly = y - th - 4; if (ly < 4) ly = y + 4; ly = Math.min(Math.max(ly, 4), H - th - 4);
  const lx = Math.min(Math.max(x, 4), W - tw - 4);
  // flytta etiketten uppåt/nedåt om den krockar med en redan ritad
  if (placed) {
    const hit = yy => placed.some(r => lx < r.x + r.w && lx + tw > r.x && yy < r.y + r.h && yy + th > r.y);
    for (let i = 1; i <= 4 && hit(ly); i++) { const up = ly - i * (th + 3), dn = ly + i * (th + 3); if (up >= 4 && !hit(up)) { ly = up; break; } if (dn <= H - th - 4 && !hit(dn)) { ly = dn; break; } }
    placed.push({ x: lx, y: ly, w: tw, h: th });
  }
  g.fillStyle = col; rr(g, lx, ly, tw, th, 6); g.fill();
  g.fillStyle = col === '#ff9f0a' || col === '#2fe0c8' || col === '#ffc928' ? '#111' : '#fff';
  g.fillText(text, lx + 8, ly + th - (big ? 8 : 7));
}
function geoFromCam(cam) {
  const vw = cam.vw, vh = cam.vh, f = cam.fn * Math.max(vw, vh) * (cam.hw ? cam.zoom : 1);
  return window.GR.Geo.makeGeo({ f, vw, vh, h: cam.h, pitch: cam.pitch, hasPitch: cam.has });
}

/* ---------- Mask: rutnät över bilden där AI:n ska strunta i allt (truckens egna delar) ---------- */
const MN = 24;
const Mask = {
  N: MN,
  empty: () => new Uint8Array(MN * MN),
  enc(m) { let h = ''; for (let i = 0; i < m.length; i += 4) h += ((m[i] << 3) | (m[i + 1] << 2) | (m[i + 2] << 1) | m[i + 3]).toString(16); return h; },
  dec(h) {
    const m = new Uint8Array(MN * MN);
    if (typeof h !== 'string' || h.length !== MN * MN / 4 || !/^[0-9a-f]+$/.test(h)) return m;
    for (let i = 0; i < h.length; i++) { const v = parseInt(h[i], 16); m[i * 4] = v >> 3 & 1; m[i * 4 + 1] = v >> 2 & 1; m[i * 4 + 2] = v >> 1 & 1; m[i * 4 + 3] = v & 1; }
    return m;
  },
  any: m => !!m && m.some(v => v),
  // andel av rutan (normaliserade koordinater) som ligger i maskade celler
  cover(m, x, y, w, h) {
    if (!m) return 0; let hit = 0, n = 0;
    for (let j = 0; j < 6; j++) for (let i = 0; i < 6; i++) {
      const px = x + w * (i + 0.5) / 6, py = y + h * (j + 0.5) / 6;
      const c = Math.min(MN - 1, Math.max(0, Math.floor(px * MN))), r = Math.min(MN - 1, Math.max(0, Math.floor(py * MN)));
      hit += m[r * MN + c]; n++;
    }
    return hit / n;
  },
  draw(g, M, m, edit) {
    if (!m || (!edit && !Mask.any(m))) return;
    if (!Mask.pat) {
      const c = document.createElement('canvas'); c.width = c.height = 14; const x = c.getContext('2d');
      x.strokeStyle = 'rgba(255,201,40,.55)'; x.lineWidth = 2; x.beginPath(); x.moveTo(-2, 16); x.lineTo(16, -2); x.stroke();
      Mask.pat = g.createPattern(c, 'repeat');
    }
    const cw = M.dw / MN, ch = M.dh / MN;
    g.save();
    for (let r = 0; r < MN; r++) for (let c = 0; c < MN; c++) {
      const x = M.ox + c * cw, y = M.oy + r * ch;
      if (m[r * MN + c]) { g.fillStyle = edit ? 'rgba(5,7,10,.55)' : 'rgba(5,7,10,.38)'; g.fillRect(x, y, cw + 0.5, ch + 0.5); g.fillStyle = Mask.pat; g.fillRect(x, y, cw + 0.5, ch + 0.5); }
      else if (edit) { g.strokeStyle = 'rgba(255,255,255,.08)'; g.lineWidth = 1; g.strokeRect(x, y, cw, ch); }
    }
    g.restore();
  }
};

// fr = { cam, tr, al, pal }
function drawScene(cv, video, fr, opt) {
  const { g, W, H } = fitCanvas(cv);
  g.clearRect(0, 0, W, H);
  if (!fr || !fr.cam || !W || !H) return;
  const cam = fr.cam, vw = video.videoWidth || cam.vw, vh = video.videoHeight || cam.vh;
  const zd = cam.hw ? 1 : (cam.zoom || 1);
  const M = viewMap(W, H, vw, vh, opt.fit, zd);
  // golvlinjer som en backkamera
  if (opt.floor && cam.has) { g.save(); g.beginPath(); g.rect(Math.max(M.ox, 0), Math.max(M.oy, 0), Math.min(M.dw, W), Math.min(M.dh, H)); g.clip(); drawFloor(g, M, cam); g.restore(); }
  if (opt.mask) Mask.draw(g, M, opt.mask, opt.maskEdit);
  // rutor
  const tr = (fr.tr || []).slice().sort((a, b) => (a.g === 'person') - (b.g === 'person')), placed = [];
  for (const t of tr) {
    const gp = GROUP[t.g] || GROUP.load, col = gp.col, p = t.g === 'person';
    const x = M.X(t.b[0]), y = M.Y(t.b[1]), w = t.b[2] * M.dw, h = t.b[3] * M.dh;
    const L = Math.max(10, Math.min(w, h) * 0.22);
    const hot = fr.al && fr.al.id === t.id && fr.al.z !== 'clear';
    g.globalAlpha = p ? 0.16 : 0.08; g.fillStyle = col; g.fillRect(x, y, w, h);
    g.globalAlpha = 0.55; g.lineWidth = 1; g.strokeStyle = col; g.strokeRect(x, y, w, h);
    g.globalAlpha = 1; g.lineWidth = p || hot ? 4.5 : 3; g.lineCap = 'round'; g.lineJoin = 'round';
    g.shadowColor = col; g.shadowBlur = hot ? 22 : p ? 14 : 6;
    g.beginPath();
    g.moveTo(x, y + L); g.lineTo(x, y); g.lineTo(x + L, y);
    g.moveTo(x + w - L, y); g.lineTo(x + w, y); g.lineTo(x + w, y + L);
    g.moveTo(x + w, y + h - L); g.lineTo(x + w, y + h); g.lineTo(x + w - L, y + h);
    g.moveTo(x + L, y + h); g.lineTo(x, y + h); g.lineTo(x, y + h - L);
    g.stroke(); g.shadowBlur = 0;
    if (t.p) { g.fillStyle = col; g.beginPath(); g.moveTo(x + w / 2 - 9, y + h + 4); g.lineTo(x + w / 2 + 9, y + h + 4); g.lineTo(x + w / 2, y + h - 8); g.closePath(); g.fill(); }
    if (opt.labels !== false) {
      let txt = gp.sv + (t.d != null ? ' ' + fmtM(t.d) : '');
      if (t.ttc != null && t.ttc < 5) txt += ' · ' + fmtS(t.ttc);
      label(g, txt, x, y, col, W, H, hot, placed);
    }
  }
  if (opt.pallet !== false && fr.pal) drawPallet(g, M, fr.pal, W, H, opt.big);
  return M;
}

function drawFloor(g, M, cam) {
  const G = geoFromCam(cam), P = window.GR.Geo.project, W2 = (cam.corridor || 1.8) / 2;
  const toScr = q => q ? { x: M.X(q.u / G.vw), y: M.Y(q.v / G.vh) } : null;
  const colAt = D => D < 1.5 ? '#ff3b30' : D < 3 ? '#ff9f0a' : D < 6 ? '#ffc928' : '#39e58c';
  g.lineCap = 'round';
  // sidlinjer
  for (const side of [-1, 1]) {
    let prev = null;
    for (let D = 0.5; D <= 14; D += 0.25) {
      const q = toScr(P(G, side * W2, D));
      if (q && prev) { g.strokeStyle = colAt(D); g.globalAlpha = Math.max(0.25, 0.9 - D / 20); g.lineWidth = Math.max(1.5, 6 - D * 0.35); g.beginPath(); g.moveTo(prev.x, prev.y); g.lineTo(q.x, q.y); g.stroke(); }
      prev = q;
    }
  }
  // tvärstreck med avstånd
  g.font = '700 16px "Barlow Condensed","Arial Narrow",sans-serif';
  for (const D of [1, 2, 3, 5, 10]) {
    const a = toScr(P(G, -W2, D)), b = toScr(P(G, W2, D));
    if (!a || !b || a.y < 0 || a.y > M.oy + M.dh + 40) continue;
    g.globalAlpha = 0.85; g.strokeStyle = colAt(D); g.lineWidth = D <= 3 ? 3 : 2;
    g.beginPath(); g.moveTo(a.x, a.y); g.lineTo(a.x + (b.x - a.x) * 0.18, a.y); g.moveTo(b.x - (b.x - a.x) * 0.18, b.y); g.lineTo(b.x, b.y); g.stroke();
    g.globalAlpha = 1; g.fillStyle = colAt(D); g.textAlign = 'left'; g.fillText(D + ' m', b.x + 8, b.y + 5);
  }
  g.globalAlpha = 1; g.textAlign = 'left';
}

function drawPallet(g, M, pal, W, H, big) {
  const x = M.X(pal.b[0]), y = M.Y(pal.b[1]), w = pal.b[2] * M.dw, h = pal.b[3] * M.dh;
  const col = pal.ok ? '#39e58c' : '#ffc928';
  g.save();
  g.setLineDash([10, 6]); g.lineWidth = 3; g.strokeStyle = col; g.strokeRect(x - 6, y - 6, w + 12, h + 12); g.setLineDash([]);
  // sikte i gaffelns mitt
  const cx = W / 2, cy = M.Y(0.5), r = Math.min(W, H) * (big ? 0.07 : 0.06);
  g.strokeStyle = col; g.lineWidth = 3; g.globalAlpha = 0.95;
  g.beginPath(); g.arc(cx, cy, r, 0, Math.PI * 2); g.moveTo(cx - r * 1.6, cy); g.lineTo(cx - r * 0.5, cy); g.moveTo(cx + r * 0.5, cy); g.lineTo(cx + r * 1.6, cy); g.moveTo(cx, cy - r * 1.6); g.lineTo(cx, cy - r * 0.5); g.moveTo(cx, cy + r * 0.5); g.lineTo(cx, cy + r * 1.6); g.stroke();
  // pallens mitt
  const px = x + w / 2, py = y + h * 0.75;
  g.fillStyle = col; g.beginPath(); g.arc(px, py, 7, 0, Math.PI * 2); g.fill();
  g.beginPath(); g.moveTo(cx, cy); g.lineTo(px, py); g.lineWidth = 2; g.stroke();
  // text
  const cm = v => Math.round(Math.abs(v) * 100);
  let t1;
  if (pal.ok) t1 = 'RAKT IN ✓';
  else {
    const parts = [];
    if (Math.abs(pal.lat) >= 0.03) parts.push((pal.lat < 0 ? '← ' : '→ ') + cm(pal.lat) + ' cm');
    if (pal.vert != null && Math.abs(pal.vert) >= 0.03) parts.push((pal.vert > 0 ? '↑ ' : '↓ ') + cm(pal.vert) + ' cm');
    t1 = parts.join('   ') || 'Nästan…';
  }
  const t2 = 'Pall ' + fmtM(pal.D);
  g.font = '700 ' + (big ? 46 : 30) + 'px "Barlow Condensed","Arial Narrow",sans-serif';
  const tw = Math.max(g.measureText(t1).width, 120) + 36, th = big ? 96 : 66;
  const bx = Math.min(Math.max(cx - tw / 2, 6), W - tw - 6), by = Math.min(cy + r * 2.2, H - th - 8);
  g.fillStyle = 'rgba(0,0,0,.72)'; rr(g, bx, by, tw, th, 12); g.fill();
  g.strokeStyle = col; g.lineWidth = 2; g.stroke();
  g.fillStyle = col; g.textAlign = 'center'; g.fillText(t1, bx + tw / 2, by + (big ? 52 : 36));
  g.font = '600 ' + (big ? 22 : 16) + 'px Barlow,sans-serif'; g.fillStyle = '#e8eef2'; g.fillText(t2, bx + tw / 2, by + th - (big ? 14 : 10));
  g.restore(); g.textAlign = 'left';
}

window.GR.Render = { fitCanvas, rr, viewMap, drawScene, geoFromCam };
window.GR.Mask = Mask;
})();
