// Dekodiranje lokalnog DEM-a (dem_opcine.tif, deflate) van glavne niti — u glavnoj niti je to ~0,5 s
// zaleđenog ekrana na srednjem telefonu (prvo pomjeranje karte traži visinu za #geo-badge).
// Poruka: { fajl } → { ok, data (Int16/Float32, prenos), W, H, ox, oy, rx, ry } ili { ok: false, greska }
importScripts('../libs/geotiff.js');
self.onmessage = async (e) => {
  try {
    const r = await fetch(e.data.fajl);
    if (!r.ok) throw new Error('nema lokalnog DEM-a (' + r.status + ')');
    const img = await (await self.GeoTIFF.fromArrayBuffer(await r.arrayBuffer())).getImage(0);
    const [ox, oy] = img.getOrigin(), [rx, ry] = img.getResolution();
    const data = (await img.readRasters({ samples: [0], interleave: false }))[0];
    self.postMessage({ ok: true, data, W: img.getWidth(), H: img.getHeight(), ox, oy, rx, ry }, [data.buffer]);
  } catch (err) { self.postMessage({ ok: false, greska: String(err && err.message || err) }); }
};
