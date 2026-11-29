# GeoForest

Terenska aplikacija za šumarstvo (Android WebView + offline web paket). Detalji za razvoj i pravila izdanja su u `CLAUDE.md`.

## Reljef (3D izgled)

Preklopni sloj preko bilo koje podloge (i preko Google satelita): višesmjerno sjenčenje terena, opciono boja visina,
nagibi i izohipse. Računa se na uređaju iz besplatnih Terrarium DEM pločica
(`https://s3.amazonaws.com/elevation-tiles-prod/terrarium/{z}/{x}/{y}.png`, bez ključa), pa radi i bez interneta.

- **Uključivanje:** izbornik slojeva (🗺 gore desno) → „⛰ Reljef (3D izgled)”, ili Karte → Podloga → Reljef (3D izgled).
- **Postavke (Karte → Podloga):** prozirnost, smjer sunca, vertikalno uveličanje, prekidači Izohipse / Boja visina / Nagibi.
- **Izohipse:** od zooma 10; interval 50 m (z ≤ 11), 20 m (z12), 10 m (z ≥ 13); deblja linija svakih 5 intervala, natpisi visine od z12.
- **Zoom:** DEM se traži najviše na z13 (podaci su ~30 m), iznad toga se uvećava bikubično — nikad se ne traže viši zoomovi.
- **Preuzmi područje:** Karte → Podloga → Reljef → „⬇ Preuzmi područje”. Izbor: trenutni prikaz ili nacrtani poligon, zoom raspon
  (zadano z8–13). Prije preuzimanja se prikaže broj pločica i procjena veličine (≈ 60 KB po pločici); najviše 3000 pločica,
  iznad 1200 traži potvrdu. 5 paralelnih zahtjeva, ponavljanje s rastućim razmakom, napredak, otkazivanje i nastavak
  (već spremljene pločice se preskaču). Spremaju se SIROVE PNG pločice u isti Cache Storage koji koriste nagib i sjenčenje
  (`geoforest-terrarium-v1`), pa sve postavke prikaza rade i bez mreže. Spisak područja (naziv, veličina, datum) s brisanjem je u istom panelu.

### Kako je napravljeno

| Fajl | Uloga |
|---|---|
| `static/js/reljef-core.js` | čista jezgra: izbor izvornih pločica, uzorkovanje (bikubično iznad z13), sjenčenje, izohipse (marching squares), pločice AOI-ja; testira se u node |
| `static/js/reljef-worker.js` | Web Worker — sva teška računica van glavne niti (bez Workera isto u glavnoj niti) |
| `static/js/reljef.js` | Leaflet `GridLayer`, LRU (100 pločica), UI, izbornik slojeva |
| `static/js/reljef-offline.js` | preuzimanje/brisanje offline područja |
| `tests/js/reljef.test.js` | šavovi između pločica, izohipse, sjenčenje, AOI |

Šavovi: svaka pločica računa polje visina s rubom od 3 px iz susjednih izvornih pločica, pa sjenčenje i izohipse nemaju prekida na ivicama.

### Proširenja

- `USFReljef.registrujIzvor(async (z, x, y) => ImageBitmap | null)` — dodatni izvor visina (npr. LiDAR terrain-RGB MBTiles) ima prednost nad Terrariumom.
- **Faza 2 (MapLibre GL „3D pogled”):** `USFReljef.izvorDem` opisuje isti DEM izvor (`encoding: 'terrarium'`, `maxzoom: 13`) za `setTerrain`.
