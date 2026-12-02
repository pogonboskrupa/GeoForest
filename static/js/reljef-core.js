// Reljef (3D izgled) — čista jezgra bez DOM-a: uzorkovanje Terrarium DEM-a, višesmjerno sjenčenje, boja visina, nagibi, izohipse.
// Koristi je Web Worker (reljef-worker.js, importScripts) i testovi (node); bez Workera se zove direktno iz glavne niti.
// Ulaz: pločica (z, x, y) + Float32 mreže izvornih DEM pločica (256×256, metri). Izlaz: RGBA 256×256 + segmenti izohipsi + natpisi.
(function (G) {
  'use strict';
  const N = 256, PAD = 3, NF = N + 2 * PAD, OFF = 2, OUT = N + 2 * OFF, MAX_Z = 13, R_ZEMLJE = 40075016.686;
  const ZADANO = { izohipse: true, boja: true, nagibi: false, azimut: 0, egz: 1.5 };
  const AZIMUTI = [225, 270, 315, 360], TEZINE = [0.2, 0.3, 0.3, 0.2], VISINA_SUNCA = 40 * Math.PI / 180;
  // boja visina: zeleno → pijesak → svijetlo siva (m n.v.)
  const RAMPA = [[0, 108, 160, 98], [300, 132, 176, 104], [700, 190, 190, 120], [1100, 204, 180, 132], [1500, 200, 188, 164], [2000, 214, 212, 208], [2500, 238, 238, 238]];
  const NAGIB_KLASE = [[15, 124, 207, 106, 0.22], [30, 242, 224, 82, 0.42], [45, 240, 138, 44, 0.55], [90, 217, 44, 44, 0.68]];

  const kljuc = (z, x, y) => z + '/' + x + '/' + y;
  const intervalZa = z => (z <= 11 ? 50 : z === 12 ? 20 : 10); // m
  const izohipseOd = 10; // ispod ovog zooma izohipse bi bile pun crni tepih

  // ── Koje izvorne pločice treba za izlaznu pločicu (z, x, y) ──
  // z > 13 se ne traži od servera: koristi se z13 pločica i bikubično uvećanje (f < 1 izvornih piksela po izlaznom).
  function plan(z, x, y) {
    const zs = Math.min(z, MAX_Z), f = Math.pow(2, zs - z), n = Math.pow(2, zs);
    const lo = (v) => (v * N - PAD + 0.5) * f - 0.5, hi = (v) => (v * N + N - 1 + PAD + 0.5) * f - 0.5;
    const sx0 = Math.floor(lo(x)) - 1, sx1 = Math.ceil(hi(x)) + 2, sy0 = Math.floor(lo(y)) - 1, sy1 = Math.ceil(hi(y)) + 2;
    const tx0 = Math.floor(sx0 / N), tx1 = Math.floor(sx1 / N), ty0 = Math.floor(sy0 / N), ty1 = Math.floor(sy1 / N);
    const tiles = [];
    for (let ty = ty0; ty <= ty1; ty++) {
      if (ty < 0 || ty >= n) continue;
      for (let tx = tx0; tx <= tx1; tx++) { const wx = ((tx % n) + n) % n; tiles.push({ z: zs, x: wx, y: ty, key: kljuc(zs, wx, ty) }); }
    }
    return { zs, f, n, tx0, tx1, ty0, ty1, tiles };
  }

  // Mozaik izvornih pločica; nedostajući dijelovi (NaN) se popunjavaju najbližim poznatim (rub obuhvata / okean)
  function mozaik(p, grids) {
    const wt = p.tx1 - p.tx0 + 1, ht = p.ty1 - p.ty0 + 1, W = wt * N, H = ht * N, m = new Float32Array(W * H).fill(NaN);
    let ima = false;
    for (let ty = p.ty0; ty <= p.ty1; ty++) for (let tx = p.tx0; tx <= p.tx1; tx++) {
      if (ty < 0 || ty >= p.n) continue;
      const g = grids[kljuc(p.zs, ((tx % p.n) + p.n) % p.n, ty)]; if (!g) continue;
      ima = true;
      const ox = (tx - p.tx0) * N, oy = (ty - p.ty0) * N;
      for (let r = 0; r < N; r++) m.set(g.subarray(r * N, r * N + N), (oy + r) * W + ox);
    }
    if (!ima) return null;
    popuni(m, W, H);
    return { m, W, H };
  }
  function popuni(m, W, H) {
    const red = new Uint8Array(H);
    for (let r = 0; r < H; r++) {
      let zadnji = NaN, bilo = false;
      for (let c = 0; c < W; c++) { const v = m[r * W + c]; if (v === v) { zadnji = v; bilo = true; } else if (zadnji === zadnji) m[r * W + c] = zadnji; }
      zadnji = NaN;
      for (let c = W - 1; c >= 0; c--) { const v = m[r * W + c]; if (v === v) zadnji = v; else if (zadnji === zadnji) m[r * W + c] = zadnji; }
      red[r] = bilo ? 1 : 0;
    }
    for (let r = 0; r < H; r++) {
      if (red[r]) continue;
      let q = -1; for (let d = 1; d < H && q < 0; d++) { if (r - d >= 0 && red[r - d]) q = r - d; else if (r + d < H && red[r + d]) q = r + d; }
      if (q >= 0) m.copyWithin(r * W, q * W, q * W + W);
    }
  }

  // ── Uzorkovanje polja visina 262×262 (izlazni pikseli + PAD sa svake strane); z > 13 → bikubično (Catmull–Rom) ──
  function polje(p, z, x, y, moz) {
    const { m, W, H } = moz, F = new Float32Array(NF * NF), f = p.f, ox = p.tx0 * N, oy = p.ty0 * N;
    const cl = (v, max) => (v < 0 ? 0 : v > max ? max : v);
    if (f === 1) {
      for (let j = 0; j < NF; j++) {
        const sy = cl(y * N + j - PAD - oy, H - 1);
        for (let i = 0; i < NF; i++) F[j * NF + i] = m[sy * W + cl(x * N + i - PAD - ox, W - 1)];
      }
      return F;
    }
    const wk = (t) => { const t2 = t * t, t3 = t2 * t; return [-0.5 * t3 + t2 - 0.5 * t, 1.5 * t3 - 2.5 * t2 + 1, -1.5 * t3 + 2 * t2 + 0.5 * t, 0.5 * t3 - 0.5 * t2]; };
    const wx = new Array(NF), ix = new Int32Array(NF);
    for (let i = 0; i < NF; i++) { const sx = (x * N + i - PAD + 0.5) * f - 0.5 - ox, b = Math.floor(sx); ix[i] = b; wx[i] = wk(sx - b); }
    for (let j = 0; j < NF; j++) {
      const sy = (y * N + j - PAD + 0.5) * f - 0.5 - oy, by = Math.floor(sy), w = wk(sy - by);
      const r0 = cl(by - 1, H - 1) * W, r1 = cl(by, H - 1) * W, r2 = cl(by + 1, H - 1) * W, r3 = cl(by + 2, H - 1) * W;
      for (let i = 0; i < NF; i++) {
        const b = ix[i], a = wx[i], c0 = cl(b - 1, W - 1), c1 = cl(b, W - 1), c2 = cl(b + 1, W - 1), c3 = cl(b + 2, W - 1);
        F[j * NF + i] = w[0] * (a[0] * m[r0 + c0] + a[1] * m[r0 + c1] + a[2] * m[r0 + c2] + a[3] * m[r0 + c3])
          + w[1] * (a[0] * m[r1 + c0] + a[1] * m[r1 + c1] + a[2] * m[r1 + c2] + a[3] * m[r1 + c3])
          + w[2] * (a[0] * m[r2 + c0] + a[1] * m[r2 + c1] + a[2] * m[r2 + c2] + a[3] * m[r2 + c3])
          + w[3] * (a[0] * m[r3 + c0] + a[1] * m[r3 + c1] + a[2] * m[r3 + c2] + a[3] * m[r3 + c3]);
      }
    }
    return F;
  }

  const metaraPoPikselu = (z, y, j) => R_ZEMLJE * Math.cos(Math.atan(Math.sinh(Math.PI * (1 - 2 * (y * N + j + 0.5) / (N * Math.pow(2, z)))))) / (N * Math.pow(2, z));

  function rampa(v) {
    if (v <= RAMPA[0][0]) return RAMPA[0];
    for (let k = 1; k < RAMPA.length; k++) {
      if (v <= RAMPA[k][0]) { const a = RAMPA[k - 1], b = RAMPA[k], t = (v - a[0]) / (b[0] - a[0]); return [0, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t, a[3] + (b[3] - a[3]) * t]; }
    }
    return RAMPA[RAMPA.length - 1];
  }

  // ── Sjenčenje (višesmjerno), boja visina, nagibi → RGBA ──
  // Izlaz je OUT×OUT (= 260×260): pločica + OFF = 2 px sa svake strane, da uvećanje na canvasu (bilinearno) na ivici ima prave susjede
  // umjesto razvučenog ivičnog piksela (inače se na šavovima pločica vide blijede linije).
  function sjencenje(F, z, y, o) {
    const out = new Uint8ClampedArray(OUT * OUT * 4), sv = [];
    AZIMUTI.forEach((a, k) => { const az = (a + o.azimut) * Math.PI / 180; sv.push([Math.cos(VISINA_SUNCA) * Math.sin(az), Math.cos(VISINA_SUNCA) * Math.cos(az), Math.sin(VISINA_SUNCA), TEZINE[k]]); });
    const egz = o.egz > 0 ? o.egz : 1;
    for (let j = -OFF; j < N + OFF; j++) {
      const m2 = 2 * metaraPoPikselu(z, y, j), jf = (j + PAD) * NF + PAD;
      for (let i = -OFF; i < N + OFF; i++) {
        const fi = jf + i, h = F[fi];
        const fx = (F[fi + 1] - F[fi - 1]) / m2, fn = -(F[fi + NF] - F[fi - NF]) / m2; // fx: istok, fn: sjever
        const nx = -egz * fx, ny = -egz * fn, inv = 1 / Math.sqrt(nx * nx + ny * ny + 1);
        let s = 0;
        for (let k = 0; k < 4; k++) { const d = (nx * sv[k][0] + ny * sv[k][1] + sv[k][2]) * inv; if (d > 0) s += sv[k][3] * d; }
        let b = 0.22 + s; if (b > 1.2) b = 1.2;
        let r = 232, g = 232, bl = 226;
        if (o.boja) { const c = rampa(h); r = c[1]; g = c[2]; bl = c[3]; }
        r *= b; g *= b; bl *= b;
        if (o.nagibi) {
          const st = Math.atan(Math.hypot(fx, fn)) * 57.29578;
          for (let k = 0; k < NAGIB_KLASE.length; k++) if (st < NAGIB_KLASE[k][0]) { const K = NAGIB_KLASE[k], a = K[4]; r = r * (1 - a) + K[1] * a; g = g * (1 - a) + K[2] * a; bl = bl * (1 - a) + K[3] * a; break; }
        }
        const q = ((j + OFF) * OUT + (i + OFF)) * 4; out[q] = r; out[q + 1] = g; out[q + 2] = bl; out[q + 3] = 255;
      }
    }
    return out;
  }

  // ── Izohipse: marching squares nad istim poljem (susjedne pločice računaju istu ćeliju na šavu pa nema prekida) ──
  const TABELA = [[], [[3, 2]], [[2, 1]], [[3, 1]], [[0, 1]], [[0, 3], [2, 1]], [[0, 2]], [[0, 3]], [[0, 3]], [[0, 2]], [[0, 1], [3, 2]], [[0, 1]], [[3, 1]], [[2, 1]], [[3, 2]], []];
  // rubovi: 0 gore (a–b), 1 desno (b–c), 2 dolje (d–c), 3 lijevo (a–d)
  function izohipse(F, z, o) {
    const interval = intervalZa(z), tanke = [], debele = [], nivoi = new Map();
    for (let j = 0; j < NF - 1; j++) for (let i = 0; i < NF - 1; i++) {
      const a = F[j * NF + i], b = F[j * NF + i + 1], c = F[(j + 1) * NF + i + 1], d = F[(j + 1) * NF + i];
      const mn = Math.min(a, b, c, d), mx = Math.max(a, b, c, d);
      let k0 = Math.ceil(mn / interval), k1 = Math.floor(mx / interval);
      if (k1 < k0) continue;
      for (let k = k0; k <= k1; k++) {
        const L = k * interval;
        let cs = (a >= L ? 8 : 0) | (b >= L ? 4 : 0) | (c >= L ? 2 : 0) | (d >= L ? 1 : 0), seg = TABELA[cs];
        if (!seg.length) continue;
        if (cs === 5 || cs === 10) { const sr = (a + b + c + d) / 4 >= L; seg = cs === 5 ? (sr ? [[0, 3], [2, 1]] : [[0, 1], [3, 2]]) : (sr ? [[0, 1], [3, 2]] : [[0, 3], [2, 1]]); }
        const tacka = (e) => {
          switch (e) {
            case 0: return [i + (L - a) / (b - a) + 0.5 - PAD, j + 0.5 - PAD];
            case 1: return [i + 1 + 0.5 - PAD, j + (L - b) / (c - b) + 0.5 - PAD];
            case 2: return [i + (L - d) / (c - d) + 0.5 - PAD, j + 1 + 0.5 - PAD];
            default: return [i + 0.5 - PAD, j + (L - a) / (d - a) + 0.5 - PAD];
          }
        };
        const deb = k % 5 === 0, cilj = deb ? debele : tanke;
        for (const s of seg) {
          const p = tacka(s[0]), q = tacka(s[1]);
          cilj.push(p[0], p[1], q[0], q[1]);
          if (deb) { let l = nivoi.get(L); if (!l) nivoi.set(L, l = []); l.push(p[0], p[1], q[0], q[1]); }
        }
      }
    }
    return { tanke: Float32Array.from(tanke), debele: Float32Array.from(debele), nivoi, interval };
  }

  // Natpisi visine na debelim izohipsama: jedan po nivou, daleko od rubova pločice i od drugih natpisa; smjer iz okolnih segmenata
  function natpisi(nivoi) {
    const out = [], MARGINA = 26, MIN_RAZ = 78;
    const nivoiSort = [...nivoi.keys()].sort((a, b) => a - b);
    for (const L of nivoiSort) {
      const s = nivoi.get(L); let best = -1, bd = Infinity;
      for (let t = 0; t < s.length; t += 4) {
        const mx = (s[t] + s[t + 2]) / 2, my = (s[t + 1] + s[t + 3]) / 2;
        if (mx < MARGINA || mx > N - MARGINA || my < MARGINA || my > N - MARGINA) continue;
        if (out.some(o => Math.hypot(o.x - mx, o.y - my) < MIN_RAZ)) continue;
        const d = Math.hypot(mx - N / 2, my - N / 2); if (d < bd) { bd = d; best = t; }
      }
      if (best < 0) continue;
      const cx = (s[best] + s[best + 2]) / 2, cy = (s[best + 1] + s[best + 3]) / 2;
      let n = 0, sx = 0, sy = 0, sxx = 0, syy = 0, sxy = 0;
      for (let t = 0; t < s.length; t += 4) { const mx = (s[t] + s[t + 2]) / 2, my = (s[t + 1] + s[t + 3]) / 2; if (Math.hypot(mx - cx, my - cy) > 16) continue; n++; sx += mx; sy += my; sxx += mx * mx; syy += my * my; sxy += mx * my; }
      if (n < 8) continue; // prekratka linija — natpis ne staje
      const vx = sxx / n - (sx / n) ** 2, vy = syy / n - (sy / n) ** 2, cxy = sxy / n - (sx / n) * (sy / n);
      let a = 0.5 * Math.atan2(2 * cxy, vx - vy); if (a > Math.PI / 2) a -= Math.PI; if (a <= -Math.PI / 2) a += Math.PI;
      out.push({ x: cx, y: cy, a, t: String(L) });
    }
    return out;
  }

  // Cijela pločica: grids = { 'z/x/y': Float32Array(65536) }; o = parametri. Vraća null kad nema nijedne izvorne pločice.
  function renderiraj(z, x, y, grids, opc) {
    const o = Object.assign({}, ZADANO, opc || {}), p = plan(z, x, y), moz = mozaik(p, grids);
    if (!moz) return null;
    const F = polje(p, z, x, y, moz), rgba = sjencenje(F, z, y, o);
    let tanke = new Float32Array(0), debele = new Float32Array(0), lab = [];
    if (o.izohipse && z >= izohipseOd) {
      const iz = izohipse(F, z, o); tanke = iz.tanke; debele = iz.debele;
      if (z >= 12) lab = natpisi(iz.nivoi);
    }
    return { rgba, tanke, debele, natpisi: lab };
  }

  // Izohipse i natpisi na 2D kontekst (canvas ili OffscreenCanvas u Workeru); sc = gustoća (1 ili 2)
  function crtajLinije(ctx, r, sc) {
    ctx.save(); ctx.scale(sc, sc); ctx.lineCap = 'round'; ctx.lineJoin = 'round';
    const linije = (a, boja, sirina) => {
      if (!a || !a.length) return;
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

  // ── Pločice AOI-ja (offline preuzimanje): bbox [zapad, jug, istok, sjever] (°), zoom raspon, opciono poligon [[lat, lon]…] ──
  const xZaLon = (lon, z) => Math.floor((lon + 180) / 360 * Math.pow(2, z));
  const yZaLat = (lat, z) => { const r = lat * Math.PI / 180; return Math.floor((1 - Math.log(Math.tan(r) + 1 / Math.cos(r)) / Math.PI) / 2 * Math.pow(2, z)); };
  const lonZaX = (x, z) => x / Math.pow(2, z) * 360 - 180;
  const latZaY = (y, z) => Math.atan(Math.sinh(Math.PI * (1 - 2 * y / Math.pow(2, z)))) * 180 / Math.PI;
  function uPoligonu(lat, lon, ring) { let u = false; for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) { const a = ring[i], b = ring[j]; if ((a[0] > lat) !== (b[0] > lat) && lon < (b[1] - a[1]) * (lat - a[0]) / (b[0] - a[0]) + a[1]) u = !u; } return u; }
  function sijeceKvadrat(ring, bz, bi, bj, bs) { // poligon (lat, lon) siječe pravougaonik [zapad, jug, istok, sjever]
    if (ring.some(q => q[1] >= bz && q[1] <= bi && q[0] >= bj && q[0] <= bs)) return true;
    if ([[bj, bz], [bj, bi], [bs, bz], [bs, bi]].some(c => uPoligonu(c[0], c[1], ring))) return true;
    for (let i = 0; i < ring.length; i++) { // ivice poligona koje prolaze kroz kvadrat
      const a = ring[i], b = ring[(i + 1) % ring.length];
      const mnx = Math.min(a[1], b[1]), mxx = Math.max(a[1], b[1]), mny = Math.min(a[0], b[0]), mxy = Math.max(a[0], b[0]);
      if (mxx < bz || mnx > bi || mxy < bj || mny > bs) continue;
      const seg = (p1, p2, p3, p4) => { const d = (p2[0] - p1[0]) * (p4[1] - p3[1]) - (p2[1] - p1[1]) * (p4[0] - p3[0]); if (!d) return false; const t = ((p3[0] - p1[0]) * (p4[1] - p3[1]) - (p3[1] - p1[1]) * (p4[0] - p3[0])) / d, u = ((p3[0] - p1[0]) * (p2[1] - p1[1]) - (p3[1] - p1[1]) * (p2[0] - p1[0])) / d; return t >= 0 && t <= 1 && u >= 0 && u <= 1; };
      const A = [a[1], a[0]], B = [b[1], b[0]];
      if (seg(A, B, [bz, bj], [bi, bj]) || seg(A, B, [bi, bj], [bi, bs]) || seg(A, B, [bi, bs], [bz, bs]) || seg(A, B, [bz, bs], [bz, bj])) return true;
    }
    return false;
  }
  function plociceAoi(bbox, zmin, zmax, ring) {
    const out = [];
    for (let z = zmin; z <= zmax; z++) {
      const x0 = xZaLon(bbox[0], z), x1 = xZaLon(bbox[2], z), y0 = yZaLat(bbox[3], z), y1 = yZaLat(bbox[1], z), n = Math.pow(2, z);
      for (let y = Math.max(0, y0); y <= Math.min(n - 1, y1); y++) for (let x = Math.max(0, x0); x <= Math.min(n - 1, x1); x++) {
        if (ring && ring.length >= 3 && !sijeceKvadrat(ring, lonZaX(x, z), lonZaX(x + 1, z), latZaY(y + 1, z), latZaY(y, z))) continue;
        out.push([z, x, y]);
      }
    }
    return out;
  }
  function brojPlocica(bbox, zmin, zmax, ring) { return plociceAoi(bbox, zmin, zmax, ring).length; }

  const API = { crtajLinije, plan, mozaik, polje, sjencenje, izohipse, natpisi, renderiraj, intervalZa, plociceAoi, brojPlocica, kljuc, ZADANO, MAX_Z, PAD, N, OFF, OUT, IZOHIPSE_OD: izohipseOd, NAGIB_KLASE };
  G.USFReljefCore = API;
  if (typeof module !== 'undefined') module.exports = API;
})(typeof self !== 'undefined' ? self : globalThis);
