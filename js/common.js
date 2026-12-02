/* Gaffelradar v2 — delade verktyg */
(() => {
'use strict';
const Q = new URLSearchParams(location.search);
const $ = id => document.getElementById(id);

const LIB = {
  peer: 'https://cdn.jsdelivr.net/npm/peerjs@1.5.5/dist/peerjs.min.js',
  qr: 'https://cdn.jsdelivr.net/npm/qrcode-generator@1.4.4/qrcode.js',
  ort: 'https://cdn.jsdelivr.net/npm/onnxruntime-web@1.31.1/dist/ort.webgpu.min.js',
  ortBase: 'https://cdn.jsdelivr.net/npm/onnxruntime-web@1.31.1/dist/'
};

// Modellens 7 utgångar → 4 grupper. Trösklar per utgång.
const OUT = [
  { g: 'person', thr: 0.35 },  // person (text)
  { g: 'truck',  thr: 0.32 },  // skjutstativtruck (Dogman-exempel)
  { g: 'truck',  thr: 0.28 },  // ledstaplare / plocktruck (Dogman-exempel)
  { g: 'pallet', thr: 0.35 },  // tom pall
  { g: 'pallet', thr: 0.35 },  // stapel pallar
  { g: 'load',   thr: 0.30 },  // plastad pall
  { g: 'load',   thr: 0.30 }   // pall med kartonger
];
// H = typisk höjd (m), W = typisk bredd framifrån (m), err = relativ osäkerhet för storleksbaserat avstånd
const GROUP = {
  person: { sv: 'Människa', svp: 'människor', col: '#ff3b30', H: 1.75, W: 0.5,  err: 0.12 },
  truck:  { sv: 'Truck',    svp: 'truckar',   col: '#ff9f0a', H: 2.1,  W: 1.1,  err: 0.35 },
  pallet: { sv: 'Pall',     svp: 'pallar',    col: '#2fe0c8', H: null, W: 0.8,  err: 0.20 },
  load:   { sv: 'Gods',     svp: 'gods',      col: '#2f8cff', H: null, W: 0.85, err: 0.25 }
};

const store = {
  get(k, d) { try { const v = localStorage.getItem('gr2_' + k); return v == null ? d : JSON.parse(v); } catch (e) { return d; } },
  set(k, v) { try { localStorage.setItem('gr2_' + k, JSON.stringify(v)); } catch (e) {} }
};
const fmtM = m => (m == null || !isFinite(m)) ? '–' : (m < 10 ? m.toFixed(1).replace('.', ',') : String(Math.round(m))) + ' m';
const fmtS = s => (s == null || !isFinite(s)) ? '–' : s.toFixed(1).replace('.', ',') + ' s';
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));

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
function pill(el, state, text) { el.className = 'pill' + (state ? ' ' + state : ''); const s = el.querySelector('span'); if (s) s.textContent = text; else el.textContent = text; }
let toastT = 0;
function toast(msg, ms) { const t = $('toast'); t.textContent = msg; t.hidden = false; clearTimeout(toastT); toastT = setTimeout(() => { t.hidden = true; }, ms || 3500); }
function show(id) { for (const s of ['screen', 'cam', 'join']) $(s).hidden = s !== id; document.body.dataset.mode = id; }
async function wake() { try { if ('wakeLock' in navigator && document.visibilityState === 'visible') await navigator.wakeLock.request('screen'); } catch (e) {} }

function watchIce(call, onFail, onState) {
  let tries = 0;
  const hook = () => {
    const pc = call.peerConnection;
    if (!pc) { if (tries++ < 40) setTimeout(hook, 100); return; }
    pc.addEventListener('iceconnectionstatechange', () => {
      const st = pc.iceConnectionState;
      if (st === 'failed' && onFail) onFail('Videon kommer inte fram – nätverket blockerar troligen videotrafiken. Testa på ett annat nät.');
      if (onState) onState(st);
    });
  };
  hook();
}

/* ---------- Ljud & röst ---------- */
const Snd = {
  ctx: null,
  unlock() {
    try { if (navigator.audioSession) navigator.audioSession.type = 'playback'; } catch (e) {}
    try {
      this.ctx = this.ctx || new (window.AudioContext || window.webkitAudioContext)();
      if (this.ctx.state === 'suspended') this.ctx.resume();
      this.tone(440, 0.0005, 0.03);
    } catch (e) {}
  },
  tone(f, gain, dur, type) {
    const c = this.ctx; if (!c) return;
    try {
      const o = c.createOscillator(), a = c.createGain(), t = c.currentTime;
      o.type = type || 'square'; o.frequency.value = f;
      a.gain.setValueAtTime(0.0001, t);
      a.gain.exponentialRampToValueAtTime(Math.max(gain, 0.0002), t + 0.01);
      a.gain.exponentialRampToValueAtTime(0.0001, t + dur);
      o.connect(a); a.connect(c.destination); o.start(t); o.stop(t + dur + 0.03);
    } catch (e) {}
  }
};
const Voice = {
  on: false, last: '', lastAt: 0, voice: null,
  init() {
    if (!('speechSynthesis' in window)) return;
    const pick = () => { const vs = speechSynthesis.getVoices(); this.voice = vs.find(v => /^sv/i.test(v.lang)) || null; };
    pick(); try { speechSynthesis.addEventListener('voiceschanged', pick); } catch (e) {}
  },
  say(text, force) {
    if (!this.on || !('speechSynthesis' in window)) return;
    const now = performance.now();
    if (!force && (text === this.last && now - this.lastAt < 6000 || now - this.lastAt < 2200)) return;
    this.last = text; this.lastAt = now;
    try {
      speechSynthesis.cancel();
      const u = new SpeechSynthesisUtterance(text);
      u.lang = 'sv-SE'; if (this.voice) u.voice = this.voice; u.rate = 1.1;
      speechSynthesis.speak(u);
    } catch (e) {}
  }
};
const numSv = n => ['noll', 'en', 'två', 'tre', 'fyra', 'fem', 'sex', 'sju', 'åtta', 'nio', 'tio'][n] || String(n);

window.GR = { Q, $, LIB, OUT, GROUP, store, fmtM, fmtS, clamp, load, PH, EXTRA, peerOpts, errText, pill, toast, show, wake, watchIce, Snd, Voice, numSv,
  PREFIX: 'gaffelradar-v2-', ALPH: 'ABCDEFGHJKMNPQRSTUVWXYZ23456789' };
})();
