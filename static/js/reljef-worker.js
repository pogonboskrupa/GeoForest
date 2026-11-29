// Web Worker za Reljef: sva teška računica (uzorkovanje, sjenčenje, izohipse) van glavne niti.
// Poruka: { id, z, x, y, opc, grids: { 'z/x/y': Float32Array } } → { id, rgba, tanke, debele, natpisi } ili { id, bez: true }
importScripts('reljef-core.js');
self.onmessage = (e) => {
  const m = e.data;
  try {
    const r = self.USFReljefCore.renderiraj(m.z, m.x, m.y, m.grids, m.opc);
    if (!r) { self.postMessage({ id: m.id, bez: true }); return; }
    self.postMessage({ id: m.id, rgba: r.rgba, tanke: r.tanke, debele: r.debele, natpisi: r.natpisi }, [r.rgba.buffer, r.tanke.buffer, r.debele.buffer]);
  } catch (err) { self.postMessage({ id: m.id, greska: String(err && err.message || err) }); }
};
