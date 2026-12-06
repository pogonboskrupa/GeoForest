// Inventura šuma: učitane tačke (KML/KMZ) su centri primjernih ploha s koncentričnim krugovima.
// Svaka ploha ima centar iz fajla (tačna koordinata) i krug radijusa R (zadano 25 m) + opcione
// unutrašnje krugove. „Radi na krugu” prati GPS i stalno pokazuje udaljenost od centra, smjer
// prema centru i da li si unutar R — granica plohe se vidi i bez gledanja u kartu.
// localStorage `usf_inventura`: { r, unutra: [m…], skupovi: [{ id, naziv, vis, tacke: [{ id, n, la, lo, ext, st, t }] }] }.
(function () {
  'use strict';
  const KLJUC = 'usf_inventura';
  const R_ZAD = 25, GRANICA_M = 1.5; // radijus cijele plohe 25 m
  const UNUTRA_ZAD = [1.5, 2.5, 4.5, 5.5, 9, 15], PRAGOVI_ZAD = [0, 5, 10, 20, 30, 50, 80]; // taksaciona mjerenja: debljinska klasa (od cm) → radijus kruga (m); ≥ 80 cm = cijela ploha (25 m)
  const STARA_ZAD = JSON.stringify([[1.5, 2.5, 7, 9, 15], [5, 10, 20, 30, 50, 80]]); // v1.5.3–1.5.4 (nije korisnikov izbor)
  const RAZM_ZAD = 10000, RAZMJERE = [[0, 'Uvijek'], [1000, '1:1 000'], [2000, '1:2 000'], [5000, '1:5 000'], [10000, '1:10 000'], [15000, '1:15 000'], [20000, '1:20 000'], [25000, '1:25 000'], [50000, '1:50 000'], [100000, '1:100 000']], MAX_KRUGOVA = 400, MAX_NATPISA = 300;
  const esc = s => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const uid = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 7);
  const toast = t => { if (typeof showToast === 'function') showToast(t); };
  // decimalni zarez ručno — toLocaleString('bs') na nekim WebView-ima vraća tačku
  const fmtM = m => (m >= 1000 ? (m / 1000).toFixed(2).replace('.', ',') + ' km' : (m < 100 ? m.toFixed(1).replace('.', ',') : String(Math.round(m))) + ' m');

  // ── Geodezija (sferna Zemlja; na 25 m greška je ispod centimetra) ──
  const RZ = 6371008.8, rad = x => x * Math.PI / 180, deg = x => x * 180 / Math.PI;
  function udaljenost(la1, lo1, la2, lo2) {
    const dLa = rad(la2 - la1), dLo = rad(lo2 - lo1);
    const a = Math.sin(dLa / 2) ** 2 + Math.cos(rad(la1)) * Math.cos(rad(la2)) * Math.sin(dLo / 2) ** 2;
    return 2 * RZ * Math.asin(Math.min(1, Math.sqrt(a)));
  }
  function azimut(la1, lo1, la2, lo2) {
    const y = Math.sin(rad(lo2 - lo1)) * Math.cos(rad(la2));
    const x = Math.cos(rad(la1)) * Math.sin(rad(la2)) - Math.sin(rad(la1)) * Math.cos(rad(la2)) * Math.cos(rad(lo2 - lo1));
    return (deg(Math.atan2(y, x)) + 360) % 360;
  }
  const STRANE = ['S', 'SI', 'I', 'JI', 'J', 'JZ', 'Z', 'SZ'];
  const strana = az => STRANE[Math.round(az / 45) % 8];
  function krugTacke(la, lo, r, n = 72) {
    const d = r / RZ, la1 = rad(la), lo1 = rad(lo), out = [];
    for (let i = 0; i <= n; i++) {
      const b = 2 * Math.PI * i / n;
      const la2 = Math.asin(Math.sin(la1) * Math.cos(d) + Math.cos(la1) * Math.sin(d) * Math.cos(b));
      const lo2 = lo1 + Math.atan2(Math.sin(b) * Math.sin(d) * Math.cos(la1), Math.cos(d) - Math.sin(la1) * Math.sin(la2));
      out.push([deg(la2), deg(lo2)]);
    }
    return out;
  }
  function tackaNaKrugu(la, lo, r, az) {
    const d = r / RZ, la1 = rad(la), b = rad(az);
    const la2 = Math.asin(Math.sin(la1) * Math.cos(d) + Math.cos(la1) * Math.sin(d) * Math.cos(b));
    return [deg(la2), deg(rad(lo) + Math.atan2(Math.sin(b) * Math.sin(d) * Math.cos(la1), Math.cos(d) - Math.sin(la1) * Math.sin(la2)))];
  }
  // Položaj u odnosu na plohu radijusa r: unutra / na granici (± GRANICA_M) / vani
  function stanje(d, r) { return d < r - GRANICA_M ? 'unutra' : d <= r + GRANICA_M ? 'granica' : 'vani'; }
  // „7; 12,5” / „7, 12.62” → [7, 12.5, 12.62]: razdvaja „;”, razmak ili „, ” (zarez bez razmaka = decimalni); samo 0 < x < R
  function parsirajKrugove(txt, r) {
    return [...new Set(String(txt || '').trim().split(/\s*;\s*|,\s+|\s+/).map(x => parseFloat(String(x).replace(',', '.'))).filter(x => Number.isFinite(x) && x > 0 && x < r))].sort((a, b) => a - b);
  }

  // ── Stanje ──
  function citaj() {
    try {
      const v = JSON.parse(localStorage.getItem(KLJUC) || 'null');
      if (v && Array.isArray(v.skupovi)) {
        const d = { r: R_ZAD, unutra: [], odjeli: [], aktOdj: null, razm: RAZM_ZAD, vid: true, centri: false, samoOdj: false, ...v };
        if (JSON.stringify([v.unutra, v.pragovi]) === STARA_ZAD) { d.unutra = UNUTRA_ZAD.slice(); d.pragovi = PRAGOVI_ZAD.slice(); } // stara zadana šema → tabela taksacionih mjerenja
        else if (!Array.isArray(v.pragovi) && !(v.unutra || []).length) { d.unutra = UNUTRA_ZAD.filter(x => x < d.r); d.pragovi = PRAGOVI_ZAD.slice(0, d.unutra.length + 1); } // stara inventura bez krugova: nova zadana šema
        return d;
      }
    } catch (e) {}
    return { r: R_ZAD, unutra: UNUTRA_ZAD.slice(), pragovi: PRAGOVI_ZAD.slice(), skupovi: [], odjeli: [], aktOdj: null, razm: RAZM_ZAD, vid: true };
  }
  let S = citaj();
  function pisi() { try { localStorage.setItem(KLJUC, JSON.stringify(S)); return true; } catch (e) { toast('⚠ Nema mjesta za spremanje inventure'); return false; } }
  // „Sakrij krugove izvan odjela”: dok je odjel aktivan, vide se (i hvataju dodir) samo njegovi krugovi; za vrijeme izbora krugova odjela se ne primjenjuje
  const samoOdjelAktivan = () => !!(S.samoOdj && !selOn && (S.odjeli || []).some(o => o.id === S.aktOdj));
  // Filter poligonom je privremen (samo u memoriji): krugovi izvan nacrtanog poligona se ne crtaju niti hvataju dodir.
  // Prikaz krugova: prekidač (S.vid) + najsitnija razmjera na kojoj se još crtaju (S.razm = nazivnik, 0 = uvijek).
  // Centri (tačke) ostaju vidljivi i kad su krugovi sakriveni zbog razmjere; prekidač sakriva sve.
  const razmjera = () => { try { return _razmjera(); } catch (e) { return 1; } };
  const krugVidljiv = () => S.vid !== false && (!S.razm || razmjera() <= S.razm);
  let filt = null, crtamFilter = false; // dok se crta obuhvat, krugovi se ne crtaju — vidi se samo teren ispod
  function uPoligonu(la, lo, ring) {
    let u = false;
    for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
      const [ai, oi] = ring[i], [aj, oj] = ring[j];
      if ((ai > la) !== (aj > la) && lo < (oj - oi) * (la - ai) / (aj - ai) + oi) u = !u;
    }
    return u;
  }
  const sveTacke = () => S.skupovi.filter(s => s.vis !== false).flatMap(s => s.tacke.map(t => ({ t, s }))).filter(x => !filt || uPoligonu(x.t.la, x.t.lo, filt)).filter(x => !samoOdjelAktivan() || x.t.odj === S.aktOdj);
  // ── Odjeli i brojevi krugova: korisnik otvori odjel (u kojem snima) pa krugovima daje brojeve redom kojim ide;
  //    put kretanja = brojevi po redu (strelice između uzastopnih krugova). t.odj = id odjela, t.br = broj (tekst), t.bt = kad je dat.
  const ODJ_BOJE = ['#38bdf8', '#f472b6', '#a3e635', '#fb923c', '#c084fc', '#facc15', '#2dd4bf', '#f87171'];
  const odjel = id => (S.odjeli || []).find(o => o.id === id);
  const brBroj = b => { const n = parseFloat(String(b).replace(',', '.')); return Number.isFinite(n) ? n : Infinity; };
  const poBroju = (a, b) => brBroj(a.br) - brBroj(b.br) || String(a.br).localeCompare(String(b.br), 'bs', { numeric: true });
  const krugoviOdjela = oid => S.skupovi.flatMap(s => s.tacke).filter(t => t.odj === oid && t.br != null && t.br !== '').sort(poBroju);
  function sljedeciBroj(oid) { const n = krugoviOdjela(oid).map(t => brBroj(t.br)).filter(Number.isFinite); return n.length ? Math.floor(Math.max(...n)) + 1 : 1; }
  const nadjiT = id => { for (const s of S.skupovi) { const t = s.tacke.find(x => x.id === id); if (t) return { t, s }; } return null; };
  const gps = () => (typeof lastP !== 'undefined' && lastP && Number.isFinite(lastP.la) ? lastP : null);

  // ── Učitavanje KML/KMZ: tačke (i centri poligona ako fajl ima samo krugove-poligone) ──
  function tackeIzKml(txt) {
    const doc = typeof _kmlParseDoc === 'function' ? _kmlParseDoc(txt) : new DOMParser().parseFromString(txt, 'text/xml');
    const out = [];
    const koord = s => (s || '').trim().split(/\s+/).map(c => c.split(',').map(Number)).filter(p => p.length >= 2 && Number.isFinite(p[0]) && Number.isFinite(p[1]));
    doc.querySelectorAll('Placemark').forEach((pm, i) => {
      const ime = pm.querySelector('name')?.textContent?.trim() || '';
      const ext = typeof _parseKmlExtData === 'function' ? _parseKmlExtData(pm) : {};
      const tc = [...pm.querySelectorAll('Point coordinates')].map(c => koord(c.textContent)[0]).filter(Boolean);
      if (!tc.length) {
        // poligon (npr. već nacrtan krug): centar = prosjek tačaka vanjskog prstena bez zadnje (ponovljene)
        const pr = koord(pm.querySelector('outerBoundaryIs coordinates, Polygon coordinates')?.textContent);
        if (pr.length >= 3) { const p = pr.slice(0, -1); tc.push([p.reduce((a, q) => a + q[0], 0) / p.length, p.reduce((a, q) => a + q[1], 0) / p.length]); }
      }
      const oznaka = ime || ext.BROJ || ext.Broj || ext.broj || ext.ID || ext.id || ext.PLOHA || ext.ploha || ('Ploha ' + (i + 1));
      tc.forEach((p, j) => out.push({ id: uid(), n: String(oznaka) + (tc.length > 1 ? '·' + (j + 1) : ''), la: p[1], lo: p[0], ext }));
    });
    return out;
  }
  async function ucitaj(e) {
    const files = [...(e.target.files || [])]; e.target.value = '';
    for (const f of files) {
      try {
        let txt;
        if (/\.kmz$/i.test(f.name)) { if (typeof _kmzExtractKml !== 'function') throw new Error('KMZ nije podržan'); txt = await _kmzExtractKml(await f.arrayBuffer()); }
        else txt = await f.text();
        const tacke = tackeIzKml(txt);
        if (!tacke.length) { toast('⚠ U „' + f.name + '” nema tačaka'); continue; }
        const naziv = f.name.replace(/\.(kml|kmz)$/i, '');
        const stari = S.skupovi.find(s => s.naziv === naziv);
        if (stari) {
          // ponovni uvoz istog fajla: zadrži stanje snimanja po nazivu plohe
          const st = new Map(stari.tacke.map(t => [t.n, t]));
          stari.tacke = tacke.map(t => { const o = st.get(t.n); return o ? { ...t, st: o.st, t: o.t } : t; });
        } else S.skupovi.push({ id: uid(), naziv, vis: true, tacke });
        if (!pisi()) return;
        toast('✅ ' + naziv + ': ' + tacke.length + (tacke.length === 1 ? ' ploha' : ' ploha'));
        zumSkup((stari || S.skupovi[S.skupovi.length - 1]).id, false);
      } catch (err) { toast('⚠ ' + f.name + ': ' + (err.message || err)); }
    }
    crtaj(); render();
  }

  // ── Karta ──
  let grp = null, ren = null, natpisi = null, aktivni = null, aktGrp = null, tajmer = 0;
  function pripremi() {
    if (grp || typeof map === 'undefined') return !!grp;
    map.createPane('inventuraPane'); map.getPane('inventuraPane').style.zIndex = '416'; map.getPane('inventuraPane').style.pointerEvents = 'none';
    ren = L.canvas({ pane: 'inventuraPane', padding: 0.25 });
    grp = L.layerGroup().addTo(map); natpisi = L.layerGroup().addTo(map); aktGrp = L.layerGroup().addTo(map);
    map.on('moveend zoomend', crtaj);
    return true;
  }
  const BOJA = t => (t.st === 'snimljeno' ? '#22c55e' : '#f97316');
  function crtaj() {
    if (!pripremi()) return;
    grp.clearLayers(); natpisi.clearLayers();
    if (crtamFilter) { aktGrp.clearLayers(); return; }
    const sve = sveTacke(); if (!sve.length) return;
    const z = map.getZoom(), gr = map.getBounds().pad(0.3), r = S.r, kv = krugVidljiv();
    let nK = 0, nN = 0;
    for (const { t } of sve) {
      const ll = L.latLng(t.la, t.lo), c = BOJA(t), akt = aktivni === t.id;
      if (kv && nK < MAX_KRUGOVA && gr.contains(ll) && !akt) {
        nK++;
        const k = krugTacke(t.la, t.lo, r);
        const od = t.odj && odjel(t.odj), izab = selOn && sel.has(t.id);
        L.polygon(k, { renderer: ren, pane: 'inventuraPane', color: izab ? '#ffffff' : od ? od.boja : '#ffffff', weight: izab ? 9 : od ? 7 : 5, opacity: izab || od ? 0.9 : 0.7, fill: false, interactive: false }).addTo(grp);
        L.polygon(k, { renderer: ren, pane: 'inventuraPane', color: izab ? (selOdj ? selOdj.boja : '#facc15') : c, weight: izab ? 4 : 2.5, opacity: 0.95, fillColor: izab ? (selOdj ? selOdj.boja : '#facc15') : c, fillOpacity: izab ? 0.35 : 0.07, interactive: false }).addTo(grp);
        if (izab) L.marker(ll, { pane: 'inventuraPane', interactive: false, keyboard: false, icon: L.divIcon({ className: '', iconSize: [0, 0], html: '<span class="inv-izab">✓</span>' }) }).addTo(natpisi);
        S.unutra.forEach(ru => L.polygon(krugTacke(t.la, t.lo, ru, 48), { renderer: ren, pane: 'inventuraPane', color: c, weight: 1.5, opacity: 0.8, dashArray: '5,5', fill: false, interactive: false }).addTo(grp));
      }
      if (!akt && S.vid !== false && (kv || S.centri) && gr.contains(ll)) L.circleMarker(ll, { renderer: ren, pane: 'inventuraPane', radius: kv ? 5 : 4, color: '#ffffff', weight: 2, fillColor: c, fillOpacity: 1, interactive: false }).addTo(grp);
      // natpis = SAMO broj koji je korisnik dao (nazivi iz KML-a se ne prikazuju)
      if (t.br != null && t.br !== '' && kv && nN < MAX_NATPISA && gr.contains(ll)) {
        nN++;
        const o = odjel(t.odj);
        L.marker(ll, { pane: 'inventuraPane', interactive: false, keyboard: false, icon: L.divIcon({ className: '', iconSize: [0, 0], html: `<span class="inv-br" style="--c:${o ? o.boja : '#facc15'}">${esc(t.br)}</span>` }) }).addTo(natpisi);
      }
    }
    crtajPut();
    crtajAktivni(); vidCip(); odjCip();
  }
  // Put kretanja po odjelu: linija između uzastopno obrojčanih krugova i strelica na sredini svakog odsječka
  function crtajPut() {
    if (!krugVidljiv()) return;
    const vidljivi = new Set(sveTacke().map(x => x.t.id)), gr = map.getBounds().pad(0.5);
    (S.odjeli || []).forEach(o => {
      const k = krugoviOdjela(o.id).filter(t => vidljivi.has(t.id));
      for (let i = 1; i < k.length; i++) {
        const a = k[i - 1], b = k[i];
        if (!gr.contains([a.la, a.lo]) && !gr.contains([b.la, b.lo])) continue;
        L.polyline([[a.la, a.lo], [b.la, b.lo]], { renderer: ren, pane: 'inventuraPane', color: '#111827', weight: 6, opacity: 0.45, interactive: false }).addTo(grp);
        L.polyline([[a.la, a.lo], [b.la, b.lo]], { renderer: ren, pane: 'inventuraPane', color: o.boja, weight: 3, opacity: 0.95, interactive: false }).addTo(grp);
        const pa = map.latLngToLayerPoint([a.la, a.lo]), pb = map.latLngToLayerPoint([b.la, b.lo]);
        if (pa.distanceTo(pb) < 40) continue; // prekratko za strelicu na ovom zumu
        const ug = Math.atan2(pb.y - pa.y, pb.x - pa.x) * 180 / Math.PI;
        L.marker([(a.la + b.la) / 2, (a.lo + b.lo) / 2], { pane: 'inventuraPane', interactive: false, keyboard: false, icon: L.divIcon({ className: '', iconSize: [0, 0], html: `<span class="inv-str" style="--c:${o.boja};transform:translate(-50%,-50%) rotate(${ug.toFixed(0)}deg)"></span>` }) }).addTo(natpisi);
      }
    });
  }
  // Aktivna ploha: debeo krug, unutrašnji krugovi s oznakama, križ u centru i linija od mene do centra
  function crtajAktivni() {
    if (!aktGrp) return;
    aktGrp.clearLayers();
    const x = aktivni && nadjiT(aktivni); if (!x) return;
    const { t } = x, r = S.r, c = '#facc15';
    const k = krugTacke(t.la, t.lo, r, 120);
    L.polygon(k, { renderer: ren, pane: 'inventuraPane', color: '#111827', weight: 8, opacity: 0.55, fill: false, interactive: false }).addTo(aktGrp);
    L.polygon(k, { renderer: ren, pane: 'inventuraPane', color: c, weight: 4, opacity: 1, fillColor: c, fillOpacity: 0.1, interactive: false }).addTo(aktGrp);
    const radijusi = [...S.unutra, r];
    radijusi.forEach((ru, i) => {
      if (ru !== r) L.polygon(krugTacke(t.la, t.lo, ru, 72), { renderer: ren, pane: 'inventuraPane', color: c, weight: 2, opacity: 0.95, dashArray: '6,5', fill: false, interactive: false }).addTo(aktGrp);
      // oznake na različitim smjerovima (vanjski krug istok, unutrašnji prema jugoistoku) da se ne preklapaju
      const [la, lo] = tackaNaKrugu(t.la, t.lo, ru, 90 + (radijusi.length - 1 - i) * 40);
      L.marker([la, lo], { pane: 'inventuraPane', interactive: false, keyboard: false, icon: L.divIcon({ className: '', iconSize: [0, 0], html: `<span class="inv-r">${String(ru).replace('.', ',')} m</span>` }) }).addTo(aktGrp);
    });
    L.marker([t.la, t.lo], { pane: 'inventuraPane', interactive: false, keyboard: false, icon: L.divIcon({ className: '', iconSize: [0, 0], html: '<span class="inv-centar"></span>' }) }).addTo(aktGrp);
    const p = gps();
    if (p) L.polyline([[p.la, p.lo], [t.la, t.lo]], { renderer: ren, pane: 'inventuraPane', color: '#ffffff', weight: 3, opacity: 0.95, dashArray: '2,7', lineCap: 'round', interactive: false }).addTo(aktGrp);
  }

  const oznaka = t => { const o = odjel(t.odj); return t.br != null && t.br !== '' ? (o ? o.naziv + ' · ' : '') + 'krug ' + t.br : 'Krug ' + t.n; };
  // ── Rad na krugu: traka s udaljenošću od centra (osvježava se svake sekunde iz GPS-a) ──
  function traka() {
    let el = document.getElementById('inv-rad');
    if (!el) {
      el = document.createElement('div'); el.id = 'inv-rad'; el.setAttribute('role', 'status'); el.setAttribute('aria-live', 'polite');
      document.body.appendChild(el);
      el.addEventListener('click', e => {
        const b = e.target.closest('[data-a]'); if (!b) return;
        const a = b.dataset.a;
        if (a === 'kraj') zavrsi();
        else if (a === 'snim') { snimljeno(aktivni); osvjezi(); }
        else if (a === 'cen') { const x = nadjiT(aktivni); if (x) map.setView([x.t.la, x.t.lo], Math.max(map.getZoom(), 18)); }
        else if (a === 'sljed') sljedeca();
        else if (a === 'obr') obrazac(aktivni);
      });
    }
    return el;
  }
  function osvjezi() {
    const x = aktivni && nadjiT(aktivni), el = document.getElementById('inv-rad');
    if (!x || !el) return;
    const { t } = x, r = S.r, p = gps();
    let glavno, klasa = 'ceka', smjer = '', dod = '';
    if (!p) { glavno = '<b class="ir-d">…</b><span class="ir-st">čekam GPS signal</span>'; }
    else {
      const d = udaljenost(p.la, p.lo, t.la, t.lo), st = stanje(d, r), az = azimut(p.la, p.lo, t.la, t.lo);
      klasa = st;
      const opis = st === 'unutra' ? `✓ unutar plohe · do granice ${fmtM(r - d)}` : st === 'granica' ? '◐ na granici plohe' : `✕ izvan plohe · ${fmtM(d - r)} dalje od granice`;
      const h = typeof _compassHeading !== 'undefined' && _compassHeading != null ? _compassHeading : null;
      const rot = h != null ? az - h : az; // strelica gleda sjever; s kompasom strelica pokazuje stvarni smjer; bez njega = azimut od sjevera
      smjer = `<svg class="ir-str" viewBox="0 0 24 24" style="transform:rotate(${rot.toFixed(0)}deg)" aria-hidden="true"><path d="M12 2 20 21 12 16.5 4 21z"/></svg>`;
      glavno = `<b class="ir-d">${fmtM(d)}</b><span class="ir-st">${opis}</span>`;
      dod = `<small>Centar: ${Math.round(az)}° ${strana(az)}${h == null ? ' (od sjevera)' : ''} · GPS ±${Math.round(p.ac || 0)} m${S.unutra.length ? ' · ' + S.unutra.map(ru => (d <= ru ? '●' : '○') + ' ' + String(ru).replace('.', ',')).join('  ') : ''}</small>`;
    }
    el.className = 'inv-rad ' + klasa;
    el.innerHTML = `<div class="ir-gl"><span class="ir-n">◎ ${esc(oznaka(t))} <em>R ${r} m</em></span>${smjer}</div>
      <div class="ir-sr">${glavno}</div>${dod}
      <div class="ir-akc"><button data-a="cen">🎯 Centar</button><button data-a="snim" class="${t.st === 'snimljeno' ? 'ok' : ''}">${t.st === 'snimljeno' ? '✓ Snimljeno' : '☐ Snimljeno'}</button><button data-a="obr">📝 Stabla${(t.stabla || []).length ? ' ' + t.stabla.length : ''}</button><button data-a="sljed">⏭ Sljedeća</button><button data-a="kraj">✕</button></div>`;
    crtajAktivni();
  }
  function radi(id) {
    const x = nadjiT(id); if (!x) return;
    if (x.s.vis === false) x.s.vis = true;
    aktivni = id; pisi();
    if (typeof gpsOn !== 'undefined' && !gpsOn && typeof startGPS === 'function') startGPS();
    try { map.closePopup(); } catch (e) {}
    if (typeof switchMainTab === 'function') switchMainTab('karta');
    traka(); document.body.classList.add('inv-on');
    clearInterval(tajmer); tajmer = setInterval(osvjezi, 1000);
    const p = gps();
    // obje tačke (ja i centar) u kadru, ili sam krug ako sam daleko/bez GPS-a
    const b = L.latLngBounds(krugTacke(x.t.la, x.t.lo, S.r, 8));
    if (p && udaljenost(p.la, p.lo, x.t.la, x.t.lo) < 400) b.extend([p.la, p.lo]);
    map.fitBounds(b, { padding: [60, 60], maxZoom: 19 });
    crtaj(); osvjezi();
  }
  function zavrsi() {
    aktivni = null; clearInterval(tajmer); tajmer = 0;
    document.getElementById('inv-rad')?.remove(); document.body.classList.remove('inv-on');
    crtaj(); render();
  }
  function snimljeno(id) {
    const x = nadjiT(id); if (!x) return;
    x.t.st = x.t.st === 'snimljeno' ? null : 'snimljeno'; x.t.t = Date.now();
    pisi(); crtaj(); render();
    toast(x.t.st ? '✓ ' + oznaka(x.t) + ' snimljen' : '↺ ' + oznaka(x.t) + ' vraćen na nesnimljeno');
  }
  // najbliža nesnimljena ploha (od GPS-a, inače od centra karte), bez trenutne
  function najbliza(osim) {
    const p = gps(), c = p ? { la: p.la, lo: p.lo } : (() => { const m = map.getCenter(); return { la: m.lat, lo: m.lng }; })();
    let naj = null, nd = Infinity;
    for (const { t } of sveTacke()) { if (t.id === osim || t.st === 'snimljeno') continue; const d = udaljenost(c.la, c.lo, t.la, t.lo); if (d < nd) { nd = d; naj = t; } }
    return naj;
  }
  function sljedeca() { const t = najbliza(aktivni); if (t) radi(t.id); else toast('✓ Sve plohe su snimljene'); }

  // ── Krugovi odjela: granice odjela (KML „Granice taksacije”) već znaju koji su krugovi unutra — automatski prijedlog,
  //    pa korisnik dodirom dodaje/uklanja krugove (višestruki izbor) i potvrdi sa „Gotovo”. t.odj = pripada odjelu (broj nije obavezan).
  let selOn = false, sel = new Set(), selOdj = null, selRes = null;
  const clanovi = oid => S.skupovi.flatMap(s => s.tacke).filter(t => t.odj === oid);
  function poligoniOdjela(naziv, t) {
    let sva = []; try { sva = typeof _kmlPoligoniOdabir === 'function' ? _kmlPoligoniOdabir() : []; } catch (e) {}
    const bez0 = x => String(x || '').trim().replace(/^0+(?=\d)/, '');
    const m = /(\d+)/.exec(naziv || ''); let br = m ? bez0(m[1]) : '';
    let r = br ? sva.filter(x => bez0(x.odjel) === br) : [];
    if (!r.length && t) { // naziv bez broja: odjel poligona ispod kruga
      const pod = sva.filter(x => uPoligonu(t.la, t.lo, x.ring));
      if (pod.length) { br = bez0(pod[0].odjel); r = br ? sva.filter(x => bez0(x.odjel) === br) : pod; }
    }
    return r.map(x => x.ring);
  }
  const uBilo = (t, prsteni) => prsteni.some(r => uPoligonu(t.la, t.lo, r));
  async function izborKrugova(o, t, novi) {
    const prst = poligoniOdjela(o.naziv, t), nadjeni = prst.length ? sveTacke().map(x => x.t).filter(q => uBilo(q, prst)) : [];
    let izbor = 'dodir';
    if (novi && typeof _dlgActions === 'function') {
      const i = await _dlgActions('Krugovi odjela „' + o.naziv + '”', [
        { label: prst.length ? '🎯 Automatski: ' + nadjeni.length + ' krugova unutar granice odjela' : '🎯 Granica odjela nije pronađena (učitaj „Granice taksacije”)' },
        { label: '👆 Biraj krugove dodirom' }, { label: 'Preskoči — dodajem poslije' }]);
      if (i === 0 && prst.length) izbor = 'auto'; else if (i === 1) izbor = 'dodir'; else return;
    }
    sel = new Set(clanovi(o.id).map(q => q.id));
    if (izbor === 'auto') nadjeni.forEach(q => sel.add(q.id));
    selOn = true; selOdj = o; numOn = false; numTraka();
    if (typeof switchMainTab === 'function') switchMainTab('karta');
    if (izbor === 'auto' && nadjeni.length) { try { map.fitBounds(L.latLngBounds(nadjeni.map(q => [q.la, q.lo])).pad(0.2), { maxZoom: 18 }); } catch (e) {} }
    selTraka(); crtaj();
    return new Promise(res => { selRes = res; });
  }
  function selKraj(potvrdi) {
    const o = selOdj; if (!o) return;
    if (potvrdi) {
      let dod = 0, uk = 0;
      S.skupovi.forEach(s => s.tacke.forEach(t => {
        if (sel.has(t.id)) { if (t.odj !== o.id) { t.odj = o.id; dod++; } }
        else if (t.odj === o.id && (t.br == null || t.br === '')) { t.odj = null; uk++; } // obrojčani ostaju u odjelu
      }));
      pisi(); toast('✓ ' + o.naziv + ': ' + clanovi(o.id).length + ' krugova' + (dod || uk ? ' (+' + dod + ' / −' + uk + ')' : ''));
    }
    selOn = false; selOdj = null; sel = new Set(); document.getElementById('inv-sel')?.remove(); document.body.classList.remove('inv-sel-on');
    crtaj(); render();
    const r = selRes; selRes = null; if (r) r();
  }
  function selToggle(t) { if (sel.has(t.id)) sel.delete(t.id); else sel.add(t.id); crtaj(); selTraka(); }
  async function selPoligon() {
    if (!window.USFPrimka || !USFPrimka.nacrtaj) return;
    const ring = await USFPrimka.nacrtaj({ naslov: '◱ Poligon — krugovi unutra se dodaju u odjel', boja: selOdj ? selOdj.boja : '#facc15' });
    if (!ring || ring.length < 3) return;
    const n0 = sel.size; sveTacke().forEach(({ t }) => { if (uPoligonu(t.la, t.lo, ring)) sel.add(t.id); });
    toast('+' + (sel.size - n0) + ' krugova'); crtaj(); selTraka();
  }
  function selTraka() {
    let el = document.getElementById('inv-sel');
    if (!selOn || !selOdj) { el?.remove(); return; }
    document.body.classList.add('inv-sel-on');
    if (!el) {
      el = document.createElement('div'); el.id = 'inv-sel'; document.body.appendChild(el);
      el.addEventListener('click', e => {
        const b = e.target.closest('[data-a]'); if (!b) return; const a = b.dataset.a;
        if (a === 'gotovo') selKraj(true); else if (a === 'odustani') selKraj(false);
        else if (a === 'ocisti') { sel = new Set(); crtaj(); selTraka(); }
        else if (a === 'vidljivi') { sveTacke().forEach(({ t }) => sel.add(t.id)); crtaj(); selTraka(); }
        else if (a === 'poligon') selPoligon();
      });
    }
    el.style.setProperty('--c', selOdj.boja);
    el.innerHTML = `<div class="is-gl"><b>☑ ${esc(selOdj.naziv)}</b><span>${sel.size}</span><small>odabrano · dodirni krug da ga dodaš ili skineš</small></div>
      <div class="is-akc"><button data-a="poligon">◱ Poligon</button><button data-a="vidljivi">☑ Sve vidljive</button><button data-a="ocisti" ${sel.size ? '' : 'disabled'}>✕ Očisti</button><button data-a="odustani">Odustani</button><button data-a="gotovo" class="ok">✓ Gotovo (${sel.size})</button></div>`;
  }
  // ── Obrojčavanje: dodir na krug u načinu „obrojči” odmah pita broj ──
  let numOn = false;
  function predlogOdjela(la, lo) {
    // najmanji KML poligon ispod kruga (npr. Granice taksacije) → „Odjel 12 · a”
    let naj = null, np = Infinity;
    try {
      (typeof kmlLs !== 'undefined' ? kmlLs : []).forEach(k => _kmlObjekti(k).forEach(l => {
        if (!l._kmlIsPolygon) return;
        const r = _kmlPrsten(l).map(x => [x.lat, x.lng]);
        if (r.length < 3 || !uPoligonu(la, lo, r)) return;
        const b = l.getBounds(), pov = (b.getNorth() - b.getSouth()) * (b.getEast() - b.getWest());
        if (pov < np) { np = pov; naj = l; }
      }));
    } catch (e) {}
    if (!naj) return '';
    const o = typeof _odjelOznaka === 'function' ? _odjelOznaka(naj, naj._kmlName || '') : (naj._kmlName || '');
    return o ? (/^odjel/i.test(o) ? o : 'Odjel ' + o) : '';
  }
  async function noviOdjel(t) {
    const pr = t ? predlogOdjela(t.la, t.lo) : '';
    const v = typeof _dlgPrompt === 'function' ? await _dlgPrompt('Odjel u kojem snimaš krugove (npr. „Odjel 12”). Krugovima ćeš davati brojeve redom kojim ideš.', pr || 'Odjel ', { title: '📋 Novi odjel', okLabel: 'Napravi' }) : prompt('Naziv odjela', pr || 'Odjel ');
    const naziv = String(v == null ? '' : v).trim(); if (!naziv) return null;
    const o = { id: uid(), naziv: naziv.slice(0, 40), boja: ODJ_BOJE[(S.odjeli || []).length % ODJ_BOJE.length], t: Date.now() };
    S.odjeli = [...(S.odjeli || []), o]; S.aktOdj = o.id; pisi();
    await izborKrugova(o, t, true);
    return o;
  }
  async function obrojci(id) {
    const x = id && nadjiT(id);
    try { map.closePopup(); } catch (e) {}
    if (!odjel(S.aktOdj)) { if (!await noviOdjel(x && x.t)) return; }
    numOn = true; numTraka();
    if (typeof switchMainTab === 'function') switchMainTab('karta');
    if (x) await imenuj(x.t);
  }
  async function imenuj(t) {
    const o = odjel(S.aktOdj); if (!o) return;
    const sug = t.odj === o.id && t.br != null && t.br !== '' ? t.br : sljedeciBroj(o.id);
    const v = typeof _dlgPrompt === 'function' ? await _dlgPrompt('Broj kruga u „' + o.naziv + '” (prazno = ukloni broj)', String(sug), { title: '🔢 Broj kruga', okLabel: 'Spremi' }) : prompt('Broj kruga', String(sug));
    if (v == null) return;
    const br = String(v).trim().slice(0, 12);
    if (!br) { t.br = null; t.bt = null; pisi(); crtaj(); render(); numTraka(); toast('Broj uklonjen'); return; }
    const isti = krugoviOdjela(o.id).find(q => q.id !== t.id && String(q.br) === br);
    if (isti) {
      const ok = typeof _dlgConfirm === 'function' ? await _dlgConfirm('Broj ' + br + ' već ima drugi krug u „' + o.naziv + '”. Prebaciti broj na ovaj krug?', { okLabel: 'Prebaci' }) : confirm('Prebaciti broj?');
      if (!ok) return;
      isti.br = null; isti.bt = null;
    }
    t.odj = o.id; t.br = br; t.bt = Date.now();
    pisi(); crtaj(); render(); numTraka();
  }
  function ponistiZadnji() {
    const o = odjel(S.aktOdj); if (!o) return;
    const k = krugoviOdjela(o.id).sort((a, b) => (b.bt || 0) - (a.bt || 0))[0]; if (!k) return;
    const br = k.br; k.br = null; k.bt = null; pisi(); crtaj(); render(); numTraka(); toast('↶ Uklonjen broj ' + br);
  }
  function numTraka() {
    let el = document.getElementById('inv-num');
    const o = odjel(S.aktOdj);
    document.body.classList.toggle('inv-num-on', !!(numOn && o));
    if (!numOn || !o) { el?.remove(); return; }
    if (!el) {
      el = document.createElement('div'); el.id = 'inv-num'; document.body.appendChild(el);
      el.addEventListener('click', async e => {
        const b = e.target.closest('[data-a]'); if (!b) return;
        const a = b.dataset.a;
        if (a === 'kraj') { numOn = false; numTraka(); render(); }
        else if (a === 'vrati') ponistiZadnji();
        else if (a === 'samo') USFInv.samoOdjel(!S.samoOdj);
        else if (a === 'odj') { await odaberiOdjel(); numTraka(); }
      });
    }
    const n = krugoviOdjela(o.id).length;
    el.style.setProperty('--c', o.boja);
    el.innerHTML = `<div class="in-gl"><b>🔢 ${esc(o.naziv)}</b><small>dodirni krug → broj · sljedeći <b>${sljedeciBroj(o.id)}</b> · obrojčano ${n}</small></div>
      <div class="in-akc"><button data-a="samo" class="${S.samoOdj ? 'on' : ''}" title="Sakrij krugove izvan odjela">${S.samoOdj ? '👁 Svi krugovi' : '🙈 Izvan odjela'}</button><button data-a="odj">📋 Odjel</button><button data-a="vrati" ${n ? '' : 'disabled'}>↶</button><button data-a="kraj" class="ok">✓ Gotovo</button></div>`;
  }
  async function odaberiOdjel() {
    const l = S.odjeli || [];
    const akcije = l.map(o => ({ label: (o.id === S.aktOdj ? '✓ ' : '') + o.naziv + ' (' + krugoviOdjela(o.id).length + ')', value: o.id })).concat([{ label: '＋ Novi odjel', value: '__novi' }]);
    let v = null;
    if (typeof _dlgActions === 'function') { const i = await _dlgActions('Odjel za obrojčavanje', akcije.map(a => ({ label: a.label }))); v = i != null && i >= 0 ? akcije[i] && akcije[i].value : null; }
    if (v === '__novi') await noviOdjel(null); else if (v) { S.aktOdj = v; pisi(); }
    crtaj(); render();
  }
  // ── Filter poligonom: nacrtaj obuhvat, ostaju samo krugovi unutra (privremeno) ──
  async function filtriraj() {
    if (!window.USFPrimka || !USFPrimka.nacrtaj) { toast('⚠ Crtanje nije dostupno'); return; }
    if (!map.getPane('primkaPane')) { map.createPane('primkaPane'); map.getPane('primkaPane').style.zIndex = '414'; map.getPane('primkaPane').style.pointerEvents = 'none'; }
    if (typeof switchMainTab === 'function') switchMainTab('karta');
    crtamFilter = true; crtaj();
    let ring = null;
    try { ring = await USFPrimka.nacrtaj({ naslov: '◱ Obuhvat — krugovi su skriveni dok crtaš', boja: '#facc15' }); }
    finally { crtamFilter = false; }
    if (!ring || ring.length < 3) { crtaj(); return; }
    filt = ring; crtaj(); render(); filtCip();
    toast('◱ Prikazano ' + sveTacke().length + ' krugova u poligonu');
  }
  function vidCip() {
    let el = document.getElementById('inv-vid');
    if (S.vid !== false || !sveTacke().length && !S.skupovi.length) { el?.remove(); return; }
    if (!el) { el = document.createElement('button'); el.id = 'inv-vid'; el.onclick = () => USFInv.prikaz(true); document.body.appendChild(el); }
    el.innerHTML = '◎ Krugovi sakriveni <b>Prikaži</b>';
  }
  function odjCip() {
    let el = document.getElementById('inv-odjchip'); const o = odjel(S.aktOdj);
    if (!samoOdjelAktivan() || !o) { el?.remove(); return; }
    if (!el) { el = document.createElement('button'); el.id = 'inv-odjchip'; el.onclick = () => USFInv.samoOdjel(false); document.body.appendChild(el); }
    el.style.setProperty('--c', o.boja);
    el.innerHTML = `◎ Samo ${esc(o.naziv)}: ${sveTacke().length} krugova <b>✕</b>`;
  }
  function bezFiltera() { filt = null; crtaj(); render(); filtCip(); }
  function filtCip() {
    let el = document.getElementById('inv-filt');
    if (!filt) { el?.remove(); return; }
    if (!el) { el = document.createElement('button'); el.id = 'inv-filt'; el.onclick = bezFiltera; document.body.appendChild(el); }
    el.innerHTML = `◱ Samo u poligonu: ${sveTacke().length} krugova <b>✕</b>`;
  }
  // ── Klik na kartu: unutar kruga (ili blizu centra) otvara karticu plohe ──
  function popupHtml(t, s) {
    const p = gps(), d = p ? udaljenost(p.la, p.lo, t.la, t.lo) : null;
    const red = Object.entries(t.ext || {}).filter(([k, v]) => v !== '' && !/^usf_/.test(k)).slice(0, 12).map(([k, v]) => `<tr><th>${esc(k)}</th><td>${esc(v)}</td></tr>`).join('');
    return `<div class="inv-pop"><b>◎ ${esc(oznaka(t))}</b><small>${esc(s.naziv)} · ${esc(t.n)} · R ${S.r} m${t.st === 'snimljeno' ? ' · ✓ snimljeno' : ''}</small>
      <div class="inv-pop-k">${t.la.toFixed(6)}, ${t.lo.toFixed(6)}${d != null ? ` · od tebe ${fmtM(d)}` : ''}</div>${red ? `<table>${red}</table>` : ''}
      <div class="inv-pop-a"><button class="glavno" onclick="USFInv.radi('${t.id}')">◎ Radi na krugu</button><button onclick="USFInv.obrazac('${t.id}')">📝 Stabla${(t.stabla || []).length ? ' (' + t.stabla.length + ')' : ''}</button><button onclick="USFInv.snimljeno('${t.id}')">${t.st === 'snimljeno' ? '↺ Nije snimljeno' : '✓ Snimljeno'}</button><button class="inv-pop-br" onclick="USFInv.obrojci('${t.id}')">🔢 ${t.br ? 'Promijeni broj' : 'Obrojči krug'}</button></div></div>`;
  }
  function klikIzvor(ll, kp) {
    if (!grp || S.vid === false) return [];
    const out = [];
    for (const { t, s } of sveTacke()) {
      const d = udaljenost(ll.lat, ll.lng, t.la, t.lo);
      if (d > S.r * 1.2 && d > 60) continue;
      const otvori = selOn ? () => selToggle(t) : numOn ? () => imenuj(t) : at => L.popup({ maxWidth: 300, minWidth: 220, className: 'pk-pop' }).setLatLng([t.la, t.lo]).setContent(popupHtml(t, s)).openOn(map);
      const cp = map.latLngToContainerPoint([t.la, t.lo]), dpx = Math.hypot(cp.x - kp.x, cp.y - kp.y);
      if (dpx <= 22) out.push({ vrsta: 'tacka', d: dpx, otvori });
      else if (d <= S.r && krugVidljiv()) {
        const rpx = Math.abs(map.latLngToContainerPoint(krugTacke(t.la, t.lo, S.r, 4)[1]).x - cp.x);
        out.push({ vrsta: 'poligon', pov: Math.PI * rpx * rpx, otvori });
      }
    }
    return out;
  }

  // ── Panel ──
  function zumSkup(id, naKartu = true) {
    const s = S.skupovi.find(x => x.id === id); if (!s || !s.tacke.length) return;
    s.vis = true; pisi();
    const b = L.latLngBounds(s.tacke.map(t => [t.la, t.lo]));
    if (naKartu && typeof switchMainTab === 'function') switchMainTab('karta');
    map.fitBounds(b.pad(0.15), { maxZoom: 17 }); crtaj();
  }
  let trazi = '', otvoren = {};
  // ── Redizajn (v1.5.2): zaglavlje s napretkom + tabovi Plohe / Rezultati / Postavke; obrazac plohe za unos stabala ──
  const IR = () => window.USFInvRacun;
  let tab = (() => { try { return localStorage.getItem('usf_inv_tab') || 'plohe'; } catch (e) { return 'plohe'; } })();
  let filtSt = 'sve', sortPo = 'blizu', rezOdj = 'sve';
  const fmtB = (x, d) => (Number.isFinite(x) ? x.toFixed(d).replace('.', ',') : '–');
  const tisuce = n => String(Math.round(n)).replace(/\B(?=(\d{3})+(?!\d))/g, ' ');
  const krugoviPrag = () => (IR() ? IR().krugovi(S.r, S.unutra, S.pragovi) : [{ r: S.r, prag: 5 }]);
  const rezPlohe = t => (IR() ? IR().ploha(t.stabla || [], krugoviPrag()) : null);
  const brStabala = t => (t.stabla || []).length;

  function heroHtml(sve, sn) {
    const pct = sve.length ? Math.round(sn / sve.length * 100) : 0, C = 2 * Math.PI * 34, sl = sve.length ? najbliza(null) : null, p = gps();
    const r = razmjera(), rTxt = '1:' + tisuce(Math.round(r / 10) * 10), kv = krugVidljiv();
    const sljedTxt = sl ? esc(sl.br ? oznaka(sl) : sl.n) + (p ? ' · ' + fmtM(udaljenost(p.la, p.lo, sl.la, sl.lo)) : '') : (sve.length ? 'sve plohe su snimljene' : '');
    return `<section class="inv2-hero">
      <div class="inv2-top">
        <div class="inv-ring"><svg viewBox="0 0 80 80" aria-hidden="true"><circle cx="40" cy="40" r="34" class="bg"/><circle cx="40" cy="40" r="34" class="fg"${pct ? '' : ' style="display:none"'} stroke-dasharray="${(C * pct / 100).toFixed(1)} ${C.toFixed(1)}" transform="rotate(-90 40 40)"/></svg><b>${pct}%</b></div>
        <div class="inv2-stat">${sve.length ? `<b>${sn} <small>od</small> ${sve.length}</b><span>ploha snimljeno · ${sve.length - sn} preostalo</span>` : '<b>Nema ploha</b><span>Učitaj KML/KMZ s centrima ploha</span>'}</div>
      </div>
      ${sve.length ? `<button class="inv2-cta" onclick="USFInv.sljedeca()" ${sl ? '' : 'disabled'}><i>▶</i><span><b>${sl ? 'Sljedeća ploha' : 'Gotovo'}</b><small>${sljedTxt}</small></span></button>` : ''}
      <div class="inv2-akc">
        <label class="${sve.length ? '' : 'glavno'}"><i>📂</i><span>Učitaj</span><input type="file" accept=".kml,.kmz" multiple onchange="USFInv.ucitaj(event)" hidden></label>
        <button onclick="USFInv.${filt ? 'bezFiltera' : 'filtriraj'}()" ${sve.length ? '' : 'disabled'}><i>${filt ? '✕' : '◱'}</i><span>${filt ? 'Sve plohe' : 'Samo dio'}</span></button>
        <button onclick="USFInv.odjel('novi')" ${sve.length ? '' : 'disabled'}><i>🔢</i><span>Obrojči</span></button>
      </div>
      ${sve.length ? `<div class="inv-raz ${S.vid === false ? 'off' : kv ? 'on' : 'van'}"><span>${S.vid === false ? '🙈 Krugovi su sakriveni' : kv ? '✓ Krugovi vidljivi' : '✕ Krugovi sakriveni — zumiraj'}</span><b>${rTxt}</b></div>` : ''}
    </section>`;
  }
  function tabsHtml() {
    const t = (k, ik, n) => `<button role="tab" data-t="${k}" class="${tab === k ? 'on' : ''}" aria-selected="${tab === k}" onclick="USFInv.tab('${k}')"><i>${ik}</i><span>${n}</span></button>`;
    return `<div class="gf-tabs inv2-tabs" role="tablist" aria-label="Inventura">${t('plohe', '◎', 'Plohe')}${t('rez', '📊', 'Rezultati')}${t('pos', '⚙', 'Postavke')}</div>`;
  }
  function plohaRed(t, p) {
    const n = brStabala(t), rr = n ? rezPlohe(t) : null, ok = t.st === 'snimljeno', o = odjel(t.odj);
    return `<div class="inv2-red${ok ? ' ok' : ''}${aktivni === t.id ? ' akt' : ''}">
      <span class="inv2-br" style="--c:${o ? o.boja : '#64748b'}">${t.br ? esc(t.br) : '◎'}</span>
      <div class="inv2-tx"><b>${esc(t.br ? oznaka(t) : t.n)}</b><small>${ok ? '<em class="ok">✓ snimljeno</em>' : '<em>nije snimljeno</em>'}${n ? ' · ' + n + ' stab. · ' + tisuce(rr.nha) + '/ha' : ''}${p ? ' · ' + fmtM(udaljenost(p.la, p.lo, t.la, t.lo)) : ''}</small></div>
      <button onclick="USFInv.obrazac('${t.id}')" aria-label="Stabla">📝</button><button class="glavno" onclick="USFInv.radi('${t.id}')" aria-label="Radi na krugu">◎</button></div>`;
  }
  function plohaTab() {
    const p = gps(), q = trazi.trim().toLowerCase();
    const prolazi = t => (!q || t.n.toLowerCase().includes(q) || oznaka(t).toLowerCase().includes(q)) &&
      (filtSt === 'sve' || (filtSt === 'ne' ? t.st !== 'snimljeno' : filtSt === 'da' ? t.st === 'snimljeno' : brStabala(t) > 0));
    const sortiraj = l => sortPo === 'blizu' && p ? l.map(t => ({ t, d: udaljenost(p.la, p.lo, t.la, t.lo) })).sort((a, b) => a.d - b.d).map(x => x.t)
      : sortPo === 'broj' ? l.slice().sort((a, b) => (a.br == null || a.br === '') - (b.br == null || b.br === '') || poBroju(a, b) || a.n.localeCompare(b.n, 'bs', { numeric: true }))
      : l.slice().sort((a, b) => a.n.localeCompare(b.n, 'bs', { numeric: true }));
    const cip = (k, n, v) => `<button class="${v === k ? 'on' : ''}" onclick="USFInv.${n}('${k}')">`;
    const skupovi = S.skupovi.map(s => {
      const n = s.tacke.length, ns = s.tacke.filter(t => t.st === 'snimljeno').length, otv = otvoren[s.id] !== false || q || filtSt !== 'sve';
      const l = sortiraj(s.tacke.filter(prolazi));
      return `<section class="inv2-skup${s.vis === false ? ' skriven' : ''}">
        <div class="inv2-sk-gl"><button class="inv2-sk-n" onclick="USFInv.sklopi('${s.id}')"><i>${otv ? '▾' : '▸'}</i><span><b>${esc(s.naziv)}</b><small>${ns}/${n} snimljeno</small></span></button>
          <button onclick="USFInv.zum('${s.id}')" aria-label="Na karti">🔍</button>
          <label class="ng-switch" aria-label="Prikaži na karti"><input type="checkbox" ${s.vis !== false ? 'checked' : ''} onchange="USFInv.vidljiv('${s.id}', this.checked)"><span></span></label></div>
        <div class="inv-traka"><u style="width:${n ? Math.round(ns / n * 100) : 0}%"></u></div>
        ${otv ? `<div class="inv2-lista">${l.slice(0, 200).map(t => plohaRed(t, p)).join('') || '<small class="inv2-prazno">Nema ploha za ovaj izbor.</small>'}${l.length > 200 ? '<small class="inv2-prazno">Prikazano 200 — suzi pretragu.</small>' : ''}</div>
          <button class="inv2-ukloni" onclick="USFInv.obrisi('${s.id}')">🗑 Ukloni skup</button>` : ''}
      </section>`;
    }).join('');
    if (!S.skupovi.length) return '<div class="ul-prazno"><b>◎</b>Još nema učitanih ploha.<br>Dodirni „Učitaj” i izaberi KML/KMZ s centrima ploha.</div>';
    return `<input class="kh-trazi" type="search" placeholder="🔎 Traži plohu po oznaci ili broju…" value="${esc(trazi)}" oninput="USFInv.trazi(this.value)">
      <div class="inv2-cipovi" role="group" aria-label="Filter">${cip('sve', 'filter', filtSt)}Sve</button>${cip('ne', 'filter', filtSt)}Nesnimljene</button>${cip('da', 'filter', filtSt)}Snimljene</button>${cip('stab', 'filter', filtSt)}Sa stablima</button></div>
      <div class="inv2-cipovi sort" role="group" aria-label="Redoslijed">${cip('blizu', 'sort', sortPo)}📍 Najbliže</button>${cip('broj', 'sort', sortPo)}🔢 Po broju</button>${cip('ime', 'sort', sortPo)}A–Š Ime</button></div>
      ${skupovi}`;
  }
  function rezTab() {
    if (!IR()) return '';
    const odjeli = S.odjeli || [], sve = S.skupovi.flatMap(s => s.tacke.map(t => ({ t, s })));
    const uOpsegu = sve.filter(({ t }) => rezOdj === 'sve' || t.odj === rezOdj);
    const snim = uOpsegu.filter(({ t }) => t.st === 'snimljeno'), saStab = snim.filter(({ t }) => brStabala(t));
    const z = IR().zbir(snim.map(({ t }) => rezPlohe(t)));
    const vrste = Object.entries(z.poVrsti).sort((a, b) => b[1].gha - a[1].gha), maxG = vrste.length ? vrste[0][1].gha : 1;
    const cipO = (k, n) => `<button class="${rezOdj === k ? 'on' : ''}" onclick="USFInv.rezOdjel('${k}')">${esc(n)}</button>`;
    const kr = krugoviPrag();
    return `${odjeli.length ? `<div class="inv2-cipovi" role="group" aria-label="Odjel">${cipO('sve', 'Sve plohe')}${odjeli.map(o => cipO(o.id, o.naziv)).join('')}</div>` : ''}
      <section class="inv2-kpi">
        <div><b>${snim.length}<small>/${uOpsegu.length}</small></b><span>snimljenih ploha</span></div>
        <div><b>${z.stabala}</b><span>izmjerenih stabala</span></div>
        <div class="gl"><b>${snim.length ? tisuce(z.nha) : '–'}</b><span>stabala / ha</span></div>
        <div class="gl"><b>${snim.length ? fmtB(z.gha, 1) : '–'}</b><span>temeljnica m²/ha</span></div>
        <div><b>${z.dg ? fmtB(z.dg, 1) : '–'}</b><span>dg (cm)</span></div>
        <div><b>${snim.length - saStab.length}</b><span>snimljenih bez stabala</span></div>
      </section>
      ${vrste.length ? `<section class="inv2-vrste"><h4>Po vrstama (prosjek po hektaru)</h4>
        ${vrste.map(([k, v]) => { const vr = IR().vrsta(k); return `<div class="inv2-vr" style="--c:${vr.c}"><span class="n"><i></i>${esc(vr.n)}</span><span class="tr"><u style="width:${(v.gha / maxG * 100).toFixed(1)}%"></u></span><span class="v"><b>${fmtB(v.gha, 1)}</b> m² · ${tisuce(v.nha)}/ha · ${z.gha ? Math.round(v.gha / z.gha * 100) : 0} %</span></div>`; }).join('')}
      </section>` : `<p class="inv2-nap">Rezultati se računaju iz stabala upisanih u obrazac plohe (📝). Snimljena ploha bez stabala ulazi u prosjek kao 0.</p>`}
      <p class="inv2-nap">Krugovi: ${kr.map(k => String(k.r).replace('.', ',') + ' m od ' + k.prag + ' cm').join(' · ')}. Prosjek je aritmetička sredina snimljenih ploha.</p>
      <div class="inv2-izvoz"><button onclick="USFInv.izvoz('stabla')" ${z.stabala ? '' : 'disabled'}>⤓ CSV stabla</button><button onclick="USFInv.izvoz('plohe')" ${sve.length ? '' : 'disabled'}>⤓ CSV plohe</button></div>`;
  }
  function posTab() {
    const kr = krugoviPrag();
    const acc = (k, naslov, ik, boja, sadrzaj, pod) => `<details class="inv-acc" style="--c:${boja}" ${otvoren['acc_' + k] ? 'open' : ''} ontoggle="USFInv.acc('${k}', this.open)"><summary><i>${ik}</i><span><b>${naslov}</b>${pod ? `<small>${pod}</small>` : ''}</span></summary><div class="inv-acc-b">${sadrzaj}</div></details>`;
    return `${acc('kr', 'Krugovi i pragovi prečnika', '⚙', '#facc15', `
        <div class="inv-pr"><label>Radijus plohe <input type="number" min="1" max="200" step="0.01" value="${S.r}" onchange="USFInv.postavi('r', this.value)"> m</label></div>
        <div class="inv-pr"><label>Unutrašnji krugovi <input type="text" inputmode="decimal" placeholder="npr. 7; 12,62" value="${S.unutra.join('; ').replace(/\./g, ',')}" onchange="USFInv.postavi('unutra', this.value)"> m</label></div>
        <div class="inv2-pragovi">${kr.map((k, i) => `<label><span>Krug ${String(k.r).replace('.', ',')} m — stabla od</span><input type="number" min="0" max="200" step="1" value="${k.prag}" onchange="USFInv.prag(${i}, this.value)"> cm</label>`).join('')}</div>
        <small>Stablo se mjeri u najvećem krugu čiji je prag ≤ njegov prsni prečnik (tanja stabla u manjem krugu). Stabla ispod najmanjeg praga se ne broje.</small>`, kr.map(k => String(k.r).replace('.', ',') + ' m').join(' · '))}
      ${acc('prk', 'Prikaz krugova', '👁', '#38bdf8', `
        <div class="inv-prk-r"><div><b>Prikaži krugove</b><small>${S.vid !== false ? 'Uključeno' : 'Sakriveno — vide se samo kartica i lista'}</small></div>
          <label class="ng-switch" aria-label="Prikaži krugove"><input type="checkbox" ${S.vid !== false ? 'checked' : ''} onchange="USFInv.prikaz(this.checked)"><span></span></label></div>
        <div class="inv-pr"><label>Vidljivi do razmjere <select class="set-sel" onchange="USFInv.razmjera(this.value)">${RAZMJERE.map(([v, t]) => `<option value="${v}"${(S.razm || 0) === v ? ' selected' : ''}>${t}</option>`).join('')}</select></label></div>
        <div class="inv-prk-r"><div><b>Centri ostaju vidljivi</b><small>Tačke centara se vide i kad su krugovi sakriveni zbog razmjere</small></div>
          <label class="ng-switch" aria-label="Centri ostaju vidljivi"><input type="checkbox" ${S.centri ? 'checked' : ''} onchange="USFInv.centri(this.checked)"><span></span></label></div>`, S.vid === false ? 'sakriveno' : S.razm ? 'do 1:' + tisuce(S.razm) : 'uvijek')}
      ${acc('odj', 'Odjeli i redoslijed', '🔢', '#a3e635', `
        <p class="inv-p">Napravi odjel u kojem snimaš, pa dodiruj krugove redom kojim ideš — svaki dobija broj, a na karti strelice pokazuju put.</p>
        ${(S.odjeli || []).map(o => { const k = krugoviOdjela(o.id); return `<div class="inv-od${o.id === S.aktOdj ? ' akt' : ''}" style="--c:${o.boja}"><i></i><div><b>${esc(o.naziv)}</b><small>${clanovi(o.id).length} krugova · ${k.length} obrojčano${k.length ? ' · ' + esc(k[0].br) + ' → ' + esc(k[k.length - 1].br) : ''}</small></div>
          <button onclick="USFInv.odjel('krugovi','${o.id}')" aria-label="Krugovi odjela">☑</button><button onclick="USFInv.odjel('nastavi','${o.id}')" aria-label="Nastavi obrojčavanje">▶</button><button onclick="USFInv.odjel('zum','${o.id}')" aria-label="Na karti">🔍</button><button onclick="USFInv.odjel('ime','${o.id}')" aria-label="Preimenuj">✏</button><button onclick="USFInv.odjel('brisi','${o.id}')" aria-label="Obriši">🗑</button></div>`; }).join('')}
        ${(S.odjeli || []).length ? `<div class="inv-prk-r"><div><b>Sakrij krugove izvan odjela</b><small>${odjel(S.aktOdj) ? 'Aktivni odjel: ' + esc(odjel(S.aktOdj).naziv) : 'Nema aktivnog odjela'} — vide se samo njegovi krugovi</small></div>
          <label class="ng-switch" aria-label="Sakrij krugove izvan odjela"><input type="checkbox" ${S.samoOdj ? 'checked' : ''} onchange="USFInv.samoOdjel(this.checked)"><span></span></label></div>` : ''}
        <button class="karta-hub-action" onclick="USFInv.odjel('novi')">＋ Novi odjel i obrojčavanje</button>`, (S.odjeli || []).length ? (S.odjeli || []).length + (S.odjeli.length === 1 ? ' odjel' : ' odjela') : 'nema odjela')}`;
  }
  function render() {
    const el = document.getElementById('inv-body'); if (!el) return;
    const sve = S.skupovi.flatMap(s => s.tacke), sn = sve.filter(t => t.st === 'snimljeno').length;
    const mc = document.getElementById('mc-stat-inventura'); if (mc) mc.textContent = sve.length ? sn + '/' + sve.length : '';
    el.innerHTML = heroHtml(sve, sn) + tabsHtml() + `<div class="inv2-sek">${tab === 'rez' ? rezTab() : tab === 'pos' ? posTab() : plohaTab()}</div>`;
  }

  // ── Obrazac plohe: vrsta (zadnja izabrana ostaje), prečnik (cm), visina (m, opciono); Enter = dodaj ──
  let obrId = null;
  function obrEl() {
    let el = document.getElementById('inv-obr');
    if (!el) {
      el = document.createElement('div'); el.id = 'inv-obr'; el.setAttribute('role', 'dialog'); el.setAttribute('aria-label', 'Obrazac plohe');
      document.body.appendChild(el);
      el.addEventListener('click', e => {
        const b = e.target.closest('[data-a]'); if (!b) return;
        const a = b.dataset.a;
        if (a === 'zatvori') obrZatvori();
        else if (a === 'vrsta') { S.zadVrsta = b.dataset.v; pisi(); el.querySelectorAll('.inv-obr-vrste button').forEach(x => x.classList.toggle('on', x.dataset.v === S.zadVrsta)); document.getElementById('inv-d')?.focus(); }
        else if (a === 'dodaj') obrDodaj();
        else if (a === 'brisi') obrBrisi(+b.dataset.i);
        else if (a === 'gotovo') obrGotovo();
        else if (a === 'radi') { const id = obrId; obrZatvori(); radi(id); }
      });
      el.addEventListener('keydown', e => { if (e.key === 'Enter' && (e.target.id === 'inv-d' || e.target.id === 'inv-h')) { e.preventDefault(); obrDodaj(); } });
      el.addEventListener('change', e => { if (e.target.id === 'inv-nap') { const x = nadjiT(obrId); if (x) { x.t.nap = e.target.value.trim().slice(0, 500); pisi(); } } });
    }
    return el;
  }
  function obrazac(id) {
    const x = nadjiT(id); if (!x || !IR()) return;
    obrId = id; try { map.closePopup(); } catch (e) {}
    const { t, s } = x, kr = krugoviPrag(), el = obrEl();
    if (!S.zadVrsta) S.zadVrsta = 'bu';
    el.innerHTML = `<div class="inv-obr-gl"><div><b>📝 ${esc(oznaka(t))}</b><small>${esc(s.naziv)} · ${kr.map(k => String(k.r).replace('.', ',') + ' m ≥ ' + k.prag + ' cm').join(' · ')}</small></div><button data-a="zatvori" aria-label="Zatvori">✕</button></div>
      <div class="inv-obr-sum" id="inv-obr-sum"></div>
      <div class="inv-obr-vrste" role="group" aria-label="Vrsta">${IR().VRSTE.map(v => `<button data-a="vrsta" data-v="${v.k}" class="${v.k === S.zadVrsta ? 'on' : ''}" style="--c:${v.c}"><i></i>${esc(v.n)}</button>`).join('')}</div>
      <div class="inv-obr-unos"><label><span>Prečnik (cm)</span><input id="inv-d" type="text" inputmode="decimal" autocomplete="off" placeholder="npr. 32"></label><label class="h"><span>Visina (m)</span><input id="inv-h" type="text" inputmode="decimal" autocomplete="off" placeholder="—"></label><button data-a="dodaj" class="glavno">＋ Dodaj</button></div>
      <div class="inv-obr-lista" id="inv-obr-lista"></div>
      <textarea id="inv-nap" rows="2" maxlength="500" placeholder="Napomena za plohu (opciono)">${esc(t.nap || '')}</textarea>
      <div class="inv-obr-akc"><button data-a="radi">◎ Radi na krugu</button><button data-a="gotovo" class="glavno">${t.st === 'snimljeno' ? '✓ Spremi' : '✓ Ploha snimljena'}</button></div>`;
    el.classList.add('otv'); document.body.classList.add('inv-obr-on');
    obrOsvjezi();
  }
  function obrOsvjezi() {
    const x = nadjiT(obrId); if (!x) return;
    const t = x.t, kr = krugoviPrag(), r = rezPlohe(t), l = t.stabla || [];
    const sum = document.getElementById('inv-obr-sum'), lista = document.getElementById('inv-obr-lista');
    if (sum) sum.innerHTML = `<div><b>${r.uzeto}</b><span>stabala${r.ispod ? ' (+' + r.ispod + ' ispod praga)' : ''}</span></div><div><b>${tisuce(r.nha)}</b><span>N/ha</span></div><div><b>${fmtB(r.gha, 1)}</b><span>G m²/ha</span></div>`;
    if (lista) lista.innerHTML = l.length ? l.map((st, i) => ({ st, i })).reverse().map(({ st, i }) => { const v = IR().vrsta(st.v), k = IR().krugZa(+st.d, kr);
      return `<div class="inv-obr-st" style="--c:${v.c}"><em>${i + 1}</em><i></i><b>${esc(v.n)}</b><span>${fmtB(+st.d, 1)} cm${st.h ? ' · ' + fmtB(+st.h, 1) + ' m' : ''}</span><small>${k ? String(k.r).replace('.', ',') + ' m' : 'ispod praga'}</small><button data-a="brisi" data-i="${i}" aria-label="Obriši stablo ${i + 1}">✕</button></div>`; }).join('')
      : '<p class="inv2-prazno">Izaberi vrstu, upiši prečnik i dodirni ＋ Dodaj (ili Enter). Visina nije obavezna.</p>';
  }
  const broj = v => parseFloat(String(v || '').trim().replace(',', '.'));
  function obrDodaj() {
    const x = nadjiT(obrId); if (!x) return;
    const di = document.getElementById('inv-d'), hi = document.getElementById('inv-h'), d = broj(di && di.value), h = broj(hi && hi.value);
    if (!(d >= 1 && d <= 300)) { toast('⚠ Prečnik 1–300 cm'); di && di.focus(); return; }
    if (hi && hi.value.trim() && !(h >= 1 && h <= 70)) { toast('⚠ Visina 1–70 m'); hi.focus(); return; }
    const st = { v: S.zadVrsta || 'bu', d: Math.round(d * 10) / 10 }; if (h >= 1) st.h = Math.round(h * 10) / 10;
    (x.t.stabla || (x.t.stabla = [])).push(st); x.t.t = Date.now();
    if (!pisi()) { x.t.stabla.pop(); return; }
    if (di) { di.value = ''; di.focus(); } if (hi) hi.value = '';
    try { navigator.vibrate && navigator.vibrate(15); } catch (e) {}
    obrOsvjezi();
  }
  function obrBrisi(i) { const x = nadjiT(obrId); if (!x || !x.t.stabla || !x.t.stabla[i]) return; x.t.stabla.splice(i, 1); pisi(); obrOsvjezi(); }
  function obrGotovo() {
    const x = nadjiT(obrId); if (!x) return;
    const n = document.getElementById('inv-nap'); if (n) x.t.nap = n.value.trim().slice(0, 500);
    const bio = x.t.st === 'snimljeno'; x.t.st = 'snimljeno'; x.t.t = Date.now(); pisi();
    obrZatvori(); crtaj(); render(); if (aktivni) osvjezi();
    toast(bio ? '✓ Spremljeno' : '✓ ' + oznaka(x.t) + ' snimljena · ' + brStabala(x.t) + ' stabala');
  }
  function obrZatvori() {
    const el = document.getElementById('inv-obr'); if (el) { el.classList.remove('otv'); el.innerHTML = ''; }
    document.body.classList.remove('inv-obr-on'); obrId = null; render();
  }
  function izvoz(vrsta) {
    if (!IR() || typeof _izvozFajl !== 'function') { toast('⚠ Izvoz nije dostupan'); return; }
    const redovi = S.skupovi.flatMap(s => s.tacke.filter(t => rezOdj === 'sve' || t.odj === rezOdj).map(t => ({ skup: s.naziv, t, odjel: (odjel(t.odj) || {}).naziv })));
    const kr = krugoviPrag(), dan = new Date().toISOString().slice(0, 10);
    const sad = vrsta === 'stabla' ? IR().csvStabla(redovi, kr) : IR().csvPlohe(redovi, kr);
    _izvozFajl('inventura_' + vrsta + '_' + dan + '.csv', sad, 'text/csv', 'Inventura šuma — ' + (vrsta === 'stabla' ? 'stabla' : 'plohe'));
  }

  window.USFInv = {
    otvori() { if (typeof _openStubPanel === 'function') _openStubPanel('inventura-panel', 'meni'); render(); crtaj(); },
    centri(on) { S.centri = !!on; pisi(); crtaj(); render(); },
    acc(k, on) { otvoren['acc_' + k] = !!on; },
    samoOdjel(on) {
      if (on) { const o = odjel(S.aktOdj); if (!o) { toast('Prvo napravi ili izaberi odjel'); render(); return; } if (!clanovi(o.id).length) { toast('⚠ Odjel „' + o.naziv + '” još nema krugova — dodaj ih (☑)'); render(); return; } }
      S.samoOdj = !!on; pisi(); crtaj(); render(); numTraka(); odjCip();
    },
    prikaz(on) { S.vid = !!on; pisi(); crtaj(); render(); },
    razmjera(v) { S.razm = Math.max(0, parseInt(v, 10) || 0); pisi(); crtaj(); render(); },
    ucitaj, radi, zavrsi, snimljeno, sljedeca, render, obrojci, filtriraj, bezFiltera, obrazac, izvoz,
    tab(k) { tab = k; try { localStorage.setItem('usf_inv_tab', k); } catch (e) {} render(); const b = document.querySelector('#inventura-panel .up-body'); if (b) b.scrollTop = 0; },
    filter(k) { filtSt = k; render(); }, sort(k) { sortPo = k; render(); }, rezOdjel(k) { rezOdj = k; render(); },
    prag(i, v) { const kr = krugoviPrag(), g = parseFloat(String(v).replace(',', '.')); if (!(g >= 0 && g <= 200)) { toast('⚠ Prag 0–200 cm'); render(); return; } const p = kr.map(k => k.prag); p[i] = g; S.pragovi = p; pisi(); render(); if (obrId) obrOsvjezi(); },
    async odjel(a, id) {
      const o = odjel(id);
      if (a === 'novi') { if (await noviOdjel(null)) { numOn = true; numTraka(); if (typeof switchMainTab === 'function') switchMainTab('karta'); toast('🔢 Dodiruj krugove redom kojim ideš'); } }
      else if (!o) return;
      else if (a === 'krugovi') { await izborKrugova(o, null, false); }
      else if (a === 'nastavi') { S.aktOdj = o.id; pisi(); if (S.samoOdj && !clanovi(o.id).length) S.samoOdj = false; numOn = true; numTraka(); const k = krugoviOdjela(o.id); if (typeof switchMainTab === 'function') switchMainTab('karta'); if (k.length) map.setView([k[k.length - 1].la, k[k.length - 1].lo], Math.max(map.getZoom(), 17)); }
      else if (a === 'zum') { const k = krugoviOdjela(o.id); if (!k.length) { toast('Odjel još nema obrojčanih krugova'); return; } if (typeof switchMainTab === 'function') switchMainTab('karta'); map.fitBounds(L.latLngBounds(k.map(t => [t.la, t.lo])).pad(0.2), { maxZoom: 18 }); }
      else if (a === 'ime') { const v = typeof _dlgPrompt === 'function' ? await _dlgPrompt('Naziv odjela', o.naziv, { title: '✏ Odjel', okLabel: 'Spremi' }) : prompt('Naziv', o.naziv); if (v && v.trim()) { o.naziv = v.trim().slice(0, 40); pisi(); } }
      else if (a === 'brisi') {
        const ok = typeof _dlgConfirm === 'function' ? await _dlgConfirm('Obrisati odjel „' + o.naziv + '” i brojeve njegovih krugova? Krugovi i stanje snimanja ostaju.', { danger: true, okLabel: 'Obriši' }) : confirm('Obrisati?');
        if (!ok) return;
        S.skupovi.forEach(s => s.tacke.forEach(t => { if (t.odj === o.id) { t.odj = null; t.br = null; t.bt = null; } }));
        S.odjeli = S.odjeli.filter(x => x.id !== o.id); if (S.aktOdj === o.id) { S.aktOdj = null; numOn = false; } pisi();
      }
      crtaj(); render(); numTraka();
    },
    zum: id => zumSkup(id, true),
    vidljiv(id, on) { const s = S.skupovi.find(x => x.id === id); if (!s) return; s.vis = !!on; if (!on && aktivni && s.tacke.some(t => t.id === aktivni)) zavrsi(); pisi(); crtaj(); render(); },
    sklopi(id) { otvoren[id] = otvoren[id] === false; render(); },
    trazi(v) { trazi = v || ''; render(); const i = document.querySelector('#inv-body .kh-trazi'); if (i) { i.focus(); i.setSelectionRange(i.value.length, i.value.length); } },
    async obrisi(id) {
      const s = S.skupovi.find(x => x.id === id); if (!s) return;
      const ok = typeof _dlgConfirm === 'function' ? await _dlgConfirm('Ukloniti „' + s.naziv + '” (' + s.tacke.length + ' ploha) i stanje snimanja?', { danger: true, okLabel: 'Ukloni' }) : confirm('Ukloniti ' + s.naziv + '?');
      if (!ok) return;
      if (aktivni && s.tacke.some(t => t.id === aktivni)) zavrsi();
      S.skupovi = S.skupovi.filter(x => x.id !== id); pisi(); crtaj(); render();
    },
    postavi(k, v) {
      if (k === 'r') { const r = parseFloat(String(v).replace(',', '.')); if (!(r > 0 && r <= 200)) { toast('⚠ Radijus 1–200 m'); render(); return; } S.r = r; S.unutra = S.unutra.filter(x => x < r); }
      else if (k === 'unutra') S.unutra = parsirajKrugove(v, S.r);
      pisi(); crtaj(); render(); if (aktivni) osvjezi();
    },
    _test: { udaljenost, azimut, stanje, strana, parsirajKrugove, krugTacke, uPoligonu, poBroju }
  };
  if (typeof map !== 'undefined' && typeof L !== 'undefined') {
    setTimeout(() => { crtaj(); render(); }, 0);
    if (typeof _kartaKlikIzvor === 'function') _kartaKlikIzvor(klikIzvor);
  }
})();
