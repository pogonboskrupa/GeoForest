// Web Worker za Reljef: keš izvornih DEM mreža, dekodiranje Terrarium PNG-a i crtanje gotove pločice (OffscreenCanvas),
// pa glavna nit samo prikaže bitmapu — nema zastajkivanja ni na slabijem telefonu.
// Poruke: { tip:'dem', key, bm|f32 }  — spremi izvornu pločicu (ImageBitmap se dekodira ovdje)
//         { tip:'crtaj', id, z, x, y, opc, kljucevi, gust } → { id, bm } | { id, rgba, tanke, debele, natpisi } | { id, bez } | { id, trazi:[ključevi] }
//         { tip:'ocisti' } — isprazni keš
importScripts('reljef-core.js');
const C = self.USFReljefCore, MAX = 96, LRU = new Map();
const daj = k => { const v = LRU.get(k); if (v) { LRU.delete(k); LRU.set(k, v); } return v; };
const stavi = (k, v) => { LRU.delete(k); LRU.set(k, v); if (LRU.size > MAX) LRU.delete(LRU.keys().next().value); };
const imaOC = typeof OffscreenCanvas !== 'undefined';
let dc = null, dctx = null;
function dekodiraj(bm) {
  if (!dc) { dc = new OffscreenCanvas(256, 256); dctx = dc.getContext('2d', { willReadFrequently: true }); }
  dctx.clearRect(0, 0, 256, 256); dctx.drawImage(bm, 0, 0, 256, 256); if (bm.close) bm.close();
  const d = dctx.getImageData(0, 0, 256, 256).data, e = new Float32Array(65536);
  for (let i = 0; i < 65536; i++) e[i] = d[i * 4] * 256 + d[i * 4 + 1] + d[i * 4 + 2] / 256 - 32768;
  return e;
}
let tc = null, tctx = null;
function bitmapa(r, gust) {
  const OUT = C.OUT, OFF = C.OFF, W = 256 * gust;
  if (!tc) { tc = new OffscreenCanvas(OUT, OUT); tctx = tc.getContext('2d'); }
  tctx.putImageData(new ImageData(r.rgba, OUT, OUT), 0, 0);
  const cv = new OffscreenCanvas(W, W), ctx = cv.getContext('2d');
  ctx.imageSmoothingEnabled = true; ctx.drawImage(tc, -OFF * gust, -OFF * gust, OUT * gust, OUT * gust);
  C.crtajLinije(ctx, r, gust);
  return cv.transferToImageBitmap();
}
self.onmessage = (e) => {
  const m = e.data;
  if (m.tip === 'dem') { try { stavi(m.key, m.f32 || dekodiraj(m.bm)); } catch (err) {} return; }
  if (m.tip === 'ocisti') { LRU.clear(); return; }
  if (m.tip !== 'crtaj') return;
  try {
    const nedostaje = m.kljucevi.filter(k => !LRU.has(k));
    if (nedostaje.length) { self.postMessage({ id: m.id, trazi: nedostaje }); return; }
    const grids = {}; m.kljucevi.forEach(k => { grids[k] = daj(k); });
    const r = C.renderiraj(m.z, m.x, m.y, grids, m.opc);
    if (!r) { self.postMessage({ id: m.id, bez: true }); return; }
    if (imaOC) { try { const bm = bitmapa(r, m.gust || 1); self.postMessage({ id: m.id, bm }, [bm]); return; } catch (err) { /* npr. bez 2D konteksta: šalji podatke */ } }
    self.postMessage({ id: m.id, rgba: r.rgba, tanke: r.tanke, debele: r.debele, natpisi: r.natpisi }, [r.rgba.buffer, r.tanke.buffer, r.debele.buffer]);
  } catch (err) { self.postMessage({ id: m.id, greska: String(err && err.message || err) }); }
};
