/* Gaffelradar v2 — streckkodsläsare i egen tråd (zxing-wasm) */
importScripts('../lib/zxing-reader.js');
const wasmUrl = new URL('../lib/zxing_reader.wasm', self.location).href;
try { ZXingWASM.prepareZXingModule({ overrides: { locateFile: (p, prefix) => p.endsWith('.wasm') ? wasmUrl : prefix + p } }); } catch (e) {}
const OPTS = { formats: ['Code128', 'Code39', 'Code93', 'EAN-13', 'EAN-8', 'ITF', 'QRCode', 'DataMatrix'], tryHarder: true, tryRotate: true, maxNumberOfSymbols: 6 };
self.onmessage = async e => {
  const { id, w, h, buf } = e.data;
  try {
    const img = new ImageData(new Uint8ClampedArray(buf), w, h);
    const res = await ZXingWASM.readBarcodes(img, OPTS);
    self.postMessage({ id, ok: true, res: res.filter(r => r.isValid && r.text).map(r => ({ text: r.text, format: r.format, pos: r.position })) });
  } catch (err) {
    self.postMessage({ id, ok: false, err: String(err && err.message || err) });
  }
};
