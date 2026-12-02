/* Gaffelradar v2 — kameraläge (mobilen på gaffeln) */
(() => {
'use strict';
const { $, LIB, GROUP, store, fmtM, clamp, load, peerOpts, errText, pill, toast, show, wake, watchIce, Snd, Geo, Tracker, analyse, palletAssist, Render } = window.GR;

const C = window.GR._C = {
  code: '', det: null, detP: null, tracker: new Tracker(), stream: null, facing: 'environment', run: false, busy: false,
  peer: null, call: null, dc: null, retryT: 0, sound: true,
  fn: Number(store.get('fn', 0)) || 0.78, h: Number(store.get('camH', 0.5)) || 0.5,
  pitch: 0.1, hasPitch: false, oriAt: 0,
  zoom: { z: 1, hw: false, min: 1, max: 4 },
  cfg: { corridor: Number(store.get('corridor', 1.8)) || 1.8, forkX: store.get('forkX', 0), forkY: store.get('forkY', null) },
  stopAt: -1e9, warnAt: -1e9, stopInfo: null, warnInfo: null, beepAt: 0, lastZ: 'clear',
  frames: 0, fpsAt: 0, fps: 0, calib: null, lastFrame: null, lastRun: 0, ai: store.get('ai', 'fast'),
  pongAt: 0, hbT: 0, iceT: 0, tuneT: 0, calmT: 0,
  bc: { worker: null, busy: false, at: 0, id: 0, last: '', lastAt: 0, cv: null },
  demo: false, demoUrl: '', demoCv: null, demoRaf: 0, peerP: null,
  mask: GR.Mask.dec(store.get('mask', '')), maskEdit: false, lastM: null, maskSentAt: 0
};

function cState(t, err) { const el = $('cState'); el.textContent = t; el.classList.toggle('err', !!err); }
function prog(p) { const b = $('cProg'); b.hidden = p == null; if (p != null) b.firstElementChild.style.width = Math.round(p * 100) + '%'; }
function send(obj) { const dc = C.dc; if (dc && dc.open) { try { dc.send(obj); } catch (e) {} } }

function startCam(code) {
  show('cam');
  C.code = code;
  $('cCode').textContent = code;
  C.det = new GR.Detector(C.ai);
  cState('Laddar AI-modellen…'); prog(0);
  C.detP = C.det.init(p => prog(p)).then(ep => { prog(null); cState('AI redo (' + (ep === 'webgpu' ? 'grafikkort' : 'processor') + ').'); return ep; });
  C.detP.catch(e => { prog(null); cState('Kunde inte starta AI-modellen – kolla nätet och ladda om sidan.', true); console.error(e); });
  const peerP = C.peerP = load(LIB.peer, () => window.Peer); peerP.catch(() => {});
  syncSheet();

  $('cGo').addEventListener('click', async () => {
    Snd.unlock();
    const oriP = startOrientation();       // måste ske direkt i klicket (iOS)
    $('cGo').disabled = true; cState('Startar kameran…');
    let st;
    try { st = await getCam(C.facing); }
    catch (e) { $('cGo').disabled = false; cState(camErr(e), true); return; }
    stopDemo();
    setStream(st);
    try { await $('cVid').play(); } catch (e) {}
    await waitVideo($('cVid'));
    await oriP;
    goLive();
  });
  $('cFile').addEventListener('change', e => { const f = e.target.files && e.target.files[0]; e.target.value = ''; $('cSheet').hidden = true; if (f) startDemo(f); });
  $('cMaskBtn').addEventListener('click', () => { $('cSheet').hidden = true; maskMode(true); });
  $('cDemoEnd').addEventListener('click', () => location.reload());
  $('cMaskDone').addEventListener('click', () => maskMode(false));
  $('cMaskClear').addEventListener('click', () => { C.mask = GR.Mask.empty(); saveMask(); });
  maskPad();

  $('cSound').addEventListener('click', () => { Snd.unlock(); C.sound = !C.sound; $('cSound').setAttribute('aria-pressed', String(C.sound)); $('cSound').textContent = C.sound ? 'Ljud på' : 'Ljud av'; });
  $('cCal').addEventListener('click', () => startCal());
  $('cSet').addEventListener('click', () => { syncSheet(); $('cSheet').hidden = false; });
  $('cSheetClose').addEventListener('click', () => { $('cSheet').hidden = true; });
  $('shH').addEventListener('input', e => { C.h = Number(e.target.value); store.set('camH', C.h); syncSheet(); });
  $('shC').addEventListener('input', e => { C.cfg.corridor = Number(e.target.value); store.set('corridor', C.cfg.corridor); syncSheet(); });
  $('cPalZero').addEventListener('click', () => zeroPallet());
  $('cCalReset').addEventListener('click', () => { C.fn = 0.78; store.set('fn', C.fn); C.cfg.forkX = 0; C.cfg.forkY = null; store.set('forkX', 0); store.set('forkY', null); toast('Kalibreringen är återställd'); syncSheet(); });
  $('cFlip').addEventListener('click', async () => {
    if (C.demo) { $('cFile').click(); return; }
    const prev = C.facing, next = prev === 'environment' ? 'user' : 'environment';
    stopStream();
    try { setStream(await getCam(next)); C.facing = next; }
    catch (e) { try { setStream(await getCam(prev)); } catch (x) { cState(camErr(x), true); $('cStart').hidden = false; return; } }
    C.zoom = { z: 1, hw: false, min: 1, max: 4 };
    if (C.call && !swapTrack()) dial();
  });
  const calm = () => { const c = $('cam'); c.classList.remove('calm'); clearTimeout(C.calmT); C.calmT = setTimeout(() => c.classList.add('calm'), 6000); };
  $('cam').addEventListener('pointerdown', calm); calm();
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState !== 'visible' || !C.stream || C.demo) return;
    wake();
    const tr = C.stream.getVideoTracks()[0];
    if (!tr || tr.readyState === 'ended') { $('cGo').textContent = 'Starta igen'; cState('Kameran stängdes när du lämnade sidan.'); $('cStart').hidden = false; }
  });
}

function syncSheet() {
  $('shH').value = C.h; $('shHv').textContent = C.h.toFixed(2).replace('.', ',') + ' m';
  $('shC').value = C.cfg.corridor; $('shCv').textContent = C.cfg.corridor.toFixed(1).replace('.', ',') + ' m';
  $('shP').textContent = C.hasPitch ? Math.round(C.pitch * 180 / Math.PI) + '° nedåt' : 'ingen gyro-data';
  $('shF').textContent = 'Brännvidd ' + C.fn.toFixed(2).replace('.', ',') + (C.cfg.forkY != null ? ' · gaffelmitt kalibrerad' : '');
}

// Gemensamt för kamera och film: vänta in AI:n, starta loopen och koppla upp mot skärmen.
async function goLive() {
  cState('Väntar på AI-modellen…');
  try { await C.detP; } catch (e) { $('cGo').disabled = false; cState('AI-modellen startade inte – ladda om sidan.', true); return; }
  $('cStart').hidden = true; $('cGo').disabled = false;
  wake();
  if (!C.run) { C.run = true; C.fpsAt = performance.now(); requestAnimationFrame(loop); }
  startBarcodes();
  try { await C.peerP; } catch (e) { pill($('cConn'), 'err', 'Kopplingen laddades inte'); return; }
  if (!C.peer) connectScreen(); else if (!swapTrack()) dial();
}

/* ---------- Demoläge: en film från mobilen körs genom hela AI-kedjan ---------- */
async function startDemo(file) {
  Snd.unlock();
  const v = $('cVid');
  cState('Laddar filmen…');
  stopStream(); stopDemo();
  v.srcObject = null;
  C.demoUrl = URL.createObjectURL(file);
  v.src = C.demoUrl; v.loop = true; v.muted = true; v.setAttribute('playsinline', '');
  try { await v.play(); } catch (e) {}
  await waitVideo(v);
  if (!v.videoWidth) { cState('Filmen gick inte att spela upp här – prova en annan film.', true); return; }
  C.demo = true; C.hasPitch = false; C.zoom = { z: 1, hw: false, min: 1, max: 4 };
  $('cam').classList.add('demo');
  $('cFlip').textContent = 'Byt film';
  C.mask = GR.Mask.dec(store.get('maskDemo', '')); sendMask();
  C.stream = demoStream(v);
  if (!C.stream) { cState('Webbläsaren kan inte skicka filmen vidare – AI:n körs bara här i mobilen.', true); }
  goLive();
}
// Filmen ritas på en canvas som blir en videoström (fungerar i Safari, Chrome och Firefox).
function demoStream(v) {
  const cv = C.demoCv = document.createElement('canvas');
  const sc = Math.min(1, 1280 / Math.max(v.videoWidth, v.videoHeight));
  cv.width = Math.round(v.videoWidth * sc / 2) * 2; cv.height = Math.round(v.videoHeight * sc / 2) * 2;
  cv.style.cssText = 'position:fixed;left:0;top:0;width:2px;height:2px;opacity:0;pointer-events:none';
  document.body.appendChild(cv);
  const g = cv.getContext('2d');
  const draw = () => { if (!C.demo) return; if (v.readyState >= 2) g.drawImage(v, 0, 0, cv.width, cv.height); C.demoRaf = requestAnimationFrame(draw); };
  draw();
  try { if (cv.captureStream) return cv.captureStream(30); } catch (e) {}
  try { if (v.captureStream) return v.captureStream(); } catch (e) {}
  return null;
}
function stopDemo() {
  if (!C.demo && !C.demoCv) return;
  C.demo = false; cancelAnimationFrame(C.demoRaf);
  if (C.demoCv) { C.demoCv.remove(); C.demoCv = null; }
  const v = $('cVid'); v.removeAttribute('src'); v.loop = false; try { v.load(); } catch (e) {}
  if (C.demoUrl) { URL.revokeObjectURL(C.demoUrl); C.demoUrl = ''; }
  $('cam').classList.remove('demo');
  $('cFlip').textContent = 'Vänd';
  C.mask = GR.Mask.dec(store.get('mask', ''));
}

/* ---------- Mask: rita bort truckens egna delar som syns i bild ---------- */
const maskKey = () => C.demo ? 'maskDemo' : 'mask';
function saveMask() { store.set(maskKey(), GR.Mask.enc(C.mask)); sendMask(); }
function sendMask() { C.maskSentAt = performance.now(); send({ k: 'mask', m: GR.Mask.enc(C.mask) }); }
function maskMode(on) {
  C.maskEdit = on; $('cam').classList.toggle('masking', on); $('cMaskBar').hidden = !on; $('cMaskPad').hidden = !on;
  if (!on) { saveMask(); toast(GR.Mask.any(C.mask) ? 'Masken är sparad – AI:n struntar i de rutorna' : 'Ingen mask', 2500); }
}
function maskPad() {
  const pad = $('cMaskPad'); let paint = 1, down = false;
  const cell = e => {
    const M = C.lastM; if (!M) return -1;
    const r = pad.getBoundingClientRect(), nx = (e.clientX - r.left - M.ox) / M.dw, ny = (e.clientY - r.top - M.oy) / M.dh;
    if (nx < 0 || ny < 0 || nx >= 1 || ny >= 1) return -1;
    return Math.floor(ny * GR.Mask.N) * GR.Mask.N + Math.floor(nx * GR.Mask.N);
  };
  const brush = i => {
    if (i < 0) return; const N = GR.Mask.N, r0 = Math.floor(i / N), c0 = i % N;
    for (let dr = -1; dr <= 1; dr++) for (let dc = -1; dc <= 1; dc++) { const r = r0 + dr, c = c0 + dc; if (r >= 0 && r < N && c >= 0 && c < N) C.mask[r * N + c] = paint; }
  };
  pad.addEventListener('pointerdown', e => { const i = cell(e); if (i < 0) return; down = true; paint = C.mask[i] ? 0 : 1; brush(i); try { pad.setPointerCapture(e.pointerId); } catch (x) {} e.preventDefault(); });
  pad.addEventListener('pointermove', e => { if (down) { brush(cell(e)); e.preventDefault(); } });
  const up = () => { down = false; };
  pad.addEventListener('pointerup', up); pad.addEventListener('pointercancel', up);
}

/* ---------- Gyro: kamerans lutning ---------- */
function startOrientation() {
  const onOri = e => {
    if (e.beta == null || C.demo) return;
    const b = e.beta * Math.PI / 180, gm = (e.gamma || 0) * Math.PI / 180;
    const p = Math.asin(clamp(Math.cos(b) * Math.cos(gm), -1, 1));   // + = kameran pekar nedåt
    C.pitch = C.hasPitch ? C.pitch + (p - C.pitch) * 0.12 : p;
    C.hasPitch = true; C.oriAt = performance.now();
  };
  window.addEventListener('deviceorientation', onOri);
  try {
    if (typeof DeviceOrientationEvent !== 'undefined' && typeof DeviceOrientationEvent.requestPermission === 'function') {
      return DeviceOrientationEvent.requestPermission().then(r => { if (r !== 'granted') setTimeout(() => { if (!C.hasPitch) toast('Utan rörelsesensorn räknas avstånd bara på storlek', 4000); }, 2500); }).catch(() => {});
    }
  } catch (e) {}
  return Promise.resolve();
}

/* ---------- Kamera ---------- */
function getCam(facing) {
  if (!window.isSecureContext || !navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) return Promise.reject({ name: 'Insecure' });
  return navigator.mediaDevices.getUserMedia({ audio: false, video: { facingMode: { ideal: facing }, width: { ideal: 1920 }, height: { ideal: 1080 }, frameRate: { ideal: 30, max: 30 } } });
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
function waitVideo(v) { return new Promise(res => { if (v.readyState >= 2 && v.videoWidth) return res(); v.addEventListener('loadeddata', () => res(), { once: true }); setTimeout(res, 4000); }); }

async function setZoom(z) {
  const tr = C.stream && C.stream.getVideoTracks()[0];
  let caps = null;
  try { caps = tr && tr.getCapabilities && tr.getCapabilities().zoom; } catch (e) {}
  if (caps && caps.max > caps.min) {
    const max = Math.min(caps.max, 10), zz = clamp(z, caps.min, max);
    try { await tr.applyConstraints({ advanced: [{ zoom: zz }] }); C.zoom = { z: zz, hw: true, min: caps.min, max }; }
    catch (e) { C.zoom = { z: clamp(z, 1, 4), hw: false, min: 1, max: 4 }; }
  } else C.zoom = { z: clamp(z, 1, 4), hw: false, min: 1, max: 4 };
  $('cVid').style.transform = C.zoom.hw || C.zoom.z === 1 ? '' : 'scale(' + C.zoom.z + ')';
  send({ k: 'zoom', z: C.zoom.z, hw: C.zoom.hw, min: C.zoom.min, max: C.zoom.max });
}

/* ---------- Koppling till skärmen ---------- */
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
  window.addEventListener('online', () => { setTimeout(() => { const pc = C.call && C.call.peerConnection; if (!pc || /failed|disconnected|closed/.test(pc.iceConnectionState)) dial(); }, 1500); });
}
function retry() {
  clearTimeout(C.retryT);
  C.retryT = setTimeout(() => {
    if (!C.peer || C.peer.destroyed) return;
    if (C.peer.disconnected) { try { C.peer.reconnect(); } catch (e) {} } else dial();
  }, 3000);
}
function dial() {
  if (!C.peer || !C.peer.open || !C.stream) return;
  const id = GR.PREFIX + C.code;
  try { if (C.call) C.call.close(); } catch (e) {}
  const call = C.call = C.peer.call(id, C.stream);
  if (!call) { retry(); return; }
  call.on('close', () => { if (C.call === call) { C.call = null; pill($('cConn'), 'wait', 'Skärmen kopplade ner – försöker igen'); setTimeout(() => { if (!C.call) dial(); }, 1500); } });
  call.on('error', () => {});
  watchIce(call, null, st => {
    if (C.call !== call) return;
    clearTimeout(C.iceT);
    if (st === 'connected' || st === 'completed') { pill($('cConn'), 'ok', 'Live till skärmen'); tuneSender(); }
    else if (st === 'disconnected') { pill($('cConn'), 'wait', 'Tappar nätet – håller kvar…'); C.iceT = setTimeout(() => { if (C.call === call && /disconnected|failed/.test(call.peerConnection.iceConnectionState)) dial(); }, 9000); }
    else if (st === 'failed') { pill($('cConn'), 'err', 'Kopplingen bröts – kopplar om'); setTimeout(() => { if (C.call === call) dial(); }, 800); }
  });
  openData();
  clearTimeout(C.tuneT); C.tuneT = setTimeout(tuneSender, 1500);
}
// Datakanalen kan öppnas om utan att videon bryts.
function openData() {
  if (!C.peer || !C.peer.open) return;
  try { if (C.dc) C.dc.close(); } catch (e) {}
  const dc = C.dc = C.peer.connect(GR.PREFIX + C.code, { reliable: false, serialization: 'json' });
  dc.on('open', () => {
    C.pongAt = performance.now(); clearTimeout(C.retryT);
    pill($('cConn'), 'ok', 'Live till skärmen');
    send({ k: 'zoom', z: C.zoom.z, hw: C.zoom.hw, min: C.zoom.min, max: C.zoom.max });
    send({ k: 'ai', v: C.det.variant, ep: C.det.ep });
    sendMask();
  });
  dc.on('data', msg => {
    if (!msg || typeof msg !== 'object') return;
    C.pongAt = performance.now();
    if (msg.k === 'ping' && Number.isFinite(msg.t)) send({ k: 'pong', t: msg.t });
    else if (msg.k === 'cal-start') startCal();
    else if (msg.k === 'pal-zero') zeroPallet();
    else if (msg.k === 'zoom' && Number.isFinite(msg.z)) setZoom(msg.z);
    else if (msg.k === 'ai' && typeof msg.v === 'string') switchAI(msg.v);
  });
  dc.on('close', () => { if (C.dc === dc) C.dc = null; });
  dc.on('error', () => {});
  if (!C.hbT) C.hbT = setInterval(() => {
    // tyst datakanal i 6 s men videon lever → öppna bara datakanalen igen
    if (C.call && performance.now() - C.pongAt > 6000) { C.pongAt = performance.now(); openData(); }
    else if (performance.now() - C.maskSentAt > 5000) sendMask();
  }, 2000);
}
// Begränsa videon: 720p, 24 bilder/s, ~1,6 Mbit/s – mindre lagg och stockning på wifi.
function tuneSender() {
  const pc = C.call && C.call.peerConnection; if (!pc) return;
  const snd = pc.getSenders().find(x => x.track && x.track.kind === 'video'); if (!snd) return;
  try { snd.track.contentHint = 'motion'; } catch (e) {}
  try {
    const p = snd.getParameters(); if (!p.encodings || !p.encodings.length) p.encodings = [{}];
    const st = snd.track.getSettings ? snd.track.getSettings() : {}, long = Math.max(st.width || 1280, st.height || 720);
    p.encodings[0].maxBitrate = 1600000; p.encodings[0].maxFramerate = 24;
    p.encodings[0].scaleResolutionDownBy = long > 1280 ? long / 1280 : 1;
    try { p.degradationPreference = 'maintain-framerate'; } catch (e) {}
    snd.setParameters(p).catch(() => {});
  } catch (e) {}
}
async function switchAI(v) {
  if (!GR.VARIANTS[v] || !C.det) return;
  send({ k: 'cal', msg: 'Byter AI till ' + GR.VARIANTS[v].label.toLowerCase() + '…' });
  try { await C.det.setVariant(v); C.ai = v; store.set('ai', v); send({ k: 'ai', v, ep: C.det.ep }); send({ k: 'cal', msg: 'AI: ' + GR.VARIANTS[v].label }); }
  catch (e) { send({ k: 'cal', msg: 'Kunde inte byta AI-läge.' }); }
}

/* ---------- Huvudloop ---------- */
async function loop() {
  if (!C.run) return;
  requestAnimationFrame(loop);
  const v = $('cVid');
  if (C.busy || !C.det || !C.det.session || v.readyState < 2 || !v.videoWidth) return;
  const t = performance.now();
  if (t - C.lastRun < 55) return;            // max ~18 bilder/s – sparar värme och lämnar plats åt videon
  C.lastRun = t;
  C.busy = true;
  try { await step(v); } catch (e) { console.error(e); }
  C.busy = false;
}

async function step(v) {
  const vw = v.videoWidth, vh = v.videoHeight, now = performance.now();
  const zd = C.zoom.hw ? 1 : C.zoom.z, sw = vw / zd, sh = vh / zd;
  let raw = await C.det.detect(v, { sx: (vw - sw) / 2, sy: (vh - sh) / 2, sw, sh });
  if (GR.Mask.any(C.mask)) raw = raw.filter(o => GR.Mask.cover(C.mask, o.x / vw, o.y / vh, o.w / vw, o.h / vh) < 0.5);
  if (C.demo || (C.hasPitch && now - C.oriAt > 3000)) C.hasPitch = false;
  const f = C.fn * Math.max(vw, vh) * (C.zoom.hw ? C.zoom.z : 1);
  const G = Geo.makeGeo({ f, vw, vh, h: C.h, pitch: C.pitch, hasPitch: C.hasPitch });
  const tracks = C.tracker.update(raw, G, now);
  if (C.calib && C.calib.phase === 'measure') sampleCal(raw, vw, vh);
  const an = analyse(tracks, C.cfg);
  const al = alarmState(an, now);
  const pal = al.z === 'stop' ? null : palletAssist(tracks, G, C.cfg);
  C.lastPal = pal;
  const r4 = n => Math.round(n * 1e4) / 1e4, r2 = n => n == null ? null : Math.round(n * 100) / 100;
  const fr = {
    k: 'det', fps: Math.round(C.fps), ms: Math.round(C.det.ms), ep: C.det.ep,
    cam: { fn: r4(C.fn), vw, vh, h: C.h, pitch: r4(C.pitch), has: C.hasPitch, zoom: C.zoom.z, hw: C.zoom.hw, corridor: C.cfg.corridor, demo: C.demo },
    tr: tracks.map(t => ({ id: t.id, g: t.g, s: r2(t.s), b: [r4(t.box.x / vw), r4(t.box.y / vh), r4(t.box.w / vw), r4(t.box.h / vh)], d: r2(t.d), L: r2(t.L), vd: r2(t.vd), vL: r2(t.vL), ttc: r2(t.ttc), p: !!t.inPath })),
    al: { z: al.z, why: al.info && al.info.why, g: al.info && al.info.g, d: al.info ? r2(al.info.d) : null, ttc: al.info ? r2(al.info.ttc) : null, side: al.info && al.info.side, id: al.info && al.info.id },
    nearP: r2(an.nearP),
    pal: pal ? { id: pal.id, D: r2(pal.D), lat: r2(pal.lat), vert: pal.vert == null ? null : r2(pal.vert), ok: pal.ok, b: [r4(pal.b.x / vw), r4(pal.b.y / vh), r4(pal.b.w / vw), r4(pal.b.h / vh)] } : null
  };
  C.lastFrame = fr;
  C.lastM = Render.drawScene($('cBox'), v, fr, { fit: 'cover', floor: true, mask: C.mask, maskEdit: C.maskEdit });
  hud(fr, now);
  send(fr);
  C.frames++;
  if (now - C.fpsAt >= 1000) {
    C.fps = C.frames * 1000 / (now - C.fpsAt); C.frames = 0; C.fpsAt = now;
    $('cFps').textContent = 'AI ' + Math.round(C.fps) + ' fps';
    $('cGeo').textContent = C.demo ? 'Film' + (C.zoom.z !== 1 ? ' · ' + C.zoom.z.toFixed(1).replace('.', ',') + '×' : '') : (C.hasPitch ? Math.round(C.pitch * 180 / Math.PI) + '° · ' : '') + C.h.toFixed(1).replace('.', ',') + ' m' + (C.zoom.z !== 1 ? ' · ' + C.zoom.z.toFixed(1).replace('.', ',') + '×' : '');
  }
}

function alarmState(an, now) {
  let z = 'clear', info = null;
  if (an.stop) { z = 'stop'; info = an.stop; C.stopAt = now; C.stopInfo = info; }
  else if (now - C.stopAt < 700) { z = 'stop'; info = C.stopInfo; }
  else if (an.warn) { z = 'warn'; info = an.warn; C.warnAt = now; C.warnInfo = info; }
  else if (now - C.warnAt < 900) { z = 'warn'; info = C.warnInfo; }
  else if (an.nearP != null) z = 'seen';
  if (C.sound) {
    if (z === 'stop' && now - C.beepAt > 360) { Snd.tone(1150, 0.22, 0.12); C.beepAt = now; }
    else if (z === 'warn' && (C.lastZ === 'clear' || C.lastZ === 'seen')) { Snd.tone(740, 0.16, 0.09); setTimeout(() => Snd.tone(990, 0.16, 0.09), 130); }
  }
  C.lastZ = z;
  return { z, info, nearP: an.nearP };
}

function hud(fr, now) {
  const al = fr.al, cam = $('cam');
  if (cam.dataset.z !== al.z) cam.dataset.z = al.z;
  const sv = g => (GROUP[g] || {}).sv || '';
  let msg;
  if (al.z === 'stop') msg = 'STOPP – ' + sv(al.g).toLowerCase() + ' ' + fmtM(al.d);
  else if (al.z === 'warn') msg = sv(al.g) + ' ' + al.side + ' ' + fmtM(al.d);
  else if (fr.pal) msg = fr.pal.ok ? 'Pall: rakt in ✓' : 'Pall ' + fmtM(fr.pal.D);
  else if (fr.nearP != null) msg = 'Människa ' + fmtM(fr.nearP);
  else msg = 'Fritt fram';
  $('cMsg').textContent = msg;
  const cnt = {}; for (const t of fr.tr) cnt[t.g] = (cnt[t.g] || 0) + 1;
  const parts = Object.keys(GROUP).filter(g => cnt[g]).map(g => cnt[g] + ' ' + (cnt[g] === 1 ? GROUP[g].sv.toLowerCase() : GROUP[g].svp));
  $('cSub').textContent = parts.length ? parts.join(' · ') : 'Inget i bild';
}

/* ---------- Kalibrering: person på 3 m ger brännvidd och kamerahöjd ---------- */
function calUI(on, text, n) { $('cal').hidden = !on; if (text != null) $('calT').textContent = text; $('calN').textContent = n || ''; }
function startCal() {
  if (C.calib || !C.run) { if (!C.run) toast('Starta kameran först'); return; }
  C.calib = { phase: 'count', fn: [], h: [] };
  send({ k: 'cal', msg: 'Kalibrerar – ställ en person 3 meter rakt framför kameran' });
  calUI(true, 'Ställ en person 3 meter rakt framför kameran, hela kroppen i bild', '3');
  let n = 3;
  const tick = () => {
    n--;
    if (n > 0) { calUI(true, null, String(n)); Snd.tone(660, 0.1, 0.06); setTimeout(tick, 1000); }
    else { C.calib.phase = 'measure'; calUI(true, 'Mäter… stå still', ''); setTimeout(finishCal, 1800); }
  };
  setTimeout(tick, 1000);
}
function sampleCal(raw, vw, vh) {
  const ps = raw.filter(o => o.g === 'person' && o.s >= 0.45);
  if (ps.length !== 1) return;
  const b = ps[0];
  if (b.y <= 3 || b.y + b.h >= vh - 3) return;
  const fn = 3 * b.h / 1.75 / Math.max(vw, vh);
  C.calib.fn.push(fn);
  if (C.hasPitch) {
    const f = fn * Math.max(vw, vh), t = (vh / 2 - (b.y + b.h)) / f, c = Math.cos(C.pitch), s = Math.sin(C.pitch);
    const h = 3 * (s - t * c) / (c + t * s);
    if (h > 0.05 && h < 4) C.calib.h.push(h);
  }
}
function finishCal() {
  const med = a => { const s = a.slice().sort((x, y) => x - y); return s[s.length >> 1]; };
  let msg;
  if (C.calib.fn.length >= 4) {
    const fn = med(C.calib.fn);
    if (fn > 0.3 && fn < 4) {
      C.fn = fn; store.set('fn', fn);
      msg = 'Kalibrerat! Brännvidd klar';
      if (C.calib.h.length >= 4) { C.h = Math.round(med(C.calib.h) * 100) / 100; store.set('camH', C.h); msg += ', kamerahöjd ' + C.h.toFixed(2).replace('.', ',') + ' m'; }
      msg += '.'; Snd.tone(990, 0.15, 0.12);
    } else msg = 'Konstigt mätvärde – försök igen.';
  } else msg = 'Såg inte exakt en hel person – försök igen.';
  C.calib = null;
  calUI(true, msg, '');
  send({ k: 'cal', msg });
  syncSheet();
  setTimeout(() => calUI(false), 2600);
}
function zeroPallet() {
  const p = C.lastPal;
  if (!p) { const m = 'Ingen pall framför gafflarna just nu – kör fram till en pall och försök igen.'; toast(m, 4000); send({ k: 'cal', msg: m }); return; }
  C.cfg.forkX = (C.cfg.forkX || 0) + p.lat; C.cfg.forkY = p.pocketY;
  store.set('forkX', C.cfg.forkX); store.set('forkY', C.cfg.forkY);
  const m = 'Gaffelmitten är sparad – pallassistenten visar nu sidled och höjd.';
  toast(m, 4000); send({ k: 'cal', msg: m }); Snd.tone(990, 0.15, 0.12); syncSheet();
}

/* ---------- Streckkoder: lagerplats & pall-ID ---------- */
function startBarcodes() {
  if (C.bc.worker || typeof Worker === 'undefined') return;
  try {
    C.bc.worker = new Worker('js/barcode-worker.js');
    C.bc.cv = document.createElement('canvas');
    C.bc.worker.onmessage = e => { C.bc.busy = false; if (e.data && e.data.ok) onCodes(e.data.res); };
    C.bc.worker.onerror = () => { C.bc.busy = false; };
    setInterval(scanTick, 700);
  } catch (e) { C.bc.worker = null; }
}
function scanTick() {
  const v = $('cVid');
  if (!C.run || C.bc.busy || !C.bc.worker || v.readyState < 2 || !v.videoWidth) return;
  const vw = v.videoWidth, vh = v.videoHeight, zd = C.zoom.hw ? 1 : C.zoom.z;
  const sw = Math.round(vw * 0.6 / zd), sh = Math.round(vh * 0.6 / zd), sc = Math.min(1, 1280 / Math.max(sw, sh));
  const w = Math.round(sw * sc), h = Math.round(sh * sc), cv = C.bc.cv;
  if (cv.width !== w || cv.height !== h) { cv.width = w; cv.height = h; }
  const g = cv.getContext('2d', { willReadFrequently: true });
  g.drawImage(v, (vw - sw) / 2, (vh - sh) / 2, sw, sh, 0, 0, w, h);
  const img = g.getImageData(0, 0, w, h);
  C.bc.busy = true;
  C.bc.worker.postMessage({ id: ++C.bc.id, w, h, buf: img.data.buffer }, [img.data.buffer]);
}
const LOC = /^([A-Z]{1,2})[.\-_ ]?(\d{1,3})[.\-_ ]?(\d{1,2})[.\-_ ]?([A-Z])$/;
function classify(text) {
  const raw = String(text).replace(/[\x00-\x1f]/g, '').trim(), up = raw.toUpperCase();
  const m = LOC.exec(up);
  if (m) return { kind: 'loc', text: m[1] + '.' + m[2] + '.' + m[3] + m[4] };
  const digits = up.replace(/[^0-9]/g, '');
  if ((/^\(?00\)?/.test(up) || up.startsWith(']C1')) && digits.length >= 20) return { kind: 'sscc', text: digits.slice(digits.indexOf('00') + 2, digits.indexOf('00') + 20) };
  return { kind: 'code', text: raw.slice(0, 60) };
}
function onCodes(res) {
  if (!res || !res.length) return;
  const items = res.map(r => classify(r.text));
  const best = items.find(i => i.kind === 'loc') || items.find(i => i.kind === 'sscc') || items[0];
  const now = performance.now();
  if (best.text === C.bc.last && now - C.bc.lastAt < 3000) return;
  C.bc.last = best.text; C.bc.lastAt = now;
  const chip = $('cCodeChip');
  chip.hidden = false; chip.textContent = (best.kind === 'loc' ? 'Plats ' : best.kind === 'sscc' ? 'Pall-ID ' : 'Kod ') + best.text;
  clearTimeout(C.bc.hideT); C.bc.hideT = setTimeout(() => { chip.hidden = true; }, 6000);
  if (C.sound) Snd.tone(1320, 0.08, 0.05, 'sine');
  send({ k: 'code', kind: best.kind, text: best.text, all: items.slice(0, 4) });
}

window.GR.startCam = startCam;
})();
