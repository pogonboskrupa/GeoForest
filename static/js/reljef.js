// Reljef (3D izgled) — sloj preko mape: višesmjerno sjenčenje, boja visina, nagibi i izohipse iz Terrarium DEM pločica.
// Računanje je u Web Workeru (reljef-worker.js + reljef-core.js; bez Workera isto u glavnoj niti), gotove pločice su u LRU-u.
// DEM pločice dolaze iz _getTerrariumTile (lokalni DEM → Cache Storage/offline područja → internet); z > 13 se uvećava bikubično.
// Offline područja: reljef-offline.js. UI: Karte → Podloga → „Reljef (3D izgled)” i stavka u izborniku slojeva (🗺).
(function (W) {
  'use strict';
  const KLJUC = 'usf_reljef', DEM_MAX = 24, PARALELNO_DEM = 6, POSLANO_MAX = 80; // radnik drži 96 mreža — glavna nit pamti manje, pa je spisak uvijek podskup
  // Slabiji uređaj (≤ 4 jezgre ili ≤ 3 GB RAM-a): pločice u 1× gustoći i manji keš — manje memorije i posla po pločici
  const SLAB = W.USFUredjaj ? W.USFUredjaj.slab : ((navigator.hardwareConcurrency || 8) <= 4 || (navigator.deviceMemory || 8) <= 3);
  const GUST = SLAB ? 1 : ((window.devicePixelRatio || 1) >= 1.5 ? 2 : 1);
  const LRU_MAX = Math.min(100, Math.floor(32 * 1048576 / ((256 * GUST) ** 2 * 4))); // ≈ 32 MB gotovih pločica
  const ZAD = { on: false, op: 70, az: 0, egz: 1.5, izo: true, boja: true, nag: false };
  const Core = () => W.USFReljefCore;
  const $ = id => document.getElementById(id);
  const toast = m => { try { if (typeof showToast === 'function') showToast(m); } catch (e) {} };
  const esc = s => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

  const ucitaj = () => { try { return { ...ZAD, ...(JSON.parse(localStorage.getItem(KLJUC) || '{}') || {}) }; } catch (e) { return { ...ZAD }; } };
  let S = ucitaj();
  const snimi = () => { try { localStorage.setItem(KLJUC, JSON.stringify(S)); } catch (e) {} };
  const opc = () => ({ izohipse: S.izo, boja: S.boja, nagibi: S.nag, azimut: S.az, egz: S.egz });
  const hash = () => [S.izo ? 1 : 0, S.boja ? 1 : 0, S.nag ? 1 : 0, S.az, S.egz].join('|');

  // ── DEM pločice ──
  // Izvor vraća { bm: ImageBitmap } (dekodira ga Worker, bez rada u glavnoj niti), { f32 } (lokalni DEM direktno u metrima) ili null.
  const izvori = []; // dodatni izvori ispred Terrariuma (npr. lokalni LiDAR terrain-RGB MBTiles): async (z, x, y) → ImageBitmap|Image|null
  let slobodno = PARALELNO_DEM; const red = [];
  const slot = () => (slobodno > 0 ? (slobodno--, Promise.resolve()) : new Promise(r => red.push(r)));
  const oslobodi = () => { const n = red.shift(); if (n) n(); else slobodno++; };
  const nema = new Map(); // ključ → vrijeme: pločica nije dostupna (bez mreže van područja) — ne pitaj ponovo 30 s
  let dekCv = null, dekCtx = null;
  function dekodiraj(bm) {
    if (!dekCv) { dekCv = document.createElement('canvas'); dekCv.width = dekCv.height = 256; dekCtx = dekCv.getContext('2d', { willReadFrequently: true }); }
    dekCtx.clearRect(0, 0, 256, 256); dekCtx.drawImage(bm, 0, 0, 256, 256);
    const d = dekCtx.getImageData(0, 0, 256, 256).data, e = new Float32Array(65536);
    for (let i = 0; i < 65536; i++) e[i] = d[i * 4] * 256 + d[i * 4 + 1] + d[i * 4 + 2] / 256 - 32768; // Terrarium
    return e;
  }
  const jeBitmap = b => typeof ImageBitmap !== 'undefined' && b instanceof ImageBitmap;
  async function izvor(z, x, y) {
    await slot();
    try {
      for (const iz of izvori) { let b = null; try { b = await iz(z, x, y); } catch (e) {} if (b) return jeBitmap(b) ? { bm: b } : { f32: dekodiraj(b) }; }
      // lokalni DEM (5 općina): visine direktno u metrima, bez Terrarium PNG-a i dekodiranja
      if (W.USFDem && USFDem.visinePlocice && z >= 10) { const v = await USFDem.visinePlocice(z, x, y, true).catch(() => null); if (v) return { f32: v }; }
      const b = typeof _getTerrariumTile === 'function' ? await _getTerrariumTile(z, x, y) : null;
      if (!b) return null;
      if (jeBitmap(b)) return { bm: b };
      const f32 = dekodiraj(b); if (b.close) b.close(); return { f32 };
    } catch (e) { return null; } finally { oslobodi(); }
  }

  // ── Worker: drži keš mreža (96), dekodira PNG i crta gotovu pločicu (OffscreenCanvas) — glavna nit samo prikazuje ──
  let radnik, idc = 0; const cekaju = new Map(), poslano = new Map(), uToku = new Map();
  function radnikPokreni() {
    if (radnik !== undefined) return radnik;
    radnik = null;
    try {
      if (typeof Worker === 'undefined') return null;
      const w = new Worker('static/js/reljef-worker.js');
      w.onmessage = e => { const m = e.data, c = cekaju.get(m.id); if (!c) return; cekaju.delete(m.id); c.res(m); };
      w.onerror = () => { // Worker se ne može učitati: dalje sve u glavnoj niti
        radnik = null; try { w.terminate(); } catch (e) {}
        poslano.clear(); const c = [...cekaju.values()]; cekaju.clear(); c.forEach(x => x.res({ id: -1, pala: true }));
      };
      radnik = w;
    } catch (e) { radnik = null; }
    return radnik;
  }
  const oznaci = k => { poslano.delete(k); poslano.set(k, 1); if (poslano.size > POSLANO_MAX) poslano.delete(poslano.keys().next().value); };
  // Pošalji izvornu pločicu Workeru (jednom); false = nije dostupna
  function posalji(t) {
    if (poslano.has(t.key)) { oznaci(t.key); return Promise.resolve(true); }
    const n = nema.get(t.key); if (n && Date.now() - n < 30000) return Promise.resolve(false);
    if (uToku.has(t.key)) return uToku.get(t.key);
    const p = izvor(t.z, t.x, t.y).then(v0 => { let v = v0;
      uToku.delete(t.key);
      if (!v || !radnik) { if (!v) nema.set(t.key, Date.now()); else if (v.bm && v.bm.close) v.bm.close(); return false; }
      if (v.bm && typeof OffscreenCanvas === 'undefined') { const f = dekodiraj(v.bm); if (v.bm.close) v.bm.close(); v = { f32: f }; } // Worker bez OffscreenCanvasa ne može dekodirati
      if (v.bm) radnik.postMessage({ tip: 'dem', key: t.key, bm: v.bm }, [v.bm]);
      else radnik.postMessage({ tip: 'dem', key: t.key, f32: v.f32 }, [v.f32.buffer]);
      oznaci(t.key); nema.delete(t.key); return true;
    });
    uToku.set(t.key, p); return p;
  }
  const pitaj = (msg) => new Promise(res => { const id = ++idc; cekaju.set(id, { res }); radnik.postMessage({ ...msg, id }); });
  async function uRadniku(z, x, y, el) {
    const P = Core().plan(z, x, y);
    for (let pokusaj = 0; pokusaj < 3; pokusaj++) {
      const ok = await Promise.all(P.tiles.map(posalji));
      if (!radnik) return { pala: true };
      const kljucevi = P.tiles.filter((t, i) => ok[i]).map(t => t.key);
      if (!kljucevi.length) return { bez: true };
      if (el && el._gone) return { stalo: true };
      const m = await pitaj({ tip: 'crtaj', z, x, y, opc: opc(), kljucevi, gust: GUST });
      if (m.pala) return m;
      if (!m.trazi) return m;
      m.trazi.forEach(k => poslano.delete(k)); // Worker ih je izbacio iz keša — pošalji ponovo
    }
    return { bez: true };
  }
  // Rezerva bez Workera: sve u glavnoj niti (kao ranije)
  const demLru = new Map();
  async function uNiti(z, x, y) {
    const P = Core().plan(z, x, y), grids = {}; let ima = false;
    await Promise.all(P.tiles.map(async t => {
      let g = demLru.get(t.key);
      if (!g) { const v = await izvor(t.z, t.x, t.y); if (v) { g = v.f32 || dekodiraj(v.bm); if (v.bm && v.bm.close) v.bm.close(); demLru.set(t.key, g); if (demLru.size > DEM_MAX) demLru.delete(demLru.keys().next().value); } }
      if (g) { grids[t.key] = g; ima = true; }
    }));
    if (!ima) return null;
    await new Promise(r => setTimeout(r, 0));
    return Core().renderiraj(z, x, y, grids, opc());
  }

  // ── Gotove pločice u LRU-u: ImageBitmap iz Workera ili podaci (rezerva) ──
  const rezLru = new Map();
  const rezIzbaci = v => { if (v && v.bm && v.bm.close) try { v.bm.close(); } catch (e) {} };
  const rezDodaj = (k, v) => { rezLru.set(k, v); while (rezLru.size > LRU_MAX) { const s = rezLru.keys().next().value; rezIzbaci(rezLru.get(s)); rezLru.delete(s); } };
  const rezOcisti = () => { rezLru.forEach(rezIzbaci); rezLru.clear(); };
  async function rezultat(z, x, y, el) {
    const hk = hash(), rk = z + '/' + x + '/' + y + '|' + hk;
    if (rezLru.has(rk)) { const v = rezLru.get(rk); rezLru.delete(rk); rezLru.set(rk, v); return v; }
    let r = null;
    if (radnikPokreni()) {
      const m = await uRadniku(z, x, y, el);
      if (m.stalo) return null;
      if (m.bez) { statusBezPodataka(true); return null; }
      if (m.greska) return null;
      if (!m.pala) r = m.bm ? { bm: m.bm } : { rgba: m.rgba, tanke: m.tanke, debele: m.debele, natpisi: m.natpisi };
    }
    if (!r) { r = await uNiti(z, x, y); if (!r) { statusBezPodataka(true); return null; } }
    statusBezPodataka(false);
    if (hk === hash()) rezDodaj(rk, r); else { rezIzbaci(r); return null; }
    return r;
  }

  // ── Crtanje pločice (rezerva bez OffscreenCanvasa): sjenčenje uvećano na canvas, izohipse i natpisi vektorski ──
  let tmpCv = null, tmpCtx = null;
  function nacrtaj(cv, r) {
    const ctx = cv.getContext('2d');
    if (r.bm) { ctx.drawImage(r.bm, 0, 0, cv.width, cv.height); return; }
    const sc = cv.width / 256, OUT = Core().OUT, OFF = Core().OFF;
    if (!tmpCv) { tmpCv = document.createElement('canvas'); tmpCv.width = tmpCv.height = OUT; tmpCtx = tmpCv.getContext('2d'); }
    tmpCtx.putImageData(new ImageData(r.rgba, OUT, OUT), 0, 0);
    ctx.imageSmoothingEnabled = true; ctx.drawImage(tmpCv, -OFF * sc, -OFF * sc, OUT * sc, OUT * sc); // cijela slika: ivice dobijaju prave susjede
    Core().crtajLinije(ctx, r, sc);
  }

  // ── Leaflet sloj ──
  let sloj = null;
  function napraviSloj() {
    if (typeof L === 'undefined' || typeof map === 'undefined') return null;
    if (!map.getPane('reljefPane')) { map.createPane('reljefPane'); const p = map.getPane('reljefPane'); p.style.zIndex = '325'; p.style.pointerEvents = 'none'; }
    const Reljef = L.GridLayer.extend({
      createTile(c, done) {
        const cv = document.createElement('canvas'); cv.width = cv.height = 256 * GUST;
        rezultat(c.z, c.x, c.y, cv).then(r => { if (r && !cv._gone) nacrtaj(cv, r); done(null, cv); }).catch(() => done(null, cv));
        return cv;
      }
    });
    const l = new Reljef({ pane: 'reljefPane', tileSize: 256, minZoom: 8, maxZoom: 22, opacity: S.op / 100, updateWhenIdle: true, updateWhenZooming: false, keepBuffer: SLAB ? 1 : 2, attribution: 'Visine: Terrarium (Mapzen/AWS Open Data)' });
    l.on('tileunload', e => { if (e.tile) e.tile._gone = true; });
    return l;
  }
  function postavi(on) {
    S.on = !!on; snimi();
    if (S.on) { if (!sloj) sloj = napraviSloj(); if (sloj && !map.hasLayer(sloj)) sloj.addTo(map); }
    else if (sloj && map.hasLayer(sloj)) map.removeLayer(sloj);
    uiOsvjezi();
  }
  let odgoda = null;
  function preracunaj() { // parametri sjenčenja su se promijenili: stare pločice više ne važe
    clearTimeout(odgoda);
    odgoda = setTimeout(() => { rezOcisti(); if (sloj && S.on) sloj.redraw(); }, 150);
  }

  // ── UI (Karte → Podloga → Reljef) ──
  let bezPodataka = false;
  function statusBezPodataka(v) {
    if (v === bezPodataka) return; bezPodataka = v;
    const el = $('rlj-status'); if (!el) return;
    el.textContent = v ? 'Nema visinskih podataka za ovaj dio (bez interneta, van preuzetog područja). Preuzmi područje dok imaš vezu.' : '';
  }
  const smjerTxt = az => { const a = ((292.5 + az) % 360 + 360) % 360, st = ['S', 'SI', 'I', 'JI', 'J', 'JZ', 'Z', 'SZ']; return st[Math.round(a / 45) % 8] + ' (' + Math.round(a) + '°)'; };
  function uiOsvjezi() {
    const set = (id, v) => { const e = $(id); if (e) e.value = v; };
    const chk = (id, v) => { const e = $(id); if (e) e.checked = !!v; };
    chk('rlj-on', S.on); chk('rlj-izo', S.izo); chk('rlj-boja', S.boja); chk('rlj-nag', S.nag);
    set('rlj-op', S.op); set('rlj-az', S.az); set('rlj-eg', S.egz);
    const t = (id, v) => { const e = $(id); if (e) e.textContent = v; };
    t('rlj-op-v', S.op + ' %'); t('rlj-az-v', smjerTxt(S.az)); t('rlj-eg-v', '×' + S.egz);
    document.querySelectorAll('#layer-switch .ls-reljef button[data-rlj="sloj"]').forEach(b => b.classList.toggle('active', S.on));
  }
  function uiVeze() {
    const on = (id, ev, fn) => { const e = $(id); if (e) e.addEventListener(ev, fn); };
    on('rlj-on', 'change', e => postavi(e.target.checked));
    on('rlj-op', 'input', e => { S.op = +e.target.value; snimi(); if (sloj) sloj.setOpacity(S.op / 100); uiOsvjezi(); });
    on('rlj-az', 'input', e => { S.az = +e.target.value; snimi(); uiOsvjezi(); preracunaj(); });
    on('rlj-eg', 'input', e => { S.egz = +e.target.value; snimi(); uiOsvjezi(); preracunaj(); });
    on('rlj-izo', 'change', e => { S.izo = e.target.checked; snimi(); preracunaj(); });
    on('rlj-boja', 'change', e => { S.boja = e.target.checked; snimi(); preracunaj(); });
    on('rlj-nag', 'change', e => { S.nag = e.target.checked; snimi(); preracunaj(); });
  }
  // Stavka u izborniku slojeva (🗺): uključi/isključi + prečica na postavke
  function izbornik() {
    const box = $('layer-switch'); if (!box || box.querySelector('.ls-reljef')) return;
    const g = document.createElement('div'); g.className = 'ls-reljef';
    g.innerHTML = '<div class="ls-nasl">Preklopni sloj</div><div class="ls-red"><button type="button" data-rlj="sloj">⛰ Reljef (3D izgled)</button><button type="button" data-rlj="podesi" aria-label="Postavke reljefa" title="Postavke reljefa">⚙</button></div>';
    const off = box.querySelector('.ls-offline'); box.insertBefore(g, off || null);
    g.querySelector('[data-rlj="sloj"]').onclick = () => { postavi(!S.on); if (typeof _closeLayerSwitch === 'function') _closeLayerSwitch(); };
    g.querySelector('[data-rlj="podesi"]').onclick = () => {
      if (typeof _closeLayerSwitch === 'function') _closeLayerSwitch();
      if (typeof switchMainTab === 'function') switchMainTab('karte');
      const k = $('rlj-kart'); if (k && window.USFTabovi && USFTabovi.otvoriZa) USFTabovi.otvoriZa(k);
      setTimeout(() => { const kk = $('rlj-kart'); if (kk) kk.scrollIntoView({ behavior: 'smooth', block: 'start' }); }, 60);
    };
  }

  // ── Offline područja (UI) ──
  const O = () => W.USFReljefOff;
  let aoi = { mod: 'pogled', bbox: null, ring: null }, posao = null;
  const mb = b => (b / 1048576 >= 10 ? Math.round(b / 1048576) : (b / 1048576).toFixed(1).replace('.', ',')) + ' MB';
  const datum = t => new Date(t).toLocaleDateString('bs');
  function bboxPogleda() { const b = map.getBounds(); return [b.getWest(), b.getSouth(), b.getEast(), b.getNorth()]; }
  function bboxPrstena(ring) { let w = 180, s = 90, e = -180, n = -90; ring.forEach(q => { w = Math.min(w, q[1]); e = Math.max(e, q[1]); s = Math.min(s, q[0]); n = Math.max(n, q[0]); }); return [w, s, e, n]; }
  function zoomovi() { return [+($('rlj-zmin') || {}).value || 8, +($('rlj-zmax') || {}).value || 13]; }
  function aoiProcjena() {
    const el = $('rlj-aoi-proc'), st = $('rlj-aoi-start'); if (!el || !O()) return;
    if (aoi.mod === 'pogled') aoi.bbox = bboxPogleda();
    if (!aoi.bbox) { el.textContent = 'Nacrtaj poligon na karti.'; if (st) st.disabled = true; return; }
    const [zmin, zmax] = zoomovi(); if (zmax < zmin) { el.textContent = 'Najveći zoom mora biti ≥ najmanjeg.'; if (st) st.disabled = true; return; }
    const p = O().procjena(aoi.bbox, zmin, zmax, aoi.mod === 'poligon' ? aoi.ring : null);
    el.className = p.preveliko ? 'rlj-proc lose' : p.upozorenje ? 'rlj-proc upoz' : 'rlj-proc';
    el.textContent = p.preveliko
      ? `⛔ ${p.n} pločica — preveliko područje (najviše ${O().MAX_PLOCICA}). Smanji područje ili najveći zoom.`
      : `${p.n} pločica · ≈ ${mb(p.bajtova)}${p.upozorenje ? ' — veliko područje, preuzimanje će trajati i zauzeti memoriju' : ''}`;
    if (st) st.disabled = p.preveliko || p.n === 0;
  }
  function aoiForma(otvori) {
    const f = $('rlj-aoi-forma'), b = $('rlj-aoi-otvori'); if (!f) return;
    f.hidden = !otvori; if (b) b.hidden = otvori;
    if (otvori) { const z = $('rlj-zmin'); if (z && !z.options.length) { for (let i = O().Z_MIN; i <= 12; i++) z.add(new Option('z' + i, i)); z.value = 8; const m = $('rlj-zmax'); for (let i = 9; i <= O().Z_MAX; i++) m.add(new Option('z' + i, i)); m.value = 13; } aoiProcjena(); }
  }
  async function aoiPoligon() {
    if (!window.USFPrimka || !USFPrimka.nacrtaj) { toast('⚠ Crtanje nije dostupno'); return; }
    if (typeof switchMainTab === 'function') switchMainTab('karta');
    const ring = await USFPrimka.nacrtaj({ naslov: '⬇ Područje za preuzimanje reljefa', boja: '#38bdf8' });
    if (typeof switchMainTab === 'function') switchMainTab('karte');
    if (ring && ring.length >= 3) { aoi = { mod: 'poligon', ring, bbox: bboxPrstena(ring) }; } else if (aoi.mod === 'poligon' && !aoi.bbox) aoi.mod = 'pogled';
    prikaziMod(); aoiForma(true);
  }
  function prikaziMod() { document.querySelectorAll('#rlj-aoi-forma [data-aoi]').forEach(b => b.classList.toggle('on', b.dataset.aoi === aoi.mod)); }
  async function aoiStart() {
    if (posao) return;
    if (typeof navigator !== 'undefined' && navigator.onLine === false) { toast('⚠ Nema interneta — preuzimanje nije moguće'); return; }
    const [zmin, zmax] = zoomovi(); if (aoi.mod === 'pogled') aoi.bbox = bboxPogleda();
    const ring = aoi.mod === 'poligon' ? aoi.ring : null, p = O().procjena(aoi.bbox, zmin, zmax, ring);
    if (p.preveliko || !p.n) return;
    if (p.upozorenje && typeof _dlgConfirm === 'function' && !await _dlgConfirm(`Veliko područje: ${p.n} pločica (≈ ${mb(p.bajtova)}). Preuzimanje može potrajati. Nastaviti?`, { title: 'Preuzmi područje', okLabel: 'Preuzmi' })) return;
    const naziv = (($('rlj-aoi-naziv') || {}).value || '').trim().slice(0, 40) || ('Područje ' + (O().lista().length + 1));
    const rec = { id: 'a' + Date.now().toString(36), naziv, bbox: aoi.bbox, ring, zmin, zmax, n: p.n, bajtova: 0, datum: Date.now(), status: 'u toku' };
    O().azuriraj(rec); aoiForma(false); pokreni(rec);
  }
  async function pokreni(rec) {
    if (posao) { toast('ℹ Već traje jedno preuzimanje'); return; }
    const ctl = new AbortController(); posao = { id: rec.id, ctl };
    const pr = $('rlj-aoi-prog'), tr = $('rlj-aoi-traka'), tx = $('rlj-aoi-prog-t'); if (pr) pr.hidden = false; listaPrikazi();
    try {
      const r = await O().preuzmi(rec, { signal: ctl.signal, napredak: s => { const pct = s.n ? Math.round(s.gotovo / s.n * 100) : 0; if (tr) tr.style.width = pct + '%'; if (tx) tx.textContent = `${rec.naziv}: ${s.gotovo}/${s.n} pločica · ${mb(s.bajtova)}${s.gresaka ? ' · grešaka: ' + s.gresaka : ''}`; } });
      toast(r.otkazano ? '⏸ Preuzimanje prekinuto — možeš nastaviti' : r.gresaka ? `⚠ Preuzeto uz ${r.gresaka} grešaka — pritisni Nastavi` : `✅ Područje preuzeto (${mb(r.bajtova)})`);
    } catch (e) { toast('⚠ Preuzimanje: ' + (e.message || e)); }
    posao = null; if (pr) pr.hidden = true; rezOcisti(); nema.clear(); listaPrikazi();
  }
  function listaPrikazi() {
    const el = $('rlj-lista'); if (!el || !O()) return;
    const l = O().lista();
    el.innerHTML = l.length ? '<h4 class="rlj-h">Preuzeta područja</h4>' + l.map(r => {
      const radi = posao && posao.id === r.id, ok = r.status === 'gotovo';
      return `<div class="rlj-pod" data-id="${esc(r.id)}"><div class="rlj-pod-t"><b>${esc(r.naziv)}</b><small>${r.n} pločica · ${mb(r.bajtova || 0)} · z${r.zmin}–${r.zmax} · ${datum(r.datum)}</small><span class="rlj-st ${ok ? 'ok' : 'nije'}">${radi ? '⏳ preuzima se' : ok ? '✓ gotovo' : '⚠ nepotpuno'}</span></div>
        <div class="rlj-pod-a"><button type="button" data-a="zoom" aria-label="Na karti">🔍</button>${ok || radi ? '' : '<button type="button" data-a="nastavi">▶ Nastavi</button>'}<button type="button" data-a="bris" aria-label="Obriši" ${radi ? 'disabled' : ''}>🗑</button></div></div>`;
    }).join('') : '';
  }
  function aoiVeze() {
    const k = $('rlj-kart'); if (!k || !O()) return;
    k.addEventListener('click', async e => {
      const b = e.target.closest('button'); if (!b) return;
      if (b.id === 'rlj-aoi-otvori') { aoi = { mod: 'pogled', bbox: null, ring: null }; prikaziMod(); aoiForma(true); }
      else if (b.id === 'rlj-aoi-odustani') aoiForma(false);
      else if (b.id === 'rlj-aoi-start') aoiStart();
      else if (b.id === 'rlj-aoi-stop') { if (posao) posao.ctl.abort(); }
      else if (b.dataset.aoi === 'pogled') { aoi = { mod: 'pogled', bbox: null, ring: null }; prikaziMod(); aoiProcjena(); }
      else if (b.dataset.aoi === 'poligon') aoiPoligon();
      else if (b.dataset.a) {
        const id = (b.closest('.rlj-pod') || {}).dataset && b.closest('.rlj-pod').dataset.id, r = O().lista().find(x => x.id === id); if (!r) return;
        if (b.dataset.a === 'zoom') { try { map.fitBounds([[r.bbox[1], r.bbox[0]], [r.bbox[3], r.bbox[2]]], { padding: [20, 20] }); if (typeof switchMainTab === 'function') switchMainTab('karta'); } catch (er) {} }
        else if (b.dataset.a === 'nastavi') pokreni(r);
        else if (b.dataset.a === 'bris') {
          if (typeof _dlgConfirm === 'function' && !await _dlgConfirm(`Obrisati „${r.naziv}” (${mb(r.bajtova || 0)})? Pločice koje pokriva i drugo područje ostaju.`, { title: 'Obriši područje', danger: true, okLabel: 'Obriši' })) return;
          const n = await O().obrisi(id); rezOcisti(); listaPrikazi(); toast('🗑 Obrisano pločica: ' + n);
        }
      }
    });
    ['rlj-zmin', 'rlj-zmax'].forEach(id => { const e = $(id); if (e) e.addEventListener('change', aoiProcjena); });
    if (typeof map !== 'undefined') map.on('moveend', () => { const f = $('rlj-aoi-forma'); if (f && !f.hidden && aoi.mod === 'pogled') aoiProcjena(); });
  }

  // Keš visina je obrisan u Postavkama → spisak područja više ne važi
  function obrisanKes() { if (O()) O().resetSve(); demLru.clear(); rezOcisti(); poslano.clear(); nema.clear(); if (radnik) radnik.postMessage({ tip: 'ocisti' }); listaPrikazi(); }
  // Dodatni izvor visina (npr. LiDAR terrain-RGB MBTiles) ima prednost nad Terrariumom
  function registrujIzvor(fn) { if (typeof fn === 'function') izvori.unshift(fn); rezOcisti(); demLru.clear(); poslano.clear(); if (radnik) radnik.postMessage({ tip: 'ocisti' }); }

  function init() {
    uiVeze(); aoiVeze(); izbornik(); uiOsvjezi(); listaPrikazi();
    if (S.on) postavi(true);
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init); else init();

  // Faza 2 (MapLibre GL „3D pogled”, setTerrain): isti DEM izvor — vidi izvorDem; sloj se ne mijenja
  W.USFReljef = {
    postavi, jeUkljucen: () => S.on, stanje: () => ({ ...S }), registrujIzvor, obrisanKes,
    izvorDem: { tip: 'raster-dem', encoding: 'terrarium', tileSize: 256, maxzoom: Core().MAX_Z, url: 'https://s3.amazonaws.com/elevation-tiles-prod/terrarium/{z}/{x}/{y}.png' }
  };
})(window);
