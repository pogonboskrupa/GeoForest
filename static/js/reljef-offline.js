// Reljef — offline područja: preuzimanje SIROVIH Terrarium PNG pločica u isti Cache Storage koji već koristi aplikacija
// (_TERR_CACHE, ključ = URL pločice), pa nagib/sjenčenje/Reljef čitaju lokalno prije mreže (_getTerrariumTile) i rade bez signala.
// Spisak područja (ime, veličina, datum, napredak) je u localStorage `usf_reljef_podrucja`.
(function (W) {
  'use strict';
  const KLJUC = 'usf_reljef_podrucja';
  const MAX_PLOCICA = 3000;     // tvrda granica jednog područja (≈ 100 MB)
  const UPOZORENJE = 1200;      // iznad ovoga traži potvrdu
  const PROSJEK_B = 60000;      // procjena veličine jedne PNG pločice (kopno 40–100 KB, okean i niski zoom mnogo manje) — radije precijeniti
  const PARALELNO = 5, POKUSAJA = 4, ISTEK_MS = 20000;
  const Z_MIN = 6, Z_MAX = 13;
  const cacheIme = () => { try { return typeof _TERR_CACHE !== 'undefined' ? _TERR_CACHE : 'geoforest-terrarium-v1'; } catch (e) { return 'geoforest-terrarium-v1'; } };
  const url = (z, x, y) => `https://s3.amazonaws.com/elevation-tiles-prod/terrarium/${z}/${x}/${y}.png`;
  const Core = () => W.USFReljefCore;

  const lista = () => { try { const l = JSON.parse(localStorage.getItem(KLJUC) || '[]'); return Array.isArray(l) ? l : []; } catch (e) { return []; } };
  const snimi = l => { try { localStorage.setItem(KLJUC, JSON.stringify(l)); return true; } catch (e) { return false; } };
  const azuriraj = rec => { const l = lista(), i = l.findIndex(x => x.id === rec.id); if (i >= 0) l[i] = rec; else l.push(rec); snimi(l); };

  // Procjena prije preuzimanja: broj pločica i približna veličina; jasno > MAX → odbijeno
  function procjena(bbox, zmin, zmax, ring) {
    const n = Core().brojPlocica(bbox, zmin, zmax, ring);
    return { n, bajtova: n * PROSJEK_B, preveliko: n > MAX_PLOCICA, upozorenje: n > UPOZORENJE };
  }

  // fetch s istekom i vanjskim otkazivanjem (AbortSignal.any ne postoji u starijem WebView-u)
  function dohvati(u, vanjski) {
    return new Promise((res, rej) => {
      const ctl = new AbortController(), t = setTimeout(() => ctl.abort(), ISTEK_MS);
      const stop = () => ctl.abort(); if (vanjski) vanjski.addEventListener('abort', stop);
      fetch(u, { mode: 'cors', signal: ctl.signal }).then(async r => {
        if (r.status === 404 || r.status === 403) return res(null);   // nema pločice — preskoči, ne ponavljaj
        if (!r.ok) throw new Error('HTTP ' + r.status);
        res(await r.blob());
      }).catch(rej).finally(() => { clearTimeout(t); if (vanjski) vanjski.removeEventListener('abort', stop); });
    });
  }
  const spavaj = ms => new Promise(r => setTimeout(r, ms));
  async function sPonavljanjem(u, signal) {
    let zadnja;
    for (let k = 0; k < POKUSAJA; k++) {
      if (signal.aborted) throw new Error('otkazano');
      try { return await dohvati(u, signal); } catch (e) { zadnja = e; if (signal.aborted) throw e; await spavaj(600 * Math.pow(2, k) + Math.random() * 250); } // 0,6 → 1,2 → 2,4 → 4,8 s
    }
    throw zadnja;
  }

  // Preuzimanje (i nastavak: već spremljene pločice se preskaču). napredak({gotovo, n, bajtova, nedostaje, gresaka})
  async function preuzmi(rec, opc) {
    const signal = opc.signal, napredak = opc.napredak || (() => {});
    if (typeof caches === 'undefined') throw new Error('Pohrana nije dostupna');
    try { if (navigator.storage && navigator.storage.persist) navigator.storage.persist(); } catch (e) {}
    const cache = await caches.open(cacheIme()), sve = Core().plociceAoi(rec.bbox, rec.zmin, rec.zmax, rec.ring);
    rec.n = sve.length; rec.status = 'u toku'; azuriraj(rec);
    let i = 0, gotovo = 0, bajt = rec.bajtova || 0, nedostaje = 0, gresaka = 0, zadnjiUpis = 0;
    const javi = () => { napredak({ gotovo, n: sve.length, bajtova: bajt, nedostaje, gresaka }); if (gotovo - zadnjiUpis >= 25) { zadnjiUpis = gotovo; rec.bajtova = bajt; azuriraj(rec); } };
    const radnik = async () => {
      while (!signal.aborted) {
        const t = sve[i++]; if (!t) return;
        const u = url(t[0], t[1], t[2]);
        try {
          if (await cache.match(u)) { gotovo++; javi(); continue; }
          const blob = await sPonavljanjem(u, signal);
          if (blob === null) nedostaje++;
          else { await cache.put(u, new Response(blob, { headers: { 'Content-Type': 'image/png' } })); bajt += blob.size; }
          gotovo++;
        } catch (e) { if (signal.aborted) return; gresaka++; }
        javi();
      }
    };
    await Promise.all(Array.from({ length: PARALELNO }, radnik));
    rec.bajtova = bajt; rec.datum = Date.now();
    rec.status = signal.aborted ? 'prekinuto' : (gresaka ? 'prekinuto' : 'gotovo');
    rec.gresaka = gresaka; azuriraj(rec);
    return { gotovo, n: sve.length, bajtova: bajt, nedostaje, gresaka, otkazano: signal.aborted };
  }

  // Brisanje: pločice koje pokriva i neko drugo područje ostaju
  async function obrisi(id) {
    const l = lista(), rec = l.find(x => x.id === id); if (!rec) return 0;
    const ostali = new Set(); l.filter(x => x.id !== id).forEach(o => Core().plociceAoi(o.bbox, o.zmin, o.zmax, o.ring).forEach(t => ostali.add(t.join('/'))));
    let n = 0;
    if (typeof caches !== 'undefined') {
      const cache = await caches.open(cacheIme());
      for (const t of Core().plociceAoi(rec.bbox, rec.zmin, rec.zmax, rec.ring)) { if (ostali.has(t.join('/'))) continue; if (await cache.delete(url(t[0], t[1], t[2]))) n++; }
    }
    snimi(l.filter(x => x.id !== id));
    return n;
  }
  const resetSve = () => snimi([]); // Postavke → Karte i memorija obrisalo je cijeli keš visina

  W.USFReljefOff = { lista, procjena, preuzmi, obrisi, resetSve, azuriraj, MAX_PLOCICA, UPOZORENJE, PROSJEK_B, Z_MIN, Z_MAX, url };
  if (typeof module !== 'undefined') module.exports = W.USFReljefOff;
})(typeof window !== 'undefined' ? window : globalThis);
