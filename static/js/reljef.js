// Reljef (3D izgled) — sloj preko mape: višesmjerno sjenčenje, boja visina, nagibi i izohipse iz Terrarium DEM pločica.
// Računanje je u Web Workeru (reljef-worker.js + reljef-core.js; bez Workera isto u glavnoj niti), gotove pločice su u LRU-u.
// DEM pločice dolaze iz _getTerrariumTile (lokalni DEM → Cache Storage/offline područja → internet); z > 13 se uvećava bikubično.
// Offline područja: reljef-offline.js. UI: Karte → Podloga → „Reljef (3D izgled)” i stavka u izborniku slojeva (🗺).
(function (W) {
  'use strict';
  const KLJUC = 'usf_reljef', LRU_MAX = 100, DEM_MAX = 40, PARALELNO_DEM = 6;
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

  // ── DEM pločice: dekodiranje u metre + LRU; do 6 istovremenih zahtjeva ──
  const izvori = []; // dodatni izvori ispred Terrariuma (npr. lokalni LiDAR terrain-RGB MBTiles): async (z, x, y) → ImageBitmap|Image|null
  const demLru = new Map(), demUToku = new Map();
  let slobodno = PARALELNO_DEM; const red = [];
  const slot = () => (slobodno > 0 ? (slobodno--, Promise.resolve()) : new Promise(r => red.push(r)));
  const oslobodi = () => { const n = red.shift(); if (n) n(); else slobodno++; };
  let dekCv = null, dekCtx = null;
  function dekodiraj(bm) {
    if (!dekCv) { dekCv = document.createElement('canvas'); dekCv.width = dekCv.height = 256; dekCtx = dekCv.getContext('2d', { willReadFrequently: true }); }
    dekCtx.clearRect(0, 0, 256, 256); dekCtx.drawImage(bm, 0, 0, 256, 256);
    const d = dekCtx.getImageData(0, 0, 256, 256).data, e = new Float32Array(65536);
    for (let i = 0; i < 65536; i++) e[i] = d[i * 4] * 256 + d[i * 4 + 1] + d[i * 4 + 2] / 256 - 32768; // Terrarium
    return e;
  }
  function dem(z, x, y) {
    const k = Core().kljuc(z, x, y);
    if (demLru.has(k)) { const v = demLru.get(k); demLru.delete(k); demLru.set(k, v); return Promise.resolve(v); }
    if (demUToku.has(k)) return demUToku.get(k);
    const p = (async () => {
      await slot();
      try {
        let bm = null;
        for (const iz of izvori) { try { bm = await iz(z, x, y); } catch (e) { bm = null; } if (bm) break; }
        if (!bm && typeof _getTerrariumTile === 'function') bm = await _getTerrariumTile(z, x, y);
        if (!bm) return null;
        const e = dekodiraj(bm); if (bm.close) bm.close();
        return e;
      } finally { oslobodi(); }
    })().then(v => { demUToku.delete(k); if (v) { demLru.set(k, v); if (demLru.size > DEM_MAX) demLru.delete(demLru.keys().next().value); } return v; }, () => { demUToku.delete(k); return null; });
    demUToku.set(k, p);
    return p;
  }

  // ── Worker (ili glavna nit kao rezerva) ──
  let radnik, idc = 0; const cekaju = new Map();
  function radnikPokreni() {
    if (radnik !== undefined) return radnik;
    radnik = null;
    try {
      if (typeof Worker === 'undefined') return null;
      const w = new Worker('static/js/reljef-worker.js');
      w.onmessage = e => { const m = e.data, c = cekaju.get(m.id); if (!c) return; cekaju.delete(m.id); if (m.greska) c.rej(new Error(m.greska)); else c.res(m.bez ? null : { rgba: m.rgba, tanke: m.tanke, debele: m.debele, natpisi: m.natpisi }); };
      w.onerror = () => { // Worker se ne može učitati: sve što čeka ide u glavnu nit, dalje bez Workera
        radnik = null; try { w.terminate(); } catch (e) {}
        const c = [...cekaju.values()]; cekaju.clear();
        c.forEach(x => x.nit());
      };
      radnik = w;
    } catch (e) { radnik = null; }
    return radnik;
  }
  function izracunaj(z, x, y, grids) {
    return new Promise((res, rej) => {
      const nit = () => setTimeout(() => { try { res(Core().renderiraj(z, x, y, grids, opc())); } catch (e) { rej(e); } }, 0);
      const w = radnikPokreni();
      if (!w) { nit(); return; }
      const id = ++idc, kopije = {}, prij = [];
      for (const k in grids) { const c = grids[k].slice(); kopije[k] = c; prij.push(c.buffer); } // keš ostaje u glavnoj niti
      cekaju.set(id, { res, rej, nit });
      try { w.postMessage({ id, z, x, y, opc: opc(), grids: kopije }, prij); } catch (e) { cekaju.delete(id); nit(); }
    });
  }

  // ── Gotove pločice (rgba + segmenti + natpisi), LRU ──
  const rezLru = new Map();
  const rezDodaj = (k, v) => { rezLru.set(k, v); if (rezLru.size > LRU_MAX) rezLru.delete(rezLru.keys().next().value); };
  async function rezultat(z, x, y, el) {
    const hk = hash(), rk = z + '/' + x + '/' + y + '|' + hk;
    if (rezLru.has(rk)) { const v = rezLru.get(rk); rezLru.delete(rk); rezLru.set(rk, v); return v; }
    const P = Core().plan(z, x, y), grids = {}; let ima = false;
    await Promise.all(P.tiles.map(async t => { const g = await dem(t.z, t.x, t.y); if (g) { grids[t.key] = g; ima = true; } }));
    if (!ima) { statusBezPodataka(true); return null; }
    if (el && el._gone) return null; // pločica je u međuvremenu izašla iz pogleda
    const r = await izracunaj(z, x, y, grids);
    statusBezPodataka(false);
    if (r && hk === hash()) rezDodaj(rk, r);
    return r;
  }

  // ── Crtanje pločice: sjenčenje (uvećano na canvas), pa izohipse i natpisi vektorski (oštro i na gustim ekranima) ──
  let tmpCv = null, tmpCtx = null;
  function nacrtaj(cv, r) {
    const ctx = cv.getContext('2d'), sc = cv.width / 256;
    const OUT = Core().OUT, OFF = Core().OFF;
    if (!tmpCv) { tmpCv = document.createElement('canvas'); tmpCv.width = tmpCv.height = OUT; tmpCtx = tmpCv.getContext('2d'); }
    tmpCtx.putImageData(new ImageData(r.rgba, OUT, OUT), 0, 0);
    ctx.imageSmoothingEnabled = true; ctx.drawImage(tmpCv, -OFF * sc, -OFF * sc, OUT * sc, OUT * sc); // cijela slika (bez izvornog pravougaonika): ivice dobijaju prave susjede
    ctx.save(); ctx.scale(sc, sc); ctx.lineCap = 'round'; ctx.lineJoin = 'round';
    const linije = (a, boja, sirina) => {
      if (!a.length) return;
      ctx.strokeStyle = boja; ctx.lineWidth = sirina; ctx.beginPath();
      for (let i = 0; i < a.length; i += 4) { ctx.moveTo(a[i], a[i + 1]); ctx.lineTo(a[i + 2], a[i + 3]); }
      ctx.stroke();
    };
    linije(r.tanke, 'rgba(110,70,30,0.55)', 0.6);
    linije(r.debele, 'rgba(80,45,15,0.9)', 1.3);
    if (r.natpisi && r.natpisi.length) {
      ctx.font = 'bold 10px sans-serif'; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
      r.natpisi.forEach(n => {
        ctx.save(); ctx.translate(n.x, n.y); ctx.rotate(n.a);
        ctx.lineWidth = 3; ctx.strokeStyle = 'rgba(255,255,255,0.85)'; ctx.strokeText(n.t, 0, 0);
        ctx.fillStyle = '#5b3513'; ctx.fillText(n.t, 0, 0); ctx.restore();
      });
    }
    ctx.restore();
  }

  // ── Leaflet sloj ──
  let sloj = null;
  function napraviSloj() {
    if (typeof L === 'undefined' || typeof map === 'undefined') return null;
    if (!map.getPane('reljefPane')) { map.createPane('reljefPane'); const p = map.getPane('reljefPane'); p.style.zIndex = '325'; p.style.pointerEvents = 'none'; }
    const gust = (window.devicePixelRatio || 1) >= 1.5 ? 2 : 1;
    const Reljef = L.GridLayer.extend({
      createTile(c, done) {
        const cv = document.createElement('canvas'); cv.width = cv.height = 256 * gust;
        rezultat(c.z, c.x, c.y, cv).then(r => { if (r && !cv._gone) nacrtaj(cv, r); done(null, cv); }).catch(() => done(null, cv));
        return cv;
      }
    });
    const l = new Reljef({ pane: 'reljefPane', tileSize: 256, minZoom: 8, maxZoom: 22, opacity: S.op / 100, updateWhenIdle: true, updateWhenZooming: false, keepBuffer: 2, attribution: 'Visine: Terrarium (Mapzen/AWS Open Data)' });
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
    odgoda = setTimeout(() => { rezLru.clear(); if (sloj && S.on) sloj.redraw(); }, 150);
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
    posao = null; if (pr) pr.hidden = true; rezLru.clear(); listaPrikazi();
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
          const n = await O().obrisi(id); rezLru.clear(); listaPrikazi(); toast('🗑 Obrisano pločica: ' + n);
        }
      }
    });
    ['rlj-zmin', 'rlj-zmax'].forEach(id => { const e = $(id); if (e) e.addEventListener('change', aoiProcjena); });
    if (typeof map !== 'undefined') map.on('moveend', () => { const f = $('rlj-aoi-forma'); if (f && !f.hidden && aoi.mod === 'pogled') aoiProcjena(); });
  }

  // Keš visina je obrisan u Postavkama → spisak područja više ne važi
  function obrisanKes() { if (O()) O().resetSve(); demLru.clear(); rezLru.clear(); listaPrikazi(); }
  // Dodatni izvor visina (npr. LiDAR terrain-RGB MBTiles) ima prednost nad Terrariumom
  function registrujIzvor(fn) { if (typeof fn === 'function') izvori.unshift(fn); rezLru.clear(); demLru.clear(); }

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
