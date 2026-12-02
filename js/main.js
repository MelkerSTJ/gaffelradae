/* Gaffelradar v2 — start: skärm, kamera eller kodinmatning */
(() => {
'use strict';
const { Q, $, EXTRA, show } = window.GR;
const camCode = (Q.get('cam') || '').toUpperCase();
if (Q.has('join')) {
  show('join');
  $('jForm').addEventListener('submit', e => {
    e.preventDefault();
    const c = $('jCode').value.trim().toUpperCase().replace(/[^A-Z0-9]/g, '');
    if (!/^[A-HJ-NP-Z2-9]{4}$/.test(c)) { $('jErr').textContent = 'Koden är fyra tecken, till exempel K7P2.'; return; }
    location.href = '?cam=' + c + EXTRA;
  });
  $('jCode').focus();
} else if (/^[A-HJ-NP-Z2-9]{4}$/.test(camCode)) GR.startCam(camCode);
else GR.startScreen();
})();
