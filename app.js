/* Gaffelradar — mobilen på gaffeln blir AI-kamera, truckdatorn blir radarskärm.
   Kameraläge (?cam=KOD): kamera + objektigenkänning (COCO-SSD) i telefonen, video via WebRTC, rutor via datakanal.
   Skärmläge (startsidan): QR-kod för koppling, livevideo med rutor, radar sedd uppifrån, larm. */
(() => {
'use strict';

const $ = id => document.getElementById(id);
const Q = new URLSearchParams(location.search);
const PREFIX = 'gaffelradar-v1-';
const ALPH = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
const STOP = 3, WARN = 6, RANGE = 10, DELAY = 150;
const LIB = {
  peer: 'https://cdn.jsdelivr.net/npm/peerjs@1.5.5/dist/peerjs.min.js',
  qr: 'https://cdn.jsdelivr.net/npm/qrcode-generator@1.4.4/qrcode.js',
  tf: 'https://cdn.jsdelivr.net/npm/@tensorflow/tfjs@4.22.0/dist/tf.min.js',
  coco: 'https://cdn.jsdelivr.net/npm/@tensorflow-models/coco-ssd@2.2.3/dist/coco-ssd.min.js'
};
const SV = { person:'Människa', bicycle:'Cykel', car:'Bil', motorcycle:'Motorcykel', bus:'Buss', truck:'Lastbil', bench:'Bänk', bird:'Fågel', cat:'Katt', dog:'Hund', horse:'Häst', backpack:'Ryggsäck', umbrella:'Paraply', handbag:'Väska', suitcase:'Resväska', 'sports ball':'Boll', bottle:'Flaska', cup:'Mugg', bowl:'Skål', knife:'Kniv', spoon:'Sked', chair:'Stol', couch:'Soffa', bed:'Säng', 'potted plant':'Krukväxt', 'dining table':'Bord', toilet:'Toalett', sink:'Handfat', tv:'Skärm', laptop:'Laptop', mouse:'Mus', remote:'Fjärrkontroll', keyboard:'Tangentbord', 'cell phone':'Mobil', microwave:'Mikro', oven:'Ugn', refrigerator:'Kylskåp', book:'Bok', clock:'Klocka', vase:'Vas', scissors:'Sax', 'teddy bear':'Nalle', banana:'Banan', apple:'Äpple', orange:'Apelsin', 'fire hydrant':'Brandpost', 'stop sign':'Stoppskylt', 'traffic light':'Trafikljus' };
// Typisk höjd i meter, används för att uppskatta avstånd från storleken i bilden.
const SIZE = { person:1.75, bicycle:1.0, car:1.5, motorcycle:1.1, bus:3.0, truck:3.0, bench:0.85, cat:0.3, dog:0.55, backpack:0.5, umbrella:0.9, handbag:0.3, suitcase:0.65, 'sports ball':0.22, bottle:0.25, cup:0.11, chair:0.9, couch:0.85, 'potted plant':0.5, 'dining table':0.75, toilet:0.75, tv:0.55, laptop:0.24, 'cell phone':0.15, book:0.23, clock:0.3, refrigerator:1.8, 'fire hydrant':0.8 };

const store = {
  get(k, d) { try { const v = localStorage.getItem('gr_' + k); return v == null ? d : JSON.parse(v); } catch (e) { return d; } },
  set(k, v) { try { localStorage.setItem('gr_' + k, JSON.stringify(v)); } catch (e) {} }
};
const fmtM = m => (m == null || !isFinite(m)) ? '–' : (m < 10 ? m.toFixed(1).replace('.', ',') : String(Math.round(m))) + ' m';
const sv = c => SV[c] || c;

function load(src, ready) {
  return new Promise((res, rej) => {
    if (ready && ready()) return res();
    const s = document.createElement('script');
    s.src = src; s.async = false;
    s.onload = () => res(); s.onerror = () => rej(new Error('script'));
    document.head.appendChild(s);
  });
}

// Endast för lokal testning: ?peerhost=localhost:9000
const PH = (() => { const v = Q.get('peerhost') || ''; return /^(localhost|127\.0\.0\.1):\d{2,5}$/.test(v) ? v : ''; })();
const EXTRA = PH ? '&peerhost=' + encodeURIComponent(PH) : '';
function peerOpts() {
  if (PH) { const [host, port] = PH.split(':'); return { host, port: Number(port), path: '/', secure: false, debug: 1 }; }
  return { debug: 1 };
}
function errText(e) {
  const t = e && e.type;
  if (t === 'browser-incompatible') return 'Webbläsaren klarar inte videokoppling – testa Chrome, Edge eller Safari.';
  if (t === 'peer-unavailable') return 'Hittar ingen skärm med den koden.';
  if (t === 'unavailable-id') return 'Koden används redan.';
  if (t === 'network' || t === 'server-error' || t === 'socket-error' || t === 'socket-closed') return 'Når inte kopplingstjänsten – nätverket kan blockera den.';
  if (t === 'webrtc') return 'Videokopplingen misslyckades.';
  return 'Kopplingsfel' + (t ? ' (' + t + ')' : '') + '.';
}
function pill(el, state, text) { el.className = 'pill' + (state ? ' ' + state : ''); el.querySelector('span').textContent = text; }
let toastT = 0;
function toast(msg, ms) { const t = $('toast'); t.textContent = msg; t.hidden = false; clearTimeout(toastT); toastT = setTimeout(() => { t.hidden = true; }, ms || 3500); }
function show(id) { for (const s of ['screen', 'cam', 'join']) $(s).hidden = s !== id; document.body.dataset.mode = id; }

let wl = null;
async function wake() { try { if ('wakeLock' in navigator && document.visibilityState === 'visible') wl = await navigator.wakeLock.request('screen'); } catch (e) {} }

/* ---------- Ljud ---------- */
const Snd = {
  ctx: null,
  unlock() {
    try {
      if (navigator.audioSession) navigator.audioSession.type = 'playback';
    } catch (e) {}
    try {
      this.ctx = this.ctx || new (window.AudioContext || window.webkitAudioContext)();
      if (this.ctx.state === 'suspended') this.ctx.resume();
      this.tone(440, 0.0005, 0.03);
    } catch (e) {}
  },
  tone(f, gain, dur) {
    const c = this.ctx; if (!c) return;
    try {
      const o = c.createOscillator(), a = c.createGain(), t = c.currentTime;
      o.type = 'square'; o.frequency.value = f;
      a.gain.setValueAtTime(0.0001, t);
      a.gain.exponentialRampToValueAtTime(Math.max(gain, 0.0002), t + 0.01);
      a.gain.exponentialRampToValueAtTime(0.0001, t + dur);
      o.connect(a); a.connect(c.destination); o.start(t); o.stop(t + dur + 0.03);
    } catch (e) {}
  }
};

/* ---------- Larmzoner (med hysteres så det inte fladdrar) ---------- */
function makeZone() {
  let z = 'clear', d = null, seenAt = 0, beepAt = 0;
  return (m, now, soundOn) => {
    if (m != null) { d = d == null ? m : d * 0.55 + m * 0.45; seenAt = now; }
    else if (now - seenAt > 600) d = null;
    let n = 'clear';
    if (d != null) {
      if (d < STOP || (z === 'stop' && d < STOP * 1.15)) n = 'stop';
      else if (d < WARN || (z === 'warn' && d < WARN * 1.1)) n = 'warn';
      else n = 'seen';
    }
    if (soundOn) {
      if (n === 'stop' && now - beepAt > 360) { Snd.tone(1150, 0.22, 0.12); beepAt = now; }
      else if (n === 'warn' && (z === 'clear' || z === 'seen')) { Snd.tone(740, 0.16, 0.09); setTimeout(() => Snd.tone(990, 0.16, 0.09), 130); }
    }
    z = n;
    return { z, d };
  };
}
const nearestPerson = dets => { let m = null; for (const o of dets) if (o.c === 'person' && o.m != null && (m == null || o.m < m)) m = o.m; return m; };

/* ---------- Rutor ovanpå video (normaliserade koordinater 0–1) ---------- */
function fitCanvas(cv) {
  const dpr = Math.min(window.devicePixelRatio || 1, 2), W = cv.clientWidth, H = cv.clientHeight;
  if (cv.width !== Math.round(W * dpr) || cv.height !== Math.round(H * dpr)) { cv.width = Math.round(W * dpr); cv.height = Math.round(H * dpr); }
  const g = cv.getContext('2d'); g.setTransform(dpr, 0, 0, dpr, 0, 0);
  return { g, W, H };
}
function rr(g, x, y, w, h, r) { g.beginPath(); if (g.roundRect) g.roundRect(x, y, w, h, r); else g.rect(x, y, w, h); }
function drawBoxes(cv, video, dets, fit) {
  const { g, W, H } = fitCanvas(cv);
  g.clearRect(0, 0, W, H);
  const vw = video.videoWidth, vh = video.videoHeight;
  if (!vw || !vh || !W || !H) return;
  const s = fit === 'cover' ? Math.max(W / vw, H / vh) : Math.min(W / vw, H / vh);
  const dw = vw * s, dh = vh * s, ox = (W - dw) / 2, oy = (H - dh) / 2;
  const sorted = dets.slice().sort((a, b) => (a.c === 'person') - (b.c === 'person'));
  for (const o of sorted) {
    const p = o.c === 'person', col = p ? '#ff3b30' : '#2f8cff';
    const x = ox + o.b[0] * dw, y = oy + o.b[1] * dh, w = o.b[2] * dw, h = o.b[3] * dh;
    const L = Math.max(10, Math.min(w, h) * 0.22);
    g.globalAlpha = p ? 0.16 : 0.1; g.fillStyle = col; g.fillRect(x, y, w, h);
    g.globalAlpha = 0.55; g.lineWidth = 1; g.strokeStyle = col; g.strokeRect(x, y, w, h);
    g.globalAlpha = 1; g.lineWidth = p ? 4.5 : 3; g.lineCap = 'round'; g.lineJoin = 'round';
    g.shadowColor = col; g.shadowBlur = p ? 14 : 8;
    g.beginPath();
    g.moveTo(x, y + L); g.lineTo(x, y); g.lineTo(x + L, y);
    g.moveTo(x + w - L, y); g.lineTo(x + w, y); g.lineTo(x + w, y + L);
    g.moveTo(x + w, y + h - L); g.lineTo(x + w, y + h); g.lineTo(x + w - L, y + h);
    g.moveTo(x + L, y + h); g.lineTo(x, y + h); g.lineTo(x, y + h - L);
    g.stroke(); g.shadowBlur = 0;
    const label = sv(o.c) + (o.m != null ? ' ≈ ' + fmtM(o.m) : '');
    g.font = '700 18px "Barlow Condensed", "Arial Narrow", sans-serif';
    const tw = g.measureText(label).width + 16;
    let ly = y - 30; if (ly < 4) ly = y + 6;
    ly = Math.min(Math.max(ly, 4), H - 30);
    const lx = Math.min(Math.max(x, 4), W - tw - 4);
    g.fillStyle = col; rr(g, lx, ly, tw, 26, 6); g.fill();
    g.fillStyle = '#fff'; g.fillText(label, lx + 8, ly + 19);
  }
}

/* =====================================================================
   SKÄRMLÄGE (truckdatorn)
   ===================================================================== */
const S = { peer: null, call: null, dc: null, code: null, idTries: 0, buf: [], cur: null, stale: true, sound: false, lag: null, trails: [], fov: 1.1, z: 'clear', zone: makeZone(), pingT: 0, discT: 0, lastData: 0, live: false };

function newCode() { let c = ''; const a = new Uint32Array(4); crypto.getRandomValues(a); for (const n of a) c += ALPH[n % ALPH.length]; return c; }

async function startScreen() {
  show('screen');
  let code = store.get('code', '');
  if (!/^[A-HJ-NP-Z2-9]{4}$/.test(code)) { code = newCode(); store.set('code', code); }
  S.code = code;
  renderPair(code);
  $('joinLink').href = '?join' + EXTRA;
  await load(LIB.qr, () => window.qrcode).catch(() => {});
  renderPair(code);
  try { await load(LIB.peer, () => window.Peer); }
  catch (e) { $('pairState').textContent = 'Kunde inte ladda kopplingen – kolla nätet och ladda om.'; pill($('sConn'), 'err', 'Ingen koppling'); return; }
  openPeer();
  requestAnimationFrame(screenLoop);
}

function renderPair(code) {
  const url = location.origin + location.pathname + '?cam=' + code + EXTRA;
  $('pairCode').textContent = code;
  $('pairUrl').textContent = location.host + location.pathname.replace(/\/$/, '') + '/?cam=' + code;
  if (window.qrcode) {
    try { const q = window.qrcode(0, 'M'); q.addData(url); q.make(); $('qr').innerHTML = q.createSvgTag({ cellSize: 6, margin: 0, scalable: true }); }
    catch (e) { $('qr').textContent = code; }
  } else $('qr').textContent = code;
}

function openPeer() {
  const peer = S.peer = new window.Peer(PREFIX + S.code, peerOpts());
  pill($('sConn'), 'wait', 'Ansluter…');
  peer.on('open', () => { S.idTries = 0; $('pairState').textContent = 'Redo – väntar på mobilen.'; if (!S.live) pill($('sConn'), 'wait', 'Väntar på kameran'); });
  peer.on('error', e => {
    if (e.type === 'unavailable-id') {
      // Oftast en gammal flik eller en nyss stängd session – försök samma kod igen, annars ny kod.
      S.idTries++;
      try { peer.destroy(); } catch (x) {}
      if (S.idTries > 3) { S.code = newCode(); store.set('code', S.code); renderPair(S.code); S.idTries = 0; }
      $('pairState').textContent = 'Koden är upptagen – försöker igen…';
      setTimeout(openPeer, 2500);
      return;
    }
    if (e.type === 'peer-unavailable') return;
    $('pairState').textContent = errText(e);
    if (!S.live) pill($('sConn'), 'err', 'Kopplingsfel');
  });
  peer.on('disconnected', () => { setTimeout(() => { try { if (!peer.destroyed) peer.reconnect(); } catch (x) {} }, 1500); });
  peer.on('call', call => {
    if (S.call && S.call !== call) { try { S.call.close(); } catch (x) {} }
    S.call = call;
    call.answer();
    call.on('stream', st => { const v = $('sVid'); v.srcObject = st; v.play().catch(() => {}); setLive(true); });
    call.on('close', () => { if (S.call === call) { S.call = null; setLive(false); } });
    call.on('error', () => {});
    watchIce(call, msg => { pill($('sConn'), 'err', 'Videon når inte fram'); toast(msg, 6000); }, st => {
      if (S.call !== call) return;
      clearTimeout(S.discT);
      const drop = () => { if (S.call === call) { try { call.close(); } catch (x) {} S.call = null; setLive(false); } };
      if (st === 'disconnected') S.discT = setTimeout(drop, 2500);
      else if (st === 'closed' || st === 'failed') drop();
    });
  });
  peer.on('connection', dc => {
    if (S.dc && S.dc !== dc) { try { S.dc.close(); } catch (x) {} }
    S.dc = dc;
    dc.on('data', onScreenData);
    dc.on('open', () => { $('sCal').disabled = false; clearInterval(S.pingT); S.pingT = setInterval(() => { try { dc.open && dc.send({ k: 'ping', t: performance.now() }); } catch (x) {} }, 2000); });
    dc.on('close', () => { if (S.dc === dc) { S.dc = null; $('sCal').disabled = true; clearInterval(S.pingT); } });
    dc.on('error', () => {});
  });
}

function watchIce(call, onFail, onState) {
  let tries = 0;
  const hook = () => {
    const pc = call.peerConnection;
    if (!pc) { if (tries++ < 40) setTimeout(hook, 100); return; }
    pc.addEventListener('iceconnectionstatechange', () => {
      const st = pc.iceConnectionState;
      if (st === 'failed') onFail('Videon kommer inte fram – nätverket blockerar troligen videotrafiken. Testa på ett annat nät.');
      if (onState) onState(st);
    });
  };
  hook();
}

function setLive(on) {
  S.live = on;
  $('pair').hidden = on;
  if (on) { S.lastData = performance.now(); pill($('sConn'), 'ok', 'Kamera live'); toast('Kameran är kopplad'); wake(); }
  else { pill($('sConn'), 'wait', 'Väntar på kameran'); $('sVid').srcObject = null; S.buf = []; $('sFps').textContent = 'AI – fps'; $('sLag').textContent = 'Länk – ms'; S.lag = null; }
}

function onScreenData(msg) {
  if (!msg || typeof msg !== 'object') return;
  if (msg.k === 'det' && Array.isArray(msg.d)) {
    const d = [];
    for (const o of msg.d.slice(0, 30)) {
      if (!o || typeof o.c !== 'string' || !Array.isArray(o.b) || o.b.length !== 4) continue;
      const b = o.b.map(Number); if (!b.every(Number.isFinite)) continue;
      d.push({ c: o.c.slice(0, 40), s: Number(o.s) || 0, b, m: Number.isFinite(o.m) ? o.m : null, a: Number.isFinite(o.a) ? o.a : 0 });
    }
    S.lastData = performance.now();
    S.buf.push({ at: S.lastData, d, fov: Number.isFinite(msg.fov) ? msg.fov : S.fov });
    if (S.buf.length > 60) S.buf.shift();
    if (Number.isFinite(msg.fps)) $('sFps').textContent = 'AI ' + Math.round(msg.fps) + ' fps';
  } else if (msg.k === 'pong' && Number.isFinite(msg.t)) {
    const l = (performance.now() - msg.t) / 2;
    S.lag = S.lag == null ? l : S.lag * 0.7 + l * 0.3;
    $('sLag').textContent = 'Länk ' + Math.round(S.lag) + ' ms';
  } else if (msg.k === 'cal' && typeof msg.msg === 'string') {
    toast(msg.msg.slice(0, 160), 4000);
  }
}

function screenLoop() {
  requestAnimationFrame(screenLoop);
  const now = performance.now();
  if (S.live && now - S.lastData > 7000) {
    // Ingen data på 7 s: mobilen är stängd, i fickan eller har tappat nätet.
    const call = S.call; S.call = null;
    try { if (call) call.close(); } catch (e) {}
    setLive(false);
    toast('Tappade kameran – väntar på att mobilen kopplar upp igen', 5000);
  }
  let f = null;
  for (let i = S.buf.length - 1; i >= 0; i--) if (S.buf[i].at <= now - DELAY) { f = S.buf[i]; break; }
  if (!f && S.buf.length) f = S.buf[0];
  const stale = !f || now - f.at > 1500 + DELAY;
  const dets = stale ? [] : f.d;
  drawBoxes($('sBox'), $('sVid'), dets, 'contain');
  if (f !== S.cur || stale !== S.stale) {
    S.cur = f; S.stale = stale;
    if (!stale) pushTrail(f, now);
    renderList(dets, stale);
  }
  drawRadar(stale ? null : f, now);
  const r = S.zone(nearestPerson(dets), now, S.sound);
  setZoneUI(r);
}

function setZoneUI(r) {
  if (r.z !== S.z) { S.z = r.z; $('screen').dataset.z = r.z; }
  $('sNear').textContent = r.d == null ? '–' : '≈ ' + fmtM(r.d);
  $('near').className = 'near' + (r.z === 'stop' ? ' stop' : r.z === 'warn' ? ' warn' : '');
  const al = $('sAlert');
  if (r.z === 'stop' || r.z === 'warn') {
    al.hidden = false; al.className = 'alert' + (r.z === 'warn' ? ' warn' : '');
    $('sAlertT').textContent = r.z === 'stop' ? 'STOPP' : 'Varning';
    $('sAlertS').textContent = 'Människa ≈ ' + fmtM(r.d) + ' framför gafflarna';
  } else al.hidden = true;
}

function renderList(dets, stale) {
  const ol = $('sList'); ol.textContent = '';
  const items = dets.slice().sort((a, b) => (a.m == null) - (b.m == null) || (a.m || 0) - (b.m || 0) || (b.c === 'person') - (a.c === 'person')).slice(0, 8);
  if (!items.length) {
    const li = document.createElement('li'); li.className = 'none';
    li.textContent = S.live ? (stale ? 'Väntar på data från kameran' : 'Inget i bild') : 'Ingen kamera kopplad';
    ol.appendChild(li); return;
  }
  for (const o of items) {
    const li = document.createElement('li'); if (o.c === 'person') li.className = 'p';
    const a = document.createElement('span'); a.textContent = sv(o.c) + ' · ' + Math.round(o.s * 100) + ' %';
    const b = document.createElement('span'); b.textContent = o.m == null ? '–' : '≈ ' + fmtM(o.m);
    li.append(a, b); ol.appendChild(li);
  }
}

function pushTrail(f, now) {
  for (const o of f.d) if (o.m != null) S.trails.push({ a: o.a, m: Math.min(o.m, RANGE), p: o.c === 'person', at: now });
  S.trails = S.trails.filter(t => now - t.at < 1500).slice(-240);
}

function drawRadar(f, now) {
  const { g, W, H } = fitCanvas($('sRadar'));
  if (!W || !H) return;
  g.fillStyle = '#04080b'; g.fillRect(0, 0, W, H);
  if (f && f.fov) S.fov = Math.max(0.5, Math.min(f.fov, 2.4));
  const fov = S.fov, up = -Math.PI / 2, a0 = up - fov / 2, a1 = up + fov / 2;
  const cx = W / 2, cy = H - 30, R = Math.max(60, Math.min((W - 40) / (2 * Math.sin(fov / 2)), H - 46)), k = R / RANGE;
  // halvcirkel + zoner inom kamerans synfält
  g.beginPath(); g.moveTo(cx, cy); g.arc(cx, cy, R, Math.PI, 2 * Math.PI); g.closePath(); g.fillStyle = '#071017'; g.fill();
  const band = (r0, r1, col) => { g.beginPath(); g.arc(cx, cy, r1 * k, a0, a1); g.arc(cx, cy, r0 * k, a1, a0, true); g.closePath(); g.fillStyle = col; g.fill(); };
  band(WARN, RANGE, 'rgba(57,229,140,.08)'); band(STOP, WARN, 'rgba(255,201,40,.13)'); band(0, STOP, 'rgba(255,59,48,.2)');
  // ringar
  g.font = '600 13px Barlow, sans-serif'; g.textAlign = 'center'; g.textBaseline = 'alphabetic';
  for (let r = 2; r <= RANGE; r += 2) {
    g.beginPath(); g.arc(cx, cy, r * k, Math.PI, 2 * Math.PI); g.strokeStyle = 'rgba(120,200,170,.2)'; g.lineWidth = 1; g.stroke();
    const lx = cx + Math.cos(a0) * r * k - 6, ly = cy + Math.sin(a0) * r * k + 4;
    g.textAlign = 'right'; g.fillStyle = '#7d909d'; g.fillText(r + ' m', Math.max(lx, 30), ly); g.textAlign = 'center';
  }
  g.setLineDash([5, 5]);
  g.beginPath(); g.arc(cx, cy, STOP * k, a0, a1); g.strokeStyle = 'rgba(255,59,48,.75)'; g.lineWidth = 1.5; g.stroke();
  g.beginPath(); g.arc(cx, cy, WARN * k, a0, a1); g.strokeStyle = 'rgba(255,201,40,.55)'; g.stroke();
  g.beginPath(); g.moveTo(cx, cy); g.lineTo(cx, cy - R); g.strokeStyle = 'rgba(120,200,170,.18)'; g.lineWidth = 1; g.stroke();
  g.setLineDash([]);
  // synfältets kanter
  g.strokeStyle = 'rgba(150,220,190,.4)'; g.lineWidth = 1.5;
  for (const a of [a0, a1]) { g.beginPath(); g.moveTo(cx, cy); g.lineTo(cx + Math.cos(a) * R, cy + Math.sin(a) * R); g.stroke(); }
  // svep
  const t = now / 1000, sw = up + Math.sin(t * 1.7) * fov / 2, dir = Math.cos(t * 1.7) >= 0 ? 1 : -1;
  for (let i = 0; i < 16; i++) {
    const a = sw - dir * i * 0.018;
    if (a < a0 || a > a1) continue;
    g.beginPath(); g.moveTo(cx, cy); g.lineTo(cx + Math.cos(a) * R, cy + Math.sin(a) * R);
    g.strokeStyle = 'rgba(57,229,140,' + (0.55 * (1 - i / 16)).toFixed(3) + ')'; g.lineWidth = i ? 2 : 2.5; g.stroke();
  }
  // spår
  for (const tr of S.trails) {
    const age = now - tr.at; if (age > 1500) continue;
    const x = cx + Math.sin(tr.a) * tr.m * k, y = cy - Math.cos(tr.a) * tr.m * k;
    g.globalAlpha = 0.35 * (1 - age / 1500);
    g.fillStyle = tr.p ? '#ff3b30' : '#2f8cff'; g.beginPath(); g.arc(x, y, 3, 0, 7); g.fill();
  }
  g.globalAlpha = 1;
  // aktuella blippar
  if (f) {
    const items = f.d.filter(o => o.m != null).sort((a, b) => (a.c === 'person') - (b.c === 'person'));
    for (const o of items) {
      const p = o.c === 'person', col = p ? '#ff3b30' : '#2f8cff', m = Math.min(o.m, RANGE);
      const x = cx + Math.sin(o.a) * m * k, y = cy - Math.cos(o.a) * m * k;
      g.shadowColor = col; g.shadowBlur = 16; g.fillStyle = col;
      g.beginPath(); g.arc(x, y, p ? 8 : 6, 0, 7); g.fill(); g.shadowBlur = 0;
      g.strokeStyle = '#fff'; g.lineWidth = 1.5; g.stroke();
      const label = p ? fmtM(o.m) : sv(o.c);
      g.font = '700 15px "Barlow Condensed", "Arial Narrow", sans-serif'; g.textAlign = 'left';
      const tw = g.measureText(label).width;
      const lx = Math.min(x + 12, W - tw - 4);
      g.fillStyle = 'rgba(0,0,0,.6)'; g.fillRect(lx - 3, y - 12, tw + 6, 18);
      g.fillStyle = p ? '#ffd0cc' : '#cfe3ff'; g.fillText(label, lx, y + 2);
    }
  } else {
    g.font = '600 15px Barlow, sans-serif'; g.textAlign = 'center'; g.fillStyle = '#6f8290';
    g.fillText(S.live ? 'Väntar på data från kameran' : 'Ingen kamera kopplad', cx, cy - R * 0.8);
  }
  // trucken
  g.fillStyle = '#ffc928';
  g.fillRect(cx - 11, cy - 15, 4, 15); g.fillRect(cx + 7, cy - 15, 4, 15);
  g.fillRect(cx - 16, cy, 32, 7);
}

function initScreenControls() {
  $('sSound').addEventListener('click', () => {
    Snd.unlock(); S.sound = !S.sound;
    $('sSound').setAttribute('aria-pressed', String(S.sound));
    $('sSound').textContent = S.sound ? 'Ljud på' : 'Ljud av';
    if (S.sound) Snd.tone(880, 0.12, 0.08);
  });
  $('sCal').addEventListener('click', () => {
    if (!S.dc || !S.dc.open) return;
    try { S.dc.send({ k: 'cal-start' }); toast('Ställ en person 3 meter rakt framför kameran…', 5000); } catch (e) {}
  });
  const fs = $('sFull');
  if (!document.documentElement.requestFullscreen) fs.hidden = true;
  fs.addEventListener('click', () => {
    try {
      const p = document.fullscreenElement ? document.exitFullscreen() : document.documentElement.requestFullscreen();
      if (p && p.catch) p.catch(() => {});
    } catch (e) {}
  });
}

/* =====================================================================
   KAMERALÄGE (mobilen på gaffeln)
   ===================================================================== */
const C = { code: '', model: null, modelP: null, stream: null, facing: 'environment', run: false, busy: false, peer: null, call: null, dc: null, retryT: 0, sound: true, zone: makeZone(), z: 'clear', fps: 0, frames: 0, fpsAt: 0, fn: Number(store.get('fn', 0)) || 0.78, calib: null };

function startCam(code) {
  show('cam');
  C.code = code;
  $('cCode').textContent = code;
  C.modelP = (async () => {
    await load(LIB.tf, () => window.tf);
    await load(LIB.coco, () => window.cocoSsd);
    try { await window.tf.setBackend('webgl'); } catch (e) {}
    await window.tf.ready();
    const m = await window.cocoSsd.load({ base: 'lite_mobilenet_v2' });
    try { const z = window.tf.zeros([240, 320, 3], 'int32'); await m.detect(z); z.dispose(); } catch (e) {}
    return m;
  })();
  C.modelP.then(() => cState('AI-modellen är redo.')).catch(() => cState('Kunde inte ladda AI-modellen – kolla nätet och ladda om sidan.', true));
  const peerP = load(LIB.peer, () => window.Peer);
  peerP.catch(() => {});

  $('cGo').addEventListener('click', async () => {
    Snd.unlock();
    $('cGo').disabled = true; cState('Startar kameran…');
    let st;
    try { st = await getCam(C.facing); }
    catch (e) { $('cGo').disabled = false; cState(camErr(e), true); return; }
    setStream(st);
    try { await $('cVid').play(); } catch (e) {}
    await waitVideo($('cVid'));
    cState('Laddar AI-modellen…');
    try { C.model = await C.modelP; }
    catch (e) { $('cGo').disabled = false; cState('Kunde inte ladda AI-modellen – kolla nätet och ladda om sidan.', true); return; }
    $('cStart').hidden = true; $('cGo').disabled = false;
    wake();
    if (!C.run) { C.run = true; C.fpsAt = performance.now(); requestAnimationFrame(camLoop); }
    try { await peerP; } catch (e) { pill($('cConn'), 'err', 'Kopplingen laddades inte'); return; }
    if (!C.peer) connectScreen();
    else if (!swapTrack()) dial();
  });

  $('cSound').addEventListener('click', () => {
    Snd.unlock(); C.sound = !C.sound;
    $('cSound').setAttribute('aria-pressed', String(C.sound)); $('cSound').textContent = C.sound ? 'Ljud på' : 'Ljud av';
  });
  $('cCal').addEventListener('click', () => startCal());
  $('cFlip').addEventListener('click', async () => {
    const prev = C.facing, next = prev === 'environment' ? 'user' : 'environment';
    stopStream();
    try { setStream(await getCam(next)); C.facing = next; }
    catch (e) { try { setStream(await getCam(prev)); } catch (x) { cState(camErr(x), true); $('cStart').hidden = false; return; } }
    if (C.call && !swapTrack()) dial();
  });
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState !== 'visible' || !C.stream) return;
    wake();
    const tr = C.stream.getVideoTracks()[0];
    if (!tr || tr.readyState === 'ended') { $('cGo').textContent = 'Starta igen'; cState('Kameran stängdes när du lämnade sidan.'); $('cStart').hidden = false; }
  });
}

function cState(t, err) { const el = $('cState'); el.textContent = t; el.style.color = err ? '#ff8a80' : ''; }
function getCam(facing) {
  if (!window.isSecureContext || !navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) return Promise.reject({ name: 'Insecure' });
  return navigator.mediaDevices.getUserMedia({ audio: false, video: { facingMode: { ideal: facing }, width: { ideal: 1280 }, height: { ideal: 720 }, frameRate: { ideal: 30, max: 30 } } });
}
function camErr(e) {
  const n = e && e.name;
  if (n === 'Insecure') return 'Kameran kräver att sidan öppnas via https.';
  if (n === 'NotAllowedError' || n === 'SecurityError') return 'Kameran nekades. Tillåt kameran för sidan i webbläsarens inställningar och ladda om.';
  if (n === 'NotFoundError' || n === 'OverconstrainedError') return 'Hittar ingen kamera på enheten.';
  if (n === 'NotReadableError') return 'Kameran används av en annan app – stäng den och försök igen.';
  return 'Kameran startade inte' + (n ? ' (' + n + ')' : '') + '.';
}
function setStream(st) { C.stream = st; const v = $('cVid'); v.srcObject = st; v.muted = true; v.setAttribute('playsinline', ''); v.play().catch(() => {}); }
function stopStream() { if (C.stream) for (const t of C.stream.getTracks()) { try { t.stop(); } catch (e) {} } }
function waitVideo(v) { return new Promise(res => { if (v.readyState >= 2 && v.videoWidth) return res(); const done = () => res(); v.addEventListener('loadeddata', done, { once: true }); setTimeout(done, 4000); }); }

function swapTrack() {
  const pc = C.call && C.call.peerConnection, tr = C.stream && C.stream.getVideoTracks()[0];
  if (!pc || !tr) return false;
  const snd = pc.getSenders().find(s => s.track && s.track.kind === 'video') || pc.getSenders().find(s => !s.track);
  if (!snd) return false;
  snd.replaceTrack(tr).catch(() => dial());
  return true;
}

function connectScreen() {
  pill($('cConn'), 'wait', 'Söker skärmen…');
  const peer = C.peer = new window.Peer(undefined, peerOpts());
  peer.on('open', () => dial());
  peer.on('error', e => {
    if (e.type === 'peer-unavailable') pill($('cConn'), 'wait', 'Ingen skärm med kod ' + C.code + ' – försöker igen');
    else pill($('cConn'), 'err', errText(e));
    retry();
  });
  peer.on('disconnected', () => { setTimeout(() => { try { if (!peer.destroyed) peer.reconnect(); } catch (x) {} }, 1500); });
}
function retry() {
  clearTimeout(C.retryT);
  C.retryT = setTimeout(() => {
    if (!C.peer || C.peer.destroyed) return;
    if (C.peer.disconnected) { try { C.peer.reconnect(); } catch (e) {} }
    else dial();
  }, 3000);
}
function dial() {
  if (!C.peer || !C.peer.open || !C.stream) return;
  const id = PREFIX + C.code;
  try { if (C.call) C.call.close(); } catch (e) {}
  try { if (C.dc) C.dc.close(); } catch (e) {}
  const call = C.call = C.peer.call(id, C.stream);
  if (!call) { retry(); return; }
  call.on('close', () => { if (C.call === call) { pill($('cConn'), 'wait', 'Skärmen kopplade ner – försöker igen'); retry(); } });
  call.on('error', () => {});
  watchIce(call, msg => { pill($('cConn'), 'err', 'Videon når inte fram'); toast(msg, 6000); });
  const dc = C.dc = C.peer.connect(id, { reliable: false, serialization: 'json' });
  dc.on('open', () => { clearTimeout(C.retryT); pill($('cConn'), 'ok', 'Live till skärmen'); });
  dc.on('data', msg => {
    if (!msg || typeof msg !== 'object') return;
    if (msg.k === 'ping' && Number.isFinite(msg.t)) { try { dc.send({ k: 'pong', t: msg.t }); } catch (e) {} }
    else if (msg.k === 'cal-start') startCal();
  });
  dc.on('close', () => { if (C.dc === dc) C.dc = null; });
  dc.on('error', () => {});
}
function send(obj) { const dc = C.dc; if (dc && dc.open) { try { dc.send(obj); } catch (e) {} } }

function focalPx(vw, vh) { return C.fn * Math.max(vw, vh); }
function estimate(c, b, vw, vh, f) {
  const H = SIZE[c]; if (!H || b[3] < 2) return null;
  let m = H * f / b[3];
  if (c === 'person') {
    const cut = b[1] <= 3 || b[1] + b[3] >= vh - 3;
    if (cut) m = Math.min(m, 0.55 * f / Math.max(b[2], 2));
  }
  return Math.max(0.3, Math.min(m, 40));
}

async function camLoop() {
  if (!C.run) return;
  requestAnimationFrame(camLoop);
  const v = $('cVid');
  if (C.busy || v.readyState < 2 || !v.videoWidth || !C.model) return;
  C.busy = true;
  try { process(await C.model.detect(v, 15, 0.45)); } catch (e) {}
  C.busy = false;
}

function process(raw) {
  const v = $('cVid'), vw = v.videoWidth, vh = v.videoHeight, f = focalPx(vw, vh), now = performance.now();
  const dets = [];
  for (const o of raw) {
    if (o.score < (o.class === 'person' ? 0.5 : 0.55)) continue;
    const b = o.bbox, m = estimate(o.class, b, vw, vh, f);
    dets.push({ c: o.class, s: +o.score.toFixed(2), b: [b[0] / vw, b[1] / vh, b[2] / vw, b[3] / vh].map(n => +n.toFixed(4)), m: m == null ? null : +m.toFixed(2), a: +Math.atan2(b[0] + b[2] / 2 - vw / 2, f).toFixed(3) });
  }
  if (C.calib && C.calib.phase === 'measure') {
    const ps = raw.filter(o => o.class === 'person' && o.score >= 0.6);
    if (ps.length === 1) { const b = ps[0].bbox; if (b[1] > 3 && b[1] + b[3] < vh - 3) C.calib.samples.push(3 * b[3] / 1.75 / Math.max(vw, vh)); }
  }
  C.frames++;
  if (now - C.fpsAt >= 1000) { C.fps = C.frames * 1000 / (now - C.fpsAt); C.frames = 0; C.fpsAt = now; $('cFps').textContent = 'AI ' + Math.round(C.fps) + ' fps'; }
  drawBoxes($('cBox'), v, dets, 'cover');
  const r = C.zone(nearestPerson(dets), now, C.sound);
  if (r.z !== C.z) { C.z = r.z; $('cam').dataset.z = r.z; }
  $('cMsg').textContent = r.z === 'stop' ? 'STOPP – människa ≈ ' + fmtM(r.d) : r.z === 'warn' ? 'Människa ≈ ' + fmtM(r.d) : r.z === 'seen' ? 'Människa ≈ ' + fmtM(r.d) : 'Fritt fram';
  const np = dets.filter(o => o.c === 'person').length, nt = dets.length - np;
  $('cSub').textContent = (np ? np + (np === 1 ? ' människa' : ' människor') : 'Inga människor') + ' · ' + nt + ' föremål i bild';
  send({ k: 'det', fov: 2 * Math.atan(vw / 2 / f), fps: Math.round(C.fps), d: dets });
}

function calUI(on, text, n) { $('cal').hidden = !on; if (text != null) $('calT').textContent = text; $('calN').textContent = n || ''; }
function startCal() {
  if (C.calib || !C.run) { if (!C.run) toast('Starta kameran först'); return; }
  C.calib = { phase: 'count', samples: [] };
  send({ k: 'cal', msg: 'Kalibrerar – ställ en person 3 meter rakt framför kameran' });
  calUI(true, 'Ställ en person 3 meter rakt framför kameran, hela kroppen i bild', '3');
  let n = 3;
  const tick = () => {
    n--;
    if (n > 0) { calUI(true, null, String(n)); Snd.tone(660, 0.1, 0.06); setTimeout(tick, 1000); }
    else { C.calib.phase = 'measure'; calUI(true, 'Mäter… stå still', ''); setTimeout(finishCal, 1600); }
  };
  setTimeout(tick, 1000);
}
function finishCal() {
  const s = C.calib.samples.sort((a, b) => a - b);
  let msg;
  if (s.length >= 5) {
    const med = s[s.length >> 1];
    if (med > 0.3 && med < 3) { C.fn = med; store.set('fn', med); msg = 'Kalibrerat! Avstånden räknas nu utifrån den personen.'; Snd.tone(990, 0.15, 0.12); }
    else msg = 'Konstigt mätvärde – försök igen.';
  } else msg = 'Såg inte exakt en hel person – försök igen.';
  C.calib = null;
  calUI(true, msg, '');
  send({ k: 'cal', msg });
  setTimeout(() => calUI(false), 2400);
}

/* =====================================================================
   KODINMATNING
   ===================================================================== */
function startJoin() {
  show('join');
  $('jForm').addEventListener('submit', e => {
    e.preventDefault();
    const c = $('jCode').value.trim().toUpperCase().replace(/[^A-Z0-9]/g, '');
    if (!/^[A-HJ-NP-Z2-9]{4}$/.test(c)) { $('jErr').textContent = 'Koden är fyra tecken, till exempel K7P2.'; return; }
    location.href = '?cam=' + c + EXTRA;
  });
  $('jCode').focus();
}

/* ---------- Start ---------- */
const camCode = (Q.get('cam') || '').toUpperCase();
if (Q.has('join')) startJoin();
else if (/^[A-HJ-NP-Z2-9]{4}$/.test(camCode)) startCam(camCode);
else { initScreenControls(); startScreen(); }

})();
