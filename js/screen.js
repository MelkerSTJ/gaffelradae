/* Gaffelradar v2 — skärmläge (truckdatorn) */
(() => {
'use strict';
const { $, LIB, GROUP, store, fmtM, fmtS, clamp, load, EXTRA, peerOpts, errText, pill, toast, show, wake, watchIce, Snd, Voice, numSv, Render } = window.GR;
const DELAY = 150, RANGES = [10, 15, 25];

const S = {
  peer: null, call: null, dc: null, code: null, idTries: 0, live: false, lastData: 0, discT: 0, pingT: 0, lag: null,
  buf: [], cur: null, stale: true, view: store.get('view', 'split'), autoCam: false, clearAt: 0,
  sound: false, voice: false, z: 'clear', beepAt: 0, voiceAt: 0,
  zoom: { z: 1, hw: false, min: 1, max: 4 }, range: store.get('range', 15), fov: 1.1,
  trails: new Map(), log: store.get('log', []), ev: null, peekT: 0, locT: 0, ai: 'fast', ep: '', fill: store.get('fill', 'contain'), noData: false, mask: null, demo: false
};

function newCode() { let c = ''; const a = new Uint32Array(4); crypto.getRandomValues(a); for (const n of a) c += GR.ALPH[n % GR.ALPH.length]; return c; }

async function startScreen() {
  show('screen');
  Voice.init();
  initControls();
  setView(S.view, true);
  renderLog();
  let code = store.get('code', '');
  if (!/^[A-HJ-NP-Z2-9]{4}$/.test(code)) { code = newCode(); store.set('code', code); }
  S.code = code;
  renderPair(code);
  $('joinLink').href = '?join' + EXTRA;
  await load(LIB.qr, () => window.qrcode).catch(() => {});
  renderPair(code);
  requestAnimationFrame(loop);
  try { await load(LIB.peer, () => window.Peer); }
  catch (e) { $('pairState').textContent = 'Kunde inte ladda kopplingen – kolla nätet och ladda om.'; pill($('sConn'), 'err', 'Ingen koppling'); return; }
  openPeer();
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
  const peer = S.peer = new window.Peer(GR.PREFIX + S.code, peerOpts());
  pill($('sConn'), 'wait', 'Ansluter…');
  peer.on('open', () => { S.idTries = 0; $('pairState').textContent = 'Redo – väntar på mobilen.'; if (!S.live) pill($('sConn'), 'wait', 'Väntar på kameran'); });
  peer.on('error', e => {
    if (e.type === 'unavailable-id') {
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
      if (st === 'connected' || st === 'completed') { if (S.live) pill($('sConn'), 'ok', 'Kamera live'); }
      else if (st === 'disconnected') { pill($('sConn'), 'wait', 'Återansluter…'); S.discT = setTimeout(drop, 15000); }
      else if (st === 'closed' || st === 'failed') drop();
    });
  });
  peer.on('connection', dc => {
    if (S.dc && S.dc !== dc) { try { S.dc.close(); } catch (x) {} }
    S.dc = dc;
    dc.on('data', onData);
    dc.on('open', () => { setDcButtons(true); clearInterval(S.pingT); S.pingT = setInterval(() => send({ k: 'ping', t: performance.now() }), 2000); });
    dc.on('close', () => { if (S.dc === dc) { S.dc = null; setDcButtons(false); clearInterval(S.pingT); } });
    dc.on('error', () => {});
  });
}
function send(o) { const dc = S.dc; if (dc && dc.open) { try { dc.send(o); } catch (e) {} } }
function setDcButtons(on) { for (const id of ['sCal', 'sPal']) $(id).disabled = !on; }

function setLive(on) {
  S.live = on; clearTimeout(S.discT);
  $('pair').hidden = on;
  if (on) { S.lastData = performance.now(); pill($('sConn'), 'ok', 'Kamera live'); toast('Kameran är kopplad'); wake(); }
  else { pill($('sConn'), 'wait', 'Väntar på kameran'); S.demo = false; $('screen').classList.remove('isdemo'); $('sVid').srcObject = null; S.buf = []; $('sFps').textContent = '– bilder/s'; $('sLag').textContent = 'Länk – ms'; S.lag = null; S.trails.clear(); }
}

/* ---------- Data från mobilen ---------- */
const num = v => Number.isFinite(v) ? v : null;
function onData(msg) {
  if (!msg || typeof msg !== 'object') return;
  if (msg.k === 'det' && Array.isArray(msg.tr) && msg.cam) {
    const c = msg.cam;
    const cam = { fn: num(c.fn) || 0.78, vw: num(c.vw) || 1280, vh: num(c.vh) || 720, h: num(c.h) || 0.5, pitch: num(c.pitch) || 0, has: !!c.has, zoom: num(c.zoom) || 1, hw: !!c.hw, corridor: num(c.corridor) || 1.8 };
    if (!!c.demo !== S.demo) { S.demo = !!c.demo; $('screen').classList.toggle('isdemo', S.demo); }
    const tr = [];
    for (const t of msg.tr.slice(0, 40)) {
      if (!t || !GROUP[t.g] || !Array.isArray(t.b) || t.b.length !== 4) continue;
      const b = t.b.map(Number); if (!b.every(Number.isFinite)) continue;
      tr.push({ id: Number(t.id) || 0, g: t.g, s: num(t.s) || 0, b, d: num(t.d), L: num(t.L) || 0, vd: num(t.vd), vL: num(t.vL), ttc: num(t.ttc), p: !!t.p });
    }
    const a = msg.al || {};
    const al = { z: ['stop', 'warn', 'seen', 'clear'].includes(a.z) ? a.z : 'clear', why: String(a.why || ''), g: GROUP[a.g] ? a.g : null, d: num(a.d), ttc: num(a.ttc), side: typeof a.side === 'string' ? a.side.slice(0, 20) : '', id: num(a.id) };
    let pal = null;
    if (msg.pal && Array.isArray(msg.pal.b) && msg.pal.b.every(Number.isFinite)) pal = { D: num(msg.pal.D), lat: num(msg.pal.lat) || 0, vert: num(msg.pal.vert), ok: !!msg.pal.ok, b: msg.pal.b.map(Number) };
    S.lastData = performance.now();
    S.buf.push({ at: S.lastData, cam, tr, al, pal, nearP: num(msg.nearP) });
    if (S.buf.length > 60) S.buf.shift();
    if (Number.isFinite(msg.fps)) $('sFps').textContent = Math.round(msg.fps) + ' bilder/s' + (Number.isFinite(msg.ms) ? ' · ' + Math.round(msg.ms) + ' ms' : '');
  } else if (msg.k === 'ai' && typeof msg.v === 'string') {
    S.ai = msg.v === 'exact' ? 'exact' : 'fast'; S.ep = msg.ep === 'webgpu' ? 'webgpu' : 'wasm';
    $('sAi').textContent = 'AI ' + (S.ai === 'exact' ? 'noggrann' : 'snabb') + (S.ep === 'wasm' ? ' (cpu)' : ' (gpu)');
  } else if (msg.k === 'mask' && typeof msg.m === 'string') {
    S.mask = GR.Mask.dec(msg.m);
  } else if (msg.k === 'pong' && Number.isFinite(msg.t)) {
    const l = (performance.now() - msg.t) / 2;
    S.lag = S.lag == null ? l : S.lag * 0.7 + l * 0.3;
    $('sLag').textContent = 'Länk ' + Math.round(S.lag) + ' ms';
  } else if (msg.k === 'cal' && typeof msg.msg === 'string') {
    toast(msg.msg.slice(0, 160), 4500);
  } else if (msg.k === 'zoom' && Number.isFinite(msg.z)) {
    S.zoom = { z: msg.z, hw: !!msg.hw, min: num(msg.min) || 1, max: num(msg.max) || 4 };
    $('sVid').style.transform = S.zoom.hw || S.zoom.z === 1 ? '' : 'scale(' + S.zoom.z + ')';
    $('sZoom').textContent = 'Zoom ' + S.zoom.z.toFixed(1).replace('.', ',') + '× ' + (S.zoom.hw ? 'kamera' : 'digital');
  } else if (msg.k === 'code' && typeof msg.text === 'string') {
    const kind = msg.kind === 'loc' ? 'loc' : msg.kind === 'sscc' ? 'sscc' : 'code';
    const t = msg.text.slice(0, 60);
    const el = $('sLoc');
    el.textContent = kind === 'loc' ? 'Gafflarna vid ' + t : kind === 'sscc' ? 'Pall-ID ' + t : 'Streckkod ' + t;
    el.className = 'loc ' + kind; el.hidden = false;
    clearTimeout(S.locT); S.locT = setTimeout(() => { el.hidden = true; }, 9000);
    if (kind === 'loc') { $('sLastLoc').textContent = t; Voice.say('Plats ' + t.replace(/\./g, ' '), true); }
    if (S.sound) Snd.tone(1320, 0.08, 0.05, 'sine');
  }
}

/* ---------- Ritloop ---------- */
function loop() {
  requestAnimationFrame(loop);
  const now = performance.now();
  const noData = S.live && now - S.lastData > 3000;
  if (noData !== S.noData) { S.noData = noData; if (noData) pill($('sConn'), 'wait', 'Video ok – väntar på AI-data'); else if (S.live) pill($('sConn'), 'ok', 'Kamera live'); }
  let f = null;
  for (let i = S.buf.length - 1; i >= 0; i--) if (S.buf[i].at <= now - DELAY) { f = S.buf[i]; break; }
  if (!f && S.buf.length) f = S.buf[0];
  const stale = !f || now - f.at > 1500 + DELAY;
  const fr = stale ? null : f;
  if (f !== S.cur || stale !== S.stale) { S.cur = f; S.stale = stale; if (fr) pushTrails(fr, now); renderList(fr); }
  const v = $('sVid');
  if (S.view === 'radar') {
    drawRadar($('sRadar'), fr, now, { big: true });
    Render.drawScene($('sBox'), v, fr, { fit: 'contain', floor: false, pallet: false, mask: S.mask });
  } else {
    const M = Render.drawScene($('sBox'), v, fr, { fit: S.view === 'cam' ? S.fill : 'contain', floor: true, big: S.view === 'cam', mask: S.mask });
    if (S.view === 'cam') { const wide = fitMini(M); drawRadar($('sMini'), fr, now, { mini: !wide }); }
    else drawRadar($('sRadar'), fr, now, {});
  }
  alarm(fr ? fr.al : { z: 'clear' }, fr, now);
  $('sNear').textContent = fr && fr.nearP != null ? '≈ ' + fmtM(fr.nearP) : '–';
}

// Stående film på liggande skärm: radarn fyller den tomma ytan bredvid bilden.
function fitMini(M) {
  const el = $('sMini'), box = $('sBox'), W = box.clientWidth, H = box.clientHeight;
  const side = M && M.ox > W * 0.2 ? Math.floor(M.ox - 28) : 0;
  const key = side ? side + 'x' + H : '';
  if (key !== S.miniKey) {
    S.miniKey = key;
    if (side) { el.style.width = side + 'px'; el.style.height = Math.min(H - 28, Math.round(side * 1.1)) + 'px'; el.style.border = '0'; el.style.background = 'transparent'; }
    else { el.style.width = el.style.height = el.style.border = el.style.background = ''; }
  }
  return !!side;
}

function alarm(al, fr, now) {
  const z = al.z === 'seen' ? 'clear' : al.z;
  const scr = $('screen');
  if (scr.dataset.z !== al.z) scr.dataset.z = al.z;
  $('near').className = 'near' + (al.z === 'stop' ? ' stop' : al.z === 'warn' ? ' warn' : '');
  const box = $('sAlert');
  const what = al.g ? GROUP[al.g].sv : '';
  if (z === 'stop' || z === 'warn') {
    box.hidden = false; box.className = 'alert' + (z === 'warn' ? ' warn' : '');
    $('sAlertT').textContent = z === 'stop' ? 'STOPP' : 'Varning';
    let sub = what + ' ' + (al.side || '') + ' ' + (al.d != null ? '≈ ' + fmtM(al.d) : '');
    if (al.ttc != null && al.ttc < 4) sub += ' – kollision om ' + fmtS(al.ttc);
    $('sAlertS').textContent = sub.replace(/\s+/g, ' ').trim();
    $('sStatus').textContent = z === 'stop' ? 'STOPP' : 'Varning';
  } else {
    box.hidden = true;
    $('sStatus').textContent = !S.live ? 'Ingen kamera' : fr && fr.pal ? (fr.pal.ok ? 'Rakt in ✓' : 'Pallassistent') : 'Fritt fram';
  }
  $('sStatus').className = 'status ' + z;
  // ljud
  if (S.sound) {
    if (z === 'stop' && now - S.beepAt > 360) { Snd.tone(1150, 0.22, 0.12); S.beepAt = now; }
    else if (z === 'warn' && S.z === 'clear') { Snd.tone(740, 0.16, 0.09); setTimeout(() => Snd.tone(990, 0.16, 0.09), 130); }
  }
  // röst
  if (z !== 'clear' && (z !== S.z || (z === 'stop' && now - S.voiceAt > 4500))) {
    const dd = al.d != null ? (al.d < 10.5 ? numSv(Math.max(1, Math.round(al.d))) : String(Math.round(al.d))) + ' meter' : '';
    const say = z === 'stop' ? 'Stopp! ' + what + ', ' + dd : what + ' ' + (al.side || '') + ', ' + dd;
    Voice.say(say, true); S.voiceAt = now;
  }
  // händelselogg
  if (z === 'stop' && S.z !== 'stop') {
    S.ev = { t: Date.now(), g: al.g, d: al.d, side: al.side, why: al.why };
    S.log.unshift(S.ev); S.log = S.log.slice(0, 200); store.set('log', S.log); renderLog();
  } else if (z === 'stop' && S.ev && al.d != null && (S.ev.d == null || al.d < S.ev.d)) { S.ev.d = al.d; store.set('log', S.log); renderLog(); }
  if (z !== 'stop') S.ev = null;
  // hoppa till kameran vid larm från radarvyn
  if (z === 'stop' && S.view === 'radar') { S.autoCam = true; setView('cam'); }
  if (S.autoCam && z === 'clear') { if (!S.clearAt) S.clearAt = now; else if (now - S.clearAt > 4000) { S.autoCam = false; S.clearAt = 0; setView('radar'); } }
  else S.clearAt = 0;
  S.z = z;
}

function pushTrails(fr, now) {
  for (const t of fr.tr) {
    if (t.d == null) continue;
    let a = S.trails.get(t.id); if (!a) { a = []; S.trails.set(t.id, a); }
    a.push({ L: t.L, D: t.d, at: now, g: t.g });
    while (a.length && now - a[0].at > 2500) a.shift();
  }
  for (const [id, a] of S.trails) if (!a.length || now - a[a.length - 1].at > 2500) S.trails.delete(id);
}

function renderList(fr) {
  const ol = $('sList'); ol.textContent = '';
  const items = fr ? fr.tr.slice().sort((a, b) => (a.d == null) - (b.d == null) || (a.d || 0) - (b.d || 0)).slice(0, 8) : [];
  if (!items.length) {
    const li = document.createElement('li'); li.className = 'none';
    li.textContent = S.live ? (fr ? 'Inget i bild' : 'Väntar på data från kameran') : 'Ingen kamera kopplad';
    ol.appendChild(li); return;
  }
  for (const t of items) {
    const li = document.createElement('li'); li.style.borderLeftColor = GROUP[t.g].col;
    const a = document.createElement('span');
    let mv = '';
    if (t.vd != null && t.vd < -0.3) mv = ' · närmar sig ' + (-t.vd).toFixed(1).replace('.', ',') + ' m/s';
    else if (t.vd != null && t.vd > 0.3) mv = ' · på väg bort';
    a.textContent = GROUP[t.g].sv + mv;
    const b = document.createElement('span'); b.textContent = (t.ttc != null && t.ttc < 5 ? fmtS(t.ttc) + ' · ' : '') + (t.d == null ? '–' : '≈ ' + fmtM(t.d));
    li.append(a, b); ol.appendChild(li);
  }
}

/* ---------- Radar sedd uppifrån ---------- */
function drawRadar(cv, fr, now, opt) {
  const { g, W, H } = Render.fitCanvas(cv);
  if (!W || !H) return;
  const mini = !!opt.mini, big = !!opt.big;
  const range = mini ? 10 : S.range;
  g.fillStyle = mini ? 'rgba(4,8,11,.82)' : '#04080b'; g.fillRect(0, 0, W, H);
  if (fr) {
    const c = fr.cam, f = c.fn * Math.max(c.vw, c.vh) * (c.hw ? c.zoom : 1);
    let fov = 2 * Math.atan(c.vw / 2 / f); if (!c.hw && c.zoom > 1) fov = 2 * Math.atan(Math.tan(fov / 2) / c.zoom);
    S.fov = clamp(fov, 0.3, 2.4);
  }
  const fov = S.fov, up = -Math.PI / 2, a0 = up - fov / 2, a1 = up + fov / 2;
  const pad = mini ? 18 : 34, cx = W / 2, cy = H - (mini ? 16 : 34);
  const R = Math.max(40, Math.min((W - pad * 2) / (2 * Math.max(Math.sin(fov / 2), 0.45)), H - pad - (mini ? 16 : 34))), k = R / range;
  // bakgrund: halvcirkel + rutnät
  g.beginPath(); g.moveTo(cx, cy); g.arc(cx, cy, R, Math.PI, 2 * Math.PI); g.closePath(); g.fillStyle = '#07111a'; g.fill();
  const band = (r0, r1, col) => { g.beginPath(); g.arc(cx, cy, Math.min(r1, range) * k, a0, a1); g.arc(cx, cy, Math.min(r0, range) * k, a1, a0, true); g.closePath(); g.fillStyle = col; g.fill(); };
  band(6, range, 'rgba(57,229,140,.07)'); band(3, 6, 'rgba(255,201,40,.12)'); band(0, 3, 'rgba(255,59,48,.2)');
  const step = range <= 10 ? 2 : 5;
  g.font = (mini ? '600 11px' : '600 13px') + ' Barlow, sans-serif'; g.textAlign = 'right';
  for (let r = step; r <= range; r += step) {
    g.beginPath(); g.arc(cx, cy, r * k, Math.PI, 2 * Math.PI); g.strokeStyle = 'rgba(120,200,170,.18)'; g.lineWidth = 1; g.stroke();
    if (!mini || r === range) { g.fillStyle = '#7d909d'; g.fillText(r + ' m', Math.max(cx + Math.cos(a0) * r * k - 6, 30), cy + Math.sin(a0) * r * k + 4); }
  }
  g.textAlign = 'left';
  // körfält framför gafflarna
  const W2 = fr ? fr.cam.corridor / 2 : 0.9;
  g.setLineDash([6, 6]); g.strokeStyle = S.z === 'stop' ? 'rgba(255,59,48,.9)' : 'rgba(255,201,40,.45)'; g.lineWidth = mini ? 1 : 1.5;
  for (const s of [-1, 1]) { g.beginPath(); g.moveTo(cx + s * W2 * k, cy); g.lineTo(cx + s * W2 * k, cy - R * 0.98); g.stroke(); }
  g.setLineDash([]);
  if (S.z === 'stop') { g.fillStyle = 'rgba(255,59,48,' + (0.12 + 0.1 * Math.sin(now / 90)) + ')'; g.fillRect(cx - W2 * k, cy - Math.min(4, range) * k, W2 * 2 * k, Math.min(4, range) * k); }
  // synfält
  g.strokeStyle = 'rgba(150,220,190,.38)'; g.lineWidth = 1.2;
  for (const a of [a0, a1]) { g.beginPath(); g.moveTo(cx, cy); g.lineTo(cx + Math.cos(a) * R, cy + Math.sin(a) * R); g.stroke(); }
  // svep
  const t = now / 1000, sw = up + Math.sin(t * 1.7) * fov / 2, dir = Math.cos(t * 1.7) >= 0 ? 1 : -1;
  for (let i = 0; i < 18; i++) {
    const a = sw - dir * i * 0.016; if (a < a0 || a > a1) continue;
    g.beginPath(); g.moveTo(cx, cy); g.lineTo(cx + Math.cos(a) * R, cy + Math.sin(a) * R);
    g.strokeStyle = 'rgba(57,229,140,' + (0.5 * (1 - i / 18)).toFixed(3) + ')'; g.lineWidth = i ? 2 : 2.5; g.stroke();
  }
  const P = (L, D) => ({ x: cx + L * k, y: cy - Math.min(D, range * 1.02) * k });
  // spår
  for (const [, a] of S.trails) {
    if (a.length < 2) continue;
    g.strokeStyle = GROUP[a[0].g].col; g.lineWidth = mini ? 1.5 : 2.5;
    for (let i = 1; i < a.length; i++) {
      const p0 = P(a[i - 1].L, a[i - 1].D), p1 = P(a[i].L, a[i].D);
      g.globalAlpha = 0.5 * (1 - (now - a[i].at) / 2500);
      g.beginPath(); g.moveTo(p0.x, p0.y); g.lineTo(p1.x, p1.y); g.stroke();
    }
  }
  g.globalAlpha = 1;
  // objekt
  if (fr) {
    const items = fr.tr.filter(o => o.d != null).sort((a, b) => (a.g === 'person') - (b.g === 'person'));
    for (const o of items) {
      const gp = GROUP[o.g], col = gp.col, p = P(o.L, o.d), person = o.g === 'person';
      const hot = fr.al && fr.al.id === o.id && fr.al.z !== 'clear';
      // hastighetspil (1 sekund framåt)
      if (o.vd != null && (Math.abs(o.vd) > 0.25 || Math.abs(o.vL || 0) > 0.25)) {
        const q = P(o.L + (o.vL || 0), o.d + o.vd);
        g.strokeStyle = col; g.lineWidth = 2; g.beginPath(); g.moveTo(p.x, p.y); g.lineTo(q.x, q.y); g.stroke();
        const ang = Math.atan2(q.y - p.y, q.x - p.x);
        g.beginPath(); g.moveTo(q.x, q.y); g.lineTo(q.x - 9 * Math.cos(ang - 0.45), q.y - 9 * Math.sin(ang - 0.45)); g.lineTo(q.x - 9 * Math.cos(ang + 0.45), q.y - 9 * Math.sin(ang + 0.45)); g.closePath(); g.fillStyle = col; g.fill();
      }
      g.shadowColor = col; g.shadowBlur = hot ? 26 : 14; g.fillStyle = col;
      const sz = (person ? 8 : o.g === 'truck' ? 9 : 6) * (mini ? 0.75 : big ? 1.3 : 1);
      if (o.g === 'truck') { g.fillRect(p.x - sz, p.y - sz * 0.8, sz * 2, sz * 1.6); }
      else if (o.g === 'person') { g.beginPath(); g.arc(p.x, p.y, sz, 0, 7); g.fill(); }
      else { g.save(); g.translate(p.x, p.y); g.rotate(Math.PI / 4); g.fillRect(-sz * 0.8, -sz * 0.8, sz * 1.6, sz * 1.6); g.restore(); }
      g.shadowBlur = 0;
      if (hot) { g.strokeStyle = col; g.lineWidth = 2; g.beginPath(); g.arc(p.x, p.y, sz + 8 + 4 * Math.sin(now / 120), 0, 7); g.stroke(); }
      if (!mini || person) {
        let txt = person ? fmtM(o.d) : gp.sv + (big ? ' ' + fmtM(o.d) : '');
        if (big && person) txt = 'Människa ' + fmtM(o.d);
        if (o.ttc != null && o.ttc < 4 && (person || o.g === 'truck')) txt += ' · ' + fmtS(o.ttc);
        g.font = '700 ' + (mini ? 12 : big ? 18 : 15) + 'px "Barlow Condensed","Arial Narrow",sans-serif';
        const tw = g.measureText(txt).width, lx = Math.min(p.x + sz + 6, W - tw - 6);
        g.fillStyle = 'rgba(0,0,0,.65)'; g.fillRect(lx - 3, p.y - 12, tw + 6, 19);
        g.fillStyle = person ? '#ffd0cc' : '#e7f0f7'; g.fillText(txt, lx, p.y + 3);
      }
    }
    if (fr.pal) { const p = P(fr.pal.lat || 0, fr.pal.D || 0); g.strokeStyle = fr.pal.ok ? '#39e58c' : '#ffc928'; g.lineWidth = 2; g.setLineDash([4, 4]); g.strokeRect(p.x - 0.4 * k, p.y - 6, 0.8 * k, 12); g.setLineDash([]); }
  } else if (!mini) {
    g.font = '600 15px Barlow, sans-serif'; g.textAlign = 'center'; g.fillStyle = '#6f8290';
    g.fillText(S.live ? 'Väntar på data från kameran' : 'Ingen kamera kopplad', cx, cy - R * 0.8); g.textAlign = 'left';
  }
  // trucken
  const s = mini ? 0.7 : big ? 1.3 : 1;
  g.fillStyle = '#ffc928';
  g.fillRect(cx - 11 * s, cy - 16 * s, 4 * s, 16 * s); g.fillRect(cx + 7 * s, cy - 16 * s, 4 * s, 16 * s); g.fillRect(cx - 16 * s, cy, 32 * s, 8 * s);
  if (big) { g.font = '600 13px Barlow, sans-serif'; g.fillStyle = '#7d909d'; g.fillText('Räckvidd ' + range + ' m (R)', 14, H - 12); }
}

/* ---------- Vyer, tangenter, zoom ---------- */
function setView(v, init) {
  if (!['cam', 'radar', 'split'].includes(v)) v = 'split';
  S.view = v; if (!S.autoCam) store.set('view', v);
  $('screen').dataset.view = v;
  $('sVid').style.objectFit = v === 'cam' ? S.fill : 'contain';
  for (const [id, name] of [['vCam', 'cam'], ['vRadar', 'radar'], ['vSplit', 'split']]) $(id).setAttribute('aria-pressed', String(name === v));
  if (!init) peek();
}
function peek() { const s = $('screen'); s.classList.add('peek'); clearTimeout(S.peekT); S.peekT = setTimeout(() => s.classList.remove('peek'), 3200); }
function zoomBy(fac) {
  if (!S.dc) { toast('Ingen kamera kopplad'); return; }
  const z = fac === 0 ? 1 : clamp(Math.round(S.zoom.z * fac * 100) / 100, S.zoom.min || 1, S.zoom.max || 4);
  send({ k: 'zoom', z }); peek();
  $('sZoom').textContent = 'Zoom ' + z.toFixed(1).replace('.', ',') + '×';
}
function toggleSound() { Snd.unlock(); S.sound = !S.sound; $('sSound').setAttribute('aria-pressed', String(S.sound)); $('sSound').textContent = S.sound ? 'Ljud på' : 'Ljud av'; if (S.sound) Snd.tone(880, 0.12, 0.08); }
function toggleVoice() { Voice.on = !Voice.on; S.voice = Voice.on; $('sVoice').setAttribute('aria-pressed', String(Voice.on)); $('sVoice').textContent = Voice.on ? 'Röst på' : 'Röst av'; if (Voice.on) Voice.say('Rösten är på', true); }
function fullscreen() { try { const p = document.fullscreenElement ? document.exitFullscreen() : document.documentElement.requestFullscreen(); if (p && p.catch) p.catch(() => {}); } catch (e) {} }
function renderLog() {
  const ol = $('sLogList'); ol.textContent = '';
  $('sLog').textContent = 'Logg' + (S.log.length ? ' (' + S.log.length + ')' : '');
  if (!S.log.length) { const li = document.createElement('li'); li.className = 'none'; li.textContent = 'Inga nära-ögat-händelser ännu.'; ol.appendChild(li); return; }
  for (const e of S.log.slice(0, 60)) {
    const li = document.createElement('li');
    const d = new Date(e.t);
    const a = document.createElement('span'); a.textContent = d.toLocaleDateString('sv-SE', { day: 'numeric', month: 'short' }) + ' ' + d.toLocaleTimeString('sv-SE', { hour: '2-digit', minute: '2-digit', second: '2-digit' });
    const b = document.createElement('span'); b.textContent = ((GROUP[e.g] || {}).sv || 'Okänt') + ' ' + (e.side || '') + (e.why === 'ttc' ? ' (kollisionskurs)' : '');
    const c = document.createElement('span'); c.textContent = 'närmast ' + fmtM(e.d);
    li.append(a, b, c); ol.appendChild(li);
  }
}

function initControls() {
  $('vCam').addEventListener('click', () => { S.autoCam = false; setView('cam'); });
  $('vRadar').addEventListener('click', () => { S.autoCam = false; setView('radar'); });
  $('vSplit').addEventListener('click', () => { S.autoCam = false; setView('split'); });
  $('sSound').addEventListener('click', toggleSound);
  $('sVoice').addEventListener('click', toggleVoice);
  $('sCal').addEventListener('click', () => { send({ k: 'cal-start' }); toast('Ställ en person 3 meter rakt framför kameran…', 5000); });
  $('sPal').addEventListener('click', () => { send({ k: 'pal-zero' }); });
  $('sLog').addEventListener('click', () => { $('sLogBox').hidden = !$('sLogBox').hidden; });
  $('sLogClose').addEventListener('click', () => { $('sLogBox').hidden = true; });
  $('sLogClear').addEventListener('click', () => { S.log = []; store.set('log', []); renderLog(); });
  $('sHelp').addEventListener('click', () => { $('sHelpBox').hidden = !$('sHelpBox').hidden; });
  $('sHelpClose').addEventListener('click', () => { $('sHelpBox').hidden = true; });
  $('sFull').addEventListener('click', fullscreen);
  $('sAi').addEventListener('click', () => {
    if (!S.dc) { toast('Ingen kamera kopplad'); return; }
    const v = S.ai === 'exact' ? 'fast' : 'exact'; send({ k: 'ai', v }); toast('Byter till ' + (v === 'exact' ? 'noggrann' : 'snabb') + ' AI…', 2500);
  });
  if (!document.documentElement.requestFullscreen) $('sFull').hidden = true;
  $('zIn').addEventListener('click', () => zoomBy(1.25));
  $('zOut').addEventListener('click', () => zoomBy(0.8));
  setDcButtons(false);
  document.addEventListener('mousemove', peek, { passive: true });
  document.addEventListener('pointerdown', () => { if (!Snd.ctx) Snd.unlock(); peek(); }, { passive: true });
  $('view').addEventListener('wheel', e => { e.preventDefault(); zoomBy(e.deltaY < 0 ? 1.12 : 1 / 1.12); }, { passive: false });
  document.addEventListener('keydown', e => {
    if (e.target && /input|textarea|select/i.test(e.target.tagName)) return;
    if (e.ctrlKey || e.metaKey || e.altKey) return;
    const k = e.key;
    if (k === '1') { S.autoCam = false; setView('cam'); }
    else if (k === '2') { S.autoCam = false; setView('radar'); }
    else if (k === '3') { S.autoCam = false; setView('split'); }
    else if (k === '+' || k === '=' || k === 'Add') zoomBy(1.25);
    else if (k === '-' || k === '_' || k === 'Subtract') zoomBy(0.8);
    else if (k === '0') zoomBy(0);
    else if (k === 'f' || k === 'F') fullscreen();
    else if (k === 'm' || k === 'M') toggleSound();
    else if (k === 'v' || k === 'V') toggleVoice();
    else if (k === 'k' || k === 'K') $('sCal').click();
    else if (k === 'p' || k === 'P') $('sPal').click();
    else if (k === 'l' || k === 'L') $('sLog').click();
    else if (k === 'c' || k === 'C') { S.fill = S.fill === 'cover' ? 'contain' : 'cover'; store.set('fill', S.fill); setView(S.view); toast(S.fill === 'cover' ? 'Bilden fyller skärmen' : 'Hela bilden visas', 1500); }
    else if (k === 'a' || k === 'A') $('sAi').click();
    else if (k === 'r' || k === 'R') { S.range = RANGES[(RANGES.indexOf(S.range) + 1) % RANGES.length]; store.set('range', S.range); toast('Radarräckvidd ' + S.range + ' m', 1500); }
    else if (k === 'h' || k === 'H' || k === '?') $('sHelp').click();
    else if (k === 'Escape') { $('sHelpBox').hidden = true; $('sLogBox').hidden = true; }
    else return;
    e.preventDefault();
  });
}

window.GR.startScreen = startScreen;
})();
