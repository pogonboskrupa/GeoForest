// Lokalni DEM (Copernicus GLO-30, 5 općina, static/data/dem_opcine.tif) —
// iz njega se prave Terrarium pločice kad nema interneta, pa nagib,
// ekspozicija, sjenčenje, profil i sjekačke linije rade i offline.
(function (root) {
  'use strict';

  const FAJL = 'static/data/dem_opcine.tif';
  const NODATA = -32768;
  const LIB = 'static/libs/geotiff.js';

  // geotiff.js se učitava tek kad zatreba (≈ 300 KB) — ne usporava pokretanje.
  let _libPromise = null;
  function ucitajLib() {
    if (root.GeoTIFF) return Promise.resolve(root.GeoTIFF);
    if (_libPromise) return _libPromise;
    _libPromise = new Promise((res, rej) => {
      const s = document.createElement('script');
      s.src = LIB;
      s.onload = () => root.GeoTIFF ? res(root.GeoTIFF) : rej(new Error('geotiff.js nije učitan'));
      s.onerror = () => { _libPromise = null; rej(new Error('geotiff.js nije dostupan')); };
      document.head.appendChild(s);
    });
    return _libPromise;
  }

  // Dekodiranje (deflate ~2,4 MB) ide u Web Worker (dem-worker.js); bez Workera (ili ako ne uspije) kao prije, u glavnoj niti.
  function uRadniku() {
    return new Promise((res, rej) => {
      let w;
      try { w = new Worker('static/js/dem-worker.js'); } catch (e) { rej(e); return; }
      const kraj = () => { try { w.terminate(); } catch (e) {} };
      const t = setTimeout(() => { kraj(); rej(new Error('istek dekodiranja DEM-a')); }, 60000);
      w.onmessage = (e) => { clearTimeout(t); kraj(); const m = e.data; if (m && m.ok) res({ data: m.data, W: m.W, H: m.H, ox: m.ox, oy: m.oy, rx: m.rx, ry: m.ry }); else rej(new Error(m && m.greska || 'DEM')); };
      w.onerror = (e) => { clearTimeout(t); kraj(); rej(new Error(e && e.message || 'Worker DEM-a')); };
      w.postMessage({ fajl: '../data/dem_opcine.tif' }); // putanja relativna prema static/js/
    });
  }
  async function uGlavnojNiti() {
    const G = await ucitajLib();
    const r = await fetch(FAJL);
    if (!r.ok) throw new Error('nema lokalnog DEM-a (' + r.status + ')');
    const img = await (await G.fromArrayBuffer(await r.arrayBuffer())).getImage(0);
    const [ox, oy] = img.getOrigin();
    const [rx, ry] = img.getResolution();
    const data = (await img.readRasters({ samples: [0], interleave: false }))[0];
    return { data, W: img.getWidth(), H: img.getHeight(), ox, oy, rx, ry };
  }
  let _dem = null;
  function ucitaj() {
    if (_dem) return _dem;
    _dem = (typeof Worker !== 'undefined' ? uRadniku().catch(() => uGlavnojNiti()) : uGlavnojNiti());
    _dem.catch(() => { _dem = null; });
    return _dem;
  }

  // Bilinearna visina (m) u WGS84 tački; null van obuhvata ili na nodata.
  function visina(d, lat, lon) {
    const fx = (lon - d.ox) / d.rx - 0.5, fy = (lat - d.oy) / d.ry - 0.5;
    const x0 = Math.floor(fx), y0 = Math.floor(fy);
    if (x0 < 0 || y0 < 0 || x0 + 1 >= d.W || y0 + 1 >= d.H) return null;
    const i = y0 * d.W + x0;
    const a = d.data[i], b = d.data[i + 1], c = d.data[i + d.W], e = d.data[i + d.W + 1];
    if (a === NODATA || b === NODATA || c === NODATA || e === NODATA) return null;
    const tx = fx - x0, ty = fy - y0;
    return (a * (1 - tx) + b * tx) * (1 - ty) + (c * (1 - tx) + e * tx) * ty;
  }

  function uObuhvatu(d, lat, lon) {
    return lon >= d.ox && lon <= d.ox + d.W * d.rx && lat <= d.oy && lat >= d.oy + d.H * d.ry;
  }

  // Terrarium RGBA za web-merkator pločicu z/x/y; null ako pločica nema
  // nijednu važeću visinu. Rupe (van općina) se pune najbližom visinom u redu,
  // da rub područja ne izgleda kao litica na karti nagiba.
  // puna=true: samo pločica potpuno unutar obuhvata DEM-a (bez rupa), inače null.
  // Visine (m) za web-merkator pločicu z/x/y kao Float32 256×256; null ako nema nijedne važeće.
  function visineXY(d, z, x, y, puna) {
    const n = 2 ** z, v = new Float32Array(256 * 256);
    if (puna) {
      const lonW = x / n * 360 - 180, lonE = (x + 1) / n * 360 - 180;
      const latN = Math.atan(Math.sinh(Math.PI * (1 - 2 * y / n))) * 180 / Math.PI;
      const latS = Math.atan(Math.sinh(Math.PI * (1 - 2 * (y + 1) / n))) * 180 / Math.PI;
      if (!uObuhvatu(d, latN, lonW) || !uObuhvatu(d, latS, lonE)) return null;
    }
    let ima = false;
    for (let py = 0; py < 256; py++) {
      const lat = Math.atan(Math.sinh(Math.PI * (1 - 2 * (y + (py + 0.5) / 256) / n))) * 180 / Math.PI;
      for (let px = 0; px < 256; px++) {
        const lon = (x + (px + 0.5) / 256) / n * 360 - 180;
        const h = visina(d, lat, lon);
        v[py * 256 + px] = h === null ? NaN : h;
        if (h !== null) ima = true;
      }
    }
    if (!ima) return null;
    if (puna) { for (let i = 0; i < v.length; i++) if (isNaN(v[i])) return null; }
    let zadnja = NaN;
    for (let i = 0; i < v.length; i++) { if (!isNaN(v[i])) zadnja = v[i]; else if (!isNaN(zadnja)) v[i] = zadnja; }
    zadnja = NaN;
    for (let i = v.length - 1; i >= 0; i--) { if (!isNaN(v[i])) zadnja = v[i]; else v[i] = zadnja; }
    return v;
  }
  function terrariumRGBA(d, z, x, y, puna) {
    const v = visineXY(d, z, x, y, puna); if (!v) return null;
    const out = new Uint8ClampedArray(256 * 256 * 4);
    for (let i = 0; i < v.length; i++) {
      const e = (isNaN(v[i]) ? 0 : v[i]) + 32768;
      out[i * 4] = Math.floor(e / 256); out[i * 4 + 1] = Math.floor(e) % 256;
      out[i * 4 + 2] = Math.round((e - Math.floor(e)) * 256) % 256; out[i * 4 + 3] = 255;
    }
    return out;
  }
  // Svaka pločica u svom zadatku (setTimeout 0): više pločica zaredom inače spoji računanje u jedan dugi zadatak i zaledi ekran
  const predah = () => new Promise(r => setTimeout(r, 0));
  async function terrariumPlocica(z, x, y, puna) {
    const d = await ucitaj();
    await predah();
    const rgba = terrariumRGBA(d, z, x, y, puna);
    if (!rgba) return null;
    const c = document.createElement('canvas');
    c.width = c.height = 256;
    c.getContext('2d').putImageData(new ImageData(rgba, 256, 256), 0, 0);
    return c;
  }
  // Isto u metrima (Reljef): bez Terrarium kodiranja i ponovnog dekodiranja
  async function visinePlocice(z, x, y, puna) { const d = await ucitaj(); await predah(); return visineXY(d, z, x, y, puna); }

  // Nagib (°) i ekspozicija (° od sjevera) u pikselu DEM-a — Horn 3×3 (isto
  // kao GDAL/QGIS "Slope"), manje osjetljiv na šum od prostih razlika.
  function nagibEkspozicija(d, ix, iy, lat) {
    if (ix < 1 || iy < 1 || ix >= d.W - 1 || iy >= d.H - 1) return null;
    const g = (x, y) => d.data[y * d.W + x];
    const z = [g(ix - 1, iy - 1), g(ix, iy - 1), g(ix + 1, iy - 1), g(ix - 1, iy), g(ix + 1, iy), g(ix - 1, iy + 1), g(ix, iy + 1), g(ix + 1, iy + 1)];
    if (z.includes(NODATA)) return null;
    const [a, b, c, dd, f, gg, h, i] = z;
    const mx = Math.abs(d.rx) * 111320 * Math.cos(lat * Math.PI / 180), my = Math.abs(d.ry) * 111132;
    const dzx = ((c + 2 * f + i) - (a + 2 * dd + gg)) / (8 * mx), dzy = ((a + 2 * b + c) - (gg + 2 * h + i)) / (8 * my);
    const nagib = Math.atan(Math.hypot(dzx, dzy)) * 180 / Math.PI;
    const eksp = (Math.atan2(-dzx, -dzy) * 180 / Math.PI + 360) % 360;
    return { nagib, eksp };
  }

  // Ćelija DEM-a u kojoj je tačka (za nagib tačke).
  function celija(d, lat, lon) {
    const ix = Math.floor((lon - d.ox) / d.rx), iy = Math.floor((lat - d.oy) / d.ry);
    return ix >= 0 && iy >= 0 && ix < d.W && iy < d.H ? { ix, iy } : null;
  }

  root.USFDem = { FAJL, NODATA, ucitajLib, ucitaj, visina, uObuhvatu, terrariumRGBA, terrariumPlocica, visinePlocice, visineXY, nagibEkspozicija, celija };
})(typeof window !== 'undefined' ? window : globalThis);
