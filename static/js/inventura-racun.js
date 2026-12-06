// Inventura šuma — proračun plohe bez DOM-a (koristi ga inventura.js i testovi).
// Koncentrični krugovi: stablo se mjeri u krugu koji odgovara njegovom prsnom prečniku (tanja stabla u manjem krugu).
// krugovi = [{ r: m, prag: cm }] uzlazno po r; stablo s prečnikom d pripada NAJVEĆEM krugu čiji je prag ≤ d,
// a stabla ispod najmanjeg praga se ne broje (ispod taksacione granice). Faktor po hektaru = 10 000 / (π r²).
(function (G) {
  'use strict';
  const VRSTE = [
    { k: 'bu', n: 'Bukva', c: '#f59e0b', g: 'l' }, { k: 'je', n: 'Jela', c: '#16a34a', g: 'c' }, { k: 'sm', n: 'Smrča', c: '#0ea5e9', g: 'c' },
    { k: 'hr', n: 'Hrast', c: '#a16207', g: 'l' }, { k: 'ja', n: 'Javor', c: '#ef4444', g: 'l' }, { k: 'gr', n: 'Grab', c: '#a3e635', g: 'l' },
    { k: 'bo', n: 'Bor', c: '#14b8a6', g: 'c' }, { k: 'jas', n: 'Jasen', c: '#8b5cf6', g: 'l' }, { k: 'ol', n: 'Ost. lišćari', c: '#f472b6', g: 'l' },
    { k: 'oc', n: 'Ost. četinari', c: '#64748b', g: 'c' }
  ];
  const vrsta = k => VRSTE.find(v => v.k === k) || { k, n: k, c: '#94a3b8', g: '?' };

  // Krugovi iz postavki: R + unutrašnji radijusi (uzlazno) s pragom prsnog prečnika (cm) po krugu.
  // Bez upisanog praga: zadano 0 / 5 / 10 / 20 / 30 / 50 / 80 cm redom od najmanjeg kruga (jedan krug = 5 cm). Pragovi moraju rasti.
  const PRAG_ZAD = [0, 5, 10, 20, 30, 50, 80];
  function krugovi(R, unutra, pragovi) {
    const rs = [...new Set([...(unutra || []), R].filter(x => x > 0))].sort((a, b) => a - b);
    const p = Array.isArray(pragovi) ? pragovi : [];
    let zadnji = -Infinity;
    // jedan krug: prag 5 cm; više krugova: od najmanjeg 0 / 5 / 10 / 20 / 30 / 50 / 80 cm
    return rs.map((r, i) => { let g = Number.isFinite(p[i]) ? p[i] : rs.length === 1 ? 5 : PRAG_ZAD[Math.min(i, PRAG_ZAD.length - 1)]; if (g < zadnji) g = zadnji; zadnji = g; return { r, prag: g }; });
  }
  function krugZa(d, kr) {
    let naj = null;
    for (const k of kr) if (d >= k.prag) naj = k;
    return naj;
  }
  const faktor = r => 10000 / (Math.PI * r * r);

  // Ploha: stabla [{ v, d (cm), h? (m) }] → N/ha, G/ha (m²/ha), srednji prečnik temeljnice, po vrstama
  function ploha(stabla, kr) {
    const out = { n: 0, uzeto: 0, nha: 0, gha: 0, dg: 0, poVrsti: {}, ispod: 0 };
    for (const s of stabla || []) {
      const d = +s.d; if (!(d > 0)) continue;
      out.n++;
      const k = krugZa(d, kr); if (!k) { out.ispod++; continue; }
      const f = faktor(k.r), g = Math.PI * (d / 200) ** 2;
      out.uzeto++; out.nha += f; out.gha += f * g;
      const pv = out.poVrsti[s.v] || (out.poVrsti[s.v] = { nha: 0, gha: 0, n: 0 });
      pv.n++; pv.nha += f; pv.gha += f * g;
    }
    out.dg = out.nha > 0 ? Math.sqrt(out.gha / out.nha / Math.PI) * 200 : 0; // cm
    return out;
  }

  // Zbir više ploha (aritmetička sredina po plohi — svaka ploha jednako predstavlja površinu)
  function zbir(rezultati) {
    const l = rezultati.filter(Boolean), m = l.length;
    const z = { ploha: m, nha: 0, gha: 0, dg: 0, stabala: 0, poVrsti: {} };
    if (!m) return z;
    l.forEach(r => {
      z.nha += r.nha / m; z.gha += r.gha / m; z.stabala += r.uzeto;
      Object.entries(r.poVrsti).forEach(([k, v]) => { const p = z.poVrsti[k] || (z.poVrsti[k] = { nha: 0, gha: 0, n: 0 }); p.nha += v.nha / m; p.gha += v.gha / m; p.n += v.n; });
    });
    z.dg = z.nha > 0 ? Math.sqrt(z.gha / z.nha / Math.PI) * 200 : 0;
    return z;
  }

  // CSV (separator ; i decimalni zarez — Excel u BiH ga otvara direktno)
  const br = (x, d) => (Number.isFinite(x) ? x.toFixed(d).replace('.', ',') : '');
  const polje = v => { const s = String(v == null ? '' : v); return /[;"\n\r]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s; };
  function csvStabla(redovi, kr) {
    const z = ['Skup;Ploha;Broj;Odjel;Lat;Lon;Vrsta;Prečnik cm;Visina m;Krug m;Faktor N/ha'];
    redovi.forEach(({ skup, t, odjel }) => (t.stabla || []).forEach(s => {
      const k = krugZa(+s.d, kr);
      z.push([skup, t.n, t.br || '', odjel || '', br(t.la, 7), br(t.lo, 7), vrsta(s.v).n, br(+s.d, 1), s.h ? br(+s.h, 1) : '', k ? br(k.r, 2) : 'ispod praga', k ? br(faktor(k.r), 2) : ''].map(polje).join(';'));
    }));
    return '﻿' + z.join('\r\n');
  }
  function csvPlohe(redovi, kr) {
    const z = ['Skup;Ploha;Broj;Odjel;Lat;Lon;Stanje;Stabala;N/ha;G/ha m²;dg cm;Napomena;Snimljeno'];
    redovi.forEach(({ skup, t, odjel }) => {
      const r = ploha(t.stabla, kr);
      z.push([skup, t.n, t.br || '', odjel || '', br(t.la, 7), br(t.lo, 7), t.st === 'snimljeno' ? 'snimljeno' : 'nije', r.uzeto, br(r.nha, 0), br(r.gha, 2), br(r.dg, 1), t.nap || '', t.t ? new Date(t.t).toISOString().slice(0, 16).replace('T', ' ') : ''].map(polje).join(';'));
    });
    return '﻿' + z.join('\r\n');
  }

  const API = { PRAG_ZAD, VRSTE, vrsta, krugovi, krugZa, faktor, ploha, zbir, csvStabla, csvPlohe };
  G.USFInvRacun = API;
  if (typeof module !== 'undefined') module.exports = API;
})(typeof window !== 'undefined' ? window : globalThis);
